import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hub } from '../hub/core.js'
import { Goals } from '../hub/goals.js'
import { Schedules, nextTime } from '../hub/schedules.js'

const minute = 60_000
const day = 1440 * minute
const now = Date.parse('2027-03-01T00:00:00.000Z')
const first = now + 30*minute
const iso = value => new Date(value).toISOString()
const skip = s => ({op:'skip',id:s.id,expectedNextAt:s.nextAt,expectedFollowingAt:nextTime(s,Date.parse(s.nextAt))})
function fixture(t, options={}) {
  const dir = mkdtempSync(join(tmpdir(),'luma-schedules-'))
  t.after(() => rmSync(dir,{force:true,recursive:true}))
  function reopen() {
    const hub = new Hub(dir, options)
    const goals = new Goals(hub)
    const schedules = new Schedules(hub)
    const phone = name => hub.pair({code:hub.createInvite().code,platform:'windows',name,capabilities:['note','timer']}).deviceId
    const plan = (brief='Note tea', owner='mac', target=owner, mode='routine') =>
      goals.handle({op:'create',brief,mode,target},owner).goal
    const create = (goal, config={}, owner='mac') => {
      schedules.handle({op:'create',goalId:goal.id,name:'Morning',firstAt:iso(first),cadence:'daily',
                        timeZone:'Asia/Singapore',minutes:0,...config},owner,now)
      return hub.data.schedules[0]
    }
    const act = (s,op,time=now,owner=s.owner) => schedules.handle({op,id:s.id},owner,time)
    return {hub,goals,schedules,plan,create,act,phone,reopen}
  }
  return reopen()
}

test('daily and weekly runs preserve local time across clock changes', () => {
  const next = (firstAt, cadence, after=firstAt) =>
    nextTime({firstAt,cadence,timeZone:'America/New_York'},Date.parse(after))
  assert.equal(next('2026-03-07T14:00:00.000Z','daily'),'2026-03-08T13:00:00.000Z')
  assert.equal(next('2026-10-31T13:00:00.000Z','daily'),'2026-11-01T14:00:00.000Z')
  assert.equal(next('2026-03-02T14:00:00.000Z','weekly'),'2026-03-09T13:00:00.000Z')
  assert.equal(next('2026-03-06T14:00:00.000Z','weekdays'),'2026-03-09T13:00:00.000Z')
  // A missing 02:30 shifts forward that day, then returns to its original wall time.
  const start = '2026-03-07T07:30:00.000Z'
  const shifted = next(start,'daily')
  assert.equal(shifted,'2026-03-08T07:30:00.000Z')
  assert.equal(next(start,'daily',shifted),'2026-03-09T06:30:00.000Z')
  // The repeated 01:30 must not fire twice in autumn.
  assert.equal(next('2026-10-31T05:30:00.000Z','daily','2026-11-01T05:30:00.000Z'),
               '2026-11-02T06:30:00.000Z')
})

test('creating schedules validates cadence, dates, intervals, names and zones', t => {
  const {hub,goals,plan,create} = fixture(t)
  const goal = plan()
  for (const invalid of [
    {cadence:'sometimes'}, {timeZone:'Mars/Olympus'}, {firstAt:iso(now)}, {firstAt:'tomorrow'},
    {name:' '}, {name:'a'.repeat(61)}, ...[0,4,5.5,10081].map(minutes => ({cadence:'interval',minutes}))
  ]) assert.throws(() => create(goal,invalid), {status:400})
  assert.equal(hub.data.schedules.length,0)
  for (const minutes of [5,10080]) assert.equal(create(goal,{cadence:'interval',minutes}).minutes, minutes)
  goals.handle({op:'start',id:goal.id})
  assert.throws(() => create(goal), {status:409})
})

