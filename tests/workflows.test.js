import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {Goals} from '../hub/goals.js'
import {outline,checkLength} from '../hub/outline.js'

function setup(t,options={}) {
  const dir=mkdtempSync(join(tmpdir(),'luma-workflows-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,options)
  const goals=new Goals(hub)
  function phone(name) {
    return hub.pair({code:hub.createInvite().code,name,platform:'windows',capabilities:['note','timer']}).deviceId
  }
  const owner=phone('A'),other=phone('B')
  const run=async n=>{for(let i=0;i<n;i++) await goals.tick()}
  return {owner,other,hub,goals,run}
}

test('remote goals remain scoped to their creator and respect explicit manual review',async t=>{
  const {owner,other,hub,goals,run}=setup(t)
  const {goal}=goals.handle({op:'create',target:'mac',brief:'note Private'},owner)
  assert.deepEqual(hub.state('mac').goals,[])
  assert.deepEqual(hub.state(other).goals,[])
  assert.equal(hub.state(owner).goals[0].id,goal.id)
  assert.throws(()=>goals.handle({op:'start',id:goal.id},other),{status:404})
  goals.handle({op:'start',id:goal.id,autoRun:false},owner)
  await run(2)
  assert.equal(hub.data.notes.length,0)
  const job=hub.state('mac').jobs[0]
  assert.equal(job.from,owner)
  assert.equal(job.status,'pending')
  await hub.resolve('mac',job.id,{status:'running'})
  await run(1)
  assert.equal(goal.state,'review')
  assert.equal(hub.data.notes[0].text,'Private')
})

test('one routine can span a phone and the Mac without advancing early',async t=>{
  const {owner,hub,goals,run}=setup(t)
  const {goal}=goals.handle({op:'create',brief:'note First\nTimer 4 min'})
  const id=goal.id
  goals.handle({op:'retarget',id,index:0,target:owner})
  goals.handle({op:'start',id})
  assert.throws(()=>goals.handle({op:'retarget',id,index:1,target:owner}),{status:409})
  await run(2)
  assert.deepEqual(hub.data.timers,[])
  const job=hub.state(owner).jobs[0]
  await hub.resolve(owner,job.id,{status:'running'})
  await hub.resolve(owner,job.id,{status:'done',result:'Note saved'})
  await run(2)
  assert.equal(goal.state,'review')
  assert.equal(hub.data.timers[0].seconds,240)
  assert.deepEqual(hub.data.notes,[])
})

test('cancellation between persistence and automatic execution withdraws the job',async t=>{
  const {goals,hub}=setup(t)
  const {goal}=goals.handle({op:'create',brief:'Note Test'})
  goals.handle({op:'start',id:goal.id})
  const task=goals.tick()
  goals.handle({op:'cancel',id:goal.id})
  await task
  assert.equal(hub.data.jobs[0].status,'cancelled')
  assert.deepEqual(hub.data.notes,[])
})

test('writing on a peer keeps the final output in its own goal',async t=>{
  const {owner,other,goals,hub,run}=setup(t,{think:async()=>({reply:'Draft.'})})
  const {goal}=goals.handle({op:'create',mode:'write',brief:'Write a thank you card'},owner)
  goals.handle({op:'start',id:goal.id},owner)
  await run(4)
  assert.equal(goal.state,'review')
  assert.equal(goal.steps[2].detail,'Draft.')
  assert.deepEqual(hub.state('mac').notes,[])
  assert.deepEqual(hub.state(other).goals,[])
  hub.unpair(owner)
  assert.deepEqual(hub.data.goals,[])
})

test('model routine suggestions are restricted to supported formats and require review',async t=>{
  const {hub}=setup(t,{think:async()=>({commands:['Note Follow-up','Set a 2 minute timer','Open Safari','unknown','run shortcut test','a\nb']})})
  const proposal=await outline(hub,{brief:'Prepare my workspace'})
  assert.deepEqual(proposal,{commands:['Note Follow-up','Set a 2 minute timer'],skipped:4})
  assert.deepEqual(hub.data.jobs,[])
  assert.deepEqual(hub.data.goals,[])
})

test('extra revisions reuse one saved note, check explicit length and apply feedback',async t=>{
  assert.ok(checkLength('under 2 words','two words'))
  assert.equal(checkLength('at most 2 words','two words'),undefined)
  const responses=['draft','check','far too long','Thanks!','review','Thank you.']
  const calls=[]
  const {hub,goals,run}=setup(t,{think:async input=>{calls.push(input.text);return {reply:responses.shift()}}})
  const {goal}=goals.handle({op:'create',mode:'write',brief:'Write under 3 words.'})
  goals.handle({op:'start',id:goal.id})
  await run(5)
  assert.equal(goal.state,'review')
  assert.match(calls[3],/Required correction/)
  assert.equal(hub.data.notes[0].text,'Thanks!')
  goals.handle({op:'revise',id:goal.id,brief:'Use two words'})
  await run(3)
  assert.match(calls.at(-1),/Use two words/)
  assert.equal(hub.data.notes.length,1)
  assert.equal(hub.data.notes[0].text,'Thank you.')
})

test('missed word limit stops after three revisions and leaves no saved note',async t=>{
  const {hub,goals,run}=setup(t,{think:async()=>({reply:'one two three'})})
  const {goal}=goals.handle({op:'create',mode:'write',brief:'Write at most 2 words.'})
  goals.handle({op:'start',id:goal.id})
  await run(8)
  assert.equal(goal.state,'blocked')
  assert.equal(goal.steps[2].attempts,3)
  assert.deepEqual(hub.data.notes,[])
})


test('spoken device names resolve uniquely and ambiguous requests stay unsent',async t=>{
  const {hub,owner,other}=setup(t,{hostPlatform:'macos'})
  assert.equal((await hub.ask('mac',{text:'Set a timer for 8 minutes on my Windows'})).job,null)
  assert.equal((await hub.ask('mac',{text:'Note meeting on my Mac',target:owner})).job.value,'meeting on my Mac')
  assert.equal((await hub.ask(owner,{text:'On B, note tea'})).job.target,other)
  assert.equal((await hub.ask(other,{text:'Set a 5 min timer on my Mac'})).job.target,'mac')
  assert.equal((await hub.ask('mac',{text:'On my Windows, note tea'})).job,null)
  assert.equal(hub.data.jobs.length,3)
})
