// A temporary, viewer-only workspace. The file, its title and playback
// position never enter a message, Agent prompt, transcript or local storage.
const types=/^(?:application\/pdf|image\/(?:png|jpeg|gif|webp)|audio\/(?:mpeg|mp4|x-m4a|wav|x-wav|ogg|flac|webm)|video\/(?:mp4|quicktime|webm|ogg))$/
// Only choose from built-in renderers. Unknown file types get a metadata
// card. Content, links and model output cannot select an executable viewer.
function displayKind(name,mime){
  if(types.test(mime)) return mime==='application/pdf'?'pdf':mime.split('/')[0]
  if(mime==='text/csv' || /[.](csv|json)$/i.test(name) || mime==='application/json') return 'table'
  if(mime==='text/markdown' || /[.](md|markdown)$/i.test(name)) return 'markdown'
  if(mime==='text/plain' || /[.](txt|log|css|html|xml|ts|jsx?|tsx|py|sh|sql|yaml|yml|toml)$/i.test(name)) return 'text'
  return 'file'
}
const fileName=name=>typeof name==='string' && name.length>0 && name.length<=240 && !/[\\/\p{C}]/u.test(name)
const valid=c=>c && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(c.id) && typeof c.mime==='string' && displayKind(c.name,c.mime)!=='file' &&
  fileName(c.name) && Number.isSafeInteger(c.size) && c.size>0 && /^[a-f0-9]{64}$/.test(c.fingerprint)
const size=n=>n<1024? n+' B':n<1048576?Math.ceil(n/1024)+' KiB':(n/1048576).toFixed(1)+' MiB'
function el(tag,text,cls){
  const node=document.createElement(tag)
  if(text) node.textContent=text
  if(cls) node.className=cls
  return node
}
function button(label,fn){
  const b=el('button',label)
  b.type='button'
  b.onclick=fn
  return b
}
async function check(clip,blob){
  if(!(blob instanceof Blob) || blob.size!==clip.size) throw Error()
  const bytes=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())
  if(Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')!==clip.fingerprint) throw Error()
}

// Render only the current page, with no form actions, links, embedded viewers,
// scripting or external fonts. The heavy reader loads on the first PDF only.
async function pdf(blob,stage,controls,report,valid,dispose){
  const [lib,data]=await Promise.all([import('/pdf-core.js'),blob.arrayBuffer()])
  if(!valid()) return
  lib.GlobalWorkerOptions.workerSrc='/pdf-worker.js'
  let rendering,page=1,serial=0,zoom=1,doc
  const loading=lib.getDocument({data,isEvalSupported:false,useWasm:false,disableFontFace:true,
    useSystemFonts:false,useWorkerFetch:false,enableXfa:false,maxImageSize:16000000,stopAtErrors:true})
  dispose(()=>{
    serial++
    rendering?.cancel()
    loading.destroy().catch(()=>{})
  })
  doc=await loading.promise
  if(!valid()) return
  const text=button('Read text',()=>{
    textOnly=!textOnly
    text.textContent=textOnly?'Page view':'Read text'
    scale.hidden=textOnly
    show(page)
  })
  let textOnly=false
  const prev=button('Previous',()=>show(page-1)),next=button('Next',()=>show(page+1))
  const count=el('span'),scale=button('Zoom in',()=>{
    zoom=zoom===1?1.75:1
    scale.textContent=zoom===1?'Zoom in':'Fit page'
    show(page)
  })
  controls.append(prev,count,next,scale,text)
  const viewport=el('div',null,'wp-paper')
  viewport.tabIndex=0
  stage.replaceChildren(viewport)
  async function show(n){
    if(n<1 || n>doc.numPages || !valid()) return
    const id=++serial,live=()=>valid() && id===serial
    rendering?.cancel()
    page=n
    prev.disabled=n===1
    next.disabled=n===doc.numPages
    count.textContent=page+' / '+doc.numPages
    report('Loading page '+page+'…')
    const canvas=el('canvas')
    let p
    try{
      p=await doc.getPage(page)
      if(!live()) return
      if(textOnly){
        const content=await p.getTextContent()
        if(!live()) return
        const lines=[]
        let length=0
        for(const item of content.items){
          if(!item.str) continue
          length+=item.str.length
          if(length>160000){lines.push('…');break}
          lines.push(item.str+(item.hasEOL?'\n':' '))
        }
        viewport.classList.remove('zoomed')
        viewport.replaceChildren(el('pre',lines.join('')||'This page has no readable text.','wp-text'))
        viewport.scrollTop=viewport.scrollLeft=0
        report('Page '+page+' of '+doc.numPages)
        return
      }
      const base=p.getViewport({scale:1})
      const ratio=Math.min(4,2000*zoom/Math.max(base.width,base.height))
      const view=p.getViewport({scale:ratio})
      if(!Number.isFinite(view.width+view.height) || Math.min(view.width,view.height)<1 || view.width*view.height>13000000) throw Error()
      canvas.width=Math.ceil(view.width)
      canvas.height=Math.ceil(view.height)
      canvas.setAttribute('role','img')
      canvas.setAttribute('aria-label','Page '+page+' of '+doc.numPages)
      rendering=p.render({canvas,viewport:view,annotationMode:lib.AnnotationMode.DISABLE})
      await rendering.promise
      if(!live()) return
      viewport.classList.toggle('zoomed',zoom!==1)
      viewport.replaceChildren(canvas)
      viewport.scrollTop=viewport.scrollLeft=0
      report('Page '+page+' of '+doc.numPages)
    }catch{
      if(live()){
        viewport.replaceChildren()
        report('Couldn’t display this page. Open the original in a PDF reader.')
      }
    }finally{p?.cleanup()}
  }
  await show(1)
}

