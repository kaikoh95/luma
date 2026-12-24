// The draft edit and the three lost acknowledgements on the engine, from the app, the portal and an agent
// (piece cases-change). Contracts V and Z.
import test from 'node:test'
import assert from 'node:assert/strict'
import {compare as sixFacts,nextSentences} from '../hub/engine-contract.js'
import {sha} from '../hub/engine-identity.js'
import {problems} from './simulator/outcome.js'
import {cases,side,play} from './simulator/cases/change.js'
import {side as todaySide} from './simulator/today-chat.js'
import {compare} from './simulator/compare.js'
import {fixture} from './simulator/fixture.js'
import {createStore} from './simulator/store.js'
import {realClock} from './simulator/clock.js'
import {noting,timesOf} from './simulator/times.js'
import {createWorld} from './simulator/world.js'
import {app} from './simulator/surfaces.js'
import {forEngine,scripts} from './simulator/fixture-scripts.js'

const ALL=['app','portal','agent']
const LOSSES=['lost-turn-reply','lost-turn-restart','lost-save-reply','lost-commit-reply']
const note=fixture.rows.notes.find(row=>row.id===fixture.requests['draft-edit'].input.note)
const [split]=fixture.requests['draft-edit'].input.changes

// The note with Security review between QA and Release, and every other byte as it was.
function expected(body){
  const [delivery,...others]=body.diagrams
  const edge=delivery.edges.find(one=>one.id===split.edge)
  return {...body,diagrams:[{...delivery,nodes:[...delivery.nodes,split.node],
    edges:[...delivery.edges.map(one=>one===edge?{...one,to:split.node.id}:one),
      {id:split.node.id+'-edge',from:split.node.id,to:edge.to,label:''}]},...others]}
}
const caseOf=name=>cases.find(one=>one.name===name)
const ran=(name,requester,options)=>play(caseOf(name),{requester,...options})
const actions=outcome=>outcome.receipts.map(receipt=>receipt.action).sort()

test('draft edit changes nothing before Save and saves once',async()=>{
  for(const requester of ALL){
    const {outcome,seen}=await ran('draft-edit',requester)
    assert.deepEqual(problems(outcome,'OUTCOME'),[],requester)
    assert.deepEqual(seen.before,note,requester+': nothing changes before Save')
    assert.equal(seen.cards.length,1,requester)
    assert.equal(seen.after.revision,note.revision+1,requester)
    assert.deepEqual(seen.after.body,expected(note.body),requester)
    assert.equal(seen.notes,fixture.rows.notes.length,requester+': no second note')
    assert.deepEqual([outcome.effects,outcome.duplicates,outcome.wrongTargets,outcome.cards,outcome.modelCalls.luma],
      [1,0,0,1,0],requester)
    assert.deepEqual(actions(outcome),['notes.draft.change','notes.save'],requester)
  }
})

test('a covered edit without a review commits with undo',async()=>{
  for(const requester of ['app','portal']){
    const {outcome,seen}=await ran('draft-edit-no-review',requester)
    assert.deepEqual([outcome.cards,outcome.effects,outcome.duplicates],[0,1,0],requester)
    assert.equal(seen.result.state,'done',requester)
    assert.equal(seen.result.next.say,nextSentences.undo,requester)
    assert.deepEqual(seen.after.body,expected(note.body),requester)
  }
})

test('a stale base keeps the draft and overwrites nothing',async()=>{
  for(const requester of ALL){
    const {outcome,seen}=await ran('draft-edit-stale',requester)
    assert.equal(seen.refused.problem,'stale_revision',requester)
    assert.equal(seen.stillOpen.length,1,requester+': the card stays')
    assert.equal(seen.draft.closed,null,requester+': the draft stays')
    assert.deepEqual(seen.after,seen.moved,requester+': as the second change left it')
    assert.equal(seen.after.revision,note.revision+1,requester)
    assert.deepEqual([outcome.effects,outcome.receipts.length,outcome.cards],[1,3,1],requester)
    // The states are those of the run that staged the draft, not of the change that moved the note.
    assert.deepEqual(outcome.states,requester==='agent'?['running','done']:['running','waiting'],requester)
  }
  // Today refuses the write with the old version too.
  const seen=[]
  const today=await todaySide('draft-edit-stale',{requester:'portal',seen})
  assert.equal(seen.find(step=>step.step==='stale-write').status>=400,true)
  assert.equal(today.effects,1)
})

