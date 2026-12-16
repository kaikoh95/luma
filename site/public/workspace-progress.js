// Join the current sender's sessions to this pool's own conversations.
// Jobs and goals supply status only. Never list unrelated pool activity.
function progressRows(state,threads,turns,waiting){
  if(!state?.self || !turns.size) return []
  const machines=new Map(state.devices.map(d=>[d.id,d]))
  const jobs=new Map(state.jobs.map(j=>[j.id,j]))
  const goals=new Map(state.goals.map(g=>[g.id,g]))
  const rows=[]
  // A scheduled Agent run has no encrypted conversation until the owner
  // opens it. Use its public schedule name here, never the task prompt.
  const scheduled=[]
  if(state.account?.role==='owner'){
    const known=new Set(threads.map(thread=>thread.id))
    for(const [id,t] of turns){
      if(!t.scheduleId || !t.turnId || t.chatId!==id || known.has(id) ||
         (t.accountId && t.accountId!==state.account.id) || !['queued','running','waiting'].includes(t.state)) continue
      const s=state.schedules?.find(item=>item.id===t.scheduleId)
      if(s && (s.owner!==state.self || s.template?.mode!=='agent')) continue
      scheduled.push({id,title:s?.name||t.scheduleName||'Scheduled Agent task',scheduleId:t.scheduleId})
    }
  }
  for(const {id,title,scheduleId} of [...threads,...scheduled]){
    const t=turns.get(id)
    if(!t || (t.self && t.self!==state.self) || !['queued','running','waiting','review','failed'].includes(t.state)) continue
    const goal=goals.get(t.goalId),step=goal?.steps[goal.index]
    if(goal && goal.owner!==state.self) continue
    const blocked=goal?.state==='blocked'
    if(t.state==='failed' && !blocked) continue
    const agent=t.agent,job=jobs.get(agent?.pending||t.jobId||step?.jobId)
    if(job && job.from!==state.self) continue
    const pending=job?.status==='pending' && !job.approvedUntil
    const proposal=pending && agent?.pending===job.id
    const action=agent?.steps?.find(s=>s.state==='running')||agent?.steps?.at(-1)
    const choose=t.state==='review' && !t.goalId
    const target=job?.target||step?.target||action?.target||t.target
    const device=machines.get(target)
    const machine=device?.platform==='web'?'Coordinator':device?
      [device.shared && device.accountName,device.name].filter(Boolean).join(' · '):'Unavailable machine'
    const input=waiting?.get(id)
    if(input){
      rows.push({id,title:title||'Untitled chat',machine,input,priority:-1,badge:'Review',route:'input',
        detail:input.label+' · Waiting for your input'})
      continue
    }
    const route=choose?'machines':goal?'goal':proposal?'proposal':pending && job.canReview?'request':'chat'
    const priority=proposal?0:pending?1:t.state==='review'?2:blocked?3:t.state==='running'?4:t.state==='queued'?5:6
    const badge=['Review','Review','Review','Blocked','Running','Queued','Waiting'][priority]
    const detail=choose?'Choose a machine':proposal?'Agent · '+(action?.title||'Review proposed action'):
      pending?(job.canReview?'Review in History':'Review on the destination'):
      blocked?(step?.title||'Goal needs attention'):
      agent && t.state==='running' && action?.title?'Agent · '+action.title:t.detail
    rows.push({id,title:title||'Untitled chat',machine,detail,priority,badge,route,goalId:goal?.id,jobId:job?.id,
      ...(scheduleId?{route:'scheduledChat',scheduleId,turnId:t.turnId}:{})})
  }
  // The encrypted conversation list is already newest first within each priority.
  return rows.sort((a,b)=>a.priority-b.priority)
}

export const pausedByUser=t=>t?.state==='stopped' && t.agent?.paused===true
export function resumable(t){
  if(t?.browserStart || t?.agent?.resume!==true || t.agent.pending || t.jobId || t.goalId || t.offerId ||
     !(['failed','complete'].includes(t.state) || pausedByUser(t))) return false
  const steps=t.agent.steps
  return steps==null || (Array.isArray(steps) &&
    steps.every(step=>step && step.state!=='running' && (!step.jobId || step.state==='done')))
}

// The latest authenticated summary and the latest committed prompt/reply
// must agree. Never infer a checkpoint from activity, drafts or error text.
export function readyRows(state,threads,turns,receipts){
  if(!state?.self || state.agent?.enabled!==true || !receipts?.size ||
     (state.account?.role && state.account.role!=='owner')) return []
  const machines=new Map(state.devices.map(d=>[d.id,d]))
  const rows=[]
  for(const {id,title} of threads){
    const t=turns.get(id)
    if(!resumable(t) || t.chatId!==id || !t.turnId || receipts.get(id)!==t.turnId ||
       (t.self!==undefined && t.self!==state.self) || (t.accountId && t.accountId!==state.account?.id)) continue
    const device=machines.get(t.requestedTarget||t.target)
    if(!device || device.platform==='web' || device.online!==true ||
       (!device.shared && device.accountId && device.accountId!==state.account?.id)) continue
    const machine=[device.shared && device.accountName,device.name].filter(Boolean).join(' · ')
    const {rounds,files}=t.agent
    const count=(n,unit)=>Number.isSafeInteger(n) && n>0?n+' '+unit+(n===1?'':'s'):''
    const detail=[count(rounds,'round'),count(files?.length,'saved file')].filter(Boolean).join(' · ')||'Verified work'
    const badge=pausedByUser(t)?'Paused':t.state==='failed'?'Interrupted':'Checkpoint'
    rows.push({id,turnId:t.turnId,route:'checkpoint',title:title||'Untitled chat',machine,detail,badge})
  }
  return rows
}

