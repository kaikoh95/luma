// Paired desktops pull individual, owner-created tasks over their existing
// authenticated link. A task is delivered once. A lost reply never reruns it.
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {browserInfo} from './agent-browser.js'
import {Problem,requireThat} from './core.js'
import {noteWriter,previewNote} from './note-writing.js'
import {runUsage} from './metrics.js'
import {execution} from '../web/usage-report.js'
import {chatOptions,validateOptions} from './cli-preferences.js'
import {browserReview,planningPreview,currentSurface,reviewProof,PairedSurface,serveSurface} from './paired-browser.js'
import {validNativeStep} from './agent-handoffs.js'

const lease=35000
const stale='This machine’s provider changed or disconnected. Check its progress before trying again.'
const uuid=id=>typeof id==='string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
const label=value=>typeof value==='string' && value.trim() && value.length<=256 && !/[\p{C}]/u.test(value)
const validMachine=d=>d?.accountId==='owner' && !d.shared && ['macos','windows','linux'].includes(d.platform)
const optionID=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)
const ids=list=>Array.isArray(list)?list.filter(optionID).slice(0,80):[]

// THE PAGED INVENTORY and a reasoning call over the link (Contracts 5.8, 5.9).
// Both stand behind hub.providerLink, which only a started engine sets.
const bytes=value=>Buffer.byteLength(JSON.stringify(value))
const pageBytes=14000,pollBytes=16000,thoughtBytes=13000,maxPages=40,maxRows=400
const refusals=new Set(['limited','signed_out','too_large','too_long','tool_refused','invalid_answer','unavailable','unsupported'])
const refusal=code=>({type:'refused',code,retryAfter:null})
const lost=call=>({v:1,call,events:[{type:'lost'}]})

// Whole rows only. A row that fills more than a page by itself is left out.
function paginate({revision,routes}){
  const base=bytes({revision,index:9999,of:9999,routes:[]})
  const pages=[[]]
  let size=base
  for(const route of routes){
    const length=bytes(route)+1
    if(base+length>pageBytes) continue
    if(size+length>pageBytes){
      pages.push([])
      size=base
    }
    pages.at(-1).push(route)
    size+=length
  }
  return pages.map((routes,index)=>({revision,index,of:pages.length,routes}))
}

// A paired host is another machine's word: every field of a row is checked.
const text=value=>typeof value==='string' && value.length<=256 && !/\p{C}/u.test(value) &&
  // no path and no address
  !/:\/\/|^(?:[/\\~.]|[A-Za-z]:[/\\])|(?:^|\s)~?\/[^\s/]+\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|\blocalhost\b|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}:\d{2,5}\b/i.test(value)
const word=value=>text(value) && value.length>0
const orNone=check=>value=>value===undefined || value===null || check(value)
const oneOf=(...allowed)=>value=>allowed.includes(value)
const listOf=check=>value=>Array.isArray(value) && value.length<=80 && value.every(check)
const bool=value=>typeof value==='boolean'
const fourValued=oneOf('yes','no','unknown')
const takes=['images','audio','tools','schema']
const rowFields={provider:optionID,type:oneOf('api','cli','local'),model:word,effort:orNone(optionID),
  efforts:orNone(listOf(optionID)),holds:listOf(oneOf('reasoning-only','machine-run')),permissions:listOf(optionID),
  takes:value=>value && Object.keys(value).length===takes.length && takes.every(key=>bool(value[key])),
  context:value=>Number.isSafeInteger(value) && value>0,cap:oneOf('enforced','bounded','metered'),
  bridge:bool,relaysPrompts:bool,reportedMode:orNone(word),revision:word,found:fourValued,ready:fourValued,
  available:fourValued,reason:orNone(text),to:orNone(word)}
const goodRow=row=>!!row && typeof row==='object' && !Array.isArray(row) &&
  Object.keys(row).every(key=>Object.hasOwn(rowFields,key)) &&
  Object.entries(rowFields).every(([key,check])=>check(row[key]))

// Returns what to answer the poll with, and hands the rows on once all are here.
function takePage(link,target,host,page){
  const {revision,index,of,routes}=page||{}
  if(!word(revision) || !Number.isSafeInteger(of) || of<1 || !Number.isSafeInteger(index) || index<0 ||
    index>=of || !Array.isArray(routes)) return
  // Index 0 starts over, as does another revision: what was there is dropped.
  if(!index || host.pages?.revision!==revision || host.pages.of!==of) host.pages={revision,of,got:new Map()}
  const {got}=host.pages,wanted=Math.min(of,maxPages)
  if(index<wanted) got.set(index,routes)
  let next=0
  while(next<wanted && got.has(next)) next++
  if(next<wanted) return {revision,next}
  if(!host.pages.done){
    host.pages.done=true
    const all=Array.from({length:wanted},(_,i)=>got.get(i)).flat()
    try{link.advert(target,{revision,complete:of<=maxPages && all.length<=maxRows,routes:all.slice(0,maxRows).filter(goodRow)})}
    catch{ /* The catalogue's trouble never stops today's tasks. */ }
  }
  return {revision,next:null}
}

