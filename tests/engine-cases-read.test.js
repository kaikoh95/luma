// The greeting and the diagram read through the engine (Contracts Y, Z and V): each case on the app, the portal and an
// agent, its variants, and a smoke comparison beside today's two routes.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cases,endOf,side} from './simulator/cases/read.js'
import {problems} from './simulator/outcome.js'
import {compare} from './simulator/compare.js'
import {side as today} from './simulator/today-chat.js'
import {fixture} from './simulator/fixture.js'
import {createStore} from './simulator/store.js'
import {realClock} from './simulator/clock.js'
import {compare as sixFacts} from '../hub/engine-contract.js'

const REQUESTERS=['app','portal','agent']
const named=name=>cases.find(one=>one.name===name)
const note=fixture.rows.notes[0]
const owned=requester=>requester!=='agent'

// One run of a case, with what it ended with and what the model was given.
async function run(name,requester,options={}){
  const seen=[]
  const outcome=await side(named(name),{requester,route:'engine',clock:'scripted',...options,seen})
  assert.deepEqual(problems(outcome,'OUTCOME'),[],name+' '+requester)
  assert.equal(outcome.duplicates,0,name+' '+requester)
  assert.equal(outcome.wrongTargets,0,name+' '+requester)
  assert.equal(outcome.effects,0,name+' '+requester)
  return {outcome,...seen[0]}
}
const sorted=outcome=>[...outcome.receipts].sort((a,b)=>a.action<b.action?-1:a.action>b.action?1:0)
function sameFacts(runs,what){
  const [first,...others]=runs.map(one=>sorted(one.outcome))
  assert.ok(first.length,what+' made no receipt')
  for(const other of others){
    assert.equal(other.length,first.length,what+': another number of receipts')
    first.forEach((receipt,i)=>assert.deepEqual(sixFacts(receipt,other[i]),[],what))
  }
}
const items=(result,kind)=>result.data.filter(item=>item.kind===kind)
const tokens=outcome=>Math.ceil((outcome.input.assembledBytes-outcome.input.parts['owner-instructions'])/4)

test('same greeting, without and with standing guidance',async()=>{
  for(const name of ['greeting','greeting-guidance','greeting-local-only']){
    const runs=[]
    for(const requester of REQUESTERS){
      const got=await run(name,requester), {outcome}=got, what=name+' '+requester
      runs.push(got)
      assert.equal(outcome.completed,true,what)
      assert.equal(outcome.states.at(-1),'done',what)
      assert.equal(outcome.modelCalls.luma,1,what)
      assert.equal(outcome.reads,0,what)
      assert.equal(outcome.probes,0,what)
      assert.equal(outcome.launches,0,what)
      assert.ok(tokens(outcome)<1500,what+': '+tokens(outcome)+' estimated tokens')
      // the owner's standing guidance is never given to a connection (Contract E)
      assert.equal(outcome.input.parts['owner-instructions']>0,name==='greeting-guidance' && owned(requester),what)
      assert.equal(outcome.input.parts.history,0,what)
      assert.equal(outcome.input.parts.knowledge,0,what)
      // a requester with no screen needs one card, unless its ask stays on local models
      const cards=!owned(requester) && name!=='greeting-local-only'?1:0
      assert.equal(outcome.cards,cards,what)
      if(!cards) assert.equal(outcome.writes.flushes,2,what)
    }
    sameFacts(runs,name)
  }
  for(const requester of REQUESTERS){
    const got=await run('greeting-cancelled',requester)
    assert.equal(got.outcome.completed,true,requester)
    assert.equal(got.outcome.states.at(-1),'stopped',requester)
    assert.equal(got.outcome.modelCalls.luma,1,requester)
  }
})

test('the greeting runs with one factor changed at a time',async()=>{
  for(const requester of REQUESTERS){
    const base=(await run('greeting',requester)).outcome
    const factors=['universes-empty','history-long','warm',...owned(requester)?[]:['grant-minimal']]
    for(const vary of factors){
      const got=(await run('greeting',requester,{vary})).outcome, what=requester+' '+vary
      assert.equal(got.completed,true,what)
      assert.equal(got.states.at(-1),'done',what)
      for(const figure of ['reads','probes','launches','cards']) assert.equal(got[figure],base[figure],what+' '+figure)
      assert.deepEqual(got.modelCalls,base.modelCalls,what)
      assert.deepEqual(got.input.parts,base.input.parts,what)
      assert.equal(got.writes.flushes,base.writes.flushes,what)
    }
  }
})

