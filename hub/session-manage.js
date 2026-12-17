// A session is created with tmux's default shell, never a supplied command.
// Ending a session consumes one short-lived, machine-issued list reference.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomBytes} from 'node:crypto'
import {homedir} from 'node:os'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'
import {inventoryOwner} from './session-inventory.js'
import {terminalBinary} from './tmux-client.js'
import {terminalRef} from './terminal.js'

const execute=promisify(execFile)
const denied='Open Advanced on a machine with owner terminal access.'
export const sessionName=name=>typeof name==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(name)
export async function manageLocalSession(hub,scope,data,authorized,signal,run=execute){
  const file=terminalBinary(hub.hostPlatform)
  const check=()=>requireThat(file && hub.terminal && !signal?.aborted && authorized(),403,denied)
  check()
  const create=data.action==='create'
  let args,name
  if(create){
    name=data.name===undefined || data.name===''?'luma-'+randomBytes(4).toString('hex'):data.name
    requireThat(sessionName(name),400,'Use up to 60 letters, digits, underscores or hyphens. Start with a letter or digit.')
    args=['new-session','-d','-P','-F','#{session_name}','-s',name,'-c',homedir()]
  }else{
    requireThat(data.action==='kill' && terminalRef(data.ref),400,'Select a session to end.')
    const {id,created}=hub.terminal.consume(scope,data.ref)
    // Both values come from the validated numeric server inventory. Compare
    // atomically inside tmux so a recycled ID cannot close another session.
    const match='#{==:#{session_id}/#{session_created},'+id+'/'+created+'}'
    args=['if-shell','-F','-t',id+':',match,"kill-session -t '"+id+"' ; display-message -p ended",'display-message -p changed']
  }
  const options={shell:false,cwd:homedir(),timeout:4000,encoding:'utf8',maxBuffer:4096,signal,
    env:{HOME:homedir(),PATH:'/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',LANG:'en_US.UTF-8'}}
  try{
    const result=await run(file,args,options)
    check()
    requireThat(result.stdout.trim()===(create?name:'ended'),409,'The selected session changed. Refresh the list.')
    return create?{ok:true,name}:{ok:true}
  }catch(e){
    if(e instanceof Problem) throw e
    throw new Problem(409,create?'Could not confirm the session. Refresh the list and choose a unique name.':
      'Could not confirm the session ended. Refresh the list before trying again.')
  }
}
export async function manageSession(hub,self,data,signal){
  const {target,action,name,ref,client}=data
  const allowed=()=>inventoryOwner(hub,self) && !signal?.aborted && hub.assistance?.session?.target!==target
  requireThat(allowed(),403,denied)
  requireThat(Object.keys(data).every(k=>[action==='create'?'name':'ref','target','action',...(self!==baseId?['client']:[])].includes(k)) &&
    (action==='create'?(name===undefined || name==='' || sessionName(name)):action==='kill' && terminalRef(ref)),400,'Choose a valid tmux session.')
  if(target===baseId){
    requireThat(self===baseId || action==='create' && hub.workspaceOwner?.(self),403,denied)
    return manageLocalSession(hub,hub,data,allowed,signal)
  }
  const result=await hub.assistance.relay.direct(self,target,{op:'sessionManage',action,...(client?{client}:{}),...(action==='create'?{name}:{ref})},signal)
  requireThat(allowed() && result?.ok===true && (action!=='create'||sessionName(result.name)),409,'Refresh sessions to check the result.')
  return action==='create'?{ok:true,name:result.name}:{ok:true}
}
export function createTerminalSession(hub,self,{target,name},signal){
  return manageSession(hub,self,{target,action:'create',name},signal)
}
