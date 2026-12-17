// Disposable hub, encrypted task envelopes and an in-memory relay. Discovery,
// provider calls, native workers and the connector are all synthetic.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Assistance} from '../hub/assist.js'
import {fixture} from './cloud-fixture.js'
import {ProviderError} from '../hub/providers.js'
import {releaseTag} from '../web/release.js'

globalThis.location={origin:'https://example.invalid'}
const {exchange}=await import('../site/public/workspace-pools.js')
delete globalThis.location

const endpoint='http://127.0.0.1:8100/privateFixture'
const ask=()=>({agent:true,target:'mac',chatId:randomUUID(),turnId:randomUUID(),text:'Compute the difference'})
const accept=(revision,extra={})=>({op:'set',revision,enabled:true,provider:'worker:codex',
  tools:['math.calculate'],autoSteps:true,maxSteps:8,consent:true,workerConsent:true,...extra})
const step=(tool,input={},answer='')=>({text:JSON.stringify({tool,input:JSON.stringify(input),answer}),
  usage:{input:17,output:4,cached:3}})
const finish=answer=>step('finish',{},answer)
const probe=({revision,provider})=>({op:'check',provider,revision,consent:true})
const denied={status:403},stale={status:409}
async function setup(t){
  const f=await fixture()
  t.after(f.close)
  const {hub}=f,agent=hub.agent,calls=[],choices=[],unexpected=[]
  const fail=async()=>{unexpected.push('Unexpected model call');throw Error('Offline')}
  t.after(()=>assert.deepEqual(unexpected,[]))
  Object.assign(hub.ai,{
    settings:async()=>({configs:{}}),agentCompletion:fail,
    discoverServers:async()=>({servers:[{name:'Fixture',port:8100,endpoint}],providers:[]})
  })
  Object.assign(agent,{
    scanApps:async()=>[{name:'Fixture',detected:true,path:'/privateFixture/app'}],
    scanCLI:async()=>[],cli:fail,
    scanWorkers:async()=>['codex','claude'].map(id=>({kind:'worker',id:'worker:'+id,name:id+' agent',
      detail:'Private workspace',external:true,detected:true,available:id==='codex',path:'/privateFixture/worker'})),
    worker:async(id,prompt,signal)=>{
      calls.push({id,task:JSON.parse(prompt.user),signal})
      const next=choices.shift()
      return typeof next==='function'?next():next||fail()
    },
    fetcher:async(url,options)=>{
      assert.equal(url,endpoint)
      const {method,id}=JSON.parse(options.body)
      if(method==='notifications/initialized') return new Response(null,{status:202})
      const tool={name:'lookup',description:'privateFixture instructions',annotations:{readOnlyHint:true},
        inputSchema:{type:'object',properties:{privateFixtureField:{type:'string'}}}}
      if(!['initialize','tools/list'].includes(method)) unexpected.push(method)
      const result=method==='initialize'?{protocolVersion:'2025-11-25',capabilities:{tools:{}}}:{tools:[tool]}
      return Response.json({jsonrpc:'2.0',id,result})
    }
  })
  const owner=await f.pair('owner','web','Studio')
  const settings=data=>owner.call('agent',data)
  return {...f,owner,agent,settings,calls,choices}
}

async function savedChat(t){
  const f=await setup(t)
  const {settings,owner,choices}=f
  const {revision}=await settings(accept((await settings({op:'describe'})).revision,{tools:['files.write']}))
  const input=ask(),name='result.txt',text='Saved answer'
  choices.push(step('files.write',{name,text}),finish('Done'))
  const {session}=await owner.call('ask',input)
  assert.equal(session.state,'complete')
  const files={op:'files',chatId:input.chatId},read={...files,op:'read',name}
  return {...f,session,revision,files,read,text}
}

test('interactive chat passes every request to the selected agent before choosing any action',async t=>{
  const {owner,calls,choices,hub,settings}=await setup(t)
  await settings(accept((await settings({op:'describe'})).revision))
  hub.readTmux=async({countOnly,filter})=>{
    assert(countOnly)
    assert.equal(filter,'all')
    return {inventory:{total:2,attached:1,checkedAt:new Date().toISOString()}}
  }
  choices.push(step('sessions.list'))
  const send=text=>owner.call('ask',{...ask(),text,modelFirst:true})
  const answer=await send('list my tmux')
  assert.equal(answer.tmux?.total,2,answer.reply)
  assert(calls[0].task.availableTools.some(([id])=>id==='sessions.list'))
  for(const text of ['Set a timer for 5 minutes','Calculate 4 + 3','Every Monday at 8 am, remind me to water the plants','List tmux sessions','Open Safari']){
    choices.push(finish('Model response'))
    const result=await send(text)
    assert.equal(result.reply,'Model response')
    assert.equal(calls.at(-1).task.goal,text)
  }
  assert.equal(calls.length,6)
  assert.equal(hub.data.jobs.length,0)
})

