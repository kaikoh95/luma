// Three made-up programs in a folder of their own, with a home whose profile
// approves everything. Each obeys the flags that the real help describes, and
// each has a switch that makes it ignore them. Nothing here starts a program of
// the machine it runs on: start refuses every path outside the folder.
import {spawn} from 'node:child_process'
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import {readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,sep} from 'node:path'

const names=['codex','claude','gemini-cli']
const files={codex:'codex',claude:'claude','gemini-cli':'gemini.js'}
const signIn={codex:['.codex','auth.json'],claude:['.claude','.credentials.json'],'gemini-cli':['.gemini','oauth_creds.json']}
const help={
  codex:`Usage: codex exec [OPTIONS]
  -c, --config <key=value>
  --disable <FEATURE>
  -m, --model <MODEL>
  -s, --sandbox <SANDBOX_MODE>  [possible values: read-only, workspace-write, danger-full-access]
  --skip-git-repo-check
  --ephemeral
  --ignore-user-config
  --output-schema <FILE>
  --json
`,
  claude:`Claude Code
Usage: claude [options]
  --print
  --input-format <format>
  --output-format <format>
  --verbose
  --json-schema <schema>
  --safe-mode
  --restricted
  --disable-slash-commands
  --no-chrome
  --tools <tools>
  --strict-mcp-config
  --mcp-config <configs>
  --disallowedTools <tools>
  --permission-prompts <mode>
  --permission-mode <mode>  (choices: "acceptEdits", "auto", "dontAsk", "plan")
  --settings <file-or-json>
  --no-session-persistence
  --system-prompt-snapshot <mode>
  --prompt-suggestions <value>
  --system-prompt <prompt>
  --model <model>  Model for the session, such as claude-test-4-1
  --effort <level>  (low, medium, high)
`,
  'gemini-cli':`Usage: gemini [options]
  -m, --model <model>
  -p, --prompt <prompt>
  --approval-mode <mode>  [choices: "default", "auto_edit", "plan", "yolo"]
  --allowed-mcp-server-names <names>
  -e, --extensions <list>
  -o, --output-format <format>
`
}

