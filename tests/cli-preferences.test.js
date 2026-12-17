import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {mkdtempSync,mkdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {cliOptions,cliFlags,validateOptions} from '../hub/cli-preferences.js'
import {nativeWorkers} from '../hub/agent-workers.js'
import {codexLookup} from '../hub/codex-defaults.js'
import {AgentRuntime} from '../hub/agent.js'
import {Hub} from '../hub/core.js'
import {localModels} from '../hub/intelligence.js'
import {Metrics} from '../hub/metrics.js'
import {ChatSessions} from '../hub/sessions.js'

const posix={skip:typeof process.getuid!=='function'}
const codexHelp='--json --output-schema --ignore-user-config --sandbox --ephemeral\n-m, --model <MODEL>\n-c, --config <key=value>'
const claudeHelp=`--model <model> Choose 'sonnet' or 'opus'
    or use the alias 'sonnet'
  --effort <level> Effort for the current run
    (choices: "low", "medium", "high", "max")
  --other <name> 'other' ultra`
test('CLI help exposes exact version IDs without guessing what aliases resolve to',async()=>{
  const claude=await cliOptions('claude',`--model <model> Choose 'fable', 'opus', or 'sonnet'
    or pass a full name such as claude-fable-5-2.
    --fallback-model claude-fable-8
    --permission-mode (choices: "dontAsk", "plan")`)
  assert.deepEqual(claude.models,['claude-fable-5-2','fable','opus','sonnet'])
  assert.deepEqual(claude.permissionModes[0],{id:'dontAsk',label:'Don’t ask'})
  const gemini=await cliOptions('gemini','-m, --model <model> For example gemini-3.1-pro-preview')
  assert.deepEqual(gemini.models,['gemini-3.1-pro-preview'])
  assert.deepEqual((await cliOptions('gemini','-m, --model Model [string]')).models,[])
})

const choice={model:'example-v2.0',effort:'xhigh'}
const model=(slug,...efforts)=>({slug,visibility:'list',description:'private fixture',
  supported_reasoning_levels:efforts.map(effort=>({effort,description:'private fixture'}))})

function fixture(t){
  const home=mkdtempSync(join(tmpdir(),'luma-cli-fixture-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'.codex'))
  const cache=join(home,'.codex','models_cache.json')
  const write=(...models)=>writeFileSync(cache,JSON.stringify({models,other:'private fixture'}))
  return {home,cache,write}
}

test('help controls available options and omitted choices preserve CLI defaults',async()=>{
  assert.equal(await cliOptions('claude','--model-list --effort high'),undefined)
  assert.deepEqual(cliFlags('claude',undefined,undefined),[])
  const gemini=await cliOptions('gemini','--model=NAME')
  assert.deepEqual(gemini,{models:[],efforts:[],byModel:{},customModel:true})
  assert.deepEqual(cliFlags('gemini',gemini,{model:'',effort:''}),[])
  assert.deepEqual(cliFlags('gemini',gemini,{model:'model-2',effort:''}),['--model','model-2'])
  assert.throws(()=>cliFlags('gemini',gemini,choice),{status:400})
  const claude=await cliOptions('claude',claudeHelp)
  assert.deepEqual(claude.models,['sonnet','opus'])
  assert.deepEqual(claude.efforts,['low','medium','high','max'])
  assert.deepEqual(cliFlags('claude',claude,{model:'opus',effort:'max'}),['--model','opus','--effort','max'])
  assert.deepEqual(cliFlags('claude',claude,{model:'',effort:'medium'}),['--effort','medium'])
})

test('wrapped Claude alias examples and effort choices stay within the declared option',async()=>{
  const help=[
    '  -m, --model <model>  Choose a model for this run. Use an alias for the',
    '                      latest model (e.g. "sonnet", "opus", or "haiku") or',
    '                      a model\'s full name (e.g. "claude-example-3.5").',
    '                      Also see "docs" for more information.',
    '  --fallback-model <model> Choose "unrelated"',
    '  --effort <level>  Effort level for the current',
    '                    session. A high value may take longer.',
    '                    (choices: "low",',
    '                      "medium", "max", "unknown")',
    '  -v, --verbose [choices: "ultra"]'
  ].join('\r\n')
  const options=await cliOptions('claude',help)
  assert.deepEqual(options.models,['claude-example-3.5','sonnet','opus','haiku'])
  assert.deepEqual(options.efforts,['low','medium','max'])
  assert.deepEqual(cliFlags('claude',options,{model:'haiku',effort:'max'}),['--model','haiku','--effort','max'])
  assert.throws(()=>cliFlags('claude',options,{model:'sonnet',effort:'high'}),{status:400})
  const short=await cliOptions('claude','--model <name>\n  --effort <level> Effort (low, medium,\n     high)')
  assert.deepEqual(short.efforts,['low','medium','high'])
  const wrapped=await cliOptions('claude',[
    '  --model <model>                       Model for the current session',
    '  --effort <level>                      Effort level for the current session',
    '                                        (low, medium, high, xhigh, max)'
  ].join('\n'))
  assert.deepEqual(wrapped.efforts,['low','medium','high','xhigh','max'])
})

test('explicit model choices are bounded, validated and separate from example text and other flags',async()=>{
  const help=[
    '  --model=NAME Choose "example" [choices:',
    '      "first-v2.0", "second", first-v2.0, three_four, --flag, ../path, "two words"]',
    '  --other [choices: unrelated]',
    '  --effort <level> [possible values: high, low, high]'
  ].join('\n')
  for(const id of ['claude','codex','gemini']){
    const options=await cliOptions(id,help)
    assert.deepEqual(options.models,['first-v2.0','second','three_four'])
    assert.deepEqual(options.efforts,id==='claude'?['low','high']:[])
    assert.deepEqual(cliFlags(id,options,{model:'',effort:''}),[])
  }
  const values=Array.from({length:90},(_,i)=>'model-'+i)
  const many=await cliOptions('gemini',' -m, --model [string] [choices: '+values.join(', ')+']')
  assert.deepEqual(many.models,values.slice(0,80))
})

test('prose, similar option names and incomplete lists do not advertise support',async()=>{
  assert.equal(await cliOptions('gemini','Use --model NAME to choose a model.\n  --model-dir <path>'),undefined)
  const help=[
    '  --model <name> See "guide" or try the "examples" command.',
    '  --fallback-model <name> Choose "wrong"',
    '  --effort <level> Higher effort can increase latency. Default is "low" (high, when requested).',
    '  --effort-override [choices: "high"]',
    '  --config-file <name>'
  ].join('\n')
  for(const id of ['claude','codex']){
    const options=await cliOptions(id,help)
    assert.deepEqual(options.models,[])
    assert.deepEqual(options.efforts,[])
  }
  assert.deepEqual((await cliOptions('claude','--model <id> Choose "example" [choices: one, two\n --next <id>]')).models,[])
})

test('Codex exposes only listed model IDs and their advertised effort choices',posix,async t=>{
  const {home,write}=fixture(t)
  write(model(choice.model,'xhigh','low','unlisted'),model('compact','medium'),model('fixed'),
    {...model('hidden','max'),visibility:'hide'},model('not a model','max'),null)
  const options=await cliOptions('codex',codexHelp,home)
  assert.deepEqual(options,{models:[choice.model,'compact','fixed'],customModel:true,
    byModel:{[choice.model]:['low','xhigh'],compact:['medium'],fixed:[]},efforts:['low','medium','xhigh']})
  assert.deepEqual(cliFlags('codex',options,choice),['--model',choice.model,'-c','model_reasoning_effort="xhigh"'])
  for(const model of ['compact','fixed']) assert.throws(()=>cliFlags('codex',options,{...choice,model}),{status:400})
  const noConfig=await cliOptions('codex','--model <id>',home)
  assert.deepEqual(noConfig.efforts,[])
  assert.deepEqual(noConfig.byModel,{})
  assert.throws(()=>cliFlags('codex',noConfig,choice),{status:400})
})

test('missing, malformed, oversized and linked Codex caches never supply model names',posix,async t=>{
  const {home,cache}=fixture(t)
  const check=async()=>assert.deepEqual((await cliOptions('codex',codexHelp,home)).models,[])
  await check()
  writeFileSync(cache,'{')
  await check()
  const content=JSON.stringify({models:[model('fixture','high')]})
  writeFileSync(cache,content+' '.repeat(4*1024*1024))
  await check()
  rmSync(cache)
  writeFileSync(join(home,'other.json'),content)
  symlinkSync(join(home,'other.json'),cache)
  await check()
})

test('invalid or stale preferences cannot add arguments or select unsupported levels',async()=>{
  const options=await cliOptions('claude',claudeHelp)
  for(const candidate of [null,[],{model:'sonnet'},{effort:'low'},{...choice,effort:'max',extra:true},
    {model:'opus',effort:'ultra'},...['-flag','two words','path/name','id\n','a'.repeat(101),42].map(model=>({model,effort:''}))])
    assert.throws(()=>validateOptions(options,candidate),{status:400})
  assert.throws(()=>validateOptions({...options,customModel:false},{model:'unknown',effort:''}),{status:400})
  assert.throws(()=>validateOptions(undefined,choice),{status:400})
})

test('Codex defaults follow the profile, selected model and provider reports in that order',()=>{
  const reader=codexLookup()
  let requests,closed=false
  const input={write:data=>{requests=data.trim().split('\n').map(line=>JSON.parse(line))},end:()=>{closed=true}}
  function send(id,result){
    const line=Buffer.from(JSON.stringify({id,result})+'\n')
    for(const byte of line) reader.read(Buffer.from([byte]),input)
  }
  send(1,{})
  assert.deepEqual(requests.map(r=>r.method),['initialized','model/list','config/read'])
  assert.deepEqual(requests.at(-1).params,{includeLayers:false})
  send(3,{config:{model:'task-model',ignored:'private fixture ⛅'}})
  const base={defaults:'cli'}
  assert.equal(reader.resolve(base),base)
  send(2,{data:[{model:'main',isDefault:true,defaultReasoningEffort:'low'},
    {model:'task-model',defaultReasoningEffort:'medium'}]})
  assert(closed)
  assert.deepEqual(reader.resolve(base),{...base,model:'task-model',effort:'medium',cliDefault:{model:true,effort:true}})
  assert.deepEqual(reader.resolve({...base,effort:'high'}),{...base,model:'task-model',effort:'high',cliDefault:{model:true}})
  const reported={...base,model:'main',reported:{model:true}}
  assert.deepEqual(reader.resolve(reported),{...reported,effort:'low',cliDefault:{effort:true}})
  assert.deepEqual(reader.resolve({...reported,effort:'high'}),{...reported,effort:'high'})
  assert.deepEqual(reader.resolve({}),{})
})

test('incomplete, ambiguous and invalid CLI defaults never replace the run snapshot',()=>{
  const base={defaults:'cli',permission:'automatic'}
  const defaults={model:'candidate',isDefault:true,defaultReasoningEffort:'low'}
  for(const result of [{data:[]},{data:[defaults,defaults]},{data:[{...defaults,model:'/a/private/path'}]},
    {data:[defaults],nextCursor:'more'},null]){
    const reader=codexLookup()
    const reply=Buffer.from([JSON.stringify({id:1,result:{}}),JSON.stringify({id:3,result:{config:{}}}),
      JSON.stringify({id:2,result}),''].join('\n'))
    const read=()=>reader.read(reply,{write(){},end(){}})
    if(!result || result.nextCursor) assert.throws(read)
    else read()
    assert.equal(reader.resolve(base),base)
  }
})

const plannerRequest={system:'',user:JSON.stringify({text:'Test'}),format:{properties:{}}}
// Use the real command builder and result decoder with an in-memory CLI.
// Discovery reads only a fixture catalog and the profile can differ from it.
function codexFixture(t,cancel){
  const {home,write}=fixture(t)
  const catalog=[model('default-v2','low','medium'),model('profile-v2','high','medium'),
    model(choice.model,'xhigh','medium'),model('compact','low')]
  write(...catalog)
  const config={},report={}
  const calls=[],lookups=[],file=join(home,'synthetic-codex'),provider='worker:codex'
  const adapters=nativeWorkers({
    find:async id=>id==='codex'?{home,file,stamp:'fixture-1',root:home,signature:'fixture'}:undefined,
    start(_runner,args,options){
      const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
      if(args.includes('app-server')){
        assert(args.includes('stdio://'))
        assert.match(args[args.indexOf('-p')+1],/deny network/)
        assert.match(args[args.indexOf('-p')+1],/config\.toml/)
        child.stdin.on('data',data=>{
          for(const line of data.toString().trim().split('\n')){
            const {method,id}=JSON.parse(line)
            lookups.push(method)
            if(!id) continue
            if(method==='config/read' && cancel){
              cancel.abort()
              child.emit('close',1)
              return
            }
            const result=id===1?{}:method==='config/read'?{config}:{data:catalog.map(m=>({
              model:m.slug,isDefault:m.slug==='default-v2',defaultReasoningEffort:m.supported_reasoning_levels[0].effort,
              supportedReasoningEfforts:m.supported_reasoning_levels.map(({effort})=>({reasoningEffort:effort}))
            }))}
            queueMicrotask(()=>child.stdout.write(JSON.stringify({id,result})+'\n'))
          }
        }).on('end',()=>child.emit('close',0))
        return child
      }
      let stdin=''
      child.stdin.setEncoding('utf8').on('data',chunk=>{stdin+=chunk})
      child.stdin.on('end',()=>{
        if(_runner==='/usr/bin/codesign') child.stdout.end()
        else if(args.includes('--help')) child.stdout.end(codexHelp+'\n  --sandbox <MODE> [possible values: read-only, workspace-write, danger-full-access]\n  --approve-for-me\n')
        else{
          assert(args.includes('--ignore-user-config'))
          assert.doesNotMatch(args[args.indexOf('-p')+1],/config\.toml/)
          assert.doesNotMatch(JSON.stringify([args,options.env,stdin]),/private fixture/)
          assert.doesNotMatch(args.join(' '),/danger-full-access|--dangerously-bypass|approval_policy|--ask-for-approval/)
          const request=JSON.parse(stdin)
          calls.push({flags:args.slice(args.indexOf(file)+1),shell:options.shell,user:JSON.parse(request.user)})
          const agent=!!request.schema.properties.tool
          const text=JSON.stringify(agent?{tool:'finish',input:'{}',answer:'Agent answer'}:{action:'chat',value:'',reply:'Chat answer'})
          child.stdout.end(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}})+'\n'+JSON.stringify({type:'turn.completed',...report}))
        }
        child.emit('close',0)
      })
      return child
    }
  })
  return {home,adapters,provider,config,report,calls,lookups}
}

