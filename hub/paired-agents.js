// Paired desktops pull individual, owner-created goals over their existing
// authenticated link. A task is delivered once. A lost reply never reruns it.
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'
import {runUsage} from './metrics.js'

const lease=35000
const stale='This machine’s provider changed or disconnected. Check its progress before trying again.'
const uuid=id=>typeof id==='string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
const label=value=>typeof value==='string' && value.trim() && value.length<=256 && !/[\p{C}]/u.test(value)
const validMachine=d=>d?.accountId==='owner' && !d.shared && ['macos','windows','linux'].includes(d.platform)
function publicList(providers){
  requireThat(Array.isArray(providers) && providers.every(p=>label(p?.id) && label(p.name) &&
    typeof p.external==='boolean') && new Set(providers.map(p=>p.id)).size===providers.length,400,'Check the provider list.')
  return providers.map(({id,name,external,kind})=>({id,name,external,
    ...(['worker','model','current','saved','cli'].includes(kind)?{kind}:{})}))
}

export class PairedAgents {
  constructor(hub){
    this.hub=hub
    this.hosts=new Map()
  }
  inventory(target){
    const host=this.hosts.get(target)
    requireThat(host && host.until>Date.now() && host.device===this.hub.clipOwner(target) &&
      validMachine(host.device),409,'Check Agent settings on the paired machine and reconnect it.')
    return host.view
  }
  expire(target,host){
    if(this.hosts.get(target)!==host) return
    this.hosts.delete(target)
    clearTimeout(host.timer)
    for(const job of host.jobs.values()) job.end()
  }
  remove(target){
    const host=this.hosts.get(target)
    if(host) this.expire(target,host)
  }
  poll(target,{instance,revision,providers,defaultProvider,done,update}){
    const device=this.hub.clipOwner(target)
    requireThat(target!==baseId && validMachine(device),403,'Only a paired owner desktop can host goals.')
    let host=this.hosts.get(target)
    if(host && (host.device!==device || host.instance!==instance || host.view.revision!==revision || host.until<=Date.now())){
      this.expire(target,host)
      host=null
    }
    if(!revision) return {active:[]}
    requireThat(uuid(instance) && typeof revision==='string' && /^[a-f0-9]{64}$/.test(revision),400,'Check machine settings.')
    if(!host){
      if(!providers) return {refresh:true,active:[]}
      const list=publicList(providers)
      requireThat(list.some(p=>p.id===defaultProvider),400,'Choose a default provider.')
      host={device,instance,view:{providers:list,defaultProvider,revision},jobs:new Map()}
      this.hosts.set(target,host)
    }
    clearTimeout(host.timer)
    host.until=Date.now()+lease
    host.timer=setTimeout(()=>this.expire(target,host),lease)
    host.timer.unref()
    const job=done && host.jobs.get(done.id)
    if(job?.sent && typeof done.reply==='string' && done.reply.trim())
      job.end({reply:done.reply.slice(0,10000),failed:done.failed!==false,usage:runUsage(done.usage)})
    const running=update && host.jobs.get(update.id)
    if(running?.sent){
      try{running.update(update)}catch{running.end()}
    }
    const next=[...host.jobs.values()].find(j=>!j.sent)
    if(next) next.sent=true
    const answers=[...host.jobs.values()].map(job=>job.answer).filter(Boolean)
    return {active:[...host.jobs.keys()],...(next?{task:next.task}:{}),...(answers.length?{answers}:{})}
  }
  run({target,providerRevision,id},brief,signal,{ask,progress}={}){
    const view=this.inventory(target),host=this.hosts.get(target)
    requireThat(view.revision===providerRevision && view.providers.some(p=>p.id===id),409,stale)
    signal.throwIfAborted()
    const task={id:randomUUID(),provider:id,brief,revision:providerRevision}
    return new Promise((resolve,reject)=>{
      let question,last
      const update=({prompt,review})=>{
        const status=review?'Review the request on the paired machine':'Running the selected agent'
        if(last!==status){
          last=status
          progress?.(status)
        }
        // Only a plain question can be answered remotely. Device or
        // browser approvals remain on the machine presenting the action.
        if(question?.id===prompt?.id) return
        question?.controller.abort()
        question=job.answer=undefined
        if(!ask || !uuid(prompt?.id) || typeof prompt.message!=='string') return
        const controller=new AbortController()
        question={id:prompt.id,controller}
        const respond=result=>{
          if(!controller.signal.aborted) job.answer={id:task.id,handoffId:prompt.id,...result}
        }
        ask(prompt.message,controller.signal).then(respond,()=>respond({decision:'decline'}))
      }
      const end=result=>{
        question?.controller.abort()
        signal.removeEventListener('abort',stop)
        host.jobs.delete(task.id)
        if(result) resolve(result)
        else reject(new Problem(409,stale))
      }
      const stop=()=>end()
      signal.addEventListener('abort',stop,{once:true})
      const job={task,sent:false,end,update}
      host.jobs.set(task.id,job)
    })
  }
}

