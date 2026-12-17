import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {CloudTasks} from '../hub/cloud.js'
import {ChatSessions} from '../hub/sessions.js'
import {Metrics} from '../hub/metrics.js'
import {handleOrganizer} from '../hub/organizer.js'
import {visibleNotes,markLocalGoal,markLocalSchedule,markLocalChat} from '../hub/local-work.js'
import {changeWorkflow,workflowsFor} from '../hub/agent-goals.js'

const hex=()=>randomBytes(16).toString('hex')
const key=()=>randomBytes(32).toString('base64url')
const expires=Date.UTC(9999,11,31)
const turn=(extra={})=>({self:'mac',account:'owner',chatId:randomUUID(),turnId:randomUUID(),
  target:'mac',text:'Owner prompt',reply:'Useful answer',state:'complete',updatedAt:new Date().toISOString(),...extra})

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-local-work-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const machineId=hex()
  const start=()=>{
    const hub=new Hub(dir,{hostPlatform:'linux',think:async()=>({action:'chat',reply:'Done'})})
    const sessions=hub.sessions=new ChatSessions(hub,new Metrics(hub))
    const cloud=new CloudTasks(hub,{},async({op})=>{
      if(op==='startDevice'||op==='verifyDevice'||op==='disable') return {ok:true}
      if(op==='register') return {key:key(),expires}
      assert.equal(op,'finishDevice')
      return {id:machineId,...(!hub.data.cloud?{key:key(),expires}:{})}
    })
    t.after(()=>{cloud.close();sessions.close()})
    hub.workspaceOwner=id=>cloud.pairingOwner(id)
    hub.workspacePool=id=>cloud.workspace.pool(hub.clipOwner(id))
    const bind=id=>assert.equal(cloud.workspace.run(hub.clipOwner(id),{op:'bind',pool:hex(),
      access:randomBytes(64).toString('base64url')}).status,200)
    const pair=(direct=false)=>{
      const invite=hub.createInvite()
      invite.browser=true
      if(!direct) invite.cloudPin=hex()+hex()
      const {deviceId}=hub.pair({platform:'web',capabilities:[],name:'Owner',code:invite.code},true)
      if(!direct) bind(deviceId)
      return deviceId
    }
    const login=async()=>{
      await cloud.setup({op:'signIn'})
      assert.equal(cloud.status.signedIn,true)
      assert.equal(cloud.status.signInPending,false)
    }
    const logout=()=>cloud.setup({op:'signOut',machineId})
    const decision=(action='share')=>({op:'localWork',machineId,action,revision:cloud.status.localWork?.revision})
    const page=self=>sessions.handle(self,{op:'history',revision:hub.state(self).linkedChatRevision,offset:0})
    const note=(text,self='mac')=>handleOrganizer(hub,self,{op:'create',kind:'notes',text}).notes[0]
    return {hub,cloud,sessions,pair,bind,login,logout,decision,note,page,start,machineId}
  }
  return start()
}

