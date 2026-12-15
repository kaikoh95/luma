// The real goal runner, chat workers, file store and Agent use disposable
// profiles. All model responses and pairings are synthetic. No native tools.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {cpSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Hub} from '../hub/core.js'
import {AgentRuntime} from '../hub/agent.js'
import {ChatSessions} from '../hub/sessions.js'
import {Metrics} from '../hub/metrics.js'
import {Goals} from '../hub/goals.js'

const model={name:'Fixture',provider:'ollama',local:true,enabled:true}
const finish={tool:'finish',input:{},answer:'The outline is ready.'}
const brief='Suggest a meeting outline'
const ref=({chatId,turnId})=>({chatId,turnId})
const until=async condition=>{
  for(let i=0;i<200;i++){
    if(condition()) return
    await delay(10)
  }
  assert.fail('Timed out waiting for synthetic task')
}
function setup(t,plan=()=>finish){
  const root=mkdtempSync(join(tmpdir(),'luma-agent-goals-')),workers=[]
  t.after(()=>{
    for(const sessions of workers) sessions.close()
    rmSync(root,{recursive:true,force:true})
  })
  function start(dir){
    const hub=new Hub(dir,{hostPlatform:'macos'}),metrics=new Metrics(hub),calls=[]
    hub.ai={agentModel:()=>model,info:()=>model,settings:async()=>({configs:{}}),ready:()=>true,enabled:()=>true,
      agentCompletion:async(_,request,signal)=>{
        calls.push(JSON.parse(request.user))
        return {text:JSON.stringify(await plan(calls.length,signal))}
      }}
    const goals=hub.goalRunner=new Goals(hub)
    hub.agent=new AgentRuntime(hub,metrics,{scanCLI:async()=>[],browser:{detect:()=>false}})
    const sessions=hub.sessions=new ChatSessions(hub,metrics,{grace:0})
    workers.push(sessions)
    const create=(options={},self='mac')=>goals.handle({op:'createAgent',brief,requestId:randomUUID(),
      revision:hub.agent.revision,...options},self)
    function pair(name,platform='web',account='owner',cloud=true){
      const invite=hub.createInvite(account)
      if(platform==='web') invite.browser=true
      if(cloud) invite.cloudPin=randomUUID()
      return hub.pair({code:invite.code,name,platform,capabilities:platform==='web'?[]:['note']},platform==='web').deviceId
    }
    return {hub,calls,goals,sessions,pair,create,
      status:(goal,self='mac')=>sessions.handle(self,{op:'status',...ref(goal)}),
      drain:()=>until(()=>sessions.active.size===0),
      reload:()=>{
        const copy=join(root,randomUUID())
        cpSync(dir,copy,{recursive:true})
        return start(copy)
      }}
  }
  return start(join(root,'live'))
}

test('one start creates one observable chat and receipt across concurrent retries, ticks and reload',async t=>{
  const gate=Promise.withResolvers()
  const {hub,goals,sessions,calls,create,status,drain,reload}=setup(t,()=>gate.promise)
  const requestId=randomUUID()
  const [{goal},{goal:retry}]=await Promise.all([create({requestId,brief:'  '+brief+'  '}),create({requestId})])
  assert.equal(goal.id,retry.id)
  assert.equal(goal.turnId,requestId)
  assert.equal(goal.brief,brief)
  assert.equal(goal.mode,'agent')
  assert.equal(goal.state,'active')
  await until(()=>calls.length===1)
  await goals.tick()
  assert.equal(calls[0].goal,brief)
  assert.equal(calls[0].selectedMachine,'mac')
  assert.equal(hub.data.goals.length,1)
  assert.equal(sessions.rows.length,1)
  const snapshot=hub.state('mac')
  assert.equal(snapshot.chatSessions[0].agentGoalId,goal.id)
  assert.equal(snapshot.chatSessions[0].goalPrompt,undefined)
  assert.equal(status(goal).goalPrompt,brief)
  assert.equal(goal.steps[0].detail,status(goal).session.detail)
  const progress=await sessions.handle('mac',{op:'watch',...ref(goal),after:0},{signal:AbortSignal.timeout(1500)})
  assert.equal(progress.session.agentGoalId,goal.id)
  assert.equal(progress.ended,false)
  await assert.rejects(create({requestId,brief:'A different goal'}),{status:409})
  gate.resolve(finish)
  await drain()
  assert.equal(status(goal).result.reply,finish.answer)
  assert.equal(status(goal).session.agent.usage.calls,1)
  assert.equal(goal.state,'complete')
  assert.equal(goal.steps[0].state,'done')
  assert.equal(goal.index,1)
  assert.equal(calls.length,1)
  const next=reload()
  assert.equal((await next.create({requestId})).goal.id,goal.id)
  assert.equal(next.status(goal).result.reply,finish.answer)
  assert.equal(next.calls.length,0)
  next.goals.handle({op:'remove',id:goal.id})
  assert.equal(next.hub.data.goals.length,0)
  assert.equal(next.status(goal).session.state,'complete')
  await assert.rejects(next.create({requestId}),{status:409})
  assert.equal(next.hub.data.goals.length,0,'failed chat admission must roll back the provisional goal')
})

