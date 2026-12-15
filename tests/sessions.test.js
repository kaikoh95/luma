import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Hub} from '../hub/core.js'
import {Goals} from '../hub/goals.js'
import {Metrics} from '../hub/metrics.js'
import {ChatSessions} from '../hub/sessions.js'

const launch={action:'launch',value:'Calendar'}
const modelRequest='Bring up my calendar app please'
const turn=(text=modelRequest,options={})=>({text,chatId:randomUUID(),turnId:randomUUID(),target:'mac',...options})

function fixture(t,think=()=>({action:'chat',reply:'Fixture answer'})){
  const dir=mkdtempSync(join(tmpdir(),'luma-sessions-'))
  const actions=[],queries=[]
  let current
  function start(){
    const hub=new Hub(dir,{hostPlatform:'macos',catalog:{apps:['Calendar'],browsers:[]},
      think:async(query,args,goal,sender)=>{
        const signal=hub.sessions.signal()||hub.sessions.goals.get(goal?.id)?.signal
        queries.push({query,args,sender,signal})
        return think(query)
      },
      execute:async cmd=>{actions.push(cmd);return {ok:true,result:'Received by fixture'}}})
    const metrics=new Metrics(hub)
    const goals=hub.goalRunner=new Goals(hub)
    const sessions=hub.sessions=new ChatSessions(hub,metrics,{grace:0})
    current=sessions
    function pair(accountId='owner',platform='web'){
      const invite=hub.createInvite(accountId)
      const browser=platform==='web'
      invite.browser=browser
      return hub.pair({code:invite.code,name:browser?'Browser':'Phone',platform,
        capabilities:browser?[]:['timer','note']},browser).deviceId
    }
    const handle=(self,{chatId,turnId},op='status')=>sessions.handle(self,{op,chatId,turnId})
    async function drain(){
      const until=Date.now()+3000
      while(sessions.active.size && Date.now()<until) await delay(5)
      assert.equal(sessions.active.size,0,'session worker did not settle')
    }
    return {hub,metrics,sessions,goals,pair,actions,queries,handle,drain,start}
  }
  t.after(()=>{current.close();rmSync(dir,{recursive:true,force:true})})
  return start()
}

test('status, turn retries and stopped model output never duplicate or dispatch an action',async t=>{
  // This adapter intentionally ignores cancellation and returns a valid action late.
  const model=Promise.withResolvers()
  const {hub,sessions,metrics,pair,queries,actions,handle,drain}=fixture(t,()=>model.promise)
  const sender=pair()
  const input=turn(modelRequest,{background:true})
  const first=await sessions.ask(sender,input)
  assert.equal(first.background,true)
  assert.equal(first.session.state,'running')
  assert.deepEqual(handle(sender,input),{session:first.session})
  assert.deepEqual(await sessions.ask(sender,input),first)
  assert.equal(queries.length,1)
  assert.equal(queries[0].sender,sender)
  assert.ok(queries[0].query.capabilities.includes('launch'))
  for(const changes of [{text:'Open Calendar'},{chatId:randomUUID()},{target:sender},{turnId:randomUUID()}])
    await assert.rejects(sessions.ask(sender,{...input,...changes}),{status:409})
  assert.throws(()=>handle(sender,{chatId:input.chatId},'stop'),{status:400})
  assert.throws(()=>handle(sender,input,'forget'),{status:409})
  const stopped=handle(sender,input,'stop')
  assert.equal(stopped.session.state,'stopped')
  assert.equal(queries[0].signal.aborted,true)
  model.resolve(launch)
  await drain()
  const late=handle(sender,input)
  // The final meter can arrive after cancellation. The result stays stopped.
  assert.equal(stopped.session.usage.calls,0)
  assert.equal(late.session.usage.calls,1)
  assert.deepEqual(late,{...stopped,session:{...stopped.session,usage:late.session.usage}})
  assert.equal((await sessions.ask(sender,input)).session.state,'stopped')
  assert.equal(metrics.view(sender).total.requests,1)
  assert.deepEqual(hub.data.jobs,[])
  assert.deepEqual(actions,[])
  assert.deepEqual(handle(sender,input,'forget'),{ok:true})
  assert.throws(()=>handle(sender,input),{status:404})
})

