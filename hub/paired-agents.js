// Paired desktops pull individual, owner-created tasks over their existing
// authenticated link. A task is delivered once. A lost reply never reruns it.
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'
import {runUsage} from './metrics.js'
import {chatOptions,validateOptions} from './cli-preferences.js'

const lease=35000
const stale='This machine’s provider changed or disconnected. Check its progress before trying again.'
const uuid=id=>typeof id==='string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
const label=value=>typeof value==='string' && value.trim() && value.length<=256 && !/[\p{C}]/u.test(value)
const validMachine=d=>d?.accountId==='owner' && !d.shared && ['macos','windows','linux'].includes(d.platform)
const optionID=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)
const ids=list=>Array.isArray(list)?list.filter(optionID).slice(0,80):[]
// Never forward arbitrary machine configuration, commands, paths or arguments.
function displayOptions(options){
  const {model,effort,byModel,customModel,permissions,defaultPermission}=options
  const modes=Array.isArray(options.permissionModes)?options.permissionModes.filter(mode=>
    optionID(mode?.id) && label(mode.label)).map(({id,label})=>({id,label})):[]
  const allowed=id=>modes.some(mode=>mode.id===id)
  const models=ids(options.models),efforts=ids(options.efforts)
  const extra=Array.isArray(options.cliOnlyPermissions)?options.cliOnlyPermissions.filter(label).slice(0,8):[]
  return {models,efforts,model:optionID(model)?model:'',effort:optionID(effort)?effort:'',customModel:customModel===true,
    ...(extra.length?{cliOnlyPermissions:extra}:{}),
    byModel:Object.fromEntries(models.filter(id=>Object.hasOwn(byModel||{},id)).map(id=>[id,ids(byModel[id])])),
    ...(modes.length?{permissionModes:modes,defaultPermission:allowed(defaultPermission)?defaultPermission:undefined,
      permissions:Object.fromEntries(['default','chat'].filter(key=>allowed(permissions?.[key])).map(key=>[key,permissions[key]]))}:{})}
}
function publicList(providers,chat){
  requireThat(Array.isArray(providers) && providers.every(p=>label(p?.id) && label(p.name) &&
    typeof p.external==='boolean') && new Set(providers.map(p=>p.id)).size===providers.length,400,'Check the provider list.')
  return providers.map(({id,name,external,kind,options,service,serviceName})=>({id,name,external,
    ...(chat?{available:true}:{}),
    ...(chat && ['model','saved'].includes(kind) && label(service) && label(serviceName)?{service,serviceName}:{}),
    ...(chat && options && ['cli','worker'].includes(kind)?{options:displayOptions(options)}:{}),
    ...(['worker','model','current','saved','cli'].includes(kind)?{kind}:{})}))
}