test('a goal follows only explicit steering into a new turn, never the superseded reply or later conversation',async t=>{
  const gate=Promise.withResolvers()
  const {hub,create,status,sessions,calls,drain,pair}=setup(t,n=>n===1?gate.promise:finish)
  const target=pair('Office','windows')
  const {goal}=await create(),old=ref(goal)
  await until(()=>calls.length===1)
  const change={chatId:goal.chatId,turnId:randomUUID(),previousTurnId:old.turnId,steer:true,
    target,agent:true,background:true,text:'Instead propose two discussion questions'}
  await assert.rejects(sessions.ask('mac',{...change,previousTurnId:randomUUID()}),{status:409})
  const replacement=await sessions.ask('mac',change)
  assert.equal(replacement.session.agentGoalId,goal.id)
  assert.equal(goal.turnId,change.turnId)
  assert.equal(status(old).session.state,'stopped')
  gate.resolve({tool:'machines.act',input:{command:'Note stale'}})
  await drain()
  assert.equal(calls[1].goal,change.text)
  assert.equal(calls[1].selectedMachine,target)
  assert.equal(goal.currentTarget,target)
  assert.equal((await create({requestId:old.turnId})).goal.id,goal.id,'original request remains idempotent')
  assert.equal(goal.state,'complete')
  assert.equal(status(goal).goalPrompt,change.text)
  assert.equal(status(goal).result.reply,finish.answer)
  assert.equal(hub.data.jobs.length,0)
  const receipt=structuredClone(goal)
  const reply=await sessions.ask('mac',{chatId:goal.chatId,turnId:randomUUID(),text:'A separate follow-up',agent:true})
  assert.equal(reply.session.agentGoalId,undefined)
  assert.deepEqual(goal,receipt)
})

test('switching to ordinary Chat during steering cancels the goal and leaves the new device request independent',async t=>{
  const gate=Promise.withResolvers()
  const {hub,create,status,sessions,calls,drain,pair}=setup(t,()=>gate.promise)
  const target=pair('Office','windows')
  const {goal}=await create(),old=ref(goal)
  await until(()=>calls.length===1)
  const message={chatId:goal.chatId,turnId:randomUUID(),previousTurnId:old.turnId,steer:true,
    target,background:true,text:'Note meeting agenda'}
  try{await sessions.ask('mac',message)}finally{gate.resolve(finish)}
  await drain()
  assert.equal(status(message).session.agentGoalId,undefined)
  assert.equal(status(message).session.state,'waiting')
  assert.equal(status(old).session.state,'stopped')
  assert.equal(goal.state,'cancelled')
  assert.equal(goal.turnId,old.turnId)
  assert.equal(hub.data.jobs.length,1)
  assert.equal(hub.data.jobs[0].status,'pending')
  sessions.handle('mac',{op:'stop',...ref(message)})
  assert.equal(hub.data.jobs[0].status,'cancelled')
  assert.equal(goal.state,'cancelled')
})

test('concurrent copies of a rejected start never return or persist a phantom goal',async t=>{
  const gate=Promise.withResolvers()
  const {hub,create,drain,calls,reload,sessions}=setup(t,()=>gate.promise)
  const rejectedTwice=async(data,status)=>{
    const results=await Promise.allSettled([create(data),create(data)])
    assert.deepEqual(results.map(r=>r.reason?.status),[status,status])
    for(const instance of [hub,reload().hub]){
      assert.ok(!instance.data.goals.some(g=>g.requestId===data.requestId))
      assert.ok(!instance.data.chatRuns.some(row=>row.turnId===data.requestId))
    }
  }
  await Promise.all(Array.from({length:6},()=>create()))
  const requestId=randomUUID()
  assert.equal(sessions.hasCapacity('mac'),false)
  try{await rejectedTwice({requestId},429)}finally{gate.resolve(finish)}
  await drain()
  await rejectedTwice({requestId:randomUUID(),brief:'Agent:'},400)
  assert.equal(calls.length,6)
  assert.equal((await create({requestId})).goal.turnId,requestId)
  await drain()
  assert.equal(calls.length,7)
  assert.equal(hub.data.goals.length,7)
})

