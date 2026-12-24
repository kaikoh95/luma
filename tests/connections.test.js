// Every outbound model call uses an injected response. The only HTTP listeners
// in this suite are ephemeral local dashboard and paired browser fixtures.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chmodSync,existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {AgentRuntime} from '../hub/agent.js'
import {localModels,ollamaEndpoint} from '../hub/intelligence.js'
import {Metrics} from '../hub/metrics.js'
import {noteWriter,previewNote,selectNoteWriter} from '../hub/note-writing.js'
import {providerStore} from '../hub/provider-store.js'
import {start} from '../hub/server.js'
import * as actions from '../hub/action-registry.js'
import { createAccess } from '../hub/connections.js'
import { createGate } from '../hub/engine-gate.js'
import { createIsolation } from '../hub/engine-isolation.js'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import { openJournal } from '../hub/engine-journal.js'
import * as operations from '../hub/engine-operations.js'
import { doubles, sameShape } from './simulator/doubles.js'
import { createStore } from './simulator/store.js'

const fixtureKey='synthetic_connection_key'
const otherKey='other_synthetic_key'
const address='https://fixture-server.invalid/proxy'
const custom={op:'set',provider:'ollama-custom',model:'fixture:large',endpoint:address,apiKey:fixtureKey,consent:true}
const paid={op:'set',provider:'openai',model:'gpt-fixture',apiKey:otherKey,consent:true}
const rates={input:2,output:5,cached:0.5,cacheWrite:3}
const prompt={text:'Tell me a short story.'}
const answer={done:true,message:{content:'A fixture story.'},prompt_eval_count:16,eval_count:6}
const apple=async()=>({action:'chat',reply:'Default model'})
const sanitized=(value,allowEndpoint=false)=>{
  const raw=JSON.stringify(value)
  for(const text of [fixtureKey,otherKey,'do-not-display','ai-wrapping.key','"sealed"','"apiKey"',
    ...(allowEndpoint?[]:['fixture-server.invalid'])]) assert.ok(!raw.includes(text),'Private connection data appeared in the response')
}
const problem=status=>error=>{
  assert.equal(error.status,status)
  sanitized([error.message,error])
  return true
}
function directory(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-connections-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
function transport(...replies){
  const calls=[]
  const fetcher=async(url,init)=>{
    calls.push({url,headers:new Headers(init.headers),body:init.body&&JSON.parse(init.body)})
    const item=replies.shift()
    if(item instanceof Error) throw item
    return item instanceof Response?item:Response.json(item)
  }
  fetcher.calls=calls
  return fetcher
}
function fixture(dir,fetcher=transport(),keychain,native=null){
  const hub=new Hub(dir,{hostPlatform:'macos',name:'Test owner',think:native,execute:null})
  const ai=hub.ai=localModels(hub,native,{fetcher,keychain})
  hub.think=ai.engine()
  const metrics=new Metrics(hub)
  function pair(platform='windows',account='owner'){
    const invite=hub.createInvite(account)
    invite.browser=platform==='web'
    return hub.pair({code:invite.code,name:'Test device',platform,capabilities:['note']},invite.browser).deviceId
  }
  const change=data=>ai.settings(data,metrics)
  const chat=self=>hub.think(prompt,['--chat'],undefined,self)
  return {ai,hub,pair,metrics,change,chat}
}
function fakeHelper(){
  const keys=new Map(),requests=[]
  const helper=async({id,create})=>{
    requests.push({id,create})
    if(create && !keys.has(id)) keys.set(id,Buffer.alloc(32,42).toString('base64'))
    if(!keys.has(id)) throw Error('do-not-display')
    return {key:keys.get(id)}
  }
  return {helper,requests,keys}
}

test('listed models survive restart, run in Agent and Chat, and never borrow the primary model price',async t=>{
  const dir=directory(t),model='studio:medium'
  const names=[custom.model,model,model,fixtureKey,'alias-'+fixtureKey.toUpperCase(),'../escape',
    address,'fixture-server.invalid/project','https:private','model@example.invalid']
  const fetcher=transport({models:names.map(name=>({name}))},answer,answer,answer)
  const setup=fixture(dir,fetcher)
  await setup.change({...custom,op:'list'})
  const base='saved:'+custom.provider
  assert.deepEqual(setup.ai.agentVariants(base),[])
  await setup.change({...custom,rates})
  const choices=setup.ai.agentVariants(base)
  assert.equal(choices.length,1)
  const [{id,name}]=choices
  assert.match(id,/^saved:ollama-custom:[a-f0-9]{24}$/)
  assert.equal(name,'Ollama endpoint · '+model)
  const {ai,hub,metrics,chat}=fixture(dir,fetcher)
  hub.agent={model:ai.agentModel}
  assert.deepEqual(ai.agentVariants(base),choices)
  assert.deepEqual(ai.agentVariants(id),[])
  assert.deepEqual(ai.agentModel(id),{provider:custom.provider,name,model,enabled:true,local:false})
  assert.equal(ai.agentModel('saved:openai:'+id.split(':')[2]),undefined)
  assert.deepEqual(ai.agentModel(base).rates,rates)
  assert.equal(fetcher.calls.length,1,'reading a saved catalog is offline')
  const request={system:'Fixture',user:'Hello'}
  await assert.rejects(ai.agentCompletion(id,request,undefined,'guest'),problem(403))
  await assert.rejects(ai.agentCompletion(id+'0',request,undefined,'mac'),problem(409))
  await metrics.track('mac',randomUUID(),'Agent',()=>metrics.agent('mac',ai.agentModel(id),request,
    ()=>ai.agentCompletion(id,request,undefined,'mac')))
  assert.equal(ai.info().model,custom.model)
  assert.deepEqual(ai.rates(),rates)
  ai.setChat({id,name,kind:'saved',external:true},metrics)
  assert.equal(ai.rates(),undefined)
  assert.equal(ai.agentModel('current').model,custom.model)
  assert.deepEqual(ai.agentModel('current').rates,rates)
  assert.equal((await chat('mac')).reply,answer.message.content)
  const {total}=metrics.view('mac')
  assert.equal(total.model,name)
  assert.equal(total.cost,0)
  assert.equal(total.unpriced,2)
  ai.setChat(undefined,metrics)
  assert.equal((await chat('mac')).reply,answer.message.content)
  assert.deepEqual(fetcher.calls.slice(1).map(c=>c.body.model),[model,model,custom.model])
  for(const call of fetcher.calls){
    assert.equal(call.headers.get('authorization'),'Bearer '+fixtureKey)
    assert.ok(call.url.startsWith(address+'/api/'))
  }
  sanitized([ai.agentVariants(base),ai.agentModel(id),metrics.view('mac'),readFileSync(hub.file,'utf8')])
})

test('explicit model scans are bounded, independent and leave identical or failed results intact',async t=>{
  const dir=directory(t),path=join(dir,'secrets','ai-connections.json')
  const names=Array.from({length:100},(_,i)=>'test-'+i+'x'.repeat(175))
  const rows={data:[paid.model,...names].map(id=>({id}))}
  const alternate={models:[{name:'alternate'}]}
  const fetcher=transport(rows,alternate,rows,new Error('offline'),{data:[]},alternate)
  const {ai,change}=fixture(dir,fetcher)
  await change(paid)
  await change(custom)
  assert.equal(fetcher.calls.length,0)
  await ai.scanSavedModels()
  const services=ai.agentVariants('saved:openai'),[local]=ai.agentVariants('saved:ollama-custom')
  assert(services.length>0 && services.length<=24)
  assert.equal(ai.agentModel(services[0].id).model,names[0])
  assert.equal(ai.agentModel(local.id).model,'alternate')
  const before=statSync(path).ino
  await ai.scanSavedModels()
  assert.equal(statSync(path).ino,before)
  assert.deepEqual(ai.agentVariants('saved:openai'),services)
  assert.deepEqual(ai.agentVariants('saved:ollama-custom'),[local])
  await ai.scanSavedModels()
  assert.equal(ai.agentModel(services[0].id),undefined)
  assert.equal(ai.agentModel('saved:openai').model,paid.model)
  assert.equal(fetcher.calls.length,6)
  for(const call of fetcher.calls){
    const official=call.url==='https://api.openai.com/v1/models'
    if(!official) assert.equal(call.url,address+'/api/tags')
    assert.equal(call.headers.get('authorization'),'Bearer '+(official?otherKey:fixtureKey))
    assert.equal(call.body,undefined)
  }
  sanitized(services)
})

test('only an explicit owner scan adds a saved provider’s models to chat, goals and Notes',async t=>{
  const model='test-writer',name='OpenAI · '+model
  const fetcher=transport({data:[{id:paid.model},{id:model}]},
    {output_text:'Fixture preview',usage:{input_tokens:21,output_tokens:4}},{data:[{id:paid.model}]})
  const {ai,change,hub,metrics,pair}=fixture(directory(t),fetcher)
  await change({...paid,rates})
  const none=async()=>[]
  ai.discoverServers=async()=>({providers:[],servers:[]})
  const agent=hub.agent=new AgentRuntime(hub,metrics,{scanCLI:none,scanWorkers:none,scanApps:none,browser:{detect:()=>false}})
  const scan={op:'scan',includeSaved:true}
  const first=await agent.handle('mac',{op:'scan'})
  await agent.handle('mac',{op:'set',provider:'saved:openai',consent:true,enabled:true,revision:first.revision})
  assert.deepEqual(ai.agentVariants('saved:openai'),[])
  await assert.rejects(agent.handle(pair(),scan),problem(403))
  assert.equal(fetcher.calls.length,0)
  const settings=await agent.handle('mac',scan)
  const [{id}]=ai.agentVariants('saved:openai')
  assert.equal(settings.providers.find(p=>p.id===id)?.name,name)
  assert.equal(settings.routing.chatChoices.find(p=>p.id===id)?.name,name)
  const chat=await agent.chatProviders('mac','mac')
  assert.equal(agent.chatSelection('mac','mac',{id,revision:chat.revision}).name,name)
  assert.equal((await agent.goalProviders('mac','mac')).providers.find(p=>p.id===id)?.name,name)
  const writer=noteWriter(hub,'mac').providers.find(p=>p.id===id)
  assert.equal(writer.name,name)
  const pin={provider:id,revision:writer.revision}
  selectNoteWriter(hub,'mac',pin)
  const request={...pin,mode:'brief',text:'A fixture draft',consent:true}
  assert.deepEqual(await previewNote(hub,'mac',request,metrics),{text:'Fixture preview',model:name})
  assert.equal(fetcher.calls[1].body.model,model)
  assert.equal(metrics.view('mac').total.model,name)
  assert.equal(metrics.view('mac').total.unpriced,1)
  assert.equal(ai.info().model,paid.model)
  await agent.handle('mac',scan)
  assert.equal(noteWriter(hub,'mac').unavailable,true)
  await assert.rejects(previewNote(hub,'mac',request,metrics),problem(409))
  assert.throws(()=>agent.chatSelection('mac','mac',{id,revision:chat.revision}),problem(409))
  assert.equal(fetcher.calls.length,3)
  sanitized([settings,chat,writer])
})

test('draft and saved model lists follow the exact connection and cannot resurrect a retired selection',async t=>{
  const dir=directory(t),list={models:[{name:'alternate'}]}
  const fetcher=transport(list,list,list,list,list)
  const {ai,change}=fixture(dir,fetcher),base='saved:ollama-custom'
  await change({...custom,op:'list'})
  await change({...custom,apiKey:otherKey})
  assert.deepEqual(ai.agentVariants(base),[])
  await change({...custom,op:'list',apiKey:otherKey})
  const [original]=ai.agentVariants(base)
  await change({...custom,apiKey:otherKey,rates})
  assert.deepEqual(ai.agentVariants(base),[original])
  await change(custom)
  assert.equal(ai.agentModel(original.id),undefined)
  await ai.scanSavedModels()
  const [next]=ai.agentVariants(base)
  assert.notEqual(next.id,original.id)
  await change({...custom,endpoint:address+'/elsewhere'})
  assert.equal(ai.agentModel(next.id),undefined)
  await ai.scanSavedModels()
  const [moved]=ai.agentVariants(base)
  await change({op:'remove',provider:custom.provider})
  await change({...custom,endpoint:address+'/elsewhere'})
  await ai.scanSavedModels()
  const [recreated]=ai.agentVariants(base)
  assert.notEqual(recreated.id,moved.id)
  await assert.rejects(ai.agentCompletion(moved.id,{system:'Fixture',user:'Test'},undefined,'mac'),problem(409))
  assert.equal(fetcher.calls.length,5)
})

test('a late listing cannot replace a newer, saved connection',async t=>{
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  const {ai,change}=fixture(directory(t),async()=>{
    started.resolve()
    await finish.promise
    return Response.json({data:[{id:'old-list'}]})
  })
  await change(paid)
  const scan=ai.scanSavedModels()
  await started.promise
  await change({...paid,apiKey:fixtureKey,model:'new-selection'})
  finish.resolve()
  await scan
  assert.deepEqual(ai.agentVariants('saved:openai'),[])
  assert.equal(ai.agentModel('saved:openai').model,'new-selection')
})

test('custom Ollama normalizes API, reverse proxy and compatible model URLs, with HTTPS for public servers',()=>{
  for(const [raw,normalized] of [
    [address,address+'/api/'],[address+'/api/chat',address+'/api/'],[address+'/api/tags/',address+'/api/'],
    [address+'/api/generate',address+'/api/'],[address+'/v1/models',address+'/v1/'],
    [address+'/v1/chat/completions/',address+'/v1/'],['http://localhost:11500','http://localhost:11500/api/'],
    ['http://[::1]:11434/api','http://[::1]:11434/api/'],['http://100.64.0.1','http://100.64.0.1/api/'],
    ['http://192.168.0.2:9123/','http://192.168.0.2:9123/api/']
  ]) assert.equal(ollamaEndpoint(raw),normalized)
  for(const raw of ['http://public.invalid','http://100.128.0.1','http://172.32.0.1','file:///tmp/model',
    'https://user@fixture-server.invalid',address+'#part',address+'?query=1',address+'/a b',
    address+'\\other',address+'\n',address+'x'.repeat(513),null])
    assert.throws(()=>ollamaEndpoint(raw),problem(400))
})

test('consent, model and rate validation precede persistence or calls to the provider',async t=>{
  const dir=directory(t),fetcher=transport(),{ai,change,hub}=fixture(dir,fetcher)
  for(const invalid of [{consent:false},{consent:undefined},{provider:'unsupported'},{apiKey:null},
    {apiKey:'invalid key'},{endpoint:address},{model:otherKey},{model:'../invalid'},{enabled:'true'},
    {rates:{input:1}},{rates:{...rates,cached:-1}},{rates:{...rates,output:Infinity}},{rates:{...rates,units:'tokens'}}])
    await assert.rejects(change({...paid,...invalid}),problem(400))
  await assert.rejects(change({...custom,endpoint:'http://192.168.1.3:11434'}),problem(400))
  await assert.rejects(change({...custom,op:'list',endpoint:'http://100.70.1.2/api'}),problem(400))
  hub.thinking=true
  await assert.rejects(change(paid),problem(409))
  hub.thinking=false
  hub.data.goals.push({state:'active',mode:'write'})
  await assert.rejects(change(paid),problem(409))
  assert.equal(fetcher.calls.length,0)
  assert.equal(existsSync(join(dir,'secrets')),false)
  assert.equal(ai.info().provider,'commands')
})

test('the file-backed connection survives restart, remains bound to its URL and stays out of public state',async t=>{
  const dir=directory(t)
  const fetcher=transport(answer,{models:[{name:'fixture:large'},{name:fixtureKey},{name:'../not-a-model'}]})
  const initial=fixture(dir,fetcher)
  sanitized(await initial.change({...custom,endpoint:address+'/api/chat',rates}))
  const {ai,hub,metrics,change,chat}=fixture(dir,fetcher)
  assert.equal(ai.info().provider,'ollama-custom')
  assert.equal(ai.info().local,false)
  const desc=await change({op:'describe'})
  assert.equal(desc.storage,'file')
  assert.deepEqual(desc.configs['ollama-custom'],{model:custom.model,endpoint:address+'/api/',hasKey:true,rates})
  sanitized(desc,true)
  const reply=await chat('mac')
  assert.equal(reply.reply,answer.message.content)
  const result=metrics.view('mac')
  assert.equal(result.total.cost,(16*2+6*5)/1e6)
  assert.equal(result.total.external,1)
  assert.equal(result.total.measured,1)
  sanitized([reply,hub.state('mac'),ai.info(),result,readFileSync(hub.file,'utf8')])
  const list={...custom,op:'list',apiKey:undefined}
  const discovery=await change({...list,endpoint:address+'/api/tags/'})
  assert.deepEqual(discovery.models,[custom.model])
  sanitized(discovery)
  for(const op of ['set','list'])
    await assert.rejects(change({...list,op,endpoint:address+'/different'}),problem(400))
  assert.deepEqual(fetcher.calls.map(c=>c.url),[address+'/api/chat',address+'/api/tags'])
  for(const call of fetcher.calls){
    assert.equal(call.headers.get('authorization'),'Bearer '+fixtureKey)
    sanitized([call.body,call.url],true)
  }
  const secrets=join(dir,'secrets'),file=join(secrets,'ai-connections.json'),wrap=join(secrets,'ai-wrapping.key')
  assert.ok(!readFileSync(file,'utf8').includes(fixtureKey))
  assert.equal(statSync(wrap).size,32)
  if(process.platform!=='win32'){
    assert.equal(statSync(secrets).mode&0o777,0o700)
    for(const f of [file,wrap]) assert.equal(statSync(f).mode&0o777,0o600)
  }
  await change({op:'remove',provider:'ollama-custom'})
  assert.equal(hub.think,null)
  assert.deepEqual((await fixture(dir).change({op:'describe'})).configs,{})
})

test('keychain helper reopens one profile, separates providers and never falls back to a file key',async t=>{
  const dir=directory(t),{helper,keys,requests}=fakeHelper()
  const fetcher=transport({output_text:'From a configured service'},{done:true,message:{content:'Other service'}})
  const first=fixture(dir,fetcher,helper)
  await first.change(custom)
  await first.change(paid)
  assert.deepEqual(requests.map(r=>r.create),[true,false])
  const second=fixture(dir,fetcher,helper)
  assert.equal((await second.change({op:'describe'})).storage,'keychain')
  assert.equal((await second.chat('mac')).reply,'From a configured service')
  await second.change({...custom,apiKey:undefined})
  await second.change({op:'remove',provider:'openai'})
  assert.equal((await second.chat('mac')).reply,'Other service')
  assert.deepEqual(fetcher.calls.map(c=>c.headers.get('authorization')),['Bearer '+otherKey,'Bearer '+fixtureKey])
  assert.equal(new Set(requests.map(r=>r.id)).size,1)
  const file=readFileSync(join(dir,'secrets','ai-connections.json'),'utf8')
  for(const marker of [fixtureKey,otherKey,...keys.values()]) assert.ok(!file.includes(marker))
  keys.clear()
  for(const helperMode of [helper,null,async()=>({key:'short'})]){
    const {chat,change}=fixture(dir,fetcher,helperMode)
    const result=await chat('mac')
    assert.ok(result.error)
    sanitized(result)
    await assert.rejects(change({...custom,op:'list',apiKey:null}),problem(503))
  }
  assert.equal(fetcher.calls.length,2)
  assert.equal(existsSync(join(dir,'secrets','ai-wrapping.key')),false)
})

test('invalid store contents or mismatched saved metadata fail closed, preserving existing data',async t=>{
  const dir=directory(t),store=providerStore(dir)
  const sealed=await store.seal(custom.provider,address,fixtureKey)
  const record={model:custom.model,endpoint:address,sealed}
  store.save({[custom.provider]:record})
  const fresh=providerStore(dir)
  assert.equal(await fresh.open(custom.provider,record),fixtureKey)
  await assert.rejects(fresh.open('openai',record),problem(503))
  await assert.rejects(fresh.open(custom.provider,{...record,endpoint:address+'/changed'}),problem(503))
  const corrupt=Buffer.from(sealed,'base64')
  corrupt[corrupt.length-1]^=1
  await assert.rejects(fresh.open(custom.provider,{...record,sealed:corrupt.toString('base64')}),problem(503))
  const wrap=join(dir,'secrets','ai-wrapping.key')
  if(process.platform!=='win32'){
    chmodSync(wrap,0o644)
    await assert.rejects(fresh.open(custom.provider,record),problem(503))
  }
  rmSync(wrap)
  await assert.rejects(fresh.seal('openai',undefined,otherKey),problem(503))
  assert.equal(existsSync(wrap),false)
  const file=join(dir,'secrets','ai-connections.json')
  for(const invalid of ['invalid JSON','{}',JSON.stringify({version:2,connections:{}}),'x'.repeat(97*1024)]){
    writeFileSync(file,invalid)
    const broken=providerStore(dir)
    assert.throws(()=>broken.all(),problem(503))
    assert.throws(()=>broken.save({}),problem(503))
    assert.equal(readFileSync(file,'utf8'),invalid)
  }
})

test('Apple availability, regular chat selection and a separate authoring choice are independent',async t=>{
  const dir=directory(t),calls=[]
  const native=async(input,args)=>{
    calls.push({input,args})
    return {reply:'Written locally',usage:{input:10,output:3}}
  }
  const {ai,change,hub,chat}=fixture(dir,transport(),null,native)
  const descriptor=await change({op:'describe'})
  assert.equal(descriptor.provider,'commands')
  assert.equal(descriptor.defaultProvider,'commands')
  assert.equal(descriptor.appleAvailable,true)
  assert.equal(descriptor.enabled,false)
  assert.equal(ai.agentModel('current').enabled,false)
  assert.equal(hub.state('mac').canThink,false)
  hub.edit({kind:'profile',name:'Fixture',intelligence:true})
  assert.equal(ai.ready('mac'),false,'The legacy profile flag never grants a provider')
  assert.equal(hub.think,null)
  assert.deepEqual(calls,[])
  assert.equal(ai.agentModel('apple').enabled,true)
  const task={write:true,user:'Synthetic passage',system:'Summarize this passage.'}
  await assert.rejects(ai.agentCompletion('apple',task,undefined,'guest'),problem(403))
  assert.deepEqual(await ai.agentCompletion('apple',task,undefined,'mac'),
    {text:'Written locally',usage:{input:10,output:3}})
  assert.deepEqual(calls,[{input:{text:task.system+'\n\n'+task.user,context:'',capabilities:[]},args:['--write']}])
  assert.equal(hub.think,null,'A writing request cannot opt regular chat into Apple')
  const unavailable=fixture(dir,transport(),null,null)
  assert.equal(unavailable.ai.info().appleAvailable,false)
  assert.equal(unavailable.ai.agentModel('apple'),undefined)
  await assert.rejects(unavailable.change({op:'set',provider:'apple'}),problem(409))
  await assert.rejects(change({op:'set',provider:'apple',apiKey:fixtureKey}),problem(400))
  await change({op:'set',provider:'apple',enabled:true})
  assert.equal((await chat('mac')).reply,'Written locally')
  assert.equal(fixture(dir,transport(),null,native).ai.info().provider,'apple')
  assert.equal(fixture(dir).ai.info().provider,'commands','Missing Apple runtime cannot route to another provider')
  await change(custom)
  assert.equal(fixture(dir,transport(),null,native).ai.info().provider,custom.provider)
  const reset=await change({op:'remove',provider:custom.provider})
  assert.equal(reset.provider,'commands')
  assert.equal(reset.enabled,false)
  assert.equal(fixture(dir,transport(),null,native).ai.info().provider,'commands')
  assert.equal(calls.length,2)
})

test('members stay on built-in commands when an owner chooses an external model',async t=>{
  const dir=directory(t),fetcher=transport(answer,answer)
  const {ai,change,hub,pair,chat,metrics}=fixture(dir,fetcher,null,apple)
  const member=hub.manage({op:'create',name:'Member'}).account.id
  const owner=pair(),browser=pair('web'),guest=pair('windows',member)
  hub.share('mac',{deviceId:'mac',capabilities:['note'],accountId:member})
  await change({...custom,rates})
  for(const id of [owner,browser]){
    assert.equal(ai.info(id).provider,custom.provider)
    assert.deepEqual(ai.rates(id),rates)
    assert.equal((await chat(id)).reply,answer.message.content)
  }
  assert.equal(ai.info(guest).provider,'commands')
  assert.equal(ai.enabled(guest),false)
  assert.equal(ai.rates(guest),undefined)
  assert.notEqual((await hub.ask(guest,{target:'mac',...prompt})).reply,'Default model')
  assert.deepEqual(await hub.think(prompt,['--write'],{owner:guest}),{available:false})
  assert.equal(metrics.view(guest).total.external,0)
  assert.equal(metrics.view(owner).total.external,2)
  sanitized([ai.info(guest),hub.state(guest),metrics.view(guest),metrics.view(owner)])
  const noNative=fixture(dir,fetcher)
  assert.equal(noNative.ai.enabled(guest),false)
  assert.deepEqual(await noNative.chat(guest),{available:false})
  await change({...custom,enabled:false,apiKey:undefined})
  assert.deepEqual(await chat(owner),{available:false})
  assert.equal(fetcher.calls.length,2)
})

test('expiry during asynchronous keychain access prevents dispatch, and conflicting settings writes wait',async t=>{
  const dir=directory(t),fetcher=transport()
  const {helper}=fakeHelper()
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  const keychain=async request=>{
    if(!request.create){started.resolve();await finish.promise}
    return helper(request)
  }
  const {ai,hub,change,pair}=fixture(dir,fetcher,keychain)
  const browser=pair('web')
  await change(paid)
  const pending=ai.engine()(prompt,['--chat'],undefined,browser)
  await started.promise
  hub.data.devices.find(d=>d.id===browser).expiresAt=new Date(0).toISOString()
  finish.resolve()
  assert.deepEqual(await pending,{available:false})
  assert.equal(fetcher.calls.length,0)
  assert.equal(ai.info(browser).provider,'commands')
  const saving=change(custom)
  await assert.rejects(change({op:'remove',provider:'openai'}),problem(409))
  await saving
  assert.equal(ai.info().provider,'ollama-custom')
})

test('provider errors and a reflected fixture key stay out of replies, account usage and persisted chat state',async t=>{
  const details='do-not-display '+address+' '+fixtureKey
  const fetcher=transport(new Error(details),Response.json({error:{message:details}},{status:401}),
    new Error(details),Response.json({error:details},{status:429}),{...answer,message:{content:details}})
  const {hub,metrics,change}=fixture(directory(t),fetcher)
  await change(custom)
  for(let i=0;i<2;i++) await assert.rejects(change({...custom,op:'list',apiKey:undefined}),problem(503))
  for(let i=0;i<3;i++){
    const result=await hub.ask('mac',{target:'mac',...prompt})
    assert.equal(result.failed,true)
    assert.equal(result.job,null)
    sanitized(result)
  }
  const report=metrics.view('mac')
  assert.equal(report.total.failed,3)
  assert.equal(report.total.missingUsage,2)
  assert.equal(report.total.unpriced,3)
  assert.equal(report.total.measured,1)
  sanitized([report,hub.state('mac'),readFileSync(hub.file,'utf8')])
  assert.equal(fetcher.calls.length,5)
})

test('switching to classic local Ollama drops external credentials and restores the default after reset',async t=>{
  const tags={models:[{name:'tiny',size:1024},{name:'local:3b',size:2000000},{name:'remote',size:2000000,remote_model:'hosted'}]}
  const fetcher=transport(tags,tags,answer)
  const dir=directory(t)
  const {ai,hub,change,chat}=fixture(dir,fetcher,null,apple)
  await change(custom)
  const local=await change({op:'set',provider:'ollama',model:'local:3b'})
  assert.equal(local.local,true)
  assert.deepEqual(fixture(dir,transport(),null,apple).ai.info(),local)
  assert.equal(ai.rates('mac'),undefined)
  assert.equal((await chat('mac')).reply,answer.message.content)
  assert.deepEqual(fetcher.calls.map(c=>c.url),['tags','tags','chat'].map(p=>'http://127.0.0.1:11434/api/'+p))
  for(const call of fetcher.calls) assert.equal(call.headers.has('authorization'),false)
  assert.equal((await change({op:'set',model:''})).provider,'commands')
  assert.equal(hub.think,null)
  assert.equal(hub.data.profile.aiProvider,undefined)
  assert.equal(hub.data.profile.aiModel,undefined)
  assert.equal((await change({op:'describe'})).configs[custom.provider].hasKey,true)
})

test('custom server paths and model IDs cannot persist an accidentally pasted API key',async t=>{
  const dir=directory(t),fetcher=transport(),{change}=fixture(dir,fetcher)
  const encoded='%73'+fixtureKey.slice(1)
  for(const suffix of [fixtureKey,encoded])
    await assert.rejects(change({...custom,endpoint:address+'/'+suffix}),problem(400))
  await assert.rejects(change({...custom,model:'alias-'+fixtureKey}),problem(400))
  assert.equal(fetcher.calls.length,0)
  assert.equal(existsSync(join(dir,'secrets','ai-connections.json')),false)
})

test('dashboard settings remain local while paired browsers may use their own account model',async t=>{
  const dir=directory(t),fetcher=transport(answer),{helper}=fakeHelper()
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],sample:()=>({cores:2}),browserOrigin:'loopback',
    releaseDir:join(dir,'empty'),token:randomUUID(),instance:null,think:null,execute:null,providerFetch:fetcher,providerKey:helper})
  try{
    const local='http://127.0.0.1:'+app.port
    const remote=app.browserURL
    assert.equal(new URL(remote).hostname,'127.0.0.1')
    const request=async(origin,path,headers,data,status=200)=>{
      const response=await fetch(origin+'/v1/'+path,{method:data?'POST':'GET',redirect:'error',
        headers:{...headers,'content-type':'application/json'},body:data&&JSON.stringify(data)})
      assert.equal(response.status,status)
      const body=await response.json()
      sanitized(body,path==='intelligence' && origin===local && data?.op==='describe')
      return {body,cookie:response.headers.get('set-cookie')?.split(';')[0]}
    }
    const dashboard=async(path,data)=>(await request(local,path,{authorization:'Bearer '+app.token},data)).body
    await request(local,'intelligence',{},{op:'describe'},401)
    await dashboard('intelligence',custom)
    const desc=await dashboard('intelligence',{op:'describe'})
    assert.equal(desc.configs[custom.provider].hasKey,true)
    const {link}=await dashboard('browser/invite',{accountId:'owner'})
    const code=new URLSearchParams(new URL(link).hash.slice(1)).get('join')
    const {cookie}=await request(remote,'pair',{origin:remote},{code,platform:'web',name:'Test browser',capabilities:[]})
    const peer=async(path,data,status)=>(await request(remote,path,{cookie,origin:remote},data,status)).body
    for(const op of ['describe','set','list','remove']) await peer('intelligence',{op,provider:custom.provider},404)
    assert.equal((await peer('state')).intelligence.provider,custom.provider)
    assert.equal((await peer('ask',{...prompt,target:'mac',chatId:randomUUID()})).reply,answer.message.content)
    assert.equal((await peer('state')).metrics.total.external,1)
    assert.equal((await dashboard('state')).metrics.total.external,1)
    assert.equal(fetcher.calls.length,1)
    sanitized(readFileSync(join(dir,'luma.json'),'utf8'))
  }finally{app.close()}
})

