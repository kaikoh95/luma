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
export const ownerRow=(s,data)=>data.self==='mac' && data.account?.id==='owner' &&
  (!data.account.role || data.account.role==='owner') && s && (!s.self || s.self===data.self) && (!s.owner || s.owner===data.self) &&
  (!s.sender || s.sender===data.self) && (!s.accountId || s.accountId===data.account.id) &&
  (!s.account || (s.account.id||s.account)===data.account.id)

const requests={question:'Agent has a question',approval:'Agent needs approval',browser:'Your turn in the browser',
  computer:'Your turn on a device',manual:'Finish on your device'}
// A manual step follows the assigned device, even when it differs from the
// original chat destination. Never use the current composer selection.
export function manualDevice(state,row,last){
  if(state.agent?.canConfigure!==true || row.scheduleId || row.goalId || row.jobId || row.agent?.pending ||
     !row.target || !last || last.received || last.target!==(row.requestedTarget||row.target)) return
  const device=state.devices?.find(d=>d.id===row.target)
  if(device?.online===true && !device.shared && device.accountId==='owner' &&
     ['macos','linux','windows'].includes(device.platform)) return device
}
// Only copy the marker from a pending handoff. Its contents belong exclusively
// to the owner’s exact status read after they enter that conversation.
export function waitingChats({state,history=[],online}){
  if(!online || !ownerRow({},state) || !state.agent?.enabled || state.agent.canConfigure===false ||
    !state.chatSessions?.some(s=>s.agent?.handoff)) return []
  const chats=new Map(),seen=new Set(),waiting=[]
  for(const c of history) chats.set(c.id,chats.has(c.id)?null:c)
  for(const row of state.chatSessions){
    const {chatId,turnId,agent}=row
    if(seen.has(chatId)) continue
    seen.add(chatId)
    const h=agent?.handoff
    if(!h || typeof h.id!=='string' || !h.id || !Object.hasOwn(requests,h.kind) || !chatId || !turnId ||
       row.state!=='running' || row.scheduleId || row.jobId || row.goalId || agent.pending) continue
    const chat=chats.get(chatId),last=chat?.items?.at(-1)
    if(!ownerRow(row,state) || !ownerRow(chat,state) || !ownerRow(last,state) ||
       last.phase!=='running' || last.turnId!==turnId || last.received) continue
    if(h.kind==='computer' && !manualDevice(state,row,last)) continue
    const time=Date.parse(row.updatedAt)
    waiting.push({chatId,turnId,id:h.id,kind:h.kind,label:requests[h.kind],since:Number.isFinite(time)?time:null})
  }
  return waiting.sort((a,b)=>(a.since??Infinity)-(b.since??Infinity))
}
export const requestAttributes=(request,esc)=>`data-turn="${esc(request.turnId)}" data-handoff="${esc(request.id)}" data-kind="${esc(request.kind)}"`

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

// A resume bit in either cached history or a compact coordinator snapshot is
// insufficient by itself. Both must describe this exact delivered turn.
export function resumableSession({state,chat,session,online}){
  const self=state?.self,account=state?.account?.id
  if(online!==true || !self || !account || state.agent?.enabled!==true || !chat?.id || !session?.turnId ||
    session.browserStart || session.agent?.resume!==true || session.chatId!==chat.id || !Array.isArray(chat.items) ||
    state.chatSessions?.find(s=>s.chatId===chat.id)!==session) return
  const last=chat.items.at(-1)
  if(last?.turnId!==session.turnId || last.phase!==session.state || last.received!==true ||
    typeof last.text!=='string' || !last.text.trim() || typeof last.reply!=='string' || !last.reply.trim()) return
  if(session.state==='stopped'){
    if(session.agent?.paused!==true || last.agent?.paused!==true) return
  }else if(!['failed','complete'].includes(session.state)) return
  const sender=state.devices?.find(d=>d.id===self)
  if(!sender || sender.shared || (sender.accountId && sender.accountId!==account) ||
    (state.account.role && state.account.role!=='owner')) return
  for(const row of [chat,last,session]){
    if((row.self && row.self!==self) || (row.sender && row.sender!==self) ||
      (row.accountId && row.accountId!==account) || (row.account && (row.account.id||row.account)!==account)) return
  }
  for(const row of [session,last]){
    if(row.agent?.resume!==true || row.agent.pending || row.jobId || row.goalId || row.offerId) return
    if(row.agent.steps!=null && !Array.isArray(row.agent.steps)) return
    for(const step of row.agent.steps||[]){
      if(!step || step.state==='running') return
      if(!step.jobId) continue
      const job=state.jobs?.find(j=>j.id===step.jobId)
      if(step.state!=='done' || (job && (job.from!==self || job.status!=='done'))) return
    }
  }
  const target=session.requestedTarget||session.target
  if(!target || target!==last.target) return
  const device=state.devices.find(d=>d.id===target)
  if(device?.online!==true || (device.accountId && device.accountId!==account && !device.shared)) return
  return target
}

