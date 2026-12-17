import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setImmediate as yieldLoop} from 'node:timers/promises'
import {Hub,Problem} from '../hub/core.js'
import {Assistance} from '../hub/assist.js'
import {AgentRuntime} from '../hub/agent.js'
import {Metrics} from '../hub/metrics.js'
import {ChatSessions} from '../hub/sessions.js'
import {fixture} from './cloud-fixture.js'

const question={kind:'question',message:'Which synthetic-marker?\nChoose a colour.'}
const manual=machineId=>({kind:'computer',machineId,message:'Select synthetic-marker in the document.'})
const input=()=>({chatId:randomUUID(),turnId:randomUUID(),target:'mac',background:true,agent:true,text:'Help choose a colour'})
const status=({chatId,turnId})=>({op:'status',chatId,turnId})
const reply=(turn,decision,extra)=>({...status(turn),op:'respond',handoffId:turn.agent.handoff.id,decision,...extra})
const safe=value=>assert.doesNotMatch(JSON.stringify(value),/synthetic-marker|answer-marker|fixture\.example/)
const model={local:true,enabled:true,provider:'ollama',name:'Fixture'}

// Exercise real session workers and authorization with a synthetic tool.
// No provider, browser or machine action runs in this fixture.
function worker(hub,prompt=question,signal){
  const {sessions}=hub,outcome=Promise.withResolvers()
  hub.agent.run=async(self,{text},row)=>{
    if(text==='Steer') return {reply:'Replacement'}
    const step={tool:prompt.kind==='question'?'askUser':prompt.kind==='computer'?'computer':'browser',state:'running',title:'Review'}
    row.agent={steps:[step],files:[],provider:model.name,rounds:1,startedAt:new Date(Date.now()).toISOString()}
    sessions.mark(row,'running','Planning step 1')
    hub.save()
    try{
      const value=await sessions.handoffs.request(row,prompt,signal||sessions.signal())
      step.state='done'
      outcome.resolve(value)
      return {reply:'Received'}
    }catch(error){
      outcome.resolve(error)
      throw error
    }
  }
  return outcome.promise
}
function open(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-owner-review-')),hub=new Hub(dir,{hostPlatform:'linux'})
  const metrics=new Metrics(hub)
  hub.ai={agentModel:()=>model,ready:()=>true,enabled:()=>true}
  hub.agent=new AgentRuntime(hub,metrics,{scanCLI:async()=>[]})
  const sessions=hub.sessions=new ChatSessions(hub,metrics,{grace:1})
  t.after(async()=>{
    sessions.close()
    await yieldLoop()
    rmSync(dir,{recursive:true,force:true})
  })
  function pair(account='owner',platform='web',linked=true){
    const invite=hub.createInvite(account)
    invite.browser=platform==='web'
    if(linked) invite.cloudPin=randomUUID()
    return hub.pair({name:'Fixture',code:invite.code,platform,capabilities:['note']},invite.browser).deviceId
  }
  const handle=data=>sessions.handle('mac',data)
  return {hub,sessions,pair,handle,dir}
}

test('only exact status reveals the prompt, open and close wake streams, answers stay out of state and files',
  {timeout:2500},async t=>{
    const {hub,sessions,pair,handle}=open(t)
    const outcome=worker(hub),ask=input()
    const initial=await sessions.ask('mac',ask),turn=initial.session
    const ref=turn.agent.handoff
    assert.deepEqual(ref,{id:ref.id,kind:'question'})
    assert.equal(turn.detail,'Waiting for your input')
    const read=after=>handle({...status(turn),op:'watch',after})
    const opened=await read(0)
    assert.equal(opened.events[0].text,'Question started')
    assert.equal(opened.events.at(-1).text,'Waiting for your input')
    assert.equal(opened.events.at(-1).state,'waiting')
    assert.deepEqual(opened.session.agent.handoff,ref)
    assert.deepEqual(handle(status(turn)).session.agent.handoff,{...ref,...question})
    handle(status(turn)).session.agent.handoff.message='Modified'
    assert.equal(handle(status(turn)).session.agent.handoff.message,question.message)
    safe([initial,opened,hub.state('mac'),await sessions.ask('mac',ask),handle({op:'status',chatId:turn.chatId})])
    assert.deepEqual(hub.state('mac').chatSessions[0].agent.handoff,ref)
    assert.throws(()=>sessions.handle(pair(),status(turn)),{status:404})
    const row=sessions.rows[0]
    await assert.rejects(sessions.handoffs.request(row,question),{status:409})
    hub.save()
    const disk=()=>readFileSync(hub.file,'utf8')
    safe(disk())
    assert(!disk().includes(ref.id))
    const watch=read(opened.cursor)
    const answer='answer-marker\nBlue 🍐'
    const response=reply(turn,'answer',{answer})
    assert.deepEqual(handle(response),{ok:true})
    assert.throws(()=>handle(response),{status:409})
    const closed=await watch
    assert.equal(closed.events[0].text,'Review closed')
    assert.equal(closed.session.agent.handoff,undefined)
    assert.deepEqual(await outcome,{decision:'answer',answer})
    await yieldLoop()
    assert.equal(handle(status(turn)).session.state,'complete')
    safe([closed,disk(),hub.state('mac'),handle(status(turn)),await read(0)])
  })

