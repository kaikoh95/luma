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