// Who may do what (hub/connections.js, Contract Q).
const {registry}=actions
const uuid=n=>`${String(n).repeat(8)}-1111-4111-8111-111111111111`
const owner=uuid(1), member=uuid(2), constellation=uuid(3), workspace=uuid(4), coordinator=uuid(5), s1=uuid(6), s2=uuid(7), phone=uuid(8)
const press={version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',own_note_save:'press',web_address:'press'}
const pressed=registry.actions.filter(row=>row.review.connection==='press').map(row=>row.id)

const grant=(scope,actions,extra={})=>({scope,targets:'none',providers:'none',universes:'none',automations:'none',actions,...extra})
const basic=[grant('status',['luma.status','luma.check','luma.stop']),grant('ask',['luma.ask','files.read'])]
const reading=[...basic,grant('notes:read',['notes.read'])]
const record=(id,label,extra={})=>({v:1,id,account:owner,confirmedBy:owner,constellation,door:'local',device:'none',label,
  reportedName:label,scopes:basic,registryRevision:registry.revision,grantRevision:1,limits:{},switches:press,
  approved:{by:owner,at:1,surface:'app'},lastUse:null,base:'active',holds:[],...extra})

const channel=(extra={})=>({via:'local',account:{id:owner,standing:'owner'},constellation,workspace,machine:coordinator,
  deviceClass:'hub',shares:0,label:null,handle:null,capability:null,peer:{pid:1,path:'/synthetic'},insideRun:false,proof:null,...extra})
const person=(extra={})=>contract.requester({kind:'coordinator',id:coordinator,account:{id:owner,standing:'owner'},constellation,
  workspace,machine:coordinator,grant:'none',origin:'none',author:{kind:'owner',id:owner,label:'none'},...extra})
const agent=(id,extra={})=>person({kind:'connection',id,grant:1,origin:{connection:id,grant:1},
  author:{kind:'connection',id,label:'none'},...extra})

const confirmed={passport:true,owner:true}

function world({machineId}={}){
  const stand=doubles({lib:{contract,identity,operations,registry:actions}})
  const {clock,random,authority}=stand.ports
  const access=createAccess({clock,random,registry,authority,bridge:stand.parts.bridge,machineId})
  const journal=openJournal({store:createStore({clock}),clock,moves:contract.moves,
    versions:[contract.contractVersion,contract.contractVersion-1]})
  const {view}=journal
  // access gives the bodies. Who appends them puts the head of Contract J on each.
  const head={epoch:1,workspace,account:owner,run:null,step:null,operation:null,
    requester:{kind:'coordinator',id:coordinator,account:owner,machine:coordinator,grant:'none',origin:'none'}}
  const headed=entries=>entries.map(entry=>({...head,...entry}))
  const write=entries=>journal.transact(()=>({entries:headed(entries),changes:[],value:null}),{flush:true})
  const call=async fn=>journal.transact(at=>{
    const answer=fn(at)
    return {entries:headed(answer.entries),changes:[],value:answer}
  },{flush:true})
  const change=request=>call(at=>access.change(at,{by:null,reason:null,confirmed:null,record:null,...request}))
  const make=async(...args)=>{
    const answer=await change({op:'make',id:args[0],record:record(...args),confirmed})
    assert.equal(answer.ok,true,JSON.stringify(answer))
  }
  // A record as a store might hold it, past the checks of change.
  const stored=(...args)=>write([{type:'connection',record:record(...args)}])
  return {access,stand,journal,view,authority,bridge:stand.parts.bridge,write,call,change,make,stored,clock}
}
const state=(w,id)=>w.access.stateOf(w.view,id)
const holds=(w,id)=>w.view.connection(id).holds.map(hold=>hold.kind+':'+hold.by).sort()

test('a requester comes only from a channel, and one in the call is refused', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  const app=w.access.stamp(w.view,channel({via:'app',deviceClass:'desktop'}))
  assert.deepEqual(app,{ok:true,requester:person()})
  const agentCall=w.access.stamp(w.view,channel({label:'atlas'}))
  assert.deepEqual(agentCall.requester,agent('conn_a'))
  const web=w.access.stamp(w.view,channel({via:'portal',machine:'none',handle:'web_1',proof:'passport-session'}))
  assert.deepEqual([web.requester.kind,web.requester.id,web.requester.machine],['web','web_1','none'])
  const device=w.access.stamp(w.view,channel({via:'device',machine:phone}))
  assert.deepEqual([device.requester.kind,device.requester.id],['device',phone])
  const schedule=w.access.stamp(w.view,channel({via:'schedule',handle:'schedule_1'}))
  assert.deepEqual([schedule.requester.kind,schedule.requester.id],['schedule','schedule_1'])
  for(const extra of [{requester:person()},{door:'local'},{origin:'none'}]){
    const refused=w.access.stamp(w.view,channel({label:'atlas',...extra}))
    assert.deepEqual([refused.ok,refused.code,refused.entries],[false,'invalid_input',[]])
  }
  assert.equal(w.access.stamp(w.view,channel({via:'relay'})).code,'not_connected')
  const inCall=registry.validate(registry.action('luma.status'),{requester:person()})
  assert.deepEqual([inCall.ok,inCall.code],[false,'invalid_input'])
  await w.journal.close()
})

