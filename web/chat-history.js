// Reconcile a local change with another window's commits. The common path
// compares two strings and avoids parsing the entire log on each refresh.
export function readChats(raw){
  const data=JSON.parse(raw||'[]')
  if(!Array.isArray(data)) return []
  return data.filter(c=>typeof c?.id==='string' && Array.isArray(c.items))
}
const byId=list=>new Map(list.map(c=>[c.id,c]))
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const key=(item,i)=>item.turnId||'legacy-'+i
const byTurn=items=>new Map(items.map((item,i)=>[key(item,i),item]))
const finished=msg=>msg.received && ['complete','stopped','failed'].includes(msg.phase)

function mergeChat(chat,before,other,changed){
  // A clear keeps a running task reachable without keeping its prompt.
  // Discard old object references as well, including outstanding callbacks.
  if(before && other.items.some(msg=>!msg.text && msg.turnId &&
      before.items.some(old=>old.turnId===msg.turnId && old.text))) return other
  if(same(other,before)) return chat
  const placeholder=!before && !chat.items.some(m=>m.text)
  const known=byTurn(before?.items||[])
  const local=byTurn(chat.items)
  const items=other.items.map((next,i)=>{
    const id=key(next,i),old=known.get(id),item=local.get(id)
    local.delete(id)
    if(!item) return next
    if(same(next,old) || same(next,item)) return item
    // A brief background placeholder must never replace a submitted prompt,
    // a newer receipt, or the in-flight object awaiting the original reply.
    if(!next.text && item.text || finished(item) && !finished(next)) return item
    if(!same(item,old) && !finished(next) && (item.received || !next.received && item.text)) return item
    for(const field of Object.keys(item)) if(!Object.hasOwn(next,field)) delete item[field]
    Object.assign(item,next)
    return item
  })
  for(const [id,item] of local) if(!known.has(id)) items.push(item)
  for(const field of ['title','target','agentMode','luma']){
    if(chat[field]===before?.[field] || placeholder) chat[field]=other[field]
  }
  chat.items=items
  changed(chat)
  return chat
}

export function mergeChats(base,local,latest,changed=()=>{}){
  const original=byId(base),here=byId(local)
  const existing=latest.map(other=>{
    const chat=here.get(other.id)
    if(!chat) return other
    here.delete(chat.id)
    return mergeChat(chat,original.get(chat.id),other,changed)
  })
  // Missing IDs that existed at the last read were removed elsewhere.
  const created=[...here.values()].filter(c=>!original.has(c.id))
  return [...created,...existing]
}

// The two endpoints own separate journals. A projection lives in memory only.
// Anchor to turn IDs, not wall clocks, so a fast client clock cannot move
// an assistant reply away from its prompt or hide a newer unsent message.
export function mergeLinkedTurns(local,linked,turnOf,expand){
  if(!linked?.length) return local
  const starts=new Map(),ends=new Map()
  local.forEach((item,i)=>{
    const turn=turnOf(item)
    if(!turn) return
    if(!starts.has(turn)) starts.set(turn,i)
    ends.set(turn,i+1)
  })
  const at=new Map()
  let cursor=0
  for(let i=linked.length-1;i>=0;i--){
    const row=linked[i]
    if(starts.has(row.turnId)) continue
    cursor=Math.max(cursor,starts.get(row.after)??ends.get(row.before)??0)
    if(!at.has(cursor)) at.set(cursor,[])
    at.get(cursor).push(...expand(row))
  }
  const result=[]
  for(let i=0;i<=local.length;i++){
    if(at.has(i)) result.push(...at.get(i))
    if(i<local.length) result.push(local[i])
  }
  return result
}

