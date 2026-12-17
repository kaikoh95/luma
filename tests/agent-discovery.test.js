import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {EventEmitter} from 'node:events'
import http from 'node:http'
import {agentAdapters} from '../hub/agent-cli.js'
import {discoverServers,completeFromServer,completeOllama,serverModel,serverSupportsImages} from '../hub/agent-discovery.js'
import {installations} from '../hub/agent-installations.js'
import {start} from '../hub/server.js'

const tags='http://127.0.0.1:11434/api/tags',studio='http://127.0.0.1:1234/v1/',llama='http://127.0.0.1:8080/v1/'
const prompt={system:'Private instructions',user:'Private input',format:{type:'object'}}
const visual={...prompt,desktopImage:'data:image/jpeg;base64,/9j/2Q=='}
const model=(id,extra={})=>({object:'model',id,...extra})
const list=(...data)=>({object:'list',data})
const response=content=>({choices:[{message:{role:'assistant',content:JSON.stringify(content)},finish_reason:'stop'}],
  usage:{prompt_tokens:210,completion_tokens:30,prompt_tokens_details:{cached_tokens:7}}})
const answer={tool:'finish',input:'{}',answer:'Answered'}
const exampleFile='/Users/private-user/Downloads/models/local-v1.gguf'
const fakeApps=[{id:'codex',name:'Codex',detected:true,detail:'Desktop only.'}]

test('Mac GUI, Windows and Linux installation metadata and version-manager CLI hints stay detect-only',async()=>{
  for(const [platform,home,dirs,paths] of [
    ['darwin','/Users/private-user',['/Applications/Codex.app','/Users/private-user/Applications/Gemini.app',
      '/Users/private-user/.nvm/versions/node'],
    ['/Applications/Codex.app/Contents/Info.plist','/Users/private-user/Applications/Gemini.app/Contents/Info.plist',
      '/Applications/Codex.app/Contents/Resources/codex','/Users/private-user/.nvm/versions/node/v24.14.1/bin/gemini',
      '/Users/private-user/.volta/bin/claude']],
    ['win32','C:\\Users\\private-user',[],['C:\\Users\\private-user\\AppData\\Local\\Microsoft\\WindowsApps\\OpenAI.Codex.exe',
      'C:\\Program Files\\Gemini\\Gemini.exe','C:\\Users\\private-user\\AppData\\Local\\Volta\\bin\\claude.cmd',
      'C:\\Program Files\\nodejs\\codex.cmd','C:\\Program Files\\nodejs\\gemini.exe']],
    ['linux','/home/private-user',[],['/usr/share/applications/codex.desktop','/home/private-user/.local/share/applications/gemini.desktop',
      '/home/private-user/.npm-global/bin/claude','/home/private-user/.bun/bin/codex','/snap/bin/gemini']]
  ]){
    const inspect=async path=>({isDirectory:()=>dirs.includes(path),isFile:()=>paths.includes(path),isSymbolicLink:()=>false})
    const directory=async path=>{
      assert.equal(path,dirs.at(-1))
      return ['v24.14.1','../../anything'].map(name=>({name,isDirectory:()=>true}))
    }
    const scan=installations({platform,home,directory,inspect})
    const apps=await scan.discoverApps()
    assert.deepEqual(apps.filter(a=>a.detected).map(a=>a.id),['codex','gemini'])
    const spawned=[]
    const cli=agentAdapters({platform,hints:scan.cliHints,find:async()=>undefined,start:path=>spawned.push(path)})
    const found=await cli.discoverCLI()
    assert.ok(found.every(row=>row.detected && !row.available && row.kind==='cli'))
    assert.doesNotMatch(JSON.stringify({found,apps}),/private-user|v24\.14|nodejs|Applications/)
    await assert.rejects(cli.cliComplete('claude',prompt),{status:503})
    assert.deepEqual(spawned,[])
  }
  const inspected=[]
  const network=installations({platform:'win32',home:'\\\\server\\remote',inspect:async path=>inspected.push(path)})
  assert.ok((await network.discoverApps()).every(a=>!a.detected))
  assert.equal((await network.cliHints()).size,0)
  assert.deepEqual(inspected,[])
})