// A page with one preview names it by ID. A view that has its own hands over its section and its button, and with
// no list it offers files of this device alone.
export function workPreview({scope,list,read,verified=false,root=document.getElementById('work-preview'),
  opener=document.getElementById('preview-open')}){
  const files=opener.id&&document.querySelector('[aria-controls="chat-file-menu"]')
  const card=el('section',null,'wp-card'),header=el('div',null,'wp-head')
  const title=el('bdi'),kind=el('span',null,'wp-badge'),detail=el('span',null,'wp-meta')
  const stage=el('div',null,'wp-stage'),foot=el('div',null,'wp-foot')
  const status=el('span'),tools=el('div',null,'wp-paging')
  status.setAttribute('role','status')
  const more=button('Expand',expand),back=button('Choose another',choose),exit=button('Close',()=>close(true))
  exit.setAttribute('aria-label','Close preview')
  const modal=el('dialog',null,'wp-dialog')
  modal.setAttribute('aria-label','Expanded preview')
  modal.oncancel=e=>{e.preventDefault();expand()}
  modal.onkeydown=e=>e.stopPropagation()
  header.append(kind,title,detail,more,exit)
  foot.append(status,tools,back)
  card.append(header,stage,foot)
  root.append(card)
  document.body.append(modal)
  let key,action,clean=[],player
  function cancel(){
    action?.abort()
    action=null
    for(const fn of clean) fn()
    player=null
    clean=[]
    stage.replaceChildren()
    tools.replaceChildren()
  }
  function move(target){
    const playing=player && !player.paused
    if(target.moveBefore) target.moveBefore(card,null)
    else {
      target.append(card)
      if(playing) player.play().catch(()=>{})
    }
  }
  function expand(){
    if(modal.open){
      move(root)
      modal.close()
      more.textContent='Expand'
    }else{
      move(modal)
      more.textContent='Collapse'
      modal.showModal()
    }
    more.focus({preventScroll:true})
  }
  function close(focus=false){
    cancel()
    if(modal.open) expand()
    root.hidden=true
    opener.setAttribute('aria-expanded','false')
    opener.querySelector('span').textContent='Preview file'
    key=null
    title.removeAttribute('title')
    title.textContent=detail.textContent=status.textContent=kind.textContent=''
    if(focus) (files||opener).focus({preventScroll:true})
  }
  function sync(){if(key && key!==scope()) close()}
  function begin(){
    cancel()
    const controller=action=new AbortController()
    const live=()=>action===controller && key && key===scope()
    const report=text=>{if(live()) status.textContent=text}
    return {live,signal:controller.signal,report}
  }
  async function open(file,clip){
    const {live,signal,report}=begin()
    back.hidden=false
    more.hidden=false
    const name=file.name,mime=clip?clip.mime:file.type
    const mode=displayKind(name,mime)
    const limited=['image','pdf'].includes(mode) && file.size>32*1024*1024
    kind.textContent=mode==='markdown'?'MD':mode.toUpperCase()
    title.textContent=fileName(name)?name:'File'
    title.title=title.textContent
    detail.textContent=size(file.size)
    exit.focus({preventScroll:true})
    if(mode==='file' || !fileName(name) || !file.size || limited){
      kind.textContent='FILE'
      stage.append(el('span',size(file.size)+' · Preview unavailable'))
      report('Choose a supported file. PDFs and images can be up to 32 MiB.')
      return
    }
    const plain=['table','markdown','text'].includes(mode)
    if(plain && file.size>512*1024) return report('Text previews support up to 512 KiB.')
    try{
      report(clip?'Checking shared file…':'Preparing preview…')
      const blob=clip?await read(clip,signal,n=>report(size(n)+' of '+size(file.size))):file
      if(!live()) return
      if(clip && !verified) await check(clip,blob)
      if(!live()) return
      if(plain){
        const raw=new TextDecoder('utf-8',{fatal:true}).decode(await blob.arrayBuffer())
        if(!live()) return
        if(/[\0-\x08\x0b\x0c\x0e-\x1f]/u.test(raw)) throw Error()
        const section=el('div',null,'wp-reading'),pre=el('pre',raw,'wp-text')
        section.tabIndex=0
        section.append(pre)
        stage.replaceChildren(section)
        if(mode==='markdown'){
          const {renderRich}=await import('/chat-rich.js')
          if(!live()) return
          const body=el('div')
          renderRich(body,raw)
          section.replaceChildren(body)
        }else if(mode==='table'){
          const {mountTable}=await import('/table-preview.js')
          if(!live()) return
          clean.push(mountTable(pre,name,raw))
        }
        report('Preview only · On this device')
        return
      }
      if(mode==='pdf'){
        await pdf(blob,stage,tools,report,live,fn=>clean.push(fn))
        return
      }
      const url=URL.createObjectURL(blob)
      const picture=mime.startsWith('image/')
      const content=el(picture?'img':mime.split('/')[0])
      if(picture) content.alt=title.textContent
      else{
        player=content
        content.playsInline=true
        content.controls=true
        content.preload='metadata'
      }
      clean.push(()=>{
        if(!picture) content.pause()
        content.removeAttribute('src')
        if(!picture) content.load()
        URL.revokeObjectURL(url)
      })
      content.onerror=()=>report('Unsupported format. Open the original in a compatible player.')
      content.src=url
      stage.replaceChildren(content)
      report(clip?'Shared clipboard · Preview only':'On this device · Preview only')
    }catch{
      report(clip?'Unable to verify or display the shared file. Choose it again.':'Unable to display this file. Try an unlocked, supported file.')
    }
  }
  function choose(){
    if(modal.open) expand()
    const {live,signal,report}=begin()
    kind.textContent='PREVIEW'
    title.textContent='Open in this chat'
    title.removeAttribute('title')
    detail.textContent=''
    back.hidden=more.hidden=true
    report(list?'PDF, media, text or data. This preview stays out of chat history.':'The file stays on this device. Nothing is sent.')
    const file=el('input')
    file.type='file'
    file.hidden=true
    file.accept='.pdf,.txt,.csv,.json,.md,.log,.js,.ts,.py,.css,.html,.xml,.sql,.yaml,image/png,image/jpeg,image/webp,image/gif,audio/*,video/*'
    file.id='work-preview-file'
    const clear=()=>{delete file.dataset.choosing}
    file.oncancel=clear
    file.onchange=()=>{
      clear()
      if(live() && file.files[0]) void open(file.files[0])
    }
    clean.push(clear)
    const local=button('Choose file',()=>{
      if(!live()) return
      file.dataset.choosing='true'
      file.click()
    })
    local.id='work-preview-choose'
    const shared=button('Shared clipboard',async()=>{
      shared.disabled=true
      report('Checking shared files…')
      try{
        const rows=await list(signal)
        if(!live()) return
        const clips=rows.slice(0,50).filter(valid)
        if(!clips.length) return report('No supported files on your shared clipboard.')
        const listBox=el('div',null,'wp-list')
        for(const clip of clips){
          const item=button('',()=>{if(live()) void open(clip,clip)})
          item.append(el('bdi',clip.name),el('span',size(clip.size)))
          listBox.append(item)
        }
        stage.replaceChildren(listBox)
        back.hidden=false
        report('Open a file to preview it here.')
        listBox.firstElementChild.focus({preventScroll:true})
      }catch{report('Couldn’t load the shared clipboard. Check the connection.')}
      finally{shared.disabled=false}
    })
    stage.append(local,...(list?[shared]:[]),file)
    local.focus({preventScroll:true})
  }
  // A file that the page holds already, without the chooser.
  function show(file){
    key=scope()
    if(!key) return
    root.hidden=false
    opener.setAttribute('aria-expanded','true')
    opener.querySelector('span').textContent='Close preview'
    open(file)
    back.hidden=true
  }
  function toggle(){
    sync()
    if(key) return close(true)
    key=scope()
    if(!key) return
    root.hidden=false
    opener.setAttribute('aria-expanded','true')
    opener.querySelector('span').textContent='Close preview'
    choose()
  }
  const leave=()=>close()
  window.addEventListener('pagehide',leave)
  // For a view that goes while the page stays: the expanded dialog stands outside it.
  function dispose(){
    close()
    modal.remove()
    window.removeEventListener('pagehide',leave)
  }
  return {toggle,show,close,sync,dispose}
}
