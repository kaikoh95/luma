// Disposable loopback coordinators, synthetic native and model replies only.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {start} from '../hub/server.js'
import {reading} from './cloud-fixture.js'

const scope='a'.repeat(64),application='Test Studio'
const control={signature:'b'.repeat(64),role:'tab',label:'Gallery'}
const window={ok:true,scope,application,controls:[control]}
const success={text:JSON.stringify({tool:'finish',input:'{}',answer:''})}
const press={text:JSON.stringify({tool:'activate',input:'{"ref":1}',answer:''})}
const endpoint='/v1/host/app-task'
const until=async callback=>{
  for(let i=0;i<200;i++){
    if(callback()) return
    await delay(10)
  }
  assert.fail('Task did not reach the expected state.')
}
async function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-local-task-'))
  const id=randomUUID(),chatId=randomUUID(),token=randomUUID(),permissionsProof=randomUUID(),instance=randomUUID()
  const native='Bearer '+token+'.'+permissionsProof,local='Bearer '+token
  const calls=[],prompts=[],model=[],device={view:window,granted:true}
  const execute=async(command,args,signal)=>{
    assert(!signal?.aborted)
    if(args[0]==='--permissions') return {accessibility:device.granted,screenRecording:true,postEvent:true}
    assert.deepEqual(args,['--assist'])
    calls.push(command)
    if(command.op==='inspect') return device.view
    if(command.op==='activate'){
      device.view={...device.view,controls:[{...control,checked:true}]}
      return {ok:true}
    }
    assert.fail('Unexpected native operation')
  }
  const app=await start({dir,port:0,lanPort:0,browserOrigin:'loopback',hostPlatform:'macos',sample:()=>reading,
    hosts:()=>[],token,instance,permissionsProof,execute,think:null,providerKey:null,catalog:{apps:[],browsers:[]}})
  t.after(()=>{app.close();rmSync(dir,{force:true,recursive:true})})
  const {hub}=app,screen=hub.assistance
  let wall=Date.now()
  screen.now=()=>wall
  hub.ai.agentModel=()=>({local:true,enabled:true,name:'Test AI',provider:'ollama'})
  hub.agent.callModel=(self,_,prompt,guard,signal)=>{
    assert.equal(self,'mac')
    guard()
    prompts.push(JSON.parse(prompt.user))
    device.signal=signal
    assert(model.length)
    return model.shift()
  }
  const providerRevision=hub.agent.state('mac').runRevision
  const reserve={op:'reserve',id,providerRevision},preview={op:'preview',id}
  const goal={op:'goal',id,chatId,application,scope,providerRevision,text:'Choose the gallery in my project'}
  const root='http://127.0.0.1:'+app.port
  const post=(payload,headers={},url=root+endpoint)=>fetch(url,{method:'POST',
    headers:{authorization:native,'content-type':'application/json',...headers},body:JSON.stringify(payload)})
  const call=async(data,expected=200)=>{
    const res=await post(typeof data==='string'?{op:data,id}:data)
    const value=await res.json()
    assert.equal(res.status,expected,JSON.stringify(value))
    return value
  }
  const status=()=>screen.session?.task?.status()
  return {hub,id,chatId,device,root,app,screen,native,local,instance,calls,prompts,model,post,call,goal,
    reserve,preview,status,advance:ms=>{wall+=ms;screen.expire()}}
}