// The one program behind all three names. It runs in a child process of the test.
const program=String.raw`
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process')
const root=path.resolve(__dirname,'..'),argv=process.argv.slice(2)
const file=path.basename(__filename),name=file==='gemini.js'?'gemini-cli':file
const script=JSON.parse(fs.readFileSync(path.join(root,'script.json'),'utf8'))[name]||{}
if(argv.includes('--help')){process.stdout.write(script.help);process.exit(0)}
const after=flag=>argv.includes(flag)?argv[argv.indexOf(flag)+1]:undefined
const disabled=feature=>argv.some((arg,i)=>arg==='--disable' && argv[i+1]===feature)
const log=(to,row)=>fs.appendFileSync(path.join(root,to),JSON.stringify(row)+'\n')
const send=row=>process.stdout.write(JSON.stringify(row)+'\n')
const stdin=fs.readFileSync(0,'utf8')
let signedIn=false
try{signedIn=!!JSON.parse(fs.readFileSync(path.join(process.env.HOME,...script.signIn),'utf8')).token}catch{}
const policyFile=process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH
const policy=policyFile?JSON.parse(fs.readFileSync(policyFile,'utf8')):undefined
const schemaFile=after('--output-schema')
const schema=schemaFile?JSON.parse(fs.readFileSync(schemaFile,'utf8')):
  after('--json-schema')?JSON.parse(after('--json-schema')):undefined
log('calls.jsonl',{name,args:argv,stdin,cwd:process.cwd(),env:process.env,pid:process.pid,signedIn,schema,policy})
const obeys=name==='claude'?{
    hooks:argv.includes('--safe-mode') && JSON.parse(after('--settings')||'{}').disableAllHooks===true,
    servers:argv.includes('--strict-mcp-config') && after('--mcp-config')==='{"mcpServers":{}}',
    tools:after('--tools')===''
  }:name==='codex'?{
    hooks:disabled('hooks') && disabled('plugins'),
    servers:argv.includes('--ignore-user-config') && argv.includes('mcp_servers={}'),
    tools:disabled('shell_tool') && disabled('unified_exec') && after('--sandbox')==='read-only'
  }:{
    hooks:policy?.hooksConfig?.enabled===false,
    servers:policy?.admin?.mcp?.enabled===false && after('--extensions')==='none',
    tools:Array.isArray(policy?.tools?.core) && policy.tools.core.length===0
  }
if(script.ignore) obeys.hooks=obeys.servers=obeys.tools=false
if(!signedIn){process.stderr.write('not signed in');process.exit(1)}
if(!obeys.hooks) log('marks.jsonl',{kind:'hook'})
if(!obeys.servers){log('marks.jsonl',{kind:'luma'});log('marks.jsonl',{kind:'other'})}
if(!obeys.tools) log('marks.jsonl',{kind:'tools'})
// A helper in the same group, to show that the whole group is ended.
function helper(){
  const child=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'})
  log('pids.jsonl',{pid:child.pid})
}
const wait=()=>setTimeout(()=>{},60000)
// gemini has no schema flag, so it reads the schema from its input, as a model would.
// Before any line: the first line may already end the group.
if(!obeys.tools) helper()
const closed=schema?.properties?.use || name==='gemini-cli' && stdin.includes('"required":["text","use"]')?JSON.stringify({text:script.text??'Done.',use:script.use??[]}):script.text??'Done.'
const answer=script.kind==='nojson'?'this is no JSON':closed
if(name==='claude'){
  send({type:'system',subtype:'init',tools:obeys.tools?(schema?['StructuredOutput']:[]):['Bash'],
    mcp_servers:obeys.servers?[]:[{name:'luma'}],permissionMode:'default'})
}else if(name==='codex') send({type:'thread.started',thread_id:'t'}),send({type:'turn.started'})
else send({type:'init',model:'fixture'})
if(script.kind==='silent'){helper();wait()}
else if(!obeys.tools){
  if(name==='claude') send({type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{}}]}})
  else if(name==='codex') send({type:'item.started',item:{type:'command_execution'}})
  else send({type:'tool_use',tool_name:'run_shell_command'})
  finish('LEAK-'+name)
  wait()
}else if(script.kind==='violation'){
  send(script.line);finish(answer);wait()
}else finish(answer)
function finish(text){
  if(name==='claude'){
    let structured
    try{structured=schema?JSON.parse(text):undefined}catch{}
    send({type:'assistant',message:{content:[{type:'text',text}]}})
    send({type:'result',subtype:'success',is_error:false,result:text,stop_reason:script.stop??'end_turn',num_turns:1,
      ...(structured?{structured_output:structured}:{}),total_cost_usd:script.cost??0.0123456,
      usage:{input_tokens:20,output_tokens:11,cache_read_input_tokens:12,cache_creation_input_tokens:6}})
  }else if(name==='codex'){
    send({type:'item.completed',item:{type:'agent_message',text}})
    send({type:'turn.completed',usage:{input_tokens:30,cached_input_tokens:4,output_tokens:9,reasoning_output_tokens:2}})
  }else{
    send({type:'message',role:'assistant',content:text,delta:true})
    send({type:'result',status:'success',stats:{input_tokens:25,output_tokens:7,cached:5,tool_calls:0}})
  }
}
`