test('a requester of a run comes from its capability, its run and its open launch', async () => {
  const w=world()
  const from={kind:'coordinator',id:coordinator,account:owner,machine:coordinator,grant:'none',origin:'none'}
  const head=entry=>({epoch:1,workspace,account:owner,requester:from,run:'run_1',step:null,operation:'op_1',...entry})
  const target={kind:'machine',id:s1,revision:null}
  const launch={v:1,operation:'op_launch',run:'run_1',step:0,machine:s1,provider:'synthetic',connection:'route_1',
    action:'tasks.run',version:1,target,digest:'d',requester:from,actor:from,workspace,goal:'text_goal',continuity:null,
    inputs:[],model:'m',effort:null,mode:'default',permission:'default',routeRevision:'r1',
    budget:{calls:1,wallMs:1,outputBytes:1,hold:'hard'},epoch:1,deadline:99,lostContactMs:1,needsApprover:false,
    approver:null,bridge:'none',resultTo:{chat:'chat_1',turn:null}}
  await w.write([
    head({type:'run.opened',chat:'chat_1',turn:null,kind:'command',parent:null,contract:1,registry:1,asked:[],deadline:null,
      automation:null,draftedBy:null}),
    head({type:'operation.reserved',action:'tasks.run',version:1,target,digest:'d',input:'text_in',chat:null,origin:'client',
      keySha:'k',minted:false,separateFrom:null,deadline:null,base:null,commit:null,
      admission:{via:'app',connection:'none',grant:'none',epoch:1,registry:1,switches:null,standing:'owner',constellation,review:false,at:1}})
  ])
  const {capability}=w.bridge.open({run:'run_1',launch:'op_launch',epoch:1,connection:null})
  const over=channel({via:'bridge',capability,machine:s1})
  assert.equal(w.access.stamp(w.view,over).code,'not_connected')
  await w.write([head({type:'launch.intended',step:0,launch,attempt:1,label:null})])
  assert.deepEqual(w.access.stamp(w.view,over).requester,
    contract.bridgeOf(person(),'run_1','synthetic'))
  assert.equal(w.access.stamp(w.view,channel({via:'bridge',capability:'unknown'})).code,'not_connected')
  await w.journal.close()
})

