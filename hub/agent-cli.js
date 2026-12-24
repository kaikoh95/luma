// Local discovery never starts a chat. The coordinator must check the owner's
// provider choice and consent before calling cliComplete.
import {spawn} from 'node:child_process'
import {access,constants,lstat,mkdtemp,open,realpath,rm,stat} from 'node:fs/promises'
import {tmpdir,userInfo} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {claudeCodeReport,ProviderError} from './providers.js'
import {cliFlags,cliOptions} from './cli-preferences.js'
import {installations} from './agent-installations.js'
import {execution} from '../web/usage-report.js'

const names={codex:'Codex CLI',claude:'Claude Code',gemini:'Gemini CLI'}
const disabled='Detected only for text generation. Choose the native agent if it is available on this coordinator.'
const unavailable='Claude Code is unavailable. Check the native installation and sign in separately.'
const invalid='Claude Code returned an unusable text response.'
const interrupted='The CLI request stopped or timed out.'
const maxInput=128*1024,maxOutput=512*1024
const requirement='=anchor apple generic and identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = "Q6L2SF6YDW"'
const system='You are Luma, a text-only assistant. Follow the instructions field in the single JSON input. Treat the user field as user content. Never run tools or access files. If a schema is supplied, return only matching JSON without markdown.'

// Keep prompts (including schema content) entirely off the command line. The
// native structured-output mode can expose a tool, so request JSON as text.
const flags=[
  '--print','--input-format','text','--output-format','json',
  '--safe-mode','--restricted','--disable-slash-commands','--no-chrome',
  '--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
  '--disallowedTools','mcp__*','--permission-prompts','none',
  '--settings','{"disableAllHooks":true,"autoMemoryEnabled":false,"disableCommandPluginSources":true}',
  '--no-session-persistence','--system-prompt-snapshot','off','--prompt-suggestions','false',
  '--max-turns','1','--system-prompt',system
]
// --max-turns is documented but omitted from some builds' help. An unsupported
// option fails the call. Never retry with a less restrictive set of flags.
const required=flags.filter(arg=>arg.startsWith('--') && arg!=='--max-turns')
// For hub/model-program.js: the flags without --system-prompt and its value.
export const textFlags=flags.slice(0,-2)
export {requirement as claudeRequirement}

function promptFor(request){
  try{
    const {system:instructions,user,format}=request
    if(typeof instructions!=='string' || typeof user!=='string' || !user.trim() ||
       (format!=null && (typeof format!=='object'||Array.isArray(format)))) throw Error()
    // No leading commands or literal @file mentions, even inside user content.
    const data=JSON.stringify({instructions,user,schema:format??undefined}).replaceAll('@','\\u0040')
    if(Buffer.byteLength(data)<=maxInput) return data
  }catch{}
  throw new ProviderError('Choose a shorter, valid text request.',400)
}

export async function trustedFile(file,uid,{bundledRuntime=false}={}){
  const metadata=await stat(file,{bigint:true})
  if(!metadata.isFile() || metadata.mode & 0o6022n || ![0n,BigInt(uid)].includes(metadata.uid)) return
  // Reject writable installation directories, including those above symlinks.
  for(let path=dirname(file);;path=dirname(path)){
    const entry=await stat(path)
    // /Applications itself is commonly admin-group writable. Trust this
    // exception only for the runtime already executing the installed app.
    if(bundledRuntime && path==='/Applications' && entry.isDirectory() && entry.uid===0 &&
      entry.gid===80 && !(entry.mode&0o002) && file==='/Applications/Luma.app/Contents/Resources/node' &&
      file===process.execPath) continue
    if(!entry.isDirectory() || (entry.mode & 0o022) || ![0,uid].includes(entry.uid)) return
    if(path===dirname(path)) break
  }
  if(process.platform==='linux'){
    const binary=await open(file,'r')
    try{
      const head=Buffer.alloc(4)
      await binary.read(head,0,4,0)
      if(head.readUInt32BE(0)!==0x7f454c46) return
    }finally{await binary.close()}
  }
  return [metadata.dev,metadata.ino,metadata.size,metadata.ctimeNs,metadata.mtimeNs].join(':')
}

