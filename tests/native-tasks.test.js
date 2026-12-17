// Only a fake CLI runs here. The real home, user profiles, credentials,
// tools, network and system clipboard are never accessed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {nativeWorkers} from '../hub/agent-workers.js'
import {ProviderError} from '../hub/providers.js'

const posix={skip:process.platform==='win32'}
const prompt='Fixture-only request\n--extra-flag @project'
const help={
  codex:'--json --output-schema --ignore-user-config --ephemeral --model --config\n  --approve-for-me\n  --sandbox <mode>\n  [possible values: read-only, workspace-write]',
  claude:'--safe-mode --restricted --strict-mcp-config --tools --output-format --permission-prompts\n  --permission-mode <mode>\n  [possible values: auto, plan, dontAsk]',
  gemini:'--allowed-mcp-server-names --extensions --output-format\n  --approval-mode <mode>\n  [choices: default, plan, auto_edit]'
}
const stream=(...events)=>events.map(e=>JSON.stringify(e)).join('\n')
const print=text=>'process.stdout.write('+JSON.stringify(text)+')'
const final={type:'turn.completed',usage:{input_tokens:20,cached_input_tokens:5,output_tokens:4}}
const message={type:'item.completed',item:{type:'agent_message',text:'Verified 📘'}}
const command={type:'command_execution',command:'private fixture action',aggregated_output:'private result'}
const report={type:'result',subtype:'success',is_error:false,result:'Done',total_cost_usd:0.025,
  usage:{input_tokens:11,output_tokens:6,cache_creation_input_tokens:3,cache_read_input_tokens:7}}
const safe=e=>e instanceof ProviderError && !/private|fixture|synthetic|secret/i.test(e.message)
const events=['Using a native tool','Reviewing tool results']

function fixture(t,id,program,{signature=0,changed=false,childStarted,reviews=false}={}){
  const home=mkdtempSync(join(tmpdir(),'luma-task-test-')),marker=join(home,'keep')
  writeFileSync(marker,'unchanged')
  if(id==='codex'){
    mkdirSync(join(home,'.codex'))
    writeFileSync(join(home,'.codex','models_cache.json'),JSON.stringify({models:[
      {slug:'model-1',visibility:'list',supported_reasoning_levels:[{effort:'high'}]}]}))
  }
  const file='/synthetic/bin/'+id,script='/synthetic/gemini.js',calls=[],progress=[]
  let stamp=0
  const find=async name=>{
    assert.equal(name,id)
    return {file,reviews,stamp:changed?String(++stamp):'v1',...(id==='gemini'?
      {home:join(home,'.luma-gemini'),taskHome:home,script}:{home,signature:'synthetic-signature'})}
  }
  const start=(binary,args,options)=>{
    const verify=binary==='/usr/bin/codesign',probe=args.includes('--help')
    calls.push({binary,args,options})
    const code=verify?'process.exit('+signature+')':probe?print(help[id]):args[0]==='app-server'?program:
      "const input=require('node:fs').readFileSync(0,'utf8');if(input!=="+JSON.stringify(prompt)+")process.exit(10);"+program
    const child=spawn(process.execPath,['-e',code],options)
    if(!probe && !verify) childStarted?.(child)
    return child
  }
  t.after(()=>{
    try{assert.equal(readFileSync(marker,'utf8'),'unchanged')}
    finally{rmSync(home,{recursive:true,force:true})}
  })
  const {nativeTask}=nativeWorkers({start,find})
  const task=(choice,signal,review)=>nativeTask('worker:'+id,prompt,signal,choice,step=>progress.push(step),review)
  function invocation(){
    const {binary,args,options}=calls.at(-1)
    assert.equal(binary,file)
    assert.equal(options.shell,false)
    assert.equal(options.detached,true)
    assert.deepEqual(options.stdio,['pipe','pipe','ignore'])
    assert.equal(options.cwd,home)
    assert.equal(options.env.HOME,home)
    assert.doesNotMatch(Object.keys(options.env).join(' '),/TOKEN|PASSWORD|API_KEY|NODE_OPTIONS|LUMA|SSH|CREDENTIAL|SAFE_MODE|DEBUG/)
    assert.doesNotMatch(JSON.stringify(args),/--extra-flag|@project|private|--ignore-user-config|--disable|--restricted|--tools|--extensions|--trust|--allowedTools|bypass|dangerous/)
    return args
  }
  return {nativeTask,task,invocation,calls,progress}
}