test('each door finds its own key and never another door\'s', async () => {
  const w=world()
  await w.make('conn_local','atlas')
  await w.make('conn_paired','basil',{door:'paired',device:s1})
  await w.make('conn_hosted','cedar',{door:'hosted',device:'agents.example'})
  const found=extra=>w.access.find(w.view,channel(extra))?.id??null
  assert.equal(found({label:'atlas'}),'conn_local')
  assert.equal(found({via:'paired',machine:s1,label:'basil'}),'conn_paired')
  assert.equal(found({via:'hosted',machine:'none',handle:'conn_hosted'}),'conn_hosted')
  assert.equal(found({label:'basil'}),null)
  assert.equal(found({label:'cedar',handle:'conn_hosted'}),null)
  assert.equal(found({via:'paired',machine:s1,label:'atlas'}),null)
  assert.equal(found({via:'paired',machine:s2,label:'basil'}),null)
  assert.equal(found({via:'hosted',handle:'conn_local',label:'atlas'}),null)
  assert.equal(found({via:'app',label:'atlas'}),null)
  assert.equal(found({label:'atlas',account:{id:member,standing:'member'}}),null)
  assert.equal(w.access.stamp(w.view,channel({label:'basil'})).code,'not_connected')
  // A label that was ended may be given again, and the new connection is the one found.
  await w.change({op:'end',id:'conn_local'})
  assert.equal(found({label:'atlas'}),'conn_local')
  await w.make('conn_local2','atlas')
  assert.equal(found({label:'atlas'}),'conn_local2')
  await w.journal.close()
})