test('fixed loopback transport bypasses proxy dispatch, rejects redirects and never submits a discovery prompt',async t=>{
  const requests=[]
  // No listeners or locally installed software. Intercept the socket before it opens.
  t.mock.method(http,'request',(url,options,answer)=>{
    const req=new EventEmitter()
    req.end=body=>{
      requests.push({url,options,body})
      const reply=Readable.from([Buffer.from(JSON.stringify(url===tags?
        {models:[{name:'gemma:4b',size:30000000}]}:list(model('studio-text'))))])
      reply.statusCode=url===llama+'models'?302:200
      reply.headers={'content-type':'application/json',location:'https://example.invalid'}
      answer(reply)
    }
    return req
  })
  const {servers,providers}=await discoverServers()
  assert.deepEqual(requests.map(r=>r.url),[tags,studio+'models',llama+'models'])
  for(const {options,body} of requests){
    assert.equal(options.method,'GET')
    assert.equal(options.agent,false)
    assert.equal(body,undefined)
    assert.equal(options.headers.authorization,undefined)
    assert.equal(options.headers.cookie,undefined)
  }
  assert.deepEqual(servers.map(s=>s.count),[1,1,0])
  assert.deepEqual(providers.map(p=>[p.id,p.external]),[['local:gemma:4b',false],['lmstudio:studio-text',true]])
})

test('only a selected local Ollama model uses show, with the installed tag and vision checked before sending a screenshot',async()=>{
  const calls=[],choice={provider:'ollama',local:true,model:'studio:3b'}
  const base='http://127.0.0.1:11434/api/'
  const installed={name:choice.model,size:30000000}
  let entry=installed,details={capabilities:['completion','vision']}
  const fetcher=async(url,options)=>{
    calls.push({url,...options})
    if(url===tags) return Response.json({models:[entry]})
    if(url===base+'show') return Response.json(details)
    if(url===base+'chat') return Response.json({done:true,message:{content:'{}'}})
    throw Error('Unexpected request')
  }
  for(const invalid of [null,{},'ollama',{...choice,local:false},{...choice,provider:'not-local'},
    {...choice,enabled:false},{...choice,model:'../bad'},{...choice,model:'untrusted:cloud'}])
    assert.equal(await serverSupportsImages(invalid,fetcher),false)
  assert.equal(calls.length,0)
  assert.equal(await serverSupportsImages(choice,fetcher),true)
  assert.deepEqual(calls.map(c=>c.url),[tags,base+'show'])
  assert.equal(calls[1].method,'POST')
  assert.deepEqual(JSON.parse(calls[1].body),{model:choice.model})
  for(const item of calls){
    assert.equal(item.redirect,'error')
    assert.equal(item.credentials,'omit')
    assert.equal(item.cache,'no-store')
    assert.equal(item.headers.authorization,undefined)
    assert.doesNotMatch(String(item.body),/Private|base64|9j/)
  }
  for(details of [{},{capabilities:['completion']},{capabilities:'vision'},{capabilities:['vision'],remote_host:'outside'}]){
    assert.equal(await serverSupportsImages(choice,fetcher),false)
    await assert.rejects(completeOllama(choice.model,visual,undefined,fetcher),{status:404})
  }
  entry={...installed,remote_model:'remote'}
  details={capabilities:['vision']}
  const before=calls.length
  assert.equal(await serverSupportsImages(choice,fetcher),false)
  await assert.rejects(completeOllama(choice.model,visual,undefined,fetcher),{status:404})
  assert.deepEqual(calls.slice(before).map(c=>c.url),[tags,tags])
  assert.ok(calls.every(c=>c.url!==base+'chat'))
  entry=installed
  await completeOllama(choice.model,visual,undefined,fetcher)
  assert.deepEqual(calls.slice(-3).map(c=>c.url),[tags,base+'show',base+'chat'])
  assert.deepEqual(JSON.parse(calls.at(-1).body).messages[1],{role:'user',content:prompt.user,images:['/9j/2Q==']})
  await completeOllama(choice.model,prompt,undefined,fetcher)
  assert.deepEqual(calls.slice(-2).map(c=>c.url),[tags,base+'chat'])
  assert.equal(JSON.parse(calls.at(-1).body).messages[1].images,undefined)
})

