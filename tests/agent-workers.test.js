import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync,readFileSync,realpathSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {nativeWorkers,workerResult,workerSupportsImages} from '../hub/agent-workers.js'
import {ProviderError} from '../hub/providers.js'
import {Metrics} from '../hub/metrics.js'

const posix={skip:process.platform==='win32'}
const prompt={system:'Fixture-only instructions',user:'Fixture-only request @record\n--help',
  format:{type:'object',properties:{fixtureField:{type:'string'}}}}
const vendors=['codex','claude','gemini']
const help={
  codex:'--json --output-schema --ignore-user-config --sandbox --ephemeral',
  claude:'--safe-mode --restricted --strict-mcp-config --tools --output-format --permission-prompts',
  gemini:'--approval-mode --allowed-mcp-server-names --extensions --output-format'
}
const entry=id=>({file:'/synthetic/bin/'+id,stamp:'v1',home:'/synthetic/home',root:'/synthetic/package',
  ...(id==='gemini'?{script:'/synthetic/package/client.js'}:{signature:'fixture-signature-'+id})})
const safe=e=>e instanceof ProviderError && !/synthetic|fixture|private|secret/i.test(e.message)
const print=s=>'process.stdout.write('+JSON.stringify(s)+')'
const echo={
  codex:"console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:raw}}));console.log(JSON.stringify({type:'turn.completed'}))",
  claude:"console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:raw}))",
  gemini:"console.log(JSON.stringify({response:raw}))"
}

// Only detached Node fixture children are started. The supplied executable,
// options and signature check are recorded and never run on the test machine.
function fixture(t,{find=async id=>entry(id),signature=0,probe=help,program,onChild}={}){
  const calls=[]
  function start(file,args,options){
    const check=file==='/usr/bin/codesign'
    const binary=check?args.at(-1):args[args.indexOf('-p')+2]
    const id=vendors.find(id=>entry(id).file===binary)
    const stage=check?'verify':args.includes('--help')?'probe':'request'
    const cwd=realpathSync(options.cwd)
    const call={id,stage,file,args,options,cwd,mode:statSync(cwd).mode&0o777}
    for(const name of ['policy','schema']){
      const path=join(cwd,name+'.json')
      if(existsSync(path)) call[name]={data:JSON.parse(readFileSync(path,'utf8')),mode:statSync(path).mode&0o777}
    }
    const image=join(cwd,'desktop.jpg')
    if(existsSync(image)) call.image={data:readFileSync(image),mode:statSync(image).mode&0o777}
    calls.push(call)
    const script=check?'process.exit('+signature+')':stage==='probe'?print(probe[id]):
      "const raw=require('node:fs').readFileSync(0,'utf8');if(raw.includes('@'))process.exit(11);"+(program||echo[id])
    const child=spawn(process.execPath,['-e',script],options)
    if(stage==='request') onChild?.(child)
    return child
  }
  t.after(()=>{
    assert.equal(new Set(calls.map(c=>c.cwd)).size,calls.length)
    for(const call of calls){
      assert.equal(existsSync(call.cwd),false)
      assert.equal(call.mode&0o077,0)
      assert.equal(call.options.shell,false)
      assert.equal(call.options.detached,true)
      assert.deepEqual(call.options.stdio,['pipe','pipe','ignore'])
      assert.equal(call.options.env.PATH,'/usr/bin:/bin')
      assert.doesNotMatch(Object.keys(call.options.env).join(' '),/TOKEN|PASSWORD|API_KEY|NODE_OPTIONS|LUMA|SSH|CREDENTIAL|DEBUG/)
      assert.doesNotMatch(JSON.stringify([call.args,call.options.env]),/Fixture-only|fixtureField|@record/)
    }
  })
  return {...nativeWorkers({find,start}),calls}
}

