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
  else if(start) hint.textContent=canOpenWindow?
    'Luma runs in the background by default. Keep the computer awake. The display can be off.':
    'Keep the computer awake. Luma can run this tab without a display.'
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
      describe(hint)
      if(canOpenWindow){
        const visible=button('Open in window',()=>reply('approve',{browserMode:'visible'}))
        visible.setAttribute('aria-describedby',anchor.id+' '+hint.id)
        actions.append(visible)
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

// Catch typos and private links before sending anything to the selected
// computer. It still enforces publicPage and checks the actual destination.
function publicStart(value){
  const match=/^https:\/\/([a-z0-9.-]+)(\/.*)?$/i.exec(value)
  if(!match || value.length>495 || /[\s\\?#\p{C}]/u.test(value)) return false
  try{
    const url=new URL(value),host=url.hostname
    if(url.href.length>495 || host!==match[1].toLowerCase() || host.length>253 ||
       !/\.[a-z]{2,63}$/.test(host) || url.pathname.includes('//') ||
       /(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$/i.test(host)) return false
    const labels=host.split('.')
    if(!labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false
    return [...labels,...(match[2]||'').split('/')].every(raw=>{
      const part=decodeURIComponent(raw).normalize('NFKC')
      return part!=='.' && part!=='..' && /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(part) &&
        !/(?:^|[-_. ])(?:log[-_ ]?(?:in|out|on)|sign[-_ ]?(?:in|out|up)|register|sso|oauth2?|auth|authorize|authentication|callback|accounts?|admin|sessions?|password|passcode|reset|verify|activate|confirm|invites?|join|pair|unsubscribe|webhooks?|checkout|payment|billing|delete|tokens?|secret|api[-_ ]?key|bearer|private)(?:$|[-_. ])/i.test(part) &&
        !/(?:^|[._-])(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|eyJ)[\w-]{8,}|[a-z\d]{32,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i.test(part)
    })
  }catch{return false}
}

// The session is owned by the originating chat. A list entry only navigates
// to it. Never reconstruct a live tab from a title, site or saved URL.
export function browserIndex(state,threads,turns,disabledReason=''){
  if(state?.account?.id!=='owner' || state.account.role!=='owner')
    return {machines:[],rows:[],disabledReason:'Open your owner workspace to start a browser.'}
  const machines=state.devices.filter(d=>d.platform!=='web' && !d.shared && (!d.accountId || d.accountId==='owner'))
    .map(({id,name,online})=>({id,name,online:!!online}))
    .sort((a,b)=>Number(b.online)-Number(a.online) || Number(b.id===state.pool?.coordinatorId)-Number(a.id===state.pool?.coordinatorId))
  const rows=[]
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
    rows.push({chatId:id,turnId,title,machine,stage,time})
  }
  const live=row=>row.stage!=='complete' && row.stage!=='stopped'
  rows.sort((a,b)=>Number(live(b))-Number(live(a)) || Date.parse(b.time)-Date.parse(a.time))
  if(!disabledReason && !state.agent?.enabled) disabledReason='Choose a provider in Settings to start a browser.'
  if(!disabledReason && !state.agent?.lumaAgent) disabledReason='Update Luma on your coordinator to start a browser.'
  return {machines,rows,disabledReason}
}

// Check the selected computer, even if the coordinator could run a chat
// for it. An older host must never interpret a browser launch as free text.
export function mountBrowsers(host,data,{discover,submit,open,settings,libraryHeader,libraryBlank}){
  const controller=new AbortController()
  let current=data
  const live=()=>!controller.signal.aborted && host.isConnected && !host.hidden && !document.hidden
  const readyProvider=view=>view?.revision && view.providers?.find(p=>p.id===view.defaultProvider && p.available!==false)
  const library=browserLibrary(host,{...data,libraryHeader,libraryBlank,open,settings,
    async checkMachine(target,signal){
      // Check only capabilities. The draft address stays here until Open browser.
      const view=await discover({op:'chatProviders',target},signal)
      return view?.host===target && view.browserStart===true && !!readyProvider(view)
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
      if(view.browserStart!==true) throw Error('Update Luma and check for a supported browser on this machine.')
      const provider=readyProvider(view)
      if(!provider) throw Error('Choose a default AI provider on this machine first.')
      const agentChoice={id:provider.id,revision:view.revision}
      const ref=await submit('Browse '+url,undefined,undefined,{target,browserStart:url,agentChoice})
      if(live()) open(ref)
    }})
  return {update(next){current=next;library.update(next)},dispose(){controller.abort();library.dispose()}}
}

export function browserLibrary(host,{machines=[],rows=[],disabledReason='',start,checkMachine,open,settings,libraryHeader,libraryBlank}){
  const root=element('section',null,'browser-library chat-library')
  const header=libraryHeader('browsers',create),add=header.lastElementChild
  const blank=libraryBlank('browsers'),title=blank.querySelector('h2'),emptyTitle=title.textContent
  const form=element('form',null,'bl-start'),prefix='bl-'+(++descriptionId)
  form.id=prefix
  form.noValidate=true
  form.autocomplete='off'
  add.removeAttribute('aria-haspopup')
  add.setAttribute('aria-controls',prefix)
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
  inputs.append(field('Machine',machine,'-machine'),field('Website',address,'-url'),submit)
  const hint=element('p','Use a public HTTPS page. Leave out sign-in links and anything from ? or # onward.')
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
  root.append(header,blank,list)
  host.replaceChildren(root)

  const labels={opening:'Opening',review:'Review needed',manual:'Your turn',working:'Luma working',complete:'Complete',stopped:'Stopped'}
  const date=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
  let expanded=!rows.length,pending=false,disposed=false,target='',machineStamp,rowStamp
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
    const available=!disabledReason && machines.length>0
    blank.hidden=!!available && !expanded && !!rows.length
    add.setAttribute('aria-expanded',String(!blank.hidden))
    title.textContent=rows.length?'Start a browser':emptyTitle
    list.hidden=!rows.length
    const ready=machines.some(m=>m.online)
    const choice=machines.find(m=>m.id===target)
    const selected=choice?.online
    inputs.hidden=hint.hidden=add.hidden=!available
    add.disabled=pending
    machine.disabled=address.disabled=pending
    submit.disabled=pending || !available || !selected
    submit.textContent=pending?'Opening…':'Open browser'
    const text=pending?'Opening the browser in chat…':
      disabledReason?disabledReason:
      !machines.length?'Set up a machine with a browser and an AI provider to get started.':
      !ready?'Bring a machine online to open a browser.':
      !selected?(choice?choice.name+' is offline.':'This machine is unavailable.')+' Choose another machine or wait for it to reconnect.':''
    if(status.textContent!==text) status.textContent=text
    if(available && ready && !selected && !pending && !blank.hidden) void findAlternative()
    else if(search) cancelSearch()
    setup.hidden=pending || (available && ready && !alert.textContent)
  }
  address.oninput=()=>{clearError();display()}
  machine.onchange=()=>{target=machine.value;clearError();display()}
  form.onsubmit=async event=>{
    event.preventDefault()
    if(disposed || pending || !root.isConnected || blank.hidden || submit.disabled) return
    const raw=address.value.trim()
    const url=/^https:\/\//i.test(raw)?raw:'https://'+raw
    if(!publicStart(url)){
      address.setAttribute('aria-invalid','true')
      alert.textContent='Enter a public page such as https://example.com. Remove private paths, ports and anything after ? or #.'
      address.focus()
      return
    }
    clearError()
    pending=true
    display()
    try{
      await start({target,url:new URL(url).href})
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
    if(previous) (items.find(item=>item.firstChild.dataset.turn===previous)?.firstChild || add).focus({preventScroll:true})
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
  return {update,dispose(){
    disposed=true
    cancelSearch()
    address.value=''
    root.remove()
  }}
}