test('a fresh request on the same turn wakes an idle watch and rejects the previous response',{timeout:2000},async t=>{
  const {hub,sessions,handle}=open(t)
  const start=Date.now()
  let now=start
  t.mock.method(Date,'now',()=>now)
  const saves=t.mock.method(hub,'save')
  const proceed=Promise.withResolvers(),firstDone=Promise.withResolvers()
  hub.agent.run=async(self,task,row)=>{
    row.agent={steps:[],files:[],provider:model.name,startedAt:new Date(start).toISOString(),usage:{ms:17}}
    const request=()=>sessions.handoffs.request(row,question,sessions.signal())
    now+=100
    await request()
    firstDone.resolve()
    await proceed.promise
    await request()
    return {reply:'Done'}
  }
  const {session}=await sessions.ask('mac',input())
  const before=saves.mock.callCount()
  const row=sessions.rows[0]
  assert.equal(Date.parse(row.updatedAt),start+100)
  assert.equal(row.detail,'Waiting for your input')
  const snapshot=hub.state('mac').chatSessions
  now+=350
  assert.equal(handle(status(session)).session.agent.inputWaitMs,350)
  assert.deepEqual(hub.state('mac').chatSessions,snapshot)
  assert.equal(snapshot[0].agent.inputWaitMs,0)
  const first=reply(session,'answer',{answer:'Blue'})
  handle(first)
  await firstDone.promise
  assert.equal(Date.parse(row.updatedAt),start+450)
  assert.equal(row.detail,'Review closed')
  now+=200
  const {serial}=handle(status(session)).session.agent
  const watch=handle({...status(session),op:'watch',after:serial})
  const other=handle({...status(session),op:'watch',after:serial})
  assert.equal(sessions.events.readers.size,2)
  proceed.resolve()
  const packet=await watch
  assert.deepEqual(await other,packet)
  assert.equal(packet.session.agent.inputWaitMs,350)
  assert.equal(Date.parse(packet.session.updatedAt),start+650)
  now+=250
  assert.equal(handle(status(session)).session.agent.inputWaitMs,600)
  assert.deepEqual(packet.events,[{kind:'progress',text:'Waiting for your input',state:'waiting',seq:serial+1}])
  assert.notEqual(packet.session.agent.handoff.id,first.handoffId)
  assert.throws(()=>handle(first),{status:409})
  assert.deepEqual(handle(reply(packet.session,'answer',{answer:'Green'})),{ok:true})
  assert.equal(saves.mock.callCount(),before)
  await yieldLoop()
  const final=handle(status(session)).session
  assert.equal(final.state,'complete')
  assert.equal(final.agent.inputWaitMs,600)
  assert.equal(final.agent.elapsedMs,900)
  assert.equal(final.agent.usage.ms,17)
  safe(packet)
})

test('Stop and decline freeze independent waits, a new turn starts at zero and downtime never accrues',async t=>{
  const {hub,sessions,handle,dir}=open(t)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const run=async(chatId=randomUUID())=>{
    worker(hub)
    return (await sessions.ask('mac',{...input(),chatId})).session
  }
  const first=await run()
  now+=120
  const second=await run()
  now+=80
  handle({...status(first),op:'stop'})
  now+=160
  handle(reply(second,'decline'))
  await yieldLoop()
  now+=1000
  assert.equal(handle(status(first)).session.agent.inputWaitMs,200)
  assert.equal(handle(status(first)).session.agent.elapsedMs,200)
  assert.equal(handle(status(second)).session.agent.inputWaitMs,240)
  const latest=await run(first.chatId)
  assert.equal(latest.agent.inputWaitMs,0)
  now+=300
  hub.save()
  safe(readFileSync(hub.file,'utf8'))
  sessions.close()
  await yieldLoop()
  now+=3600000
  const restored=new Hub(dir,{hostPlatform:'linux'})
  const recovered=new ChatSessions(restored,new Metrics(restored))
  const after=turn=>recovered.handle('mac',status(turn)).session.agent
  assert.equal(after(latest).inputWaitMs,0)
  assert.equal(after(latest).elapsedMs,undefined)
  assert.equal(after(latest).handoff,undefined)
  assert.equal(after(first).inputWaitMs,200)
  assert.equal(after(second).inputWaitMs,240)
  recovered.close()
})

test('malformed, private, stale or mixed responses leave the valid decision pending',async t=>{
  const {hub,handle,sessions}=open(t)
  const outcome=worker(hub),{session}=await sessions.ask('mac',input())
  const response=reply(session,'answer',{answer:'Blue'})
  for(const answer of [undefined,null,0,{},'', ' \n ', 'x'.repeat(1001),'line\u0000','\ud800','a\u202eb',
    'password: sample','API key = fixture','Bearer sample','123456','one-time code 000000','luma://pair?code=synthetic',
    '0123456789abcdefghjkmnpq','Invite 0123-4567-89AB-CDEF-GHJK-MNPQ'])
    assert.throws(()=>handle({...response,answer}),{status:400})
  for(const changes of [{decision:'approve'},{decision:'continue'},{decision:'decline'},{decision:'send'},
    {turnId:undefined},{handoffId:null},{extra:true}])
    assert.throws(()=>handle({...response,...changes}),{status:400})
  assert.throws(()=>handle({...response,handoffId:randomUUID()}),{status:409})
  for(const key of ['turnId','chatId']) assert.throws(()=>handle({...response,[key]:randomUUID()}),{status:404})
  assert.equal(handle(status(session)).session.agent.handoff.id,response.handoffId)
  const answer='a'.repeat(1000)
  assert.deepEqual(handle({...response,answer}),{ok:true})
  assert.deepEqual(await outcome,{decision:'answer',answer})
})