test('discovery verifies signatures, uses disposable probe homes and caches only matching identities',posix,async t=>{
  let stamp='v1'
  const f=fixture(t,{find:async id=>({...entry(id),stamp})})
  const rows=await f.discoverWorkers()
  assert.deepEqual(rows.map(r=>r.id),vendors.map(id=>'worker:'+id))
  assert.ok(rows.every(r=>r.available && r.external && r.detected && r.kind==='worker'))
  assert.doesNotMatch(JSON.stringify(rows),/synthetic|fixture-signature/)
  assert.equal(f.calls.length,5)
  for(const id of vendors){
    const calls=f.calls.filter(c=>c.id===id)
    const probe=calls.at(-1)
    assert.equal(probe.file,'/usr/bin/sandbox-exec')
    assert.equal(probe.stage,'probe')
    assert.equal(probe.options.env.HOME,probe.cwd)
    assert.deepEqual(probe.args.slice(probe.args.indexOf(entry(id).file)+1),
      id==='codex'?['exec','--help']:id==='gemini'?[entry(id).script,'--help']:['--help'])
    if(id==='gemini') continue
    assert.equal(calls[0].file,'/usr/bin/codesign')
    assert.deepEqual(calls[0].args,['--verify','--strict','-R',entry(id).signature,entry(id).file])
    assert.equal(calls[0].options.env.HOME,calls[0].options.cwd)
  }
  await f.discoverWorkers()
  assert.equal(f.calls.length,5)
  stamp='v2'
  await f.workerComplete('worker:codex',prompt)
  assert.deepEqual(f.calls.slice(5).map(c=>c.stage),['verify','probe','request'])
})

test('only the opted-in Codex planner receives a private disposable JPEG',posix,async t=>{
  const probe={...help,codex:help.codex+' -i, --image <FILE>...'}
  const data=Buffer.from('ffd8ffe1000142ffd9','hex')
  const desktopImage='data:image/jpeg;base64,'+data.toString('base64')
  const f=fixture(t,{probe})
  const response=await f.workerComplete('worker:codex',{...prompt,desktopImage})
  const call=f.calls.at(-1)
  assert.deepEqual(call.image,{data,mode:0o400})
  assert.deepEqual(call.args.slice(-5),['--image','desktop.jpg','--output-schema',join(call.cwd,'schema.json'),'-'])
  assert.ok(!JSON.stringify([call.args,call.options.env,response]).includes(data.toString('base64')))
  assert.ok(!response.text.includes('desktop.jpg'))
  assert.equal(existsSync(call.cwd),false)
  const text=await f.workerComplete('worker:codex',prompt)
  assert.equal(text.text,response.text)
  for(const other of f.calls.filter(c=>c!==call)){
    assert.equal(other.image,undefined)
    assert.ok(!other.args.includes('--image'))
  }
  const failed=fixture(t,{probe,program:"console.log(process.cwd()+'/desktop.jpg');process.exit(1)"})
  await assert.rejects(failed.workerComplete('worker:codex',{...prompt,desktopImage}),
    e=>safe(e) && !/desktop\.jpg|luma-text-/.test(e.message))
  assert.deepEqual(failed.calls.at(-1).image,call.image)
  assert.equal(existsSync(failed.calls.at(-1).cwd),false)
})

