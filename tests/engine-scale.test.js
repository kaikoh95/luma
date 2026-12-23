// A start and a list over thousands of runs (Contract 4A, THE INDEXES). The log is generated, put into the simulated
// store as it stands, and every answer of the journal is compared with that of a plain walk over its entries.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'
import * as contract from '../hub/engine-contract.js'
import { createControl } from '../hub/engine-control.js'
import { openJournal } from '../hub/engine-journal.js'
import { createStore } from './simulator/store.js'

const account='acct-1'
const owner={ kind:'coordinator', id:'m-0', account, machine:'m-0', grant:'none', origin:'none' }
const agent={ kind:'connection', id:'conn_a', account, machine:'m-1', grant:1, origin:{connection:'conn_a', grant:1} }
const target={ kind:'note', id:'note-1', revision:1 }
const goingOn=['running','waiting']

// A small seeded generator, so that a failure comes back the same.
const random = seed => () => (seed=(seed*48271)%2147483647)/2147483647

// What one run appends, in order. Each element is one append. `kind` says where it is left.
function story (i, kind) {
  const run='run_'+i, op='op_'+i, by=i%3===0 ? agent : owner
  const head=(entry, extra={})=>({epoch:1, workspace:'ws-1', account, requester:by, run, step:null, operation:op, ...entry, ...extra})
  const workflow=['second','reserved'].includes(kind)
  const reserved=(operation, step)=>head({type:'operation.reserved', action:'notes.save', version:1, target, digest:'d'+(i%7),
    input:'text_'+operation, chat:null, origin:workflow && step ? 'step' : 'client', keySha:null, minted:false,
    separateFrom:null, deadline:null, base:null, commit:null, admission:null}, {step, operation})
  const opened=(operation, index)=>head({type:'step.opened', index, action:'notes.save', title:'Save', required:true,
    machine:'m-0', provider:null, inputRevision:null}, {step:index, operation})
  const reservation=(operation, suffix='')=>head({type:'limit.reserved', actor:contract.actorKey({...by, account:{id:account}}),
    reservation:'resv_'+i+suffix, parent:null, runs:1, dispatches:0, calls:1, wallMs:1, outputBytes:1, money:null, raises:0,
    asks:1, drafts:0, draftBytes:0, addresses:0, fetches:0, webBytes:0, localMs:0}, {operation})
  const settledReservation=()=>head({type:'limit.settled', reservation:'resv_'+i, used:null, bound:true})
  const move=(of, from, to)=>head({type:'state', of, from, to, reason:null}, {step:of==='run'?null:of})
  const intend=(operation=op, step=0)=>head({type:'effect.intended', receiptId:'rcpt_'+operation, digest:'d', target,
    draft:null, executor:{kind:'coordinator', machine:'m-0'}, deadline:99, approver:null}, {step, operation})
  const receipt=(operation=op, step=0, outcome='done')=>({v:1, id:'rcpt_'+operation, operation, action:'notes.save', version:1,
    target, digest:'d', run, step, epoch:1, executor:{kind:'coordinator', machine:'m-0'}, attempt:1, outcome,
    proof:'read_back', revision:2, evidence:null, approver:null, requester:by, at:1})
  const settle=(operation=op, step=0)=>head({type:'effect.settled', receipt:receipt(operation, step)}, {step, operation})
  const launch=()=>head({type:'launch.intended', launch:{operation:op+'_1'}, attempt:1, label:null}, {step:0})
  const call=()=>head({type:'call.intended', call:'call_'+i, purpose:'turn', route:{}, parts:{}, transportBytes:1,
    restrictedTo:'none', caps:{}, attempt:1}, {step:0})
  const open=[head({type:'run.opened', chat:'chat_'+(i%50), turn:null, kind:workflow?'workflow':'command', parent:null,
    contract:1, registry:1, asked:[0], deadline:null, automation:null, draftedBy:null}), reserved(op, 0), reservation(op), opened(op, 0)]
  const end=[settledReservation(), move(0,'running','done'), move('run','running','done')]
  // Every run has made many model calls, each with a progress event: what an intent list and a list with a time walk past
  // when they do not look by run and by operation.
  const turn=Array.from({length:40}, (_,k)=>{
    const id='turn_call_'+i+'_'+k
    return [head({type:'call.intended', call:id, purpose:'turn', route:{}, parts:{}, transportBytes:1, restrictedTo:'none',
      caps:{}, attempt:1}, {step:0}),
      head({type:'event', name:'delta', value:k}, {step:0}),
      head({type:'call.settled', call:id, outcome:'answered', kept:false, usage:{}, reply:null, partial:false}, {step:0})]
  }).flat()
  const told=appends=>[appends[0], turn, ...appends.slice(1)]
  const after=(()=>{
    switch(kind){
      case 'final': return [open, [intend()], [settle(), ...end]]
      case 'delivered': return [open, [intend()], [settle(), ...end], [head({type:'delivered'})]]
      case 'read': return [open, [head({type:'read', receipt:receipt(), data:null}, {step:0}), ...end]]
      case 'waiting': return [open, [move(0,'running','waiting'), move('run','running','waiting')]]
      case 'running': return [open]
      case 'intended': return [open, [intend()]]
      case 'unended': return [open, [intend()], [settle()]]
      case 'unknown': return [open, [intend()], [move(0,'running','unknown'), move('run','running','unknown')]]
      case 'looked': return [open, [intend()], [settledReservation(), move(0,'running','unknown'), move('run','running','unknown')]]
      case 'calling': return [open, [call()]]
      case 'called': return [open, [call()], [head({type:'call.settled', call:'call_'+i, outcome:'answered', kept:false,
        usage:{}, reply:null, partial:false}, {step:0})], end]
      case 'launching': return [open, [launch()]]
      case 'launched': return [open, [launch()], [head({type:'launch.settled', receipt:receipt(), report:null, files:[],
        usage:null}, {step:0})]]
      case 'withdrawn': return [open, [launch()], [head({type:'withdrawn', launch:op+'_1', reason:'stopped'}, {step:0})]]
      case 'recalled': return [open, [intend()], [head({type:'withdrawn', launch:null, reason:'stopped'}, {step:0})], end]
      // Its first step is over and its second is reserved before it opens: the step takes that operation.
      case 'second': return [open, [intend()], [settle(), move(0,'running','done')], [reserved(op+'_b', 1)],
        [opened(op, 1), reservation(op+'_b', 'b')], [intend(op+'_b', 1)]]
      // Delivered and settled, and a later attempt holds a reservation: nothing to reconcile.
      case 'reserved': return [open, [intend()], [settle()], [reservation(op, 'later')]]
    }
  })()
  return told(after)
}
const kinds=['final','delivered','read','waiting','running','intended','unended','unknown','looked','calling','called',
  'launching','launched','withdrawn','recalled','second','reserved']

