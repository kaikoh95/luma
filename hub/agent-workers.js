// Isolated planners return JSON decisions to the coordinator. A separate
// native task runs through the chosen CLI's normal headless interface.
import {spawn} from 'node:child_process'
import {access,constants,realpath,stat,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {userInfo} from 'node:os'
import {rootCertificates} from 'node:tls'
import {cliFlags,cliOptions,discoveredModelOptions,nativePermissions} from './cli-preferences.js'
import {locate,run,trustedFile} from './agent-cli.js'
import {claudeCodeReport,desktopJPEG,ProviderError,reportedExecution,singleModel} from './providers.js'
import {execution} from '../web/usage-report.js'
import {codexLookup} from './codex-defaults.js'
import {codexTask} from './codex-task.js'

export const workerNames=Object.freeze({'worker:codex':'Codex agent','worker:claude':'Claude Code agent','worker:gemini':'Gemini agent'})
export function workerSupportsImages(id,options){
  return (id==='worker:codex' || id==='worker:claude') && options?.desktopImages===true
}
export function imageTransport(id,help){
  if(id==='codex') return /(?:^|\s)--image(?:\s|=|$)/.test(help)
  // The restricted Claude planner accepts a single streaming user message.
  // Gemini @file would require a file tool, and its ACP mode persists images.
  return id==='claude' && /(?:^|\s)--verbose(?:\s|$)/.test(help) &&
    ['--input-format','--output-format'].every(flag=>{
      const option=help.split(/\n(?=\s*(?:-\w,\s+)?--)/).find(s=>s.trimStart().startsWith(flag+' '))
      return /\bstream-json\b/.test(option)
    })
}
const names=Object.keys(workerNames)
const runner='/usr/bin/sandbox-exec'
const off='Native agent unavailable. Check its installation and sign-in on the Mac, then scan again.'
const invalid='The native agent could not return a verified decision. No new Luma action was dispatched.'
const setup='Native tasks use your existing CLI setup and its permissions on this Mac. Sign-in hasn’t been checked. Provider charges may apply.'
const geminiSetup='Sign in to a separate Gemini profile on the Mac. In Terminal, run mkdir -p -m 700 "$HOME/.luma-gemini" && cd "$HOME/.luma-gemini" && HOME="$PWD" gemini then sign in with Google, exit and scan again.'
const claudeSignature='=anchor apple generic and identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = "Q6L2SF6YDW"'
const codexSignature='=anchor apple generic and identifier "codex" and certificate leaf[subject.OU] = "2DC432GLL2"'
const instruction='Act as the planner for Luma. Use your private plan or task list if useful. All actions must be proposed through the single JSON tool decision described in instructions. Use no other tools. Never output local paths or credentials. Return JSON only, matching schema exactly.'

// Use the same profile for command probes and requests. Child processes,
// Apple events and ordinary user files are outside the native planner grant.
// Each vendor receives only its own narrow exceptions for signing in.
const profile=`(version 1)
(allow default)
(deny process-fork appleevent-send)
(deny file-read-data file-write*)
(allow file-read-data
  (literal "/") (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share")
  (subpath "/private/etc") (subpath "/Library/Preferences")
  (subpath "/Library/Apple") (subpath "/System/Cryptexes")
  (subpath "/private/var/db/timezone") (subpath "/private/var/db/mds")
  (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/zero")
  (literal (param "RUNNER")) (literal (param "BINARY")))
(allow file-read-data file-write* (subpath (param "WORK")) (literal "/dev/null"))
(deny file-write* (literal (param "POLICY")) (literal (param "SCHEMA")) (literal (param "ROOTS")))

`
const vendor={
  codex:`(deny file-read-data file-read-metadata file-test-existence (with errno ENOENT)
        (subpath (string-append (param "HOME") "/.codex")))
    (allow file-read-data file-read-metadata file-test-existence
        (subpath (param "PACKAGE"))
        (literal (string-append (param "HOME") "/.codex/auth.json")))
    (allow file-read-data file-read-metadata file-test-existence
        (literal (string-append (param "HOME") "/.codex"))
        (literal (string-append (param "HOME") "/.codex/installation_id")))
    (allow file-write-data file-write-create (literal (string-append (param "HOME") "/.codex/installation_id")))`,
  claude:`(allow file-read-data (literal (string-append (param "HOME") "/.claude.json"))
    (literal (string-append (param "HOME") "/.claude/.credentials.json")))`,
  gemini:`(deny file-read-data file-read-metadata file-test-existence (with errno ENOENT)
      (literal (string-append (param "HOME") "/.gemini/settings.json")))
    (allow file-read-data file-write* (subpath (string-append (param "HOME") "/.gemini/tmp"))
      (subpath (string-append (param "HOME") "/.gemini/history"))
      (literal (string-append (param "HOME") "/.gemini/projects.json"))
      (literal (string-append (param "HOME") "/.gemini/projects.json.tmp"))
      (literal (string-append (param "HOME") "/.gemini/installation_id")))
    (allow file-read-data (subpath (param "PACKAGE"))
    (literal (string-append (param "HOME") "/.gemini/oauth_creds.json"))
    (literal (string-append (param "HOME") "/.gemini/google_accounts.json")))`
}
export const codexOptions=['exec','--json','--ephemeral','--ignore-user-config','--skip-git-repo-check',
  ...['shell_tool','unified_exec','view_image','apps','hooks','plugins','computer_use','memories','multi_agent',
    'image_generation','browser_use_external'].flatMap(f=>['--disable',f]),'-c','web_search="disabled"']
const claudeOptions=['--safe-mode','--restricted',
  '--disable-slash-commands','--no-chrome','--tools','TodoWrite','--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
  '--permission-prompts','none','--settings','{"disableAllHooks":true,"autoMemoryEnabled":false}',
  '--no-session-persistence','--system-prompt',instruction]
export const geminiPolicy={tools:{core:['write_todos']},hooksConfig:{enabled:false},telemetry:{enabled:false},
  admin:{extensions:{enabled:false},mcp:{enabled:false}},skills:{enabled:false},
  security:{auth:{selectedType:'oauth-personal'},disableYoloMode:true},general:{enableAutoUpdate:false}}
const geminiOptions=['--output-format','json','--extensions','none',
  '--allowed-mcp-server-names','luma_no_external_servers','--prompt',instruction]
// For hub/model-program.js: the same without --prompt and its value.
export const geminiArguments=geminiOptions.slice(0,-2)

export async function installation(id){
  const {homedir:home,uid}=userInfo()
  if(process.platform!=='darwin') return
  await access(runner,constants.X_OK)
  if(id==='claude'){
    const entry=await locate(id)
    if(entry?.file) return {...entry,signature:claudeSignature}
    return
  }
  if(id==='codex'){
    const file=await realpath(join(home,'.local/bin/codex'))
    const root=join(home,'.codex/packages/standalone/releases/')
    const version=file.startsWith(root) && /^(\d+)\.(\d+)\.\d+-(?:aarch64|x86_64)-apple-darwin\/bin\/codex$/.exec(file.slice(root.length))
    if(!version) return
    // 0.178 is the oldest command approval contract tested with Luma.
    // Choose the transport before sending any task to the provider.
    const reviews=Number(version[1])>0 || Number(version[2])>=178
    const stamp=await trustedFile(file,uid)
    if(stamp) return {file,home,stamp,root:dirname(dirname(file)),signature:codexSignature,reviews}
    return
  }
  if(id==='gemini'){
    const file=await realpath(process.execPath)
    const runtime=await trustedFile(file,uid,{bundledRuntime:true})
    if(!runtime) return
    for(const root of ['/opt/homebrew','/usr/local']){
      try{
        const script=await realpath(root+'/bin/gemini')
        const base=root+'/Cellar/gemini-cli/'
        const parts=script.slice(base.length).split('/')
        if(!script.startsWith(base) || !/^\d+\.\d+\.\d+(?:_\d+)?$/.test(parts[0]) ||
           parts.slice(1).join('/')!=='libexec/lib/node_modules/@google/gemini-cli/dist/index.js') continue
        const stamp=await trustedFile(script,uid)
        if(stamp){
          // Gemini maintains a registry of workspace paths. Give it a
          // separate CLI profile so no other project's registry is touched.
          const profile=join(home,'.luma-gemini')
          const login=join(profile,'.gemini')
          let ready=false
          try{
            const meta=await stat(profile)
            ready=meta.isDirectory() && meta.uid===uid && !(meta.mode&0o077) &&
              await realpath(login)===login && (await stat(join(login,'settings.json'))).isFile()
          }catch{}
          return {file,home:profile,taskHome:home,script,root:base+parts[0],stamp:runtime+':'+stamp,ready}
        }
      }catch{}
    }
  }
}

// Capture what this invocation passed, including planner defaults. Native
// tasks inherit the user's CLI profile unless a mode was explicitly chosen.
function invocation(id,support,choice,task=false,defaults){
  const options=cliFlags(id,support,choice,defaults)
  const mode=task && !choice?.permissions?.default?[]:nativePermissions(id,support,choice,defaults?.permission)
  const permission=mode[0]==='--approve-for-me'?'automatic':mode[1]??(!task && id==='claude'?'restricted':undefined)
  const configured=execution({model:choice?.model,effort:choice?.effort,permission,defaults:'cli',
    cliDefault:{permission:!!defaults?.permission}})
  return {flags:task?[...options,...mode]:[...mode,...options],configured}
}

export async function nativeCommand(id,entry,work,format,choice,{lookup=false,defaults,image}={}){
  const {flags:selection,configured}=format?invocation(id,entry.options,choice,false,defaults):{}
  const {file,home,script,root}=entry
  const policy=join(work,'policy.json'),schema=join(work,'schema.json')
  const probe=!format && !lookup
  const env={HOME:probe?work:home,TMPDIR:work,PATH:'/usr/bin:/bin',NO_COLOR:'1',CI:'1',DISABLE_AUTOUPDATER:'1'}
  const params={HOME:env.HOME,WORK:work,RUNNER:runner,BINARY:file,PACKAGE:root||work,POLICY:policy,SCHEMA:schema,ROOTS:join(work,'roots.pem')}
  let flags
  if(id==='codex'){
    const attachment=[]
    if(format){
      await writeFile(schema,JSON.stringify(format),{flag:'wx',mode:0o400})
      // The worker has no access to personal keychain files. Keep HTTPS
      // verification on, using the same public root certificates as Node.
      await writeFile(params.ROOTS,rootCertificates.join('\n')+'\n',{flag:'wx',mode:0o400})
      env.CODEX_CA_CERTIFICATE=params.ROOTS
      env.SSL_CERT_FILE=params.ROOTS
      if(image){
        // run() owns this private working directory and removes it even
        // on abort. Only a fixed relative filename reaches the CLI.
        const name='desktop.jpg'
        await writeFile(join(work,name),image,{flag:'wx',mode:0o400})
        attachment.push('--image',name)
      }
    }
    env.CODEX_HOME=join(env.HOME,'.codex')
    const local=['-c','sqlite_home='+JSON.stringify(work),'-c','log_dir='+JSON.stringify(work)]
    flags=probe?['exec','--help']:lookup?
      ['app-server','--listen','stdio://',...local,'-c','analytics.enabled=false','--disable','hooks','--disable','plugins']:
      [...codexOptions,...selection,...local,...attachment,'--output-schema',schema,'-']
  }else if(id==='claude'){
    Object.assign(env,{CLAUDE_CODE_TMPDIR:work,CLAUDE_CODE_SAFE_MODE:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
      CLAUDE_CODE_SKIP_PROMPT_HISTORY:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'})
    const io=image?['--input-format','stream-json','--output-format','stream-json','--verbose']:
      ['--input-format','text','--output-format','json']
    flags=probe?['--help']:['--print',...io,...claudeOptions,...selection]
  }else if(id==='gemini'){
    await writeFile(policy,JSON.stringify(geminiPolicy),{flag:'wx',mode:0o400})
    Object.assign(env,{GEMINI_CLI_NO_RELAUNCH:'true',GEMINI_CLI_SYSTEM_SETTINGS_PATH:policy,
      GEMINI_CLI_SYSTEM_DEFAULTS_PATH:policy})
    flags=[script,...(probe?['--help']:[...selection,...geminiOptions])]
  }else throw new ProviderError(off,503)
  // getcwd on Darwin traverses the parents of the launch directory.
  let parents=''
  for(let path=dirname(work),i=0;path!=='/';path=dirname(path),i++){
    params['P'+i]=path
    parents+='(literal (param "P'+i+'"))'
  }
  let access=probe?'(allow file-read-data (subpath (param "PACKAGE")))':vendor[id]
  if(lookup){
    // Only the offline reader sees the profile during planning. Keep its
    // instructions, connectors and approval rules out of the planner process.
    access+=`(deny network*)(deny file-write* (subpath (param "HOME")))
      (allow file-read-data file-read-metadata file-test-existence
        (literal (string-append (param "HOME") "/.codex/models_cache.json"))
        (literal (string-append (param "HOME") "/.codex/config.toml")))`
  }
  return {file:runner,configured,args:[...Object.entries(params).flatMap(([key,value])=>['-D',key+'='+value]),
    '-p',profile+access+'(allow file-read-data '+parents+')',file,...flags],env}
}

const count=x=>Number.isSafeInteger(x) && x>=0 && x<1e9
function usage(input,output,cached=0,cacheWrite=0){
  if([input,output,cached,cacheWrite].every(count) && cached+cacheWrite<=input)
    return {input,output,...(cached?{cached}:{}),...(cacheWrite?{cacheWrite}:{})}
}
// Limit the read to top-level provider events. Never inspect command output,
// reasoning, tools, or user text for run metadata.
function metadata(id,event,prior){
  let current
  if(id==='codex' && ['thread.started','turn.started','turn.completed','turn.failed'].includes(event.type)){
    const mode=event.sandbox_mode??event.sandbox_policy?.type??event.sandbox
    current=reportedExecution(event.model,event.reasoning_effort??event.model_reasoning_effort??event.reasoning?.effort,
      ['read-only','workspace-write','danger-full-access'].includes(mode)?mode:undefined)
  }
  if(id==='claude'){
    if(event.type==='system' && event.subtype==='init')
      current=reportedExecution(event.model,event.effort,event.permissionMode)
    else if(event.type==='assistant' && !event.parent_tool_use_id)
      current=reportedExecution(event.message?.model)
    else if(event.type==='result') current=claudeCodeReport(event).execution
  }
  if(id==='gemini' && (!event.type || ['init','result'].includes(event.type))){
    const mode=event.approval_mode??event.approvalMode
    current=reportedExecution(event.model??singleModel(event.stats?.models),event.reasoning_effort,
      ['default','auto_edit','plan','yolo'].includes(mode)?mode:undefined)
  }
  if(!current) return prior
  return execution({...prior,...current,reported:{...prior?.reported,...current.reported}})
}
export function workerResult(id,{code,output},configured,streaming=false){
  let text,tokens,reportedCost,providerFailure,snapshot=configured,success=false
  try{
    if(id==='codex'){
      let unexpected=false
      for(const line of output.split('\n').filter(l=>l.trim())){
        const event=JSON.parse(line)
        snapshot=metadata(id,event,snapshot)
        if(event.type==='turn.completed' || event.type==='turn.failed'){
          if(success) unexpected=true
          const u=event.usage
          tokens??=usage(u?.input_tokens,u?.output_tokens,u?.cached_input_tokens)
          if(event.type==='turn.failed'){
            providerFailure=event.error?.message??event.message
            unexpected=true
          }else success=true
        }else if(event.type==='item.completed' && event.item?.type==='agent_message'){
          text=event.item.text
        }else if(event.type==='error'){
          const detail=event.error?.message??event.message
          if(typeof detail==='string' && /^Reconnecting\.\.\./.test(detail)) continue
          providerFailure=detail
          unexpected=true
        }else if(event.item && !['agent_message','reasoning','todo_list','plan'].includes(event.item.type)) unexpected=true
      }
      success=success && !unexpected
    }else if(id==='claude'){
      const events=streaming?output.split('\n').filter(l=>l.trim()).map(l=>JSON.parse(l)):[]
      const result=streaming?events.pop():JSON.parse(output),report=claudeCodeReport(result)
      const unexpected=events.some(event=>!['system','assistant','user','rate_limit_event'].includes(event.type) ||
        event.parent_tool_use_id || event.message?.content?.some(part=>part.type?.endsWith('tool_use') &&
          (part.type!=='tool_use' || part.name!=='TodoWrite')))
      if(report.execution) snapshot=execution({...snapshot,...report.execution})
      if(result.is_error) providerFailure=result.result
      tokens=report.usage
      reportedCost=report.reportedCost
      success=!unexpected && result.type==='result' && result.subtype==='success' && result.is_error===false &&
        !result.permission_denials?.length && !Object.values(result.usage?.server_tool_use||{}).some(Boolean)
      text=result.result
    }else if(id==='gemini'){
      const result=JSON.parse(output),stats=result.stats
      snapshot=metadata(id,result,snapshot)
      if(result.error) providerFailure=result.error.message
      const models=Object.values(stats?.models||{}).map(m=>m.tokens)
      const sum=key=>models.reduce((total,t)=>total+(t?.[key]??0),0)
      if(models.length && models.every(t=>count(t?.prompt) && count(t?.candidates) &&
         count(t.thoughts??0) && count(t.cached??0) && (t.cached??0)<=t.prompt))
        tokens=usage(sum('prompt'),sum('candidates')+sum('thoughts'),sum('cached'))
      success=!result.error && Object.keys(stats?.tools?.byName||{}).every(name=>name==='write_todos')
      text=result.response
    }
  }catch{success=false}
  const report={usage:tokens,reportedCost,execution:snapshot}
  checkFailure(id,providerFailure,report)
  if(code!==0) throw ProviderError.fromReport(off,502,report)
  if(!success || typeof text!=='string' || !text.trim() || text.length>64000) throw ProviderError.fromReport(invalid,502,report)
  return {text,...(tokens?{usage:tokens}:{}),...(reportedCost!==undefined?{reportedCost}:{}),...(snapshot?{execution:snapshot}:{})}
}

// Only display a known remedy. CLI diagnostics may contain prompt text,
// sensitive directories, account details or links that cannot be trusted.
function checkFailure(id,providerFailure,report){
  if(typeof providerFailure==='string'){
    const name=workerNames['worker:'+id]
    if(/not (?:logged|signed) in|login required|authentication required|unauthenticated|please (?:log|sign) in/i.test(providerFailure))
      throw ProviderError.fromReport(name+' needs sign-in. Open its CLI on the Mac, sign in and try again.',401,report)
    if(/rate limit|usage limit|quota exceeded|resource_exhausted|too many requests/i.test(providerFailure))
      throw ProviderError.fromReport(name+' reached its provider limit. Try later or select a different provider.',429,report)
  }
}

const taskFailure='Could not verify the native agent’s result. Check what ran before trying again.'
const taskDenied='The native agent needs permission. Review its settings on this Mac.'

function taskCommand(id,entry,choice){
  const {flags:options,configured}=invocation(id,entry.options,choice,true)
  const args=id==='codex'?['exec','--json','--ephemeral','--skip-git-repo-check',...options,'-']:
    id==='claude'?['--print','--input-format','text','--output-format','stream-json','--verbose','--no-session-persistence',...options]:
    [entry.script,'--output-format','stream-json',...options]
  const cwd=entry.taskHome||entry.home
  // Use the user's CLI profiles, including installed connectors. Keep
  // Luma's own runtime credentials and any parent agent state private.
  const env={HOME:cwd,PATH:[dirname(entry.file),join(cwd,'.local/bin'),'/opt/homebrew/bin','/usr/local/bin',
    '/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),LANG:'en_US.UTF-8',NO_COLOR:'1'}
  for(const key of ['USER','LOGNAME','TMPDIR','SHELL','LANG','LC_ALL','TZ'])
    if(process.env[key]) env[key]=process.env[key]
  return {args,cwd,env,configured}
}

// Each task owns one JSONL decoder. Discard intermediate tool payloads
// immediately, retaining only the final answer and provider accounting.
// Bound a single record, not the number of tools or duration of a run.
function taskStream(id,onProgress,configured){
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let tail='',text='',tokens,cost,diagnostic,snapshot=configured,failed=false,finished=false,denied=false
  function handle(event){
    if(typeof event?.type!=='string' || finished) throw Error()
    snapshot=metadata(id,event,snapshot)
    if(event.type==='error' && event.severity!=='warning' && !/^Reconnecting\.\.\./.test(event.message)){
      diagnostic=event.error?.message??event.message
      failed=true
    }
    if(id==='codex'){
      if(event.type==='turn.completed' || event.type==='turn.failed' || event.type==='turn.usage'){
        const u=event.usage
        tokens=usage(u?.input_tokens,u?.output_tokens,u?.cached_input_tokens,u?.cache_write_input_tokens)??tokens
        finished=event.type!=='turn.usage'
        if(event.type==='turn.failed'){failed=true;diagnostic=event.error?.message??event.message}
      }else if(event.type==='item.completed' && event.item?.type==='agent_message'){
        text=event.item.text
      }else if(['command_execution','file_change','mcp_tool_call','web_search','collab_tool_call'].includes(event.item?.type)){
        if(event.type==='item.started') onProgress?.('Using a native tool')
        if(event.type==='item.completed') onProgress?.('Reviewing tool results')
      }
    }else if(id==='claude'){
      if(event.type==='result'){
        const report=claudeCodeReport(event)
        tokens=report.usage
        cost=report.reportedCost
        finished=true
        text=event.result
        denied=!!event.permission_denials?.length
        if(event.subtype!=='success' || event.is_error!==false){failed=true;diagnostic=text}
      }else if(event.type==='assistant' && event.message?.content?.some(part=>part.type==='tool_use'))
        onProgress?.('Using a native tool')
      else if(event.type==='user' && event.message?.content?.some(part=>part.type==='tool_result'))
        onProgress?.('Reviewing tool results')
    }else{
      if(event.type==='result'){
        const s=event.stats
        tokens=usage(s?.input_tokens,s?.output_tokens,s?.cached)
        finished=true
        if(event.status!=='success'){failed=true;diagnostic=event.error?.message}
      }else if(event.type==='message' && event.role==='assistant' && typeof event.content==='string'){
        text=event.delta?text+event.content:event.content
      }else if(event.type==='tool_use'){
        text=''
        onProgress?.('Using a native tool')
      }else if(event.type==='tool_result') onProgress?.('Reviewing tool results')
    }
    if(typeof text!=='string' || text.length>64000) throw Error()
  }
  function write(chunk){
    const lines=(tail+decoder.decode(chunk,{stream:!!chunk})).split('\n')
    tail=chunk?lines.pop():''
    if(tail.length>8*1024*1024) throw Error()
    for(const line of lines) if(line.trim()) handle(JSON.parse(line))
  }
  function result({code}){
    try{write()}catch{failed=true}
    const report={usage:tokens,reportedCost:cost,execution:snapshot}
    checkFailure(id,diagnostic,report)
    if(denied) throw ProviderError.fromReport(taskDenied,403,report)
    if(code!==0 || !finished || failed || !text.trim()) throw ProviderError.fromReport(taskFailure,502,report)
    return {text,...(tokens?{usage:tokens}:{}),...(cost!==undefined?{reportedCost:cost}:{}),...(snapshot?{execution:snapshot}:{})}
  }
  return {write,result,handle,report:()=>({usage:tokens,execution:snapshot})}
}

const checks={codex:['--json','--output-schema','--ignore-user-config','--sandbox','--ephemeral'],
  claude:['--safe-mode','--restricted','--strict-mcp-config','--tools','--output-format','--permission-prompts'],
  gemini:['--approval-mode','--allowed-mcp-server-names','--extensions','--output-format']}
export function nativeWorkers({find=installation,start=spawn}={}){
  const verified=new Map()
  function readDefaults(id,entry,signal){
    if(id!=='codex' || !entry.root || !entry.signature || !entry.options?.customModel) return
    const exchange=codexLookup()
    return run(start,runner,[],{signal,timeout:4000,exchange,
      prepare:work=>nativeCommand(id,entry,work,undefined,undefined,{lookup:true})})
      .then(result=>result.code===0?exchange:undefined,()=>undefined)
  }
  async function withDefaults(id,entry,choice,signal,task,launch){
    if(choice?.model && choice?.effort && choice?.permissions?.default) return launch()
    const lookup=readDefaults(id,entry,signal)
    if(!lookup) return launch()
    // Native tasks already load the profile, so their lookup can overlap the
    // turn. Isolated planners must resolve defaults before sending a prompt.
    const defaults=task?undefined:(await lookup)?.planner(choice,entry.options)
    signal?.throwIfAborted()
    // Preserve the original result or provider error even if the reader
    // fails. Never hold up an interrupt or a fully reported response.
    async function enrich(result){
      if(result.execution?.defaults && !signal?.aborted){
        const reader=await lookup
        if(reader) result.execution=reader.resolve(result.execution,defaults)
      }
      return result
    }
    return launch(defaults).then(enrich,async error=>{
      if(error instanceof ProviderError) await enrich(error)
      throw error
    })
  }
  async function check(id,signal,refresh=false){
    const entry=await find(id)
    if(!entry?.stamp) throw new ProviderError(off,503)
    const matches=prior=>prior?.file===entry.file && prior.stamp===entry.stamp && prior.script===entry.script && prior.home===entry.home
    if(!matches(verified.get(id))){
      if(entry.signature){
        const signed=await run(start,'/usr/bin/codesign',['--verify','--strict','-R',entry.signature,entry.file],{timeout:6000,signal})
        if(signed.code!==0) throw new ProviderError(off,503)
      }
      const probe=await run(start,runner,[],{signal,timeout:11000,prepare:work=>nativeCommand(id,entry,work)})
      if(probe.code!==0 || !checks[id].every(key=>probe.output.includes(key))) throw new ProviderError(off,503)
      verified.set(id,{...entry,help:probe.output})
    }
    const probe=verified.get(id)
    if(refresh || !Object.hasOwn(probe,'options')){
      const options=await cliOptions(id,probe.help,entry.home)
      probe.options=imageTransport(id,probe.help)?
        {...(options||{models:[],efforts:[],byModel:{},customModel:false}),desktopImages:true}:options
    }
    if(!matches(probe) || !matches(await find(id))) throw new ProviderError(off,503)
    return {...entry,options:probe.options}
  }
  async function discoverWorkers(){
    return (await Promise.all(names.map(async key=>{
      try{
        const id=key.slice(7),entry=await check(id,undefined,true)
        const {ready}=entry
        const lookup=await readDefaults(id,entry)
        const options=discoveredModelOptions(entry.options,lookup?.catalog())
        if(options!==entry.options) verified.get(id).options=options
        const cliDefaults=lookup?.display(options)
        return {id:key,name:workerNames[key],kind:'worker',detected:true,available:ready!==false,external:true,
          ...(options?{options:cliDefaults?{...options,cliDefaults}:options}:{}),detail:ready===false?geminiSetup:setup}
      }catch{return null}
    }))).filter(Boolean)
  }
  async function workerComplete(key,request,signal,choice){
    if(!names.includes(key)) throw new ProviderError(off,503)
    const id=key.slice(7)
    if(!request?.format || typeof request.format!=='object' || Array.isArray(request.format) ||
       typeof request.system!=='string' || typeof request.user!=='string' || !request.user.trim()) throw new ProviderError(invalid,400)
    let input,image
    if(request.desktopImage!==undefined){
      if(id!=='codex' && id!=='claude') throw new ProviderError(invalid,400)
      image=desktopJPEG(request.desktopImage)
      if(!image) throw new ProviderError(invalid,400)
    }
    try{input=JSON.stringify({instructions:instruction+' '+request.system,user:request.user,schema:request.format}).replaceAll('@','\\u0040')}
    catch{throw new ProviderError(invalid,400)}
    if(Buffer.byteLength(input)>128*1024) throw new ProviderError('Choose a shorter request.',400)
    try{
      signal?.throwIfAborted()
      const entry=await check(id,signal)
      if(entry.ready===false || (image && !workerSupportsImages(key,entry.options))) throw new ProviderError(off,503)
      // Claude's image block goes over stdin only, never to argv, a file,
      // or the normal native-task interface. Keep the text budget unchanged.
      const streaming=!!image && id==='claude'
      if(streaming) input=JSON.stringify({type:'user',message:{role:'user',content:[
        {type:'text',text:input},{type:'image',source:{type:'base64',media_type:'image/jpeg',data:image.toString('base64')}}
      ]}})+'\n'
      let configured
      const result=await withDefaults(id,entry,choice,signal,false,defaults=>run(start,runner,[],{input,signal,timeout:120000,prepare:async work=>{
        const command=await nativeCommand(id,entry,work,request.format,choice,{defaults,image})
        configured=command.configured
        return command
      },parseResult:output=>workerResult(id,output,configured,streaming)}))
      if(signal?.aborted) throw ProviderError.fromReport(off,408,result)
      return result
    }catch(error){
      const report=error instanceof ProviderError?error:{}
      if(signal?.aborted || report.status===408)
        throw ProviderError.fromReport('The native agent stopped or timed out.',408,report)
      if(error instanceof ProviderError && (error.message===invalid || [400,401,429].includes(error.status))) throw error
      throw ProviderError.fromReport(off,report.status===503?503:502,report)
    }
  }
  async function nativeTask(key,prompt,signal,choice,onProgress,onReview){
    if(!names.includes(key)) throw new ProviderError(off,503)
    if(typeof prompt!=='string' || !prompt.trim() || !prompt.isWellFormed() || prompt.includes('\0') ||
      Buffer.byteLength(prompt)>128*1024) throw new ProviderError('Choose a shorter, valid text request.',400)
    const id=key.slice(7)
    let launched=false
    try{
      signal?.throwIfAborted()
      const entry=await check(id,signal)
      const {args,cwd,env,configured}=taskCommand(id,entry,choice)
      const stream=taskStream(id,onProgress,configured)
      // Explicit automatic review uses Codex's own --approve-for-me mode.
      // Never switch protocols or replay a task once the child has started.
      const interactive=id==='codex' && entry.reviews && typeof onReview==='function' && configured.permission!=='automatic'
      const io=interactive?codexTask({prompt,cwd,configured,signal,onReview,stream}):{write:stream.write}
      launched=true
      return await withDefaults(id,entry,choice,signal,true,()=>run(start,entry.file,
        interactive?['app-server','--listen','stdio://']:args,
        {input:prompt,signal,task:{cwd,env,...io},parseResult:stream.result}))
    }catch(error){
      const report=error instanceof ProviderError?error:{}
      if(signal?.aborted || report.status===408)
        throw ProviderError.fromReport('The native task stopped.',408,report)
      if(error instanceof ProviderError && [400,401,403,429].includes(error.status)) throw error
      throw ProviderError.fromReport(launched?taskFailure:off,launched?502:503,report)
    }
  }
  return {discoverWorkers,workerComplete,nativeTask}
}

export const {discoverWorkers,workerComplete,nativeTask}=nativeWorkers()
