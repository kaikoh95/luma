// Providers and optional connectors are managed in the owner settings dialog.
import {fileList,previewTable,verifyFile,prepareImport,importRequest,verifyImport,syncChecks,chatFileAccess} from '/agent-files.js'
import {executionList,turnLabel} from '/usage-report.js'
import {phoneTurn} from '/agent-routing.js'
const exact=new Intl.NumberFormat()
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1})
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6})
const preciseUSD=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:12})
const count=(n,label)=>exact.format(n)+' '+label+(n===1?'':'s')
const priced=u=>Math.max(0,(u.external||0)-(u.unpriced||0)-(u.reportedCosts||0))
function apiCost(usage,short=false){
  const {cost,unpriced,external}=usage
  if(!Number.isFinite(cost) || (unpriced && unpriced>=external)) return short?'Cost unknown':'Unknown'
  const prefix=priced(usage)?'~':''
  if(!short) return prefix+(cost>0 && cost<1e-12?'$'+cost.toExponential():preciseUSD.format(cost))
  const amount=cost>0 && cost<0.000001?'<$0.000001':prefix+(cost>=1000?'$'+compact.format(cost):dollars.format(cost))
  return amount+(unpriced?' + unknown':'')
}
function duration(ms){
  if(ms<1000) return exact.format(ms)+' ms'
  if(ms<60000) return (ms/1000).toFixed(1)+' s'
  if(ms>=3600000) return Math.floor(ms/3600000)+' hr '+Math.floor(ms%3600000/60000)+' min'
  return Math.floor(ms/60000)+' min '+Math.floor(ms%60000/1000)+' s'
}

export const actionNames={open_url:'Open link',browse:'Browse',launch:'Open app',maps:'Maps',timer:'Timer',note:'Note',
  volume:'Volume',window:'Window',clipboard:'Copy text',ask_ai:'Ask device AI',reminder:'Reminder',shortcut:'Shortcut'}

// Use the full, literal proposal. A shortened summary is never the approval payload.
export function actionDetails(job,device){
  const facts=document.createElement('dl')
  facts.className='outbound-facts'
  const operation={timer:'Timer (seconds)',volume:'Volume (%)'}[job.action]||actionNames[job.action]||job.action
  for(const [label,value] of [['Destination',device?.name||'Unavailable'],['Operation',operation||'Action'],
    ['Proposed value',job.value]]){
    const pair=document.createElement('div'),term=document.createElement('dt'),description=document.createElement('dd')
    term.textContent=label
    const content=document.createElement(label==='Proposed value'?'pre':'bdi')
    content.textContent=value
    if(content.localName==='pre'){
      content.tabIndex=0
      content.dir='auto'
      content.setAttribute('aria-label',label)
    }
    description.append(content)
    pair.append(term,description)
    facts.append(pair)
  }
  return facts
}

