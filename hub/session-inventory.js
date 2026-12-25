import {terminalRef} from './terminal.js'
import {requireThat} from './core.js'
import {baseId} from './coordinator.js'
import {tmuxSnapshot} from './observations.js'

// A fresh, owner-scoped view outside chat. Never store results in a job,
// transcript or dashboard poll. Each desktop runs only its own fixed reader.
const reading=new WeakSet()
const supported=device=>device?.accountId==='owner' && ['macos','linux'].includes(device.platform)
export function inventoryOwner(hub,self){
  const sender=hub.clipOwner(self)
  // A pairing whose control the owner stopped reaches no terminal.
  return !!sender && !sender.screenStopped && hub.identity(self).id==='owner' &&
    (self===baseId || (sender.platform==='web' && !!sender.cloudPin && Date.parse(sender.expiresAt)>Date.now() &&
      !hub.data?.cloud?.unverifiedChatLinks?.includes(self)))
}

// Project even authenticated replies. In particular, a counts request must
// never return supplied labels, other strings or unverified metadata.
export function project(inventory,countOnly,refs=false){
  const {checkedAt,total,attached,sessions,partial}=inventory||{}
  const valid=value=>requireThat(value,503,'Unable to verify this tmux list. Refresh to try again.')
  valid(typeof checkedAt==='string' && checkedAt.length===24 && Number.isFinite(Date.parse(checkedAt)) &&
    new Date(checkedAt).toISOString()===checkedAt && Number.isSafeInteger(total) && total>=0 && total<=65536 &&
    Number.isSafeInteger(attached) && attached>=0 && attached<=total)
  const summary={checkedAt,total,attached}
  if(countOnly) return summary
  valid(Array.isArray(sessions) && sessions.length<=Math.min(total,48) &&
    (partial===true || sessions.length===Math.min(total,48)))
  let connected=0
  const rows=sessions.map(row=>{
    valid(typeof row?.name==='string' && row.name.trim() && row.name.length<=110 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(row.name) &&
      Number.isSafeInteger(row.windows) && row.windows>0 && row.windows<=999999999 && typeof row.attached==='boolean')
    if(row.attached) connected++
    return {name:row.name,windows:row.windows,attached:row.attached,...(refs && terminalRef(row.ref)?{ref:row.ref}:{})}
  })
  valid(connected<=attached && rows.length-connected<=total-attached)
  return {...summary,sessions:rows,...(partial===true?{partial:true}:{})}
}

export async function localInventory(hub,countOnly,authorized,signal,scope){
  const access=()=>requireThat(!signal?.aborted && authorized(),403,'Session access changed. Reopen the selected machine.')
  access()
  const device=hub.device(baseId,baseId)
  requireThat(device.online && !device.shared && supported(device),400,'Choose a Mac or Linux desktop.')
  requireThat(!reading.has(hub),429,'Another session check is running. Refresh in a moment.')
  reading.add(hub)
  try{
    const issue=!countOnly && scope?hub.terminal?.references(scope):undefined
    const read=hub.readTmux||tmuxSnapshot
    const result=await Promise.resolve().then(()=>{
      access()
      return read({filter:'all',countOnly,authorized,deviceName:device.name,signal,...(issue?{issue}:{})})
    }).catch(()=>null)
    access()
    requireThat(result?.inventory,503,'Unable to check tmux. Verify that it is installed for the desktop user, then refresh.')
    return project(result.inventory,countOnly,!!issue)
  }finally{reading.delete(hub)}
}

export async function sessionInventory(hub,self,data,signal){
  const sender=hub.clipOwner(self)
  const authorized=()=>!signal?.aborted && sender===hub.clipOwner(self) && inventoryOwner(hub,self)
  requireThat(authorized(),403,'Open the coordinator or its owner workspace.')
  const {target,countOnly,sessionId}=data||{}
  if(target!==baseId && typeof target==='string' && typeof countOnly==='boolean' && Object.keys(data).length===2 &&
     hub.assistance?.status(self)?.targets?.some(d=>d.id===target && d.terminalDirect)){
    const result=await hub.assistance.relay.direct(self,target,{op:'inventory',countOnly},signal)
    requireThat(authorized() && result?.ok,403,'Check access to the selected machine.')
    return project(result.inventory,countOnly,true)
  }
  requireThat(typeof countOnly==='boolean' && (target===baseId?Object.keys(data).length===2:
    typeof target==='string' && typeof sessionId==='string' && Object.keys(data).length===3),
    400,'Select a desktop and choose whether to show names.')
  if(target===baseId){
    const service=hub.assistance
    service?.expire()
    const s=service?.session
    const scope=self===baseId && s?.target!==baseId?hub:
      s?.active && s.terminalV1 && !s.manual && s.sender===self && s.target===baseId?s:undefined
    const access=()=>authorized() && (!scope || (scope===hub?service?.session?.target!==baseId:
      service?.session===s && !s.cancel.signal.aborted))
    return localInventory(hub,countOnly,access,signal,scope)
  }

  // Bind to a single attended session. Never fall back to a local inventory.
  const service=hub.assistance,s=service?.session
  const valid=()=>{
    service?.expire()
    return authorized() && s?.remote && service.session===s && s.active && !s.manual && !s.trusted &&
      s.id===sessionId && s.sender===self && s.target===target && s.inventoryV1 && s.remote.inventoryV1 &&
      supported(s.remote.device) && hub.device(target,self).online
  }
  const access=()=>requireThat(valid(),403,'Ask the other desktop to approve a screen session first.')
  access()
  requireThat(!s.task?.running,409,'Take over the app task before checking sessions.')
  const result=await service.relay.forward(s,{op:'inventory',countOnly},signal||s.cancel.signal,valid)
  access()
  requireThat(result?.ok,503,'Unable to check tmux on that desktop. Verify it is installed, then refresh.')
  return project(result.inventory,countOnly,s.terminalV1===true)
}