// The appends of all runs, woven together in a fixed random order. Most runs are over, as on a store that has stood.
async function generate (runs) {
  const next=random(7)
  const queues=Array.from({length:runs}, (_,i)=>story(i, i<kinds.length*4 ? kinds[i%kinds.length]
    : next()<0.85 ? kinds[Math.floor(next()*3)] : kinds[Math.floor(next()*kinds.length)]))
  const clock={now:()=>0, sleep:async()=>{}}, store=createStore({clock})
  store.open()
  const entries=[]
  const append=async batch=>{
    const at=1000+entries.length
    const stamped=batch.map((entry, n)=>({v:1, seq:entries.length+n+1, at, ...entry}))
    entries.push(...stamped)
    await store.append({entries:stamped, changes:[], flush:false})
  }
  const live=[], waiting=queues.map((_,i)=>i)
  while(live.length || waiting.length){
    while(live.length<40 && waiting.length) live.push(waiting.shift())
    const at=Math.floor(next()*live.length), queue=queues[live[at]]
    await append(queue.shift())
    if(!queue.length) live.splice(at, 1)
  }
  // Old runs that were touched late: a list with a time has to find them by it.
  for(let i=0; i<runs; i+=37) await append([{epoch:1, workspace:'ws-1', account, requester:owner, run:'run_'+i, step:null,
    operation:'op_'+i, type:'event', name:'late', value:i}])
  store.close()
  return {store, entries, clock}
}

// ---------------------------------------------------------------- the plain walk
const headKeys=['v','seq','at','type','epoch','workspace','account','requester','run','step','operation']
const bodyOf=entry=>Object.fromEntries(Object.entries(entry).filter(([key])=>!headKeys.includes(key)))

