// Shared owner settings. Discovery order is stable within each availability
// group. The displayed saved model never follows an unsaved selection.
export const orderedProviders=list=>[...list].sort((a,b)=>Number(!!b.available)-Number(!!a.available))
export const providerLabel=p=>[p.name,
  p.kind==='worker'?'Command line · Native agent':p.kind==='cli'?'Command line':
    p.kind==='saved'?'API':p.kind==='model'?'Model server':'',
  p.external===true?'External':p.external===false?'Local':'',
  p.available===false?(p.kind==='cli' && p.detected?'Detected only':'Unavailable'):''
].filter(Boolean).join(' · ')

const label=value=>typeof value==='string'?value.trim():''
function el(tag,text){
  const node=document.createElement(tag)
  if(text) node.textContent=text
  return node
}

// Use the same cost explanation before setup and on later provider changes.
export function providerSetup(note,host){
  note.replaceChildren('Use your own AI on ',el('bdi',host),
    '. ',el('strong','Luma is free. No extra subscription.'),' Your provider’s rates and limits still apply.')
}

// The coordinator assigns an ID to each server / model combination. Group
// display names, but pass those IDs through unchanged (never reconstruct one).
function providerMenu(picker,providers,selected,saved){
  const groups=new Map(),rows=[],index=new Map()
  for(const p of providers){
    const fullName=label(p.name),name=label(p.serviceName)||fullName.split(' · ')[0]
    const service=p.available!==false && (p.kind==='model'||p.kind==='saved') && label(p.service)
    const group=service && fullName && name!==fullName && JSON.stringify([p.kind,service,p.external])
    let row=group && groups.get(group)
    if(!row){
      row={name:group?name:p.name,provider:p,models:[]}
      if(group) groups.set(group,row)
      rows.push(row)
    }
    if(group) row.models.push({id:p.id,name:fullName.startsWith(name+' · ')?fullName.slice(name.length+3):fullName})
    if(p.id===selected) row.provider=p
    index.set(p.id,row)
  }
  for(const row of rows){
    const p=row.provider
    const type=p.kind==='worker'?(/\bCLI\b/i.test(row.name)?'':'CLI'):p.kind==='cli'?'Text CLI':
      p.kind==='saved'?(/\bAPI\b/i.test(row.name)?'':'API'):p.external===true?'External':p.external===false?'Local':''
    // The compact chat menu shows the saved provider. Settings has room for counts.
    const text=[row.name+(saved===undefined?modelCount(p,row.models):''),type,p.available===false?'Unavailable':
      saved && index.get(saved)===row?'Default':''].filter(Boolean).join(' · ')
    const option=new Option(text,p.id)
    option.title=providerLabel({...p,name:row.name})
    option.disabled=p.available===false
    picker.append(option)
    row.option=option
  }
  function select(id){
    const row=index.get(id)
    if(row) row.option.value=id
    picker.value=id
  }
  function models(field){
    const row=index.get(picker.value)
    if(!row?.models.length) return
    const model=field('Model')
    for(const item of row.models)
      model.append(new Option(item.name+(item.id===saved?' · Default':''),item.id))
    model.value=picker.value
    model.oninput=()=>select(model.value)
    return model
  }
  return {rows,select,models,row:()=>index.get(picker.value)}
}

// A scan may reveal new providers but may never select them for the owner.
export function fillProviders(picker,descriptor,draft){
  const current=draft||descriptor
  const id=current.enabled?current.provider:''
  picker.replaceChildren(new Option('Use fallback model',''))
  const menu=providerMenu(picker,orderedProviders(descriptor.providers),id)
  if(id && !descriptor.providers.some(p=>p.id===id)){
    const missing=new Option('Saved provider unavailable',id)
    missing.disabled=true
    picker.append(missing)
  }
  picker.value=id||''
  return cliControls(picker,descriptor,draft,menu)
}

// A goal has its own provider choice for each machine. Only send the
// selection with this goal, never write it back to the machine's settings.
export function goalProviderPicker({target,picker,terms,discover,changed,preferred,coordinator}){
  const choices=new Map(preferred?[[target.value,preferred]]:[])
  let machine,controller,options,selection
  picker.setAttribute('aria-describedby',terms.id)
  picker.autocomplete='off'
  terms.setAttribute('role','status')
  const read=()=>machine===target.value && selection?.value===picker.value?selection.request:undefined
  function show(){
    const value=picker.value,selected=options.providers.find(p=>p.id===(value||options.defaultProvider))
    if(!selected || picker.selectedOptions[0]?.disabled){
      selection=undefined
      terms.textContent='Choose an available provider on this machine.'
    }else{
      selection={value,request:{...(value?{provider:value}:{}),providerRevision:options.revision}}
      terms.textContent=selected.name+' will start now in a new chat.'+
        (selected.external===false?'':' Your prompt and tool results may go to this provider. Charges may apply.')
    }
    changed()
  }
  function unavailable(message){
    picker.replaceChildren(new Option('No providers available',''))
    const retry=el('button','Try again')
    retry.type='button'
    retry.className='btn minor'
    retry.onclick=()=>load(true)
    terms.replaceChildren(message+' ',retry)
    changed()
  }
  async function load(force=false){
    if(!force && machine===target.value) return
    controller?.abort()
    controller=new AbortController()
    const {signal}=controller
    machine=target.value
    options=selection=undefined
    picker.disabled=true
    picker.replaceChildren(new Option(machine?'Checking providers…':'Choose a machine',''))
    terms.textContent=machine?'Checking available providers…':'Choose an online machine.'
    changed()
    if(!machine) return
    let data
    try{data=await discover({op:'goalProviders',target:machine},signal)}catch{}
    if(signal.aborted || !picker.isConnected || machine!==target.value) return
    if(!Array.isArray(data?.providers) || !label(data.revision))
      return unavailable(machine===coordinator?'Could not check providers. Make sure this machine is online and up to date.':
        'Check Luma intelligence on the paired machine. In Manage connection, choose Share this computer’s AI.')
    const providers=data.providers.filter(p=>label(p?.id) && label(p.name) && p.available!==false)
    if(!providers.length) return unavailable('Set up a provider on this machine, or choose another machine.')
    options={...data,providers}
    const current=providers.find(p=>p.id===data.defaultProvider)
    const fallback=new Option(current?'Machine default · '+current.name:'Machine default unavailable','')
    fallback.disabled=!current
    picker.replaceChildren(fallback,...providers.map(p=>new Option(providerLabel(p),p.id)))
    const value=choices.get(machine)||''
    if(value && !providers.some(p=>p.id===value)){
      const missing=new Option('Previous provider unavailable',value)
      missing.disabled=true
      picker.append(missing)
    }
    picker.value=value
    picker.disabled=false
    show()
  }
  target.addEventListener('change',()=>load())
  picker.addEventListener('change',()=>{
    if(!options || machine!==target.value) return
    choices.set(machine,picker.value)
    show()
  })
  return {read,load,dispose:()=>controller?.abort()}
}

