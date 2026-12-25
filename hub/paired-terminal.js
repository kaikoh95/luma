// Explicitly granted, paired-owner tmux. Screen capture and input are never
// available on this path. Reuse the desktop's authenticated outbound poll.
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'
import {inventoryOwner,localInventory,project} from './session-inventory.js'
import {pendingSelectors,pendingStates,tmuxSnapshot} from './observations.js'
import {manageLocalSession,sessionName} from './session-manage.js'
import {terminalOp,terminalRef,terminalState,terminalInput,terminalResult} from './terminal.js'

const uuid=v=>typeof v==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
const denied='Enable linked tmux access on this machine in Constellation.'
const changed='Refresh sessions on the selected machine and check access.'
function commandOK(data){
  if(!data || typeof data!=='object') return false
  const {op,ref,input,countOnly,action,name}=data
  const size=Object.keys(data).length
  if(op==='pending') return size===2 && pendingSelectors(data.select)
  if(op==='inventory') return size===2 && typeof countOnly==='boolean'
  if(op==='sessionManage'){
    if(action==='create') return name===undefined?size===2 || size===3 && Object.hasOwn(data,'name'):
      size===3 && (name==='' || sessionName(name))
    return action==='kill' && size===3 && terminalRef(ref)
  }
  return terminalOp(op) && terminalRef(ref) &&
    (op==='terminalInput'?size===3 && terminalInput(input):size===2)
}
export function directOwner(service,viewer,host){
  const {hub}=service
  return !!(host?.terminalDirect && service.session?.target!==host.device.id && inventoryOwner(hub,viewer) &&
    (viewer===baseId || hub.ownWeb?.(viewer)) &&
    !hub.sessions?.handoffs?.screenMode?.(viewer,host.device.id))
}
export async function directTerminal(relay,viewer,target,{client,...command},signal){
  const {service}=relay,{hub,now}=service
  service.expire()
  const host=relay.eligible(viewer,target),sender=hub.clipOwner(viewer),grant=host?.terminalGrant
  const valid=()=>!signal?.aborted && sender===hub.clipOwner(viewer) && directOwner(service,viewer,host) &&
    host===relay.eligible(viewer,target) && host.terminalGrant===grant && hub.device(target,viewer).online
  requireThat(valid(),403,denied)
  requireThat(commandOK(command) && (client===undefined || uuid(client)),400,'Choose a valid tmux operation.')
  requireThat(!host.direct,409,'Wait for the current tmux request to finish.')
  // One delivery only. A write is never retried on timeout or disconnect.
  const data=await new Promise((resolve,reject)=>{
    const abort=()=>finish()
    const timer=setTimeout(abort,8500)
    function finish(reply){
      if(host.direct?.finish!==finish) return
      host.direct=null
      clearTimeout(timer)
      signal?.removeEventListener('abort',abort)
      if(reply?.ok===true) resolve(reply)
      else reject(new Problem(409,changed))
    }
    host.direct={request:{key:randomUUID(),expires:now()+8000,grant,viewer,client,command},valid,finish}
    signal?.addEventListener('abort',abort,{once:true})
    host.wake?.()
  })
  requireThat(valid(),403,denied)
  if(command.op==='pending'){
    requireThat(Array.isArray(data.pending) && data.pending.length===command.select.length &&
      data.pending.every(row=>Object.hasOwn(pendingStates,row)),409,changed)
    return {pending:data.pending}
  }
  if(command.op==='inventory') return {ok:true,inventory:project(data.inventory,command.countOnly,true),
    ...terminalState(data.terminalRef,data.terminalRefs)}
  if(command.op==='sessionManage'){
    if(command.action==='kill') return {ok:true}
    requireThat(sessionName(data.name) && (!command.name || data.name===command.name),409,changed)
    return {ok:true,name:data.name}
  }
  return terminalResult(command.op,data)
}
export function checkDirect(host,data,device,now){
  const task=host?.direct
  const ok=!!(task?.delivered && !task.checked && host.device===device && host.instance===data.instance &&
    data.enabled===true && data.terminalDirect===true && task.request.grant===data.terminalGrant && task.request.key===data.directCheck &&
    task.request.expires>now() && task.valid())
  if(ok) task.checked=true
  return {ok}
}
export async function pollDirect(relay,host,data){
  const {service}=relay,{now}=service
  if(!host.terminalDirect || service.session?.target===host.device.id){
    host.direct?.finish()
    return
  }
  const {directReply:reply}=data
  if(reply && host.direct?.checked && host.direct.request.key===reply.key) host.direct.finish(reply.result)
  // Hold the receiver's connection briefly to deliver keystrokes as soon as
  // they arrive. A screen request, revocation or restart wakes it immediately.
  if(!host.direct && !host.wake && data.wait===true) await new Promise(resolve=>{
    const timer=setTimeout(done,1750)
    function done(){clearTimeout(timer);host.wake=null;resolve()}
    host.wake=done
  })
  const task=host.direct
  if(task && !task.delivered){
    if(!task.valid() || now()>=task.request.expires){task.finish();return}
    task.delivered=true
    // The authenticated poll just checked this grant. The frame is read
    // only and projected again on return. Avoid an extra cloud round trip.
    if(task.request.command.op==='terminalFrame') task.checked=true
    return task.request
  }
}

