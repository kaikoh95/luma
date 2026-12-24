// Shared by the desktop and linked workspace. Treat the manifest as a
// snapshot. An edit between listing and opening a file requires a refresh.
const encoder=new TextEncoder()
const maxBytes=64*1024
const names=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'})
const searchable=s=>s.normalize('NFD').toLowerCase().replace(/\p{M}/gu,'')
const changed='This file changed. Refresh Chat files and open the latest version.'
const invalid='The file list could not be verified. Refresh Chat files and try again.'
function validName(name){
  return typeof name==='string' && name.length<=96 && name===name.normalize('NFC') &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*\.(?:txt|md|csv|json)$/iu.test(name) &&
    !name.includes('..') && !/^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])\s*\./i.test(name) &&
    encoder.encode(name).length<=96
}
export function validFile(file){
  return validName(file?.name) && Number.isInteger(file.size) && file.size>=0 && file.size<=maxBytes &&
    typeof file.sha256==='string' && /^[a-f0-9]{64}$/i.test(file.sha256)
}

// Only show the coordinator's receipt checks. Step titles, model replies and
// the presence of a file in another turn are never proof of a requested save.
const checkLabels={save:'Save file',action:'Device action',calculation:'Calculation',inspection:'Inspection'}
export function agentChecks(checks){
  if(!checks) return
  const {total,verified,items:all=[]}=checks
  if(!Number.isSafeInteger(total) || total<1 || !Number.isSafeInteger(verified) || verified<0 || verified>total ||
      !Array.isArray(all) || all.length>total) return
  const items=all.slice(0,8)
  if(items.some(i=>typeof i?.verified!=='boolean' || typeof i.kind!=='string' || !Object.hasOwn(checkLabels,i.kind))) return
  const confirmed=items.filter(i=>i.verified).length
  if(confirmed>verified || items.length-confirmed>total-verified) return
  const make=(tag,text)=>{
    const el=document.createElement(tag)
    if(text) el.textContent=text
    return el
  }
  const box=make('div'),heading=make('div')
  box.className='agent-checks'
  box.setAttribute('role','group')
  box.setAttribute('aria-label','Execution checks')
  // The nearby live stage already announces the tool event.
  box.setAttribute('aria-live','off')
  heading.append(make('strong',total===1?(verified?'Check verified':'Check unverified'):verified+' of '+total+' checks verified'))
  if(items.length<total) heading.append(make('span',items.length?'Showing '+items.length+' of '+total:'Summary only'))
  box.append(heading)
  if(items.length){
    const list=make('ul')
    list.setAttribute('role','list')
    const sequence=items.length>1 && items.every(item=>item.kind==='action')
    for(const [index,{kind,name,verified}] of items.entries()){
      const row=make('li'),mark=make('span',verified?'✓':'○')
      const label=kind==='save' && validName(name)?'Save '+name:checkLabels[kind]+(sequence?' '+(index+1):'')
      row.dataset.verified=String(verified)
      mark.setAttribute('aria-hidden','true')
      row.title=verified?'Verified':'No receipt'
      row.append(mark,make('bdi',label),make('span',verified?' · Verified':' · No receipt'))
      list.append(row)
    }
    box.append(list)
  }
  box.append(make('p','Receipts confirm tool runs and file saves. Review the result for quality.'))
  return box
}

export function syncChecks(after,checks){
  const old=after.nextElementSibling?.matches('.agent-checks')?after.nextElementSibling:null
  const next=agentChecks(checks)
  if(!next) old?.remove()
  else if(!old) after.after(next)
  else if(!old.isEqualNode(next)) old.replaceWith(next)
}

export function fileList(files,query=''){
  if(!Array.isArray(files) || files.length>16) throw Error(invalid)
  const seen=new Set(),list=[],search=searchable(query.trim())
  let total=0
  for(const file of files){
    if(!validFile(file) || seen.has(file.name)) throw Error(invalid)
    const {name,size,sha256}=file
    total+=size
    if(total>4*maxBytes) throw Error(invalid)
    seen.add(name)
    if(searchable(name).includes(search)) list.push({name,size,sha256})
  }
  return list.sort((a,b)=>names.compare(a.name,b.name))
}

const unsafeText=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u
async function hash(bytes){
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
}

export async function verifyFile(file,result){
  if(!validFile(file) || result?.name!==file.name || result.sha256!==file.sha256) throw Error(changed)
  const {size,sha256}=file,{text}=result
  if(typeof text!=='string' || text.length>size ||
     unsafeText.test(text)) throw Error(changed)
  const bytes=encoder.encode(text)
  if(bytes.length!==size) throw Error(changed)
  if(await hash(bytes)!==sha256.toLowerCase())
    throw Error('The file could not be verified. Refresh Chat files and try again.')
  return text
}