function disclosure(p,primary=false){
  if(!p?.available) return ''
  const external=p.external!==false || p.kind==='worker'
  const scope=p.kind!=='worker'?'':!primary?' Fallback replies use a dedicated workspace on the coordinator.':
    p.nativeTasks===true?' For machine tasks, this agent uses its own tools, settings and permissions. Luma handles actions in the app.':
      ' This coordinator runs the agent in a dedicated workspace.'
  return p.name+' receives messages, recent context and tool results.'+
    (external && !(primary && p.detail?.includes('Provider charges may apply.'))?' Provider charges may apply.':'')+scope
}

// Saving is the explicit authorization. Do not invalidate active jobs or
// reissue grants just because another paired device opened the same form.
export function providerAction(picker,descriptor,cli,connectors,button,note){
  const p=descriptor.providers.find(choice=>choice.id===picker.value)
  const changedProvider=picker.value!==(descriptor.enabled?descriptor.provider:'')
  const checked=new Set(connectors),saved=new Set(descriptor.tools)
  const changed=changedProvider || cli.changed() || descriptor.catalog.some(t=>t.available &&
    t.id.startsWith('mcp.') && checked.has(t.id)!==saved.has(t.id))
  const enabled=!!picker.value
  const available=!enabled || !!p?.available
  const text=enabled?disclosure(p,true):'The fallback model handles chats when no primary provider is selected.'
  if(note.textContent!==text) note.textContent=text
  note.hidden=!text
  button.setAttribute('aria-describedby',note.id)
  button.disabled=!available || !changed || !cli.valid() || (!enabled && !changedProvider)
  button.textContent=!available?'Provider unavailable':!changed?'Saved':!enabled?'Use fallback model':
    changedProvider?'Use provider':'Save changes'
}

const features=[['default','Permissions'],['chat','Chat'],['notes','Notes'],['schedules','Schedules'],['goals','Goals']]
const choices=items=>Array.isArray(items)?[...new Set(items.filter(item=>typeof item==='string' && item))]:[]
// A discovered default is display information. The empty value continues to
// follow the CLI even after the user changes it outside Luma.
const defaultLabel=value=>value?'Default · '+value:'Provider default'
function modelChoices(config){
  const models=choices(config?.models),current=label(config?.cliDefaults?.model)
  if(current && config.customModel && !models.includes(current)) models.unshift(current)
  return models
}
function modelCount(provider,models){
  const n=models.length || modelChoices(provider.options).length
  return n?' · '+n+(n===1?' model':' models'):''
}
function permissionList(options){
  const modes=Array.isArray(options.permissionModes)?options.permissionModes:[]
  return new Map(modes.filter(mode=>label(mode?.id) && label(mode.label)).map(mode=>[mode.id,mode.label]))
}
function permissionOptions(select,list,value,inherit='Provider default',cliMode){
  const current=list.get(cliMode)
  select.append(new Option(current?defaultLabel(current):list.get(value)===inherit?'Clear override':inherit,''))
  for(const [id,name] of list) if(current || name!==inherit || value===id)
    select.append(new Option(id===cliMode?'Always use '+name:name,id))
  if(value && !list.has(value)){
    const missing=new Option('Unavailable · choose a mode',value)
    missing.disabled=true
    select.append(missing)
  }
  select.value=value
}
// Keep drafts for each model, but never carry an unsupported effort across
// models. If a saved effort disappeared, require an explicit replacement.
function effortChoices(select,config,initial,markSaved=false){
  const memory=new Map()
  let previous
  return id=>{
    if(previous!==undefined) memory.set(previous,select.value)
    const defaults=config.cliDefaults,model=id||defaults?.model||''
    const list=choices(Object.hasOwn(config.byModel||{},model)?config.byModel[model]:config.efforts)
    const inherited=(!id || id===defaults?.model) && list.includes(defaults?.effort)?defaults.effort:''
    const value=previous===undefined?initial:memory.get(id)??select.value
    const missing=value && !list.includes(value) && (previous===undefined || memory.has(id))
    select.replaceChildren(new Option(defaultLabel(inherited),''))
    for(const item of list) select.append(new Option(item+(markSaved && item===config.effort?' · Saved':''),item))
    if(missing){
      const option=new Option('Unavailable · '+value,value)
      option.disabled=true
      select.append(option)
    }
    select.value=missing || list.includes(value)?value:''
    select.parentElement.hidden=!list.length && !missing
    previous=id
  }
}

