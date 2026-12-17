// File bytes never enter the rich text, writing preview or clipboard.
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

export function noteAttachments(host,{list,request,limits,checkpoint,lock,blocked,place}){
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
  async function transfer(mutate,work){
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
      await work()
      notice.hidden=true
    }catch(error){
      status.classList.add('nf-error')
      status.textContent=error.message||'Check your connection and try again.'
      cancel.hidden=true
    }finally{
      busy=false
      rows.inert=false
      if(mutate && live()) lock(false)
      host.hidden=!list().length && notice.hidden
    }
  }
  async function read(file,load,row){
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
  return {add,dispose(){active=false;release()}}
}