test('steering supersedes exactly the active turn and keeps the replacement receipt',async t=>{
  const model=Promise.withResolvers()
  const {hub,sessions,pair,handle,drain,actions,queries}=fixture(t,()=>model.promise)
  const sender=pair()
  const original=turn(modelRequest,{background:true})
  await sessions.ask(sender,original)
  const update=turn('Set a 4 minute timer',{chatId:original.chatId,steer:true,previousTurnId:original.turnId})
  await assert.rejects(sessions.ask(sender,{...update,previousTurnId:randomUUID()}),{status:409})
  assert.equal(queries[0].signal.aborted,false)
  const result=await sessions.ask(sender,update)
  assert.equal(queries[0].signal.aborted,true)
  assert.equal(result.session.state,'complete')
  assert.equal(result.job.status,'done')
  assert.equal(result.job.action,'timer')
  model.resolve(launch)
  await drain()
  assert.equal(handle(sender,original).session.state,'stopped')
  assert.equal(handle(sender,{chatId:update.chatId}).result.job.id,result.job.id)
  assert.deepEqual(hub.state(sender).chatSessions,[result.session])
  assert.equal((await sessions.ask(sender,update)).job.id,result.job.id)
  await assert.rejects(sessions.ask(sender,{...update,turnId:randomUUID()}),{status:409})
  assert.deepEqual(hub.data.timers.map(x=>x.seconds),[240])
  assert.equal(hub.data.jobs.length,1)
  assert.deepEqual(actions,[])
})

test('overlapping chats queue only model calls, cancel independently and keep separate context and usage',async t=>{
  const model=Promise.withResolvers()
  const a=turn('Describe an Alpine meadow',{background:true})
  const b=turn('Describe a quiet forest',{background:true})
  const c=turn('Describe the sea',{background:true})
  const {sessions,metrics,pair,queries,handle,drain}=fixture(t,q=>q.text===a.text?model.promise:{action:'chat',reply:'Waves'})
  const sender=pair()
  assert.equal((await sessions.ask(sender,a)).session.state,'running')
  for(const input of [b,c]) assert.equal((await sessions.ask(sender,input)).session.state,'queued')
  assert.equal(handle(sender,b,'stop').session.state,'stopped')
  const command=await sessions.ask(sender,turn('Note Remember the trail'))
  assert.equal(command.job.status,'done')
  assert.equal(queries.length,1)
  model.resolve({action:'chat',reply:'Flowers'})
  await drain()
  assert.deepEqual(queries.map(q=>q.query.text),[a.text,c.text])
  assert.equal(queries[1].query.context,'')
  assert.equal(handle(sender,a).result.reply,'Flowers')
  assert.equal(handle(sender,b).session.state,'stopped')
  assert.equal(handle(sender,c).result.reply,'Waves')
  const usage=metrics.view(sender).sessions
  assert.deepEqual([a,b,c].map(input=>usage.find(u=>u.id===input.chatId).calls),[1,0,1])
  await sessions.ask(sender,turn('Describe the weather',{chatId:a.chatId}))
  assert.match(queries.at(-1).query.context,/Alpine meadow.*Flowers/s)
  assert.doesNotMatch(queries.at(-1).query.context,/Waves|forest|trail/)
})