test('the native Mac app alone can reserve a task, authenticated browsers and other screen requests cannot access it',async t=>{
  const {hub,app,id,screen,root,post,call,local,instance,reserve,preview,calls}=await setup(t)
  for(const authorization of [local,local+'.'+instance,'Bearer '+randomUUID()])
    assert.equal((await post(reserve,{authorization})).status,403)
  assert.equal((await post(reserve,{origin:root})).status,403)
  const invite=await post({accountId:'owner'},{authorization:local},root+'/v1/browser/invite')
  const code=new URLSearchParams(new URL((await invite.json()).link).hash.slice(1)).get('join')
  const browser=await post({code,platform:'web',name:'Private browser',capabilities:[]},
    {origin:app.browserURL},app.browserURL+'/v1/pair')
  assert.equal(browser.status,200)
  const peer={origin:app.browserURL,cookie:browser.headers.get('set-cookie').split(';')[0]}
  assert.equal((await post(reserve,peer,app.browserURL+endpoint)).status,404)
  const viewer=hub.pair({name:'Paired desktop',platform:'windows',code:hub.createInvite().code,capabilities:['note']}).deviceId
  await screen.handle('mac',{op:'access',allow:true,accountId:'owner'})
  const request=()=>screen.handle(viewer,{op:'request',target:'mac'})
  await request()
  await call(reserve,409)
  screen.stop()
  await call(preview,409)
  assert.deepEqual(await call(reserve),{ok:true,id})
  await call(reserve,409)
  await assert.rejects(request(),{status:409})
  await assert.rejects(screen.handle(viewer,{op:'frame',id}),{status:409})
  await assert.rejects(screen.handle('mac',{op:'approve',id,agent:true,automation:true}),{status:409})
  await assert.rejects(screen.confirmIndicator(id),{status:403})
  for(const self of [viewer,'mac']) assert.equal(screen.status(self).session,null)
  assert.deepEqual(calls,[])
  await call('stopGoal')
  assert.equal(screen.session,null)
  await call('stopGoal')
})

test('a local chat button needs the launcher, the live review and its exact approved application',async t=>{
  for(const mode of ['pressed','stop','different app','manual','declined']){
    const {hub,device,call,reserve,preview,goal,status,calls,prompts,screen}=await setup(t)
    const {sessions}=hub
    const button={label:'Next',application}
    const action='Click “Next” in '+application
    device.view={...window,controls:[{signature:'c'.repeat(64),role:'button',label:'Next'}]}
    sessions.grace=1
    let result
    hub.agent.run=async(self,data,row)=>{
      row.agent={steps:[],files:[],provider:'Test AI',rounds:1,startedAt:new Date().toISOString()}
      result=await sessions.handoffs.request(row,{kind:'approval',nativeStep:true,action,message:'Next page.'},
        sessions.signal(),undefined,button)
      return {reply:'Finished'}
    }
    const chatId=randomUUID(),turnId=randomUUID()
    const {session}=await sessions.ask('mac',{chatId,turnId,target:'mac',agent:true,modelFirst:true,background:true,text:'Read more.'})
    const {id:handoffId}=session.agent.handoff
    const detail=sessions.handle('mac',{op:'status',chatId,turnId}).session.agent.handoff
    assert.deepEqual(detail.localButton,button)
    const respond=decision=>sessions.handle('mac',{op:'respond',decision,chatId,turnId,handoffId})
    assert.throws(()=>respond('approve'),{status:400})
    await call({...reserve,handoffId:randomUUID()},409)
    await call({...reserve,handoffId})
    if(mode==='declined' || mode==='stop'){
      if(mode==='declined') respond('decline')
      else sessions.handle('mac',{op:'stop',chatId,turnId})
      assert.equal(screen.session,null)
      await call(preview,409)
    }else if(mode==='manual'){
      await call('stopGoal')
      await call({...reserve,handoffId},409)
      respond('continue')
    }else{
      if(mode==='different app') device.view={...device.view,application:'Another Studio'}
      await call(preview)
      const start={...goal,chatId:handoffId,text:action,application:device.view.application}
      await call({...start,text:'Click “Other”'},409)
      await call({...start,chatId:randomUUID()},409)
      if(mode==='different app'){
        await call(start,409)
        await call('stopGoal')
        respond('continue')
      }else{
        await call(start)
        await until(()=>status()?.stage==='complete')
        await call('heartbeat')
      }
    }
    await until(()=>!sessions.active.size)
    assert.equal(result?.decision,mode==='pressed'?'pressed':['manual','different app'].includes(mode)?'continue':undefined)
    assert.equal(calls.filter(c=>c.op==='activate').length,mode==='pressed'?1:0)
    assert.deepEqual(prompts,[])
    await call({...reserve,handoffId},409)
  }
})

