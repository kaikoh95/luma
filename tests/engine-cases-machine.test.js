// The provider machine run on the engine's side (Contract Z): the real parts in the simulator's world, a fake
// provider that counts its own launches, and today's coordinator beside it in one smoke comparison.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compare as sixFacts} from '../hub/engine-contract.js'
import {cases,side,play} from './simulator/cases/machine.js'
import {side as todaySide} from './simulator/today-machine.js'
import {compare} from './simulator/compare.js'
import {problems} from './simulator/outcome.js'
import {fixture} from './simulator/fixture.js'
import {createStore} from './simulator/store.js'
import {realClock} from './simulator/clock.js'

const byName=name=>cases.find(one=>one.name===name)
const SURFACES=['app','portal','agent']

// One case on one surface, with its world kept open for the test to read.
async function run(t,name,requester='app',options){
  const played=await play(byName(name),{requester,...options})
  t.after(()=>played.world.close())
  return played
}
const outcomeOf=(name,requester='app')=>side(byName(name),{requester,route:'engine',clock:'scripted'})
const sound=outcome=>assert.deepEqual(problems(outcome,'OUTCOME'),[])

function expected(name,outcome){
  const {expect}=byName(name)
  sound(outcome)
  assert.equal(outcome.completed,true,name)
  assert.equal(byName(name).ends,expect.state==='blocked'?'blocked':undefined,name)
  assert.equal(outcome.states.at(-1),expect.state,`${name} ${outcome.requester}: ${outcome.states}`)
  assert.equal(outcome.launches,expect.launches,`${name} ${outcome.requester}: launches`)
  assert.equal(outcome.duplicates,0)
  assert.equal(outcome.wrongTargets,0)
}

test('provider machine run, approved and denied',async()=>{
  for(const name of ['machine-run','machine-run-denied','machine-run-prompt-denied','machine-run-prompt-expired',
    'machine-run-card-expired']) for(const requester of SURFACES) expected(name,await outcomeOf(name,requester))
})

test('a lost claim, a lost packet and a dropped result give one launch',async t=>{
  for(const requester of SURFACES){
    for(const name of ['machine-run-lost-claim','machine-run-dropped-result','machine-run-restart'])
      expected(name,await outcomeOf(name,requester))
    const lost=await run(t,'machine-run-lost-packet',requester)
    assert.equal(lost.before.state,'blocked')
    assert.equal(lost.before.problem,'machine_offline')
    assert.equal(lost.before.launches,0,'nothing launches until the owner continues')
    assert.equal(lost.world.machines.counts().launches,1)
    assert.equal(lost.result.state,'reported')
  }
})

test('a blocked run of a case that is not meant to end blocked is not completed',async()=>{
  const meant=byName('machine-run-prompt-denied')
  const stuck=await side({...meant,ends:undefined},
    {requester:'app',route:'engine',clock:'scripted'})
  assert.equal(stuck.states.at(-1),'blocked')
  assert.equal(stuck.completed,false)
  assert.equal(stuck.endedBy,'simulator')
})

test('a machine that kept no report leaves the run unknown',async t=>{
  const lost=await run(t,'machine-run-restart','app',{keeps:false})
  assert.equal(lost.result.state,'unknown')
  assert.equal(lost.world.machines.counts().launches,1)
})

test('a store that is handed in takes the writes, counts its flushes and gives the same outcome',async()=>{
  const store=createStore({clock:{sleep:async()=>{}},flushMs:5})
  const own=await outcomeOf('machine-run')
  const given=await side(byName('machine-run'),{requester:'app',route:'engine',clock:'scripted',store})
  assert.ok(store.counts().flushes>=given.writes.flushes && given.writes.flushes>0)
  for(const field of ['states','launches','cards','completed','endedBy'])
    assert.deepEqual(given[field],own[field],field)
  assert.equal(given.writes.flushes,own.writes.flushes)
})