test('lost turn acceptance, lost Save acknowledgement and lost commit reply',async()=>{
  const counts={'lost-turn-reply':[1,0,1],'lost-turn-restart':[1,0,1],'lost-save-reply':[0,1,2],
    'lost-commit-reply':[0,1,2]}
  for(const name of LOSSES) for(const requester of ALL){
    const where=name+' '+requester
    const {outcome,seen}=await ran(name,requester)
    assert.deepEqual(problems(outcome,'OUTCOME'),[],where)
    assert.deepEqual(seen.unused,[],where+': every loss of the schedule happened')
    // A restart is the loss of lost-turn-restart, and the store loses the commit's answer: the others lose a reply.
    assert.equal(seen.lostAppends,name==='lost-commit-reply'?1:0,where)
    assert.equal(seen.lost,name==='lost-turn-restart' || name==='lost-commit-reply' && requester!=='agent'?0
      :1,where)
    assert.deepEqual([outcome.modelCalls.luma,outcome.effects,outcome.receipts.length],counts[name],where)
    assert.deepEqual([outcome.duplicates,outcome.wrongTargets],[0,0],where)
    assert.equal(seen.openAtRestart,name==='lost-turn-restart'?1:undefined,where+': the call was open at the restart')
    assert.equal(seen.result.state,'done',where)
    for(const again of seen.resent) assert.equal(Number.isInteger(again.repeated?.at),true,where+': marked repeated')
    assert.equal(seen.resent.length>0,true,where)
    if(counts[name][1]){
      assert.equal(seen.after.revision,note.revision+1,where)
      assert.deepEqual(seen.after.body,expected(note.body),where)
    }
  }
})

// The six facts of each surface's receipts beside the app's.
function differences(outcomes){
  const sorted=outcome=>[...outcome.receipts].sort((a,b)=>a.action.localeCompare(b.action))
  const [first,...others]=outcomes.map(sorted)
  return others.flatMap(theirs=>theirs.length!==first.length?['receipts']
    :first.flatMap((receipt,i)=>sixFacts(receipt,theirs[i])))
}

test('the six facts of both cases match on three surfaces',async()=>{
  for(const name of ['draft-edit','draft-edit-stale',...LOSSES]){
    const outcomes=[]
    for(const requester of ALL) outcomes.push((await ran(name,requester)).outcome)
    assert.equal(outcomes[0].receipts.length>0,true,name)
    assert.deepEqual(differences(outcomes),[],name)
  }
})

test('the receipts of the draft and of the commit match though the draft IDs differ',async()=>{
  const all=[]
  for(const requester of ALL) all.push(await ran('draft-edit',requester))
  const ids=all.map(one=>one.seen.draftId)
  assert.equal(new Set(ids).size,3)
  assert.deepEqual(differences(all.map(one=>one.outcome)),[])
  for(const [i,{outcome}] of all.entries()) assert.equal(JSON.stringify(outcome.receipts).includes(ids[i]),false)
})

test('a request in words stages the same change and is not compared',async()=>{
  for(const requester of ALL){
    const {outcome,seen}=await ran('draft-edit-in-words',requester)
    const typed=await ran('draft-edit',requester)
    assert.equal(seen.patchDigest,sha({title:null,content:null,changes:fixture.requests['draft-edit'].input.changes}))
    assert.equal(seen.patchDigest,typed.seen.patchDigest,requester)
    assert.deepEqual(seen.before,note,requester)
    assert.deepEqual(seen.after.body,expected(note.body),requester)
    // The owner's own turn ends where it waits for the Save. A connection's draft step waits for nothing, so its
    // turn goes on to the last line of the script.
    assert.equal(outcome.modelCalls.luma,requester==='agent'?3:2,requester)
  }
  assert.equal(caseOf('draft-edit-in-words').expect.compared,false)
})

test('a second Save after the note moved returns the first receipt',async()=>{
  for(const requester of ALL){
    const {seen}=await ran('draft-edit',requester,{saveAgain:true})
    assert.equal(seen.again.ids.receipt,seen.saved.ids.receipt,requester)
    assert.equal(Number.isInteger(seen.again.repeated?.at),true,requester)
    assert.deepEqual(seen.afterAgain,seen.moved,requester+': the second change stands')
  }
})

test('a smoke comparison with the side of today',async()=>{
  const compared=cases.filter(one=>one.expect.compared)
  const {record,gate}=await compare({cases:compared,sides:{engine:side,today:todaySide},series:[],print:()=>{},
    build:{commit:'0'.repeat(40),clean:true},
    machine:{chip:'Apple M1',memoryGB:16,os:'macOS 26.0',power:'mains',lowPower:false},runtime:{node:'26.13.0'},
    run:{date:new Date(fixture.at).toISOString(),passes:0,loadBefore:[0,0,0],loadAfter:[0,0,0]}})
  assert.equal(record.outcomes.filter(one=>one.side==='engine').length>0,true)
  // The gate also asks for timed series, fault rows and causes, which other pieces bring. These are the checks on outcomes.
  const ofOutcomes=['duplicates','wrongTargets','incomplete','receipts-differ']
  assert.deepEqual(gate.failures.filter(row=>ofOutcomes.includes(row.check)),[])
  assert.equal(record.outcomes.filter(one=>one.side==='today').length>0,true)
})

test('a handed-in store with a flush time counts its flushes and gives the same outcome',async()=>{
  const facts=outcome=>({states:outcome.states,effects:outcome.effects,duplicates:outcome.duplicates,
    modelCalls:outcome.modelCalls,cards:outcome.cards,writes:{...outcome.writes,bytes:0},
    receipts:outcome.receipts.map(({action,outcome,proof})=>({action,outcome,proof}))})
  const clock=realClock(), store=createStore({clock,flushMs:2})
  const timed=await side(caseOf('draft-edit'),{requester:'app',clock:'real',store})
  assert.equal(timed.writes.flushes>0 && store.counts().flushes>=timed.writes.flushes,true)
  assert.deepEqual(facts(timed),facts(await side(caseOf('draft-edit'),{requester:'app'})))
  // The row of the schedule that the store plays is played on a handed-in store too.
  const {seen}=await ran('lost-commit-reply','app',{store:createStore({clock})})
  assert.equal(seen.lostAppends,1)
})

