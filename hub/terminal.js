import {randomBytes} from 'node:crypto'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'
import {openTerminal} from './tmux-client.js'

export const terminalOp=op=>op==='terminalAttach' || op==='terminalDetach'
export const terminalRef=value=>typeof value==='string' && /^[0-9a-f]{32}$/.test(value)
const changed='Session changed. Refresh the list and choose the session again.'
const denied='Terminal access ended. Reopen the selected machine.'

// Never accept session names, IDs or terminal commands from the caller.
// The destination mints short-lived references after checking its own tmux
// list. They belong to the local owner or one specific live screen grant.
export class TerminalSessions {
  lists=new WeakMap()
  constructor(platform,open=openTerminal,now=Date.now){
    Object.assign(this,{platform,open,now})
  }
  currentRef(scope){return this.current?.scope===scope?this.current?.ref:undefined}
  references(scope){
    const list=this.lists.get(scope)||new Map()
    this.lists.set(scope,list)
    return (id,created)=>{
      if(!/^\$(?:0|[1-9]\d{0,9})$/.test(id) || !/^[1-9]\d{0,11}$/.test(created)) return
      const c=this.current
      if(c?.scope===scope && c.id===id && c.created===created) return c.ref
      const ref=randomBytes(16).toString('hex')
      list.set(ref,{id,created,until:this.now()+120000})
      if(list.size>96) list.delete(list.keys().next().value)
      return ref
    }
  }
  close(){this.current?.controller.abort()}
  local(hub,self,data){
    requireThat(self===baseId && data?.target===baseId && Object.keys(data).length===3,403,denied)
    requireThat(data.op==='terminalDetach' || !hub.assistance?.session,409,'Finish screen sharing first.')
    return this.handle(hub,data,()=>true)
  }
  async handle(scope,{op,ref},authorized){
    requireThat(terminalOp(op) && terminalRef(ref) && authorized(),403,denied)
    try{
      if(op==='terminalDetach'){
        const c=this.current
        requireThat(this.currentRef(scope)===ref && c.client && !c.closing,409,changed)
        c.closing=true
        try{await c.client.detach()}finally{c.closing=false}
        if(this.current===c) this.current=null
        return {ok:true}
      }
      requireThat(!this.current,409,'Detach the current tmux client first.')
      const list=this.lists.get(scope),row=list?.get(ref)
      requireThat(row?.until>this.now(),409,changed)
      list.delete(ref)
      const controller=new AbortController(),signal=scope.cancel?.signal
      const c=this.current={scope,ref,id:row.id,created:row.created,controller}
      const abort=()=>controller.abort()
      const valid=()=>this.current===c && !controller.signal.aborted && !signal?.aborted && authorized()
      const cleanup=()=>{
        signal?.removeEventListener('abort',abort)
        if(this.current===c) this.current=null
      }
      signal?.addEventListener('abort',abort,{once:true})
      try{
        requireThat(valid(),403,denied)
        c.client=await this.open({platform:this.platform,id:c.id,created:c.created,authorized:valid,signal:controller.signal})
        c.client.closed.then(cleanup,cleanup)
        if(!valid()){abort();await c.client.detach();throw new Problem(403,denied)}
        return {ok:true}
      }catch(error){
        abort()
        if(!c.client) cleanup()
        throw error
      }
    }catch(error){
      if(error instanceof Problem) throw error
      if([403,409,503].includes(error?.status)) throw new Problem(error.status,error.message)
      throw new Problem(503,'Check the visible terminal and refresh the session list.')
    }
  }
}
