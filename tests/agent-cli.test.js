import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {existsSync,statSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {agentAdapters} from '../hub/agent-cli.js'
import {ProviderError} from '../hub/providers.js'

const help='Claude Code --print --input-format --output-format --safe-mode --restricted --disable-slash-commands --no-chrome --tools --strict-mcp-config --mcp-config --disallowedTools --permission-prompts --settings --no-session-persistence --system-prompt-snapshot --prompt-suggestions --system-prompt'
const fake={home:'/fixture/private',file:'/fixture/private/claude',stamp:'a'}
const prompt={system:'Private instructions',user:'@~/private /commands --help $(echo test)\n/ignore',format:{type:'object'}}
const usage={input_tokens:20,output_tokens:11,cache_read_input_tokens:12,cache_creation_input_tokens:6}
const counts={input:38,output:11,cached:12,cacheWrite:6}
const success={type:'result',subtype:'success',is_error:false,result:'Done',num_turns:1,usage}
const print=data=>'process.stdout.write('+JSON.stringify(data)+')'
const respond=data=>print(JSON.stringify(data))

// Child processes run only short, fixed Node fixture programs. No installed
// vendor executable, credential store or network is involved.
function fixture({find=async()=>fake,platform='linux',probe=help,signature=0,timeout,program=respond(success),onChild}={}){
  const calls=[]
  function start(file,args,options){
    const info={file,args,options}
    calls.push(info)
    assert.equal(options.shell,false)
    assert.equal(options.detached,true)
    assert.deepEqual(options.stdio,['pipe','pipe','ignore'])
    if(process.platform!=='win32') assert.equal(statSync(options.cwd).mode&0o077,0)
    const check=file==='/usr/bin/codesign'
    if(!check) assert.equal(file,fake.file)
    const script=check?'process.exit('+signature+')':args[0]==='--help'?print(probe):
      "const raw=require('node:fs').readFileSync(0,'utf8');"+program
    const child=spawn(process.execPath,['-e',script],options)
    if(args[0]==='--print') onChild?.(child)
    return child
  }
  const adapters=agentAdapters({find,start,platform,timeout})
  return {...adapters,calls,cleanup(){
    assert.equal(new Set(calls.map(c=>c.options.cwd)).size,calls.length)
    for(const {options} of calls) assert.equal(existsSync(options.cwd),false)
  }}
}

test('discovery checks native Claude flags and macOS signature with isolated HOME, without invoking detect-only CLIs',async()=>{
  const {discoverCLI,calls,cleanup}=fixture({platform:'darwin'})
  const rows=await discoverCLI()
  assert.deepEqual(rows.map(r=>[r.id,r.available]),[['codex',false],['claude',true],['gemini',false]])
  assert.match(rows[1].detail,/managed hooks/i)
  assert.match(rows[2].detail,/Detected only/)
  assert.doesNotMatch(JSON.stringify(rows),/fixture|private|\.local|\//)
  assert.equal(calls.length,2)
  assert.equal(calls[0].file,'/usr/bin/codesign')
  assert.match(calls[0].args.join(' '),/anchor apple generic.*com\.anthropic\.claude-code/)
  assert.deepEqual(calls[1].args,['--help'])
  for(const {options} of calls) assert.equal(options.env.HOME,options.cwd)
  await discoverCLI()
  assert.equal(calls.length,2)
  cleanup()
})

test('unsupported, unsigned, missing and changed executables never receive a prompt',async()=>{
  const missing=fixture({find:async()=>undefined})
  assert.ok((await missing.discoverCLI()).every(row=>!row.available))
  for(const id of ['..','claude --print','codex','gemini','/usr/bin/env',null,'claude']){
    await assert.rejects(missing.cliComplete(id,prompt),ProviderError)
  }
  assert.equal(missing.calls.length,0)
  const broken=fixture({find:async()=>{throw new Error('/fixture/private/failed')}})
  await assert.rejects(broken.cliComplete('claude',prompt),e=>e instanceof ProviderError && !e.message.includes('/fixture'))
  for(const options of [{probe:help.replace('--tools','')},{platform:'darwin',signature:1},{platform:'win32'},
    {find:async()=>({home:fake.home})}]){
    const f=fixture(options)
    assert.equal((await f.discoverCLI())[1].available,false)
    await assert.rejects(f.cliComplete('claude',prompt),ProviderError)
    assert.ok(f.calls.every(c=>!c.args.includes('--print')))
    f.cleanup()
  }
  let found=0
  const changed=fixture({find:async()=>({...fake,stamp:++found})})
  await assert.rejects(changed.cliComplete('claude',prompt),{status:503})
  assert.equal(changed.calls.length,1)
  changed.cleanup()
})

test('the prompt and schema travel only on stdin and token counts include cache reads and writes once',async()=>{
  const program=`if(raw.includes('@')) process.exit(1);
    process.stdout.write(JSON.stringify({... ${JSON.stringify(success)},result:raw}))`
  const f=fixture({program})
  const result=await f.cliComplete('claude',prompt)
  assert.deepEqual(result.usage,counts)
  assert.deepEqual(JSON.parse(result.text),{instructions:prompt.system,user:prompt.user,schema:prompt.format})
  const {args,options:{env}}=f.calls.at(-1)
  assert.equal(env.HOME,fake.home)
  assert.equal(env.PATH,'/usr/bin:/bin')
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,'1')
  assert.equal(env.CLAUDE_CODE_SAFE_MODE,'1')
  assert.doesNotMatch(Object.keys(env).join(' '),/TOKEN|PASSWORD|API_KEY|NODE_OPTIONS|LUMA|DEBUG|SSH|CREDENTIALS/)
  assert.doesNotMatch(args.join(' '),/Private instructions|private|--help|--json-schema|--allowedTools|--plugin-dir|bypass|dangerous/)
  for(const option of help.split(' ').slice(2)) assert.ok(args.includes(option),option)
  const arg=name=>args[args.indexOf(name)+1]
  assert.equal(arg('--tools'),'')
  assert.equal(arg('--permission-prompts'),'none')
  assert.equal(arg('--disallowedTools'),'mcp__*')
  assert.equal(arg('--max-turns'),'1')
  assert.equal(JSON.parse(arg('--settings')).disableAllHooks,true)
  assert.deepEqual(JSON.parse(arg('--mcp-config')),{mcpServers:{}})
  f.cleanup()
})

test('errors discard output, paths and diagnostics, preserving only validated usage',async()=>{
  const leak='/fixture/private/secret'
  const fail=reason=>reason instanceof ProviderError && !String(reason).includes(leak)
  for(const program of [print(leak),respond({...success,subtype:'error',result:leak}),
    respond({...success,stop_reason:'tool_use',result:leak}),respond({...success,num_turns:2,result:leak}),
    respond({...success,permission_denials:[leak]}),respond({...success,usage:{...usage,server_tool_use:{web_search_requests:1}}}),
    print(JSON.stringify(success)+'\n'+JSON.stringify(success)), "process.stdout.write(Buffer.from([255]))",
    "process.stdout.write('x'.repeat(600000))","process.stderr.write('/fixture/private/secret');process.exit(3)"]){
    const f=fixture({program})
    await assert.rejects(f.cliComplete('claude',prompt),fail)
    f.cleanup()
  }
  const failure=fixture({program:respond({...success,is_error:true,result:leak})})
  await assert.rejects(failure.cliComplete('claude',prompt),e=>{
    assert.deepEqual(e.usage,counts)
    return fail(e)
  })
  const estimated=fixture({program:respond({...success,usage:{...usage,output_tokens:-1}})})
  assert.deepEqual(await estimated.cliComplete('claude',prompt),{text:'Done',execution:{permission:'no-tools',defaults:'cli'}})
  failure.cleanup()
  estimated.cleanup()
})

test('Claude Code preserves the final envelope cost and ignores numbers in generated text',async()=>{
  const reply=JSON.stringify({total_cost_usd:910,reportedCost:910,usage:{input:8000}})
  for(const [value,expected] of [[0.017,0.017],[0,0],[-1,undefined],['0.03',undefined],[1000001,undefined]]){
    const cli=fixture({program:respond({...success,result:reply,total_cost_usd:value})})
    const result=await cli.cliComplete('claude',prompt)
    assert.equal(result.reportedCost,expected)
    assert.deepEqual(result.usage,counts)
    cli.cleanup()
  }
  for(const extra of [{is_error:true},{permission_denials:['private']},{stop_reason:'tool_use'}]){
    const cli=fixture({program:respond({...success,result:reply,total_cost_usd:0.02,...extra})})
    await assert.rejects(cli.cliComplete('claude',prompt),error=>{
      assert.deepEqual(error.usage,counts)
      assert.equal(error.reportedCost,0.02)
      assert.doesNotMatch(JSON.stringify(error),/private|910|8000/)
      return error instanceof ProviderError && error.status===502
    })
    cli.cleanup()
  }
})

test('Stop keeps already received CLI accounting while discarding the decision',
  {skip:process.platform==='win32',timeout:5000},async()=>{
  const controller=new AbortController()
  const program=respond({...success,total_cost_usd:0.015,model:'sonnet-stop'})+';setInterval(()=>{},1000)'
  const cli=fixture({program,onChild:child=>child.stdout.once('data',()=>setImmediate(()=>controller.abort()))})
  await assert.rejects(cli.cliComplete('claude',prompt,controller.signal),error=>{
    assert.deepEqual(error.usage,counts)
    assert.equal(error.reportedCost,0.015)
    assert.deepEqual(error.execution,{model:'sonnet-stop',permission:'no-tools',defaults:'cli',reported:{model:true}})
    assert.doesNotMatch(JSON.stringify(error),/Done/)
    return error instanceof ProviderError && error.status===408
  })
  cli.cleanup()
})

test('rejects oversized or malformed prompts and already stopped turns before starting a process',async()=>{
  const f=fixture()
  for(const invalid of [undefined,{}, {...prompt,format:[]},{...prompt,user:'   '},{...prompt,user:'å'.repeat(70000)}]){
    await assert.rejects(f.cliComplete('claude',invalid),{status:400})
  }
  await assert.rejects(f.cliComplete('claude',prompt,AbortSignal.abort()),{status:408})
  assert.equal(f.calls.length,0)
})

test('Stop and timeout close the whole process group and remove temporary workspaces',
  {skip:process.platform==='win32',timeout:8000},async()=>{
  for(const stop of [true,false]){
    const controller=new AbortController()
    let childPID,helperPID
    const f=fixture({timeout:stop?5000:1500,program:`
      const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'})
      process.stdout.write(String(child.pid))
      setInterval(()=>{},1000)`,
      onChild(child){
        childPID=child.pid
        child.stdout.once('data',chunk=>{
          helperPID=Number(chunk.toString())
          if(stop) controller.abort()
        })
      }})
    await assert.rejects(f.cliComplete('claude',prompt,controller.signal),{status:408})
    for(const pid of [childPID,helperPID]){
      assert.ok(Number.isInteger(pid) && pid>1)
      const alive=()=>{try{process.kill(pid,0);return true}catch{return false}}
      for(let i=0;i<50 && alive();i++) await delay(10)
      assert.equal(alive(),false)
    }
    f.cleanup()
  }
})