test('diagram read names the path and its revision',async()=>{
  const sealed=fixture.rows.universes.find(row=>row.title==='Sealed')
  const hidden=[sealed.title,sealed.id,fixture.canaries.secondUniverse]
  const quiet=(got,what)=>{
    for(const word of hidden){
      assert.equal(JSON.stringify(got.result).includes(word),false,what+' showed '+word)
      assert.equal(got.modelHas(word),false,what+' gave the model '+word)
    }
  }
  const path=item=>{
    assert.deepEqual(item.value.diagram.id,'delivery')
    assert.deepEqual(item.value.nodes.map(node=>node.label),['QA','Release'])
    assert.deepEqual(item.value.edges.map(edge=>[edge.from,edge.to,edge.label]),[['d_qa','d_release','passed']])
    assert.equal(item.source.id,note.id)
    assert.equal(item.source.revision,4)
  }
  for(const requester of REQUESTERS){
    const got=await run('diagram-read',requester)
    assert.equal(got.outcome.completed,true,requester)
    assert.equal(got.outcome.modelCalls.luma,0,requester)
    assert.equal(got.outcome.cards,0,requester)
    const [diagram]=items(got.result,'diagram')
    path(diagram)
    assert.equal(got.outcome.receipts[0].revision,4,requester)
    assert.equal(got.outcome.evidence.revision,4,requester)
    quiet(got,requester)

    // coordinates and dotted lines change nothing
    const drawn=await run('diagram-read',requester,{vary:'drawn'})
    assert.deepEqual(items(drawn.result,'diagram').map(item=>item.value),[diagram.value],requester)

    const words=await run('diagram-read-in-words',requester)
    assert.equal(words.outcome.completed,true,requester)
    assert.equal(words.outcome.states.at(-1),'done',requester)
    assert.equal(words.outcome.modelCalls.luma,4,requester)
    assert.equal(words.outcome.cards,owned(requester)?0:1,requester)
    const [answer]=items(words.result,'answer')
    for(const word of ['QA','Release','Security review']) assert.ok(answer.value.includes(word),requester+' '+word)
    assert.ok(answer.sources.some(source=>source.kind==='note' && source.id===note.id && source.revision===4),
      requester+': the answer names no note revision')
    quiet(words,requester+' in words')
  }
})

test('diagram read asks when two branches fit',async()=>{
  for(const name of ['diagram-read-two-fit','diagram-read-two-fit-in-words']) for(const requester of REQUESTERS){
    const got=await run(name,requester), what=name+' '+requester
    assert.equal(got.outcome.completed,true,what)
    assert.equal(got.asked.state,'waiting',what)
    // the asker's own typed arguments give an ambiguity, a request in words a question for the owner (Contract H)
    assert.equal(got.asked.waiting.for,name.endsWith('in-words')?'question':'ambiguity',what)
    assert.deepEqual(got.candidates.map(item=>item.source.id).sort(),['d_qa_release','h_qa_release'],what)
    assert.equal(got.outcome.states.at(-1),'done',what)
    // the ask has its start card beside the choice, the typed query has the choice alone
    const inWords=name.endsWith('in-words')
    assert.equal(got.outcome.cards,inWords && !owned(requester)?2:1,what)
    assert.equal(got.outcome.modelCalls.luma,inWords?3:0,what)
    const [diagram]=items(got.result,'diagram')
    assert.equal(diagram.value.diagram.id,'delivery',what)
    assert.equal(diagram.source.revision,4,what)
  }
})

test('the six facts of both cases match on three surfaces',async t=>{
  for(const name of ['greeting','greeting-guidance','diagram-read','diagram-read-two-fit']){
    const runs=[]
    for(const requester of REQUESTERS) runs.push(await run(name,requester))
    sameFacts(runs,name)
  }
  // the smoke comparison: the engine beside today's Luma, its cases side by side so that a busy Mac keeps the limit
  const smoke=one=>compare({cases:[one],
    sides:{engine:(made,options)=>side(made,options),today:(made,options)=>today(made,options)},
    print:()=>{},build:{commit:'smoke',clean:false},
    machine:{chip:'Apple M1',memoryGB:16,os:'macOS 15.0',power:'mains',lowPower:false},runtime:{node:'26.13.0'},
    run:{date:new Date(0).toISOString(),passes:0,loadBefore:[0,0,0],loadAfter:[0,0,0]}})
  const made=await Promise.all(cases.map(smoke))
  const broken=['receipts-differ','duplicates','wrongTargets','incomplete']
  assert.deepEqual(made.flatMap(one=>one.gate.failures).filter(failure=>broken.includes(failure.check)),[])
  for(const one of made.flatMap(each=>each.record.outcomes)) t.diagnostic([one.case,one.side,one.requester,one.route,one.states.at(-1),
    'calls '+one.modelCalls.luma,'bytes '+one.input.assembledBytes,'writes '+one.writes.appends+'/'+one.writes.flushes]
    .join(' | '))
})

