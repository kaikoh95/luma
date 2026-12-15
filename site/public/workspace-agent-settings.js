// Only use provider and tool IDs supplied by this coordinator. Connection
// management stays on the computer that stores the credentials.
import {agentRouting,agentRoutes,orderedProviders,providerLabel} from '/agent-routing.js'
const $=id=>document.getElementById(id)
const count=(n,label)=>n+' '+label+(n===1?'':'s')
const connector=t=>t.id.startsWith('mcp.')
const reason=p=>p.detail||p.reason||(p.available?'':'Check setup on the coordinator and scan again.')
const permission={
  'files.list':'See filenames, sizes and checksums in this chat.',
  'files.write':'Create or replace text, Markdown, CSV and JSON files up to 64 KiB each.',
  'files.edit':'Replace a matching passage in a chat file.',
  'files.read':'Read a file in this chat one section at a time.',
  'files.search':'Find matching lines across this chat’s files.',
  'files.verify':'Compare a chat file with its recorded checksum.',
  'math.calculate':'Calculate with decimals, parentheses, powers and remainders.',
  'data.query':'Filter, sort, group and summarize CSV or JSON. Save results as a new table.',
  'machines.act':'Request an action on an authorized device and check the receipt.'
}
function node(tag,text){
  const el=document.createElement(tag)
  if(text) el.textContent=text
  return el
}
const description=t=>permission[t.id]||String(t.description||'').replace(/^\{[^}]*\}\s*/,'').replace(/\s*\{[^}]*\}$/,'')
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:8})
function checkMetrics({elapsedMs,usage:u}){
  const items=[]
  if(Number.isFinite(elapsedMs) && elapsedMs>=0) items.push(Math.round(elapsedMs).toLocaleString()+' ms')
  if(u && (u.calls || u.failed || u.unpriced)){
    const total=u.input+u.output
    if(u.missingUsage && !total) items.push('Tokens unknown')
    else if(Number.isSafeInteger(total) && total>=0){
      const estimate=u.calls>(u.measured||0)+(u.missingUsage||0)
      items.push((estimate?'~':'')+total.toLocaleString()+' tokens'+(u.missingUsage?' + unknown':''))
    }
    if(u.unpriced && u.unpriced>=u.external) items.push('Cost unknown')
    else if(Number.isFinite(u.cost) && u.cost>=0){
      const amount=u.cost && u.cost<1e-8?'<$0.00000001':(u.external?'~':'')+usd.format(u.cost)
      items.push(amount+' USD'+(u.unpriced?' + unknown':''))
    }
  }
  return items.join(' · ')
}

