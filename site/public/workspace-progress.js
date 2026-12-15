// Join the current sender's sessions to this pool's own conversations.
// Jobs and goals supply status only. Never list unrelated pool activity.
function progressRows(state,threads,turns){
  if(!state?.self || !turns.size) return []
  const machines=new Map(state.devices.map(d=>[d.id,d]))
  const jobs=new Map(state.jobs.map(j=>[j.id,j]))
  const goals=new Map(state.goals.map(g=>[g.id,g]))
  const rows=[]
  for(const {id,title} of threads){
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
    const route=choose?'machines':goal?'goal':proposal?'proposal':'chat'
    const priority=proposal?0:pending?1:t.state==='review'?2:blocked?3:t.state==='running'?4:t.state==='queued'?5:6
    const badge=['Review','Review','Review','Blocked','Running','Queued','Waiting'][priority]
    const detail=choose?'Choose a machine':proposal?'Agent · '+(action?.title||'Review proposed action'):
      pending?(job.canReview?'Review in Activity':'Review on the destination'):
      blocked?(step?.title||'Goal needs attention'):
      agent && t.state==='running' && action?.title?'Agent · '+action.title:t.detail
    rows.push({id,title:title||'Untitled chat',machine,detail,priority,badge,route,goalId:goal?.id})
  }
  // The encrypted conversation list is already newest first within each priority.
  return rows.sort((a,b)=>a.priority-b.priority)
}

export function workPanel({open}){
  const root=document.getElementById('work-progress'),count=document.getElementById('work-count')
  const list=document.getElementById('work-list'),more=document.getElementById('work-more')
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
    const destination={machines:'Choose a machine',goal:'Open goal',proposal:'Review in chat',chat:'Open chat'}[row.route]
    const hint=label('span',destination)
    hint.className='sr-only'
    text.append(title,meta)
    button.type='button'
    button.dataset.chat=row.id
    button.dataset.status=row.badge
    button.title=destination+' · '+row.title
    button.append(text,label('span',row.badge),hint)
    button.onclick=()=>open(row)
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
  function render(state,threads,turns){
    const rows=progressRows(state,threads,turns)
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
    const selected=root.contains(focused) && focused.dataset.chat
    root.hidden=false
    count.textContent=String(rows.length)
    list.replaceChildren(...rows.slice(0,4).map(item))
    extra.replaceChildren(...rows.slice(4).map(item))
    more.hidden=rows.length<=4
    if(more.hidden) more.open=false
    const n=rows.length-4
    summary.textContent=more.hidden?'':'Show '+n+' more conversation'+(n===1?'':'s')
    if(selected || (focused===summary && more.hidden)){
      const same=[...root.querySelectorAll('button')].find(b=>b.dataset.chat===selected)
      if(same && extra.contains(same)) more.open=true
      ;(same||list.querySelector('button')).focus({preventScroll:true})
    }
  }
  return {render,reset}
}
