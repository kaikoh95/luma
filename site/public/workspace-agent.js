// Chat activity uses only owner-authorized tools. Permission changes live
// in the separate owner settings dialog.
import {fileList,verifyFile} from '/agent-files.js'
const exact=new Intl.NumberFormat()
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1})
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6})
const preciseUSD=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:12})
const count=(n,label)=>exact.format(n)+' '+label+(n===1?'':'s')
function apiCost(usage,short=false){
  const {cost,unpriced,external}=usage
  if(!Number.isFinite(cost) || (unpriced && unpriced>=external)) return short?'Cost unknown':'Unknown'
  const prefix=external?'~':''
  if(!short) return prefix+(cost>0 && cost<1e-12?'$'+cost.toExponential():preciseUSD.format(cost))
  const amount=cost>0 && cost<0.000001?'<$0.000001':prefix+(cost>=1000?'$'+compact.format(cost):dollars.format(cost))
  return amount+(unpriced?' + unknown':'')
}
function duration(ms){
  if(ms<1000) return exact.format(ms)+' ms'
  if(ms<60000) return (ms/1000).toFixed(1)+' s'
  return Math.floor(ms/60000)+' min '+Math.floor(ms%60000/1000)+' s'
}

export function workspaceAgent({task,run,session,current,connected,focus,status,typedMode,showProvider,modes=new Map()}){
  const $=id=>document.getElementById(id)
  const make=(tag,text)=>{
    const element=document.createElement(tag)
    if(text) element.textContent=text
    return element
  }
  const toggle=$('agent-mode'),panel=$('agent-log'),preview=$('agent-preview')
  let chat,state,active,rendered='',usageKey='',latestFile
  const selected=()=>{
    const typed=typedMode()
    return !!(state?.agent?.enabled && (typed?typed==='agent':(modes.get(chat)??!!active?.agent)))
  }
  function reset(){
    modes.clear()
    chat=state=active=latestFile=null
    rendered=usageKey=''
    toggle.hidden=panel.hidden=$('agent-description').hidden=true
    toggle.setAttribute('aria-pressed','false')
    $('agent-description').textContent=''
    panel.replaceChildren()
    known.clear()
    opener.hidden=true
    closeFiles()
  }
  function controls(){
    toggle.hidden=!state?.agent?.enabled
    const use=selected(),typed=typedMode()
    toggle.setAttribute('aria-pressed',String(use))
    toggle.title=typed?'Remove the command prefix to switch modes':use?'Switch to Chat':'Work through this task with approved tools'
    toggle.disabled=!!typed || ['queued','waiting','running'].includes(active?.state)
    if(state) showProvider(state,use,typed)
  }
  toggle.onclick=()=>{
    if(!state?.agent?.enabled || toggle.disabled) return
    modes.set(chat,!selected())
    controls()
    focus()
  }
  const opener=$('chat-files'),browser=$('chat-file-dialog'),list=$('chat-file-list')
  const search=$('chat-file-search'),sort=$('chat-file-sort'),refresh=$('chat-file-refresh'),note=$('chat-file-status')
  const known=new Set()
  let files,reading
  function message(value,warn=false){
    note.textContent=value
    note.classList.toggle('warn',warn)
  }
  function clearPreview(){
    latestFile=null
    $('agent-text').textContent=$('agent-filename').textContent=$('agent-copied').textContent=''
  }
  function closeFiles(){
    if(!reading && !files && !latestFile && !browser.open && !preview.open && !note.textContent) return
    reading?.abort()
    reading=null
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
  // Metadata is fetched only on Open or Refresh. Closing or changing scope
  // cancels the read without blocking chat, Stop or a different workspace.
  async function load(file){
    if(reading || opener.hidden || preview.open) return
    if(!connected()) return status('Reconnect before opening chat files.',true)
    const id=chat,turn=active.turnId,self=state.self,check=current(),fromList=browser.open,prior=note.textContent
    const operation=reading=new AbortController(),{signal}=operation
    const valid=()=>{
      try{check()}catch{return false}
      return id===chat && turn===active?.turnId && self===state?.self && connected() && !opener.hidden
    }
    const live=()=>reading===operation && valid() && browser.open===fromList
    if(!file){files=null;list.replaceChildren()}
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
        displayFiles()
        return
      }
      const text=await verifyFile(file,result)
      if(!live()) return
      latestFile={name:file.name,text,valid}
      $('agent-filename').textContent=file.name
      $('agent-text').textContent=text
      $('agent-text').scrollTop=0
      $('agent-copied').textContent=''
      if(fromList) message(prior)
      preview.showModal()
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
      message(reason,true)
      refresh.focus()
    }finally{
      if(reading===operation){
        if(!live()) closeFiles()
        else{
          reading=null
          list.removeAttribute('aria-busy')
          refresh.removeAttribute('aria-disabled')
          sort.disabled=search.disabled=false
        }
      }
    }
  }
  opener.onclick=event=>{
    if(opener.hidden || reading || preview.open || browser.open) return
    if(!connected()) return status('Reconnect before opening chat files.',true)
    browser.showModal()
    if(!event.detail || matchMedia('(pointer:fine)').matches) search.focus({preventScroll:true})
    void load()
  }
  search.oninput=sort.onchange=displayFiles
  refresh.onclick=()=>{if(browser.open) void load()}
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
  function usage(detail,agent,live){
    const {usage:u,rounds,autoSteps,maxSteps}=agent
    const interrupted=['stopped','failed'].includes(active?.state)
    const key=JSON.stringify([u,rounds,autoSteps,maxSteps,live,interrupted])
    if(usageKey===key) return
    usageKey=key
    detail.querySelector('.agent-brief')?.remove()
    detail.querySelector('.agent-usage')?.remove()
    // An older coordinator may report steps without per-turn accounting.
    // Never substitute the cumulative chat or account numbers here.
    if(!Number.isSafeInteger(u?.calls) || u.calls<0) return
    const title=detail.querySelector('summary')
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
    for(const [label,value] of readings){
      const cell=make('div')
      cell.append(make('dt',label),make('dd',value))
      stats.append(cell)
    }
    const info=[
      tokens>0 && amount(tokens)+(u.missingUsage?' tokens (partial)':' tokens'),
      Number.isSafeInteger(rounds) && (autoSteps?count(rounds,'round')+' (Auto)':
        maxSteps?exact.format(rounds)+' of '+maxSteps+' rounds':count(rounds,'round')),
      count(u.calls,'model call'),u.external && count(u.external,'external attempt'),
      u.measured && exact.format(u.measured)+' reported',estimated && exact.format(estimated)+' estimated',
      u.failed && count(u.failed,'failed attempt'),u.unavailable && exact.format(u.unavailable)+' unavailable',
      u.missingUsage && exact.format(u.missingUsage)+' without full token counts'
    ].filter(Boolean)
    box.append(stats,make('p',info.join(' · ')))
    const cache=[u.cached && exact.format(u.cached)+' cached',u.cacheWrite && count(u.cacheWrite,'cache-write token')].filter(Boolean)
    if(cache.length) box.append(make('p','Included in input · '+cache.join(' · ')))
    if(u.unpriced) box.append(make('p','Cost unknown for '+count(u.unpriced,'external attempt')+'.'))
    if(interrupted) box.append(make('p','Only recorded usage is shown. A provider may still report or bill for interrupted work.'))
    if(estimated || (u.external && u.unpriced<u.external)) box.append(make('p','~ marks estimates.'+(u.external?' Provider bills may differ.':'')))
    title.after(box)
  }
  function render(snapshot,id,turn,retained=false){
    const sameOwner=state?.self===snapshot?.self && state?.account?.id===snapshot?.account?.id
    const sameTurn=sameOwner && chat===id && active?.turnId===turn?.turnId
    if(!sameOwner) known.clear()
    const own=retained && id && snapshot?.self && snapshot.agent && snapshot.account?.role==='owner' &&
      turn?.turnId && turn.chatId===id && (turn.self===undefined || turn.self===snapshot.self)
    if(own && (turn.agent || turn.hadAgent===true)) known.add(id)
    opener.hidden=!own || !known.has(id)
    if(!sameTurn || opener.hidden || JSON.stringify(active?.agent?.files)!==JSON.stringify(turn?.agent?.files)){
      if(reading || browser.open || preview.open || latestFile) closeFiles()
    }
    state=snapshot
    active=turn
    chat=id
    controls()
    const agent=turn?.agent
    const job=agent?.pending && state?.jobs.find(j=>j.id===agent.pending && j.from===state.self && j.status==='pending')
    const key=JSON.stringify([id,turn?.turnId,turn?.state,opener.hidden,agent?.provider,agent?.steps,agent?.files,job?.id,job?.status,job?.canReview,job?.approvedUntil])
    const working=['running','queued'].includes(turn?.state)
    const live=working || turn?.state==='waiting'
    if(rendered===key){
      if(agent) usage(panel.querySelector('details'),agent,live)
      return
    }
    rendered=key
    usageKey=''
    const previous=agent && sameTurn && panel.querySelector('details')
    const focused=sameTurn && panel.contains(document.activeElement)?document.activeElement.textContent:null
    panel.hidden=!agent
    if(!previous) panel.replaceChildren()
    if(!agent) return
    const detail=previous||make('details'),title=detail.querySelector('summary')||make('summary')
    const steps=agent.steps
    const total=steps.length+' step'+(steps.length===1?'':'s')
    title.replaceChildren(make('strong','Agent activity'),make('span',[agent.provider,total].filter(Boolean).join(' · ')))
    if(previous){
      // Keep the native disclosure, its open state and keyboard focus as
      // steps arrive. Metric-only updates also leave review buttons intact.
      detail.querySelectorAll(':scope > :not(summary)').forEach(el=>el.remove())
      panel.querySelectorAll(':scope > :not(details)').forEach(el=>el.remove())
    }else{
      detail.append(title)
      detail.open=working
      panel.append(detail)
    }
    usage(detail,agent,live)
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
    if(job && !job.approvedUntil){
      const device=state.devices.find(d=>d.id===job.target)
      const card=make('div')
      card.className='agent-request'
      card.append(make('strong','Review on '+(device?.name||'the destination')),make('p',job.summary),make('pre',job.value))
      if(job.canReview){
        const confirm=make('button','Approve this action')
        confirm.onclick=()=>run(async()=>{
          await task('approve',{},job.id)
          status('Action approved. Waiting for the machine.')
        })
        card.append(confirm)
      }
      const cancel=make('button','Decline')
      cancel.className='minor'
      cancel.onclick=()=>run(()=>task('resolve',{status:'cancelled'},job.id))
      card.append(cancel)
      panel.append(card)
    }
    if(!opener.hidden && agent.files?.length){
      const buttons=make('div')
      buttons.className='agent-files'
      try{buttons.append(...fileList(agent.files).map(file=>fileButton(file)))}
      catch{buttons.textContent='File list unavailable. Open Chat files to refresh.'}
      panel.append(buttons)
    }
    if(focused) [...panel.querySelectorAll('summary,button')].find(el=>el.textContent===focused)?.focus({preventScroll:true})
  }
  return {selected,controls,reset,render,closeFiles,activate:()=>modes.set(chat,true),forget:id=>{modes.delete(id);known.delete(id)}}
}
