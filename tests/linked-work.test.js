import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {Goals} from '../hub/goals.js'
import {Schedules} from '../hub/schedules.js'
import {CloudTasks} from '../hub/cloud.js'

const hex=()=>randomBytes(16).toString('hex')
const nextAt='2036-01-01T12:00:00.000Z'
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-linked-work-'))
  const hub=new Hub(dir,{hostPlatform:'linux'}),goals=new Goals(hub),schedules=new Schedules(hub)
  const cloud=new CloudTasks(hub,{goals,schedules,metrics:{view:()=>({})},assistance:{status:()=>({})}},
    ()=>assert.fail('Unexpected network call'))
  t.after(()=>{cloud.close();rmSync(dir,{recursive:true,force:true})})
  hub.pool={state:()=>({})}
  hub.workspaceOwner=id=>cloud.pairingOwner(id)
  hub.workspacePool=id=>cloud.workspace.pool(hub.clipOwner(id))
  hub.data.cloud={machineId:hex(),key:randomBytes(32).toString('base64url'),expires:Date.UTC(9999,11,31)}
  const pair=(owner='owner',direct=false)=>{
    const invite=hub.createInvite(owner)
    invite.browser=true
    if(!direct) invite.cloudPin=hex()+hex()
    return hub.pair({code:invite.code,name:'Workspace',platform:'web',capabilities:[]},true).deviceId
  }
  const bind=id=>assert.equal(cloud.workspace.run(hub.clipOwner(id),
    {op:'bind',pool:hex(),access:randomBytes(64).toString('base64url')}).status,200)
  return {hub,goals,schedules,cloud,pair,bind,web:pair()}
}

test('Only the enrolled coordinator and its single verified owner workspace see linked plans',t=>{
  const {hub,web,pair,bind}=fixture(t)
  const direct=pair('owner',true)
  const member=pair(hub.manage({op:'create',name:'Member'}).account.id)
  const read=self=>hub.state(self).linkedWork
  const hidden=()=>{
    for(const self of ['mac',web,direct,member]) assert.equal(read(self),undefined)
  }
  hidden()
  bind(web)
  bind(member)
  for(const self of ['mac',web]) assert.deepEqual(read(self),{goals:[],schedules:[]})
  assert.equal(read(member),undefined)
  assert.equal(read(direct),undefined)
  hub.data.cloud.unverifiedChatLinks=[web]
  hidden()
  delete hub.data.cloud.unverifiedChatLinks
  hub.data.cloud.signedOut=true
  hidden()
  delete hub.data.cloud.signedOut
  const second=pair()
  bind(second)
  hidden()
  assert.equal(read(second),undefined)
})

test('Opposite-owner projections exclude prompt copies, note commands, run history and controls',async t=>{
  const {hub,goals,schedules,cloud,web,bind}=fixture(t)
  bind(web)
  const goal={id:randomUUID(),owner:'mac',mode:'agent',state:'active',steps:[{detail:'Private output'}],
    brief:'Review @Note[Private heading]\n\nLuma references\n@Note[Private heading] →\nPrivate contents'}
  const schedule={id:randomUUID(),owner:'mac',name:'Morning report',status:'active',nextAt,
    template:{brief:'Private prompt'},history:[{result:'Private report'}]}
  const run={...goal,id:randomUUID(),scheduleId:schedule.id}
  const routine={id:randomUUID(),brief:'Note private text',mode:'routine',state:'planned',steps:[{action:'note'}]}
  const remote={...goal,owner:web,id:randomUUID(),brief:'Book review\nPrivate context'}
  const weekly={...schedule,owner:web,id:randomUUID(),name:'Weekly review',status:'paused',nextAt:null}
  hub.data.goals.push(goal,run,routine,remote)
  hub.data.schedules.push(schedule,weekly)
  const before=structuredClone({goals:hub.data.goals,schedules:hub.data.schedules,jobs:hub.data.jobs})
  const desktop=hub.state('mac')
  assert.deepEqual(desktop.goals,[goal,run,routine])
  assert.deepEqual(desktop.schedules,[schedule])
  assert.deepEqual(desktop.linkedWork,{
    goals:[{id:remote.id,title:'Book review',state:'active'}],
    schedules:[{id:weekly.id,title:'Weekly review',status:'paused'}]
  })
  const portal=await cloud.handle(web,{op:'state',data:{snapshotV1:{}}})
  assert.deepEqual(portal.goals,[remote])
  assert.deepEqual(portal.schedules,[weekly])
  assert.deepEqual(portal.linkedWork,{
    goals:[{id:goal.id,title:'Review @Note',state:'active'},{id:routine.id,title:'Note routine',state:'planned'}],
    schedules:[{id:schedule.id,title:schedule.name,status:'active',nextAt}]
  })
  for(const [self,g,s] of [['mac',remote,weekly],[web,goal,schedule]]){
    assert.throws(()=>goals.handle({op:'cancel',id:g.id},self),{status:404})
    for(const op of ['run','remove','pause','edit'])
      assert.throws(()=>schedules.handle({op,id:s.id},self),{status:404})
    hub.state(self)
  }
  assert.deepEqual({goals:hub.data.goals,schedules:hub.data.schedules,jobs:hub.data.jobs},before)
})

test('Signed-out goal and schedule creation and edits remain local until an additive handoff',async t=>{
  const {hub,goals,schedules,cloud,web,bind}=fixture(t)
  bind(web)
  const registration=hub.data.cloud
  registration.localWork={goalIds:[],scheduleIds:[],reviewed:true}
  const plan=()=>goals.handle({op:'create',brief:'Note private task',mode:'routine'}).goal
  const timing={name:'Daily',firstAt:nextAt,cadence:'daily',timeZone:'UTC'}
  const schedule=goal=>{
    schedules.handle({op:'create',goalId:goal.id,...timing})
    return hub.data.schedules[0]
  }
  const earlier=plan(),original=schedule(earlier)
  registration.signedOut=true
  goals.handle({op:'retarget',id:earlier.id,target:'mac',index:0})
  schedules.handle({op:'edit',id:original.id,...timing,name:'Revised'})
  const added=plan(),second=schedule(added)
  assert.deepEqual(new Set(registration.localWork.goalIds),new Set([earlier.id,added.id]))
  assert.deepEqual(new Set(registration.localWork.scheduleIds),new Set([original.id,second.id]))
  delete registration.signedOut
  const decide=action=>cloud.setup({op:'localWork',machineId:registration.machineId,
    revision:cloud.status.localWork.revision,action})
  await decide('keep')
  assert.deepEqual(hub.state(web).linkedWork,{goals:[],schedules:[]})
  const later=plan()
  assert.deepEqual(hub.state(web).linkedWork.goals.map(g=>g.id),[later.id])
  await decide('share')
  const linked=hub.state(web).linkedWork
  assert.deepEqual(linked.goals.map(g=>g.id),[later.id,added.id,earlier.id])
  assert.deepEqual(linked.schedules.map(s=>s.id),[second.id,original.id])
  assert.equal(hub.data.schedules.length,2)
  assert.equal(hub.data.goals.length,3)
  assert.equal(hub.data.jobs.length,0)
})
