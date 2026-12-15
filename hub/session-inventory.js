import {requireThat} from './core.js'
import {baseId} from './coordinator.js'
import {tmuxSnapshot} from './observations.js'

// A fresh, owner-scoped view outside chat. Never store results in a job,
// transcript or dashboard poll. Only the fixed local tmux reader runs here.
const reading=new WeakSet()
export async function sessionInventory(hub,self,data,signal){
  const sender=hub.clipOwner(self)
  const authorized=()=>!!sender && sender===hub.clipOwner(self) && hub.identity(self).id==='owner' &&
    (self===baseId || (sender.platform==='web' && !!sender.cloudPin && Date.parse(sender.expiresAt)>Date.now()))
  const access=()=>requireThat(authorized() && !signal?.aborted,403,'Open the coordinator or its owner workspace.')
  access()
  requireThat(data?.target===baseId && typeof data.countOnly==='boolean' && Object.keys(data).length===2,
    400,'Select a coordinator and choose whether to show names.')
  const device=hub.device(baseId,self)
  requireThat(device.online && !device.shared && ['macos','linux'].includes(device.platform),400,'Choose the Mac or Linux coordinator.')
  requireThat(!reading.has(hub),429,'Another session check is running. Refresh in a moment.')
  reading.add(hub)
  try{
    const read=hub.readTmux||tmuxSnapshot
    const result=await Promise.resolve().then(()=>{
      access()
      return read({filter:'all',countOnly:data.countOnly,authorized,deviceName:device.name,signal})
    }).catch(()=>null)
    access()
    requireThat(result?.inventory,503,'Unable to check tmux. Verify that it is installed for the coordinator user, then refresh.')
    const {checkedAt,total,attached,sessions,partial}=result.inventory
    const summary={checkedAt,total,attached}
    if(data.countOnly) return summary
    requireThat(Array.isArray(sessions),503,'Refresh to check the session names.')
    return {...summary,sessions:sessions.map(({name,windows,attached})=>({name,windows,attached})),...(partial?{partial:true}:{})}
  }finally{reading.delete(hub)}
}