// One row per unfinished goal, even if its schedule was removed or a previous
// draft reopened. Scheduled Agent chats live in Work in progress above.
const runTime=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
export function scheduledRows(state,now=Date.now()){
  if(!state?.self) return []
  const priority={blocked:0,active:1,review:2}
  const runs=(state.goals||[]).filter(g=>g.owner===state.self && g.scheduleId && g.id && Object.hasOwn(priority,g.state))
  if(!runs.length) return []
  const schedules=new Map((state.schedules||[]).map(s=>[s.id,s]))
  const jobs=new Map((state.jobs||[]).map(j=>[j.id,j]))
  const machines=new Map((state.devices||[]).map(d=>[d.id,d]))
  const rows=[]
  for(const goal of runs){
    const schedule=schedules.get(goal.scheduleId)
    if(schedule && schedule.owner!==state.self) continue
    const step=goal.steps?.[goal.index],job=jobs.get(step?.jobId)
    if(job && job.from!==state.self) continue
    const device=machines.get(job?.target||step?.target||goal.target)
    const machine=step?.kind!=='action'?'Coordinator':device?
      [device.shared && device.accountName,device.name].filter(Boolean).join(' · '):'Unavailable machine'
    let badge='Running',message=''
    if(goal.state==='blocked'){
      badge='Blocked'
      message='Needs attention'
    }else if(goal.state==='review'){
      badge='Review'
      const at=Date.parse(goal.createdAt)
      const title=goal.mode==='write'?'Draft':'Run'
      message=Number.isFinite(at)?title+' from '+runTime.format(at):title+' ready'
    }else if(step?.kind==='wait'){
      badge='Waiting'
      const at=+new Date(step.until)
      message=Number.isFinite(at)?'Resumes '+runTime.format(at):'Scheduled wait'
    }else if(job?.status==='pending'){
      if(device?.online===false){badge='Waiting';message='Device offline'}
      else if(job.approvedUntil>now){badge='Waiting';message='Approved, awaiting device'}
      else{badge='Review';message=job.canReview?'Review in History':'Review on the destination'}
    }else if(job?.status==='running'){
      badge='Waiting'
      message='Awaiting receipt'
    }
    const progress=step && goal.state!=='review'?'Step '+(goal.index+1)+' of '+goal.steps.length:''
    const detail=[progress,message].filter(Boolean).join(' · ')
    rows.push({id:goal.id,goalId:goal.id,route:'schedule',title:schedule?.name||goal.scheduleName||'Scheduled run',
      machine,detail,badge,priority:priority[goal.state]})
  }
  return rows.sort((a,b)=>a.priority-b.priority)
}

function progressList(open,prefix,key,noun,limit){
  const part=id=>document.getElementById(prefix+'-'+id)
  const root=part('progress'),count=part('count'),list=part('list'),more=part('more')
  const summary=more.querySelector('summary'),extra=more.querySelector('ul')
  let snapshot=''
  const label=(tag,text)=>{
    const el=document.createElement(tag)
    el.textContent=text
    return el
  }
  function item(row){
    const li=document.createElement('li'),button=document.createElement('button')
    const text=document.createElement('span'),title=label('strong',row.title)
    title.dir='auto'
    const meta=label('small',[row.machine,row.detail].filter(Boolean).join(' · '))
    const destination={input:'Review in chat',machines:'Choose a machine',goal:'Open goal',schedule:'Open scheduled run',scheduledChat:'Open chat',request:'Review device request',proposal:'Review in chat',checkpoint:'Review in chat',chat:'Open chat'}[row.route]
    const hint=label('span',destination)
    hint.className='sr-only'
    text.append(title,meta)
    button.type='button'
    button.dataset[key]=row.id
    button.dataset.status=row.badge
    button.title=destination+' · '+row.title
    button.append(text,label('span',row.badge),hint)
    button.onclick=()=>{if(root.contains(button)) open(row)}
    li.append(button)
    return li
  }
  function reset(){
    snapshot=''
    root.hidden=more.hidden=true
    more.open=false
    count.textContent=summary.textContent=''
    list.replaceChildren()
    extra.replaceChildren()
  }
  function render(rows){
    if(!rows.length){
      if(snapshot) reset()
      return
    }
    // Only repaint for visible fields. Polling timestamps, resource readings,
    // newly received chat messages and other jobs shouldn't disturb focus.
    const next=JSON.stringify(rows)
    if(snapshot===next) return
    snapshot=next
    const focused=document.activeElement
    const selected=root.contains(focused) && focused.dataset[key]
    root.hidden=false
    count.textContent=String(rows.length)
    list.replaceChildren(...rows.slice(0,limit).map(item))
    extra.replaceChildren(...rows.slice(limit).map(item))
    more.hidden=rows.length<=limit
    if(more.hidden) more.open=false
    const n=rows.length-limit
    summary.textContent=more.hidden?'':'Show '+n+' more '+noun+(n===1?'':'s')
    if(selected || (focused===summary && more.hidden)){
      const same=[...root.querySelectorAll('button')].find(b=>b.dataset[key]===selected)
      if(same && extra.contains(same)) more.open=true
      ;(same||list.querySelector('button')).focus({preventScroll:true})
    }
  }
  return {render,reset}
}

export function workPanel({open}){
  const chats=progressList(open,'work','chat','conversation',4)
  const scheduled=progressList(open,'scheduled','goal','run',3)
  const ready=progressList(open,'ready','chat','conversation',3)
  return {
    render(state,threads,turns,checkpoints,waiting){
      chats.render(progressRows(state,threads,turns,waiting))
      scheduled.render(scheduledRows(state))
      ready.render(checkpoints)
    },
    reset(){chats.reset();scheduled.reset();ready.reset()}
  }
}