test('a local named button press uses the approved window once without a planner',async t=>{
  const {device,call,reserve,preview,goal,status,calls,prompts,screen}=await setup(t)
  const target={signature:'c'.repeat(64),role:'button',label:'Next'}
  device.view={...window,controls:[control,target]}
  const request={...goal,text:'Click the Next button'}
  await call(reserve)
  await call(request,409)
  await call(preview)
  await call(request)
  await until(()=>status()?.stage==='complete')
  await call(request,409)
  const {work}=await call('heartbeat')
  assert.equal(work.steps,1)
  assert.doesNotMatch(JSON.stringify(work),/Next|Gallery|scope|signature/)
  assert.equal(screen.session,null)
  assert.deepEqual(calls.map(c=>c.op),['inspect','inspect','inspect','activate','inspect'])
  assert.deepEqual(calls[3],{op:'activate',scope,signature:target.signature})
  assert.deepEqual(prompts,[])
})

test('verified window controls only, no frames, labels or prompt in status or on disk',async t=>{
  const {hub,id,chatId,screen,call,reserve,preview,goal,status,calls,model,prompts,post,root}=await setup(t)
  await call(reserve)
  await call(goal,409)
  assert.deepEqual(await call(preview),{ok:true,id,scope,application})
  await call(preview,409)
  for(const field of ['providerRevision','scope','application']) await call({...goal,[field]:randomUUID()},409)
  await call({...goal,command:'click'},400)
  model.push(press,success)
  assert.equal((await call(goal)).work.stage,'running')
  assert.equal((await post({id},{},root+'/v1/host/display-ready')).status,403)
  await call(goal,409)
  await until(()=>status()?.stage==='complete')
  const result=await call('heartbeat')
  assert.equal(result.work.stage,'complete')
  assert.equal(result.work.steps,1)
  assert.equal(result.work.chatId,chatId)
  assert.equal(screen.session,null)
  await call('heartbeat',409)
  assert.deepEqual(calls.map(c=>c.op),['inspect','inspect','inspect','activate','inspect','inspect'])
  assert.deepEqual(calls[3],{op:'activate',scope,signature:control.signature})
  assert.deepEqual(prompts[0].controls,[{ref:1,role:'tab',label:'Gallery'}])
  assert.doesNotMatch(JSON.stringify(prompts),/signature|scope|image|base64/)
  assert.doesNotMatch(JSON.stringify(result),/scope|Gallery|signature|Choose the gallery/)
  assert.equal(hub.agent.metrics.view('mac').sessions.filter(s=>s.id===chatId).length,1)
  hub.save()
  assert.doesNotMatch(readFileSync(hub.file,'utf8'),/Choose the gallery|Gallery|Test Studio/)
})

test('a changed app, changed window, refused permissions, private request or expired reservation all block work',async t=>{
  for(const reason of ['app','window','denied','private','stale','late','sensitive']){
    const {hub,call,reserve,preview,goal,status,advance,screen,device,prompts,calls}=await setup(t)
    await call(reserve)
    if(reason==='late') advance(60001)
    if(reason==='private') hub.sessions.handoffs.desktopReserved=()=>true
    if(reason==='denied') device.granted=false
    if(['late','denied','private'].includes(reason)){
      await call(preview,409)
      assert.equal(screen.session,null)
    }else{
      await call(preview)
      if(reason==='sensitive') await call({...goal,text:'Enter my password'},400)
      else if(reason==='stale'){
        advance(5001)
        await call(goal,409)
      }else{
        device.view=reason==='app'?{...window,application:'Another App'}:{...window,scope:'d'.repeat(64)}
        await call(goal)
        await until(()=>status()?.stage==='failed')
      }
    }
    assert.equal(prompts.length,0)
    assert(!calls.some(c=>c.op!=='inspect'))
  }
})