test('compatible image transport uses explicit model metadata and rechecks capability at dispatch',async()=>{
  const calls=[],id='studio-vision',choice=serverModel('lmstudio:'+id)
  const studioDetails='http://127.0.0.1:1234/api/v1/models'
  let catalog=list(model(id,{capabilities:{vision:true}})),details={models:[]}
  const fetcher=async(url,options)=>{
    calls.push({url,...options})
    if(url===tags) return Response.json({models:[]})
    if(url===studio+'models') return Response.json(catalog)
    if(url===llama+'models') return Response.json(list(model(exampleFile,{architecture:{input_modalities:['text','image']}})))
    if(url===studioDetails) return Response.json(details)
    if(url===studio+'chat/completions' || url===llama+'chat/completions') return Response.json(response(answer))
    throw Error('Unexpected endpoint')
  }
  const found=await discoverServers(fetcher)
  assert.deepEqual(calls.map(c=>c.url),[tags,studio+'models',llama+'models'])
  assert.equal(found.providers.length,2)
  assert.ok(found.providers.every(p=>p.imageInput===true))
  assert.doesNotMatch(JSON.stringify(found),/private-user|gguf/)
  for(const p of found.providers) assert.equal(await serverSupportsImages(serverModel(p.id),fetcher),true)
  assert.equal(calls.length,5)
  for(catalog of [
    list(model('another',{capabilities:{vision:true}})),
    list(model(id,{capabilities:{vision:'true'}})),
    list(model(id,{architecture:{input_modalities:['text']},capabilities:{vision:true}})),
    list(model(id,{remote:true,capabilities:{vision:true}})),
    list(model(id,{capabilities:{vision:false}}),model(id,{capabilities:{vision:true}}))
  ]){
    assert.equal(await serverSupportsImages(choice,fetcher),false)
    await assert.rejects(completeFromServer('lmstudio:'+id,visual,undefined,fetcher),{status:409})
  }
  assert.ok(calls.every(c=>c.method==='GET' && !c.body && c.url!==studioDetails))
  catalog=list(model(id))
  assert.equal(await serverSupportsImages(choice,fetcher),false)
  assert.equal(calls.at(-1).url,studioDetails)
  details={models:[{type:'llm',key:'installed',loaded_instances:[{id}],capabilities:{vision:true}}]}
  assert.equal(await serverSupportsImages(choice,fetcher),true)
  await completeFromServer('lmstudio:'+id,visual,undefined,fetcher)
  assert.deepEqual(calls.slice(-3).map(c=>c.url),[studio+'models',studioDetails,studio+'chat/completions'])
  await completeFromServer(found.providers[1].id,visual,undefined,fetcher)
  assert.deepEqual(calls.slice(-2).map(c=>c.url),[llama+'models',llama+'chat/completions'])
  for(const call of calls.filter(c=>c.method==='POST')){
    const content=JSON.parse(call.body).messages[1].content
    assert.deepEqual(content[1],{type:'image_url',image_url:{url:visual.desktopImage}})
  }
})

