// File bytes stay out of rich text, writing requests and the clipboard.
// A user can review a local text excerpt before sending it to Writing tools.
// Keep only one transfer in memory per notebook view.
import {toClipboard} from './note-clipboard.js'

const element=(tag,name,text)=>Object.assign(document.createElement(tag),{className:'nf-'+name,textContent:text||''})
const button=(name,text,onclick)=>Object.assign(element('button',name,text),{type:'button',onclick})
const size=n=>n<1024?n+' B':n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB'
const encode=buffer=>{
  const data=new Uint8Array(buffer)
  let raw=''
  for(let i=0;i<data.length;i+=16384) raw+=String.fromCharCode(...data.subarray(i,i+16384))
  return btoa(raw).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
const decode=data=>Uint8Array.from(atob(data.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
const media=mime=>/^(image\/(png|gif|jpeg|webp)|audio\/(wav|x-wav|mpeg|mp4|x-m4a|ogg|webm|flac)|video\/(mp4|webm|quicktime|ogg))$/.test(mime)
const invalid='Couldn’t verify the attachment. Reopen the note and try again.'
const maxExcerpt=64000
const playable=mime=>media(mime) && /^(audio|video)\//.test(mime)
// A press on one of these is for the control, and selects nothing.
const controls='button,a,input,select,textarea,summary,audio,video,.nf-transcript,.luma-player'
// The words for the state of a transcript (Contract 5.12). A text that is there needs none.
const heard={queued:'Waiting to transcribe',running:'Transcribing…',none:'No speech was heard',
  unsupported:'Transcription is not available',failed:'Transcription failed',cancelled:'Transcription cancelled'}
const plain=file=>file.mime.startsWith('text/') ||
  /\.(txt|md|markdown|csv|tsv|log|jsonl?|xml|html?|css|jsx?|tsx?|py|sh|sql|ya?ml|toml|vtt|srt|tex|rst|ini|go|rs|swift|java|rb|c|cpp|h)$/i.test(file.name)
const pdf=file=>file.mime==='application/pdf' || /\.pdf$/i.test(file.name)

// Read text layers in the same local reader as the workspace file viewer.
// Bound both page count and editable text, including for scanned documents.
async function pdfText(data,check){
  const lib=await import('/pdf-core.js')
  check()
  lib.GlobalWorkerOptions.workerSrc='/pdf-worker.js'
  const loading=lib.getDocument({data,isEvalSupported:false,useWasm:false,disableFontFace:true,
    useSystemFonts:false,useWorkerFetch:false,enableXfa:false,maxImageSize:16000000,stopAtErrors:true})
  try{
    const doc=await loading.promise
    let text='',page=0
    while(page<Math.min(100,doc.numPages) && text.length<maxExcerpt){
      check()
      const sheet=await doc.getPage(++page)
      const {items}=await sheet.getTextContent()
      for(const item of items){
        if(item.str) text+=item.str+(item.hasEOL?'\n':' ')
        if(text.length>maxExcerpt) break
      }
      sheet.cleanup()
      text+='\n'
    }
    return {text,partial:page<doc.numPages}
  }finally{await loading.destroy().catch(()=>{})}
}

// Four options of v1, each off by default (Contract 5.11, THE EDITOR):
//   blocks, with workspace and onSelect(id|null): a file is selected like text
//   player: createPlayer of media-player.js
//   speech: {state(id), request(id,{language,again}), cancel(id), accept(id,'theirs'|'mine'), edit(id,{base,text})}
export function noteAttachments(host,{list,request,limits,checkpoint,lock,blocked,place,ask,onActivity,
  blocks:selectable,workspace,onSelect,player,speech}){
  const blocks=new Map()
  const fresh=!!(selectable || player || speech)
  let picked=null
  let active=true,busy=false,cancelled=false
  const live=()=>active && host.isConnected
  const check=()=>{if(!live() || cancelled) throw Error('Transfer cancelled.')}
  function release(id,state){
    state.removed=true
    state.close?.()
    state.player?.dispose()
    if(picked===id) picked=null
    for(const url of state.urls) URL.revokeObjectURL(url)
    state.row.remove()
    blocks.delete(id)
  }
  function blob(row,data,type){
    const url=URL.createObjectURL(new Blob([data],{type}))
    blocks.get(row.dataset.fileId).urls.push(url)
    return url
  }
  const rows=element('div','rows'),notice=element('div','notice'),status=element('span','status')
  const cancel=button('cancel','Cancel',()=>{cancelled=true;cancel.disabled=true})
  status.setAttribute('role','status')
  notice.append(status,cancel)
  notice.hidden=true
  host.append(rows,notice)
  const progress=(file,n)=>{
    status.textContent=file.name+' · '+Math.floor(100*n/file.size)+'%'
    cancel.hidden=n>=file.size
  }
  async function transfer(mutate,work,propagate=false){
    if(!live() || busy || blocked?.()) return
    busy=true
    cancelled=false
    notice.hidden=cancel.disabled=cancel.hidden=false
    rows.inert=true
    status.textContent=mutate?'Saving note…':'Loading file…'
    status.classList.remove('nf-error')
    host.hidden=false
    try{
      if(mutate) await checkpoint()
      check()
      const result=await work()
      notice.hidden=true
      return result
    }catch(error){
      status.classList.add('nf-error')
      status.textContent=error.message||'Check your connection and try again.'
      cancel.hidden=true
      if(propagate) throw error
    }finally{
      busy=false
      rows.inert=false
      if(mutate && live()) lock(false)
      host.hidden=!list().length && notice.hidden
      if(live()) onActivity?.()
    }
  }
  async function verifiedBytes(file){
    if(!Number.isSafeInteger(file.size) || file.size<=0 || file.size>32*1024*1024) throw Error(invalid)
    const data=new Uint8Array(file.size)
    for(let offset=0;offset<data.length;){
      progress(file,offset)
      const chunk=await request({action:'read',fileId:file.id,offset})
      check()
      if(chunk.id!==file.id || chunk.offset!==offset || !chunk.bytes) throw Error(invalid)
      const bytes=decode(chunk.bytes)
      if(!bytes.length || offset+bytes.length>data.length) throw Error(invalid)
      data.set(bytes,offset)
      offset+=bytes.length
    }
    const hash=await crypto.subtle.digest('SHA-256',data)
    check()
    if(Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')!==file.fingerprint) throw Error(invalid)
    return data
  }
  async function excerpt(file){
    const {id,fingerprint,name,mime}=file
    const valid=()=>live() && list().some(item=>item.id===id && item.fingerprint===fingerprint && item.name===name && item.transcript===file.transcript)
    if(!valid()) throw Error(invalid)
    if(busy || blocked?.()) throw Error('Finish the current transfer before selecting another file.')
    if(speech && /^(audio|video)$/.test(file.kind)){
      const now=await speech.state(id)
      if(!valid()) throw Error(invalid)
      if(now?.transcript) return {text:now.transcript,label:'Recording transcript · '+name,valid}
    }
    if(file.transcript) return transfer(false,async()=>{
      const {text}=await request({action:'transcript',fileId:id,revision:file.transcript})
      check()
      return {text,label:'Recording transcript · '+name,valid}
    },true)
    if(!plain(file) && !pdf(file)){
      const recording=/^(audio|video)\//.test(mime)
      return {label:recording?'Recording details only · Add a transcript to discuss speech':'File details only · Add a description to discuss content',
        text:'File details only\n'+name+'\n'+mime+' · '+size(file.size),valid}
    }
    return transfer(false,async()=>{
      const data=await verifiedBytes(file)
      status.textContent='Reading text…'
      let text,partial
      try{
        if(pdf(file)) ({text,partial}=await pdfText(data,check))
        else text=new TextDecoder('utf-8',{fatal:true}).decode(data)
      }catch{
        check()
        throw Error('Couldn’t read this file as text. Paste a passage into the note to ask about it.')
      }
      check()
      if(!valid()) throw Error(invalid)
      if(!text.trim() || /[\u0000-\u0008\u000b\u000e-\u001f]/.test(text)) throw Error('No readable text found. Paste a passage to ask about it.')
      partial||=text.length>maxExcerpt
      text=text.slice(0,maxExcerpt).replace(/\f/g,'\n').replace(/\r\n?/g,'\n').replace(/[\uD800-\uDBFF]$/,'').trim()
      return {label:(partial?'File excerpt · ':'File · ')+name,text,valid}
    },true)
  }
  async function read(file,load,row){
    const data=await verifiedBytes(file)
    const link=element('a','download','Download')
    link.href=blob(row,data,'application/octet-stream')
    link.dataset.noteFile=file.id
    link.download=file.name
    load.replaceWith(link)
    if(player && playable(file.mime)){
      const state=blocks.get(file.id)
      state.player=player({kind:file.mime.startsWith('video/')?'video':'audio',label:file.name,
        source:new Blob([data],{type:file.mime}),duration:file.duration??null})
      row.append(state.player.element)
    }else if(media(file.mime)){
      const tag=file.mime.startsWith('image/')?'img':file.mime.split('/')[0]
      const preview=element(tag,'preview')
      if(tag==='img') preview.alt=file.name
      else preview.controls=preview.playsInline=true
      preview.onerror=()=>preview.remove()
      preview.src=blob(row,data,file.mime)
      row.append(preview)
    }
    link.focus({preventScroll:true})
  }
  // Keep each player and its unsaved transcript alive while sibling blocks change.
  function transcriptBlock(row,file,state){
    const panel=element('details','transcript'),title=element('summary','heading','Transcript')
    const message=element('span','feedback'),field=element('textarea','speech')
    const actions=element('div','actions')
    message.setAttribute('role','status')
    field.rows=4
    field.dir='auto'
    field.ariaLabel='Transcript for '+file.name
    field.placeholder='Type or paste a transcript'
    field.readOnly=!limits
    const valid=()=>live() && !state.removed
    let loaded=false,loading=false,original='',job,working=false
    function update(){
      state.dirty=working || field.value!==original
      field.disabled=!loaded || working
      save.disabled=!loaded || working || field.value===original
      generate.hidden=!limits?.speech || working || !loaded || !!field.value
      stop.hidden=!working
      onActivity?.()
    }
    const save=button('save','Save transcript',()=>transfer(true,async()=>{
      const text=field.value
      const result=await request({action:'saveTranscript',fileId:file.id,text})
      if(!result.saved) throw Error(invalid)
      original=text
      message.textContent='Saved'
      update()
    }))
    function cancelSpeech(){
      working=false
      if(job) request({action:'cancelSpeech',fileId:file.id,jobId:job}).catch(()=>{})
      job=undefined
    }
    state.close=cancelSpeech
    const stop=button('stop','Cancel transcription',()=>{cancelSpeech();message.textContent='Cancelled';update()})
    let generation=0
    const generate=button('generate','Transcribe on Mac',async()=>{
      if(working) return
      const run=++generation
      working=true
      message.textContent='Transcribing on the coordinator…'
      update()
      stop.disabled=true
      try{
        const {jobId}=await request({action:'transcribe',fileId:file.id,language:navigator.language||'en-US'})
        job=jobId
        if(!valid()) return cancelSpeech()
        stop.disabled=false
        let misses=0
        for(let i=0;i<450;i++){
          await new Promise(resolve=>setTimeout(resolve,i<3?800:2000))
          if(!valid() || job!==jobId) return
          let result
          try{
            result=await request({action:'speechStatus',fileId:file.id,jobId})
            misses=0
          }catch(error){
            if(job!==jobId || !valid()) return
            if(++misses>4 || error.status===404) throw error
            message.textContent='Reconnecting to the Mac…'
            continue
          }
          if(job!==jobId || !valid()) return
          if(!result.done){message.textContent='Transcribing on the coordinator…';continue}
          if(result.error) throw Error(result.error)
          field.value=result.text
          message.textContent='Review before saving.'
          return
        }
        throw Error('Transcription timed out.')
      }catch(error){if(run===generation && working) message.textContent=error.message}
      finally{if(run===generation){cancelSpeech();if(valid()) update()}}
    })
    field.oninput=()=>{message.textContent='';update()}
    panel.ontoggle=async()=>{
      if(!panel.open || loaded || loading) return
      loading=true
      try{
        if(file.transcript){
          message.textContent='Loading…'
          const {text}=await request({action:'transcript',fileId:file.id,revision:file.transcript})
          original=field.value=text
        }
        message.textContent=''
        loaded=true
      }catch(error){message.textContent=error.message}
      finally{loading=false;update()}
    }
    if(limits) actions.append(generate,stop,save)
    actions.append(message)
    panel.append(title,field,actions)
    row.append(panel)
    update()
  }
  function speechBlock(row,file,state){
    const id=file.id
    const panel=element('details','transcript'),title=element('summary','heading','Transcript')
    const message=element('span','feedback'),field=element('textarea','speech')
    const actions=element('div','actions'),proposal=element('div','proposal'),compared=element('div','compared')
    message.setAttribute('role','status')
    field.rows=4
    field.dir='auto'
    field.ariaLabel='Transcript for '+file.name
    field.placeholder='Type or paste a transcript'
    field.readOnly=!limits
    proposal.hidden=compared.hidden=true
    const valid=()=>live() && !state.removed
    // original is the text that the field was filled with, and base its sha: an edit names the text it was made on.
    let now,original='',base=null,loaded=false,working=false,turn=0,revision=file.revision,word=file.speech
    const silent=file.sound===false
    function paint(note){
      const status=now?.state??word
      title.textContent='Transcript'+(heard[status]?' · '+heard[status]:'')
      message.textContent=note??(silent?'This recording has no sound.':heard[status]??'')
      field.disabled=!loaded
      save.disabled=!loaded || working || field.value===original
      stop.hidden=!loaded || !['queued','running'].includes(status)
      retry.hidden=!loaded || silent || !['unsupported','failed','cancelled'].includes(status)
      again.hidden=!loaded || silent || !['ready','none'].includes(status)
      proposal.hidden=!now?.proposal
      if(!now?.proposal) compared.hidden=true
      for(const item of [stop,retry,again,theirs,mine]) item.disabled=working
      state.dirty=field.value!==original
      onActivity?.()
    }
    async function refresh(note){
      const run=++turn
      try{
        const next=await speech.state(id)
        if(!valid() || run!==turn) return
        if(!next?.ok) throw Error('unread')
        now=next
        loaded=true
        const text=next.transcript??''
        // Words that are being typed stay, whatever came in meanwhile.
        if(field.value===original || field.value===text){original=field.value=text;base=next.sha??null}
        mineText.textContent=field.value
        theirText.textContent=next.proposal?.text??''
        paint(note)
      }catch{
        if(valid() && run===turn) paint('The transcript could not be read.')
      }
    }
    async function act(work){
      if(working) return
      working=true
      paint()
      let note,failed=false
      try{
        const answer=await work()
        if(answer?.ok===false) failed=true
        else note=answer?.note
      }catch{failed=true}
      working=false
      if(!valid()) return
      if(failed) return paint('That did not work. Try again.')
      await refresh(note)
    }
    const language=()=>globalThis.navigator?.language||null
    const stop=button('stop','Cancel transcription',()=>act(()=>speech.cancel(id)))
    const retry=button('retry','Try again',()=>act(()=>speech.request(id,{language:language(),again:false})))
    const again=button('again','Transcribe again',()=>act(()=>speech.request(id,{language:language(),again:true})))
    const save=button('save','Save transcript',()=>act(async()=>{
      const text=field.value
      const answer=await speech.edit(id,{base,text})
      if(answer?.ok===false) return answer
      if(answer?.outcome==='held') return {note:'Another change came first. Your words are kept for you to choose.'}
      original=text
      return {note:'Saved'}
    }))
    const compare=button('compare','Compare',()=>{
      mineText.textContent=field.value
      compared.hidden=!compared.hidden
    })
    const theirs=button('theirs','Use the new one',()=>act(async()=>{
      const answer=await speech.accept(id,'theirs')
      // The person chose the new words over what stands in the field. A refusal leaves it as it was.
      if(answer?.ok!==false) field.value=original
      return answer
    }))
    const mine=button('mine','Keep mine',()=>act(()=>speech.accept(id,'mine')))
    const side=label=>{
      const box=element('div','side'),text=element('p','text')
      text.dir='auto'
      box.append(element('strong','label',label),text)
      compared.append(box)
      return text
    }
    const mineText=side('Yours'),theirText=side('New')
    proposal.append(element('span','offer','A new transcript is ready.'),compare,theirs,mine,compared)
    field.oninput=()=>paint('')
    panel.ontoggle=()=>panel.open && !loaded?refresh():undefined
    // The list says that the row moved on: an open panel reads it again.
    state.sync=next=>{
      if(next.revision===revision && next.speech===word) return
      revision=next.revision
      word=next.speech
      if(loaded) return refresh()
      paint()
    }
    if(limits) actions.append(stop,retry,again,save)
    else for(const item of [stop,retry,again,save,proposal]) item.remove()
    actions.append(message)
    panel.append(title,field,actions)
    if(limits) panel.append(proposal)
    row.append(panel)
    paint()
  }
  function paintPicked(){
    for(const [id,{row}] of blocks){
      if(id===picked){
        row.setAttribute('data-note-selected','')
        row.setAttribute('aria-current','true')
      }else{
        row.removeAttribute('data-note-selected')
        row.removeAttribute('aria-current')
      }
    }
  }
  function select(id){
    picked=blocks.has(id)?id:null
    paintPicked()
  }
  const choose=id=>{select(id);onSelect?.(picked)}
  // Selecting never plays and loads nothing. Copy carries the file alone, in the form of note-clipboard.js.
  function selectBlock(row,file){
    const id=file.id
    row.tabIndex=0
    row.setAttribute('role','group')
    row.setAttribute('aria-label',(/^(audio|video)$/.test(file.kind)?'Recording ':'File ')+file.name)
    row.addEventListener('click',event=>{if(!event.target.closest(controls)) choose(id)})
    row.addEventListener('keydown',event=>{
      if(event.target!==row) return
      if(event.key==='Enter' || event.key===' '){event.preventDefault();choose(id)}
      else if(event.key==='Escape' && picked===id){event.preventDefault();choose(null)}
    })
    row.addEventListener('copy',event=>{
      if(event.target!==row || picked!==id) return
      event.preventDefault()
      const {html,luma}=toClipboard({text:'',from:0,to:0,workspace:workspace??null,
        files:[{id,anchor:0,kind:file.kind??'file',name:file.name}]})
      event.clipboardData.setData('text/plain',file.name)
      event.clipboardData.setData('text/html',html)
      event.clipboardData.setData('web application/x-luma-note',luma)
    })
  }
  function selected(){
    const file=list().find(item=>item.id===picked)
    if(file) return {key:picked,read:()=>excerpt(file)}
  }
  // A time link of Contract 5.12: a REFERENCE of kind media with sub t=<milliseconds>. It seeks and never plays.
  async function open(reference){
    const at=/^t=(\d{1,12})$/.exec(reference?.sub??'')
    const state=reference?.kind==='media' && blocks.get(reference.id)
    if(!player || !at || !state) return false
    if(!state.player) await state.load?.()
    if(!state.player) return false
    state.player.seek(Number(at[1])/1000)
    state.row.scrollIntoView({block:'nearest'})
    return true
  }
  function render(){
    for(const [id,state] of blocks) if(!list().some(file=>file.id===id)) release(id,state)
    const entries=[]
    for(const file of list()){
      const previous=blocks.get(file.id)
      if(previous){previous.sync?.(file);entries.push({file,row:previous.row});continue}
      const row=element('div','row'),name=element('span','name',file.name)
      name.dir='auto'
      const load=button('load',media(file.mime)?'Preview':'Load file',()=>state.load())
      const state={row,urls:[]}
      state.load=()=>transfer(false,()=>read(file,load,row))
      blocks.set(file.id,state)
      row.dataset.fileId=file.id
      const recording=['audio','video'].includes(file.kind)
      const duration=file.duration?Math.floor(file.duration/60)+':'+String(file.duration%60).padStart(2,'0')+' · ':''
      if(recording) row.append(element('span','kind',file.kind==='audio'?'Audio':file.sound===false?'Video only':'Video'))
      row.append(name,element('small','size',duration+size(file.size)),load)
      if(ask){
        const action=button('ask','Ask AI',async event=>{
          if(busy || blocked?.()) return
          let selection
          try{selection=await excerpt(list().find(item=>item.id===file.id))}catch{return} // Transfer errors appear in the file status.
          if(selection?.valid()) ask(selection,event)
        })
        action.setAttribute('aria-label','Ask AI about '+file.name)
        row.append(action)
      }
      if(limits){
        // A recording is deleted by its own act: no edit of the text takes it away.
        const own=fresh && recording
        const remove=button('remove',own?'Delete recording':'Remove',()=>{
          const confirm=button('confirm',own?'Delete recording?':'Remove file?',()=>transfer(true,async()=>{
            await request({action:'remove',fileId:file.id})
            if(live()) render()
          }))
          const keep=button('keep','Keep',()=>{confirm.replaceWith(remove);keep.remove();remove.focus()})
          remove.replaceWith(confirm,keep)
          keep.focus()
        })
        remove.ariaLabel=(own?'Delete recording ':'Remove ')+file.name
        row.append(remove)
      }
      if(speech){if(recording) speechBlock(row,file,state)}
      else if(recording && file.sound!==false && (limits?.recordings || file.transcript)) transcriptBlock(row,file,state)
      if(selectable) selectBlock(row,file)
      rows.append(row)
      entries.push({file,row})
    }
    paintPicked()
    host.hidden=!entries.length && notice.hidden
    place?.(entries)
  }
  async function upload(file,anchor,recording){
    const {name,size,type:mime}=file
    const {fileId=crypto.randomUUID(),resume:retry,...metadata}=recording||{}
    let offset=0,retries=0
    const resume=async()=>{
      const result=await request({action:'uploadStatus',fileId})
      if(result.fileId!==fileId || !Number.isSafeInteger(result.offset) || result.offset<0 ||
          result.offset>size || (result.offset===size && !result.saved)) throw Error(invalid)
      offset=result.offset
    }
    try{
      if(retry) await resume()
      while(offset<size){
        check()
        // Reserve envelope space for the first packet's optional transcript.
        const end=Math.min(size,offset+(!offset && metadata.text?Math.min(limits.chunkSize,192*1024):limits.chunkSize))
        progress(file,offset)
        const bytes=encode(await file.slice(offset,end).arrayBuffer())
        check()
        cancel.hidden=end===size
        let reply
        try{
          reply=await request({action:'write',fileId,offset,bytes,...(offset?{}:{name,size,mime}),
            ...(!offset && recording?{recording:metadata}:{}),
            ...(!offset && limits.anchors && anchor!==undefined?{anchor}:{})})
        }catch(error){
          if(!recording || cancelled || retries>=3 || error.status>=400 && error.status<500 && error.status!==429) throw error
          status.textContent='Checking recording progress…'
          await new Promise(resolve=>setTimeout(resolve,500*2**retries++))
          check()
          await resume()
          continue
        }
        if(reply.fileId!==fileId || reply.offset!==end || (end===size && !reply.saved)) throw Error(invalid)
        offset=end
      }
      if(live()) render()
    }catch(error){
      if(live() && (!recording || cancelled)) await request({action:'cancel',fileId}).catch(()=>{})
      throw error
    }
  }
  function add(files,anchor,recording){
    if(!files.length || !limits || busy || blocked()) return
    const error=list().length+files.length>limits.maxFiles?'Attach up to '+limits.maxFiles+' files per note.':
      files.some(f=>!f.size || f.size>limits.maxFile)?'Choose non-empty files up to '+size(limits.maxFile)+' each.':''
    if(error){
      host.hidden=notice.hidden=false
      cancel.hidden=true
      status.classList.add('nf-error')
      status.textContent=error
      return
    }
    return transfer(true,async()=>{for(const file of files) await upload(file,anchor,limits.recordings?recording:undefined);return true})
  }
  render()
  return {add,excerpt,render,select,selected,open,get dirty(){return [...blocks.values()].some(state=>state.dirty)},get busy(){return busy},get failed(){return status.classList.contains('nf-error')},dispose(){active=false;for(const [id,state] of blocks) release(id,state)}}
}