test('Claude image input uses restricted stream-json over stdin with no file or native tool access',posix,async t=>{
  const probe={...help,claude:help.claude+'\n  --input-format <format>\n    text or stream-json'+
    '\n  --output-format <format> json or stream-json\n  --verbose',
    codex:help.codex+'\n  -i, --image <FILE>...',gemini:help.gemini+' --acp --image'}
  const desktopImage='data:image/jpeg;base64,/9j/4QABQv/Z'
  const program=`
    const packet=JSON.parse(raw)
    const [body,image]=packet.message.content
    if(!raw.endsWith('\\n') || raw.trim().includes('\\n') || packet.type!=='user' || packet.message.role!=='user' ||
       packet.message.content.length!==2 || body.type!=='text' || image.type!=='image' ||
       image.source.type!=='base64' || image.source.media_type!=='image/jpeg' || image.source.data!=='/9j/4QABQv/Z') process.exit(12)
    console.log(JSON.stringify({type:'system',subtype:'init'}))
    console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'Private draft'}]}}))
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:body.text}))`
  const f=fixture(t,{probe,program})
  const rows=await f.discoverWorkers()
  assert.deepEqual(rows.map(r=>workerSupportsImages(r.id,r.options)),[true,true,false])
  assert.equal(workerSupportsImages('worker:gemini',{desktopImages:true}),false)
  const result=await f.workerComplete('worker:claude',{...prompt,desktopImage})
  assert.equal(JSON.parse(result.text).user,prompt.user)
  assert.doesNotMatch(result.text,/Private draft|base64|image\/jpeg/)
  const call=f.calls.at(-1)
  assert.equal(call.image,undefined)
  assert.equal(existsSync(call.cwd),false)
  assert.ok(!JSON.stringify([call.args,call.options.env]).includes('/9j/4QABQv/Z'))
  for(const flag of ['--verbose','--restricted','--safe-mode','--no-session-persistence','--strict-mcp-config'])
    assert.ok(call.args.includes(flag),flag)
  for(const [flag,value] of [['--input-format','stream-json'],['--output-format','stream-json'],
    ['--tools','TodoWrite'],['--permission-prompts','none']]) assert.equal(call.args[call.args.indexOf(flag)+1],value)
  const text=fixture(t,{probe})
  await text.workerComplete('worker:claude',prompt)
  assert.ok(!text.calls.at(-1).args.includes('stream-json'))
  const decision={type:'result',subtype:'success',is_error:false,result:'{}'}
  for(const event of [decision,{type:'control_request'},{type:'assistant',message:{content:[{type:'tool_use',name:'Read'}]}}]){
    const output=[event,decision].map(e=>JSON.stringify(e)).join('\n')
    assert.throws(()=>workerResult('claude',{code:0,output},undefined,true),safe)
  }
})

test('invalid or unsupported frames cannot launch a planner or fall back to text',posix,async t=>{
  const f=fixture(t),desktopImage='data:image/jpeg;base64,/9j/2Q=='
  await assert.rejects(f.workerComplete('worker:gemini',{...prompt,desktopImage}),{status:400})
  for(const image of [null,{},'','file:///tmp/fixture.jpg',desktopImage+'\n',desktopImage.slice(0,-4),desktopImage+'A'.repeat(650000)]){
    await assert.rejects(f.workerComplete('worker:codex',{...prompt,desktopImage:image}),{status:400})
  }
  assert.equal(f.calls.length,0)
  await assert.rejects(f.workerComplete('worker:codex',{...prompt,desktopImage}),{status:503})
  assert.deepEqual(f.calls.map(c=>c.stage),['verify','probe'])
  await assert.rejects(f.workerComplete('worker:claude',{...prompt,desktopImage}),{status:503})
  assert.ok(!f.calls.some(c=>c.stage==='request'))
  assert.ok((await f.workerComplete('worker:codex',prompt)).text)
})