function walk (entries) {
  const operations=new Map(), states=new Map(), steps=new Map(), intents=[], reservations=new Map(), receipts=new Map()
  const delivered=new Set(), newest=new Map(), runs=new Map()
  const key=(run, index)=>run+'/'+index
  const keep=(entry, value)=>{
    if(!receipts.has(entry.run)) receipts.set(entry.run, new Map())
    receipts.get(entry.run).set(value.id, value)
    if(steps.has(key(entry.run, entry.step))) steps.get(key(entry.run, entry.step)).receipt=value
  }
  const last=test=>intents.filter(test).at(-1)
  for(const entry of entries){
    const {type, run, step, operation}=entry
    newest.set(run, Math.max(newest.get(run)??0, entry.at))
    if(type==='run.opened'){ states.set(run, 'running'); runs.set(run, {kind:entry.kind, operation}) }
    else if(type==='operation.reserved'){
      operations.set(operation, {...bodyOf(entry), operation, run, step, at:entry.at, requester:entry.requester,
        workspace:entry.workspace, account:entry.account})
      if(steps.has(key(run, step))) steps.get(key(run, step)).operation=operation
    } else if(type==='step.opened'){
      let read=null
      for(let i=entry.seq; i<entries.length && entries[i].at===entry.at; i++)
        if(entries[i].type==='read' && entries[i].run===run) read=entries[i]
      const earlier=[...operations.values()].filter(row=>row.run===run && row.step===entry.index).at(-1)
      steps.set(key(run, entry.index), {...bodyOf(entry), run, operation:earlier?.operation??operation, reason:null,
        approval:null, attempt:1, receipt:null, data:null, at:entry.at, seq:entry.seq})
      states.set(key(run, entry.index), read ? read.receipt.outcome : 'running')
    } else if(type==='state') states.set(entry.of==='run' ? run : key(run, entry.of), entry.to)
    else if(type==='effect.intended' || type==='launch.intended' || type==='call.intended')
      intents.push({type, at:entry.at, seq:entry.seq, operation, body:bodyOf(entry), settled:false})
    else if(type==='effect.settled'){
      intents.find(i=>i.type==='effect.intended' && i.body.receiptId===entry.receipt.id).settled=true
      keep(entry, entry.receipt)
    } else if(type==='launch.settled'){
      last(i=>i.type==='launch.intended' && i.operation===operation && !i.settled).settled=true
      keep(entry, entry.receipt)
    } else if(type==='call.settled') intents.findLast(i=>i.type==='call.intended' && i.body.call===entry.call).settled=true
    else if(type==='withdrawn') last(i=>!i.settled && (entry.launch===null
      ? i.type==='effect.intended' && i.operation===operation
      : i.type==='launch.intended' && i.body.launch.operation===entry.launch)).settled=true
    else if(type==='read') keep(entry, entry.receipt)
    else if(type==='delivered') delivered.add(operation)
    else if(type==='limit.reserved') reservations.set(entry.reservation, {operation, at:entry.at, open:true})
    else if(type==='limit.settled') reservations.get(entry.reservation).open=false
  }
  const standing=row=>['step','bridge','commit'].includes(row.origin) ? states.get(key(row.run, row.step)) : states.get(row.run)
  const form=row=>({...row, delivered:delivered.has(row.operation)})
  const actorOf=ref=>ref.origin!=='none' ? 'connection:'+ref.origin.connection : ref.kind+':'+ref.id
  const recent=(actor, since)=>[...operations.values()].filter(row=>(actor===null || actorOf(row.requester)===actor)
    && (goingOn.includes(standing(row)) || (since!==null && newest.get(row.run)>=since))).map(form)
  const held=operation=>[...reservations.values()].filter(r=>r.open && r.operation===operation)
  const byOperation=Map.groupBy(intents, intent=>intent.operation)
  const intentsOf=operation=>byOperation.get(operation)??[]
  const stepOf=row=>steps.has(key(row.run, row.step)) ? states.get(key(row.run, row.step)) : undefined

  const unsettled=[...operations.values()].filter(row=>intentsOf(row.operation).some(i=>!i.settled)
    || goingOn.includes(stepOf(row)) || states.get(row.run)==='running').map(row=>row.operation)

  const reconcile=[], seen=new Set()
  for(const row of operations.values()){
    seen.add(row.run)
    const open=intentsOf(row.operation).some(i=>!i.settled) && (stepOf(row)!=='unknown' || held(row.operation).length>0)
    const delivery=intentsOf(row.operation).filter(i=>i.type!=='call.intended').at(-1)
    const run=runs.get(row.run)
    const since=(run.kind==='workflow' ? [row.operation, run.operation] : [row.operation])
      .some(id=>held(id).some(r=>r.at>delivery?.at))
    if(open || (goingOn.includes(stepOf(row)) && delivery?.settled && !since)) reconcile.push(row.operation)
  }
  const resume=[...seen].filter(run=>states.get(run)==='running'
    && !reconcile.some(id=>operations.get(id).run===run))

  return {operations, recent, unsettled, recover:{entries:[], reconcile, resume},
    intents:operation=>intentsOf(operation).map(({type, at, body, settled})=>({type, at, body, settled})),
    steps:run=>[...steps.values()].filter(row=>row.run===run).sort((a,b)=>a.index-b.index).map(row=>({
      index:row.index, action:row.action, title:row.title, required:row.required, machine:row.machine, provider:row.provider,
      inputRevision:row.inputRevision, operation:row.operation, state:states.get(key(run, row.index)), reason:row.reason,
      approval:row.approval, attempt:row.attempt, receipt:row.receipt, data:row.data, at:row.at, seq:row.seq})),
    receipts:run=>[...receipts.get(run)?.values()??[]]}
}