test('Codex runs a normal task on stdin with discovered settings and streamed tool events',posix,async t=>{
  const source=stream({type:'thread.started'}, {type:'item.started',item:command},
    {type:'item.completed',item:command},message,final)
  // Split the final answer inside a multi-byte character, without a final newline.
  const f=fixture(t,'codex','const b=Buffer.from('+JSON.stringify(source)+");const n=b.indexOf('📘')+2;"+
    'process.stdout.write(b.subarray(0,n));setTimeout(()=>process.stdout.write(b.subarray(n)),12)')
  assert.deepEqual(await f.task({model:'model-1',effort:'high'}),{text:'Verified 📘',usage:{input:20,cached:5,output:4},
    execution:{model:'model-1',effort:'high',defaults:'cli'}})
  assert.deepEqual(f.progress,events)
  assert.deepEqual(f.invocation(),['exec','--json','--ephemeral','--skip-git-repo-check',
    '--model','model-1','-c','model_reasoning_effort="high"','-'])
  assert.equal(f.calls[0].binary,'/usr/bin/codesign')
  assert.equal(f.calls[1].binary,'/usr/bin/sandbox-exec')
  await f.task({model:'',effort:'',permissions:{default:'read-only'}})
  assert.deepEqual(f.invocation().slice(-3),['--sandbox','read-only','-'])
  assert.deepEqual((await f.task({model:'',effort:'',permissions:{default:'automatic'}})).execution,
    {permission:'automatic',defaults:'cli'})
  assert.deepEqual(f.invocation().slice(-2),['--approve-for-me','-'])
  await f.task({model:'',effort:'',permissions:{default:'workspace-write'}})
  assert.deepEqual(f.invocation().slice(-3),['--sandbox','workspace-write','-'])
  assert.deepEqual((await f.task({model:'',effort:''})).execution,{defaults:'cli'})
  assert(!f.invocation().some(arg=>['--approve-for-me','--sandbox'].includes(arg)))
})

test('Claude Code keeps configured tools, accounts for cache and cost, and reports permission denial',posix,async t=>{
  const f=fixture(t,'claude',print(stream({type:'assistant',message:{content:[{type:'tool_use',input:'private'}]}},
    {type:'user',message:{content:[{type:'tool_result',content:'private'}]}},report)))
  const usage={input:21,output:6,cached:7,cacheWrite:3}
  assert.deepEqual(await f.task(),{text:'Done',usage,reportedCost:0.025,execution:{defaults:'cli'}})
  assert.deepEqual(f.progress,events)
  assert.deepEqual(f.invocation(),['--print','--input-format','text','--output-format','stream-json','--verbose','--no-session-persistence'])
  await f.task({model:'',effort:'',permissions:{default:'auto'}})
  assert.deepEqual(f.invocation().slice(-2),['--permission-mode','auto'])
  const denied=fixture(t,'claude',print(stream({...report,result:'private response',permission_denials:[{tool_name:'private tool'}]})))
  await assert.rejects(denied.task(),e=>{
    assert.deepEqual(e.usage,usage)
    return safe(e) && e.status===403 && e.reportedCost===0.025
  })
  assert.equal(denied.calls.length,3,'A failed task must never replay automatically')
})

