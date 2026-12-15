// Only use provider and tool IDs supplied by this coordinator. Connection
// management stays on the computer that stores the credentials.
const $=id=>document.getElementById(id)
const count=(n,label)=>n+' '+label+(n===1?'':'s')
export const stepLabel=a=>a.autoSteps?'Auto steps':'Up to '+count(a.maxSteps||8,'step')
const validLimit=n=>Number.isInteger(n) && n>=2 && n<=20
const permission={
  'files.list':'See filenames, sizes and checksums in this chat.',
  'files.write':'Create or replace text, Markdown, CSV and JSON files up to 64 KiB each.',
  'files.edit':'Replace a matching passage in a chat file.',
  'files.read':'Read a file in this chat one section at a time.',
  'files.search':'Find matching lines across this chat’s files.',
  'files.verify':'Compare a chat file with its recorded checksum.',
  'math.calculate':'Calculate with decimals, parentheses, powers and remainders.',
  'data.query':'Filter, sort and summarize CSV or JSON. Save results as a new table.',
  'machines.act':'Request a supported machine action. Review new proposals before they run.'
}
function node(tag,text){
  const el=document.createElement(tag)
  if(text) el.textContent=text
  return el
}
const description=t=>permission[t.id]||String(t.description||'').replace(/^\{[^}]*\}\s*/,'').replace(/\s*\{[^}]*\}$/,'')
const optionLabel=p=>[p.name,p.kind==='worker'?'Native agent · External':p.external?'External':'',p.available?'':'Unavailable'].filter(Boolean).join(' · ')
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
  const enabled=$('agent-enabled'),picker=$('agent-provider'),limit=$('agent-limit'),auto=$('agent-auto')
  const start=$('agent-start')
  const check=$('agent-check'),connection=$('agent-connection'),output=$('agent-check-result')
  const save=$('agent-save'),reload=$('agent-reload'),scan=$('agent-scan'),feedback=$('agent-feedback')
  const catalog=$('agent-catalog'),consent=$('agent-consent'),workerConsent=$('agent-worker-consent')
  const fields=selector=>[...catalog.querySelectorAll(selector)]
  const provider=()=>descriptor?.providers.find(p=>p.id===picker.value)
  let owner,descriptor,busy=false,stale=false,generation=0,checking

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
    busy=stale=false
    form.reset()
    form.removeAttribute('aria-busy')
    picker.replaceChildren()
    catalog.replaceChildren()
    $('agent-found').replaceChildren()
    for(const id of ['provider-info','scanned','count','worker-label','consent-label','start-info','check-hint']) $('agent-'+id).textContent=''
    save.hidden=reload.hidden=options.hidden=true
    $('agent-discovery').open=false
    message('')
  }
  function reset(){
    owner=null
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
    if(state.account?.id!=='owner' || !state.self || a?.canConfigure!==true){
      if(owner) reset()
      return
    }
    if(owner && owner!==state.self) reset()
    owner=state.self
    $('agent-management').hidden=false
    const coordinator=state.pool?.machines?.find(m=>m.coordinator)
    const host=state.devices.find(d=>d.id===coordinator?.id)
    const hostLabel=host?'Coordinator · '+host.name:'Owner account'
    if($('agent-coordinator').textContent!==hostLabel) $('agent-coordinator').textContent=hostLabel
    const summary=a.enabled?[a.name,a.external?'External':'',count(a.tools?.length||0,'tool'),stepLabel(a),
      a.startInAgent?'Agent for new chats':''].filter(Boolean).join(' · '):
      'Agent is off. Choose a model and the tools it can use for the owner account.'
    if($('agent-summary').textContent!==summary) $('agent-summary').textContent=summary
    if(dialog.open && (!busy || checking) && !stale && descriptor && a.revision!=null && a.revision!==descriptor.revision) changed()
  }
  function values(){
    return {enabled:enabled.checked,provider:picker.value,autoSteps:auto.checked,maxSteps:limit.valueAsNumber,
      ...(typeof descriptor?.startInAgent==='boolean' && enabled.checked?{startInAgent:start.checked}:{}),
      tools:fields('input:checked:not(:disabled)').map(el=>el.value)}
  }
  function counts(){
    $('agent-count').textContent=values().tools.length+' selected'
    for(const part of fields('details')){
      const all=part.querySelectorAll('input'),checked=part.querySelectorAll('input:checked:not(:disabled)')
      part.querySelector('summary small').textContent=checked.length+' / '+all.length
    }
  }
  function explain(){
    const p=provider(),worker=p?.kind==='worker'
    explainCheck(p)
    $('agent-start-option').hidden=!enabled.checked || typeof descriptor.startInAgent!=='boolean'
    $('agent-start-info').textContent='Existing chats and drafts keep their mode. You can switch to Chat before sending.'+
      (start.checked && p?.external?' New Agent messages go to '+p.name+'. Provider charges may apply.':'')
    const info=$('agent-provider-info')
    info.classList.toggle('problem',!p?.available)
    info.textContent=p?[p.available?'Available':'Unavailable',p.detail].filter(Boolean).join(' · '):
      'Choose a provider. If one is missing, start it on the coordinator and scan again.'
    for(const button of $('agent-found').querySelectorAll('button')){
      button.disabled=button.value===picker.value
      button.textContent=button.disabled?'Selected':'Choose'
      button.setAttribute('aria-label',button.textContent+' '+descriptor.providers.find(p=>p.id===button.value).name)
    }
    limit.hidden=limit.disabled=auto.checked
    $('agent-step-info').textContent=auto.checked?
      'Auto keeps working while it makes progress, with no fixed time limit. Provider charges can continue while chat is closed. You can pause or stop the task.':
      'Choose a limit from 2 to 20 steps per task. Agent can finish sooner.'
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
    const groups=new Map()
    for(const tool of descriptor.catalog){
      const label=tool.group||'Other'
      if(!groups.has(label)) groups.set(label,[])
      groups.get(label).push(tool)
    }
    catalog.replaceChildren()
    for(const [label,items] of groups){
      const group=node('details'),summary=node('summary',label)
      group.dataset.group=label
      group.open=expanded?expanded.has(label):!catalog.childElementCount
      summary.append(node('small'))
      group.append(summary)
      for(const tool of items){
        const field=node('input'),name=node('span',tool.name)
        field.type='checkbox'
        field.value=tool.id
        field.disabled=!tool.available
        field.checked=tool.available && selected.includes(tool.id)
        name.append(node('small',description(tool)))
        if(tool.detail || !tool.available) name.append(node('small',tool.detail||'Unavailable'))
        const row=node('label')
        row.className='agent-check'
        row.append(field,name)
        group.append(row)
      }
      catalog.append(group)
    }
    if(!groups.size) catalog.append(node('p','No tools are available. Scan the coordinator to check again.'))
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
        title.append(node('small',[state,entry.detail].filter(Boolean).join(' · ')))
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
    for(const [kind,name] of [['model','Local models'],['worker','Native agents · External'],['cli','Command-line tools']])
      group(name,data.providers.filter(p=>p.kind===kind),true)
    group('Desktop apps',apps.filter(app=>app.detected))
    group('Model servers',servers)
    if(!found.childElementCount) found.append(node('p','No additional providers detected.'))
  }
  function populate(data,draft,expanded){
    if(!Array.isArray(data?.providers) || !Array.isArray(data.catalog) || !Array.isArray(data.tools) ||
        (!Number.isSafeInteger(data.revision) && !(typeof data.revision==='string' && data.revision))) return false
    if(draft && descriptor.revision!==data.revision){changed();return false}
    descriptor=data
    checkStatus()
    const initial=draft||data
    enabled.checked=initial.enabled
    start.checked=initial.startInAgent===true
    picker.replaceChildren(new Option('Choose a provider',''))
    for(const p of data.providers){
      const option=new Option(optionLabel(p),p.id)
      option.disabled=!p.available
      picker.append(option)
    }
    const selected=data.providers.find(p=>p.id===initial.provider)
    // Discovery must never silently select a newly installed worker.
    picker.value=selected && (draft || initial.enabled || selected.kind!=='worker')?selected.id:''
    auto.checked=initial.autoSteps===true
    limit.value=validLimit(initial.maxSteps)?initial.maxSteps:8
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
    if(!owner || !dialog.open || busy) return
    const version=generation
    const live=()=>version===generation && !!owner && dialog.open
    const scanning=data.op==='scan',saving=data.op==='set',testing=data.op==='check'
    if(testing && !canCheck()) return
    const draft=scanning?values():null
    const expanded=scanning?new Set(fields('details[open]').map(el=>el.dataset.group)):null
    busy=true
    if(testing){
      checking=new AbortController()
      check.setAttribute('aria-busy','true')
      checkStatus('Checking connection…')
    }else form.setAttribute('aria-busy','true')
    options.disabled=save.disabled=reload.disabled=true
    message(testing?'':scanning?'Scanning the coordinator…':saving?'Saving…':'Loading settings…')
    let result,error
    try{
      await run(async()=>{
        if(!live()) return
        try{
          const reply=await task('agent',data,undefined,checking?.signal)
          await session()
          if(live()) result=reply
        }catch(e){error=e}
      },saving)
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
      if(!populate(result,draft,expanded)){
        if(!stale){
          reload.hidden=false
          if(saving) stale=true
          message(saving?'Save wasn’t confirmed. Reload to check before trying again.':'Couldn’t load settings. Check the coordinator and try again.',true)
        }
        return
      }
      if(saving){
        saved(result)
        close()
        status(!result.enabled?'Agent disabled.':result.startInAgent?'New chats will start in Agent mode.':
          'Agent settings saved. Choose Agent in a chat to use it.')
        return
      }
      $('agent-discovery').open=scanning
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
        if(!reload.hidden) reload.focus()
        else if(testing){
          if(document.activeElement===document.body) check.focus({preventScroll:true})
        }
        else if(scanning) scan.focus({preventScroll:true})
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
      if(!data.autoSteps && !validLimit(data.maxSteps)) return issue('Enter a whole number from 2 to 20.',limit)
      if(!data.tools.length || data.tools.length>32) return issue('Choose 1 to 32 available tools.',catalog.querySelector('summary')||scan)
      if(p.kind==='worker' && !workerConsent.checked) return issue('Confirm native tool access for this agent.',workerConsent)
      if(!consent.checked) return issue('Confirm provider access and possible charges.',consent)
    }
    if(!validLimit(data.maxSteps)) data.maxSteps=8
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
