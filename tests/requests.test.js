import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readTiming } from '../hub/requests.js'
import { Hub } from '../hub/core.js'
import { Goals } from '../hub/goals.js'
import { Schedules } from '../hub/schedules.js'
const now=Date.parse('2026-12-11T08:30:00Z')
const timing=text=>readTiming(text,now,'Asia/Singapore')

function fixture(t,model) {
  const dir=mkdtempSync(join(tmpdir(),'luma-requests-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const commands=[]
  const options={execute:async input=>{commands.push(input);return {ok:true,result:'Confirmed by fixture.'}},
    catalog:{apps:['Test Browser','Test Planner'],browsers:['Test Browser']},think:model}
  function reopen(){
    const hub=new Hub(dir,options),goals=new Goals(hub)
    hub.goalRunner=goals
    return {hub,goals,commands,ask:text=>hub.ask('mac',{text}),reopen}
  }
  return reopen()
}

test('explicit calendar language resolves wall time, workdays, weekly, delays and a range of intervals',()=>{
  assert.equal(timing('Every weekday at 9, open Calendar').firstAt,'2026-12-14T01:00:00.000Z')
  assert.equal(timing('Open Calendar every Monday at 9 am').cadence,'weekly')
  assert.equal(timing('At 9 pm every day launch Calendar').firstAt,'2026-12-11T13:00:00.000Z')
  assert.equal(timing('tomorrow at 12 am open Calendar').firstAt,'2026-12-11T16:00:00.000Z')
  assert.equal(timing('Schedule every 45 minutes note break').minutes,45)
  assert.equal(timing('in 2 hours open Calendar').firstAt,'2026-12-11T10:30:00.000Z')
  assert.ok(timing('open Calendar every 2 minutes').error)
  assert.ok(timing('Today at 9 AM, open Calendar').error)
  assert.equal(timing('Every Tuesday open Calendar').needsTime,true)
  assert.equal(timing('Open Calendar'),undefined)
})

test('a timed natural language navigation plus waits remains unapproved and unscheduled until reviewed',async t=>{
  const {hub,ask,commands}=fixture(t,async()=>({url:'https://example.org/news'}))
  const {goal,timing}=await ask('Every weekday at 9, open Test Browser and go to the news then wait 3 minutes then set volume to 20%')
  assert.equal(timing.cadence,'weekdays')
  assert.equal(goal.state,'planned')
  assert.deepEqual(goal.steps.map(s=>s.action||s.kind),['browse','wait','volume'])
  assert.equal(goal.steps[1].value,'180')
  assert.deepEqual(JSON.parse(goal.steps[0].value),{url:'https://example.org/news',browser:'Test Browser'})
  assert.equal(hub.data.schedules.length,0)
  assert.equal(hub.data.jobs.length,0)
  assert.equal(commands.length,0)
  const schedules=new Schedules(hub)
  schedules.handle({...timing,op:'create',name:'Daily',goalId:goal.id,autoRun:true})
  assert.equal(hub.data.schedules[0].autoRun,true)
})

test('a wait survives a restart, does not race another goal and resumes once after its deadline', async t=>{
  const {ask,goals,reopen,commands}=fixture(t)
  const {goal}=await ask('Open Test Planner then wait 30 seconds then set volume to 14%')
  goals.handle({op:'start',id:goal.id,autoRun:true})
  await goals.tick()
  await goals.tick()
  assert.equal(commands.length,1)
  assert.ok(goal.steps[1].until>Date.now())
  const next=reopen()
  const saved=next.hub.data.goals[0]
  await next.goals.tick()
  assert.equal(saved.index,1)
  saved.steps[1].until=Date.now()-1
  await next.goals.tick()
  await next.goals.tick()
  await next.goals.tick()
  assert.equal(saved.state,'review')
  assert.deepEqual(commands.map(c=>c.action),['launch','volume'])
})

test('a slow model call does not block unrelated active device actions',async t=>{
  const gate=Promise.withResolvers()
  const {goals,hub}=fixture(t,()=>gate.promise)
  function start(mode,brief){
    const {goal}=goals.handle({op:'create',mode,brief})
    goals.handle({op:'start',id:goal.id})
    return goal
  }
  const drafting=start('write','Draft a thank you note')
  const slow=goals.tick()
  const fast=start('routine','Note Ready')
  await goals.tick()
  assert.equal(fast.state,'review')
  assert.equal(drafting.index,0)
  assert.equal(hub.data.notes[0].text,'Ready')
  gate.resolve({reply:'Thank you!'})
  await slow
  assert.equal(drafting.index,1)
})

test('only the requester can reuse a successful receipt and unattended consent excludes clipboard writes and shortcuts',async t=>{
  const {hub,goals,ask}=fixture(t)
  const phone=hub.pair({code:hub.createInvite().code,name:'Test phone',platform:'windows',capabilities:['note']}).deviceId
  const {job}=await ask('Open Test Browser and go to https://example.org')
  const clone=owner=>goals.handle({op:'fromJob',id:job.id},owner)
  assert.throws(()=>clone('mac'),{status:404})
  await hub.resolve('mac',job.id,{status:'running'})
  assert.throws(()=>clone(phone),{status:404})
  const {goal}=clone('mac')
  assert.equal(goal.steps[0].value,job.value)
  assert.equal(goal.state,'planned')
  const remote=goals.handle({op:'create',brief:'Note tea',target:phone}).goal
  goals.handle({op:'start',id:remote.id,autoRun:true})
  assert.equal(remote.autoRun,true)
  for(const [brief,target] of [['Run shortcut Test','mac'],['Copy hello','mac']]){
    const {goal}=goals.handle({op:'create',brief,target})
    assert.throws(()=>goals.handle({op:'start',id:goal.id,autoRun:true}),{status:403})
    assert.equal(goal.state,'planned')
  }
})

test('literal clipboard and note text preserve times and expired clips can be shared again',async t=>{
  const {hub,ask}=fixture(t)
  const {job}=await ask('Note call Jamie every day at 9')
  assert.equal(job.value,'call Jamie every day at 9')
  hub.clipboard('mac',{enabled:true})
  hub.clipboard('mac',{text:'A test clip'})
  hub.data.clips[0].createdAt=new Date(0).toISOString()
  hub.clipboard('mac',{text:'A test clip'})
  assert.equal(hub.state('mac').clips[0].text,'A test clip')
})
