// Both the current run and the schedule preview must describe the same consent.
export function localRunMode(goal,unattended){
  if(goal.mode!=='routine') return 'review'
  const actions=goal.steps.filter(s=>s.kind==='action')
  if(!actions.length || !actions.every(s=>(s.target||goal.target)==='mac' && unattended.includes(s.action))) return 'review'
  return actions.every(s=>['note','timer'].includes(s.action))?'simple':'optional'
}
// Keep calendar controls in the viewer's local zone. The coordinator persists the zone and UTC anchor.
export function schedulesPanel({state,button,small,esc,icon,modal,confirmModal,close,post,toast,$,listTitle,when,deviceName,navigate,goalForm}) {
  const cadences={once:'Once',daily:'Every day',weekdays:'Weekdays',weekly:'Every week',interval:'At an interval'}
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone
  const available=g=>['planned','complete','review'].includes(g.state)
  const localDate=date=>new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16)
  const nameOf=g=>g.brief.replace(/\s+/g,' ').slice(0,60).trim()
  const desc=s=>s.cadence==='interval'?'Every '+s.minutes+' min':cadences[s.cadence]
  const steps=g=>g.steps.map(step=>`<div class="plan-line">${icon('CircleCheck')}<span>${esc(step.title)}</span><span class="meta">${step.kind==='wait'?'Coordinator':deviceName(step.target||g.target)}</span></div>`).join('')
  function render(){
    const data=state()
    return listTitle('Schedules',button('sched-add',icon('Plus')+'New schedule','primary'))+
      `<section class="intro-panel"><div class="row">${icon('CalendarClock')}<strong>${data.schedules.length?data.schedules.filter(s=>s.status==='active').length+' active':'Make a goal repeat'}</strong></div>
      <p>Keep the coordinator running. After sleep, Luma catches up once and skips overlapping runs. You can review each result in Goals.</p></section>`+
      (data.schedules.map(s=>{
        const active=s.status==='active',finished=s.status==='finished'
        const status=finished?'Finished':active?'Active':'Paused'
        return `<article class="goal scheduled"><div class="row"><span class="badge ${active?'':'muted'}">${status}</span><span class="meta">${desc(s)} · ${esc(s.timeZone)}</span><div class="flex"></div>${small('sched-remove','Trash2','Remove schedule',s.id)}</div>
          <h3>${esc(s.name)}</h3>${active?`<div class="next-run">${icon('Clock3')}Next run · ${when(s.nextAt)}</div>`:''}
          <p class="meta">${s.autoRun?'Approved steps run automatically on eligible devices.':s.template.mode==='write'?'Draft, review and revise with the selected AI model.':'Each action waits for approval on the receiving device.'}</p>
          <details class="schedule-details" data-key="schedule-${s.id}"><summary>${s.template.steps.length} step${s.template.steps.length===1?'':'s'} · ${s.history.length} recent run${s.history.length===1?'':'s'}</summary>
            ${steps(s.template)}
            ${s.history.map(h=>`<div class="run-entry"><span class="meta">${when(h.at)}</span>${esc(h.result)}${data.goals.some(g=>g.id===h.id)?small('sched-view','ArrowUpRight','View run',h.id):''}</div>`).join('')}
          </details>
          <div class="row">${button('sched-run',icon('Play')+'Run now','',s.id)}
          ${finished?'':button(active?'sched-pause':'sched-resume',active?'Pause':'Resume','',s.id)}
          ${data.self==='mac' && s.owner===data.self?button('sched-edit','Edit','',s.id):''}
          ${s.lastGoalId && data.goals.some(g=>g.id===s.lastGoalId)?button('sched-view','View last run','',s.lastGoalId):''}</div></article>`
      }).join('')||`<div class="empty">${icon('CalendarClock')}<strong>Choose what to run</strong><p>Start with an action, a multi-step routine or an AI writing brief.</p>${button('sched-goal','Create a plan')}</div>`)
  }
  function form(id='',preset={}){
    const candidates=state().goals.filter(available)
    if(!id){
      modal('New schedule',`<p>Pick a plan or create one. You’ll review the steps before choosing when to run them.</p>
        <div class="row">${button('sched-goal',icon('Plus')+'Create a plan','primary')}</div>
        ${candidates.length?'<strong>From your goals</strong>':''}
        <div class="choices">${candidates.map(g=>`<button data-do="sched-add" data-id="${g.id}">${icon('ListChecks')}<span class="cut">${esc(nameOf(g))}<small>${g.steps.length} step${g.steps.length===1?'':'s'} · ${when(g.createdAt)}</small></span>${icon('ChevronRight')}</button>`).join('')}</div>`)
      return
    }
    const g=candidates.find(it=>it.id===id)
    if(!g) throw new Error('Preview or finish the goal before scheduling it.')
    settings(id,g,preset)
  }
  function settings(id,g,preset,editing=false){
    const finished=editing && preset.status==='finished'
    const date=new Date(editing?preset.nextAt:preset.firstAt||Date.now()+3600000)
    if(preset.needsTime){
      const anchor=new Date(preset.date+'T00:00')
      date.setFullYear(anchor.getFullYear(),anchor.getMonth(),anchor.getDate())
      if(preset.day) while(date.getDay()!==preset.day%7 || date<=new Date()) date.setDate(date.getDate()+1)
    }
    const mode=localRunMode(g,state().unattended)
    const automatic=editing?!finished && preset.autoRun:mode==='simple'
    const description=finished?'Choose a new start to reactivate this schedule.':preset.status==='paused'?'This schedule will stay paused until you resume it.':'Changes apply to future runs only.'
    modal(editing?'Edit schedule':'Schedule goal',`<div class="plan-preview">${steps(g)}</div>
      ${editing?'<p class="meta">'+description+'</p>':''}
      <label for="schedule-name">Name</label><input id="schedule-name" maxlength="60" value="${esc(editing?preset.name:nameOf(g))}">
      <label for="first-run">${preset.needsTime?'Choose the start time':'Start on or after'} · ${esc(timeZone)}</label>
      <input type="datetime-local" id="first-run" min="${localDate(new Date())}" value="${editing && !(+date>Date.now())?'':localDate(date)}">
      <label for="repeat-type">Repeat</label><select id="repeat-type">${Object.entries(cadences).map(([value,title])=>`<option value="${value}" ${preset.cadence===value?'selected':''}>${title}</option>`).join('')}</select>
      <div id="interval-block" hidden><label for="minutes">Minutes between runs</label><input type="number" id="minutes" min="5" max="10080" step="1" value="${esc(preset.minutes||60)}"></div>
      ${mode!=='review'?`<label class="toggle"><input id="auto-run" type="checkbox" ${automatic?'checked':''}>Run these steps on this machine without asking again</label>`:''}
      <p class="meta schedule-note"><span id="schedule-consent" role="status"></span> This schedule keeps its own copy of the plan.</p>
      <div class="row">${editing?button('sched-update',finished?'Save and reactivate':'Save changes','primary',id):button('sched-create','Create schedule','primary',id)}${button('close','Cancel')}</div>`)
    const consent=()=>$('#schedule-consent').textContent=g.mode==='write'?'Luma will write, review, revise and save the result in Notes.':
      $('#auto-run')?.checked?'Saving approves these steps for every run, even while you’re away.':'Each action will wait for approval on the receiving device.'
    if($('#auto-run')) $('#auto-run').onchange=consent
    consent()
    const interval=()=>$('#interval-block').hidden=$('#repeat-type').value!=='interval'
    $('#repeat-type').onchange=interval
    interval()
  }
  async function command(action,id){
    if(action==='sched-job'){
      const {goal}=await post('goals',{op:'fromJob',id})
      return form(goal.id)
    }
    if(action==='sched-add') return form(id)
    if(action==='sched-edit'){
      const s=state().schedules.find(s=>s.id===id && s.owner==='mac')
      if(!s || state().self!=='mac') throw new Error('No such schedule.')
      return settings(s.id,s.template,s,true)
    }
    if(action==='sched-goal') return goalForm('','routine',undefined,true)
    if(action==='sched-create'||action==='sched-update'){
      const editing=action==='sched-update'
      const s=editing && state().schedules.find(s=>s.id===id)
      const local=$('#first-run').value
      const sameTime=s?.nextAt && local===localDate(new Date(s.nextAt))
      const date=new Date(sameTime?s.nextAt:local)
      if(!local || !Number.isFinite(+date) || +date<=Date.now() || localDate(date)!==local) throw new Error('Choose a valid future time.')
      const change=editing?{op:'edit',id}:{op:'create',goalId:id}
      await post('schedules',{...change,name:$('#schedule-name').value,firstAt:date.toISOString(),cadence:$('#repeat-type').value,
        minutes:Number($('#minutes').value),timeZone:sameTime?s.timeZone:timeZone,autoRun:!!$('#auto-run')?.checked})
      close();navigate('schedules');toast(editing?'Schedule updated':'Schedule created')
      return
    }
    if(action==='sched-remove') return confirmModal('Remove this schedule?','Future runs will stop. Any work already in progress will continue.','sched-delete','Remove',id)
    if(action==='sched-view'){
      close();navigate('goals');$('#goal-'+id)?.scrollIntoView({block:'start'})
      return
    }
    await post('schedules',{op:action==='sched-delete'?'remove':action.slice(6),id})
    if(action==='sched-delete') close()
    if(action==='sched-run') toast('Run started. Check Goals for progress.')
  }
  return {render,command,form}
}