const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
// Only attach live progress to the matching owner, chat and current turn.
// Never write this state into the projected transcript.
export function linkedSession(state,head){
  if(!head?.linked || !head.linkedControl || state?.account?.role!=='owner' || state.account.id!=='owner') return head
  const live=state.linkedChatSessions?.find(s=>s.linked===true && s.linkedControl===true &&
    s.chatId===head.chatId && s.turnId===head.turnId && ['queued','running','waiting'].includes(s.state))
  return live?{...head,...live,linkedStopOnly:!!(head.linkedStopOnly || live.linkedStopOnly)}:head
}

export function linkedChildTurn(child,parent){
  return !!(child?.linked && parent?.linked && parent.luma && child.parentChatId===parent.chatId &&
    child.parentTurnId===parent.turnId && parent.delegates?.some(task=>task.chatId===child.chatId &&
      task.turnId===child.turnId && task.target===(child.requestedTarget||child.target)))
}

// The original sender owns the long poll. Other clients receive coordinator
// updates with each state snapshot, without a second stream.
export function linkedProgress(session){
  const {agent}=session
  const events=(agent.steps||[]).slice(-3).filter(s=>s.title).map((step,seq)=>
    ({seq,kind:'tool',text:step.title,target:step.target}))
  const text=session.detail || events.at(-1)?.text || 'Working on your request'
  if(events.at(-1)?.text!==text) events.push({seq:events.length,kind:'progress',text,target:session.target})
  return {session,cursor:agent.serial,events}
}

// Keep explicit follow-ups local to this page. A poll, navigation or repeated
// receipt can claim a draft only once. An exact manual wait can also
// accept a follow-up as a new turn. It never counts as a handback.
export function followUps(){
  const pending=new Map()
  function review(chatId){
    const entry=pending.get(chatId)
    if(entry) entry.review=true
  }
  return {
    add(entry){
      if(!entry.chatId || !entry.turnId || !entry.text?.trim() || pending.has(entry.chatId)) return false
      pending.set(entry.chatId,{...entry,review:false})
      return true
    },
    get:chatId=>pending.get(chatId),
    remove:chatId=>pending.delete(chatId),
    clear:()=>pending.clear(),
    values:()=>pending.values(),
    review,
    check({chatId,turnId,scope,target,provider,phase,received,manualHandoffId}){
      const queued=pending.get(chatId)
      if(!queued) return
      if(scope!==queued.scope){pending.delete(chatId);return}
      if(queued.review) return
      if(turnId!==queued.turnId || target!==queued.target || provider!==queued.provider ||
        queued.manualHandoffId && queued.manualHandoffId!==manualHandoffId ||
        !['sending','checking','queued','running','waiting','complete'].includes(phase)){
        review(chatId)
        return
      }
      if(manualHandoffId!==undefined){
        if(phase!=='running' || typeof manualHandoffId!=='string' || !manualHandoffId) return
      }else if(phase!=='complete' || received!==true) return
      pending.delete(chatId)
      return queued
    }
  }
}
const screenStages={running:'In progress',waiting:'Waiting for you',complete:'Complete',stopped:'Stopped',failed:'Needs attention'}
// An explicit screen task is a transcript entry, never a request to the
// planner. Rebuild the receipt instead of saving untrusted screen details.
const screenResults=new Set(['Checkbox checked','Checkbox cleared','Tab selected','Option selected','New controls appeared','Window controls changed'])
export function screenTaskTurn({chatId,taskId,target,text,stage,steps,application,previousTurnId,result}){
  const id=value=>typeof value==='string' && /^[\w-]{1,96}$/.test(value)
  if(!id(chatId) || !uuid(taskId) || taskId[14]==='8' || !id(target) || !Object.hasOwn(screenStages,stage) ||
    previousTurnId!==undefined && (!uuid(previousTurnId) || previousTurnId[14]==='8' || previousTurnId===taskId) ||
    typeof text!=='string' || !text.trim() || text.length>1000) throw Error('Invalid screen task.')
  const app=typeof application==='string' && /^[\p{L}][\p{L} .()\-]{0,47}$/u.test(application)?application.trim():''
  const count=Number.isSafeInteger(steps) && steps>=0 && steps<=100?steps+' '+(steps===1?'step':'steps'):''
  const reply=[app || 'Screen task',screenStages[stage],count,stage==='complete' && screenResults.has(result)?result:''].filter(Boolean).join(' · ')
  return {chatId,turnId:taskId,target,text:text.trim(),reply,...(previousTurnId?{previousTurnId}:{})}
}
export function recordScreenTask(list,{chatId,turnId,target,text,reply,previousTurnId},known=false){
  let chat=list.find(c=>c.id===chatId)
  const existing=chat?.items.find(m=>m.turnId===turnId)
  if(existing){
    if(!existing.screenTask || existing.linked || existing.target!==target || existing.text!==text) throw Error('Screen task changed.')
    existing.reply=reply
    return {chat,item:existing}
  }
  if(known || list.some(c=>c.items.some(m=>m.turnId===turnId))) throw Error('Screen task changed or removed.')
  if(previousTurnId!==undefined){
    // Pin the first append to the exact local receipt the user saw. Later
    // progress updates only change this task, even after another follow-up.
    const head=chat?.items.at(-1)
    if(!uuid(previousTurnId) || head?.turnId!==previousTurnId || head.linked || !head.text ||
      !head.received || !(head.screenTask || finished(head))) throw Error('Screen task changed or removed.')
  }else{
    if(chat) throw Error('Screen task changed or removed.')
    chat={id:chatId,title:titleFor(text),target,items:[]}
    list.unshift(chat)
  }
  // Screen progress is delivered by the sharing session. A coordinator
  // turn ID for a follow-up will only exist when the person sends it.
  const item={turnId,target,text,reply,screenTask:true,received:true,model:'Screen task'}
  chat.items.push(item)
  return {chat,item}
}
const phases=new Set(['queued','running','waiting','complete','failed','stopped','review'])
const machine=id=>id==='mac' || uuid(id)
const delegationRefs=row=>((row.parentChatId===undefined && row.parentTurnId===undefined) ||
  (!row.luma && uuid(row.parentChatId) && uuid(row.parentTurnId))) &&
  (row.delegates===undefined || (row.luma && Array.isArray(row.delegates) && row.delegates.length<=32 &&
    row.delegates.every(task=>uuid(task?.chatId) && uuid(task.turnId) && machine(task.target) && phases.has(task.state))))
