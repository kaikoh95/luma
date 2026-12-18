// Render an exact owner review from a transient public image, text and controls.
// No frame, cookies, field values or user-supplied markup are persisted.
function element(tag,text,cls){
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text) node.textContent=text
  return node
}
let descriptionId=0
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
// Preserve an offer while the viewer is closed, never its image or controls.
// Opening the dialog or returning from a different tab requests a fresh view.
const visible=node=>!node.closest('[hidden],dialog:not([open])')
function watchViewer(node,update){
  const observer=new MutationObserver(update)
  for(let el=node;el;el=el.parentElement) observer.observe(el,{attributeFilter:['open','hidden']})
  return observer
}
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
export function browserReview({dock,anchor,confirm,takeover,ref,details,kind,read,reply,valid,busy,openDesktop}){
  const {browserMode,canPreview,liveTab}=details
  const approval=kind==='approval',background=browserMode==='background'
  const start=approval && background && !liveTab && !canPreview
  const website=kind==='browser'?details.website:start?/^(?:Read|Open) (https:\/\/\S+)$/.exec(details.action)?.[1]:undefined
  let desktop
  if(openDesktop && publicStart(website) && new URL(website).origin===details.origin){
    desktop=element('button','Open in Desktops','minor br-open-desktop')
    desktop.type='button'
    desktop.setAttribute('aria-haspopup','dialog')
    desktop.setAttribute('aria-controls','chat-remote-dialog')
    desktop.onclick=event=>{
      if(event.isTrusted && desktop.isConnected && !confirm.disabled && valid() && !document.hidden)
        openDesktop(website)
    }
    confirm.after(desktop)
  }
  if(!['visible','background'].includes(browserMode) || !['approval','browser'].includes(kind))
    return desktop?{block(value){desktop.disabled=value},dispose(){desktop.remove()}}:undefined
  const sameTab=background && details.canControl===true && !!liveTab && !details.website
  const interactive=sameTab && !approval
  const previewable=approval && background && canPreview===true && !!liveTab && !details.website
  const host=element('section',null,'br-panel')
  host.setAttribute('aria-label','Browser session')
  const header=element('div',null,'br-heading')
  const title=element('strong',background?'Luma Browser':'Browser window','br-mode')
  const badge=element('span',approval?'Awaiting review':interactive?'Agent paused':'Your turn','br-state')
  header.append(title,badge)
  const hint=element('p',null,'br-hint')
  if(interactive) hint.hidden=true
  else if(sameTab) hint.textContent='Take over to browse here. The agent will pause and skip this step.'
  else if(!background) hint.textContent=approval?'Keep the computer awake to use this tab in its browser window.':
    'The agent is paused. Finish in the browser window on the computer above, then hand back.'
  else if(!approval) hint.textContent='Open the starting page on your device. Only your confirmation goes back to the agent.'
  else if(start) hint.textContent='The tab opens in Luma. Keep the computer awake and connected.'
  else if(previewable) hint.hidden=true
  else hint.textContent='This request has no public preview. Check the site and action before continuing.'
  const actions=element('div',null,'br-actions')
  const content=element('div',null,'br-content')
  const info=element('p',null,'br-note')
  info.role='status'
  info.setAttribute('aria-atomic','true')
  // Keep the original facts and any verified site link in their described-by
  // relationships. Never rebuild URLs from page text or turn them into links.
  anchor.before(host)
  // Keep the exact proposal and its decision in chat. The temporary browser
  // is only inspected when its viewer is actually open.
  const pinned=dock && (interactive || previewable)
  const panel=pinned?element('section',null,'br-panel br-pinned'):host
  const dialog=pinned?dock.closest('dialog'):null
  host.append(header,anchor,hint)
  if(pinned){
    panel.setAttribute('aria-label','Browser in chat')
    dock.append(panel)
    const name=element('strong',details.origin||'Luma Browser','br-mode')
    if(dialog && interactive && details.machine) name.append(element('small',details.machine))
    actions.append(name)
  }
  panel.append(actions,info,content)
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
  const fresh=()=>!disposed && host.isConnected && panel.isConnected && valid() && !document.hidden && (!dialog || visible(panel))
  const viewer=interactive?element('div',null,'br-surface'):null
  let surface,loading=false,expanded,expand,previewViewport,retry,decisions
  const choices=new Map()
  if(background && approval && liveTab && !takeover.hidden) describeTakeover(takeover,browserMode,sameTab)
  if(dialog){
    // Show the proposed change in the viewer too. Forward only to the original
    // live controls, which revalidate this exact turn and request before sending.
    const buttons=interactive?actions:element('div',null,'br-actions')
    if(approval){
      const proposal=element('div',null,'br-advice')
      for(const [name,text] of [['Machine',details.machine],['Proposed action',details.action],
        ['What could change',impact],['Safer option',alternative]]){
        if(!text) continue
        const row=element('div'),copy=element('p',text)
        copy.dir='auto'
        row.append(element('b',name),copy)
        proposal.append(row)
      }
      panel.append(proposal,buttons)
    }
    for(const source of [takeover,confirm]){
      if(source.hidden) continue
      const proxy=button(source.textContent,()=>{
        if(!source.isConnected || source.disabled || source.closest('[hidden]')) return
        dialog.close()
        source.click()
      },'br-toggle')
      buttons.append(proxy)
      choices.set(proxy,source)
    }
    decisions=new MutationObserver(controls)
    for(const source of choices.values()) decisions.observe(source,{attributeFilter:['disabled','hidden']})
    controls()
  }
  function minimize(){expanded?.()}
  if(viewer) panel.append(viewer)
  if(viewer && !dialog){
    function show(returnTo){
      if(expanded || blocked || !fresh()) return
      expanded=expandedBrowser(viewer,details.origin,()=>{
        expanded=null
        panel.append(viewer)
        if(!disposed && !blocked) returnTo.focus({preventScroll:true})
      })
      return expanded
    }
    expand=button('Expand browser',()=>show(expand),'br-toggle')
    expand.setAttribute('aria-haspopup','dialog')
    if(pinned) actions.append(expand)
    else header.append(expand)
    // The floating panel may be looking at the same handoff. Move its
    // existing viewer instead of issuing a second, conflicting inspection.
    activeReview={ref,show}
  }
  async function mount(){
    if(!viewer || surface || loading || blocked || !fresh()) return
    loading=true
    info.textContent='Connecting to this tab…'
    try{
      const {browserSurface}=await import('/browser-surface.js')
      if(blocked || !fresh()) return
      info.textContent=''
      surface=browserSurface({host:viewer,ref,details,read,valid,busy})
      badge.textContent='You control this tab'
    }catch{
      if(blocked || !fresh()) return
      viewer.replaceChildren()
      info.textContent='Couldn’t open this tab. The agent is still paused.'
      retry=button('Try again',()=>{retry.remove();retry=null;void mount()})
      actions.append(retry)
    }finally{loading=false}
  }
  function controls(){
    if(expand) expand.disabled=blocked
    for(const node of panel.querySelectorAll(':scope > .br-actions button,:scope > .br-content button')){
      const source=choices.get(node)
      const disabled=blocked || !!request || !!(source?.disabled || source?.hidden)
      if(disabled!==node.disabled) node.disabled=disabled
    }
  }
  function button(text,go,cls){
    const node=element('button',text,cls)
    node.type='button'
    node.onclick=e=>{if(e.isTrusted && node.isConnected && fresh() && !node.disabled && !blocked && !request) go()}
    return node
  }
  function erase(){
    version++
    clearTimeout(timeout)
    request?.abort()
    request=null
    if(previewable){
      minimize()
      expand?.remove()
      expand=null
      previewViewport=null
      content.removeAttribute('aria-busy')
    }
    info.textContent=''
    content.replaceChildren()
    controls()
  }
  function choose(id,control,text,place){
    const stamp=version
    place.replaceChildren(element('span',text))
    const accept=button('Click once and hand back',()=>{
      if(stamp!==version || performance.now()>=expires) return expire()
      if(dialog) dialog.close()
      reply('click',{previewId:id,controlId:control})
    },'br-commit')
    place.append(accept)
    accept.focus()
  }
  function expire(){
    // Expiring an alternate click must not close the approved tab or
    // its image. Discard every hit target, including in expanded view.
    const viewport=previewViewport
    if(!viewport || blocked || !fresh()) erase()
    else{
      version++
      viewport.querySelectorAll('.br-mark').forEach(mark=>mark.remove())
      for(const child of [...content.children]) if(child!==viewport) child.remove()
    }
    info.textContent='Preview expired. Refresh it to check the current controls.'
  }
  function render({preview,previewId},image){
    const map=element('div',null,'br-frame')
    if(image){
      map.append(image)
      const viewport=previewViewport=element('div',null,'br-viewport')
      viewport.setAttribute('role','region')
      viewport.setAttribute('aria-label','Page preview')
      viewport.append(map)
      content.append(viewport)
      if(!dialog){
        expand=button('Expand preview',()=>{
          if(expanded) return
          viewport.tabIndex=0
          expanded=expandedBrowser(viewport,details.origin,()=>{
            expanded=null
            viewport.removeAttribute('tabindex')
            content.prepend(viewport)
            if(fresh() && !blocked) expand.focus({preventScroll:true})
          })
        },'br-toggle')
        expand.setAttribute('aria-haspopup','dialog')
        actions.append(expand)
      }
    }
    const list=element('div',null,'br-list'),selection=element('div',null,'br-selection')
    const controls=preview.controls.slice(0,100)
    let selectable=false
    for(const c of controls){
      if(!c || typeof c.label!=='string' || !c.label.trim()) continue
      const label=c.label.slice(0,140),highlight=c.target===true
      const enabled=!highlight && c.role==='button' && uuid(previewId) && uuid(c.controlId)
      const pick=()=>{
        minimize()
        choose(previewId,c.controlId,'Use “'+label+'” instead of the proposed action?',selection)
      }
      // Only exact alternative button IDs can be reviewed. Pixels and proposed targets
      // cannot dispatch an action, even in the expanded view.
      if(image && (highlight || enabled) && [c.x,c.y,c.width,c.height].every(n=>Number.isFinite(n) && n>=0 && n<=1) &&
        c.width && c.height && c.x+c.width<=1.000001 && c.y+c.height<=1.000001){
        const mark=enabled?button('',pick,'br-mark'):element('span',null,'br-mark br-target')
        if(enabled) mark.setAttribute('aria-label','Review “'+label+'”')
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
    if(preview.text || list.childElementCount){
      const transcript=element('details',null,'br-transcript')
      transcript.append(element('summary',selectable?'Page details and other actions':'Page details'))
      if(preview.text){
        const text=element('p',preview.text.slice(0,3500),'br-copy')
        text.dir='auto'
        transcript.append(text)
      }
      if(list.childElementCount) transcript.append(list)
      content.append(transcript)
    }else if(!image){
      info.textContent='No public content to show. Refresh the preview before continuing.'
      return
    }
    content.append(selection)
    info.textContent=image?'':'Page image unavailable. Refresh the preview to try again.'
    expires=performance.now()+30000
    timeout=setTimeout(expire,30000)
  }
  async function preview(){
    erase()
    const stamp=version
    const controller=request=new AbortController()
    const abort=setTimeout(()=>controller.abort(),15000)
    info.textContent='Reading the current page…'
    content.setAttribute('aria-busy','true')
    controls()
    try{
      const data=await read({op:'browserPreview',...ref},controller.signal)
      if(!fresh() || stamp!==version) return
      const page=data?.preview
      if(data?.liveTab!==liveTab || data.handoffId!==ref.handoffId || !page || page.private ||
        !Array.isArray(page.controls) || page.controls.length>150 || typeof page.text!=='string') throw Error()
      const image=await picture(page.frame)
      if(!fresh() || stamp!==version) return
      if(controller.signal.aborted) throw Error()
      render(data,image)
    }catch{
      if(stamp===version && fresh()) info.textContent=controller.signal.aborted?
        'The tab took too long to respond. Refresh the preview to try again.':
        'The page may have changed or become private. Refresh the preview before continuing.'
    }finally{
      clearTimeout(abort)
      if(stamp===version){request=null;content.removeAttribute('aria-busy');controls()}
    }
  }
  if(background && kind==='approval'){
    if(start){
      confirm.textContent='Open in Luma'
      describe(hint)
    }
    if(previewable) actions.append(button('Refresh preview',preview,'br-preview'))
  }
  function pause(){
    erase()
    if(surface){
      badge.textContent='Agent paused'
      surface.block(true)
    }
  }
  function resume(){
    if(!fresh() || blocked) return pause()
    if(previewable && !request && !content.childElementCount && !info.textContent) void preview()
    if(surface){
      surface.block(false)
      badge.textContent='You control this tab'
    }else if(viewer && !retry) void mount()
  }
  const visibility=dialog && watchViewer(panel,resume)
  document.addEventListener('visibilitychange',resume)
  window.addEventListener('pagehide',pause)
  window.addEventListener('pageshow',resume)
  if(viewer) queueMicrotask(mount)
  if(previewable) queueMicrotask(resume)
  return {
    block(value){
      if(disposed) return
      if(blocked===value){
        if(viewer && !blocked && !surface && !retry) void mount()
        return
      }
      blocked=value
      if(desktop) desktop.disabled=value
      if(value){minimize();pause()}
      else resume()
      controls()
    },
    dispose(){
      if(disposed) return
      disposed=true
      desktop?.remove()
      visibility?.disconnect()
      decisions?.disconnect()
      if(activeReview?.ref===ref) activeReview=undefined
      minimize()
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
      if(pinned) panel.remove()
      host.replaceWith(anchor)
      document.removeEventListener('visibilitychange',resume)
      window.removeEventListener('pagehide',pause)
      window.removeEventListener('pageshow',resume)
      takeover.textContent='Take over tab'
      takeover.removeAttribute('title')
    }
  }
}

async function picture(frame){
  if(!frame) return
  try{
    const {validBrowserFrame}=await import('/browser-surface.js')
    if(!validBrowserFrame(frame)) return
    const image=element('img')
    image.alt='Public page before the proposed action'
    image.draggable=false
    image.src='data:image/jpeg;base64,'+frame
    await image.decode()
    return image
  }catch{
    // A blocked or undecodable image still leaves the verified text and controls.
  }
}

// Planning offers carry a short-lived read capability. Keep one viewer in
// the chat, but never transfer its pixels or interaction refs across offers.
export function browserMonitor(host,read){
  let turn,key,stop,timer,close,pending,visibility
  function clear(){
    key=undefined
    visibility?.disconnect()
    visibility=null
    clearTimeout(timer)
    stop?.abort()
    stop=null
    close?.()
    host.replaceChildren()
  }
  function reset(){
    clear()
    pending=turn=undefined
  }
  function sync(offer,scope,current){
    if(!scope || document.hidden) return reset()
    if(scope!==turn) reset()
    turn=scope
    // A reviewed action and an agent-controlled tab have different
    // permissions. Leave the dock in place during their exchange.
    const review=host.previousElementSibling?.firstElementChild
    if(review) pending=true
    if(offer?.mode!=='background' || offer.canPreview!==true){
      if(key) clear()
      if(pending && !host.childElementCount){
        const wait=element('div',null,'br-panel br-pending')
        wait.append(element('strong','Luma Browser','br-mode'),element('span','Updating view…','br-state'))
        host.append(wait)
      }
      return
    }
    if(offer.key===key) return
    clear()
    pending=true
    key=offer.key
    const valid=()=>!document.hidden && scope===turn && host.isConnected && visible(host) &&
      current()?.key===offer.key && key===offer.key
    const {chatId,turnId,handoffId}=offer.ref||offer
    const header=element('div',null,'br-heading')
    const panel=element('section',null,'br-panel br-pinned')
    const status=element('span','Luma is browsing','br-state')
    const expand=element('button','Expand browser','br-toggle')
    expand.type='button'
    expand.hidden=true
    expand.setAttribute('aria-haspopup','dialog')
    const dialog=host.closest('dialog')
    header.append(element('strong','Luma Browser','br-mode'),status)
    if(dialog){
      const take=element('button',null,'br-toggle')
      take.type='button'
      describeTakeover(take,offer.mode,offer.canControl)
      take.onclick=event=>{
        const original=document.getElementById('session-takeover')
        if(!event.isTrusted || !take.isConnected || !valid() || !original || original.hidden || original.disabled) return
        dialog.close()
        original.click()
      }
      header.append(take)
    }else header.append(expand)
    const view=element('div',null,'br-viewport')
    view.setAttribute('aria-busy','true')
    panel.append(header,view)
    host.append(panel)
    expand.onclick=event=>{
      if(!event.isTrusted || !valid() || close || !view.querySelector('img') || document.querySelector('dialog[open]')) return
      close=expandedBrowser(view,'Luma Browser',()=>{
        close=null
        if(!valid()) return
        panel.append(view)
        expand.focus({preventScroll:true})
      })
    }
    async function refresh(controller){
      const active=()=>!controller.signal.aborted && valid()
      if(!active()) return
      try{
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(12000)])
        const data=await read({op:'browserPreview',chatId,turnId,handoffId},signal)
        if(!active()) return
        const image=data?.handoffId===handoffId && data.liveTab===offer.tab && await picture(data.preview?.frame)
        if(!active()) return
        if(!image || signal.aborted) throw Error()
        image.alt='Current public page while Luma browses'
        const frame=element('div',null,'br-frame')
        frame.append(image)
        view.replaceChildren(frame)
        expand.hidden=false
      }catch{
        if(!active()) return
        close?.()
        expand.hidden=true
        view.replaceChildren(element('p','Waiting for a public view of the page.','br-note'))
      }
      view.removeAttribute('aria-busy')
      timer=setTimeout(()=>refresh(controller),3000)
    }
    function update(){
      if(!valid()){
        stop?.abort()
        stop=null
        clearTimeout(timer)
        view.replaceChildren()
        view.setAttribute('aria-busy','true')
      }else if(!stop) void refresh(stop=new AbortController())
    }
    if(dialog) visibility=watchViewer(host,update)
    update()
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden) reset()})
  window.addEventListener('pagehide',reset)
  return sync
}