// An import is a single bounded copy. Send exactly the reviewed bytes. The
// original File (which may point to a mutable file on disk) never leaves here.
const importBytes=16*1024
export async function prepareImport(file){
  // Finder may supply decomposed Unicode. Show the stored NFC name for review.
  const name=typeof file?.name==='string' && file.name.normalize('NFC')
  if(!validName(name)) throw Error('Choose a short .txt, .md, .csv or .json filename starting with a letter or number.')
  if(!Number.isInteger(file.size) || file.size<0 || file.size>importBytes)
    throw Error('Choose a file no larger than 16 KiB.')
  let bytes
  try{bytes=new Uint8Array(await file.arrayBuffer())}
  catch{throw Error('Could not read the file. Choose it again.')}
  if(bytes.length!==file.size || bytes.length>importBytes) throw Error('The file changed. Choose it again.')
  let text
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
  catch{throw Error('Choose a file saved as UTF-8 text.')}
  if(unsafeText.test(text)) throw Error('Choose UTF-8 text without control characters.')
  if(!globalThis.crypto?.subtle) throw Error('Open the app or use HTTPS to verify this file.')
  return {name,size:bytes.length,base64:btoa(String.fromCharCode(...bytes)),sha256:await hash(bytes)}
}

export function importRequest({name,base64,sha256},chatId,turnId,revision){
  return {op:'import',chatId,turnId,revision,name,base64,sha256}
}

export function verifyImport(prepared,result){
  const file=result?.file
  if(!validFile(file) || file.name!==prepared.name || file.size!==prepared.size || file.sha256!==prepared.sha256)
    throw Error('Could not confirm this copy. Refresh Chat files before trying again.')
  return {name:file.name,size:file.size,sha256:file.sha256}
}

// Only request the table modules for a verified CSV or JSON preview. A
// slow load must never replace a different file or move focus back to a
// dialog the viewer already closed. The raw text works offline on its own.
export function previewTable(pre,name){
  if(!/\.(?:csv|json)$/i.test(name)) return
  let remove
  import('/table-preview.js').then(({mountTable})=>{
    if(!pre?.isConnected || !pre.closest('dialog[open]')) return
    const focused=document.activeElement===pre
    remove=mountTable(pre,name,pre.textContent)
    if(focused && pre.hidden) pre.previousElementSibling.focus({preventScroll:true})
  }).catch(()=>{if(pre) pre.hidden=false})
  return ()=>{
    pre=null
    remove?.()
    remove=null
  }
}

// Preview, retained files and uploads have independent eligibility. Opening the
// menu itself must never read files or send a request to a coordinator.
const fileMenus=new WeakMap()
export function chatFileAccess(opener,available,disabled=false){
  if(opener.hidden===!available && opener.disabled===disabled) return
  opener.hidden=!available
  opener.disabled=disabled
  fileMenus.get(opener)?.()
}
// Both composers use the same controls in place so provider choices, references
// and file selection continue to belong to the right form.
export function composerActions(trigger,menu){
  const items=[...menu.querySelectorAll('button')]
  const choices=()=>items.filter(item=>!item.hidden && !item.disabled)
  const isMenu=menu.getAttribute('role')==='menu'
  for(const item of items){
    if(isMenu){
      item.tabIndex=-1
      item.setAttribute('role',item.id==='session-steer'?'menuitemcheckbox':'menuitem')
    }
    if(item.matches('.la-attach,.lm-trigger')){
      const label=document.createElement('span')
      label.textContent=item.getAttribute('aria-label')
      item.append(label)
    }
  }
  menu.className='la-extras'
  menu.setAttribute('aria-label','More actions')
  trigger.type='button'
  trigger.className='la-more'
  trigger.title='More actions'
  trigger.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.1m6.9 0h.1m6.9 0h.1" stroke-width="3.4"/></svg>'
  trigger.setAttribute('aria-label','More actions')
  if(isMenu) trigger.setAttribute('aria-haspopup','menu')
  const {close,toggle}=composerMenu(trigger,menu,choices)
  trigger.onclick=()=>toggle()
  function update(){
    const hidden=items.every(item=>item.hidden),disabled=!choices().length
    if(trigger.hidden!==hidden) trigger.hidden=hidden
    if(trigger.disabled!==disabled) trigger.disabled=disabled
    if(!menu.hidden && !choices().includes(document.activeElement)) close(true)
  }
  return {close,update}
}