test('only the creating device controls its schedules and unpairing removes them', t => {
  const {hub,plan,create,act,phone,schedules} = fixture(t)
  const owner = phone('Phone A'), other = phone('Phone B')
  const source = plan('Note tea',owner)
  const s = create(source,{},owner)
  assert.equal(hub.state(owner).schedules.length,1)
  assert.equal(hub.state(owner).canSkipNext,true)
  for (const viewer of ['mac',other]) {
    assert.deepEqual(hub.state(viewer).schedules,[])
    assert.throws(() => create(source,{},viewer), {status:404})
    assert.throws(() => schedules.handle(skip(s),viewer,now), {status:404})
    for (const op of ['run','pause','resume','remove']) assert.throws(() => act(s,op,now,viewer), {status:404})
  }
  hub.unpair(owner)
  assert.deepEqual(hub.data.schedules,[])
})

test('Skip next advances one slot across clock changes without creating a run', t => {
  const {hub,plan,create,schedules} = fixture(t)
  assert.equal(hub.state('mac').canSkipNext,true)
  const goal=plan()
  for (const [cadence,from,to] of [
    ['interval','2027-03-14T06:59Z','2027-03-14T07:04Z'],
    ['daily','2027-03-13T07:30Z','2027-03-14T07:30Z'],
    ['weekdays','2027-03-12T14:00Z','2027-03-15T13:00Z'],
    ['weekly','2027-10-31T05:30Z','2027-11-07T05:30Z']
  ]) {
    const s=create(goal,{firstAt:iso(from),cadence,timeZone:'America/New_York',minutes:5})
    const before=structuredClone(s)
    assert.deepEqual(schedules.handle(skip(s),'mac',now),{ok:true})
    assert.deepEqual(s,{...before,skippedSlot:iso(from),nextAt:iso(to)})
  }
  assert.equal(hub.data.goals.length,1)
  assert.deepEqual(hub.data.jobs,[])
})

test('Skip next is a single sender-scoped decision, even for simultaneous requests and stale retries', async t => {
  const {hub,plan,create,schedules,act} = fixture(t)
  const s=create(plan()),once=create(plan(),{cadence:'once'}),original=skip(s)
  const paused=create(plan())
  act(paused,'pause')
  const before=structuredClone(hub.data)
  const save=t.mock.method(hub,'save')
  for (const request of [
    skip(once),skip(paused),{...original,expectedNextAt:undefined},{...original,expectedFollowingAt:undefined},
    {...original,expectedNextAt:iso(first+minute)},{...original,expectedFollowingAt:iso(first+day+minute)}
  ]) assert.throws(()=>schedules.handle(request,'mac',now),{status:409})
  for(const time of [first,first+1]) assert.throws(()=>schedules.handle(original,'mac',time),{status:409})
  assert.deepEqual(hub.data,before)
  assert.equal(save.mock.callCount(),0)
  // Same next slot, different following slot since the user reviewed it.
  schedules.handle({op:'edit',id:s.id,firstAt:s.nextAt,cadence:'weekly',name:s.name,timeZone:s.timeZone},'mac',now)
  assert.throws(()=>schedules.handle(original,'mac',now),{status:409})
  const confirmed=skip(s)
  const results=await Promise.allSettled([confirmed,confirmed].map(async request=>schedules.handle(request,'mac',now)))
  assert.deepEqual(results.map(r=>r.reason?.status??r.value.ok),[true,409])
  assert.throws(()=>schedules.handle(confirmed,'mac',now),{status:409})
  assert.equal(save.mock.callCount(),2) // One edit and one skip.
  assert.equal(s.nextAt,iso(first+7*day))
})