// THOUGHT in at most 13,000 bytes. A delta is left out where the reply has the text.
function fitThought(thought,call){
  if(!Array.isArray(thought?.events)) return lost(call)
  const whole=thought.events.some(event=>event?.type==='reply')
  const fit={v:1,call,events:thought.events.filter(event=>!whole || event?.type!=='delta')}
  if(bytes(fit)<=thoughtBytes) return fit
  if(!whole) fit.events=fit.events.filter(event=>event?.type!=='delta')
  if(bytes(fit)<=thoughtBytes) return fit
  return {v:1,call,events:[...fit.events.filter(event=>event?.type==='usage').slice(-1),refusal('too_large')]}
}

// Only carry a bounded request. The coordinator resolves the device name.
// Neither a browser review nor a generic question can answer a native step.
function nativeReview(h){
  if(!uuid(h?.id) || h.nativeStep!==true) return
  const {kind,message,action}=h
  const request={nativeStep:true,kind,message,...(action!==undefined?{action}:{})}
  if(validNativeStep(request)) return {id:h.id,...request}
}

// Never forward arbitrary machine configuration, commands, paths or arguments.
function displayOptions(options){
  const {model,effort,byModel,customModel,permissions,defaultPermission}=options
  const modes=Array.isArray(options.permissionModes)?options.permissionModes.filter(mode=>
    optionID(mode?.id) && label(mode.label)).map(({id,label})=>({id,label})):[]
  const allowed=id=>modes.some(mode=>mode.id===id)
  const models=ids(options.models),efforts=ids(options.efforts)
  // Only display hints cross the link. An empty choice is resolved again
  // by the machine at execution time, never by the requesting browser.
  const defaults=execution(options.cliDefaults)
  const cliDefaults={}
  if(optionID(defaults?.model)) cliDefaults.model=defaults.model
  if(defaults?.effort) cliDefaults.effort=defaults.effort
  if(allowed(defaults?.permission)) cliDefaults.permission=defaults.permission
  return {models,efforts,model:optionID(model)?model:'',effort:optionID(effort)?effort:'',customModel:customModel===true,
    ...(Object.keys(cliDefaults).length?{cliDefaults}:{}),
    byModel:Object.fromEntries(models.filter(id=>Object.hasOwn(byModel||{},id)).map(id=>[id,ids(byModel[id])])),
    ...(modes.length?{permissionModes:modes,defaultPermission:allowed(defaultPermission)?defaultPermission:undefined,
      permissions:Object.fromEntries(['default','chat'].filter(key=>allowed(permissions?.[key])).map(key=>[key,permissions[key]]))}:{})}
}
function publicList(providers,chat){
  requireThat(Array.isArray(providers) && providers.every(p=>label(p?.id) && label(p.name) &&
    typeof p.external==='boolean') && new Set(providers.map(p=>p.id)).size===providers.length,400,'Check the provider list.')
  return providers.map(({id,name,external,kind,options,service,serviceName,noteRevision})=>({id,name,external,
    ...(chat && uuid(noteRevision)?{noteRevision}:{}),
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
      validMachine(host.device),409,'Check Luma intelligence on the paired machine and reconnect it.')
    return host.view
  }
  chatInventory(target){
    const host=this.hosts.get(target)
    if(host?.chat && host.until>Date.now() && host.device===this.hub.clipOwner(target) && validMachine(host.device))
      return {...host.view,instance:host.instance,...(host.browserInfo?{browserInfo:host.browserInfo}:{}),...(host.browserStart?{browserStart:true}:{}),...(host.browserInline?{browserInline:true}:{})}
  }
  noteInventory(target){
    const view=this.chatInventory(target)
    if(view) return {...view,providers:this.hosts.get(target).writers}
  }
  // An idle host can wait for a cue instead of waiting for the next periodic
  // snapshot. This carries no task data and never marks a job as delivered.
  watch(target,{instance,revision},signal){
    const host=this.hosts.get(target)
    requireThat(host?.chat && host.instance===instance && this.inventory(target).revision===revision,409,stale)
    if(host.ready || [...host.jobs.values()].some(job=>!job.sent)) return {ready:true}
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
  poll(target,{instance,revision,providers,defaultProvider,done,update,chatV1,nativeV1,coordinatorV1,browserV1,browserStartV1,browserInlineV1,browserReturnV1,browserInfoV1,surface,inventoryV1,thinkV1}){
    const device=this.hub.clipOwner(target)
    requireThat(target!==baseId && validMachine(device),403,'Only a paired owner desktop can host goals.')
    let host=this.hosts.get(target)
    if(host && (host.device!==device || host.instance!==instance || host.view.revision!==revision || host.until<=Date.now())){
      this.expire(target,host)
      host=null
    }
    if(!revision) return {active:[]}
    requireThat(uuid(instance) && typeof revision==='string' && /^[a-f0-9]{64}$/.test(revision),400,'Check machine settings.')
    const chat=chatV1===true
    const list=providers && publicList(providers,chat)
    if(!host){
      if(!list) return {refresh:true,active:[]}
      requireThat(list.some(p=>p.id===defaultProvider),400,'Choose a default provider.')
      const browser=chat && browserV1===true
      const browserStart=browser && browserStartV1===true
      const browserInline=browserStart && browserInlineV1===true
      host={device,instance,chat,native:chat && nativeV1===true,coordinator:chat && coordinatorV1===true,browser,browserStart,browserInline,browserReturn:browserInline && browserReturnV1===true,
        view:{providers:list.map(({noteRevision,...p})=>p),defaultProvider,revision},jobs:new Map()}
      this.hosts.set(target,host)
    }
    // Browser names are display metadata, never launch instructions or
    // part of the provider revision. A default change leaves open tabs alone.
    if(host.chat){
      const info=browserInfo(browserInfoV1)
      if(info) host.browserInfo=info
      else if(browserInfoV1!==undefined || list) delete host.browserInfo
    }
    // A rescan retires note consent even when the chat catalog is identical.
    // Keep its revision separate so refreshing Notes cannot interrupt a chat.
    if(list){
      host.writers=list.filter(p=>p.noteRevision && host.view.providers.some(q=>
        p.id===q.id && p.kind===q.kind && p.name===q.name && p.external===q.external))
      for(const job of host.jobs.values()){
        const writer=job.task.notesV1
        if(writer && !host.writers.some(p=>p.id===writer.provider && p.noteRevision===writer.revision)) job.end()
      }
    }
    clearTimeout(host.timer)
    host.until=Date.now()+lease
    host.timer=setTimeout(()=>this.expire(target,host),lease)
    host.timer.unref()
    const link=this.hub.providerLink
    let answer
    if(link && inventoryV1!==undefined){
      if(thinkV1===true) host.think=true
      answer=takePage(link,target,host,inventoryV1)
    }
    try{link?.seen(target)}catch{ /* As above. */ }
    const job=done && host.jobs.get(done.id)
    let retained
    if(job?.think){
      if(link && job.sent && done.thoughtV1) job.end(done.thoughtV1)
    }else if(job?.sent && typeof done.reply==='string' && done.reply.trim()){
      if(done.failed===false && job.task.browserReturnV1 && typeof done.browserOrigin==='string' && done.browserOrigin.length<=300)
        retained={origin:done.browserOrigin,instance,previous:done.id}
      const note=!!job.task.notesV1
      const noteError=note && done.failed!==false && [413,429].includes(done.noteError)?done.noteError:undefined
      const coordinatorAction=job.task.coordinatorV1 && done.failed===false?done.coordinatorAction:undefined
      job.end({reply:note?done.reply:done.reply.slice(0,10000),failed:done.failed!==false,
        usage:runUsage(done.usage),execution:execution(done.execution),retained,...(noteError?{noteError}:{}),
        ...(coordinatorAction?{coordinatorAction}:{})})
    }
    const running=update && host.jobs.get(update.id)
    if(running?.sent){
      try{running.update(update)}catch{running.end()}
    }
    if(surface) host.jobs.get(surface.id)?.surface?.finish(surface)
    const next=[...host.jobs.values()].find(j=>!j.sent)
    if(next){
      next.sent=true
      next.lease?.()
    }
    const answers=[],queries=[]
    let watch=host.chat && !host.jobs.size
    for(const job of host.jobs.values()){
      if(job.task.browserV1 || job.task.nativeV1) watch=true
      if(job.answer){
        answers.push(job.answer)
        // Do not retry an approval or handback. If the host could not
        // apply it, its next poll presents a fresh request to the owner.
        if(job.answer.proof || job.answer.decision==='takeover') job.consumed()
      }
      const query=job.surface?.take()
      if(query) queries.push(query)
    }
    host.ready=false
    return {active:[...host.jobs.keys()],...(watch?{watch:true}:{}),...(retained?{returnTab:retained.previous}:{}),
      ...(next?{task:next.task}:{}),...(answers.length?{answers}:{}),...(queries.length?{queries}:{}),
      ...(answer?{inventoryV1:answer}:{})}
  }
  // One reasoning call on a paired machine, delivered once. The call has its own
  // lease, which the host renews while it holds the call, so a lost reply ends it.
  think(target,input,signal){
    const fail=(code,message=code)=>Promise.reject(Object.assign(new Error(message),{code}))
    if(signal?.aborted) return Promise.reject(signal.reason)
    const host=this.hosts.get(target)
    if(!this.hub.providerLink || !host || host.until<=Date.now() || host.device!==this.hub.clipOwner(target) ||
      !validMachine(host.device)) return fail('unavailable')
    if(!host.think) return fail('unsupported','Update Luma on '+(host.device.name||'that machine'))
    return new Promise((resolve,reject)=>{
      const task={id:randomUUID(),thinkV1:input}
      let timer
      const end=thought=>{
        clearTimeout(timer)
        signal?.removeEventListener('abort',stop)
        host.jobs.delete(task.id)
        if(!thought && job.sent){
          host.ready=true
          host.wake?.(true)
        }
        if(signal?.aborted) reject(signal.reason)
        else resolve(thought?.v===1 && thought.call===input.call && bytes(thought)<=thoughtBytes?thought:lost(input.call))
      }
      const stop=()=>end()
      const renew=()=>{
        clearTimeout(timer)
        timer=setTimeout(stop,lease)
        timer.unref()
      }
      const job={task,think:true,sent:false,end,lease:renew,update:renew}
      signal?.addEventListener('abort',stop,{once:true})
      host.jobs.set(task.id,job)
      host.wake?.(true)
    })
  }
  run({target,providerRevision,id,chat,options,notesV1},brief,signal,{ask,native,progress,usage,context,universe,browser,offer,browserStart,browserOnly,returnBrowser,held,coordinator}={}){
    const view=this.inventory(target),host=this.hosts.get(target)
    const choice=view.providers.find(p=>p.id===id)
    requireThat((!chat || host.chat) && view.revision===providerRevision && choice,409,stale)
    if(notesV1) requireThat(host.chat && !chat && !browser && host.writers.some(p=>
      p.id===id && p.noteRevision && p.noteRevision===notesV1.revision),409,stale)
    signal.throwIfAborted()
    if(browserStart) requireThat(chat && host.browserStart && browser && (!browserOnly || host.browserInline),409,stale)
    const keep=returnBrowser && host.browserReturn && browser && chat
    if(held) requireThat(keep && browserOnly && uuid(held.previous) && held.instance===host.instance &&
      browserStart===held.origin+'/',409,stale)
    const task={id:randomUUID(),provider:id,brief,revision:providerRevision,...(notesV1?{notesV1}:{}),...(browserStart?{browserStart}:{}),...(browserOnly?{browserOnly:true}:{}),...(chat?{chat:true,options,context}:{}),...(universe?.length?{universe}:{}),
      ...(keep?{browserReturnV1:true}:{}),...(held?{returnTab:held.previous}:{}),
      ...(chat && host.coordinator && coordinator && !browserStart && !browserOnly?{coordinatorV1:true}:{}),
      ...(chat && host.native && native && choice.kind==='worker' && !browserStart && !browserOnly?{nativeV1:true}:{}),
      ...(chat && host.browser && browser?{browserV1:true,browserPreviewV1:true}:{})}
    return new Promise((resolve,reject)=>{
      let question,last,control
      // A decision may arrive just before the next watch is armed.
      // Keep a cue until the next poll has claimed the pending work.
      const cue=()=>{
        if(!(task.browserV1 || task.nativeV1) || this.hosts.get(target)!==host) return
        host.ready=true
        host.wake?.(true)
      }
      const update=({prompt,review,round,stage,browser:proposal,native:step,tab,execution:settings,usage:counts})=>{
        const request=step===undefined?task.browserV1 && !prompt && browserReview(proposal,task.browserPreviewV1):
          task.nativeV1 && !prompt && !proposal && !tab && nativeReview(step)
        if(step!==undefined) requireThat(request,409,stale)
        // Never copy step text from the peer. Rebuild progress from known
        // stages and a counter so a receipt cannot masquerade as a prompt.
        const number=Number.isSafeInteger(round) && round>0?round:0
        const status=request?.nativeStep?'Review the machine request in chat':
          request?'Review the browser request in chat':review?'Review the request on the paired machine':
          stage==='planning' && number?'Planning step '+number:stage==='using'?'Using a native tool':
          stage==='reviewing'?'Reviewing tool results':'Running the selected agent'
        const snapshot=execution(settings)
        if(counts) usage?.(counts,snapshot)
        const key=status+':'+number+':'+JSON.stringify(snapshot)
        if(last!==key){
          last=key
          progress?.(status,number,snapshot)
        }
        // Older hosts and local-only actions keep the destination review.
        // Bind each mirrored request to the exact immutable proposal.
        const handoff=request || prompt,proof=request?reviewProof(task.id,request):undefined
        if(question && question.id===handoff?.id){
          requireThat(question.proof===proof,409,stale)
          return
        }
        if(question) consumed()
        const available=!handoff && task.browserV1 && offer && uuid(tab?.id) &&
          typeof tab.tab==='string' && /^b[1-9]\d{0,7}$/.test(tab.tab) && ['background','visible'].includes(tab.browserMode)
        const frame=available && task.browserPreviewV1 && planningPreview(tab)
        if(control && (!available || control.id!==tab.id || control.frames!==!!frame)) consumed()
        if(available && !control){
          const {id}=tab
          const controller=new AbortController()
          const surface=frame && (job.surface=new PairedSurface(task.id,frame,controller.signal,cue))
          const release=offer(tab,()=>{
            if(control?.id===id && host.jobs.get(task.id)===job){
              job.answer={id:task.id,handoffId:id,decision:'takeover'}
              cue()
            }
          },surface?()=>surface.read({op:'inspect'}):undefined)
          control={id,frames:!!frame,release(){controller.abort();release()}}
        }
        if(!request && (!ask || !uuid(prompt?.id) || typeof prompt.message!=='string')) return
        const controller=new AbortController()
        question={id:handoff.id,controller,proof}
        const respond=result=>{
          if(controller.signal.aborted) return
          job.answer={id:task.id,handoffId:handoff.id,...(proof?{proof}:{}),...result}
          cue()
        }
        const decline=()=>respond({decision:'decline'})
        if(request){
          const {id:remoteId,...details}=request
          if(request.canPreview || request.kind==='browser' && request.canControl){
            const surface=job.surface=new PairedSurface(task.id,request,controller.signal,cue)
            if(request.canPreview) details.preview=()=>surface.read({op:'inspect'})
            else details.surface=input=>surface.read(input)
          }
          const present=request.nativeStep?native:browser
          present(details,controller.signal).then(respond,decline)
        }else ask(prompt.message,controller.signal).then(respond,decline)
      }
      const consumed=()=>{
        control?.release()
        question?.controller.abort()
        control=question=job.answer=job.surface=undefined
      }
      const end=result=>{
        consumed()
        signal.removeEventListener('abort',stop)
        host.jobs.delete(task.id)
        if(!result && job.sent) cue()
        if(result) resolve(result)
        else reject(new Problem(409,stale))
      }
      const stop=()=>end()
      signal.addEventListener('abort',stop,{once:true})
      const job={task,sent:false,end,update,consumed}
      host.jobs.set(task.id,job)
      host.wake?.(true)
    })
  }
}

// The receiving computer resolves the provider and its preferences locally.
// Chat context is bounded and sent only to an explicitly selected chat host.
export class GoalHost {
  // A completed job cannot outlive its paired link. Hold its disposable
  // tab only until the coordinator claims it for a new manual session.
  #returning=new Map()
  #drop(id){
    const pending=this.#returning.get(id)
    if(!pending) return
    clearTimeout(pending.timer)
    this.#returning.delete(id)
    void pending.held.close().catch(()=>{})
  }
  constructor(hub,wake){
    this.hub=hub
    this.wake=wake
    this.tasks=new Map()
    this.instance=randomUUID()
  }
  stop(id){
    const entry=this.tasks.get(id),row=entry?.row
    entry?.thinking?.abort()
    entry?.writer?.abort()
    entry?.read?.controller.abort()
    if(entry?.held) void entry.held.close().catch(()=>{})
    if(row && this.hub.sessions.active.has(row)) this.hub.sessions.stop(row)
    this.tasks.delete(id)
  }
  disconnect(){
    clearTimeout(this.timer)
    for(const id of this.tasks.keys()) this.stop(id)
    for(const id of this.#returning.keys()) this.#drop(id)
    this.advertised=null
    this.cached=null
    this.watching=null
    this.paging=null
    this.instance=randomUUID()
  }
  // A reasoning call of the coordinator. It goes to the provider link alone:
  // no turn, tool, handoff or machine run starts here.
  think({id,thinkV1:input}){
    const link=this.hub.providerLink
    if(!link || !uuid(id) || this.tasks.has(id) || typeof input?.call!=='string') return
    const entry={thinking:new AbortController()}
    this.tasks.set(id,entry)
    const settle=thought=>{
      entry.thought=fitThought(thought,input.call)
      if(this.tasks.get(id)===entry) this.wake?.()
    }
    const refuse=code=>({events:[refusals.has(code)?refusal(code):{type:'lost'}]})
    if(input.v!==1 || bytes(input)>thoughtBytes) return settle(refuse('unsupported'))
    Promise.resolve().then(()=>link.think(input,entry.thinking.signal))
      .then(settle,error=>settle(refuse(error?.code)))
  }
  async receive(task,view){
    const {hub}=this
    if(!uuid(task?.id) || this.tasks.has(task.id) || this.#returning.has(task.id) || task.revision!==view.revision) return
    const choice=view.providers.find(p=>p.id===task.provider)
    const entry={}
    let held
    this.tasks.set(task.id,entry)
    try{
      requireThat(choice && typeof task.brief==='string',400,'Check the task.')
      const chat=task.chat===true
      const universe=task.universe
      if(universe!==undefined)
        requireThat((chat || task.notesV1) && Array.isArray(universe) && Buffer.byteLength(JSON.stringify(universe))<=24000 &&
          universe.length<=32 && universe.every(value=>value && typeof value.title==='string' && typeof value.text==='string' &&
            typeof value.instruction==='boolean' && typeof value.id==='string' && value.id.length<=36),400,stale)
      if(task.notesV1){
        // Keep the poll loop free for cancellations. A note job never
        // creates a chat, invokes a planner or receives any tools.
        const writer=task.notesV1
        requireThat(!task.chat && !task.browserV1 && !task.brief && writer.provider===choice.id &&
          !Object.hasOwn(writer,'target') && writer.op==='insights',400,stale)
        entry.writer=new AbortController()
        const report={id:randomUUID(),signal:entry.writer.signal,universe:universe||[]}
        previewNote(hub,baseId,writer,hub.agent.metrics,report).then(({text})=>{
          requireThat(Buffer.byteLength(JSON.stringify(text))<=13000,413,stale)
          entry.preview={reply:text,failed:false}
        }).catch(error=>{
          entry.preview={reply:'The writing preview could not finish.',failed:true,
            ...([413,429].includes(error?.status)?{noteError:error.status}:{})}
        }).finally(()=>{
          entry.preview.usage=runUsage(report.usage)
          entry.preview.execution=execution(report.execution)
          if(this.tasks.get(task.id)===entry) this.wake?.()
        })
        return
      }
      const coordinator=chat && task.coordinatorV1===true && !task.browserStart && !task.browserOnly
      entry.native=chat && task.nativeV1===true && choice.kind==='worker' && !task.browserStart && !task.browserOnly
      entry.browser=chat && task.browserV1===true
      entry.browserPreview=entry.browser && task.browserPreviewV1===true
      if(task.browserStart!==undefined) requireThat(entry.browser && view.browserStart===true && (!task.browserOnly || view.browserInline===true),409,stale)
      const request=chat?validateOptions(choice.options,task.options):undefined
      requireThat(!request?.permissions || Object.keys(request.permissions).every(key=>key==='default'),400,'Check this permission.')
      // An omitted permission must inherit the destination's chat policy
      // even if only model and effort were supplied by the coordinator.
      const options=request && chatOptions(choice.options,{...request,permission:request.permissions?.default})
      // Local IDs never come from the coordinator. No remote session can
      // append to, read or stop an unrelated chat, even on a repeated ID.
      const chatId=randomUUID(),turnId=randomUUID()
      const keep=entry.browser && view.browserInline && task.browserReturnV1===true
      if(task.returnTab!==undefined){
        const pending=this.#returning.get(task.returnTab)
        requireThat(keep && pending && pending.provider===choice.id && pending.revision===task.revision &&
          task.browserOnly===true && task.browserStart===pending.held.origin+'/',409,stale)
        clearTimeout(pending.timer)
        this.#returning.delete(task.returnTab)
        held=pending.held
      }
      const offer=tab=>{
        if(this.tasks.get(task.id)!==entry) void tab.close().catch(()=>{})
        else entry.held=tab
      }
      const run=hub.sessions.ask(baseId,{target:baseId,text:task.brief,agent:true,background:true,modelFirst:true,
        chatId,turnId,browserStart:task.browserStart,browserOnly:task.browserOnly,...(chat?{context:task.context}:{})},undefined,undefined,undefined,
        {id:choice.id,name:choice.name,external:choice.external,target:baseId,revision:hub.agent.revision,
          providerRevision:view.revision,paired:true,...(coordinator?{coordinatorV1:true,outcomeV1:true}:{}),...(universe?{universe}:{}),
          ...(entry.native?{nativeV1:true}:{}),...(chat?{chat:true,options}:{})},keep?{held,offer}:undefined)
      entry.row=hub.sessions.liveRows.find(r=>r.self===baseId && r.turnId===turnId)
      const result=await run
      if(coordinator && result?.coordinatorAction) entry.coordinatorAction=result.coordinatorAction
      if(!entry.row) entry.failed=true
    }catch{
      entry.failed=true
      if(held && !held.claimed) void held.close().catch(()=>{})
    }
  }
  receipt(){
    for(const [id,{row,failed,held,writer,preview,coordinatorAction,thinking,thought}] of this.tasks){
      if(thinking){
        if(thought) return {id,thoughtV1:thought}
        continue
      }
      if(writer){
        if(preview) return {id,...preview}
        continue
      }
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
      return {id,reply,failed:session.state!=='complete',...(held?{browserOrigin:held.origin}:{}),
        ...(coordinatorAction?{coordinatorAction}:{}),
        usage:runUsage(row.agent?.usage),execution:execution(row.agent?.execution)}
    }
  }
  update(){
    const active=[...this.tasks]
    if(!active.length) return
    const [id,entry]=active[(this.cursor=(this.cursor||0)+1)%active.length],{row}=entry
    // Naming the call renews its lease on the coordinator.
    if(entry.thinking) return {id}
    if(!row) return
    const {sessions}=this.hub
    const handoff=sessions.handoffs.view(row,true)
    const native=entry.native && nativeReview(handoff)
    const prompt=handoff?.kind==='question' && !handoff.nativeStep?{id:handoff.id,message:handoff.message}:undefined
    const browser=entry.browser && !handoff?.nativeStep && browserReview(handoff,entry.browserPreview)
    const tab=entry.browser && !handoff && sessions.handoffs.browserControl(row)
    entry.offer=tab?.id
    const surface=native || browser || entry.browserPreview && planningPreview(tab)
    entry.proof=surface?reviewProof(id,surface):undefined
    if(entry.read && entry.read.proof!==entry.proof){
      entry.read.controller.abort()
      delete entry.read
    }
    const stage=row.detail?.startsWith('Planning step ')?'planning':
      row.detail==='Using a native tool'?'using':row.detail==='Reviewing tool results'?'reviewing':undefined
    return {id,prompt,...(native?{native}:{}),...(browser?{browser}:{}),...(tab?{tab}:{}),review:!prompt && !!(handoff || row.agent?.pending),stage,
      round:row.agent?.rounds,execution:execution(row.agent?.execution),usage:runUsage(row.agent?.usage)}
  }
  // A waiting page goes before an update, and after a page one update goes first.
  load(data){
    let table
    try{table=this.hub.providerLink?.rows()}catch{ /* Today's tasks go on. */ }
    if(table && this.paging?.revision!==table.revision)
      this.paging={revision:table.revision,pages:paginate(table),next:0,after:false}
    const paging=table?this.paging:null
    const due=!!paging && paging.next!==null
    const update=!due || paging.after?this.update():undefined
    const page=due && !update
    if(paging) paging.after=page
    if(page) Object.assign(data,{inventoryV1:paging.pages[paging.next],thinkV1:true})
    else data.update=update
  }
  respond(answers){
    if(!Array.isArray(answers)) return
    const {handoffs}=this.hub.sessions
    for(const reply of answers){
      const entry=this.tasks.get(reply?.id),row=entry?.row
      if(!row) continue
      const handoff=handoffs.view(row,true)
      const {handoffId,decision,answer,browserMode,proof}=reply
      if(!handoff && entry.browser && decision==='takeover' && entry.offer===handoffId &&
          handoffs.browserControl(row)?.id===handoffId){
        try{handoffs.respond(row,{handoffId,decision})}catch{ /* The planning interval ended. */ }
        continue
      }
      if(!handoff || handoff.id!==handoffId) continue
      let result
      if(handoff.nativeStep){
        const request=entry.native && nativeReview(handoff)
        if(!request || proof!==entry.proof || proof!==reviewProof(reply.id,request) ||
          (decision!=='decline' && decision!==({manual:'continue',approval:'approve',question:'answer'})[request.kind]) ||
          !Object.keys(reply).every(key=>['id','handoffId','proof','decision'].includes(key) || key==='answer' && decision==='answer')) continue
        result={handoffId,decision,...(decision==='answer'?{answer}:{})}
      }else if(handoff.kind==='question'){
        if(decision!=='answer' && decision!=='decline') continue
        result={handoffId,decision,...(decision==='answer'?{answer}:{})}
      }else{
        const prompt=entry.browser && browserReview(handoff,entry.browserPreview)
        if(!prompt || proof!==entry.proof || proof!==reviewProof(reply.id,prompt) ||
          !['approve','continue','takeover','decline'].includes(decision)) continue
        result={handoffId,decision,...(browserMode!==undefined?{browserMode}:{})}
      }
      try{handoffs.respond(row,result)}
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
    if(this.cached?.revision!==revision || this.cached.catalog!==agent.cache || this.cached.think!==this.hub.think){
      const view=await agent.chatProviders(baseId,baseId)
      if(!current() || revision!==agent.revision) return
      this.cached={revision,catalog:agent.cache,think:this.hub.think,view}
    }
    const {view}=this.cached
    if(!current() || !view.defaultProvider) return
    const publish=this.advertised!==view
    const data={op:'machinePoll',instance,revision:view.revision}
    const info=await agent.browser?.refresh?.() || agent.browser?.info?.()
    if(!current()) return
    if(info) data.browserInfoV1=info
    let read
    if(publish){
      const writers=agent.metrics && this.hub.ai?noteWriter(this.hub,baseId).providers:[]
      const providers=advertisedProviders({...view,providers:view.providers.map(p=>{
        const match=writers?.find(w=>w.id===p.id && w.name===p.name && w.external===p.external && w.kind===p.kind)
        return match?{...p,noteRevision:match.revision}:p
      })})
      Object.assign(data,{providers,defaultProvider:view.defaultProvider,chatV1:true,nativeV1:true,coordinatorV1:true,browserV1:true,
        ...(view.browserStart?{browserStartV1:true}:{}),...(view.browserInline?{browserInlineV1:true,browserReturnV1:true}:{})})
    }else{
      for(const entry of this.tasks.values()) if(entry.read?.reply){
        const current=currentSurface(this.hub.sessions.handoffs,entry)
        if(current && reviewProof(entry.read.reply.id,current)===entry.read.proof){
          read=entry.read
          data.surface=read.parts?.[0] || read.reply
          break
        }
        delete entry.read.reply
        delete entry.read.parts
      }
      if(!read){
        data.done=this.receipt()
        if(!data.done) this.load(data)
      }
    }
    const paging=data.inventoryV1 && this.paging
    if((data.inventoryV1 || data.done?.thoughtV1) && bytes(data)>pollBytes) delete data.browserInfoV1
    const response=await link.call('agent',data)
    if(read?.parts?.length){
      read.parts.shift()
      this.wake?.()
    }else if(read) delete read.reply
    if(!current() || revision!==agent.revision || !Array.isArray(response?.active)) return
    clearTimeout(this.timer)
    this.timer=setTimeout(()=>this.disconnect(),lease)
    this.timer.unref()
    this.advertised=response.refresh?null:view
    // After the list, the coordinator may have dropped what it held: from page 0.
    if(publish){
      this.paging=null
      if(this.hub.providerLink && !response.refresh) this.wake?.()
    }else if(paging && this.paging===paging){
      // A coordinator of before answers nothing, and gets no further page.
      const answer=response.inventoryV1
      const next=answer?.revision===paging.revision && Number.isSafeInteger(answer.next) &&
        answer.next>=0 && answer.next<paging.pages.length?answer.next:null
      paging.next=next
      if(next!==null) this.wake?.()
    }
    const id=response.returnTab,entry=this.tasks.get(id)
    if(id && id===data.done?.id && entry?.held && !response.active.includes(id) &&
      this.#returning.size<=this.hub.sessions.maxDelegates){
      const timer=setTimeout(()=>this.#drop(id),lease)
      timer.unref()
      const {id:provider,providerRevision}=entry.row.goalSelection
      this.#returning.set(id,{timer,held:entry.held,provider,revision:providerRevision})
      delete entry.held
    }
    for(const id of this.tasks.keys()) if(!response.active.includes(id)) this.stop(id)
    this.respond(response.answers)
    if(Array.isArray(response.queries)) for(const q of response.queries){
      const entry=this.tasks.get(q?.id)
      if(entry?.browser) void serveSurface(entry,this.hub.sessions.handoffs,q,this.wake)
    }
    if(response.task?.thinkV1){
      if(response.active.includes(response.task.id)) this.think(response.task)
    }else if(response.task && response.active.includes(response.task.id)){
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