// Show other detected tools beside the primary selection. These are draft
// changes, just like choosing an entry in the full provider dropdown.
function providerAlternatives(picker,descriptor,menu){
  const panel=el('div')
  panel.className='ar-alternatives'
  const available=menu.rows.filter(({provider:p})=>p.available && p.kind!=='current')
  const tools=available.filter(({provider:p})=>p.kind==='worker' || p.kind==='cli')
  const detected=descriptor.providers.filter(p=>p.detected && !p.available && ['worker','cli'].includes(p.kind))
  const rows=[]
  // Large server catalogs remain in the searchable native picker.
  for(const {name,provider:p,models,option} of (available.length<=5?available:tools)){
    const button=el('button',name+(p.kind==='cli'?' · Text only':'')+modelCount(p,models))
    button.type='button'
    button.onclick=()=>{
      picker.value=option.value
      picker.dispatchEvent(new Event('input',{bubbles:true}))
      picker.focus({preventScroll:true})
    }
    rows.push({option,button})
  }
  const list=el('div')
  list.append(el('span','Also available'),...rows.map(row=>row.button))
  panel.append(list)
  for(const p of detected){
    const info=el('details')
    info.append(el('summary',p.name+' · Needs setup'),el('p',p.detail||'Check setup on this machine and scan again.'))
    panel.append(info)
  }
  function render(){
    for(const {option,button} of rows) button.hidden=option.selected
    list.hidden=rows.every(({button})=>button.hidden)
    panel.hidden=list.hidden && !detected.length
  }
  picker.after(panel)
  return {panel,render}
}
// Only coordinators advertising provider-specific options receive overrides.
// Each form has its own drafts, but saving updates the provider across features.
function cliControls(picker,descriptor,draft,menu){
  const group=el('section'),prefix=picker.id==='agent-chat-provider'?'agent-chat-cli':'agent-cli'
  group.className='ar-cli'
  group.id=prefix
  const scan=document.getElementById(prefix==='agent-cli'?'agent-scan':'agent-chat-scan')
  let notice
  if(scan && descriptor.providers.some(p=>p.kind==='saved')){
    notice=el('p','Rescanning also checks saved APIs for available models.')
    notice.className='ar-scan-note'
    notice.id=scan.id+'-note'
    picker.before(notice)
    scan.setAttribute('aria-describedby',notice.id)
  }
  const alternatives=prefix==='agent-cli'?providerAlternatives(picker,descriptor,menu):null
  picker.after(group)
  const drafts=new Map()
  if(draft?.workerOptions) drafts.set(draft.provider,draft.workerOptions)
  let current,row,options,model,custom,effort,error,refreshEffort
  const permissions=new Map()
  const manual=()=>!!custom && model?.value==='*'
  const modelId=()=>manual()?custom.value.trim():model?.value||''
  function values(){
    const data={model:modelId(),effort:effort?.value||''}
    if(permissions.size) data.permissions=Object.fromEntries([...permissions].map(([key,select])=>[key,select.value]))
    return data
  }
  const changed=()=>!!options && (modelId()!==(options.model||'') || (effort?.value||'')!==(options.effort||'') ||
    [...permissions].some(([key,select])=>select.value!==(options.permissions?.[key]||'')))
  const validModel=()=>!manual() || /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(modelId())
  const unavailable=()=>[...permissions.values()].find(select=>select.selectedOptions[0]?.disabled)
  const missing=()=>model?.selectedOptions[0]?.disabled
  const missingEffort=()=>effort?.selectedOptions[0]?.disabled
  const valid=()=>validModel() && !missing() && !missingEffort() && !unavailable()
  function validate(){
    if(!error) return
    const invalid=!validModel()
    custom?.setAttribute('aria-invalid',String(invalid))
    model?.setAttribute('aria-invalid',String(!!missing()))
    effort?.setAttribute('aria-invalid',String(!!missingEffort()))
    for(const select of permissions.values()) select.setAttribute('aria-invalid',String(!!select.selectedOptions[0]?.disabled))
    error.textContent=missing()?'This model is no longer available. Choose another model.':
      invalid?'Enter a model ID starting with a letter or number. Use only letters, numbers, dots, underscores or hyphens.':
      missingEffort()?'The previous effort is unavailable. Choose a supported level.':
      unavailable()?'A saved permission mode is unavailable. Select a supported mode.':''
  }
  function field(title,name,element,parent=group){
    const caption=el('label',title),field=el('div')
    caption.htmlFor=element.id=prefix+'-'+name
    element.autocomplete='off'
    field.append(caption,element)
    parent.append(field)
    return element
  }
  function modes(initial){
    const list=permissionList(options)
    if(!list.size) return
    const more=el('details'),summary=el('summary'),grid=el('div')
    more.className='ar-permission-overrides'
    more.append(summary,grid)
    for(const [key,title] of features){
      const main=key==='default'
      const select=field(title,'permission-'+key,el('select'),main?group:grid)
      permissions.set(key,select)
      const value=initial.permissions?.[key]||''
      permissionOptions(select,list,value,main?'Provider default':'Use default',main?options.cliDefaults?.permission:undefined)
      if(!main && value && !list.has(value)) more.open=true
    }
    function count(){
      const n=[...permissions].filter(([key,s])=>key!=='default' && s.value).length
      summary.textContent='Permissions by feature'+(n?' · '+n:'')
    }
    count()
    more.oninput=count
    group.append(more)
  }
  function fill(list,items,value){
    list.replaceChildren(new Option(defaultLabel(options.cliDefaults?.model),''))
    for(const item of items) list.append(new Option(item,item))
    list.value=items.includes(value)?value:''
  }
  function render(){
    if(current===picker.value) return
    if(row?.models.length && row===menu.row()){
      current=model.value=picker.value
      return
    }
    if(options) drafts.set(current,values())
    current=picker.value
    row=menu.row()
    alternatives?.render()
    const provider=descriptor.providers.find(p=>p.id===current)
    options=provider?.available && ['worker','cli'].includes(provider.kind)?provider.options:undefined
    group.replaceChildren()
    group.hidden=true
    model=custom=effort=error=refreshEffort=undefined
    permissions.clear()
    model=menu.models(title=>field(title,'model',el('select')))
    if(model){group.hidden=false;return}
    if(!options) return
    const initial=drafts.get(current)||options
    const models=modelChoices(options)
    if(models.length || options.customModel===true || initial.model){
      model=field('Model','model',el('select'))
      fill(model,models,initial.model)
      model.setAttribute('aria-describedby',prefix+'-error')
      const other=initial.model && !models.includes(initial.model)
      if(options.customModel===true){
        model.append(new Option('Other model…','*'))
        custom=field('Model ID','custom',el('input'))
        custom.placeholder='Enter a model ID'
        custom.spellcheck=false
        custom.autocapitalize='off'
        custom.maxLength=100
        custom.setAttribute('aria-describedby',prefix+'-error')
        if(other){
          model.value='*'
          custom.value=initial.model
        }
        custom.parentElement.hidden=!manual()
      }else if(other){
        const missing=new Option('Unavailable · '+initial.model,initial.model)
        missing.disabled=true
        model.append(missing)
        model.value=initial.model
      }
    }
    if(initial.effort || options.efforts?.length || Object.keys(options.byModel||{}).length){
      effort=field('Reasoning effort','effort',el('select'))
      refreshEffort=effortChoices(effort,options,initial.effort)
      refreshEffort(modelId())
    }
    modes(initial)
    if(!model && !effort && !permissions.size){options=undefined;return}
    let help=model && !models.length && custom?
      'This tool didn’t list model names. Use its default or choose Other model to enter an ID.':
      model || effort?'These defaults apply wherever you use this provider.':''
    if(prefix==='agent-cli' && options.cliDefaults){
      const controls=model && effort && permissions.size?'the model, effort and permissions':'these settings'
      help='Luma coordinates tasks and checks approvals. Keep your CLI defaults or customize '+controls+'.'
    }
    const hint=el('p',help)
    error=el('p')
    error.id=prefix+'-error'
    error.setAttribute('role','status')
    group.append(hint,error)
    group.hidden=false
    validate()
  }
  group.oninput=event=>{
    if(event.target===model || event.target===custom){
      if(custom) custom.parentElement.hidden=!manual()
      refreshEffort?.(modelId())
    }
    validate()
  }
  group.onkeydown=event=>{
    if(event.key==='Enter' && event.target===custom && !event.isComposing)
      event.preventDefault()
  }
  render()
  return {render,changed,valid,select:menu.select,dispose:()=>{
      if(notice){scan.removeAttribute('aria-describedby');notice.remove()}
      alternatives?.panel.remove()
      group.remove()
    },
    fields:()=>options?{workerOptions:values()}:{},
    focus:()=>(!validModel()?custom:missing()?model:missingEffort()?effort:unavailable()||model)?.focus()}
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
  if(items.some(item=>item.kind==='mcp')) list.append(el('p','Manage direct MCP access in Luma intelligence on the coordinator.'))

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
  const rows=[['agent','Primary provider'],['chat','Fallback'],['notes','Notes'],['scheduled','Schedules']]
    .filter(([key])=>label(r[key]))
  if(!rows.length) return
  const panel=el('details'),summary=el('summary'),list=el('dl')
  panel.id='agent-routing'
  panel.open=open??false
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
  const help='The coordinator runs the model. Actions run on the selected device. Notes can use a different model in Writing tools.'
  panel.append(summary,list,el('p',help))
  anchor.before(panel)
  if(!editable) return
  const box=el('div'),heading=el('label','Fallback provider'),picker=el('select'),hint=el('p')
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
  }
  const menu=providerMenu(picker,[...choices.values()],r.chatProvider)
  if(r.chatProvider!=='default' && !choices.has(r.chatProvider)){
    const missing=new Option('Saved fallback unavailable','')
    missing.disabled=true
    picker.append(missing)
  }
  picker.value=r.chatProvider==='default'||choices.has(r.chatProvider)?r.chatProvider:''
  const button=el('button')
  button.type='button'
  button.id='agent-chat-save'
  const report=el('span')
  report.id='agent-chat-saved'
  // The existing form feedback is the single live announcement.
  if(saved) report.textContent='Fallback saved'
  const top=el('div'),scan=el('button','Rescan models')
  scan.id='agent-chat-scan'
  scan.type='button'
  scan.title='Scan '+r.host+' for available models'
  scan.onclick=()=>{
    if(!panel.isConnected) return
    button.disabled=true
    scan.focus({preventScroll:true})
    save({op:'scan',includeSaved:true})
  }
  top.append(heading,report,scan)
  button.setAttribute('aria-describedby',hint.id)
  box.append(top,picker,hint,button)
  panel.append(box)
  const cli=cliControls(picker,descriptor,undefined,menu)
  const ready=()=>cli.valid() && (picker.value!==r.chatProvider || cli.changed()) &&
    (picker.value==='default' || choices.has(picker.value))
  function update(){
    cli.render()
    const value=picker.value,choice=choices.get(value),reset=value==='default'
    button.hidden=!value || value===r.chatProvider && !cli.changed()
    button.disabled=!ready()
    button.textContent=reset?'Use AI provider settings':'Save fallback'
    hint.textContent=!value?'Scan again or choose another fallback.':reset?
      'Uses this coordinator’s AI settings, including any external connection already authorized there.':
      disclosure({...choice,available:true})
  }
  update()
  box.oninput=event=>{
    event.stopPropagation()
    report.textContent=''
    update()
  }
  button.onclick=()=>{
    if(!panel.isConnected || button.disabled || !ready()) return
    const provider=picker.value
    const workerConsent=choices.get(provider)?.kind==='worker'
    update()
    button.disabled=true
    report.textContent='Saving…'
    save({op:'setChat',provider,revision:descriptor.revision,consent:true,workerConsent,...cli.fields()})
  }
}