test('approval and browser handoffs allow only the matching explicit decision or decline',async t=>{
  const {hub,sessions,handle}=open(t)
  for(const [kind,decision] of [['approval','approve'],['browser','continue'],['approval','decline']]){
    const prompt={kind,message:'Ready to proceed?',origin:'https://fixture.example',action:'synthetic-marker',machine:'Desk'}
    const outcome=worker(hub,prompt)
    const {session}=await sessions.ask('mac',input())
    safe([session,hub.state('mac')])
    const {events}=await handle({...status(session),op:'watch',after:0})
    assert.equal(events[0].text,'Browser task started')
    safe(events)
    assert.deepEqual(handle(status(session)).session.agent.handoff,{...prompt,id:session.agent.handoff.id})
    for(const type of ['answer',kind==='browser'?'approve':'continue'])
      assert.throws(()=>handle(reply(session,type)),{status:400})
    assert.throws(()=>handle(reply(session,decision,{answer:''})),{status:400})
    assert.deepEqual(handle(reply(session,decision)),{ok:true})
    const result=await outcome
    if(decision==='decline') assert(result instanceof Problem && result.status===409)
    else assert.deepEqual(result,{decision})
    await yieldLoop()
    safe([hub.data,handle(status(session))])
  }
})

test('only the active browser review on exact owner status includes the canonical website',async t=>{
  const {hub,sessions,pair,handle}=open(t)
  const origin='https://www.example.com',website='https://WWW.example.com/synthetic-marker/東京'
  const prompt={kind:'browser',message:'Review this page.',origin,website}
  const outcome=worker(hub,prompt),ask=input()
  const {session}=await sessions.ask('mac',ask)
  const marker=session.agent.handoff
  assert.deepEqual(marker,{id:marker.id,kind:'browser'})
  const exact=()=>handle(status(session)).session.agent.handoff
  assert.deepEqual(exact(),{...prompt,id:marker.id,website:new URL(website).href})
  assert.throws(()=>sessions.handle(pair(),status(session)),{status:404})
  assert.throws(()=>handle({...status(session),turnId:randomUUID()}),{status:404})
  assert.throws(()=>handle(reply(session,'continue',{website})),{status:400})
  const watch=()=>handle({...status(session),op:'watch',after:0})
  const check=async()=>{
    hub.save()
    safe([hub.state('mac'),handle({op:'status',chatId:session.chatId}),await watch(),
      await sessions.ask('mac',ask),hub.data,readFileSync(hub.file,'utf8')])
  }
  await check()
  assert.deepEqual(handle(reply(session,'continue')),{ok:true})
  assert.deepEqual(await outcome,{decision:'continue'})
  await yieldLoop()
  assert.equal(exact(),undefined)
  await check()
})

test('website requires a matching origin and a public HTTPS page on a browser handoff',async t=>{
  const {hub,sessions}=open(t)
  const origin='https://www.example.com',website=origin+'/synthetic-marker'
  for(const invalid of [{kind:'question'},{kind:'approval'},{origin:undefined},{origin:origin+'/'},
    {origin:'https://other.example.com'},...[null,{},'http://www.example.com','javascript:alert(1)',
      'https://user@www.example.com','https://www.example.com:443','https://localhost/',
      website+'?key=value',website+'#fragment',website+'/login',website+'/%6ftp',website+'/<b>']
      .map(website=>({website}))]){
    const outcome=worker(hub,{kind:'browser',message:'Review this page.',origin,website,...invalid})
    const {session}=await sessions.ask('mac',input())
    const error=await outcome
    assert.equal(error.status,400)
    assert.equal(session.agent.handoff,undefined)
    safe([error.message,session,hub.data])
  }
})

test('manual steps are private to one live owner review, with a current name and no free-form answers',async t=>{
  const {hub,sessions,pair}=open(t)
  const self=pair(),target=pair('owner','windows'),prompt=manual(target)
  const handle=data=>sessions.handle(self,data),ask={...input(),target}
  const outcome=worker(hub,prompt),{session}=await sessions.ask(self,ask)
  const marker=session.agent.handoff
  assert.deepEqual(marker,{id:marker.id,kind:'computer'})
  const exact=()=>handle(status(session)).session.agent.handoff
  const first=exact()
  assert.match(first.action,/stop sharing before any private step/i)
  assert.deepEqual(first,{...marker,...prompt,machine:'Fixture',action:first.action,canRequestScreen:false})
  hub.clipOwner(target).name='Study PC'
  assert.equal(exact().machine,'Study PC')
  assert.throws(()=>sessions.handle(pair(),status(session)),{status:404})
  assert.throws(()=>sessions.handle('mac',reply(session,'continue')),{status:404})
  for(const invalid of [{decision:'approve'},{decision:'answer',answer:'No'},{answer:''},{machineId:target}])
    assert.throws(()=>handle(reply(session,'continue',invalid)),{status:400})
  const watch=()=>handle({...status(session),op:'watch',after:0})
  const packet=await watch()
  assert.deepEqual(packet.session.agent.handoff,marker)
  assert.deepEqual(hub.state(self).chatSessions[0].agent.handoff,marker)
  assert.deepEqual(handle({op:'status',chatId:ask.chatId}).session.agent.handoff,marker)
  hub.save()
  safe([packet,hub.state(self),await sessions.ask(self,ask),hub.data,readFileSync(hub.file,'utf8')])
  assert.deepEqual(handle(reply(session,'continue')),{ok:true})
  assert.throws(()=>handle(reply(session,'continue')),{status:409})
  assert.deepEqual(await outcome,{decision:'continue'})
  await yieldLoop()
  assert.equal(exact(),undefined)
  safe([hub.data,await watch(),handle(status(session)),readFileSync(hub.file,'utf8')])
})

