import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hub } from '../hub/core.js'
import { Goals } from '../hub/goals.js'
import { Schedules } from '../hub/schedules.js'

const now=Date.parse('2027-03-06T10:00:00Z')
const firstAt='2027-03-06T12:00:00.000Z'
const later='2027-03-08T12:00:00.000Z'
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'luma-edit-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,{execute:async ()=>assert.fail('No actual device actions')})
  const goals=new Goals(hub)
  const schedules=new Schedules(hub)
  const send=(data,owner='mac')=>schedules.handle(data,owner,now)
  const defaults={name:'Focus',cadence:'daily',firstAt,timeZone:'Asia/Singapore'}
  const create=(brief='Note tea',config={},owner='mac',target=owner)=>{
    const {goal}=goals.handle({op:'create',mode:'routine',brief,target},owner)
    send({op:'create',goalId:goal.id,...defaults,...config},owner)
    return hub.data.schedules[0]
  }
  const edit=(s,patch,owner='mac')=>send({op:'edit',id:s.id,...defaults,firstAt:later,...patch},owner)
  return {hub,goals,schedules,send,create,edit,dir}
}

test('edit preserves the snapshot, history and a paused schedule even after source removal',async t=>{
  const {hub,goals,schedules,send,create,edit,dir}=fixture(t)
  const s=create()
  goals.handle({op:'cancel',id:s.goalId})
  goals.handle({op:'remove',id:s.goalId})
  send({op:'run',id:s.id})
  await goals.tick()
  schedules.tick(now)
  send({op:'pause',id:s.id})
  const before=structuredClone(s)
  edit(s,{name:' Lunch ',cadence:'interval',minutes:20,goalId:'ignored',template:{steps:[]},owner:'other',status:'active'})
  assert.deepEqual(s,{...before,name:'Lunch',firstAt:later,nextAt:later,cadence:'interval',minutes:20})
  assert.deepEqual(new Hub(dir).data.schedules,JSON.parse(JSON.stringify([s])))
  schedules.tick(Date.parse(later))
  assert.equal(s.history.length,1)
  send({op:'resume',id:s.id})
  schedules.tick(Date.parse(later))
  assert.equal(s.history.length,2)
  assert.equal(s.nextAt,'2027-03-08T12:20:00.000Z')
  assert.equal(hub.data.goals[0].scheduleName,'Lunch')
  assert.equal(hub.data.goals[1].scheduleName,'Focus')
})

test('an edit validates before mutation and never grants access to other plans or devices',t=>{
  const {hub,create,edit}=fixture(t)
  const phone=hub.pair({code:hub.createInvite().code,platform:'windows',name:'Phone',capabilities:['note']}).deviceId
  const remote=create('Note tea',{},phone)
  const s=create('Note tea',{},'mac',phone)
  const local=create()
  edit(remote,{name:'Phone plan'},phone)
  assert.equal(remote.name,'Phone plan')
  const before=structuredClone(hub.data.schedules)
  assert.throws(()=>edit(remote,{}),{status:404})
  assert.throws(()=>edit(s,{},phone),{status:404})
  assert.throws(()=>edit(s,{autoRun:'true'}),{status:400})
  for(const patch of [{name:' '},{cadence:'hourly'},{cadence:'interval',minutes:4},{timeZone:'Mars/Olympus'},{firstAt:new Date(now).toISOString()}])
    assert.throws(()=>edit(local,patch),{status:400})
  assert.deepEqual(hub.data.schedules,before)
  edit(s,{autoRun:true,goalId:local.goalId,template:local.template})
  assert.equal(s.template.target,phone)
  assert.notEqual(s.goalId,local.goalId)
})

test('changing automatic approval affects only future runs and remains reversible',t=>{
  const {hub,create,edit,send,schedules}=fixture(t)
  const s=create('Set volume to 20%',{autoRun:false})
  send({op:'run',id:s.id})
  const run=hub.data.goals[0]
  edit(s,{autoRun:true})
  edit(s,{name:'Later'})
  assert.equal(s.autoRun,true)
  assert.equal(run.autoRun,false)
  assert.throws(()=>send({op:'run',id:s.id}),{status:409})
  schedules.tick(Date.parse(later))
  assert.equal(s.history.length,1)
  edit(s,{autoRun:false})
  assert.equal(s.autoRun,false)
})

test('a finished schedule can be explicitly scheduled again and edited at the cap',t=>{
  const {hub,create,edit,send,schedules}=fixture(t)
  const s=create('Note tea',{cadence:'once'})
  send({op:'run',id:s.id})
  assert.equal(s.status,'finished')
  for(let i=1;i<50;i++) create()
  edit(s,{cadence:'once'})
  assert.equal(hub.data.schedules.length,50)
  assert.equal(s.status,'active')
  assert.equal(s.nextAt,later)
  assert.equal(s.history.length,1)
  schedules.tick(Date.parse(firstAt))
  assert.equal(s.history.length,1)
})

test('renaming during a daylight saving transition preserves the original local start time',t=>{
  const {create,schedules}=fixture(t)
  const zone='America/New_York'
  const anchor='2027-03-13T07:30:00.000Z'
  const s=create('Note early',{timeZone:zone,firstAt:anchor})
  schedules.tick(Date.parse(anchor))
  // 02:30 is skipped on March 14, so its one-off adjustment is 03:30.
  assert.equal(s.nextAt,'2027-03-14T07:30:00.000Z')
  schedules.handle({op:'edit',id:s.id,name:'Early',firstAt:s.nextAt,cadence:'daily',timeZone:zone},'mac',Date.parse(anchor)+1000)
  assert.equal(s.firstAt,anchor)
  schedules.tick(Date.parse(s.nextAt))
  assert.equal(s.nextAt,'2027-03-15T06:30:00.000Z')
})