test('multiple skips persist through pause, restart, manual runs and a later resume', async t => {
  const {plan,create,schedules,act,reopen}=fixture(t)
  const s=create(plan(),{cadence:'interval',minutes:30})
  schedules.handle(skip(s),'mac',now)
  const second=skip(s)
  schedules.handle(second,'mac',now)
  act(s,'pause')
  const restored=reopen(),saved=restored.hub.data.schedules[0]
  assert.equal(saved.skippedSlot,iso(first+30*minute))
  restored.act(saved,'run')
  await restored.goals.tick()
  assert.equal(saved.history[0].manual,true)
  assert.equal(saved.status,'paused')
  restored.act(saved,'resume')
  assert.throws(()=>restored.schedules.handle(second,'mac',now),{status:409})
  assert.equal(saved.nextAt,iso(first+60*minute))
  restored.schedules.tick(first+30*minute)
  assert.equal(saved.history.length,1)
  restored.schedules.tick(first+60*minute)
  assert.equal(saved.history.length,2)
  assert.equal(saved.history[0].scheduledAt,iso(first+60*minute))
  assert.equal(saved.skippedSlot,iso(first+30*minute))
  restored.act(saved,'pause',first+61*minute)
  restored.act(saved,'resume',first+125*minute)
  assert.equal(saved.nextAt,iso(first+150*minute))
})

test('skipping a future slot leaves current work and its pending approval intact', async t => {
  const {hub,goals,plan,phone,create,schedules}=fixture(t)
  const owner=phone('Phone')
  const s=create(plan('Note tea',owner,'mac'),{autoRun:false},owner)
  schedules.tick(first)
  await goals.tick()
  assert.equal(hub.data.jobs[0].status,'pending')
  const expected=structuredClone(hub.data)
  Object.assign(expected.schedules[0],{skippedSlot:iso(first+day),nextAt:iso(first+2*day)})
  schedules.handle({...skip(s),autoRun:true},owner,first+1)
  assert.deepEqual(hub.data,expected)
  schedules.tick(first+day)
  assert.equal(s.history[0].skippedAt,undefined)
})

test('rename retains the skipped slot and DST anchor, while a timing edit can reinstate the slot', t=>{
  const {plan,create,schedules,act}=fixture(t)
  const s=create(plan(),{firstAt:'2027-03-13T07:30:00.000Z',timeZone:'America/New_York'})
  const original=s.firstAt
  schedules.handle(skip(s),'mac',now)
  act(s,'pause')
  const edit={op:'edit',id:s.id,name:'New name',cadence:s.cadence,timeZone:s.timeZone}
  schedules.handle({...edit,firstAt:s.nextAt},'mac',now)
  assert.equal(s.firstAt,original)
  assert.equal(s.skippedSlot,original)
  act(s,'resume')
  assert.equal(s.nextAt,'2027-03-14T07:30:00.000Z')
  assert.equal(skip(s).expectedFollowingAt,'2027-03-15T06:30:00.000Z')
  schedules.handle({...edit,firstAt:original},'mac',now)
  assert.equal(s.nextAt,original)
  assert.equal(s.skippedSlot,undefined)
  schedules.handle(skip(s),'mac',now)
  schedules.handle({...edit,firstAt:s.nextAt,cadence:'weekly'},'mac',now)
  assert.equal(s.skippedSlot,undefined)
})

test('automatic execution is limited to eligible steps on the same account', async t => {
  const calls = []
  const {goals,plan,create,schedules,phone} = fixture(t, {
    execute:async payload => { calls.push(payload); return {ok:true,result:'Done'} },
    think:async () => ({reply:'Draft'})
  })
  const mobile = phone('Phone')
  for (const goal of [
    plan('Copy private text'), plan('Run shortcut Morning'), plan('Invitation','mac','mac','write')
  ]) assert.throws(() => create(goal,{autoRun:true},goal.owner), {status:403})
  const allowed = create(plan('Set volume to 20%'),{autoRun:true})
  schedules.tick(first-1)
  assert.equal(allowed.lastGoalId,'')
  schedules.tick(first)
  assert.deepEqual(calls,[])
  await goals.tick()
  assert.deepEqual(calls,[{action:'volume',value:'20'}])
  for (const goal of [plan('Note tea',mobile), plan('Note tea',mobile,'mac'), plan('Timer 1 min','mac',mobile)])
    assert.equal(create(goal,{},goal.owner).autoRun,true)
})

