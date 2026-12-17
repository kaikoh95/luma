// File bytes stay out of rich text, writing requests and the clipboard.
// A user can review a local text excerpt before sending it to Writing tools.
// Keep only one transfer in memory per notebook view.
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
const media=mime=>/^(image\/(png|gif|jpeg|webp)|audio\/(wav|mpeg|mp4|ogg|webm)|video\/(mp4|webm))$/.test(mime)
const invalid='Couldn’t verify the attachment. Reopen the note and try again.'
const maxExcerpt=64000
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

export function noteAttachments(host,{list,request,limits,checkpoint,lock,blocked,place,ask,onActivity}){
  const urls=new Set()
  let active=true,busy=false,cancelled=false
  const live=()=>active && host.isConnected
  const check=()=>{if(!live() || cancelled) throw Error('Transfer cancelled.')}
  const release=()=>{for(const url of urls) URL.revokeObjectURL(url);urls.clear()}
  function blob(data,type){
    const url=URL.createObjectURL(new Blob([data],{type}))
    urls.add(url)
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
    const valid=()=>live() && list().some(item=>item.id===id && item.fingerprint===fingerprint && item.name===name)
    if(!valid()) throw Error(invalid)
    if(busy || blocked?.()) throw Error('Finish the current transfer before selecting another file.')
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
    link.href=blob(data,'application/octet-stream')
    link.dataset.noteFile=file.id
    link.download=file.name
    load.replaceWith(link)
    if(media(file.mime)){
      const tag=file.mime.startsWith('image/')?'img':file.mime.split('/')[0]
      const preview=element(tag,'preview')
      if(tag==='img') preview.alt=file.name
      else preview.controls=true
      preview.onerror=()=>preview.remove()
      preview.src=blob(data,file.mime)
      row.append(preview)
    }
    link.focus({preventScroll:true})
  }
  function render(){
    release()
    rows.replaceChildren()
    const entries=[]
    for(const file of list()){
      const row=element('div','row'),name=element('span','name',file.name)
      name.dir='auto'
      const load=button('load',media(file.mime)?'Preview':'Load file',()=>transfer(false,()=>read(file,load,row)))
      row.append(name,element('small','size',size(file.size)),load)
      if(ask){
        const action=button('ask','Ask AI',async event=>{
          if(busy || blocked?.()) return
          let selection
          try{selection=await excerpt(file)}catch{return} // Transfer errors appear in the file status.
          if(selection?.valid()) ask(selection,event)
        })
        action.setAttribute('aria-label','Ask AI about '+file.name)
        row.append(action)
      }
      if(limits){
        const remove=button('remove','Remove',()=>{
          const confirm=button('confirm','Remove file?',()=>transfer(true,async()=>{
            await request({action:'remove',fileId:file.id})
            if(live()) render()
          }))
          const keep=button('keep','Keep',()=>{confirm.replaceWith(remove);keep.remove();remove.focus()})
          remove.replaceWith(confirm,keep)
          keep.focus()
        })
        remove.ariaLabel='Remove '+file.name
        row.append(remove)
      }
      rows.append(row)
      entries.push({file,row})
    }
    host.hidden=!entries.length && notice.hidden
    place?.(entries)
  }
  async function upload(file,anchor){
    const {name,size,type:mime}=file
    const fileId=crypto.randomUUID()
    try{
      for(let offset=0;offset<size;){
        check()
        const end=Math.min(size,offset+limits.chunkSize)
        progress(file,offset)
        const bytes=encode(await file.slice(offset,end).arrayBuffer())
        check()
        cancel.hidden=end===size
        const reply=await request({action:'write',fileId,offset,bytes,...(offset?{}:{name,size,mime}),
          ...(!offset && limits.anchors && anchor!==undefined?{anchor}:{})})
        if(reply.fileId!==fileId || reply.offset!==end || (end===size && !reply.saved)) throw Error(invalid)
        offset=end
      }
      if(live()) render()
    }catch(error){
      if(live()) await request({action:'cancel',fileId}).catch(()=>{})
      throw error
    }
  }
  function add(files,anchor){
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
    return transfer(true,async()=>{for(const file of files) await upload(file,anchor)})
  }
  render()
  return {add,excerpt,get busy(){return busy},get failed(){return status.classList.contains('nf-error')},dispose(){active=false;release()}}
}