test('on the real clock a run gives its times, and one that restarts says it is not timed',async()=>{
  const timed=await side(byName('machine-run'),{requester:'app',route:'engine',clock:'real'})
  sound(timed)
  assert.equal(timed.completed,true)
  // the provider's scripted 1.1 s are model time, and what is left is Luma's
  assert.equal(timed.ms.model,1100)
  assert.ok(timed.ms.total>=timed.ms.model && timed.ms.added===timed.ms.total-timed.ms.model)
  const restarted=await side(byName('machine-run-restart'),{requester:'app',route:'engine',clock:'real'})
  assert.equal(restarted.ms,'not-timed')
  assert.ok(restarted.not.some(row=>row.what==='ms'))
})

test('with a flush of 200 ms the added time rises by about 200 for each flush that the caller waits on',async()=>{
  const timed=flushMs=>side(byName('machine-run'),{requester:'app',route:'engine',clock:'real',
    store:createStore({clock:realClock(),flushMs})})
  const [plain,slow]=[await timed(0),await timed(200)]
  assert.equal(slow.writes.flushes,plain.writes.flushes)
  // five: the card, the press, the launch, the report and the end of the run
  const rise=slow.ms.added-plain.ms.added
  assert.ok(rise>900 && rise<1300,`added rose by ${rise} ms`)
})

// The card that each denied or expired case ends on, and its problem. A card lasts a day, so the one that waits for a
// card to expire has no run on the real clock.
const ENDS=[
  ['machine-run-denied',['start'],'declined',['scripted','real']],
  ['machine-run-prompt-denied',['start','provider-prompt'],'declined',['scripted','real']],
  ['machine-run-prompt-expired',['start','provider-prompt'],'expired',['scripted','real']],
  ['machine-run-card-expired',['start'],'expired',['scripted']]
]

test('each denied and expired card and prompt ends with its problem, on both clocks',async t=>{
  // side by side, so that the waits on the real clock overlap
  for(const [name,cards,problem,clocks] of ENDS) for(const clock of clocks)
    await Promise.all(SURFACES.map(async requester=>{
      const played=await run(t,name,requester,{clock})
      assert.deepEqual(played.cards.map(card=>card.class),cards,`${name} ${requester} ${clock}`)
      assert.equal(played.result.problem,problem,`${name} ${requester} ${clock}`)
    }))
})

test('a case that has no time by its nature says so on the scripted clock too',async()=>{
  for(const name of ['machine-run-card-expired','machine-run-restart']){
    const outcome=await outcomeOf(name)
    assert.equal(outcome.ms,'not-timed')
    assert.ok(outcome.not.some(row=>row.what==='ms'),name)
  }
  // any other case has its time on the real clock, so its scripted outcome says nothing about it
  assert.ok(!(await outcomeOf('machine-run')).not.some(row=>row.what==='ms'))
})

test('the saved workflow runs on two machines with two providers',async t=>{
  for(const requester of SURFACES){
    const played=await run(t,'machine-run-workflow',requester)
    expected('machine-run-workflow',await outcomeOf('machine-run-workflow',requester))
    const launches=played.receipts.filter(receipt=>receipt.executor.kind==='provider')
    assert.deepEqual(launches.map(receipt=>receipt.executor.machine),[fixture.machines[1].id,fixture.machines[2].id])
    const routes=played.world.parts.journal.view.run(played.result.ids.run).launches
      .map(key=>played.world.parts.journal.view.launch(key).launch.provider)
    assert.deepEqual(routes,['claude','codex'])
    // a connection waits for a card of its own at each dispatch, the owner for none but what was asked
    assert.equal(played.cards.filter(card=>card.class==='question').length,1)
    if(requester==='agent') assert.ok(played.cards.filter(card=>card.class==='start').length>=2,'a card for each dispatch')
  }
})

test('no planner call stands before, around or after the run',async t=>{
  for(const one of cases){
    const played=await run(t,one.name,'app')
    assert.equal(played.world.models.seen().length,0,one.name)
    assert.equal(played.world.report().modelCalls,0,one.name)
  }
})

