import {calendar,occurrences,schedulePreview,wallTime} from './schedule-time.js'
import {runReceipt} from './usage-report.js'
import {goalProviderPicker} from './agent-routing.js'
import {linkedAutomation,libraryHeader,libraryBlank} from './sidebar.js'

import {workflowPicker,mentionField,markReferences,promptLimit,referencePrompt} from './workflows.js'

export function schedulesPanel({state,button,small,esc,icon,modal,confirmModal,close,post,toast,$,when,deviceName,navigate,
  online,scope,openScheduled,ownerRow,refresh,references,api}) {
  const cadences={once:'Once',daily:'Every day',weekdays:'Weekdays',weekly:'Every week',interval:'At an interval'}
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'
  const desc=s=>s.cadence==='interval'?'Every '+s.minutes+' min':cadences[s.cadence]
  const owner=s=>s?.owner===state().self && ownerRow(s)
  const visible=()=>state().schedules.filter(s=>s.template?.mode==='agent' && owner(s))
  const canGoal=()=>{
    const a=state().agent
    return !!(online() && ownerRow({}) && a?.enabled && a.canConfigure===true && a.revision)
  }
  const canSchedule=()=>canGoal() && state().agent.canSchedule===true
  const targets=fixed=>state().devices.filter(d=>(d.online || d.id===fixed) && !d.shared && d.accountId===state().account?.id && d.platform!=='web')
  const running=session=>session && ['queued','running','waiting'].includes(session.state)
  const waiting=s=>s.status==='active' && s.waitingForChat===true
  const inProgress=(s,ctx)=>waiting(s) || s.history.some(h=>{
    const row=ctx.session(s,h)
    return row?.turnId===h.id && running(row)
  })
  function runs(){
    const sessions=new Map((state().chatSessions||[]).filter(s=>ownerRow(s)).map(s=>[s.chatId,s]))
    const session=(s,h)=>{
      const item=h?.chatId && sessions.get(h.chatId)
      if(item && (item.turnId!==h.id && !item.scheduleId || item.scheduleId===s.id)) return item
    }
    return {session}
  }
  function agenda(){
    const upcoming=visible().filter(s=>s.status==='active' && !waiting(s) && !s.needsConsent && Number.isFinite(Date.parse(s.nextAt)))
      .sort((a,b)=>a.nextAt.localeCompare(b.nextAt)).slice(0,3)
    const next=upcoming.length?`<div class="heading">Up next</div>
      <div class="agenda">${upcoming.map(s=>`<button data-do="sched-locate" data-id="${esc(s.id)}">${icon('CalendarClock')}<span class="flex cut">${esc(s.name)}</span><span class="meta">${when(s.nextAt)}</span>${icon('ChevronRight')}</button>`).join('')}</div>`:''
    return {live:'',next}
  }
  function timing(h){
    if(!h) return ''
    const lines=[]
    if(h.manual) lines.push('Started manually')
    else if(Date.parse(h.at)-Date.parse(h.scheduledAt)>60000) lines.push('Scheduled for '+when(h.scheduledAt))
    if(h.skippedAt) lines.push('Skipped '+when(h.skippedAt)+' while this run was unfinished.')
    return lines.map(text=>`<span class="meta run-timing">${text}</span>`).join('')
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
  function agentRun(s,h,ctx,top){
    const chat=ctx.session(s,h),turn=chat?.turnId===h.id?chat:null
    const pending=state().jobs.find(j=>j.id===turn?.agent?.pending && j.from===s.owner)
    const offline=pending?.status==='pending' && state().devices.find(d=>d.id===pending.target)?.online===false
    const waiting=pending?.status==='pending' && !offline && !(pending.approvedUntil>Date.now())
    const label=offline?'Waiting for device':pending?.status==='running'?'Awaiting receipt':waiting?'Waiting for approval':turn?.agent?.paused?'Paused':turn?.agent?.resume?'Ready to continue':
      ({queued:'Queued',running:'Running',waiting:'Waiting',failed:'Needs attention',stopped:'Stopped',complete:'Complete'})[turn?.state]||h.result||'Run recorded'
    const open=chat && online()?`<button class="btn ${top?'primary':''}" type="button" data-do="sched-chat" data-id="${esc(h.id)}"
      id="${top?'latest':'history'}-chat-${esc(h.id)}" aria-label="Open chat · ${esc(s.name)} · ${when(h.at)}">Open chat${icon('ArrowUpRight')}</button>`:
      `<span class="meta">${!h.chatId?'No chat created':online()?'Chat unavailable':'Reconnect to open'}</span>`
    const usage=runReceipt(h),receipt=usage?`<p class="meta">${esc(usage)}</p>`:''
    if(!top) return `<div class="run-entry agent-entry"><div class="flex">${when(h.at)} · ${esc(label)}${timing(h)}${receipt}</div>${open}</div>`
    return `<div class="schedule-run agent-entry ${waiting?'review':''}">
      <div class="flex"><strong class="run-state">${icon(waiting?'Inbox':running(turn)?'RefreshCw':'MessageSquareText')}${s.waitingForChat?'Last run · ':''}${esc(label)}</strong>
      <div class="run-detail">${when(h.at)} · ${deviceName(s.template.target)}${offline?' is offline':''}</div>${timing(h)}${receipt}
      ${running(turn) && s.status==='active'?'<p class="meta">Overlapping runs are skipped until this task ends.</p>':''}</div>${open}</div>`
  }
  function agentBody(s,ctx){
    const run=s.history.find(h=>h.id===s.lastGoalId)||s.history[0]
    const a=s.template.agent
    const prompt='<p class="scheduled-prompt" dir="auto"></p>'
    const note=!canSchedule()?(!online()?'Reconnect to manage this task.':'Choose a provider to schedule another run.'):
      s.needsConsent?'Luma intelligence settings changed. Review the provider in Edit before running again.':''
    return `<div class="scheduled-agent-meta">${icon('Layers3')}<bdi>Agent · ${esc(a.name)}</bdi> · ${deviceName(s.template.target)}</div>
      ${note?`<p class="schedule-warning">${esc(note)}</p>`:''}
      ${run?agentRun(s,run,ctx,true):prompt}
      <p class="meta">Each run opens a new chat. ${s.template.useDevicePolicy?'Eligible instructions can run automatically.':'Device actions require review.'}${a.external?' Provider charges may apply.':''}</p>
      <details class="schedule-details" data-key="schedule-${esc(s.id)}"><summary>Task and history · ${s.history.length} recent run${s.history.length===1?'':'s'}</summary>
      ${run?prompt:''}${s.history.map(h=>agentRun(s,h,ctx,false)).join('')}</details>`
  }
  function card(s,ctx){
    const active=s.status==='active',finished=s.status==='finished'
    const status=finished?'No future runs':active?'Active':'Paused'
    const inFlight=inProgress(s,ctx)
    const ready=canSchedule() && !s.needsConsent
    return `<article id="schedule-${esc(s.id)}" tabindex="-1" aria-labelledby="schedule-title-${esc(s.id)}" class="goal scheduled">
      <div class="row"><span class="badge ${active?'':'muted'}">${status}</span><span class="meta">${desc(s)} · ${esc(s.timeZone)}</span><div class="flex"></div>${small('sched-remove','Trash2','Remove schedule',s.id)}</div>
      <h3 id="schedule-title-${esc(s.id)}"></h3>
      ${waiting(s)?`<div class="next-run schedule-warning" role="status">${icon('Hourglass')}Due · Waiting for a chat slot</div>`:
        active && Number.isFinite(Date.parse(s.nextAt))?`<div class="next-run">${icon('Clock3')}<span>${inFlight?'Next slot':'Next run'} · ${slotTime(s.nextAt,s.timeZone)}</span></div>`:''}
      ${Number.isFinite(Date.parse(s.skippedSlot))?`<p class="meta skipped-slot">Last skipped slot · ${slotTime(s.skippedSlot,s.timeZone)}</p>`:''}
      ${agentBody(s,ctx)}
      <div class="row">${inFlight||!ready?'':button('sched-run',icon('Play')+'Run now','',s.id)}
      ${canSkip(s)?button('sched-skip','Skip next','',s.id):''}
      ${finished||!active&&!ready?'':button(active?'sched-pause':'sched-resume',active?'Pause':'Resume','',s.id)}
      ${canSchedule()?button('sched-edit','Edit',s.needsConsent?'primary':'',s.id):''}</div></article>`
  }
  // Preserve other schedules' disclosures and focused controls on a heartbeat.
  const stamps=new WeakMap()
  let lastLinked
  function patch(content){
    const schedules=visible(),ctx=runs(),canAdd=canSchedule()
    const message=canAdd?'Keep the coordinator running. After sleep, Luma catches up once and skips overlapping runs.':
      !online()?'Reconnect to create a schedule.':!ownerRow({})?'Only the coordinator owner can create schedules.':
      state().agent?.canSchedule!==true?'Update the coordinator to schedule Agent tasks.':'Choose a provider in Luma intelligence to create a schedule.'
    const host=$('#schedule-board')
    const before=new Map(Array.from(host?.children||[],n=>[n.id,n]))
    let changed=false
    const cards=schedules.map(s=>{
      const id='schedule-'+s.id,node=before.get(id),markup=card(s,ctx)
      const old=stamps.get(node)
      if(old?.markup===markup && old.name===s.name && old.brief===s.template.brief){before.delete(id);return node}
      const template=document.createElement('template')
      template.innerHTML=markup
      const entry=template.content.firstElementChild
      const prompt=entry.querySelector('.scheduled-prompt'),heading=entry.querySelector('h3')
      prompt.textContent=s.template.brief
      heading.textContent=s.name
      markReferences(prompt)
      markReferences(heading)
      stamps.set(entry,{markup,name:s.name,brief:s.template.brief})
      changed=true
      return entry
    })
    const linked=state().linkedWork?.schedules
    const stamp=JSON.stringify(linked)
    if(host && stamp===lastLinked && !changed && !before.size && $('#schedule-info').textContent===message && cards.every((node,i)=>host.children[i]===node)) return
    return ()=>{
      if(!host){
        const header=libraryHeader('schedules','sched-add')
        header.lastElementChild.id='schedule-new'
        content.replaceChildren(header)
        content.insertAdjacentHTML('beforeend',`<p class="library-info"><strong id="schedule-count"></strong><span id="schedule-info"></span></p>
          <div id="schedule-board"></div>`)
      }
      $('#schedule-new').disabled=!canAdd
      if($('#schedule-info').textContent!==message) $('#schedule-info').textContent=message
      const label=schedules.length?schedules.filter(s=>s.status==='active').length+' active · ':''
      if($('#schedule-count').textContent!==label) $('#schedule-count').textContent=label
      const empty=$('#no-schedules')
      const info=$('#schedule-info').parentElement
      const showBlank=!cards.length && !linked?.length && canAdd
      info.hidden=showBlank
      if(showBlank) $('#schedule-new').removeAttribute('aria-describedby')
      else $('#schedule-new').setAttribute('aria-describedby','schedule-info')
      if(showBlank && !empty){
        const blank=libraryBlank('schedules','sched-add')
        blank.id='no-schedules'
        content.append(blank)
      }else if(!showBlank) empty?.remove()
      if(!host || stamp!==lastLinked){
        lastLinked=stamp
        content.querySelector('.linked-automation')?.remove()
        if(linked?.length) content.append(linkedAutomation('schedules',linked,'portal'))
      }
      const board=$('#schedule-board')
      for(const node of before.values()) node.remove()
      cards.forEach((node,i)=>{
        const current=board.children[i]||null
        if(node!==current) board.insertBefore(node,current)
      })
    }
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
  function settings(brief,draft,existing,suggestion){
    const editing=!!existing,preset=existing||draft?.timing||suggestion||{}
    const finished=editing && preset.status==='finished'
    let zone=preset.timeZone||timeZone
    try{calendar(zone)}catch{zone=''}
    const raw=editing?preset.nextAt:preset.firstAt
    const future=Date.parse(raw)>Date.now()
    let hint=''
    let initial=future?wallTime(raw,zone||'UTC'):editing?'':wallTime(Date.now()+3600000,zone||'UTC')
    if((draft || suggestion?.firstAt) && (preset.needsTime || !future)){
      // datetime-local cannot represent a date alone. Keep the requested
      // day visible without guessing a time (or silently moving a stale run).
      initial=''
      const day=['','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][preset.day]
      const requested=day || (preset.cadence==='once' && preset.date)
      hint=!preset.needsTime?'The proposed start has passed. Choose a new date and time.':
        requested?'Requested day · '+requested+'. Choose the first date and time.':'Choose the first date and time for this task.'
    }
    const description=finished?'Choose a new start to reactivate this schedule.':preset.status==='paused'?'This schedule will stay paused until you resume it.':'Changes apply to future runs only.'
    const fields=`<div class="schedule-fields">
        <div><label for="first-run">${preset.needsTime?'Choose the start time':'Start on or after'}</label>
          <input type="datetime-local" id="first-run" aria-describedby="${hint?'start-hint ':''}schedule-preview" value="${esc(initial)}" data-original="${esc(raw)}">
          ${hint?`<p class="meta schedule-warning" id="start-hint">${esc(hint)}</p>`:''}</div>
        <div id="repeat-block"><label for="repeat-type">Repeat</label><select id="repeat-type">${Object.entries(cadences).map(([value,title])=>`<option value="${value}" ${preset.cadence===value?'selected':''}>${title}</option>`).join('')}</select></div>
        <div id="occurrence-block" hidden><label for="schedule-occurrence">This time occurs twice</label><select id="schedule-occurrence" aria-describedby="schedule-preview"></select></div>
        <div id="interval-block" hidden><label for="minutes">Minutes between runs</label><input type="number" id="minutes" aria-describedby="schedule-preview" min="5" max="10080" step="1" value="${esc(preset.minutes||60)}"></div>
      </div>
      <div id="schedule-preview" role="status" aria-atomic="true"></div>`
    const zones=new Set([zone,timeZone,'UTC',...(Intl.supportedValuesOf?.('timeZone')||[])])
    const setZones=()=>$('#schedule-zone').replaceChildren(...Array.from(zones,id=>new Option(id===timeZone?id+' · Local':id||'Choose a time zone',id)))
    agentForm({existing,fields,setZones,description,brief,draft,suggestion})
  }
  let review
  function agentGoal(brief='',originalTarget,provider){
    agentForm({goal:true,brief,suggestion:{originalTarget,provider}})
  }
  function agentForm({goal=false,existing,fields,setZones,description,brief='',draft,suggestion}){
    const allowed=goal?canGoal:canSchedule
    if(!allowed() || existing && !owner(existing)) throw new Error('Check Luma intelligence and reconnect as the coordinator owner.')
    const account=scope(),agent=state().agent,fixed=existing?.template.target,choices=targets(fixed)
    const grant=a=>JSON.stringify([a.revision,a.provider,a.name,a.external,a.modelLed,a.autoSteps,a.autoSteps?null:a.maxSteps,[...(a.tools||[])].sort()])
    const version=s=>s && JSON.stringify([s.id,s.name,s.template,s.status,s.nextAt,s.cadence,s.minutes,s.timeZone,s.needsConsent])
    const originalGrant=grant(agent),originalSchedule=version(existing)
    const originalTarget=suggestion?.originalTarget||suggestion?.target
    // Repeat the recorded destination by ID. A name in the prompt is never
    // sufficient to bind a different device or a replacement with the same name.
    const repeatMachine=!existing && !draft && originalTarget &&
      referencePrompt(brief) && /@Machine\[[^\]\r\n]+\] →\n/u.test(brief)
    const machine=goal?originalTarget||state().pool?.coordinatorId||'mac':
      repeatMachine?originalTarget:fixed||draft?.timing.target||suggestion?.target||'mac'
    if(!choices.some(d=>d.id===machine)) throw new Error('Reconnect the requested machine and try again.')
    const action=goal?'Start goal':existing?existing.status==='finished'?'Save and reactivate':'Save changes':'Create schedule'
    const promptId=goal?'brief':'schedule-task',deviceId=goal?'goal-device':'schedule-machine'
    const panel=goal?'goal-agent':'schedule-agent',disclosure=goal?'goal-disclosure':'schedule-disclosure'
    const provider=`<bdi>${esc(agent.name||'Agent')}</bdi>`
    const disclosureText=agent.external?' Your prompt and tool results may go to this provider. Charges may apply.':''
    modal(goal?'New goal':existing?'Edit schedule':'New schedule',`<form id="${panel}" ${draft?'data-chat':''} novalidate>
      <label for="${promptId}">${goal?'What should Agent achieve?':'What should Agent do?'}</label>
      <textarea id="${promptId}" rows="${goal||existing||draft?3:2}" maxlength="2000" dir="auto" required aria-describedby="task-hint"
        ${existing?'readonly':''} placeholder="${goal?'Compare my meeting notes and identify open decisions.':'Summarize this week’s notes and draft a short update.'}"></textarea>
      <p class="meta" id="task-hint" role="status"></p>
      ${goal?'':fields}
      ${goal?'':`<details id="schedule-options" class="schedule-details" ${existing||draft?'open':''}>
        <summary>Run on <bdi id="selected-machine"></bdi> · More options</summary>`}
      <label for="${deviceId}">${draft?'Machine from chat':repeatMachine?'Machine from the original task':'Machine'}</label>
      <select id="${deviceId}" ${existing||draft||repeatMachine?'disabled':''}>
        ${choices.filter(d=>!repeatMachine || d.id===machine).map(d=>`<option value="${esc(d.id)}" ${d.id===machine?'selected':''}>${esc(d.name)}${d.online?'':' · Offline'}</option>`).join('')}
      </select>
      ${goal?'<label for="goal-provider">AI provider</label><select id="goal-provider" disabled></select>':`<div class="schedule-destination">
          <div><label for="schedule-name">Schedule name</label><input id="schedule-name" maxlength="60" value="${esc(existing?.name)}" placeholder="Use the task title"></div>
          <div><label for="schedule-zone">Time zone</label><select id="schedule-zone" aria-describedby="schedule-preview"></select></div>
        </div>
      </details>${existing?`<p class="meta">${description}</p>`:''}`}
      <p class="schedule-grant" id="${disclosure}">${goal?'':`${provider} runs in a fresh chat each time, even while you’re away.
        Eligible instructions run automatically on this machine. Other actions need review.${disclosureText}`}</p>
      <div class="row"><button type="submit" class="btn primary" id="${panel}-save" aria-describedby="${disclosure}" disabled>${action}</button>
        <button type="button" class="btn" data-do="close">Cancel</button></div>
    </form>`)
    const form=$('#'+panel),dialog=$('#dialog'),task=$('#'+promptId),name=$('#schedule-name')
    const target=$('#'+deviceId),save=$('#'+panel+'-save')
    task.value=existing?.template.brief||brief
    if(!draft) task.maxLength=promptLimit(task.value)
    // A saved task or a chat draft already has a reviewed prompt. Never
    // resolve its literal text against the current workspace catalog.
    let mentions
    if(!existing && !draft){
      task.labels[0].before(workflowPicker(state().workflows,task))
      mentions=mentionField(task,{references,machine:target})
      task.after(mentions.element)
    }
    setZones?.()
    const requestId=goal?crypto.randomUUID():undefined
    let timing,busy=false,sent=false,invalid=false,modified=false
    const active=()=>dialog.open && form.isConnected && review===check
    const block=message=>{
      const moveFocus=[save,document.body].includes(document.activeElement)
      invalid=true
      save.disabled=true
      save.textContent=action
      $('#modal-error').textContent=message
      if(moveFocus) form.querySelector('[data-do=close]').focus()
    }
    function valid(){
      if(!active()) return false
      if(scope()!==account || !ownerRow({}) || draft && !draft.retained()){
        close()
        form.remove()
        return false
      }
      if(invalid || sent) return sent && !invalid
      if(draft && (!draft.valid() || target.value!==machine)){
        block('This chat, machine or Agent access changed. Close and review the latest reply before saving.')
        return false
      }
      const device=targets(fixed).find(d=>d.id===target.value)
      const source=existing && visible().find(s=>s.id===existing.id)
      if(!allowed() || originalGrant!==grant(state().agent) || originalSchedule!==version(source) ||
        !device || (fixed || repeatMachine) && target.value!==machine || !choices.some(d=>d.id===device.id && d.name===device.name && d.platform===device.platform)){
        block(goal?'The machine or Luma intelligence settings changed. Reopen the goal before starting.':
          'The machine, schedule or Luma intelligence settings changed. Close and review the current settings before saving.')
        return false
      }
      return true
    }
    function check(){
      if(valid() && !sent && !busy) mentions?.refresh()
    }
    review=check
    const providers=goal && goalProviderPicker({target,picker:$('#goal-provider'),terms:$('#goal-disclosure'),
      preferred:suggestion.provider,coordinator:state().pool?.coordinatorId||'mac',changed:update,
      discover:(data,signal)=>api('agent',data,AbortSignal.any([signal,AbortSignal.timeout(20000)]))})
    dialog.addEventListener('close',()=>{
      mentions?.dispose()
      if(goal) providers.dispose()
      if(review===check) review=null
      form.remove()
      if(!sent && !draft && !goal && !dialog.open && document.activeElement===document.body){
        const anchor=existing?document.getElementById('schedule-'+existing.id)?.querySelector('[data-do=sched-edit]'):$('#schedule-new')
        anchor?.focus({preventScroll:true})
      }
    },{once:true})
    const promptText=value=>value.trim().replace(/^agent\s*:\s*/i,'').trim()
    function update(event){
      if(!valid()) return
      if(busy && event) modified=true
      if(!goal && (!event || event.target===target)) $('#selected-machine').textContent=target.selectedOptions[0].text
      if(!goal && (!event || event.target.closest('.schedule-fields') || event.target.id==='schedule-zone'))
        timing=readTiming(existing)
      let text='',error=''
      try{
        const expanded=mentions?mentions.read():task.value
        const limit=draft?2000:promptLimit(expanded)
        if(expanded.length>limit || task.value.length>task.maxLength)
          error=limit>2000?'Use up to 10,000 characters including references.':'Use up to 2,000 characters.'
        text=promptText(expanded)
      }catch(e){error=e.message||'Check the references in the task.'}
      if(!goal && !draft && !existing) task.rows=task.value.length>85 || task.value.includes('\n')?4:2
      error||=text.includes('\0')?'Remove unsupported characters.':
        task.value.trim() && (!text || /^agent\s*:/i.test(text))?'Enter the task after Agent.':''
      const badName=!!name && (name.value.length>60 || /[\p{C}]/u.test(name.value))
      task.setAttribute('aria-invalid',String(!!error))
      name?.setAttribute('aria-invalid',String(badName))
      const hint=$('#task-hint'),message=error || (badName?'Choose a name of up to 60 plain characters.':
        existing?'Task and machine stay fixed.':'Leave out secrets and passwords.')
      if(hint.textContent!==message) hint.textContent=message
      hint.classList.toggle('problem',!!error || badName)
      save.disabled=busy || (goal?!providers.read():!timing) || !text || !!error || badName
      return error?'':text
    }
    form.oninput=update
    target.onchange=update
    // Changing a field or choosing a workflow never implicitly starts work.
    form.onkeydown=e=>{
      if(e.key==='Enter' && e.target.tagName==='INPUT' && !e.isComposing) e.preventDefault()
    }
    form.onsubmit=async event=>{
      event.preventDefault()
      if(event.submitter!==save || busy || !valid() || save.disabled) return
      const prompt=update()
      if(save.disabled || !prompt) return
      const title=name?.value.trim() || promptText(task.value).split('\n\nLuma references\n',1)[0].replace(/\s+/g,' ').replace(/[\p{C}]/gu,'').slice(0,60).replace(/[\uD800-\uDBFF]$/,'').trim() || 'Agent task'
      const selection=goal && providers.read()
      const change=goal?{op:'createAgent',brief:prompt,target:target.value,revision:agent.revision,requestId,...selection}:
        {op:existing?'edit':'createAgent',...(existing?{id:existing.id}:{prompt,target:target.value,...(draft?{draft:draft.ref}:{})}),
          name:title,...timing,revision:agent.revision,consent:true,useDevicePolicy:true}
      modified=false
      busy=save.disabled=true
      save.textContent='Checking…'
      try{await refresh(true)}
      catch{if(active()) block('Reconnect and review the current settings before trying again.');return}
      if(draft && active() && !draft.reconcile()) return block('Could not verify this chat. Reopen it before saving.')
      if(!valid()) return
      // A late refresh or a change while checking must never submit a
      // different expansion than the one reviewed when the user clicked.
      mentions?.refresh()
      if(modified || prompt!==update() || (goal?selection!==providers.read():!timing)){
        busy=false
        save.textContent=action
        update()
        return
      }
      sent=true
      for(const field of form.querySelectorAll('textarea,input,select,button:not([data-do=close])')) field.disabled=true
      save.textContent=goal?'Starting…':'Saving…'
      let result
      try{
        result=await post(goal?'goals':'schedules',change)
        if(goal && !result?.goal?.id) throw Error()
      }catch(error){
        if(active()) block(error.status?error.message:goal?'Could not confirm this goal. Check Goals before trying again.':
          'Could not confirm the save. Check Schedules before trying again.')
        return
      }
      if(!active() || scope()!==account) return
      close()
      navigate(goal?'goals':'schedules')
      const anchor=goal?'goal-'+result.goal.id:existing?'schedule-'+existing.id:'schedule-new'
      document.getElementById(anchor)?.focus()
      toast(goal?'Goal started':existing?'Schedule updated':'Agent task scheduled')
    }
    if(goal) providers.load()
    else update()
    const first=existing?name:task
    first.focus()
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
    modal('Skip the next run?',`<p class="skip-title"></p>
      <dl class="skip-slots"><dt>Skip this slot${s.timeZone===timeZone?' · '+esc(timeZone):''}</dt>${slot(request.expectedNextAt)}
        <dt>Following slot</dt>${slot(request.expectedFollowingAt)}</dl>
      <p>Work already in progress will continue. The schedule stays active for future runs.</p>
      <div class="row">${button('sched-skip-confirm','Skip next','primary',s.id)}${button('close','Cancel')}</div>`)
    const title=$('#dialog .skip-title')
    title.textContent=s.name
    markReferences(title)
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
  function planAgent(brief='',draft,suggestion){
    if(draft){
      const t=draft.timing
      if(!draft.valid() || t.mode!=='agent' || typeof brief!=='string' || !brief.trim() || brief.length>2000 ||
        typeof t.target!=='string' || !t.target || typeof t.timeZone!=='string' || !t.timeZone ||
        !Object.hasOwn(cadences,t.cadence) || t.cadence==='interval' && (!Number.isInteger(t.minutes) || t.minutes<5 || t.minutes>10080) ||
        t.needsTime!==true && (typeof t.firstAt!=='string' || !Number.isFinite(Date.parse(t.firstAt))) ||
        t.day!=null && (!Number.isInteger(t.day) || t.day<1 || t.day>7) ||
        t.date!=null && (typeof t.date!=='string' || !/^\d{4}-\d\d-\d\d$/.test(t.date)))
        throw Error('This schedule draft is unavailable. Check the latest reply.')
    }
    return settings(brief,draft,undefined,suggestion)
  }
  async function command(action,id){
    if(action==='sched-add') return planAgent()
    if(action==='sched-chat'){
      const schedule=visible().find(s=>s.history.some(h=>h.id===id))
      const entry=schedule?.history.find(h=>h.id===id)
      if(!entry?.chatId || !owner(schedule)) throw new Error('This scheduled chat is no longer available.')
      return openScheduled(entry.chatId,entry.id,schedule.id)
    }
    if(action==='sched-skip') return reviewSkip(state().schedules.find(s=>s.id===id))
    if(action==='sched-skip-confirm') return confirmSkip(state().schedules.find(s=>s.id===id))
    if(action==='sched-edit'){
      const s=visible().find(s=>s.id===id)
      if(!s) throw new Error('No such schedule.')
      return settings(s.template.brief,undefined,s)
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
    const agent=visible().find(s=>s.id===id)
    if(!agent || !['sched-run','sched-delete','sched-resume','sched-pause'].includes(action)) throw new Error('No such schedule.')
    if(action==='sched-run' && inProgress(agent,runs())) throw new Error('Check the current run before starting another.')
    if(['sched-run','sched-resume'].includes(action) && (!canSchedule() || agent.needsConsent))
      throw new Error('Open Edit to review this Agent schedule.')
    await post('schedules',{op:action==='sched-delete'?'remove':action.slice(6),id})
    if(action==='sched-delete') close()
    if(action==='sched-run'){
      const node=document.getElementById('schedule-'+id)
      const open=node?.querySelector('.schedule-run [data-do=sched-chat]')
      if(open) open.focus()
      else node?.focus()
    }
  }
  return {agenda,patch,command,canGoal,agentGoal,canSchedule,planAgent,validate:()=>review?.()}
}