test('isolated Codex planning inherits model and effort, with per-field overrides and accurate receipts',posix,async t=>{
  const {adapters,provider,config,report,calls}=codexFixture(t)
  Object.assign(config,{model:'profile-v2',model_reasoning_effort:'medium',sandbox_mode:'danger-full-access',
    model_provider:'openai',instructions:'private fixture'})
  const ask=async (selection,expected,flags)=>{
    const {execution}=await adapters.workerComplete(provider,plannerRequest,undefined,selection)
    const call=calls.at(-1)
    const permission=selection?.permissions?.default||'automatic'
    if(permission==='automatic') assert(call.flags.includes('--approve-for-me'))
    else assert.equal(call.flags[call.flags.indexOf('--sandbox')+1],permission)
    assert(!call.flags.includes('workspace-write'))
    const values=call.flags.filter((flag,i,all)=>all[i-1]==='--model'||flag.startsWith('model_reasoning_effort='))
    assert.deepEqual(values,flags)
    assert.deepEqual(execution,{...expected,permission})
  }
  const defaults={model:'profile-v2',effort:'medium',cliDefault:{model:true,effort:true}}
  const inherited=['profile-v2','model_reasoning_effort="medium"']
  await ask(undefined,defaults,inherited)
  await ask({model:'',effort:'',permissions:{default:'read-only'}},defaults,inherited)
  await ask({model:choice.model,effort:''},{model:choice.model,effort:'medium',cliDefault:{effort:true}},
    [choice.model,'model_reasoning_effort="medium"'])
  await ask({model:'',effort:'high'},{model:'profile-v2',effort:'high',cliDefault:{model:true}},
    ['profile-v2','model_reasoning_effort="high"'])
  await ask({model:'compact',effort:''},{model:'compact',effort:'low',cliDefault:{effort:true}},['compact'])
  report.model='served-v3'
  await ask(undefined,{model:'served-v3',effort:'medium',reported:{model:true},cliDefault:{effort:true}},inherited)
  report.reasoning_effort='high'
  await ask(undefined,{model:'served-v3',effort:'high',reported:{model:true,effort:true}},inherited)
})

