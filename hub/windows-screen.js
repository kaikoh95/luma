import {screenPointer} from './screen-pointer.js'
import {spawn} from 'node:child_process'
import {lstatSync} from 'node:fs'
import {win32 as path} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Problem} from './core.js'
import {watchScreenHelper} from './screen-interruption.js'

// Never search PATH, the working directory or an invitation for a helper.
// Only the Windows distribution with its matching bundled runtime can host.
function installed({platform=process.platform,module=fileURLToPath(import.meta.url),
  runtime=process.execPath,stat=lstatSync}){
  if(platform!=='win32' || !/^[a-z]:[\\/]/i.test(module)) return
  const root=path.dirname(path.dirname(module)),exe=path.resolve(root,'..','Luma.exe')
  if(path.basename(root)!=='coordinator' || path.resolve(root,'hub','windows-screen.js')!==module ||
    path.join(root,'node.exe').toLowerCase()!==runtime.toLowerCase()) return
  try{
    for(const file of [root,path.dirname(module),runtime,exe]){
      const info=stat(file)
      if(info.isSymbolicLink() || !(file===exe || file===runtime ? info.isFile() : info.isDirectory())) return
    }
    return exe
  }catch{}
}

const unavailable=()=>new Problem(409,'Screen sharing stopped. On the PC, choose a supported window and keep it in front.')
const plain=(s,n)=>typeof s==='string' && s.trim() && s.length<=n && s.isWellFormed() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(s)
const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const keys=['return','escape','tab','backspace','left','right','up','down']
function operation(input,agent){
  const {op,x,y,dy,text,key,signature,scope}=input||{}
  if(op==='frame' || (agent && op==='inspect')) return {op}
  if(agent && op==='activate' && digest(scope) && digest(signature)) return {op,scope,signature}
  const pointer=screenPointer(input)
  if(pointer) return pointer
  if(op==='scroll'){
    if([x,y].every(v=>Number.isFinite(v)&&v>=0&&v<=1)){
      if(Number.isInteger(dy) && dy && Math.abs(dy)<=1200) return {op,x,y,dy}
    }
  }
  if(op==='type' && plain(text,500)) return {op,text}
  if(op==='key' && keys.includes(key)) return {op,key}
}
function reply(op,value){
  if(value?.ok!==true) throw unavailable()
  if(op==='frame'){
    const {image,width,height}=value
    if(![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=1280) ||
      typeof image!=='string'||image.length>530000||!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(image))
      throw unavailable()
    return {ok:true,image,width,height}
  }
  if(op==='inspect'){
    const {application,scope,controls}=value
    if(!plain(application,100)||!digest(scope)||!Array.isArray(controls)||controls.length>40) throw unavailable()
    const seen=new Set()
    return {ok:true,application,scope,controls:controls.map(({label,role,signature,checked})=>{
      if(!plain(label,96)||!['button','tab','checkbox','radio'].includes(role)||
        !digest(signature)||seen.has(signature)||(checked!==undefined && typeof checked!=='boolean')) throw unavailable()
      seen.add(signature)
      return {label,role,signature,...(checked===undefined?{}:{checked})}
    })}
  }
  return {ok:true}
}

// One attended process and one outstanding command. No retry of an input
// with an uncertain result. End the helper even when its UI thread is stuck.
export function windowsScreen(options={}){
  const exe=installed(options)
  if(!exe) return null
  const start=options.spawn??spawn
  let current
  const end=issue=>{
    const s=current
    current=null
    s?.signal.removeEventListener('abort',s.abort)
    if(!s) return
    clearTimeout(s.timeout)
    s.pending?.reject(issue||unavailable())
    s.pending=null
    s.child.stdin.destroy()
    s.child.kill()
  }
  const stop=(s,issue)=>{
    if(current!==s) return
    end(issue)
    adapter.onStop?.(issue?.screenReason)
  }
  const arm=(s,ms)=>{
    clearTimeout(s.timeout)
    s.timeout=setTimeout(()=>stop(s),Math.max(0,Math.min(ms,s.until-Date.now())))
  }
  function send(s,data){
    if(!s || s.pending || s.child.stdout.readableEnded || s.signal.aborted || s.until<=Date.now()) throw unavailable()
    return new Promise((resolve,reject)=>{
      s.pending={resolve,reject,op:data.op}
      arm(s,data.op==='begin'?45000:5000)
      try{s.child.stdin.write(JSON.stringify(data)+'\n')}catch{stop(s)}
    })
  }
  async function adapter(input,args,signal){
    const s=current
    if(!s?.active || !signal || signal.aborted || args?.length!==1 || args[0]!=='--assist') throw unavailable()
    const data=operation(input,s.automation)
    if(!data) throw unavailable()
    if(s.signal===signal) return send(s,data)
    // The Agent adds its own cancellation signal to the session signal.
    // An interrupted in-flight step requires fresh local consent.
    if(data.op!=='inspect' && data.op!=='activate') throw unavailable()
    const abort=()=>stop(s)
    signal.addEventListener('abort',abort,{once:true})
    try{return await send(s,data)}finally{signal.removeEventListener('abort',abort)}
  }
  adapter.namedButtons=false
  adapter.automation=true
  adapter.begin=async({name,account,agent,automation,until},signal)=>{
    const now=Date.now()
    if(current || !signal || signal.aborted || !plain(name,100) || !plain(account,100) ||
      !Number.isSafeInteger(until) || until<=now) throw unavailable()
    const source=options.env??process.env,env={}
    for(const k of ['SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP'])
      if(source[k]) env[k]=source[k]
    let child
    try{child=start(exe,['--assist'],{cwd:path.dirname(exe),shell:false,windowsHide:false,env,stdio:['pipe','pipe','ignore']})}
    catch{throw unavailable()}
    const s=current={child,signal,agent:agent===true,automation:agent===true && automation===true,until:Math.min(until,now+300000)}
    s.abort=()=>{if(current===s) end()}
    signal.addEventListener('abort',s.abort,{once:true})
    let buffer=''
    for(const emitter of [child,child.stdin,child.stdout]) emitter.on('error',()=>stop(s))
    watchScreenHelper(child,issue=>stop(s,issue))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{
      if(current!==s) return
      buffer+=chunk
      const pending=s.pending
      if(!pending || buffer.length>(pending.op==='frame'?651000:40000)) return stop(s)
      const pos=buffer.indexOf('\n')
      if(pos<0) return
      if(pos!==buffer.length-1) return stop(s)
      try{
        const result=reply(pending.op,JSON.parse(buffer))
        buffer=''
        // The invitation deadline bounds the picker. After local consent the
        // helper and controller both require ongoing contact, including while idle.
        if(s.until<=Date.now()) return stop(s)
        s.until=Date.now()+12000
        arm(s,12000)
        s.pending=null
        pending.resolve(result)
      }catch{stop(s)}
    })
    try{
      const result=await send(s,{op:'begin',name,account,agent:s.agent,automation:s.automation,until:s.until})
      if(current!==s || signal.aborted) throw unavailable()
      s.active=true
      return result
    }catch(error){
      if(current===s) end()
      throw error
    }
  }
  adapter.end=()=>end()
  return adapter
}
