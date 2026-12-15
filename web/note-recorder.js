// One take per editor. The only data passed to the host is text the user
// explicitly inserts. A stale permission result never starts a new take.
const maxBytes=64*1024*1024,maxTime=120*60*1000,maxText=12000
const stamp=seconds=>[Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,'0')).join(':')
const extension=type=>({'audio/webm':'webm','audio/mp4':'m4a','audio/x-m4a':'m4a','audio/ogg':'ogg',
  'audio/mpeg':'mp3','audio/aac':'aac','audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac',
  'video/mp4':'mp4','video/webm':'webm'})[type.split(';')[0].toLowerCase()]||'audio'
const release=stream=>{
  for(const track of stream?.getTracks()||[]) track.stop()
}
const mounted=new WeakMap()

export function noteRecorder(host,{insert,announce}){
  mounted.get(host)?.dispose()
  const root=document.createElement('section')
  root.className='note-recorder'
  root.setAttribute('aria-label','Voice recorder')
  // Static controls stay mounted across timer ticks, live text and pause.
  root.innerHTML=`
    <div class="nr-head">
      <span class="nr-symbol" aria-hidden="true">
        <svg viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="13" rx="3"/>
          <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg>
      </span>
      <div class="nr-title"><strong tabindex="-1"></strong><span class="nr-hint"></span></div>
      <time aria-label="Recording duration" hidden>00:00</time>
      <button type="button" data-nr="record">Record audio</button>
    </div>
    <div class="nr-setup" hidden>
      <p>Audio stays in this tab. Recording can continue when you switch tabs or apps. Stop and download it before leaving Notes.</p>
      <label><input type="checkbox" data-nr="consent" autocomplete="off">I have permission from everyone being recorded.</label>
      <label class="nr-option"><input type="checkbox" data-nr="live" autocomplete="off">Live transcript on this device</label>
      <p class="nr-support"></p>
    </div>
    <progress max="7200" value="0" aria-label="Recording time used" hidden></progress>
    <div class="nr-player" hidden>
      <audio controls preload="metadata" aria-label="Play recording"></audio>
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
    </div>
    <p class="nr-status" role="status" aria-atomic="true"></p>
    <div class="nr-controls">
      <button type="button" data-nr="cancel">Cancel</button>
      <button type="button" data-nr="start" class="nr-primary">Start recording</button>
      <button type="button" data-nr="pause">Pause</button>
      <button type="button" data-nr="stop" class="nr-stop">Stop recording</button>
      <button type="button" data-nr="mark">Insert timestamp</button>
      <button type="button" data-nr="download" class="nr-primary">Download audio</button>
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
  const clock=find('time'),meter=find('progress'),audio=find('audio'),draft=find('textarea')
  const reviewBar=find('.nr-review'),times=find('.nr-times'),seekHint=find('.nr-seek-hint')
  const support=find('.nr-support'),status=find('.nr-status'),confirmation=find('.nr-confirm')
  const supported=!!(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder)
  const speech=[window.SpeechRecognition,window.webkitSpeechRecognition].find(C=>
    typeof C==='function' && C.prototype && typeof C.available==='function' && 'processLocally' in C.prototype)
  const language=navigator.language||'en-US'
  const fallback='On-device transcription is unavailable here. Type or paste text into your note.'
  const labels={idle:'Audio note',setup:'Before recording',asking:'Waiting for microphone',
    recording:'Recording',paused:'Paused',finishing:'Finishing recording',ready:'Recording ready',unavailable:'Audio unavailable'}
  const initial=supported?'idle':'unavailable'
  let phase,disposed=false,take,probe,localReady=false
  draft.maxLength=maxText
  find('.nr-option').hidden=!speech
  function say(message){
    status.textContent=message
    if(message) announce?.(message)
  }
  function paint(next,focus){
    const move=focus && root.contains(document.activeElement)
    root.dataset.state=phase=next
    const active=phase==='recording'||phase==='paused',ready=phase==='ready'
    const review=ready && !confirmation.hidden
    find('.nr-title strong').textContent=labels[phase]
    find('.nr-hint').textContent=phase==='unavailable'?'Use a supported browser or type or paste text into your note.':
      phase==='asking'?'Allow audio access in your browser.':ready?'Download before closing this note.':
      phase==='paused'?'Microphone muted':'Up to 2 hours · 64 MiB'
    find('.nr-setup').hidden=phase!=='setup'
    clock.hidden=!active && !ready && phase!=='finishing'
    meter.hidden=!active
    find('.nr-player').hidden=!ready || !take.url
    el.record.hidden=phase!=='idle'
    el.cancel.hidden=phase!=='asking' && phase!=='setup'
    el.start.hidden=phase!=='setup'
    el.start.disabled=!el.consent.checked || !!probe
    el.pause.hidden=!active || !take.rec.pause || !take.rec.resume
    el.pause.textContent=phase==='paused'?'Resume':'Pause'
    el.stop.hidden=!active
    el.mark.hidden=!active && !(ready && take.url && !review)
    if(active) el.mark.disabled=false
    el.mark.title=ready?'Insert the current playback position':'Insert the current recording time'
    el.discard.hidden=!ready || review
    el.download.hidden=!ready || !take.url || review
    find('.nr-transcript').hidden=!(active && take.dictate || ready && (take.dictate || draft.value))
    el.insert.hidden=!ready || review
    draft.readOnly=!ready || review
    if(ready){
      updateInsert()
      updateReview()
    }
    if(move) focus.focus({preventScroll:true})
  }
  function setup(){
    localReady=el.consent.checked=el.live.checked=false
    support.textContent=speech?'Checks for an installed language pack ('+language+'). No downloads.':fallback
    say('')
    paint('setup',el.consent)
  }
  el.record.onclick=()=>{if(!disposed && phase==='idle') setup()}
  el.consent.onchange=()=>{if(phase==='setup') paint('setup')}
  function cancelProbe(){
    clearTimeout(probe?.timer)
    probe=null
  }
  el.live.onchange=async()=>{
    if(phase!=='setup' || !speech || disposed) return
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
    support.textContent=message||'Audio only. You can type or paste notes.'
    paint('setup')
    if(message) say(message===fallback?'Recording will use audio only.':'')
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
      say('Live transcription stopped. Audio continues. You can type or paste notes.')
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
    if(meter.value!==seconds){
      meter.value=seconds
      clock.textContent=stamp(seconds)
      clock.dateTime='PT'+seconds+'S'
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
    if(r.track) r.track.onended=null
    release(r.stream)
    r.stream=r.track=null
  }
  // Only successfully inserted timestamps from this take are jump targets.
  // A note may also contain unrelated times from older or pasted transcripts.
  function showTimes(r,selected){
    times.hidden=!r.marks.size
    el.timestamps.replaceChildren(...[...r.marks].sort((a,b)=>a-b).map(t=>new Option(stamp(t),String(t))))
    if(selected!==undefined) el.timestamps.value=String(selected)
  }
  const reviewing=()=>phase==='ready' && !disposed && take?.url && take.url===audio.src && confirmation.hidden
  function reachable(seconds,ranges=audio.seekable){
    if(!reviewing() || audio.error || !audio.readyState || !Number.isFinite(seconds) || seconds<0) return false
    for(let i=0;i<ranges?.length;i++){
      if(ranges.end(i)>ranges.start(i) && ranges.start(i)<=seconds && seconds<=ranges.end(i)) return true
    }
    return false
  }
  const earlier=()=>Math.max(0,audio.currentTime-10)
  function updateReview(){
    if(!take?.url || phase!=='ready') return
    const loaded=!!audio.readyState && !audio.error,ranges=audio.seekable
    const canJump=!!take.marks.size && reachable(Number(el.timestamps.value),ranges)
    const canRewind=audio.currentTime>0 && reachable(earlier(),ranges)
    const hint=audio.error?'Playback is unavailable here. Download the recording to play it on your device.':
      !loaded?'Waiting for audio details. You can still download this recording.':
      !ranges?.length?'Seeking is unavailable. Try playing the recording or download a copy.':
      take.marks.size && !canJump?'The selected timestamp is outside the available audio.':''
    // Native timeupdate may be the only signal that a range is now seekable.
    // Skip DOM writes until a control or its explanation actually changes.
    const speed=String(audio.playbackRate)
    const key=[loaded,canJump,canRewind,hint,confirmation.hidden].join('|')
    if(take.review===key && el.speed.value===speed) return
    take.review=key
    if(seekHint.textContent!==hint) seekHint.textContent=hint
    seekHint.hidden=!hint || !confirmation.hidden
    reviewBar.hidden=!!audio.error || !confirmation.hidden
    el.mark.disabled=!loaded
    el.back.disabled=!canRewind
    el.jump.disabled=!canJump
    el.speed.disabled=!loaded
    if(el.speed.value!==speed && Number.isFinite(audio.playbackRate)){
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
        audio.currentTime=seconds
        if(audio.seeking || Math.abs(audio.currentTime-seconds)<1){
          updateReview()
          return say((audio.seeking?'Seeking to ':'At ')+stamp(seconds)+'.')
        }
      }catch{}
    }
    updateReview()
    say('Couldn’t jump to that position. Try playing or downloading the audio.')
  }
  el.back.onclick=()=>seek(earlier())
  el.timestamps.onchange=updateReview
  el.jump.onclick=()=>{if(take?.marks.has(Number(el.timestamps.value))) seek(Number(el.timestamps.value))}
  el.speed.onchange=()=>{
    if(!reviewing() || audio.error || !audio.readyState) return
    const speed=Number(el.speed.value)
    try{audio.playbackRate=speed}catch{}
    if(audio.playbackRate!==speed) say('Playback speed couldn’t be changed in this browser.')
    updateReview()
  }
  audio.onloadedmetadata=audio.ondurationchange=audio.oncanplay=audio.onprogress=audio.onratechange=updateReview
  audio.onseeked=audio.ontimeupdate=updateReview
  function clear(message='',focus=el.record){
    cancelProbe()
    removal.disconnect()
    const r=take
    take=null
    if(r){
      unhook(r)
      if(r.rec && r.rec.state!=='inactive') try{r.rec.stop()}catch{}
      releaseInput(r)
      r.parts=[]
      r.marks.clear()
      el.timestamps.replaceChildren()
      if(r.url){
        audio.pause()
        audio.removeAttribute('src')
        audio.load()
        try{audio.playbackRate=1}catch{}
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
  function ready(r){
    if(take!==r || phase==='ready') return
    if(phase!=='finishing'){
      r.ms=elapsed(r)
      r.reason='Recording ended early. Check the audio before saving.'
    }
    unhook(r)
    releaseInput(r)
    const type=r.parts[0]?.type || r.rec.mimeType || 'application/octet-stream'
    if(r.bytes){
      r.url=URL.createObjectURL(new Blob(r.parts,{type}))
      r.name='Luma-audio-'+new Date().toISOString().slice(0,19).replaceAll(':','-')+'.'+extension(type)
      audio.src=r.url
      showTimes(r)
    }
    r.parts=[]
    r.rec=null
    if(!r.url && !draft.value) return clear('No audio was captured. Check microphone access and try again.')
    clock.textContent=stamp(r.ms/1000)
    clock.dateTime='PT'+Math.floor(r.ms/1000)+'S'
    paint('ready',r.url?audio:draft)
    say(!r.url?'No audio was captured. You can still review the draft transcript.':
      r.reason||'Microphone off. Play the recording or download a copy.')
  }
  function finish(r,reason=''){
    if(take!==r || !['recording','paused'].includes(phase)) return
    r.ms=elapsed(r)
    r.reason=reason
    paint('finishing',find('.nr-title strong'))
    r.wait=setTimeout(()=>ready(r),4000)
    try{if(r.rec.state!=='inactive') r.rec.stop()}catch{r.reason='Recording ended early. The audio may be incomplete.'}
    releaseInput(r)
  }
  el.start.onclick=async event=>{
    if(!event.isTrusted || disposed || phase!=='setup' || !root.isConnected || !el.consent.checked || probe) return
    const r=take={parts:[],bytes:0,ms:0,marks:new Set(),dictate:localReady && el.live.checked}
    removal.observe(document,{childList:true,subtree:true})
    try{
      // No asynchronous work between the permission gesture and this call.
      const requested=navigator.mediaDevices.getUserMedia({audio:true,video:false})
      say('')
      paint('asking',el.cancel)
      const stream=await requested
      if(take!==r || !root.isConnected || disposed){
        release(stream)
        if(take===r) clear()
        return
      }
      r.stream=stream
      r.track=stream.getAudioTracks()[0]
      if(!r.track || r.track.readyState==='ended') throw new Error()
      const rec=r.rec=new MediaRecorder(stream,{audioBitsPerSecond:64000})
      rec.ondataavailable=({data})=>{
        if(take!==r || !data?.size || r.full) return
        if(r.bytes+data.size>maxBytes){
          r.full=true
          const reason='The audio limit was reached. The last part could not be kept.'
          r.reason=reason
          finish(r,reason)
          return
        }
        r.parts.push(data)
        r.bytes+=data.size
        if(r.bytes===maxBytes) finish(r,'The audio limit was reached.')
      }
      rec.onstop=()=>ready(r)
      rec.onerror=()=>finish(r,'Recording was interrupted. Check the audio before saving.')
      r.track.onended=()=>finish(r,'The microphone disconnected. Check the recording.')
      rec.start(1000)
      clock.textContent='00:00'
      clock.dateTime='PT0S'
      meter.value=0
      r.start=performance.now()
      r.wall=Date.now()
      paint('recording',el.stop)
      r.interval=setInterval(()=>tick(r),500)
      say('Recording started.')
      dictate(r)
    }catch(error){
      if(take===r) clear(error?.name==='NotAllowedError'?'Microphone access was denied. Allow access to try again, or type or paste notes.':
        'Couldn’t start recording. Check the microphone or type or paste notes.')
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
        r.track.enabled=false
        endSpeech(r)
        clearInterval(r.interval)
        paint('paused')
        say('Recording paused.')
      }else{
        r.track.enabled=true
        r.rec.resume()
        r.start=performance.now()
        r.wall=Date.now()
        paint('recording')
        r.interval=setInterval(()=>tick(r),500)
        say('Recording resumed.')
        dictate(r)
      }
    }catch{finish(r,'Couldn’t change the microphone state. Check the recording.')}
  }
  function stop(){
    if(disposed) return
    if(phase==='asking'||phase==='setup') clear('',null)
    else if(take) finish(take)
  }
  el.stop.onclick=stop
  const selected=()=>draft.selectionStart!==draft.selectionEnd
  const excerpt=()=>selected()?draft.value.slice(draft.selectionStart,draft.selectionEnd).trim():draft.value.trim()
  function updateInsert(){
    const value=excerpt()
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
    if(!r || !['recording','paused'].includes(phase) && !(reviewing() && audio.readyState && !audio.error)) return
    const seconds=Math.floor(phase==='ready'?audio.currentTime:elapsed(r)/1000)
    if(!Number.isFinite(seconds) || seconds<0 || seconds>maxTime/1000) return
    if(!add('['+stamp(seconds)+']','Timestamp inserted.') || take!==r) return
    r.marks.add(seconds)
    if(phase==='ready'){
      showTimes(r,seconds)
      updateReview()
    }
  }
  el.download.onclick=()=>{
    if(phase!=='ready' || !take?.url || !confirmation.hidden) return
    const link=document.createElement('a')
    link.href=take.url
    link.download=take.name
    root.append(link)
    link.click()
    link.remove()
    say('Check your downloads before discarding the recording.')
  }
  audio.onerror=()=>{
    if(reviewing() && audio.error){
      updateReview()
      say('Audio playback failed.')
    }
  }
  el.discard.onclick=()=>{
    if(phase!=='ready' || !take) return
    audio.pause()
    confirmation.hidden=false
    paint('ready',el.keep)
  }
  el.keep.onclick=()=>{
    if(phase!=='ready') return
    confirmation.hidden=true
    paint('ready',el.discard)
  }
  el.confirm.onclick=()=>{if(phase==='ready' && !confirmation.hidden) clear('Recording discarded.')}
  const leave=()=>clear('',null)
  const check=()=>{if(take) tick(take)}
  const removal=new MutationObserver(()=>{if(!root.isConnected) dispose()})
  function dispose(){
    if(disposed) return
    disposed=true
    removal.disconnect()
    window.removeEventListener('pagehide',leave)
    document.removeEventListener('visibilitychange',check)
    clear()
    root.remove()
    mounted.delete(host)
  }
  const controls={dispose,stop,get busy(){return !!take}}
  mounted.set(host,controls)
  host.append(root)
  paint(initial)
  window.addEventListener('pagehide',leave)
  document.addEventListener('visibilitychange',check)
  return controls
}