test('screen access stays opt-in and another sender’s pending or live session blocks only handback',async t=>{
  const {hub,sessions,pair,handle}=open(t)
  const self=pair(),other=pair(),target=pair('owner','macos')
  // Only exercise the in-memory request lifecycle, never screen or input APIs.
  const assistance=hub.assistance=new Assistance(hub,()=>assert.fail('unexpected adapter call'))
  const grant=allow=>assistance.handle('mac',{op:'access',accountId:'owner',allow})
  const owner=data=>sessions.handle(self,data)
  const outcome=worker(hub,manual('mac')),{session}=await sessions.ask(self,input())
  const allowed=()=>owner(status(session)).session.agent.handoff.canRequestScreen
  assert.equal(allowed(),false)
  await grant(true)
  assert.equal(allowed(),true)
  await grant(false)
  assert.equal(allowed(),false)
  await grant(true)
  assert.equal(assistance.session,null)
  const {session:{id}}=await assistance.handle(other,{op:'request',target:'mac'})
  assert.equal(assistance.status(self).session,null)
  const resume=()=>owner(reply(session,'continue'))
  assert.throws(resume,{status:409})
  await assistance.handle('mac',{op:'approve',id})
  assert.throws(resume,{status:409})
  assert.equal(assistance.session.active,true)
  assert.equal(owner(status(session)).session.agent.handoff.id,session.agent.handoff.id)
  await assistance.handle(other,{op:'stop',id})
  assert.deepEqual(resume(),{ok:true})
  assert.deepEqual(await outcome,{decision:'continue'})
  const local=worker(hub,manual('mac')),next=await sessions.ask('mac',input())
  assert.equal(handle(status(next.session)).session.agent.handoff.canRequestScreen,false)
  await assistance.handle(self,{op:'request',target:'mac'})
  assert.throws(()=>handle(reply(next.session,'continue')),{status:409})
  assert.deepEqual(handle(reply(next.session,'decline')),{ok:true})
  assert.equal((await local).status,409)
  assert.equal(assistance.session.sender,self)
  assistance.stop()
  const remote=worker(hub,manual(target)),paired=await sessions.ask(self,{...input(),target})
  assert.equal(owner(status(paired.session)).session.agent.handoff.canRequestScreen,false)
  await assistance.handle(target,{op:'host',enabled:true,instance:randomUUID()})
  assert.equal(owner(status(paired.session)).session.agent.handoff.canRequestScreen,true)
  const request=await assistance.handle(other,{op:'request',target})
  assert.throws(()=>owner(reply(paired.session,'continue')),{status:409})
  await assistance.handle(other,{op:'stop',id:request.session.id})
  owner(reply(paired.session,'continue'))
  assert.deepEqual(await remote,{decision:'continue'})
})

test('a Mac USB recheck keeps phone trust manual and binds its optional desktop to the original request',async t=>{
  const {hub,sessions,pair}=open(t)
  const self=pair(),other=pair()
  const prompt={kind:'manual',nativeStep:true,message:'If your iPhone asks whether to trust this computer, review the request there.'}
  for(const platform of ['macos','windows']){
    hub.hostPlatform=platform
    const outcome=worker(hub,prompt),{session}=await sessions.ask(self,input())
    const {id}=session.agent.handoff
    const exact=sessions.handle(self,status(session)).session.agent.handoff
    assert.equal(exact.kind,'manual')
    assert.equal(exact.action,undefined)
    if(platform==='macos') assert.match(exact.message,/If your Mac.*USB accessory.*If your iPhone.*trust/)
    else assert.equal(exact.message,prompt.message)
    assert.equal(sessions.handoffs.manualScreen(self,'mac',id),platform==='macos')
    assert.equal(sessions.handoffs.manualScreen(other,'mac',id),false)
    assert.throws(()=>sessions.handle(self,reply(session,'approve')),{status:400})
    assert.deepEqual(sessions.handle(self,reply(session,'continue')),{ok:true})
    assert.deepEqual(await outcome,{decision:'continue'})
    assert.equal(sessions.handoffs.manualScreen(self,'mac',id),false)
  }
})

