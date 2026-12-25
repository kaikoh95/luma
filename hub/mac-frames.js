import {spawn} from 'node:child_process'
import {homedir} from 'node:os'
import {screenIssue} from './screen-interruption.js'

const unavailable=Object.freeze({ok:false,screenReason:'capture'})
const dimension=n=>Number.isInteger(n) && n>0 && n<=1280

// A session's AbortSignal is its only identity here. One picture that fails does not end the share: a new worker takes
// the next one, and is held to the size of the last, so that it is never bound to another display.
export function macFrames(executable,{launch=spawn,timeoutMs=6000,idleMs=15000,onIdleExit,retries=[150,500,1500],
  wait=ms=>new Promise(done=>setTimeout(done,ms))}={}){
  const shapes=new WeakMap()
  let live
  async function read(signal,view){
    if(!signal || signal.aborted || (live && live.signal!==signal)) return unavailable
    if(!live){
      if(!shapes.has(signal)) shapes.set(signal,{looked:''})
      try {
        const child=launch(executable,['--frames'],{stdio:['pipe','pipe','ignore'],
          env:{HOME:homedir(),PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}})
        live=worker(child,signal,idle=>{
          live=undefined
          if(idle && !signal.aborted) onIdleExit?.(signal)
        },timeoutMs,idleMs,shapes.get(signal))
      } catch {return unavailable}
    }
    return live.read(view)
  }
  return async (signal,view)=>{
    const until=Date.now()+timeoutMs
    let frame=await read(signal,view)
    for(const pause of retries){
      if(frame.screenReason!=='capture' || !signal || signal.aborted || (live && live.signal!==signal) ||
        Date.now()+pause>=until) break
      await wait(pause)
      frame=await read(signal,view)
    }
    return frame
  }
}

function worker(child,signal,release,timeoutMs,idleMs,shape){
  let sequence=0,pending,closed=false,timer
  function stop(result=unavailable){
    if(closed) return
    closed=true
    clearTimeout(timer)
    signal.removeEventListener('abort',fail)
    release(!pending)
    pending?.resolve(result)
    pending=undefined
    child.stdin.destroy()
    child.stdout.destroy()
    if(child.exitCode==null) child.kill('SIGKILL')
  }
  const fail=()=>stop()
  signal.addEventListener('abort',fail,{once:true})
  child.on('error',fail)
  child.once('exit',fail)
  child.once('close',fail)
  child.stdin.on('error',fail)
  child.stdin.once('close',fail)
  child.stdout.on('error',fail)
  child.stdout.once('end',fail)
  child.stdout.once('close',fail)
  child.stdout.on('data',chunk=>{
    if(!pending || signal.aborted || pending.bytes+chunk.length>530001) return fail()
    const end=chunk.indexOf(10)
    if(end>=0 && end!==chunk.length-1) return fail()
    pending.bytes+=chunk.length
    pending.chunks.push(chunk)
    if(end<0) return
    let frame
    try {frame=JSON.parse(Buffer.concat(pending.chunks,pending.bytes).toString())}
    catch {return fail()}
    if(frame?.frameSequence!==sequence) return fail()
    // The window that was looked at has closed: the helper stays, and the hub asks again for the whole screen.
    if(frame.ok===false && frame.code==='window_gone'){
      pending.resolve({ok:false,code:'window_gone'})
      pending=undefined
      return
    }
    if(frame.ok===false && screenIssue(frame.screenReason))
      return stop({ok:false,screenReason:frame.screenReason})
    if(frame.ok!==true || !dimension(frame.width) || !dimension(frame.height) ||
       typeof frame.image!=='string' || frame.image.length>528023 ||
       !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(frame.image)) return fail()
    const width=shape.width??=frame.width
    const height=shape.height??=frame.height
    if(frame.width!==width || frame.height!==height) return stop({ok:false,screenReason:'display'})
    clearTimeout(timer)
    timer=setTimeout(fail,idleMs).unref()
    pending.resolve({ok:true,image:frame.image,width,height})
    pending=undefined
  })
  return {signal,read(view){
    // Another part of the screen has another size. A window can be resized at any time.
    // '+' leaves the Mac's pointer out; the number reads the same without it.
    const key=view?(view.pointer===false?'+':'')+(view.display??0)+' '+(view.window??0):''
    if(key!==shape.looked || view?.window) shape.width=shape.height=undefined
    shape.looked=key
    if(pending || closed || signal.aborted) {fail();return unavailable}
    return new Promise(resolve=>{
      pending={resolve,chunks:[],bytes:0}
      clearTimeout(timer)
      timer=setTimeout(fail,timeoutMs)
      try {
        if(!child.stdin.write('frame '+(++sequence)+(key?' '+key:'')+'\n')) fail()
      } catch {fail()}
    })
  }}
}
