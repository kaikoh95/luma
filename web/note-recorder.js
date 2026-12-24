// One live capture per editor. Saved blocks belong to the note attachment list.
// Keep the review and recovery copy until the coordinator acknowledges the save.
import {takeActions} from './take-journal.js'
const maxBytes=64*1024*1024,maxTime=120*60*1000,maxText=12000
// About how long this is, for the limits a person reads before recording.
const roughly=seconds=>seconds<3600?Math.round(seconds/60)+' minutes':Math.round(seconds/3600)+' hours'
const bitrate={audio:64000,video:1500000}
const stamp=seconds=>[Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,'0')).join(':')
const extension=type=>({'audio/webm':'webm','audio/mp4':'m4a','audio/x-m4a':'m4a','audio/ogg':'ogg',
  'audio/mpeg':'mp3','audio/aac':'aac','audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac',
  'video/mp4':'mp4','video/webm':'webm'})[type.split(';')[0].toLowerCase()]||'audio'
const release=stream=>{
  for(const track of stream?.getTracks()||[]) track.stop()
}
const mounted=new WeakMap()
const randomTag=()=>Array.from(crypto.getRandomValues(new Uint8Array(6)),b=>b.toString(16).padStart(2,'0')).join('')
const timestamp=()=>new Date().toISOString().slice(0,19).replaceAll(':','-')+'-'+randomTag()
const filename=(video,mime,stamp=timestamp())=>'Luma-'+(video?'screen-':'audio-')+stamp+'.'+extension(mime)
const nativeSave=()=>document.documentElement.dataset.lumaRecording==='available'
const keyOK=value=>typeof value==='string' && /^[\w-]{43}$/.test(value)
const retention=7*24*60*60*1000
// The owner-specific recovery key stays in memory. Each delivered media chunk
// and its updated manifest commit together. No note text, transcript, file
// handle, sign-in information or recording is sent to the coordinator.
async function localCopies(secret){
  if(!keyOK(secret)) throw Error()
  const enc=new TextEncoder()
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(secret.replaceAll('-','+').replaceAll('_','/')+'='),c=>c.charCodeAt(0)),
    'AES-GCM',false,['encrypt','decrypt'])
  const scope=await crypto.subtle.digest('SHA-256',enc.encode('luma.recording.owner.v1|'+secret))
  const owner=btoa(String.fromCharCode(...new Uint8Array(scope)))
  const db=await new Promise((resolve,reject)=>{
    const open=indexedDB.open('luma.recordings.v1',1)
    open.onupgradeneeded=()=>{
      open.result.createObjectStore('takes')
      open.result.createObjectStore('chunks')
    }
    open.onsuccess=()=>resolve(open.result)
    open.onerror=()=>reject(Error())
    open.onblocked=()=>{
      open.onsuccess=()=>open.result.close()
      reject(Error())
    }
  })
  db.onversionchange=()=>db.close()
  const run=(mode,operation)=>new Promise((resolve,reject)=>{
    const tx=db.transaction(['takes','chunks'],mode,{durability:'strict'})
    tx.onabort=()=>reject(Error())
    let result
    try{result=operation(tx.objectStore('takes'),tx.objectStore('chunks'))}
    catch(e){tx.abort();reject(e)}
    tx.oncomplete=()=>resolve(result?.result)
  })
  const params=(id,index,iv)=>({name:'AES-GCM',iv,additionalData:enc.encode('luma.recording.v1|'+owner+'|'+id+'|'+index)})
  async function seal(id,index,bytes){
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const box=await crypto.subtle.encrypt(params(id,index,iv),key,bytes)
    return {iv,box}
  }
  const read=(id,index,{iv,box})=>crypto.subtle.decrypt(params(id,index,iv),key,box)
  const range=(id)=>IDBKeyRange.bound([owner,id,0],[owner,id,Number.MAX_SAFE_INTEGER])
  async function append(meta,chunk){
    const index=meta.count
    const data=chunk && await seal(meta.id,index,await chunk.arrayBuffer())
    if(chunk){meta.count++;meta.bytes+=chunk.size}
    const manifest=await seal(meta.id,-1,enc.encode(JSON.stringify(meta)))
    await run('readwrite',(takes,chunks)=>{
      if(data) chunks.add(data,[owner,meta.id,index])
      takes.put(manifest,[owner,meta.id])
    })
  }
  const remove=id=>run('readwrite',(takes,chunks)=>{
    takes.delete([owner,id])
    chunks.delete(range(id))
  })
  async function info(id){
    const manifest=await run('readonly',takes=>takes.get([owner,id]))
    const meta=JSON.parse(new TextDecoder().decode(await read(id,-1,manifest)))
    if(meta.id!==id || !Number.isSafeInteger(meta.bytes) || meta.bytes<=0 ||
       !Number.isSafeInteger(meta.count) || meta.count<=0 || typeof meta.name!=='string') throw Error()
    return meta
  }
  async function current(meta){
    const now=await info(meta.id)
    if(now.bytes!==meta.bytes || now.count!==meta.count) throw Error()
  }
  async function list(){
    await cleanup()
    const rows=await run('readonly',takes=>takes.getAllKeys(IDBKeyRange.bound([owner],[owner,[]])))
    const result=[]
    for(const [,id] of rows.reverse()){
      if(result.length===100) break
      if(!/^\d{13}-[0-9a-f]{12}$/.test(id)) continue
      let release
      try{
        release=await reserve(id)
        result.push(await info(id))
      }catch{ /* Skip active and unverified entries. */ }
      finally{release?.()}
    }
    return result
  }
  async function restore(meta,writer,current){
    const pieces=[]
    let bytes=0
    for(let i=0;i<meta.count;i++){
      if(!current()) throw Error()
      const part=await run('readonly',(_,chunks)=>chunks.get([owner,meta.id,i]))
      const data=await read(meta.id,i,part)
      bytes+=data.byteLength
      if(!current() || bytes>meta.bytes || !writer && bytes>maxBytes) throw Error()
      if(writer) await writer.write(data)
      else pieces.push(data)
    }
    if(bytes!==meta.bytes) throw Error()
    if(!writer) return new Blob(pieces,{type:meta.type})
  }
  // Only clean up this owner's old checkpoints, never other pool data.
  async function cleanup(){
    const before=String(Date.now()-retention)
    await run('readwrite',(takes,chunks)=>{
      const expired=IDBKeyRange.bound([owner],[owner,before])
      takes.delete(expired)
      chunks.delete(expired)
    })
  }
  return {append,remove,cleanup,list,current,restore,close:()=>db.close()}
}
// A second tab can see completed local chunks, but cannot restore or delete
// them while the first tab is still recording.
async function reserve(id){
  if(!navigator.locks) return ()=>{}
  return new Promise((resolve,reject)=>{
    navigator.locks.request('luma.recording.'+id,{ifAvailable:true},lock=>{
      if(!lock) return reject(Error())
      return new Promise(release=>resolve(release))
    }).catch(reject)
  })
}
function outputType(video){
  const choices=video?['video/webm','video/mp4']:['audio/webm','audio/mp4','audio/ogg']
  return choices.find(type=>MediaRecorder.isTypeSupported?.(type))
}
const abortFile=writer=>{try{writer?.abort().catch(()=>{})}catch{}}

// Contract 5.12, the recorder with the option take. take = {journal, flow, scope, note() -> ID|null, anchor() -> number|null,
// source(TAKE) -> Promise<address|Blob|null> of the file of the note, player: createPlayer, pickNote?(), signIn?()}.
const takeStates={recording:'Recording locally',finalising:'Finalising',here:'Saved here',sending:'Saving to note',
  saved:'Saved to note',recoverable:'Recoverable',failed:'Failed'}
const takeReasons={note_deleted:'The note was deleted.',not_found:'Luma cannot reach this note with your sign-in.',
  full:'There is no room for it.',unreadable_media:'Luma cannot read this as a recording.'}
const takeChoices={restore:'Restore the note',attach:'Attach to another note',keep:'Keep on this device',
  signin:'Sign in again',file:'Attach as a file'}
const takeRoom=57671680/5

// The link.drop of a take: only a note that holds nothing and that no other take names.
export function dropTakeNote({store,journal,scope}){
  return async({note})=>{
    const found=await store.open(note)
    if(!found || found.title || found.text?.trim() || found.attachments?.length) return
    // The take that is being deleted still names the note.
    if((await journal.list(scope)).filter(one=>one.note===note).length>1) return
    await store.request({op:'remove',kind:'notes',id:note,version:found.version})
  }
}