test('a desktop request bound to a native manual step requires the exact sender, host and live request',async t=>{
  const {hub,sessions,pair}=open(t)
  const self=pair(),other=pair(),target=pair('owner','windows')
  const service=hub.assistance=new Assistance(hub,()=>assert.fail('unexpected adapter call'))
  const prompt={kind:'manual',nativeStep:true,message:'Check the open window on your Mac.'}
  const outcome=worker(hub,prompt),{session}=await sessions.ask(self,input())
  const handoffId=session.agent.handoff.id
  const request=(sender=self,host='mac',marker=handoffId)=>service.handle(sender,{op:'request',target:host,handoffId:marker})
  const resume=()=>sessions.handle(self,reply(session,'continue'))
  await assert.rejects(request(),{status:403})
  await service.handle('mac',{op:'access',accountId:'owner',allow:true})
  await service.handle(target,{op:'host',enabled:true,instance:randomUUID()})
  const wrongKind=worker(hub,manual('mac')),{session:computer}=await sessions.ask(self,input())
  const parallel=worker(hub,prompt),{session:another}=await sessions.ask(other,input())
  const phone=worker(hub,{...prompt,message:'Check the open window on your iPhone.'})
  const {session:mobile}=await sessions.ask(self,input())
  assert.equal(sessions.handoffs.manualScreen(self,'mac',handoffId),true)
  assert.equal(sessions.handoffs.manualScreen(self,target,handoffId),false)
  assert.equal(sessions.handoffs.screenMode(other,'mac'),'manual')
  await assert.rejects(request(other),{status:409})
  await assert.rejects(request(self,target),{status:409})
  await assert.rejects(request(self,'mac',computer.agent.handoff.id),{status:409})
  await assert.rejects(request(self,'mac',mobile.agent.handoff.id),{status:409})
  await assert.rejects(request(self,'mac',randomUUID()),{status:409})
  assert.equal(service.session,null)
  assert.equal(sessions.handle(self,status(session)).session.agent.handoff.id,handoffId)
  const {session:{id}}=await request()
  assert.throws(resume,{status:409})
  await service.handle('mac',{op:'approve',id,agent:true,automation:true,terminal:true})
  const live=()=>service.status(self).session
  assert.equal(live().manual,true)
  assert.equal(live().agent,false)
  assert.equal(live().automation,false)
  assert.equal(live().terminalV1,undefined)
  await assert.rejects(service.handle(self,{op:'plan',id,text:'Press tab'}),{status:403})
  assert.deepEqual(resume(),{ok:true})
  assert.deepEqual(await outcome,{decision:'continue'})
  assert.equal(live().id,id)
  assert.equal(live().manual,true)
  await service.handle(self,{op:'stop',id})
  await assert.rejects(request(),{status:409})
  assert.equal(service.session,null)
  sessions.handle(self,reply(computer,'continue'))
  sessions.handle(other,reply(another,'continue'))
  sessions.handle(self,reply(mobile,'continue'))
  assert.deepEqual(await wrongKind,{decision:'continue'})
  assert.deepEqual(await parallel,{decision:'continue'})
  assert.deepEqual(await phone,{decision:'continue'})
})

test('manual handback keeps the viewer connected, withdraws automated steps and waits for in-flight input',async t=>{
  const {hub,sessions,pair}=open(t)
  const self=pair(),finish=Promise.withResolvers()
  const service=hub.assistance=new Assistance(hub,command=>{
    if(command.op==='frame') return {ok:true,image:'data:image/jpeg;base64,TEST'}
    assert.equal(command.op,'key')
    return finish.promise
  })
  await service.handle('mac',{op:'access',accountId:'owner',allow:true})
  const {session:{id}}=await service.handle(self,{op:'request',target:'mac'})
  await service.handle('mac',{op:'approve',id,agent:true})
  const send=(op,params)=>service.handle(self,{op,id,target:'mac',...params})
  await send('frame')
  const {plan}=await send('plan',{text:'Press tab'})
  const outcome=worker(hub,manual('mac')),{session}=await sessions.ask(self,input())
  const live=()=>service.status(self).session
  assert.equal(live().manual,true)
  assert.equal(live().agent,false)
  await assert.rejects(send('run',{plan}),{status:403})
  const writing=send('input',{input:{op:'key',key:'tab'}})
  const resume=()=>sessions.handle(self,reply(session,'continue'))
  assert.throws(resume,{status:409})
  finish.resolve({ok:true})
  await writing
  assert.deepEqual(resume(),{ok:true})
  assert.deepEqual(await outcome,{decision:'continue'})
  await yieldLoop()
  assert.equal(sessions.handle(self,status(session)).session.state,'complete')
  assert.equal(live().id,id)
  assert.equal(live().manual,true)
  await assert.rejects(send('plan',{text:'Press tab'}),{status:403})
  await send('stop')
})

test('computer review refuses sensitive instructions, elevated work and supplied machine or action labels',async t=>{
  const {hub,sessions}=open(t)
  const unsafe=['Read the 6-digit code','Type the password','Disable security checks','Change privacy settings',
    'Launch Terminal','Open PowerShell','Run a shell script','Open the command prompt','Run sudo','Start iTerm2',
    'Grant disk access','Sign‑in to the account','Paste a recovery key','Type the pass phrase',
    'Use the verification link','Verify your identity','Finish the CAPTCHA','Solve reCAPTCHA','Share the API key',
    'Enter 123456','Read the one-time token','Use two-factor authentication','Use your ＰＩＮ','Type your pass\u200bword']
  for(const invalid of [...unsafe.map(message=>({message})),{machine:'Incorrect'},{action:'Run'},{origin:'Injected'},
    {machineId:null},{website:'https://example.com/'},{message:'A'.repeat(1001)}]){
    const outcome=worker(hub,{...manual('mac'),...invalid})
    const {session}=await sessions.ask('mac',input())
    assert.equal((await outcome).status,400)
    assert.equal(session.agent.handoff,undefined)
    safe(hub.data)
  }
})

