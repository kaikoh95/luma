// Files travel as bytes. Authenticated object URLs stay local to this view.
import {libraryHeader} from './sidebar.js'

export function mediaPanel({state,api,button,small,esc,icon,modal,toast,$,empty,deviceName,when,withAI,handlers,token,refresh,dialog,base='/v1/'}) {
  const native=handlers?.lumaMedia
  // The key can arrive after the panel is made, so each transfer asks for it.
  const auth=async()=>{const value=await token?.();return value?{Authorization:'Bearer '+value}:{}}
  const icons={image:'Image',video:'Film',audio:'AudioLines',file:'File',text:'AlignLeft'}
  const tags={all:'All',text:'Text',image:'Images',media:'Audio & video',file:'Files'}
  const MiB=1024*1024
  const size=n=>n<1024?n+' B':n<MiB?Math.ceil(n/1024)+' KiB':(n/MiB).toFixed(1)+' MiB'
  const active=()=>state().clipSync && $('#clip-results')
  const durations=new Map([[7,'1 week'],[30,'1 month'],[90,'3 months'],[0,'Unlimited']])
  const retention=s=>durations.has(s.clipRetentionDays)?s.clipRetentionDays:undefined
  const identity=s=>[s.self,s.account?.id,s.pool?.coordinatorId,s.pool?.id,s.clipSync,retention(s)]
  const preferenceKey=s=>JSON.stringify([...identity(s),s.profile?.autoClip,s.profile?.autoMedia])
  let preferences,history
  function settings(enabled,allowEdit){
    const policy=$('#clip-policy'),save=$('[data-do=save-clips]'),s=state()
    const days=retention(s)
    preferences={enabled,key:preferenceKey(s)}
    if(days===undefined) return
    if(!allowEdit){
      policy.textContent='Shared history · '+durations.get(days)+'. Manage retention in a desktop app.'
      return
    }
    policy.innerHTML=`<label for="clip-retention">Keep shared history</label>
      <select id="clip-retention" aria-describedby="clip-limits">${[...durations].map(([n,name])=>
        '<option value="'+n+'" '+(n===days?'selected':'')+'>'+name+'</option>').join('')}</select>
      <p class="meta" id="clip-limits">For every device on this account. Unlimited keeps clips until deleted. Files still share a 256 MiB allowance.</p>
      <label class="toggle" hidden><input type="checkbox" id="clip-confirm"><span></span></label>`
    const select=$('#clip-retention'),confirm=$('#clip-confirm')
    const update=()=>{
      select.disabled=!enabled.checked
      const shorter=enabled.checked && Number(select.value)>0 && (!days || Number(select.value)<days)
      confirm.checked=false
      confirm.parentElement.hidden=!shorter
      save.disabled=shorter
      if(shorter) confirm.nextElementSibling.textContent='Delete clips older than '+select.value+' days on this account, including files. This cannot be undone.'
    }
    select.onchange=enabled.onchange=update
    confirm.onchange=()=>{save.disabled=!confirm.checked}
    update()
    Object.assign(preferences,{select,confirm})
  }
  function changes(){
    const {enabled,select,confirm,key}=preferences||{}
    if(!enabled?.isConnected || !dialog.open || key!==preferenceKey(state()))
      throw Error('Clipboard settings changed. Reopen Manage to review them.')
    const body={enabled:enabled.checked}
    if(select){
      const before=retention(state()),days=body.enabled?Number(select.value):before
      if(!durations.has(days) || (days && (!before || days<before) && !confirm.checked))
        throw Error('Confirm removal of older clips before saving.')
      body.retentionDays=days
    }
    return body
  }
  // Older pages belong to just this list and revision. The state response
  // remains the authoritative first page, including while a read is pending.
  function resetHistory(){
    history?.request?.abort()
    history=null
  }
  function page(){
    const s=state()
    const key=JSON.stringify([...identity(s),s.clipRevision,s.clipCursor])
    if(history?.key!==key){
      resetHistory()
      history={key,older:[],cursor:s.clipCursor}
    }
    return history
  }
  const clips=()=>[...state().clips,...page().older]
  const find=id=>active() && clips().find(c=>c.id===id)
  async function older(){
    const list=active(),p=page(),before=p.cursor
    if(!list || !before || p.request) return
    const controller=p.request=new AbortController()
    const valid=()=>list===active() && p===page() && !controller.signal.aborted
    const feedback=$('#clip-progress')
    feedback.textContent='Loading older clips…'
    try{
      const result=await api('clipboard',{before},AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]))
      if(!valid()) return
      const {clips:items,clipCursor}=result
      if(!Array.isArray(items) || items.length>50 || (clipCursor!=null && (typeof clipCursor!=='string' || clipCursor===before)) ||
        items.some(c=>typeof c?.id!=='string' || !/^[a-zA-Z0-9_-]+$/.test(c.id) || (c.accountId && c.accountId!==state().account.id)))
        throw Error('History changed. Refresh Clipboard and try again.')
      const seen=new Set(clips().map(c=>c.id))
      const added=items.filter(c=>!seen.has(c.id) && seen.add(c.id))
      p.older.push(...added)
      p.cursor=clipCursor
      sync()
      feedback.textContent=added.length+' older '+(added.length===1?'clip':'clips')+' loaded.'+(clipCursor?'':' End of history.')
      if(document.activeElement===document.body && !dialog.open){
        const first=added.map(c=>document.getElementById('clip-'+c.id)).find(Boolean)
        if(first) first.tabIndex=-1
        ;(first||feedback).focus({preventScroll:true})
      }
    }catch(error){
      if(valid()) feedback.textContent=error.name==='TimeoutError'?'Timed out. Try again.':error.message
    }finally{p.request=null}
  }
  const urls=new Map()
  let filter='all',progress='',transferring=false
  async function response(res){
    if(!res.ok) throw new Error((await res.json().catch(()=>null))?.error||'Couldn’t transfer this file.')
    return res
  }
  function resource(clip){
    if(!urls.has(clip.id)){
      const item={controller:new AbortController()}
      urls.set(clip.id,item)
      item.promise=auth().then(headers=>fetch(base+'clips/'+clip.id,{headers,signal:item.controller.signal})).then(response).then(res=>res.blob()).then(blob=>{
        if(!urls.has(clip.id) || urls.get(clip.id)!==item) throw new Error('Preview closed.')
        item.url=URL.createObjectURL(blob)
        return {url:item.url,blob}
      }).catch(e=>{if(urls.get(clip.id)===item) urls.delete(clip.id);throw e})
    }
    return urls.get(clip.id).promise
  }
  function prune(){
    if(!active()) resetHistory()
    const ids=new Set(active()?clips().map(c=>c.id):[])
    for(const [id,item] of urls) if(!ids.has(id)){
      item.controller.abort()
      if(item.url) URL.revokeObjectURL(item.url)
      urls.delete(id)
    }
    observer.disconnect()
  }
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries) if(entry.isIntersecting){
      observer.unobserve(entry.target)
      const node=entry.target.querySelector('[data-preview]')
      if(!node) continue
      const clip=find(node.dataset.preview)
      if(clip) resource(clip).then(({url})=>{
        if(node.isConnected){node.onload=()=>{node.hidden=false};node.src=url}
      }).catch(()=>{})
    }
  },{root:$('#content'),rootMargin:'100px'})
  function summary(data){
    const all=clips(),days=retention(data)
    const policy=days===undefined?'':days===0?' · Unlimited history':' · Kept for '+durations.get(days)
    return esc(data.account.name)+' · '+all.length+' '+(all.length===1?'clip':'clips')+(page().cursor?' loaded':'')+policy
  }
  function sync(){
    const label=$('#clip-summary'),text=summary(state())
    if(label.innerHTML!==text) label.innerHTML=text
    prune()
    search()
  }
  function render(){
    const data=state()
    const heading=libraryHeader('clipboard')
    if(data.clipSync) heading.insertAdjacentHTML('beforeend','<div class="row">'+button('share-clip',icon('AlignLeft')+'Share text')+button('files-add',icon('Plus')+'Add files','primary')+'</div>')
    const header=heading.outerHTML
    if(!data.clipSync) return header+empty('Clipboard','Shared history is off','Share text, pictures, audio, video and files across your devices.<br>Automatic capture is optional.<br><br>'+button('clip-settings','Set up clipboard sync','primary'))
    return header+`<div class="sync"><div class="meta" id="clip-summary">${summary(data)}</div>${button('clip-settings','Manage')}</div>
      <section class="dropbox" id="dropbox"><span class="tile teal">${icon('Upload')}</span>
        <div class="flex"><b>Drop files or paste an image</b><div class="meta" id="upload-state" role="status">${esc(progress)||'Up to 32 MiB per file'}</div></div>
        ${native?button('files-paste',icon('Clipboard')+'Paste file'):''}</section>
      <input type="file" id="file-input" multiple hidden>
      <input class="search" type="search" aria-label="Search clipboard" id="search" placeholder="Search text, filenames or formats…" aria-describedby="clip-keys">
      <div class="filter-bar">${Object.entries(tags).map(([k,t])=>`<button data-do="files-filter" data-id="${k}" aria-pressed="${filter===k}">${t}<span class="cl-count" aria-hidden="true">0</span></button>`).join('')}</div>
      <div class="meta" id="clip-keys">↑ ↓ Select · Return to copy or preview · Shift Return to preview</div>
      <div id="clip-results"></div>
      <div class="clip-pages"><button type="button" class="btn" data-do="files-more" id="clip-more" aria-controls="clip-results" hidden>Load older clips</button>
        <span class="meta" id="clip-progress" role="status" tabindex="-1"></span></div>`
  }
  function card(c){
    const meta=deviceName(c.from)+' · '+when(c.createdAt)
    const del=small('delete-clip','Trash2','Delete for everyone',c.id)
    if(!c.size) return `<div class="clip-entry"><span class="clip-thumb text">${icon('AlignLeft')}</span><div class="flex"><p dir="auto">${esc(c.text)}</p><div class="meta">${meta}</div></div>
      <div class="row">${withAI()?small('ai-clip','Sparkles','Work on this clip with AI',c.id):''}${small('copy-clip','Copy','Copy clip',c.id)}${del}</div></div>`
    const pic=c.kind==='image'
    return `<div class="clip-entry"><button data-do="files-preview" aria-label="Preview attachment" data-id="${c.id}" class="clip-thumb ${c.kind}">
      ${icon(icons[c.kind])}${pic?`<img data-preview="${c.id}" alt="" hidden>`:''}</button>
      <div class="flex"><button data-do="files-preview" data-id="${c.id}" class="clip-name" dir="auto">${esc(c.name)}</button>
      <div class="meta">${size(c.size)} · ${esc(c.mime)}<br>${meta}</div></div>
      <div class="row">${native || pic && navigator.clipboard?.write?small('files-copy','Copy',pic?'Copy image':'Copy file',c.id):''}
      ${small('files-save','Download','Save file',c.id)}${del}</div></div>`
  }
  function highlight(row,scroll){
    const search=$('#search')
    const selected=$('#clip-results .highlight')
    if(row && selected===row && !scroll) return
    selected?.classList.remove('highlight')
    if(!row) {search?.removeAttribute('aria-activedescendant');return}
    row.classList.add('highlight')
    search?.setAttribute('aria-activedescendant',row.id)
    if(scroll) row.scrollIntoView({block:'nearest'})
  }
  document.addEventListener('keydown',e=>{
    if(!active() || dialog.open || e.isComposing || e.target.id!=='search' || !['ArrowUp','ArrowDown','Enter'].includes(e.key)) return
    const rows=Array.from(document.querySelectorAll('#clip-results .clip-entry'))
    if(!rows.length) return
    e.preventDefault()
    let i=rows.findIndex(row=>row.classList.contains('highlight'))
    if(e.key==='Enter') {
      const row=rows[Math.max(i,0)]
      const preview=row.querySelector('[data-do="files-preview"]')
      if(e.shiftKey && preview) return preview.click()
      return (row.querySelector('[data-do="copy-clip"],[data-do="files-copy"]')||preview)?.click()
    }
    if(i<0 && e.key==='ArrowUp') i=0
    highlight(rows[(i+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length],true)
  })
  // Keep search composition, keyboard selection, focus and loaded images on
  // their existing nodes when a different device prepends or removes a clip.
  const stamps=new WeakMap()
  function search(){
    const results=active()
    if(!results) return
    const selected=results.querySelector('.highlight')?.id
    observer.disconnect()
    const query=$('#search').value.trim().toLocaleLowerCase()
    const existing=new Map(Array.from(results.children,node=>[node.id,node]))
    const next=[]
    const p=page()
    $('#clip-more').hidden=!p.cursor
    if(!p.older.length && !p.request) $('#clip-progress').textContent=''
    const counts={all:0}
    for(const c of clips()){
      const kind=c.kind||'text'
      if(query && ![c.text,c.name,c.mime,kind].join(' ').toLocaleLowerCase().includes(query)) continue
      const category=['video','audio'].includes(kind)?'media':kind
      counts.all++
      counts[category]=(counts[category]||0)+1
      if(filter!=='all' && filter!==category) continue
      const id='clip-'+c.id,stamp=JSON.stringify([c,deviceName(c.from),withAI()])
      let row=existing.get(id)
      if(!row || stamps.get(row)!==stamp){
        const template=document.createElement('template')
        template.innerHTML=card(c)
        row=template.content.firstElementChild
        row.id=id
        stamps.set(row,stamp)
      } else existing.delete(id)
      next.push(row)
    }
    for(const tab of document.querySelectorAll('.filter-bar [data-do=files-filter]')){
      const value=String(counts[tab.dataset.id]||0)
      if(tab.lastElementChild.textContent!==value) tab.lastElementChild.textContent=value
      tab.setAttribute('aria-description',value+(value==='1'?' matching clip':' matching clips'))
    }
    for(const node of existing.values()) node.remove()
    next.forEach((node,i)=>{
      const before=results.children[i]||null
      if(node!==before) results.insertBefore(node,before)
    })
    if(!next.length) results.innerHTML=empty('Clipboard',query || filter!=='all'?'No matching clips':'No shared clips yet',p.cursor?'Load older clips to search more of your history.':'Add a file or share text to see it here.')
    highlight(selected && document.getElementById(selected)|| (query?next[0]:null),false)
    for(const node of results.querySelectorAll('[data-preview]:not([src])')) observer.observe(node.parentElement)
  }
  function status(text){
    progress=text
    if($('#upload-state')) $('#upload-state').textContent=text || 'Up to 32 MiB per file'
  }
  async function upload(files){
    if(transferring) return toast('Wait for the current transfer to finish.')
    transferring=true
    const failures=[]
    let completed=0
    try {
      for(const file of files){
        status('Sharing '+(completed+failures.length+1)+' of '+files.length+'…')
        try {
          if(!file.size || file.size>32*MiB) throw new Error('Choose a nonempty file up to 32 MiB.')
          await response(await fetch(base+'clips',{method:'POST',body:file,headers:{...await auth(),
            'Content-Type':file.type||'application/octet-stream','X-Luma-Filename':encodeURIComponent(file.name)}}))
          completed++
        } catch(e){failures.push(file.name+' · '+e.message)}
      }
      await refresh(true)
      toast(failures.length?completed+' shared. '+failures.join(' · ').slice(0,200):completed+(completed===1?' file shared':' files shared'))
    } finally {transferring=false;status('')}
  }
  async function png(clip){
    const {blob,url}=await resource(clip)
    if(blob.type==='image/png') return blob
    const img=new Image()
    img.src=url
    await img.decode()
    if(img.width*img.height>32000000) throw new Error('Image is too large to copy. Save the file instead.')
    const canvas=document.createElement('canvas')
    canvas.width=img.width;canvas.height=img.height
    canvas.getContext('2d').drawImage(img,0,0)
    return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Could not convert image.')),'image/png'))
  }
  async function command(action,id){
    if(action==='files-more') return older()
    if(action==='files-filter'){
      filter=id
      for(const el of document.querySelectorAll('.filter-bar button')) el.setAttribute('aria-pressed',String(el.dataset.id===id))
      search()
      return
    }
    if(action==='files-add' && !native) return $('#file-input').click()
    if(action==='files-add'||action==='files-paste'){
      try {if(await native.postMessage({op:action==='files-add'?'choose':'paste'})) toast('Shared with your account')}
      finally {await refresh(true)}
      return
    }
    const clip=find(id)
    if(!clip?.size) throw new Error('That attachment is no longer available.')
    if(action==='files-preview'){
      const playable=['audio','video','image'].includes(clip.kind)
      const pic=clip.kind==='image'
      modal('Attachment',`<div class="media-stage">${icon(icons[clip.kind])}</div><strong>${esc(clip.name)}</strong>
        <div class="meta">${size(clip.size)} · ${esc(clip.mime)}<br>${deviceName(clip.from)} · ${when(clip.createdAt)}</div>
        <div class="row">${native || pic && navigator.clipboard?.write?button('files-copy',pic?'Copy image':'Copy file','',id):''}
        ${pic && native?button('files-as-file','Copy as file','',id):''}${button('files-save',icon('Download')+'Save','primary',id)}</div>`)
      if(playable) {
        const node=$('.media-stage')
        const {url}=await resource(clip)
        if(!node.isConnected || !dialog.open) return
        const media=document.createElement(pic?'img':clip.kind)
        media.src=url
        if(!pic) media.controls=true
        media.onerror=()=>{node.textContent='Preview unavailable. Save to open in another app.'}
        node.replaceChildren(media)
      }
      return
    }
    if(native) {
      if(!await native.postMessage({op:action==='files-save'?'save':'copy',id,name:clip.name,asFile:String(action==='files-as-file')})) return
    } else if(action==='files-save'){
      const {url}=await resource(clip)
      const link=document.createElement('a')
      link.href=url;link.download=clip.name;link.click()
      return
    } else {
      try {await navigator.clipboard.write([new ClipboardItem({'image/png':png(clip)})])}
      catch {throw new Error('Image copy unavailable. Allow clipboard access or save the image.')}
    }
    toast(action==='files-save'?'Saved':'Copied')
  }
  dialog.addEventListener('close',()=>$('.media-stage')?.replaceChildren())
  document.addEventListener('change',e=>{
    if(e.target.id==='file-input' && e.target.files.length){const files=Array.from(e.target.files);e.target.value='';upload(files)}
  })
  document.addEventListener('paste',e=>{
    if(!active() || dialog.open || !e.clipboardData?.files.length) return
    e.preventDefault();upload(Array.from(e.clipboardData.files))
  })
  const isFiles=e=>e.dataTransfer?.types.includes('Files')
  document.addEventListener('dragover',e=>{
    if(!isFiles(e)) return
    e.preventDefault()
    if(active() && !dialog.open) $('#dropbox').classList.add('dragging')
  })
  document.addEventListener('dragleave',e=>{if(!e.relatedTarget) $('#dropbox')?.classList.remove('dragging')})
  document.addEventListener('drop',e=>{
    if(!isFiles(e)) return
    e.preventDefault()
    $('#dropbox')?.classList.remove('dragging')
    if(dialog.open) return
    if(!active()) return toast('Open Clipboard and enable sync to share files.')
    if(e.dataTransfer.files.length) upload(Array.from(e.dataTransfer.files))
  })
  window.addEventListener('lumaMediaSkipped',()=>toast('Skipped an automatic file transfer. Use Add files to try again.'))
  return {render,sync,search,prune,command,settings,changes,find,resource,png}
}