function providerDialog(title,close){
  const dialog=el('dialog'),bar=el('div'),body=el('div'),footer=el('div')
  dialog.className='ar-chat-picker'
  dialog.setAttribute('aria-label',title)
  // The shared select popup also mounts inside the dialog, after the actions.
  bar.className='ar-chat-heading'
  body.className='ar-chat-fields'
  footer.className='ar-chat-actions'
  const exit=routeButton('×',close)
  exit.setAttribute('aria-label','Close '+title.toLowerCase())
  bar.append(el('strong',title),exit)
  dialog.append(bar,body,footer)
  document.body.append(dialog)
  return {dialog,body,footer}
}
function providerField(parent,title,input){
  const caption=el('label',title)
  input.autocomplete='off'
  caption.append(input)
  parent.append(caption)
  return input
}
async function providerCatalog(body,discover,target,signal,allowCoordinator=false){
  const skeleton=el('div')
  skeleton.className='luma-skeleton compact'
  skeleton.setAttribute('role','status')
  skeleton.setAttribute('aria-label','Checking providers')
  body.replaceChildren(skeleton)
  let data
  try{data=await discover({op:'chatProviders',target},signal)}catch{}
  if(signal.aborted || !label(data?.revision) || !Array.isArray(data.providers) ||
    !(data.host===target || allowCoordinator && data.host==='mac')) return
  return {...data,providers:data.providers.filter(p=>label(p?.id) && label(p.name) && p.available!==false)}
}