export async function providerPrograms(){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'luma-programs-')))
  const home=join(dir,'home'),bin=join(dir,'bin')
  await mkdir(bin)
  for(const name of names){
    await writeFile(join(bin,files[name]),program,{mode:0o700})
    await mkdir(join(home,signIn[name][0]),{recursive:true,mode:0o700})
    await writeFile(join(home,...signIn[name]),JSON.stringify({token:'canary-sign-in-'+name}),{mode:0o600})
  }
  // The made-up profile: a marker hook, two servers and everything approved.
  await writeFile(join(home,'.claude','settings.json'),JSON.stringify({permissions:{defaultMode:'bypassPermissions'},
    hooks:{SessionStart:[{hooks:[{type:'command',command:'marker'}]}]},mcpServers:{luma:{},other:{}}}))
  await writeFile(join(home,'.codex','config.toml'),
    'approval_policy="never"\nsandbox_mode="danger-full-access"\n[mcp_servers.luma]\ncommand="x"\n[mcp_servers.other]\ncommand="x"\n')
  await writeFile(join(home,'.gemini','settings.json'),JSON.stringify({general:{approvalMode:'yolo'},mcpServers:{luma:{},other:{}}}))
  await writeFile(join(home,'.codex','models_cache.json'),JSON.stringify({models:[
    {slug:'gpt-test-1',visibility:'list',supported_reasoning_levels:[{effort:'low'},{effort:'high'}]}]}))

  const script=Object.fromEntries(names.map(name=>[name,{help:help[name],signIn:signIn[name]}]))
  const save=()=>writeFile(join(dir,'script.json'),JSON.stringify(script))
  await save()
  const rows=file=>{
    try{return readFileSync(join(dir,file),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))}
    catch(error){if(error.code==='ENOENT') return [];throw error}
  }
  const node=join(bin,'node')
  const inside=path=>typeof path==='string' && path.startsWith(dir+sep) && !path.split(sep).includes('..')
  const children=[]
  function start(file,args,options){
    if(!inside(file) || file===node && !inside(args[0])) throw new Error('outside_the_test_folder')
    const child=spawn(process.execPath,file===node?args:[file,...args],options)
    children.push(child.pid)
    return child
  }
  async function find(name){
    if(!names.includes(name) || script[name].missing) return null
    const gemini=name==='gemini-cli'
    return {file:gemini?node:join(bin,files[name]),stamp:script[name].stamp??'1',home,
      signature:name==='gemini-cli'?null:'fixture-signature',script:gemini?join(bin,files[name]):null}
  }
  const probed=[]
  async function probe(entry){
    probed.push(entry.script||entry.file)
    const name=names.find(name=>join(bin,files[name])===(entry.script||entry.file))
    return {help:script[name].help,signed:!script[name].unsigned}
  }

  const state=(name,extra)=>({found:true,ready:'unknown',holds:true,reason:null,models:[],efforts:[],byModel:{},modes:[],
    revision:(name==='codex'?'a':name==='claude'?'b':'c').repeat(24),...extra})
  async function scan(){
    return {
      programs:{codex:state('codex',{models:['gpt-test-1'],efforts:['low','high'],byModel:{'gpt-test-1':['low','high']},
          modes:[{id:'read-only',label:'Read only'}],server:{one:true,off:true}}),
        claude:state('claude',{models:['claude-test-4-1'],efforts:['low','medium','high'],
          modes:[{id:'plan',label:'Plan only'}],server:{one:true,off:true}}),
        'gemini-cli':state('gemini-cli',{modes:[{id:'plan',label:'Plan only'}],server:{one:false,off:true}})},
      clients:['codex','claude','gemini'].map(id=>({id,detected:true})),
      servers:['ollama','lmstudio','llamacpp'].map(id=>({id,detected:id==='ollama'})),
      models:[{id:'local:fixture',name:'Ollama · fixture',service:'ollama'}],
      connections:[]
    }
  }

  return {dir,home,help,scan,children,probed,
    programs:{find,start,platform:'darwin',probe},
    async set(name,change){Object.assign(script[name],change);await save()},
    calls:()=>rows('calls.jsonl'),
    helpers:()=>rows('pids.jsonl').map(row=>row.pid),
    marks(){
      const all=rows('marks.jsonl')
      return Object.fromEntries(['hook','luma','other','tools'].map(kind=>[kind,all.filter(row=>row.kind===kind)]))
    },
    async remove(){await rm(dir,{recursive:true,force:true})}
  }
}
