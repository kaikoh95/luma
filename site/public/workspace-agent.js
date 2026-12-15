// Chat activity uses only owner-authorized tools. Permission changes live
// in the separate owner settings dialog.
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

export function workspaceAgent({task,run,session,current,focus,status,typedMode,showProvider,modes=new Map()}){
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
    preview.close()
    $('agent-text').textContent=$('agent-filename').textContent=''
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
  function fileButton(file){
    const b=make('button')
    b.type='button'
    b.className='agent-file'
    b.append(make('strong',file.name),make('small',new Intl.NumberFormat().format(file.size)+' bytes · Open'))
    b.onclick=()=>{
      const id=chat
      run(async()=>{
        const version=current()
        const result=await task('agent',{op:'read',chatId:id,name:file.name})
        await session()
        version()
        if(id!==chat || typeof result.text!=='string' || result.name!==file.name || result.sha256!==file.sha256)
          throw new Error('The saved file changed. Refresh the chat and try again.')
        const bytes=new TextEncoder().encode(result.text)
        const digest=await crypto.subtle.digest('SHA-256',bytes)
        version()
        if(bytes.length!==file.size || Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')!==file.sha256)
          throw new Error('The file could not be verified.')
        latestFile=result
        $('agent-filename').textContent=file.name
        $('agent-text').textContent=result.text
        $('agent-copied').textContent=''
        preview.showModal()
      },false)
    }
    return b
  }
  $('agent-download').onclick=()=>{
    if(!latestFile) return
    const a=make('a')
    a.download=latestFile.name
    a.href=URL.createObjectURL(new Blob([latestFile.text],{type:'text/plain;charset=utf-8'}))
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),30000)
  }
  $('agent-copy').onclick=async()=>{
    if(!latestFile) return
    try{await navigator.clipboard.writeText(latestFile.text);$('agent-copied').textContent='Copied'}
    catch{$('agent-copied').textContent='Select the text to copy.'}
  }
  $('agent-close').onclick=()=>preview.close()
  preview.addEventListener('close',()=>{
    latestFile=null
    $('agent-text').textContent=$('agent-filename').textContent=''
  })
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
  function render(snapshot,id,turn){
    const sameTurn=chat===id && active?.turnId===turn?.turnId
    state=snapshot
    active=turn
    chat=id
    controls()
    const agent=turn?.agent
    const job=agent?.pending && state?.jobs.find(j=>j.id===agent.pending && j.from===state.self && j.status==='pending')
    const key=JSON.stringify([id,turn?.turnId,turn?.state,agent?.provider,agent?.steps,agent?.files,job?.id,job?.status,job?.canReview,job?.approvedUntil])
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
    if(agent.files?.length){
      const files=make('div')
      files.className='agent-files'
      files.append(...agent.files.map(fileButton))
      panel.append(files)
    }
    if(focused) [...panel.querySelectorAll('summary,button')].find(el=>el.textContent===focused)?.focus({preventScroll:true})
  }
  return {selected,controls,reset,render,activate:()=>modes.set(chat,true),forget:id=>modes.delete(id)}
}
