// This view never reads the browser clipboard. Fetch only shared metadata and
// text on open. Media bytes require a preview, download or copy gesture.
const MiB=1024*1024
const labels={all:'All',text:'Text',image:'Images',audio:'Audio',video:'Video',file:'Files'}
const retentionLabels=new Map([[7,'1 week (7 days)'],[30,'1 month (30 days)'],[90,'3 months (90 days)'],[0,'No time limit']])
const listRequest=before=>before?{op:'list',before}:{op:'list'}
const media={
  image:/^image\/(png|jpeg|gif|webp)$/,
  audio:/^audio\/(mpeg|mp4|x-m4a|ogg|wav|x-wav|flac|webm)$/,
  video:/^video\/(mp4|quicktime|webm|ogg)$/
}
const paths={
  text:'M4 5h16M4 10h11M4 15h16M4 20h9',
  image:'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M3 17l5-5 3 3 4-4 6 6M8 7h.01',
  audio:'M3 10v4M7 6v12M12 3v18M17 7v10M21 10v4',
  video:'M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2M16 10l6-4v12l-6-4',
  file:'M5 3q0-1 1-1h8l6 6v13q0 1-1 1H6q-1 0-1-1zM14 2v6h6M9 13h7M9 17h4',
  newer:'m15 6-6 6 6 6',
  older:'m9 6 6 6-6 6',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  refresh:'M20 8a9 9 0 1 0 0 8M20 3v6h-6',
  copy:'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2M16 5q0-2-2-2H5q-2 0-2 2v9q0 2 2 2',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4'
}
function icon(key){
  const ns='http://www.w3.org/2000/svg'
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
  svg.setAttribute('aria-hidden','true')
  svg.setAttribute('viewBox','0 0 24 24')
  path.setAttribute('d',paths[key])
  svg.append(path)
  return svg
}
function node(tag,cls,text){
  const el=document.createElement(tag)
  if(cls) el.className=cls
  if(text!==undefined) el.textContent=text
  return el
}
function button(label,action,cls='minor',symbol){
  const el=node('button',cls,label)
  el.type='button'
  if(symbol) el.prepend(icon(symbol))
  el.onclick=action
  return el
}
const size=n=>n<1024?n+' B':n<MiB?Math.ceil(n/1024)+' KiB':(n/MiB).toFixed(1)+' MiB'
const safeFile=c=>Number.isSafeInteger(c.size) && c.size>0 && c.size<=32*MiB &&
  typeof c.name==='string' && !!c.name && c.name.length<=240 && !/[\\/\p{C}]/u.test(c.name) &&
  !/^\.+$/.test(c.name) && /^[0-9a-f]{64}$/.test(c.fingerprint) && typeof c.mime==='string'
const playable=c=>Object.hasOwn(media,c.kind) && media[c.kind].test(c.mime)
const invalid=()=>new Error('The attachment could not be verified. Refresh and try again.')

export async function attachment(task,clip,active,update){
  const file=new Uint8Array(clip.size)
  let offset=0
  while(offset<file.length){
    active()
    const result=await task('clips',{op:'read',id:clip.id,offset})
    active()
    const expected=Math.min(file.length-offset,384*1024)
    if(result.id!==clip.id || result.offset!==offset || typeof result.bytes!=='string' ||
       result.bytes.length!==Math.ceil(expected*4/3) || !/^[\w-]+$/.test(result.bytes)) throw invalid()
    const data=atob(result.bytes.replaceAll('-','+').replaceAll('_','/'))
    if(data.length!==expected) throw invalid()
    for(let i=0;i<data.length;i++) file[offset++]=data.charCodeAt(i)
    update(offset)
  }
  const digest=await crypto.subtle.digest('SHA-256',file)
  active()
  if(Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')!==clip.fingerprint) throw invalid()
  return new Blob([file],{type:playable(clip)?clip.mime:'application/octet-stream'})
}

const clipBytes=task=>(clip,active,update)=>attachment(task,clip,active,update)

async function asPNG(blob){
  if(blob.type==='image/png') return blob
  const bitmap=await createImageBitmap(blob)
  try{
    if(bitmap.width*bitmap.height>32000000) throw Error('This image is too large to copy. Download it instead.')
    const canvas=node('canvas')
    canvas.width=bitmap.width
    canvas.height=bitmap.height
    canvas.getContext('2d').drawImage(bitmap,0,0)
    return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(invalid()),'image/png'))
  }finally{bitmap.close()}
}