test('stop in Goals or chat withdraws the same pending proposal without running it',async t=>{
  const {hub,create,status,goals,sessions,drain}=setup(t,()=>({tool:'machines.act',input:{command:'Note a draft'}}))
  for(const from of ['goal','chat']){
    const {goal}=await create()
    await until(()=>status(goal).session.agent?.pending)
    const job=hub.data.jobs.find(j=>j.id===status(goal).session.agent.pending)
    assert.equal(job.status,'pending')
    assert.throws(()=>goals.handle({op:'remove',id:goal.id}),{status:409})
    if(from==='goal') goals.handle({op:'cancel',id:goal.id})
    else sessions.handle('mac',{op:'stop',...ref(goal)})
    await drain()
    assert.equal(job.status,'cancelled')
    assert.equal(status(goal).session.state,'stopped')
    assert.equal(goal.state,'cancelled')
    assert.equal(goal.steps[0].state,'cancelled')
    assert.throws(()=>goals.handle({op:'cancel',id:goal.id}),{status:409})
    goals.handle({op:'remove',id:goal.id})
  }
  assert.deepEqual(hub.data.notes,[])
})

test('restart blocks interrupted Agent goals without retrying their prompt in the routine runner',async t=>{
  const gate=Promise.withResolvers()
  const {create,calls,reload,drain}=setup(t,()=>gate.promise)
  const {goal}=await create()
  await until(()=>calls.length===1)
  const next=reload()
  gate.resolve(finish)
  await drain()
  await next.goals.tick()
  const restored=next.hub.state('mac').goals[0]
  assert.equal(restored.id,goal.id)
  assert.equal(restored.state,'blocked')
  assert.equal(restored.steps[0].state,'blocked')
  assert.equal(next.status(goal).session.state,'failed')
  assert.equal(next.status(goal).goalPrompt,brief)
  assert.throws(()=>next.goals.handle({op:'retry',id:goal.id}),{status:409})
  assert.equal((await next.create({requestId:goal.requestId})).goal.state,'blocked')
  assert.equal(next.calls.length,0)
  next.goals.handle({op:'remove',id:goal.id})
  assert.equal(next.reload().hub.data.goals.length,0)
})

test('Continue reattaches a paused checkpoint to the original goal and preserves its verified step',async t=>{
  const gate=Promise.withResolvers()
  const {create,sessions,status,drain,calls,hub}=setup(t,n=>n===1?
    {tool:'math.calculate',input:{expression:'51 * 9'}}:n===2?gate.promise:finish)
  const {goal}=await create({brief:'Use the calculator and summarize the result.'})
  await until(()=>calls.length===2)
  try{
    const paused=sessions.handle('mac',{op:'pause',...ref(goal)})
    assert.equal(paused.session.agent.resume,true)
    assert.notEqual(goal.state,'active')
  }finally{gate.resolve(finish)}
  await drain()
  const retry={agent:true,chatId:goal.chatId,turnId:randomUUID(),resumeTurnId:goal.turnId,
    target:goal.target,text:'Finish in one line.'}
  const resumed=await sessions.ask('mac',retry)
  assert.equal(resumed.session.agentGoalId,goal.id)
  assert.equal(hub.data.goals.length,1)
  assert.equal(goal.turnId,retry.turnId)
  assert.equal(goal.state,'complete')
  assert.equal(status(goal).result.reply,finish.answer)
  assert.equal(calls.length,3)
  assert.match(JSON.stringify(calls.at(-1).verified),/459/)
})

test('invalid, stale, offline and unauthorized requests leave no goal or turn behind',async t=>{
  const {hub,create,calls,sessions,pair}=setup(t)
  const peer=pair('Installed','windows'),web=pair('Owner web')
  const member=pair('Member','web',hub.manage({op:'create',name:'Guest'}).account.id)
  const direct=pair('Temporary','web','owner',false)
  for(const actor of [peer,member,direct]) await assert.rejects(create({},actor),{status:403})
  for(const options of [{brief:' '},{brief:7},{brief:'a\0b'},{brief:'x'.repeat(2001)},{requestId:'wrong'},{brief:'Agent: '}])
    await assert.rejects(create(options),{status:400})
  await assert.rejects(create({target:'unpaired'}),{status:404})
  await assert.rejects(create({target:web}),{status:409})
  hub.seen.delete(peer)
  await assert.rejects(create({target:peer}),{status:409})
  const previous=hub.agent.revision
  hub.agent.invalidate()
  for(const revision of [undefined,previous]) await assert.rejects(create({revision}),{status:409})
  await hub.agent.handle('mac',{op:'set',enabled:false})
  await assert.rejects(create(),{status:403})
  assert.deepEqual(sessions.rows,[])
  assert.deepEqual(hub.data.goals,[])
  assert.deepEqual(hub.data.jobs,[])
  assert.deepEqual(calls,[])
})

