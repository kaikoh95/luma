const catalog={apps:['Safari','Google Chrome','Visual Studio Code','System Settings','Calendar'],browsers:['Safari','Google Chrome']}
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hub } from '../hub/core.js'
import { Goals } from '../hub/goals.js'

// A manual tick makes the approval boundary observable without polling or sleeping.
// Reopening constructs new instances from the same on-disk store.
function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-goals-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  function reopen() {
    const hub = new Hub(dir, {catalog,...options})
    const goals = new Goals(hub)
    const create = (brief, config={}) => goals.handle({op:'create',brief,...config}).goal
    const act = (goal, op) => goals.handle({op,id:goal.id}).goal
    const start = (brief, config) => act(create(brief, config), 'start')
    const tick = () => goals.tick()
    const pair = () => hub.pair({
      code:hub.createInvite().code, platform:'ios', name:'Test iPhone', capabilities:['note','timer']
    }).deviceId
    return {hub, create, start, act, tick, pair, reopen}
  }
  return reopen()
}

test('a routine is validated in full before a plan is saved', t => {
  const {hub,create} = fixture(t)
  for (const brief of [' ', 'a'.repeat(1501), 'Note tea\nUnrecognized step', 'Note tea then Open Safari',
                      Array(9).fill('Timer 3s').join('\n')]) {
    assert.throws(() => create(brief), {status:400})
  }
  assert.throws(() => create('Write an invitation', {mode:'write'}), {status:400})
  assert.throws(() => create('Note tea', {target:'missing'}), {status:404})
  assert.deepEqual(hub.state('mac').goals, [])
  assert.deepEqual(hub.data.jobs, [])
})

test('a plan requires approval, runs in order, and waits for a person to mark it complete', async t => {
  const {hub,create,act,tick} = fixture(t)
  const goal = create('Note morning, then Timer 5 minutes\nNote afternoon')
  assert.equal(goal.state, 'planned')
  assert.deepEqual(goal.steps.map(s => [s.kind,s.value]), [['action','morning'],['action','300'],['action','afternoon']])
  await tick()
  assert.deepEqual(hub.data.jobs, [])
  assert.throws(() => act(goal,'accept'), {status:409})
  act(goal,'start')
  assert.throws(() => act(goal,'start'), {status:409})
  await tick()
  assert.equal(goal.index, 1)
  assert.deepEqual(hub.data.notes.map(n => n.text), ['morning'])
  assert.deepEqual(hub.data.timers, [])
  await tick()
  assert.equal(hub.data.timers[0].seconds, 300)
  assert.equal(goal.steps[2].state, 'queued')
  await tick()
  assert.deepEqual(hub.data.notes.map(n => n.text), ['afternoon','morning'])
  assert.equal(goal.state, 'review')
  assert.ok(goal.steps.every(s => s.state === 'done' && s.detail))
  assert.throws(() => act(goal,'remove'), {status:409})
  await tick()
  assert.equal(hub.data.jobs.length, 3)
  assert.equal(act(goal,'accept').state, 'complete')
  assert.throws(() => act(goal,'cancel'), {status:409})
  act(goal,'remove')
  assert.deepEqual(hub.data.goals, [])
  assert.equal(hub.data.notes.length, 2)
})

test('Mac actions need a separate confirmation, and a retry only repeats the failed step', async t => {
  const calls = []
  const {hub,start,act,tick} = fixture(t, {execute:async payload => {
    calls.push(payload)
    return calls.length === 1 ? {ok:false,result:'Unavailable'} : {ok:true,result:'Opened'}
  }})
  const goal = start('Note setup\nOpen Safari\nTimer 10 seconds')
  await tick()
  await tick()
  const launch = goal.steps[1]
  const original = launch.jobId
  assert.equal(hub.data.jobs[0].status, 'pending')
  await tick()
  assert.deepEqual(calls, [])
  await hub.resolve('mac',original,{status:'running'})
  await tick()
  assert.equal(goal.state, 'blocked')
  assert.equal(launch.detail, 'Unavailable')
  assert.equal(goal.index, 1)
  await tick()
  assert.equal(hub.data.jobs.length, 2)
  assert.deepEqual(hub.data.timers, [])
  act(goal,'retry')
  await tick()
  assert.notEqual(launch.jobId, original)
  assert.equal(calls.length, 1)
  await hub.resolve('mac',launch.jobId,{status:'running'})
  await tick()
  assert.equal(launch.detail, 'Opened')
  await tick()
  assert.equal(goal.state, 'review')
  assert.equal(calls.length, 2)
  assert.equal(hub.data.notes.length, 1)
  assert.equal(hub.data.timers.length, 1)
})