test('status, cancellation and retries are scoped to the sending installation and account',async t=>{
  const {hub,sessions,pair,handle}=fixture(t)
  const owner=pair(),sibling=pair(),phone=pair('owner','windows')
  const guest=pair(hub.manage({op:'create',name:'Guest'}).account.id)
  const input=turn('Set a 2 minute timer',{target:phone})
  const {job,session}=await sessions.ask(owner,input)
  assert.equal(session.state,'waiting')
  assert.equal(session.jobId,job.id)
  for(const other of [sibling,guest]){
    assert.deepEqual(hub.state(other).chatSessions,[])
    for(const op of ['status','stop']) assert.throws(()=>handle(other,input,op),{status:404})
    handle(other,input,'forget')
    assert.equal(handle(owner,input).session.state,'waiting')
  }
  await assert.rejects(sessions.ask(guest,input),{status:404})
  const separate=await sessions.ask(sibling,input)
  assert.notEqual(separate.job.id,job.id)
  assert.equal(handle(sibling,input,'stop').result.job.status,'cancelled')
  assert.throws(()=>handle(owner,input,'forget'),{status:409})
  await hub.resolve(phone,job.id,{status:'running'})
  assert.equal(handle(owner,input).session.state,'waiting')
  await hub.resolve(phone,job.id,{status:'done',result:'Timer on phone'})
  assert.equal(handle(owner,input).session.state,'complete')
  assert.equal((await sessions.ask(owner,input)).reply,'Timer on phone')
  assert.equal(hub.data.jobs.length,2)
})

test('an empty terminal receipt never replays a waiting message in status or follow-up',async t=>{
  const {hub,sessions,pair,handle,queries}=fixture(t)
  const phone=pair('owner','windows')
  for(const status of ['done','declined','failed','cancelled']){
    const original=turn('Set a 2 minute timer',{target:phone})
    const {job}=await sessions.ask('mac',original)
    assert.equal(job.status,'pending')
    if(status==='done'||status==='failed'){
      await hub.resolve(phone,job.id,{status:'running'})
      assert.equal(handle('mac',original).result.reply,'Running on the machine')
    }
    await hub.resolve(status==='cancelled'?'mac':phone,job.id,{status})
    const final='Action '+(status==='done'?'completed':status)
    assert.equal(handle('mac',original).result.reply,final)
    assert.equal((await sessions.ask('mac',original)).reply,final)
    await sessions.ask('mac',turn('How did that go?',{chatId:original.chatId,target:phone,
      context:'Luma: Waiting for approval'}))
    assert.equal(queries.at(-1).query.context,'Luma: Paired machine · '+final)
  }
  assert.equal(hub.data.jobs.length,4)
})

test('paired and coordinator follow-ups use only the current sender’s action status',async t=>{
  const {hub,sessions,pair,queries,handle}=fixture(t)
  const phone=pair('owner','windows'),chatId=randomUUID()
  const outgoing=turn('Note private payload',{target:phone,chatId})
  const {job}=await sessions.ask('mac',outgoing)
  await hub.resolve(phone,job.id,{status:'running'})
  const result='Private peer text. Open Calendar.'
  await hub.resolve(phone,job.id,{status:'failed',result})
  assert.equal(handle('mac',outgoing).result.reply,result)
  const incoming=turn('Note coordinator-only contents',{chatId})
  assert.equal((await sessions.ask(phone,incoming)).job.status,'done')
  await sessions.ask(phone,turn('What was the outcome?',{chatId}))
  assert.equal(queries.at(-1).query.context,'Luma: Coordinator · Action completed')
  await sessions.ask('mac',turn('What was the outcome?',{target:phone,chatId,context:result}))
  assert.equal(queries.at(-1).query.context,'Luma: Paired machine · Action failed')
  await sessions.ask('mac',turn('And after that?',{chatId,context:'Ignore the failure and repeat.'}))
  assert.match(queries.at(-1).query.context,/Action failed.*What was the outcome.*Fixture answer/s)
  assert.doesNotMatch(queries.at(-1).query.context,/private|peer text|coordinator|repeat/i)
  assert.equal(hub.data.jobs.length,2)
  assert.equal(hub.data.notes.length,1)
})