export function clipboardPanel({task,run,status,root=document.getElementById('clips'),openPage,
    readFile=clipBytes(task),nativeCopy}){
  const quick=!!openPage
  const header=node('div',quick?'page-title':'library-head'),refresh=button('Refresh',()=>navigate(expired?[]:pages),'minor','refresh')
  header.append(node(quick?'h2':'h1',null,quick?'Clipboard history':'Clipboard'),refresh)
  if(quick) header.append(button('Open full Clipboard',openPage,'minor'))
  const intro=node('p',null,'Shared by your devices. This browser never reads your clipboard.')
  const retention=node('small','clip-retention')
  retention.hidden=true
  const form=node('div','clip-search'),search=node('input')
  search.type='search'
  search.placeholder='Search text, filenames or devices'
  search.setAttribute('aria-label','Search shared clips')
  search.autocomplete='off'
  search.spellcheck=false
  form.append(icon('search'),search)
  const filters=node('div','clip-filters'),results=node('div','clip-results')
  const initial=node('div','luma-skeleton')
  initial.hidden=true
  initial.setAttribute('aria-hidden','true')
  filters.setAttribute('role','group')
  filters.setAttribute('aria-label','Filter by type')
  const info=node('div','clip-info'),feedback=node('span'),progress=node('progress')
  feedback.setAttribute('role','status')
  progress.setAttribute('aria-label','File transfer')
  const cancel=button('Cancel',()=>{finish();report('Transfer cancelled.')},'quiet')
  progress.hidden=cancel.hidden=true
  info.append(feedback,progress,cancel)
  const pager=node('nav','clip-pages'),number=node('span')
  pager.setAttribute('aria-label','Clipboard pages')
  const newer=button('',()=>{if(pages.length) navigate(pages.slice(0,-1))},'minor','newer')
  const older=button('',()=>navigate([...pages,cursor]),'minor','older')
  for(const [control,label] of [[newer,'Newer'],[older,'Older']]){
    control.setAttribute('aria-label',label)
    control.title=label+' clips'
  }
  number.setAttribute('aria-current','page')
  number.setAttribute('aria-live','polite')
  const latest=button('Back to latest',()=>navigate([]),'quiet')
  pager.hidden=true
  pager.append(newer,number,older,latest)
  root.replaceChildren(header,...(quick?[]:[intro,retention]),form,filters,info,pager,initial,results)
  let generation=0,account,devices=new Map(),items=[],filter='all',enabled,loading,busy,preview
  let self,pages=[],cursor,expired=false
  const visible=()=>!root.closest('[hidden],[inert]') && !document.hidden && root.getClientRects().length>0
  const source=clip=>devices.get(clip.from)||'Your device'
  function report(text,warn=false){
    feedback.textContent=text
    info.classList.toggle('problem',warn)
  }
  function navigation(){
    pager.hidden=!expired && !pages.length && !cursor
    newer.hidden=older.hidden=number.hidden=expired
    latest.hidden=!expired && pages.length<2
    const label='Page '+(pages.length+1)
    if(number.textContent!==label) number.textContent=label
    const locked=!!(busy || loading)
    newer.setAttribute('aria-disabled',String(locked || !pages.length))
    older.setAttribute('aria-disabled',String(locked || !cursor))
    latest.setAttribute('aria-disabled',String(locked))
    search.placeholder=pager.hidden?'Search text, filenames or devices':'Search this page'
  }
  function navigate(path){
    if(loading || busy || !visible() || (expired && path.length) || (path.length>pages.length && !cursor)) return
    const version=generation,source=pages,boundary=cursor
    return run(()=>{if(version===generation && source===pages && boundary===cursor) return load(path)},false)
  }
  function unavailable(gone){
    close()
    items=[]
    tabCounts({})
    cursor=null
    expired=gone
    if(expired) pages=[]
    enabled=null
    retention.hidden=true
    results.replaceChildren()
    report(expired?'This page expired or changed. Go back to the latest clips.':'Shared clips are unavailable. Check the coordinator and refresh.',true)
  }
  function close(){
    if(!preview) return
    const {button,stage,url}=preview
    preview=null
    stage.querySelector('video,audio')?.pause()
    stage.remove()
    button.setAttribute('aria-expanded','false')
    button.textContent='Preview'
    URL.revokeObjectURL(url)
  }
  function finish(){
    busy=null
    progress.hidden=cancel.hidden=true
    refresh.disabled=!!loading
    results.removeAttribute('aria-busy')
    navigation()
  }
  function reset(){
    generation++
    close()
    account=self=enabled=loading=cursor=null
    initial.hidden=true
    pages=[]
    expired=false
    retention.hidden=true
    retention.textContent=''
    items=[]
    devices.clear()
    tabCounts({})
    finish()
    search.value=''
    filter='all'
    results.replaceChildren()
    report('')
  }
  function previewFile(clip,blob,button,entry){
    close()
    const url=URL.createObjectURL(blob)
    const stage=node('div','clip-stage')
    const element=node(clip.kind==='image'?'img':clip.kind)
    if(clip.kind==='image') element.alt=clip.name
    else {element.controls=true;element.preload='metadata';element.playsInline=true}
    element.onerror=()=>stage.replaceChildren(node('p',null,'Preview unavailable. Download the file to open it.'))
    preview={url,stage,button}
    element.src=url
    stage.append(element)
    entry.append(stage)
    button.setAttribute('aria-expanded','true')
    button.textContent='Close preview'
    stage.scrollIntoView({block:'nearest',behavior:'instant'})
  }
  function action(clip,mode,button,entry){
    if(!visible() || !items.includes(clip) || !entry.isConnected) return
    if(busy || loading) return report('Wait for the current transfer to finish.')
    if(mode==='preview' && preview?.button===button) return close()
    const token=busy={}
    const active=()=>{
      if(token!==busy || !visible() || !items.includes(clip)) throw Error('Clip unavailable.')
    }
    const copy=mode==='copy', plain=clip.kind==='text'
    report(copy?'Copying…':'Preparing '+clip.name+'…')
    refresh.disabled=true
    navigation()
    results.setAttribute('aria-busy','true')
    if(!plain){
      progress.value=0
      progress.max=clip.size
      progress.hidden=cancel.hidden=false
    }
    // Start a clipboard write during the click for browsers that require a
    // user gesture. Supply the data only after checking the live session.
    async function prepare(){
      let blob
      await run(async()=>{
        active()
        if(plain){
          const before=pages.at(-1)
          let snapshot
          try{snapshot=await task('clips',listRequest(before))}
          catch(error){
            active()
            if(!before || error?.status!==409) throw error
            unavailable(true)
            return finish()
          }
          active()
          if(snapshot.enabled!==true || !snapshot.clips.some(c=>c.id===clip.id && c.kind==='text' &&
              c.from===clip.from && c.createdAt===clip.createdAt && c.text===clip.text)){
            unavailable(false)
            report('This clip is no longer available. Refresh to see current clips.',true)
            return finish()
          }
          blob=new Blob([clip.text],{type:'text/plain'})
        }else{
          blob=await readFile(clip,active,n=>{
            progress.value=n
            report(size(n)+' of '+size(clip.size))
          })
          if(copy) blob=await asPNG(blob)
        }
        active()
      },false)
      active()
      if(!blob) throw Error('This clip is no longer available. Refresh and try again.')
      return blob
    }
    async function perform(){
      if(copy){
        if(!plain && nativeCopy){
          await run(async()=>{
            active()
            if(!await nativeCopy(clip)) throw Error('Clipboard copy cancelled.')
            active()
          },false)
        }else if(globalThis.ClipboardItem && navigator.clipboard?.write){
          const type=plain?'text/plain':'image/png'
          const data=prepare()
          data.catch(()=>{})
          await navigator.clipboard.write([new ClipboardItem({[type]:data})])
        }else if(plain && navigator.clipboard?.writeText){
          await prepare()
          await navigator.clipboard.writeText(clip.text)
        }else throw Error('Copy is unavailable in this browser.')
        active()
        report(plain?'Text copied.':'Image copied.')
      }else{
        const blob=await prepare()
        active()
        if(mode==='preview'){
          previewFile(clip,blob,button,entry)
          report(clip.name)
        }else{
          const link=node('a')
          link.href=URL.createObjectURL(blob)
          link.download=clip.name
          link.click()
          setTimeout(()=>URL.revokeObjectURL(link.href),10000)
          report('Download started.')
        }
      }
    }
    perform().catch(error=>{
      if(busy!==token) return
      const message=copy?'Couldn’t copy this clip. Refresh or check clipboard permissions.':
        error instanceof Error && error.name==='Error'?error.message:'Couldn’t open this file. Try refreshing.'
      report(message,true)
      status(message,true)
    }).finally(()=>{if(busy===token) finish()})
  }
  function row(clip){
    const entry=node('div','clip-row'),thumb=node('div','clip-type '+clip.kind)
    thumb.append(icon(clip.kind))
    const plain=clip.kind==='text'
    const title=node('div','clip-title',plain?clip.text:clip.name)
    title.dir='auto'
    const stamp=new Date(clip.createdAt)
    const meta=[plain?'Text':size(clip.size),source(clip),stamp.toLocaleString([],{month:'short',day:'numeric',
      year:stamp.getFullYear()!==new Date().getFullYear()?'numeric':undefined,hour:'numeric',minute:'2-digit'})]
    const content=node('div','clip-body')
    content.append(title,node('small',null,meta.join(' · ')))
    const controls=node('div','clip-tools')
    const add=(label,mode,symbol)=>{
      const item=button(label,()=>action(clip,mode,item,entry),'minor',symbol)
      item.dataset.clipAction=mode
      if(mode==='preview') item.setAttribute('aria-expanded','false')
      controls.append(item)
    }
    if(playable(clip)) add('Preview','preview')
    if(plain || (clip.kind==='image' && playable(clip) && (nativeCopy || globalThis.ClipboardItem && navigator.clipboard?.write)))
      add(plain?'Copy':'Copy image','copy','copy')
    if(!plain) add('Download','download','download')
    entry.append(thumb,content,controls)
    return entry
  }
  function tabCounts(counts){
    for(const tab of filters.children){
      const count=tab.lastElementChild
      const value=String(counts[tab.dataset.kind]||0)
      if(count.textContent!==value) count.textContent=value
      const description=value+(value==='1'?' matching clip':' matching clips')+(pager.hidden?'':' on this page')
      if(tab.getAttribute('aria-description')!==description) tab.setAttribute('aria-description',description)
    }
  }
  function draw(){
    close()
    for(const button of filters.children) button.setAttribute('aria-pressed',String(button.dataset.kind===filter))
    const q=search.value.toLocaleLowerCase().trim()
    const counts={all:0},matches=[]
    for(const clip of items){
      if(q && ![clip.text,clip.name,clip.mime,clip.kind,source(clip)].join(' ').toLocaleLowerCase().includes(q)) continue
      counts.all++
      counts[clip.kind]=(counts[clip.kind]||0)+1
      if(filter==='all' || filter===clip.kind) matches.push(clip)
    }
    tabCounts(counts)
    if(enabled==null) return
    if(!busy) report(items.length?matches.length+(matches.length===1?' clip':' clips')+(pager.hidden?'':' on this page'):'')
    if(matches.length) return results.replaceChildren(...matches.map(row))
    const empty=node('div','clip-empty')
    const [name,detail]=items.length?['No matches',pager.hidden?'Try a different word or file type.':'Search another page or change the filter.']:
      pages.length?['No older clips','Choose Newer to see more recent items.']:
      enabled?['No shared clips yet','Use Share text or Add files on an opted-in device.']:
      ['Shared clipboard is off','On your computer, open Clipboard → Set up clipboard sync. Choose Enable shared clipboard and save, then refresh here.']
    empty.append(icon('copy'),node('h2',null,name),node('p',null,detail))
    results.replaceChildren(empty)
  }
  for(const [kind,label] of Object.entries(labels)){
    const option=button(label,()=>{filter=kind;draw()},'quiet')
    option.dataset.kind=kind
    const count=node('span','cl-count','0')
    count.setAttribute('aria-hidden','true')
    option.append(count)
    filters.append(option)
  }
  search.oninput=draw
  if(quick) root.addEventListener('keydown',event=>{
    if(event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const controls=[...results.querySelectorAll('.clip-row')].map(row=>
      row.querySelector('[data-clip-action=copy], [data-clip-action=download]'))
    if(!controls.length) return
    const index=controls.indexOf(document.activeElement)
    if(event.key==='Enter' && event.target===search){
      event.preventDefault()
      controls[0].click()
    }else if(['ArrowDown','ArrowUp'].includes(event.key) && (event.target===search || index>=0)){
      event.preventDefault()
      const next=event.key==='ArrowDown'?controls[Math.min(index+1,controls.length-1)]:controls[index-1]
      ;(next||search).focus()
    }
  })
  async function load(path=pages){
    if(loading || busy || !visible()) return
    const version=generation,before=path.at(-1)
    const paging=path!==pages
    loading=refresh.disabled=true
    initial.hidden=enabled!=null || results.hasChildNodes()
    navigation()
    if(enabled==null || paging) report('Checking shared clips…')
    try{
      const snapshot=await task('clips',listRequest(before))
      if(version!==generation || !visible()) return
      if(typeof snapshot.enabled!=='boolean' || !Array.isArray(snapshot.clips) || snapshot.clips.length>50) throw invalid()
      const nextCursor=snapshot.clipCursor
      if(nextCursor!=null && (typeof nextCursor!=='string' || !nextCursor || nextCursor.length>256 || path.includes(nextCursor))) throw invalid()
      const next=snapshot.enabled?snapshot.clips.filter(c=>c && typeof c.id==='string' && typeof c.from==='string' &&
        c.kind!=='all' && Object.hasOwn(labels,c.kind) && Number.isFinite(Date.parse(c.createdAt)) &&
        (c.kind==='text'?typeof c.text==='string' && c.text.length<=1800:safeFile(c))):[]
      const duration=retentionLabels.get(snapshot.clipRetentionDays)
      retention.hidden=!duration
      retention.textContent=duration?'Retention · '+duration+' · Change on a directly connected device.':''
      const changed=paging || enabled!==snapshot.enabled || cursor!==nextCursor || JSON.stringify(items)!==JSON.stringify(next)
      expired=false
      pages=snapshot.enabled?path:[]
      cursor=snapshot.enabled?nextCursor:null
      navigation()
      if(changed){
        items=next
        enabled=snapshot.enabled
        draw()
      }else if(!preview && !search.value && filter==='all') report('Up to date.')
    }catch(error){
      if(version!==generation) return
      unavailable(!!before && error?.status===409)
    }finally{
      if(version===generation){
        const focused=pager.contains(document.activeElement)
        loading=refresh.disabled=false
        initial.hidden=true
        navigation()
        if(focused && (pager.hidden || document.activeElement.hidden)) (pager.hidden?search:expired?latest:older).focus()
      }
    }
  }
  function render(state){
    if(account && (account!==state.account?.id || self!==state.self)) reset()
    account=state.account?.id
    self=state.self
    devices=new Map((state.devices||[]).filter(d=>!d.shared && d.accountId===account).map(d=>[d.id,d.name]))
    if(!quick && visible() && !expired) void load()
  }
  new MutationObserver(()=>{if(root.hidden) reset()}).observe(root,{attributes:true,attributeFilter:['hidden']})
  document.addEventListener('visibilitychange',()=>{if(document.hidden) reset()})
  return {render,reset,open(){search.focus({preventScroll:true});return load()}}
}