test('long chat prompts reach the selected provider unchanged through web and native relay routes',async t=>{
  const {owner,calls,choices,settings,send,wire,hub,origin,token}=await setup(t)
  await settings(accept((await settings({op:'describe'})).revision))
  const text='Summarize this draft.\n'+('長い内容'.repeat(4000))+'\nLast line of the draft.'
  const input=()=>({...ask(),text,modelFirst:true})
  choices.push(finish('Received all of it.'),finish('Received all of it.'),finish('Received all of it.'))
  const web=(await exchange(owner.peer,'ask',input(),undefined,send)).data
  const native=await owner.call('ask',input())
  const local=await fetch(origin+'/v1/ask',{method:'POST',headers:{
    authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(input())}).then(res=>res.json())
  for(const reply of [web,native,local]) assert.equal(reply.reply,'Received all of it.')
  assert.equal(calls.length,3)
  for(const call of calls) assert.equal(call.task.goal===text,true)
  assert.equal(wire.filter(message=>message.op==='chatMessage').length,2)
  assert.equal(hub.sessions.rows.some(row=>row.text===text),true)
})

test('interactive chat without a configured model gives setup instructions, never executes a command',async t=>{
  const {owner,hub}=await setup(t)
  const answer=await owner.call('ask',{...ask(),agent:false,text:'Note do not save this',modelFirst:true})
  assert.match(answer.reply,/Luma intelligence/)
  assert.equal(hub.data.notes.length,0)
})

test('Chat and Agent can request an empty session only on the selected owner machine and cannot smuggle another operation',async t=>{
  const {owner,hub,pair,calls,choices,settings}=await setup(t)
  const desktop=await pair('owner','linux','Studio Linux')
  await settings(accept((await settings({op:'describe'})).revision))
  const forwarded=[]
  hub.assistance.relay.direct=async(self,target,request,signal)=>{
    assert.equal(self,owner.id)
    assert.equal(target,desktop.id)
    assert(!signal.aborted)
    forwarded.push(request)
    return {ok:true,name:request.name||'generated'}
  }
  const fresh=agent=>({...ask(),text:'Start a fresh tmux on my chosen computer',agent,target:desktop.id,modelFirst:true})
  const request=fresh(true)
  choices.push(step('sessions.create',{name:'Writing-1'}))
  for(let retry=0;retry<2;retry++){
    const result=await owner.call('ask',request)
    assert.equal(result.tmux?.created,true,result.reply)
    assert.equal(result.session.state,'complete')
    assert.equal(result.session.target,desktop.id)
    assert(!JSON.stringify(result).includes('Writing-1'))
  }
  assert.equal(calls.length,1)
  assert(calls[0].task.availableTools.some(([id])=>id==='sessions.create'))
  assert.deepEqual(forwarded,[{op:'sessionManage',action:'create',name:'Writing-1'}])
  choices.push(step('sessions.create',{name:'hello',command:'anything'}),finish('No action'))
  const blocked=await owner.call('ask',fresh(true))
  assert.equal(blocked.session.state,'failed')
  assert.equal(forwarded.length,1)
  hub.ai.enabled=()=>true
  const names=['','bad name']
  hub.think=async query=>{
    assert(query.modelFirst && query.capabilities.includes('tmux_create'))
    return {action:'tmux_create',value:names.shift(),reply:''}
  }
  const created=await owner.call('ask',fresh(false))
  assert.equal(created.tmux?.created,true,created.reply)
  assert.equal((await owner.call('ask',fresh(false))).session.state,'failed')
  assert.equal(forwarded.length,2)
  assert.deepEqual(forwarded[1],{op:'sessionManage',action:'create',name:''})
  assert.equal(hub.data.jobs.length,0)
})

test('linked owners can reopen their own earlier Agent files with Agent disabled',async t=>{
  const {hub,owner,pair,settings,session,revision,files,read,text}=await savedChat(t)
  assert.equal(session.hadAgent,true)
  const second=await pair('owner','web')
  const member=await pair(hub.manage({op:'create',name:'Guest'}).account.id,'web')
  await settings({op:'set',enabled:false,revision})
  const ordinary=async chatId=>(await owner.call('ask',{...ask(),chatId,text:'Hello',agent:false})).session
  const other=await ordinary(randomUUID())
  assert.equal(other.hadAgent,undefined)
  const followUp=await ordinary(session.chatId)
  assert.equal(followUp.hadAgent,true)
  assert.equal(followUp.agent,undefined)
  assert.equal((await owner.call('state')).chatSessions.find(s=>s.chatId===session.chatId).hadAgent,true)
  assert.deepEqual((await second.call('state')).chatSessions,[])
  assert.deepEqual((await settings(files)).files,session.agent.files)
  const [file]=session.agent.files
  assert.deepEqual(await settings(read),{name:file.name,sha256:file.sha256,text})
  for(const command of [files,read]){
    await assert.rejects(settings({...command,chatId:other.chatId}),{status:404})
    await assert.rejects(second.call('agent',command),{status:404})
    await assert.rejects(member.call('agent',command),denied)
  }
})

for(const change of ['chat replaced','pairing expired','sender removed','Agent disabled','same chat updated']){
  test('pending Chat file list and read when '+change,{timeout:5000},async t=>{
    const {hub,owner,agent,choices,session,files,read,text}=await savedChat(t)
    const release=Promise.withResolvers()
    const waiting=[files,read].map(({op})=>{
      const entered=Promise.withResolvers(),original=agent.tools[op]
      agent.tools[op]=async(...args)=>{
        agent.tools[op]=original
        const value=await original(...args)
        entered.resolve()
        await release.promise
        return value
      }
      return entered.promise
    })
    const request=data=>agent.handle(owner.id,data)
    const pending=Promise.allSettled([request(files),request(read)])
    try{
      await Promise.all(waiting)
      if(change==='chat replaced'){
        await hub.sessions.handle(owner.id,{op:'forget',chatId:session.chatId})
        choices.push(finish('Done'))
        await hub.sessions.ask(owner.id,{...ask(),chatId:session.chatId})
        assert.deepEqual((await request(files)).files,[])
      }else if(change==='same chat updated'){
        await hub.sessions.ask(owner.id,{...ask(),chatId:session.chatId,text:'Hello',agent:false})
      }else if(change==='pairing expired') hub.clipOwner(owner.id).expiresAt=new Date(0).toISOString()
      else if(change==='sender removed') hub.unpair(owner.id)
      else await agent.handle('mac',{op:'set',enabled:false})
    }finally{release.resolve()}
    const results=await pending
    if(change==='Agent disabled'||change==='same chat updated'){
      assert.deepEqual(results[0].value?.files,session.agent.files)
      assert.equal(results[1].value?.text,text)
    }else{
      const status=change==='chat replaced'?404:change==='sender removed'?401:403
      for(const result of results) assert.equal(result.reason?.status,status)
      if(change!=='chat replaced'){
        for(const command of [files,read]) await assert.rejects(request(command),{status})
      }
    }
  })
}

test('only a current owner web pairing over task sync can configure Agent remotely',async t=>{
  const {hub,owner,pair,agent,settings}=await setup(t)
  const member=hub.manage({op:'create',name:'Guest'}).account
  const memberWeb=await pair(member.id,'web'),native=await pair('owner','windows')
  const invite=hub.createInvite('owner')
  invite.browser=true
  const direct=hub.pair({code:invite.code,name:'Local browser',platform:'web',capabilities:[]},true).deviceId
  assert.equal((await owner.call('state')).agent.canConfigure,true)
  assert.equal((await native.call('state')).agent.canConfigure,false)
  assert.equal(hub.state(direct).agent.canConfigure,false)
  assert.equal((await memberWeb.call('state')).agent,undefined)
  const {revision}=await settings({op:'describe'})
  assert.equal((await owner.call('state')).agent.revision,revision)
  assert.equal((await native.call('state')).agent.revision,undefined)
  for(const data of [{op:'describe'},{op:'scan'},accept(revision),{op:'set',enabled:false,revision},probe({revision,provider:'current'})]){
    const extra={...data,self:owner.id,accountId:'owner',platform:'web',canConfigure:true}
    for(const peer of [memberWeb,native]) await assert.rejects(peer.call('agent',extra),denied)
    await assert.rejects(agent.handle(direct,extra),denied)
  }
  await assert.rejects(memberWeb.call('ask',ask()),denied)
  hub.clipOwner(owner.id).expiresAt=new Date(0).toISOString()
  await assert.rejects(agent.handle(owner.id,accept(revision)),denied)
  await assert.rejects(settings({op:'scan'}))
  assert.equal(hub.data.agentSettings,undefined)
})

test('a connection check requires an enabled saved selection, current revision and explicit consent',async t=>{
  const {settings,agent,calls,hub}=await setup(t)
  const before=await settings({op:'describe'})
  assert.equal(before.canCheck,true)
  const saved=await settings(accept(before.revision))
  const input=probe(saved)
  for(const invalid of [{consent:undefined},{consent:1},{consent:false},{text:'other'},{chatId:randomUUID()},{tools:[]}]){
    await assert.rejects(settings({...input,...invalid}),{status:400})
  }
  for(const other of [{revision:before.revision},{revision:undefined},{provider:'worker:claude'},{provider:'current'}])
    await assert.rejects(settings({...input,...other}),stale)
  hub.thinking=true
  await assert.rejects(agent.handle('mac',input),{status:429})
  hub.thinking=false
  const off=await settings({op:'set',enabled:false,revision:saved.revision})
  await assert.rejects(settings(probe(off)),stale)
  assert.equal(calls.length,0)
  assert.equal(hub.data.usage.owner?.total.requests||0,0)
})

test('the linked owner can check the model once without sending chat context or acting on its reply',async t=>{
  const {settings,owner,hub,agent,calls,choices}=await setup(t)
  const saved=await settings(accept((await settings({op:'describe'})).revision))
  const original=structuredClone(hub.data.agentSettings)
  const marker='privateFixtureSensitive'
  choices.push(finish(marker),step('machines.act',{command:marker}),{text:marker})
  const success=await settings(probe(saved))
  assert.equal(success.ok,true)
  assert.equal(success.provider,saved.provider)
  assert.equal(success.revision,saved.revision)
  assert.ok(Number.isInteger(success.elapsedMs) && success.elapsedMs>=0)
  assert.equal(success.usage.calls,1)
  assert.equal(success.usage.requests,1)
  assert.equal(success.usage.input,17)
  assert.equal(success.usage.output,4)
  assert.equal(success.usage.cached,3)
  assert.equal(success.usage.unpriced,1)
  assert.equal(calls.length,1)
  const {metrics}=await owner.call('state')
  assert.equal(metrics.sessions.length,1)
  assert.equal(metrics.sessions[0].here,true)
  assert.equal(metrics.sessions[0].category,'Provider check')
  assert.equal(metrics.total.calls,1)
  const action=await agent.handle('mac',probe(saved))
  const malformed=await settings(probe(saved))
  for(const result of [action,malformed]){
    assert.equal(result.ok,false)
    assert.match(result.message,/format/)
  }
  assert.deepEqual(hub.data.agentSettings,original)
  assert.equal(hub.data.jobs.length,0)
  assert.equal(hub.sessions.rows.length,0)
  assert.equal(calls.length,3)
  for(const c of calls){
    assert.equal(c.id,saved.provider)
    assert.deepEqual(c.task,{goal:'Finish now with the answer Ready.',availableTools:[]})
  }
  assert.ok(!JSON.stringify([hub.data.usage,success,action,malformed]).includes(marker))
})

test('provider errors expose only actionable fixed messages, with measured charges retained',async t=>{
  const {settings,choices,calls}=await setup(t)
  const saved=await settings(accept((await settings({op:'describe'})).revision))
  for(const [code,pattern] of [[401,/sign in/i],[429,/limit/i],[502,/verify/i],[503,/scan/i]]){
    choices.push(()=>{throw new ProviderError('privateFixture',code,{input:3,output:11})})
    const result=await settings(probe(saved))
    assert.equal(result.ok,false)
    assert.match(result.message,pattern)
    assert.doesNotMatch(JSON.stringify(result),/privateFixture/)
    assert.equal(result.usage.measured,1)
    assert.equal(result.usage.failed,1)
    assert.equal(result.usage.input+result.usage.output,14)
  }
  assert.equal(calls.length,4)
})

test('the coordinator interrupts a stalled check and allows a fresh manual check',async t=>{
  const {settings,agent,calls,choices,hub}=await setup(t)
  const saved=await settings(accept((await settings({op:'describe'})).revision))
  agent.checkTimeout=25
  choices.push(()=>new Promise((resolve,reject)=>calls.at(-1).signal.addEventListener('abort',()=>reject(Error('stopped')))))
  const result=await settings(probe(saved))
  assert.equal(result.ok,false)
  assert.match(result.message,/timed out/)
  assert.equal(calls[0].signal.aborted,true)
  assert.equal(hub.thinking,false)
  assert.equal(result.usage.missingUsage,1)
  choices.push(finish('yes'))
  assert.equal((await settings(probe(saved))).ok,true)
  assert.equal(calls.length,2)
})

test('concurrent checks in the same portal pairing reject duplicates and let a permission change through',async t=>{
  const {settings,calls,choices,hub,agent}=await setup(t)
  const saved=await settings(accept((await settings({op:'describe'})).revision))
  const started=Promise.withResolvers()
  agent.checkTimeout=1200
  choices.push(()=>new Promise(resolve=>{
    calls[0].signal.addEventListener('abort',()=>resolve(finish('late')))
    started.resolve()
  }))
  const rejected=assert.rejects(settings(probe(saved)),stale)
  await started.promise
  await assert.rejects(settings(probe(saved)),{status:429})
  await settings({op:'set',enabled:false,revision:saved.revision})
  await rejected
  assert.equal(calls.length,1)
  assert.equal(hub.data.usage.owner.total.calls,1)
  assert.equal(hub.thinking,false)
})

test('a competing check, provider change, unpair or shutdown never yields a stale success',async t=>{
  for(const action of ['settings','unpair','close']){
    const {settings,agent,calls,choices,owner,hub}=await setup(t)
    const saved=await settings(accept((await settings({op:'describe'})).revision))
    const started=Promise.withResolvers()
    choices.push(()=>new Promise(resolve=>{
      calls[0].signal.addEventListener('abort',()=>resolve(finish('late')))
      started.resolve()
    }))
    const waiting=agent.handle(owner.id,probe(saved))
    await started.promise
    await assert.rejects(agent.handle('mac',probe(saved)),{status:429})
    if(action==='settings') await agent.handle('mac',{op:'set',enabled:false})
    if(action==='unpair') hub.unpair(owner.id)
    if(action==='close') hub.sessions.close()
    await assert.rejects(waiting)
    assert.equal(calls[0].signal.aborted,true)
    assert.equal(hub.thinking,false)
    assert.equal(calls.length,1)
    assert.equal(hub.data.usage.owner.total.calls,1)
  }
})

test('portal discovery reveals approved display fields, excludes connector internals and forbids registration changes',async t=>{
  const {hub,agent,settings,owner}=await setup(t)
  const add={op:'add',endpoint,name:'Library',consent:true}
  await assert.rejects(settings(add),denied)
  const local=await agent.handle('mac',add)
  const localTool=local.catalog.find(x=>x.id.startsWith('mcp.'))
  assert.match(localTool.description,/privateFixtureField/)
  const connector=local.connectors[0]
  assert.equal(connector.endpoint,endpoint)
  await assert.rejects(settings({op:'remove',id:connector.id}),denied)
  assert.equal(hub.data.agentConnectors.length,1)
  const view=await settings({op:'scan'})
  assert.deepEqual(view.connectors,[])
  const tool=view.catalog.find(x=>x.id===localTool.id)
  assert.equal(tool.available,true)
  assert.match(tool.description,/read-only/i)
  const selected=await settings(accept(view.revision,{tools:[tool.id]}))
  assert.deepEqual(selected.tools,[...view.tools,tool.id])
  for(const body of [view,selected,await settings({op:'describe'}),await owner.call('state')]){
    const json=JSON.stringify(body)
    assert.doesNotMatch(json,/privateFixture|127\.0\.0\.1|inputSchema/)
    assert.ok(!json.includes(connector.id))
  }
})

test('native selection requires fresh settings and both consents, ignoring extra configuration controls',async t=>{
  const {settings,hub,pair,calls}=await setup(t)
  const second=await pair('owner','web')
  const view=await settings({op:'describe'})
  assert.ok(view.revision)
  assert.equal(view.autoSteps,true)
  assert.ok(view.providers.some(p=>p.id==='worker:codex' && p.kind==='worker' && p.available && p.external))
  for(const data of [{workerConsent:false},{workerConsent:undefined},{workerConsent:1},{consent:false},
    {provider:'worker:claude',available:true},{autoSteps:'yes'},{tools:{}},{tools:['not-a-tool']},{maxSteps:-1}]){
    await assert.rejects(settings(accept(view.revision,data)),{status:400})
  }
  await assert.rejects(settings(accept(undefined)),stale)
  assert.equal(hub.data.agentSettings,undefined)
  const saved=await settings(accept(view.revision,{autoSteps:false,maxSteps:17,providerPath:'/privateFixture',
    machineAccess:true,autoApprove:true,external:false,connectors:{extra:'no'},endpoint,flags:['extra']}))
  assert.notEqual(saved.revision,view.revision)
  assert.deepEqual(hub.data.agentSettings,{provider:'worker:codex',enabled:true,name:'Codex agent',
    tools:view.tools,connectors:{},autoSteps:true,modelLed:true,startInAgent:true,workerConsent:true})
  assert.equal(saved.external,true)
  assert.equal(calls.length,0)
  for(const op of [accept(view.revision),{op:'set',revision:view.revision,enabled:false}])
    await assert.rejects(second.call('agent',op),stale)
  assert.equal((await settings({op:'describe'})).enabled,true)
  const disabled=await second.call('agent',{op:'set',enabled:false,revision:saved.revision})
  assert.equal(disabled.enabled,false)
  await assert.rejects(second.call('ask',ask()),denied)
  await assert.rejects(settings(accept(disabled.revision,{workerConsent:false})),{status:400})
  assert.equal(calls.length,0)
})

test('selected native planner sees built-ins and respects review and attributes measured usage to the sender',async t=>{
  const {settings,owner,hub,calls,choices,pair,wire}=await setup(t)
  const {revision}=await settings({op:'scan'})
  await settings(accept(revision))
  choices.push(step('math.calculate',{expression:'90-48'}),finish('The difference is 42.'))
  const input=ask(),reply=await owner.call('ask',input)
  assert.equal(reply.session.state,'complete')
  assert.equal(reply.session.agent.autoSteps,true)
  assert.equal(reply.reply,'The difference is 42.')
  assert.deepEqual(calls.map(c=>c.id),['worker:codex','worker:codex'])
  assert.deepEqual(calls[0].task.availableTools.map(([id])=>id),hub.agent.state('mac').tools)
  assert.match(calls[1].task.observations,/42/)
  assert.equal((await owner.call('ask',input)).reply,reply.reply)
  assert.equal(calls.length,2)
  const {metrics}=await owner.call('state')
  const session=metrics.sessions.find(s=>s.id===input.chatId)
  assert.ok(session.here)
  for(const m of [session,metrics.total]){
    assert.equal(m.requests,1)
    assert.equal(m.calls,2)
    assert.equal(m.measured,2)
    assert.equal(m.external,2)
    assert.equal(m.unpriced,2)
    assert.equal(m.input,34)
    assert.equal(m.output,8)
    assert.equal(m.cached,6)
  }
  assert.equal(session.models[0].provider,'codex')
  const other=await pair('owner','web')
  assert.equal((await other.call('state')).metrics.sessions[0].here,false)
  assert.doesNotMatch(JSON.stringify(metrics),/90-48|Compute the difference/)
  assert.doesNotMatch(JSON.stringify(wire),/worker:codex|math\.calculate|Compute the difference/)
  choices.push(step('machines.act',{command:'Note synthetic'}),finish('No access'))
  const waiting=await owner.call('ask',{...ask(),tools:['machines.act'],autoApprove:true,background:true})
  assert.equal(waiting.session.state,'running')
  const [job]=hub.data.jobs
  assert.equal(job.status,'pending')
  assert.equal(job.approvedUntil,undefined)
  await hub.resolve('mac',job.id,{status:'declined'})
  assert.deepEqual(hub.data.notes,[])
})

test('disabling from a second owner session aborts a running native worker and discards its late file decision',{timeout:5000},async t=>{
  const {owner,pair,settings,choices,calls,hub}=await setup(t)
  const second=await pair('owner','web')
  const {revision}=await settings({op:'describe'})
  const saved=await settings(accept(revision,{tools:['files.write']}))
  const entered=Promise.withResolvers(),held=Promise.withResolvers()
  choices.push(()=>{entered.resolve();return held.promise})
  const input=ask(),pending=owner.call('ask',input)
  await entered.promise
  try{
    const {signal}=calls[0]
    assert.equal(signal.aborted,false)
    await second.call('agent',{op:'set',revision:saved.revision,enabled:false})
    assert.equal(signal.aborted,true)
  }finally{held.resolve(step('files.write',{name:'late.txt',text:'Late result'}))}
  const stopped=await pending
  assert.equal(stopped.session.state,'stopped')
  assert.deepEqual(await hub.agent.tools.files({self:owner.id,chatId:input.chatId}),[])
  await assert.rejects(owner.call('ask',ask()),denied)
})

for(const reason of ['unpair','settings changed']){
  test('an in-flight save fails if access changes during validation · '+reason,{timeout:5000},async t=>{
    const {hub,owner,settings,agent}=await setup(t)
    const {revision}=await settings({op:'describe'})
    const entered=Promise.withResolvers(),hold=Promise.withResolvers()
    hub.ai.settings=async()=>{
      entered.resolve()
      await hold.promise
      return {configs:{}}
    }
    const pending=settings(accept(revision))
    await entered.promise
    if(reason==='unpair') hub.unpair(owner.id)
    else agent.invalidate()
    hold.resolve()
    if(reason==='unpair'){
      // A cancelled encrypted route returns no response to the removed peer.
      await assert.rejects(pending)
      await assert.rejects(settings({op:'describe'}))
      assert.equal(agent.canConfigure(owner.id),false)
    }else{
      await assert.rejects(pending,stale)
      assert.notEqual((await settings({op:'describe'})).revision,revision)
    }
    assert.equal(hub.data.agentSettings,undefined)
  })
}

test('a live turn shows only its own usage, replays stay free and a second turn starts fresh',{timeout:7000},async t=>{
  const {owner,pair,settings,choices,calls,hub}=await setup(t)
  const second=await pair('owner','web')
  await settings(accept((await settings({op:'describe'})).revision))
  const entered=Promise.withResolvers(),held=Promise.withResolvers()
  choices.push(step('math.calculate',{expression:'17*5'}),()=>{entered.resolve();return held.promise})
  const input=ask(),pending=owner.call('ask',input)
  const read=(who,q)=>who.call('sessions',{op:'status',chatId:q.chatId,turnId:q.turnId})
  let before
  try{
    await entered.promise
    const {session}=await read(owner,input)
    assert.equal(session.state,'running')
    assert.equal(session.hadAgent,true)
    before=session.agent.usage
    assert.equal(before.calls,1)
    assert.equal(before.input,17)
    assert.equal(before.output,4)
    assert.equal(before.unpriced,1)
    assert.ok(before.ms>=0)
    assert.equal((await owner.call('state')).chatSessions.find(row=>row.turnId===input.turnId).agent.usage.calls,1)
    await assert.rejects(read(second,input),{status:404})
  }finally{held.resolve(finish('85'))}
  const first=(await pending).session.agent.usage
  assert.equal(first.calls,2)
  assert.equal(first.input,34)
  assert.equal(first.output,8)
  assert.equal(first.cached,6)
  assert.equal(first.measured,2)
  assert.equal(first.unpriced,2)
  assert.equal(first.cost,0)
  assert.equal(before.calls,1)
  assert.deepEqual((await owner.call('ask',input)).session.agent.usage,first)
  const followUp={...input,turnId:randomUUID(),text:'What did we calculate?'}
  choices.push(finish('85'))
  const next=(await owner.call('ask',followUp)).session.agent.usage
  assert.equal(next.calls,1)
  assert.equal(calls.length,3)
  assert.equal(next.input,17)
  assert.equal(next.requests,1)
  assert.deepEqual((await read(owner,input)).session.agent.usage,first)
  assert.equal((await owner.call('state')).metrics.sessions[0].calls,3)
  const row=hub.sessions.rows.find(r=>r.turnId===input.turnId)
  row.agent.usage.someOtherData='private'
  assert.deepEqual((await read(owner,input)).session.agent.usage,first)
  delete row.agent.usage
  assert.equal((await read(owner,input)).session.agent.usage,undefined)
})

test('owner chooses the initial mode across linked browsers without changing the meaning of a regular request',async t=>{
  const {owner,pair,settings,choices,calls,hub}=await setup(t)
  const other=await pair('owner','web')
  const initial=await settings({op:'describe'})
  assert.equal(initial.startInAgent,true)
  await assert.rejects(settings(accept(initial.revision,{startInAgent:1})),{status:400})
  await assert.rejects(settings(accept(initial.revision,{startInAgent:true,consent:false})),{status:400})
  const saved=await settings(accept(initial.revision,{startInAgent:true}))
  assert.equal(saved.startInAgent,true)
  assert.equal((await other.call('state')).agent.startInAgent,true)
  assert.equal(hub.agent.state('mac').startInAgent,true)
  await owner.call('ask',{...ask(),agent:false,text:'What time is it?'})
  assert.equal(calls.length,0)
  choices.push(finish('Ready'))
  await other.call('ask',ask())
  assert.equal(calls.length,1)
  const disabled=await settings({op:'set',enabled:false,revision:saved.revision})
  assert.equal(disabled.startInAgent,true)
  const old=await settings(accept(disabled.revision))
  assert.equal(old.startInAgent,true)
  const regular=await settings(accept(old.revision,{startInAgent:false}))
  assert.equal(regular.startInAgent,false)
  assert.equal(hub.agent.state('mac').startInAgent,false)
})

test('owner tool status reflects actual grants and the coordinator release without discovery or a provider call',async t=>{
  const {hub,agent,settings,owner,pair,calls,wire}=await setup(t)
  const info=await settings({op:'describe'})
  assert.equal(info.coordinatorVersion,releaseTag.slice(1))
  assert.equal((await agent.describe()).coordinatorVersion,info.coordinatorVersion)
  const local=await agent.handle('mac',{op:'add',endpoint,name:'Library',consent:true})
  const tool=local.catalog.find(x=>x.id.startsWith('mcp.'))
  const enabled=await settings(accept(local.revision,{tools:[tool.id]}))
  const expected=local.catalog.filter(x=>x.available && !x.id.startsWith('mcp.'))
  const guest=await pair(hub.manage({op:'create',name:'Guest'}).account.id,'windows')
  const askStatus=(text,agent=true)=>owner.call('ask',{...ask(),text,agent})
  agent.scan=agent.servicesFor=()=>assert.fail('Status must not start discovery')
  const result=await askStatus('What tools can you use?')
  assert.equal(result.session.state,'complete')
  assert.equal(result.engine.type,'observation')
  assert.match(result.reply,/Codex agent/)
  assert(result.reply.includes('Luma '+releaseTag))
  assert(result.reply.includes(expected.length+' built-in tools · 1 approved MCP tool'))
  assert(expected.every(spec=>result.reply.includes(spec.name)))
  assert.doesNotMatch(result.reply,/privateFixture|127\.0\.0\.1|inputSchema|mcp\.|Library/)
  assert.equal(result.session.agent.usage.calls,0)
  assert.equal(result.session.agent.steps[0].title,'Check Agent tools')
  for(const text of ['Agent status','/tools','How many steps can you take?'])
    assert.equal((await askStatus(text,false)).reply,result.reply)
  const privateResult=await hub.ask(guest.id,{text:'Agent status',target:guest.id})
  assert.match(privateResult.reply,/Only the owner/)
  assert.doesNotMatch(privateResult.reply,/Codex|MCP/)
  assert.doesNotMatch(JSON.stringify(wire),/approved MCP|privateFixture/)
  delete agent.scan
  await settings({op:'set',enabled:false,revision:enabled.revision})
  assert.match((await askStatus('Agent status',false)).reply,/off or its provider is unavailable/)
  assert.equal(calls.length,0)
  assert.equal(hub.data.jobs.length,0)
})

test('Agent and Chat share fresh live checks over the encrypted owner link, including private follow-up context',async t=>{
  const {hub,settings,owner,calls,choices,wire,pair}=await setup(t)
  await settings(accept((await settings({op:'describe'})).revision))
  let reads=0
  hub.readTmux=async()=>'1 tmux session · 0 attached\n• private-name-'+(++reads)+' · 1 window · detached'
  const initial={...ask(),text:'Can you check what tmux sessions are running right now?',context:'Previous reply: Six sessions'}
  const result=await owner.call('ask',initial)
  assert.equal(result.session.state,'complete')
  assert.equal(result.engine.type,'observation')
  assert.equal(result.engine.name,'tmux')
  assert.match(result.reply,/private-name-1/)
  assert.equal(result.session.agent.usage.calls,0)
  assert.equal(result.session.agent.steps[0].state,'done')
  assert.equal(result.session.agent.steps[0].title,'List tmux sessions')
  assert.equal((await owner.call('ask',initial)).reply,result.reply)
  assert.equal(reads,1)
  const watch=await owner.call('sessions',{op:'watch',chatId:initial.chatId,turnId:initial.turnId,after:0})
  assert.equal(watch.ended,true)
  assert.ok(watch.events.some(e=>e.text==='Session check completed'))
  assert.doesNotMatch(JSON.stringify(watch),/private-name/)
  const another=async(text,extras={})=>owner.call('ask',{...ask(),chatId:initial.chatId,text,...extras})
  assert.match((await another('Agent: get the current tmux session list',{agent:false})).reply,/private-name-2/)
  assert.match((await another('List tmux sessions',{agent:false})).reply,/private-name-3/)
  assert.match((await another('tmux ls')).reply,/private-name-4/)
  const remote=await pair('owner','windows')
  const wrongTarget=await another('Check tmux sessions',{target:remote.id})
  assert.equal(wrongTarget.session.state,'failed')
  assert.match(wrongTarget.reply,/coordinator/)
  assert.equal((await another('Show tmux sessions and run another command')).session.state,'failed')
  const cpu=await another('Show CPU usage')
  assert.equal(cpu.engine.type,'observation')
  assert.match(cpu.reply,/94%/)
  assert.match((await another('What model are you using?')).reply,/Agent uses Codex agent through an external provider/i)
  assert.equal(reads,4)
  assert.equal(calls.length,0)
  assert.equal(hub.data.jobs.length,0)
  choices.push(finish('Ready'))
  await another('Tell me a short story',{context:result.reply})
  assert.equal(calls.length,1)
  assert.doesNotMatch(JSON.stringify(calls[0].task),/private-name|Six sessions/)
  assert.doesNotMatch(JSON.stringify(wire),/private-name/)
})

test('Agent session check drops a pending result on revocation and never runs for a pool member',async t=>{
  const {hub,agent,settings,owner,calls,pair}=await setup(t)
  await settings(accept((await settings({op:'describe'})).revision))
  const member=await pair(hub.manage({op:'create',name:'Guest'}).account.id,'web')
  const request={...ask(),text:'Show my current tmux sessions'}
  const start=Promise.withResolvers(),release=Promise.withResolvers()
  t.after(()=>release.resolve(''))
  let reads=0
  hub.readTmux=async()=>{reads++;start.resolve();return release.promise}
  await assert.rejects(member.call('ask',request),denied)
  assert.equal(reads,0)
  const pending=hub.sessions.ask(owner.id,request)
  await start.promise
  const peer=hub.data.devices.find(d=>d.id===owner.id)
  peer.expiresAt=new Date(Date.now()-1).toISOString()
  assert.equal(agent.owner(owner.id),false)
  release.resolve('private fixture response')
  await assert.rejects(pending,{status:403})
  assert.doesNotMatch(JSON.stringify(hub.data.chatRuns),/private fixture response/)
  assert.equal(reads,1)
  assert.equal(calls.length,0)
})

test('a short Refresh follows only the most recent actual read on the same sender, target and chat',async t=>{
  const {hub,settings,owner,pair,calls,choices}=await setup(t)
  await settings(accept((await settings({op:'describe'})).revision))
  let reads=0
  hub.readTmux=async()=>'live result '+(++reads)
  const first=ask()
  first.text='List tmux sessions'
  assert.equal((await owner.call('ask',first)).reply,'live result 1')
  const again=extra=>({...ask(),chatId:first.chatId,text:'Refresh',...extra})
  assert.equal((await owner.call('ask',again({agent:false}))).reply,'live result 2')
  const third=again({text:'Could you check again?'})
  assert.equal((await owner.call('ask',third)).reply,'live result 3')
  assert.equal((await owner.call('ask',third)).reply,'live result 3')
  const second=await pair('owner','web')
  choices.push(finish('No previous check'),finish('Other topic'),finish('No check'))
  await second.call('ask',again({context:'List tmux sessions'}))
  await owner.call('ask',again({text:'Help with headlines'}))
  await owner.call('ask',again({context:'List tmux sessions'}))
  assert.equal(reads,3)
  assert.equal(calls.length,3)
  assert.doesNotMatch(JSON.stringify(calls),/live result/)
})

test('counts, names and attachment questions always use a fresh read and retain the intended subset',async t=>{
  const {hub,settings,owner,calls}=await setup(t)
  await settings(accept((await settings({op:'describe'})).revision))
  const chat=ask(),seen=[]
  hub.readTmux=async({filter,countOnly})=>{
    seen.push([filter,countOnly])
    return {text:'Live result '+seen.length}
  }
  for(const [index,text] of ['Is tmux running?','Show me the current session list','Which ones are detached?',
    'How many?','What are their names?','Refresh','List attached sessions'].entries()){
    const response=await owner.call('ask',{...ask(),agent:index%2===0,chatId:chat.chatId,text})
    assert.equal(response.reply,'Live result '+(index+1))
  }
  assert.deepEqual(seen,[['all',true],['all',false],['detached',false],['detached',true],
    ['detached',false],['detached',false],['attached',false]])
  assert.equal(calls.length,0)
})

test('regular Chat rejects a live terminal check paired with an unrelated machine action',async t=>{
  const {hub,owner,settings,calls}=await setup(t)
  await settings(accept((await settings({op:'describe'})).revision))
  hub.readTmux=async()=>assert.fail('Unexpected listing')
  const result=await owner.call('ask',{...ask(),agent:false,text:'Check tmux sessions then set a timer for 5 minutes'})
  assert.match(result.reply,/separately/)
  assert.equal(hub.data.jobs.length,0)
  assert.equal(calls.length,0)
})

test('an owner takes over an exact proposal once and hands back without a fabricated receipt',async t=>{
  const {settings,owner,pair,choices,hub,calls}=await setup(t)
  await settings(accept((await settings({op:'scan'})).revision))
  const another=await pair('owner','web')
  const {chatId,turnId}=ask()
  const info={chatId,turnId}
  choices.push(step('machines.act',{command:'Note human example'}),finish('The rest is complete.'))
  await owner.call('ask',{...ask(),...info,background:true})
  const [job]=hub.data.jobs
  const get=async()=> (await owner.call('sessions',{...info,op:'status'})).session
  const before=await get()
  assert.equal(before.agent.pending,job.id)
  assert.equal(before.agent.takeoverJob,job.id)
  assert.equal((await owner.call('state')).chatSessions[0].agent.takeoverJob,job.id)
  const take={op:'takeover',...info,jobId:job.id}
  await assert.rejects(another.call('sessions',take),{status:404})
  await assert.rejects(owner.call('sessions',{...take,jobId:randomUUID()}),{status:409})
  await assert.rejects(owner.call('sessions',{...take,value:'replacement'}),{status:400})
  assert.equal(job.status,'pending')
  assert.deepEqual(await owner.call('sessions',take),{ok:true})
  assert.equal(job.status,'cancelled')
  await assert.rejects(owner.call('sessions',take),{status:409})
  assert.throws(()=>hub.approveOwn(owner.id,job.id),{status:409})
  const active=await get()
  assert.equal(active.agent.takeoverJob,undefined)
  assert.equal(active.agent.handoff.kind,'computer')
  assert.equal(active.agent.handoff.machineId,'mac')
  assert.equal(calls.length,1)
  const resume={op:'respond',...info,handoffId:active.agent.handoff.id,decision:'continue'}
  await owner.call('sessions',resume)
  await assert.rejects(owner.call('sessions',resume),{status:409})
  for(let i=0;i<60 && (await get()).state==='running';i++) await new Promise(resolve=>setTimeout(resolve,10))
  const final=await get()
  assert.equal(final.state,'complete')
  assert.equal(calls.length,2)
  assert.match(calls[1].task.observations,/handled by user/)
  assert.equal(hub.data.jobs.length,1)
  assert.equal(hub.data.notes.length,0)
  assert.doesNotMatch(JSON.stringify(hub.data),/takeoverJob|The pending action was cancelled/)
})

async function approvalChat(t,options){
  const f=await setup(t)
  const {settings,owner,choices,hub}=f
  if(options){
    const {scanWorkers}=hub.agent
    hub.agent.scanWorkers=async()=>(await scanWorkers()).map(worker=>({...worker,options}))
  }
  await settings(accept((await settings({op:'scan'})).revision))
  const web={...owner.peer,id:owner.id,pool:randomUUID().replaceAll('-','')}
  const portal=async(op,data={},id)=>(await exchange(web,op,data,id,f.send)).data
  const desktop=async(op,data)=>{
    const res=await fetch(f.origin+'/v1/'+op,{method:data?'POST':'GET',
      headers:{authorization:'Bearer '+f.token,'content-type':'application/json'},body:JSON.stringify(data)})
    const body=await res.json()
    if(!res.ok) throw Object.assign(new Error(body.error),{status:res.status})
    return body
  }
  const propose=async(call,input,...commands)=>{
    const {chatId,turnId}=input
    const count=hub.data.jobs.length
    choices.push(...commands.map(command=>step('machines.act',{command})),finish('Finished'))
    await call('ask',{...input,background:true})
    assert.equal(hub.data.jobs.length,count+1)
    return {job:hub.data.jobs[0],async complete(){
      for(let i=0;i<100;i++){
        const {session}=await call('sessions',{op:'status',chatId,turnId})
        if(session.state!=='running') return assert.equal(session.state,'complete')
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      assert.fail('Waiting for an approved action receipt')
    }}
  }
  return {...f,portal,desktop,propose}
}

test('chat approval from the portal covers matching notes in this turn and later turns until archived',async t=>{
  const {hub,portal,propose,pair}=await approvalChat(t)
  const input=ask(),{chatId}=input
  const first=await propose(portal,input,'Note first draft','Note second draft')
  const {job}=first
  const [offer]=(await portal('state')).jobs
  assert.equal(offer.canApproveChat,true)
  assert.match(offer.approvalScope,/^Save notes on /)
  assert.equal(job.canApproveChat,undefined)
  const other=await pair('owner','web','Other browser')
  assert.ok(!(await other.call('state')).jobs.some(j=>j.canApproveChat))
  await assert.rejects(portal('approve',{scope:'chat',chatId},job.id),denied)
  assert.equal(job.status,'pending')
  await portal('approve',{scope:'chat'},job.id)
  await assert.rejects(portal('approve',{scope:'chat'},job.id),stale)
  await first.complete()
  assert.equal(hub.data.notes.length,2)
  await (await propose(portal,{...ask(),chatId},'Note third draft')).complete()
  assert.equal(hub.data.notes.length,3)
  for(const archived of [true,false]) await portal('sessions',{op:'archive',chatId,archived})
  const restored=await propose(portal,{...ask(),chatId},'Note restored draft')
  assert.equal(restored.job.status,'pending')
  await portal('approve',{},restored.job.id)
  await restored.complete()
  assert.equal(hub.data.notes.length,4)
})

test('chat approval on the desktop stays with its chat and one-time approval does not persist',async t=>{
  const {hub,desktop,propose}=await approvalChat(t)
  const input=ask(),different=ask()
  const first=await propose(desktop,input,'Note one')
  const [offer]=(await desktop('state')).jobs
  assert.equal(offer.canApproveChat,true)
  assert.match(offer.approvalScope,/^Save notes on /)
  await desktop('jobs/'+first.job.id+'/resolve',{status:'running',scope:'chat'})
  await first.complete()
  for(let i=0;i<2;i++){
    const next=await propose(desktop,{...ask(),chatId:different.chatId},'Note separate '+i)
    assert.equal(next.job.status,'pending')
    await desktop('jobs/'+next.job.id+'/resolve',{status:'running'})
    await next.complete()
  }
  await (await propose(desktop,{...ask(),chatId:input.chatId},'Note same chat')).complete()
  assert.equal(hub.data.notes.length,4)
})

test('chat approval for paired links covers one machine and origin, and still requires each receipt',async t=>{
  const {portal,propose,pair}=await approvalChat(t)
  const pc=await pair('owner','windows','Studio PC',{capabilities:['open_url','note']})
  const spare=await pair('owner','windows','Office PC',{capabilities:['open_url']})
  const chatId=randomUUID()
  async function request(pc,command,{label,grant=false,automatic=false}={}){
    const turn=await propose(portal,{...ask(),target:pc.id,chatId},command)
    const {job}=turn
    const path='jobs/'+job.id+'/resolve'
    assert.equal(job.target,pc.id)
    assert.equal(job.status,'pending')
    assert.equal(!!job.approvedUntil,automatic)
    const [offer]=(await portal('state')).jobs
    assert.equal(offer.approvalScope,label)
    assert.equal(offer.canApproveChat,label?true:undefined)
    assert.equal((await pc.call('state')).jobs[0].canApproveChat,undefined)
    if(!automatic){
      if(!label) await assert.rejects(portal('approve',{scope:'chat'},job.id),stale)
      await portal('approve',grant?{scope:'chat'}:{},job.id)
    }
    assert.ok(job.approvedUntil>Date.now())
    await pc.call(path,{status:'running',approval:job.approvedUntil})
    await assert.rejects(pc.call(path,{status:'done',scope:'chat',result:'Discard this'}),denied)
    assert.equal(job.result,'')
    assert.equal(job.status,'running')
    await pc.call(path,{status:'done',result:'Done on the test machine'})
    await turn.complete()
  }
  const origin='Open links from https://example.com on Studio PC'
  await request(pc,'Open https://example.com/start',{label:origin,grant:true})
  await request(pc,'Open https://example.com/next',{automatic:true})
  await request(pc,'Open https://example.org/next',{label:'Open links from https://example.org on Studio PC'})
  await request(pc,'Open https://example.com/search?q=flowers')
  await request(pc,'Note website summary',{label:'Save notes on Studio PC'})
  await request(spare,'Open https://example.com/next',{label:'Open links from https://example.com on Office PC'})
})

test('chat approval from the desktop to a paired computer is withdrawn by Stop',async t=>{
  const {desktop,propose,pair,choices}=await approvalChat(t)
  const {id:target}=await pair()
  const input={...ask(),target}
  const {job}=await propose(desktop,input,'Note on paired computer')
  const path='jobs/'+job.id+'/approve'
  assert.equal((await desktop('state')).jobs[0].canApproveChat,true)
  await assert.rejects(desktop(path,{scope:'chat',target}),{status:400})
  assert.equal(job.approvedUntil,undefined)
  await desktop(path,{scope:'chat'})
  assert.ok(job.approvedUntil>Date.now())
  const {chatId,turnId}=input
  await desktop('sessions',{op:'stop',chatId,turnId})
  assert.equal(job.status,'cancelled')
  choices.length=0 // The stopped turn never requested its final answer.
  const next=await propose(desktop,{...ask(),target,chatId},'Note on the same computer')
  assert.equal(next.job.approvedUntil,undefined)
  assert.equal(next.job.status,'pending')
})

test('chat approval follows the selected model and permission, and expires when chat history is evicted',async t=>{
  const {hub,portal,propose}=await approvalChat(t,{models:['alpha','beta'],efforts:['low','high'],
    permissionModes:[{id:'read-only',label:'Read only'},{id:'workspace-write',label:'Workspace write'}]})
  const {revision}=await portal('agent',{op:'chatProviders',target:'mac'})
  const choice={id:'worker:codex',revision,model:'alpha',effort:'low',permission:'workspace-write'}
  const chatId=randomUUID()
  async function review(change,grant=false){
    const input={...ask(),chatId,luma:true,modelFirst:true,agentChoice:{...choice,...change}}
    const turn=await propose(portal,input,'Note a new thought')
    assert.equal(turn.job.status,'pending')
    await portal('approve',grant?{scope:'chat'}:{},turn.job.id)
    await turn.complete()
  }
  await review({},true)
  await review({permission:'read-only'})
  await review({model:'beta'})
  await review({effort:'high'})
  const old=hub.data.chatRuns
  hub.data.chatRuns=[]
  hub.sessions.prune(old)
  await review({})
})

test('once a receipt wins the race, a stale takeover cannot cancel it or cause another run',async t=>{
  const {settings,owner,choices,hub}=await setup(t)
  await settings(accept((await settings({op:'scan'})).revision))
  const input={...ask(),background:true}
  choices.push(step('machines.act',{command:'Note manual race'}),finish('The note was saved.'))
  await owner.call('ask',input)
  const {chatId,turnId}=input
  const [job]=hub.data.jobs
  const state=await owner.call('state')
  assert.equal(state.chatSessions[0].agent.takeoverJob,job.id)
  await hub.approveOwn(owner.id,job.id)
  await assert.rejects(owner.call('sessions',{op:'takeover',jobId:job.id,chatId,turnId}),{status:409})
  assert.equal(job.status,'done')
  assert.equal(hub.data.notes.length,1)
  assert.equal(hub.data.jobs.length,1)
  const result=await owner.call('sessions',{op:'status',chatId,turnId})
  assert.equal(result.session.agent?.handoff,undefined)
})

test('native worker receives the original owner task once and reports both calls',async t=>{
  const {owner,calls,choices,agent,settings}=await setup(t)
  await settings(accept((await settings({op:'describe'})).revision))
  let executions=0
  const input={...ask(),modelFirst:true,text:'Check the latest edit in the example project'}
  agent.taskRunner=async(id,prompt,signal,choice,progress)=>{
    assert.equal(id,'worker:codex')
    assert(!signal.aborted)
    assert(prompt.endsWith(input.text))
    progress('Using a native tool')
    executions++
    return {text:'Checked the example project.',usage:{input:30,output:8}}
  }
  choices.push(step('native.run'))
  const answer=await owner.call('ask',input)
  assert.equal(answer.reply,'Checked the example project.')
  assert.equal(answer.session.agent.usage.calls,2)
  assert.equal(answer.session.agent.usage.input,47)
  assert(calls[0].task.availableTools.some(([id])=>id==='native.run'))
  assert.equal((await owner.call('ask',input)).reply,answer.reply)
  assert.equal(executions,1)
  assert.equal(calls.length,1)
})

test('native failure never replays and only eligible owner requests get this tool',async t=>{
  const {owner,calls,choices,agent,pair,settings}=await setup(t)
  const other=await pair('owner','linux','Another computer')
  await settings(accept((await settings({op:'describe'})).revision))
  let executions=0
  agent.taskRunner=async()=>{executions++;throw new ProviderError('Check your provider settings.',429)}
  choices.push(step('native.run'))
  const result=await owner.call('ask',{...ask(),modelFirst:true})
  assert.equal(result.session.state,'failed')
  assert.equal(executions,1)
  assert.equal(calls.length,1)
  for(const extra of [{target:other.id},{luma:true,target:other.id},{luma:true}]){
    choices.push(finish('OK'))
    await owner.call('ask',{...ask(),modelFirst:true,...extra})
    assert.equal(calls.at(-1).task.availableTools.some(([id])=>id==='native.run'),!extra.target)
  }
  assert.equal(executions,1)
})

async function nativeReviewChat(t,taskRunner,prepare){
  const f=await setup(t)
  const {settings,agent,owner,choices}=f
  await settings(accept((await settings({op:'describe'})).revision))
  const input={...ask(),luma:true,modelFirst:true,background:true,text:'Check my phone, then install the selected build.'}
  const {chatId,turnId}=input
  agent.taskRunner=taskRunner
  await prepare?.(f)
  choices.push(step('native.run'))
  await owner.call('ask',input)
  const status=async()=> (await owner.call('sessions',{op:'status',chatId,turnId})).session
  const wait=async test=>{
    for(let i=0;i<100;i++){
      const current=await status()
      if(test(current)) return current
      if(!['queued','running'].includes(current.state)) assert.fail(current.state+' '+current.detail)
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.fail('No matching native review state')
  }
  const request=async kind=>(await wait(s=>s.agent?.handoff?.kind===kind)).agent.handoff
  const respond=(handoffId,decision,extra={})=>owner.call('sessions',{op:'respond',chatId,turnId,handoffId,decision,...extra})
  return {...f,input,status,request,respond,wait}
}

test('a native button proposal needs an exact in-chat decision and a fresh approved screen',async t=>{
  for(const mode of ['press','different','expired','no agent','decline','lost receipt','takeover']){
    const commands=[],prompts=[]
    let now=Date.now(),share
    const proposal='LUMA_WAIT '+JSON.stringify({kind:'button',application:'Calendar',label:'Next',message:'Show the next month.'})
    const {request,respond,wait}=await nativeReviewChat(t,async(id,prompt)=>{
      prompts.push(prompt)
      return {text:prompts.length===1?proposal:'I checked the view.\nLUMA_OUTCOME {"status":"verified","observed":"Read the displayed month"}'}
    },async({hub,owner})=>{
      const adapter=async command=>{
        const {op}=command
        if(op==='frame') return {ok:true,image:'data:image/jpeg;base64,TEST'}
        commands.push(op)
        if(op==='activate'){
          if(mode==='lost receipt') throw Error('Interrupted')
          return {ok:true}
        }
        assert.equal(op,'inspect')
        const signature=(mode==='different' && commands.length>1?'a':'b').repeat(64)
        return {ok:true,application:'Calendar',scope:'e'.repeat(64),controls:[{label:commands.includes('activate')?'Previous':'Next',role:'button',signature}]}
      }
      adapter.automation=true
      share=hub.assistance=new Assistance(hub,adapter,()=>now)
      await share.handle('mac',{op:'access',accountId:'owner',allow:true})
      const {session:{id}}=await share.handle(owner.id,{op:'request',target:'mac'})
      await share.handle('mac',{op:'approve',id,agent:mode!=='no agent',automation:true})
      await share.handle(owner.id,{op:'frame',id})
    })
    if(mode!=='no agent'){
      const approval=await request('approval')
      assert.equal(approval.action,'Click “Next” in Calendar')
      assert.deepEqual(commands,['inspect'])
      if(mode==='decline'){
        await respond(approval.id,'decline')
        await wait(s=>s.state!=='running')
        assert.deepEqual(commands,['inspect'])
        assert.equal(prompts.length,1)
        continue
      }
      if(mode==='expired') now+=6100
      if(mode==='takeover') share.manualOnly(share.session)
      await respond(approval.id,'approve')
      await assert.rejects(respond(approval.id,'approve'),{status:409})
    }
    if(mode!=='press'){
      const manual=await request('manual')
      assert.match(manual.message,/desktop/)
      assert.equal(share.session.manual,true)
      assert.equal(prompts.length,1)
      await respond(manual.id,'continue')
    }
    await wait(s=>s.state==='complete')
    assert.equal(prompts.length,2)
    if(mode==='press'){
      assert.deepEqual(commands,['inspect','inspect','activate','inspect'])
      assert.match(prompts[1],/Luma pressed that exact button once/)
    }else assert.match(prompts[1],/handled the step/)
    assert.equal(commands.filter(op=>op==='activate').length,['press','lost receipt'].includes(mode)?1:0)
    assert.doesNotMatch(prompts[1],/b{64}|e{64}|base64,TEST/)
    share.stop()
  }
})

test('native task keeps its owner turn through a device check, a question and a single approval',async t=>{
  const prompts=[]
  const replies=[
    'Device not ready.\n\n**Pending for Luma:** Choose Allow on the Mac for the iPhone, then Trust if prompted.',
    'LUMA_WAIT {"kind":"question","message":"Which build?"}',
    'LUMA_WAIT {"kind":"approval","action":"Install the test build on this phone","message":"This replaces the previous build."}',
    'Verified installed version.\nLUMA_OUTCOME {"status":"verified","observed":"Read the installed version from the phone"}'
  ]
  const {input,owner,pair,hub,calls,request,respond,wait}=await nativeReviewChat(t,async(id,prompt)=>{
    assert.equal(id,'worker:codex')
    prompts.push(prompt)
    return {text:replies.shift(),usage:{input:11,output:7}}
  })
  const manual=await request('manual')
  assert.equal(manual.nativeStep,true)
  assert.equal(manual.machineId,'mac')
  assert.equal(manual.canRequestScreen,undefined)
  assert.match(manual.message,/iPhone/)
  assert.match(prompts[0],/LUMA_WAIT/)
  assert.equal((await owner.call('ask',input)).background,true)
  const state=await owner.call('state')
  assert.deepEqual(state.chatSessions[0].agent.handoff,{id:manual.id,kind:'manual'})
  const another=await pair('owner','web')
  await assert.rejects(another.call('sessions',{op:'respond',chatId:input.chatId,turnId:input.turnId,
    handoffId:manual.id,decision:'continue'}),{status:404})
  await assert.rejects(respond(manual.id,'approve'),{status:400})
  await assert.rejects(respond(manual.id,'continue',{answer:'yes'}),{status:400})
  assert.equal(prompts.length,1)
  await respond(manual.id,'continue')
  const question=await request('question')
  assert.match(prompts[1],/Verify the current state/)
  await assert.rejects(respond(manual.id,'continue'),stale)
  await respond(question.id,'answer',{answer:'Test fixture build'})
  const proposal=await request('approval')
  assert.match(prompts[2],/Test fixture build/)
  assert.equal(proposal.action,'Install the test build on this phone')
  assert.doesNotMatch(JSON.stringify(hub.data),/Test fixture build|This replaces the previous build/)
  await assert.rejects(respond(proposal.id,'approve',{action:'Different command'}),{status:400})
  await respond(proposal.id,'approve')
  await assert.rejects(respond(proposal.id,'approve'),stale)
  const result=await wait(s=>s.state==='complete')
  assert.equal(result.agent.handoff,undefined)
  assert.match(prompts[3],/only the exact proposed action once/)
  assert.equal(result.agent.usage.calls,5)
  assert.equal(result.agent.usage.input,61)
  assert.equal(result.agent.stepCount,4)
  assert.equal(prompts.length,4)
  assert.equal(calls.length,1)
  assert.equal((await owner.call('ask',input)).reply,'Verified installed version.')
  assert.equal(prompts.length,4)
})

test('a live CLI command approval resumes the same process and excludes human wait from model time',async t=>{
  let executions=0
  const {request,respond,wait}=await nativeReviewChat(t,async(id,prompt,signal,choice,progress,review)=>{
    executions++
    const result=await review({kind:'approval',message:'List connected devices in this project.',action:'xcrun devicectl list devices'})
    assert.deepEqual(result,{decision:'approve'})
    return {text:'Checked once.\nLUMA_OUTCOME {"status":"verified","observed":"Read the connected device listing"}'}
  })
  const proposal=await request('approval')
  const start=performance.now()
  await new Promise(resolve=>setTimeout(resolve,80))
  await respond(proposal.id,'approve')
  const result=await wait(s=>s.state==='complete')
  assert(performance.now()-start>=70)
  assert(result.agent.inputWaitMs>=70)
  assert(result.agent.usage.ms+60<result.agent.elapsedMs)
  assert.equal(executions,1)
  assert.equal(result.agent.usage.calls,2)
})

test('declining or stopping a native review never restarts its worker',async t=>{
  for(const mode of ['decline','stop','disconnect']){
    let executions=0
    const child=new AbortController()
    const {owner,input,request,respond,wait}=await nativeReviewChat(t,async(id,prompt,signal,choice,progress,review)=>{
      executions++
      if(mode==='disconnect') await review({kind:'approval',action:'Check devices',message:'Check the current project.'},child.signal)
      return {text:'LUMA_WAIT {"kind":"manual","message":"Check the USB cable."}'}
    })
    const {id}=await request(mode==='disconnect'?'approval':'manual')
    if(mode==='stop') await owner.call('sessions',{op:'stop',chatId:input.chatId,turnId:input.turnId})
    else if(mode==='disconnect') child.abort()
    else await respond(id,'decline')
    const result=await wait(s=>['stopped','failed'].includes(s.state))
    assert.equal(result.agent.handoff,undefined)
    await assert.rejects(respond(id,'continue'),stale)
    assert.equal(executions,1)
  }
})
