// One encrypted snapshot per authorized pool. The caller owns the transport
// and supplies the account key. Only unsaved additions survive a rebase.
const utf8=new TextEncoder(), reader=new TextDecoder('utf-8',{fatal:true})
const maxBox=128*1024, maxPlaintext=maxBox*3/4-12-16
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const chatId=id=>typeof id==='string' && /^[\w-]{1,128}$/.test(id)
const validTime=n=>Number.isSafeInteger(n) && n>=0 && n<=8640000000000000
const string=(s,n)=>typeof s==='string' && s.length<=2*n && [...s].length<=n
const valid=row=>row && chatId(row.chat) && typeof row.id==='string' && uuid.test(row.id) &&
  (row.role==='user' || row.role==='assistant') && validTime(row.time) &&
  (row.role==='user'?typeof row.text==='string' && row.text.isWellFormed():string(row.text,12000)) && !!row.text.trim() &&
  (row.target===undefined || string(row.target,160)) &&
  (row.jobId===undefined || (row.role==='assistant' && typeof row.jobId==='string' && uuid.test(row.jobId))) &&
  Object.keys(row).every(k=>['chat','id','role','text','time','target','jobId'].includes(k))
// Reuse the user message UUID as a turn ID. The corresponding reply uses
// UUID version 8, so concurrent browsers can agree without a schema change.
const answerId=id=>id.slice(0,14)+'8'+id.slice(15)
// Local timestamps can differ between browsers. Keep the first committed
// response for a turn, including its machine label and receipt reference.
const sameContent=(a,b)=>a?.chat===b.chat && a.role===b.role &&
  a.text===b.text && a.target===b.target && a.jobId===b.jobId
const sameMessage=(saved,row)=>sameContent(saved,row) ||
  (saved.chat===row.chat && saved.role==='assistant' && row.role==='assistant' && row.id[14]==='8')