test('linked owner goals belong to their exact sender and target a selected machine',async t=>{
  const {hub,goals,pair,status,create,calls,drain}=setup(t)
  const web=pair('Browser A'),other=pair('Browser B'),target=pair('Tablet','windows')
  const {goal}=await create({target},web)
  await drain()
  assert.equal(calls[0].selectedMachine,target)
  assert.equal(status(goal,web).result.reply,finish.answer)
  assert.equal(hub.state(web).goals[0].id,goal.id)
  for(const peer of ['mac',other,target]){
    assert.deepEqual(hub.state(peer).goals,[])
    assert.throws(()=>status(goal,peer),{status:404})
    assert.throws(()=>goals.handle({op:'remove',id:goal.id},peer),{status:404})
  }
  hub.unpair(web)
  assert.equal(hub.data.goals.length,0)
  assert.equal(hub.data.chatRuns.length,0)
})

test('workflow templates sync only across configuring owner views, and stale saves and deletes cannot win',t=>{
  const {hub,pair,goals,reload,calls}=setup(t)
  const web=pair('Owner')
  const member=pair('Other user','web',hub.manage({op:'create',name:'Colleague'}).account.id)
  const template={op:'saveWorkflow',prompt:'  Design a retrospective\nwith three questions  '}
  const [first]=goals.handle(template,web).workflows
  assert.equal(first.prompt,template.prompt.trim())
  assert.equal(first.name,'Design a retrospective with three questions')
  assert.deepEqual(hub.state('mac').workflows,[first])
  for(const self of [member,pair('Browser','web','owner',false),pair('PC','windows')]){
    assert.equal(hub.state(self).workflows,undefined)
    assert.throws(()=>goals.handle(template,self),{status:403})
    assert.throws(()=>goals.handle({...first,op:'removeWorkflow'},self),{status:403})
  }
  const [current]=goals.handle({op:'saveWorkflow',...first,name:'Team review',prompt:brief}).workflows
  assert.equal(current.id,first.id)
  assert.notEqual(current.version,first.version)
  assert.deepEqual(hub.state(web).workflows,[current])
  const next=reload()
  assert.deepEqual(next.hub.state(web).workflows,[current])
  for(const op of ['saveWorkflow','removeWorkflow']){
    assert.throws(()=>next.goals.handle({...first,op},web),{status:409})
    assert.throws(()=>next.goals.handle({...current,version:undefined,op},web),{status:409})
  }
  assert.throws(()=>next.goals.handle({...template,name:' TEAM REVIEW '}),{status:409})
  assert.deepEqual(next.hub.state(web).workflows,[current])
  next.goals.handle({op:'removeWorkflow',id:current.id,version:current.version},web)
  assert.deepEqual(next.reload().hub.state('mac').workflows,[])
  assert.throws(()=>next.goals.handle({op:'saveWorkflow',...current}),{status:409})
  assert.deepEqual(calls,[])
  assert.deepEqual(next.hub.data.goals,[])
  assert.deepEqual(next.hub.data.chatRuns,[])
})

test('workflow validation and the library limit do not prevent edits of existing templates',t=>{
  const {hub,goals}=setup(t)
  const save=fields=>goals.handle({op:'saveWorkflow',prompt:brief,...fields})
  for(const fields of [{prompt:' '},{prompt:'\0'},{prompt:4},{prompt:'x'.repeat(2001)},
    {name:'a\nb'},{name:7},{name:'x'.repeat(61)}]) assert.throws(()=>save(fields),{status:400})
  assert.deepEqual(hub.state('mac').workflows,[])
  const [first]=save({name:'a'.repeat(60),prompt:'x'.repeat(2000)}).workflows
  for(let i=1;i<100;i++) hub.data.workflows.push({id:randomUUID(),version:randomUUID(),name:'Item '+i,prompt:brief})
  assert.throws(()=>save({name:'Extra'}),{status:409})
  const {workflows}=save({...first,name:'Renamed'})
  assert.equal(workflows.length,100)
  assert.equal(workflows[0].name,'Renamed')
})