test('safe IDs, text modality filtering, no path disclosure and exact revalidation before chat',async()=>{
  const calls=[]
  let raw=exampleFile
  const fetcher=async(url,options)=>{
    calls.push({url,...options})
    if(url===tags) return Response.json({models:[
      {name:'gemma:4b',size:20000000},{name:'nomic-embed-text',size:80000000},
      {name:'model:cloud',size:20000000},{name:'proxy',size:5000000,remote_model:'outside'}]})
    if(url===studio+'models') return Response.json(list(
      model('publisher/qwen2.5-7b'),model('publisher/qwen2.5-7b'),model('embedding-small'),
      model('sk-secret-912837982739821'),model('unrelated',{remote_host:'example.invalid'}),
      model('model',{architecture:{output_modalities:['audio']}}),model('https://example.invalid/secret'),
      model('file-deadbeef0123456789abcdef'),model('../escape'),model('missing key')))
    if(url===llama+'models') return Response.json(list(model(raw),model('gemma-q4@q4_k_m')))
    if(url===llama+'chat/completions') return Response.json(response(answer))
    throw Error('Unexpected request')
  }
  const found=await discoverServers(fetcher)
  const keys=found.providers.map(p=>p.id)
  assert.equal(keys.length,4)
  assert.deepEqual(keys.slice(0,2),['local:gemma:4b','lmstudio:publisher/qwen2.5-7b'])
  assert.match(keys[2],/^llamacpp:file-[0-9a-f]{24}$/)
  assert.equal(keys[3],'llamacpp:gemma-q4@q4_k_m')
  assert.doesNotMatch(JSON.stringify(found),/Users|private-user|gguf|sk-secret|example\.invalid|escape/)
  assert.equal(calls.length,3)
  const result=await completeFromServer(keys[2],prompt,null,fetcher)
  assert.equal(result.text,JSON.stringify(answer))
  assert.deepEqual(result.usage,{input:210,output:30,cached:7})
  assert.deepEqual(calls.slice(-2).map(c=>c.url),[llama+'models',llama+'chat/completions'])
  for(const row of calls){
    assert.equal(row.credentials,'omit')
    assert.equal(row.redirect,'error')
    assert.equal(row.headers.authorization,undefined)
    if(row.method==='GET') assert.equal(row.body,undefined)
  }
  const body=JSON.parse(calls.at(-1).body)
  assert.equal(body.model,exampleFile)
  assert.equal(body.messages.at(-1).content,prompt.user)
  assert.equal(body.tools,undefined)
  raw='C:\\Users\\Private\\models\\another.gguf'
  await assert.rejects(completeFromServer(keys[2],prompt,null,fetcher),{status:409})
  assert.equal(calls.filter(c=>c.method==='POST').length,1)
  for(const id of ['lmstudio:https://example.invalid','local:demo','ollama:demo','llamacpp:localhost:8000','__proto__:admin',1,undefined]){
    assert.equal(serverModel(id),undefined)
    await assert.rejects(completeFromServer(id,prompt,null,fetcher),{status:400})
  }
  assert.equal(calls.length,6)
})

test('malformed and oversized catalogs stay unavailable, slow reads and Stop do not submit prompts',async()=>{
  for(const invalid of [
    ()=>Response.json({data:[{id:'echo'}]}),()=>Response.json({data:[{object:'account',id:'user'}],object:'list'}),
    ()=>new Response(JSON.stringify(list(model('text'))),{headers:{'content-type':'text/html'}}),
    ()=>new Response('x'.repeat(530000),{headers:{'content-type':'application/json'}}),
    ()=>Response.json(list(model('text')),{headers:{'content-length':'540000'}}),
    ()=>Response.json(list(model('text')),{status:401}),()=>Response.redirect('https://example.invalid'),
    ()=>{throw Error('/private-user/local')} ]){
    const found=await discoverServers(async()=>invalid())
    assert.equal(found.providers.length,0)
    assert.ok(found.servers.every(row=>!row.detected))
    assert.doesNotMatch(JSON.stringify(found),/private-user/)
  }
  const counts=await discoverServers(async()=>Response.json(list(...Array.from({length:400},(_,i)=>model('text-'+i)))))
  assert.deepEqual(counts.servers.map(s=>s.count),[0,60,60])
  const called=[]
  const slow=async(url,options)=>{
    called.push(options.method)
    return new Promise((_,reject)=>{
      const timer=setTimeout(()=>reject(Error('deadline missed')),3500)
      options.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('aborted'))},{once:true})
    })
  }
  const controller=new AbortController()
  const task=completeFromServer('lmstudio:model',prompt,controller.signal,slow)
  controller.abort()
  await assert.rejects(task,{status:408})
  const start=performance.now()
  const empty=await discoverServers(slow)
  assert.ok(performance.now()-start<2500)
  assert.deepEqual(empty.providers,[])
  assert.deepEqual(called,['GET','GET','GET','GET'])
})