test('Codex discovery and isolated planning share only supported profile defaults',posix,async t=>{
  const {adapters,provider,config,calls,lookups,report}=codexFixture(t)
  const profile={model:'profile-v2',effort:'medium'}
  Object.assign(config,{model:profile.model,model_reasoning_effort:profile.effort,approval_policy:'never',
    instructions:'private fixture',mcp_servers:{helper:{command:'private fixture'}}})
  const run=async selection=>(await adapters.workerComplete(provider,plannerRequest,undefined,selection)).execution
  for(const permission of ['read-only','workspace-write']){
    config.sandbox_mode=permission
    const before=calls.length
    const [worker]=await adapters.discoverWorkers()
    assert.equal(calls.length,before)
    assert.deepEqual(worker.options.cliDefaults,{...profile,permission})
    assert.doesNotMatch(JSON.stringify(worker),/private fixture|approval_policy|mcp_servers/)
    const execution=await run()
    assert.deepEqual(execution,{...profile,permission,cliDefault:{model:true,effort:true,permission:true}})
    const {flags}=calls.at(-1)
    assert.equal(flags[flags.indexOf('--sandbox')+1],permission)
    assert(!flags.includes('--approve-for-me'))
  }
  // A selected model and effort alone still leave permissions to the CLI.
  assert.deepEqual(await run(choice),{...choice,permission:'workspace-write',cliDefault:{permission:true}})
  const before=lookups.length
  assert.deepEqual(await run({...choice,permissions:{default:'read-only'}}),{...choice,permission:'read-only'})
  assert.equal(lookups.length,before)
  assert(calls.at(-1).flags.includes('read-only'))
  assert(!calls.at(-1).flags.includes('workspace-write'))
  report.sandbox_mode='read-only'
  assert.deepEqual(await run(),{...profile,permission:'read-only',reported:{permission:true},cliDefault:{model:true,effort:true}})
})