// A fresh reference is issued per owner and per browser view. Revoking a
// grant releases our terminal clients. The user's sessions keep running.
export class PairedTerminal {
  scopes=new Map()
  grant=randomUUID()
  constructor(link){this.link=link}
  get available(){
    const hub=this.link.service.hub
    return !!(this.link.link.info && hub.terminal && ['macos','linux'].includes(hub.hostPlatform))
  }
  // The owner's own coordinator, taken here as this Mac's own, has its terminals until control is stopped here.
  get enabled(){
    if(!this.available) return false
    const {data}=this.link.service.hub, {id}=this.link.link.info
    return data.terminalLink===id ||
      data.screenLink===id && !!this.link.isOwnerLink?.(id) && data.screenLinkStopped!==id
  }
  get localRefs(){return this.link.service.hub.terminal?.currentRefs(this.scopes.get(baseId))}
  clear(){
    this.grant=randomUUID()
    for(const scope of this.scopes.values()) scope.cancel.abort()
    this.scopes.clear()
  }
  async receive(task){
    const {link}=this,{service,instance}=link,{hub,now}=service
    const {key,expires,grant,viewer,client,command}=task
    const live=()=>!link.closed && instance===link.instance && grant===this.grant && this.enabled && service.session?.target!==baseId
    const valid=()=>live() && expires>now()
    if(!uuid(key) || !Number.isSafeInteger(expires) || expires>now()+8500 || !valid() ||
       !(viewer===baseId || uuid(viewer)) || !(client===undefined || uuid(client)) ||
       !commandOK(command)) return {ok:false}
    try{
      // Confirm each write and list exactly once immediately before acting.
      // Only an existing, live client can supply a read-only pane frame.
      const frame=command.op==='terminalFrame'
      if(!frame && (!(await link.send({directCheck:key}))?.ok || !valid())) return {ok:false}
      const id=client?viewer+'/'+client:viewer
      for(const [k,s] of this.scopes) if(s.until<=now()){s.cancel.abort();this.scopes.delete(k)}
      let scope=this.scopes.get(id)
      if(!scope){
        if(frame) return {ok:false}
        if(this.scopes.size>=12){
          const free=[...this.scopes].find(([,s])=>!hub.terminal.currentRef(s))
          if(!free) return {ok:false}
          free[1].cancel.abort()
          this.scopes.delete(free[0])
        }
        scope={cancel:new AbortController()}
        this.scopes.set(id,scope)
      }
      scope.until=now()+120000
      const signal=AbortSignal.any([scope.cancel.signal,AbortSignal.timeout(Math.max(1,expires-now()))])
      const {op}=command
      if(op==='pending'){
        const result=await (hub.readTmux||tmuxSnapshot)({select:command.select,inspect:true,authorized:valid,signal})
        return valid() && Array.isArray(result.pending)?{ok:true,pending:result.pending}:{ok:false}
      }
      if(op==='inventory'){
        const inventory=await localInventory(hub,command.countOnly,valid,signal,scope)
        trimInventory(inventory)
        return valid()?{ok:true,inventory,...hub.terminal.status(scope)}:{ok:false}
      }
      if(op==='sessionManage') return await manageLocalSession(hub,scope,command,valid,signal)
      const refs=hub.terminal.currentRefs(scope)
      if((refs.length && !(scope.liveUntil>now())) || (op!=='terminalAttach' && !refs.includes(command.ref))) return {ok:false}
      if(frame){
        if(scope.lastFrame===key) return {ok:false}
        scope.lastFrame=key
      }
      scope.liveUntil=now()+30000
      let opened=false
      const active=()=>!scope.cancel.signal.aborted && live() && scope.liveUntil>now() && (opened || expires>now())
      const result=await hub.terminal.handle(scope,command,active)
      if(!valid()){scope.cancel.abort();this.scopes.delete(id);return {ok:false}}
      opened=true
      return result
    }catch{return {ok:false}}
  }
}

// Leave room in the 16 KiB message for metadata, using actual UTF-8 bytes.
export function trimInventory(inventory){
  if(!inventory.sessions) return
  let remaining=14500
  const n=inventory.sessions.findIndex(row=>(remaining-=Buffer.byteLength(JSON.stringify(row))+1)<0)
  if(n>=0){inventory.sessions.length=n;inventory.partial=true}
}