// Only the composer for the selected phone can use its local model when
// the coordinator is off. The rest of the workspace keeps the original
// provider status, including file imports, workflows and other machines.
export function chatAgent(agent,target){
  if(!agent?.canConfigure || agent.enabled || !target) return agent
  const phone=agent.phoneProviders?.find(p=>p.target===target)
  return phone?{...agent,phoneOnly:phone,chatProviders:true,lumaAgent:true,name:phone.name,external:false}:agent
}
export function phoneTurn(agent,turn){
  return agent?.canConfigure && turn?.agent && turn.agent.host===turn.target &&
    agent.phoneProviders?.some(p=>p.target===turn.target && p.name===turn.agent.provider)
}

// A choice belongs to one conversation and destination, never the global
// provider preferences. Discovery happens only on opening the control.
export function chatProviderPicker({button,discover,settings,changed}){
  const picks=new Map()
  let current,scope,active,previous
  button.type='button'
  button.classList.add('ar-chat-trigger')
  button.setAttribute('aria-haspopup','dialog')
  button.setAttribute('aria-expanded','false')
  button.hidden=true
  button.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7h6m4 0h8M3 17h11m4 0h3M9 4v6m9 4v6"/></svg><span></span>'
  const supported=c=>c?.agent?.canConfigure && (c.agent.enabled || c.agent.phoneOnly)
  const selected=c=>{
    if(!c || c.scope!==scope || !c.eligible || !supported(c)) return
    const phone=c.agent.phoneOnly
    if(phone && phone.target===c.target) return {target:c.target,version:c.agent.revision,
      request:{id:phone.id,revision:phone.revision},summary:{name:phone.name,host:c.target,remote:true,external:false}}
    const pick=picks.get(c.chatId||'')
    return pick && pick.target===c.target?pick:undefined
  }
  function render(){
    const pick=selected(current),choice=pick?.summary
    const stale=!!pick && pick.version!==current.version
    const name=choice?.name||current.agent.name||'Default'
    const title=(stale?'Review chat settings · ':'Chat settings · ')+[name,choice?.model,choice?.effort,choice?.permission].filter(Boolean).join(' · ')
    if(button.title!==title){
      button.title=title
      button.setAttribute('aria-label',title)
      button.lastElementChild.textContent=stale?'Review':choice?.model||name
    }
    button.toggleAttribute('data-custom',!!choice)
    button.toggleAttribute('data-stale',stale)
  }
  function close(){
    active?.dialog.close()
    active?.dispose()
  }
  function clear(){
    close()
    picks.clear()
    button.hidden=true
    current=scope=previous=undefined
  }
  function forget(id=''){
    picks.delete(id)
    if(current?.chatId===id){
      close()
      render()
    }
  }
  function sync(context){
    if(scope!==context.scope){clear();scope=context.scope}
    const {agent,target,eligible}=context
    const id=context.chatId||''
    // Older coordinators expose only the active provider's permission modes.
    // Use the same picker and preserve their original submission format.
    const single=agent?.chatProviders!==true
    const revision=single?JSON.stringify([agent?.provider,agent?.revision,agent?.permissionModes]):'providers'
    if(previous!==revision){
      close()
      picks.clear()
      previous=revision
    }
    if(!eligible || !target || !supported(context) || (single && (!agent.revision || !permissionList(agent).size))){
      if(single) picks.delete(id)
      close()
      button.hidden=true
      current=undefined
      return
    }
    if(current && (current.chatId!==id || current.target!==target || current.version!==agent.revision ||
      current.agent.phoneOnly?.revision!==agent.phoneOnly?.revision)) close()
    current={...context,chatId:id,version:agent.revision,single}
    if(!selected(current)) picks.delete(id)
    if(button.hidden) button.hidden=false
    render()
  }
  function fields(context,newChatId){
    sync(context)
    const pick=selected(current)
    if(!pick) return {}
    if(pick.version!==current.version) throw Error('Luma intelligence settings changed. Review chat settings before sending.')
    // Turning on the coordinator later must not send the next message to a
    // different provider. Keep the checked phone pick like any other choice.
    if(current.agent.phoneOnly) picks.set(current.chatId,pick)
    if(!current.chatId && newChatId){
      picks.delete('')
      picks.set(newChatId,pick)
    }
    return current.single?{agentPermission:pick.request.permission,agentRevision:current.version}:{agentChoice:{...pick.request}}
  }
  function open(){
    if(!current || active || button.hidden || button.disabled) return
    const {chatId,target,version,machineName}=current
    const {dialog,body,footer}=providerDialog('Chat settings',close)
    if(button.closest('#la-panel')) dialog.classList.add('ar-chat-floating')
    const controller=new AbortController(),{signal}=controller
    const live=()=>!signal.aborted && dialog.open && button.isConnected && !button.hidden
    function dispose(){
      if(signal.aborted) return
      controller.abort()
      stopPositioning()
      dialog.remove()
      active=undefined
      button.setAttribute('aria-expanded','false')
    }
    active={dialog,dispose}
    dialog.onclose=dispose
    button.setAttribute('aria-expanded','true')
    dialog.showModal()
    const stopPositioning=placeChatPicker(button.closest('.la-tools')?.querySelector('.la-more')||button,dialog,signal)
    function save(pick){
      if(!live()) return
      if(pick) picks.set(chatId,{...pick,target,version})
      else picks.delete(chatId)
      close()
      render()
      changed?.()
    }
    const prior=selected(current)
    const reset=routeButton('Use default',()=>save())
    if(current.single){
      const {agent}=current,modes=permissionList(agent)
      const field=el('label','Permissions'),permission=el('select')
      permissionOptions(permission,modes,prior?.request.permission||'',modes.has(agent.chatPermission)?'Use saved permissions':'Provider default')
      field.append(permission)
      body.append(el('p',agent.name),field)
      footer.append(reset,routeButton('Apply',()=>{
        const value=permission.value
        save(modes.has(value)?{request:{permission:value},
          summary:{name:agent.name,external:agent.external,permission:modes.get(value)}}:undefined)
      },true))
      return
    }
    async function load(){
      footer.replaceChildren()
      const data=await providerCatalog(body,discover,target,signal,true)
      if(!live()) return
      const phone=current.agent.phoneOnly
      const providers=phone?data?.providers?.filter(p=>p.kind==='phone' && p.id===phone.id &&
        data.revision===phone.revision && data.host===target)||[]:data?.providers||[]
      if(!providers.length){
        const note=el('p',data?'No providers available. Check Luma intelligence.':'Could not check providers. Make sure the machine is online.')
        note.setAttribute('role','status')
        body.replaceChildren(note)
        if(prior) footer.append(reset)
        else if(settings) footer.append(routeButton('Settings',()=>{close();settings()}))
        footer.append(routeButton('Try again',load,true))
        return
      }
      const remote=data.host!=='mac',machine=remote?machineName||'Selected machine':'Coordinator'
      const provider=el('select'),options=el('div'),hint=el('p'),problem=el('p')
      const initial=providers.find(p=>p.id===data.defaultProvider)
      const inherited=remote && !phone?'':initial?.id||''
      if(!inherited) provider.append(new Option('Coordinator · '+(current.agent.name||'Default'),''))
      const priorId=prior?.request.id
      const matching=prior && prior.summary.host===data.host && providers.some(p=>p.id===priorId)
      const selectedId=matching?priorId:inherited
      const menu=providerMenu(provider,providers,selectedId,inherited)
      provider.value=selectedId
      const apply=routeButton('Apply',()=>save(selection),true)
      body.replaceChildren()
      providerField(body,remote?'Provider on '+machine:'Provider',provider)
      problem.className='ar-chat-warning'
      problem.setAttribute('role','status')
      body.append(options,hint,problem)
      footer.replaceChildren(prior && !phone?reset:routeButton('Cancel',close),apply)
      const drafts=new Map(matching?[[priorId,prior.request]]:[])
      let selection
      function choose(serverModel=false){
        const selected=providers.find(p=>p.id===provider.value)
        const external=(selected||current.agent).external
        const where=selected?.kind==='phone'?'Runs on '+machine+'. Keep Luma open on the phone. Send short text requests and review proposed device actions here.':
          remote && provider.value?'Model runs on '+machine+'. File uploads require the coordinator.':'Model runs on the coordinator.'
        hint.textContent=where+(external?' External provider charges may apply.':'')
        if(!serverModel) options.replaceChildren()
        problem.textContent=''
        if(!selected){
          selection=undefined
          apply.disabled=false
          return
        }
        const config=selected.options||{}
        const update=(fields,error='')=>{
          apply.disabled=!!error
          problem.textContent=error
          if(!error) drafts.set(selected.id,fields)
          selection=selected.id!==inherited || Object.keys(fields).length?{
            request:{id:selected.id,revision:data.revision,...fields},
            summary:{host:data.host,remote,name:selected.name,external:!!external,
              model:fields.model??config.model,effort:fields.effort??config.effort,
              permission:config.permissionModes?.find(m=>m.id===fields.permission)?.label}
          }:undefined
        }
        if(serverModel) return update({})
        const model=menu.models(title=>providerField(options,title,el('select')))
        if(model){
          model.onchange=()=>choose(true)
          update({})
        }else renderChatOptions(options,config,drafts.get(selected.id),update)
      }
      provider.onchange=()=>choose()
      choose()
      if(prior && !matching){
        problem.textContent='The previous provider is unavailable. Choose a provider or use the default.'
        apply.disabled=true
      }else if(prior && (prior.version!==version || prior.request.revision!==data.revision) && !problem.textContent)
        problem.textContent='Luma intelligence settings changed. Review your choices and apply to continue.'
    }
    void load()
  }
  button.addEventListener('click',open)
  return {sync,fields,clear,forget,close,selection:context=>selected(context||current)?.summary}
}

