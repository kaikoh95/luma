// Render an exact owner review from transient structured text and controls.
// No frame, cookies, field values or user-supplied markup are persisted.
function element(tag,text,cls){
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text) node.textContent=text
  return node
}
let descriptionId=0
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
// Both the normal state poll and a faster progress update can carry
// a takeover offer. Match the actual selected host before either is shown.
export function tabHost(state,row,control){
  if(!control || !uuid(control.id) || typeof control.tab!=='string' || !/^b[1-9]\d{0,7}$/.test(control.tab)) return
  const id=row.target
  // Session summaries omit requestedTarget when it equals the actual host.
  if(id==='mac'?control.machineId!==undefined:!uuid(id) || control.machineId!==id || (row.requestedTarget??id)!==id) return
  return state.devices?.find(d=>d.id===id && d.online===true && !d.shared &&
    d.platform!=='web' && d.accountId===state.account.id)
}
export function describeTakeover(button,mode,canControl=false){
  const separate=mode==='background' && canControl!==true
  button.textContent=separate?'Finish on my device':'Take over tab'
  button.title=separate?'Pause Agent and complete the private step in your own browser':
    mode==='background'?'Pause the agent and use this tab here in chat':
    'Pause the agent and use this tab on the computer shown'
}
export function browserFields(h){
  if(!['visible','background'].includes(h?.browserMode)) return {}
  const fields={browserMode:h.browserMode,canPreview:h.canPreview===true}
  if(typeof h.canOpenWindow==='boolean') fields.canOpenWindow=h.canOpenWindow
  if(h.browserMode==='background' && h.canControl===true) fields.canControl=true
  for(const key of ['impact','alternative']){
    const text=h[key]
    if(typeof text==='string' && text.length<=180 && text.trim()) fields[key]=text
  }
  return fields
}
export function browserReview({anchor,confirm,takeover,ref,details,kind,read,reply,valid}){
  const {browserMode,canOpenWindow,canPreview,liveTab}=details
  if(!['visible','background'].includes(browserMode) || !['approval','browser'].includes(kind)) return
  const approval=kind==='approval',background=browserMode==='background'
  const start=approval && typeof canOpenWindow==='boolean' && !liveTab && !canPreview
  const sameTab=background && details.canControl===true && !!liveTab && !details.website
  const interactive=sameTab && !approval
  const host=element('section',null,'br-panel')
  host.setAttribute('aria-label','Browser session')
  const header=element('div',null,'br-heading')
  const title=element('strong',background?'Background browser':'Browser window','br-mode')
  const badge=element('span',approval?'Awaiting review':interactive?'Agent paused':'Your turn','br-state')
  header.append(title,badge)
  const hint=element('p',null,'br-hint')
  if(interactive) hint.hidden=true
  else if(sameTab) hint.textContent='Taking over skips this step and pauses the agent.'
  else if(!background) hint.textContent=approval?'Keep the computer awake to use this tab in its browser window.':
    'The agent is paused. Finish in the browser window on the computer above, then hand back.'
  else if(!approval) hint.textContent='Open the starting page on your device. Only your confirmation goes back to the agent.'
  else if(start) hint.textContent='The computer must stay awake. Its display can be off.'
  else hint.textContent='The agent is waiting. The tab runs without a visible window.'
  const actions=element('div',null,'br-actions')
  const content=element('div',null,'br-content')
  const info=element('p',null,'br-note')
  info.role='status'
  info.setAttribute('aria-atomic','true')
  // Keep the original facts and any verified site link in their described-by
  // relationships. Never rebuild URLs from page text or turn them into links.
  anchor.before(host)
  host.append(header,anchor,hint,actions,info,content)
  for(const term of anchor.querySelectorAll('dt')){
    if(['Website','Origin'].includes(term.textContent)) term.nextElementSibling?.classList.add('br-origin')
    if(term.textContent==='Action'){
      term.classList.add('br-action')
      term.textContent=approval?'Proposed action':'Your step'
    }
  }
  const {impact,alternative}=browserFields(details)
  const described=[]
  function describe(node){
    if(node.id) return
    node.id='browser-review-'+(++descriptionId)
    described.push(node)
    for(const control of [confirm,takeover]){
      const previous=control.getAttribute('aria-describedby')
      control.setAttribute('aria-describedby',[previous,node.id].filter(Boolean).join(' '))
    }
  }
  describe(anchor)
  if(approval && (impact || alternative)){
    const assessment=element('div',null,'br-advice')
    assessment.append(element('strong','Agent assessment'))
    for(const [label,text] of [['What could change',impact],['Safer option',alternative]]){
      if(!text) continue
      const row=element('div'),copy=element('p',text)
      copy.dir='auto'
      row.append(element('b',label),copy)
      assessment.append(row)
    }
    anchor.after(assessment)
    describe(assessment)
  }
  let disposed=false,blocked=false,request,timeout,expires=0,version=0
  const fresh=()=>!disposed && host.isConnected && valid() && !document.hidden
  const viewer=interactive?element('div',null,'br-surface'):null
  let surface,loading=false
  if(viewer) host.append(viewer)
  async function mount(){
    if(!viewer || surface || loading || blocked || !fresh()) return
    loading=true
    info.textContent='Connecting to this tab…'
    try{
      const {browserSurface}=await import('/browser-surface.js')
      if(blocked || !fresh()) return
      info.textContent=''
      surface=browserSurface({host:viewer,ref,details,read,valid})
      badge.textContent='You control this tab'
    }catch{
      if(blocked || !fresh()) return
      viewer.replaceChildren()
      info.textContent='Couldn’t open this tab. The agent is still paused.'
      actions.replaceChildren(button('Try again',()=>{actions.replaceChildren();void mount()}))
    }finally{loading=false}
  }
  function controls(){
    for(const node of host.querySelectorAll(':scope > .br-actions button,:scope > .br-content button')){
      const disabled=blocked || !!request
      if(disabled!==node.disabled) node.disabled=disabled
    }
  }
  function button(text,go,cls){
    const node=element('button',text,cls)
    node.type='button'
    node.onclick=e=>{if(e.isTrusted && fresh() && !node.disabled && !blocked && !request) go()}
    return node
  }
  function erase(){
    version++
    clearTimeout(timeout)
    request?.abort()
    request=null
    info.textContent=''
    content.replaceChildren()
    controls()
  }
  function choose(id,control,text,place){
    const stamp=version
    place.replaceChildren(element('span',text))
    const accept=button('Click once and hand back',()=>{
      if(stamp!==version || performance.now()>=expires) return expire()
      reply('click',{previewId:id,controlId:control})
    },'br-commit')
    place.append(accept)
    accept.focus()
  }
  function expire(){
    erase()
    info.textContent='Preview expired. Refresh it to check the current controls.'
  }
  function render({preview,liveTab:tab,handoffId,previewId}){
    if(tab!==liveTab || handoffId!==ref.handoffId || !preview || !Array.isArray(preview.controls) ||
        preview.controls.length>150 || typeof preview.text!=='string') throw Error()
    const map=element('div',null,'br-map')
    map.setAttribute('aria-hidden','true')
    const list=element('div',null,'br-list'),selection=element('div',null,'br-selection')
    const controls=preview.controls.slice(0,100)
    let selectable=false
    for(const c of controls){
      if(!c || typeof c.label!=='string' || !c.label.trim()) continue
      const label=c.label.slice(0,140),highlight=c.target===true
      const enabled=!highlight && c.role==='button' && uuid(previewId) && uuid(c.controlId)
      const pick=()=>choose(previewId,c.controlId,'Use “'+label+'” instead of the proposed action?',selection)
      if([c.x,c.y,c.width,c.height].every(n=>Number.isFinite(n) && n>=0 && n<=1) && c.width && c.height){
        const mark=element('span',null,highlight?'br-mark br-target':'br-mark')
        Object.assign(mark.style,{left:c.x*100+'%',top:c.y*100+'%',width:c.width*100+'%',height:c.height*100+'%'})
        mark.title=label
        map.append(mark)
      }
      const labelEl=enabled?button(label,pick):element('span',label)
      labelEl.dir='auto'
      const row=element('div')
      row.append(element('small',highlight?'Proposed':String(c.role||'Control').slice(0,22)),labelEl)
      if(highlight) row.className='br-target'
      list.append(row)
      selectable||=enabled
    }
    if(map.childElementCount) content.append(map)
    if(preview.text){
      const text=element('p',preview.text.slice(0,3500),'br-copy')
      text.dir='auto'
      content.append(text)
    }
    if(list.childElementCount) content.append(list)
    content.append(selection)
    info.textContent=selectable?'Select another button to replace this step. Check the label before confirming.':'Public page preview · Text and layout only'
    expires=performance.now()+30000
    timeout=setTimeout(expire,30000)
  }
  async function preview(){
    erase()
    const stamp=version
    const controller=request=new AbortController()
    const abort=setTimeout(()=>controller.abort(),12000)
    info.textContent='Reading the current page…'
    controls()
    try{
      const data=await read({op:'browserPreview',...ref},controller.signal)
      if(!fresh() || stamp!==version) return
      if(controller.signal.aborted) throw Error()
      render(data)
    }catch{
      if(stamp===version && fresh()) info.textContent='Preview unavailable. Check the current request before continuing.'
    }finally{
      clearTimeout(abort)
      if(stamp===version){request=null;controls()}
    }
  }
  if(background && kind==='approval'){
    if(start){
      confirm.textContent='Run in background'
      if(canOpenWindow){
        actions.append(button('Open in window',()=>reply('approve',{browserMode:'visible'})))
        hint.textContent+=details.canControl===true?' Choose a window to work directly on that computer.':
          ' Choose a window to take over the same tab on that computer.'
      }
    }
    if(canPreview && liveTab) actions.append(button('Preview page',preview,'br-preview'))
    if(liveTab && !takeover.hidden) describeTakeover(takeover,browserMode,sameTab)
  }
  function pause(){
    erase()
    if(surface){
      badge.textContent='Agent paused'
      surface.block(true)
    }
  }
  function resume(){
    if(document.hidden || blocked || (viewer && !fresh())) return pause()
    if(surface){
      surface.block(false)
      badge.textContent='You control this tab'
    }else if(viewer && !actions.childElementCount) void mount()
  }
  document.addEventListener('visibilitychange',resume)
  window.addEventListener('pagehide',pause)
  window.addEventListener('pageshow',resume)
  if(viewer) queueMicrotask(mount)
  return {
    block(value){
      if(disposed) return
      if(blocked===value){
        if(viewer && !blocked && !surface && !actions.childElementCount) void mount()
        return
      }
      blocked=value
      if(value) pause()
      else resume()
      controls()
    },
    dispose(){
      if(disposed) return
      disposed=true
      erase()
      surface?.dispose()
      for(const term of anchor.querySelectorAll('.br-action')){
        term.classList.remove('br-action')
        term.textContent='Action'
      }
      anchor.querySelector('.br-origin')?.classList.remove('br-origin')
      for(const node of described){
        for(const control of [confirm,takeover]){
          const refs=control.getAttribute('aria-describedby')?.split(/\s+/)
          if(!refs?.includes(node.id)) continue
          if(refs.length===1) control.removeAttribute('aria-describedby')
          else control.setAttribute('aria-describedby',refs.filter(id=>id!==node.id).join(' '))
        }
        node.removeAttribute('id')
      }
      host.replaceWith(anchor)
      document.removeEventListener('visibilitychange',resume)
      window.removeEventListener('pagehide',pause)
      window.removeEventListener('pageshow',resume)
      takeover.textContent='Take over tab'
      takeover.removeAttribute('title')
    }
  }
}