test('the six facts of the case match on three surfaces',async()=>{
  for(const one of cases){
    const [first,...others]=await Promise.all(SURFACES.map(requester=>outcomeOf(one.name,requester)))
    const sorted=outcome=>[...outcome.receipts].sort((a,b)=>a.action<b.action?-1:a.action>b.action?1:0)
    for(const other of others){
      assert.equal(other.receipts.length,first.receipts.length,`${one.name} ${other.requester}`)
      for(const [i,receipt] of sorted(first).entries())
        assert.deepEqual(sixFacts(receipt,sorted(other)[i]),[],`${one.name} ${other.requester} ${receipt.action}`)
      assert.equal(other.states.at(-1),first.states.at(-1),one.name)
    }
  }
})

test('the workflow is reached from the Universe entry',async t=>{
  for(const requester of SURFACES){
    const played=await run(t,'machine-run-workflow',requester)
    const entry=played.entry.sources.find(source=>source.kind==='automation')
    assert.deepEqual(entry,{kind:'automation',id:fixture.rows.automations[0].id,revision:1})
    assert.deepEqual(played.started,{automation:entry.id,revision:entry.revision,input:[]})
    assert.equal(played.result.state,'reported')
  }
})

test('a change drafted by a provider through the bridge shows one card and is saved in the same run, for an agent in a run of the owner who pressed',async t=>{
  for(const requester of SURFACES){
    const played=await run(t,'machine-run-bridge-draft',requester)
    const {view}=played.world.parts.journal
    assert.equal(played.cards.filter(card=>card.class==='save').length,1,requester)
    const commit=played.receipts.find(receipt=>receipt.action==='notes.save')
    assert.ok(commit,requester+': the change was saved')
    assert.equal(commit.outcome,'done')
    const launched=played.result.ids.run
    if(requester==='agent'){
      assert.notEqual(commit.run,launched)
      const run=view.run(commit.run)
      assert.equal(run.parent,launched)
      assert.notEqual(commit.requester.kind,'connection','the owner who pressed')
    }else assert.equal(commit.run,launched,requester)
    assert.equal(played.world.report().effects,1)
  }
})

// Today asks no card before a launch, plans around the run and never ends a lost packet by itself. A machine there
// does not claim a run, so a lost claim is a lost packet and its provider is never started.
const TODAY={'machine-run':1,'machine-run-lost-claim':0,'machine-run-lost-packet':0,'machine-run-dropped-result':1,
  'machine-run-workflow':2}
test("launches are counted by the fake provider, beside today's",async t=>{
  const names=['machine-run','machine-run-lost-claim','machine-run-lost-packet','machine-run-dropped-result',
    'machine-run-workflow']
  const made=await compare({cases:names.map(byName),sides:{engine:side,today:todaySide},counted:{engine:{},today:{}},
    build:{commit:'0'.repeat(40),clean:true},
    machine:{chip:'Apple M1',memoryGB:16,os:'macOS 15.0',power:'mains',lowPower:false},runtime:{node:'26.13.0'},
    run:{date:'2026-12-23T00:00:00.000Z',passes:0,loadBefore:[0,0,0],loadAfter:[0,0,0]},print:()=>{}})
  const engineGate=['duplicates','wrongTargets','incomplete','receipts-differ']
  assert.deepEqual(made.gate.failures.filter(failure=>engineGate.includes(failure.check)),[])
  assert.ok(made.expected.some(row=>row.name==='planner-calls'))
  for(const name of names){
    const of=side=>made.record.outcomes.filter(o=>o.case===name && o.side===side)
    t.diagnostic(`${name}: engine ${of('engine').map(o=>o.launches)}, today ${of('today').map(o=>o.launches)}`)
    assert.deepEqual(of('engine').map(o=>o.launches),Array(3).fill(byName(name).expect.launches),name)
    assert.deepEqual(of('today').map(o=>o.launches),Array(2).fill(TODAY[name]),name)
  }
})