const projectionRow=row=>uuid(row?.chatId) && uuid(row.turnId) &&
  machine(row.target) && phases.has(row.state) && delegationRefs(row) &&
  (row.requestedTarget===undefined || row.requestedTarget==='mac' || uuid(row.requestedTarget)) &&
  (row.linkedControl===undefined || row.linkedControl===true && ['queued','running','waiting'].includes(row.state)) &&
  (row.linkedStopOnly===undefined || row.linkedStopOnly===true && row.linkedControl===true) &&
  typeof row.text==='string' && typeof row.reply==='string' && typeof row.luma==='boolean' &&
  typeof row.updatedAt==='string' && Number.isFinite(Date.parse(row.updatedAt)) &&
  [row.before,row.after].every(id=>id===undefined || uuid(id))

// Fetch only when the authenticated peer's revision changes. Publish the
// whole result at once. A late page from another pairing must never render.
export function linkedChatFeed(){
  let scope='',revision='',flight,request,failures=0,retryAt=0
  function clear(){
    scope=revision=''
    request=flight=undefined
    failures=retryAt=0
  }
  function identity(state){
    const version=state?.linkedChatRevision
    return state?.account?.role==='owner' && state.account.id==='owner' &&
      typeof version==='string' && /^[a-zA-Z0-9_-]{43}$/.test(version) &&
      JSON.stringify([state.self,state.pool?.coordinatorId,state.pool?.id,state.cloud?.machineId])
  }
  const current=state=>!!revision && revision===state?.linkedChatRevision && scope===identity(state)
  async function sync(state,load,publish){
    const version=state?.linkedChatRevision
    const key=identity(state)
    if(!key || scope!==key){
      const visible=!!revision
      clear()
      if(visible) publish([])
      if(!key) return true
      scope=key
    }
    if(version===revision){
      request=flight=undefined
      return true
    }
    if(request?.version===version) return flight
    if(Date.now()<retryAt) return false
    const token=request={version}
    flight=(async()=>{
      try{
        const rows=[],seen=new Set()
        for(;;){
          const page=await load({op:'history',revision:version,offset:rows.length})
          if(request!==token) return false
          if(page?.revision!==version || !Array.isArray(page.rows) || rows.length+page.rows.length>256) throw Error()
          for(const row of page.rows){
            if(!projectionRow(row) || seen.has(row.turnId)) throw Error()
            seen.add(row.turnId)
            // Older coordinators sent a placeholder as a live assistant reply.
            // Never present that as a message or send it back as context.
            rows.push(['queued','running','waiting'].includes(row.state)?{...row,reply:''}:row)
          }
          if(page.next===undefined) break
          if(!page.rows.length || page.next!==rows.length) throw Error()
        }
        publish(rows)
        revision=version
        failures=retryAt=0
        return true
      }catch(error){
        if(request!==token) return false
        if([401,403,404].includes(error?.status)){
          clear()
          publish([])
        }else retryAt=Date.now()+Math.min(30000,1000*2**Math.min(5,failures++))
        return false
      }finally{
        if(request===token) request=flight=undefined
      }
    })()
    return flight
  }
  return {sync,clear,current}
}

