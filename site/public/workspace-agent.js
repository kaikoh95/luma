// Chat activity uses only owner-authorized tools. Permission changes live
// in the separate owner settings dialog.
export function workspaceAgent({task,run,session,current,focus,status,typedMode,showProvider}){
  const $=id=>document.getElementById(id)
  const make=(tag,text)=>{
    const element=document.createElement(tag)
    if(text) element.textContent=text
    return element
  }
  const toggle=$('agent-mode'),panel=$('agent-log'),preview=$('agent-preview')
  const modes=new Map()
  let chat,state,active,rendered='',latestFile
  const selected=()=>{
    const typed=typedMode()
    return !!(state?.agent?.enabled && (typed?typed==='agent':(modes.get(chat)??!!active?.agent)))
  }
  function reset(){
    modes.clear()
    chat=state=active=latestFile=null
    rendered=''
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
  function render(snapshot,id,turn){
    const sameTurn=chat===id && active?.turnId===turn?.turnId
    state=snapshot
    active=turn
    chat=id
    controls()
    const agent=turn?.agent
    const job=agent?.pending && state?.jobs.find(j=>j.id===agent.pending && j.from===state.self && j.status==='pending')
    const key=JSON.stringify([id,turn?.turnId,turn?.state,agent,job?.status,job?.canReview,job?.approvedUntil])
    if(rendered===key) return
    rendered=key
    const expanded=sameTurn?panel.querySelector('details')?.open:undefined
    const focused=panel.contains(document.activeElement)?document.activeElement.textContent:null
    panel.hidden=!agent
    panel.replaceChildren()
    if(!agent) return
    const detail=make('details'),title=make('summary')
    const steps=agent.steps
    const working=['running','queued'].includes(turn.state)
    const total=steps.length+' step'+(steps.length===1?'':'s')
    title.append(make('strong','Agent activity'),make('span',[agent.provider,total].filter(Boolean).join(' · ')))
    detail.append(title)
    detail.open=expanded??working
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
    else detail.append(make('p',working?'Waiting for the first step…':'This turn used the model directly.'))
    panel.append(detail)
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