// The receiving computer resolves the provider and its preferences locally.
// Only display metadata, the goal brief and a final text receipt cross the link.
export class GoalHost {
  constructor(hub){
    this.hub=hub
    this.tasks=new Map()
    this.instance=randomUUID()
  }
  stop(id){
    const row=this.tasks.get(id)?.row
    if(row && this.hub.sessions.active.has(row)) this.hub.sessions.stop(row)
    this.tasks.delete(id)
  }
  disconnect(){
    clearTimeout(this.timer)
    for(const id of this.tasks.keys()) this.stop(id)
    this.advertised=null
    this.cached=null
    this.instance=randomUUID()
  }
  async receive(task,view){
    const {hub}=this
    if(!uuid(task?.id) || this.tasks.has(task.id) || task.revision!==view.revision) return
    const choice=view.providers.find(p=>p.id===task.provider)
    const entry={}
    this.tasks.set(task.id,entry)
    try{
      requireThat(choice && typeof task.brief==='string',400,'Check the task.')
      // Local IDs never come from the coordinator. No remote session can
      // append to, read or stop an unrelated chat, even on a repeated ID.
      const chatId=randomUUID(),turnId=randomUUID()
      const run=hub.sessions.ask(baseId,{target:baseId,text:task.brief,agent:true,background:true,modelFirst:true,
        chatId,turnId},undefined,undefined,undefined,{...choice,target:baseId,revision:hub.agent.revision,
        providerRevision:view.revision,paired:true})
      entry.row=hub.sessions.rows.find(r=>r.self===baseId && r.turnId===turnId)
      await run
      if(!entry.row) entry.failed=true
    }catch{entry.failed=true}
  }
  receipt(){
    for(const [id,{row,failed}] of this.tasks){
      if(failed || !row) return {id,failed:true,reply:'The paired machine could not start this goal.'}
      const {session,result}=this.hub.sessions.status(row)
      if(!['complete','failed','stopped'].includes(session.state)) continue
      let reply=String(result?.reply||session.detail||'No reply was returned.')
      // Leave space in the 16 KiB envelope for metadata and JSON escaping.
      if(Buffer.byteLength(JSON.stringify(reply))>13000){
        let end=reply.length
        while(Buffer.byteLength(JSON.stringify(reply.slice(0,end)))>12500) end=Math.floor(end*.9)
        reply=reply.slice(0,end)+'…\nOpen this chat on the paired machine to read the full reply.'
      }
      return {id,reply,failed:session.state!=='complete',usage:runUsage(row.agent?.usage)}
    }
  }
  update(){
    const active=[...this.tasks]
    if(!active.length) return
    const [id,{row}]=active[(this.cursor=(this.cursor||0)+1)%active.length]
    if(!row) return
    const {sessions}=this.hub
    const handoff=sessions.handoffs.view(row,true)
    const prompt=handoff?.kind==='question'?{id:handoff.id,message:handoff.message}:undefined
    return {id,prompt,review:!prompt && !!(handoff || row.agent?.pending)}
  }
  respond(answers){
    if(!Array.isArray(answers)) return
    const {handoffs}=this.hub.sessions
    for(const reply of answers){
      const row=this.tasks.get(reply?.id)?.row
      if(!row || handoffs.view(row)?.kind!=='question') continue
      const {handoffId,decision,answer}=reply
      if(decision!=='answer' && decision!=='decline') continue
      try{handoffs.respond(row,{handoffId,decision,...(decision==='answer'?{answer}:{})})}
      catch{ /* The local owner may have already answered it. */ }
    }
  }
  async poll(link,state){
    const peer=link.info,agent=this.hub.agent
    if(!peer?.hostGoals || state.self!==peer.id || state.account?.id!=='owner' || state.account.role!=='owner' ||
      !validMachine(state.devices?.find(d=>d.id===state.self)) || !agent?.state(baseId)?.enabled){
      if(this.advertised){
        this.disconnect()
        await link.call('agent',{op:'machinePoll',instance:this.instance})
      }
      return
    }
    const instance=this.instance
    const current=()=>instance===this.instance && link.info?.id===peer.id && link.info.hostGoals &&
      !this.hub.sessions.closed && agent.state(baseId)?.enabled
    const revision=agent.revision
    if(this.cached?.revision!==revision || this.cached.catalog!==agent.cache){
      const view=await agent.goalProviders(baseId,baseId)
      if(!current() || revision!==agent.revision) return
      this.cached={revision,catalog:agent.cache,view}
    }
    const {view}=this.cached
    if(!current() || !view.defaultProvider) return
    const publish=this.advertised!==view.revision
    const data={op:'machinePoll',instance,revision:view.revision}
    if(publish){
      const providers=[...view.providers].sort((a,b)=>Number(b.id===view.defaultProvider)-Number(a.id===view.defaultProvider))
      while(providers.length && Buffer.byteLength(JSON.stringify(providers))>15000) providers.pop()
      Object.assign(data,{providers,defaultProvider:view.defaultProvider})
    }else{
      data.done=this.receipt()
      if(!data.done) data.update=this.update()
    }
    const response=await link.call('agent',data)
    if(!current() || revision!==agent.revision || !Array.isArray(response?.active)) return
    clearTimeout(this.timer)
    this.timer=setTimeout(()=>this.disconnect(),lease)
    this.timer.unref()
    this.advertised=response.refresh?null:view.revision
    for(const id of this.tasks.keys()) if(!response.active.includes(id)) this.stop(id)
    this.respond(response.answers)
    if(response.task && response.active.includes(response.task.id)) await this.receive(response.task,view)
  }
}
