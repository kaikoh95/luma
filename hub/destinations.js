// Preferences belong to the sending installation. They are constraints, never
// grants. A broken pin remains visible until its sender replaces or clears it.
import {Problem,requireThat} from './core.js'
import {desktop,mobile,windowsActions,phoneAI,plan,windowsApps} from './planner.js'

const actions=new Set([...desktop,...windowsActions,...mobile])
const conflict=message=>{throw Object.assign(new Problem(409,message),{destination:true})}

export function setDestination(hub,sender,{action,target}){
  hub.identity(sender)
  requireThat(actions.has(action) && typeof target==='string',400,'Choose an action and a destination.')
  if(target!==''){
    const device=hub.device(target,sender)
    requireThat(device.platform!=='web',400,'Choose an installed device. Browsers can only send requests.')
    requireThat(device.capabilities.includes(action),403,'The destination does not allow this action.')
  }
  hub.data.destinations=hub.data.destinations.filter(d=>d.sender!==sender || d.action!==action)
  if(target){
    hub.data.destinations.push({sender,action,target})
    for(const job of hub.data.jobs) {
      if(job.from===sender && job.action===action && job.status==='pending' && job.target!==target)
        Object.assign(job,{status:'cancelled',result:'The saved destination changed. Review and send a new request.'})
    }
  }
  hub.save()
  return {ok:true}
}

export function destinations(hub,sender){
  return hub.data.destinations.filter(d=>d.sender===sender).map(({action,target})=>({action,target}))
}

function pinnedDevice(hub,sender,rule){
  const device=hub.devices(sender).find(d=>d.id===rule.target)
  if(!device) conflict('The saved destination is unpaired or no longer shared. Change or clear it before continuing.')
  if(device.platform==='web' || !device.capabilities.includes(rule.action))
    conflict('The saved destination no longer allows this action. Check sharing or clear the destination.')
  if(!device.online) conflict(device.name+' is offline. Open Luma there or change the saved destination.')
  return hub.device(rule.target,sender)
}

// Check saved requests against today's grant and pin. Never redirect an
// existing job, reviewed step or schedule template to a different device.
export function checkTarget(hub,sender,target,action){
  const rule=hub.data.destinations.find(d=>d.sender===sender && d.action===action)
  const device=rule?pinnedDevice(hub,sender,rule):hub.device(target,sender)
  if(device.id!==target) conflict('This action is assigned to '+device.name+'. Review the saved destination before continuing.')
  if(device.platform==='web') conflict('Choose an installed device. Browsers can only send requests.')
  if(action==='ask_ai') requireThat(phoneAI(device),403,'Choose a phone with available on-device AI on your own account.')
  requireThat(device.capabilities.includes(action),403,'This action is no longer shared.')
  return device
}

export function checkPlan(hub,sender,goal,start=0){
  for(const step of goal.steps.slice(start)) if(step.kind==='action')
    checkTarget(hub,sender,step.target||goal.target,step.action)
}

// Resolve deterministic commands on the eligible pinned machines before asking
// the model. Offer the model only the catalog for the applicable action.
export function routing(hub,sender,selected,explicit=false){
  const rules=destinations(hub,sender)
  const devices=hub.devices(sender)
  const planner={...selected,capabilities:[...selected.capabilities]}
  const installed=new Map()
  for(const rule of rules) {
    const target=devices.find(d=>d.id===rule.target && d.platform!=='web' && d.capabilities.includes(rule.action))
    const device=target && hub.device(target.id,sender)
    if(device) installed.set(rule.action,device)
    if(!planner.capabilities.includes(rule.action)) planner.capabilities.push(rule.action)
    if(rule.action==='launch' && device){
      planner.platform=device.platform
      planner.apps=device.platform==='windows'?windowsApps:device.apps
    }
    if(rule.action==='browse' && device) planner.browsers=device.browsers
  }
  function parse(line){
    for(const [action,device] of installed){
      const hit=plan(line,device,devices)
      if(hit?.action===action) return hit
    }
    const found=plan(line,planner,devices)
    if(found?.unmatched && rules.some(r=>r.action==='launch')) choose('launch')
    return found
  }
  function unchanged(){
    const current=destinations(hub,sender)
    if(current.length!==rules.length || rules.some(r=>!current.some(c=>r.action===c.action && r.target===c.target)))
      conflict('Saved destinations changed while planning. Review them and try again.')
  }
  function choose(action){
    unchanged()
    const rule=rules.find(r=>r.action===action)
    if(!rule) return selected
    const device=pinnedDevice(hub,sender,rule)
    if(explicit && device.id!==selected.id)
      conflict('You named '+selected.name+', but this action is assigned to '+device.name+'. Change or clear the saved destination first.')
    return device
  }
  return {planner,parse,choose,unchanged}
}