// Machine choices can be replaced by live updates while the menu is open.
// Keep the pinning, keyboard navigation and dismissal common to both menus.
export function composerMenu(trigger,menu,choices,{anchor='form',returnToDraft}={}){
  const isMenu=menu.getAttribute('role')==='menu'
  menu.hidden=true
  if(typeof menu.showPopover==='function') menu.popover='manual'
  trigger.setAttribute('aria-expanded','false')
  trigger.setAttribute('aria-controls',menu.id)
  let listeners,escapeToDraft
  function close(focus=false){
    if(!listeners) return
    listeners.abort()
    listeners=null
    if(menu.popover) menu.hidePopover()
    menu.hidden=true
    trigger.setAttribute('aria-expanded','false')
    if(focus) trigger.focus({preventScroll:true})
  }
  function open(index,pointer=false){
    const first=choices().at(index)
    if(listeners || !first) return
    escapeToDraft=pointer && returnToDraft
    listeners=new AbortController()
    const {signal}=listeners,viewport=window.visualViewport
    function place(){
      const rect=trigger.getBoundingClientRect(),x=viewport?.offsetLeft||0,y=viewport?.offsetTop||0
      const w=viewport?.width||innerWidth,h=viewport?.height||innerHeight
      if(!rect.width) return close()
      menu.style.maxWidth=Math.max(44,w-24)+'px'
      if(anchor==='trigger'){
        const above=rect.top-y-18,below=y+h-rect.bottom-18
        const up=above>=Math.min(330,menu.scrollHeight+2) || above>=below
        menu.style.maxHeight=Math.max(44,Math.min(330,up?above:below))+'px'
        menu.style.left=Math.max(x+12,Math.min(rect.left,x+w-12-menu.offsetWidth))+'px'
        menu.style.top=Math.max(y+12,Math.min(up?rect.top-6-menu.offsetHeight:rect.bottom+6,y+h-menu.offsetHeight-12))+'px'
        return
      }
      const form=trigger.form.getBoundingClientRect(),edge=Math.min(x+w-12,form.right)
      menu.style.maxHeight=Math.max(44,h-24)+'px'
      menu.style.left=Math.max(x+12,Math.min(rect.left-10,edge-menu.offsetWidth))+'px'
      menu.style.top=Math.max(y+12,Math.min(form.top-8-menu.offsetHeight,y+h-menu.offsetHeight-12))+'px'
    }
    const outside=e=>{if(!menu.contains(e.target) && !trigger.contains(e.target)) close()}
    for(const type of ['pointerdown','focusin']) document.addEventListener(type,outside,{capture:true,signal})
    const resize=new ResizeObserver(place)
    if(trigger.form) resize.observe(trigger.form)
    resize.observe(trigger)
    resize.observe(menu)
    signal.addEventListener('abort',()=>resize.disconnect(),{once:true})
    trigger.closest('.la-foot')?.addEventListener('scroll',place,{signal})
    for(const source of [window,viewport]) for(const type of ['resize','scroll'])
      source?.addEventListener(type,place,{signal})
    document.addEventListener('visibilitychange',()=>{if(document.hidden) close()},{signal})
    trigger.setAttribute('aria-expanded','true')
    menu.hidden=false
    if(menu.popover) menu.showPopover()
    place()
    menu.scrollTop=index<0?menu.scrollHeight:0
    first.focus({preventScroll:true})
  }
  // Restore the invoker before the native file chooser or dialog captures it.
  menu.addEventListener('click',e=>{if(e.target.closest('button')) close(true)},true)
  menu.onkeydown=e=>{
    if(e.key==='Tab'){
      if(isMenu) return close(true)
      if(e.shiftKey && e.target===choices()[0]){
        e.preventDefault()
        close(true)
      }
      return
    }
    if(!['Escape','ArrowDown','ArrowUp','Home','End'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    if(e.key==='Escape'){
      close(!escapeToDraft)
      if(escapeToDraft) returnToDraft()
      return
    }
    const list=choices(),current=list.indexOf(document.activeElement)
    const index=e.key==='Home'?0:e.key==='End'?-1:(current+(e.key==='ArrowUp'?-1:1))%list.length
    list.at(index)?.focus()
  }
  trigger.onkeydown=e=>{
    if(!['ArrowDown','ArrowUp'].includes(e.key)) return
    e.preventDefault()
    open(e.key==='ArrowUp'?-1:0)
  }
  return {close,toggle:(pointer=false)=>listeners?close(true):open(0,pointer)}
}

function mainActions(host,library,attach){
  const trigger=document.createElement('button'),menu=document.createElement('div')
  menu.id='chat-file-menu'
  menu.setAttribute('role','menu')
  const items=[...host.querySelectorAll('[data-session-action]'),attach.form.querySelector('.la-options'),attach,...host.querySelectorAll('.lm-trigger'),
    library,host.querySelector('#preview-open')]
  menu.append(...items.filter(Boolean))
  host.classList.add('la-tools')
  host.append(trigger,menu)
  const {close,update}=composerActions(trigger,menu)
  fileMenus.set(library,update)
  let key
  return chat=>{
    if(key!==chat) close()
    key=chat
    update()
  }
}

// Keep chosen bytes in the draft in memory. A file selection never calls the
// coordinator. A different chat or account invalidates a pending file read.
export function composerFiles(field,host){
  const form=field.form,choose=document.createElement('input'),add=document.createElement('button')
  const tray=document.createElement('div'),info=document.createElement('div')
  let files=[],key,enabled=false,revision=0,reading=false,picking
  choose.type='file'
  choose.hidden=choose.multiple=true
  choose.accept='.txt,.md,.csv,.json'
  choose.tabIndex=-1
  choose.className='la-file-input'
  choose.setAttribute('aria-label','Choose chat attachments')
  add.type='button'
  add.className='la-attach'
  add.setAttribute('aria-label','Attach files')
  add.title='Attach text, Markdown, CSV or JSON files'
  add.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m21 11-9.5 9.5a6.4 6.4 0 0 1-9-9L13 1.8a4.25 4.25 0 0 1 6 6L8.6 18.1a2.1 2.1 0 0 1-3-3L15.5 5"/></svg>'
  add.hidden=true
  host.prepend(add,choose)
  tray.className='la-attachments'
  tray.hidden=true
  info.setAttribute('role','status')
  info.className='la-file-status'
  form.prepend(tray,info)
  function paint(){
    tray.hidden=!files.length
    tray.replaceChildren(...files.map(file=>{
      const chip=document.createElement('button')
      const name=document.createElement('bdi')
      name.textContent=file.name
      chip.type='button'
      chip.title='Remove '+file.name
      chip.setAttribute('aria-label',chip.title)
      chip.append(name,' ×')
      chip.onclick=()=>{
        restore(files.filter(f=>f!==file))
        field.dispatchEvent(new Event('lumaDraftChange'))
        field.focus({preventScroll:true})
      }
      return chip
    }))
  }
  function restore(saved=[]){
    revision++
    reading=false
    picking=undefined
    choose.value=info.textContent=''
    files=saved.slice()
    paint()
  }
  function sync(active,draftKey){
    if(key!==draftKey){
      key=draftKey
      revision++
      picking=undefined
      if(reading) info.textContent=''
      reading=false
    }
    enabled=!!active
    if(add.hidden===enabled) add.hidden=!enabled
    syncMenu?.(draftKey)
  }
  async function prepare(list){
    if(!list.length || !enabled || reading) return
    const token=++revision
    reading=true
    info.textContent='Checking files…'
    try{
      const batch=[...files,...list]
      if(batch.length>16 || batch.reduce((n,f)=>n+f.size,0)>32768)
        throw Error('Attach up to 16 files, 32 KiB in total.')
      if(new Set(batch.map(f=>f.name.normalize('NFC').toLowerCase())).size!==batch.length)
        throw Error('Choose distinct file names.')
      const next=await Promise.all(list.map(prepareImport))
      if(token!==revision) return
      files=files.concat(next)
      info.textContent=''
      paint()
      field.dispatchEvent(new Event('lumaDraftChange'))
      field.focus({preventScroll:true})
    }catch(error){
      if(token===revision) info.textContent=error.message
    }finally{if(token===revision) reading=false}
  }
  function selectFiles(){
    if(!enabled || reading) return
    picking=revision
    choose.click()
  }
  const library=host.querySelector('#chat-files')
  const syncMenu=library && mainActions(host,library,add)
  add.onclick=selectFiles
  choose.onchange=()=>{
    const list=[...choose.files]
    choose.value=''
    if(picking===revision) void prepare(list)
    picking=undefined
  }
  form.addEventListener('dragover',event=>{
    if(enabled && event.dataTransfer?.types.includes('Files')) event.preventDefault()
  })
  form.addEventListener('drop',event=>{
    if(!event.dataTransfer?.files.length) return
    event.preventDefault()
    void prepare([...event.dataTransfer.files])
  })
  field.addEventListener('paste',event=>{
    if(!enabled || !event.clipboardData?.files.length) return
    event.preventDefault()
    void prepare([...event.clipboardData.files])
  })
  function fields({remote=false,allowed=enabled}={}){
    if(reading) throw Error('Wait for the files to finish loading.')
    if(!files.length) return {}
    if(!enabled || !allowed) throw Error('Send these files in a Luma chat or remove them first.')
    if(remote) throw Error('To attach files, choose the coordinator model or remove the files.')
    const attachments=files.map(({name,base64,sha256})=>({
      name,sha256,text:new TextDecoder('utf-8',{ignoreBOM:true}).decode(Uint8Array.from(atob(base64),c=>c.charCodeAt(0)))
    }))
    return {attachments}
  }
  return {fields,sync,restore,snapshot:()=>files.slice(),get pending(){return !!files.length || reading}}
}

export function checkChatSize(request){
  if(request.attachments && encoder.encode(JSON.stringify(request)).length>46*1024)
    throw Error('This message and its files are too large together. Remove a file or shorten the message.')
}
