// Shared owner settings. Discovery order is stable within each availability
// group. The displayed saved model never follows an unsaved selection.
export const orderedProviders=list=>[...list].sort((a,b)=>Number(!!b.available)-Number(!!a.available))
export const providerLabel=p=>[p.name,
  p.kind==='worker'?'Native agent · External':p.external===true?'External':p.external===false?'Local':'',
  p.available===false?(p.kind==='cli' && p.detected?'Detected only':'Unavailable'):''
].filter(Boolean).join(' · ')

const label=value=>typeof value==='string'?value.trim():''
function el(tag,text){
  const node=document.createElement(tag)
  if(text) node.textContent=text
  return node
}
function confirmation(id){
  const row=el('label'),input=el('input'),text=el('span')
  input.id=id
  input.type='checkbox'
  input.autocomplete='off'
  row.append(input,text)
  return {row,input,text}
}

const routeName=value=>typeof value==='string' && value.length<=64 &&
  /^[\p{L}\p{N}][\p{L}\p{N} _().-]*$/u.test(value)
const routeTypes={skill:'Skill',connector:'Connector',mcp:'MCP'}
function routeButton(text,click,primary=false){
  const button=el('button',text)
  button.type='button'
  if(primary) button.className='ar-primary'
  button.onclick=click
  return button
}