test('each planner receives the request on stdin, with fixed arguments and private configuration',posix,async t=>{
  const f=fixture(t)
  for(const id of vendors){
    const response=await f.workerComplete('worker:'+id,{...prompt,flags:['--extra-fixture'],env:{LUMA:'unexpected'}})
    const expectedMode={codex:'read-only',claude:'restricted',gemini:'default'}
    assert.deepEqual(response.execution,{defaults:'cli',permission:expectedMode[id]})
    const raw=JSON.parse(response.text)
    assert.equal(raw.user,prompt.user)
    assert.deepEqual(raw.schema,prompt.format)
    assert.ok(raw.instructions.endsWith(prompt.system))
    assert.deepEqual(Object.keys(raw).sort(),['instructions','schema','user'])
    const call=f.calls.at(-1),env=call.options.env
    assert.equal(call.stage,'request')
    assert.equal(call.file,'/usr/bin/sandbox-exec')
    assert.ok(env.HOME===entry(id).home || env.HOME===call.cwd || env.HOME.startsWith(call.cwd+'/'))
    assert.equal(env.TMPDIR,call.cwd)
    assert.equal(env.DISABLE_AUTOUPDATER,'1')
    const args=call.args.slice(call.args.indexOf(entry(id).file)+1)
    const arg=name=>{assert.ok(args.includes(name),name);return args[args.indexOf(name)+1]}
    assert.ok(!args.includes('--extra-fixture'))
    for(const flag of help[id].split(' ')) assert.ok(args.includes(flag),flag)
    if(id==='codex'){
      assert.equal(args[0],'exec')
      assert.equal(args.at(-1),'-')
      assert.equal(arg('--sandbox'),'read-only')
      assert.equal(arg('--output-schema'),join(call.cwd,'schema.json'))
      assert.deepEqual(call.schema,{data:prompt.format,mode:0o400})
      for(const flag of ['shell_tool','unified_exec','hooks','plugins','computer_use','apps','multi_agent']){
        assert.ok(args.includes(flag))
        assert.equal(args[args.indexOf(flag)-1],'--disable')
      }
      assert.ok(args.includes('web_search="disabled"'))
    }else if(id==='claude'){
      assert.equal(arg('--tools'),'TodoWrite')
      assert.equal(arg('--permission-prompts'),'none')
      assert.equal(arg('--output-format'),'json')
      assert.deepEqual(JSON.parse(arg('--mcp-config')),{mcpServers:{}})
      assert.equal(JSON.parse(arg('--settings')).disableAllHooks,true)
      assert.ok(args.includes('--no-session-persistence'))
      assert.equal(env.CLAUDE_CODE_SAFE_MODE,'1')
      assert.equal(env.CLAUDE_CODE_TMPDIR,call.cwd)
    }else{
      assert.equal(args[0],entry(id).script)
      assert.equal(arg('--approval-mode'),'default')
      assert.equal(arg('--extensions'),'none')
      assert.equal(arg('--allowed-mcp-server-names'),'luma_no_external_servers')
      assert.equal(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH,join(call.cwd,'policy.json'))
      assert.equal(call.policy.mode,0o400)
      const policy=call.policy.data
      assert.deepEqual(policy.tools.core,['write_todos'])
      assert.equal(policy.admin.mcp.enabled,false)
      assert.equal(policy.hooksConfig.enabled,false)
      assert.equal(policy.skills.enabled,false)
      assert.equal(policy.security.disableYoloMode,true)
    }
  }
})

test('invalid signatures, changed identities and missing required options cannot receive prompts',posix,async t=>{
  let stamp=0
  for(const [settings,stages] of [
    [{find:async()=>undefined},[]],
    [{find:async()=>({file:entry('codex').file})},[]],
    [{signature:1},['verify']],
    [{probe:{codex:help.codex.replace('--sandbox','')}},['verify','probe']],
    [{find:async id=>({...entry(id),stamp:String(++stamp)})},['verify','probe']]
  ]){
    const f=fixture(t,settings)
    await assert.rejects(f.workerComplete('worker:codex',prompt),e=>safe(e)&&e.status===503)
    assert.deepEqual(f.calls.map(c=>c.stage),stages)
  }
})

test('unknown providers, malformed requests and cancelled tasks are rejected before launch',async t=>{
  const f=fixture(t,{find:async()=>undefined})
  await assert.rejects(f.workerComplete('codex',prompt),{status:503})
  const circular={}
  circular.self=circular
  for(const data of [null,{}, {...prompt,format:null},{...prompt,format:[]},{...prompt,format:circular},
    {...prompt,user:1},{...prompt,user:'   '},{...prompt,user:'é'.repeat(66000)}]){
    await assert.rejects(f.workerComplete('worker:codex',data),{status:400})
  }
  await assert.rejects(f.workerComplete('worker:codex',prompt,AbortSignal.abort()),{status:408})
  assert.equal(f.calls.length,0)
})

