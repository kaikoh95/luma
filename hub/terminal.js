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
  consume(scope,ref){
    const list=this.lists.get(scope),row=list?.get(ref)
    requireThat(row?.until>this.now() && !this.current,409,changed)
    list.delete(ref)
    return row
  }
  close(){this.current?.controller.abort()}
  local(hub,self,data){
    requireThat(self===baseId && data?.target===baseId && Object.keys(data).length===(data.op==='terminalInput'?4:3),403,denied)
    requireThat(data.op!=='terminalAttach' || !hub.assistance?.session,409,'Finish screen sharing first.')
    return this.handle(hub,data,()=>true)
  }
  async handle(scope,{op,ref,input},authorized){
    requireThat(terminalOp(op) && terminalRef(ref) && authorized(),403,denied)
    try{
      if(op==='terminalFrame' || op==='terminalInput'){
        const c=this.current
        const valid=()=>this.current===c && this.currentRef(scope)===ref && c?.client && !c.closing &&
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
      throw new Problem(503,'Refresh the session list and check access.')
    }
  }
}