test('only the destination can approve a remote step, and waiting does not stall another goal', async t => {
  const {hub,start,pair,tick} = fixture(t)
  const target = pair()
  const local = start('Note independent')
  const remote = start('Note phone\nTimer 20 seconds',{target})
  await tick()
  const id = remote.steps[0].jobId
  assert.equal(hub.state(target).jobs[0].id, id)
  assert.deepEqual(hub.state(target).goals, [])
  await assert.rejects(hub.resolve('mac',id,{status:'running'}), {status:403})
  await tick()
  assert.equal(local.state, 'review')
  await hub.resolve(target,id,{status:'running'})
  await tick()
  assert.equal(remote.index, 0)
  assert.equal(hub.state(target).jobs.length, 1)
  await hub.resolve(target,id,{status:'done',result:'Saved on iPhone'})
  await tick()
  assert.equal(remote.steps[0].detail, 'Saved on iPhone')
  assert.equal(remote.steps[1].state, 'queued')
  await tick()
  await hub.resolve(target,remote.steps[1].jobId,{status:'declined'})
  await tick()
  assert.equal(remote.state, 'blocked')
  assert.equal(remote.index, 1)
  assert.equal(hub.data.timers.length, 0)
})

test('cancelling a goal withdraws pending work and never runs later steps', async t => {
  const {hub,start,pair,act,tick} = fixture(t)
  const target = pair()
  const goal = start('Note first then Timer 10s',{target})
  await tick()
  const id = goal.steps[0].jobId
  act(goal,'cancel')
  await tick()
  assert.equal(goal.state, 'cancelled')
  assert.equal(hub.state(target).jobs[0].status, 'cancelled')
  await assert.rejects(hub.resolve(target,id,{status:'running'}), {status:409})
  assert.throws(() => act(goal,'retry'), {status:409})
  assert.equal(hub.data.jobs.length, 1)
})

test('a missing device blocks the goal instead of redirecting its steps to the Mac', async t => {
  const {hub,start,pair,tick} = fixture(t)
  const target = pair()
  const goal = start('Note for phone', {target})
  hub.unpair(target)
  await tick()
  assert.equal(goal.state, 'blocked')
  assert.equal(goal.steps[0].state, 'blocked')
  assert.deepEqual(hub.data.notes, [])
  assert.deepEqual(hub.data.jobs, [])
})

test('restarts preserve pending, claimed and completed steps without replaying work', async t => {
  const initial = fixture(t)
  const target = initial.pair()
  const goal = initial.start('Note distant',{target})
  await initial.tick()
  const id = goal.steps[0].jobId
  const pending = initial.reopen()
  await pending.tick()
  assert.equal(pending.hub.data.jobs.length, 1)
  await pending.hub.resolve(target,id,{status:'running'})
  const running = pending.reopen()
  await running.tick()
  assert.equal(running.hub.data.goals[0].index, 0)
  await running.hub.resolve(target,id,{status:'done',result:'On device'})
  const received = running.reopen()
  await received.tick()
  const loaded = received.hub.data.goals[0]
  assert.equal(loaded.id, goal.id)
  assert.equal(loaded.state, 'review')
  assert.equal(loaded.steps[0].detail, 'On device')
  received.act(loaded,'accept')
  const complete = received.reopen()
  await complete.tick()
  assert.equal(complete.hub.data.goals[0].state, 'complete')
  assert.deepEqual(complete.hub.data.jobs.map(j => j.id), [id])
})

test('if a receipt went missing, restart blocks instead of replaying an action', async t => {
  const {hub,pair,start,tick,reopen} = fixture(t)
  const target = pair()
  const goal = start('Timer 20s',{target})
  await tick()
  const id = goal.steps[0].jobId
  await hub.resolve(target,id,{status:'running'})
  await hub.resolve(target,id,{status:'done',result:'Timer started'})
  hub.edit({kind:'history'})
  const restored = reopen()
  await restored.tick()
  assert.equal(restored.hub.data.goals[0].state, 'blocked')
  assert.deepEqual(restored.hub.data.jobs, [])
})

