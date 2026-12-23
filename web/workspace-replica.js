// Contract 4G: the copy of a workspace on a device, and its outbox. An edit and its outbox entry are committed
// together before edit() resolves. Every row and entry is sealed before it reaches a store, under a key that only
// the device's private key gives for this account and workspace.
import * as vault from './workspace-crypto.js'

const encoder=new TextEncoder(),decoder=new TextDecoder()
const fromText=text=>Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
const empty=()=>({rows:[],outbox:[],cursor:0,key:null,line:null})
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const isItem=row=>row.table==='notes' || row.table==='media'

// One at a time, in the order of the calls.
function queue(){
  let last=Promise.resolve()
  return fn=>{
    const next=last.then(fn,fn)
    last=next.catch(()=>{})
    return next
  }
}

export function memoryStore(initial={}){
  let kept={...empty(),...structuredClone(initial)},life=0
  return {
    async load(){return structuredClone(kept)},
    commit(state){
      const born=life,copy=structuredClone(state)
      return Promise.resolve().then(()=>{
        if(born!==life) throw Error('crashed')
        kept=copy
      })
    },
    // Loses what was not committed.
    crash(){life++},
    exclusive:queue()
  }
}

export function indexedStore(name){
  let opened
  const database=()=>opened??=new Promise((resolve,reject)=>{
    const request=indexedDB.open(name,1)
    request.onupgradeneeded=()=>request.result.createObjectStore('state')
    request.onsuccess=()=>{
      request.result.onversionchange=()=>{request.result.close(); opened=undefined}
      resolve(request.result)
    }
    request.onerror=()=>{opened=undefined; reject(request.error)}
  })
  async function run(mode,operation){
    const db=await database()
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('state',mode,{durability:'strict'})
      const request=operation(tx.objectStore('state'))
      tx.oncomplete=()=>resolve(request.result)
      tx.onabort=()=>reject(tx.error??Error('not_stored'))
    })
  }
  const inTurn=queue()
  return {
    async load(){return await run('readonly',state=>state.get('state'))??empty()},
    async commit(state){await run('readwrite',store=>store.put(state,'state'))},
    // Two tabs of one browser must not write over each other's outbox.
    exclusive:fn=>navigator.locks?navigator.locks.request('luma.replica.'+name,fn):inTurn(fn)
  }
}

// What an edit can change in a row, to tell whether two copies of it differ.
function fieldsOf(row){
  const found={title:row.title,text:row.body?.text,pinned:row.body?.pinned,draft:row.body?.draft}
  return Object.fromEntries(Object.entries(found).filter(([,value])=>value!==undefined))
}
const content=row=>vault.canonical(row.status==='deleted'?'deleted':fieldsOf(row))

function changed(row,{op,fields={}}){
  if(op==='delete') return {...row,status:'deleted',body:{text:'',diagrams:[],published:null,files:[]}}
  const {title=row.title,...body}=fields
  return {...row,title,status:op==='restore'?'known':row.status,body:{...row.body,...body}}
}

