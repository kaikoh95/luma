// Every outbound model call uses an injected response. The only HTTP listeners
// in this suite are ephemeral local dashboard and paired browser fixtures.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chmodSync,existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {localModels,ollamaEndpoint} from '../hub/intelligence.js'
import {Metrics} from '../hub/metrics.js'
import {providerStore} from '../hub/provider-store.js'
import {start} from '../hub/server.js'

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
