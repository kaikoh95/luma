// chatSessions contains only this sender's latest turn in each conversation.
// Incoming requests in state.jobs remain in the normal approval list. Never
// derive a conversation from a job or use another sender's request as a title.
const labels={review:'Review',blocked:'Blocked',running:'Running',queued:'Queued',waiting:'Waiting'}
const actionNames={launch:'Open app',open_url:'Open link',browse:'Open browser',timer:'Start timer',note:'Save note',
  maps:'Search Maps',reminder:'Add reminder',clipboard:'Copy text',shortcut:'Run shortcut',volume:'Set volume',window:'Move window'}
const icons={review:['Inbox','amber'],blocked:['CircleAlert','amber'],queued:['Hourglass','blue'],
  waiting:['Clock3','blue'],running:['MessageSquareText','teal'],agent:['Layers3','violet'],goal:['ListChecks','teal']}
const short=(value,n=64)=>{
  const clean=typeof value==='string'?value.replace(/\s+/g,' ').replace(/[\p{C}]/gu,'').trim():''
  return clean.length>n?clean.slice(0,n-1).trimEnd().toWellFormed()+'…':clean
}

function describe(session,goal,job,self){
  const {state,agent}=session
  const step=goal?.steps?.[goal.index]
  const count=goal?.steps?.length||0
  const progress=step?'Step '+(goal.index+1)+' of '+count+' · ':''
  if(goal && ['cancelled','complete'].includes(goal.state)) return
  if(goal?.state==='blocked') return ['blocked',3,progress+(short(step?.title)||'Check the last step')]
  if(state==='failed') return
  if(job?.status==='pending' || job?.status==='running'){
    const action=Object.hasOwn(actionNames,job.action)?actionNames[job.action]:'Device action'
    const name=(agent?.pending?'Agent proposal · ':progress)+action
    if(job.status==='running') return ['running',4,progress+action+' · Awaiting receipt']
    if(job.approvedUntil>Date.now()) return ['waiting',6,progress+action+' · Approved']
    return ['review',agent?.pending?0:1,name+(job.target===self?' · Review here':' · Review on device')]
  }
  if(goal?.state==='planned') return ['review',2,'Check the plan'+(count?' · '+count+(count===1?' step':' steps'):'')]
  if(goal?.state==='review') return ['review',2,goal.mode==='write'?'Read the final draft':'Check the completed steps']
  if(goal?.state==='active') return ['running',4,progress+(short(step?.title)||'Working on the plan')]
  if(state==='review') return ['review',2,session.goalId?'Check the plan':'Choose a machine']
  if(state==='queued') return ['queued',5,short(session.detail)||'Waiting for the model']
  if(state==='waiting'){
    if(session.jobId || session.goalId) return
    return ['waiting',6,short(session.detail)||'Waiting for a response']
  }
  if(state!=='running') return
  const active=agent?.steps?.findLast(step=>step.state==='running')
  if(agent?.pending && job) return ['running',4,'Agent · Checking receipt']
  const detail=short(active?.title)||short(session.detail)||'Working in the background'
  return ['running',4,(agent?'Agent · ':'')+detail]
}

export function liveSessions({state,history=[],esc,icon}){
  if(!state?.self || !state.chatSessions?.length || !history.length) return ''
  const {self}=state
  const chats=new Map(history.map(c=>[c.id,c]))
  const jobs=new Map((state.jobs||[]).map(j=>[j.id,j]))
  const goals=new Map((state.goals||[]).map(g=>[g.id,g]))
  const devices=new Map((state.devices||[]).map(d=>[d.id,d]))
  const rows=[],seen=new Set()
  for(const session of state.chatSessions){
    const {chatId,agent}=session
    const chat=chats.get(chatId)
    // Open only a known conversation. The app restores active chats missing
    // from local storage before rendering this panel.
    if(!chat || seen.has(chatId) || (session.self && session.self!==self) || (chat.self && chat.self!==self)) continue
    seen.add(chatId)
    if(!['running','queued','waiting','review','failed'].includes(session.state)) continue
    const goal=goals.get(session.goalId)
    const step=goal?.steps?.[goal.index]
    const job=jobs.get(agent?.pending||step?.jobId||session.jobId)
    if((goal && (goal.owner||'mac')!==self) || (job && job.from!==self)) continue
    const description=describe(session,goal,job,self)
    if(!description) continue
    const [phase,priority,detail]=description
    const target=job?.target||step?.target||agent?.steps?.findLast(s=>s.state==='running')?.target||session.target
    const device=devices.get(target)
    const machine=device?[(device.shared && short(device.accountName,24)),short(device.name,44),
      device.online===false?'Offline':''].filter(Boolean).join(' · '):'Unavailable machine'
    const title=short(chat.title,72)||(agent?'Agent task':'Background task')
    const info=machine+' · '+detail
    const [symbol,tint]=icons[phase==='running'?(agent?'agent':goal?'goal':'running'):phase]
    const label=labels[phase]
    rows.push({priority,markup:`<button class="live-session" type="button" id="live-${esc(chatId)}" data-do="chat" data-id="${esc(chatId)}"
      aria-label="${esc('Open conversation, '+title+'. '+label+'. '+info)}">
      <span class="tile ${tint}" aria-hidden="true">${icon(symbol)}</span>
      <span class="flex live-copy"><span class="live-name cut" dir="auto">${esc(title)}</span>
      <span class="live-info meta" dir="auto">${esc(info)}</span></span>
      <span class="live-state ${phase}">${label}</span>${icon('ChevronRight')}</button>`})
  }
  if(!rows.length) return ''
  rows.sort((a,b)=>a.priority-b.priority)
  const group=items=>`<div class="agenda">${items.map(r=>r.markup).join('')}</div>`
  return `<section class="live-sessions" aria-labelledby="live-heading">
    <h3 id="live-heading" class="heading">Work in progress <span class="badge" aria-live="polite" aria-atomic="true">${rows.length}</span></h3>
    ${group(rows.slice(0,4))}
    ${rows.length>4?`<details data-key="live-more"><summary>Show ${rows.length-4} more ${rows.length===5?'conversation':'conversations'}</summary>${group(rows.slice(4))}</details>`:''}</section>`
}
