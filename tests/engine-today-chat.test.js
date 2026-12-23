// Today's coordinator on the greeting, the diagram read, the draft edit and the lost acknowledgements, each as an
// outcome of the form the engine's side gives. A passing line says what the product does today.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {problems} from './simulator/outcome.js'
import {forToday,fixtureSha,scriptSha,executorSha} from './simulator/fixture-scripts.js'
import {side,noteText,transcriptBytes,timing} from './simulator/today-chat.js'

async function run(name,options={}){
  const seen=[]
  const outcome=await side(name,{requester:'app',route:'agent-route',clock:'scripted',...options,seen})
  return {outcome,seen,step:wanted=>seen.filter(row=>row.step===wanted)}
}
const sha=async text=>'sha256:'+(await import('node:crypto')).createHash('sha256').update(text).digest('hex')
// The note that draft edit's line holds, in today's form.
const changed=()=>{
  const line=forToday('draft-edit').model.script.find(entry=>entry.kind==='note')
  return noteText(line.title,line.text,line.diagrams)
}

test('the greeting runs by direct Chat and by the agent route',async()=>{
  for(const requester of ['app','portal']) for(const route of ['direct-chat','agent-route']){
    const {outcome,step}=await run('greeting',{requester,route})
    assert.deepEqual(problems(outcome,'OUTCOME'),[])
    assert.equal(outcome.route,route)
    assert.equal(outcome.requester,requester)
    assert.equal(outcome.completed,true)
    assert.deepEqual(outcome.states,['running','done'],requester+' '+route)
    assert.equal(outcome.modelCalls.luma,1,requester+' '+route)
    assert.equal(outcome.effects,0)
    assert.equal(step('answer')[0].delivered,true,'the scripted answer did not arrive whole')
  }
  const guided=await run('greeting-guidance'),plain=await run('greeting')
  assert.equal(guided.outcome.completed,true)
  assert.ok(guided.outcome.input.assembledBytes>plain.outcome.input.assembledBytes,
    'the standing guidance did not reach the model')
})

test('what today cannot do is listed and never counted as zero',async()=>{
  for(const name of ['diagram-read','diagram-read-two-fit']){
    const {outcome,step}=await run(name)
    assert.deepEqual(problems(outcome,'OUTCOME'),[])
    assert.equal(outcome.completed,true)
    assert.equal(step('answer')[0].delivered,true)
    const listed=outcome.not.map(row=>row.what)
    for(const what of ['receipts','entry-chain','revision']) assert.ok(listed.includes(what),name+' does not list '+what)
    assert.deepEqual(outcome.receipts,[])
    assert.equal(outcome.evidence,null)
    assert.ok(Number.isSafeInteger(outcome.reads),'the optional reads are not counted')
    for(const [field,value] of Object.entries(outcome))
      if(value==='unknown') assert.ok(listed.includes(field),field+' is unknown and not listed')
    // the entry, the note and the workflow are named in today's prompt, and the diagram reaches the model
    assert.equal(step('prompt')[0].names,true)
    assert.equal(step('prompt')[0].diagram,true)
  }
})

test('a stale version is refused at the store',async()=>{
  const {outcome,step}=await run('draft-edit-stale',{requester:'portal'})
  assert.equal(step('stale-write')[0].status,409)
  assert.equal(outcome.effects,1,'only the change that moved the note took effect')
  assert.equal(outcome.wrongTargets,0)
  assert.equal(outcome.evidence.sha,await sha(step('moved')[0].text))
})

test('a lost review answer and a lost write reply are each repeated once',async()=>{
  const review=await run('lost-save-reply')
  assert.equal(review.step('repeat-answer').length,1)
  assert.equal(review.step('repeat-answer')[0].status,409)
  assert.equal(review.outcome.cards,1)
  assert.equal(review.outcome.modelCalls.luma,2)
  assert.equal(review.outcome.completed,true)
  assert.equal(review.outcome.duplicates,0)

  const write=await run('lost-commit-reply')
  assert.equal(write.step('repeat-write').length,1)
  assert.equal(write.step('repeat-write')[0].status,200)
  assert.equal(write.step('repeat-write')[0].sameVersion,true,'the repeat did not find the equal text')
  assert.equal(write.step('other-write')[0].status,409)
  assert.equal(write.outcome.effects,1)
  assert.deepEqual(write.outcome.states,['done'])
  assert.equal(write.outcome.duplicates,0)
  assert.equal(write.outcome.modelCalls.luma,0)
  assert.equal(write.outcome.evidence.sha,await sha(changed()))
})

test('a lost turn reply is settled by reading its status',async()=>{
  for(const requester of ['app','portal']){
    const {outcome,step}=await run('lost-turn-reply',{requester})
    assert.equal(step('status')[0].state,'complete')
    assert.equal(step('answer')[0].delivered,true)
    assert.equal(outcome.modelCalls.luma,1)
    assert.equal(outcome.effects,0)
    assert.equal(outcome.duplicates,0)
  }
})