test('Gemini uses the user profile for real tasks, retaining only the final assistant response',posix,async t=>{
  const f=fixture(t,'gemini',print(stream({type:'init'},{type:'message',role:'user',content:'private prompt'},
    {type:'message',role:'assistant',content:'intermediate'}, {type:'tool_use',parameters:{private:'input'}},
    {type:'tool_result',output:'private result'},{type:'message',role:'assistant',delta:true,content:'Checks '},
    {type:'message',role:'assistant',delta:true,content:'passed'},
    {type:'result',status:'success',stats:{input_tokens:49,output_tokens:19,cached:17}})))
  assert.deepEqual(await f.task(),{text:'Checks passed',usage:{input:49,output:19,cached:17},execution:{defaults:'cli'}})
  assert.deepEqual(f.invocation(),['/synthetic/gemini.js','--output-format','stream-json'])
  assert.deepEqual(f.progress,events)
  await f.task({model:'',effort:'',permissions:{default:'auto_edit'}})
  assert.deepEqual(f.invocation().slice(-2),['--approval-mode','auto_edit'])
})

test('only provider metadata identifies the native run, even when a tool or message claims different settings',posix,async t=>{
  const f=fixture(t,'claude',print(stream(
    {type:'system',subtype:'init',permissionMode:'plan',model:'alias',effort:'medium',cwd:'/private/project'},
    {type:'assistant',message:{model:'claude-test-01',content:[{type:'text',text:'private'}]}},
    {type:'user',model:'fake',message:{content:[{type:'tool_result',model:'fake',permissionMode:'auto'}]}},
    report)))
  assert.deepEqual((await f.task()).execution,{model:'claude-test-01',effort:'medium',permission:'plan',
    reported:{model:true,effort:true,permission:true}})
  const codex=fixture(t,'codex',print(stream({type:'turn.started',model:'codex-test',reasoning_effort:'high'},
    {...message,model:'invalid',item:{...message.item,model:'wrong'}},final)))
  assert.deepEqual((await codex.task()).execution,{model:'codex-test',effort:'high',reported:{model:true,effort:true},defaults:'cli'})
  assert.deepEqual((await codex.task({model:'alias',effort:'',permissions:{default:'read-only'}})).execution,
    {model:'codex-test',effort:'high',permission:'read-only',reported:{model:true,effort:true}})
})

test('Long tasks stream beyond the planner buffer without retaining tool logs',posix,async t=>{
  const f=fixture(t,'codex',"for(let i=0;i<70;i++) console.log(JSON.stringify({type:'item.updated',item:{type:'command_execution',aggregated_output:'x'.repeat(20000)}}));"+
    print(stream(message,final)))
  assert.equal((await f.task()).text,message.item.text)
  assert.deepEqual(f.progress,[])
})

test('CLI cancellation kills the task, preserves reported counts and never yields a late answer',posix,async t=>{
  const controller=new AbortController()
  let child
  const f=fixture(t,'claude',print(stream(report)+'\n')+';setTimeout(()=>{},10000)',{
    childStarted:c=>{child=c;c.stdout.once('data',()=>setImmediate(()=>controller.abort()))}
  })
  await assert.rejects(f.task(undefined,controller.signal),e=>safe(e) && e.status===408 &&
    e.usage.input===21 && e.reportedCost===0.025)
  assert.equal(child.signalCode,'SIGKILL')
})

test('Invalid requests, signatures, options and changed binaries cannot run a task',posix,async t=>{
  const f=fixture(t,'codex','')
  await assert.rejects(f.nativeTask('codex',prompt),{status:503})
  for(const value of [null,' ',{},'abc\0def','é'.repeat(66000)])
    await assert.rejects(f.nativeTask('worker:codex',value),{status:400})
  await assert.rejects(f.task(undefined,AbortSignal.abort()),{status:408})
  assert.equal(f.calls.length,0)
  await assert.rejects(f.task({model:'--flag',effort:''}),{status:400})
  await assert.rejects(f.task({model:'',effort:'',permissions:{default:'unknown'}}),{status:400})
  assert.equal(f.calls.length,2)
  for(const settings of [{signature:1},{changed:true}]){
    const bad=fixture(t,'codex','',settings)
    await assert.rejects(bad.task(),{status:503})
    assert(!bad.calls.some(c=>c.binary==='/synthetic/bin/codex'))
  }
})