test('write mode uses the brief, draft and critique in order and saves only the revision', async t => {
  const calls = []
  const replies = ['First version', 'Mention the start time', 'Picnic starts at 11.']
  const {hub,create,act,tick,reopen} = fixture(t, {think:async (input,args) => {
    calls.push({input,args})
    return {reply:replies[calls.length - 1]}
  }})
  const goal = create('Write a picnic invite for 11 am.',{mode:'write'})
  await tick()
  assert.deepEqual(calls, [])
  act(goal,'start')
  await tick()
  await tick()
  await tick()
  assert.deepEqual(goal.steps.map(step => step.kind), ['draft','check','revise','save'])
  assert.equal(calls.length, 3)
  assert.ok(calls.every(c => c.input.text.includes(goal.brief)))
  assert.ok(calls.every(c => c.args[0] === '--write' && !c.input.capabilities.length))
  assert.match(calls[1].input.text, /First version/)
  assert.match(calls[2].input.text, /First version/)
  assert.match(calls[2].input.text, /Mention the start time/)
  assert.deepEqual(hub.data.notes, [])
  const restored = reopen()
  await restored.tick()
  const result = restored.hub.data.goals[0]
  assert.equal(result.state,'review')
  assert.deepEqual(restored.hub.data.notes.map(n => n.text), [replies[2]])
  assert.equal(restored.hub.data.notes[0].id, goal.id)
  assert.equal(calls.length, 3)
})

test('blank model replies, unavailable intelligence and exceptions block until explicit retry', async t => {
  const replies = ['Draft','  ',new Error('Model unavailable'),'Critique','Final']
  const {hub,start,act,tick} = fixture(t,{think:async () => {
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return {reply}
  }})
  const goal = start('Draft a message',{mode:'write'})
  await tick()
  await tick()
  assert.equal(goal.state,'blocked')
  assert.equal(goal.index,1)
  assert.equal(hub.thinking, false)
  act(goal,'retry')
  await tick()
  assert.equal(goal.state,'blocked')
  assert.equal(hub.thinking, false)
  hub.edit({kind:'profile',intelligence:false})
  act(goal,'retry')
  await tick()
  assert.equal(goal.state,'blocked')
  assert.deepEqual(hub.data.notes, [])
  hub.edit({kind:'profile',intelligence:true})
  act(goal,'retry')
  await tick()
  await tick()
  await tick()
  assert.equal(goal.state,'review')
  assert.equal(goal.steps[0].detail,'Draft')
  assert.equal(hub.data.notes[0].text, 'Final')
})

test('an interrupted step with no receipt stays blocked after another restart', async t => {
  const {hub,start,reopen} = fixture(t)
  const goal = start('Note interrupted')
  goal.steps[0].state = 'running'
  hub.save()
  const stopped = reopen()
  assert.equal(stopped.hub.data.goals[0].state, 'blocked')
  const recovered = stopped.reopen()
  const saved = recovered.hub.data.goals[0]
  await recovered.tick()
  assert.equal(saved.state, 'blocked')
  assert.equal(recovered.hub.data.jobs.length,0)
  recovered.act(saved, 'retry')
  await recovered.tick()
  assert.equal(saved.state,'review')
  assert.deepEqual(recovered.hub.data.notes.map(n => n.text), ['interrupted'])
})

test('concurrent ticks cannot duplicate a model call and a late reply cannot advance a stopped goal', async t => {
  const deferred = Promise.withResolvers()
  let calls = 0
  const {hub,start,act,tick} = fixture(t,{think:() => {
    calls++
    return deferred.promise
  }})
  const goal = start('Draft a letter',{mode:'write'})
  const waiting = tick()
  await tick()
  assert.equal(calls,1)
  assert.equal(hub.thinking,true)
  act(goal,'cancel')
  deferred.resolve({reply:'Late reply'})
  await waiting
  assert.equal(goal.state, 'cancelled')
  assert.equal(hub.thinking,false)
  assert.equal(goal.index,0)
  assert.deepEqual(hub.data.notes, [])
})