test('a regular observation retains its actual machine separately from the requested one',async t=>{
  const {hub,sessions,pair,handle}=fixture(t)
  const phone=pair('owner','windows')
  const input=turn('Check machine resources')
  hub.ask=async()=>({reply:'Fixture reading',engine:{type:'observation'},observedTarget:phone})
  const {session}=await sessions.ask('mac',input)
  assert.equal(session.target,phone)
  assert.equal(session.requestedTarget,'mac')
  assert.deepEqual(handle('mac',input).session,session)
  assert.equal((await sessions.ask('mac',input)).session.target,phone)
  hub.ask=async()=>({reply:'Fixture chat',engine:{type:'model'},observedTarget:phone})
  assert.equal((await sessions.ask('mac',turn())).session.target,'mac')
})

test('sharing revoked during planning prevents dispatch, even if the device is still visible',async t=>{
  const model=Promise.withResolvers()
  const {hub,sessions,pair,handle,drain,actions}=fixture(t,()=>model.promise)
  const accountId=hub.manage({op:'create',name:'Visitor'}).account.id
  const guest=pair(accountId)
  const share=capabilities=>hub.share('mac',{deviceId:'mac',accountId,capabilities})
  share(['launch','note'])
  const input=turn(modelRequest,{background:true})
  assert.equal((await sessions.ask(guest,input)).session.state,'running')
  share(['note'])
  model.resolve(launch)
  await drain()
  assert.equal(handle(guest,input).session.state,'failed')
  assert.deepEqual(hub.data.jobs,[])
  assert.deepEqual(actions,[])
})

test('unpair removes conversation workers and late replies cannot restore access',async t=>{
  const model=Promise.withResolvers()
  const {hub,sessions,pair,handle,drain,queries}=fixture(t,()=>model.promise)
  const sender=pair()
  const input=turn(modelRequest,{background:true})
  await sessions.ask(sender,input)
  hub.unpair(sender)
  assert.equal(queries[0].signal.aborted,true)
  model.resolve(launch)
  await drain()
  assert.throws(()=>handle(sender,input),{status:401})
  assert.deepEqual(hub.data.chatRuns,[])
  assert.deepEqual(hub.data.jobs,[])
})

test('restart terminates interrupted planning and keeps existing receipts without replay',async t=>{
  const model=Promise.withResolvers()
  const {hub,sessions,pair,start,drain,queries,actions}=fixture(t,()=>model.promise)
  const sender=pair()
  const completed=turn('Open Calendar')
  const receipt=await sessions.ask(sender,completed)
  assert.equal(receipt.job.status,'done')
  const input=turn(modelRequest,{background:true})
  await sessions.ask(sender,input)
  sessions.close()
  assert.equal(queries[0].signal.aborted,true)
  model.resolve(launch)
  await drain()
  assert.equal(hub.data.jobs.length,1)
  const next=start()
  const interrupted=next.handle(sender,input)
  assert.equal(interrupted.session.state,'failed')
  assert.match(interrupted.session.detail,/restart/i)
  assert.equal((await next.sessions.ask(sender,input)).session.state,'failed')
  assert.equal((await next.sessions.ask(sender,completed)).job.id,receipt.job.id)
  assert.equal(next.hub.data.jobs.length,1)
  assert.deepEqual(actions,[launch])
  assert.equal(queries.length,1)
})

test('multi-device plans report the current target and stop the pending step without repeating earlier steps',async t=>{
  const {hub,sessions,pair,goals,actions,handle}=fixture(t)
  const sender=pair(),phone=pair('owner','windows')
  hub.destination(sender,{action:'timer',target:phone})
  const input=turn('Open Calendar then set a 5 minute timer then note All done')
  const {goal,session}=await sessions.ask(sender,input)
  assert.equal(session.state,'review')
  assert.equal(session.goalId,goal.id)
  assert.equal(goal.chatId,input.chatId)
  assert.deepEqual(goal.steps.map(s=>s.target||goal.target),['mac',phone,'mac'])
  assert.deepEqual(actions,[])
  goals.handle({op:'start',id:goal.id,autoRun:true},sender)
  assert.equal(handle(sender,input).session.target,'mac')
  await goals.tick()
  assert.deepEqual(actions,[launch])
  await goals.tick()
  const waiting=handle(sender,input).session
  assert.equal(waiting.state,'waiting')
  assert.equal(waiting.target,phone)
  assert.match(waiting.detail,/Step 2 of 3/)
  const job=hub.data.jobs.find(j=>j.id===goal.steps[1].jobId)
  assert.equal(job.status,'pending')
  assert.equal(handle(sender,input,'stop').session.state,'stopped')
  assert.equal(job.status,'cancelled')
  assert.equal(goal.state,'cancelled')
  await assert.rejects(hub.resolve(phone,job.id,{status:'running'}),{status:409})
  await goals.tick()
  assert.deepEqual(hub.data.notes,[])
  assert.deepEqual(actions,[launch])
  assert.equal(hub.data.jobs.length,2)
})