test('Malformed and partial CLI failures do not expose diagnostics or trigger retries',posix,async t=>{
  for(const [output,status] of [[stream(message),502],[stream(final),502],[stream(message,final,final),502],
    ['private diagnostics',502],[stream({type:'turn.failed',error:{message:'not logged in private'}}),401],
    [stream({type:'turn.failed',error:{message:'Quota exceeded private'}}),429]]){
    const f=fixture(t,'codex',print(output))
    await assert.rejects(f.task(),e=>safe(e) && e.status===status)
    assert.equal(f.calls.length,3)
  }
})

// This fixture speaks the Codex stdio protocol. It never launches a command.
function fakeCodex(prompt,mode){
  const assert=require('node:assert/strict')
  const send=packet=>process.stdout.write(JSON.stringify(packet)+'\n')
  const threadId='thread',turnId='turn',cwd=process.env.HOME
  const notify=(method,params)=>send({method,params:{threadId,turnId,...params}})
  const command="/bin/zsh -lc 'xcrun devicectl list devices --timeout 15'"
  const begin=(id,command)=>{
    const itemId='device'+id
    notify('item/started',{item:{id:itemId,type:'commandExecution',source:'agent',status:'inProgress',command,cwd}})
    const params={threadId,turnId,itemId,command,cwd,environmentId:'local',kind:'command',reason:'private fixture',
      proposedExecpolicyAmendment:['xcrun'],availableDecisions:['accept','acceptForSession','cancel']}
    if(mode==='changed') params.command='xcrun --version'
    if(mode==='extra') params.additionalPermissions={network:{enabled:true}}
    if(mode==='policy') params.networkApprovalContext={host:'example.test'}
    if(mode==='stdin') params.kind='writeStdin'
    if(mode==='wrong turn') params.turnId='another'
    if(mode==='wrong item') params.itemId='another'
    send({id,method:mode==='file'?'item/fileChange/requestApproval':'item/commandExecution/requestApproval',params})
  }
  const usage=()=>notify('thread/tokenUsage/updated',{tokenUsage:{total:{
    inputTokens:20,outputTokens:7,cachedInputTokens:5,cacheWriteInputTokens:2}}})
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {method,id,params,result}=JSON.parse(line)
    if(method==='initialize'){
      assert(params.capabilities.experimentalApi && params.capabilities.requiredHumanApproval)
      send({id,result:{}})
    }else if(method==='thread/start'){
      const options=mode==='approve'?{model:'model-1',sandbox:'read-only'}:{}
      assert.deepEqual(params,{ephemeral:true,cwd,...options})
      send({id,result:{thread:{id:threadId,ephemeral:mode!=='persistent',environments:[{environmentId:'local'}]},
        model:'model-1',reasoningEffort:'low',sandbox:{type:'readOnly'},cwd}})
    }else if(method==='turn/start'){
      assert.deepEqual(params,{threadId,input:[{type:'text',text:prompt,text_elements:[]}],...(mode==='approve'?{effort:'high'}:{})})
      send({id,result:{turn:{id:turnId,status:'inProgress'}}})
      usage()
      notify('item/completed',{item:{id:'fake',type:'functionCallOutput',
        output:{method:'item/commandExecution/requestApproval',params:{command}}}})
      begin(0,mode==='decline'?'xcrun --version && echo private':command)
      if(mode==='approve') begin(1,'adb devices -l')
      if(mode==='resolved') notify('serverRequest/resolved',{requestId:0})
      if(mode==='disconnect') setTimeout(()=>process.exit(1),10)
    }else if(result){
      assert.deepEqual(result,{decision:mode==='decline'?'decline':'accept'})
      notify('serverRequest/resolved',{requestId:id})
      notify('item/completed',{item:{id:'device'+id,type:'commandExecution',aggregatedOutput:'private tool output'}})
      if(mode==='approve' && id===0) return
      notify('item/completed',{item:{id:'end',type:'agentMessage',phase:'final_answer',text:'Verified'}})
      notify('item/completed',{item:{id:'other',type:'agentMessage',phase:'commentary',text:'private'}})
      usage()
      notify('turn/completed',{turn:{id:turnId,status:'completed'}})
    }
  })
}
const interactive=(t,mode)=>fixture(t,'codex','('+fakeCodex+')('+JSON.stringify(prompt)+','+JSON.stringify(mode)+')',{reviews:true})
const interactiveTest={...posix,timeout:12000}

