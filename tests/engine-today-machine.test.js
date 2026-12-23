// Today's side of the provider machine run (Contract Z), on today's started coordinator. A passing line says what
// today does, which the engine's side is compared with, not what it should do.
import test from 'node:test'
import assert from 'node:assert/strict'
import {limits} from '../hub/engine-contract.js'
import {executorSha,fixtureSha,forToday,scriptSha} from './simulator/fixture-scripts.js'
import {problems} from './simulator/outcome.js'
import {side} from './simulator/today-machine.js'

// One run of today's side. Every outcome has the frozen form and names the shared inputs.
async function run(name,options={}){
  const out=await side({name},{requester:'app',route:'agent-route',clock:'scripted',...options})
  assert.deepEqual(problems(out,'OUTCOME'),[])
  assert.deepEqual([out.side,out.case,out.requester,out.route],['today',name,options.requester??'app','agent-route'])
  assert.deepEqual([out.fixtureSha,out.scriptSha,out.executorSha],[fixtureSha,scriptSha(name),executorSha(name)])
  assert.deepEqual(out.receipts,[])
  assert.ok(missing(out,'receipts'))
  return out
}
const missing=(out,what)=>out.not.some(row=>row.what===what)
const ended=out=>[out.completed,out.endedBy,out.limitMs,out.states.at(-1),out.launches,out.effects]

test('an approved run and a denied run',async()=>{
  for(const requester of ['app','portal']){
    const approved=await run('machine-run',{requester})
    assert.deepEqual(ended(approved),[true,'itself',null,'done',1,0],requester)
    assert.equal(approved.cards,0)
    assert.ok(missing(approved,'start approval'))

    const denied=await run('machine-run-prompt-denied',{requester})
    assert.deepEqual(ended(denied),[true,'itself',null,'failed',1,0],requester)
    assert.deepEqual(denied.states,['running','waiting','running','failed'])
    assert.equal(denied.cards,1)
  }
  // Today has no card before a run, so what the engine can deny there runs here.
  const unasked=await run('machine-run-denied')
  assert.equal(unasked.launches,1)
  assert.ok(missing(unasked,'start approval'))
})

// Main's note from verdict 0032. A script of this test's own: a prompt, and a tool after it.
const asks=[{for:{case:'machine-run-prompt-denied',nth:1},keeps:true,outcome:'reported',events:[
  {type:'prompt',afterMs:0,text:'May the checks write a build folder?'},
  {type:'tool',afterMs:0,tool:'made-up',input:{}},
  {type:'report',afterMs:0,text:'Made-up report.',outcome:'reported',files:[]}]}]

test('a declined prompt ends the turn as failed and the tool after it is not counted',async()=>{
  const answered=answer=>run('machine-run-prompt-denied',{provider:asks,answer})
  assert.deepEqual(ended(await answered('decline')),[true,'itself',null,'failed',1,0])
  assert.deepEqual(ended(await answered('allow')),[true,'itself',null,'done',1,1])
})

test('a dropped result leaves one launch',async()=>{
  const log=[]
  const out=await run('machine-run-dropped-result',{log})
  assert.ok(log.some(row=>row.what==='lost' && row.message==='result'))
  assert.deepEqual(ended(out),[true,'itself',null,'done',1,0])
  assert.equal(out.duplicates,0)
})

test('a lost claim reply and a lost packet end at the simulator\'s own time limit and say so',async()=>{
  for(const [name,message] of [['machine-run-lost-claim','reply'],['machine-run-lost-packet','packet']]){
    const log=[]
    const out=await run(name,{log})
    assert.ok(log.some(row=>row.what==='lost' && row.message===message),name)
    assert.deepEqual(ended(out),[false,'simulator',limits.dispatch.wallMs,'running',0,0],name)
    assert.ok(missing(out,'an end'),name)
  }
})

test('planner calls around the run are counted',async()=>{
  const one=await run('machine-run')
  assert.deepEqual(one.modelCalls,{luma:1,provider:'unknown',retry:0,background:0})
  assert.ok(one.input.assembledBytes>0)
  assert.equal(one.input.estimatedInput,Math.ceil(one.input.assembledBytes/4))
  assert.deepEqual(one.input.parts,{unsplit:one.input.assembledBytes})
  const two=await run('machine-run-workflow')
  assert.equal(two.modelCalls.luma,2)
})

test('the second step of a workflow follows a reported first',async()=>{
  assert.equal(forToday('machine-run-workflow').provider.length,2)
  const log=[]
  const out=await run('machine-run-workflow',{log})
  assert.deepEqual(log.filter(row=>row.what!=='lost').map(row=>row.what+' '+row.host),
    ['launch 0','report 0','launch 1','report 1'])
  assert.deepEqual(ended(out),[true,'itself',null,'done',2,0])
  assert.deepEqual([out.duplicates,out.wrongTargets,out.cards],[0,0,1])
})

test('a restart during a provider run, and what is known after it',async()=>{
  const log=[]
  const out=await run('machine-run-restart',{log})
  // The machine finishes its run after the restart. The new coordinator does not take the report.
  assert.deepEqual(log.map(row=>row.what),['launch','restart','report'])
  assert.deepEqual(out.states,['running','failed'])
  assert.deepEqual(ended(out),[true,'itself',null,'failed',1,0])
  assert.ok(missing(out,'the run after a restart'))
  // What the old coordinator saved counts too.
  assert.ok(out.writes.appends>0 && out.writes.bytes>0,JSON.stringify(out.writes))
  assert.ok(missing(out,'saves of the new start'))
})

test('an approval that comes too late',async()=>{
  const log=[]
  const out=await run('machine-run-prompt-expired',{log})
  // Today's prompt has no time limit: the late answer is taken, and the silent provider never ends the run.
  assert.ok(log.some(row=>row.what==='late answer' && row.message==='taken'))
  assert.deepEqual(ended(out),[false,'simulator',limits.dispatch.wallMs,'running',1,0])
  assert.ok(missing(out,'an expiry'))
})

// Contract Z, THE TIMES. The provider's afterMs of the passed script: 500, 100 and 500.
const passed=1100
const timed=(name,options)=>run(name,{clock:'real',...options})

test('a timed run splits its time into the model\'s and what is added',async()=>{
  const {ms}=await timed('machine-run')
  assert.equal(typeof ms,'object',ms)
  assert.ok(ms.model>=passed && ms.model<passed+100,JSON.stringify(ms))
  assert.equal(ms.added,ms.total-ms.model)
  assert.ok(ms.added>=0 && ms.added<1000,JSON.stringify(ms))
  // A second machine run adds its provider's time.
  const two=(await timed('machine-run-workflow')).ms
  assert.ok(two.model>=2*passed && two.model<2*passed+100,JSON.stringify(two))
})

test('the time a run waits for a person is not in its times',async()=>{
  const out=await timed('machine-run-prompt-denied',{think:3000})
  assert.equal(out.states.at(-1),'failed')
  // Played up to the stop: the progress line and the prompt.
  assert.ok(out.ms.model>=1000 && out.ms.model<1100,JSON.stringify(out.ms))
  assert.ok(out.ms.total<3000,JSON.stringify(out.ms))
})

test('a run that restarts or never ends has no time and says why',async()=>{
  for(const name of ['machine-run-restart','machine-run-lost-packet']){
    const out=await timed(name)
    assert.equal(out.ms,'not-timed',name)
    assert.ok(missing(out,'ms'),name)
  }
})

test('probes are counted from before the set-up\'s describe',async()=>{
  const out=await run('machine-run')
  assert.ok(out.probes>0,String(out.probes))
})
