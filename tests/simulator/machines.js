// The machines, link and catalogue ports of Contract P. Each machine runs the shipped executor over its own store.
import {playerOf} from './evidence.js'
import {createStore} from './store.js'

const noReply=()=>new Error('no_reply')

export function machines(list,{clock,schedule,executor:createExecutor,limits,epoch,bridgeCall,may,effects={},guard}){
  const player=playerOf(schedule), fleet=new Map()
  // nth of a script line counts over all machines: effects by action, provider starts together.
  const effectNth=new Map()
  let startNth=0
  const unscripted=[]
  const total={effects:0,launches:0,prompts:0,stops:0}, byOperation=new Map()
  const count=(what,operation)=>{
    if(!byOperation.has(operation)) byOperation.set(operation,{effects:0,launches:0,prompts:0,stops:0})
    byOperation.get(operation)[what]++
    total[what]++
  }
  const wait=async(ms,signal)=>{ if(ms>0) await clock.sleep(ms,signal) }

  async function perform(one,command){
    count('effects',command.operation)
    const nth=(effectNth.get(command.action)??0)+1
    effectNth.set(command.action,nth)
    const line=one.record.script.effects?.find(line=>line.for.action===command.action && line.for.nth===nth)
    await wait(line?.afterMs)
    return {outcome:line?.outcome??'done',proof:line?.proof??'accepted_by_os',revision:null,evidence:null,data:[]}
  }

  // The effect of a machine that effects names, counted like a scripted one.
  async function performOwn(effect,command,port){
    count('effects',command.operation)
    return effect.perform(command,port)
  }

  function start(one,life,launch,{emit,signal,capability}){
    const {operation}=launch
    count('launches',operation)
    const nth=++startNth
    const line=one.record.script.provider?.find(line=>line.for.nth===nth)
    if(!line){
      unscripted.push({operation,provider:launch.provider,nth})
      throw new Error('no script line for provider start '+nth)
    }
    // Ends the replay: the run ended, the process is gone, or a stop came between two prompts.
    const halt=new AbortController()
    const over=AbortSignal.any([signal,life.ended.signal,halt.signal])
    let resume=null, asked=false, ended=false, ahead=line.events, release
    const stopAsked=new Promise(resolve=>{
      release=resolve
      over.addEventListener('abort',resolve,{once:true})
    })
    // A silent line confirms no stop by itself.
    const confirm=()=>{ if(asked && !ended && line.outcome!=='silent') say({type:'stopped'}).catch(()=>{}) }
    const say=async event=>{
      const ends=event.type==='report' || event.type==='stopped'
      if(ends) ended=true
      await emit(event)
      if(ends && !line.keeps && !life.ended.signal.aborted) await life.executor.acknowledge({operation})
    }
    async function replay(){
      await null
      for(const [at,{afterMs,...event}] of line.events.entries()){
        ahead=line.events.slice(at)
        // A confirmation is never said before stop(), and afterMs then counts from the stop.
        if(event.type==='stopped') await stopAsked
        await wait(afterMs,over)
        if(over.aborted) return
        if(event.type==='tool'){
          if(!capability) continue
          // The process of this launch, or the one that the script names for this call.
          const peer=event.peer===undefined?{pid:1000+nth,path:'/synthetic/bin/'+launch.provider}:event.peer
          const channel={via:'bridge',capability,peer:structuredClone(peer)}
          try{ await bridgeCall(channel,{tool:event.tool,input:structuredClone(event.input)}) }catch{}
        }else if(event.type==='prompt'){
          count('prompts',operation)
          const answered=new Promise(resolve=>{
            resume=()=>{ resume=null; resolve() }
            over.addEventListener('abort',resolve,{once:true})
          })
          await say(event)
          await answered
        }else await say(event)
      }
      ahead=[]
      confirm()
    }
    replay().catch(()=>{})
    return {
      stop(){
        count('stops',operation)
        asked=true
        release()
        // At a prompt the replay goes on with the next event, and a scripted confirmation still comes.
        if(resume) return resume()
        if(ahead.some(event=>event.type==='stopped')) return
        halt.abort()
        confirm()
      },
      // A decline is followed by the driver's stop, and the replay waits for that.
      answer({decision}){ if(decision!=='decline') resume?.() }
    }
  }

  // One process of a machine. What it held of the store is shut when the next one starts.
  function boot(one){
    const {record,store}=one
    const life={ended:new AbortController()}
    const shut=()=>life.ended.signal.aborted
    const held=()=>{ if(shut()) throw new Error('writer_held') }
    const door={
      open(){ held(); return store.open() },
      async append(batch){ held(); return store.append(batch) },
      close(){ if(!shut()) store.close() }
    }
    const route=id=>record.providers.find(route=>route.provider===id && route.holds.includes('machine-run'))
    const provider={
      consented:id=>route(id)?.allowed==='yes',
      installed:id=>installed(route(id)),
      revision:id=>route(id)?.revision,
      modes:id=>route(id)?.permissions??[],
      start:(launch,port)=>start(one,life,launch,port)
    }
    const own=Object.hasOwn(effects,record.id)?effects[record.id]:null
    life.executor=createExecutor({machine:record.id,store:door,clock,limits,provider,
      perform:own?(command,port)=>performOwn(own,command,port):command=>perform(one,command),
      ready:own?.ready,authority:record.authority})
    one.life=life
    record.executor=life.executor
  }
  const installed=route=>route?.found==='yes'?{ok:true,reason:null}:{ok:false,reason:route?.reason??null}

  function add(machine){
    const record=structuredClone(machine)
    let top=epoch
    record.store=createStore({clock})
    record.authority={epoch:()=>one.guard?one.guard.epoch():top,
      may:command=>may?may(command.operation):{ok:false,state:'blocked',code:'not_found'}}
    const one={record,store:record.store,seen:structuredClone(record.providers),cut:false,held:new Set(),
      raise:brought=>{ if(brought>top) top=brought }}
    // The fence's guard (Contract 4C) is made once, so what it holds is kept over restart. It passes to whichever
    // executor the machine has by then.
    one.guard=guard?.(record.id,{receive:message=>one.life.executor.receive(message)})
    boot(one)
    fleet.set(record.id,one)
    return record
  }

  const reach=(id,signal)=>{
    const one=fleet.get(id)
    if(!one || one.cut || one.record.state!=='online' || signal?.aborted) throw noReply()
    return one
  }

  async function deliver(id,message,signal){
    const one=reach(id,signal), {life}=one
    const {op,body}=message
    one.raise(op==='do'?body?.epoch:op==='launch'?body?.launch?.epoch:undefined)
    const waiting=[...one.held]
    // The simulated link is the coordinator's own, so it is authenticated.
    const reply=one.guard?one.guard.receive(structuredClone(message),{authenticated:true})
      :life.executor.receive(structuredClone(message))
    for(const release of waiting) release()
    let abort
    const aborted=new Promise((resolve,reject)=>{
      abort=()=>reject(noReply())
      signal?.addEventListener('abort',abort,{once:true})
    })
    try{
      const value=await Promise.race([reply,aborted])
      if(life.ended.signal.aborted) throw noReply()
      return structuredClone(value)
    }catch{
      throw noReply()
    }finally{
      signal?.removeEventListener('abort',abort)
    }
  }

  // Until the next message to this machine was delivered, or ms passed.
  async function hold(one,ms,signal){
    const next=new AbortController()
    const release=()=>next.abort()
    one.held.add(release)
    await clock.sleep(ms,signal?AbortSignal.any([next.signal,signal]):next.signal)
    one.held.delete(release)
  }

  const link={
    async send(id,message,signal){
      const sent=structuredClone(message)
      const row=player.play('hub-executor',sent.op)
      const one=reach(id,signal)
      switch(row?.what){
        case 'cut': one.cut=true; throw noReply()
        case 'drop-request': throw noReply()
        case 'drop-reply': await deliver(id,sent,signal); throw noReply()
        case 'delay': await wait(row.ms,signal); break
        case 'reorder': await hold(one,row.ms,signal); break
        case 'repeat': {
          const [first]=await Promise.all([deliver(id,sent,signal),deliver(id,sent,signal)])
          return first
        }
      }
      return deliver(id,sent,signal)
    }
  }

  const catalogue={
    list:()=>[...fleet.keys()],
    routes(id){
      const some=id===null?[...fleet.values()]:fleet.has(id)?[fleet.get(id)]:[]
      return structuredClone(some.flatMap(one=>one.seen))
    },
    machine(id){
      const record=fleet.get(id)?.record
      if(!record) return null
      const {hosts,shared,account,state,name}=record
      const {platform=null,load=null,actions=[],sessions=null,seenAt=null}=record
      return {hosts,shared,class:record.class,account,online:state==='online',name,platform,load,
        actions:structuredClone(actions),sessions,seenAt}
    },
    consented:(id,provider)=>catalogue.routes(id).some(route=>
      route.provider===provider && route.holds.includes('machine-run') && route.allowed==='yes'),
    installed:(id,provider)=>installed(catalogue.routes(id).find(route=>
      route.provider===provider && route.holds.includes('machine-run'))),
    async refresh(id){
      const one=fleet.get(id)
      if(one) one.seen=structuredClone(one.record.providers)
    }
  }

  for(const machine of list) add(machine)
  return {
    link,
    catalogue,
    unscripted:()=>structuredClone(unscripted),
    list:()=>[...fleet.values()].map(one=>one.record),
    add,
    remove(id){
      fleet.get(id)?.life.ended.abort()
      fleet.delete(id)
    },
    counts:()=>({...total,byOperation:structuredClone(Object.fromEntries(byOperation))}),
    machine:id=>fleet.get(id)?.record??null,
    restart(id){
      const one=fleet.get(id)
      one.life.ended.abort()
      one.store.crash()
      one.cut=false
      boot(one)
    }
  }
}
