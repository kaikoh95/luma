// Contract X: the small program that an agent's app or a run's provider starts. It holds no key, writes nothing and
// starts nothing. Nothing it imports may reach hub/beam-host.js, which ends a process that has two arguments.
import {readFileSync,realpathSync,unlinkSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {connect as connectHub} from './connector-channel.js'
import * as shipped from './connector-tools.js'

const LABEL=/^[a-z0-9][a-z0-9-]{0,31}$/

const asked=argv=>{
  if(argv.length===1 && argv[0]==='--run') return {run:true}
  if(argv.length===2 && argv[0]==='--as' && LABEL.test(argv[1])) return {label:argv[1]}
  return null
}

// The descriptor first, so that the capability never touches the disk. The file goes once it was read.
function capabilityFrom({env,readDescriptor,readFile,unlink}){
  const attempt=read=>{ try{ return String(read()).trim()||null }catch{ return null } }
  const given=env.LUMA_RUN_FD?attempt(()=>readDescriptor(Number(env.LUMA_RUN_FD))):null
  if(given!==null || !env.LUMA_RUN_FILE) return given
  const kept=attempt(()=>readFile(env.LUMA_RUN_FILE))
  if(kept!==null) attempt(()=>unlink(env.LUMA_RUN_FILE))
  return kept
}

export async function run({argv,env,stdin,stdout,readFile,readDescriptor,unlink,connect,clock,tools}){
  const mode=asked(argv)
  if(!mode) return 2
  const identity=mode.run?{capability:capabilityFrom({env,readDescriptor,readFile,unlink})}:{label:mode.label}
  // A run with no capability has nobody to speak for, so it never reaches for the hub.
  const greeted=identity.capability===null?null:(async()=>{
    const hub=connectHub({stream:await connect(),clock})
    await hub.hello({...identity,served:null})
    return hub
  })().catch(()=>null)
  for await (const chunk of stdin);
  ;(await greeted)?.close()
  return 0
}

// The socket to the coordinator is step 5's. Until then the real file finds Luma closed.
const noSocket=async()=>{ throw new Error('luma_not_running') }
const realClock={sleep:(ms,signal)=>new Promise(resolve=>{
  const timer=setTimeout(resolve,ms)
  signal?.addEventListener('abort',()=>{ clearTimeout(timer); resolve() },{once:true})
})}

if(process.argv[1] && import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
  process.exitCode=await run({argv:process.argv.slice(2),env:process.env,stdin:process.stdin,stdout:process.stdout,
    readFile:path=>readFileSync(path,'utf8'),readDescriptor:fd=>readFileSync(fd,'utf8'),unlink:unlinkSync,
    connect:noSocket,clock:realClock,tools:shipped})
}