export function workspaceAgent({task,run,session,current,connected,focus,status,screenCommand,showProvider,reviewAction,approvalScope=()=>'',outputs,fileQuestion}){
  const $=id=>document.getElementById(id)
  const make=(tag,text)=>{
    const element=document.createElement(tag)
    if(text) element.textContent=text
    return element
  }
  const panel=$('agent-log'),preview=$('agent-preview')
  let chat,state,active,rendered='',usageKey='',latestFile
  function reset(){
    clearOutputs()
    chat=state=active=latestFile=null
    rendered=usageKey=''
    panel.hidden=$('agent-description').hidden=true
    $('agent-description').textContent=''
    panel.replaceChildren()
    known.clear()
    chatFileAccess(opener,false)
    floatingFiles.remove()
    opener=pageFiles
    closeFiles()
  }
  function controls(){
    if(state) showProvider(state,screenCommand())
  }
  const pageFiles=$('chat-files'),floatingFiles=make('button','Chat files')
  floatingFiles.type='button'
  floatingFiles.className='minor'
  floatingFiles.setAttribute('aria-haspopup','dialog')
  let opener=pageFiles
  const browser=$('chat-file-dialog'),list=$('chat-file-list')
  const search=$('chat-file-search'),sort=$('chat-file-sort'),refresh=$('chat-file-refresh'),note=$('chat-file-status')
  const add=$('chat-file-add'),review=$('chat-file-review'),confirm=$('chat-file-confirm'),cancel=$('chat-file-cancel')
  const known=new Set()
  let files,reading,fileScope,adding,picking
  function message(value,warn=false){
    note.textContent=value
    note.classList.toggle('warn',warn)
  }
  const ask=$('agent-ask-file'),hint=$('agent-file-hint')
  let releaseTable,checking
  function syncQuestion(){
    ask.hidden=hint.hidden=!fileQuestion || !latestFile || state?.agent?.enabled!==true
    const reason=ask.hidden?'':fileQuestion.problem()
    const message=ask.hidden?'':reason || (checking?'Checking the file and chat…':latestFile.error ||
      'Prepare a question about the whole file. Review it before sending.')
    if(message!==hint.textContent) hint.textContent=message
    ask.setAttribute('aria-disabled',String(!!reason || !!checking))
    if(checking) ask.setAttribute('aria-busy','true')
    else ask.removeAttribute('aria-busy')
  }
  function clearPreview(){
    checking?.abort()
    checking=null
    releaseTable?.()
    releaseTable=null
    latestFile=null
    syncQuestion()
    $('agent-text').textContent=$('agent-filename').textContent=$('agent-copied').textContent=''
  }
  function closeFiles(){
    if(!reading && !adding && !picking && !files && !latestFile && !browser.open && !preview.open && !note.textContent) return
    reading?.abort()
    reading=null
    fileScope=picking=null
    clearImport()
    // A delayed chooser result must never follow a reopened dialog.
    const input=$('chat-file-input')
    input.value=''
    input.replaceWith(input.cloneNode())
    if(preview.open) preview.close()
    clearPreview()
    if(browser.open) browser.close()
    files=null
    list.replaceChildren()
    list.removeAttribute('aria-busy')
    search.value=''
    sort.value='name'
    refresh.removeAttribute('aria-disabled')
    sort.disabled=search.disabled=false
    message('')
  }
  function fileButton(file,inBrowser=false){
    const b=make('button'),label=make('strong',file.name)
    b.type='button'
    b.setAttribute('aria-haspopup','dialog')
    if(inBrowser){
      const type=make('span',file.name.split('.').at(-1).toUpperCase())
      type.className='file-kind'
      type.setAttribute('aria-hidden','true')
      const text=make('span')
      text.append(label,make('small',count(file.size,'byte')+' · Open'))
      b.append(type,text)
    }else{
      b.className='agent-file'
      b.append(label,make('small',count(file.size,'byte')+' · Open'))
    }
    b.onclick=()=>{
      if(!b.isConnected || browser.open!==inBrowser || preview.open) return
      void load(file)
    }
    return b
  }
  // Receipts belong to this live chat view only. Reuse the controls while
  // unrelated readings change, and abort any pending read on a scope change.
  let result
  function clearOutputs(){
    if(!result) return
    const {host}=result
    result=null
    outputs.render(host,{})
    host.remove()
  }
  function outputAllowed(){
    return outputs && !opener.hidden && active?.agent && !panel.hidden &&
      (!active.accountId || active.accountId===state.account.id) && outputs.visible(active)
  }
  function syncOutputs(){
    if(!outputAllowed()) return clearOutputs()
    const {turnId,agent}=active,id=chat
    let manifest=[]
    try{manifest=fileList(agent.files||[])}catch{ /* Withhold an invalid manifest. */ }
    const machine=target=>state.devices.find(d=>d.id===target)?.name
    const receipt=step=>step.kind==='action' && state.jobs.find(j=>j.id===step.jobId &&
      j.from===state.self && j.target===step.target && j.status==='done' &&
      (!j.fromAccountId || j.fromAccountId===state.account.id))
    const steps=agent.steps.slice(-32).filter(s=>s.state==='done' && s.kind &&
      (s.kind!=='action' || !state.jobs.some(j=>j.id===s.jobId) || receipt(s)))
    const key=JSON.stringify([id,turnId,manifest,steps.map(s=>[s,machine(s.target),!!receipt(s)])])
    if(result?.key!==key){
      clearOutputs()
      if(steps.length){
        const host=make('div'),shown=new Set()
        panel.querySelector('details').before(host)
        result={key,host,shown}
        const valid=()=>result?.host===host && host.isConnected && chat===id && active?.turnId===turnId && outputAllowed()
        const read=async(file,signal)=>{
          const check=()=>{if(signal.aborted || !valid()) throw Error()}
          check()
          await session(false,signal)
          check()
          const response=await task('agent',{op:'read',chatId:id,name:file.name},undefined,signal)
          check()
          await session(false,signal)
          check()
          return verifyFile(file,response)
        }
        const fileActions=file=>{
          shown.add(file.name)
          const open=make('button','Open file')
          open.type='button'
          open.className='agent-file'
          open.setAttribute('aria-haspopup','dialog')
          open.setAttribute('aria-label','Open file '+file.name)
          open.onclick=()=>{if(valid() && !browser.open) void load(file)}
          return open
        }
        const actions=step=>{
          if(!receipt(step) || ![...$('jobs').children].some(el=>el.dataset.job===step.jobId)) return
          const show=make('button','View in History')
          show.type='button'
          show.className='minor'
          show.onclick=()=>{
            const job=valid() && receipt(step)
            if(job) outputs.activity(job)
          }
          return show
        }
        outputs.render(host,{agent:{steps,files:manifest},valid,machine,read,fileActions,actions})
      }
    }
    // Files from earlier turns remain available, without relabelling them
    // as newly created or duplicating this turn's full preview controls.
    const rest=panel.querySelector('.agent-files')
    if(rest){
      for(const button of rest.children) button.hidden=!!result?.shown.has(button.querySelector('strong').textContent)
      rest.hidden=![...rest.children].some(el=>!el.hidden)
    }
  }
  function displayFiles(){
    if(!files) return
    const shown=fileList(files,search.value)
    if(sort.value==='largest') shown.sort((a,b)=>b.size-a.size)
    if(sort.value==='smallest') shown.sort((a,b)=>a.size-b.size)
    list.replaceChildren(...shown.map(makeRow))
    const total=shown.reduce((sum,file)=>sum+file.size,0)
    message(!files.length?'No files saved in this chat yet.':!shown.length?'No files match your search.':
      (shown.length===files.length?'':shown.length+' of ')+count(files.length,'file')+' · '+count(total,'byte'))
  }
  function makeRow(file){
    const row=make('li')
    row.append(fileButton(file,true))
    return row
  }
  // Metadata is fetched on Open, Refresh or a verified import. Changing scope
  // cancels the read without blocking chat, Stop or a different workspace.
  async function load(file,added){
    if(reading || adding || opener.hidden || preview.open) return
    if(!connected()) return status('Reconnect before opening chat files.',true)
    const id=chat,turn=active.turnId,self=state.self,check=current(),fromList=browser.open,prior=note.textContent
    const operation=reading=new AbortController(),{signal}=operation
    const valid=()=>{
      try{check()}catch{return false}
      return id===chat && turn===active?.turnId && self===state?.self && connected() && !opener.hidden
    }
    const live=()=>reading===operation && valid() && browser.open===fromList
    if(!file){files=fileScope=null;list.replaceChildren()}
    syncImport()
    if(fromList){
      list.setAttribute('aria-busy','true')
      refresh.setAttribute('aria-disabled','true')
      search.disabled=sort.disabled=!!file
      message(file?'Checking file…':'Loading files…')
    }
    let verifying=false
    try{
      await session(false,signal)
      if(!live()) return
      const result=await task('agent',file?{op:'read',chatId:id,name:file.name}:{op:'files',chatId:id},undefined,signal)
      if(!live()) return
      await session(false,signal)
      if(!live()) return
      verifying=true
      if(!file){
        files=fileList(result?.files)
        fileScope=valid
        displayFiles()
        if(added){
          if(files.some(f=>f.name===added.name && f.size===added.size && f.sha256===added.sha256))
            message('Added '+added.name+' to Chat files.')
          else message('The copy was confirmed, but the list has changed. Refresh Chat files.',true)
        }
        return
      }
      const text=await verifyFile(file,result)
      if(!live()) return
      clearPreview()
      latestFile={name:file.name,size:file.size,sha256:file.sha256,text,valid}
      $('agent-filename').textContent=file.name
      $('agent-text').textContent=text
      $('agent-text').scrollTop=0
      $('agent-copied').textContent=''
      if(fromList) message(prior)
      syncQuestion()
      preview.showModal()
      releaseTable=previewTable($('agent-text'),file.name)
    }catch(error){
      if(!live()) return
      if(error.status===403){
        closeFiles()
        status('Chat files are no longer available for this account.',true)
        return
      }
      const reason=verifying?error.message:file?'Could not open this file. Refresh Chat files and try again.':
        error.status===404?'There are no files available for this chat.':'Could not load chat files. Refresh to try again.'
      if(!fromList) return status(reason,true)
      files=null
      list.replaceChildren()
      message(added?'Copy confirmed. Refresh to see the latest files.':reason,true)
      refresh.focus()
    }finally{
      if(reading===operation){
        if(!live()) closeFiles()
        else{
          reading=null
          syncImport()
          list.removeAttribute('aria-busy')
          refresh.removeAttribute('aria-disabled')
          sort.disabled=search.disabled=false
        }
      }
    }
  }
  function eligible(){
    return !opener.hidden && state?.agent?.enabled===true && state.agent.canImport===true && !!state.agent.revision &&
      active?.state==='complete' && !!(active.agent || active.hadAgent===true)
  }
  function syncImport(){
    const hide=!eligible(),busy=!!reading || !!adding || !files || !!picking?.suspended
    if(add.hidden!==(hide || !review.hidden)) add.hidden=hide || !review.hidden
    if(add.disabled!==busy) add.disabled=busy
    if($('chat-file-limits').hidden!==hide) $('chat-file-limits').hidden=hide
  }
  function clearImport(){
    adding?.controller.abort()
    adding=null
    review.hidden=true
    $('chat-file-name').textContent=$('chat-file-size').textContent=''
    confirm.removeAttribute('aria-disabled')
    cancel.hidden=false
    syncImport()
  }
  function currentImport(op){
    if(op!==adding) return false
    if(matches(op)) return true
    closeFiles()
    return false
  }
  function matches(op){
    return browser.open && !document.hidden && eligible() && fileScope?.() &&
      op.revision===state.agent.revision && op.provider===state.agent.provider
  }
  function endReview(){
    clearImport()
    displayFiles()
    add.focus()
  }
  add.onclick=()=>{
    if(!browser.open || add.hidden || add.disabled) return
    if(!fileScope?.() || !eligible() || document.hidden) return closeFiles()
    picking={valid:fileScope,revision:state.agent.revision,provider:state.agent.provider}
    $('chat-file-input').click()
  }
  // Mobile file pickers can hide the page. Keep only the native chooser
  // and scope check. Reopen no files, prepare no bytes and send no writes
  // until wake has checked pool membership and the latest turn.
  function holdPicker(){
    if(!picking || !browser.open || adding || reading || preview.open) return false
    if(picking.suspended) return true
    if(!document.hidden) return false
    picking.suspended=true
    files=fileScope=null
    list.replaceChildren()
    search.value=''
    sort.disabled=search.disabled=true
    refresh.setAttribute('aria-disabled','true')
    syncImport()
    message('Checking access…')
    return true
  }
  async function resumePicker(){
    const choice=picking
    if(!choice?.suspended || choice.checking || document.hidden || !connected()) return
    if(!choice.valid() || !eligible() || choice.revision!==state.agent.revision || choice.provider!==state.agent.provider)
      return closeFiles()
    choice.checking=true
    await load()
    if(choice!==picking) return
    picking=null
    syncImport()
    if(!matches(choice) || !choice.valid()) return closeFiles()
    await chooseFile($('chat-file-input'))
  }
  browser.addEventListener('change',event=>{
    if(event.target.id!=='chat-file-input' || picking?.suspended) return
    if(document.hidden) return holdPicker() || closeFiles()
    void chooseFile(event.target)
  })
  async function chooseFile(input){
    const choice=picking
    picking=null
    const file=input.files[0]
    input.value=''
    if(!file || add.disabled || add.hidden || !browser.open) return
    if(choice && (!matches(choice) || !choice.valid())) return closeFiles()
    const op=adding={controller:new AbortController(),revision:state.agent.revision,provider:state.agent.provider,
      chatId:chat,turnId:active.turnId}
    if(!currentImport(op)) return
    syncImport()
    message('Checking file on this device…')
    let checked=false
    try{
      await session(false,op.controller.signal)
      if(!currentImport(op)) return
      checked=true
      const prepared=await prepareImport(file)
      if(!currentImport(op)) return
      if(files.some(f=>f.name.toLowerCase()===prepared.name.toLowerCase()))
        throw Error('A file with this name already exists. Choose another name.')
      op.prepared=prepared
      $('chat-file-name').textContent=prepared.name
      $('chat-file-size').textContent=count(prepared.size,'byte')
      message('')
      review.hidden=false
      syncImport()
      $('chat-file-question').focus()
    }catch(error){
      if(!currentImport(op)) return
      endReview()
      message(checked?error.message:'Could not verify access. Refresh Chat files.',true)
    }
  }
  cancel.onclick=()=>{if(adding && !adding.sent) endReview()}
  browser.addEventListener('cancel',event=>{
    if(event.target.id==='chat-file-input' && !picking?.suspended) picking=null
    if(event.target===browser && adding && !adding.sent){
      event.preventDefault()
      endReview()
    }
  })
  confirm.onclick=async()=>{
    const op=adding
    if(!op?.prepared || op.busy || review.hidden || !currentImport(op)) return
    op.busy=true
    confirm.setAttribute('aria-disabled','true')
    message('Checking access…')
    const {signal}=op.controller
    try{
      await session(false,signal)
      if(!currentImport(op)) return
      const request=importRequest(op.prepared,op.chatId,op.turnId,op.revision)
      op.sent=true
      cancel.hidden=true
      message('Adding file…')
      const result=await task('agent',request,undefined,signal)
      if(!currentImport(op)) return
      await session(false,signal)
      if(!currentImport(op)) return
      const receipt=verifyImport(op.prepared,result)
      clearImport()
      search.value=''
      refresh.focus()
      await load(null,receipt)
    }catch(error){
      if(!currentImport(op)) return
      if(error?.status===403 || error?.status===401){
        closeFiles()
        return status('Chat files are no longer available for this account.',true)
      }
      // Reconcile a lost reply through a fresh list. Never replay the copy.
      files=fileScope=null
      clearImport()
      list.replaceChildren()
      message(!op.sent?'Could not verify access. Refresh Chat files.':
        error?.status===409?'The chat changed or a file has this name. Refresh Chat files.':
          'Could not confirm this copy. Refresh Chat files before trying again.',true)
      refresh.focus()
    }
  }
  pageFiles.onclick=floatingFiles.onclick=event=>{
    if(event.currentTarget!==opener || opener.hidden || reading || preview.open || browser.open) return
    if(!connected()) return status('Reconnect before opening chat files.',true)
    browser.showModal()
    if(!event.detail || matchMedia('(pointer:fine)').matches) search.focus({preventScroll:true})
    void load()
  }
  search.oninput=sort.onchange=displayFiles
  refresh.onclick=()=>{if(browser.open && !picking?.suspended) void load()}
  $('chat-file-close').onclick=closeFiles
  browser.addEventListener('close',()=>{if(!browser.open) closeFiles()})
  $('agent-download').onclick=()=>{
    if(!preview.open || !latestFile?.valid()) return
    const a=make('a')
    a.download=latestFile.name
    a.href=URL.createObjectURL(new Blob([latestFile.text],{type:'text/plain;charset=utf-8'}))
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),30000)
  }
  $('agent-copy').onclick=async()=>{
    const file=latestFile
    if(!preview.open || !file?.valid()) return
    let outcome='Copied'
    try{await navigator.clipboard.writeText(file.text)}
    catch{outcome='Select the text to copy.'}
    if(file===latestFile && preview.open && file.valid()) $('agent-copied').textContent=outcome
  }
  $('agent-close').onclick=()=>preview.close()
  preview.addEventListener('close',()=>{if(!preview.open) clearPreview()})
  ask.onclick=async()=>{
    const file=latestFile
    if(!preview.open || !file || checking || ask.hidden) return
    if(!file.valid() || fileQuestion.problem()) return syncQuestion()
    const controller=checking=new AbortController(),{signal}=controller
    const valid=()=>checking===controller && latestFile===file && preview.open && file.valid() && !document.hidden
    const {name,size,sha256}=file
    syncQuestion()
    try{
      // Check only metadata. The preview, table filters and selected rows
      // never become part of the question or leave through this action.
      await session(false,signal)
      if(!valid()) return
      const result=await task('agent',{op:'files',chatId:chat},undefined,signal)
      if(!valid()) return
      if(!fileList(result?.files).some(f=>f.name===name && f.size===size && f.sha256===sha256)){
        file.error='This file changed. Refresh Chat files and reopen it.'
        return
      }
      await fileQuestion.prepare(name,valid,signal)
    }catch(error){
      if(!valid()) return
      if(error.status===403){
        closeFiles()
        status('Chat files are no longer available for this account.',true)
      }else file.error='Could not verify this file and chat. Refresh Chat files and try again.'
    }finally{
      if(checking===controller){checking=null;syncQuestion()}
    }
  }
  function usage(detail,agent,live){
    const {usage:u,rounds}=agent
    const interrupted=['stopped','failed'].includes(active?.state)
    const key=JSON.stringify([u,rounds,live,interrupted,agent.execution])
    if(usageKey===key) return
    usageKey=key
    detail.querySelector('.agent-brief')?.remove()
    detail.querySelector('.agent-usage')?.remove()
    detail.querySelector('.agent-settings-receipt')?.remove()
    const title=detail.querySelector('summary')
    const settings=executionList(agent.execution,u?.calls>0)
    if(settings) title.after(settings)
    // An older coordinator may report steps without per-turn accounting.
    // Never substitute the cumulative chat or account numbers here.
    if(!Number.isSafeInteger(u?.calls) || u.calls<0) return
    const brief=make('span')
    brief.className='agent-brief'
    title.append(brief)
    if(!u.calls && !u.failed && !u.missingUsage && !u.unpriced){
      brief.textContent=live?'Waiting for model usage…':interrupted?'No completed calls recorded':'No model calls'
      return
    }
    const estimated=Math.max(0,u.calls+(u.unavailable||0)-(u.measured||0)-(u.missingUsage||0))
    const tokens=(u.input||0)+(u.output||0)
    const amount=(n,short=false)=>{
      if(u.missingUsage && !n) return 'Unknown'
      return (estimated?'~':'')+(short?compact:exact).format(n)+(short && u.missingUsage?' + unknown':'')
    }
    for(const label of [amount(tokens,true)+' tokens',apiCost(u,true),duration(u.ms)+' model time']){
      brief.append(make('span',label))
    }
    const box=make('div'),stats=make('dl')
    box.className='agent-usage'
    stats.setAttribute('aria-label','Usage for this Agent run')
    const readings=[
      [u.missingUsage && u.input?'Input subtotal':'Input tokens',amount(u.input)],
      [u.missingUsage && u.output?'Output subtotal':'Output tokens',amount(u.output)],
      [u.unpriced && u.unpriced<u.external?'Subtotal · USD':'API cost · USD',apiCost(u)],['Model time',exact.format(u.ms)+' ms']
    ]
    if(!live && Number.isSafeInteger(agent.inputWaitMs) && agent.inputWaitMs>0 &&
      Number.isSafeInteger(agent.elapsedMs) && agent.inputWaitMs<=agent.elapsedMs)
      readings.push(['Waiting for your input',duration(agent.inputWaitMs)])
    for(const [label,value] of readings){
      const cell=make('div')
      cell.append(make('dt',label),make('dd',value))
      stats.append(cell)
    }
    const info=[
      tokens>0 && amount(tokens)+(u.missingUsage?' tokens (partial)':' tokens'),
      Number.isSafeInteger(rounds) && count(rounds,'round'),
      count(u.calls,'model call'),u.external && count(u.external,'external attempt'),
      u.measured && exact.format(u.measured)+' reported',estimated && exact.format(estimated)+' estimated',
      u.failed && count(u.failed,'failed attempt'),u.unavailable && exact.format(u.unavailable)+' unavailable',
      u.missingUsage && exact.format(u.missingUsage)+' without full token counts'
    ].filter(Boolean)
    box.append(stats,make('p',info.join(' · ')))
    const cache=[u.cached && exact.format(u.cached)+' cached',u.cacheWrite && count(u.cacheWrite,'cache-write token')].filter(Boolean)
    if(cache.length) box.append(make('p','Included in input · '+cache.join(' · ')))
    if(u.reportedCosts && Number.isFinite(u.reportedUSD)) box.append(make('p','Includes '+
      preciseUSD.format(u.reportedUSD)+' reported by the provider for '+count(u.reportedCosts,'call')+'.'))
    if(u.unpriced) box.append(make('p','Cost unknown for '+count(u.unpriced,'external attempt')+'.'))
    if(interrupted) box.append(make('p','Only recorded usage is shown. A provider may still report or bill for interrupted work.'))
    if(estimated || priced(u)) box.append(make('p','~ marks estimates.'+(u.external?' Provider bills may differ.':'')))
    ;(settings||title).after(box)
  }
  // Watch updates can only change the checklist and run counters on this turn.
  // Never rewrite the disclosure, its controls, or the encrypted transcript.
  function checks(stream){
    const detail=panel.querySelector('details')
    if(!detail || !active?.agent) return
    const allowed=t=>t?.chatId===chat && t.turnId===active.turnId &&
      (!t.self || t.self===state.self) && (!t.accountId || t.accountId===state.account.id)
    const newer=allowed(stream) && ['running','queued'].includes(active.state) &&
      stream.agent?.serial>=active.agent.serial
    const source=newer?stream:active
    const counts=source.agent.usage
    const useStream=counts && (counts.calls+(counts.unavailable||0))>=
      ((active.agent.usage?.calls||0)+(active.agent.usage?.unavailable||0))
    const accounting=useStream?source.agent:active.agent
    usage(detail,{...accounting,execution:source.agent.execution??active.agent.execution},
      ['running','queued','waiting'].includes(source.state))
    syncChecks(detail,!opener.hidden && allowed(active) && source.agent.checks)
  }
  function render(snapshot,id,turn,retained=false,stream,host){
    // Leave the page menu intact. Never let its file action open a
    // different conversation's folder while the floating view owns it.
    const next=host?floatingFiles:pageFiles
    if(opener!==next){
      chatFileAccess(opener,false)
      if(host) host.append(floatingFiles)
      else floatingFiles.remove()
      opener=next
    }
    const sameOwner=state?.self===snapshot?.self && state?.account?.id===snapshot?.account?.id
    const sameTurn=sameOwner && chat===id && active?.turnId===turn?.turnId
    if(!sameOwner) known.clear()
    const own=retained && id && snapshot?.self && snapshot.agent && snapshot.account?.role==='owner' &&
      turn?.turnId && turn.chatId===id && (turn.self===undefined || turn.self===snapshot.self)
    if(own && (turn.agent || turn.hadAgent===true)) known.add(id)
    chatFileAccess(opener,!!own && known.has(id))
    if(!sameTurn || opener.hidden || JSON.stringify(active?.agent?.files)!==JSON.stringify(turn?.agent?.files)){
      if(reading || browser.open || preview.open || latestFile) closeFiles()
    }
    state=snapshot
    active=turn
    chat=id
    if(adding) currentImport(adding)
    if(latestFile) syncQuestion()
    syncImport()
    if(picking?.suspended) void resumePicker()
    controls()
    const agent=turn?.linked && turn.agent?{...turn.agent,steps:Array.isArray(turn.agent.steps)?turn.agent.steps:[],files:[]}:turn?.agent
    const working=['running','queued'].includes(turn?.state)
    const live=working || turn?.state==='waiting'
    const step=agent?.pending && agent.steps.find(s=>s.jobId===agent.pending)
    const scoped=!reviewAction || (own && step?.state==='running' && (!turn.accountId || turn.accountId===snapshot.account.id))
    const job=scoped && live && agent?.pending && state?.jobs.find(j=>j.id===agent.pending && j.from===state.self &&
      (!reviewAction || step.target===j.target) &&
      ['pending','running'].includes(j.status) && (!j.fromAccountId || j.fromAccountId===state.account?.id))
    const device=job && state.devices.find(d=>d.id===job.target)
    // Only a sender's current state can offer a decision. A stream event,
    // saved chat message or an earlier step cannot grant a manual takeover.
    const pending=job && job.status==='pending' && !job.approvedUntil && own && (state.agent.enabled || phoneTurn(state.agent,turn)) &&
      state.chatSessions?.find(t=>t.chatId===id && t.turnId===turn.turnId && t.agent?.pending===job.id)
    const quick=!!(pending && job.canReview===true && job.canApprove!==false && device?.online && device.shared===false &&
      device.accountId===state.account.id && device.platform!=='web' && device.capabilities?.includes(job.action))
    const grant=quick && approvalScope(job)
    const takeover=quick && pending.agent.takeoverJob===job.id && pending.target===job.target &&
      (!pending.requestedTarget || pending.requestedTarget===job.target) && !pending.scheduleId
    const label=agent && turnLabel(turn,state.devices)
    const key=JSON.stringify([id,turn?.turnId,turn?.state,opener.hidden,label,agent?.steps,agent?.files,agent?.stepCount,agent?.elapsedMs,live?null:agent?.inputWaitMs,
      job && [job.id,job.target,job.createdAt,job.status,job.action,job.summary,job.value,job.canReview,job.approvedUntil,device?.name,device?.online,
        quick,grant,takeover,!!pending,pending?.target,pending?.updatedAt,state.agent?.revision,state.agent?.runRevision]])
    if(sameTurn && rendered===key){
      if(agent) checks(stream)
      return
    }
    rendered=key
    usageKey=''
    const previous=agent && sameTurn && panel.querySelector('details')
    const reviewing=sameTurn && panel.querySelector('.agent-request')?.contains(document.activeElement)
    const focused=sameTurn && panel.contains(document.activeElement)?document.activeElement.textContent:null
    panel.hidden=!agent
    if(!previous) panel.replaceChildren()
    if(!agent) return
    const detail=previous||make('details'),title=detail.querySelector('summary')||make('summary')
    const steps=agent.steps
    const total=Number.isSafeInteger(agent.stepCount)?Math.max(steps.length,agent.stepCount):steps.length
    const elapsed=!live && Number.isSafeInteger(agent.elapsedMs) && agent.elapsedMs>=0?duration(agent.elapsedMs)+' elapsed':''
    title.replaceChildren(make('strong','Agent activity'),make('span',[label,count(total,'step'),elapsed].filter(Boolean).join(' · ')))
    if(previous){
      // Keep the native disclosure, its open state and keyboard focus as
      // steps arrive. Metric-only updates also leave review buttons intact.
      detail.querySelectorAll(':scope > :not(summary)').forEach(el=>el.remove())
      panel.querySelectorAll(':scope > :not(details,.agent-checks,.chat-outputs)').forEach(el=>el.remove())
    }else{
      detail.append(title)
      panel.append(detail)
    }
    checks(stream)
    if(total>steps.length) detail.append(make('p','Showing the latest '+count(steps.length,'step')+' of '+exact.format(total)+'.'))
    const list=make('ol')
    for(const step of steps){
      const line=make('li')
      line.dataset.state=step.state
      const device=state.devices.find(d=>d.id===step.target)
      line.append(make('strong',[step.title,device?.name].filter(Boolean).join(' · ')),
        make('span',[{running:'In progress',done:'Done',failed:'Stopped'}[step.state],step.detail].filter(Boolean).join(' · ')))
      list.append(line)
    }
    if(steps.length) detail.append(list)
    else detail.append(make('p',working?'Waiting for the first step…':
      agent.usage?.calls===0?'No steps ran.':'This turn used the model directly.'))
    if(job){
      const waiting=job.status==='running' || !!job.approvedUntil
      const card=make('div')
      card.className='agent-request'
      card.tabIndex=-1
      card.setAttribute('role','group')
      card.setAttribute('aria-label','Proposed Agent action')
      const heading=make('strong',waiting?'Waiting for the machine’s receipt':job.canReview?'Review this action':'Review on the destination')
      heading.setAttribute('role','status')
      card.append(heading,actionDetails(job,device))
      if(waiting) card.classList.add('awaiting')
      else{
        const buttons=make('div')
        buttons.className='outbound-buttons'
        const add=(label,decision,style='minor')=>{
          const button=make('button',label)
          button.type='button'
          button.className=style
          if(decision==='review' || decision==='decline') button.setAttribute('aria-haspopup','dialog')
          if(decision==='approveChat') button.setAttribute('aria-describedby','agent-approval-scope')
          button.onclick=event=>{
            if(decision==='approveChat' && !event.isTrusted) return
            if(!button.isConnected || chat!==id || active?.turnId!==turn.turnId) return
            if(decision==='steer'){
              const floating=panel.closest('#la-panel')
              const steer=floating?floating.querySelector('.la-steer'):$('session-steer')
              if(!steer || steer.hidden || steer.disabled) return
              if(steer.getAttribute(floating?'aria-pressed':'aria-checked')!=='true') steer.click()
              else if(floating) floating.querySelector('.la-compose textarea').focus()
              else focus()
            }else reviewAction?.(job,active,decision,button)
          }
          buttons.append(button)
        }
        if(quick){
          if(grant){
            const hint=make('small','For this chat only · '+grant)
            hint.id='agent-approval-scope'
            card.append(hint)
          }else card.append(make('small',takeover?'Approve this step once, or take over to cancel the request and finish it yourself.':
            'Approval lets the destination run this action once.'))
          add('Approve once','approve','')
          if(grant) add('Approve for this chat','approveChat')
          if(takeover) add('Take over','takeover')
        }
        if(pending) add('Steer','steer')
        if(job.canReview===true) add(quick?'Review details':'Approve this action','review',quick?'quiet':'')
        add('Decline','decline','quiet')
        card.append(buttons)
      }
      panel.prepend(card)
    }
    if(!opener.hidden && agent.files?.length){
      const buttons=make('div')
      buttons.className='agent-files'
      try{buttons.append(...fileList(agent.files).map(file=>fileButton(file)))}
      catch{buttons.textContent='File list unavailable. Open Chat files to refresh.'}
      panel.append(buttons)
    }
    // A replacement proposal must never inherit focus on its approval button.
    if(reviewing) (panel.querySelector('.agent-request')||title).focus({preventScroll:true})
    else if(focused) [...panel.querySelectorAll('summary,button')].find(el=>el.textContent===focused)?.focus({preventScroll:true})
  }
  return {controls,reset,render,checks,syncOutputs,clearOutputs,closeFiles,holdPicker,forget:id=>known.delete(id)}
}