// Never serialize a portal message into desktop storage. An owner can write
// a new turn in a linked conversation while the original stays in its journal.
const titleFor=text=>text.trim().split('\n')[0].slice(0,72)
export function localConversation(chat){
  if(!chat.items.some(m=>m.linked)) return chat
  const items=chat.items.filter(m=>!m.linked)
  if(!items.length) return
  const first=items.find(m=>m.text)
  return {...chat,title:first?titleFor(first.text):'Background task',items}
}

export function projectPortalChats(list,rows,changed){
  const linked=new Map()
  for(const row of rows){
    if(!linked.has(row.chatId)) linked.set(row.chatId,[])
    linked.get(row.chatId).push(row)
  }
  const result=[]
  for(const id of linked.keys()) if(!list.some(c=>c.id===id))
    list.push({id,items:[],title:''})
  for(const chat of list){
    const other=linked.get(chat.id)??[]
    if(!other.length && !chat.items.some(item=>item.linked)){result.push(chat);continue}
    const local=chat.items.filter(item=>!item.linked)
    const items=mergeLinkedTurns(local,other,item=>item.turnId,
      ({turnId,target,requestedTarget,text,reply,state:phase,luma,updatedAt,agent,linkedControl,linkedStopOnly,delegates,parentChatId,parentTurnId})=>[
        {turnId,target,text,reply,phase,luma,updatedAt,linked:true,received:!['queued','running','waiting'].includes(phase),model:'Portal',
          ...(requestedTarget?{requestedTarget}:{}),...(agent?{agent}:{}),
          ...(parentChatId?{parentChatId,parentTurnId}:{}),...(delegates?{delegates}:{}),
          ...(linkedControl===true?{linkedControl:true}:{}),...(linkedStopOnly===true?{linkedStopOnly:true}:{}),
          ...(agent?.execution?{linkedExecution:agent.execution}:{})}
      ])
    if(!items.length) continue
    const last=items.at(-1)
    if(!local.length || last.linked){
      // Rebuilding the same linked turn must preserve a machine picked for a follow-up.
      if(!chat.target || chat.items.at(-1)?.turnId!==last.turnId) chat.target=last.requestedTarget||last.target
      chat.luma=last.luma
    }
    chat.title=titleFor(items.find(m=>m.text)?.text||'Background task')
    chat.items=items
    changed(chat)
    result.push(chat)
  }
  return result
}