export function agentSettings({task,session,run,status,saved}){
  const dialog=$('agent-config'),form=$('agent-form'),options=$('agent-options')
  const enabled=$('agent-enabled'),picker=$('agent-provider')
  const start=$('agent-start')
  const check=$('agent-check'),connection=$('agent-connection'),output=$('agent-check-result')
  const save=$('agent-save'),reload=$('agent-reload'),scan=$('agent-scan'),feedback=$('agent-feedback')
  const catalog=$('agent-catalog'),consent=$('agent-consent'),workerConsent=$('agent-worker-consent')
  const approved=$('agent-mcp-count'),progress=$('agent-policy')
  const legacyProgress=progress.textContent
  const fields=selector=>[...catalog.querySelectorAll(selector)]
  const provider=()=>descriptor?.providers.find(p=>p.id===picker.value)
  let owner,hostName,descriptor,busy=false,stale=false,generation=0,checking

  function renderCoordinator(){
    const v=descriptor?.coordinatorVersion
    const version=typeof v==='string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v)?' v'+v:''
    const label=hostName || version?'Coordinator'+version+(hostName?' · '+hostName:''):'Owner account'
    const el=$('agent-coordinator')
    if(el.textContent!==label) el.textContent=label
  }

  function message(value,problem=false){
    feedback.textContent=value
    feedback.classList.toggle('problem',problem)
  }
  function clearConsent(){
    consent.checked=workerConsent.checked=false
  }
  function canCheck(){
    return !stale && descriptor?.canCheck===true && descriptor.enabled && enabled.checked &&
      descriptor.provider===picker.value && provider()?.available
  }
  function checkStatus(text='',problem=false,metrics=''){
    output.textContent=text
    output.classList.toggle('problem',problem)
    if(metrics) output.append(node('small',metrics))
  }
  function explainCheck(p){
    const ready=canCheck()
    connection.hidden=stale || descriptor.canCheck!==true || !enabled.checked || !p?.available
    check.hidden=!ready
    check.disabled=busy || !ready
    if(!ready) checkStatus()
    const text=connection.hidden?'':!ready?'Save this provider before checking its connection.':
      'Sends one synthetic prompt without chats, files or Luma tools. Allow up to 20 seconds.'+
      (p.external?' External provider charges may apply.':'')
    const hint=$('agent-check-hint')
    if(hint.textContent!==text) hint.textContent=text
  }
  function close(){
    generation++
    checking?.abort()
    checking=null
    check.removeAttribute('aria-busy')
    connection.hidden=check.hidden=true
    checkStatus()
    if(dialog.open) dialog.close()
    descriptor=null
    approved.textContent=''
    approved.hidden=$('agent-questions').hidden=$('agent-browser').hidden=$('agent-live-browser').hidden=true
    progress.textContent=legacyProgress
    renderCoordinator()
    busy=stale=false
    form.reset()
    form.removeAttribute('aria-busy')
    picker.replaceChildren()
    $('agent-routing')?.remove()
    $('agent-routes')?.remove()
    catalog.replaceChildren()
    $('agent-found').replaceChildren()
    for(const id of ['provider-info','scanned','worker-label','consent-label','start-info','check-hint','plan-heading','route-info']) $('agent-'+id).textContent=''
    save.hidden=reload.hidden=options.hidden=true
    $('agent-discovery').open=$('agent-access').open=false
    message('')
  }
  function reset(){
    owner=null
    hostName=null
    close()
    $('agent-management').hidden=true
    $('agent-summary').textContent=''
    $('agent-coordinator').textContent=''
  }
  function changed(){
    stale=true
    checking?.abort()
    connection.hidden=check.hidden=true
    checkStatus()
    clearConsent()
    reload.hidden=false
    options.disabled=save.disabled=true
    message('Settings changed. Reload and review the latest permissions before saving.',true)
  }
  function render(state){
    const a=state.agent
    if(state.account?.id!=='owner' || state.account.role!=='owner' || !state.self || a?.canConfigure!==true){
      if(owner) reset()
      return
    }
    if(owner && owner!==state.self) reset()
    owner=state.self
    $('agent-management').hidden=false
    const coordinator=state.pool?.machines?.find(m=>m.coordinator)
    hostName=state.devices.find(d=>d.id===coordinator?.id)?.name
    renderCoordinator()
    const summary=a.enabled?[a.name,a.external?'External':'',
      a.startInAgent!==false?'Agent for new chats':''].filter(Boolean).join(' · '):
      'Discover the AI on your coordinator and choose where to use it.'
    if($('agent-summary').textContent!==summary) $('agent-summary').textContent=summary
    if(dialog.open && (!busy || checking) && !stale && descriptor && a.revision!=null && a.revision!==descriptor.revision) changed()
  }
  function values(){
    const extras=new Set(fields('input:checked').map(el=>el.value))
    const tools=descriptor.catalog.filter(t=>t.available && (!connector(t)||extras.has(t.id))).map(t=>t.id)
    return {enabled:enabled.checked,provider:picker.value,autoSteps:true,
      ...(descriptor.modelLed===true?{}:{maxSteps:8}),
      ...(enabled.checked?{startInAgent:start.checked}:{}),tools}
  }
  function counts(){
    const extras=catalog.querySelector('.agent-extras summary small')
    if(extras) extras.textContent=fields('input:checked').length+' selected'
  }
  function explain(){
    const p=provider(),worker=p?.kind==='worker'
    explainCheck(p)
    $('agent-start-option').hidden=!enabled.checked
    $('agent-start-info').textContent='Existing chats and drafts keep their mode.'+
      (start.checked && p?.external?' New Agent messages go to '+p.name+'. Provider charges may apply.':'')
    $('agent-plan-heading').textContent=p?.available?'Default Agent · '+p.name:'Choose an available model'
    const host=descriptor.routing?.host||hostName||'Your coordinator'
    $('agent-route-info').textContent=host+' coordinates the work. Actions run on your selected machine. Stop or steer in chat.'
    const info=$('agent-provider-info')
    info.classList.toggle('problem',!p?.available)
    info.textContent=p?[p.available?'Available':'Unavailable',reason(p)].filter(Boolean).join(' · '):
      'Choose a provider. If one is missing, start it on the coordinator and scan again.'
    for(const button of $('agent-found').querySelectorAll('button')){
      button.disabled=button.value===picker.value
      button.textContent=button.disabled?'Selected':'Choose'
      button.setAttribute('aria-label',button.textContent+' '+descriptor.providers.find(p=>p.id===button.value).name)
    }
    $('agent-worker').hidden=!worker
    $('agent-worker-label').textContent=worker?'I allow '+p.name+' to use its native tools in the dedicated workspace.':''
    $('agent-consent-label').textContent='I allow '+(p?.name||'this provider')+' to receive my request, recent messages and tool results. Provider charges may apply.'
    $('agent-permissions').hidden=!enabled.checked
    save.textContent=enabled.checked?'Save Agent settings':descriptor.enabled?'Disable Agent':'Agent is off'
    save.classList.toggle('destructive',!enabled.checked)
    save.disabled=busy || stale || (!enabled.checked && !descriptor.enabled)
    counts()
  }
  function tools(selected,expanded){
    const groups=new Map(),extras=descriptor.catalog.filter(connector)
    const builtins=descriptor.catalog.filter(t=>!connector(t))
    // Report saved approvals even while a scan preserves unsaved selections.
    const approvals=new Set(descriptor.tools.filter(id=>typeof id==='string' && id.startsWith('mcp.')))
    approved.textContent=count(approvals.size,'MCP tool')+' approved'
    approved.hidden=!extras.length && !approvals.size
    catalog.replaceChildren()
    for(const tool of builtins){
      const label=tool.available?(tool.group||'Other'):'Unavailable here'
      if(!groups.has(label)) groups.set(label,[])
      groups.get(label).push(tool)
    }
    function section(label,optional=false){
      const group=node('details'),summary=node('summary')
      group.dataset.group=label
      group.open=expanded?expanded.has(label):optional
      summary.append(node('span',label))
      if(optional) summary.append(node('small'))
      group.append(summary)
      catalog.append(group)
      return group
    }
    function info(tool){
      const name=node('span',tool.name)
      const detail=description(tool)
      if(detail) name.append(node('small',detail))
      if(tool.detail || !tool.available) name.append(node('small',reason(tool)))
      return name
    }
    if(!builtins.length) catalog.append(node('p','No built-in tools found. Scan the coordinator to check again.'))
    for(const [label,items] of groups){
      const group=section(label),list=node('ul')
      const preview=node('small',items.map(t=>t.name).join(', '))
      group.querySelector('summary>span').append(preview)
      if(!items[0].available) group.className='agent-unavailable'
      for(const tool of items){
        const row=node('li')
        row.append(info(tool))
        list.append(row)
      }
      group.append(list)
    }
    if(extras.length){
      const group=section('Optional MCP connectors',true)
      group.className='agent-extras'
      group.append(node('p','Choose the read-only connector tools Agent may use. Their results may go to your provider.'))
      for(const tool of extras){
        const field=node('input'),row=node('label')
        field.type='checkbox'
        field.value=tool.id
        field.disabled=!tool.available
        field.checked=tool.available && selected.includes(tool.id)
        row.className='agent-check'
        row.append(field,info(tool))
        group.append(row)
      }
    }
  }
  function discovery(data){
    const found=$('agent-found'),{apps=[],servers=[],scannedAt}=data.discovery||{}
    const date=new Date(scannedAt)
    $('agent-scanned').textContent=Number.isFinite(+date)?'Last checked '+date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'Scan to check availability'
    found.replaceChildren()
    function group(label,items,selectable=false){
      if(!items.length) return
      const list=node('ul')
      for(const entry of items){
        const row=node('li'),title=node('div',entry.name)
        const state=selectable?entry.available?'Available':entry.detected?'Detected only':'Unavailable':entry.detected?'Detected':'Not detected'
        title.append(node('small',[state,selectable?reason(entry):entry.detail].filter(Boolean).join(' · ')))
        row.append(title)
        if(selectable && entry.available){
          const choose=node('button','Choose')
          choose.type='button'
          choose.className='quiet'
          choose.value=entry.id
          choose.onclick=()=>{
            picker.value=entry.id
            picker.dispatchEvent(new Event('input',{bubbles:true}))
            picker.focus()
          }
          row.append(choose)
        }
        list.append(row)
      }
      found.append(node('h3',label),list)
    }
    for(const [kind,name] of [['current','Current model'],['saved','Saved providers'],['model','Local models'],
      ['worker','Native agents · External'],['cli','Command-line tools']])
      group(name,orderedProviders(data.providers.filter(p=>p.kind===kind)),true)
    group('Desktop apps',apps.filter(app=>app.detected))
    group('Model servers',servers)
    if(!found.childElementCount) found.append(node('p','No additional providers detected.'))
  }
  function populate(data,draft,expanded,chatSaved=false,routesSaved=false){
    if(!Array.isArray(data?.providers) || !Array.isArray(data.catalog) || !Array.isArray(data.tools) ||
        (!Number.isSafeInteger(data.revision) && !(typeof data.revision==='string' && data.revision))) return false
    if(draft && !chatSaved && !routesSaved && descriptor.revision!==data.revision){changed();return false}
    descriptor=data
    renderCoordinator()
    progress.textContent=data.modelLed===true?'The model chooses its approach with no fixed step cap. '+legacyProgress:legacyProgress
    const interactive=Array.isArray(data.interactive)?data.interactive:[]
    $('agent-questions').hidden=!interactive.includes('askUser')
    $('agent-browser').hidden=!interactive.includes('browser')
    $('agent-live-browser').hidden=!interactive.includes('liveBrowser')
    checkStatus()
    const initial=draft||data
    enabled.checked=initial.enabled
    start.checked=initial.startInAgent!==false
    picker.replaceChildren(new Option('Choose a provider',''))
    for(const p of orderedProviders(data.providers)){
      const option=new Option(providerLabel(p),p.id)
      option.disabled=!p.available
      picker.append(option)
    }
    const selected=data.providers.find(p=>p.id===initial.provider)
    // Discovery must never silently select a newly installed worker.
    picker.value=selected && (draft || initial.enabled || selected.kind!=='worker')?selected.id:''
    const open=$('agent-routing')?.open,routesOpen=$('agent-routes')?.open
    $('agent-routing')?.remove()
    $('agent-routes')?.remove()
    const anchor=options.querySelector('.agent-enable')
    agentRouting(anchor,data,request,open,chatSaved)
    agentRoutes(anchor,data,request,routesOpen)
    discovery(data)
    tools(initial.tools,expanded)
    clearConsent()
    options.hidden=save.hidden=stale=false
    reload.hidden=true
    explain()
    return true
  }
  function issue(text,field){
    message(text,true)
    field?.focus()
  }
  async function request(data){
    if(!owner || !dialog.open || busy || (stale && data.op!=='describe')) return
    const version=generation
    const live=()=>version===generation && !!owner && dialog.open
    const scanning=data.op==='scan',saving=data.op==='set',testing=data.op==='check',chat=data.op==='setChat'
    const routes=data.op==='routes'
    const chatScan=scanning && document.activeElement===$('agent-chat-scan')
    if(testing && !canCheck()) return
    const draft=scanning||chat||routes?{...values(),startInAgent:start.checked}:null
    const expanded=draft?new Set(fields('details[open]').map(el=>el.dataset.group)):null
    busy=true
    if(testing){
      checking=new AbortController()
      check.setAttribute('aria-busy','true')
      checkStatus('Checking connection…')
    }else form.setAttribute('aria-busy','true')
    options.disabled=save.disabled=reload.disabled=true
    message(testing?'':scanning?'Scanning the coordinator…':chat?'Saving Chat model…':routes?'Saving routes…':saving?'Saving…':'Loading settings…')
    let result,error
    try{
      await run(async()=>{
        if(!live()) return
        try{
          const reply=await task('agent',data,undefined,checking?.signal)
          await session()
          if(live()) result=reply
        }catch(e){error=e}
      },saving||chat||routes)
      if(!live()) return
      if(error?.status===403){
        reset()
        status('Agent settings are unavailable for this account.',true)
        return
      }
      if(error?.status===409 || (testing && result && (result.provider!==data.provider || result.revision!==data.revision))){
        changed()
        return
      }
      if(testing){
        // A check returns a receipt, never a replacement form. Keep local
        // edits, disclosure choices, open tool groups and scroll position.
        if(!canCheck()) return
        if(error?.status===429){
          checkStatus('The model or connection is busy. Try again shortly.',true)
        }else if(typeof result?.ok!=='boolean'){
          checkStatus('No confirmed result. Check your coordinator before trying again.',true)
        }else{
          const text=typeof result.message==='string' && result.message.trim().slice(0,220)
          checkStatus(text || (result.ok?'Connection verified.':'Connection failed.'),!result.ok,checkMetrics(result))
        }
        return
      }
      if(chat && result?.routing?.chatProvider!==data.provider ||
        routes && (!Array.isArray(result?.routes?.items) || !result.routes.revision)){
        stale=true
        clearConsent()
        reload.hidden=false
        message((routes?'Routing changes':'Chat model')+' not confirmed. Reload to check before trying again.',true)
        return
      }
      if(!populate(result,draft,expanded,chat,routes)){
        if(!stale){
          reload.hidden=false
          if(saving || chat || routes) stale=true
          message(stale?'Save wasn’t confirmed. Reload to check before trying again.':'Couldn’t load settings. Check the coordinator and try again.',true)
        }
        return
      }
      if(saving){
        saved(result)
        close()
        status(!result.enabled?'Agent disabled.':result.startInAgent!==false?'New chats will start in Agent mode.':
          'Agent settings saved. Choose Agent in a chat to use it.')
        return
      }
      if(chat || routes){
        saved(result)
        message(routes?'Routing saved.':'Chat model saved. Agent settings are unchanged.')
        return
      }
      $('agent-discovery').open=scanning && !chatScan
      message(scanning?'Scan complete. Review the available tools.':'')
    }finally{
      if(live()){
        busy=false
        checking=null
        check.removeAttribute('aria-busy')
        form.removeAttribute('aria-busy')
        options.disabled=stale
        reload.disabled=false
        if(descriptor) explain()
        if(!reload.hidden){
          if(chat && $('agent-chat-saved')) $('agent-chat-saved').textContent=''
          reload.focus()
        }
        else if(testing){
          if(document.activeElement===document.body) check.focus({preventScroll:true})
        }
        else if(chat) $('agent-chat-provider')?.focus({preventScroll:true})
        else if(routes) $('agent-routes')?.querySelector('summary')?.focus({preventScroll:true})
        else if(scanning) (chatScan && $('agent-chat-scan') || scan).focus({preventScroll:true})
        else $('agent-config-title').focus({preventScroll:true})
      }
    }
  }
  form.oninput=event=>{
    if(event.target!==consent && event.target!==workerConsent) clearConsent()
    message('')
    explain()
  }
  form.onsubmit=event=>{
    event.preventDefault()
    if(!owner || busy || stale || !descriptor || save.disabled) return
    const data=values(),p=provider()
    if(data.enabled){
      if(!p?.available) return issue('Choose an available model or assistant.',picker)
      if(p.kind==='worker' && !workerConsent.checked) return issue('Confirm native tool access for this agent.',workerConsent)
      if(!consent.checked) return issue('Confirm provider access and possible charges.',consent)
    }
    void request({op:'set',revision:descriptor.revision,...data,consent:data.enabled,
      ...(data.enabled && p.kind==='worker'?{workerConsent:true}:{})})
  }
  $('agent-setup').onclick=()=>{
    if(!owner || dialog.open) return
    dialog.showModal()
    $('agent-config-title').focus()
    void request({op:'describe'})
  }
  scan.onclick=()=>request({op:'scan'})
  check.onclick=()=>{
    if(canCheck()) void request({op:'check',provider:descriptor.provider,revision:descriptor.revision,consent:true})
  }
  reload.onclick=()=>request({op:'describe'})
  $('agent-dismiss').onclick=close
  dialog.addEventListener('close',()=>{if(!dialog.open && (busy || descriptor)) close()})
  return {render,reset}
}