test('cancellation ends the detached fixture and removes its workspace',{...posix,timeout:7000},async t=>{
  const ctl=new AbortController()
  let child
  const f=fixture(t,{program:"process.stdout.write('ready');setTimeout(()=>{},4000)",onChild:c=>{
    child=c
    c.stdout.once('data',()=>ctl.abort())
  }})
  await assert.rejects(f.workerComplete('worker:claude',prompt,ctl.signal),e=>safe(e) && e.status===408)
  assert.equal(child.signalCode,'SIGKILL')
  assert.equal(f.calls.filter(c=>c.stage==='request').length,1)
})

const text=JSON.stringify({tool:'finish',input:'{}',answer:'Done'})
const clean={type:'result',subtype:'success',is_error:false,result:text,total_cost_usd:0.025,
  usage:{input_tokens:16,output_tokens:11,cache_read_input_tokens:8,cache_creation_input_tokens:4}}
const claudeCounts={input:28,output:11,cached:8,cacheWrite:4}
const message={type:'item.completed',item:{type:'agent_message',text}}
const completed={type:'turn.completed',usage:{input_tokens:31,cached_input_tokens:20,output_tokens:6}}
const codexCounts={input:31,output:6,cached:20}
const gemini=(tokens={},byName={write_todos:{}})=>({response:text,stats:{tools:{byName},models:{
  alpha:{tokens:{prompt:13,candidates:1,thoughts:3,cached:4}},
  beta:{tokens:{prompt:12,candidates:2,thoughts:5,cached:2,...tokens}}
}}})
const geminiCounts={input:25,output:11,cached:6}
const stream=(...events)=>events.map(e=>JSON.stringify(e)).join('\n')
const parse=(id,result,code=0)=>workerResult(id,{code,output:typeof result==='string'?result:JSON.stringify(result)})

test('planner outputs use final messages and attribute cached, reasoning and creation tokens once',()=>{
  const events=stream({type:'turn.started'},{type:'item.completed',item:{type:'todo_list'}},
    {type:'item.completed',item:{type:'reasoning',text:'internal'}},message,completed)
  assert.deepEqual(parse('codex',events),{text,usage:codexCounts})
  assert.deepEqual(parse('claude',clean),{text,usage:claudeCounts,reportedCost:0.025})
  assert.deepEqual(parse('gemini',gemini()),{text,usage:geminiCounts})
  assert.deepEqual(parse('gemini',{response:text}),{text})
})

test('invalid model counts cannot offset other counts or become plausible totals',()=>{
  for(const tokens of [{thoughts:-1},{cached:-1},{cached:14},{prompt:0.5},{candidates:1e9}]){
    assert.deepEqual(parse('gemini',gemini(tokens)),{text})
  }
  const invalid=gemini({thoughts:1.5})
  invalid.stats.models.alpha.tokens.thoughts=2.5
  assert.deepEqual(parse('gemini',invalid),{text})
  assert.deepEqual(parse('codex',stream(message,{...completed,usage:{...completed.usage,cached_input_tokens:32}})),{text})
  assert.equal(parse('claude',{...clean,usage:{...clean.usage,output_tokens:-1}}).usage,undefined)
  for(const price of [-1,'0.025',1000001,null]) assert.equal(parse('claude',{...clean,total_cost_usd:price}).reportedCost,undefined)
  assert.equal(parse('claude',{...clean,total_cost_usd:0}).reportedCost,0)
})