test('computer review is limited to an online original device with unchanged ownership and identity',async t=>{
  const {hub,sessions,pair,handle}=open(t)
  const member=hub.manage({op:'create',name:'Member'}).account.id,shared=pair(member,'windows')
  hub.share(shared,{deviceId:shared,accountId:'owner',capabilities:['note']})
  const web=pair(),offline=pair('owner','linux')
  hub.seen.delete(offline)
  for(const [target,machineId,code] of [[shared,shared,403],[web,web,403],['mac',web,403],[offline,offline,409]]){
    const outcome=worker(hub,manual(machineId))
    const {session}=await sessions.ask('mac',{...input(),target})
    assert.equal((await outcome).status,code)
    assert.equal(session.agent.handoff,undefined)
  }
  for(const change of ['offline','replace','account','unpair','original','reroute']){
    const target=pair('owner','windows')
    const outcome=worker(hub,manual(target)),{session}=await sessions.ask('mac',{...input(),target})
    assert.equal(session.agent.handoff.kind,'computer')
    if(change==='offline') hub.seen.delete(target)
    if(change==='replace') hub.data.devices=hub.data.devices.map(d=>d.id===target?{...d}:d)
    if(change==='account') hub.clipOwner(target).accountId=member
    if(change==='unpair') hub.unpair(target)
    if(change==='original') sessions.rows[0].requestedTarget='mac'
    if(change==='reroute') sessions.rows[0].target='mac'
    assert.throws(()=>handle(reply(session,'continue')),{status:409})
    assert.equal((await outcome).status,409)
    if(change==='offline') hub.seen.set(target,Date.now())
    assert.equal(handle(status(session)).session.agent.handoff,undefined)
    assert.throws(()=>handle(reply(session,'continue')),{status:409})
    await yieldLoop()
  }
})

test('only the configuring owner on an interactive turn may request or answer',async t=>{
  const {hub,sessions,pair}=open(t)
  const member=pair(hub.manage({op:'create',name:'Member'}).account.id)
  await assert.rejects(sessions.ask(member,input()),{status:403})
  for(const [self,scheduled] of [[pair('owner','web',false)],[pair('owner','windows')],['mac',{id:randomUUID(),name:'Scheduled'}]]){
    const outcome=worker(hub)
    const {session}=await sessions.ask(self,input(),scheduled)
    assert.equal((await outcome).status,403)
    assert.equal(session.agent.handoff,undefined)
  }
  const self=pair(),other=pair()
  const outcome=worker(hub),{session}=await sessions.ask(self,input())
  const response=reply(session,'answer',{answer:'Blue'})
  for(const sender of [member,other,'mac']){
    assert.throws(()=>sessions.handle(sender,status(session)),{status:404})
    assert.throws(()=>sessions.handle(sender,response),{status:404})
  }
  hub.unpair(self)
  assert.equal((await outcome).status,409)
  assert.throws(()=>sessions.handle(self,response),{status:401})
})

test('a changed provider revision, revoked client, replaced sender, stale turn or missing target cancels permanently',async t=>{
  const {hub,sessions,pair}=open(t)
  for(const change of ['revision','grant','sender','turn','machine']){
    const self=pair(),device=pair('owner','windows')
    const outcome=worker(hub),{session}=await sessions.ask(self,{...input(),target:device})
    const row=sessions.rows[0],sender=hub.clipOwner(self)
    const revision=hub.agent.revision,can=hub.agent.canConfigure
    if(change==='revision') hub.agent.revision=randomUUID()
    if(change==='grant') hub.agent.canConfigure=()=>false
    if(change==='sender') hub.data.devices=hub.data.devices.map(d=>d===sender?{...d}:d)
    if(change==='turn') sessions.rows.unshift({...row,turnId:randomUUID(),state:'complete'})
    if(change==='machine') hub.unpair(device)
    hub.save()
    hub.agent.revision=revision
    hub.agent.canConfigure=can
    assert.equal((await outcome).status,409)
    assert.throws(()=>sessions.handle(self,reply(session,'decline')),{status:409})
    assert.equal(sessions.handle(self,status(session)).session.agent.handoff,undefined)
  }
})

const followUp=turn=>({...input(),text:'Can you check what is connected?',chatId:turn.chatId,steer:true,
  previousTurnId:turn.turnId,previousHandoffId:turn.agent.handoff.id})

test('a manual follow-up interrupts exactly its waiting turn, never answers it and is safe to retry',async t=>{
  const {hub,sessions,handle,pair}=open(t)
  const prompt={kind:'manual',nativeStep:true,message:'Check whether synthetic-marker appears on your phone.'}
  const outcome=worker(hub,prompt)
  const {session}=await sessions.ask('mac',input())
  assert.equal(session.agent.handoff.kind,'manual')
  const next=followUp(session),runs=[]
  hub.agent.run=async(self,request)=>{
    runs.push(request)
    return {reply:'Checking the device.'}
  }
  for(const change of [{steer:false},{background:false},{agent:false},{previousTurnId:undefined},{previousHandoffId:null}])
    await assert.rejects(sessions.ask('mac',{...next,...change}),{status:400})
  for(const change of [{previousTurnId:randomUUID()},{previousHandoffId:randomUUID()},
    {chatId:randomUUID()},{target:pair('owner','windows')}]){
    await assert.rejects(sessions.ask('mac',{...next,...change}),{status:409})
    assert.equal(handle(status(session)).session.agent.handoff.id,next.previousHandoffId)
  }
  assert.equal(runs.length,0)
  const result=await sessions.ask('mac',next)
  assert.equal(result.session.turnId,next.turnId)
  assert.equal(result.reply,'Checking the device.')
  assert.equal((await outcome).status,409)
  assert.equal(handle(status(session)).session.state,'stopped')
  assert.throws(()=>handle(reply(session,'continue')),{status:409})
  assert.throws(()=>handle(reply(session,'decline')),{status:409})
  assert.equal((await sessions.ask('mac',next)).reply,result.reply)
  for(const change of [{previousHandoffId:randomUUID()},{previousTurnId:randomUUID()},{previousHandoffId:undefined}])
    await assert.rejects(sessions.ask('mac',{...next,...change}),{status:409})
  assert.equal(runs.length,1)
  assert.equal(runs[0].text,next.text)
  assert.ok(runs[0].context.includes(prompt.message))
  assert.match(runs[0].context,/No approval or completion was recorded/)
  safe([hub.state('mac'),hub.data,readFileSync(hub.file,'utf8')])
})