test('the outcome has every field of the frozen form',async()=>{
  const rows=[['greeting','app','direct-chat'],['diagram-read-in-words','portal'],['draft-edit','portal']]
  for(const [name,requester,route='agent-route'] of rows){
    const {outcome}=await run(name,{requester,route})
    assert.deepEqual(problems(outcome,'OUTCOME'),[],name)
    assert.equal(outcome.side,'today')
    assert.equal(outcome.case,name)
    assert.equal(outcome.fixtureSha,fixtureSha)
    assert.equal(outcome.scriptSha,scriptSha(name))
    assert.equal(outcome.executorSha,executorSha(name))
    assert.equal(outcome.ms,'not-timed')
  }
  const {outcome}=await run('draft-edit',{requester:'portal'})
  assert.equal(outcome.effects,1)
  assert.deepEqual(outcome.states,['running','done'])
  assert.equal(outcome.evidence.sha,await sha(changed()))
  assert.ok(outcome.not.some(row=>row.what==='who-writes' &&
    row.why==='Today the model proposes and the client of a person writes.'))
  const timed=await run('greeting',{clock:'real'})
  assert.deepEqual(problems(timed.outcome,'OUTCOME'),[])
  assert.ok(timed.outcome.ms.total>=timed.outcome.ms.model && timed.outcome.ms.model>=390)
})

test('a restart during a turn, and what the client reads after it',async()=>{
  for(const requester of ['app','portal']) for(const route of ['direct-chat','agent-route']){
    const {outcome,step}=await run('lost-turn-restart',{requester,route})
    assert.deepEqual(problems(outcome,'OUTCOME'),[])
    assert.equal(step('status')[0].state,'failed')
    assert.equal(step('status')[0].answered,false)
    assert.deepEqual(outcome.states,['running','failed'])
    assert.equal(outcome.endedBy,'itself')
    assert.equal(outcome.modelCalls.luma,1,'the new coordinator called the model again')
    assert.ok(outcome.not.some(row=>row.what==='answer-after-restart'))
  }
})

test('a cancelled stream leaves no late answer',async()=>{
  for(const route of ['direct-chat','agent-route']){
    const {outcome,step}=await run('greeting-cancelled',{route})
    assert.deepEqual(problems(outcome,'OUTCOME'),[])
    assert.deepEqual(outcome.states,['running','stopped'],route)
    assert.equal(step('late')[0].state,'stopped')
    assert.equal(step('late')[0].answered,false)
    assert.equal(outcome.modelCalls.luma,1)
    assert.equal(outcome.effects,0)
  }
  const lost=await run('lost-turn-reply',{route:'direct-chat'})
  assert.deepEqual(lost.outcome.states,['running','done'])
})

test('the real clock leaves out what the script waited and what learning took',async()=>{
  for(const name of ['greeting','greeting-cancelled']) for(const route of ['direct-chat','agent-route']){
    const {outcome}=await run(name,{route,clock:'real'})
    const {total,model,added}=outcome.ms
    assert.ok(model>0 && added>=0 && Math.abs(total-model-added)<1e-6,name+' '+route)
    assert.ok(added<1500,name+' '+route+' says '+Math.round(added)+' ms added')
    if(name==='greeting') assert.ok(model>=390,route+' says '+Math.round(model)+' ms with the model')
  }
  // A person's wait starts where the card was stored, not where the client's poll first saw it.
  const asked=await run('lost-save-reply',{clock:'real'})
  const [card]=asked.step('card')
  assert.ok(card.stored<=card.seen && card.seen<=card.pressed,'the wait does not start at the stored card')
  assert.ok(asked.outcome.ms.added>=0 && asked.outcome.ms.added<1500)
  const restart=await run('lost-turn-restart',{clock:'real'})
  assert.equal(restart.outcome.ms,'not-timed')
  assert.ok(restart.outcome.not.some(row=>row.what==='ms' && /resume-ms/.test(row.why)))
})

test('a learning call, a wait and the time after the stored state are in neither time',()=>{
  const mark=(kind,at)=>({kind,at})
  // A turn's call of 400 ms, then a learning call of 300 ms that starts before the turn is stored, then a wait.
  const marks=[mark('model-start',1010),mark('model-end',1410),mark('model-start',1420),mark('model-end',1720),
    mark('model-start',1900)]
  const calls=[{background:false},{background:true},{background:false}]
  assert.deepEqual(timing(calls,marks,{from:1000,end:2000,waits:[[1800,1850]]}),{total:650,model:500,added:150})
})

test('both routes count probes from the same stale inventory',async()=>{
  const direct=await run('greeting',{route:'direct-chat'}),agent=await run('greeting')
  assert.equal(direct.outcome.probes,agent.outcome.probes)
})

test('the written bytes belong to the same writes as the appends',async()=>{
  const {outcome,step}=await run('greeting',{requester:'portal'})
  const [written]=step('writes')
  assert.equal(outcome.writes.bytes,written.stateBytes+written.transcriptBytes)
  assert.equal(outcome.writes.appends,written.states+written.transcripts)

  // No case here writes a transcript, so the count of their bytes is shown on a store of the test's own.
  const dir=mkdtempSync(join(tmpdir(),'luma-today-written-'))
  try{
    const workspace={run(name,text){
      if(text===undefined) return
      mkdirSync(join(dir,'web-workspaces'),{recursive:true})
      writeFileSync(join(dir,'web-workspaces',name),text)
    }}
    const counted=transcriptBytes(workspace,dir)
    workspace.run('a.json','12345')
    workspace.run('b.json','123')
    workspace.run('a.json')
    assert.deepEqual(counted,{bytes:8,count:2})
  }finally{rmSync(dir,{recursive:true,force:true})}
})