function takeRecorder(host,{take,announce,ask,onActivity,recordingKey}){
  const {journal,flow,scope}=take
  const make=(tag,props={},parent)=>{
    const node=document.createElement(tag)
    const {nr,...rest}=props
    Object.assign(node,rest)
    if(nr) node.dataset.nr=nr
    parent?.append(node)
    return node
  }
  const button=(parent,nr,label,onclick)=>make('button',{type:'button',nr,textContent:label,onclick},parent)
  const root=make('section',{className:'note-recorder'})
  root.setAttribute('aria-label','Note recorder')
  const media=window.isSecureContext && window.MediaRecorder && navigator.mediaDevices
  const microphone=!!media?.getUserMedia,display=!!(media?.getDisplayMedia && window.MediaStream)
  const Mixer=window.AudioContext||window.webkitAudioContext
  const speech=[window.SpeechRecognition,window.webkitSpeechRecognition].find(C=>
    typeof C==='function' && C.prototype && typeof C.available==='function' && 'processLocally' in C.prototype)
  const language=navigator.language||'en-US'

  const head=make('div',{className:'nr-head'},root)
  const titles=make('div',{className:'nr-title'},head)
  const title=make('strong',{},titles),hint=make('span',{className:'nr-hint'},titles)
  const clock=make('time',{textContent:'00:00'},head)
  const minimise=button(head,'minimise','Minimise',()=>{
    root.classList.toggle('nr-compact')
    paint()
  })
  const modes=make('div',{className:'nr-controls'},root)
  const modeButtons={microphone:button(modes,'microphone','Microphone',()=>setup('microphone')),
    screen:button(modes,'screen','Screen, Window or Tab',()=>setup('screen'))}
  const about=make('p',{textContent:[
    microphone && 'Microphone records your voice.',
    display?'Screen, Window or Tab records the picture that you pick, with its sound where the browser gives it.':
      'This browser can’t record a screen.',
    !microphone && !display?'This browser can’t record here.':'It records with this device, not with a paired computer.'
  ].filter(Boolean).join(' ')},root)

  const options=make('div',{className:'nr-setup'},root)
  const option=(nr,label,onchange)=>{
    const row=make('label',{},options)
    const box=make('input',{type:'checkbox',nr,onchange},row)
    make('span',{textContent:label},row)
    return {row,box}
  }
  const consent=option('consent','Everyone who is recorded has agreed.',()=>paint())
  const picture=option('picture','Record the picture',()=>paint())
  const most=bits=>roughly(Math.min(maxTime/1000,journal.limit*8/bits))
  const limits=make('p',{textContent:'A recording can run about '+most(bitrate.video+bitrate.audio)+
    ' with the picture, about '+most(bitrate.audio)+' with sound alone.'},options)
  const own=option('own','Also record my microphone',()=>{
    if(!own.box.checked) live.box.checked=false
    paint()
  })
  const live=option('live','Live draft of my microphone, made on this device',()=>checkSpeech())
  const speechNote=make('p',{},options)
  const starting=make('div',{className:'nr-controls'},root)
  const startButton=button(starting,'start','Start recording',event=>{
    // A script's click must not start a capture.
    if(event.isTrusted!==false) void start()
  })
  startButton.className='nr-primary'
  const cancel=button(starting,'cancel','Cancel',()=>stop())

  const running=make('div',{className:'nr-controls'},root)
  const pauseButton=button(running,'pause','Pause',()=>pause())
  const stopButton=button(running,'stop','Stop',()=>stop())
  stopButton.className='nr-stop'
  const room=make('p',{},root)
  const transcript=make('div',{className:'nr-transcript'},root)
  make('label',{textContent:'Draft from your microphone. It is not the transcript of the file.'},transcript)
  const draft=make('textarea',{nr:'draft',maxLength:maxText},transcript)
  draft.setAttribute('aria-label','Draft from your microphone')
  const askButton=button(transcript,'ask','Ask AI about transcript',event=>{
    const selection=excerpt()
    if(selection) ask?.(selection,event)
  })
  draft.oninput=()=>paint()
  const list=make('div',{},root)
  const locked=make('p',{},root)
  const status=make('p',{className:'nr-status'},root)
  status.setAttribute('role','status')

  const cards=new Map(),removed=new Set()
  let phase=microphone || display?'idle':'unavailable',mode,capture,localReady=false,disposed=false

  function say(message){
    status.textContent=message
    if(message) announce?.(message)
  }
  function paint(next=phase){
    root.dataset.state=phase=next
    const compact=root.classList.contains('nr-compact')
    const active=phase==='recording' || phase==='paused'
    const before=phase==='setup',idle=phase==='idle' || phase==='unavailable'
    title.textContent={idle:'Record a note',unavailable:'Recording unavailable',setup:'Before recording',
      asking:'Waiting for access',recording:takeStates.recording,paused:'Paused',finishing:takeStates.finalising}[phase]
    hint.textContent=active?capture.sources:''
    minimise.textContent=compact?'Expand':'Minimise'
    clock.hidden=!active && phase!=='finishing'
    modes.hidden=compact || !idle
    about.hidden=compact || !idle
    modeButtons.microphone.hidden=!microphone
    modeButtons.screen.hidden=!display
    options.hidden=compact || !before
    picture.row.hidden=limits.hidden=mode!=='screen'
    own.row.hidden=mode!=='screen' || !microphone || !Mixer
    live.row.hidden=!speech || mode==='screen' && !own.box.checked
    speechNote.hidden=live.row.hidden || !speechNote.textContent
    starting.hidden=!before && phase!=='asking'
    startButton.hidden=!before
    startButton.disabled=!consent.box.checked
    startButton.textContent=mode==='screen'?'Choose what to share':'Start recording'
    running.hidden=!active
    pauseButton.textContent=phase==='paused'?'Resume':'Pause'
    room.hidden=!active || !room.textContent
    transcript.hidden=compact || !draft.value && !(active && capture.live)
    draft.readOnly=active
    askButton.hidden=!ask || active
    askButton.disabled=!draft.value.trim()
    list.hidden=locked.hidden=compact
    onActivity?.()
  }
  function excerpt(){
    const original=draft.value
    const selected=draft.selectionStart!==draft.selectionEnd
    const text=(selected?original.slice(draft.selectionStart,draft.selectionEnd):original||'').trim()
    const valid=()=>!disposed && !capture && draft.value===original
    if(text && valid()) return {label:selected?'Recording · Selected transcript':'Recording · Transcript',text,valid}
  }

  function setup(next){
    if(disposed || phase!=='idle' || (next==='screen'?!display:!microphone)) return
    mode=next
    consent.box.checked=own.box.checked=live.box.checked=localReady=false
    picture.box.checked=true
    speechNote.textContent=''
    say('')
    paint('setup')
  }
  async function checkSpeech(){
    localReady=false
    if(!live.box.checked) return paint()
    live.box.checked=false
    speechNote.textContent='Checking this device…'
    paint()
    let available=false
    try{available=await speech.available({langs:[language],processLocally:true})==='available'}catch{}
    if(disposed || phase!=='setup') return
    live.box.checked=localReady=available
    speechNote.textContent=available?'Speech is read on this device ('+language+').':
      'This browser cannot read speech on this device.'
    paint()
  }
  function endSpeech(r){
    const listener=r.listener
    if(!listener) return
    r.listener=null
    listener.onresult=listener.onerror=listener.onend=null
    try{listener.abort()}catch{}
  }
  function dictate(r){
    if(!r.live) return
    const stopped=()=>{
      endSpeech(r)
      r.live=false
      say('The live draft stopped. The recording goes on.')
      paint()
    }
    try{
      const listener=r.listener=new speech()
      listener.processLocally=true
      if(listener.processLocally!==true) return stopped()
      Object.assign(listener,{lang:language,continuous:true,interimResults:true})
      const before=draft.value.trim()
      listener.onresult=event=>{
        if(r.listener!==listener) return
        let value=before
        for(let i=0;i<event.results.length && value.length<maxText;i++){
          const part=event.results[i][0]?.transcript?.trim()
          if(part) value+=(value?' ':'')+part
        }
        draft.value=value.slice(0,maxText)
        paint()
      }
      listener.onerror=listener.onend=()=>{if(r.listener===listener) stopped()}
      listener.start(r.voice)
    }catch{stopped()}
  }

  const elapsed=r=>r.ms+(phase==='recording'?performance.now()-r.since:0)
  function releaseInput(r){
    clearInterval(r.interval)
    endSpeech(r)
    for(const track of r.tracks){
      track.onended=null
      try{track.stop()}catch{}
    }
    try{r.mixer?.close().catch(()=>{})}catch{}
  }
  // Ends a capture before there is anything to keep.
  function abort(r,message=''){
    if(capture!==r) return
    capture=null
    releaseInput(r)
    if(disposed) return
    say(message)
    paint('idle')
  }
  function watch(r,stream,reason){
    for(const track of stream.getTracks()){
      r.tracks.add(track)
      track.onended=()=>r.rec?end(r,reason):abort(r,reason)
    }
    if(capture===r) return true
    releaseInput(r)
    return false
  }
  async function start(){
    if(disposed || phase!=='setup' || !consent.box.checked) return
    const screen=mode==='screen',voiced=!screen || own.box.checked,filmed=screen && picture.box.checked
    const r=capture={tracks:new Set(),writes:Promise.resolve(),ms:0,live:voiced && localReady && live.box.checked}
    draft.value=room.textContent=''
    try{
      // The mixer and the picker start in the same trusted press.
      if(screen && voiced && Mixer) r.mixer=new Mixer()
      if(r.mixer?.state==='suspended') r.mixer.resume().catch(()=>{})
      const requested=screen?media.getDisplayMedia({
        video:{width:{ideal:1280},height:{ideal:720},frameRate:{ideal:15,max:24}},audio:true,systemAudio:'include'
      }):media.getUserMedia({audio:true,video:false})
      say('')
      paint('asking')
      const source=await requested
      if(!watch(r,source,screen?'Screen sharing ended.':'The microphone stopped.')) return
      // A browser gives sound of a screen only with its picture. With the picture off it is not recorded.
      const video=screen?source.getVideoTracks()[0]:undefined
      if(screen && !video) throw Error()
      const shared=screen?source.getAudioTracks()[0]:undefined
      if(voiced){
        const voice=screen?await media.getUserMedia({audio:true,video:false}):source
        if(screen && !watch(r,voice,'The microphone stopped.')) return
        r.voice=voice.getAudioTracks()[0]
        if(!r.voice) throw Error()
      }
      let sound=r.voice||shared
      if(r.voice && shared){
        const destination=r.mixer.createMediaStreamDestination()
        for(const track of [shared,r.voice]){
          const gain=r.mixer.createGain()
          gain.gain.value=0.5
          r.mixer.createMediaStreamSource(new MediaStream([track])).connect(gain)
          gain.connect(destination)
        }
        sound=destination.stream.getAudioTracks()[0]
        r.tracks.add(sound)
      }
      if(screen && !filmed && !sound)
        return abort(r,'Nothing would be recorded: there is no sound. Share the sound too, or record the picture.')
      r.sources=[filmed && 'Screen',screen && !filmed && 'Sound only, no picture',shared && 'Shared audio',r.voice && 'Microphone',!sound && 'No sound'].filter(Boolean).join(' · ')
      const stream=screen?new MediaStream([...(filmed?[video]:[]),...(sound?[sound]:[])]):source
      const preferred=filmed?'video/mp4':'audio/mp4'
      const type=MediaRecorder.isTypeSupported?.(preferred)?preferred:outputType(filmed)
      r.take=await flow.start({note:take.note(),anchor:take.anchor(),mode:filmed?mode:'microphone',scope,mime:type,
        name:filename(filmed,type||preferred),sound:{microphone:!!r.voice,shared:!!shared}})
      // Cancelled meanwhile: the block that was reserved for it goes again.
      if(capture!==r) return void await flow.choose(r.take,'delete')
      const rec=r.rec=new MediaRecorder(stream,{audioBitsPerSecond:bitrate.audio,
        ...(filmed?{videoBitsPerSecond:bitrate.video}:{}),...(type?{mimeType:type}:{})})
      rec.ondataavailable=({data})=>keep(r,data)
      rec.onstop=()=>void finished(r)
      rec.onerror=()=>end(r,'The browser stopped recording.')
      rec.start(1000)
      r.since=performance.now()
      clock.textContent='00:00'
      r.interval=setInterval(()=>tick(r),500)
      paint('recording')
      say(sound?'Recording started.':'Recording started. It has no sound.')
      dictate(r)
    }catch(error){
      if(r.take && r.rec?.state!=='recording') void flow.choose(r.take,'delete')
      abort(r,error?.code==='not_kept'?'This browser cannot keep a recording. Nothing was recorded.':
        error?.name==='NotAllowedError'?'Access was not given. Nothing was recorded.':'Recording did not start.')
    }
  }
  function keep(r,data){
    if(!data?.size) return
    r.writes=r.writes.then(async()=>{
      const now=await journal.push(r.take,data)
      if(!now) return
      if(now.state==='here' && now.reason==='full') return end(r,'Recording stopped: there is no room for more.')
      const {left}=await journal.room()
      if(left<=takeRoom){
        room.textContent='Room for '+Math.ceil(left/1048576)+' MiB more.'
        if(capture===r && !disposed) paint()
      }
    }).catch(()=>end(r,'Recording stopped: this browser could not keep it.'))
  }
  function tick(r){
    if(capture!==r || phase!=='recording') return
    const seconds=Math.floor(elapsed(r)/1000)
    clock.textContent=stamp(seconds)
    onActivity?.()
    if(seconds*1000>=maxTime) end(r,'Recording stopped at two hours.')
  }
  function pause(){
    const r=capture
    if(!r?.rec) return
    try{
      if(phase==='recording'){
        r.ms=elapsed(r)
        r.rec.pause()
        for(const track of r.tracks) track.enabled=false
        endSpeech(r)
        paint('paused')
      }else if(phase==='paused'){
        for(const track of r.tracks) track.enabled=true
        r.rec.resume()
        r.since=performance.now()
        paint('recording')
        dictate(r)
      }
    }catch{end(r,'The browser stopped recording.')}
  }
  function end(r,reason=''){
    if(r.ending || !r.rec) return
    r.ending=true
    if(capture===r && !disposed){
      paint('finishing')
      say(reason)
    }
    // A recorder that never says it stopped must not hold the take back.
    r.wait=setTimeout(()=>void finished(r),4000)
    try{if(r.rec.state!=='inactive') r.rec.stop()}catch{void finished(r)}
    releaseInput(r)
  }
  async function finished(r){
    if(r.done) return
    r.done=true
    clearTimeout(r.wait)
    releaseInput(r)
    await r.writes
    if(capture===r) capture=null
    if(!disposed) paint('idle')
    // After sign-out or a change of account nothing is sent from here: the next resume of that scope does it.
    // Where this fails the pieces stay, and the next resume finds the take.
    try{await (disposed?journal.stop(r.take):flow.stop(r.take))}catch{}
  }
  function stop(){
    if(capture?.rec) end(capture)
    else if(capture) abort(capture)
    else if(phase==='setup') paint('idle')
  }

  function card(t){
    let entry=cards.get(t.id)
    if(entry) return entry
    const node=make('section',{className:'nr-take'},list)
    const name=make('strong',{},node),state=make('p',{},node),reason=make('p',{},node)
    const actions=make('div',{className:'nr-controls'},node)
    const player=take.player({kind:t.mode==='screen'?'video':'audio',label:t.name,source:null,duration:t.duration})
    node.append(player.element)
    const controls=make('div',{className:'nr-controls'},node)
    entry={take:t,node,name,state,reason,actions,player,copy:true,urls:[]}
    entry.export=button(controls,'export','Export a copy',()=>void save(entry))
    entry.remove=button(controls,'delete','Delete',()=>void remove(entry))
    entry.close=button(controls,'close','Close',()=>drop(entry))
    cards.set(t.id,entry)
    return entry
  }
  function paintCard(entry){
    const t=entry.take,failed=t.state==='failed'
    entry.node.dataset.state=t.state
    entry.name.textContent=t.name
    entry.state.textContent=takeStates[t.state]+(t.sound && !t.sound.microphone && !t.sound.shared?' · No sound':'')
    // The state decides what is shown, and the reason only where it has failed.
    entry.reason.textContent=failed?takeReasons[t.reason]||'':''
    entry.reason.hidden=!entry.reason.textContent
    const choices=failed?(takeActions[t.reason]||[]).filter(one=>one!=='delete' &&
      (one!=='attach' || take.pickNote) && (one!=='signin' || take.signIn)):[]
    if(entry.choices!==choices.join()){
      entry.choices=choices.join()
      entry.actions.replaceChildren()
      for(const one of choices) button(entry.actions,one,takeChoices[one],()=>void choose(entry,one))
    }
    entry.actions.hidden=!choices.length
    entry.remove.hidden=!!t.earlier || !entry.copy
    entry.remove.textContent=entry.sure?'Confirm delete':t.state==='saved'?'Delete local copy':'Delete'
    entry.close.hidden=entry.copy
  }
  function update(t){
    if(disposed || removed.has(t.id) || t.state==='recording') return
    const entry=card(t)
    entry.take=t
    paintCard(entry)
    void load(entry)
  }
  // The copy of this device, until the take is in its note. Then the file of the note.
  async function load(entry){
    const t=entry.take
    if(t.state==='finalising') return
    if(t.state==='saved' && entry.source!=='file'){
      entry.source='file'
      const file=await Promise.resolve(take.source(t)).catch(()=>null)
      if(disposed || removed.has(t.id)) return
      if(file){
        entry.file=file
        entry.player.set({source:file,duration:t.duration})
        const element=entry.player.element.querySelector('audio,video')
        // Only a length that the player read from this file lets the copy go.
        const read=async()=>{
          if(!entry.copy || !(Number.isFinite(element.duration) && element.duration>0)) return
          entry.copy=false
          try{await journal.retire(entry.take)}catch{entry.copy=true}
          if(!disposed) paintCard(entry)
        }
        element.addEventListener('loadedmetadata',read)
        element.addEventListener('durationchange',read)
        return
      }
      // No file yet: the copy still plays, and the next word of the flow asks again.
      entry.source=undefined
      if(!entry.blob) await local(entry)
    }else if(!entry.source){
      entry.source='copy'
      await local(entry)
    }
  }
  async function local(entry){
    const t=entry.take
    const bytes=await journal.read(t,0,t.bytes).catch(()=>null)
    if(disposed || !bytes?.length || entry.file) return
    entry.blob=new Blob([bytes],{type:t.mime})
    entry.player.set({source:entry.blob,duration:t.duration})
  }
  async function save(entry){
    if(!entry.blob && !entry.file) await local(entry)
    const source=entry.copy && entry.blob || entry.file
    if(!source) return say('There is nothing to export yet.')
    const link=make('a',{},root)
    link.href=typeof source==='string'?source:URL.createObjectURL(source)
    if(typeof source!=='string') entry.urls.push(link.href)
    link.download=entry.take.name
    link.click()
    link.remove()
  }
  function drop(entry){
    removed.add(entry.take.id)
    cards.delete(entry.take.id)
    entry.player.dispose()
    for(const url of entry.urls) URL.revokeObjectURL(url)
    entry.node.remove()
    paint()
  }
  async function remove(entry){
    if(!entry.sure){
      entry.sure=true
      paintCard(entry)
      return say(entry.take.state==='saved'?'Press again to delete the copy on this device. The note keeps its file.':
        'Press again to delete this recording.')
    }
    removed.add(entry.take.id)
    try{await flow.choose(entry.take,'delete')}
    catch{
      removed.delete(entry.take.id)
      return say('It could not be deleted.')
    }
    drop(entry)
    say('Deleted.')
  }
  async function choose(entry,what){
    try{
      if(what==='signin') await take.signIn()
      const note=what==='attach'?await take.pickNote():undefined
      if(what==='attach' && !note) return
      await flow.choose(entry.take,note?{choice:what,note}:what)
      if(what==='keep') drop(entry)
    }catch{say('That did not work. The recording is still on this device.')}
  }

  // Today's recovery copies are read and never written. They can be played and exported.
  async function earlier(){
    const found=await journal.old(recordingKey)
    if(disposed) return
    const shut=found.filter(one=>one.locked).length
    locked.textContent=shut?shut+' earlier recording'+(shut===1?' is':'s are')+' locked on this device.':''
    for(const one of found) if(!one.locked) update({...one,earlier:true})
  }
  const online=()=>void flow.resume(scope).catch(()=>{})
  const off=flow.on(update)
  const leave=()=>stop()
  window.addEventListener('online',online)
  window.addEventListener('pagehide',leave)
  function dispose(){
    if(disposed) return
    disposed=true
    off()
    window.removeEventListener('online',online)
    window.removeEventListener('pagehide',leave)
    if(capture?.rec) end(capture)
    else if(capture) abort(capture)
    for(const entry of cards.values()){
      entry.player.dispose()
      for(const url of entry.urls) URL.revokeObjectURL(url)
    }
    cards.clear()
    root.remove()
    mounted.delete(host)
  }
  function open(wanted){
    if(disposed) return
    root.classList.remove('nr-compact')
    if(wanted==='record' || wanted==='screen') setup(wanted==='screen'?'screen':'microphone')
    paint()
  }
  const controls={dispose,stop,open,excerpt,get busy(){return !!capture},get state(){return phase},
    get sources(){return capture?.sources},get duration(){return clock.textContent},
    get hasDraft(){return !!capture || phase==='setup' || cards.size>0}}
  mounted.set(host,controls)
  host.append(root)
  paint()
  void (async()=>{
    try{
      for(const t of journal?await journal.list?.(scope)??[]:[]) update(t)
      await flow.resume(scope)
      if(journal.old) await earlier()
    }catch{say('Recordings on this device could not be read.')}
  })()
  return controls
}