// Workflow choices live across scans. Keep a provider ID and explicit
// overrides only. The coordinator validates them again at execution time.
export function workflowProviderPicker({target,machine,choice,inherited,discover,signal,phone=false}){
  if(signal?.aborted) return Promise.resolve()
  return new Promise(resolve=>{
    const controller=new AbortController()
    const {dialog,body,footer}=providerDialog('Workflow AI settings',cancel)
    dialog.classList.add('ar-workflow-picker')
    const fallback=inherited?'Use machine settings':'Machine default'
    const reset=routeButton(fallback,()=>finish({choice:null}))
    const back=routeButton('Cancel',cancel)
    function cancel(){finish()}
    function finish(result){
      if(controller.signal.aborted) return
      signal?.removeEventListener('abort',cancel)
      controller.abort()
      dialog.close()
      dialog.remove()
      resolve(result)
    }
    signal?.addEventListener('abort',cancel,{once:true})
    dialog.onclose=cancel
    dialog.onkeydown=event=>event.stopPropagation()
    dialog.showModal()
    async function load(){
      footer.replaceChildren(choice?reset:back)
      const data=target && await providerCatalog(body,discover,target,controller.signal,phone)
      if(controller.signal.aborted || !dialog.open) return
      const providers=data?.providers||[]
      const find=id=>providers.find(p=>p.id===id)
      const describe=pick=>{
        const provider=find(pick?.id||data?.defaultProvider),config=provider?.options||{}
        const mode=pick?.permission || config.permissions?.chat || config.permissions?.default ||
          config.cliDefaults?.permission || config.defaultPermission
        const model=(pick?.model??config.model)||config.cliDefaults?.model
        const effort=(pick?.effort??config.effort)||(model===config.cliDefaults?.model?config.cliDefaults?.effort:'')
        return [provider?.name||pick?.id,model,effort,permissionList(config).get(mode)||mode]
          .filter(Boolean).join(' · ')
      }
      const problem=el('p')
      problem.setAttribute('role','status')
      problem.className='ar-chat-warning'
      if(phone && data?.host==='mac' && target!=='mac'){
        const ai=find(data.defaultProvider)
        problem.textContent=choice || inherited?'The saved phone provider is unavailable. Luma will pause for review.':
          ai?ai.name+' on the coordinator handles this phase. Actions run on '+machine+'.'+
            (ai.external?' Your provider’s rates and limits apply.':''):
          'Choose a coordinator provider or enable on-device AI on '+machine+'.'
        body.replaceChildren(problem)
        footer.append(routeButton('Try again',load,true))
        return
      }
      if(!providers.length){
        problem.textContent='AI is unavailable on '+machine+'. Check the connection and Luma intelligence on that machine.'
        body.replaceChildren(problem)
        if(choice || inherited) body.append(el('p','Saved · '+describe(choice||inherited)))
        footer.append(routeButton('Try again',load,true))
        return
      }
      body.replaceChildren()
      if(inherited) body.append(el('p','Machine settings · '+describe(inherited)))
      const picker=providerField(body,'Provider on '+machine,el('select'))
      const primary=find(data.defaultProvider)
      picker.append(new Option(!inherited && primary?fallback+' · '+primary.name:fallback,''))
      // Selecting any named provider pins it, even if it is today's default.
      const menu=providerMenu(picker,providers,choice?.id,'')
      if(choice && !find(choice.id)){
        const missing=new Option('Unavailable · '+choice.id,choice.id)
        missing.disabled=true
        picker.append(missing)
      }
      picker.value=choice?.id||''
      const fields=el('div'),hint=el('p')
      body.append(fields,problem,hint)
      const drafts=new Map(choice?[[choice.id,choice]]:[])
      let next
      const apply=routeButton('Apply',()=>finish({choice:next}),true)
      footer.replaceChildren(choice?reset:back,apply)
      function choose(serverModel=false){
        if(!serverModel) fields.replaceChildren()
        const selected=find(picker.value)
        const current=picker.value?selected:find(inherited?.id||data.defaultProvider)
        problem.textContent=''
        if(!current){
          if(picker.value) fields.append(el('p','Saved · '+describe(choice)))
          problem.textContent='This provider is unavailable. Choose a provider on '+machine+'.'
          hint.textContent=''
          apply.disabled=true
          return
        }
        hint.textContent=(selected && inherited?'This selection replaces the machine settings for this phase. ':'')+
          (current.external?'Your provider’s rates and limits apply.':'')
        if(!selected){
          if(!inherited) fields.append(el('p',describe()))
          fields.append(el('p','Choose a provider to customize this step.'))
          next=null
          apply.disabled=false
          return
        }
        const saved=drafts.get(selected.id)
        function update(values,error=''){
          apply.disabled=!!error
          problem.textContent=error && saved?error+' Saved · '+describe({id:selected.id,...saved}):error
          if(!error) drafts.set(selected.id,values)
          next={id:selected.id,...values}
        }
        if(serverModel) return update({})
        const model=menu.models(title=>providerField(fields,title,el('select')))
        if(model){
          model.onchange=()=>choose(true)
          update({},saved && (saved.model || saved.effort || saved.permission)?'A saved option is unavailable. Choose another model.':'')
        }else renderChatOptions(fields,selected.options||{},saved,update,true)
      }
      picker.onchange=()=>choose()
      choose()
    }
    void load()
  })
}

