import {randomBytes} from 'node:crypto'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'
import {openTerminal,terminalKey} from './tmux-client.js'

export const terminalOp=op=>op==='terminalAttach' || op==='terminalDetach' || op==='terminalFrame' || op==='terminalInput'
const validPane=value=>typeof value==='string' && /^%(?:0|[1-9]\d{0,9})$/.test(value)
const printable=value=>typeof value==='string' && value.isWellFormed() && !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(value)
// Only one explicit user gesture for the active pane. Never accept tmux syntax,
// target names, byte sequences, or a batch of commands from the viewer.
export function terminalInput(input){
  return !!input && validPane(input.pane) && Object.keys(input).length===2 &&
    (Object.hasOwn(input,'text')?printable(input.text) && input.text.length>0 && Buffer.byteLength(input.text)<=512:terminalKey(input.key))
}
// A paired desktop supplies display data only. Never forward arbitrary fields
// from its response, even when the transport and session are authenticated.
export function terminalResult(op,result){
  requireThat(result?.ok===true,409,'Could not confirm this terminal operation.')
  if(op!=='terminalFrame') return {ok:true}
  const {pane,lines,cols,rows,x,y,clipped}=result.frame||{}
  const frame={pane,lines,cols,rows,x,y,clipped}
  requireThat(validPane(pane) && Number.isInteger(cols) && cols>=1 && cols<=512 &&
    Number.isInteger(rows) && rows>=1 && rows<=256 && typeof clipped==='boolean' &&
    Array.isArray(lines) && lines.length===rows && lines.every(line=>printable(line) && line.length<=2048) &&
    ((x===-1 && y===-1) || Number.isInteger(x) && x>=0 && x<cols && Number.isInteger(y) && y>=0 && y<rows) &&
    Buffer.byteLength(JSON.stringify(frame))<=12288,503,'Could not verify the current terminal view.')
  return {ok:true,frame}
}
export const terminalRef=value=>typeof value==='string' && /^[0-9a-f]{32}$/.test(value)
const maxClients=8
// Absence of terminalRefs identifies a legacy single-client peer. Never
// promote arbitrary reply fields into a capability or publish another scope.
export function terminalState(ref,refs){
  const primary=terminalRef(ref)?ref:undefined
  if(!Array.isArray(refs) || refs.length>maxClients || !refs.every(terminalRef) ||
     new Set(refs).size!==refs.length || primary && !refs.includes(primary))
    return {terminalRef:primary}
  return {terminalRef:primary??refs.at(-1),terminalRefs:[...refs]}
}
const changed='Session changed. Refresh the list and choose the session again.'
const denied='Terminal access ended. Reopen the selected machine.'

// Never accept session names, IDs or terminal commands from the caller.
// The destination mints short-lived references after checking its own tmux
// list. They belong to the local owner, a paired view or one screen grant.
export class TerminalSessions {
  lists=new WeakMap()
  clients=new Map()
  constructor(platform,open=openTerminal,now=Date.now){
    Object.assign(this,{platform,open,now})
  }
  // The destination still has a single controlling scope. Reserve each
  // slot before opening its client, including during async permission checks.
  get current(){return this.clients.size?[...this.clients.values()].at(-1):null}
  currentRef(scope){
    const c=this.current
    if(c && c.scope===scope) return c.ref
  }
  currentRefs(scope){return this.currentRef(scope)?[...this.clients.keys()]:[]}
  status(scope){
    const terminalRefs=this.currentRefs(scope)
    return {terminalRef:terminalRefs.at(-1),terminalRefs}
  }
  references(scope){
    const list=this.lists.get(scope)||new Map()
    this.lists.set(scope,list)
    return (id,created)=>{
      if(!/^\$(?:0|[1-9]\d{0,9})$/.test(id) || !/^[1-9]\d{0,11}$/.test(created)) return
      for(const c of this.clients.values())
        if(c.scope===scope && c.id===id && c.created===created) return c.ref
      const ref=randomBytes(16).toString('hex')
      list.set(ref,{id,created,until:this.now()+120000})
      if(list.size>96) list.delete(list.keys().next().value)
      return ref
    }
  }
  consume(scope,ref){
    const list=this.lists.get(scope),row=list?.get(ref)
    requireThat(row?.until>this.now() && !this.current,409,changed)
    list.delete(ref)
    return row
  }
  close(){for(const c of this.clients.values()) c.controller.abort()}
  local(hub,self,data){
    requireThat(self===baseId && data?.target===baseId && Object.keys(data).length===(data.op==='terminalInput'?4:3),403,denied)
    requireThat(data.op!=='terminalAttach' || hub.assistance?.session?.target!==baseId,409,'Finish sharing this desktop before attaching.')
    return this.handle(hub,data,()=>true)
  }
  async handle(scope,{op,ref,input},authorized){
    requireThat(terminalOp(op) && terminalRef(ref) && authorized(),403,denied)
    try{
      if(op==='terminalFrame' || op==='terminalInput'){
        const c=this.clients.get(ref)
        const valid=()=>c?.client && c.scope===scope && this.clients.get(ref)===c && !c.closing &&
          !c.controller.signal.aborted && !scope.cancel?.signal.aborted && authorized()
        requireThat(valid() && !c.busy,409,changed)
        requireThat(op==='terminalInput'?terminalInput(input):input===undefined,400,'Choose a valid terminal key or text.')
        c.busy=true
        try{
          if(op==='terminalInput') await c.client.input(input)
          const frame=op==='terminalFrame'?await c.client.frame():undefined
          requireThat(valid(),403,denied)
          return terminalResult(op,{ok:true,frame})
        }finally{c.busy=false}
      }
      if(op==='terminalDetach'){
        const c=this.clients.get(ref)
        requireThat(c?.client && c.scope===scope && !c.closing,409,changed)
        c.closing=true
        try{await c.client.detach()}finally{c.closing=false}
        if(this.clients.get(ref)===c) this.clients.delete(ref)
        return {ok:true}
      }
      requireThat(!this.clients.size || this.currentRef(scope),409,'Another view is using tmux on this computer.')
      requireThat(this.clients.size<maxClients,409,'Detach a session before attaching another.')
      const list=this.lists.get(scope),row=list?.get(ref)
      requireThat(row?.until>this.now() && !this.clients.has(ref) &&
        ![...this.clients.values()].some(c=>c.id===row.id),409,changed)
      list.delete(ref)
      const controller=new AbortController(),signal=scope.cancel?.signal
      const c={scope,ref,id:row.id,created:row.created,controller}
      this.clients.set(ref,c)
      const abort=()=>controller.abort()
      const valid=()=>this.clients.get(ref)===c && !controller.signal.aborted && !signal?.aborted && authorized()
      const cleanup=()=>{
        signal?.removeEventListener('abort',abort)
        if(this.clients.get(ref)===c) this.clients.delete(ref)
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
      throw new Problem(503,'Refresh the session list and check access.')
    }
  }
}