export function createReplica({store,link,device,account,workspace,newId}){
  let view=empty()
  const inTurn=queue()
  const exclusive=fn=>store.exclusive?store.exclusive(fn):inTurn(fn)

  // The key of the local copy: ECDH of the device's own pair, bound to the account and the workspace.
  let local
  const localKey=()=>local??=(async()=>{
    const curve={name:'ECDH',namedCurve:'P-256'}
    const own=ArrayBuffer.isView(device.privateKey)
      ?await crypto.subtle.importKey('pkcs8',device.privateKey,curve,false,['deriveBits']):device.privateKey
    const point=await crypto.subtle.importKey('raw',fromText(device.publicKey),curve,false,[])
    const shared=await crypto.subtle.deriveBits({name:'ECDH',public:point},own,256)
    const input=await crypto.subtle.importKey('raw',shared,'HKDF',false,['deriveBits'])
    const info=encoder.encode(vault.canonical(['luma.replica.v1',account,workspace,device.id]))
    return new Uint8Array(await crypto.subtle.deriveBits(
      {name:'HKDF',hash:'SHA-256',salt:new Uint8Array(0),info},input,256))
  })()

  // A record never changes once made, so its box is kept and it is sealed and opened once.
  const boxes=new WeakMap(),opened=new Map()
  const nonce=box=>box.subarray(0,12).join()
  const place=list=>[account,workspace,list,device.id,0,0]
  const remember=(record,box)=>{boxes.set(record,box); opened.set(nonce(box),record); return record}
  async function sealed(list,record){
    if(!boxes.has(record)){
      remember(record,await vault.seal(await localKey(),place(list),encoder.encode(JSON.stringify(record))))
    }
    return boxes.get(record)
  }
  async function unsealed(list,box){
    return opened.get(nonce(box)) ??
      remember(JSON.parse(decoder.decode(await vault.open(await localKey(),place(list),box))),box)
  }

  // Reads the store, lets fn change what it read, and commits that where fn asks for it.
  const transact=fn=>exclusive(async()=>{
    const kept=await store.load()
    const state={...kept,
      rows:await Promise.all(kept.rows.map(box=>unsealed('rows',box))),
      outbox:await Promise.all(kept.outbox.map(box=>unsealed('outbox',box)))}
    const result=await fn(state)
    if(result!==false){
      await store.commit({...state,
        rows:await Promise.all(state.rows.map(record=>sealed('rows',record))),
        outbox:await Promise.all(state.outbox.map(record=>sealed('outbox',record)))})
    }
    view=state
    return result
  })

  const open=async()=>{await transact(()=>false)}

  async function edit({kind,id,change}){
    const operation=newId()
    await transact(state=>{
      const table=kind==='media'?'media':'notes'
      const at=state.rows.findIndex(row=>row.table===table && row.id===id)
      const old=state.rows[at]
      let row=old?.row
      if(change.op==='resolve'){
        state.rows=state.rows.map(held=>held.table==='held' && held.id===change.held
          ?{...held,row:{...held.row,closed:change.choice}}:held)
      }else{
        if(change.op==='create'){
          row={kind,id,revision:0,title:'',account,workspace,status:'known',body:{text:'',pinned:false,draft:false}}
        }else if(!row) throw Error('not_found')
        const record={table,id,revision:old?.revision??0,row:changed(row,change)}
        state.rows=old?state.rows.with(at,record):[...state.rows,record]
      }
      const base=change.op==='create'?null:old?.revision??null
      state.outbox=[...state.outbox,{operation,kind,id,base,change:structuredClone(change),line:state.line}]
    })
    return {operation}
  }

  // Three tries of one call. null where the coordinator was not reached.
  async function reach(call){
    for(let tries=1;;tries++){
      try{
        const answer=await call()
        if(answer.code!=='coordinator_offline') return answer
      }catch{ /* The request or the reply was lost. The same call again finds the receipt. */ }
      if(tries===3) return null
      await wait(100*tries)
    }
  }

  const answered=(operation,answer)=>transact(state=>{
    const entry=state.outbox.find(other=>other.operation===operation)
    if(!entry) return false
    const clean=answer.outcome==='applied' || answer.outcome==='already'
    // What follows it takes the revision and the line of the receipt. Not after merged or held: the receipt then
    // names text that the follower was not made on.
    state.outbox=state.outbox.filter(other=>other!==entry).map(other=>
      clean && other.id===entry.id?{...other,base:answer.revision,line:answer.line}:other)
    if(clean && !state.outbox.some(other=>other.id===entry.id)){
      state.rows=state.rows.map(row=>isItem(row) && row.id===entry.id
        ?{...row,revision:answer.revision,row:{...row.row,revision:answer.revision}}:row)
    }
    // The held change stays on the device until the feed brings the coordinator's row of it.
    if(answer.outcome==='held' && !state.rows.some(row=>row.table==='held' && row.id===answer.held)){
      state.rows=[...state.rows,{table:'held',id:answer.held,revision:0,row:{id:answer.held,workspace,account,
        item:entry.id,base:entry.base,change:entry.change,device:device.id,at:null,closed:null}}]
    }
  })

  // Sends the outbox in its order. false where this device is not connected.
  async function send(tally){
    const blocked=new Set()
    for(;;){
      await open()
      const entry=view.outbox.find(other=>!blocked.has(other.id))
      if(!entry) return true
      const {operation,kind,id,base,change,line}=entry
      const answer=await reach(()=>link.submit({operation,kind,id,base,change,line}))
      if(answer?.code==='not_connected') return false
      // An entry that is refused or not answered stays, and what follows it for the same item waits.
      if(!answer?.ok){blocked.add(id); continue}
      tally.sent++
      if(answer.outcome==='held') tally.held++
      await answered(operation,answer)
    }
  }

  async function records(answer){
    const key=await vault.unwrap({envelope:answer.envelope,workspace,
      publicKey:device.publicKey,privateKey:device.privateKey})
    return Promise.all(answer.rows.map(async({table,id,revision,box})=>{
      const bytes=await vault.open(key,[account,workspace,table,id,revision,answer.keyVersion],
        typeof box==='string'?fromText(box):box)
      return {table,id,revision,row:JSON.parse(decoder.decode(bytes))}
    }))
  }

  // The rows of the old copy that the snapshot of another line does not hold as they are.
  function lost(state,snapshot){
    const pending=new Set(state.outbox.map(entry=>entry.id))
    const holds=(item,change)=>snapshot.some(({table,row})=>table==='held' && row.item===item && !row.closed &&
      vault.canonical(row.change)===vault.canonical(change))
    const found=[]
    const again=(kind,id,base,change)=>{
      if(!holds(id,change)) found.push({operation:newId(),kind,id,base,change,line:state.line})
    }
    for(const old of state.rows){
      if(isItem(old) && !pending.has(old.id)){
        const now=snapshot.find(row=>row.table===old.table && row.id===old.id)
        if(now && content(now.row)===content(old.row)) continue
        const change=old.row.status==='deleted'?{op:'delete',fields:{}}:{op:'edit',fields:fieldsOf(old.row)}
        again(old.table==='media'?'media':'note',old.id,old.revision,change)
      }else if(old.table==='held' && !old.row.closed && !snapshot.some(row=>row.table==='held' && row.id===old.id)){
        const {item,base,change}=old.row
        const kind=state.rows.some(row=>row.table==='media' && row.id===item)?'media':'note'
        if(!pending.has(item)) again(kind,item,base,change)
      }
    }
    return found
  }

  // A row with an entry in the outbox keeps the local copy, and the cursor stays so that the feed brings it again.
  function take(state,answer,incoming){
    const pending=new Set(state.outbox.map(entry=>entry.id))
    const waits=row=>isItem(row) && pending.has(row.id)
    const taken=incoming.filter(row=>!waits(row))
    const skipped=taken.length<incoming.length
    if(answer.snapshot){
      const again=state.line!==null && answer.line!==state.line?lost(state,incoming):[]
      state.rows=[...taken,...state.rows.filter(waits)]
      state.outbox=[...state.outbox,...again]
      state.cursor=skipped?0:answer.next
    }else{
      const rows=new Map(state.rows.map(row=>[row.table+'/'+row.id,row]))
      for(const row of taken) rows.set(row.table+'/'+row.id,row)
      state.rows=[...rows.values()]
      if(!skipped) state.cursor=answer.next
    }
    state.line=answer.line
    state.key=answer.envelope
    return taken.length
  }

  // Takes the feed. true where the copy of another line put entries into the outbox.
  async function pull(tally){
    let requeued=false
    for(;;){
      await open()
      const {cursor,line}=view
      const answer=await reach(()=>link.feed({cursor,line}))
      if(!answer?.ok) return requeued
      const incoming=await records(answer)
      await transact(state=>{
        // Another sync took this part of the feed meanwhile.
        if(state.cursor!==cursor || state.line!==line) return false
        const before=state.outbox.length
        tally.received+=take(state,answer,incoming)
        requeued||=state.outbox.length>before
      })
      try{ await link.acknowledge(view.cursor) }catch{ /* The next sync says it again. */ }
      if(answer.snapshot || !answer.rows.length || view.cursor===cursor) return requeued
    }
  }

  async function sync(){
    const tally={sent:0,received:0,held:0}
    if(!await send(tally)) return tally
    if(await pull(tally) && await send(tally)) await pull(tally)
    return tally
  }

  const state=id=>{
    if(view.rows.some(row=>row.table==='held' && row.row.item===id && !row.row.closed)) return 'needs a choice'
    if(view.outbox.some(entry=>entry.id===id)) return 'saved here'
    if(view.rows.some(row=>row.id===id)) return 'on your coordinator'
  }

  return {open,edit,sync,state,rows:()=>structuredClone(view.rows),outbox:()=>structuredClone(view.outbox)}
}