// The relay has a fixed packet budget. Keep the default and one model
// from each service before spending the rest on additional models.
function advertisedProviders(view){
  const rows=publicList(view.providers,true).sort((a,b)=>Number(b.id===view.defaultProvider)-Number(a.id===view.defaultProvider))
  const budget=15000
  if(Buffer.byteLength(JSON.stringify(rows))<=budget) return rows
  const groups=new Map(),items=[]
  for(const row of rows){
    const group=row.service||row.id
    const rank=groups.get(group)||0
    groups.set(group,rank+1)
    items.push({row,rank})
  }
  let remaining=budget-2
  const result=[]
  for(const {row} of items.sort((a,b)=>a.rank-b.rank)){
    let size=Buffer.byteLength(JSON.stringify(row))
    if(size+1>remaining && row.options){
      delete row.options
      size=Buffer.byteLength(JSON.stringify(row))
    }
    if(size+1>remaining) continue
    remaining-=size+1
    result.push(row)
  }
  return result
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
  chatInventory(target){
    const host=this.hosts.get(target)
    if(host?.chat && host.until>Date.now() && host.device===this.hub.clipOwner(target) && validMachine(host.device))
      return {...host.view,instance:host.instance}
  }
  // An idle host can wait for a cue instead of waiting for the next periodic
  // snapshot. This carries no task data and never marks a job as delivered.
  watch(target,{instance,revision},signal){
    const host=this.hosts.get(target)
    requireThat(host?.chat && host.instance===instance && this.inventory(target).revision===revision,409,stale)
    if([...host.jobs.values()].some(job=>!job.sent)) return {ready:true}
    if(signal?.aborted || host.wake) return {ready:false}
    // Leave relay capacity available for other accounts, chats and receipts.
    if(host.device.cloudPin && [...this.hosts.values()].filter(h=>h.device.cloudPin && h.wake).length>=8)
      return {ready:false}
    return new Promise(resolve=>{
      const cancel=()=>host.wake?.(false)
      const timer=setTimeout(cancel,13000)
      timer.unref()
      host.wake=ready=>{
        delete host.wake
        clearTimeout(timer)
        signal?.removeEventListener('abort',cancel)
        resolve({ready})
      }
      signal?.addEventListener('abort',cancel,{once:true})
    })
  }
  close(){
    for(const [target,host] of this.hosts) this.expire(target,host)
  }
  expire(target,host){
    if(this.hosts.get(target)!==host) return
    this.hosts.delete(target)
    clearTimeout(host.timer)
    host.wake?.(false)
    for(const job of host.jobs.values()) job.end()
  }
  remove(target){
    const host=this.hosts.get(target)
    if(host) this.expire(target,host)
  }
  poll(target,{instance,revision,providers,defaultProvider,done,update,chatV1}){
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
      const chat=chatV1===true
      const list=publicList(providers,chat)
      requireThat(list.some(p=>p.id===defaultProvider),400,'Choose a default provider.')
      host={device,instance,chat,view:{providers:list,defaultProvider,revision},jobs:new Map()}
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
    return {active:[...host.jobs.keys()],...(host.chat && !host.jobs.size?{watch:true}:{}),
      ...(next?{task:next.task}:{}),...(answers.length?{answers}:{})}
  }
  run({target,providerRevision,id,chat,options},brief,signal,{ask,progress,context}={}){
    const view=this.inventory(target),host=this.hosts.get(target)
    requireThat((!chat || host.chat) && view.revision===providerRevision && view.providers.some(p=>p.id===id),409,stale)
    signal.throwIfAborted()
    const task={id:randomUUID(),provider:id,brief,revision:providerRevision,...(chat?{chat:true,options,context}:{})}
    return new Promise((resolve,reject)=>{
      let question,last
      const update=({prompt,review,round,stage})=>{
        // Never copy step text from the peer. Rebuild progress from known
        // stages and a counter so a receipt cannot masquerade as a prompt.
        const number=Number.isSafeInteger(round) && round>0?round:0
        const status=review?'Review the request on the paired machine':
          stage==='planning' && number?'Planning step '+number:stage==='using'?'Using a native tool':
          stage==='reviewing'?'Reviewing tool results':'Running the selected agent'
        const key=status+':'+number
        if(last!==key){
          last=key
          progress?.(status,number)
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
      host.wake?.(true)
    })
  }
}

// The receiving computer resolves the provider and its preferences locally.
// Chat context is bounded and sent only to an explicitly selected chat host.
export class GoalHost {
  constructor(hub,wake){
    this.hub=hub
    this.wake=wake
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
    this.watching=null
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
      const chat=task.chat===true
      const request=chat?validateOptions(choice.options,task.options):undefined
      requireThat(!request?.permissions || Object.keys(request.permissions).every(key=>key==='default'),400,'Check this permission.')
      // An omitted permission must inherit the destination's chat policy
      // even if only model and effort were supplied by the coordinator.
      const options=request && chatOptions(choice.options,{...request,permission:request.permissions?.default})
      // Local IDs never come from the coordinator. No remote session can
      // append to, read or stop an unrelated chat, even on a repeated ID.
      const chatId=randomUUID(),turnId=randomUUID()
      const run=hub.sessions.ask(baseId,{target:baseId,text:task.brief,agent:true,background:true,modelFirst:true,
        chatId,turnId,...(chat?{context:task.context}:{})},undefined,undefined,undefined,
        {id:choice.id,name:choice.name,external:choice.external,target:baseId,revision:hub.agent.revision,
          providerRevision:view.revision,paired:true,...(chat?{chat:true,options}:{})})
      entry.row=hub.sessions.rows.find(r=>r.self===baseId && r.turnId===turnId)
      await run
      if(!entry.row) entry.failed=true
    }catch{entry.failed=true}
  }
  receipt(){
    for(const [id,{row,failed}] of this.tasks){
      if(failed || !row) return {id,failed:true,reply:'The paired machine could not start this task.'}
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
    const stage=row.detail?.startsWith('Planning step ')?'planning':
      row.detail==='Using a native tool'?'using':row.detail==='Reviewing tool results'?'reviewing':undefined
    return {id,prompt,review:!prompt && !!(handoff || row.agent?.pending),stage,round:row.agent?.rounds}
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
      const view=await agent.chatProviders(baseId,baseId)
      if(!current() || revision!==agent.revision) return
      this.cached={revision,catalog:agent.cache,view}
    }
    const {view}=this.cached
    if(!current() || !view.defaultProvider) return
    const publish=this.advertised!==view.revision
    const data={op:'machinePoll',instance,revision:view.revision}
    if(publish){
      const providers=advertisedProviders(view)
      Object.assign(data,{providers,defaultProvider:view.defaultProvider,chatV1:true})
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
    if(response.task && response.active.includes(response.task.id)){
      await this.receive(response.task,view)
      if(current()) this.wake?.()
    }
    if(response.watch && !this.watching && this.wake && current()){
      const wait=link.call('agent',{op:'machineWatch',instance,revision:view.revision})
      this.watching=wait
      wait.then(result=>{
        if(this.watching===wait && result.ready && current() && revision===agent.revision) this.wake()
      }).catch(()=>{}).finally(()=>{
        if(this.watching===wait) this.watching=null
      })
    }
  }
}