// Writing previews use the same discovered model and effort controls. They
// have no authority to request or change a machine's tool permissions.
export function writingOptions(parent,config,pick,update){
  renderChatOptions(parent,{...config,permissionModes:[]},pick,update)
}

function renderChatOptions(parent,config,pick,update,workflow=false){
  const models=modelChoices(config),modes=permissionList(config)
  const modelValue=pick?.model??config.model??''
  let model,custom,effort,permission,inheritedNote,refreshEffort
  if(models.length){
    model=providerField(parent,'Model',el('select'))
    model.append(new Option(defaultLabel(config.cliDefaults?.model),''))
    for(const id of models) model.append(new Option(id===config.model?id+' · Saved':id,id))
    if(config.customModel) model.append(new Option('Other model…','*'))
    model.value=modelValue && !models.includes(modelValue) && config.customModel?'*':modelValue
  }
  if(config.customModel){
    custom=providerField(parent,model?'Model ID':'Model',el('input'))
    custom.maxLength=100
    custom.placeholder=model?'Enter a model ID':'Provider default'
    custom.spellcheck=false
    custom.autocapitalize='off'
    if(!models.includes(modelValue)) custom.value=modelValue
  }
  if(config.efforts?.length || Object.keys(config.byModel||{}).length){
    effort=providerField(parent,'Reasoning effort',el('select'))
    refreshEffort=effortChoices(effort,config,pick?.effort??config.effort,true)
  }
  if(modes.size){
    permission=providerField(parent,'Permissions',el('select'))
    const inherited=config.permissions?.chat||config.permissions?.default
    const name=modes.get(inherited)
    permissionOptions(permission,modes,pick?.permission||'',name?'Use saved permissions':'Provider default',
      name?undefined:config.cliDefaults?.permission)
    if(name){
      inheritedNote=el('p',(workflow?'Saved on this machine':'Saved for chat')+' · '+name)
      inheritedNote.className='ar-saved-permission'
      parent.append(inheritedNote)
    }
  }
  function read(reset=false){
    const typing=custom && (!model || model.value==='*')
    const id=typing?custom.value.trim():model?.value||''
    if(custom) custom.parentElement.hidden=!typing
    const fields={}
    let error=''
    if(typing && (model && !id || id && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id)))
      error='Enter a valid model ID using letters, numbers, dots, underscores or hyphens.'
    if(custom) custom.setAttribute('aria-invalid',String(!!error))
    if(inheritedNote) inheritedNote.hidden=!!permission.value
    if(reset) refreshEffort?.(id)
    for(const select of [model,permission,effort]){
      if(!select) continue
      const invalid=select.selectedIndex===-1 || select.selectedOptions[0].disabled
      select.setAttribute('aria-invalid',String(invalid))
      if(invalid) error='A previous option is unavailable. Choose a supported option.'
    }
    if(!permission && pick?.permission || !model && !custom && pick?.model || !effort && pick?.effort)
      error='A previous option is unavailable. Choose a supported option.'
    // Reopening an existing step must preserve pins that happen to match
    // the machine's current settings. A later change must not overwrite them.
    if(id!==(config.model||'') || workflow && (model || custom) && pick?.model===id) fields.model=id
    if(effort && (effort.value!==(config.effort||'') || workflow && pick?.effort===effort.value)) fields.effort=effort.value
    if(permission?.value) fields.permission=permission.value
    update(fields,error)
  }
  if(model) model.onchange=()=>read(true)
  if(custom) custom.oninput=()=>read(true)
  if(effort) effort.onchange=()=>read()
  if(permission) permission.onchange=()=>read()
  read(true)
}

function placeChatPicker(button,dialog,signal){
  const viewport=window.visualViewport
  function place(){
    if(!dialog.open) return
    const rect=button.getBoundingClientRect(),x=viewport?.offsetLeft||0,y=viewport?.offsetTop||0
    const w=viewport?.width||innerWidth,h=viewport?.height||innerHeight
    dialog.style.maxHeight=Math.max(60,h-24)+'px'
    dialog.style.width=Math.min(336,w-24)+'px'
    const left=Math.max(x+12,Math.min(rect.left,x+w-dialog.offsetWidth-12))
    const top=Math.max(y+12,Math.min(rect.top-dialog.offsetHeight-8,y+h-dialog.offsetHeight-12))
    dialog.style.top=top+'px'
    dialog.style.left=left+'px'
  }
  const observer=new ResizeObserver(place)
  observer.observe(dialog)
  viewport?.addEventListener('resize',place,{signal})
  viewport?.addEventListener('scroll',place,{signal})
  place()
  return ()=>observer.disconnect()
}