test('worker snapshots use confirmed outer metadata only, leaving ambiguous or private names unknown',()=>{
  assert.deepEqual(parse('claude',{...clean,modelUsage:{'sonnet-v2':{inputTokens:10}}}).execution,
    {model:'sonnet-v2',reported:{model:true}})
  assert.equal(parse('claude',{...clean,modelUsage:{one:{},two:{}}}).execution,undefined)
  const single=gemini()
  delete single.stats.models.beta
  assert.deepEqual(parse('gemini',single).execution,{model:'alpha',reported:{model:true}})
  const completedWithMetadata={...completed,model:'codex-test',model_reasoning_effort:'medium',permission:'untrusted'}
  assert.deepEqual(parse('codex',stream(message,completedWithMetadata)).execution,
    {model:'codex-test',effort:'medium',reported:{model:true,effort:true}})
  assert.deepEqual(parse('codex',stream(message,{...completed,sandbox_policy:{type:'workspace-write',writable_roots:['/private']}})).execution,
    {permission:'workspace-write',reported:{permission:true}})
  assert.deepEqual(parse('gemini',{...single,approvalMode:'auto_edit'}).execution,
    {model:'alpha',permission:'auto_edit',reported:{model:true,permission:true}})
  assert.deepEqual(parse('claude',{...clean,permissionMode:'acceptEdits'}).execution,
    {permission:'acceptEdits',reported:{permission:true}})
  for(const model of ['/private/config','private/config','work/private.gguf','http://example.org','sk-placeholder','abc/hf_private'])
    assert.equal(parse('codex',stream(message,{...completed,model})).execution,undefined)
})

test('validated provider cost reaches chat usage, while unknown spend stays unpriced',async()=>{
  const metrics=new Metrics({data:{},identity:()=>({id:'owner'}),save(){}})
  const chat=randomUUID()
  const charge=(provider,result)=>metrics.track('mac',chat,'Chat',()=>
    metrics.agent('mac',{provider,local:false},prompt,async()=>result))
  await charge('claude',parse('claude',clean))
  await charge('geminiCLI',parse('gemini',gemini()))
  const view=metrics.view('mac')
  for(const row of [view.total,view.sessions.find(s=>s.id===chat)]){
    assert.equal(row.measured,2)
    assert.equal(row.cost,0.025)
    assert.equal(row.unpriced,1)
    assert.equal(row.input,53)
    assert.equal(row.output,22)
    assert.equal(row.cached,14)
    assert.equal(row.cacheWrite,4)
    assert.equal(row.models.find(m=>m.provider==='claude').cost,0.025)
  }
  assert.doesNotMatch(JSON.stringify(view),/Fixture-only|@record|fixtureField/)
})

test('a failed machine call meters the reported model without recording diagnostics or reply text',async()=>{
  const metrics=new Metrics({data:{},identity:()=>({id:'owner'}),save(){}})
  const chat=randomUUID(),turn={luma:true,target:'mac'}
  const failure={...completed,type:'turn.failed',model:'codex-runtime',reasoning_effort:'medium',error:{message:'private error'}}
  const model={name:'Codex agent',provider:'codex',local:false,options:{model:'configured'}}
  await assert.rejects(metrics.track('mac',chat,'Chat',()=>metrics.agent('mac',model,prompt,
    ()=>parse('codex',stream(failure),1),'machine'),{turn}),ProviderError)
  const view=metrics.view('mac')
  const [item]=view.sessions[0].work
  assert.equal(item.actor,'machine')
  assert.equal(item.failed,1)
  assert.equal(item.input,codexCounts.input)
  assert.equal(item.provider,'Codex agent')
  assert.equal(item.execution.model,'codex-runtime')
  assert.equal(item.execution.reported.model,true)
  assert.equal(item.execution.effort,'medium')
  assert.doesNotMatch(JSON.stringify(view),/private error|configured/)
})

