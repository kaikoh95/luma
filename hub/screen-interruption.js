import {Problem} from './core.js'

// Native helpers never return OS errors, process names, screen contents or
// arbitrary text as a reason for ending a session.
const reasons=new Map([
  ['locked','Unlock the sharing computer, then request sharing again.'],
  ['secure-input','Secure Input is active on the Mac. Finish or leave the secure entry before reconnecting.'],
  ['console','The shared login session is unavailable. Return to that session before reconnecting.'],
  ['display','Check that the sharing computer still has its display connected and available. Then request sharing again.'],
  ['asleep','Wake the display on the sharing computer and request sharing again.'],
  ['capture','The sharing computer stopped providing frames. Check its display and screen permissions, then request sharing again.']
])
export function screenIssue(reason){
  const message=reasons.get(reason)
  if(message) return Object.assign(new Problem(409,message),{screenReason:reason})
}

// Windows and Linux report via process exit, including when there is no
// command in flight. Never mistake a user-initiated stop for a lock.
function helperIssue(code){
  return screenIssue(code===81?'locked':code===82?'display':code===83?'capture':undefined)
}

// Pipe EOF sometimes precedes the process exit event. Accept no further
// commands, but allow the OS a short interval to deliver its exit status.
export function watchScreenHelper(child,finish){
  let done=false,timer
  const complete=code=>{
    if(done) return
    done=true
    clearTimeout(timer)
    finish(helperIssue(code))
  }
  child.once('exit',complete)
  child.stdout.once('end',()=>{
    if(done) return
    if(child.exitCode!=null) complete(child.exitCode)
    else timer=setTimeout(complete,120)
  })
}