test('a delayed interval coalesces missed runs and survives restart or a backward clock', async t => {
  const {schedules,plan,create,reopen} = fixture(t)
  const s = create(plan(),{cadence:'interval',minutes:30})
  const wake = first + 2*day + 11*minute
  schedules.tick(wake)
  assert.equal(s.nextAt,iso(first + 2*day + 30*minute))
  assert.equal(s.history.length,1)
  const restarted = reopen()
  const restored = restarted.hub.data.schedules[0]
  assert.equal(restored.lastGoalId,s.lastGoalId)
  await restarted.goals.tick()
  restarted.schedules.tick(wake)
  restarted.schedules.tick(first-1)
  assert.equal(restored.history.length,1)
  assert.equal(restarted.hub.data.notes.length,1)
  restarted.schedules.tick(Date.parse(restored.nextAt))
  await restarted.goals.tick()
  assert.equal(restored.history.length,2)
  assert.equal(restarted.hub.data.notes.length,2)
})

test('paused schedules skip dates, preserve a current run, and manual runs do not shift cadence', async t => {
  const {hub,plan,schedules,create,goals,act} = fixture(t)
  const s = create(plan())
  act(s,'pause')
  schedules.tick(first+day)
  assert.equal(s.history.length,0)
  act(s,'run',first+day)
  await goals.tick()
  assert.equal(s.status,'paused')
  act(s,'resume',first+day+minute)
  assert.equal(s.nextAt,iso(first+2*day))
  act(s,'run',first+day+2*minute)
  assert.equal(s.nextAt,iso(first+2*day))
  act(s,'pause',first+day+3*minute)
  await goals.tick()
  assert.equal(hub.data.notes.length,2)
  act(s,'remove',first+day+4*minute)
  assert.equal(hub.data.schedules.length,0)
  assert.equal(hub.data.goals.filter(g => g.scheduleId === s.id).length,2)
})

test('a one-time schedule finishes once, including when run manually before its date', async t => {
  const {plan,create,act,schedules,goals} = fixture(t)
  const s = create(plan(),{cadence:'once'})
  act(s,'run')
  assert.equal(s.status,'finished')
  assert.equal(s.nextAt,'')
  await goals.tick()
  schedules.tick(first)
  assert.equal(s.history.length,1)
  act(s,'run',first+minute)
  assert.equal(s.history.length,2)
  const late = create(plan(),{cadence:'once'})
  act(late,'pause')
  assert.throws(() => act(late,'resume',first+day), {status:409})
  act(late,'run',first+day)
  assert.equal(late.status,'finished')
})

test('active and blocked runs prevent overlap, and retry only repeats a declined step', async t => {
  const {hub,goals,schedules,plan,create,act,phone} = fixture(t)
  const owner = phone('Office')
  const s = create(plan('Note first\nTimer 10s',owner,'mac'),{autoRun:false},owner)
  schedules.tick(first)
  await goals.tick()
  const run = hub.data.goals.find(g => g.id === s.lastGoalId)
  const note = run.steps[0].jobId
  assert.equal(hub.data.jobs[0].status,'pending')
  assert.deepEqual(hub.data.notes,[])
  assert.throws(() => act(s,'run',first+minute), {status:409})
  await hub.resolve('mac',note,{status:'running'})
  await goals.tick()
  await goals.tick()
  const timer = run.steps[1].jobId
  await hub.resolve('mac',timer,{status:'declined'})
  await goals.tick()
  assert.equal(run.state,'blocked')
  schedules.tick(first+2*day)
  assert.equal(s.history.length,1)
  assert.equal(s.nextAt,iso(first+3*day))
  assert.throws(() => act(s,'run',first+2*day), {status:409})
  goals.handle({op:'retry',id:run.id},owner)
  await goals.tick()
  const retry = run.steps[1].jobId
  assert.notEqual(retry,timer)
  await hub.resolve('mac',retry,{status:'running'})
  await goals.tick()
  schedules.tick(first+2*day+minute)
  assert.equal(run.state,'review')
  assert.equal(hub.data.notes.length,1)
  assert.equal(hub.data.timers.length,1)
  assert.equal(s.history[0].result,'Ready for review')
})

