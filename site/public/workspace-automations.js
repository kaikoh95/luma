// The workspace controller owns sessions and delivery. This view owns no credentials.
import {calendar,occurrences,schedulePreview} from '/schedule-time.js'
import {runReceipt} from '/usage-report.js'

const element=(tag,cls,...children)=>{
  const node=document.createElement(tag)
  if(cls) node.className=cls
  node.append(...children.filter(child=>child!=null))
  return node
}
const div=(cls,...children)=>element('div',cls,...children)
const text=value=>element('p','auto-copy',value)
const detail=value=>element('small','',value)
const pill=(label,type)=>element('span','auto-pill '+type,label)
const actions=(...items)=>div('auto-actions',...items)
const button=(title,fn,cls='minor')=>{
  const b=element('button',cls,title)
  b.type='button'
  b.onclick=fn
  return b
}
function submit(title,cls=''){
  const b=button(title,null,cls)
  b.type='submit'
  return b
}
function field(label,control,id,hint){
  control.id=id
  const title=element('label','',label)
  title.htmlFor=id
  const note=hint?detail(hint):null
  if(note){
    note.id=id+'-hint'
    control.setAttribute('aria-describedby',note.id)
  }
  return div('auto-field',title,control,note)
}
function input(type,value,props={}){
  return Object.assign(element('input'),{type,value,required:true,...props})
}
function select(items,selected){
  const picker=element('select')
  picker.required=true
  for(const [value,title] of items) picker.append(new Option(title,value))
  if(items.some(([value])=>value===selected)) picker.value=selected
  return picker
}
function area(value,limit,rows,placeholder){
  return Object.assign(element('textarea'),{required:true,value,rows,maxLength:limit,placeholder})
}
const goalLabels={planned:'Ready to start',active:'In progress',blocked:'Needs attention',review:'For review',complete:'Complete',cancelled:'Stopped'}
const scheduleLabels={active:'Active',paused:'Paused',finished:'No future runs'}
const repeats={once:'Once',daily:'Every day',weekdays:'Weekdays',weekly:'Every week',interval:'At an interval'}
const stepLabels={queued:'Waiting',running:'Running',done:'Done',blocked:'Blocked',cancelled:'Stopped'}
const actionNames={timer:'Timer',note:'Note',launch:'Open app',open_url:'Open link',maps:'Maps',browse:'Browser',volume:'Volume',window:'Window',shortcut:'Shortcut',clipboard:'Clipboard',reminder:'Reminder'}
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'
const when=(iso,timeZone=zone)=>{
  const instant=new Date(iso)
  if(!Number.isFinite(+instant)) return 'No time set'
  const fmt={year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}
  try{return instant.toLocaleString(undefined,{...fmt,timeZone})}
  catch{return instant.toLocaleString(undefined,{...fmt,timeZone:'UTC'})+' UTC'}
}
const count=(n,noun)=>n+' '+noun+(n===1?'':'s')
const concise=value=>String(value||'').replace(/\s+/g,' ').trim()
const titleFor=goal=>concise(goal.brief).slice(0,60).trim()
const canSchedule=goal=>['planned','complete','review'].includes(goal.state)
const terminal=goal=>['complete','cancelled'].includes(goal.state)
const unfinished=goal=>['active','blocked'].includes(goal?.state)
const agentTask=s=>s.template?.mode==='agent'
const running=turn=>['queued','running','waiting'].includes(turn?.state)
const toolNames={'files.list':'List files','files.write':'Save text','files.edit':'Edit text','files.read':'Read text',
  'files.search':'Search files','files.verify':'Verify files','math.calculate':'Calculate','data.query':'Query tables',
  'machines.inspect':'Check paired machines','machines.act':'Run a device action','apps.search':'Find installed apps',
  'notes.search':'Search Luma notes','schedules.list':'Check schedules','shortcuts.list':'Discover Apple Shortcuts'}
function agentSummary(agent){
  const tools=agent.tools.map(id=>id.startsWith('mcp.')?'Local connector · '+id.slice(4,12):toolNames[id]||id)
  return div('auto-agent-summary',element('strong','',agent.name),detail((agent.external?'External':'Local')+' · Automatic progress'),
    detail('Tools · '+tools.join(', ')))
}
const repeatLabel=s=>s.cadence==='interval'?'Every '+(s.minutes%60===0?count(s.minutes/60,'hour'):count(s.minutes,'minute')):repeats[s.cadence]
const calendarDay=(day,offset)=>new Date(Date.parse(day+'T00:00Z')+offset*86400000).toISOString().slice(0,10)
const weekday=day=>new Date(day+'T00:00Z').getUTCDay()

function slotList(slots,timeZone,labels){
  const seconds=slots.some(iso=>Date.parse(iso)%60000)
  const format=timeZone=>new Intl.DateTimeFormat(undefined,{timeZone,weekday:'short',month:'short',day:'numeric',
    year:'numeric',hour:'numeric',minute:'2-digit',second:seconds?'2-digit':undefined,timeZoneName:'short'})
  const primary=format(timeZone),local=timeZone===zone?null:format(zone)
  const list=element('ol','auto-slots')
  for(const [i,iso] of slots.entries()){
    const instant=new Date(iso)
    const at=element('time','',primary.format(instant))
    at.dateTime=iso
    list.append(element('li','',labels?element('strong','',labels[i]):null,at,local?detail('Your time · '+local.format(instant)):null))
  }
  return list
}
function plannedRuns(timing,existing){
  const slots=schedulePreview(timing,existing)
  const heading=slots.length===1?'Planned run':'Next '+slots.length+' planned runs'
  return [element('strong','',heading+' · '+repeatLabel(timing)),detail(timing.timeZone),slotList(slots,timing.timeZone)]
}

