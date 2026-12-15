// Resolve only the person's literal action list. No model output is passed
// through this parser. A plan freezes exact targets, values and permissions
// before the first proposal and is deliberately not resumable after a crash.
import {checkTarget} from './destinations.js'
import {plan,routeCommand} from './planner.js'
import {separateSteps} from './requests.js'
import {requireThat} from './core.js'

export function deviceSequence(hub,self,text,selected){
  if(/[\r\n]/.test(text)) return
  const parts=separateSteps(text)
  if(parts.length<2) return
  const devices=hub.devices(self)
  const steps=[],seen=new Set()
  let first=selected
  for(const [index,line] of parts.entries()){
    const route=routeCommand(line,devices,first)
    if(route.error) return {error:route.error}
    if(!index) first=route.selected
    const device=hub.device(route.selected,self)
    const proposal=plan(route.message,device,devices)
    if(!proposal?.action){
      // Free-form reasoning and writing still belong to the regular Agent.
      // Do not start a known sequence with an unsupported later action.
      if(proposal?.reply && steps.length) return {error:proposal.reply}
      return
    }
    if(index<parts.length-1 && ['note','clipboard','reminder','shortcut','maps'].includes(proposal.action))
      return {error:'Put text or a shortcut in the final step, or send it separately.'}
    if(route.message.length>1300) return {error:'Keep each device command under 1,301 characters.'}
    const key=JSON.stringify([device.id,proposal.action,proposal.value])
    if(seen.has(key)) return {error:'The same action appears twice on '+device.name+'. Send it separately if you intend to repeat it.'}
    seen.add(key)
    steps.push({machine:device.id,command:route.message,name:device.name,account:device.accountId,
      action:proposal.action,value:proposal.value})
  }
  return {steps}
}

export function verifyDeviceStep(hub,self,step){
  const device=checkTarget(hub,self,step.machine,step.action)
  requireThat(device.online,409,step.name+' is offline. Reconnect before running these actions.')
  const proposal=plan(step.command,device,hub.devices(self))
  requireThat(device.accountId===step.account && device.name===step.name &&
    proposal?.action===step.action && proposal.value===step.value,409,
    'The receiving machine or proposed action changed. Check the destination and send a new request.')
}