const invalid=()=>new Error('The saved conversation history could not be verified.')
const conflict=()=>Object.assign(new Error('Conversation changed. Review it and try again.'),{status:409})
function encode(bytes){
  let s=''
  for(let i=0;i<bytes.length;i+=4096) s+=String.fromCharCode(...bytes.subarray(i,i+4096))
  return btoa(s).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
const format=rows=>JSON.stringify({v:1,rows})
const overhead=utf8.encode(format([])).length

// Count actual UTF-8 JSON bytes, including escaping, before encryption. Each
// row fits by itself. Prune whole messages globally and preserve tied ordering.
function newest(rows){
  rows.sort((a,b)=>a.time-b.time)
  let size=overhead
  for(let i=rows.length-1;i>=0;i--){
    size+=utf8.encode(JSON.stringify(rows[i])).length+(i===rows.length-1?0:1)
    if(size>maxPlaintext) return rows.slice(i+1)
  }
  return rows
}

export function createChats({pool,key,load,save,conditional=false}){
  if(typeof pool!=='string' || !/^(?:[a-f0-9]{32}){1,2}$/i.test(pool) ||
     key?.algorithm?.name!=='AES-GCM' || !key.usages?.includes('encrypt') || !key.usages.includes('decrypt') ||
     typeof load!=='function' || typeof save!=='function') throw new TypeError('Invalid conversation settings.')
  const cipher=(iv,revision)=>({name:'AES-GCM',iv,tagLength:128,
    additionalData:utf8.encode('luma.workspace.chat.v1:'+pool+':'+revision)})
  let current, pending=[], view=[], tail=Promise.resolve()
  const replyTo=new WeakMap()
  function queue(work){
    const result=tail.then(work)
    tail=result.catch(()=>{})
    return result
  }
  async function seal(rows,revision){
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const data=await crypto.subtle.encrypt(cipher(iv,revision),key,utf8.encode(format(rows)))
    const packet=new Uint8Array(12+data.byteLength)
    packet.set(iv)
    packet.set(new Uint8Array(data),12)
    const box=encode(packet)
    if(box.length>maxBox) throw invalid()
    return box
  }
  async function open(box,revision){
    if(revision===0 && box===null) return []
    if(!revision || typeof box!=='string' || box.length>maxBox || !/^[\w-]+$/.test(box)) throw invalid()
    try{
      const bytes=Uint8Array.from(atob(box.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
      if(bytes.length<=28 || encode(bytes)!==box) throw invalid()
      const data=await crypto.subtle.decrypt(cipher(bytes.subarray(0,12),revision),key,bytes.subarray(12))
      const snapshot=JSON.parse(reader.decode(data)), ids=new Set()
      if(snapshot?.v!==1 || !Array.isArray(snapshot.rows) || Object.keys(snapshot).length!==2) throw invalid()
      let time=0
      for(const row of snapshot.rows){
        if(!valid(row) || row.time<time || ids.has(row.id)) throw invalid()
        ids.add(row.id)
        time=row.time
      }
      return snapshot.rows
    }catch{throw invalid()}
  }
  // The encrypted snapshot, pending queue and receipt checks belong only
  // to this web workspace. A linked computer contributes display text and
  // context, never writable rows, job references or authorization.
  let foreign=[],merge,display=view
  const linkedHeads=new Map(),duplicates=new Set()
  function project(){
    linkedHeads.clear()
    display=view
    if(!foreign.length){duplicates.clear();return}
    const messages=new Map(),turns=new Map(),groups=new Map()
    for(const row of view){
      if(!messages.has(row.chat)) messages.set(row.chat,[])
      messages.get(row.chat).push(row)
      if(row.role==='user') turns.set(answerId(row.id),row.id)
    }
    const turnOf=row=>row.role==='user'?row.id:turns.get(row.id)
    // If an old coordinator echoes a turn already in this browser's
    // transcript, removing that local message must not reveal its echo.
    const owned=new Set(view.map(turnOf)),seen=new Set()
    for(const row of foreign){
      if(seen.has(row.turnId)) continue
      seen.add(row.turnId)
      if(owned.has(row.turnId)) duplicates.add(row.turnId)
      if(duplicates.has(row.turnId)) continue
      if(!groups.has(row.chatId)) groups.set(row.chatId,[])
      groups.get(row.chatId).push(row)
    }
    for(const id of duplicates) if(!seen.has(id)) duplicates.delete(id)
    for(const [chat,rows] of groups){
      const heads=new Map()
      const combined=merge(messages.get(chat)||[],rows,turnOf,row=>{
        const time=Date.parse(row.updatedAt)
        const items=[{chat,role:'user',text:row.text,time}]
        if(row.reply) items.push({chat,role:'assistant',text:row.reply,time,receiptTurn:row.turnId,
          ...(row.agent?.execution?{execution:row.agent.execution}:{})})
        heads.set(items.at(-1),row)
        return items
      })
      const last=heads.get(combined.at(-1))
      if(last){
        const {turnId,target,requestedTarget,luma,state,updatedAt,agent,delegates,parentChatId,parentTurnId}=last
        linkedHeads.set(chat,{chatId:chat,turnId,target,luma,state,updatedAt,linked:true,
          ...(parentChatId?{parentChatId,parentTurnId}:{}),...(delegates?{delegates}:{}),
          ...(requestedTarget?{requestedTarget}:{}),...(agent?{agent}:{}),
          ...(last.linkedControl===true?{linkedControl:true}:{}),...(last.linkedStopOnly===true?{linkedStopOnly:true}:{})})
      }
      messages.set(chat,combined)
    }
    display=[...messages.values()].flat()
  }
  function update(){
    view=newest([...(current?.rows||[]),...pending])
    project()
  }
  // The fingerprint covers the serialized ciphertext, never plaintext.
  // Retain it only for this client's last verified revision.
  async function snapshotCondition(){
    const snapshot=current
    if(!conditional || !snapshot?.box) return
    if(!snapshot.baseHash){
      const bytes=await crypto.subtle.digest('SHA-256',utf8.encode(snapshot.box))
      snapshot.baseHash=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
    }
    return {revision:snapshot.revision,baseHash:snapshot.baseHash}
  }
  async function pull(){
    const condition=await snapshotCondition()
    const reply=await load(condition)
    if(reply?.unchanged!==undefined){
      if(!condition || reply.unchanged!==true || reply.revision!==condition.revision ||
         reply.baseHash!==condition.baseHash || Object.hasOwn(reply,'box')) throw invalid()
      return
    }
    const {revision,box}=reply
    if(!Number.isSafeInteger(revision) || revision<0 || revision<(current?.revision||0)) throw invalid()
    if(current?.revision===revision){
      if(current.box!==box) throw invalid()
      return
    }
    const rows=await open(box,revision)
    const stored=new Map(rows.map(row=>[row.id,row]))
    // A successful write may have lost its acknowledgement during a disconnect.
    // Rebase every independent edit even if one turn ID was reused by mistake.
    const conflicts=new Set()
    pending=pending.filter(row=>{
      const saved=stored.get(row.id)
      if(saved && !sameMessage(saved,row)) conflicts.add(row.id)
      return !saved
    })
    const merged=new Map([...rows,...pending].map(row=>[row.id,row]))
    pending=pending.filter(row=>{
      const id=replyTo.get(row)
      if(!id) return true
      const prompt=merged.get(id)
      if(conflicts.has(id) || prompt?.role!=='user' || prompt.chat!==row.chat) return false
      if(row.id[14]==='8') row.time=Math.max(row.time,prompt.time)
      return true
    })
    current={revision,box,rows}
    update()
    if(conflicts.size) throw conflict()
  }
  // Inline receipts belong to the visible end of this exact conversation.
  // An uncommitted edit or a newer message must detach the old results.
  function atTurn(chat,id,answered){
    if(linkedHeads.has(chat) || typeof id!=='string' || !uuid.test(id) || id[14]==='8' || pending.some(r=>r.chat===chat)) return false
    const last=view.findLast(r=>r.chat===chat)
    return answered ? last?.role==='assistant' && last.id===answerId(id) &&
      view.findLast(r=>r.chat===chat && r.role==='user')?.id===id :
      last?.role==='user' && last.id===id
  }
  let savedScreen
  function screenRows({chatId:chat,turnId:id,text,reply,previousTurnId}){
    const answer=answerId(id)
    const prior=view.find(row=>row.id===id),result=view.find(row=>row.id===answer)
    if(prior || result){
      if(prior?.chat!==chat || prior.role!=='user' || prior.text!==text || prior.target!=='Screen task' ||
        result?.chat!==chat || result.role!=='assistant' || result.target!=='Screen task' || result.jobId) throw conflict()
      if(result.text===reply) return view
      return newest(view.map(row=>row===result?{...row,text:reply}:row))
    }
    // Recheck after every rebase. A stale initial save cannot create a
    // thread after deletion or follow a newer prompt from another tab.
    if(savedScreen===id) throw conflict()
    const last=display.findLast(row=>row.chat===chat)
    if(previousTurnId!==undefined){
      if(!atTurn(chat,previousTurnId,true)) throw conflict()
    }else if(last) throw conflict()
    const time=Math.max(Date.now(),last?.time||0),target='Screen task'
    const prompt={chat,id,text,time,target,role:'user'}
    const receipt={chat,id:answer,text:reply,time,target,role:'assistant'}
    if(!valid(prompt) || !valid(receipt)) throw invalid()
    return newest([...view,prompt,receipt])
  }
  async function sync(removal,appending=false,screen){
    const removing=removal?.chat
    for(let attempt=0;attempt<4;attempt++){
      // A single fresh append can go directly to a conditional write.
      // Keep read-before-write for deletes, recovery and every conflict.
      const direct=appending && attempt===0 && pending.length===1 ? await snapshotCondition() : undefined
      if(!direct) await pull()
      const {revision,rows}=current
      let next=view
      if(removing){
        // Never silently erase a message a different browser just added.
        const unseen=row=>row.chat===removing && !sameContent(removal.known.get(row.id),row)
        if(rows.some(unseen) || pending.some(unseen)) throw conflict()
        if(attempt===0) await removal.beforeRemove?.()
        next=rows.filter(row=>row.chat!==removing)
        if(next.length===rows.length){
          pending=pending.filter(row=>row.chat!==removing)
          update()
          return
        }
      }else if(screen){
        next=screenRows(screen)
        if(next===view && !pending.length) return
      }else if(!pending.length) return
      if(revision>=Number.MAX_SAFE_INTEGER) throw invalid()
      const box=await seal(next,revision+1)
      let reply
      try{reply=await save({revision,box,...direct})}
      catch(error){
        if(error?.status!==409) throw error
        if(attempt===3) throw conflict()
        continue
      }
      if(reply?.revision!==revision+1) throw invalid()
      current={revision:revision+1,box,rows:next}
      pending=removing ? pending.filter(row=>row.chat!==removing) : []
      update()
      return
    }
  }
  return {
    refresh:()=>queue(()=>sync()),
    // Commit the opted-in task and its single progress line in the same
    // encrypted revision. Always rebase against concurrent chat edits.
    screenTask({chatId,turnId,text,reply,previousTurnId}){
      if(typeof turnId!=='string' || !uuid.test(turnId) || turnId[14]==='8' ||
        previousTurnId!==undefined && (typeof previousTurnId!=='string' || !uuid.test(previousTurnId) ||
          previousTurnId[14]==='8' || previousTurnId===turnId) ||
        !string(reply,160) || !reply.trim()) throw invalid()
      return queue(async()=>{
        await sync(undefined,false,{chatId,turnId,text,reply,previousTurnId})
        savedScreen=turnId
      })
    },
    linked(rows,mergeLinkedTurns){
      foreign=rows
      merge=mergeLinkedTurns
      project()
    },
    linkedTurns:()=>linkedHeads.values(),
    linkedTurn:chat=>linkedHeads.get(chat),
    // A linked receipt can release the next queued message. It never
    // substitutes for a local committed receipt or a resumable checkpoint.
    hasLinkedReceipt(chat,id){
      const last=linkedHeads.get(chat)
      if(last?.state!=='complete' || last.turnId!==id || pending.some(r=>r.chat===chat)) return false
      const answer=display.findLast(r=>r.chat===chat)
      return answer?.role==='assistant' && !!answer.text.trim()
    },
    hasLocal:chat=>view.some(row=>row.chat===chat),
    needsReply(chat,id){
      return view.some(r=>r.chat===chat && r.role==='user' && r.id===id) &&
        !view.some(r=>r.chat===chat && r.id===answerId(id))
    },
    atTurn,
    // needsReply() is also false when the prompt was deleted or pruned.
    // Continue needs both sides of the exact turn, visible and committed.
    receiptIndex(chat,id){
      if(!this.hasReceipt(chat,id)) return -1
      const answer=answerId(id)
      return display.filter(row=>row.chat===chat).findIndex(row=>row.id===answer && row.role==='assistant')
    },
    hasReceipt(chat,id){
      if(typeof id!=='string' || !uuid.test(id) || id[14]==='8') return false
      const answer=answerId(id)
      return view.some(r=>r.chat===chat && r.role==='user' && r.id===id && current?.rows.includes(r)) &&
        view.some(r=>r.chat===chat && r.role==='assistant' && r.id===answer && current?.rows.includes(r))
    },
    // A newer prompt invalidates the previous checkpoint even while its
    // coordinator summary is in flight. Never surface an optimistic receipt.
    latestReceipts(){
      const prompts=new Map(),receipts=new Map()
      for(const {chat,id,role} of view){
        if(role==='user'){
          prompts.set(chat,id)
          receipts.delete(chat)
        }else{
          const turn=prompts.get(chat)
          if(turn && answerId(turn)===id) receipts.set(chat,turn)
        }
      }
      for(const {chat} of pending) receipts.delete(chat)
      for(const chat of linkedHeads.keys()) receipts.delete(chat)
      return receipts
    },
    async append(chat,{role,text,target,jobId,turnId,time=Date.now()}){
      if(turnId && (typeof turnId!=='string' || !uuid.test(turnId) || turnId[14]==='8'))
        throw new TypeError('Invalid conversation turn.')
      const id=turnId?(role==='user'?turnId:answerId(turnId)):crypto.randomUUID()
      const row={chat,id,role,text,time,...(jobId===undefined?{}:{jobId}),...(target===undefined?{}:{target})}
      if(!valid(row)) throw new TypeError('Invalid conversation message.')
      const legacy=role==='assistant' && !turnId && view.findLast(r=>r.chat===chat && r.role==='user')
      return queue(async()=>{
        if(role==='assistant'){
          // An answer may arrive in a second tab before its first refresh.
          // Only a matching, still-present prompt can accept a turn reply.
          const find=()=>view.findLast(r=>r.chat===chat && r.role==='user' && (!turnId || r.id===turnId))
          let prompt=legacy||find()
          if(turnId && !prompt){await pull();prompt=find()}
          if(turnId && !prompt || legacy && !view.some(r=>r.id===legacy.id)) return
          if(prompt) replyTo.set(row,prompt.id)
          if(turnId) row.time=Math.max(row.time,prompt.time)
        }
        const saved=turnId && view.find(r=>r.id===id)
        if(saved){
          if(!sameMessage(saved,row)) throw conflict()
          if(pending.includes(saved)) return sync()
          return
        }
        pending=newest([...pending,row])
        update()
        return sync(undefined,true)
      })
    },
    messages(chat,session){
      // Settings are joined only for display. The encrypted v1 transcript
      // rejects extra fields, and the latest turn has its own activity panel.
      const settings=new Map()
      if(session?.chatId===chat){
        const collect=({turnId,execution}={})=>{
          if(execution && typeof turnId==='string' && uuid.test(turnId) && turnId[14]!=='8')
            settings.set(answerId(turnId),execution)
        }
        if(Array.isArray(session.previousExecutions)) for(const entry of session.previousExecutions)
          if(entry && entry.turnId!==session.turnId) collect(entry)
        if(linkedHeads.has(chat)) collect({turnId:session.turnId,execution:session.agent?.execution})
      }
      return display.filter(row=>row.chat===chat).map(({id,chat,execution,receiptTurn,...message})=>{
        const receipt=execution || settings.get(id)
        if(message.role==='assistant'){
          if(receiptTurn) message.activityTurn=receiptTurn
          else if(session?.turnId && id===answerId(session.turnId)) message.activityTurn=session.turnId
        }
        if(message.role==='assistant' && receipt) message.execution=structuredClone(receipt)
        return message
      })
    },
    list(){
      const threads=new Map()
      for(const {chat,text,role,time} of display){
        const old=threads.get(chat)
        const title=old?.user ? old.title : [...text.trim().replace(/\s+/g,' ')].slice(0,64).join('')
        threads.delete(chat)
        threads.set(chat,{id:chat,title,time,user:old?.user || role==='user'})
      }
      return [...threads.values()].reverse().sort((a,b)=>b.time-a.time).map(({user,...entry})=>entry)
    },
    async clear(chat,beforeRemove){
      if(!chatId(chat)) throw new TypeError('Invalid conversation ID.')
      if(beforeRemove!==undefined && typeof beforeRemove!=='function') throw new TypeError('Invalid removal callback.')
      // Capture the visible messages now. A refresh queued before deletion
      // can finish later and bring in work the user never reviewed.
      const known=new Map(view.filter(row=>row.chat===chat).map(row=>[row.id,row]))
      return queue(()=>sync({chat,known,beforeRemove}))
    }
  }
}