export function automations({task,run,go,status,chatId,openScheduled}){
  const goals=document.getElementById('goals'),schedules=document.getElementById('schedules')
  const dialog=element('dialog','auto-dialog')
  dialog.setAttribute('aria-labelledby','auto-title')
  dialog.addEventListener('keydown',e=>e.stopPropagation())
  document.body.append(dialog)
  let state,version=0,busy=false,snapshot='',currentForm,skipTimer
  const starting=new Set()
  const filters={goals:'all',schedules:'all'}
  const limits={goals:12,schedules:12}
  const findGoal=id=>state.goals.find(g=>g.id===id)
  // A previously reviewed draft can be reopened, even after a newer run.
  const currentRun=s=>state.goals.find(g=>g.scheduleId===s.id && unfinished(g))||findGoal(s.lastGoalId)
  const agentTurn=(s,entry)=>entry && state.scheduledTurns.find(t=>t.scheduleId===s.id && t.chatId===entry.chatId && t.turnId===entry.id)
  const activeRun=s=>agentTask(s)?state.scheduledTurns.some(t=>t.scheduleId===s.id && running(t)):unfinished(currentRun(s))
  const canScheduleAgent=()=>state?.agent?.enabled===true && state.agent.canSchedule===true &&
    state.agent.canConfigure===true && !!state.agent.revision
  const canStart=s=>!agentTask(s) || (canScheduleAgent() && !s.needsConsent)
  const machines=()=>state.devices.filter(d=>d.platform!=='web' && d.capabilities?.length)
  const ownTargets=()=>machines().filter(d=>d.online && d.shared===false && d.accountId===state.accountId)
  const machine=id=>machines().find(d=>d.id===id)
  const machineName=d=>(d.shared?d.accountName+' · ':'')+d.name+(d.online?'':' · Offline')
  const destination=id=>machine(id)?machineName(machine(id)):'Unavailable machine'
  const stepTarget=(goal,step)=>step.kind==='action'?destination(step.target||goal.target):'Coordinator'
  const canAuto=goal=>state.canAutoRun===true && goal.mode==='routine' && goal.steps.some(s=>s.kind==='action') &&
    goal.steps.every(step=>{
      if(step.kind==='wait') return true
      const d=machine(step.target||goal.target)
      return step.kind==='action' && d?.shared===false && (!d.accountId || d.accountId===state.accountId) && d.capabilities.includes(step.action) && state.unattended?.includes(step.action)
    })
  function policy(goal,initial=true){
    const holder=div('auto-policy')
    const toggle=input('checkbox','',{checked:false,required:false})
    if(canAuto(goal)){
      toggle.checked=initial
      holder.append(element('label','auto-check',toggle,'Run these steps without asking again'),
        detail('Only the listed actions on your own machines qualify. A machine can still ask for approval if authorization expires.'))
    }else holder.append(text(goal.mode==='write'?'The coordinator drafts and revises the text. Review the result in Goals before using it.':
      'The receiving machines review each action. Shared machines always need approval.'))
    return {holder,toggle}
  }

  function close(){
    const scheduleId=currentForm?.dataset.confirmRun||currentForm?.dataset.confirmSkip
    currentForm=null
    if(dialog.open) dialog.close()
    dialog.replaceChildren()
    if(scheduleId && state && !schedules.hidden && document.activeElement===document.body){
      const card=[...schedules.querySelectorAll('article[data-id]')].find(el=>el.dataset.id===scheduleId)
      const target=card||schedules.querySelector('h1')
      target?.focus({preventScroll:true})
    }
  }
  dialog.addEventListener('close',()=>{if(!dialog.open) close()})
  function modal(title,description,build){
    const heading=element('h2','',title)
    heading.id='auto-title'
    heading.tabIndex=-1
    const exit=button('Close',close,'quiet')
    const contents=element('fieldset')
    const error=element('p','auto-error')
    error.setAttribute('role','alert')
    const footer=actions()
    const form=element('form','',div('auto-bar',heading,exit),description?text(description):null,contents,error,footer)
    currentForm=form
    const attempt=build(contents,footer)
    form.onsubmit=event=>{
      event.preventDefault()
      error.textContent=''
      try{attempt?.()}catch(e){error.textContent=e.message}
    }
    dialog.replaceChildren(form)
    if(!dialog.open) dialog.showModal()
    dialog.scrollTop=0
    const focus=form.querySelector('[autofocus]')||(form.querySelector('.auto-preview')?heading:
      form.querySelector('input:enabled,select:enabled,textarea:enabled,button[type=submit]'))||exit
    focus.focus({preventScroll:true})
  }
  async function perform(type,data,done){
    if(busy) return
    const token=version,form=currentForm
    busy=true
    form?.setAttribute('aria-busy','true')
    const controls=form?[...form.querySelectorAll('button:enabled,fieldset:enabled')]:[]
    controls.forEach(c=>c.disabled=true)
    const onCancel=event=>event.preventDefault()
    if(form) dialog.addEventListener('cancel',onCancel)
    try{
      await run(async()=>{
        if(token!==version) return
        try{
          if(form?.checkDraft && (form!==currentForm || !form.checkDraft()))
            throw new Error('Refresh the chat and review this schedule again.')
          const result=await task(type,data)
          if(token!==version) return
          close()
          done?.(result)
        }catch(e){
          if(token===version && form===currentForm && form){
            const message=form.querySelector('.auto-error')
            message.textContent=e.message||'Could not save changes. Check the coordinator.'
            message.scrollIntoView({block:'nearest'})
          }
          throw e
        }
      })
    }finally{
      dialog.removeEventListener('cancel',onCancel)
      controls.forEach(c=>c.disabled=false)
      form?.removeAttribute('aria-busy')
      if(token===version) busy=false
    }
  }
  function confirm(title,description,caption,fn,danger=false){
    modal(title,description,(_,footer)=>{
      const cancel=button('Cancel',close,'minor')
      if(danger) cancel.autofocus=true
      footer.append(cancel,submit(caption,danger?'destructive':''))
      return fn
    })
  }
  function stepList(goal,preview=false){
    const list=element('ol','auto-steps')
    goal.steps.forEach((step,index)=>{
      const target=stepTarget(goal,step)
      const line=div('auto-step-text',element('strong','',step.title),detail(target+(preview?'':' · '+(stepLabels[step.state]||''))))
      if(step.kind==='action' && step.text && step.text!==step.title)
        line.append(element('p','auto-command',step.text))
      if(!preview && step.kind==='wait' && step.state==='running' && step.until) line.append(text('Resumes '+when(step.until)))
      else if(!preview && step.detail){
        if(['draft','check','revise'].includes(step.kind) && step.state==='done'){
          const body=element('details','auto-result',element('summary','',step.kind==='revise'?'Final draft':step.kind==='check'?'Draft review':'First draft'),text(step.detail))
          body.open=step.kind==='revise'
          line.append(body)
        }else line.append(text(step.detail))
      }
      if(!preview && step.state==='running' && step.jobId){
        const job=state.jobs?.find(job=>job.id===step.jobId && job.from===state.self)
        if(job?.status==='pending') line.append(detail(job.accountRun || job.approvedUntil?'Sent to the receiving machine.':'Waiting for approval on '+target+'.'))
      }
      if(!preview && goal.state==='planned' && step.kind==='action'){
        const choices=machines().filter(d=>d.capabilities.includes(step.action))
        const pinned=state.destinations?.find(d=>d.action===step.action)
        if(pinned) line.append(detail('This action has a saved destination.'))
        else if(choices.some(d=>d.id!==(step.target||goal.target))){
          line.append(button('Change machine',()=>retarget(goal,step,index,choices),'quiet'))
        }
      }
      list.append(element('li','auto-step '+(preview?'queued':step.state),element('span','auto-index',String(index+1)),line))
    })
    return list
  }
  function retarget(goal,step,index,choices){
    modal('Change machine',step.title,(body,footer)=>{
      const pick=select(choices.map(d=>[d.id,machineName(d)]),step.target||goal.target)
      body.append(field('Run this step on',pick,'step-machine','The coordinator will verify this action on the new machine.'))
      footer.append(submit('Update step'))
      return ()=>goalAction(goal,'retarget',{index,target:pick.value})
    })
  }
  function goalAction(goal,op,extra={}){
    perform('goals',{op,id:goal.id,...extra},({goal:next})=>{
      if(op==='remove'){
        state.goals=state.goals.filter(g=>g.id!==goal.id)
        paint()
        status('Goal deleted.')
      }else if(next) review(next)
    })
  }
  function revise(goal){
    modal('Request changes','Luma will review the draft again and save a new version in this goal.',(body,footer)=>{
      const notes=area('',700,5,'Shorten the introduction and use a warmer tone.')
      body.append(field('Your feedback',notes,'goal-feedback'))
      footer.append(submit('Revise draft'))
      return ()=>goalAction(goal,'revise',{brief:notes.value.trim()})
    })
  }
  function goalCard(goal){
    const heading=element('h2','',goal.scheduleName||goal.brief)
    const steps=element('details','auto-plan',element('summary','',count(goal.steps.length,'step')+' · '+goal.index+' complete'))
    steps.open=!terminal(goal)
    steps.append(stepList(goal))
    const card=element('article','auto-card',div('auto-bar',pill(goalLabels[goal.state],goal.state),detail(when(goal.createdAt))),
      heading,goal.scheduleName?text(goal.brief):null,steps)
    card.dataset.id=goal.id
    card.tabIndex=-1
    const buttons=actions()
    if(goal.state==='planned'){
      const {holder,toggle}=policy(goal)
      card.append(holder)
      buttons.append(button('Start goal',()=>goalAction(goal,'start',{autoRun:toggle.checked}),''))
    }else if(goal.state==='blocked'){
      buttons.append(button('Retry step',()=>confirm('Retry this step?','Check the receiving machine first. If the action already ran, retrying could repeat it.','Retry step',()=>goalAction(goal,'retry')),''))
    }else if(goal.state==='review'){
      buttons.append(button('Mark complete',()=>goalAction(goal,'accept'),''))
      if(goal.mode==='write') buttons.append(button('Request changes',()=>revise(goal)))
    }
    const draft=goal.steps.find(step=>step.kind==='revise' && step.state==='done')
    if(draft) buttons.append(button('Copy draft',async()=>{
      try{await navigator.clipboard.writeText(draft.detail);status('Draft copied.')}
      catch{status('Select the final draft and copy it with your keyboard.',true)}
    }))
    if(canSchedule(goal)) buttons.append(button('Schedule',()=>timingForm(goal)))
    if(terminal(goal) || goal.state==='planned') buttons.append(button('Edit a copy',()=>newPlan(false,goal),'quiet'))
    if(terminal(goal)){
      buttons.append(button('Delete',()=>confirm('Delete this goal?','The plan and its results will be removed. Existing schedules keep their own copy.','Delete goal',()=>goalAction(goal,'remove'),true),'auto-danger'))
    }else{
      buttons.append(button(goal.state==='planned'?'Discard plan':'Stop goal',()=>confirm(goal.state==='planned'?'Discard this plan?':'Stop this goal?',
        'Pending steps will be cancelled. Actions already running can still finish. Saved schedules will continue.','Stop goal',()=>goalAction(goal,'cancel'),true),'auto-danger'))
    }
    card.append(buttons)
    return card
  }
  function fromNote(kind,value){
    if(busy || !state || state.accountId!=='owner' || document.querySelector('dialog[open]'))
      throw new Error('Finish the current review and reopen the task in Notes.')
    if(!value || !['goal','schedule'].includes(kind)) throw new Error('Choose an open task and enter the task text.')
    if(kind==='schedule'){
      if(!canScheduleAgent()) throw new Error('Check Agent settings before scheduling this task.')
      if(value.length>2000) throw new Error('Shorten the Agent task to 2,000 characters.')
      timingForm({mode:'agent',brief:value})
    }else{
      if(value.length>1500) throw new Error('Shorten the goal to 1,500 characters.')
      newPlan(false,{fromNote:true,brief:value,mode:'routine'})
    }
    return dialog.open
  }
  function newPlan(forSchedule=false,copy){
    const suggested=copy?.suggested
    const title=suggested?'Review suggested actions':forSchedule?'Plan a scheduled task':copy && !copy.fromNote?'Edit a copy':'New goal'
    const description=suggested?'Review and edit the suggestions. Preview the steps before starting anything.'+
      (copy.skipped?' '+count(copy.skipped,'unsupported suggestion')+' omitted.':''):
      'Preview the steps and their destinations before anything runs. A preview is saved in Goals.'
    modal(title,description,(body,footer)=>{
      const targets=machines()
      const modes=[['routine','One action or a routine']]
      if(state.canThink) modes.push(['suggest','Plan actions with AI'],['write','Write and revise with AI'])
      const mode=select(modes,copy?.mode||(!targets.length && state.canThink?'write':'routine'))
      const current=document.getElementById('target')?.value
      const device=select(targets.map(d=>[d.id,machineName(d)]),copy?.target||current)
      const deviceRow=field('Machine',device,'goal-device')
      const hints=div('auto-hints')
      const brief=area(copy?.brief||'',1500,5,'')
      if(copy?.fromNote) brief.autofocus=true
      const briefRow=field('Actions',brief,'goal-brief')
      const submitPlan=submit(forSchedule?'Review steps & timing':'Preview steps')
      const update=()=>{
        const write=mode.value==='write',suggest=mode.value==='suggest'
        submitPlan.textContent=suggest?'Suggest actions':forSchedule?'Review steps & timing':'Preview steps'
        const d=machine(device.value)
        deviceRow.hidden=write || !targets.length
        device.disabled=write || !targets.length
        submitPlan.disabled=!write && !d
        briefRow.querySelector('label').textContent=write?'Writing brief':suggest?'What would you like to do?':'Actions in order'
        brief.placeholder=write?'Draft a friendly invitation for a picnic on Saturday.':'Note: Start a focus session\nSet a 25 minute timer'
        hints.replaceChildren()
        if(write){
          hints.append(text('The coordinator drafts, checks and revises your text. You can request changes before marking it complete.'))
          return
        }
        if(!d){
          hints.append(text('No machines are available. Ask the pool owner to share a machine and its actions with your account.'))
          return
        }
        hints.append(detail('Available on '+d.name+' · '+d.capabilities.map(c=>actionNames[c]||c).join(', ')))
        if(suggest){
          brief.placeholder='Help me settle into a 25 minute focus session. Start a timer and save a note for my next break.'
          hints.append(text('The coordinator will suggest supported actions. You can edit each line before previewing the plan.'))
          return
        }
        hints.append(text('Enter up to eight actions, one per line. Add a delay with “Wait 10 minutes”.'))
        if(state.destinations?.length) hints.append(detail('A saved destination can send a step to another machine. Check each step in the preview.'))
        const examples=[['timer','Add timer','Set a 25 minute timer'],['note','Add note','Note: '],['maps','Add map','Map '],['open_url','Add link','Open https://']]
        const quick=actions()
        for(const [key,label,line] of [...examples.filter(([key])=>d.capabilities.includes(key)).slice(0,2),['wait','Add wait','Wait 10 minutes']]){
          const add=button(label,()=>{
            const content=brief.value.trimEnd()
            const next=(content?content+'\n':'')+line
            if(next.length>1500 || next.split('\n').length>8) return brief.focus()
            brief.value=next
            brief.focus()
            brief.setSelectionRange(next.length,next.length)
          },'auto-chip')
          add.dataset.insert=key
          quick.append(add)
        }
        hints.append(quick)
      }
      mode.onchange=device.onchange=update
      update()
      body.append(field('Type of goal',mode,'goal-mode'),deviceRow,hints,briefRow)
      if(!state.canThink) body.append(detail('Writing goals require AI to be enabled on the coordinator.'))
      footer.append(submitPlan)
      return ()=>{
        if(!brief.value.trim()) throw new Error('Enter a brief or an action.')
        if(mode.value==='suggest'){
          const target=device.value
          return perform('outline',{brief:brief.value.trim(),target,chatId:chatId?.()},({commands,skipped})=>
            newPlan(forSchedule,{brief:commands.join('\n'),target,mode:'routine',suggested:true,skipped}))
        }
        perform('goals',{op:'create',mode:mode.value,brief:brief.value.trim(),target:mode.value==='write'?state.self:device.value},
          ({goal})=>review(goal,forSchedule?{}:null))
      }
    })
  }
  function addSchedule(){
    const available=state.goals.filter(canSchedule)
    const completed=(state.jobs||[]).filter(j=>j.from===state.self && j.status==='done' && j.action)
    if(!available.length && !completed.length) return newPlan(true)
    modal('New schedule','Choose what you want to run. You’ll review the steps and timing together.',(body,footer)=>{
      body.append(button('Plan a new task',()=>newPlan(true),''))
      const options=[]
      if(available.length){
        const pick=select(available.map(g=>[g.id,titleFor(g)+' · '+when(g.createdAt)]))
        const fromGoal=field('From a goal',pick,'schedule-goal')
        fromGoal.append(button('Use this goal',()=>timingForm(findGoal(pick.value))))
        options.push(fromGoal)
      }
      if(completed.length){
        const pick=select(completed.map(j=>[j.id,j.summary+' · '+destination(j.target)]))
        const fromRequest=field('From a completed request',pick,'schedule-job','Creates a new preview if the action can be repeated.')
        fromRequest.append(button('Use this request',()=>perform('goals',{op:'fromJob',id:pick.value},({goal})=>review(goal,{}))))
        options.push(fromRequest)
      }
      body.append(...options)
    })
  }
  function reviewDraft(timing,ref,current){
    if(busy || !state || state.accountId!=='owner' || !canScheduleAgent() || !current() || dialog.open)
      throw new Error('Refresh this chat before reviewing the schedule.')
    if(timing?.mode!=='agent' || typeof timing.brief!=='string' || !timing.brief.trim() || timing.brief.length>2000 ||
       !Object.hasOwn(repeats,timing.cadence) || !timing.timeZone || typeof timing.timeZone!=='string' ||
       (timing.cadence==='interval' && (!Number.isInteger(timing.minutes) || timing.minutes<5 || timing.minutes>10080)))
      throw new Error('The schedule draft is incomplete. Try a new request.')
    if(!ownTargets().some(d=>d.id===timing.target))
      throw new Error('Reconnect the original machine before reviewing this schedule.')
    // A late review never turns a missed slot into an arbitrary future run.
    const future=typeof timing.firstAt==='string' && timing.firstAt.endsWith('Z') && Date.parse(timing.firstAt)>Date.now()
    const needsTime=timing.needsTime===true || !future
    const date=typeof timing.date==='string' && /^\d{4}-\d\d-\d\d$/.test(timing.date)?timing.date:undefined
    timingForm({mode:'agent',brief:timing.brief},{...timing,date,needsTime},false,{ref,current})
  }
  function timingForm(goal,preset={},editing=false,draft){
    const agent=goal?.mode==='agent'?state.agent:null
    if(goal?.mode==='agent' && !canScheduleAgent()) return status('Check Agent settings before scheduling a task.',true)
    if(!goal || (!editing && !agent && !canSchedule(goal))) return status('Preview or finish this goal first.',true)
    const finished=editing && preset.status==='finished'
    modal(editing?'Edit schedule':agent?'Schedule Agent task':'Schedule goal',
      finished?'Choose a new start to reactivate this schedule.':editing?'Changes affect future runs only.'+(preset.status==='paused'?' This schedule will stay paused.':''):
        agent?'Each run starts a new chat with its own files. Keep the coordinator running.':
        'Check the destinations and start time. This schedule will keep its own copy of the plan.',(body,footer)=>{
      const name=input('text',editing?preset.name:agent && !draft?'':titleFor(goal),{maxLength:60})
      const nameField=field('Schedule name',name,'schedule-name')
      let prompt,target
      if(agent && !editing){
        prompt=area(goal.brief||'',2000,3,'Summarize machine availability and save a short report.')
        if(goal.brief && !draft) prompt.autofocus=true
        const choices=ownTargets().filter(d=>!draft || d.id===preset.target)
        target=select(choices.map(d=>[d.id,d.name]),draft?preset.target:'mac')
        target.disabled=!!draft
        body.append(field('Task',prompt,'schedule-prompt','Describe one task. Leave out secrets.'),
          div('auto-pair',nameField,field('Machine',target,'schedule-target',draft?'Fixed to the original machine.':'Online machines you own.')))
        name.placeholder='Weekly machine report'
      }else body.append(div('auto-preview',element('strong','',goal.brief),
        agent?detail('Machine · '+destination(goal.target)):stepList(goal,true)))
      let tz=preset.timeZone||zone,zoneWarning=''
      try{calendar(tz)}catch{
        zoneWarning='Your browser cannot display '+tz+'. Choose a supported time zone before saving.'
        tz='UTC'
      }
      const zones=[...new Set([tz,zone,'UTC',...(Intl.supportedValuesOf?.('timeZone')||[])])]
      const picker=select(zones.map(id=>[id,id===zone?id+' · Local':id]),tz)
      const local=calendar(tz)
      const raw=editing?preset.nextAt:preset.firstAt
      // The form displays minutes. Preserve finer precision from the saved
      // schedule on a rename, including the second occurrence of a fold.
      const original=Date.parse(raw),saved=Math.floor(original/60000)*60000
      const future=original>Date.now()
      const initial=local(future?raw:Math.ceil((Date.now()+3600000)/900000)*900000)
      let day=preset.needsTime && preset.date || initial.slice(0,10)
      if(Number.isInteger(preset.day) && preset.day>0 && preset.day<=7)
        day=calendarDay(day,(preset.day-weekday(day)+7)%7)
      const date=input('date',day)
      if(zoneWarning){
        picker.prepend(new Option('Choose a time zone',''))
        picker.value=''
      }
      const time=input('time',preset.needsTime || ((editing || draft) && !future)?'':initial.slice(11,16))
      const cadence=select(Object.entries(repeats),preset.cadence||'once')
      const minutes=input('number',String(preset.minutes||60),{min:'5',max:'10080',step:'1'})
      const intervalRow=field('Minutes between runs',minutes,'schedule-minutes','Between 5 minutes and 7 days.')
      const repeated=select([])
      const repeatedRow=field('This time occurs twice',repeated,'schedule-occurrence','Choose which occurrence starts the schedule.')
      const summary=div('auto-preview')
      summary.setAttribute('role','status')
      summary.setAttribute('aria-atomic','true')
      const {holder,toggle}=agent?{holder:div('auto-policy auto-agent'),toggle:input('checkbox','')}:policy(goal,editing?preset.autoRun===true:true)
      if(agent){
        const terms=text(agent.external?
          'Each run can send your task and tool results to this provider and incur charges, even while you’re offline. Machine actions always require review.':
          'Runs continue while you’re away. Machine actions always require review.')
        terms.id='schedule-terms'
        toggle.setAttribute('aria-describedby',terms.id)
        holder.append(agentSummary(agent),terms,element('label','auto-check',toggle,agent.external?
          'I authorize these Agent runs and any provider charges.':'Allow this task to use the model and tools above on this schedule.'))
        // A changed task, destination or cadence needs a fresh decision.
        body.addEventListener('input',event=>{if(event.target!==toggle) toggle.checked=false})
      }
      const save=submit(editing?(finished?'Save and reactivate':'Save changes'):'Create schedule')
      let blocked=false
      if(draft){
        currentForm.checkDraft=()=>{
          if(blocked) return false
          if(!canScheduleAgent() || state.agent.revision!==agent.revision){
            // Losing the provider does not remove the owner's access to their
            // text. Keep edits copyable without reviving an old consent.
            const moveFocus=[toggle,save].includes(document.activeElement)
            blocked=true
            toggle.disabled=save.disabled=true
            currentForm.querySelector('.auto-error').textContent='Agent settings changed or the provider is unavailable. Copy your edits before closing, then review the draft again.'
            if(moveFocus) prompt.focus()
          }else if(draft.current() && target.value===preset.target && ownTargets().some(d=>d.id===preset.target)) return true
          toggle.checked=false
          return false
        }
      }
      let lastPreview
      const update=()=>{
        minutes.disabled=intervalRow.hidden=cadence.value!=='interval'
        if(!picker.value){
          lastPreview=null
          summary.replaceChildren(text(zoneWarning))
          save.disabled=true
          return
        }
        const local=calendar(picker.value)
        date.min=local(Date.now()).slice(0,10)
        const wall=date.value+'T'+time.value
        const options=date.value && time.value?occurrences(wall,local):[]
        repeated.disabled=repeatedRow.hidden=options.length<2
        if(options.length!==repeated.length || options.some((ms,i)=>String(ms)!==repeated.options[i].value)){
          const selected=repeated.value
          repeated.replaceChildren(...options.map((ms,n)=>new Option((n?'Second':'First')+' · '+when(ms,'UTC')+' UTC',String(ms))))
          if(options.includes(Number(selected))) repeated.value=selected
          else if(options.includes(saved)) repeated.value=String(saved)
        }
        const selected=Number(repeated.value),first=selected===saved?original:selected
        const issues=!date.value || !time.value?'Choose a date and start time.':
          !options.length?'That time does not exist in this time zone. Choose another time.':
          first<=Date.now()?'Choose a future date and time.':
          !minutes.disabled && !minutes.validity.valid?'Enter an interval of 5 to 10,080 whole minutes.':''
        save.disabled=blocked || !!issues
        if(issues){
          lastPreview=null
          summary.replaceChildren(text(issues))
          return
        }
        const timing={firstAt:new Date(first).toISOString(),cadence:cadence.value,timeZone:picker.value,
          minutes:minutes.disabled?0:Number(minutes.value)}
        // A native picker can fire both input and change. Announce a valid preview only once.
        const key=JSON.stringify(timing)
        if(key===lastPreview) return timing
        try{
          summary.replaceChildren(...plannedRuns(timing,editing?preset:null))
          lastPreview=key
          return timing
        }catch{
          lastPreview=null
          summary.replaceChildren(text('Couldn’t calculate the planned runs. Check the start time and time zone.'))
          save.disabled=true
        }
      }
      for(const control of [date,time,picker,cadence,minutes,repeated]) control.oninput=control.onchange=update
      update()
      if(!nameField.parentElement) body.append(nameField)
      const hint=draft && !time.value && original<=Date.now()?'The suggested start has passed. Choose a new time.':null
      body.append(div('auto-pair',field('Start date',date,'schedule-date'),field('Start time',time,'schedule-time',hint)))
      const zoneField=field('Time zone',picker,'schedule-zone'),repeatField=field('Repeat',cadence,'schedule-repeat')
      if(agent) body.append(div('auto-pair',zoneField,repeatField),repeatedRow)
      else body.append(zoneField,repeatedRow,repeatField)
      body.append(intervalRow,summary,holder)
      footer.append(save)
      return ()=>{
        const timing=update()
        if(!timing) return
        if(!name.value.trim()) throw new Error('Name this schedule.')
        const op=editing?{op:'edit',id:preset.id}:agent?{op:'createAgent'}:{op:'create',goalId:goal.id}
        if(agent){
          if(draft){
            if(!currentForm.checkDraft()) throw new Error('This draft changed or its machine is offline. Refresh the chat and review the latest reply.')
            op.draft=draft.ref
          }
          if(!canScheduleAgent() || state.agent.revision!==agent.revision ||
            (editing && !state.schedules.some(s=>s.id===preset.id && JSON.stringify(s)===JSON.stringify(preset))))
            throw new Error('Agent settings or this schedule changed. Reopen the editor to review them.')
          if(!editing){
            op.target=target.value
            op.prompt=prompt.value.trim().replace(/^agent\s*:\s*/i,'')
            if(!op.prompt) throw new Error('Describe the task for Agent.')
            if(!ownTargets().some(d=>d.id===op.target)) throw new Error('Choose one of your online machines.')
          }
          if(!toggle.checked) throw new Error('Confirm the Agent runs and possible charges.')
          op.revision=agent.revision
          op.consent=true
          toggle.checked=false
        }else op.autoRun=toggle.checked
        perform('schedules',{...op,name:name.value.trim(),...timing},()=>{
          filters.schedules='all'
          paint()
          show('schedules',editing?preset.id:null)
          status(editing?'Schedule updated.':'Schedule created.')
        })
      }
    })
  }
  function scheduleAction(s,op){
    if(op==='run' && !checkRun()) return
    perform('schedules',{op,id:s.id},()=>{
      if(op==='run'){
        // Delivery and the next verified snapshot are separate requests.
        starting.add(s.id)
        paint()
      }
      if(op==='remove'){
        state.schedules=state.schedules.filter(item=>item.id!==s.id)
        paint()
      }
      status(({pause:'Schedule paused.',resume:'Schedule resumed.',remove:'Schedule deleted.',
        run:agentTask(s)?'Agent run started. Open its chat to follow progress.':'Run started. Follow its progress in Goals.'})[op])
    })
  }
  function checkRun(){
    const id=currentForm?.dataset.confirmRun
    if(!id || busy) return false
    const s=state.schedules.find(item=>item.id===id)
    if(s && !starting.has(id) && !activeRun(s) && canStart(s) && JSON.stringify(s)===currentForm.runSnapshot &&
      (!agentTask(s) || state.agent.revision===currentForm.agentRevision)) return true
    currentForm.querySelector('[type=submit]').disabled=true
    currentForm.querySelector('.auto-error').textContent='This schedule changed. Close this dialog and check the current run.'
    return false
  }
  function confirmRun(s){
    const message=s.cadence!=='once'?'This starts an extra run without changing the repeat time.':
      s.status==='finished'?'This starts another run. No future runs will be scheduled.':'This will use the one-time run.'
    const warning=agentTask(s)?' A new chat will use '+s.template.agent.name+' on '+destination(s.template.target)+'. Provider charges may apply.':''
    confirm('Run “'+s.name+'” now?',message+warning,'Run now',()=>scheduleAction(s,'run'))
    if(agentTask(s)) currentForm.agentRevision=state.agent?.revision
    currentForm.dataset.confirmRun=s.id
    currentForm.runSnapshot=JSON.stringify(s)
  }
  const canSkip=s=>state?.canSkipNext===true && s?.status==='active' && ['interval','daily','weekly','weekdays'].includes(s.cadence) &&
    Date.parse(s.nextAt)>Date.now()
  function confirmSkip(s){
    if(busy) return
    if(!canSkip(s)) return paint()
    const {id,name,nextAt,timeZone}=s
    let following
    try{following=schedulePreview({...s,firstAt:nextAt},s)[1]}
    catch{return status('Couldn’t verify the following slot. Check the schedule before skipping.',true)}
    const timing=item=>JSON.stringify([item.name,item.timeZone,item.firstAt,item.nextAt,item.cadence,item.minutes])
    const reviewed=timing(s)
    modal('Skip the next run?','Any run in progress is unaffected. The schedule will continue from the following slot.',(body,footer)=>{
      body.append(div('auto-preview',element('strong','',name),detail(timeZone),slotList([nextAt,following],timeZone,['Skip this slot','Following slot'])))
      const send=submit('Skip next run')
      footer.append(button('Cancel',close),send)
      const form=currentForm
      form.dataset.confirmSkip=id
      form.checkSkip=()=>{
        if(form!==currentForm || send.disabled) return false
        const latest=state.schedules.find(item=>item.id===id)
        if(canSkip(latest) && timing(latest)===reviewed) return true
        send.disabled=true
        form.querySelector('.auto-error').textContent='This schedule changed or the slot is due. Close this dialog and check the latest times.'
        return false
      }
      return ()=>{
        if(busy || !form.checkSkip()) return
        // A lost response is ambiguous. Require a fresh review even on failure.
        send.disabled=true
        perform('schedules',{op:'skip',id,expectedNextAt:nextAt,expectedFollowingAt:following},()=>status('Next slot skipped. The schedule remains active.'))
      }
    })
  }
  function runLabel(goal){
    if(goal.state!=='active') return goal.state==='review'?'Ready for review':goalLabels[goal.state]
    const jobId=goal.steps[goal.index]?.jobId
    const job=jobId && state.jobs.find(j=>j.id===jobId && j.from===state.self)
    if(job?.status==='pending') return job.accountRun || job.approvedUntil?'Waiting for device':'Waiting for approval'
    return 'Running'
  }
  function timingNotes(entry,timeZone){
    if(!entry) return []
    const notes=[]
    if(Date.parse(entry.at)-Date.parse(entry.scheduledAt)>60000)
      notes.push(detail('Scheduled for '+when(entry.scheduledAt,timeZone)))
    if(entry.skippedAt) notes.push(detail('Skipped '+when(entry.skippedAt,timeZone)+' while this run was unfinished.'))
    return notes
  }
  function runShortcut(goal,history=false){
    const label=history?'View run':goal.state==='review'?'Review run':'Open run'
    const b=button(label,()=>show('goals',goal.id),history?'quiet':terminal(goal)?'minor':'')
    b.dataset.run=goal.id
    return b
  }
  function runPanel(s,goal,entry){
    const step=goal.steps[goal.index]
    const at=entry?.at||goal.createdAt
    const title=div('auto-run-heading',pill(runLabel(goal),goal.state),
      at?detail((entry?.manual?'Manual run':'Started')+' · '+when(at,s.timeZone)):null)
    const body=div('auto-run-info',title)
    if(unfinished(goal) && step){
      const info=['Step '+(goal.index+1)+' of '+goal.steps.length,step.title,stepTarget(goal,step)]
      if(step.kind==='wait' && step.until) info.push('Resumes '+when(step.until,s.timeZone))
      body.append(text(info.join(' · ')))
    }
    if(goal.state==='blocked') body.append(detail(s.status==='active'?
      'Upcoming runs are skipped while this run is unfinished. Open it to retry or stop.':'Open this run to retry the step or stop it.'))
    body.append(...timingNotes(entry,s.timeZone))
    return div('auto-current '+goal.state,body,runShortcut(goal))
  }
  function chatShortcut(s,entry,history=false){
    const b=button('Open chat',()=>{
      if(schedules.contains(b)) openScheduled({scheduleId:s.id,id:entry.chatId,turnId:entry.id})
    },history?'quiet':'')
    b.dataset.run=entry.id
    b.setAttribute('aria-label','Open chat · '+s.name+' · '+when(entry.at,s.timeZone))
    return b
  }
  function chatLabel(s,entry){
    const t=agentTurn(s,entry)
    return t?.pending?'Waiting for review':t?.paused?'Paused':
      ({queued:'Queued',running:'Running',waiting:'Waiting',complete:'Complete',stopped:'Stopped',failed:'Needs attention'})[t?.state]||entry.result
  }
  function currentChat(s,entry){
    const turn=agentTurn(s,entry),tone=turn?.pending?'review':running(turn)?'active':turn?.state==='failed'?'blocked':''
    const info=div('auto-run-info',div('auto-run-heading',pill(chatLabel(s,entry),tone),
      detail((entry.manual?'Manual run':'Started')+' · '+when(entry.at,s.timeZone))),...timingNotes(entry,s.timeZone))
    const receipt=runReceipt(entry)
    if(receipt) info.append(detail(receipt))
    if(running(turn)) info.append(detail('Open the chat to follow progress, review actions or stop this run.'))
    return div('auto-current '+tone,info,chatShortcut(s,entry))
  }
  function scheduleCard(s){
    const active=s.status==='active',finished=s.status==='finished'
    const agent=agentTask(s)
    const history=s.history||[]
    const latest=agent?history.find(h=>h.id===s.lastGoalId && h.chatId):currentRun(s)
    const inFlight=activeRun(s)
    const template=s.template
    const plan=element('details','auto-plan',element('summary','',(agent?'Agent task':count(template.steps.length,'step'))+' · '+count(history.length,'recent run')),
      ...(agent?[text(template.brief),agentSummary(template.agent)]:[stepList(template,true)]))
    if(history.length){
      plan.append(element('strong','auto-log-title','Run history'))
      for(const run of history){
        const goal=!agent && findGoal(run.id),current=agent?run===latest:goal && goal===latest
        const receipt=agent && runReceipt(run)
        plan.append(div('auto-run',div('',detail((run.manual?'Manual · ':'')+when(run.at,s.timeZone)),
          element('span','',agent?chatLabel(s,run):goal?runLabel(goal):run.result),receipt?detail(receipt):null,...(current?[]:timingNotes(run,s.timeZone))),
          agent && run.chatId?chatShortcut(s,run,true):goal && !current?runShortcut(goal,true):null))
      }
    }
    const waiting=agent && active && s.waitingForChat===true
    const label=waiting?'Due · Waiting for a chat slot':active?(inFlight?'Next scheduled time':'Next run'):'Last start'
    const next=active?s.nextAt:finished && !latest?s.lastAt:null
    const card=element('article','auto-card',div('auto-bar',pill(scheduleLabels[s.status],s.status),detail(repeatLabel(s)+' · '+s.timeZone)),
      element('h2','',s.name),next?div('auto-when',element('strong','',label+' · '+when(next,s.timeZone)),
        s.timeZone!==zone?detail(when(next)+' your time'):null):null,
      s.skippedSlot?detail('Last skipped slot · '+when(s.skippedSlot,s.timeZone)+' · '+s.timeZone):null,
      text(agent?'Agent · '+destination(template.target)+' · '+template.agent.name:
        template.mode==='write'?'Writing · Results saved in Goals':s.autoRun?'Automatic for eligible steps on your machines':'Approval on the receiving machines'),
      agent && !canStart(s)?div('auto-current blocked',text(canScheduleAgent()?
        'Agent settings changed. Edit this schedule to review and authorize future runs.':
        'Scheduling is unavailable. Check Agent settings on the coordinator.')):null,
      latest?(agent?currentChat(s,latest):runPanel(s,latest,history.find(h=>h.id===latest.id))):s.lastResult?detail('Last result · '+s.lastResult):null,plan)
    card.dataset.id=s.id
    card.tabIndex=-1
    const buttons=actions()
    if(starting.has(s.id)) buttons.append(detail('Starting run…'))
    else if(!waiting && !inFlight && canStart(s)) buttons.append(button('Run now',()=>confirmRun(s),latest?.state==='review'?'minor':''))
    if(canSkip(s)) buttons.append(button('Skip next',()=>confirmSkip(s)))
    if(!finished && (active || canStart(s))) buttons.append(button(active?'Pause':'Resume',()=>scheduleAction(s,active?'pause':'resume')))
    if(!agent || canScheduleAgent()) buttons.append(button('Edit',()=>timingForm(template,s,true)))
    buttons.append(button('Delete',()=>confirm('Delete this schedule?','Future runs and schedule history will be removed. Any current run can still finish.','Delete schedule',()=>scheduleAction(s,'remove'),true),'auto-danger'))
    card.append(buttons)
    return card
  }

  function show(page,id){
    const host=page==='goals'?goals:schedules
    const index=id?state[page].findIndex(item=>item.id===id):-1
    if(filters[page]!=='all' || index>=limits[page]){
      filters[page]='all'
      limits[page]=Math.max(limits[page],index+1)
      paint()
    }
    go(page)
    const card=[...host.querySelectorAll('article[data-id]')].find(el=>el.dataset.id===id)
    const focus=card||host.querySelector('h1')
    if(card) card.querySelector('.auto-plan').open=true
    focus?.focus({preventScroll:true})
    focus?.scrollIntoView({block:'start'})
  }
  function restoreFocus(host,old){
    const before=old.closest('article[data-id]')
    const card=before && [...host.querySelectorAll('article[data-id]')].find(el=>el.dataset.id===before.dataset.id)
    let replacement
    if(before && card){
      if(old===before) replacement=card
      else if(old.dataset.run) replacement=[...card.querySelectorAll('[data-run]')].find(el=>el.dataset.run===old.dataset.run &&
        (!el.closest('details')===!old.closest('details')))
      else if(old.matches('summary,input')){
        const controls=el=>[...el.querySelectorAll(old.localName)]
        replacement=controls(card)[controls(before).indexOf(old)]
      }else{
        const matching=el=>[...el.querySelectorAll('button')].filter(button=>button.textContent===old.textContent)
        replacement=matching(card)[matching(before).indexOf(old)]
      }
      if(!replacement?.getClientRects().length) replacement=card
    }else if(!before){
      if(old.dataset.filter) replacement=[...host.querySelectorAll('[data-filter]')].find(el=>el.dataset.filter===old.dataset.filter)
      else if(old.id) replacement=document.getElementById(old.id)
      else replacement=[...host.querySelectorAll('button')].find(el=>el.textContent===old.textContent)
    }
    ;(replacement||host.querySelector('h1')).focus({preventScroll:true})
  }
  function page(host,name,rows){
    const isGoal=name==='goals'
    const heading=element('h1','',isGoal?'Goals':'Schedules')
    heading.tabIndex=-1
    const newButton=button(isGoal?'New goal':'New schedule',isGoal?()=>newPlan():addSchedule,'')
    newButton.id=isGoal?'new-goal':'new-schedule'
    const addAgent=!isGoal && canScheduleAgent()?button('Schedule Agent task',()=>timingForm({mode:'agent'})):null
    if(addAgent){
      addAgent.id='schedule-agent'
      addAgent.setAttribute('aria-label',addAgent.textContent)
      addAgent.setAttribute('aria-haspopup','dialog')
    }
    const intro=div('page-title',heading,addAgent?actions(addAgent,newButton):newButton)
    const description=text(isGoal?'Preview a plan, check the destination for each step and follow the results.':
      'Keep the coordinator running. After sleep, Luma catches up once and skips overlapping runs.')
    const content=div('auto-list')
    const controls=div('auto-filters')
    const options=isGoal?[['all','All'],['open','Open'],['review','For review'],['closed','Finished']]:
      [['all','All'],...Object.entries(scheduleLabels)]
    const matches=(item,value)=>value==='all' || (isGoal?
      (value==='open'?!terminal(item) && item.state!=='review':value==='closed'?terminal(item):item.state===value):item.status===value)
    for(const [value,label] of options){
      const b=button(label+' · '+rows.filter(item=>matches(item,value)).length,()=>{
        filters[name]=value
        limits[name]=12
        paint()
      },'auto-chip')
      b.dataset.filter=value
      b.setAttribute('aria-pressed',String(filters[name]===value))
      controls.append(b)
    }
    const list=rows.filter(item=>matches(item,filters[name]))
    const original=new Map([...host.querySelectorAll('article[data-id]')].map(node=>[node.dataset.id,node]))
    for(const data of list.slice(0,limits[name])){
      const card=isGoal?goalCard(data):scheduleCard(data)
      const previous=original.get(data.id)
      if(previous){
        const details=previous.querySelectorAll('details')
        card.querySelectorAll('details').forEach((next,n)=>{
          if(details[n]) next.open=details[n].open
        })
        const option=card.querySelector('input[type=checkbox]'),prior=previous.querySelector('input[type=checkbox]')
        if(prior && option) option.checked=prior.checked
      }
      content.append(card)
    }
    if(list.length>limits[name]) content.append(button('Show more',()=>{
      limits[name]+=12
      paint()
    }))
    if(!list.length){
      const empty=div('auto-empty')
      if(!rows.length){
        empty.append(element('h2','',isGoal?'Start with a simple plan':'Pick a plan and a time'),
          text(isGoal?'Try a 25 minute focus timer or combine several actions in a routine.':
            addAgent?'Start a fresh Agent chat on each run or schedule a goal, action or routine. Choose a single run or a repeat pattern.':
            'Schedule one action, a multi-step routine or an existing goal. Choose a single run or a repeat pattern.'))
        if(!isGoal && state.goals.length) empty.append(button('View goals',()=>show('goals')))
      }else empty.append(text('Nothing in this view yet.'),button('Show all',()=>show(name)))
      content.append(empty)
    }
    const focus=document.activeElement
    const restore=host.contains(focus)
    host.replaceChildren(intro,description,...(rows.length?[controls]:[]),content)
    if(restore) restoreFocus(host,focus)
  }
  function paint(){
    if(!state) return
    clearTimeout(skipTimer)
    const deadline=Math.min(...state.schedules.filter(canSkip).map(s=>Date.parse(s.nextAt)))
    if(Number.isFinite(deadline)) skipTimer=setTimeout(paint,Math.min(2147483647,deadline-Date.now()+1))
    currentForm?.checkSkip?.()
    page(goals,'goals',state.goals)
    page(schedules,'schedules',state.schedules)
  }
  function render(next){
    if(state && (state.self!==next.self || state.accountId!==next.account?.id)) reset()
    const mine=item=>item.owner===next.self
    const owner=next.account?.role==='owner'
    const scheduledTurns=owner?(next.chatSessions||[]).filter(t=>t.scheduleId && (!t.self || t.self===next.self) &&
      (!t.accountId || t.accountId===next.account.id)).map(({chatId,turnId,state,scheduleId,agent})=>
        ({chatId,turnId,state,scheduleId,pending:!!agent?.pending,paused:!!agent?.paused})):[]
    state={self:next.self,accountId:next.account?.id,devices:next.devices||[],goals:(next.goals||[]).filter(mine),
      schedules:(next.schedules||[]).filter(s=>mine(s) && (owner || !agentTask(s))),agent:owner?next.agent:null,scheduledTurns,
      jobs:next.jobs||[],destinations:next.destinations||[],canThink:next.canThink===true,canAutoRun:next.canAutoRun===true,
      canSkipNext:next.canSkipNext===true,unattended:next.unattended}
    if(currentForm?.checkDraft){
      if(!owner || state.accountId!=='owner' || state.agent?.canConfigure!==true || state.agent.canSchedule!==true) close()
      else if(!busy) currentForm.checkDraft()
    }
    const signature=JSON.stringify({...state,
      devices:state.devices.map(({id,name,shared,accountName,platform,online,capabilities})=>[id,name,shared,accountName,platform,online,capabilities]),
      jobs:state.jobs.map(({id,from,status,accountRun,approvedUntil})=>[id,from,status,accountRun,!!approvedUntil])})
    if(snapshot===signature && !starting.size) return
    starting.clear()
    if(currentForm?.dataset.confirmRun) checkRun()
    snapshot=signature
    paint()
  }
  function review(goal,timing){
    if(!state || !goal || goal.owner!==state.self) return
    const index=state.goals.findIndex(g=>g.id===goal.id)
    if(index>=0) state.goals[index]=goal
    else state.goals.unshift(goal)
    paint()
    if(timing){
      show('schedules')
      timingForm(goal,timing)
    }else show('goals',goal.id)
  }
  function reset(){
    version++
    clearTimeout(skipTimer)
    busy=false
    state=null
    snapshot=''
    starting.clear()
    filters.goals=filters.schedules='all'
    limits.goals=limits.schedules=12
    close()
    goals.replaceChildren()
    schedules.replaceChildren()
  }
  function locate(kind,id){
    const page=kind==='goal'?'goals':kind==='schedule'?'schedules':''
    if(!page || !state?.[page].some(row=>row.id===id)) return false
    show(page,id)
    return true
  }
  return {render,reset,review,reviewDraft,locate,fromNote,canScheduleAgent}
}
