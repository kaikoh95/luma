// The baseline coordinator in a process of its own. The parent never loads the product: the child does, when it boots.
import {fork} from 'node:child_process'
import {readdirSync,rmSync,statSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const role='baseline-coordinator-child'
// How long close() waits for the child to close by itself, then for SIGTERM to end it.
const closeWait=3000,endWait=1000
const calls=['invite','marks','counts','usage','sizes','noteText','refuseNextSave']

const kinds={TypeError,RangeError}
const children=new WeakMap()
// For this piece's own files only. No other piece may use it.
// {pid, beam} of the child behind a forked coordinator, or behind the error of a failed boot.
export const childOf=target=>children.get(target)

function functionIn(value,path){
  if(typeof value==='function') return path
  if(value && typeof value==='object') for(const [key,item] of Object.entries(value)){
    const found=functionIn(item,path+'.'+key)
    if(found) return found
  }
}
function within(promise,ms){
  let timer
  return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(resolve,ms)})]).finally(()=>clearTimeout(timer))
}
export async function forkCoordinator(options={}){
  if(Object.hasOwn(options,'agentOptions')) throw new TypeError('agentOptions cannot cross to a child process.')
  if(options.model?.observe!==undefined) throw new TypeError('options.model.observe cannot cross to a child process.')
  const found=functionIn(options,'options')
  if(found) throw new TypeError(found+' is a function and cannot cross to a child process.')
  // close() removes dir with everything in it, also when the child never booted, so it must be empty now.
  const {dir}=options
  if(typeof dir!=='string' || !statSync(dir,{throwIfNoEntry:false})?.isDirectory() || readdirSync(dir).length)
    throw new TypeError('dir is an empty folder the caller made.')
  // Under a test runner the parent's own flags would start a runner in the child, so it gets none.
  const child=fork(fileURLToPath(import.meta.url),[role],{execArgv:[],stdio:['ignore','ignore','pipe','ipc']})
  const facts={pid:child.pid,beam:undefined},waiting=new Map()
  let ring='',exited=false,closed=false,next=0
  child.stderr.setEncoding('utf8')
  child.stderr.on('data',text=>{ring=(ring+text).slice(-2000)})
  const ended=()=>new Error('The coordinator process has ended.'+(ring?'\n'+ring:''))
  const gone=new Promise(resolve=>child.once('exit',()=>{
    exited=true
    for(const {reject} of waiting.values()) reject(ended())
    waiting.clear()
    resolve()
  }))
  child.on('message',message=>{
    if('beam' in message){facts.beam=message.beam;return}
    const call=waiting.get(message.id)
    if(!call) return
    waiting.delete(message.id)
    if(!('error' in message)) return call.resolve(message.value)
    // An error keeps its kind and its status numbers, as it has them in process.
    const error=new (kinds[message.kind]||Error)(message.error)
    for(const key of ['status','relayStatus']) if(typeof message[key]==='number') error[key]=message[key]
    call.reject(error)
  })
  const call=(name,...args)=>new Promise((resolve,reject)=>{
    if(exited || !child.connected) return reject(ended())
    // undefined would cross as null, so a call ends at its last argument that is given.
    while(args.length && args.at(-1)===undefined) args.pop()
    const id=next++
    waiting.set(id,{resolve,reject})
    child.send({id,name,args},error=>{
      if(error && waiting.delete(id)) reject(error)
    })
  })
  // Ask first. End this one child by its own process ID only when it does not close.
  async function end(){
    if(!exited){
      call('close').catch(()=>{})
      await within(gone,closeWait)
    }
    if(!exited){
      child.kill('SIGTERM')
      await within(gone,endWait)
    }
    if(!exited){
      child.kill('SIGKILL')
      await gone
    }
    for(const folder of [dir,facts.beam]) if(folder) rmSync(folder,{recursive:true,force:true})
  }
  let started
  try{started=await call('boot',options)}
  catch(error){
    await end()
    children.set(error,facts)
    throw error
  }
  const coordinator={url:started.url,token:started.token,
    ...Object.fromEntries(calls.map(name=>[name,(...args)=>call(name,...args)])),
    async close(){
      if(closed) return
      closed=true
      await end()
    }}
  children.set(coordinator,facts)
  return coordinator
}

// The child. The listener is added before anything is awaited, so the first message cannot be missed.
if(process.argv[2]===role && process.send){
  let coordinator,booting
  // A send on a channel that has gone would end the process before it has closed anything. A parent may be gone
  // while the channel still says it is connected, so every send has a callback, which takes the error.
  const answer=(message,then)=>process.connected?process.send(message,()=>then?.()):then?.()
  // A parent that leaves during the boot: the boot ends first, so that what it started is closed and removed.
  process.on('disconnect',async()=>{
    try{
      await booting?.catch(()=>{})
      await coordinator?.close()
    }finally{process.exit(0)}
  })
  process.on('message',async({id,name,args})=>{
    try{
      if(name==='boot'){
        booting=import('./coordinator.js').then(({boot})=>boot(args[0],{started:app=>answer({beam:app.hub.beams.socketDir??null})}))
        coordinator=await booting
        return answer({id,value:{url:coordinator.url,token:coordinator.token}})
      }
      if(name==='close'){
        await coordinator?.close()
        return answer({id,value:null},()=>process.exit(0))
      }
      if(!calls.includes(name)) throw new TypeError('Unknown call.')
      answer({id,value:await coordinator[name](...args)})
    }catch(error){
      const {name:kind,status,relayStatus}=error||{}
      answer({id,error:String(error?.message??error),kind,status,relayStatus},()=>{if(name==='boot') process.exit(1)})
    }
  })
}