test('Codex reviews each live command once and preserves model, effort, permissions and cumulative usage',interactiveTest,async t=>{
  const f=interactive(t,'approve'),requests=[]
  let pending=false
  const result=await f.task({model:'model-1',effort:'high',permissions:{default:'read-only'}},undefined,
    async(request,abort)=>{
      assert(!pending && !abort.aborted)
      pending=true
      requests.push(request)
      await new Promise(resolve=>setImmediate(resolve))
      pending=false
      return {decision:'approve'}
    })
  assert.deepEqual(f.invocation(),['app-server','--listen','stdio://'])
  assert.deepEqual(requests.map(r=>r.action),["/bin/zsh -lc 'xcrun devicectl list devices --timeout 15'",'adb devices -l'])
  assert(requests.every(r=>r.kind==='approval' && r.message.includes('once in ~')))
  assert.doesNotMatch(JSON.stringify([result,requests]),/private|fixture/)
  assert.deepEqual(result,{text:'Verified',usage:{input:20,cached:5,cacheWrite:2,output:7},
    execution:{model:'model-1',effort:'high',permission:'read-only',reported:{model:true,permission:true}}})
  assert.deepEqual(f.progress,[events[0],events[0],events[1],events[1]])
})

test('Codex declines unsupported commands privately and keeps existing CLI modes for other tasks',interactiveTest,async t=>{
  const unexpected=()=>assert.fail('No owner review expected')
  const f=interactive(t,'decline')
  assert.equal((await f.task(undefined,undefined,unexpected)).text,'Verified')
  for(const reviews of [false,true]){
    const legacy=fixture(t,'codex',print(stream(message,final)),{reviews})
    const choice=reviews?{model:'',effort:'',permissions:{default:'automatic'}}:undefined
    assert.equal((await legacy.task(choice,undefined,unexpected)).text,message.item.text)
    assert.equal(legacy.invocation()[0],'exec')
  }
})

test('Codex rejects changed or privileged proposals without fallback or execution',interactiveTest,async t=>{
  for(const mode of ['changed','extra','policy','stdin','file','wrong turn','wrong item','persistent']){
    const f=interactive(t,mode)
    let reviews=0
    await assert.rejects(f.task(undefined,undefined,async()=>{reviews++;return {decision:'approve'}}),
      error=>safe(error) && error.status===403)
    assert.equal(reviews,0)
    assert.equal(f.calls.length,3)
  }
})

test('Codex owner decline, Stop, withdrawn requests and disconnects end the exact review',interactiveTest,async t=>{
  for(const mode of ['declined','stop','resolved','disconnect']){
    const f=interactive(t,mode),controller=new AbortController()
    let active,release
    await assert.rejects(f.task(undefined,controller.signal,async(request,signal)=>{
      active=signal
      if(mode==='declined') throw Error('private refusal')
      if(mode==='stop') setImmediate(()=>controller.abort())
      return new Promise(resolve=>{release=resolve})
    }),error=>safe(error) && error.status===(mode==='stop'?408:mode==='disconnect'?502:403) &&
      error.usage?.input===20 && (mode!=='declined' || error.message.includes('without approval')))
    assert(active)
    if(mode!=='declined') assert(active.aborted)
    release?.({decision:'approve'})
    assert.equal(f.calls.length,3)
  }
})