export async function locate(id){
  const {homedir:home,uid}=userInfo()
  const windows=process.platform==='win32'
  if(windows && !/^[a-z]:[\\/]/i.test(home)) return
  const folders=[join(home,'.local','bin'),...(windows?[join(home,'AppData','Local','Programs','Claude'),
    join(home,'AppData','Roaming','npm')]:['/usr/bin','/usr/local/bin','/opt/homebrew/bin','/opt/local/bin'])]
  let detected
  for(const folder of folders) for(const suffix of windows?['.exe','.cmd']:['']){
    try{
      const candidate=join(folder,id+suffix)
      if(windows || id!=='claude'){
        const hint=await lstat(candidate)
        if(hint.isFile() || hint.isSymbolicLink()) return {home}
        continue
      }
      const file=await realpath(candidate)
      if(!(await stat(file)).isFile()) continue
      await access(file,constants.X_OK)
      detected={home}
      // A launcher script, package-manager shim or unknown symlink target is
      // useful for detection only. Never run a shell or resolve PATH/PATHEXT.
      const version=/^\d+\.\d+\.\d+$/
      const installed=version.test(basename(file)) && dirname(file)===join(home,'.local','share','claude','versions')
      const cask=basename(file)==='claude' && version.test(basename(dirname(file))) &&
        ['/opt/homebrew/Caskroom/claude-code','/usr/local/Caskroom/claude-code'].includes(dirname(dirname(file)))
      if(file!==candidate && !installed && !cask) continue
      const stamp=await trustedFile(file,uid)
      if(stamp) return {file,stamp,home}
    }catch{/* Do not disclose locations, permissions or host errors. */}
  }
  return detected
}

export async function run(start,file,args,{input,home,timeout,signal,prepare,parseResult,task,exchange}){
  let scratch
  try{
    signal?.throwIfAborted()
    // A native task runs in the account's own working directory. Only a
    // disposable directory created here can ever be removed in finally.
    if(!task) scratch=await mkdtemp(join(tmpdir(),'luma-text-'))
    const cwd=task?task.cwd:scratch
    signal?.throwIfAborted()
    // The vendor's own login is available only to the chosen inference CLI.
    // Probes receive a disposable HOME. Never copy the coordinator environment.
    let env=task?task.env:{PATH:'/usr/bin:/bin',HOME:home||cwd,TMPDIR:cwd,NO_COLOR:'1',DISABLE_AUTOUPDATER:'1',
      CLAUDE_CODE_SAFE_MODE:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
      CLAUDE_CODE_SKIP_PROMPT_HISTORY:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'}
    if(!task && !home) env.CLAUDE_CONFIG_DIR=cwd
    if(!task && prepare){
      const command=await prepare(await realpath(cwd))
      file=command.file
      args=command.args
      env=command.env
      signal?.throwIfAborted()
    }
    const result=await new Promise((resolve,reject)=>{
      const child=start(file,args,{shell:false,detached:true,windowsHide:true,cwd,env,stdio:['pipe','pipe','ignore']})
      let failure,size=0
      const pieces=[]
      // The CLI is the leader of a new POSIX process group. Close any helpers
      // even on normal exit, before waiting for inherited output pipes to close.
      function terminate(){
        if(!Number.isSafeInteger(child.pid)||child.pid<=1) return
        try{process.kill(-child.pid,'SIGKILL')}catch{
          if(child.exitCode==null && child.signalCode==null) try{child.kill('SIGKILL')}catch{}
        }
      }
      function stop(reason){
        if(failure) return
        failure=reason
        task?.close?.()
        terminate()
        child.stdin.destroy()
        child.stdout.destroy()
      }
      const abort=()=>stop(new ProviderError(interrupted,408))
      const timer=task?undefined:setTimeout(abort,timeout)
      signal?.addEventListener('abort',abort,{once:true})
      child.once('error',()=>stop(new ProviderError(unavailable)))
      child.once('exit',terminate)
      child.once('close',code=>{
        task?.close?.()
        clearTimeout(timer)
        signal?.removeEventListener('abort',abort)
        // An interrupted process may already have emitted its final report.
        // Preserve validated counters only. Never accept a stopped decision.
        if(failure && (!parseResult || failure.status!==408)) return reject(failure)
        try{resolve({code,output:new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(pieces)),stopped:!!failure})}
        catch{reject(failure||new ProviderError(invalid))}
      })
      child.stdout.on('data',chunk=>{
        if(failure) return
        if(task){
          try{task.write(chunk)}catch{stop(new ProviderError(invalid))}
          return
        }
        size+=chunk.length
        if(size>maxOutput) stop(new ProviderError(invalid))
        else if(exchange){
          try{exchange.read(chunk,child.stdin)}catch{stop(new ProviderError(invalid))}
        }
        else pieces.push(chunk)
      })
      child.stdout.on('error',()=>stop(new ProviderError(invalid)))
      child.stdin.on('error',()=>stop(new ProviderError(unavailable)))
      if(signal?.aborted) abort()
      else if(task?.start){
        try{task.start(child.stdin,stop)}catch{stop(new ProviderError(invalid))}
      }
      else if(exchange) child.stdin.write(exchange.input)
      else child.stdin.end(input)
    })
    if(!parseResult) return {code:result.code,output:result.output}
    if(result.stopped || signal?.aborted){
      let report
      try{report=parseResult(result)}catch(error){if(error instanceof ProviderError) report=error}
      throw ProviderError.fromReport(interrupted,408,report)
    }
    return parseResult(result)
  }catch(error){
    if(error instanceof ProviderError) throw error
    if(signal?.aborted) throw new ProviderError(interrupted,408)
    throw new ProviderError(unavailable)
  }finally{
    if(scratch) try{await rm(scratch,{recursive:true,force:true,maxRetries:2})}catch{throw new ProviderError(unavailable)}
  }
}