test('a manual follow-up cannot consume a question, approval, browser or screen handback',async t=>{
  const {hub,sessions,handle}=open(t)
  for(const [prompt,decision] of [[{...question,nativeStep:true},'answer'],
    [{kind:'approval',nativeStep:true,message:'Review this device action.',action:'Install the app.'},'approve'],
    [{kind:'browser',message:'Review the open page.'},'continue'],[manual('mac'),'continue']]){
    const outcome=worker(hub,prompt)
    const {session}=await sessions.ask('mac',input())
    assert.equal(session.agent.handoff.kind,prompt.kind)
    await assert.rejects(sessions.ask('mac',followUp(session)),{status:409})
    const answer=decision==='answer'?{answer:'Blue'}:{}
    assert.deepEqual(handle(reply(session,decision,answer)),{ok:true})
    assert.deepEqual(await outcome,{decision,...answer})
    await yieldLoop()
  }
})

test('Stop, steering, caller abort and shutdown release the pending promise without resubmission',async t=>{
  const {hub,sessions,handle}=open(t)
  for(const mode of ['stop','steer','abort','close']){
    const controller=new AbortController(),outcome=worker(hub,question,controller.signal)
    const {session}=await sessions.ask('mac',input())
    const row=sessions.rows[0]
    if(mode==='stop') handle({...status(session),op:'stop'})
    if(mode==='steer'){
      const next=await sessions.ask('mac',{...input(),chatId:session.chatId,steer:true,previousTurnId:session.turnId,text:'Steer'})
      assert.equal(next.reply,'Replacement')
    }
    if(mode==='abort') controller.abort()
    if(mode==='close') sessions.close()
    assert.equal((await outcome).status,409)
    assert(!sessions.handoffs.has(row))
    assert.throws(()=>handle(reply(session,'decline')),{status:409})
    await yieldLoop()
    assert.equal(sessions.active.size,0)
  }
})

test('request text and detail fields are bounded and plain, with no automatic secret collection',async t=>{
  const {hub,sessions}=open(t)
  for(const invalid of [{kind:'unsupported'},{message:''},{message:'What is your password?'},{message:'\0'},
    {message:'m'.repeat(1001)},{origin:'a'.repeat(301)},{machine:'m'.repeat(101)},
    {action:'a'.repeat(501)},{origin:'\nA'},{action:[]}]){
    const outcome=worker(hub,{...question,...invalid})
    const {session}=await sessions.ask('mac',input())
    assert.equal((await outcome).status,400)
    assert.equal(session.agent.handoff,undefined)
  }
})

test('the encrypted workspace can send a manual follow-up only as the original Luma chat owner',async t=>{
  const f=await fixture()
  t.after(f.close)
  const {hub}=f
  hub.sessions.grace=1
  hub.ai.agentModel=()=>model
  const owner=await f.pair('owner','web')
  const outcome=worker(hub,{kind:'manual',nativeStep:true,message:'Check synthetic-marker on the phone.'})
  const mode={modelFirst:true,luma:true}
  const {session}=await owner.call('ask',{...input(),...mode})
  const next={...followUp(session),...mode,text:'Steer'}
  await assert.rejects(hub.sessions.ask('mac',next),{status:409})
  await assert.rejects(owner.call('ask',{...next,luma:false}),{status:409})
  const result=await owner.call('ask',next)
  assert.equal(result.reply,'Replacement')
  assert.equal(result.session.chatId,session.chatId)
  assert.equal((await outcome).status,409)
  safe([f.wire,hub.data,await owner.call('state'),result])
})

test('an encrypted owner workspace can request the details and send one response',async t=>{
  const f=await fixture()
  t.after(f.close)
  const {hub}=f
  hub.sessions.grace=1
  hub.ai.agentModel=()=>model
  const owner=await f.pair('owner','web'),outcome=worker(hub)
  const {session}=await owner.call('ask',input())
  const read=await owner.call('sessions',status(session))
  assert.equal(read.session.agent.handoff.message,question.message)
  const response=reply(session,'answer',{answer:'answer-marker'})
  assert.deepEqual(await owner.call('sessions',response),{ok:true})
  assert.deepEqual(await outcome,{decision:'answer',answer:'answer-marker'})
  await assert.rejects(owner.call('sessions',response),{status:409})
  const persisted=JSON.parse(readFileSync(hub.file,'utf8'))
  const history=persisted.devices.find(d=>d.id===owner.id).history
  assert(history.length && history.every(r=>Object.keys(r).sort().join(',')==='id,until'))
  safe([f.wire,persisted,hub.data,await owner.call('state'),session])
})