let activeReview
function expandedBrowser(viewer,origin,onClose){
  const dialog=element('dialog',null,'br-expanded')
  dialog.setAttribute('aria-label','Luma Browser')
  const toolbar=element('header',null,'br-heading')
  const back=element('button','Back to chat','br-toggle')
  back.type='button'
  toolbar.append(element('strong',origin||'Luma Browser','br-mode'),back)
  const body=element('section',null,'br-panel')
  body.append(toolbar,viewer)
  dialog.append(body)
  function close(){
    if(!dialog.isConnected) return
    dialog.close()
    dialog.remove()
    onClose()
  }
  back.onclick=close
  dialog.oncancel=e=>{e.preventDefault();close()}
  dialog.onclose=close
  dialog.onclick=e=>{if(e.target===dialog) close()}
  document.body.append(dialog)
  dialog.showModal()
  return close
}

// A transcript can only identify the tab. Recheck the exact owner session
// before mounting a surface, including when a hidden chat becomes visible.
const browserIdentity=row=>row && JSON.stringify([row.chatId,row.turnId,row.target,row.agent.handoff.id,
  row.browserOnly,row.browserChatId,row.browserTurnId,row.browserOrigin])

export function popupBrowser(button,read,inline){
  let key,close
  function sync(row){
    const h=row?.agent?.handoff
    const ready=read && row?.luma && !row.linked && !row.parentChatId && row.state==='running' &&
      !row.agent?.pending && h?.kind==='browser' && uuid(h.id)
    const next=ready?browserIdentity(row):undefined
    if(next===key) return
    key=next
    close?.()
    button.hidden=!ready
    button.onclick=null
    if(!ready) return
    if(inline) return show(row,next)
    button.onclick=event=>{
      if(!event.isTrusted || next!==key || document.hidden || document.querySelector('dialog[open]')) return
      const card=activeReview?.ref
      if(card?.chatId===row.chatId && card.turnId===row.turnId && card.handoffId===h.id)
        close=activeReview.show(button)
      else show(row,next)
    }
  }
  function show(row,id){
    const {chatId,turnId}=row,handoffId=row.agent.handoff.id
    const viewer=element('div',null,'br-surface')
    const status=element('p','Checking the browser…','br-note')
    status.role='status'
    viewer.append(status)
    let surface,stop,end,collapse,disposed=false,origin=row.browserOrigin||'Luma Browser'
    const toolbar=()=>viewer.closest('dialog')?.querySelector('.br-heading')||inline
    const expand=()=>{
      if(disposed || collapse || document.hidden || document.querySelector('dialog[open]')) return
      collapse=expandedBrowser(viewer,origin,()=>{
        collapse=null
        if(!inline) return dispose()
        if(!disposed && key===id){
          if(end) inline.append(end)
          inline.append(viewer)
        }
      })
      if(end) toolbar().append(end)
    }
    function clear(){
      stop?.abort()
      stop=null
      surface?.dispose()
      surface=null
      end?.remove()
      end=null
    }
    function dispose(){
      if(disposed) return
      disposed=true
      document.removeEventListener('visibilitychange',visibility)
      clear()
      viewer.remove()
      collapse?.()
      close=undefined
    }
    function visibility(){
      if(!document.hidden) return void load()
      if(!inline) return dispose()
      collapse?.()
      clear()
      viewer.replaceChildren()
    }
    async function load(){
      if(stop || document.hidden || key!==id) return
      const controller=stop=new AbortController()
      const valid=()=>!controller.signal.aborted && key===id && !document.hidden && viewer.isConnected
      const signal=()=>AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])
      status.textContent='Checking the browser…'
      viewer.replaceChildren(status)
      try{
        const {session}=await read({op:'status',chatId,turnId},signal())
        if(!valid()) return
        const h=session?.agent?.handoff
        if(!session?.luma || session.linked || session.parentChatId || session.state!=='running' ||
          session.agent?.pending || h?.kind!=='browser' || browserIdentity(session)!==id) throw Error()
        if(h.website!==undefined || h.canControl!==true || h.browserMode!=='background' || !/^b[1-9]\d{0,7}$/.test(h.liveTab) ||
          !publicStart(h.origin) || new URL(h.origin).origin!==h.origin){
          status.textContent='This step needs a separate browser. Review the request in chat.'
          return
        }
        if(row.browserOnly && h.origin!==row.browserOrigin) throw Error()
        const {browserSurface}=await import('/browser-surface.js')
        if(!valid()) return
        origin=h.origin
        toolbar().querySelector('.br-mode').textContent=origin
        if(row.browserOnly){
          end=element('button','Close tab','br-toggle')
          end.type='button'
          end.onclick=async event=>{
            if(!valid() || !event.isTrusted || end.disabled) return
            end.disabled=true
            surface.block(true)
            try{
              const result=await read({op:'stop',chatId,turnId},signal())
              if(!result?.ok) throw Error()
              if(valid()) dispose()
            }catch{
              if(!valid()) return
              end.remove()
              surface.dispose()
              status.textContent='Couldn’t confirm the close. Check the tab in Remotes.'
              viewer.append(status)
            }
          }
          toolbar().append(end)
        }
        surface=browserSurface({host:viewer,ref:{chatId,turnId,handoffId},details:h,read,valid,
          busy:value=>{if(end) end.disabled=value}})
      }catch{
        if(!valid()) return
        status.textContent='This tab is unavailable. Check the latest request in chat.'
        if(inline){
          const retry=element('button','Retry','br-toggle')
          retry.type='button'
          retry.onclick=()=>{if(valid()){clear();void load()}}
          viewer.append(retry)
        }
      }
    }
    close=dispose
    if(inline){
      inline.append(viewer)
      button.onclick=event=>{if(event.isTrusted && key===id) expand()}
    }else expand()
    document.addEventListener('visibilitychange',visibility)
    void load()
  }
  return sync
}

