// The workspace controller owns sessions and delivery. This view owns no credentials.
import {calendar,occurrences,schedulePreview} from '/schedule-time.js'
import {runReceipt} from '/usage-report.js'
import {goalProviderPicker} from '/agent-routing.js'
import {linkedAutomation,libraryHeader,libraryBlank} from '/sidebar.js'
import {workflowPicker,mentionField,markReferences,promptLimit,referencePrompt} from '/workflows.js'

const element=(tag,cls,...children)=>{
  const node=document.createElement(tag)
  if(cls) node.className=cls
  node.append(...children.filter(child=>child!=null))
  return node
}
const div=(cls,...children)=>element('div',cls,...children)
const text=value=>element('p','auto-copy',value)
function marked(node){
  markReferences(node)
  return node
}
const taskText=value=>value.trim().replace(/^agent\s*:\s*/i,'').trim()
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
const goalLabels={active:'In progress',blocked:'Needs attention',complete:'Complete',cancelled:'Stopped'}
const scheduleLabels={active:'Active',paused:'Paused',finished:'No future runs'}
const repeats={once:'Once',daily:'Every day',weekdays:'Weekdays',weekly:'Every week',interval:'At an interval'}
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
const titleFor=goal=>concise(goal.brief?.split('\n\nLuma references\n',1)[0]).slice(0,60).trim()
const terminal=goal=>['complete','cancelled'].includes(goal.state)
const boundMachine=goal=>goal.target && referencePrompt(goal.brief) && /@Machine\[[^\]\r\n]+\] →\n/u.test(goal.brief)
const agentTask=s=>s.template?.mode==='agent'
const running=turn=>['queued','running','waiting'].includes(turn?.state)
function agentSummary(agent){
  return div('auto-agent-summary',element('strong','',agent.name),detail(agent.external?'External provider':'Local provider'))
}
function scheduleDisclosure(agent,save){
  const terms=text('Saving authorizes these runs even while you’re offline. Eligible instructions run automatically on the selected machine. Other actions need review.'+
    (agent.external?' Your prompt and tool results may go to this provider. Charges may apply.':''))
  terms.id='auto-terms'
  save.setAttribute('aria-describedby',terms.id)
  return div('auto-policy auto-agent',agentSummary(agent),terms)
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

export function automations({task,run,go,status,openScheduled,references}){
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
  const agentTurn=(s,entry)=>entry && state.scheduledTurns.find(t=>t.scheduleId===s.id && t.chatId===entry.chatId && t.turnId===entry.id)
  const activeRun=s=>state.scheduledTurns.some(t=>t.scheduleId===s.id && running(t))
  const canUseAgent=()=>state?.agent?.enabled===true && state.agent.canConfigure===true && !!state.agent.revision
  const canScheduleAgent=()=>canUseAgent() && state.agent.canSchedule===true
  const canStart=s=>canScheduleAgent() && !s.needsConsent
  const machines=()=>state.devices.filter(d=>d.platform!=='web' && d.shared===false && d.accountId===state.accountId)
  const ownTargets=()=>machines().filter(d=>d.online)
  const destination=id=>{
    const d=machines().find(d=>d.id===id)
    return d?d.name+(d.online?'':' · Offline'):'Unavailable machine'
  }
  function targetPicker(preferred=state.coordinatorId,fixed=false){
    const choices=ownTargets().filter(d=>!fixed || d.id===preferred).map(d=>[d.id,d.name])
    if(!choices.some(([id])=>id===preferred)) choices.unshift(['','Choose an online machine'])
    const picker=select(choices,preferred)
    picker.disabled=fixed
    return picker
  }
  function addMentions(control,save,machine){
    const form=currentForm
    control.maxLength=promptLimit(control.value)
    const mentions=form.mentions=mentionField(control,{references,machine})
    const error=detail('')
    error.id=control.id+'-reference-error'
    error.setAttribute('role','status')
    control.after(mentions.element,error)
    const help=control.getAttribute('aria-describedby')
    control.setAttribute('aria-describedby',[help,error.id].filter(Boolean).join(' '))
    form.readPrompt=()=>{
      const expanded=mentions.read()
      const limit=promptLimit(expanded)
      if(expanded.length>limit || control.value.length>control.maxLength)
        throw new Error(limit>2000?'Shorten the task to 10,000 characters including references.':'Shorten the task to 2,000 characters.')
      return taskText(expanded)
    }
    function validate(){
      if(form!==currentForm || busy || form.blocked) return
      let message=''
      try{form.readPrompt()}catch(e){message=e.message||'Check the references in the task.'}
      if(error.textContent!==message) error.textContent=message
      error.hidden=!message
      control.setAttribute('aria-invalid',String(!!message))
      form.invalidPrompt=!!message
      save.disabled=!!(form.invalidPrompt || form.invalidTiming || form.goalReady && !form.goalReady())
    }
    control.addEventListener('input',validate)
    machine.addEventListener('change',validate)
    form.refreshMentions=()=>{mentions.refresh();validate()}
    validate()
  }
  function close(){
    currentForm?.mentions?.dispose()
    currentForm?.providers?.dispose()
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
    currentForm?.mentions?.dispose()
    currentForm?.providers?.dispose()
    currentForm=form
    const attempt=build(contents,footer)
    form.onsubmit=event=>{
      event.preventDefault()
      if(form!==currentForm || busy) return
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
        if(token!==version || (form && form!==currentForm)) return
        try{
          if(form?.checkDraft && !form.checkDraft()) throw new Error(form.querySelector('.auto-error').textContent || 'Review the task and machine again.')
          // run() rechecks the signed-in session asynchronously. Send only
          // the prompt the user saw and confirmed in this exact form.
          if(form?.readPrompt){
            form.mentions.refresh()
            if(form.readPrompt()!==(type==='goals'?data.brief:data.prompt))
              throw new Error('The task changed. Review the references before saving.')
          }
          if(form?.providers){
            const selection=form.providers.read()
            if(!selection || selection.provider!==data.provider || selection.providerRevision!==data.providerRevision ||
              form.querySelector('#goal-device').value!==data.target)
              throw new Error('The machine or provider changed. Review the goal before starting.')
          }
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
  function goalAction(goal,op){
    const latest=findGoal(goal.id)
    if(!latest || latest.turnId!==goal.turnId || latest.state!==goal.state) throw new Error('This goal changed. Review it again.')
    perform('goals',{op,id:goal.id},({goal:next})=>{
      if(op==='remove'){
        state.goals=state.goals.filter(g=>g.id!==goal.id)
        paint()
        status('Goal deleted.')
      }else if(next) review(next)
    })
  }
  function goalCard(goal){
    const step=goal.steps?.[0]
    const card=element('article','auto-card',div('auto-bar',pill(goalLabels[goal.state],goal.state),
      detail([destination(goal.currentTarget||goal.target),goal.createdAt && when(goal.createdAt)].filter(Boolean).join(' · '))),
      marked(element('h2','',titleFor(goal))))
    card.dataset.id=goal.id
    card.tabIndex=-1
    if(titleFor(goal)!==goal.brief) card.append(element('details','auto-plan',element('summary','','Full prompt'),marked(text(goal.brief))))
    if(step?.detail || step?.title) card.append(text(step.detail||step.title))
    const buttons=actions()
    if(goal.chatId && goal.turnId) buttons.append(button('View chat',()=>{
      if(goals.contains(card)) openScheduled({id:goal.chatId,turnId:goal.turnId,agentGoalId:goal.id})
    },''))
    if(goal.state!=='active' && canUseAgent()) buttons.append(button('Use again',()=>{if(goals.contains(card)) newGoal(goal)}))
    if(canScheduleAgent()) buttons.append(button('Schedule again',()=>{if(goals.contains(card)) timingForm(goal)}))
    buttons.append(goal.state==='active'?
      button('Stop goal',()=>confirm('Stop this goal?','Actions already running can still finish.','Stop goal',()=>goalAction(goal,'cancel'),true),'auto-danger'):
      button('Delete',()=>confirm('Delete this goal?','Existing schedules keep their own prompts.','Delete goal',()=>goalAction(goal,'remove'),true),'auto-danger'))
    card.append(buttons)
    return card
  }
  function fromNote(kind,value){
    if(busy || !state || state.accountId!=='owner' || document.querySelector('dialog[open]'))
      throw new Error('Finish the current review and reopen the task in Notes.')
    if(!value || !['goal','schedule'].includes(kind)) throw new Error('Choose an open task and enter the task text.')
    if(value.length>2000) throw new Error('Shorten this task to 2,000 characters.')
    if(!canUseAgent() || (kind==='schedule' && !canScheduleAgent())) throw new Error('Check Luma intelligence before planning this task.')
    if(kind==='schedule') timingForm({brief:value})
    else newGoal({brief:value})
    return dialog.open
  }
  function guardProvider(agent,save,focus,scheduled,valid=()=>true){
    const form=currentForm
    form.scheduled=scheduled
    form.checkDraft=()=>{
      if(form.blocked) return false
      if((scheduled?canScheduleAgent():canUseAgent()) && state.agent.revision===agent.revision) return valid()
      form.blocked=true
      if(document.activeElement===save) focus.focus()
      save.disabled=true
      form.querySelector('.auto-error').textContent='Luma intelligence settings changed or the provider is unavailable. Copy your edits before closing, then review the task again.'
      return false
    }
  }
  function newGoal(goal={}){
    if(!canUseAgent()) return status('Check Luma intelligence before starting a goal.',true)
    const agent={...state.agent}
    const repeatMachine=boundMachine(goal)
    if(goal.target && goal.target!==state.self && !ownTargets().some(d=>d.id===goal.target))
      return status('Reconnect the original machine before starting this goal again.',true)
    modal('New goal','Describe the result you want.',(body,footer)=>{
      const brief=area(goal.brief||'',2000,4,'Compare the latest reports and save a summary.')
      brief.autofocus=true
      const target=targetPicker(goal.target===state.self?undefined:goal.target,repeatMachine)
      const start=submit('Start goal'),picker=element('select'),terms=text('')
      terms.id='goal-disclosure'
      start.setAttribute('aria-describedby',terms.id)
      body.append(workflowPicker(state.workflows,brief),field('Goal',brief,'goal-brief'),
        field('Machine',target,'goal-device',repeatMachine?'Fixed to the original machine.':null),
        field('AI provider',picker,'goal-provider'),
        div('auto-policy auto-agent',terms))
      footer.append(start)
      addMentions(brief,start,target)
      const form=currentForm
      const valid=()=>ownTargets().some(d=>d.id===target.value) && (!repeatMachine || target.value===goal.target)
      const providers=form.providers=goalProviderPicker({target,picker,terms,preferred:goal.provider,coordinator:state.coordinatorId,
        discover:(data,signal)=>task('agent',data,undefined,signal),
        changed:()=>{start.disabled=!!(form.blocked || form.invalidPrompt || !form.goalReady())}})
      form.goalReady=()=>brief.value.trim() && valid() && providers.read()
      providers.load()
      guardProvider(agent,start,brief,false,()=>{
        if(valid()) return true
        start.disabled=true
        form.querySelector('.auto-error').textContent='Choose an online machine.'
        return false
      })
      let request
      return ()=>{
        const prompt=form.readPrompt()
        if(!prompt) throw new Error('Describe the goal in up to 2,000 characters.')
        if(!valid()) throw new Error('Choose one of your online machines.')
        if(!form.checkDraft()) return
        // Reuse the request ID if a response was lost and the owner retries the same task.
        const selection=providers.read()
        if(!selection) throw new Error('Choose an available provider on this machine.')
        if(request?.brief!==prompt || request.target!==target.value || request.provider!==selection.provider ||
          request.providerRevision!==selection.providerRevision)
          request={op:'createAgent',brief:prompt,target:target.value,revision:agent.revision,requestId:crypto.randomUUID(),...selection}
        perform('goals',request,({goal})=>review(goal))
      }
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
  function timingForm(goal={},preset={},editing=false,draft){
    if(!canScheduleAgent()) return status('Check Luma intelligence before scheduling a task.',true)
    const agent={...state.agent}
    const finished=editing && preset.status==='finished'
    // An expanded machine reference belongs to the original device ID.
    // Do not resolve a saved name against another machine on repeat.
    const repeatMachine=!editing && !draft && boundMachine(goal)
    if(repeatMachine && !ownTargets().some(d=>d.id===goal.target))
      return status('Reconnect the original machine before scheduling this task.',true)
    modal(editing?'Edit schedule':'New schedule',
      finished?'Choose a new start to reactivate this schedule.':editing?'Changes affect future runs only.'+(preset.status==='paused'?' This schedule will stay paused.':''):
        'Each run starts a new Agent chat. Keep the coordinator running.',(body,footer)=>{
      const name=input('text',editing?preset.name:'',{maxLength:60,required:editing,placeholder:'Use the task title'})
      const nameField=field(editing?'Schedule name':'Name (optional)',name,'schedule-name')
      let prompt,target
      if(!editing){
        prompt=area(goal.brief||'',2000,3,'Summarize machine availability and save a short report.')
        prompt.autofocus=true
        target=targetPicker(draft?preset.target:goal.target===state.self?undefined:goal.target,!!draft || repeatMachine)
        if(!draft) body.append(workflowPicker(state.workflows,prompt))
        body.append(field('Task',prompt,'schedule-prompt','Leave out secrets.'),
          div('auto-pair',nameField,field('Machine',target,'schedule-target',draft||repeatMachine?'Fixed to the original machine.':null)))
      }else body.append(div('auto-preview',marked(element('strong','',goal.brief)),detail('Machine · '+destination(goal.target))))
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
      const save=submit(editing?(finished?'Save and reactivate':'Save changes'):'Create schedule')
      const form=currentForm
      // Preserve the reviewed text for existing schedules and chat drafts.
      if(!editing && !draft) addMentions(prompt,save,target)
      guardProvider(agent,save,prompt||name,true,()=>editing?state.schedules.some(s=>s.id===preset.id && JSON.stringify(s)===JSON.stringify(preset)):
        (!draft || (draft.current() && target.value===preset.target)) &&
        (!repeatMachine || target.value===goal.target) && ownTargets().some(d=>d.id===target.value))
      let lastPreview
      const update=()=>{
        minutes.disabled=intervalRow.hidden=cadence.value!=='interval'
        form.invalidTiming=true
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
        save.disabled=!!(form.blocked || form.invalidPrompt || issues)
        if(issues){
          lastPreview=null
          summary.replaceChildren(text(issues))
          return
        }
        const timing={firstAt:new Date(first).toISOString(),cadence:cadence.value,timeZone:picker.value,
          minutes:minutes.disabled?0:Number(minutes.value)}
        // A native picker can fire both input and change. Announce a valid preview only once.
        const key=JSON.stringify(timing)
        try{
          if(key!==lastPreview) summary.replaceChildren(...plannedRuns(timing,editing?preset:null))
          lastPreview=key
          form.invalidTiming=false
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
      body.append(div('auto-pair',zoneField,repeatField),repeatedRow,intervalRow,summary,scheduleDisclosure(agent,save))
      footer.append(save)
      return ()=>{
        const timing=update()
        if(!timing) return
        if(!form.checkDraft()){
          if(form.blocked) return
          throw new Error(draft?'This draft changed or its machine is offline. Refresh the chat and review the latest reply.':
            editing?'This schedule changed. Reopen the editor to review it.':'Choose one of your online machines.')
        }
        const op=editing?{op:'edit',id:preset.id}:{op:'createAgent',target:target.value,prompt:draft?taskText(prompt.value):form.readPrompt()}
        if(!editing && (!op.prompt || draft && op.prompt.length>2000)) throw new Error('Describe the task in up to 2,000 characters.')
        if(editing && !name.value.trim()) throw new Error('Name this schedule.')
        if(draft) op.draft=draft.ref
        perform('schedules',{...op,name:name.value.trim()||titleFor({brief:taskText(prompt.value)}),...timing,revision:agent.revision,consent:true,useDevicePolicy:true},()=>{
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
        run:'Agent run started. Open its chat to follow progress.'})[op])
    })
  }
  function checkRun(){
    const id=currentForm?.dataset.confirmRun
    if(!id || busy) return false
    const s=state.schedules.find(item=>item.id===id)
    if(s && !starting.has(id) && !activeRun(s) && canStart(s) && JSON.stringify(s)===currentForm.runSnapshot &&
      state.agent.revision===currentForm.agentRevision) return true
    currentForm.querySelector('[type=submit]').disabled=true
    currentForm.querySelector('.auto-error').textContent='This schedule changed. Close this dialog and check the current run.'
    return false
  }
  function confirmRun(s){
    const message=s.cadence!=='once'?'This starts an extra run without changing the repeat time.':
      s.status==='finished'?'This starts another run. No future runs will be scheduled.':'This will use the one-time run.'
    const warning=' A new chat will use '+s.template.agent.name+' on '+destination(s.template.target)+'.'+(s.template.agent.external?' Provider charges may apply.':'')
    confirm('Run “'+s.name+'” now?',message+warning,'Run now',()=>scheduleAction(s,'run'))
    currentForm.agentRevision=state.agent?.revision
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
      body.append(div('auto-preview',marked(element('strong','',name)),detail(timeZone),slotList([nextAt,following],timeZone,['Skip this slot','Following slot'])))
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
  function timingNotes(entry,timeZone){
    if(!entry) return []
    const notes=[]
    if(Date.parse(entry.at)-Date.parse(entry.scheduledAt)>60000)
      notes.push(detail('Scheduled for '+when(entry.scheduledAt,timeZone)))
    if(entry.skippedAt) notes.push(detail('Skipped '+when(entry.skippedAt,timeZone)+' while this run was unfinished.'))
    return notes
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
    const history=s.history||[]
    const latest=history.find(h=>h.id===s.lastGoalId && h.chatId)
    const inFlight=activeRun(s)
    const template=s.template
    const plan=element('details','auto-plan',element('summary','','Agent task · '+count(history.length,'recent run')),
      marked(text(template.brief)),agentSummary(template.agent))
    if(history.length){
      plan.append(element('strong','auto-log-title','Run history'))
      for(const run of history){
        const receipt=runReceipt(run)
        plan.append(div('auto-run',div('',detail((run.manual?'Manual · ':'')+when(run.at,s.timeZone)),
          element('span','',chatLabel(s,run)),receipt?detail(receipt):null,...(run===latest?[]:timingNotes(run,s.timeZone))),
          run.chatId?chatShortcut(s,run,true):null))
      }
    }
    const waiting=active && s.waitingForChat===true
    const label=waiting?'Due · Waiting for a chat slot':active?(inFlight?'Next scheduled time':'Next run'):'Last start'
    const next=active?s.nextAt:finished && !latest?s.lastAt:null
    const card=element('article','auto-card',div('auto-bar',pill(scheduleLabels[s.status],s.status),detail(repeatLabel(s)+' · '+s.timeZone)),
      marked(element('h2','',s.name)),next?div('auto-when',element('strong','',label+' · '+when(next,s.timeZone)),
        s.timeZone!==zone?detail(when(next)+' your time'):null):null,
      s.skippedSlot?detail('Last skipped slot · '+when(s.skippedSlot,s.timeZone)+' · '+s.timeZone):null,
      text('Agent · '+destination(template.target)+' · '+template.agent.name),
      !canStart(s)?div('auto-current blocked',text(canScheduleAgent()?
        'Luma intelligence settings changed. Edit this schedule to review and authorize future runs.':
        'Scheduling is unavailable. Check Luma intelligence on the coordinator.')):null,
      latest?currentChat(s,latest):s.lastResult?detail('Last result · '+s.lastResult):null,plan)
    card.dataset.id=s.id
    card.tabIndex=-1
    const buttons=actions()
    if(starting.has(s.id)) buttons.append(detail('Starting run…'))
    else if(!waiting && !inFlight && canStart(s)) buttons.append(button('Run now',()=>confirmRun(s),latest?.state==='review'?'minor':''))
    if(canSkip(s)) buttons.append(button('Skip next',()=>confirmSkip(s)))
    if(!finished && (active || canStart(s))) buttons.append(button(active?'Pause':'Resume',()=>scheduleAction(s,active?'pause':'resume')))
    if(canScheduleAgent()) buttons.append(button('Edit',()=>timingForm(template,s,true)))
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
    if(card && page==='schedules') card.querySelector('.auto-plan').open=true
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
    const create=isGoal?()=>newGoal():()=>timingForm()
    const canCreate=state.owner && (isGoal?canUseAgent():canScheduleAgent())
    const shared=state.linkedWork?.[name]||[]
    const intro=libraryHeader(name,state.owner?create:null)
    intro.firstElementChild.tabIndex=-1
    if(state.owner){
      const newButton=intro.lastElementChild
      newButton.id=isGoal?'new-goal':'new-schedule'
      newButton.disabled=!canCreate
    }
    const description=element('p','library-info',!state.owner?'Only the Constellation owner can start Agent tasks.':!canCreate?
      'Check Luma intelligence on the coordinator to start tasks here.':isGoal?
      'Give Agent a goal and follow its progress in chat.':'Keep the coordinator running. After sleep, Luma catches up once and skips overlapping runs.')
    description.hidden=canCreate && isGoal && !rows.length
    const content=div('auto-list')
    const controls=div('auto-filters')
    const options=isGoal?[['all','All'],['active','In progress'],['blocked','Needs attention'],['closed','Finished']]:
      [['all','All'],...Object.entries(scheduleLabels)]
    const matches=(item,value)=>value==='all' || (isGoal?(value==='closed'?terminal(item):item.state===value):item.status===value)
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
      }
      content.append(card)
    }
    if(list.length>limits[name]) content.append(button('Show more',()=>{
      limits[name]+=12
      paint()
    }))
    if(!rows.length && !shared.length && canCreate) content.append(libraryBlank(name,create))
    else if(rows.length && !list.length)
      content.append(div('auto-empty',text('Nothing in this view yet.'),button('Show all',()=>show(name))))
    const focus=document.activeElement
    const restore=host.contains(focus)
    host.replaceChildren(intro,description,...(rows.length?[controls]:[]),content)
    if(shared.length) host.append(linkedAutomation(name,shared,'app'))
    else if(!rows.length && canCreate && !isGoal) content.firstChild.append(description)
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
    const owner=next.account?.role==='owner' && next.account.id==='owner'
    if(state && (state.self!==next.self || state.accountId!==next.account?.id || state.owner!==owner)) reset()
    const mine=item=>item.owner===next.self
    const scheduledTurns=owner?(next.chatSessions||[]).filter(t=>t.scheduleId && (!t.self || t.self===next.self) &&
      (!t.accountId || t.accountId===next.account.id)).map(({chatId,turnId,state,scheduleId,agent})=>
        ({chatId,turnId,state,scheduleId,pending:!!agent?.pending,paused:!!agent?.paused})):[]
    state={self:next.self,owner,accountId:next.account?.id,devices:next.devices||[],coordinatorId:next.pool?.coordinatorId||'mac',
      linkedWork:owner?next.linkedWork:undefined,
      goals:owner?(next.goals||[]).filter(g=>mine(g) && g.mode==='agent'):[],
      schedules:owner?(next.schedules||[]).filter(s=>mine(s) && agentTask(s)):[],agent:owner?next.agent:null,scheduledTurns,
      canSkipNext:next.canSkipNext===true,workflows:owner?next.workflows||[]:[]}
    if(currentForm?.checkDraft){
      if(!owner || state.agent?.canConfigure!==true || (currentForm.scheduled && state.agent.canSchedule!==true)) close()
      else if(!busy && currentForm.checkDraft()) currentForm.refreshMentions?.()
    }
    const signature=JSON.stringify({...state,devices:state.devices.map(({id,name,shared,accountId,platform,online})=>[id,name,shared,accountId,platform,online])})
    if(snapshot===signature && !starting.size) return
    starting.clear()
    if(currentForm?.dataset.confirmRun) checkRun()
    snapshot=signature
    paint()
  }
  function review(goal,timing){
    if(!state?.owner || !goal || goal.owner!==state.self) return
    if(timing){
      show('schedules')
      return timingForm(goal,timing)
    }
    if(goal.mode!=='agent') return newGoal(goal)
    const index=state.goals.findIndex(g=>g.id===goal.id)
    if(index>=0) state.goals[index]=goal
    else state.goals.unshift(goal)
    paint()
    show('goals',goal.id)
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