test('only an exact, current public tab takeover may keep an approved manual screen through handback',async t=>{
  const {hub,sessions,pair}=open(t)
  const self=pair(),handle=data=>sessions.handle(self,data)
  const service=hub.assistance=new Assistance(hub,()=>assert.fail('no actual screen'))
  const access=allow=>service.handle('mac',{op:'access',accountId:'owner',allow})
  await access(true)
  let unchanged=true
  const item={kind:'browser',origin:'https://example.com',message:'Use the current tab',machine:'Desk',
    liveTab:'b1',action:'Continue on this machine'}
  for(const eligible of [false,true]){
    const pending=worker(hub,{...item,...(eligible?{screenCheck:()=>unchanged}:{})})
    const {session}=await sessions.ask(self,input())
    const exact=()=>handle(status(session)).session.agent.handoff
    assert.equal(exact().canRequestScreen,eligible?true:undefined)
    assert.equal(exact().screenCheck,undefined)
    if(!eligible) await assert.rejects(service.handle(self,{op:'request',target:'mac'}),{status:403})
    if(eligible){
      await access(false)
      assert.equal(exact().canRequestScreen,undefined)
      await access(true)
      const {session:{id}}=await service.handle(self,{op:'request',target:'mac'})
      assert.throws(()=>handle(reply(session,'continue')),{status:409})
      await service.handle('mac',{op:'approve',id,agent:true,automation:true})
      assert.equal(service.session.manual,true)
      assert.equal(service.session.agent,false)
      await assert.rejects(service.handle(self,{op:'plan',text:'Press tab',id}),{status:403})
    }
    handle(reply(session,'continue'))
    assert.equal((await pending).decision,'continue')
    await yieldLoop()
    if(eligible){
      const {id}=service.status(self).session
      assert.equal(service.status(self).session.manual,true)
      const next=worker(hub,{...item,screenCheck:()=>unchanged})
      const request=(await sessions.ask(self,input())).session
      assert.equal(service.status(self).session.id,id)
      unchanged=false
      assert.equal(handle(status(request)).session.agent.handoff.canRequestScreen,undefined)
      assert.equal(service.status(self).session,null)
      await assert.rejects(service.handle(self,{op:'heartbeat',target:'mac',id}),{status:403})
      handle(reply(request,'continue'))
      assert.equal((await next).decision,'continue')
    }
  }
})

const browserPrompt={kind:'browser',liveTab:'b1',browserMode:'background',
  origin:'https://example.com',machine:'Computer',action:'Use tab b1',message:'Your turn.'}
test('a consequential browser proposal needs an assessment, shown only on the exact approval',async t=>{
  const {hub,sessions,handle}=open(t)
  const proposal={...browserPrompt,kind:'approval',action:'Click button “Delete project”'}
  for(const extra of [
    {},{browserMode:undefined},{action:'Click button “Continue”',impact:'Would notify people'},
    {action:'Click button “Empty‑trash”'},{impact:'Private details',alternative:'Share password'},
    {impact:'',alternative:'Keep it'}
  ]){
    const rejected=worker(hub,{...proposal,...extra})
    await sessions.ask('mac',input())
    assert.equal((await rejected).status,400)
  }
  const assessment={impact:'This would permanently delete the synthetic-marker project.',alternative:'Archive it instead.'}
  const outcome=worker(hub,{...proposal,...assessment})
  const {session:turn}=await sessions.ask('mac',input())
  safe([turn,hub.state('mac')])
  const prompt=handle(status(turn)).session.agent.handoff
  assert.equal(prompt.impact,assessment.impact)
  assert.equal(prompt.alternative,assessment.alternative)
  handle(reply(turn,'decline'))
  assert.equal((await outcome).status,409)
})

test('a browser gesture stays with one paused owner, consumes its view once and never races a handback',async t=>{
  const {hub,sessions,handle,pair}=open(t)
  const ref=randomUUID(),wait=Promise.withResolvers(),calls=[]
  const outcome=worker(hub,{...browserPrompt,surface:async command=>{
    calls.push(command)
    if(command.op==='click') await wait.promise
    return {text:'synthetic-marker',controls:[{ref,op:'click'}]}
  }})
  const {session:turn}=await sessions.ask('mac',input())
  const handoffId=turn.agent.handoff.id
  const request={...status(turn),op:'browserSurface',handoffId,input:{op:'inspect'}}
  assert.equal(handle(status(turn)).session.agent.handoff.canControl,true)
  assert.throws(()=>sessions.handle(pair(),request),{status:404})
  await assert.rejects(handle({...request,handoffId:randomUUID()}),{status:409})
  assert.throws(()=>handle({...request,extra:true}),{status:400})
  const first=await handle(request)
  const {viewId}=await handle(request)
  const click={...request,input:{op:'click',viewId,ref}}
  await assert.rejects(handle({...click,input:{...click.input,viewId:first.viewId}}),{status:409})
  await assert.rejects(handle({...click,input:{...click.input,extra:true}}),{status:400})
  await assert.rejects(handle({...click,input:{op:'fill',viewId,ref,value:'wrong control'}}),{status:400})
  const active=handle(click)
  assert.throws(()=>handle(reply(turn,'continue')),{status:409})
  await assert.rejects(handle(click),{status:409})
  wait.resolve()
  await active
  await assert.rejects(handle(click),{status:409})
  assert.deepEqual(calls,[{op:'inspect'},{op:'inspect'},{op:'click',ref}])
  safe([hub.state('mac'),handle(status(turn))])
  handle(reply(turn,'continue'))
  assert.deepEqual(await outcome,{decision:'continue'})
  await assert.rejects(handle(request),{status:409})
})
