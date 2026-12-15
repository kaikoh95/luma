import {calendar,occurrences,schedulePreview,wallTime} from './schedule-time.js'

// Both the current run and the schedule preview must describe the same consent.
export function localRunMode(goal,unattended){
  if(goal.mode!=='routine') return 'review'
  const actions=goal.steps.filter(s=>s.kind==='action')
  if(!actions.length || !actions.every(s=>(s.target||goal.target)==='mac' && unattended.includes(s.action))) return 'review'
  return actions.every(s=>['note','timer'].includes(s.action))?'simple':'optional'
}
export function schedulesPanel({state,button,small,esc,icon,modal,confirmModal,close,post,toast,$,listTitle,when,deviceName,navigate,goalForm}) {
  const cadences={once:'Once',daily:'Every day',weekdays:'Weekdays',weekly:'Every week',interval:'At an interval'}
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'
  const available=g=>['planned','complete','review'].includes(g.state)
  const nameOf=g=>g.brief.replace(/\s+/g,' ').slice(0,60).trim()
  const desc=s=>s.cadence==='interval'?'Every '+s.minutes+' min':cadences[s.cadence]
  const steps=g=>g.steps.map(step=>`<div class="plan-line">${icon('CircleCheck')}<span>${esc(step.title)}</span><span class="meta">${step.kind==='wait'?'Coordinator':deviceName(step.target||g.target)}</span></div>`).join('')
  // A prior writing run can be reopened after a later run finished. Always
  // surface the instance that is actually preventing the next occurrence.
  const busy=g=>g?.state==='active'||g?.state==='blocked'
  function runs(){
    const {goals,jobs,devices}=state()
    const byID=new Map(goals.map(g=>[g.id,g]))
    const active=new Map()
    for(const g of goals) if(g.scheduleId && busy(g) && !active.has(g.scheduleId)) active.set(g.scheduleId,g)
    const requests=new Map(jobs.map(j=>[j.id,j]))
    const machines=new Map(devices.map(d=>[d.id,d]))
    function describe(g){
      const step=g.steps[g.index],job=requests.get(step?.jobId)
      const target=step?.target||g.target
      const machine=machines.get(target)
      const name=deviceName(target)
      const progress=step?`Step ${g.index+1} of ${g.steps.length} · `:''
      const title=step?.kind==='action'?name+' · '+esc(step.title):esc(step?.title)
      if(g.state==='blocked') return ['Needs attention','CircleAlert',progress+title,esc(step?.detail||'Check this step before retrying.')]
      if(g.state==='review') return ['Ready for review','ListChecks',when(g.createdAt)]
      if(g.state==='complete') return ['Complete','CircleCheck',when(g.createdAt)]
      if(g.state==='cancelled') return ['Stopped','CircleX',when(g.createdAt)]
      if(step?.kind==='wait' && step.until) return ['Waiting','Clock3',progress+'Resumes '+when(step.until)]
      if(job?.status==='pending'){
        if(machine?.online===false) return ['Waiting for device','WifiOff',progress+name+' is offline','Open Luma there to receive the request.']
        if(job.approvedUntil>Date.now()) return ['Waiting for device','Clock3',progress+name+' · Approved']
        return ['Waiting for approval','Inbox',progress+'Review on '+name]
      }
      if(job?.status==='running') return ['Awaiting receipt','Clock3',progress+name]
      return ['Running','RefreshCw',progress+title]
    }
    return {active,byID,describe,current:s=>active.get(s.id)||byID.get(s.lastGoalId)}
  }
  function agenda(){
    const {describe,active}=runs()
    const data=state(),names=new Map(data.schedules.map(s=>[s.id,s.name]))
    const priority={blocked:0,active:1,review:2}
    const open=data.goals.filter(g=>g.scheduleId && Object.hasOwn(priority,g.state))
      .sort((a,b)=>priority[a.state]-priority[b.state])
    const upcoming=data.schedules.filter(s=>s.status==='active' && active.get(s.id)?.state!=='blocked')
      .sort((a,b)=>a.nextAt.localeCompare(b.nextAt)).slice(0,3)
    const group=items=>`<div class="agenda">${items.map(g=>{
      const [label,symbol,detail]=describe(g)
      return `<button class="scheduled-link ${g.state}" data-do="sched-view" data-id="${esc(g.id)}" id="scheduled-link-${esc(g.id)}">
        ${icon(symbol)}<span class="flex"><strong class="cut">${esc(names.get(g.scheduleId)||g.scheduleName||g.brief)}</strong>
        <span class="meta">${detail}</span></span><span class="run-state">${label}</span>${icon('ChevronRight')}</button>`
    }).join('')}</div>`
    const extra=open.length-4
    const live=open.length?`<section class="scheduled-work"><h3 class="heading">Scheduled work <span class="badge">${open.length}</span></h3>
      ${group(open.slice(0,4))}${extra>0?`<details data-key="other-runs"><summary>Show ${extra} more ${extra===1?'run':'runs'}</summary>${group(open.slice(4))}</details>`:''}</section>`:''
    const next=upcoming.length?`<div class="heading">Up next</div>
      <div class="agenda">${upcoming.map(s=>`<button data-do="sched-locate" data-id="${esc(s.id)}">${icon('CalendarClock')}<span class="flex cut">${esc(s.name)}</span><span class="meta">${when(s.nextAt)}</span>${icon('ChevronRight')}</button>`).join('')}</div>`:''
    return {live,next}
  }
  function timing(h){
    if(!h) return ''
    const lines=[]
    if(h.manual) lines.push('Started manually')
    else if(Date.parse(h.at)-Date.parse(h.scheduledAt)>60000) lines.push('Scheduled for '+when(h.scheduledAt))
    if(h.skippedAt) lines.push('Skipped '+when(h.skippedAt)+' while this run was unfinished.')
    return lines.map(text=>`<span class="meta run-timing">${text}</span>`).join('')
  }
  function runPanel(s,g,ctx){
    if(!g){
      const entry=s.history.find(h=>h.id===s.lastGoalId)
      if(!entry) return ''
      return `<div class="schedule-run"><div class="flex">
        <strong class="run-state">Last run · ${when(entry.at)}</strong>
        <div class="run-detail">${esc(entry.result||s.lastResult)}</div>${timing(entry)}
        <p class="meta">This goal is no longer available.</p></div></div>`
    }
    const [label,symbol,detail,hint]=ctx.describe(g)
    const action=g.state==='review'?'Review run':busy(g)?'Open run':'View last run'
    const notice=busy(g) && s.status==='active'?'Overlapping runs are skipped until you finish or stop this run.':''
    const entry=s.history.find(h=>h.id===g.id)
    return `<div class="schedule-run ${esc(g.state)}">
      <div class="flex"><strong class="run-state">${icon(symbol)}${label}</strong>
      <div class="run-detail">${detail}</div>${hint?`<div class="meta">${hint}</div>`:''}
      ${timing(entry)}${notice?`<p class="meta">${notice}</p>`:''}</div>
      <button id="open-run-${esc(s.id)}" type="button" class="btn ${busy(g)||g.state==='review'?'primary':''}" data-do="sched-view" data-id="${esc(g.id)}" aria-label="${action} · ${esc(s.name)}">${action}${icon('ArrowUpRight')}</button></div>`
  }
  // Reuse the same formatters on the cards and in the editor. The system
  // zone can differ from a schedule created on another computer.
  const formats=new Map()
  function zonedDate(iso,zone){
    if(!formats.has(zone)){
      if(formats.size>=64) formats.clear()
      formats.set(zone,new Intl.DateTimeFormat(undefined,{timeZone:zone,weekday:'short',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}))
    }
    return esc(formats.get(zone).format(new Date(iso)))
  }
  function slotTime(iso,zone){
    const local=zonedDate(iso,timeZone)
    let next=local
    if(zone && zone!==timeZone){
      try{
        next=zonedDate(iso,zone)+' · '+esc(zone)+
          `<span class="meta">${local} · ${esc(timeZone)} (local)</span>`
      }catch{next=local+' · '+esc(timeZone)+' (local)'}
    }
    return `<time class="slot-time" datetime="${esc(iso)}">${next}</time>`
  }
  const canSkip=s=>s && state().canSkipNext===true && s.owner===state().self && s.status==='active' &&
    ['daily','weekdays','weekly','interval'].includes(s.cadence) && Date.parse(s.nextAt)>Date.now()
  function card(s,ctx){
    const active=s.status==='active',finished=s.status==='finished'
    const status=finished?'No future runs':active?'Active':'Paused'
    const run=ctx.current(s)
    return `<article id="schedule-${esc(s.id)}" tabindex="-1" aria-labelledby="schedule-title-${esc(s.id)}" class="goal scheduled">
      <div class="row"><span class="badge ${active?'':'muted'}">${status}</span><span class="meta">${desc(s)} · ${esc(s.timeZone)}</span><div class="flex"></div>${small('sched-remove','Trash2','Remove schedule',s.id)}</div>
      <h3 id="schedule-title-${esc(s.id)}">${esc(s.name)}</h3>
      ${active && Number.isFinite(Date.parse(s.nextAt))?`<div class="next-run">${icon('Clock3')}<span>${busy(run)?'Next slot':'Next run'} · ${slotTime(s.nextAt,s.timeZone)}</span></div>`:''}
      ${Number.isFinite(Date.parse(s.skippedSlot))?`<p class="meta skipped-slot">Last skipped slot · ${slotTime(s.skippedSlot,s.timeZone)}</p>`:''}
      ${runPanel(s,run,ctx)}
      <p class="meta">${s.autoRun?'Approved steps run automatically on eligible devices.':s.template.mode==='write'?'Draft, review and revise with the selected AI model.':'Each action waits for approval on the receiving device.'}</p>
      <details class="schedule-details" data-key="schedule-${esc(s.id)}"><summary>${s.template.steps.length} step${s.template.steps.length===1?'':'s'} · ${s.history.length} recent run${s.history.length===1?'':'s'}</summary>
        ${steps(s.template)}
        ${s.history.map(h=>{
          const goal=ctx.byID.get(h.id)
          const status=goal?ctx.describe(goal)[0]:esc(h.result)
          return `<div class="run-entry"><div class="flex"><span class="meta">${when(h.at)}</span> · ${status}${timing(h)}</div>${goal?small('sched-view','ArrowUpRight','View run',h.id):''}</div>`
        }).join('')}
      </details>
      <div class="row">${busy(run)?'':button('sched-run',icon('Play')+'Run now','',s.id)}
      ${canSkip(s)?button('sched-skip','Skip next','',s.id):''}
      ${finished?'':button(active?'sched-pause':'sched-resume',active?'Pause':'Resume','',s.id)}
      ${state().self==='mac' && s.owner===state().self?button('sched-edit','Edit','',s.id):''}</div></article>`
  }
  // Preserve other schedules' disclosures and focused controls on a heartbeat.
  const stamps=new WeakMap()
  function patch(content){
    const {schedules}=state(),ctx=runs()
    const host=$('#schedule-board')
    const before=new Map(Array.from(host?.children||[],n=>[n.id,n]))
    let changed=false
    const cards=schedules.map(s=>{
      const id='schedule-'+s.id,node=before.get(id),markup=card(s,ctx)
      if(node && stamps.get(node)===markup){before.delete(id);return node}
      const template=document.createElement('template')
      template.innerHTML=markup
      const entry=template.content.firstElementChild
      stamps.set(entry,markup)
      changed=true
      return entry
    })
    if(host && !changed && !before.size && cards.every((node,i)=>host.children[i]===node)) return
    return ()=>{
      if(!host) content.innerHTML=listTitle('Schedules',button('sched-add',icon('Plus')+'New schedule','primary'))+
        `<section class="intro-panel"><div class="row">${icon('CalendarClock')}<strong id="schedule-count"></strong></div>
        <p>Keep the coordinator running. After sleep, Luma catches up once and skips overlapping runs. Local times use ${esc(timeZone)}.</p></section>
        <div id="schedule-board"></div>
        <div class="empty" id="no-schedules">${icon('CalendarClock')}<strong>Choose what to run</strong><p>Start with an action, a multi-step routine or an AI writing brief.</p>${button('sched-goal','Create a plan')}</div>`
      const label=schedules.length?schedules.filter(s=>s.status==='active').length+' active':'Make a goal repeat'
      if($('#schedule-count').textContent!==label) $('#schedule-count').textContent=label
      $('#no-schedules').hidden=!!cards.length
      const board=$('#schedule-board')
      for(const node of before.values()) node.remove()
      cards.forEach((node,i)=>{
        const current=board.children[i]||null
        if(node!==current) board.insertBefore(node,current)
      })
    }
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
  function previewTable(slots,zone){
    const columns=zone===timeZone?[zone]:[zone,timeZone]
    return `<table><caption>${slots.length===1?'Next run':'Next 3 runs'}</caption>
      <thead><tr>${columns.map(id=>`<th scope="col">${esc(id)}${id===timeZone?' · Local':''}</th>`).join('')}</tr></thead>
      <tbody>${slots.map(iso=>`<tr>${columns.map(id=>`<td><time datetime="${esc(iso)}">${zonedDate(iso,id)}</time></td>`).join('')}</tr>`).join('')}</tbody></table>`
  }
  // Resolve the wall clock again on submit. A time that was valid while
  // editing may have passed, including the first occurrence of a folded hour.
  function readTiming(existing){
    const start=$('#first-run'),picker=$('#schedule-zone'),repeat=$('#repeat-type'),interval=$('#minutes')
    const choice=$('#schedule-occurrence'),summary=$('#schedule-preview')
    const zone=picker.value,wall=start.value
    interval.disabled=$('#interval-block').hidden=repeat.value!=='interval'
    const local=zone && calendar(zone)
    start.min=local?local(Date.now()).slice(0,10)+'T00:00':''
    const candidates=local && wall?occurrences(wall,local):[]
    const original=Date.parse(start.dataset.original)
    const saved=Math.floor(original/60000)*60000
    choice.disabled=$('#occurrence-block').hidden=candidates.length<2
    if(choice.dataset.times!==candidates.join()){
      choice.dataset.times=candidates.join()
      choice.replaceChildren(...candidates.map((ms,i)=>{
        const utc=wallTime(ms,'UTC')
        const day=utc.slice(0,10)===wall.slice(0,10)?'':' · '+utc.slice(0,10)
        return new Option((i?'Second':'First')+' · '+utc.slice(11)+' UTC'+day,String(ms))
      }))
      if(candidates.includes(saved)) choice.value=String(saved)
    }
    const selected=Number(choice.value)
    const first=selected===saved?original:selected
    const cadence=repeat.value,minutes=interval.disabled?0:Number(interval.value)
    for(const el of [picker,start,choice,interval]) el.removeAttribute('aria-invalid')
    const problem=(field,message)=>{
      field.setAttribute('aria-invalid','true')
      summary.textContent=message
      summary.classList.add('invalid')
      return null
    }
    if(!zone) return problem(picker,'This time zone is unavailable. Choose a time zone and check the start time.')
    if(!wall) return problem(start,'Choose a date and start time.')
    if(!candidates.length) return problem(start,'That time does not exist in this time zone. Choose another time.')
    if(!candidates.includes(selected) || first<=Date.now())
      return problem(!choice.disabled?choice:start,'Choose a future date and time.')
    if(!interval.disabled && (!interval.validity.valid || !Number.isInteger(minutes) || minutes<5 || minutes>10080))
      return problem(interval,'Enter an interval of 5 to 10,080 whole minutes.')
    const fields={firstAt:new Date(first).toISOString(),timeZone:zone,cadence,minutes}
    try{
      const html=previewTable(schedulePreview(fields,existing),zone)
      summary.classList.remove('invalid')
      if(summary.innerHTML!==html) summary.innerHTML=html
      return fields
    }catch{return problem(start,'Choose another start date or time zone.')}
  }
  function settings(id,g,preset,editing=false){
    const finished=editing && preset.status==='finished'
    let zone=preset.timeZone||timeZone
    try{calendar(zone)}catch{zone=''}
    const raw=editing?preset.nextAt:preset.firstAt
    const future=Date.parse(raw)>Date.now()
    let initial=future?wallTime(raw,zone||'UTC'):editing?'':wallTime(Date.now()+3600000,zone||'UTC')
    if(preset.needsTime && preset.date){
      // Move the requested calendar day without applying the laptop's UTC offset.
      const anchor=new Date(preset.date+'T00:00Z')
      if(preset.day){
        anchor.setUTCDate(anchor.getUTCDate()+(preset.day-anchor.getUTCDay()+7)%7)
        if(anchor.toISOString().slice(0,10)+initial.slice(10)<=wallTime(Date.now(),zone||'UTC')) anchor.setUTCDate(anchor.getUTCDate()+7)
      }
      initial=anchor.toISOString().slice(0,10)+initial.slice(10)
    }
    const mode=localRunMode(g,state().unattended)
    const automatic=editing?!finished && preset.autoRun:mode==='simple'
    const description=finished?'Choose a new start to reactivate this schedule.':preset.status==='paused'?'This schedule will stay paused until you resume it.':'Changes apply to future runs only.'
    modal(editing?'Edit schedule':'Schedule goal',`<div class="plan-preview">${steps(g)}</div>
      ${editing?'<p class="meta">'+description+'</p>':''}
      <label for="schedule-name">Name</label><input id="schedule-name" maxlength="60" value="${esc(editing?preset.name:nameOf(g))}">
      <div class="schedule-fields">
        <div><label for="first-run">${preset.needsTime?'Choose the start time':'Start on or after'}</label>
          <input type="datetime-local" id="first-run" aria-describedby="schedule-preview" value="${esc(initial)}" data-original="${esc(raw)}"></div>
        <div><label for="schedule-zone">Time zone</label><select id="schedule-zone" aria-describedby="schedule-preview"></select></div>
        <div id="occurrence-block" hidden><label for="schedule-occurrence">This time occurs twice</label><select id="schedule-occurrence" aria-describedby="schedule-preview"></select></div>
        <div id="repeat-block"><label for="repeat-type">Repeat</label><select id="repeat-type">${Object.entries(cadences).map(([value,title])=>`<option value="${value}" ${preset.cadence===value?'selected':''}>${title}</option>`).join('')}</select></div>
        <div id="interval-block" hidden><label for="minutes">Minutes between runs</label><input type="number" id="minutes" aria-describedby="schedule-preview" min="5" max="10080" step="1" value="${esc(preset.minutes||60)}"></div>
      </div>
      <div id="schedule-preview" role="status" aria-atomic="true"></div>
      ${mode!=='review'?`<label class="toggle"><input id="auto-run" type="checkbox" ${automatic?'checked':''}>Run these steps on this machine without asking again</label>`:''}
      <p class="meta schedule-note"><span id="schedule-consent" role="status"></span> This schedule keeps its own copy of the plan.</p>
      <div class="row">${editing?button('sched-update',finished?'Save and reactivate':'Save changes','primary',id):button('sched-create','Create schedule','primary',id)}${button('close','Cancel')}</div>`)
    const consent=()=>$('#schedule-consent').textContent=g.mode==='write'?'Luma will write, review, revise and save the result in Notes.':
      $('#auto-run')?.checked?'Saving approves these steps for every run, even while you’re away.':'Each action will wait for approval on the receiving device.'
    if($('#auto-run')) $('#auto-run').onchange=consent
    consent()
    const zones=new Set([zone,timeZone,'UTC',...(Intl.supportedValuesOf?.('timeZone')||[])])
    $('#schedule-zone').replaceChildren(...Array.from(zones,id=>new Option(id===timeZone?id+' · Local':id||'Choose a time zone',id)))
    const save=$('#dialog [data-do="'+(editing?'sched-update':'sched-create')+'"]')
    const update=()=>{save.disabled=!readTiming(editing?preset:null) || save.hasAttribute('aria-busy')}
    $('.schedule-fields').oninput=update
    update()
  }
  // A confirmation applies only to the two slots shown. Even a cadence
  // change that leaves the next instant untouched can move the second one.
  const skipReviews=new WeakMap()
  function skipSlots(s){
    if(!canSkip(s)) return null
    try{
      const [first,following]=schedulePreview({...s,firstAt:s.nextAt},s)
      if(first===s.nextAt && Date.parse(following)>Date.parse(first))
        return {op:'skip',id:s.id,expectedNextAt:first,expectedFollowingAt:following}
    }catch{}
    return null
  }
  function reviewSkip(s){
    const request=skipSlots(s)
    if(!request) throw new Error('Review the latest schedule before skipping a run.')
    const slot=iso=>`<dd>${slotTime(iso,s.timeZone)}<span class="meta">${wallTime(iso,'UTC').replace('T',' ')} UTC</span></dd>`
    modal('Skip the next run?',`<p class="skip-title">${esc(s.name)}</p>
      <dl class="skip-slots"><dt>Skip this slot${s.timeZone===timeZone?' · '+esc(timeZone):''}</dt>${slot(request.expectedNextAt)}
        <dt>Following slot</dt>${slot(request.expectedFollowingAt)}</dl>
      <p>Work already in progress will continue. The schedule stays active for future runs.</p>
      <div class="row">${button('sched-skip-confirm','Skip next','primary',s.id)}${button('close','Cancel')}</div>`)
    const confirm=$('#dialog [data-do=sched-skip-confirm]')
    skipReviews.set(confirm,{request,name:s.name,zone:s.timeZone})
  }
  async function confirmSkip(s){
    const confirm=$('#dialog[open] [data-do=sched-skip-confirm]')
    const review=skipReviews.get(confirm)
    if(!review) return
    const stale=()=>{
      skipReviews.delete(confirm)
      confirm.hidden=true
      const cancel=$('#dialog .row [data-do=close]')
      cancel.textContent='Close'
      cancel.focus()
      throw new Error('This schedule changed. Review the latest times before skipping a run.')
    }
    const latest=skipSlots(s),{request}=review
    if(!latest || s.name!==review.name || s.timeZone!==review.zone || latest.id!==request.id ||
      latest.expectedNextAt!==request.expectedNextAt || latest.expectedFollowingAt!==request.expectedFollowingAt) return stale()
    try{await post('schedules',request)}
    catch(error){
      if(!confirm.isConnected || !$('#dialog').open) return
      if(error.status===409 || error.status===404) return stale()
      throw error
    }
    if(!confirm.isConnected || !$('#dialog').open) return
    close()
    document.getElementById('schedule-'+s.id)?.focus({preventScroll:true})
    toast('Next run skipped')
  }
  async function command(action,id){
    if(action==='sched-skip') return reviewSkip(state().schedules.find(s=>s.id===id))
    if(action==='sched-skip-confirm') return confirmSkip(state().schedules.find(s=>s.id===id))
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
      const s=editing?state().schedules.find(s=>s.id===id && s.owner===state().self):null
      if(editing && !s) throw new Error('No such schedule.')
      const fields=readTiming(s)
      if(!fields) return $('#dialog [aria-invalid="true"]')?.focus()
      const change=editing?{op:'edit',id}:{op:'create',goalId:id}
      const save=$('#dialog [data-do="'+action+'"]')
      save.setAttribute('aria-busy','true')
      try{
        await post('schedules',{...change,name:$('#schedule-name').value,...fields,autoRun:!!$('#auto-run')?.checked})
      }finally{save.removeAttribute('aria-busy')}
      if(!save.isConnected || !$('#dialog').open) return
      close();navigate('schedules');toast(editing?'Schedule updated':'Schedule created')
      return
    }
    if(action==='sched-remove') return confirmModal('Remove this schedule?','Future runs will stop. Any work already in progress will continue.','sched-delete','Remove',id)
    if(action==='sched-view' || action==='sched-locate'){
      const goal=action==='sched-view'
      const found=(goal?state().goals:state().schedules).some(item=>item.id===id)
      if(!found) throw new Error(goal?'This run is no longer available.':'This schedule is no longer available.')
      close()
      navigate(goal?'goals':'schedules')
      const article=document.getElementById((goal?'goal-':'schedule-')+id)
      article?.focus({preventScroll:true})
      article?.scrollIntoView({block:'start'})
      return
    }
    if(action==='sched-run'){
      const s=state().schedules.find(s=>s.id===id)
      if(!s || busy(runs().current(s))) throw new Error('Check the current run before starting another.')
    }
    await post('schedules',{op:action==='sched-delete'?'remove':action.slice(6),id})
    if(action==='sched-delete') close()
    if(action==='sched-run') toast('Run started. Check Goals for progress.')
  }
  return {agenda,patch,command,form}
}