test('the foreground Stop panel renews authority and losing it or a grant aborts a pending model result',async t=>{
  for(const change of ['timeout','provider','private','stop']){
    const {hub,call,reserve,preview,goal,advance,screen,device,prompts,calls,model}=await setup(t)
    const pending=Promise.withResolvers()
    model.push(pending.promise)
    await call(reserve)
    await call(preview)
    await call(goal)
    await until(()=>prompts.length===1)
    advance(4000)
    assert.equal((await call('heartbeat')).work.stage,'running')
    advance(3000)
    assert(!device.signal.aborted)
    if(change==='timeout') advance(2001)
    if(change==='stop') await call('stopGoal')
    if(change==='provider') hub.agent.revision=randomUUID()
    if(change==='private') hub.sessions.handoffs.desktopReserved=()=>true
    screen.expire()
    assert(device.signal.aborted)
    assert.equal(screen.session,null)
    pending.resolve(press)
    await delay(5)
    assert(!calls.some(c=>c.op!=='inspect'))
    await call('resumeGoal',409)
  }
})

test('native takeover cancels the pending choice and handback rechecks the same approved app',async t=>{
  const {call,reserve,preview,goal,status,model,prompts,calls,device}=await setup(t)
  const pending=Promise.withResolvers()
  model.push(pending.promise,press,success)
  await call(reserve)
  await call(preview)
  await call(goal)
  await until(()=>prompts.length===1)
  assert.equal((await call('takeover')).work.stage,'waiting')
  assert(device.signal.aborted)
  pending.resolve(press)
  assert(!calls.some(c=>c.op!=='inspect'))
  assert.equal((await call('resumeGoal')).work.stage,'running')
  await until(()=>status()?.stage==='complete')
  assert.equal(calls.filter(c=>c.op==='activate').length,1)
  assert.equal((await call('heartbeat')).work.stage,'complete')
})

test('a private browser handoff cancels the active Mac task before exposing its prompt',async t=>{
  const {hub,call,reserve,preview,goal,screen,model,prompts,calls,device}=await setup(t)
  const pending=Promise.withResolvers()
  model.push(pending.promise)
  await call(reserve)
  await call(preview)
  await call(goal)
  await until(()=>prompts.length===1)
  const {sessions}=hub
  sessions.grace=1
  hub.agent.run=async(self,{text},row)=>{
    row.agent={steps:[],files:[],provider:'Test AI',rounds:1,startedAt:new Date().toISOString()}
    await sessions.handoffs.request(row,{kind:'browser',message:text},sessions.signal())
    return {reply:'Finished'}
  }
  const {session}=await sessions.ask('mac',{chatId:randomUUID(),turnId:randomUUID(),target:'mac',
    agent:true,modelFirst:true,background:true,text:'Continue in your browser.'})
  assert.equal(session.agent.handoff.kind,'browser')
  assert.equal(screen.session,null)
  assert(device.signal.aborted)
  await call(reserve,409)
  pending.resolve(press)
  sessions.handle('mac',{op:'stop',chatId:session.chatId,turnId:session.turnId})
  await until(()=>!sessions.active.size)
  assert(!calls.some(c=>c.op==='activate'))
})

test('a late finish decision cannot certify controls changed while the provider was thinking',async t=>{
  const {call,reserve,preview,goal,status,model,prompts,calls,device}=await setup(t)
  const pending=Promise.withResolvers()
  model.push(press,pending.promise)
  await call(reserve)
  await call(preview)
  await call(goal)
  await until(()=>prompts.length===2)
  device.view=window
  pending.resolve(success)
  await until(()=>status()?.stage==='waiting')
  assert.equal((await call('heartbeat')).work.stage,'waiting')
  assert.equal(calls.filter(c=>c.op==='activate').length,1)
  await call('stopGoal')
})