// Existing names only. IDs are opaque and details can contain private instructions.
export function agentRoutes(anchor,descriptor,save,open=false){
  const routes=descriptor.routes
  if(!Array.isArray(routes?.items)) return
  const items=routes.items.filter(item=>item && Object.hasOwn(routeTypes,item.kind) &&
    routeName(item.name) && routeName(item.via) && typeof item.enabled==='boolean')
  const manage=routes.canManage===true && label(routes.revision) &&
    (Number.isSafeInteger(descriptor.revision)||label(descriptor.revision))
  const panel=el('details'),summary=el('summary'),list=el('div'),editor=el('div')
  const enabled=items.filter(item=>item.enabled).length
  summary.append(el('strong','Skills & connectors'),el('bdi',enabled+' of '+items.length+' enabled'))
  panel.id='agent-routes'
  panel.open=open
  editor.className='ar-editor'
  editor.hidden=true
  panel.append(summary,list,editor)
  anchor.before(panel)
  let back,pending=false
  panel.oninput=e=>e.stopPropagation()
  panel.onkeydown=e=>{
    if(e.key==='Enter' && e.target.tagName==='INPUT' && !e.isComposing) e.preventDefault()
    if(e.key==='Escape' && !editor.hidden && !e.isComposing){
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
  }
  function cancel(){
    if(pending) return
    editor.oninput=null
    editor.replaceChildren()
    editor.hidden=true
    list.hidden=false
    back.focus()
  }
  function show(button,...content){
    back=button
    list.hidden=true
    editor.hidden=false
    editor.replaceChildren(...content)
  }
  async function submit(button,action,fields){
    if(!manage || pending || !panel.open || !panel.contains(button) || !button.isConnected || button.closest('[hidden]') || button.disabled) return
    pending=true
    try{
      await save({op:'routes',revision:descriptor.revision,routeRevision:routes.revision,action,...fields})
    }finally{pending=false}
  }
  function confirm(button,item,action){
    const remove=action==='remove',verb=remove?'Remove':'Enable'
    const title=el('strong',verb+' '+item.name+'?'),hint=el('p'),buttons=el('div')
    if(remove) hint.textContent='This removes the custom '+item.kind+' from Luma.'
    else hint.textContent=item.via==='Luma'
      ?'Agent providers can see the skill name and load its instructions on demand.'
      :'Agent providers can see this '+item.kind+'’s name and description. Luma prepares a request and waits in chat for you to review it in '+item.via+'.'
    const ok=routeButton(verb+' '+item.kind,()=>submit(ok,action,{id:item.id,...(remove?{}:{consent:true})}),true)
    hint.id='agent-route-confirm'
    ok.setAttribute('aria-describedby',hint.id)
    buttons.append(ok,routeButton('Cancel',cancel))
    show(button,title,hint,buttons)
    title.tabIndex=-1
    title.focus()
  }
  list.append(el('p','Luma loads skill instructions on demand. For other AIs, it prepares a request and waits in chat for your review in that AI.'))
  if(manage){
    const add=routeButton('Add skill or connector',()=>addRoute(add),true)
    list.append(add)
  }
  const rows=el('ul')
  for(const item of items){
    const row=el('li'),caption=el('div'),status=el('span',item.enabled?'Enabled':item.origin==='installed'?'Detected':'Disabled')
    const via=item.via==='Luma'?'Luma':'Via '+item.via
    if(item.enabled) status.className='ar-enabled'
    caption.append(el('bdi',item.name),el('small',routeTypes[item.kind]+' · '+via),status)
    row.append(caption)
    if(manage && item.kind!=='mcp' && label(item.id)){
      const controls=el('div')
      for(const verb of [item.enabled?'Disable':'Enable',...(item.origin==='custom'?['Remove']:[])]){
        const btn=routeButton(verb,()=>verb==='Disable'?submit(btn,'disable',{id:item.id}):confirm(btn,item,verb.toLowerCase()))
        btn.setAttribute('aria-label',verb+' '+item.name+' · '+via)
        controls.append(btn)
      }
      row.append(controls)
    }
    rows.append(row)
  }
  list.append(rows)
  if(rows.childElementCount>6){
    const extra=[...rows.children].slice(6)
    const more=routeButton('Show '+extra.length+' more',()=>{
      for(const row of extra) row.hidden=false
      more.remove()
      extra[0].tabIndex=-1
      extra[0].focus()
    })
    for(const row of extra) row.hidden=true
    list.append(more)
  }
  if(!items.length) list.append(el('p','No skills or connectors detected.'))
  if(items.some(item=>item.kind==='mcp')) list.append(el('p','Manage direct MCP access in Agent settings on the coordinator.'))

  function addRoute(button){
    const type=el('select'),name=el('input'),via=el('input'),detail=el('textarea'),description=el('label')
    const note=el('p','Use plain names. Keep paths, links and secrets out of these fields.'),counter=el('span')
    const consent=confirmation('agent-route-consent'),buttons=el('div'),error=el('p')
    const ok=routeButton('Add & enable',()=>{
      if(!valid() || !consent.input.checked) return
      const text=detail.value.trim()
      consent.input.checked=false
      submit(ok,'add',{kind:type.value==='connector'?'connector':'skill',name:name.value.trim(),
        via:direct()?'Luma':via.value.trim(),...(text?{detail:text}:{}),consent:true})
      ok.disabled=true
    },true)
    type.append(new Option('Luma skill','luma'),new Option('Skill via another AI','skill'),new Option('Connector via another AI','connector'))
    for(const field of [type,name,via,detail]) field.autocomplete='off'
    for(const field of [name,via,detail]) field.spellcheck=false
    type.id='agent-route-type'
    name.id='agent-route-name'
    via.id='agent-route-via'
    detail.id='agent-route-detail'
    detail.rows=3
    via.placeholder='e.g. Claude Code'
    const field=(input,text)=>{
      const title=el('label',text)
      title.htmlFor=input.id
      return title
    }
    const provider=field(via,'Provider name')
    description.htmlFor=detail.id
    error.setAttribute('role','status')
    error.className='problem'
    buttons.append(ok,routeButton('Cancel',cancel))
    const direct=()=>type.value==='luma'
    // Never turn private skill instructions into another AI’s description.
    const drafts=new Map()
    let previous=type.value
    function valid(){
      const value=name.value.trim(),ai=via.value.trim(),max=direct()?1500:200
      counter.textContent=detail.value.length+' / '+max
      error.textContent=(value && !routeName(value) || !direct() && ai && !routeName(ai))
        ?'Use up to 64 characters. Start with a letter or digit. Spaces, dashes, underscores, dots and parentheses are allowed.'
        :!direct() && ai.toLowerCase()==='luma'?'Choose Luma skill for direct instructions.'
        :detail.value.length>max?'Shorten this text to '+max+' characters.':''
      return !error.textContent && !!value && !!(direct()?detail.value.trim():ai)
    }
    function update(event){
      if(!event || event.target===type){
        drafts.set(previous,detail.value)
        previous=type.value
        detail.value=drafts.get(previous)||''
        provider.hidden=via.hidden=direct()
        description.textContent=direct()?'Instructions':'Description (optional)'
        consent.text.textContent=direct()?'Allow Agent providers to see this skill’s name and load the instructions on demand.':
          'Allow Agent providers to see the name and description. Luma will wait in chat for me to review each request in the other AI.'
      }
      if(event?.target!==consent.input) consent.input.checked=false
      ok.disabled=!valid() || !consent.input.checked
    }
    show(button,field(type,'Add to Agent'),type,note,field(name,'Name'),name,provider,via,description,detail,counter,error,consent.row,buttons)
    editor.oninput=update
    update()
    type.focus()
  }
}

export function agentRouting(anchor,descriptor,save,open,saved=false){
  const r=descriptor.routing
  if(!label(r?.host)) return
  const rows=[['chat','Chat'],['agent','Agent'],['notes','Notes'],['scheduled','Schedules']]
    .filter(([key])=>label(r[key]))
  if(!rows.length) return
  const panel=el('details'),summary=el('summary'),list=el('dl')
  panel.id='agent-routing'
  panel.open=open??matchMedia('(min-width:720px) and (min-height:720px)').matches
  const os=label(r.platform)
  const platform=new Map([['macos','macOS'],['windows','Windows'],['linux','Linux']]).get(os)||os
  summary.append(el('strong','Models by feature'),el('bdi',[r.host,platform].filter(Boolean).join(' · ')))
  for(const [key,name] of rows){
    const row=el('div'),value=el('dd')
    value.append(el('bdi',r[key]))
    row.append(el('dt',name),value)
    list.append(row)
  }
  const editable=r.canSetChat===true && Array.isArray(r.chatChoices) && label(r.chatProvider) &&
    (Number.isSafeInteger(descriptor.revision)||label(descriptor.revision))
  const help='This coordinator handles requests. Actions run on the selected device. '+
    (editable?'':'Set Chat in AI settings. ')+'Choose Agent below and Notes in Writing tools. Review the model when scheduling Agent.'
  panel.append(summary,list,el('p',help))
  anchor.before(panel)
  if(!editable) return
  const box=el('div'),heading=el('label','Chat model'),picker=el('select'),hint=el('p')
  box.className='ar-settings'
  heading.htmlFor=picker.id='agent-chat-provider'
  hint.id='agent-chat-hint'
  picker.setAttribute('aria-describedby',hint.id)
  picker.autocomplete='off'
  picker.append(new Option('Use AI provider settings','default'))
  const choices=new Map()
  for(const choice of r.chatChoices){
    if(!label(choice?.id) || choice.id==='default' || !label(choice.name) ||
       typeof choice.external!=='boolean' || choice.available===false || choices.has(choice.id)) continue
    choices.set(choice.id,choice)
    picker.append(new Option(providerLabel(choice),choice.id))
  }
  if(r.chatProvider!=='default' && !choices.has(r.chatProvider)){
    const missing=new Option('Saved Chat model unavailable','')
    missing.disabled=true
    picker.append(missing)
  }
  picker.value=r.chatProvider==='default'||choices.has(r.chatProvider)?r.chatProvider:''
  const consent=confirmation('agent-chat-consent'),native=confirmation('agent-chat-worker-consent')
  const button=el('button')
  button.type='button'
  button.id='agent-chat-save'
  const report=el('span')
  report.id='agent-chat-saved'
  // The existing form feedback is the single live announcement.
  if(saved) report.textContent='Chat model saved'
  const top=el('div'),scan=el('button','Rescan models')
  scan.id='agent-chat-scan'
  scan.type='button'
  scan.title='Scan '+r.host+' for available models'
  scan.onclick=()=>{
    if(!panel.isConnected) return
    consent.input.checked=native.input.checked=false
    button.disabled=true
    scan.focus({preventScroll:true})
    save({op:'scan'})
  }
  top.append(heading,report,scan)
  box.append(top,picker,hint,consent.row,native.row,button)
  panel.append(box)
  const ready=()=>{
    const choice=choices.get(picker.value)
    return picker.value!==r.chatProvider && (picker.value==='default' ||
      choice && consent.input.checked && (choice.kind!=='worker'||native.input.checked))
  }
  function update(){
    const value=picker.value,choice=choices.get(value),reset=value==='default',changed=value!==r.chatProvider
    consent.input.checked=native.input.checked=false
    consent.row.hidden=!choice || !changed
    native.row.hidden=!choice || !changed || choice.kind!=='worker'
    button.hidden=!value || !changed
    button.disabled=!ready()
    button.textContent=reset?'Reset Chat model':'Save Chat model'
    if(!value) hint.textContent='Scan the coordinator again or choose another Chat model.'
    else if(reset) hint.textContent='Uses the coordinator’s basic AI provider settings, including any external provider already authorized there.'
    else if(!changed) hint.textContent='Applies to regular Chat for the owner account. Agent has its own settings below.'
    else{
      hint.textContent='This changes regular Chat for the owner account only. Save Chat and Agent separately.'
      consent.text.textContent='I allow '+choice.name+' to receive Chat messages and recent context.'+
        (choice.external || choice.kind==='worker'?' External provider charges may apply.':'')
      if(choice.kind==='worker') native.text.textContent='I allow '+choice.name+' to use its CLI sign-in and native planner in an isolated temporary workspace for Chat.'
    }
  }
  update()
  box.oninput=event=>{
    // Chat and Agent have separate approval and save controls.
    event.stopPropagation()
    report.textContent=''
    if(event.target===picker) update()
    else button.disabled=!ready()
  }
  button.onclick=()=>{
    if(!panel.isConnected || button.disabled || !ready()) return
    const provider=picker.value
    const workerConsent=choices.get(provider)?.kind==='worker'
    update()
    button.disabled=true
    report.textContent='Saving…'
    save({op:'setChat',provider,revision:descriptor.revision,consent:true,workerConsent})
  }
}