// Without take this is the recorder of the Universe dialogs, the one way to record a voice note there.
export function noteRecorder(host,{insert,announce,recordingKey,dismiss,ask,onActivity,attachRecording}){
  mounted.get(host)?.dispose()
  if(arguments[1].take) return takeRecorder(host,arguments[1])
  const root=document.createElement('section')
  root.className='note-recorder'
  root.setAttribute('aria-label','Note recorder')
  // Static controls stay mounted across timer ticks, live text and pause.
  root.innerHTML=`
    <div class="nr-head">
      <span class="nr-symbol" aria-hidden="true">
        <svg viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="13" rx="3"/>
          <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg>
      </span>
      <div class="nr-title"><strong tabindex="-1"></strong><span class="nr-hint"></span></div>
      <time aria-label="Recording duration" hidden>00:00</time>
      <button type="button" data-nr="hide" hidden>Hide recorder</button>
      <div class="nr-sources">
        <button type="button" data-nr="record">Record audio</button>
        <button type="button" data-nr="screen">Record screen</button>
        <button type="button" data-nr="recover">Recover recording</button>
      </div>
    </div>
    <div class="nr-recovery" hidden>
      <p>On this device for up to 7 days. An interrupted recording may be incomplete or unplayable.</p>
      <div class="nr-review">
        <div><label>Recording<select data-nr="copies" autocomplete="off"></select></label></div>
      </div>
      <div class="nr-controls">
        <button type="button" data-nr="restore" class="nr-primary">Review recording</button>
        <button type="button" data-nr="remove">Remove copy</button>
        <button type="button" data-nr="backToSetup">Cancel</button>
      </div>
    </div>
    <div class="nr-setup" hidden>
      <p>Recording stays on this device and can continue when you switch tabs or apps. Stop before leaving Notes. Check the saved file before closing.</p>
      <fieldset class="nr-capture" hidden>
        <legend>Tab, window or screen</legend>
        <p>Choose what to share in your browser when you start. Hide private content and notifications first.</p>
        <div class="nr-tracks">
          <label><input type="checkbox" data-nr="video" autocomplete="off">Screen video</label>
          <label><input type="checkbox" data-nr="shared" autocomplete="off">Shared audio</label>
          <label><input type="checkbox" data-nr="mic" autocomplete="off">Microphone</label>
        </div>
        <p class="nr-source-help"></p>
      </fieldset>
      <p class="nr-unsupported" hidden></p>
      <label class="nr-option"><input type="checkbox" data-nr="live" autocomplete="off">Live microphone transcript on this device</label>
      <p class="nr-support"></p>
      <div class="nr-storage">
        <p class="nr-storage-help"></p>
        <button type="button" data-nr="file" hidden>Choose save file</button>
      </div>
      <p class="nr-backup"></p>
      <label class="nr-permission"><input type="checkbox" data-nr="consent" autocomplete="off"><span></span></label>
    </div>
    <progress max="7200" value="0" aria-label="Recording time used" hidden></progress>
    <p class="nr-warning" aria-live="polite" hidden></p>
    <div class="nr-player" hidden>
      <audio controls preload="metadata" aria-label="Play recording"></audio>
      <video controls playsinline preload="metadata" aria-label="Play screen recording" hidden></video>
      <div class="nr-review" role="group" aria-label="Playback review">
        <div>
          <button type="button" data-nr="back" aria-label="Back 10 seconds">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 4v6h6M4 10a8 8 0 1 1 1.5 7"/></svg>Back 10 s
          </button>
          <label>Speed<select data-nr="speed" aria-label="Playback speed" autocomplete="off">
            <option value="0.5">0.5×</option><option value="0.75">0.75×</option>
            <option value="1" selected>1×</option><option value="1.25">1.25×</option>
            <option value="1.5">1.5×</option><option value="1.75">1.75×</option><option value="2">2×</option>
          </select></label>
        </div>
        <div class="nr-times" hidden>
          <label>Timestamps<select data-nr="timestamps" autocomplete="off"></select></label>
          <button type="button" data-nr="jump" aria-label="Jump to selected timestamp">Jump</button>
        </div>
      </div>
      <p class="nr-seek-hint" hidden></p>
    </div>
    <div class="nr-transcript" hidden>
      <label>Draft transcript<textarea dir="auto" rows="3" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off"></textarea></label>
      <p>Review or select part before adding. Inserted text follows your note’s sync settings.</p>
      <button type="button" data-nr="insert">Insert transcript</button>
      <button type="button" data-nr="ask" hidden>Ask AI about transcript</button>
    </div>
    <p class="nr-status" role="status" aria-atomic="true"></p>
    <div class="nr-controls">
      <button type="button" data-nr="cancel">Cancel</button>
      <button type="button" data-nr="start" class="nr-primary">Start recording</button>
      <button type="button" data-nr="pause">Pause</button>
      <button type="button" data-nr="stop" class="nr-stop">Stop recording</button>
      <button type="button" data-nr="mark">Insert timestamp</button>
      <button type="button" data-nr="download" class="nr-primary">Download audio</button>
      <button type="button" data-nr="attach" hidden class="nr-primary">Add to note</button>
      <button type="button" data-nr="discard">Discard</button>
    </div>
    <div class="nr-confirm" hidden>
      <p>Discard this recording and its draft transcript? Text you inserted stays in the note.</p>
      <div class="nr-controls">
        <button type="button" data-nr="keep">Keep audio</button>
        <button type="button" data-nr="confirm" class="nr-stop">Discard recording</button>
      </div>
    </div>`
  const find=selector=>root.querySelector(selector)
  const el=Object.fromEntries([...root.querySelectorAll('[data-nr]')].map(node=>[node.dataset.nr,node]))
  const clock=find('time'),meter=find('progress'),sound=find('audio'),video=find('video'),draft=find('textarea')
  let player=sound
  const reviewBar=find('.nr-player .nr-review'),times=find('.nr-times'),seekHint=find('.nr-seek-hint')
  const support=find('.nr-support'),status=find('.nr-status'),confirmation=find('.nr-confirm')
  const scoped=keyOK(recordingKey)
  const recovery=find('.nr-recovery')
  let vault,records=[],lookup
  const storage=()=>vault??=localCopies(recordingKey).catch(e=>{vault=null;throw e})
  const warning=find('.nr-warning'),capture=find('.nr-capture')
  const media=window.isSecureContext && window.MediaRecorder && navigator.mediaDevices
  const microphone=!!media?.getUserMedia,display=!!(media?.getDisplayMedia && window.MediaStream)
  const Mixer=window.AudioContext||window.webkitAudioContext
  const speech=[window.SpeechRecognition,window.webkitSpeechRecognition].find(C=>
    typeof C==='function' && C.prototype && typeof C.available==='function' && 'processLocally' in C.prototype)
  const language=navigator.language||'en-US'
  const fallback='On-device transcription is unavailable here. Type or paste text into your note.'
  const speechHint=speech?'Checks for an installed language pack ('+language+'). No downloads.':fallback
  const labels={recover:'Local recordings',idle:display?'Record a note':'Audio note',setup:'Before recording',asking:'Waiting for microphone',
    recording:'Recording',paused:'Paused',finishing:'Finishing recording',ready:'Recording ready',unavailable:'Recording unavailable'}
  const initial=microphone || display?'idle':'unavailable'
  let phase,disposed=false,take,probe,localReady=false,screen=false,selectedFile,picker
  draft.maxLength=maxText
  draft.placeholder='Type or paste a transcript to ask about this recording.'
  const limitLabel=(maxBytes/1048576)+' MiB'
  const useMic=()=>!screen || el.mic.checked
  const useVideo=()=>screen && el.video.checked
  const useShared=()=>screen && el.shared.checked
  const usable=()=>!screen || ((useVideo() || useShared()) && (!useMic() || microphone) && (!useMic() || !useShared() || Mixer))
  function say(message){
    status.textContent=message
    if(message) announce?.(message)
  }
  function paint(next,focus){
    const move=focus && root.contains(document.activeElement)
    root.dataset.state=phase=next
    onActivity?.()
    const active=phase==='recording'||phase==='paused',ready=phase==='ready'
    if(!active) root.classList.remove('nr-compact')
    el.hide.hidden=!dismiss || phase==='asking' || phase==='finishing'
    el.hide.textContent=active?(root.classList.contains('nr-compact')?'Expand':'Collapse'):'Hide recorder'
    const review=ready && !confirmation.hidden
    const canRecover=scoped && (phase==='idle' || phase==='unavailable')
    recovery.hidden=phase!=='recover'
    el.recover.hidden=!canRecover
    el.recover.disabled=!!lookup
    find('.nr-title strong').textContent=phase==='asking' && screen?'Waiting for access':labels[phase]
    find('.nr-hint').textContent=phase==='unavailable'?'Use a supported browser or type or paste text into your note.':
      phase==='asking'?(screen?'Check your browser’s permission prompts.':'Allow audio access in your browser.'):
      phase==='recover'?'Private to this workspace on this device.':
      ready?(take.saved?(take.native?'Saved in Movies → Luma Recordings.':'Saved to your file.'):
        take.nativeWait?'Saving in Movies → Luma Recordings…':!take.url?'No playable recording.':
        take.recovered?'Recovered for review. Save a copy before closing.':
        take.requested?'Check Downloads. Retry here if the file is missing.':'Save a copy before closing.'):
      phase==='finishing' && take.file?'Keep this page open while saving.':
      phase==='paused'?(screen?'Recording paused. Sharing is still on.':'Microphone muted'):
      active?take.sources:display?'Local only · Up to 2 hours':'Up to 2 hours · '+limitLabel
    find('.nr-setup').hidden=phase!=='setup'
    clock.hidden=!!take?.recovered || !active && !ready && phase!=='finishing'
    meter.hidden=!active
    find('.nr-player').hidden=!ready || !take.url
    el.record.hidden=phase!=='idle' || !microphone
    el.screen.hidden=phase!=='idle' || !display
    find('.nr-sources').hidden=phase!=='idle' && !canRecover
    el.cancel.hidden=phase!=='asking' && phase!=='setup'
    el.start.hidden=phase!=='setup'
    el.start.disabled=!el.consent.checked || !!probe || !!picker || !usable() || !scoped && !selectedFile
    el.start.textContent=screen?'Choose what to share':'Start recording'
    el.pause.hidden=!active || !take.rec.pause || !take.rec.resume
    el.pause.textContent=phase==='paused'?'Resume':'Pause'
    el.stop.hidden=!active
    el.mark.hidden=!active && !(ready && take.url && !review)
    if(active) el.mark.disabled=false
    el.mark.title=ready?'Insert the current playback position':'Insert the current recording time'
    el.discard.hidden=!ready || review
    el.attach.hidden=!ready || !attachRecording || !take.blob || review
    el.download.hidden=!ready || !take.url || review || take.saved
    if(ready){
      el.download.disabled=el.discard.disabled=!!take.nativeWait || !!take.removing
      el.download.textContent=nativeSave()?'Save recording':take.video?'Download video':'Download audio'
      el.keep.textContent=take.saved?'Keep reviewing':take.video?'Keep video':'Keep audio'
      el.discard.textContent=take.saved?'Close review':'Discard'
      el.confirm.textContent=take.saved?'Close review':'Discard recording'
      confirmation.querySelector('p').textContent=take.saved?
        'Close this review and clear the draft transcript? The saved file and inserted text will stay.':
        'Remove this local recovery copy and clear the draft transcript? Downloads and inserted text will stay.'
    }
    find('.nr-transcript').hidden=!(active && take.dictate || ready && (take.dictate || draft.value || ask))
    el.insert.hidden=!ready || review
    el.ask.hidden=!ask || !ready || review
    draft.readOnly=!ready || review
    if(ready){
      updateInsert()
      updateReview()
    }
    if(move) focus.focus({preventScroll:true})
  }
  function configure(){
    if(selectedFile?.video!==useVideo()) selectedFile=null
    find('.nr-option').hidden=!speech || !useMic()
    support.hidden=!useMic()
    capture.hidden=!screen
    el.mic.disabled=!microphone
    const supportNote=find('.nr-unsupported')
    supportNote.hidden=display && (!screen || microphone)
    supportNote.textContent=!display?'Screen recording needs a supported desktop browser.'+(attachRecording?' Use /Add saved recording to import a screen capture.':''):'Microphone access is unavailable in this browser.'
    const hints=[]
    if(!useVideo()) hints.push(useShared()?'Audio only. The picker still requests a picture, which is left out of the file.':'Choose screen video or shared audio. For microphone only, use Record audio.')
    if(useShared()) hints.push('Enable audio in the picker if offered. Some sources share no sound.')
    if(useMic() && useShared()) hints.push(Mixer?'Use headphones to avoid echo.':'Mixing is unavailable here. Choose one audio source.')
    if(useVideo() && !useMic() && !useShared()) hints.push('Video only. No sound will be recorded.')
    find('.nr-source-help').textContent=hints.join(' ')
    const save=typeof window.showSaveFilePicker==='function' && !!outputType(useVideo())
    el.file.hidden=!save
    el.file.disabled=!!picker
    el.file.textContent=selectedFile?'Clear selection':'Choose save file'
    find('.nr-permission span').textContent=scoped?
      'I have everyone’s permission and agree to encrypted recovery on this device.':
      'I have permission from everyone being recorded.'
    find('.nr-backup').textContent=scoped?
      'Recover recordings here for 7 days. Clearing site data removes them. No upload or automatic AI.':
      save?'Choose a file first. Local recovery is unavailable. Keep this tab open until the file is saved.':
        'Local recovery is unavailable. Update Luma or use a browser that supports choosing a local file.'
    find('.nr-storage-help').textContent=selectedFile?
      'Saving to a new file · Up to 2 hours. Stop and wait for confirmation before closing.':
      !scoped?(save?'Save directly to this device.':'An update is needed to record here.'):
      (attachRecording?'Review before adding to the note. ':nativeSave()?'Stop saves in Movies → Luma Recordings. ':'Stop requests a download on this device. ')+
      'Stops near '+limitLabel+' or 2 hours.'+(useVideo()?' Video can fill this in minutes.':'')+
      (save?' For longer recordings, choose a new local file.':'')
    if(!useMic()){
      cancelProbe()
      localReady=el.live.checked=false
      support.textContent=speechHint
    }
  }
  function chooseCopy(){
    const item=records[el.copies.selectedIndex]
    el.restore.textContent=item?.bytes>maxBytes?'Save recovered file':'Review recording'
    el.remove.textContent='Remove copy'
    say(item?.bytes>maxBytes?'Choose a new, empty file to recover a large recording.':'')
  }
  function looking(value){
    el.copies.disabled=el.restore.disabled=el.remove.disabled=!!value
    lookup=value
  }
  function forgetList(){
    looking(null)
    records=[]
    el.copies.replaceChildren()
    recovery.hidden=true
  }
  el.recover.onclick=async event=>{
    if(!event.isTrusted || disposed || lookup || !scoped || phase!==initial) return
    const job=lookup={}
    paint(initial)
    say('Checking local recordings…')
    try{
      const items=await (await storage()).list()
      if(disposed || lookup!==job || phase!==initial) return
      lookup=null
      if(!items.length){
        say('No recordings to recover in this workspace on this device.')
        return paint(initial,el.recover)
      }
      records=items
      for(const item of items){
        const when=new Date(Number(item.id.slice(0,13))).toLocaleString()
        el.copies.add(new Option((item.video?'Screen':'Audio')+' · '+when+' · '+Math.ceil(item.bytes/1024)+' KiB',item.id))
      }
      chooseCopy()
      paint('recover',el.copies)
    }catch{
      if(!disposed && lookup===job){
        lookup=null
        say('Local recovery is unavailable. Check browser storage and try again.')
        paint(initial,el.recover)
      }
    }
  }
  el.copies.onchange=chooseCopy
  el.backToSetup.onclick=()=>{
    if(phase!=='recover') return
    forgetList()
    say('')
    paint(initial,el.recover)
  }
  el.remove.onclick=async event=>{
    if(!event.isTrusted || disposed || phase!=='recover' || lookup) return
    const item=records[el.copies.selectedIndex]
    if(!item) return
    if(el.remove.textContent!=='Confirm removal'){
      say('Remove this recovery copy from this device? A downloaded file stays on disk.')
      el.remove.textContent='Confirm removal'
      return
    }
    const job={}
    looking(job)
    let release
    try{
      release=await reserve(item.id)
      const local=await storage()
      if(lookup!==job || disposed) return
      await local.current(item)
      if(lookup!==job || disposed) return
      await local.remove(item.id)
      if(lookup!==job || disposed) return
      forgetList()
      paint(initial,el.recover)
      say('Local recovery copy removed.')
    }catch{
      if(!disposed && lookup===job){
        looking(null)
        chooseCopy()
        say('Couldn’t remove this copy. Close any other recording in this workspace and try again.')
      }
    }finally{release?.()}
  }
  el.restore.onclick=async event=>{
    if(!event.isTrusted || disposed || phase!=='recover' || lookup) return
    const item=records[el.copies.selectedIndex]
    if(!item) return
    const job={},current=()=>!disposed && root.isConnected && lookup===job && phase==='recover'
    looking(job)
    say('Checking saved chunks…')
    let writer,release
    try{
      if(item.bytes>maxBytes){
        if(!window.showSaveFilePicker) throw Error()
        const handle=await window.showSaveFilePicker({suggestedName:item.name})
        const file=await handle.getFile()
        if(!current()) return
        if(file.size || !file.name.toLowerCase().endsWith('.'+extension(item.type))) throw Error()
        writer=await handle.createWritable({mode:'exclusive'})
      }
      if(!current()) return
      release=await reserve(item.id)
      const local=await storage()
      if(!current()) return
      await local.current(item)
      if(!current()) return
      const blob=await local.restore(item,writer,current)
      if(!current()) return
      if(writer){
        await writer.close()
        writer=null
        if(!current()) return
        looking(null)
        say('File saved. Check playback before removing the recovery copy.')
        el.backToSetup.focus()
        return
      }
      const r={...item,ms:0,local,meta:item,marks:new Set(),tracks:new Set(),nodes:[],
        recovered:true,unlock:release,blob,url:URL.createObjectURL(blob)}
      release=null
      take=r
      removal.observe(document,{childList:true,subtree:true})
      forgetList()
      preview(r)
      say('Recovered locally. An interrupted recording may be incomplete. Download a copy and check playback.')
    }catch(error){
      if(current()){
        looking(null)
        say(error?.name==='AbortError'?'Save cancelled. The local copy is still here.':
          'Couldn’t recover this recording. It may still be open or incomplete. Try again with an empty file.')
      }
    }finally{
      release?.()
      if(writer) abortFile(writer)
    }
  }
  function setup(displayMode){
    forgetList()
    screen=displayMode
    el.video.checked=screen
    localReady=el.mic.checked=el.shared.checked=el.consent.checked=el.live.checked=false
    support.textContent=speechHint
    configure()
    say('')
    paint('setup',screen?el.video:el.consent)
  }
  el.record.onclick=()=>{if(!disposed && phase==='idle' && microphone) setup(false)}
  el.screen.onclick=()=>{if(!disposed && phase==='idle' && display) setup(true)}
  el.video.onchange=el.mic.onchange=el.shared.onchange=()=>{
    if(phase!=='setup') return
    el.consent.checked=false
    say('')
    configure()
    paint('setup')
  }
  el.file.onclick=async event=>{
    if(!event.isTrusted || phase!=='setup' || disposed || picker) return
    if(selectedFile){selectedFile=null;configure();say('');return}
    const video=useVideo(),mime=outputType(video),job=picker={},name=filename(video,mime)
    paint('setup')
    el.file.disabled=true
    try{
      const handle=await window.showSaveFilePicker({suggestedName:name,
        types:[{description:video?'Screen recording':'Audio recording',accept:{[mime]:['.'+extension(mime)]}}],excludeAcceptAllOption:true})
      if(picker!==job || disposed || video!==useVideo()) return
      const file=await handle.getFile()
      if(picker!==job || disposed || video!==useVideo()) return
      if(file.size!==0 || !file.name.toLowerCase().endsWith('.'+extension(mime)))
        return say('Choose a new, empty .'+extension(mime)+' file to avoid replacing a recording.')
      selectedFile={handle,mime,video,name}
      say('File selected. Recording starts only when you choose to begin.')
    }catch(error){
      if(picker===job && error.name!=='AbortError') say('Couldn’t select a local file. Try a new, empty file.')
    }finally{
      if(picker===job){picker=null;configure();paint('setup')}
    }
  }
  el.consent.onchange=()=>{if(phase==='setup') paint('setup')}
  function cancelProbe(){
    clearTimeout(probe?.timer)
    probe=null
  }
  el.live.onchange=async()=>{
    if(phase!=='setup' || !speech || disposed || !useMic()) return
    cancelProbe()
    if(!el.live.checked) return setupSpeech(false)
    const request=probe={}
    support.textContent='Checking this device…'
    paint('setup')
    const finish=available=>{
      if(probe!==request || disposed || phase!=='setup') return
      cancelProbe()
      setupSpeech(available,available?'Ready for on-device transcription ('+language+').':fallback)
    }
    request.timer=setTimeout(()=>finish(false),5000)
    try{finish(await speech.available({langs:[language],processLocally:true})==='available')}
    catch{finish(false)}
  }
  function setupSpeech(enabled,message=''){
    localReady=el.live.checked=enabled
    support.textContent=message||'Transcription is off. You can type or paste notes.'
    paint('setup')
    if(message) say(message===fallback?'Recording will continue without a transcript.':'')
  }
  function endSpeech(r){
    const listener=r.listener
    if(!listener) return
    r.listener=null
    listener.onresult=listener.onerror=listener.onend=null
    try{listener.abort()}catch{try{listener.stop()}catch{}}
  }
  function dictate(r){
    if(!r.dictate) return
    const stop=()=>{
      endSpeech(r)
      r.dictate=false
      paint(phase)
      say('Live transcription stopped. Recording continues. You can type or paste notes.')
    }
    try{
      const listener=r.listener=new speech()
      listener.processLocally=true
      if(listener.processLocally!==true) return stop()
      listener.lang=language
      listener.continuous=true
      listener.interimResults=true
      const before=draft.value.trim()
      const current=()=>take===r && r.listener===listener && phase==='recording'
      listener.onresult=event=>{
        if(!current()) return
        let value=before
        for(let i=0;i<event.results.length && value.length<maxText;i++){
          const part=event.results[i][0]?.transcript?.trim()
          if(part) value+=(value?' ':'')+part
        }
        draft.value=value.slice(0,maxText)
        draft.scrollTop=draft.scrollHeight
        if(value.length>=maxText) stop()
      }
      listener.onerror=listener.onend=()=>{if(current()) stop()}
      listener.start(r.track)
    }catch{stop()}
  }
  function elapsed(r){
    const active=phase==='recording'?Math.max(performance.now()-r.start,Date.now()-r.wall,0):0
    return Math.min(maxTime,r.ms+active)
  }
  function tick(r){
    if(take!==r || phase!=='recording') return
    const ms=elapsed(r),seconds=Math.floor(ms/1000)
    if(r.shared && !r.warning){
      const muted=r.shared.muted || !r.shared.enabled
      if(r.analyser && !muted){
        r.analyser.getByteTimeDomainData(r.samples)
        if(r.samples.some(v=>Math.abs(v-128)>1)) r.signalAt=ms
      }
      const silent=r.analyser && ms-r.signalAt>8000
      warn(muted?'Shared audio is muted. Check the source.':
        silent?'No shared sound detected recently. Check playback and the audio option in your browser’s picker.':'')
    }
    if(meter.value!==seconds){
      meter.value=seconds
      clock.textContent=stamp(seconds)
      clock.dateTime='PT'+seconds+'S'
      onActivity?.()
    }
    if(ms>=maxTime) finish(r,'The two-hour limit was reached.')
  }
  function unhook(r){
    if(r.rec) r.rec.ondataavailable=r.rec.onstop=r.rec.onerror=null
    clearTimeout(r.wait)
  }
  function releaseInput(r){
    clearInterval(r.interval)
    endSpeech(r)
    for(const track of r.tracks){
      track.onended=null
      try{track.stop()}catch{}
    }
    r.tracks.clear()
    for(const node of r.nodes) try{node.disconnect()}catch{}
    r.nodes=[]
    if(r.mixer) try{r.mixer.close().catch(()=>{})}catch{}
    r.shared=r.track=r.mixer=r.analyser=r.samples=null
  }
  function warn(message){
    if(message!==warning.textContent) warning.textContent=message
    warning.hidden=!message
  }
  function watch(r,stream,reason){
    if(take!==r || !root.isConnected || disposed){
      release(stream)
      if(take===r) clear()
      return false
    }
    for(const track of stream.getTracks()){
      r.tracks.add(track)
      track.onended=()=>{
        if(take!==r) return
        if(phase==='asking') clear(reason)
        else finish(r,reason)
      }
    }
    return true
  }
  function connect(r){
    const mix=!!(r.shared && r.track)
    if(!r.shared || !r.mixer || r.mixer.state!=='running'){
      if(mix) throw Error()
      return r.track||r.shared
    }
    // There is no route to the speakers. An optional level check sees
    // only the shared track. Dictation receives only the original mic.
    const keep=node=>{r.nodes.push(node);return node}
    const source=track=>keep(r.mixer.createMediaStreamSource(new MediaStream([track])))
    let shared
    try{shared=source(r.shared)}catch{
      if(mix) throw Error()
      return r.shared
    }
    if(r.mixer.createAnalyser) try{
      const analyser=keep(r.mixer.createAnalyser())
      analyser.fftSize=1024
      r.samples=new Uint8Array(analyser.fftSize)
      r.signalAt=0
      shared.connect(analyser)
      r.analyser=analyser
    }catch{} // A level indicator is optional when recording a live track.
    if(!mix) return r.shared
    const destination=keep(r.mixer.createMediaStreamDestination())
    if(!watch(r,destination.stream,'Audio mixing ended.')) throw Error()
    for(const input of [shared,source(r.track)]){
      const gain=keep(r.mixer.createGain())
      gain.gain.value=0.5
      input.connect(gain)
      gain.connect(destination)
    }
    return destination.stream.getAudioTracks()[0]
  }
  // Only successfully inserted timestamps from this take are jump targets.
  // A note may also contain unrelated times from older or pasted transcripts.
  function showTimes(r,selected){
    times.hidden=!r.marks.size
    el.timestamps.replaceChildren(...[...r.marks].sort((a,b)=>a-b).map(t=>new Option(stamp(t),String(t))))
    if(selected!==undefined) el.timestamps.value=String(selected)
  }
  const reviewing=()=>phase==='ready' && !disposed && take?.url && take.url===player.src && confirmation.hidden
  function reachable(seconds,ranges=player.seekable){
    if(!reviewing() || player.error || !player.readyState || !Number.isFinite(seconds) || seconds<0) return false
    for(let i=0;i<ranges?.length;i++){
      if(ranges.end(i)>ranges.start(i) && ranges.start(i)<=seconds && seconds<=ranges.end(i)) return true
    }
    return false
  }
  const earlier=()=>Math.max(0,player.currentTime-10)
  function updateReview(){
    if(!take?.url || phase!=='ready') return
    const loaded=!!player.readyState && !player.error,ranges=player.seekable
    const canJump=!!take.marks.size && reachable(Number(el.timestamps.value),ranges)
    const canRewind=player.currentTime>0 && reachable(earlier(),ranges)
    const hint=player.error?'Playback is unavailable here. '+(take.saved?'Open your saved file.':'Download a copy to play on your device.'):
      !loaded?(take.video?'Waiting for video details.':'Waiting for audio details.'):
      !ranges?.length?'Seeking is unavailable. Try playing the recording or opening a saved copy.':
      take.marks.size && !canJump?'The selected timestamp is outside the available recording.':''
    // Native timeupdate may be the only signal that a range is now seekable.
    // Skip DOM writes until a control or its explanation actually changes.
    const speed=String(player.playbackRate)
    const key=[loaded,canJump,canRewind,hint,confirmation.hidden].join('|')
    if(take.review===key && el.speed.value===speed) return
    take.review=key
    if(seekHint.textContent!==hint) seekHint.textContent=hint
    seekHint.hidden=!hint || !confirmation.hidden
    reviewBar.hidden=!!player.error || !confirmation.hidden
    el.mark.disabled=!loaded
    el.back.disabled=!canRewind
    el.jump.disabled=!canJump
    el.speed.disabled=!loaded
    if(el.speed.value!==speed && Number.isFinite(player.playbackRate)){
      el.speed.querySelector('[data-other]')?.remove()
      if(![...el.speed.options].some(o=>o.value===speed)){
        const rate=new Option(speed+'×',speed)
        rate.dataset.other=''
        el.speed.append(rate)
      }
    }
    if(el.speed.value!==speed) el.speed.value=speed
  }
  function seek(seconds){
    if(!reviewing()) return
    if(reachable(seconds)){
      try{
        player.currentTime=seconds
        if(player.seeking || Math.abs(player.currentTime-seconds)<1){
          updateReview()
          return say((player.seeking?'Seeking to ':'At ')+stamp(seconds)+'.')
        }
      }catch{}
    }
    updateReview()
    say('Couldn’t jump to that position. Try playing or downloading the recording.')
  }
  el.back.onclick=()=>seek(earlier())
  el.timestamps.onchange=updateReview
  el.jump.onclick=()=>{if(take?.marks.has(Number(el.timestamps.value))) seek(Number(el.timestamps.value))}
  el.speed.onchange=()=>{
    if(!reviewing() || player.error || !player.readyState) return
    const speed=Number(el.speed.value)
    try{player.playbackRate=speed}catch{}
    if(player.playbackRate!==speed) say('Playback speed couldn’t be changed in this browser.')
    updateReview()
  }
  for(const media of [sound,video]){
    media.onloadedmetadata=media.ondurationchange=media.oncanplay=media.onprogress=media.onratechange=updateReview
    media.onseeked=media.ontimeupdate=updateReview
    media.onerror=()=>{
      if(media===player && reviewing() && player.error){
        updateReview()
        say(take.saved?'Playback failed. Check your saved copy.':'Playback failed. You can still download a copy.')
      }
    }
  }
  function clear(message='',focus=screen?el.screen:el.record){
    cancelProbe()
    selectedFile=picker=null
    forgetList()
    warn('')
    removal.disconnect()
    const r=take
    take=null
    if(r){
      unhook(r)
      if(r.rec && r.rec.state!=='inactive') try{r.rec.stop()}catch{}
      releaseInput(r)
      if(r.writer) abortFile(r.writer)
      clearTimeout(r.nativeWait)
      if(r.unlock) Promise.resolve(r.writes).then(async()=>{
        if(!r.bytes && r.local && r.meta) await r.local.remove(r.meta.id)
      }).catch(()=>{}).finally(r.unlock)
      r.parts=[]
      r.marks.clear()
      el.timestamps.replaceChildren()
      if(r.url){
        player.pause()
        player.removeAttribute('src')
        player.load()
        try{player.playbackRate=1}catch{}
        el.speed.querySelector('[data-other]')?.remove()
        el.speed.value='1'
        URL.revokeObjectURL(r.url)
      }
    }
    confirmation.hidden=true
    draft.value=''
    el.live.checked=el.consent.checked=false
    if(!disposed){
      say(message)
      paint(initial,focus)
    }
  }
  // Journal chunks in delivery order. A bounded queue also covers a slow
  // disk. The selected file is finalized separately, only on a clean stop.
  function chunk(r,data){
    if(take!==r || !data?.size || r.full || r.failed) return
    const buffered=r.file?r.pending:r.bytes
    if(buffered+data.size>maxBytes){
      r.full=true
      r.reason='Recording stopped at the memory limit. The last part was too large to keep. Check the file.'
      return finish(r,r.reason)
    }
    if(!r.bytes){
      r.type=data.type || r.rec.mimeType || r.file?.mime || 'application/octet-stream'
      r.name=r.file?.name || filename(r.video,r.type,r.stamp)
      if(r.meta) Object.assign(r.meta,{type:r.type,name:r.name})
    }
    r.bytes+=data.size
    r.pending+=data.size
    if(!r.file) r.parts.push(data)
    r.writes=r.writes.then(async()=>{
      try{
        // Previously delivered chunks still belong to this owner if the
        // page is closed or disposed while the writes are in flight.
        if(r.local && !r.backupFailed){
          try{await r.local.append(r.meta,data)}
          catch{
            r.backupFailed=true
            r.reason='Local recovery storage filled or failed. Recording stopped early. Check the file.'
            finish(r,r.reason)
          }
        }
        if(take===r && r.file && !r.failed) await r.writer.write(data)
      }catch{r.failed=true;finish(r,'Saving failed.')}
      finally{r.pending-=data.size}
    })
    // Leave headroom for the final dataavailable event when stopping.
    if(buffered+data.size>=maxBytes-2*1024*1024)
      finish(r,r.file?'Saving fell behind. Recording stopped early.':'Recording stopped near the '+limitLabel+' memory limit.')
  }
  function preview(r){
    if(r.url){
      player=r.video?video:sound
      sound.hidden=r.video
      video.hidden=!r.video
      player.src=r.url
      showTimes(r)
    }
    clock.textContent=stamp(r.ms/1000)
    clock.dateTime='PT'+Math.floor(r.ms/1000)+'S'
    paint('ready',r.url?player:draft)
  }
  async function savedCopy(r){
    if(!r.meta || !r.local) return
    try{
      await r.local.remove(r.meta.id)
      r.meta=null
    }catch{
      if(take===r) say('File saved. A local recovery copy may remain. Check Recover recording before leaving.')
    }
  }
  function nativeResult(event){
    const r=take
    if(!nativeSave() || !r?.nativeWait || phase!=='ready' || event.detail?.name!==r.name) return
    clearTimeout(r.nativeWait)
    r.nativeWait=null
    if(event.detail.ok===true){
      r.native=r.saved=true
      void savedCopy(r)
    }
    paint('ready')
    say(r.saved?'Saved in Movies → Luma Recordings.':'Couldn’t confirm a save. Check Movies → Luma Recordings or choose Save recording to retry.')
  }
  function download(r,automatic=false){
    if(!r || take!==r || phase!=='ready' || !r.url || r.saved || r.nativeWait || !confirmation.hidden) return
    const native=nativeSave()
    const message=text=>say([r.reason,text].filter(Boolean).join(' '))
    if(native && automatic && !(r.trustedStop>Date.now()-9500)){
      message('Choose Save recording to save in Movies → Luma Recordings.')
      return
    }
    const link=document.createElement('a')
    try{
      if(native){
        r.nativeWait=setTimeout(()=>nativeResult({detail:{name:r.name,ok:false}}),15000)
        message('Saving to Movies → Luma Recordings…')
      }else{
        r.requested=true
        message('Download requested. Check Downloads and use the download button if the file is missing.')
      }
      paint('ready')
      link.href=r.url
      link.download=r.name
      root.append(link)
      link.click()
    }catch{
      if(native) nativeResult({detail:{name:r.name,ok:false}})
      else{
        r.requested=false
        paint('ready')
        message('The browser couldn’t start the download. Allow downloads and try the download button.')
      }
    }finally{link.remove()}
  }
  async function ready(r){
    if(take!==r || phase==='ready' || r.closing) return
    r.closing=true
    if(phase!=='finishing'){
      r.ms=elapsed(r)
      r.reason='Recording ended early. Check it before use.'
      paint('finishing')
    }
    unhook(r)
    releaseInput(r)
    await r.writes
    if(take!==r) return
    const type=r.type || r.rec.mimeType || r.file?.mime || 'application/octet-stream'
    let blob
    if(r.file){
      try{
        if(!r.bytes || r.failed || !r.writer) throw Error()
        await r.writer.close()
        r.writer=null
        if(take!==r) return
        blob=await r.file.handle.getFile()
        if(take!==r) return
        if(blob.size!==r.bytes){
          blob=null
          r.reason='The saved file size differs from the recording. Check it before closing.'
        }else{
          r.saved=true
          await savedCopy(r)
          if(take!==r) return
        }
      }catch{
        if(take!==r) return
        if(r.writer) abortFile(r.writer)
        r.writer=null
        r.reason='Couldn’t save this recording. Check available space.'+(r.meta?.bytes?' Use Recover recording to review saved chunks.':'')
      }
    }else if(r.bytes) blob=new Blob(r.parts,{type})
    r.parts=[]
    r.rec=null
    if(blob){
      try{r.url=URL.createObjectURL(blob);r.blob=blob}
      catch{r.reason=r.saved?'File saved. Preview unavailable here.':'Couldn’t prepare a download. Try Recover recording.'}
    }
    if(!r.url && !draft.value) return clear(r.reason || (r.video?'No video was captured. Check screen sharing and try again.':
      'No audio was captured. Check microphone access and try again.'))
    preview(r)
    if(r.url && !r.file && attachRecording) say(r.reason || 'Review the recording, then add it to this note or save a copy.')
    else if(r.url && !r.file) download(r,true)
    else say(r.reason || (!r.url?'No recording was captured. You can still review the draft transcript.':'Recording saved to your file.'))
  }
  function finish(r,reason=''){
    if(take!==r || !['recording','paused'].includes(phase)) return
    r.ms=elapsed(r)
    r.reason=reason
    paint('finishing',find('.nr-title strong'))
    r.wait=setTimeout(()=>{r.reason='Recording did not finish normally. Check the saved result.';void ready(r)},4000)
    try{if(r.rec.state!=='inactive') r.rec.stop()}catch{r.reason='Recording ended early. The file may be incomplete.'}
    releaseInput(r)
  }
  async function startFile(r){
    // A selected file may have changed while the user chose a screen.
    const file=await r.file.handle.getFile()
    if(take!==r) return
    if(file.size) throw Error()
    const writer=await r.file.handle.createWritable({mode:'exclusive'})
    if(take!==r){abortFile(writer);return}
    r.writer=writer
  }
  el.start.onclick=async event=>{
    if(!event.isTrusted || disposed || phase!=='setup' || !root.isConnected || !el.consent.checked || probe || picker || !usable() || !scoped && !selectedFile) return
    const mic=useMic(),shared=useShared()
    const r=take={parts:[],bytes:0,ms:0,marks:new Set(),tracks:new Set(),nodes:[],screen,
      pending:0,writes:Promise.resolve(),stamp:timestamp(),
      video:useVideo(),file:selectedFile,dictate:mic && localReady && el.live.checked}
    removal.observe(document,{childList:true,subtree:true})
    let stage=screen?'share':'mic'
    try{
      // Both the optional mixer and the browser picker start in the same
      // trusted gesture. No permission or capture starts during setup.
      if(shared && Mixer) try{
        r.mixer=new Mixer()
        if(r.mixer.state==='suspended') r.mixer.resume().catch(()=>{})
      }catch{}
      const getMic=()=>media.getUserMedia({audio:true,video:false})
      const requested=screen?media.getDisplayMedia({
        video:{width:{ideal:1280},height:{ideal:720},frameRate:{ideal:15,max:24}},
        audio:shared,...(shared?{systemAudio:'include'}:{})
      }):getMic()
      say('')
      paint('asking',el.cancel)
      const source=await requested
      if(!watch(r,source,screen?'Screen sharing ended.':'The microphone disconnected. Check the recording.')) return
      let picture
      if(screen){
        picture=source.getVideoTracks()[0]
        if(!picture || picture.readyState==='ended') throw Error()
        if(shared){
          r.shared=source.getAudioTracks().find(track=>track.readyState!=='ended')
          if(!r.shared){
            if(!r.video && !mic) return clear('No shared audio was provided. Choose a tab with audio enabled or record your microphone.')
            r.warning=mic?'No shared audio was provided. Only the microphone is included.':
              'No shared audio was provided. This video is silent.'
            warn(r.warning)
          }
        }
      }
      if(mic){
        stage='mic'
        const voice=screen?await getMic():source
        if(screen && !watch(r,voice,'The microphone disconnected. Check the recording.')) return
        r.track=voice.getAudioTracks()[0]
        if(!r.track || r.track.readyState==='ended') throw Error()
      }
      stage='mix'
      const track=connect(r)
      if(!r.video && !track) throw Error()
      const stream=screen?new MediaStream([...(r.video?[picture]:[]),...(track?[track]:[])]):source
      r.sources=[r.video?'Screen':'',r.shared?'Shared audio':'',r.track?'Microphone':'',!track?'No sound':''].filter(Boolean).join(' · ')
      if(scoped){
        stage='recovery'
        const local=await storage()
        if(take!==r) return
        await local.cleanup()
        if(take!==r) return
        const id=Date.now()+'-'+randomTag()
        const unlock=await reserve(id)
        if(take!==r){unlock();return}
        r.local=local
        r.unlock=unlock
        r.meta={id,bytes:0,count:0,video:r.video}
        r.writes=local.append(r.meta)
        await r.writes
        if(take!==r) return
      }
      if(r.file){
        stage='save'
        await startFile(r)
        if(take!==r) return
      }
      stage='record'
      if([...r.tracks].some(track=>track.readyState==='ended')) throw Error()
      const mp4=r.video?'video/mp4':'audio/mp4'
      const mimeType=r.file?.mime || (attachRecording && MediaRecorder.isTypeSupported?.(mp4)?mp4:outputType(r.video))
      const rec=r.rec=new MediaRecorder(stream,{audioBitsPerSecond:64000,
        ...(r.video?{videoBitsPerSecond:1500000}:{}),...(mimeType?{mimeType}:{})})
      rec.ondataavailable=({data})=>chunk(r,data)
      rec.onstop=()=>void ready(r)
      rec.onerror=()=>finish(r,'Recording was interrupted. Check it before use.')
      rec.start(1000)
      clock.textContent='00:00'
      clock.dateTime='PT0S'
      meter.value=0
      r.start=performance.now()
      r.wall=Date.now()
      paint('recording',el.stop)
      r.interval=setInterval(()=>tick(r),500)
      say('Recording started.'+(r.warning?' '+r.warning:''))
      dictate(r)
    }catch(error){
      if(take===r) clear(stage==='recovery'?'Can’t store local recovery chunks. Check browser storage and free space before recording.':
        stage==='save'?'Couldn’t open the local file. Choose a new, empty file and try again.':
        stage==='mix'?'Couldn’t combine these audio sources. Choose one source and try again.':
        stage==='share'?'Screen sharing was cancelled or unavailable. Try a supported desktop browser or record audio only.':
        stage==='mic' && error?.name==='NotAllowedError'?'Microphone access was denied. Allow access to try again, or type or paste notes.':
        'Couldn’t start recording. Check the selected sources or try a different browser.')
    }
  }
  el.cancel.onclick=()=>{if(phase==='asking' || phase==='setup') clear()}
  el.pause.onclick=()=>{
    const r=take
    if(!r || !['recording','paused'].includes(phase)) return
    try{
      if(phase==='recording'){
        tick(r)
        if(phase!=='recording') return
        r.ms=elapsed(r)
        r.rec.pause()
        for(const track of r.tracks) track.enabled=false
        endSpeech(r)
        clearInterval(r.interval)
        paint('paused')
        say('Recording paused.')
      }else{
        for(const track of r.tracks) track.enabled=true
        r.rec.resume()
        r.start=performance.now()
        r.wall=Date.now()
        paint('recording')
        r.interval=setInterval(()=>tick(r),500)
        say('Recording resumed.')
        dictate(r)
      }
    }catch{finish(r,'Couldn’t change the recording state. Check the recording.')}
  }
  function stop(event){
    if(disposed) return
    if(take && event?.isTrusted) take.trustedStop=Date.now()
    if(phase==='asking'||phase==='setup') clear('',null)
    else if(take) finish(take)
  }
  el.stop.onclick=stop
  const selected=()=>draft.selectionStart!==draft.selectionEnd
  const excerpt=()=>selected()?draft.value.slice(draft.selectionStart,draft.selectionEnd).trim():draft.value.trim()
  function recordingExcerpt(){
    const recording=take,original=draft.value,text=excerpt()
    const valid=()=>!disposed && recording && recording===take && phase==='ready' && confirmation.hidden && draft.value===original
    if(text && valid()) return {label:selected()?'Recording · Selected transcript':'Recording · Transcript',text,valid}
  }
  el.ask.onclick=event=>{
    const selection=recordingExcerpt()
    if(selection) ask?.(selection,event)
  }
  function updateInsert(){
    const value=excerpt()
    el.ask.textContent=selected()?'Ask AI about selection':'Ask AI about transcript'
    el.ask.disabled=!value
    el.insert.textContent=selected()?'Insert selection':'Insert transcript'
    el.insert.disabled=!value || take?.added===value
  }
  draft.oninput=draft.onselect=draft.onselectionchange=updateInsert
  function add(value,success){
    let accepted=false
    try{accepted=!!insert(value)}catch{}
    if(disposed) return
    say(accepted?success:'Couldn’t add text. Check the note and available space.')
    return accepted
  }
  el.insert.onclick=()=>{
    if(phase!=='ready' || !confirmation.hidden) return
    const value=excerpt()
    if(!value || take.added===value) return
    if(add(value,'Transcript inserted.') && take){
      take.added=value
      el.insert.disabled=true
    }
  }
  el.mark.onclick=()=>{
    const r=take
    if(!r || !['recording','paused'].includes(phase) && !(reviewing() && player.readyState && !player.error)) return
    const seconds=Math.floor(phase==='ready'?player.currentTime:elapsed(r)/1000)
    if(!Number.isFinite(seconds) || seconds<0 || seconds>maxTime/1000) return
    if(!add('['+stamp(seconds)+']','Timestamp inserted.') || take!==r) return
    r.marks.add(seconds)
    if(phase==='ready'){
      showTimes(r,seconds)
      updateReview()
    }
  }
  el.attach.onclick=async event=>{
    const r=take
    if(!event.isTrusted || !attachRecording || !r?.blob || phase!=='ready' || r.saving) return
    r.saving=root.inert=true
    say('Adding recording…')
    try{
      const saved=await attachRecording(new File([r.blob],r.name,{type:r.blob.type}))
      if(take!==r || disposed) return
      if(!saved) return say('Recording still here. Check the file message and try again.')
      await savedCopy(r)
      if(take!==r || disposed) return
      clear('',null)
      dismiss?.()
    }catch(error){if(take===r) say(error.message)}
    finally{r.saving=root.inert=false}
  }
  el.download.onclick=event=>{if(event.isTrusted) download(take)}
  el.discard.onclick=()=>{
    if(phase!=='ready' || !take) return
    player.pause()
    confirmation.hidden=false
    paint('ready',el.keep)
  }
  el.keep.onclick=()=>{
    if(phase!=='ready') return
    confirmation.hidden=true
    paint('ready',el.discard)
  }
  el.confirm.onclick=async()=>{
    const r=take
    if(!r || phase!=='ready' || confirmation.hidden || r.removing) return
    if(r.meta && !r.saved){
      r.removing=el.keep.disabled=el.confirm.disabled=true
      try{await r.local.remove(r.meta.id)}
      catch{
        if(take===r) say('Couldn’t clear local recovery. Try removing this copy again.')
        return
      }finally{r.removing=el.keep.disabled=el.confirm.disabled=false}
    }
    if(take===r) clear(r.saved?'Review closed. Your file is saved.':'Review cleared. Any downloaded files stay on this device.')
  }
  const leave=()=>clear('',null)
  const check=()=>{if(take) tick(take)}
  const removal=new MutationObserver(()=>{if(!root.isConnected) dispose()})
  function dispose(){
    if(disposed) return
    disposed=true
    removal.disconnect()
    window.removeEventListener('pagehide',leave)
    document.removeEventListener('visibilitychange',check)
    window.removeEventListener('lumaRecordingSaved',nativeResult)
    const writes=take?.writes
    clear()
    if(vault) Promise.allSettled([vault,writes]).then(([entry])=>entry.value?.close())
    root.remove()
    mounted.delete(host)
  }
  el.hide.onclick=()=>{
    if(disposed || !dismiss) return
    if(phase==='recording' || phase==='paused'){
      // Never hide the active source, timer or Stop control.
      root.classList.toggle('nr-compact')
      paint(phase)
    }else if(phase!=='asking' && phase!=='finishing'){
      if(phase==='ready') player.pause()
      dismiss()
    }
  }
  function open(mode){
    if(disposed) return
    root.classList.remove('nr-compact')
    const button=el[mode]
    if(phase==='idle' && (mode==='record' || mode==='screen') && !button.hidden){
      button.focus({preventScroll:true})
      setup(mode==='screen')
      return
    }
    // Recovery still requires a trusted click on the scoped recovery button.
    const recover=mode==='recover' && !el.recover.hidden && !el.recover.disabled
    if(mode==='recover' && !scoped) say('Recovery is unavailable for this workspace.')
    else if(phase==='idle' && mode && button?.hidden)
      say(mode==='screen'?'This browser can’t capture a screen.':'This browser can’t record a microphone.')
    paint(phase)
    ;(recover?el.recover:find('.nr-title strong')).focus({preventScroll:true})
  }
  const controls={dispose,stop,open,excerpt:recordingExcerpt,get busy(){return !!take},get state(){return phase},
    get sources(){return take?.sources},get duration(){return clock.textContent},
    get hasDraft(){return !!take || phase==='setup' || phase==='recover'}}
  mounted.set(host,controls)
  host.append(root)
  paint(initial)
  window.addEventListener('lumaRecordingSaved',nativeResult)
  window.addEventListener('pagehide',leave)
  document.addEventListener('visibilitychange',check)
  return controls
}