test('CLI-only and unknown sandbox modes cannot become Luma planner permissions',posix,async t=>{
  const {adapters,provider,config,calls}=codexFixture(t)
  for(const mode of ['danger-full-access','unrecognized-mode']){
    config.sandbox_mode=mode
    const [worker]=await adapters.discoverWorkers()
    assert.equal(worker.options.cliDefaults?.permission,'automatic')
    const {execution}=await adapters.workerComplete(provider,plannerRequest)
    assert.equal(execution.permission,'automatic')
    assert.equal(execution.cliDefault?.permission,undefined)
    assert(calls.at(-1).flags.includes('--approve-for-me'))
    assert(!calls.at(-1).flags.includes(mode))
  }
})

test('unsupported profiles and invalid values leave the isolated planner on built-in defaults',posix,async t=>{
  const {adapters,provider,config,calls}=codexFixture(t)
  for(const profile of [
    {model_provider:'other',model:'profile-v2',model_reasoning_effort:'medium'},
    {model_provider:'openai',model:'/tmp/model',model_reasoning_effort:'not a level'},
    {model_provider:'openai',model:'org/model',model_reasoning_effort:42}
  ]){
    Object.assign(config,profile)
    const {execution}=await adapters.workerComplete(provider,plannerRequest)
    assert(!calls.at(-1).flags.some(flag=>flag==='--model'||flag.startsWith('model_reasoning_effort=')))
    assert.deepEqual(execution,{model:'default-v2',effort:'low',permission:'automatic',cliDefault:{model:true,effort:true}})
  }
})