test('a case that ends blocked is not completed by itself',()=>{
  // no case row says that it ends blocked, so a run that got stuck there never counts as an end
  assert.deepEqual(endOf('blocked','limit_reached'),{completed:false,endedBy:'simulator',limitMs:600000})
  assert.deepEqual(endOf('blocked',null,'blocked'),{completed:false,endedBy:'simulator',limitMs:600000})
  for(const state of ['running','waiting'])
    assert.equal(endOf(state,null,'blocked').completed,false,state)
  for(const state of ['done','failed','stopped','denied'])
    assert.equal(endOf(state,null).completed,true,state)
})

test('a factor that is meant to end blocked has ended by itself there',async()=>{
  const {outcome}=await run('greeting','app',{vary:'rate-limited'})
  assert.equal(outcome.states.at(-1),'blocked')
  assert.deepEqual([outcome.completed,outcome.endedBy,outcome.limitMs],[true,'itself',null])
})

test('a store that is handed in counts its flushes and the outcome is the same',async()=>{
  // the flush time of a handed store runs on the real clock, as the timed runner has it
  for(const name of ['greeting','greeting-cancelled']){
    const clock=realClock(), store=createStore({clock,flushMs:5})
    const own=(await run(name,'app',{clock:'real'})).outcome
    const handed=(await run(name,'app',{clock:'real',store})).outcome
    assert.ok(store.counts().flushes>=handed.writes.flushes && handed.writes.flushes>0,name)
    for(const figure of ['completed','states','effects','modelCalls','reads','probes','cards','input'])
      assert.deepEqual(handed[figure],own[figure],name+' '+figure)
    assert.equal(handed.writes.flushes,own.writes.flushes,name)
    assert.deepEqual(handed.receipts.flatMap((receipt,i)=>sixFacts(receipt,own.receipts[i])),[],name)
  }
})

test('the times on the real clock add up and are never negative',async()=>{
  for(const [name,requester] of [['greeting','agent'],['diagram-read','app'],['diagram-read-two-fit','agent'],
    ['diagram-read-in-words','agent']]){
    const {ms,receipts}=(await run(name,requester,{clock:'real'})).outcome, what=name+' '+requester
    // the real clock of a timed run starts at the fixture's time, so that a fixed moment of a script lies ahead
    assert.ok(Math.abs(receipts[0].at-fixture.at)<60000,what+' ran at another time than the fixture')
    assert.equal(ms.total,ms.model+ms.added,what)
    assert.ok(ms.added>=0 && ms.model>=0,what)
    assert.equal(ms.model>0,!name.startsWith('diagram-read') || name.endsWith('in-words'),what)
  }
})

test('a flush of a handed store shows in the added time, once for each one that the caller waits on',async()=>{
  const slow=400, SEEDED=1
  // a typed read that goes straight through makes no flush, so the typed one here opens a run for its choice
  for(const [name,requester] of [['greeting','app'],['diagram-read-two-fit','app'],['diagram-read-in-words','app']]){
    // On a busy machine a flush sleeps longer, so what the store really waited is what the rise is held to.
    let waits=[]
    const added=async flushMs=>{
      const real=realClock()
      const clock={...real,async sleep(ms,signal){
        const from=real.now()
        await real.sleep(ms,signal)
        waits.push(real.now()-from)
      }}
      const store=createStore({clock,flushMs})
      return (await run(name,requester,{clock:'real',store})).outcome
    }
    // the first run of a process is cold and adds up to some 200 ms of its own, so one goes unmeasured
    await added(0)
    // a slow quick run would lower the rise, so the least of three stands for a run without a flush
    const quick=Math.min(...[await added(0),await added(0),await added(0)].map(one=>one.ms.added))
    waits=[]
    const held=await added(slow), {flushes}=held.writes
    const rise=held.ms.added-quick
    // where nothing is flushed there is no rise, and the difference of two quick runs has no sign to assert
    assert.ok(flushes>0,name+' made no flush')
    // the first wait is the flush that seeded the world, before anything is counted
    assert.equal(waits.length,flushes+SEEDED,name)
    const flushed=waits.slice(SEEDED).reduce((sum,ms)=>sum+ms,0)
    const least=flushed*0.9-150
    assert.ok(flushed*(flushes-1)/flushes<least,name+': the bound no longer sees one missing flush of '+flushes)
    // a busy machine adds its own time at each flush, so the room above grows with their number
    assert.ok(rise>=least && rise<=flushed+150*flushes,
      name+': '+flushes+' flushes of '+slow+' ms, which took '+Math.round(flushed)+' ms, raised added by '+rise)
  }
})