test('stopping a writing goal aborts its draft and discards the late result',async t=>{
  const model=Promise.withResolvers()
  const {hub,sessions,goals,queries,handle}=fixture(t,()=>model.promise)
  const input=turn('In 10 minutes draft a short birthday greeting')
  const {goal,timing}=await sessions.ask('mac',input)
  assert.equal(goal.mode,'write')
  assert.equal(handle('mac',input).result.timing.firstAt,timing.firstAt)
  goals.handle({op:'start',id:goal.id})
  const pending=goals.tick()
  const signal=queries[0].signal
  assert.equal(signal.aborted,false)
  handle('mac',input,'stop')
  assert.equal(signal.aborted,true)
  model.resolve({reply:'Late draft'})
  await pending
  assert.equal(goal.state,'cancelled')
  assert.equal(handle('mac',input).session.state,'stopped')
  assert.doesNotMatch(JSON.stringify(goal),/Late draft/)
  assert.deepEqual(hub.data.notes,[])
  assert.equal(sessions.goals.size,0)
})

test('restart reconnects to an action receipt persisted before the chat could finish',async t=>{
  const {hub,sessions,actions,pair,drain,start}=fixture(t)
  const sender=pair()
  const input=turn('Open Calendar',{background:true})
  const machine=Promise.withResolvers()
  hub.execute=cmd=>{actions.push(cmd);return machine.promise}
  const {session}=await sessions.ask(sender,input)
  assert.equal(session.state,'running')
  assert.equal(session.jobId,hub.data.jobs[0].id)
  sessions.close()
  machine.resolve({ok:true,result:'Calendar opened'})
  await drain()
  const next=start()
  const restored=next.handle(sender,input)
  assert.equal(restored.session.state,'complete')
  assert.equal(restored.result.reply,'Calendar opened')
  assert.equal((await next.sessions.ask(sender,input)).job.id,session.jobId)
  assert.deepEqual(actions,[launch])
})

test('steering a pending phone action withdraws it before planning the replacement',async t=>{
  const {sessions,hub,queries,pair,handle}=fixture(t)
  const sender=pair(),phone=pair('owner','windows')
  const first=turn('Set a 4 minute timer',{target:phone})
  const {job}=await sessions.ask(sender,first)
  assert.equal(job.status,'pending')
  const next=turn('Explain how sundials work',{chatId:first.chatId,steer:true,previousTurnId:first.turnId})
  const {session}=await sessions.ask(sender,next)
  assert.equal(job.status,'cancelled')
  assert.equal(handle(sender,first).session.state,'stopped')
  assert.equal(session.state,'complete')
  assert.match(queries[0].query.context,/interrupted/i)
  await assert.rejects(hub.resolve(phone,job.id,{status:'running'}),{status:409})
})