test('real coordinator requires separate consent, keeps discovery private, meters one compatible chat and restores its choice',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-local-agent-')),calls=[]
  const providerFetch=async(url,init)=>{
    calls.push({url,method:init.method})
    if(url===studio+'models') return Response.json(list(model('my-model',{architecture:{input_modalities:['image','text']}})))
    if(url===studio+'chat/completions') return Response.json(response(answer))
    if(url===tags) return Response.json({models:[]})
    return Response.json(list())
  }
  const settings={dir,port:0,lanPort:0,hosts:()=>[],think:null,execute:null,providerKey:null,providerFetch,
    sample:()=>({cores:4}),agentOptions:{scanCLI:async()=>[],scanApps:async()=>fakeApps}}
  let app=await start(settings)
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  const hub=app.hub,agent=hub.agent
  const peer=hub.pair({code:hub.createInvite().code,platform:'windows',name:'Phone',capabilities:['timer']}).deviceId
  const member=hub.manage({op:'create',name:'Member'}).account
  const guest=hub.pair({code:hub.createInvite(member.id).code,platform:'windows',name:'Guest',capabilities:['timer']}).deviceId
  await assert.rejects(agent.handle(peer,{op:'scan'}),{status:403})
  assert.equal(calls.length,0)
  const first=await agent.handle('mac',{op:'describe'})
  assert.equal(first.enabled,false)
  assert.deepEqual(first.discovery.apps,fakeApps)
  assert.equal(first.discovery.servers[1].detected,true)
  assert.equal(first.providers[1].id,'lmstudio:my-model')
  await agent.handle('mac',{op:'describe'})
  assert.equal(calls.length,3)
  const select={op:'set',enabled:true,provider:'lmstudio:my-model',tools:['math.calculate'],maxSteps:3}
  await assert.rejects(agent.handle('mac',select),{status:400})
  await assert.rejects(agent.handle('mac',{...select,provider:'lmstudio:other',consent:true}),{status:400})
  await agent.handle('mac',{...select,consent:true})
  assert.equal(hub.state(peer).agent.discovery,undefined)
  assert.equal(hub.state(peer).agent.external,true)
  assert.equal(hub.state(guest).agent,undefined)
  assert.equal(hub.ai.info().provider,'commands')
  assert.equal(calls.length,3)
  const request={chatId:randomUUID(),turnId:randomUUID(),agent:true,text:'Say hello',target:'mac'}
  await assert.rejects(hub.sessions.ask(guest,request),{status:403})
  const result=await hub.sessions.ask(peer,request)
  assert.equal(result.reply,'Answered')
  assert.equal(calls.at(-1).url,studio+'chat/completions')
  const usage=hub.data.usage.owner.total
  assert.equal(usage.input,210)
  assert.equal(usage.unpriced,1)
  assert.equal(usage.measured,1)
  app.close()
  app=await start(settings)
  assert.equal(app.hub.state(peer).agent.provider,select.provider)
  assert.equal(calls.length,5)
  const refresh=await app.hub.agent.handle('mac',{op:'scan'})
  assert.equal(refresh.discovery.servers.length,3)
  assert.equal(calls.length,8)
  assert.equal(await app.hub.agent.imageInput(select.provider),true)
  assert.deepEqual(calls.pop(),{url:studio+'models',method:'GET'})
})