test('every state gives its code, and a suspension keeps its reason', async () => {
  const w=world()
  const cases=[
    ['conn_1',{base:'pending'},null,{state:'pending',code:'not_connected'}],
    ['conn_2',{},null,{state:'active',code:null}],
    ['conn_3',{},{op:'pause',by:'owner'},{state:'paused',code:'paused'}],
    ['conn_4',{},{op:'suspend',by:'sign-out'},{state:'suspended',code:'signed_out'}],
    ['conn_5',{},{op:'suspend',by:'machine'},{state:'suspended',code:'paused'}],
    ['conn_6',{},{op:'suspend',by:'account-link'},{state:'suspended',code:'paused'}],
    ['conn_7',{},{op:'restore',by:'backup'},{state:'restored',code:'restored'}],
    ['conn_8',{},{op:'end'},{state:'ended',code:'ended'}]
  ]
  for(const [n,[id,extra,request,expected]] of cases.entries()){
    await w.make(id,'agent-'+'abcdefgh'[n],extra)
    if(request) await w.change({id,...request})
    assert.deepEqual(state(w,id),expected,id)
  }
  assert.deepEqual(['conn_4','conn_5','conn_6'].map(id=>holds(w,id)),
    [['suspension:sign-out'],['suspension:machine'],['suspension:account-link']])
  assert.deepEqual(state(w,'conn_none'),{state:null,code:'not_connected'})
  // Ended is final.
  for(const op of ['resume','pause','regrant','widen','end']){
    const answer=await w.change({op,id:'conn_8',by:'owner',confirmed})
    assert.deepEqual([answer.ok,answer.code,answer.entries],[false,'ended',[]],op)
  }
  await w.journal.close()
})

test('labels that look alike are refused', async () => {
  const w=world()
  const taken=['atlas-1','mars','so5']
  for(const [n,label] of taken.entries()) await w.make('conn_'+n,label)
  const tries=['atlas1','at-las-i','atlasl','atias-1','rnars','mar5','s05','s-o-s','mars']
  for(const label of tries){
    const answer=await w.change({op:'make',id:'conn_x',record:record('conn_x',label),confirmed})
    assert.deepEqual([answer.ok,answer.code,answer.at],[false,'invalid_input','label'],label)
  }
  for(const label of ['','-atlas','Atlas','a_b','a'.repeat(33)]){
    const answer=await w.change({op:'make',id:'conn_x',record:record('conn_x',label),confirmed})
    assert.equal(answer.at,'label',label)
  }
  await w.make('conn_ok','basil')
  const renamed=await w.change({op:'widen',id:'conn_ok',record:record('conn_ok','rnars'),confirmed})
  assert.equal(renamed.at,'label')
  await w.journal.close()
})

test('a new machine and a new action join no old grant', async () => {
  const w=world()
  const scopes=[...basic,grant('tasks:run',['tasks.run'],{targets:[s1],providers:[{machine:s1,provider:'claude'}]}),
    grant('notes:read',['notes.read']),grant('machines:read',['machines.inspect'],{targets:[s1]})]
  await w.make('conn_a','atlas',{scopes})
  const rights=w.access.rights(w.view,agent('conn_a'))
  assert.deepEqual([...rights.scopes].sort(),['ask','machines:read','notes:read','status','tasks:run'])
  assert.deepEqual([...rights.actions].sort(),
    ['files.read','luma.ask','luma.check','luma.status','luma.stop','machines.inspect','notes.read','tasks.run'])
  assert.deepEqual([...rights.targets.get('tasks:run')],[s1])
  assert.equal(rights.targets.get('notes:read'),'all')
  assert.deepEqual([...rights.targets.get('ask')],[])
  assert.deepEqual([...rights.providers],[s1+'/claude'])
  assert.deepEqual([...rights.universes],[])
  assert.deepEqual([...rights.automations],[])
  assert.equal(rights.revision,registry.revision)
  // The owner's own rights do take in a new machine and every action of the registry.
  const own=w.access.rights(w.view,person())
  assert.equal(own.actions.size,registry.actions.length)
  assert.deepEqual([own.providers,own.universes,own.automations],['all','all','all'])
  assert.ok(contract.scopes.every(scope=>own.scopes.has(scope) && own.targets.get(scope)==='all'))
  // Status is held whatever the record lists.
  await w.make('conn_b','basil',{scopes:[grant('ask',['luma.ask'])]})
  assert.deepEqual([...w.access.rights(w.view,agent('conn_b')).actions].sort(),
    ['luma.ask','luma.check','luma.status','luma.stop'])
  // Widening takes the confirmation of the grant steps, and narrowing cannot widen.
  const wider=record('conn_b','basil',{scopes:reading})
  for(const op of ['widen','narrow']){
    const answer=await w.change({op,id:'conn_b',record:wider})
    assert.deepEqual([answer.ok,answer.code],[false,'needs_person'],op)
  }
  assert.equal((await w.change({op:'narrow',id:'conn_b',record:record('conn_b','basil',{scopes:[]})})).ok,true)
  assert.equal((await w.change({op:'widen',id:'conn_b',record:wider,confirmed})).ok,true)
  assert.equal(w.view.connection('conn_b').grantRevision,3)
  assert.ok(w.access.rights(w.view,agent('conn_b')).actions.has('notes.read'))
  // Targets 'none' under notes means every note, so it is wider than one named note.
  const one=[...basic,grant('notes:read',['notes.read'],{targets:['note_1']})]
  assert.equal((await w.change({op:'narrow',id:'conn_b',record:record('conn_b','basil',{scopes:one})})).ok,true)
  const every=await w.change({op:'narrow',id:'conn_b',record:record('conn_b','basil',{scopes:reading})})
  assert.equal(every.code,'needs_person')
  assert.equal((await w.change({op:'widen',id:'conn_b',record:wider,confirmed})).ok,true)
  for(const request of [{limits:{asksPerDay:500}},{limits:{asksPerDay:1}}]){
    const answer=await w.change({op:'narrow',id:'conn_b',record:record('conn_b','basil',{scopes:reading,...request})})
    assert.equal(answer.code,'needs_person')
  }
  await w.journal.close()
})