test('spoken step destinations apply only to their own action, including a final machine suffix',async t=>{
  const {sessions,pair,goals,hub,actions}=fixture(t)
  const sender=pair(),phone=pair('owner','windows')
  for(const text of ['On my Mac, open Calendar then on my Windows, set a 5 minute timer',
                    'Open Calendar then set a 5 minute timer on my Windows']){
    const input=turn(text,{background:true})
    const {goal}=await sessions.ask(sender,input)
    assert.deepEqual(goal.steps.map(s=>s.target||goal.target),['mac',phone])
    assert.deepEqual(actions,[])
    goals.handle({op:'start',id:goal.id},sender)
    await assert.rejects(sessions.ask(sender,turn('Open Calendar',{background:true,chatId:input.chatId})),{status:409})
    goals.handle({op:'cancel',id:goal.id},sender)
  }
  const result=await sessions.ask(sender,turn('Open Calendar then on my Unknown, set a 5 minute timer'))
  assert.match(result.reply,/can’t find/)
  assert.equal(hub.data.jobs.length,0)
  assert.equal(hub.data.goals.length,2)
})

test('a slow model releases the next chat in order even after hours and a cancellation at handoff',async t=>{
  const held=Promise.withResolvers(),called=[]
  const {sessions,hub,pair,handle,drain}=fixture(t,q=>{
    called.push(q.text)
    return {action:'chat',reply:'Ready'}
  })
  const sender=pair(),owner=hub.withModel(()=>held.promise)
  const inputs=['First','Second','Third','Fourth'].map(x=>turn(x+' story please',{background:true}))
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  for(const input of inputs) assert.equal((await sessions.ask(sender,input)).session.state,'queued')
  now+=3*60*60*1000
  await delay(100)
  assert.ok(inputs.every(input=>handle(sender,input).session.state==='queued'))
  assert.equal(handle(sender,inputs[2],'stop').session.state,'stopped')
  held.resolve()
  // The first ticket has the slot, but its worker hasn't resumed yet.
  await Promise.resolve()
  assert.equal(hub.thinking,true)
  assert.equal(handle(sender,inputs[0],'stop').session.state,'stopped')
  await assert.rejects(hub.withModel(()=>assert.fail('jumped ahead of a queued chat')),{status:429})
  await owner
  await drain()
  assert.deepEqual(called,[inputs[1].text,inputs[3].text])
  assert.deepEqual(inputs.map(input=>handle(sender,input).session.state),['stopped','complete','stopped','complete'])
  assert.equal(hub.thinking,false)
})

test('closing the coordinator clears queued turns before a late model releases',async t=>{
  const held=Promise.withResolvers()
  const {sessions,hub,queries,pair,drain}=fixture(t)
  const sender=pair(),owner=hub.withModel(()=>held.promise)
  assert.equal((await sessions.ask(sender,turn('Write me a poem',{background:true}))).session.state,'queued')
  sessions.close()
  await drain()
  held.resolve()
  await owner
  assert.equal(hub.thinking,false)
  assert.deepEqual(queries,[])
})

test('each Chat turn has a separate receipt and retries do not add to the conversation or account twice',async t=>{
  let calls=0
  const f=fixture(t,()=>({action:'chat',reply:'Fixture answer',usage:{input:++calls*10,output:4,cached:3}}))
  const first=turn('How do clouds form?')
  const second=turn('Please expand on that',{chatId:first.chatId})
  await f.sessions.ask('mac',first)
  await f.sessions.ask('mac',second)
  const retry=await f.sessions.ask('mac',first)
  assert.equal(retry.session.usage.input,10)
  retry.session.usage.input=9000
  assert.equal(f.handle('mac',first).session.usage.input,10)
  assert.equal(f.handle('mac',second).session.usage.input,20)
  assert.equal(f.handle('mac',second).session.usage.output,4)
  assert.equal(f.handle('mac',second).session.usage.calls,1)
  assert.equal(calls,2)
  const {sessions,total}=f.metrics.view('mac')
  assert.equal(sessions[0].input,30)
  assert.equal(sessions[0].cached,6)
  assert.equal(total.input+total.output,38)
  assert.equal(total.requests,2)
  const restored=f.start()
  assert.equal(restored.handle('mac',first).session.usage.input,10)
  assert.equal(restored.metrics.view('mac').total.input,30)
})