test('a copied template survives deleting its source and bounds its own retained history', async t => {
  const {hub,goals,plan,create,act,schedules} = fixture(t)
  const source = plan()
  const s = create(source)
  goals.handle({op:'cancel',id:source.id})
  goals.handle({op:'remove',id:source.id})
  for (let i=0; i<14; i++) {
    act(s,'run',now+i*minute)
    await goals.tick()
    schedules.tick(now+i*minute)
  }
  assert.equal(hub.data.notes.length,14)
  assert.equal(s.history.length,12)
  assert.equal(hub.data.goals.filter(g => g.scheduleId === s.id).length,12)
  assert.ok(hub.data.goals.every(g => g.state === 'review'))
})

test('receipts update on transitions, even if an older run is accepted then removed before a tick',async t=>{
  const {goals,plan,create,act,schedules,reopen,hub}=fixture(t)
  const s=create(plan())
  schedules.tick(first+6*minute)
  assert.equal(s.history[0].scheduledAt,iso(first))
  assert.equal(s.history[0].at,iso(first+6*minute))
  await goals.tick()
  const previous=s.lastGoalId
  act(s,'run',first+7*minute)
  assert.equal(s.history[0].manual,true)
  goals.handle({op:'accept',id:previous})
  goals.handle({op:'remove',id:previous})
  assert.equal(s.history[1].result,'Complete')
  assert.equal(s.lastResult,'Running · 0 of 1')
  goals.handle({op:'cancel',id:s.lastGoalId})
  assert.equal(s.lastResult,'Stopped')
  assert.equal(hub.data.notes.length,1)
  assert.deepEqual(reopen().hub.data.schedules[0].history,s.history)
})

test('editing a busy schedule to run once consumes its missed slot exactly once',async t=>{
  const {hub,plan,create,act,schedules,goals,reopen}=fixture(t)
  const s=create(plan())
  act(s,'run')
  schedules.handle({op:'edit',id:s.id,firstAt:iso(first),cadence:'once',timeZone:'UTC',name:'Single'},s.owner,now)
  schedules.tick(first)
  assert.equal(s.history[0].skippedAt,iso(first))
  assert.equal(s.status,'finished')
  assert.equal(s.nextAt,'')
  assert.equal(reopen().hub.data.schedules[0].history[0].skippedAt,iso(first))
  await goals.tick()
  schedules.tick(first+minute)
  assert.equal(hub.data.notes.length,1)
  assert.equal(s.history.length,1)
})

test('an earlier scheduled draft being revised prevents overlap with another run',async t=>{
  const {goals,plan,create,schedules,act}=fixture(t,{think:async()=>({reply:'Draft'})})
  const s=create(plan('Write a greeting','mac','mac','write'))
  act(s,'run')
  const older=s.lastGoalId
  for(let i=0;i<4;i++) await goals.tick()
  act(s,'run')
  const revise=()=>goals.handle({op:'revise',id:older,brief:'Make it shorter'})
  assert.throws(revise,{status:409})
  for(let i=0;i<4;i++) await goals.tick()
  revise()
  assert.throws(()=>act(s,'run'),{status:409})
  schedules.tick(first)
  assert.equal(s.nextAt,iso(first+day))
  assert.equal(s.history[1].skippedAt,iso(first))
  assert.equal(s.history[0].skippedAt,undefined)
  assert.equal(s.lastResult,'Ready for review')
  for(let i=0;i<3;i++) await goals.tick()
  act(s,'run',first+minute)
  assert.equal(s.history.length,3)
})
