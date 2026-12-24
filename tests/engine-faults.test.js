// The seven faults of the engine proof (02:218), each replayed on the engine with what today's Luma does with it.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {FAULTS,problems} from './simulator/outcome.js'
import {behaviours} from './simulator/behaviours.js'
import {faultRow} from './simulator/faults.js'

// One replay of each fault serves every test that reads it.
const made=new Map()
const rowOf=fault=>{
  if(!made.has(fault)) made.set(fault,faultRow(fault))
  return made.get(fault)
}
// What every row's engine side must show: the whole form, an end, one effect at most and none twice.
async function engineOf(fault){
  const row=await rowOf(fault)
  assert.deepEqual(problems(row.row,'FAULT ROW'),[])
  const got=row.row.engine
  assert.equal(got.side,'engine')
  assert.equal(got.completed,true)
  assert.equal(got.duplicates,0)
  assert.equal(got.wrongTargets,0)
  return {...row,engine:got,today:row.row.today}
}
const todayRun=(today,name)=>{
  assert.equal(today.outcome.side,'today')
  assert.equal(today.outcome.case,name)
}
const kept=id=>({pinnedBy:behaviours.find(row=>row.id===id).today})

test('a cancelled stream',async()=>{
  const {engine,today}=await engineOf('cancelled-stream')
  assert.equal(engine.case,'greeting-cancelled')
  assert.equal(engine.states.at(-1),'stopped')
  assert.equal(engine.modelCalls.luma,1)
  assert.equal(engine.effects,0)
  todayRun(today,'greeting-cancelled')
})

test('a missing receipt',async()=>{
  const {engine,today}=await engineOf('missing-receipt')
  assert.equal(engine.case,'machine-run-dropped-result')
  assert.equal(engine.states.at(-1),'reported')
  assert.equal(engine.launches,1)
  assert.deepEqual(engine.receipts.map(receipt=>receipt.outcome),['reported'])
  todayRun(today,'machine-run-dropped-result')
})

test('an expired approval',async()=>{
  const {engine,today,problem}=await engineOf('expired-approval')
  assert.equal(engine.case,'machine-run-prompt-expired')
  assert.equal(engine.states.at(-1),'blocked')
  assert.equal(problem,'expired')
  assert.equal(engine.launches,1)
  assert.equal(engine.effects,0)
  todayRun(today,'machine-run-prompt-expired')
})

test('an offline restart',async()=>{
  const {engine,today}=await engineOf('offline-restart')
  assert.equal(engine.case,'lost-turn-restart')
  assert.equal(engine.states.at(-1),'done')
  assert.equal(engine.modelCalls.luma,1,'the kept reply is read and the model is not asked again')
  assert.equal(engine.effects,0)
  todayRun(today,'lost-turn-restart')
})

test('a partial tool result',async()=>{
  const {engine,today,problem}=await engineOf('partial-tool-result')
  assert.equal(engine.case,'fault-partial-tool')
  assert.equal(engine.states.at(-1),'unknown')
  assert.equal(problem,'unknown_outcome')
  assert.equal(engine.modelCalls.luma,2,'the call that was cut off is not made again')
  assert.equal(engine.effects,0)
  assert.deepEqual(engine.receipts,[],'the tool of the cut reply read nothing')
  assert.deepEqual(today,kept('stopped-output-never-acts'))
})

test('a revoked grant',async()=>{
  const {engine,today,problem}=await engineOf('revoked-grant')
  assert.equal(engine.case,'fault-revoked-grant')
  assert.equal(engine.requester,'agent')
  assert.equal(engine.states.at(-1),'blocked')
  assert.equal(problem,'ended')
  assert.equal(engine.launches,1)
  assert.deepEqual(engine.receipts.map(receipt=>receipt.outcome),['stopped'],'the stop reached the provider')
  assert.equal(engine.effects,0)
  assert.deepEqual(today,kept('disable-ends-run'))
})

test('an old epoch',async()=>{
  const {engine,today,refused}=await engineOf('stale-coordinator')
  assert.equal(engine.case,'fault-old-epoch')
  assert.equal(refused,'coordinator_offline')
  assert.equal(engine.states.at(-1),'denied','only a decline is left of a card from an old epoch')
  assert.equal(engine.launches,0)
  assert.equal(engine.effects,0)
  assert.equal(typeof today.notPossible,'string')
})

test('each fault has a row for today, a run or a reason',async()=>{
  const rows=await Promise.all(FAULTS.map(async fault=>(await rowOf(fault)).row))
  assert.deepEqual(rows.map(row=>row.fault),[...FAULTS])
  for(const row of rows){
    assert.deepEqual(problems(row,'FAULT ROW'),[])
    assert.equal(Object.keys(row.today).length,1,row.fault)
    if(row.today.outcome) for(const hash of ['fixtureSha','scriptSha','executorSha'])
      assert.equal(row.today.outcome[hash],row.engine[hash],row.fault+' '+hash)
  }
})
