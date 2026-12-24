// The authenticated Mac launcher alone reserves and renews this foreground
// task. Share the existing screen lock so a remote viewer cannot participate
// in the approval, the task itself or a manual takeover.
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {DesktopTask,previewWindow} from './desktop-task.js'

const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
const expired='The local app task ended. Start a new task from Luma on this Mac.'
const invalid='Use the local app task controls.'
const lease=5000

export function localTaskReady(service,revision){
  const {hub}=service
  if(hub.hostPlatform!=='macos' || !service.adapter?.automation || !service.adapter.checkAccess ||
     hub.terminal?.current || hub.sessions.closed || hub.sessions.handoffs.desktopReserved(baseId)) return false
  if(service.session?.button && !service.session.button.current()) return false
  const provider=hub.agentState?.(baseId,'desktop.task')
  return provider?.enabled && provider.canConfigure && provider.runRevision===revision
}

export async function localAppTask(service,input){
  const {op,id}=input||{}
  requireThat(uuid(id) && typeof op==='string',400,invalid)
  const exact=(...keys)=>requireThat(Object.keys(input).length===keys.length+2 &&
    keys.every(k=>Object.hasOwn(input,k)),400,invalid)
  service.expire()
  if(op==='reserve'){
    const {providerRevision,handoffId}=input
    if(handoffId===undefined) exact('providerRevision')
    else{
      exact('providerRevision','handoffId')
      requireThat(uuid(handoffId),400,invalid)
    }
    requireThat(!service.session && !service.busy && uuid(providerRevision) &&
      localTaskReady(service,providerRevision),409,'Check Luma intelligence and finish any screen sharing, private steps or attached terminals first.')
    // Reserve synchronously, before the launcher displays its consent sheet.
    // Only one preview and one start are possible on a reservation.
    const button=handoffId && service.hub.sessions.handoffs.claimLocalButton(handoffId)
    service.session={nativeTask:true,id,sender:baseId,target:baseId,providerRevision,button,
      active:false,cancel:new AbortController(),until:service.now()+60000}
    return {ok:true,id}
  }
  const s=service.session
  if(op==='stopGoal'){
    exact()
    const work=s?.nativeTask && s.id===id?s.task?.status():undefined
    if(s?.nativeTask && s.id===id) service.stop()
    return {ok:true,id,...(work?{work:{...work,stage:'stopped',detail:'App task stopped'}}:{})}
  }
  requireThat(s?.nativeTask && s.id===id,409,expired)
  const current=()=>{
    service.expire()
    requireThat(service.session===s && !s.cancel.signal.aborted,409,expired)
  }
  if(op==='preview'){
    exact()
    requireThat(!s.preview && !s.opening && !s.task,409,expired)
    s.opening=true
    try{
      const granted=await service.adapter.checkAccess(s.cancel.signal)
      current()
      requireThat(granted,409,'Check Mac permissions for Screen Recording and Accessibility.')
      const result=await service.adapter({op:'inspect'},['--assist'],s.cancel.signal)
      current()
      // Never return labels, control identities, screenshots or a window title.
      s.preview=previewWindow(result)
      s.previewAt=service.now()
      return {ok:true,id,...s.preview}
    }catch(error){
      if(service.session===s) service.stop()
      throw error
    }finally{s.opening=false}
  }
  if(op==='goal'){
    exact('providerRevision','application','scope','text','chatId')
    requireThat(!s.task && s.preview && service.now()-s.previewAt<lease && uuid(input.chatId) &&
      input.providerRevision===s.providerRevision && s.preview.scope===input.scope &&
      s.preview.application===input.application,409,expired)
    if(s.button) requireThat(s.button.id===input.chatId && s.button.action===input.text &&
      s.button.application===input.application && s.button.current(),409,expired)
    Object.assign(s,{active:true,agent:true,automation:true,until:service.now()+lease,chatId:input.chatId})
    s.task=new DesktopTask(service,s)
    try{
      s.task.handle({op,chatId:s.chatId,text:s.button?'Click “'+s.button.label+'”':input.text})
    }catch(error){
      if(service.session===s) service.stop()
      throw error
    }
  }else{
    exact()
    requireThat(s.active && s.task,409,expired)
    if(op==='heartbeat') s.until=service.now()+lease
    else{
      requireThat(op==='takeover' || op==='resumeGoal',400,invalid)
      s.task.handle({op,chatId:s.chatId})
    }
  }
  const work=s.task.status()
  if(!['running','waiting'].includes(work.stage)){
    service.stop()
    if(work.stage==='complete' && work.steps===1) s.button?.pressed()
  }
  return {ok:true,id,work}
}