test('an effort incompatible with the inherited model is rejected before sending a prompt',posix,async t=>{
  const {adapters,provider,config,calls}=codexFixture(t)
  config.model='compact'
  await assert.rejects(adapters.workerComplete(provider,plannerRequest,undefined,{model:'',effort:'high'}),
    {status:400,message:/default Codex model/})
  assert.equal(calls.length,0)
})

test('cancelling the offline profile lookup prevents a planner request',posix,async t=>{
  const cancel=new AbortController()
  const {adapters,provider,lookups,calls}=codexFixture(t,cancel)
  await assert.rejects(adapters.workerComplete(provider,plannerRequest,cancel.signal),{status:408})
  assert(lookups.includes('config/read'))
  assert.equal(calls.length,0)
})

test('saved CLI model and effort reach Chat and Agent after restart and reset cleanly',posix,async t=>{
  const {home,adapters,provider,calls,config}=codexFixture(t)
  function boot(){
    const hub=new Hub(home,{hostPlatform:'macos'})
    const ai=hub.ai=localModels(hub,null,{keychain:null,fetcher:async()=>assert.fail('No external requests')})
    ai.discoverServers=async()=>({servers:[],providers:[]})
    hub.think=ai.engine()
    const metrics=new Metrics(hub)
    hub.agent=new AgentRuntime(hub,metrics,{browser:{detect:()=>false},scanCLI:async()=>[],
      scanWorkers:adapters.discoverWorkers,worker:adapters.workerComplete})
    hub.sessions=new ChatSessions(hub,metrics)
    return hub
  }
  const first=boot()
  const save={enabled:true,consent:true,workerConsent:true,provider,workerOptions:choice}
  const state=await first.agent.handle('mac',{op:'set',...save})
  const chat={op:'setChat',provider,consent:true,workerConsent:true,revision:state.revision}
  await assert.rejects(first.agent.handle('mac',{...chat,workerOptions:{...choice,effort:'max'}}),{status:400})
  assert.equal(first.ai.info().route,undefined)
  await first.agent.handle('mac',chat)
  assert.deepEqual(first.data.workerPreferences,{[provider]:choice})
  assert.equal(calls.length,0)
  first.sessions.close()
  const second=boot()
  t.after(()=>second.sessions.close())
  const restored=await second.agent.handle('mac',{op:'describe'})
  const selected=restored.routing.chatChoices.find(c=>c.id===provider)
  assert.equal(selected.options.model,choice.model)
  assert.equal(selected.options.effort,choice.effort)
  assert.deepEqual(selected.options.cliDefaults,{model:'default-v2',effort:'low',permission:'automatic'})
  const ask=agent=>second.sessions.ask('mac',{text:'Synthetic question',target:'mac',modelFirst:true,agent,
    chatId:randomUUID(),turnId:randomUUID()})
  assert.equal((await ask(false)).reply,'Chat answer')
  assert.equal((await ask(true)).reply,'Agent answer')
  const latest=()=>second.data.usage.owner.sessions[0]
  assert.deepEqual(latest().execution,{...choice,permission:'automatic'})
  assert.equal(calls.length,2)
  for(const {flags,user,shell} of calls){
    assert.equal(shell,false)
    assert.equal(user.goal||user.text,'Synthetic question')
    assert.equal(flags[flags.indexOf('--model')+1],choice.model)
    assert.equal(flags[flags.indexOf('model_reasoning_effort="xhigh"')-1],'-c')
    assert(!flags.join(' ').includes('Synthetic question'))
  }
  const perm=await second.agent.handle('mac',{op:'set',...save,revision:restored.revision,
    workerOptions:{...choice,permissions:{default:'workspace-write',chat:'read-only',notes:'read-only'}}})
  const override={text:'Synthetic question',target:'mac',modelFirst:true,agent:true,chatId:randomUUID(),turnId:randomUUID(),
    agentPermission:'workspace-write',agentRevision:perm.revision}
  await assert.rejects(second.sessions.ask('mac',{...override,agentRevision:restored.revision}),{status:409})
  await assert.rejects(second.sessions.ask('mac',{...override,agentPermission:'invalid'}),{status:409})
  assert.equal((await second.sessions.ask('mac',override)).reply,'Agent answer')
  assert.deepEqual(latest().execution,{...choice,permission:'workspace-write'})
  assert(calls.at(-1).flags.includes('workspace-write'))
  await assert.rejects(second.sessions.ask('mac',{...override,agentPermission:'read-only'}),{status:409})
  await ask(true)
  assert.deepEqual(latest().execution,{...choice,permission:'read-only'})
  assert(calls.at(-1).flags.includes('read-only'))
  await second.agent.handle('mac',{...chat,revision:perm.revision,workerOptions:{model:'',effort:'',permissions:{}}})
  assert.equal(second.data.workerPreferences[provider],undefined)
  assert.equal((await ask(false)).reply,'Chat answer')
  assert(!calls.at(-1).flags.some(flag=>flag==='--model'||flag.startsWith('model_reasoning_effort=')))
  assert.deepEqual(latest().execution,{model:'default-v2',effort:'low',permission:'automatic',cliDefault:{model:true,effort:true}})
  assert.deepEqual(latest().work[0].execution,latest().execution)
  // Changes in the CLI apply to future turns without rewriting prior receipts
  // or becoming a permanent Luma override.
  const earlier=latest()
  Object.assign(config,{model:'profile-v2',model_reasoning_effort:'medium',sandbox_mode:'read-only'})
  for(const agent of [true,false]){
    await ask(agent)
    assert.deepEqual(latest().execution,{model:'profile-v2',effort:'medium',permission:'read-only',
      cliDefault:{model:true,effort:true,permission:true}})
    assert.deepEqual(latest().work[0].execution,latest().execution)
  }
  assert.equal(earlier.execution.model,'default-v2')
  assert.equal(earlier.execution.permission,'automatic')
  assert.equal(second.data.workerPreferences[provider],undefined)
})