test('failed exits, denied tools and unexpected actions discard text but preserve valid usage',()=>{
  const failWith=counts=>e=>{
    assert.deepEqual(e.usage,counts)
    assert.equal(e.reportedCost,counts===claudeCounts?0.025:undefined)
    return safe(e) && e.status===502
  }
  const leak='/synthetic/private/secret'
  for(const item of [{type:'error',message:leak},{type:'turn.failed'},
    {type:'item.completed',item:{type:'command_execution',text:leak}}]){
    assert.throws(()=>parse('codex',stream(message,item,completed)),failWith(codexCounts))
  }
  assert.throws(()=>parse('codex',stream({...completed,type:'turn.failed',error:{message:leak}}),1),failWith(codexCounts))
  for(const extra of [{is_error:true},{subtype:'error'},{permission_denials:[leak]},
    {usage:{...clean.usage,server_tool_use:{web_search_requests:1}}}]){
    assert.throws(()=>parse('claude',{...clean,...extra,result:leak}),failWith(claudeCounts))
  }
  assert.throws(()=>parse('gemini',{...gemini(),error:{message:leak}}),failWith(geminiCounts))
  assert.throws(()=>parse('gemini',gemini({},{unknown:{}})),failWith(geminiCounts))
  for(const [id,sample,counts] of [['codex',stream(message,completed),codexCounts],
    ['claude',clean,claudeCounts],['gemini',gemini(),geminiCounts]]){
    assert.throws(()=>parse(id,sample,1),failWith(counts))
  }
})

test('worker failures preserve only the validated usage and cost across process cleanup',posix,async t=>{
  const controller=new AbortController()
  const payload=JSON.stringify({...clean,result:'Private reply'})
  for(const stop of [false,true]){
    const program=print(payload)+(stop?';setInterval(()=>{},1000)':';process.exitCode=1')
    const w=fixture(t,{program,onChild:child=>{
      if(stop) child.stdout.once('data',()=>setImmediate(()=>controller.abort()))
    }})
    await assert.rejects(w.workerComplete('worker:claude',prompt,controller.signal),e=>{
      assert.deepEqual(e.usage,claudeCounts)
      assert.equal(e.reportedCost,0.025)
      assert.doesNotMatch(JSON.stringify(e),/Private reply/)
      return safe(e) && e.status===(stop?408:502)
    })
  }
})

test('partial, malformed and oversized provider responses never become decisions',()=>{
  for(const id of vendors){
    for(const sample of [null,'','/synthetic/private/secret','{"incomplete":','{}']){
      assert.throws(()=>parse(id,sample),safe)
    }
  }
  assert.throws(()=>parse('codex',stream(message)),safe)
  assert.throws(()=>parse('codex',stream(completed)),safe)
  assert.throws(()=>parse('claude',{...clean,result:'   '}),safe)
  assert.throws(()=>parse('gemini',{response:'x'.repeat(64001)}),safe)
})

test('bad stream bytes and process failures resolve to safe errors without retries',posix,async t=>{
  for(const program of ["process.stdout.write(Buffer.from([255]))","process.stdout.write('x'.repeat(530000))",
    "process.stderr.write('/synthetic/private/secret');process.exit(2)"]){
    const f=fixture(t,{program})
    await assert.rejects(f.workerComplete('worker:claude',prompt),safe)
    assert.equal(f.calls.filter(c=>c.stage==='request').length,1)
  }
})

test('native sign-in and usage errors show a fixed remedy, hiding CLI details and retaining measured counts',()=>{
  const sensitive=' /synthetic/private/secret'
  assert.throws(()=>parse('claude',{...clean,is_error:true,result:'Not logged in'+sensitive},1),e=>{
    assert.deepEqual(e.usage,claudeCounts)
    assert.equal(e.reportedCost,0.025)
    return safe(e) && e.status===401 && /sign-in/.test(e.message)
  })
  assert.throws(()=>parse('gemini',{...gemini(),error:{message:'Quota exceeded'+sensitive}},1),e=>safe(e) && e.status===429)
  assert.throws(()=>parse('codex',stream({type:'turn.failed',error:{message:'Usage limit'+sensitive}}),1),e=>safe(e) && e.status===429)
  const retry={type:'error',message:'Reconnecting... 1/5'+sensitive}
  assert.equal(parse('codex',stream(retry,message,completed)).text,text)
  assert.throws(()=>parse('codex',stream(retry,message)),safe)
  assert.throws(()=>parse('codex',stream(message,completed,completed)),safe)
})