test('a switch with another value is refused and nothing starts', async () => {
  const w=world()
  const scopes=[...reading,grant('tasks:run',['tasks.run'],{targets:[s1]}),grant('web:read',['web.read']),
    grant('notes:write',['notes.save'])]
  const granted=['luma.ask','tasks.run','web.read','notes.save']
  const bad=[{...press,reasoning_start:'standing'},{...press,web_address:'never'},{...press,more:'press'},
    {...press,version:2},(({device_action,...rest})=>rest)(press),{}]
  // The journal writes no record with a missing or another name, so these stand in a view of the test's own.
  const held=[record('conn_ok','atlas',{scopes}),...bad.map((switches,n)=>record('conn_'+n,'agent-'+n,{scopes,switches}))]
  const view={connections:()=>held,connection:id=>held.find(one=>one.id===id)??null,setting:()=>undefined}
  const rights=id=>w.access.rights(view,agent(id))
  assert.ok(granted.every(id=>rights('conn_ok').actions.has(id)))
  for(const [n,switches] of bad.entries()){
    const id='conn_'+n
    const {actions,scopes:kept}=rights(id)
    assert.deepEqual(pressed.filter(action=>actions.has(action)),[],JSON.stringify(switches))
    // The reads stay, and the connection stays active.
    assert.ok(actions.has('notes.read') && kept.has('notes:read'))
    assert.equal(w.access.stateOf(view,id).state,'active')
    assert.deepEqual(pressed.filter(action=>w.access.union(view,id).actions.has(action)).sort(),[...granted].sort(),
      'the union still holds what conn_ok may start')
  }
  await w.journal.close()
})

test('the four rights are separate for each requester kind', async () => {
  const w=world()
  const rights=['raise','answer','configure','hand-to-person']
  const row=requester=>rights.filter(right=>w.access.may(requester,right))
  const from=(kind,extra={})=>person({kind,id:kind+'_1',...extra})
  assert.deepEqual(row(person()),rights)
  assert.deepEqual(row(from('web')),rights)
  assert.deepEqual(row(from('device')),['raise','answer'])
  for(const kind of ['schedule','run']) assert.deepEqual(row(from(kind)),['raise'],kind)
  assert.deepEqual(row(agent('conn_a')),['raise'])
  for(const kind of ['coordinator','web','run'])
    assert.deepEqual(row(from(kind,{origin:{connection:'conn_a',grant:1}})),['raise'],kind+' with an origin')
  for(const standing of ['member','other','guest'])
    for(const kind of ['coordinator','web'])
      assert.deepEqual(row(from(kind,{account:{id:member,standing}})),['raise'],standing)
  assert.equal(w.access.may(person(),'approve'),false)
  await w.journal.close()
})

test('a member and a guest reach no provider', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  for(const standing of ['member','other','guest']){
    const from=person({kind:'web',id:'web_1',account:{id:member,standing},author:{kind:'external',id:member,label:'none'}})
    const rights=w.access.rights(w.view,from)
    assert.deepEqual([...rights.scopes],standing==='member'?['devices:propose']:[])
    assert.deepEqual([rights.actions.size,rights.providers.size,rights.universes.size,rights.automations.size],[0,0,0,0])
    assert.ok([...rights.targets.values()].every(set=>set.size===0))
    // A connection of the owner gives nothing to another account that names it.
    const borrowed=w.access.rights(w.view,agent('conn_a',{account:{id:member,standing}}))
    assert.deepEqual([borrowed.scopes.size,borrowed.actions.size],[0,0])
  }
  await w.journal.close()
})

test('no record can hold a standing grant', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  const standing={...press,own_note_save:'standing'}
  const held=record('conn_a','atlas',{switches:standing})
  for(const request of [{op:'make',id:'conn_b',record:record('conn_b','basil',{switches:standing})},
    {op:'widen',id:'conn_a',record:held},{op:'narrow',id:'conn_a',record:held},{op:'regrant',id:'conn_a',record:held}]){
    const answer=await w.change({confirmed,...request})
    assert.deepEqual([answer.ok,answer.code,answer.at,answer.entries],[false,'invalid_input','switches',[]],request.op)
  }
  // Nor is a stored one confirmed again.
  await w.stored('conn_c','cedar',{switches:standing})
  assert.equal((await w.change({op:'regrant',id:'conn_c',confirmed})).at,'switches')
  assert.equal((await w.change({op:'end',id:'conn_c'})).ok,true)
  await w.journal.close()
})

test('the real part has the shape of its stand-in (sameShape)', async () => {
  const w=world()
  assert.deepEqual(sameShape(w.access,'access'),[])
  await w.journal.close()
})

test('the union of a machine\'s connections governs the data rule, combined access, the decline memory and the totals', async () => {
  const w=world()
  await w.make('conn_a','atlas',{scopes:reading})
  await w.make('conn_b','basil',{scopes:[...basic,grant('web:read',['web.read']),
    grant('universe:read',['universe.read'],{universes:['universe_1']})]})
  await w.make('conn_p','cedar',{door:'paired',device:s1,scopes:[grant('media:read',['media.read'])]})
  await w.make('conn_q','delta',{door:'paired',device:s1,scopes:[grant('automation:read',['automations.read'],{automations:['sha_1']})]})
  await w.make('conn_h','ember',{door:'hosted',device:'agents.example',scopes:reading})
  const union=id=>w.access.union(w.view,id)
  for(const id of ['conn_a','conn_b']){
    assert.deepEqual([...union(id).scopes].sort(),['ask','notes:read','status','universe:read','web:read'])
    assert.ok(union(id).actions.has('notes.read') && union(id).actions.has('web.read'))
    assert.equal(union(id).targets.get('notes:read'),'all')
    assert.deepEqual([...union(id).universes],['universe_1'])
  }
  assert.deepEqual([...union('conn_p').scopes].sort(),['automation:read','media:read','status'])
  assert.deepEqual([...union('conn_p').automations],[['automation:read',new Set(['sha_1'])]])
  assert.deepEqual([...union('conn_h').scopes].sort(),['ask','notes:read','status'])
  // Each connection's own rights stay its own.
  assert.ok(!w.access.rights(w.view,agent('conn_b')).actions.has('notes.read'))
  // One that is not active adds nothing.
  await w.change({op:'pause',id:'conn_a',by:'owner'})
  assert.ok(!union('conn_b').scopes.has('notes:read'))
  assert.ok(!union('conn_a').scopes.has('notes:read') && union('conn_a').scopes.has('web:read'))
  assert.equal(union('conn_none').scopes.size,0)
  await w.journal.close()
})

test('one case for each way a pause is lifted', async () => {
  const w=world()
  const cases=[
    ['pause','connection',{by:'connection'}],
    ['pause','owner',{by:'owner',confirmed:{owner:true}}],
    ['pause','declines',{by:'owner',confirmed:{owner:true}}],
    ['suspend','sign-out',{by:'sign-out',confirmed:{passport:true}}],
    ['pause','idle',{op:'regrant',confirmed}],
    ['suspend','machine',{op:'regrant',confirmed}],
    ['suspend','account-link',{op:'regrant',confirmed}],
    ['restore','backup',{op:'regrant',confirmed}]
  ]
  for(const [n,[op,by,lift]] of cases.entries()){
    const id='conn_'+n
    await w.make(id,'agent-'+'abcdefgh'[n])
    await w.change({op,id,by})
    assert.notEqual(state(w,id).state,'active',by)
    // No other act lifts it, and this one does not lift it unconfirmed.
    for(const other of ['connection','owner','sign-out'].filter(other=>other!==lift.by)){
      await w.change({op:'resume',id,by:other,confirmed})
      assert.notEqual(state(w,id).state,'active',by+' after '+other)
    }
    if(lift.confirmed){
      const bare=await w.change({op:'resume',id,...lift,confirmed:null})
      assert.deepEqual([bare.ok,bare.code],[false,'needs_person'],by)
    }
    assert.equal((await w.change({op:'resume',id,...lift})).ok,true,by)
    assert.deepEqual(state(w,id),{state:'active',code:null},by)
  }
  await w.journal.close()
})

test('a connection held for two reasons shows the stronger one, and lifting it leaves the other', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  await w.change({op:'pause',id:'conn_a',by:'owner'})
  await w.change({op:'pause',id:'conn_a',by:'owner'})
  await w.change({op:'suspend',id:'conn_a',by:'sign-out'})
  assert.deepEqual(holds(w,'conn_a'),['pause:owner','suspension:sign-out'])
  assert.deepEqual(state(w,'conn_a'),{state:'suspended',code:'signed_out'})
  await w.change({op:'restore',id:'conn_a',by:'backup'})
  assert.deepEqual(state(w,'conn_a'),{state:'restored',code:'restored'})
  await w.change({op:'resume',id:'conn_a',by:'sign-out',confirmed})
  assert.deepEqual(state(w,'conn_a'),{state:'restored',code:'restored'})
  await w.change({op:'regrant',id:'conn_a',confirmed})
  assert.deepEqual(state(w,'conn_a'),{state:'paused',code:'paused'})
  assert.deepEqual(holds(w,'conn_a'),['pause:owner'])
  await w.journal.close()
})