test('only advertised headless permissions can be saved, overridden and passed to the matching CLI',async()=>{
  const {nativePermissions,activeOptions}=await import('../hub/cli-preferences.js')
  const codex=await cliOptions('codex',codexHelp+'\n  -s, --sandbox <SANDBOX_MODE>\n    Options\n    [possible values: read-only, workspace-write, unrelated]\n  --approve-for-me\n')
  assert.deepEqual(codex.permissionModes.map(p=>p.id),['automatic','read-only','workspace-write'])
  assert.deepEqual(nativePermissions('codex',codex),['--approve-for-me'])
  const opts={model:'',effort:''}
  const policy=validateOptions(codex,{...opts,permissions:{default:'workspace-write',chat:'',notes:'read-only',goals:'automatic'}})
  for(const [scope,mode] of [['schedules','workspace-write'],['notes','read-only'],['chat','workspace-write']]){
    assert.deepEqual(nativePermissions('codex',codex,activeOptions(policy,scope)),['--sandbox',mode])
  }
  assert.deepEqual(nativePermissions('codex',codex,activeOptions(policy,'goals')),['--approve-for-me'])
  assert.deepEqual(nativePermissions('codex',codex,activeOptions(policy,'chat','read-only')),['--sandbox','read-only'])
  assert.equal(policy.permissions.default,'workspace-write')
  for(const permissions of [{default:'removed'},{unknown:'read-only'},['workspace-write'],{notes:0},{chat:'--untrusted'}])
    assert.throws(()=>validateOptions(codex,{...opts,permissions}),{status:400})
  const claude=await cliOptions('claude',claudeHelp+'\n  --permission-mode <mode> (choices: "dontAsk", "manual",\n    "plan", "unknown")')
  assert.deepEqual(claude.permissionModes.map(p=>p.id),['dontAsk','plan'])
  assert.deepEqual(nativePermissions('claude',claude),['--permission-mode','dontAsk'])
  const gemini=await cliOptions('gemini','--approval-mode Options [choices: "default", "auto_edit", "plan"]')
  assert.deepEqual(nativePermissions('gemini',gemini),['--approval-mode','auto_edit'])
  assert.equal(gemini.customModel,false)
  assert.throws(()=>nativePermissions('gemini',gemini,activeOptions(policy,'notes')),{status:400})
  assert.equal((await cliOptions('codex','--model <id>')).permissionModes,undefined)
})