const control=createControl({handoffs:{}, limits:contract.limits})
const openOn=(store, clock)=>openJournal({store, clock, moves:contract.moves, versions:[1,0]})

test('over 2,400 generated runs recent with a time, control.recover and the opening of the journal end within 20 s together. The old code needs far longer. The test also compares every answer with that of a plain walk over the entries, written in the test', {timeout:110000}, async t => {
  const {store, entries, clock}=await generate(2400)
  const since=entries[Math.floor(entries.length*0.97)].at
  const actors=[null, 'connection:conn_a', 'coordinator:m-0']

  const started=performance.now()
  const journal=openOn(store, clock)
  const opened=performance.now()
  const recent=journal.view.recent(null, since)
  const listed=performance.now()
  const recovered=control.recover(journal.view)
  const ended=performance.now()
  t.diagnostic('open '+Math.round(opened-started)+' ms, recent '+Math.round(listed-opened)+' ms, recover '+Math.round(ended-listed)+' ms')
  assert.ok(ended-started<20000, Math.round(ended-started)+' ms')

  const plain=walk(entries), view=journal.view
  assert.deepEqual(recent, plain.recent(null, since))
  assert.ok(recent.length>200 && recent.length<plain.operations.size-200, 'the time tells some runs from others')
  for(const actor of actors) for(const time of [null, since, 0])
    assert.deepEqual(view.recent(actor, time), plain.recent(actor, time), actor+' '+time)
  assert.deepEqual(view.unsettled(), plain.unsettled)
  assert.deepEqual(recovered, plain.recover)
  for(const operation of plain.operations.keys()) assert.deepEqual(view.intents(operation), plain.intents(operation), operation)
  for(let i=0; i<2400; i++){
    assert.deepEqual(view.steps('run_'+i), plain.steps('run_'+i), 'run_'+i)
    assert.deepEqual(view.receipts('run_'+i), plain.receipts('run_'+i), 'run_'+i)
  }
  await journal.close()
})

test('recover gives the same list in the same order as the walk, for runs that wait, run, are unknown or are final', async () => {
  const {store, entries, clock}=await generate(kinds.length*4)
  const plain=walk(entries), journal=openOn(store, clock)
  const answer=control.recover(journal.view)
  assert.deepEqual(answer, plain.recover)
  assert.deepEqual(journal.view.unsettled(), plain.unsettled)
  const states=new Set(answer.reconcile.map(op=>journal.view.run(journal.view.operation(op).run).state))
  assert.ok(['running','unknown'].every(state=>states.has(state)) && answer.reconcile.length>10 && answer.resume.length>3,
    'the runs cover what recover tells apart')
  await journal.close()
})