test('first login holds only local interactive chats and earlier notes until the owner chooses',async t=>{
  const {hub,cloud,sessions,login,decision,pair,note,page,start}=fixture(t)
  const chat=turn(),item=note('Private before sign-in')
  sessions.rows.push(chat,turn({chatId:chat.chatId}),turn({scheduleId:randomUUID()}),turn({goalId:randomUUID()}),
    turn({agentGoalId:randomUUID()}),turn({parentTurnId:randomUUID()}),turn({historyCleared:true}),
    turn({self:randomUUID()}),turn({account:'another'}))
  assert.equal(cloud.status.localWork,undefined)
  await login()
  const web=pair(),local=pair(true)
  const {revision,...counts}=cloud.status.localWork
  assert.match(revision,/^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(counts,{chats:1,notes:1,workflows:0,goals:0,schedules:0,reviewed:false})
  assert.deepEqual(hub.data.cloud.localWork,{chatIds:[chat.chatId],noteIds:[item.id],workflowIds:[],goalIds:[],scheduleIds:[],reviewed:false})
  assert.equal(hub.state(web).cloud,undefined)
  assert.equal(visibleNotes(hub,web).length,0)
  assert.equal(visibleNotes(hub,'mac').length,1)
  assert.equal(visibleNotes(hub,local).length,1)
  const later=turn()
  sessions.rows.push(turn({self:web,chatId:chat.chatId}),later)
  assert.deepEqual(page('mac').rows,[],'no order anchors from a held mixed conversation')
  assert.deepEqual(page(web).rows.map(r=>r.turnId),[later.turnId])
  const original=decision()
  assert.throws(()=>cloud.handle(web,{op:'localWork',data:original}),{status:403})
  await cloud.setup(decision('keep'))
  assert.equal(cloud.status.localWork.reviewed,true)
  await assert.rejects(cloud.setup(original),{status:409})
  const restored=start()
  assert.equal(restored.cloud.status.localWork.reviewed,true)
  assert.deepEqual(restored.page(web).rows.map(r=>r.turnId),[later.turnId])
  const before=restored.page(web)
  await restored.cloud.setup(restored.decision())
  assert.equal(restored.cloud.status.localWork,undefined)
  assert.notEqual(restored.page(web).revision,before.revision)
  assert.equal(restored.page(web).rows.length,3)
  assert.equal(restored.page('mac').rows.length,1)
  assert.equal(visibleNotes(restored.hub,web)[0].id,item.id)
  assert.equal(restored.sessions.rows.length,sessions.rows.length)
  assert.equal(restored.hub.data.notes.length,1)
})

test('a setup ticket holds earlier work before any browser joins and keeps future work available',async t=>{
  const {hub,cloud,sessions,pair,login,note,page,decision}=fixture(t)
  const before=note('Before ticket'),previous=turn()
  sessions.rows.push(previous)
  await cloud.setup({ticket:key()})
  const web=pair()
  const after=note('After ticket'),recent=turn()
  sessions.rows.push(recent)
  assert.equal(cloud.status.localWork,undefined)
  assert.deepEqual(visibleNotes(hub,web).map(n=>n.id),[after.id])
  await login()
  assert.deepEqual(page(web).rows.map(r=>r.turnId),[recent.turnId])
  assert.deepEqual(hub.data.cloud.localWork.noteIds,[before.id])
  await cloud.setup(decision())
  assert.equal(page(web).rows.length,2)
  assert.equal(visibleNotes(hub,web).length,2)
  await login()
  assert.equal(cloud.status.localWork,undefined)
})

test('local sign-out holds new interactive work immediately, preserves shared rows and restores choices across login',async t=>{
  const {hub,cloud,sessions,pair,login,logout,note,page,decision,start}=fixture(t)
  const kept=note('Keep me here')
  await login()
  const web=pair()
  await cloud.setup(decision('keep'))
  const shared=note('Visible to my account'),sharedChat=turn()
  sessions.rows.push(sharedChat)
  await logout()
  assert.equal(cloud.status.localWork,undefined)
  const offline=note('Written after sign-out')
  const newChat=randomUUID()
  await sessions.ask('mac',{chatId:newChat,turnId:randomUUID(),text:'Describe a tulip',target:'mac'})
  assert.deepEqual(visibleNotes(hub,web).map(n=>n.id),[shared.id])
  assert.deepEqual(hub.data.cloud.localWork.chatIds,[newChat])
  const f=start()
  await f.login()
  assert.deepEqual(f.hub.data.cloud.localWork,{chatIds:[newChat],noteIds:[offline.id,kept.id],workflowIds:[],goalIds:[],scheduleIds:[],reviewed:false})
  assert.deepEqual(f.page(web).rows.map(r=>r.turnId),[sharedChat.turnId])
  await f.cloud.setup(f.decision('keep'))
  await f.logout()
  await f.login()
  assert.equal(f.cloud.status.localWork.reviewed,true)
  await f.cloud.setup(f.decision())
  assert.equal(f.page(web).rows.length,2)
  assert.equal(visibleNotes(f.hub,web).length,3)
})

test('an upgrade preserves existing signed-in workspace access but holds work without a verified pairing',t=>{
  for(const linked of [true,false]){
    const {hub,pair,note,sessions,machineId,start}=fixture(t)
    hub.data.cloud={key:key(),machineId,expires}
    const web=linked?pair():null
    note('Upgrade fixture')
    hub.data.workflows=[{id:randomUUID(),name:'Upgrade',prompt:'Details',version:randomUUID()}]
    hub.data.goals=[{id:randomUUID(),owner:'mac',brief:'Goal'}]
    hub.data.schedules=[{id:randomUUID(),owner:'mac',name:'Daily',template:{brief:'Prompt'}}]
    sessions.rows.push(turn())
    hub.save()
    const f=start()
    const owner=web||f.pair()
    assert.equal(f.page(owner).rows.length,Number(linked))
    assert.equal(visibleNotes(f.hub,owner).length,Number(linked))
    for(const name of ['chats','notes','workflows','goals','schedules'])
      assert.equal(f.cloud.status.localWork?.[name],linked?undefined:1)
    f.note('New after upgrade')
    const restored=start()
    assert.equal(visibleNotes(restored.hub,owner).length,linked?2:1)
  }
})

test('local choices reject mismatches, stale counts, rebinding, re-login, write errors and replacements',async t=>{
  const {hub,cloud,pair,bind,note,login,logout,decision}=fixture(t)
  note('Held A')
  note('Held B')
  await login()
  const web=pair()
  const original=decision()
  for(const invalid of [{action:'delete'},{ticket:key()},{disable:true},{op:'localWork',revision:1},{self:'mac'}])
    await assert.rejects(cloud.setup({...original,...invalid}),{status:400})
  await assert.rejects(cloud.setup({...original,machineId:hex()}),{status:409})
  bind(web)
  await assert.rejects(cloud.setup(original),{status:409})
  const beforeLogout=decision()
  await logout()
  await assert.rejects(cloud.setup(beforeLogout),{status:409})
  await login()
  await assert.rejects(cloud.setup(beforeLogout),{status:409})
  const beforeEdit=decision()
  hub.data.notes[0].text='Changed'
  await assert.rejects(cloud.setup(beforeEdit),{status:409})
  const beforeDelete=decision()
  hub.data.notes.pop()
  await assert.rejects(cloud.setup(beforeDelete),{status:409})
  assert.equal(cloud.status.localWork.notes,1)
  const save=hub.save
  hub.save=()=>{throw Error('Fixture storage unavailable')}
  await assert.rejects(cloud.setup(decision()),/storage unavailable/)
  hub.save=save
  assert.equal(visibleNotes(hub,web).length,0)
  const beforeReplacement=decision()
  await cloud.setup({disable:true})
  await login()
  const replacement=pair()
  await assert.rejects(cloud.setup(beforeReplacement),{status:409})
  assert.equal(visibleNotes(hub,replacement).length,0)
  await cloud.setup(decision())
  assert.equal(visibleNotes(hub,replacement).length,1)
})

test('enrollment takes its snapshot at commit and pending re-authentication blocks earlier decisions',async t=>{
  const {hub,cloud,note,decision,machineId}=fixture(t)
  const start=async()=>{
    const auth=Promise.withResolvers()
    cloud.send=async({op})=>op==='finishDevice'?auth.promise:{ok:true}
    await cloud.setup({op:'signIn'})
    assert.equal(cloud.status.signInPending,true)
    return async()=>{
      auth.resolve({id:machineId,...(!hub.data.cloud?{key:key(),expires}:{})})
      await new Promise(resolve=>setImmediate(resolve))
      assert.equal(cloud.status.signInPending,false)
    }
  }
  const finish=await start()
  note('Draft saved during enrollment')
  await finish()
  assert.equal(cloud.status.localWork.notes,1)
  const stale=decision(),confirm=await start()
  await assert.rejects(cloud.setup(stale),{status:409})
  await confirm()
  await assert.rejects(cloud.setup(stale),{status:409})
  await cloud.setup(decision())
  assert.equal(cloud.status.localWork,undefined)
})

test('workflows and inline diagrams stay private across portal edits, restart and login until explicitly shared',async t=>{
  const {hub,cloud,pair,login,logout,decision,start}=fixture(t)
  hub.agent={canConfigure:()=>true,state:()=>({})}
  const diagram=['```luma-diagram','canvas 960 600','A box 60 40 180 80 "Start"','B oval 450 100 160 100 "End"',
    'C arrow A -> B "Next"','```'].join('\n')
  const save=(self,fields)=>changeWorkflow(hub,self,{op:'saveWorkflow',...fields}).workflows
  const remove=(self,w)=>changeWorkflow(hub,self,{op:'removeWorkflow',...w}).workflows
  const [held]=save('mac',{name:'Private workflow',prompt:'Walk the path.\n\n'+diagram})
  await login()
  const web=pair(),direct=pair(true)
  assert.deepEqual(workflowsFor(hub,web),[])
  assert.deepEqual(workflowsFor(hub,direct),[held])
  assert.equal(cloud.status.localWork.workflows,1)
  assert.equal(hub.state(web).localWorkflowCount,1)
  assert.equal(hub.state(direct).localWorkflowCount,undefined)
  assert.doesNotMatch(JSON.stringify(cloud.status.localWork),/Private workflow|luma-diagram/)
  assert.throws(()=>save(web,{...held,name:'Renamed'}),{status:409})
  assert.throws(()=>remove(web,held),{status:409})
  const [shared]=save(web,{name:'Visible',prompt:'Shared steps'})
  const [edited]=save(web,{...shared,prompt:'Edited steps'})
  assert.deepEqual(workflowsFor(hub,'mac'),[edited,held])
  assert.deepEqual(remove(web,edited),[])
  assert.deepEqual(workflowsFor(hub,'mac'),[held])
  const old=decision()
  const [local]=save('mac',{...held,name:'New title'})
  await assert.rejects(cloud.setup(old),{status:409})
  await cloud.setup(decision('keep'))
  const [later]=save('mac',{name:'Second',prompt:'Public copy'})
  assert.deepEqual(workflowsFor(hub,web),[later])
  await logout()
  const [offline]=save('mac',{...later,prompt:'Private edit'})
  assert.deepEqual(workflowsFor(hub,web),[])
  const [remote]=save(web,{name:'Web workflow',prompt:'Keep sharing'})
  assert.deepEqual(workflowsFor(hub,web),[remote])
  const f=start()
  f.hub.agent={canConfigure:()=>true,state:()=>({})}
  await f.login()
  assert.equal(f.cloud.status.localWork.workflows,2)
  assert.equal(f.cloud.status.localWork.reviewed,false)
  assert.deepEqual(workflowsFor(f.hub,web),[remote])
  await f.cloud.setup(f.decision())
  assert.deepEqual(workflowsFor(f.hub,web),[remote,offline,local])
  assert.equal(f.hub.state(web).localWorkflowCount,undefined)
  assert.equal(workflowsFor(f.hub,web)[2].prompt,held.prompt)
})

test('inventory counts desktop goals and schedules once, retaining choices and ignoring other senders and scheduled runs',async t=>{
  const {hub,cloud,pair,login,logout,decision}=fixture(t)
  const other=randomUUID()
  const goal={id:randomUUID(),owner:'mac',brief:'First goal'}
  const schedule={id:randomUUID(),owner:'mac',name:'First schedule',template:{brief:'Daily brief'}}
  hub.data.goals.push(goal,{...goal,id:randomUUID(),owner:other},{...goal,id:randomUUID(),scheduleId:schedule.id})
  hub.data.schedules.push(schedule,{...schedule,id:randomUUID(),owner:other})
  await login()
  const web=pair()
  const {revision,...counts}=cloud.status.localWork
  assert.deepEqual(counts,{chats:0,notes:0,workflows:0,goals:1,schedules:1,reviewed:false})
  assert.deepEqual(hub.data.cloud.localWork.goalIds,[goal.id])
  assert.deepEqual(hub.data.cloud.localWork.scheduleIds,[schedule.id])
  const before=decision()
  schedule.template.brief='Revised'
  await assert.rejects(cloud.setup(before),{status:409})
  await cloud.setup(decision('keep'))
  await logout()
  const added={id:randomUUID(),owner:'mac'},agent={id:randomUUID(),owner:'mac',mode:'agent'}
  const upcoming={id:randomUUID(),owner:'mac'}
  hub.data.goals.push(added,agent)
  hub.data.schedules.push(upcoming)
  markLocalGoal(hub,'mac',added.id)
  markLocalSchedule(hub,'mac',upcoming.id)
  markLocalChat(hub,turn({agentGoalId:agent.id}))
  markLocalChat(hub,turn({agentGoalId:agent.id}))
  markLocalGoal(hub,web,randomUUID())
  markLocalSchedule(hub,web,randomUUID())
  assert.deepEqual(hub.data.cloud.localWork.goalIds,[goal.id,added.id,agent.id])
  assert.deepEqual(hub.data.cloud.localWork.scheduleIds,[schedule.id,upcoming.id])
  assert.deepEqual(hub.data.cloud.localWork.chatIds,[])
  await login()
  assert.equal(cloud.status.localWork.reviewed,false)
  assert.equal(cloud.status.localWork.goals,3)
  assert.equal(cloud.status.localWork.schedules,2)
  await cloud.setup(decision())
  assert.equal(cloud.status.localWork,undefined)
  assert.equal(hub.data.goals.length,5)
  assert.equal(hub.data.schedules.length,3)
})