test('provider discovery only publishes usable permissions',async()=>{
  const codex=await cliOptions('codex',[
    '  -s, --sandbox <MODE>  Choose a mode',
    '    ',
    '       [possible values: read-only, workspace-write, danger-full-access]',
    '  --dangerously-bypass-approvals-and-sandbox',
    '  --other <id> Use --approve-for-me to approve',
    '  --model <id>','  --config <value>'
  ].join('\r\n'))
  assert.deepEqual(codex.permissionModes.map(m=>m.id),['read-only','workspace-write'])
  assert.deepEqual(codex.efforts,[])
  const claude=await cliOptions('claude','--permission-mode <name> (choices: "manual", "bypassPermissions",\n   "acceptEdits")')
  assert.deepEqual(claude.permissionModes,[{id:'acceptEdits',label:'Accept edits'}])
  const gemini=await cliOptions('gemini','--approval-mode [choices: "default", "yolo", "plan"]')
  for(const [options,invalid] of [[codex,'danger-full-access'],[claude,'bypassPermissions'],[gemini,'yolo']]){
    assert(!Object.hasOwn(options,'cliOnlyPermissions'))
    assert.throws(()=>validateOptions(options,{model:'',effort:'',permissions:{chat:invalid}}),{status:400})
  }
  assert.equal(await cliOptions('codex','--sandbox <mode> [choices: danger-full-access]'),undefined)
  assert.equal(await cliOptions('codex','--sandbox-help <mode> [choices: workspace-write]'),undefined)
  assert.equal(await cliOptions('claude','--permission-mode <mode> [choices: "auto"\n  --next ]'),undefined)
})