function readySection(rows){
  if(!rows.length) return ''
  const group=items=>`<div class="agenda">${items.join('')}</div>`
  const more=rows.length-3
  return `<section class="ready-sessions" aria-labelledby="ready-heading">
    <h3 id="ready-heading" class="heading">Ready to continue <span class="badge">${rows.length}</span></h3>
    ${group(rows.slice(0,3))}
    ${more>0?`<details data-key="ready-more"><summary>Show ${more} more ${more===1?'chat':'chats'}</summary>${group(rows.slice(3))}</details>`:''}</section>`
}

export function liveSessions({state,history=[],esc,icon,online,busy}){
  if(!state?.self || !state.chatSessions?.length || !history.length) return ''
  const {self}=state
  const attention=waitingChats({state,history,online})
  const chats=new Map(),duplicate=new Set()
  for(const chat of history){
    if(chats.has(chat.id)) duplicate.add(chat.id)
    chats.set(chat.id,chat)
  }
  const jobs=new Map((state.jobs||[]).map(j=>[j.id,j]))
  const goals=new Map((state.goals||[]).map(g=>[g.id,g]))
  const devices=new Map((state.devices||[]).map(d=>[d.id,d]))
  const rows=[],ready=[],seen=new Set()
  for(const session of state.chatSessions){
    const {chatId,agent}=session
    const chat=chats.get(chatId)
    // Open only a known conversation. The app restores active chats missing
    // from local storage before rendering this panel.
    if(!chat || seen.has(chatId) || (session.self && session.self!==self) || (chat.self && chat.self!==self)) continue
    seen.add(chatId)
    if(agent?.handoff){
      const index=attention.findIndex(h=>h.chatId===chatId && h.turnId===session.turnId)
      if(index<0) continue
      const request=attention[index],machine=short(devices.get(session.target)?.name,44)
      const time=request.since===null?'':new Date(request.since).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})
      const info=[machine,time?'Waiting since '+time:'Waiting for your input'].filter(Boolean).join(' · ')
      const symbol={question:'MessageSquareText',approval:'ShieldCheck',browser:'Globe',computer:'Monitor',manual:'Monitor'}[request.kind]
      rows.push({priority:index-attention.length,markup:`<button class="live-session" type="button" id="live-${esc(chatId)}"
        data-do="chat" data-id="${esc(chatId)}" ${requestAttributes(request,esc)}
        aria-label="${esc('Open chat, '+request.label+'. '+info)}">
        <span class="tile amber" aria-hidden="true">${icon(symbol)}</span>
        <span class="flex live-copy"><span class="live-name">${request.label}</span>
          <span class="live-info meta" dir="auto">${esc(info)}</span></span>
        <span class="live-state review">Open chat</span>${icon('ChevronRight')}</button>`})
      continue
    }
    const destination=resumableSession({state,chat,session,online})
    if(destination && !duplicate.has(chatId) && !busy?.(chat)){
      const device=devices.get(destination)
      const machine=[device.shared && short(device.accountName,24),short(device.name,44)].filter(Boolean).join(' · ')
      const title=short(chat.title,72)||'Agent task'
      const [label,symbol,tint]=session.state==='stopped'?['Paused','Pause','violet']:
        session.state==='failed'?['Interrupted','History','amber']:['Verified','CircleCheck','teal']
      const info=label+' · '+(machine||'Original machine')
      ready.push(`<button class="ready-chat" type="button" id="ready-${esc(chatId)}" data-do="chat"
        data-id="${esc(chatId)}" data-checkpoint="${esc(session.turnId)}" aria-label="${esc('Open chat for review, '+title+'. '+info)}">
        <span class="tile ${tint}" aria-hidden="true">${icon(symbol)}</span>
        <span class="flex live-copy"><span class="live-name cut" dir="auto">${esc(title)}</span>
          <span class="live-info meta" dir="auto">${esc(info)}</span></span>
        <span class="ready-open">Open chat</span>${icon('ChevronRight')}</button>`)
      continue
    }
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
  const shelf=readySection(ready)
  if(!rows.length) return shelf
  rows.sort((a,b)=>a.priority-b.priority)
  const visible=Math.max(4,attention.length),more=rows.length-visible
  const group=items=>`<div class="agenda">${items.map(r=>r.markup).join('')}</div>`
  return `<section class="live-sessions" aria-labelledby="live-heading">
    <h3 id="live-heading" class="heading">Work in progress <span class="badge" aria-live="polite" aria-atomic="true">${rows.length}</span></h3>
    ${group(rows.slice(0,visible))}
    ${more>0?`<details data-key="live-more"><summary>Show ${more} more ${more===1?'conversation':'conversations'}</summary>${group(rows.slice(visible))}</details>`:''}</section>`+shelf
}
