// Render an exact owner review from transient structured text and controls.
// No frame, cookies, field values or user-supplied markup are persisted.
function element(tag,text,cls){
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text) node.textContent=text
  return node
}
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
export function describeTakeover(button,mode){
  const separate=mode==='background'
  button.textContent=separate?'Finish on my device':'Take over tab'
  button.title=separate?'Pause Agent and complete the private step in your own browser':
    'Pause Agent to use the current Luma Browser tab on the coordinator'
}
export function browserFields(h){
  if(!['visible','background'].includes(h?.browserMode)) return {}
  return {browserMode:h.browserMode,...(typeof h.canOpenWindow==='boolean'?{canOpenWindow:h.canOpenWindow}:{}),canPreview:h.canPreview===true}
}
export function browserReview({anchor,confirm,takeover,ref,details,kind,read,reply,valid}){
  const {browserMode,canOpenWindow,canPreview,liveTab}=details
  if(!browserMode) return
  const start=kind==='approval' && typeof details.canOpenWindow==='boolean' && !liveTab && !canPreview
  const background=browserMode==='background'
  const host=element('section',null,'br-panel')
  host.setAttribute('aria-label','Browser session')
  const title=element('strong',background?'Background browser':'Browser window')
  const hint=element('p',!background?'Keep this desktop awake and available to take over the same tab.':
    kind==='browser'?'Open the public starting page on your device. You handle the private step. Luma gets your confirmation only.':
    start?'The coordinator needs to be awake. Its display can be off.':
    'This tab runs on the coordinator with no visible window.')
  const actions=element('div',null,'br-actions')
  const content=element('div',null,'br-content')
  const info=element('p',null,'br-note')
  info.role='status'
  host.append(title,hint,actions,info,content)
  anchor.after(host)
  let disposed=false,blocked=false,request,timeout,expires=0,version=0
  const fresh=()=>!disposed && host.isConnected && valid() && !document.hidden
  function controls(){
    for(const node of host.querySelectorAll('button')){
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
        hint.textContent+=' Choose a window if you want to take over the same tab on that computer.'
      }
    }
    if(canPreview && liveTab) actions.append(button('Preview page',preview,'br-preview'))
    if(liveTab && !takeover.hidden) takeover.textContent='Finish on my device'
  }
  const clearHidden=()=>{if(document.hidden) erase()}
  document.addEventListener('visibilitychange',clearHidden)
  window.addEventListener('pagehide',erase)
  return {
    block(value){
      if(blocked===value) return
      blocked=value
      if(value) erase()
      controls()
    },
    dispose(){
      disposed=true
      erase()
      host.remove()
      document.removeEventListener('visibilitychange',clearHidden)
      window.removeEventListener('pagehide',erase)
      takeover.textContent='Take over tab'
    }
  }
}