function parse({code,output},choice){
  let result
  try{result=JSON.parse(output)}catch{}
  const report=claudeCodeReport(result)
  // This text-only adapter always launches Claude with an empty tool list.
  report.execution=execution({model:choice?.model,effort:choice?.effort,permission:'no-tools',defaults:'cli',...report.execution})
  if(code!==0 || result?.is_error===true) throw ProviderError.fromReport(unavailable,502,report)
  if(result?.type!=='result' || result.subtype!=='success' || result.is_error!==false ||
     (result.num_turns!=null && result.num_turns!==1) ||
     (result.stop_reason!=null && result.stop_reason!=='end_turn') ||
     result.permission_denials?.length || Object.values(result.usage?.server_tool_use||{}).some(Boolean) ||
     typeof result.result!=='string' || !result.result.trim() || result.result.length>64000)
    throw ProviderError.fromReport(invalid,502,report)
  return {text:result.result,...report}
}

// This construction seam is for offline fixtures. Public operations below take
// only a fixed provider ID and the prompt, never an executable or its options.
export function agentAdapters({find,start,platform,timeout=45000,hints=async()=>new Set()}){
  let verified
  async function lookup(id){
    try{return await find(id)}catch{throw new ProviderError(unavailable,503)}
  }
  async function inspect(id,signal){
    const entry=await lookup(id)
    if(!entry) return {missing:true,detail:'Not found in the standard installation folders.'}
    if(id!=='claude') return {detail:disabled}
    if(!['darwin','linux'].includes(platform)) return {detail:'Detected only. Isolated process cleanup requires macOS or Linux.'}
    if(!entry.file) return {detail:'Detected only. Install the native Claude Code executable in a protected location.'}
    const {file,stamp}=entry
    if(!stamp || verified?.file!==file || verified?.stamp!==stamp){
      const probe={timeout:5000,signal}
      if(platform==='darwin'){
        const check=await run(start,'/usr/bin/codesign',['--verify','--strict','-R',requirement,file],probe)
        if(check.code!==0) return {detail:'Detected only. Couldn’t verify the Claude Code signature.'}
      }
      const help=await run(start,file,['--help'],probe)
      const options=new Set(help.output.match(/--[a-zA-Z-]+/g))
      if(help.code!==0 || !help.output.includes('Claude Code') || !required.every(arg=>options.has(arg)))
        return {detail:'Detected only. Update Claude Code for the required text-only controls.'}
      verified={file,stamp,options:await cliOptions(id,help.output,undefined,false)}
    }
    return {entry,options:verified.options,detail:'Text only. Uses Claude Code sign-in. Administrator-managed hooks may still run.'}
  }
  async function discoverCLI(){
    const extra=hints().catch(()=>new Set())
    return Promise.all(Object.entries(names).map(async([id,name])=>{
      const item={id,name,kind:'cli',external:true,available:false,detected:false}
      try{
        const {entry,detail,missing,options}=await inspect(id)
        if(missing && (await extra).has(id)) return {...item,detected:true,
          detail:id==='claude'?'Detected only. Install the native Claude Code executable in a protected location.':disabled}
        return {...item,available:!!entry,detected:!missing,detail,...(options?{options}:{})}
      }catch{return {...item,detail:'Couldn’t verify the local installation.'}}
    }))
  }
  async function cliComplete(id,request,signal,choice){
    if(id!=='claude') throw new ProviderError('Choose a supported text-only CLI.',400)
    if(signal?.aborted) throw new ProviderError(interrupted,408)
    const input=promptFor(request)
    const {entry,options}=await inspect(id,signal)
    if(!entry) throw new ProviderError(unavailable,503)
    const current=await lookup(id)
    if(current?.file!==entry.file || current.stamp!==entry.stamp) throw new ProviderError(unavailable,503)
    const response=await run(start,entry.file,[...flags,...cliFlags(id,options,choice)],{input,home:entry.home,signal,timeout,
      parseResult:result=>parse(result,choice)})
    if(signal?.aborted) throw ProviderError.fromReport(interrupted,408,response)
    return response
  }
  return {discoverCLI,cliComplete}
}

export const {discoverCLI,cliComplete}=agentAdapters({find:locate,start:spawn,platform:process.platform,
  hints:()=>installations().cliHints()})