// Shared by the address field and the manual tab launcher. Inspect the raw
// path before URL normalization, including query keys and hash routes.
export function publicStart(value){
  if(typeof value!=='string' || value.length>495 || !value.isWellFormed() || /[\s\\\p{C}]/u.test(value)) return false
  const [base,...suffix]=value.split(/[?#]/)
  const match=/^https:\/\/([a-z0-9.-]+)(\/.*)?$/i.exec(base)
  if(!match) return false
  try{
    const url=new URL(value),host=url.hostname
    if(url.href.length>495 || host!==match[1].toLowerCase() || host.length>253 ||
       !/\.[a-z]{2,63}$/.test(host) || url.pathname.includes('//') ||
       /(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$/i.test(host)) return false
    const labels=host.split('.')
    if(!labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false
    const parts=suffix.flatMap(s=>s.split(/[&/]/)).flatMap(pair=>{
      const [key,...values]=pair.split('=')
      const name=decodeURIComponent(key).normalize('NFKC').replace(/[-_. ]/g,'')
      if(values.length && /(?:code|token|secret|auth|signature|password|session|credential|passkey|apikey|accesskey|^(?:key|sig|pin|ticket|state|jwt|sid|pwd|otp))$/i.test(name)) throw Error()
      return [key,...values].map(v=>v.replaceAll('+',' '))
    })
    return [...labels,...(match[2]||'').split('/'),...parts].every(raw=>{
      const part=decodeURIComponent(raw).normalize('NFKC')
      return part!=='.' && part!=='..' && /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(part) &&
        !/(?:^|[-_. ])(?:log[-_ ]?(?:in|out|on)|sign[-_ ]?(?:in|out|up)|register|sso|oauth2?|auth|authorize|authentication|callback|accounts?|admin|sessions?|password|passcode|reset|verify|activate|confirm|invites?|join|pair|unsubscribe|webhooks?|checkout|payment|billing|delete|tokens?|secret|api[-_ ]?key|bearer|private)(?:$|[-_. ])/i.test(part) &&
        !/(?:^|[._-])(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|eyJ)[\w-]{8,}|[a-z\d]{32,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i.test(part)
    })
  }catch{return false}
}

// A transcript can identify a result. Only a live owner session can supply
// a browser, and it has a separate handoff and IDs from the finished turn.
export function returnedBrowsers(state){
  if(state?.account?.id!=='owner' || state.account.role!=='owner') return []
  return (state.browserSessions||[]).filter(t=>t.browserOnly && t.luma && !t.linked && !t.parentChatId &&
    (!t.self || t.self===state.self) && (!t.accountId || t.accountId==='owner') && t.state==='running' &&
    uuid(t.browserChatId) && uuid(t.browserTurnId) && uuid(t.chatId) && uuid(t.turnId) &&
    t.agent?.handoff?.kind==='browser' && uuid(t.agent.handoff.id) &&
    publicStart(t.browserOrigin) && new URL(t.browserOrigin).origin===t.browserOrigin)
}

// The floating panel and the transcript can both reference the same
// live result. Move one viewer between them so independent inspections
// cannot invalidate each other's action references. No frames go into chat.
const resultViews=new Map()
export function browserResults(read){
  const owned=new Set()
  return (tabs=[],target)=>{
    const visible=new Map()
    for(const row of tabs){
      const host=target(row)
      if(host) visible.set(browserIdentity(row),{host,row})
    }
    for(const key of owned) if(!visible.has(key)){
      const card=resultViews.get(key)
      owned.delete(key)
      card.hosts.delete(owned)
      if(card.hosts.size) Array.from(card.hosts.values()).at(-1).append(card.node)
      else{
        card.sync()
        card.node.remove()
        resultViews.delete(key)
      }
    }
    for(const [key,{host,row}] of visible){
      if(!resultViews.has(key)){
        const node=element('div',null,'br-panel br-result')
        const site=element('strong',row.browserOrigin,'br-mode'),button=element('button','Open browser','br-toggle')
        button.type='button'
        button.setAttribute('aria-haspopup','dialog')
        node.append(site,button)
        resultViews.set(key,{node,hosts:new Map(),sync:popupBrowser(button,read,node)})
      }
      const {node,hosts,sync}=resultViews.get(key)
      owned.add(key)
      hosts.set(owned,host)
      const container=Array.from(hosts.values()).at(-1)
      if(node.parentElement!==container) container.append(node)
      sync(row)
    }
  }
}

// Manual tabs are ephemeral. Agent tasks live in Chats and are linked here
// only while active. Recover an acknowledged task if its sender disconnected.
export function browserIndex(state,threads,turns,disabledReason=''){
  if(state?.account?.id!=='owner' || state.account.role!=='owner')
    return {machines:[],rows:[],disabledReason:'Open your owner workspace to start a browser.'}
  const machines=state.devices.filter(d=>d.platform!=='web' && !d.shared && (!d.accountId || d.accountId==='owner'))
    .map(({id,name,online,capabilities})=>{
      const info=state.agent?.browserHosts?.find(b=>b.target===id)
      return {id,name,online:!!online,native:!!capabilities?.includes('open_url'),...(info?{browserInfo:info}:{})}
    })
    .sort((a,b)=>Number(b.online)-Number(a.online) || Number(b.id===state.pool?.coordinatorId)-Number(a.id===state.pool?.coordinatorId))
  const rows=[]
  const known=new Set(threads.map(t=>t.id))
  const extras=(state.chatSessions||[]).filter(s=>s.browserDelegated && !known.has(s.chatId))
  for(const turn of [...(state.browserSessions||[]),...extras]){
    if(!uuid(turn.chatId) || !uuid(turn.turnId) || turn.linked || turn.parentChatId ||
      turn.self && turn.self!==state.self || turn.accountId && turn.accountId!=='owner') continue
    const machine=machines.find(m=>m.id===turn.target)?.name||'Unavailable machine'
    rows.push({chatId:turn.chatId,turnId:turn.turnId,tab:true,machine,time:turn.updatedAt,
      ...(turn.browserChatId?{browserChatId:turn.browserChatId}:{}),
      title:turn.browserOrigin||'Open browser task',stage:turn.browserDelegated?'chat':turn.agent?.handoff?'manual':'opening'})
  }
  for(const {id,title} of threads){
    const turn=turns.get(id)
    if(!turn || turn.linked || turn.parentChatId || turn.self && turn.self!==state.self ||
      turn.accountId && turn.accountId!=='owner') continue
    const {turnId,agent,state:phase,updatedAt:time}=turn
    const handoff=agent?.handoff?.kind
    if(!turn.browserStart && !agent?.browserControl && handoff!=='browser' &&
       !agent?.steps?.some(s=>s.kind==='browser')) continue
    const machine=machines.find(d=>d.id===(turn.requestedTarget||turn.target))?.name||'Unavailable machine'
    const stage=phase==='complete'?'complete':['stopped','failed','cancelled'].includes(phase)?'stopped':
      handoff==='browser'?'manual':handoff || phase==='waiting'?'review':
      agent?.browserControl || agent?.rounds?'working':'opening'
    if(stage!=='complete' && stage!=='stopped') rows.push({chatId:id,turnId,title,machine,stage,time})
  }
  rows.sort((a,b)=>Date.parse(b.time)-Date.parse(a.time))
  if(!disabledReason && !state.agent?.enabled) disabledReason='Choose a provider in Settings to start a browser.'
  if(!disabledReason && !state.agent?.lumaAgent) disabledReason='Update Luma on your coordinator to start a browser.'
  return {machines,rows,disabledReason}
}

// Never render a site's error document or a handoff URL here. Both the
// initial handoff and a later inspection can report an HTTP failure.
function siteError(status){
  if(!Number.isInteger(status) || status<400 || status>599) return
  if(status===401) return ['Sign-in required','Open the site in your usual browser to sign in privately.']
  if(status===403) return ['The site refused access','Copy the site address and try opening it in your usual browser.']
  if(status===404) return ['Page not found','Check the address or try the site’s home page.']
  if(status===429) return ['Site temporarily limited access','This can happen on the first search. Wait before retrying, or open the site in your usual browser.']
  if(status>=500) return ['The site is having trouble','Try again later or open a different site.']
  return ['The site couldn’t open this page','Check the address or try your usual browser.']
}

// Keep the tab and its command surface alive through ordinary state updates.
// Only a successful task submission can add its turn to chat history.
function manualTab(host,ref,{call,refresh,promote,leave,edit,continueChat,setBusy}){
  host.classList.add('bl-opening')
  const stop=new AbortController()
  const top=element('div',null,'br-heading')
  const title=element('strong','Opening browser…','br-mode')
  const close=element('button','Close tab','br-toggle')
  const actions=element('div',null,'br-actions')
  actions.append(close)
  top.append(title,actions)
  const info=element('p','Connecting to this tab…','bl-status')
  info.role='status'
  const again=element('button','Check tab','br-toggle'),approve=element('button','Open site','br-toggle')
  const task=element('form',null,'bl-task'),prompt=element('input')
  prompt.placeholder='What should Luma do on this page?'
  prompt.setAttribute('aria-label','Task for Luma')
  prompt.autocomplete='off'
  prompt.required=true
  prompt.maxLength=1000
  const hand=element('button','Hand to Luma','bl-hand')
  const disclosure=element('small')
  task.append(prompt,hand,disclosure)
  const viewer=element('div',null,'br-surface')
  const problem=element('section',null,'bl-problem')
  const retry=element('button','Edit address','bl-hand'),copy=element('button','Copy site address','br-toggle')
  host.append(top,info,again,approve,viewer,task,problem)
  again.hidden=approve.hidden=task.hidden=problem.hidden=true
  let surface,offer,busy=false,reading=false
  const active=()=>!stop.signal.aborted && host.isConnected
  const valid=()=>active() && !document.hidden && !busy && visible(host)
  const update=()=>{
    hand.disabled=busy || reading || !prompt.value.trim()
    prompt.readOnly=busy
    close.disabled=busy
    setBusy(busy)
    retry.disabled=copy.disabled=again.disabled=approve.disabled=busy
  }
  const send=(op,data={},signal)=>call('sessions',{op,...ref,...data},
    AbortSignal.any([stop.signal,signal||AbortSignal.timeout(20000)]))
  const read=(data,signal)=>send('browserSurface',{handoffId:offer.id,input:data.input},signal)
  function pause(){surface?.block(true)}
  function resume(){
    if(!valid()) return pause()
    surface?.block(false)
  }
  document.addEventListener('visibilitychange',resume)
  window.addEventListener('pagehide',pause)
  window.addEventListener('pageshow',resume)
  function reset(){
    surface?.dispose()
    surface=undefined
    offer=undefined
    approve.hidden=task.hidden=problem.hidden=true
    problem.replaceChildren()
  }
  function showError(origin,status){
    const message=siteError(status)
    if(!message) return false
    reset()
    prompt.value=''
    const verified=publicStart(origin) && new URL(origin).origin===origin
    title.textContent=verified?origin:'Website unavailable'
    info.textContent=''
    const heading=element('div',null,'bl-reason')
    heading.append(element('span','HTTP '+status),element('strong',message[0]))
    const tools=element('div',null,'br-actions'),feedback=element('span')
    feedback.role='status'
    tools.append(retry)
    if(verified){
      copy.onclick=async event=>{
        if(!event.isTrusted || !valid() || !copy.isConnected) return
        try{
          await navigator.clipboard.writeText(origin)
          feedback.textContent='Site address copied.'
        }catch{
          feedback.textContent='Select the address above to copy it.'
        }
      }
      tools.append(copy,feedback)
    }
    problem.append(heading,element('p',message[1]),tools)
    problem.hidden=false
    return true
  }
  function dispose(){
    stop.abort()
    reset()
    prompt.value=''
    document.removeEventListener('visibilitychange',resume)
    window.removeEventListener('pagehide',pause)
    window.removeEventListener('pageshow',resume)
    host.remove()
  }
  async function check(action){
    if(busy || !active() || (action && (document.hidden || !visible(host)))) return
    // Capture the intended destination before releasing manual control.
    // Never silently fall back to a new chat or a newer turn during a delay.
    let head
    if(action==='hand' && continueChat){
      try{head=continueChat()}catch{}
      if(!uuid(head?.chatId) || !uuid(head?.turnId)){
        info.textContent='Finish the current turn before handing this tab to Luma.'
        return
      }
    }
    busy=true
    again.hidden=true
    update()
    pause()
    const accepted=action==='approve' || (action==='hand' && offer.kind==='browser') ? offer.id : null
    let answer=action==='hand'?prompt.value.trim():''
    try{
      if(action==='stop' || action==='edit'){
        const stopped=await send('stop')
        if(stopped?.ok===false) throw Error()
        if(active()){
          if(action==='edit') edit()
          else leave()
        }
        return
      }
      if(action==='approve' || (answer && offer.kind==='browser')){
        info.textContent=answer?'Preparing the tab for Luma…':'Opening the site…'
        const sent=await send('respond',{handoffId:offer.id,decision:answer?'continue':'approve'})
        if(!sent?.ok) throw Error()
      }
      reset()
      // A paired host acknowledges the handback before the task question
      // arrives. Wait for that exact turn. Never replay a mutation on timeout.
      const until=Date.now()+30000
      let delay=160,result
      while(active()){
        const data=result||await send('status')
        if(!active()) return
        const s=data?.session
        const expected=head && result?head.chatId:ref.chatId
        if(s?.chatId!==expected || s.turnId!==ref.turnId || !s.browserStart || s.parentChatId ||
          s.linked || (s.accountId && s.accountId!=='owner')) throw Error()
        if(!s.browserOnly){
          if(!s.luma || !s.browserDelegated || !s.browserPrompt?.trim() ||
            (continueChat && (!head || !result || s.browserPrompt!==prompt.value.trim()))) throw Error()
          await promote(data)
          return
        }
        if(result) throw Error()
        if(['stopped','cancelled','failed','complete'].includes(s.state)){
          title.textContent='Browser closed'
          info.textContent=s.detail?.includes('Inspect the current tab again')?
            'The page changed while it was opening. Check the address and try again.':s.detail||''
          prompt.value=''
          close.hidden=true
          actions.append(retry)
          return
        }
        title.textContent=s.browserOrigin||'Opening browser…'
        const h=s.agent?.handoff
        if(h && uuid(h.id) && h.id!==accepted){
          if(h.kind==='approval' && !h.liveTab && h.browserMode==='background' && h.origin && h.action){
            offer=h
            info.textContent=h.message
            approve.textContent=h.action
            approve.hidden=false
            return
          }
          if(h.kind==='browser' && h.website && h.origin===s.browserOrigin && showError(h.origin,h.browserStatus)) return
          if(h.kind==='question'){
            if(answer && !document.hidden && visible(host)){
              if(head){
                const latest=continueChat()
                if(latest?.chatId!==head.chatId || latest?.turnId!==head.turnId) throw Error()
              }
              info.textContent=head?'Handing the tab back to this chat…':'Starting the chat…'
              result=await send('respond',{decision:'answer',answer,handoffId:h.id,...(head?{continueChat:head}:{})})
              if(!result?.ok) throw Error()
              answer=''
              continue
            }
            info.textContent=continueChat?'Enter a task to continue this chat.':'Your tab is ready. Enter a task to start a chat.'
          }else if(h.kind==='browser' && h.canControl && h.browserMode==='background' &&
            /^b[1-9]\d{0,7}$/.test(h.liveTab) && !h.website && h.origin===s.browserOrigin){
            const {browserSurface}=await import('/browser-surface.js')
            if(!active()) return
            info.textContent=''
            offer=h
            busy=false
            surface=browserSurface({host:viewer,ref:{...ref,handoffId:h.id},details:h,read,valid,
              busy:value=>{reading=value;update()},onPrivate:status=>{
                task.hidden=true
                showError(h.origin,status)
              }})
            if(document.hidden) pause()
          }else{
            info.textContent='This page needs a private step or changed sites. Close the tab and open a public page directly.'
            again.hidden=false
            return
          }
          offer=h
          disclosure.textContent=(continueChat?'Luma continues in this chat. ':'Luma uses this tab in a new chat. ')+
            (s.agent.provider||'The selected provider')+' receives your task and the current public page.'
          task.hidden=false
          return
        }
        if(Date.now()>=until) throw Error()
        await new Promise(resolve=>setTimeout(resolve,delay))
        delay=Math.min(1200,delay*1.6)
      }
    }catch(error){
      if(!active()) return
      reset()
      info.textContent=head && error?.status===409?'This chat or tab changed. Check the tab and the latest turn before trying again.':
        error?.status===400?'Check the task. Use plain text without private details, then check the tab again.':
        'Couldn’t confirm this step. Check the tab before trying again.'
      again.hidden=false
    }finally{
      busy=false
      host.classList.remove('bl-opening')
      if(active()){update();resume();refresh()}
    }
  }
  function respond(action){
    if(!valid() || !offer || reading) return
    void check(action)
  }
  task.onsubmit=e=>{e.preventDefault();if(!hand.disabled) respond('hand')}
  prompt.oninput=update
  retry.onclick=()=>{
    if(!valid() || !retry.isConnected) return
    if(close.hidden) edit()
    else void check('edit')
  }
  close.onclick=()=>void check('stop')
  again.onclick=()=>void check()
  approve.onclick=()=>respond('approve')
  void check()
  return {dispose}
}

export function mountBrowsers(host,data,{discover,call,refresh,open,promote,settings,libraryHeader,libraryBlank,continueChat,activeTab}){
  const controller=new AbortController()
  let current=data,active
  const live=()=>!controller.signal.aborted && host.isConnected && visible(host) && !document.hidden
  const readyProvider=view=>view?.revision && view.providers?.find(p=>p.id===view.defaultProvider && p.available!==false)
  const supported=view=>view?.browserStart===true && view.browserInline===true
  function leave(){
    active?.dispose()
    active=null
    library.show()
    activeTab?.(false)
    refresh()
  }
  function show(ref,address=''){
    active?.dispose()
    const panel=element('section',null,'br-panel bl-tab')
    panel.setAttribute('aria-label','Browser tab')
    library.show(panel,ref)
    activeTab?.(true)
    active=manualTab(panel,ref,{call,refresh,promote,leave,continueChat,setBusy:library.setBusy,edit(){
      leave()
      library.edit(address)
    }})
  }
  const library=browserLibrary(host,{...data,libraryHeader,libraryBlank,settings,leave,
    async external(target,url){
      if(!live() || !current.machines.some(m=>m.id===target && m.online && m.native)) throw Error('Check the selected machine.')
      const result=await call('sessions',{op:'openSite',target,url},AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]))
      if(result?.status==='done') return 'Sent to the default browser.'
      if(result?.status==='pending' || result?.status==='running') return 'Sent to the selected machine. Check its browser.'
      throw Error('Couldn’t confirm the open request. Check the browser on the selected machine.')
    },
    open(ref){
      if(current.rows.some(r=>r.tab && r.chatId===ref.chatId && r.turnId===ref.turnId)) show(ref)
      else open(ref)
    },
    async checkMachine(target,signal){
      const view=await discover({op:'chatProviders',target},signal)
      return view?.host===target && supported(view) && !!readyProvider(view)
    },
    async start({target,url}){
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])
      let view
      try{view=await discover({op:'chatProviders',target},signal)}
      catch{throw Error('Couldn’t reach this machine. Check its connection and try again.')}
      if(!live()) return
      if(current.disabledReason || !current.machines.some(m=>m.id===target && m.online))
        throw Error('This machine is unavailable. Check its connection and try again.')
      if(view?.host!==target) throw Error('Enable AI sharing on this machine or choose another computer.')
      if(!supported(view)) throw Error('Update Luma and check for a supported browser on this machine.')
      const provider=readyProvider(view)
      if(!provider) throw Error('Choose a default AI provider on this machine first.')
      const agentChoice={id:provider.id,revision:view.revision}
      const ref={chatId:crypto.randomUUID(),turnId:crypto.randomUUID()}
      const {session}=await call('ask',{...ref,agent:true,modelFirst:true,luma:true,background:true,
        text:'Browse '+url,context:'',target,browserStart:url,browserOnly:true,agentChoice},signal)
      if(!live()) return
      if(!session?.browserOnly || session.chatId!==ref.chatId || session.turnId!==ref.turnId)
        throw Error('Couldn’t confirm the browser on this machine. Check the open tabs.')
      // A closed tab can return to the launcher. Keep only a bare site
      // the user typed here, never a redirect, path, query or fragment.
      show(ref,new URL(url).origin+'/'===url?url:'')
    }})
  return {update(next){current=next;library.update(next)},dispose(){controller.abort();active?.dispose();library.dispose()}}
}

export function browserLibrary(host,{machines=[],rows=[],disabledReason='',start,checkMachine,open,settings,external,leave,libraryHeader,libraryBlank}){
  const root=element('section',null,'browser-library chat-library')
  const dialog=host.closest('dialog')
  const header=libraryHeader('browsers',dialog?create:null),add=header.querySelector('.library-create')
  const blank=dialog?libraryBlank('browsers'):element('div',null,'library-blank bl-launcher')
  if(dialog) blank.querySelector('h2').textContent='Start a browser'
  else blank.append(element('h2','Open a browser'))
  const form=element('form',null,'bl-start'),prefix='bl-'+(++descriptionId)
  form.id=prefix
  form.noValidate=true
  form.autocomplete='off'
  add?.removeAttribute('aria-haspopup')
  add?.setAttribute('aria-controls',prefix)
  function field(name,input,id){
    const label=element('label',name)
    label.htmlFor=input.id=prefix+id
    label.append(input)
    return label
  }
  const machine=element('select'),address=element('input')
  address.type='url'
  address.required=true
  address.autocomplete='off'
  address.autocapitalize='off'
  address.spellcheck=false
  address.placeholder='https://example.com'
  address.enterKeyHint='go'
  address.dir='ltr'
  const submit=element('button','Open browser','library-create')
  submit.type='submit'
  const inputs=element('div',null,'bl-fields')
  const mode=element('select')
  mode.append(new Option('Default browser','native'),new Option('Inside Luma','managed'))
  const destination=field('Open in',mode,'-mode')
  inputs.append(field('Machine',machine,'-machine'),destination,field('Website',address,'-url'),submit)
  const hint=element('p')
  const engine=element('strong')
  hint.append(engine,'Use public HTTPS links only.')
  hint.id=prefix+'-hint'
  const alert=element('p',null,'bl-alert'),setup=element('button','Open Settings','bl-settings')
  alert.role='alert'
  alert.id=prefix+'-alert'
  address.setAttribute('aria-describedby',hint.id+' '+alert.id)
  setup.type='button'
  setup.onclick=()=>{if(!disposed && !pending) settings()}
  const status=element('p',null,'bl-status')
  status.role='status'
  const suggest=element('button',null,'bl-suggest')
  suggest.type='button'
  suggest.hidden=true
  const recovery=element('div',null,'bl-recovery')
  recovery.setAttribute('aria-live','polite')
  recovery.append(suggest)
  form.append(inputs,hint,alert,status,recovery,setup)
  blank.append(form)
  const list=element('ul',null,'cl-list')
  list.setAttribute('aria-label','Browser sessions')
  const strip=element('nav',null,'bl-switch')
  strip.setAttribute('aria-label','Browser tabs')
  root.append(header,strip,blank,list)
  host.replaceChildren(root)

  const labels={chat:'Open chat',opening:'Opening',review:'Review needed',manual:'Your turn',working:'Luma working',complete:'Complete',stopped:'Stopped'}
  const date=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
  let panel,expanded=!rows.length && !dialog,pending=false,disposed=false,target='',machineStamp,rowStamp
  let selectedTab,locked=false,stamp='',notice='',order=new Map()
  function switcher(){
    const tabs=rows.filter(row=>row.tab && row.stage!=='chat')
    if(selectedTab && !tabs.some(t=>t.turnId===selectedTab.turnId)) tabs.push(selectedTab)
    // The library is sorted by activity. Keep open tabs in their original positions.
    tabs.sort((a,b)=>(order.get(a.turnId)??Infinity)-(order.get(b.turnId)??Infinity))
    order=new Map(tabs.map((t,i)=>[t.turnId,i]))
    strip.hidden=!tabs.length || !leave
    const key=JSON.stringify([selectedTab?.turnId,tabs.map(t=>[t.turnId,t.title,t.machine])])
    if(stamp!==key){
      stamp=key
      const previous=strip.contains(document.activeElement)?document.activeElement.dataset.id:null
      strip.replaceChildren()
      function item(id,label,run){
        const button=element('button',label)
        button.type='button'
        button.dataset.id=id
        button.setAttribute('aria-pressed',String(id===(selectedTab?.turnId||'all')))
        button.onclick=()=>{if(!locked && !pending && button.isConnected) run()}
        strip.append(button)
      }
      item('all','All',()=>{if(panel) leave()})
      for(const [i,row] of tabs.entries()){
        const label=(row.title||'Opening…').replace(/^https:\/\//,'')
        item(row.turnId,label,()=>{
          if(row.turnId!==selectedTab?.turnId) open({turnId:row.turnId,chatId:row.chatId})
        })
        strip.lastChild.title=[label,row.machine].filter(Boolean).join(' · ')
        strip.lastChild.setAttribute('aria-label','Tab '+(i+1)+' · '+strip.lastChild.title)
      }
      if(panel) item('new','New browser',()=>{leave();create()})
      const current=strip.querySelector('[aria-pressed=true]')
      if(previous) current?.focus({preventScroll:true})
      if(current) strip.scrollLeft=Math.max(0,current.offsetLeft-strip.clientWidth/2+current.offsetWidth/2)
    }
    for(const button of strip.children) button.disabled=locked || pending
  }
  let search,suggestion
  function cancelSearch(){
    search?.abort()
    search=undefined
    suggestion=undefined
    suggest.hidden=true
  }
  async function findAlternative(){
    // Only run once for a given outage and set of choices, even while
    // the workspace polls or the user edits the draft.
    if(search || !checkMachine) return
    search=new AbortController()
    const {signal}=search
    for(const item of machines){
      if(!item.online || item.id===target) continue
      const probe=AbortSignal.any([signal,AbortSignal.timeout(5000)])
      let ready
      try{ready=await checkMachine(item.id,probe)}
      catch{ready=false}
      if(signal.aborted) return
      if(!ready || probe.aborted) continue
      suggestion=item.id
      suggest.textContent='Use '+item.name
      suggest.hidden=false
      return
    }
  }
  suggest.onclick=()=>{
    if(disposed || pending || disabledReason || !suggestion || !machines.some(m=>m.id===suggestion && m.online)) return
    machine.value=suggestion
    machine.dispatchEvent(new Event('change',{bubbles:true}))
    const next=address.value.trim()?submit:address
    next.focus({preventScroll:true})
  }
  function create(){
    if(disposed || pending) return
    expanded=true
    display()
    if(!inputs.hidden) address.focus()
    else setup.focus()
  }
  function clearError(){
    alert.textContent=''
    address.removeAttribute('aria-invalid')
  }
  function display(){
    switcher()
    const choice=machines.find(m=>m.id===target)
    destination.hidden=!(external && choice?.native)
    inputs.classList.toggle('bl-modes',!destination.hidden)
    const native=!destination.hidden && mode.value==='native'
    const available=machines.length>0 && (!disabledReason || external && machines.some(m=>m.native))
    const current=dialog?.querySelector('.br-pinned')
    blank.hidden=!!panel || !!dialog && !!available && !expanded && !!(rows.length || current)
    if(dialog) header.hidden=!!panel || !blank.hidden
    add?.setAttribute('aria-expanded',String(!blank.hidden))
    list.hidden=!!panel || !rows.length
    const ready=machines.some(m=>m.online)
    const selected=choice?.online
    const {preferred,selected:app}=selected && choice.browserInfo || {}
    const description=native?(preferred||'Default browser')+' · Opens on '+choice.name+'. Manage the tab there. ':
      !app?(preferred?preferred+' can’t run in Luma. Use Remotes → Desktops or install a supported browser. ':''):
      (app===preferred?app+' · Machine default':preferred?app+' · '+preferred+' can’t run in Luma':app)+
      '. Opens inside Luma with a separate profile. '
    if(engine.textContent!==description) engine.textContent=description
    inputs.hidden=hint.hidden=!!panel || !available
    if(add){add.hidden=inputs.hidden;add.disabled=pending}
    mode.disabled=machine.disabled=address.disabled=pending
    submit.disabled=pending || !available || !selected || !native && !!disabledReason
    submit.textContent=pending?'Opening…':'Open browser'
    const text=pending?'Opening the browser…':
      !native && disabledReason?disabledReason:
      !machines.length?'Set up a machine with a browser and an AI provider to get started.':
      !ready?'Bring a machine online to open a browser.':
      !selected?(choice?choice.name+' is offline.':'This machine is unavailable.')+' Choose another machine or wait for it to reconnect.':notice
    if(status.textContent!==text) status.textContent=text
    if(available && ready && !selected && !pending && !blank.hidden) void findAlternative()
    else if(search) cancelSearch()
    setup.hidden=pending || (available && ready && !alert.textContent && (native || !disabledReason))
  }
  address.oninput=mode.onchange=()=>{notice='';clearError();display()}
  machine.onchange=()=>{notice='';target=machine.value;clearError();display()}
  form.onsubmit=async event=>{
    event.preventDefault()
    if(disposed || pending || !root.isConnected || blank.hidden || submit.disabled) return
    const raw=address.value.trim()
    const url=/^https:\/\//i.test(raw)?raw:'https://'+raw
    if(!publicStart(url)){
      address.setAttribute('aria-invalid','true')
      alert.textContent='Enter a public HTTPS address without private codes, sign-in details or custom ports.'
      address.focus()
      return
    }
    clearError()
    pending=true
    display()
    try{
      if(!destination.hidden && mode.value==='native') notice=await external(target,new URL(url).href)
      else await start({target,url:new URL(url).href})
      if(!disposed) address.value=''
    }catch(error){
      if(!disposed) alert.textContent=error?.message || 'Couldn’t start this browser. Try again.'
    }finally{
      pending=false
      if(!disposed) display()
    }
  }
  function renderRows(){
    const previous=list.querySelector(':focus')?.dataset.turn
    const items=[]
    for(const {chatId,turnId,title,machine,stage,time} of rows){
      if(!chatId || !turnId || !Object.hasOwn(labels,stage)) continue
      const item=element('li'),button=element('button'),info=element('span',null,'cl-info')
      const when=new Date(time||NaN)
      info.append(element('bdi',title||'Browser'),element('small',[machine,Number.isFinite(+when)?date.format(when):''].filter(Boolean).join(' · ')))
      const arrow=element('span','›')
      arrow.setAttribute('aria-hidden','true')
      button.type='button'
      button.dataset.turn=turnId
      button.dataset.state=stage==='review'?'attention':stage==='complete' || stage==='stopped'?'idle':'busy'
      button.append(info,element('span',labels[stage],'cl-state'),arrow)
      button.onclick=()=>{if(!disposed && !pending && button.isConnected) open({chatId,turnId})}
      item.append(button)
      items.push(item)
    }
    list.replaceChildren(...items)
    if(previous) (items.find(item=>item.firstChild.dataset.turn===previous)?.firstChild || add || address).focus({preventScroll:true})
  }
  function update({machines:nextMachines=machines,rows:nextRows=rows,disabledReason:reason=''}={}){
    if(disposed) return
    disabledReason=reason
    machines=nextMachines
    rows=nextRows
    const choices=JSON.stringify(machines),sessions=JSON.stringify(rows)
    if(choices!==machineStamp){
      cancelSearch()
      machineStamp=choices
      // Never silently send a draft to a different machine after a reconnect.
      if(!target) target=machines[0]?.id || ''
      const options=machines.map(m=>{
        const option=new Option(m.name+(m.online?'':' · Offline'),m.id)
        option.disabled=!m.online
        return option
      })
      if(!machines.some(m=>m.id===target)) options.unshift(new Option('Choose a machine',''))
      machine.replaceChildren(...options)
      machine.value=options.some(o=>o.value===target)?target:''
    }
    if(sessions!==rowStamp){
      rowStamp=sessions
      renderRows()
    }
    display()
  }
  update({disabledReason})
  return {update,edit(value){
    if(!address.value) address.value=value
    create()
  },setBusy(value){
    if(locked===value) return
    locked=value
    switcher()
  },show(node,ref){
    locked=false
    selectedTab=ref
    panel=node
    expanded=false
    if(panel) root.append(panel)
    display()
  },dispose(){
    disposed=true
    cancelSearch()
    address.value=''
    root.remove()
  }}
}
