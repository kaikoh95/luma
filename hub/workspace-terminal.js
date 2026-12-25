// The authenticated pool owner can operate tmux on the coordinator without
// capturing its screen. Scope each list and all its clients to one Advanced view.
import {manageLocalSession,manageSession} from './session-manage.js'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {localInventory} from './session-inventory.js'
import {terminalOp} from './terminal.js'

const views=new WeakMap()
const invalid='Reopen Advanced in the paired owner workspace.'
const current=()=>Date.now()
// A stop of a pairing closes what it has attached here, at once. The sessions themselves go on.
export function dropTerminals(device){
  for(const scope of views.get(device)?.values()??[]) scope.cancel.abort()
  views.delete(device)
}
export async function workspaceTerminal(cloud,self,data,signal){
  const {hub}=cloud,device=hub.clipOwner(self)
  const {target,client,op,ref,countOnly,input}=data
  const list=op==='inventory'
  requireThat(typeof client==='string' && /^[a-f0-9-]{36}$/.test(client),403,invalid)
  if(target!==baseId){
    requireThat(cloud.engineOwner(self) && !device?.screenStopped && typeof target==='string' && !signal?.aborted,403,invalid)
    if(list){
      requireThat(typeof countOnly==='boolean',400,invalid)
      const result=await hub.assistance.relay.direct(self,target,{op:'inventory',countOnly,client},signal)
      requireThat(result?.ok && cloud.engineOwner(self),403,invalid)
      return {...result.inventory,terminalRef:result.terminalRef,terminalRefs:result.terminalRefs}
    }
    if(op==='sessionManage') return manageSession(hub,self,{action:data.action,target,client,...(data.action==='create'?{name:data.name}:{ref})},signal)
    requireThat(terminalOp(op),400,invalid)
    return hub.assistance.relay.direct(self,target,{op,ref,client,...(input?{input}:{})},signal)
  }
  const allowed=()=>hub.clipOwner(self)===device && cloud.engineOwner(self) && !device.screenStopped && !!hub.terminal &&
    ['macos','linux'].includes(hub.hostPlatform) && hub.assistance?.session?.target!==baseId
  requireThat(allowed() && target===baseId &&
    !signal?.aborted && Object.keys(data).length===((op==='terminalInput' || op==='sessionManage')?5:4),403,invalid)
  let clients=views.get(device)
  if(!clients){clients=new Map();views.set(device,clients)}
  let scope=clients.get(client)
  if(list){
    requireThat(typeof countOnly==='boolean',400,invalid)
    if(!scope){
      for(const [key,value] of clients) if(value.until<=current()) clients.delete(key)
      while(clients.size>=8){
        const free=[...clients].find(([,s])=>!hub.terminal.currentRef(s))
        requireThat(free,409,invalid)
        clients.delete(free[0])
      }
      scope={client,cancel:new AbortController()}
      clients.set(client,scope)
    }
    scope.until=current()+120000
    const authorized=()=>clients.get(client)===scope && allowed()
    const result=await localInventory(hub,countOnly,authorized,signal,scope)
    return {...result,...hub.terminal.status(scope)}
  }
  if(op==='sessionManage'){
    requireThat(scope && scope.until>current(),403,invalid)
    return manageLocalSession(hub,scope,data,allowed,signal)
  }
  requireThat(terminalOp(op) && scope && scope.until>current(),403,invalid)
  // The visible pane keeps the whole view alive. If the page disappears,
  // each Luma client releases its own connection without ending the session.
  const valid=()=>allowed() && clients.get(client)===scope && scope.until>current() && scope.liveUntil>current()
  if(op!=='terminalAttach' || hub.terminal.currentRef(scope)) requireThat(valid(),403,invalid)
  scope.liveUntil=current()+30000
  scope.until=current()+120000
  return hub.terminal.handle(scope,{op,ref,input},valid)
}