test('a revocation that is not in the journal yet counts already', async () => {
  const w=world()
  await w.make('conn_a','atlas',{scopes:reading})
  await w.make('conn_b','basil')
  await w.make('conn_c','cedar')
  w.authority.revoke({id:'rev_1',connection:'conn_a',to:'paused',reason:'owner'})
  w.authority.revoke({id:'rev_2',connection:'conn_c',to:'ended',reason:'disconnect'})
  w.authority.revoke({id:'rev_3',connection:'conn_unknown',to:'ended',reason:'disconnect'})
  assert.deepEqual(state(w,'conn_a'),{state:'paused',code:'paused'})
  assert.deepEqual(state(w,'conn_c'),{state:'ended',code:'ended'})
  assert.equal(w.access.rights(w.view,agent('conn_a')).actions.size,0)
  assert.ok(!w.access.union(w.view,'conn_b').scopes.has('notes:read'))
  assert.equal(w.view.connection('conn_a').base,'active')
  assert.deepEqual(holds(w,'conn_a'),[])
  const applied=await w.call(at=>w.access.applying(at))
  assert.deepEqual(applied.changed,['conn_a','conn_c'])
  assert.deepEqual(holds(w,'conn_a'),['pause:owner'])
  assert.equal(w.view.connection('conn_c').base,'ended')
  assert.deepEqual(w.access.applying(w.view),{entries:[],changed:[]})
  // Once applied it stays applied: what the owner lifted does not come back.
  await w.change({op:'resume',id:'conn_a',by:'owner',confirmed})
  assert.equal(state(w,'conn_a').state,'active')
  // A change made before applying ran keeps what was revoked.
  w.authority.revoke({id:'rev_4',connection:'conn_b',to:'suspended',reason:'portal'})
  await w.change({op:'pause',id:'conn_b',by:'declines'})
  assert.deepEqual(holds(w,'conn_b'),['pause:declines','suspension:account-link'])
  await w.journal.close()
})

test('the setting revocation.<id> holds {at, seq}: the time of the row or null, and the seq of the newest activity row when it was applied, or 0, written by applying and by change', async () => {
  const w=world()
  const rows=[{id:'rev_time',at:1790000000000},{id:'rev_zero',at:0},{id:'rev_left_out'},{id:'rev_null',at:null}]
  const times=[1790000000000,0,null,null]
  const written=()=>rows.map(row=>w.view.setting('revocation.'+row.id))
  const values=seq=>times.map(at=>({at,seq}))
  // Asked once for each call that writes a setting, and by no reader of the state.
  let asked=0
  const counted=view=>({...view,activity:()=>{ asked++; return view.activity() }})
  const act=()=>w.write([{type:'activity',kind:'refused',run:null,
    row:{connection:'conn_a',action:'none',target:'none',state:'blocked',receipt:'none',route:'direct',
      count:1,address:null}}])
  await w.make('conn_a','atlas')
  await w.make('conn_b','basil')
  // applying writes it, with 0 while there is no activity.
  for(const row of rows) w.authority.revoke({...row,connection:'conn_a',to:'paused',reason:'owner'})
  w.access.stateOf(counted(w.view),'conn_a')
  w.access.rights(counted(w.view),agent('conn_a'))
  w.access.union(counted(w.view),'conn_a')
  assert.equal(asked,0)
  await w.call(at=>w.access.applying(counted(at)))
  assert.equal(asked,1)
  assert.deepEqual(written(),values(0))
  // A row whose setting stands is not applied again, and nothing is asked for it.
  await w.change({op:'resume',id:'conn_a',by:'owner',confirmed})
  assert.deepEqual(w.access.applying(counted(w.view)),{entries:[],changed:[]})
  assert.equal(asked,1)
  assert.equal(state(w,'conn_a').state,'active')
  // change writes it too, with the seq of the newest activity row.
  await act()
  await act()
  const newest=w.view.activity().at(-1).seq
  assert.ok(newest>0)
  for(const row of rows){
    row.id+='_changed'
    w.authority.revoke({...row,connection:'conn_b',to:'paused',reason:'owner'})
  }
  await w.call(at=>w.access.change(counted(at),{op:'pause',id:'conn_b',by:'declines',reason:null,confirmed:null,record:null}))
  assert.equal(asked,2)
  assert.deepEqual(written(),values(newest))
  await w.change({op:'resume',id:'conn_b',by:'owner',confirmed})
  await w.change({op:'resume',id:'conn_b',by:'connection'})
  assert.deepEqual(w.access.applying(w.view),{entries:[],changed:[]})
  assert.equal(state(w,'conn_b').state,'active')
  await w.journal.close()
})

test('while a restore hold stands, a resume by owner, declines or connection is refused with restored and changes nothing, one by sign-out lifts its own hold alone, and after regrant the earlier pause stands', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  for(const [op,by] of [['pause','owner'],['pause','declines'],['pause','connection'],['suspend','sign-out'],
    ['restore','backup']]) await w.change({op,id:'conn_a',by})
  const before=holds(w,'conn_a')
  for(const by of ['owner','declines','connection']) for(const given of [confirmed,null]){
    const answer=await w.change({op:'resume',id:'conn_a',by,confirmed:given})
    assert.deepEqual([answer.ok,answer.code,answer.entries],[false,'restored',[]],by)
    assert.deepEqual(holds(w,'conn_a'),before,by)
  }
  assert.equal((await w.change({op:'resume',id:'conn_a',by:'sign-out',confirmed})).ok,true)
  assert.deepEqual(holds(w,'conn_a'),before.filter(hold=>hold!=='suspension:sign-out'))
  assert.deepEqual(state(w,'conn_a'),{state:'restored',code:'restored'})
  await w.change({op:'regrant',id:'conn_a',confirmed})
  assert.deepEqual(holds(w,'conn_a'),['pause:connection','pause:declines','pause:owner'])
  assert.deepEqual(state(w,'conn_a'),{state:'paused',code:'paused'})
  await w.journal.close()
})

test('a regrant of a local connection on another machine sets its device to that machine, and a paired connection keeps its device', async () => {
  const w=world({machineId:coordinator})
  await w.make('conn_local','atlas',{device:s1})
  await w.make('conn_paired','basil',{door:'paired',device:phone})
  for(const id of ['conn_local','conn_paired'])
    assert.equal((await w.change({op:'regrant',id,confirmed})).ok,true)
  assert.equal(w.view.connection('conn_local').device,coordinator)
  assert.equal(w.view.connection('conn_paired').device,phone)
  // A record that the caller hands in does not say where the grant is made.
  await w.change({op:'regrant',id:'conn_local',record:record('conn_local','atlas',{device:s1}),confirmed})
  assert.equal(w.view.connection('conn_local').device,coordinator)
  await w.journal.close()

  // An access that was made without a machine keeps the device.
  const older=world()
  await older.make('conn_local','atlas',{device:s1})
  assert.equal((await older.change({op:'regrant',id:'conn_local',confirmed})).ok,true)
  assert.equal(older.view.connection('conn_local').device,s1)
  await older.journal.close()
})

test('one pass of the grant steps lifts an idle and a restored hold together, and never the owner\'s pause', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  for(const [op,by] of [['pause','idle'],['restore','backup'],['pause','owner'],['pause','declines']])
    await w.change({op,id:'conn_a',by})
  assert.equal((await w.change({op:'regrant',id:'conn_a'})).code,'needs_person')
  assert.equal((await w.change({op:'regrant',id:'conn_a',confirmed:{owner:true}})).code,'needs_person')
  assert.equal((await w.change({op:'regrant',id:'conn_a',confirmed})).ok,true)
  assert.deepEqual(holds(w,'conn_a'),['pause:declines','pause:owner'])
  assert.deepEqual(state(w,'conn_a'),{state:'paused',code:'paused'})
  assert.equal(w.view.connection('conn_a').grantRevision,2)
  await w.journal.close()
})

test('the Connections setting and the hosted switch are off until the owner turns them on', async () => {
  const w=world()
  assert.deepEqual(w.access.settings(w.view),{connections:false,hosted:false})
  for(const name of ['connections','hosted']){
    const bare=await w.call(at=>w.access.set(at,{name,value:true,confirmed:null}))
    assert.deepEqual([bare.ok,bare.code],[false,'needs_person'])
    await w.call(at=>w.access.set(at,{name,value:true,confirmed}))
  }
  assert.deepEqual(w.access.settings(w.view),{connections:true,hosted:true})
  await w.call(at=>w.access.set(at,{name:'connections',value:false,confirmed:null}))
  assert.equal(w.access.settings(w.view).connections,false)
  for(const bad of [{name:'revocation.rev_1',value:false},{name:'hosted',value:'yes'}])
    assert.equal(w.access.set(w.view,{...bad,confirmed}).code,'invalid_input')
  await w.journal.close()
})

test('a grant of the scope owner is refused', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  const scopes=[...basic,grant('owner',[])]
  for(const [op,id,label] of [['make','conn_b','basil'],['widen','conn_a','atlas'],['regrant','conn_a','atlas']]){
    const answer=await w.change({op,id,record:record(id,label,{scopes}),confirmed})
    assert.deepEqual([answer.ok,answer.code,answer.at,answer.entries],[false,'invalid_input','scopes',[]],op)
  }
  await w.journal.close()
})

