// Only use provider and tool IDs supplied by this coordinator. Connection
// management stays on the computer that stores the credentials.
import {agentRouting,agentRoutes,orderedProviders,fillProviders,providerAction,cliControls} from '/agent-routing.js'
const $=id=>document.getElementById(id)
const count=(n,label)=>n+' '+label+(n===1?'':'s')
const connector=t=>t.id.startsWith('mcp.')
const reason=p=>p.detail||p.reason||(p.available?'':'Check setup on the coordinator and scan again.')
function node(tag,text){
  const el=document.createElement(tag)
  if(text) el.textContent=text
  return el
}
const description=t=>String(t.description||'').replace(/^\{[^}]*\}\s*/,'').replace(/\s*\{[^}]*\}$/,'')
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
  const picker=$('agent-provider')
  const check=$('agent-check'),connection=$('agent-connection'),output=$('agent-check-result')
  const save=$('agent-save'),reload=$('agent-reload'),scan=$('agent-scan'),feedback=$('agent-feedback')
  const catalog=$('agent-catalog'),approved=$('agent-mcp-count')
  const fields=selector=>[...catalog.querySelectorAll(selector)]
  const provider=()=>descriptor?.providers.find(p=>p.id===picker.value)
  let owner,hostName,descriptor,cli,busy=false,stale=false,generation=0,activeRead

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
  function canCheck(){
    return !stale && descriptor?.canCheck===true && descriptor.enabled &&
      descriptor.provider===picker.value && provider()?.available && !cli.changed()
  }
  function checkStatus(text='',problem=false,metrics=''){
    output.textContent=text
    output.classList.toggle('problem',problem)
    if(metrics) output.append(node('small',metrics))
  }
  function explainCheck(p){
    const ready=canCheck()
    connection.hidden=stale || descriptor.canCheck!==true || !p?.available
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
    activeRead?.abort()
    activeRead=null
    check.removeAttribute('aria-busy')
    connection.hidden=check.hidden=true
    checkStatus()
    if(dialog.open) dialog.close()
    descriptor=null
    cli?.dispose()
    cli=null
    approved.textContent=''
    approved.hidden=true
    renderCoordinator()
    busy=stale=false
    form.reset()
    form.removeAttribute('aria-busy')
    picker.replaceChildren()
    $('agent-routing')?.remove()
    $('agent-routes')?.remove()
    catalog.replaceChildren()
    $('agent-found').replaceChildren()
    for(const id of ['provider-info','provider-note','scanned','check-hint','plan-heading','route-info']) $('agent-'+id).textContent=''
    save.hidden=reload.hidden=options.hidden=true
    $('agent-discovery').open=false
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
    activeRead?.abort()
    connection.hidden=check.hidden=true
    checkStatus()
    reload.hidden=false
    options.disabled=save.disabled=true
    message('Settings changed. Reload before saving.',true)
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
    const summary=a.enabled?[a.name,a.external?'External':''].filter(Boolean).join(' · '):
      'Discover the AI on your coordinator and choose where to use it.'
    if($('agent-summary').textContent!==summary) $('agent-summary').textContent=summary
    if(dialog.open && (!busy || activeRead) && !stale && descriptor && a.revision!=null && a.revision!==descriptor.revision) changed()
  }
  function values(){
    const extras=new Set(fields('input:checked').map(el=>el.value))
    const tools=descriptor.catalog.filter(t=>t.available && (!connector(t)||extras.has(t.id))).map(t=>t.id)
    return {enabled:!!picker.value,provider:picker.value,autoSteps:true,
      ...(descriptor.modelLed===true?{}:{maxSteps:8}),
      ...(picker.value?{startInAgent:true,...cli.fields()}:{}),tools}
  }
  function counts(){
    const extras=catalog.querySelector('.agent-extras summary small')
    if(extras) extras.textContent=fields('input:checked').length+' selected'
  }
  function explain(){
    cli.render()
    const p=provider()
    explainCheck(p)
    $('agent-plan-heading').textContent=p?.available?'Primary provider · '+p.name:picker.value?'Provider unavailable':'Use fallback model'
    const host=descriptor.routing?.host||hostName||'Your coordinator'
    $('agent-route-info').textContent='Runs on '+host+' for this account.'
    const info=$('agent-provider-info')
    info.classList.toggle('problem',!!picker.value && !p?.available)
    info.textContent=p?[p.available?'Available':'Unavailable',reason(p)].filter(Boolean).join(' · '):picker.value?
      'The saved provider is unavailable. Scan again or select a provider.':
      descriptor.providers.some(item=>item.available)?'Choose a provider for chat, goals and schedules.':'Start a provider and scan again.'
    for(const button of $('agent-found').querySelectorAll('button')){
      button.disabled=button.value===picker.value
      button.textContent=button.disabled?'Selected':'Choose'
      button.setAttribute('aria-label',button.textContent+' '+descriptor.providers.find(p=>p.id===button.value).name)
    }
    providerAction(picker,descriptor,cli,fields('input:checked').map(el=>el.value),save,$('agent-provider-note'))
    if(busy || stale) save.disabled=true
    counts()
  }
  function tools(selected,expanded){
    const extras=descriptor.catalog.filter(connector)
    // Report saved approvals even while a scan preserves unsaved selections.
    const approvals=new Set(descriptor.tools.filter(id=>typeof id==='string' && id.startsWith('mcp.')))
    approved.textContent=count(approvals.size,'MCP tool')+' approved'
    approved.hidden=!extras.length && !approvals.size
    catalog.replaceChildren()
    function info(tool){
      const name=node('span',tool.name)
      const detail=description(tool)
      if(detail) name.append(node('small',detail))
      if(tool.detail || !tool.available) name.append(node('small',reason(tool)))
      return name
    }
    if(extras.length){
      const group=node('details'),summary=node('summary')
      group.dataset.group='Connectors'
      group.open=!!expanded?.has('Connectors')
      summary.append(node('span','Optional MCP tools'),node('small'))
      group.append(summary)
      catalog.append(group)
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
    checkStatus()
    const initial=draft||data
    fillProviders(picker,data,draft)
    cli?.dispose()
    cli=cliControls(picker,data,draft)
    const open=$('agent-routing')?.open,routesOpen=$('agent-routes')?.open
    $('agent-routing')?.remove()
    $('agent-routes')?.remove()
    const anchor=$('agent-discovery')
    agentRouting(anchor,data,request,open,chatSaved)
    agentRoutes(anchor,data,request,routesOpen)
    discovery(data)
    tools(initial.tools,expanded)
    options.hidden=save.hidden=stale=false
    reload.hidden=true
    explain()
    return true
  }
  function issue(text,field){
    message(text,true)
    field?.focus()
  }
  async function request(data,reloadSettings=false){
    if(!owner || !dialog.open || busy || (stale && !reloadSettings)) return
    const version=generation
    const live=()=>version===generation && !!owner && dialog.open
    const scanning=data.op==='scan',saving=data.op==='set',testing=data.op==='check',chat=data.op==='setChat'
    const routes=data.op==='routes'
    // Open and explicit reload start with the coordinator's saved values.
    // A manual rescan refreshes availability without replacing a draft.
    const loading=scanning && (!descriptor || reloadSettings)
    const chatScan=scanning && !loading && document.activeElement===$('agent-chat-scan')
    if(!descriptor && !loading) return
    if(testing && !canCheck()) return
    const draft=!loading && (scanning||chat||routes)?values():null
    if(chat && data.workerOptions && data.provider===draft.provider) delete draft.workerOptions
    const expanded=draft?new Set(fields('details[open]').map(el=>el.dataset.group)):null
    busy=true
    if(testing || scanning) activeRead=new AbortController()
    const signal=activeRead?.signal
    if(testing){
      check.setAttribute('aria-busy','true')
      checkStatus('Checking connection…')
    }else form.setAttribute('aria-busy','true')
    options.disabled=save.disabled=reload.disabled=true
    message(testing?'':scanning?'Scanning the coordinator…':chat?'Saving fallback…':routes?'Saving routes…':saving?'Saving…':'Loading settings…')
    let result,error,started=false
    try{
      await run(async()=>{
        if(!live() || signal?.aborted) return
        started=true
        try{
          const reply=await task('agent',data,undefined,signal)
          if(!live() || signal?.aborted) return
          await session(false,signal)
          if(live()) result=reply
        }catch(e){error=e}
      },saving||chat||routes)
      if(!live() || signal?.aborted) return
      if(error?.status===403){
        reset()
        status('Agent settings are unavailable for this account.',true)
        return
      }
      if((error?.status===409 && !scanning) || (testing && result && (result.provider!==data.provider || result.revision!==data.revision))){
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
        reload.hidden=false
        message((routes?'Routing changes':'Fallback')+' not confirmed. Reload to check before trying again.',true)
        return
      }
      if(!populate(result,draft,expanded,chat,routes)){
        if(scanning && (loading || !stale)){
          reload.hidden=!loading
          const retry=!started?'The workspace is busy or offline.':
            [409,429].includes(error?.status)?'The coordinator is busy.':'Couldn’t scan the coordinator.'
          message(retry+(loading?' Reload settings to try again.':' Your choices are unchanged. Scan again to retry.'),true)
        }else if(!stale){
          reload.hidden=false
          if(saving || chat || routes) stale=true
          message(stale?'Save wasn’t confirmed. Reload to check before trying again.':'Couldn’t load settings. Check the coordinator and try again.',true)
        }
        return
      }
      if(saving){
        saved(result)
        close()
        status(data.enabled?'Provider saved.':'Using the fallback model.')
        return
      }
      if(chat || routes){
        saved(result)
        message(routes?'Routing saved.':'Fallback saved.')
        return
      }
      $('agent-discovery').open=scanning && !loading && !chatScan
      message(scanning && !loading?'Scan complete.':'')
    }finally{
      if(live()){
        busy=false
        activeRead=null
        check.removeAttribute('aria-busy')
        form.removeAttribute('aria-busy')
        options.disabled=stale || !descriptor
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
        else if(scanning && !loading) (chatScan && $('agent-chat-scan') || scan).focus({preventScroll:true})
        else $('agent-config-title').focus({preventScroll:true})
      }
    }
  }
  form.oninput=event=>{
    if(!descriptor || busy || stale) return
    message('')
    explain()
  }
  form.onsubmit=event=>{
    event.preventDefault()
    if(!owner || busy || stale || !descriptor || save.disabled) return
    const data=values(),p=provider()
    if(data.enabled){
      if(!p?.available) return issue('Choose an available model or assistant.',picker)
      if(!cli.valid()) return cli.focus()
    }
    void request({op:'set',revision:descriptor.revision,...data,consent:data.enabled,
      ...(data.enabled && p.kind==='worker'?{workerConsent:true}:{})})
  }
  $('agent-setup').onclick=()=>{
    if(!owner || dialog.open) return
    dialog.showModal()
    $('agent-config-title').focus()
    void request({op:'scan'})
  }
  scan.onclick=()=>request({op:'scan'})
  check.onclick=()=>{
    if(canCheck()) void request({op:'check',provider:descriptor.provider,revision:descriptor.revision,consent:true})
  }
  reload.onclick=()=>request({op:'scan'},true)
  $('agent-dismiss').onclick=close
  dialog.addEventListener('close',()=>{if(!dialog.open && (busy || descriptor || !reload.hidden)) close()})
  return {render,reset}
}