// On the real clock the script waits `lag` of its own before it asks for the Save, before each press, before the
// change that moves the note and after its last read. None of that is time that Luma added.
const LAG=300
async function timed(name,requester){
  const {outcome}=await ran(name,requester,{clock:'real',lag:LAG})
  const {total,model,added}=outcome.ms
  const where=`${name} ${requester} ${JSON.stringify(outcome.ms)}`
  assert.equal(added>=0 && added<LAG,true,where)
  assert.equal(total,model+added,where)
  return outcome.ms
}

test('a request in words on the real clock counts the model call that runs beside an open card',async()=>{
  const {total,model}=await timed('draft-edit-in-words','agent')
  // Three calls of 400 ms each, one of them made while the card of the draft stands open.
  assert.equal(model>=1150 && total>=model,true,`${total} ${model}`)
})

test('a stale Save on the real clock ends where its run waits',async()=>{
  for(const requester of ALL) await timed('draft-edit-stale',requester)
})

test('neither wait of the agent counts on the real clock',async()=>{
  await timed('draft-edit','agent')
})

// A greeting or a typed read from the app, timed as the case files time theirs.
async function addedOfOne(name,flushMs){
  const clock=realClock(), store=noting(createStore({clock,flushMs}),clock), given=forEngine(name,'app')
  const world=await createWorld({fixture:given,store,clock})
  try{
    const surface=app({contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock,faults:given.faults})
    const began=clock.now()
    const result=await surface.command({...given.request,wait:20000})
    assert.equal(result.state,'done',name)
    const entries=store.bytes().toString().split('\n').filter(Boolean).flatMap(line=>JSON.parse(line).entries)
    return timesOf({entries,run:result.ids.run,began,script:scripts[name],stored:store.stored}).added
  }finally{ await world.close() }
}

test('each flush that the caller waits on is in the added time',async()=>{
  const FLUSH=200
  const draft=async flushMs=>(await side(caseOf('draft-edit'),
    {requester:'app',clock:'real',store:createStore({clock:realClock(),flushMs})})).ms.added
  // [what, the added time with a flush time, the flushes that the caller waits on]
  for(const [what,added,waited] of [
    ['greeting',flushMs=>addedOfOne('greeting',flushMs),2],
    ['typed read',flushMs=>addedOfOne('diagram-read',flushMs),0],
    ['draft edit',draft,6]]){
    const rise=await added(FLUSH)-await added(0)
    // Each flush counts once. A busy machine stretches every wait, so the room above grows with their number.
    assert.equal(rise>FLUSH*waited-FLUSH/2 && rise<FLUSH*waited*1.25+150,true,`${what}: rose by ${rise}`)
  }
})

// One request in words from the app on a store with a flush time: its times, and the calls of its run.
async function inFlushes(name,flushMs){
  const clock=realClock(), store=noting(createStore({clock,flushMs}),clock), given=forEngine(name,'app')
  const world=await createWorld({fixture:given,store,clock})
  try{
    const surface=app({contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock,faults:given.faults})
    const began=clock.now()
    const result=await surface.command({...given.request,wait:20000})
    const entries=store.bytes().toString().split('\n').filter(Boolean).flatMap(line=>JSON.parse(line).entries)
    const times=timesOf({entries,run:result.ids.run,began,script:scripts[name],stored:store.stored})
    const calls=entries.filter(entry=>entry.type==='call.intended').map(call=>{
      const after=entries.filter(entry=>entry.seq>call.seq)
      return {from:store.stored(call.seq),
        opened:after.find(entry=>['step.opened','handoff.raised','call.settled'].includes(entry.type)).at,
        settled:after.find(entry=>entry.type==='call.settled')?.at}
    })
    return {state:result.state,times,calls}
  }finally{ await world.close() }
}
const lasted=(calls,end)=>calls.reduce((sum,call)=>sum+call[end]-call.from,0)

test('the flush that stores the card of a question is Luma’s and not the model’s',async()=>{
  const FLUSH=200
  const {state,times,calls}=await inFlushes('diagram-read-two-fit-in-words',FLUSH)
  assert.equal(state,'waiting')
  assert.equal(calls.length,3)
  assert.equal(times.model,lasted(calls,'opened'))
  // Four flushes are waited for: the start, after each of the first two calls, and the card. A timer may fire early.
  assert.equal(times.added>=4*FLUSH-20,true,JSON.stringify(times))
})

test('the model time of a plain greeting ends where its call is settled',async()=>{
  const {state,times,calls}=await inFlushes('greeting',200)
  assert.equal(state,'done')
  assert.equal(calls.length,1)
  assert.equal(times.model,lasted(calls,'settled'))
})