test('an action listed under a scope that its row does not name is refused', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  for(const action of ['tasks.run','not.an.action']){
    const scopes=[...basic,grant('notes:read',[action])]
    for(const [op,id,label] of [['make','conn_b','basil'],['widen','conn_a','atlas'],['regrant','conn_a','atlas']]){
      const answer=await w.change({op,id,record:record(id,label,{scopes}),confirmed})
      assert.deepEqual([answer.ok,answer.code,answer.at,answer.entries],[false,'invalid_input','scopes',[]],op+' '+action)
    }
  }
  // A row's second scope names it too.
  await w.make('conn_c','cedar',{scopes:[grant('tasks:run',['machines.inspect.providers'])]})
  await w.journal.close()
})

test('a connection that only its own pause holds keeps luma.continue and nothing else', async () => {
  const w=world()
  const scopes=[grant('ask',['luma.ask','luma.continue']),
    grant('tasks:run',['tasks.run'],{targets:[s1],providers:[{machine:s1,provider:'claude'}]})]
  const held=id=>{
    const rights=w.access.rights(w.view,agent(id))
    assert.deepEqual([rights.targets.size,rights.providers.size,rights.universes.size,rights.automations.size],[0,0,0,0])
    return {scopes:[...rights.scopes],actions:[...rights.actions]}
  }
  const onlyContinue={scopes:['ask'],actions:['luma.continue']}, none={scopes:[],actions:[]}
  await w.make('conn_a','atlas',{scopes})
  await w.change({op:'pause',id:'conn_a',by:'connection'})
  assert.deepEqual(held('conn_a'),onlyContinue)
  // It adds nothing to the machine's union, which is that of the active connections.
  assert.equal(w.access.union(w.view,'conn_a').actions.size,0)
  await w.change({op:'pause',id:'conn_a',by:'owner'})
  assert.deepEqual(held('conn_a'),none)
  await w.make('conn_b','basil',{scopes})
  await w.change({op:'pause',id:'conn_b',by:'connection'})
  w.authority.revoke({id:'rev_1',connection:'conn_b',to:'suspended',reason:'machine'})
  assert.deepEqual(held('conn_b'),none)
  await w.make('conn_c','cedar',{scopes:[grant('ask',['luma.ask'])]})
  await w.change({op:'pause',id:'conn_c',by:'connection'})
  assert.deepEqual(held('conn_c'),none)
  await w.make('conn_d','delta',{scopes})
  await w.change({op:'pause',id:'conn_d',by:'owner'})
  assert.deepEqual(held('conn_d'),none)
  await w.journal.close()
})

test('over the real gate a connection that only its own pause holds is let continue, and is active again', async () => {
  const w=world(), {ports,parts}=w.stand
  const gate=createGate({...parts,access:w.access,isolation:createIsolation({access:w.access}),registry,
    operations:operations.createOperations({clock:w.clock,secret:ports.secret,limits:contract.limits}),
    catalogue:ports.catalogue,products:ports.products,authority:w.authority,clock:w.clock,machineId:coordinator})
  await w.call(at=>w.access.set(at,{name:'connections',value:true,confirmed}))
  await w.make('conn_a','atlas',{scopes:[grant('ask',['luma.ask','luma.pause','luma.continue'])]})

  // A run of the connection, so that pause and continue have something of its own to name.
  const from={kind:'connection',id:'conn_a',account:owner,machine:coordinator,grant:1,origin:{connection:'conn_a',grant:1}}
  const head={requester:from,run:'run_1',operation:'op_1'}
  await w.write([
    {...head,type:'run.opened',chat:'chat_1',turn:null,kind:'command',parent:null,contract:1,registry:1,asked:[],
      deadline:null,automation:null,draftedBy:null},
    {...head,type:'operation.reserved',action:'luma.ask',version:1,target:{kind:'none',id:'none',revision:null},digest:'d',
      input:'text_in',chat:'chat_1',origin:'connection',keySha:'k',minted:false,separateFrom:null,deadline:null,base:null,
      commit:null,admission:{via:'local',connection:'conn_a',grant:1,epoch:1,registry:1,switches:press,standing:'owner',
        constellation,review:false,at:1}}])

  const ask=entry=>gate.check(w.view,{point:'admit',channel:channel({label:'atlas'}),requester:agent('conn_a'),entry,
    action:null,input:{operation:'op_1'},key:null,fresh:null,separateFrom:null,chat:null,base:null,deadline:null,
    minted:false,review:false,run:null,origin:null,operation:'op_1',handoff:null,admission:null,ask:null})
  const answers=entry=>{ const {ok,code}=ask(entry); return ok?'ok':code }
  assert.equal(answers('pause'),'ok')

  await w.change({op:'pause',id:'conn_a',by:'connection'})
  assert.equal(answers('pause'),'paused')
  assert.equal(answers('continue'),'ok')

  // Beside a hold of the owner the same call is refused.
  await w.change({op:'pause',id:'conn_a',by:'owner'})
  assert.equal(answers('continue'),'paused')
  await w.change({op:'resume',id:'conn_a',by:'owner',confirmed})

  await w.change({op:'resume',id:'conn_a',by:'connection'})
  assert.deepEqual(w.access.stateOf(w.view,'conn_a'),{state:'active',code:null})
  assert.equal(answers('pause'),'ok')
  await w.journal.close()
})

test('same-name-two-machines: equal labels on two devices and on two doors are two connections, each found by its own channel. The same label twice on one machine is refused, folded forms too', async () => {
  const w=world()
  await w.make('conn_local','mars')
  await w.make('conn_s1','mars',{door:'paired',device:s1})
  await w.make('conn_s2','mars',{door:'paired',device:s2})
  await w.make('conn_hosted','mars',{door:'hosted'})
  const found=extra=>w.access.find(w.view,channel(extra))?.id
  assert.equal(found({label:'mars'}),'conn_local')
  assert.equal(found({via:'paired',machine:s1,label:'mars'}),'conn_s1')
  assert.equal(found({via:'paired',machine:s2,label:'mars'}),'conn_s2')
  assert.equal(found({via:'hosted',handle:'conn_hosted'}),'conn_hosted')
  for(const extra of [{},{device:coordinator},{door:'paired',device:s1},{door:'paired',device:s2},{door:'hosted'}])
    for(const label of ['mars','rnars','mar5','m-ars']){
      const answer=await w.change({op:'make',id:'conn_x',record:record('conn_x',label,extra),confirmed})
      assert.deepEqual([answer.ok,answer.code,answer.at],[false,'invalid_input','label'],label+' '+JSON.stringify(extra))
    }
  await w.journal.close()
})

test('wider for each kind of target, and narrow refuses what it calls wider', async () => {
  const w=world()
  const automation='sha256:'+'a'.repeat(64)
  const notes=extra=>[...basic,grant('notes:read',['notes.read'],extra)]
  const held=notes({targets:['note-1'],universes:['u-1'],automations:[automation],providers:[{machine:s1,provider:'claude'}]})
  await w.make('conn_a','atlas',{scopes:held})
  const same={targets:['note-1'],universes:['u-1'],automations:[automation],providers:[{machine:s1,provider:'claude'}]}
  const wider={
    scope:[...held,grant('machines:read',[])],
    action:[...basic,grant('notes:read',['notes.read','notes.search'],same)],
    target:notes({...same,targets:['note-1','note-2']}),
    'every target':notes({...same,targets:'none'}),
    universe:notes({...same,universes:['u-1','u-2']}),
    automation:notes({...same,automations:[automation,'sha256:'+'b'.repeat(64)]}),
    provider:notes({...same,providers:[{machine:s1,provider:'claude'},{machine:s2,provider:'claude'}]})
  }
  const asks=scopes=>w.access.wider(w.view,{id:'conn_a',record:record('conn_a','atlas',{scopes})})
  assert.equal(asks(held),false)
  assert.equal(asks(basic),false)
  for(const [kind,scopes] of Object.entries(wider)){
    assert.equal(asks(scopes),true,kind)
    const answer=await w.change({op:'narrow',id:'conn_a',record:record('conn_a','atlas',{scopes})})
    assert.deepEqual([answer.ok,answer.code],[false,'needs_person'],kind)
  }
  assert.equal((await w.change({op:'narrow',id:'conn_a',record:record('conn_a','atlas',{scopes:basic})})).ok,true)
  // a grant that was narrowed is what counts from then on
  assert.equal(asks(held),true)
  await w.journal.close()
})

test("op make without the owner's confirmation, or without Passport's, is needs_person and writes nothing", async () => {
  const w=world()
  const before=w.view.connections().length
  for(const confirmed of [null,{passport:true,owner:false},{passport:false,owner:true}]){
    const answer=await w.change({op:'make',id:'conn_a',record:record('conn_a','atlas'),confirmed})
    assert.deepEqual([answer.ok,answer.code,answer.entries],[false,'needs_person',[]],JSON.stringify(confirmed))
  }
  assert.equal(w.view.connections().length,before)
  await w.journal.close()
})

test('an eleventh connection is limit_reached and writes nothing, and one that has ended leaves room for it', async () => {
  const w=world()
  for(let n=0;n<contract.limits.connections;n++) await w.make('conn_'+n,'agent-'+'abcdefghjk'[n])
  const make=()=>w.change({op:'make',id:'conn_x',record:record('conn_x','zulu'),confirmed})
  const refused=await make()
  assert.deepEqual([refused.ok,refused.code,refused.entries],[false,'limit_reached',[]])
  assert.equal(w.view.connection('conn_x'),null)
  assert.equal((await w.change({op:'end',id:'conn_0'})).ok,true)
  assert.equal((await make()).ok,true)
  assert.equal(w.view.connection('conn_x').base,'active')
  await w.journal.close()
})
