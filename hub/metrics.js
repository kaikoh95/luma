import {baseId} from './coordinator.js'
import {plans} from './local-work.js'
import {AsyncLocalStorage} from 'node:async_hooks'
import {randomUUID} from 'node:crypto'
import {execution} from '../web/usage-report.js'
import {activeOptions} from './cli-preferences.js'
import {workerNames} from './agent-workers.js'

// Keep the legacy numeric cost field as the known subtotal. It is a complete
// estimate only when unpriced === 0. Counts and prices never include payloads.
const blank=()=>({requests:0,calls:0,input:0,output:0,cost:0,failed:0,ms:0,measured:0,
  cached:0,cacheWrite:0,external:0,unpriced:0,missingUsage:0,unavailable:0,reportedCosts:0,reportedUSD:0})
const counters=Object.keys(blank())
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const providers={apple:'Apple Intelligence',ollama:'Ollama',lmstudio:'LM Studio',llamacpp:'llama.cpp',commands:'Built-in commands',
  codex:'Codex CLI',claude:'Claude Code',geminiCLI:'Gemini CLI',openai:'OpenAI',anthropic:'Claude',gemini:'Gemini',xai:'Grok','ollama-custom':'Ollama endpoint'}
function modelInfo(hub,self,info=hub.ai?.info(self)){
  const provider=Object.hasOwn(providers,info?.provider)?info.provider:'unknown'
  const local=info?.local!==false
  const label=providers[provider]||(local?'On-device':'External model')
  // Resolve once at invocation, before another turn can change the selection.
  const options=info?.route?activeOptions(hub.data.workerPreferences?.[info.route]):info?.options
  const id=options?.model??info?.model??(provider==='ollama'?info?.name?.split(' · ')[1]:'')
  const settings=execution({model:id,effort:options?.effort,permission:options?.permissions?.default})
  const display=Object.values(workerNames).includes(info?.name)?info.name:label
  return {provider,display,model:settings?.model?label+' · '+settings.model:label,local,execution:settings}
}
function increment(total,counts){
  for(const key of counters) total[key]=(total[key]||0)+(counts[key]||0)
}
const dayStamp=ms=>new Date(ms).toISOString().slice(0,10)
const firstVisible=ms=>dayStamp(ms-29*86400000)
// Sessions can span dates or roll out of the recent list. Attribute each
// increment once at the same instant as its all-time counterpart.
function daily(group,counts,now){
  const date=dayStamp(now)
  const log=group.timeline??={since:date,days:[]}
  let row=log.days.at(-1)
  if(row?.date!==date){
    const from=firstVisible(now)
    log.days=log.days.filter(d=>d.date>=from)
    if(date<log.since) log.since=date
    row=log.days.find(d=>d.date===date)
    if(!row){
      row={date,...blank()}
      log.days.push(row)
      log.days.sort((a,b)=>a.date.localeCompare(b.date))
      if(log.days.length>30) log.days.length=30
    }
  }
  increment(row,counts)
}
function timeline(log){
  if(!log) return
  const now=Date.now(),today=dayStamp(now),from=firstVisible(now)
  if(log.since>today) return
  return {today,since:log.since,days:log.days.filter(d=>d.date>=from && d.date<=today)
    .map(d=>({date:d.date,...runUsage(d)}))}
}
// A new object for each API response, including when a turn is still
// running. Expose counters only, never a provider response or sender ID.
export function runUsage(source){
  if(!source) return
  const view=blank()
  for(const key of counters){
    const n=source[key]
    if(typeof n==='number' && n>=0 && Number.isFinite(n)) view[key]=n
  }
  return view
}
// The destination receives actions. A coordinator can supply its AI even
// when the destination is a different machine. Capture this once per turn.
export function agentHost(turn){
  const selection=turn?.chatSelection||turn?.goalSelection
  return selection?.host||selection?.target||baseId
}
function route(category,{turn,agent,desktop,directPhone}){
  const host=agentHost(turn)
  const target=turn?.requestedTarget||turn?.target||desktop
  const parentChatId=uuid.test(turn?.parentChatId)?turn.parentChatId.toLowerCase():undefined
  const kind=desktop?'desktop':turn?.browserStart?'browser':turn?.scheduleId?'schedule':turn?.agentGoalId?'goal':
    ({Chat:'chat',Goal:'goal',Notes:'notes',Plan:'plan','Provider check':'check'})[category]||'model'
  const actor=parentChatId?'delegated':desktop || directPhone || host!==baseId || turn?.goalSelection?.paired?'machine':
    turn?.luma?'luma':agent?'machine':'other'
  return {actor,kind,host,...(target===baseId || uuid.test(target)?{target}:{}),...(parentChatId?{parentChatId}:{})}
}
function earlier(source){
  return counters.some(key=>source[key])?[{actor:'earlier',...runUsage(source)}]:[]
}
// Bound detail independently of the account's all-time counters. Never
// attribute older numbers to a newly discovered provider or machine.
function workUsage(entry,row,counts,info,actor,updatedAt){
  const group=entry.group
  const actors=group.actors??=earlier(group.total)
  const attribution=entry.route
  actor=attribution.actor==='delegated'?'delegated':actor||attribution.actor
  let overall=actors.find(item=>item.actor===actor)
  if(!overall) actors.push(overall={actor})
  increment(overall,counts)

  const work=row.work??=earlier(row)
  const {kind,host,target,parentChatId}=attribution
  const {display:provider,model,execution:settings}=info||{}
  // A request can stop before the first call. Keep a provisional request
  // until that call reports its model, then move it to exactly one bucket.
  const pending=info && entry.pending?.actor===actor?work.indexOf(entry.pending):-1
  if(pending>=0){
    entry.pending.requests--
    if(entry.pending.requests===0) work.splice(pending,1)
    entry.pending=null
    counts={...counts,requests:1}
  }
  const index=work.findIndex(item=>!item.rolled && item.actor===actor && item.kind===kind && item.host===host &&
    item.target===target && item.parentChatId===parentChatId && item.provider===provider && item.model===model &&
    JSON.stringify(item.execution)===JSON.stringify(settings))
  const item=index<0?{...attribution,actor,provider,model,execution:settings}:work.splice(index,1)[0]
  increment(item,counts)
  item.updatedAt=updatedAt
  work.unshift(item)
  if(!info && counts.requests) entry.pending=item
  // Allow one transient request while waiting for a call to merge it
  // back into an existing group, without evicting an unrelated model.
  if(work.length>(info?8:9)){
    let older=work.at(-1)
    if(older.actor!=='earlier' && !older.rolled){
      // Keep the parent link when even the oldest work belongs to the
      // same delegation. Its counters still count towards that task.
      older=older.parentChatId?{actor:'delegated',parentChatId:older.parentChatId,rolled:true}:{actor:'earlier'}
      work.push(older)
    }
    while(work.length>8){
      const folded=work.splice(-2,1)[0]
      if(older.parentChatId && folded.parentChatId!==older.parentChatId){
        delete older.parentChatId
        older.actor='earlier'
      }
      increment(older,folded)
    }
  }
}
function byModel(total,model,counts,limit){
  const models=total.models??=[]
  // Existing usage files predate per-model history. Preserve their totals
  // without assigning every old call to the last selected model.
  if(!models.length && (total.calls||total.failed)){
    const earlier={provider:'other',model:'Earlier models',local:!total.external}
    increment(earlier,total)
    earlier.requests=0
    models.push(earlier)
  }
  const index=models.findIndex(item=>item.provider===model.provider && item.model===model.model && item.local===model.local)
  const bucket=index<0?{...model}:models.splice(index,1)[0]
  increment(bucket,counts)
  models.unshift(bucket)
  if(models.length>limit){
    let earlier=models.at(-1)
    if(earlier.provider!=='other'){
      earlier={provider:'other',model:'Earlier models',local:true}
      models.push(earlier)
    }
    while(models.length>limit) increment(earlier,models.splice(-2,1)[0])
    earlier.local=!earlier.external
  }
  total.model=model.model
}
const estimate=value=>value?Math.ceil(Buffer.byteLength(JSON.stringify(value))/4):0
const measured=n=>Number.isSafeInteger(n) && n>=0 && n<1_000_000_000
const price=n=>Number.isFinite(n) && n>=0
function usage(query,output,local,rates,ms,reportedCost){
  const actual=output?.usage
  const inputKnown=measured(actual?.input),outputKnown=measured(actual?.output)
  const exact=inputKnown && outputKnown
  const failed=!output || output.available===false || !!output.error
  const unavailable=output?.available===false && !exact
  // JPEG transport bytes are not text tokens. Without a provider count,
  // mark visual input unmeasured instead of serializing the captured frame.
  const missing=failed && !exact || !inputKnown && query?.desktopImage!==undefined
  const input=inputKnown?actual.input:missing?0:estimate(query)
  const outputCount=outputKnown?actual.output:failed?0:estimate({...output,usage:undefined,reportedCost:undefined,execution:undefined})
  const read=actual?.cached??0,write=actual?.cacheWrite??0
  const breakdown=measured(read) && measured(write) && read+write<=input
  const cached=breakdown?read:0,cacheWrite=breakdown?write:0
  let cost=0,unpriced=0,reportedCosts=0
  if(!local){
    const readPrice=rates?.cached??rates?.input,writePrice=rates?.cacheWrite??rates?.input
    if(price(reportedCost) && reportedCost<=1e6){
      cost=reportedCost
      reportedCosts=1
    }
    else if(missing || !breakdown || !price(rates?.input) || !price(rates?.output) ||
      (cached && !price(readPrice)) || (cacheWrite && !price(writePrice))) unpriced=1
    else {
      // Cached reads and writes are subsets of input, not additional tokens.
      const dollars=((input-cached-cacheWrite)*rates.input+cached*readPrice+cacheWrite*writePrice+outputCount*rates.output)/1e6
      if(Number.isFinite(dollars)) cost=dollars
      else unpriced=1
    }
  }
  return {calls:Number(!unavailable),input,output:outputCount,cached,cacheWrite,cost,unpriced,ms,
    reportedCosts,reportedUSD:reportedCosts?cost:0,
    failed:Number(failed),measured:Number(exact),external:Number(!local),missingUsage:Number(missing),unavailable:Number(unavailable)}
}

export class Metrics {
  constructor(hub){
    this.hub=hub
    this.context=new AsyncLocalStorage()
    this.browsers=new WeakMap()
    this.phones=new WeakMap()
    hub.data.usage??={}
    this.install(hub.think)
  }
  install(think){
    const hub=this.hub
    hub.think=think
    if(think) hub.think=async(query,args,job,self)=>{
      const tracked=this.context.getStore()
      const sender=self??job?.owner??tracked?.row.sender??baseId
      const entry=tracked?.row.sender===sender?tracked:
        this.entry(sender,job?.chatId||job?.id,job?.chatId?'Chat':job?'Goal':'Model',
          {turn:{target:job?.target,agentGoalId:job?.id,scheduleId:job?.scheduleId}})
      // Snapshot the label and prices before awaiting, in case another client
      // changes the selected model or prices while a response is in flight.
      const info=modelInfo(hub,sender)
      const rates=info.local?undefined:{...hub.ai?.rates?.(sender)}
      const start=performance.now()
      let output
      try{
        output=await think(query,args,job,sender)
        return output
      }catch(error){
        output={error:true,usage:error?.usage,reportedCost:error?.reportedCost,execution:error?.execution}
        throw error
      }finally{
        this.recordCall(entry,info,rates,query,output,start)
      }
    }
  }
  startRun(self,chatId,agent){
    const entry=this.context.getStore()
    if(!entry || entry.row.sender!==self || entry.row.id!==chatId.toLowerCase() || entry.run)
      throw new Error('Missing or active chat usage scope')
    // The per-turn count belongs to this async invocation. Two turns can
    // share a chat when Stop or steering interrupts a pending response.
    entry.run={...blank(),requests:1}
    entry.agent=agent
    return entry.run
  }
  // The phone returns its receipt on a different HTTP request. Bind the
  // original turn on enqueue, never to whatever chat is active at receipt.
  trackPhone(job){
    const entry=this.context.getStore()
    if(entry?.row.sender===job.from) this.phones.set(job,entry)
  }
  recordPhone(job,reported){
    let entry=this.phones.get(job)
    this.phones.delete(job)
    if(!entry){
      const turn=this.hub.sessions.rows.find(row=>row.self===job.from &&
        (row.jobId===job.id || row.agent?.pending===job.id || row.agent?.steps?.some(step=>step.jobId===job.id)))
      entry=this.entry(job.from,turn?.chatId||job.id,'Chat',{turn})
      entry.run=turn?.agent?.usage||turn?.usage
    }
    const apple=this.hub.clipOwner(job.target)?.platform==='ios'
    const name=apple?'Apple Intelligence':'Gemini Nano'
    const details={provider:apple?'apple':'geminiNano',display:name,model:name,local:true,execution:{model:name}}
    const exact=measured(reported?.input) && measured(reported?.output)?
      {input:reported.input,output:reported.output}:undefined
    const elapsed=Math.max(0,Date.now()-Date.parse(job.startedAt))
    const counts=usage(job.value,{reply:job.result,usage:exact,error:job.status!=='done'},true,undefined,elapsed)
    if(entry.run) increment(entry.run,counts)
    // Preserve the generating model's route for any subsequent tool calls.
    const route={...entry.route,host:job.target,target:job.target}
    this.record({...entry,route},counts,details,'machine')
  }
  pairedRecorder(self,selection){
    const entry=this.context.getStore()
    if(!entry || entry.row.sender!==self) throw new Error('Missing chat usage scope')
    const name=selection.name.split(' · ')[0]
    let prior=blank()
    // Updates and the final receipt carry cumulative, per-task counters.
    // Keep partial reports on interruption and ignore duplicates or stale
    // snapshots. The request itself belongs to the originating chat.
    return (usage,settings)=>{
      const current=runUsage(usage)
      if(!current) return
      current.requests=0
      if(counters.some(key=>current[key]<prior[key] || current[key]>Number.MAX_SAFE_INTEGER)) return
      if(current.calls===prior.calls && current.failed===prior.failed && current.unavailable===prior.unavailable) return
      const counts=Object.fromEntries(counters.map(key=>[key,current[key]-prior[key]]))
      prior=current
      if(entry.run) increment(entry.run,counts)
      const snapshot=execution(settings)
      this.record(entry,counts,{provider:'paired',display:name,model:snapshot?.model?name+' · '+snapshot.model:selection.name,
        execution:snapshot,local:!selection.external})
    }
  }
  async agent(self,selected,prompt,call,actor){
    const entry=this.context.getStore()
    if(!entry || entry.row.sender!==self) throw new Error('Missing chat usage scope')
    const info=modelInfo(this.hub,self,selected),rates={...selected.rates},start=performance.now()
    const priorWait=entry.agent?.inputWaitMs||0
    if(entry.agent) entry.agent.execution=info.execution
    let output
    try{
      output=await call()
      return output
    }catch(error){
      output={error:true,usage:error?.usage,reportedCost:error?.reportedCost,execution:error?.execution}
      throw error
    }finally{
      // An interactive native process may remain alive while its owner
      // reviews a command. Charge that time to input wait, not model time.
      const wait=actor==='machine'?(entry.agent?.inputWaitMs||0)-priorWait:0
      this.recordCall(entry,info,rates,prompt,output,Math.min(performance.now(),start+wait),actor)
    }
  }
  recordCall(entry,info,rates,query,output,start,actor){
    const reportedSettings=execution(output?.execution)
    if(reportedSettings){
      info.execution=execution({...info.execution,...reportedSettings})
      if(reportedSettings.model) info.model=info.model.split(' · ')[0]+' · '+reportedSettings.model
    }
    if(entry.agent) entry.agent.execution=info.execution
    // Only Claude Code supplies a validated cost envelope. A billable
    // attempt can report a cost without returning a usable reply.
    const reported=info.provider==='claude'?output?.reportedCost:undefined
    const counts=usage(query,output,info.local,rates,Math.round(performance.now()-start),reported)
    if(entry.run) increment(entry.run,counts)
    this.record(entry,counts,info,actor)
  }
  entry(self,id,category,options={}){
    const account=this.hub.identity(self).id
    const group=this.hub.data.usage[account]??={total:blank(),sessions:[]}
    if(typeof id!=='string'||!uuid.test(id)) id=randomUUID()
    id=id.toLowerCase()
    const prior=group.sessions.find(row=>row.id===id && row.sender===self)
    const row=prior||{id,sender:self,category,...blank()}
    return {group,row,route:route(category,options)}
  }
  record(entry,counts,info,actor){
    const {group}=entry
    // Concurrent detached calls can finish in either order for the same chat.
    const row=group.sessions.find(item=>item.id===entry.row.id && item.sender===entry.row.sender)||entry.row
    const now=Date.now()
    row.updatedAt=new Date(now).toISOString()
    workUsage(entry,row,counts,info,actor,row.updatedAt)
    if(info){
      const {execution:settings,display,...model}=info
      if(settings) row.execution=settings
      else delete row.execution
      byModel(group.total,model,counts,16)
      byModel(row,model,counts,4)
    }
    increment(group.total,counts)
    increment(row,counts)
    daily(group,counts,now)
    group.sessions=[row,...group.sessions.filter(e=>e!==row)].slice(0,250)
    this.hub.save()
  }
  // Human-only tabs share the async worker scope but only a validated
  // handoff counts as an AI request. Retry and stop never increment it.
  startBrowserTask(turn){
    const entry=this.browsers.get(turn)
    if(!entry) return
    this.browsers.delete(turn)
    // A tab launched from chat can join it only at the human handoff.
    // Keep this worker's run and route, but charge the receiving chat.
    if(entry.row.id!==turn.chatId.toLowerCase()) entry.row=this.entry(turn.self,turn.chatId,'Chat').row
    this.record(entry,{requests:1})
  }
  async track(self,chatId,category,fn,options={}){
    const entry=this.entry(self,chatId,category,options)
    if(options.deferRequest) this.browsers.set(options.turn,entry)
    else this.record(entry,{requests:1})
    const result=await this.context.run(entry,fn)
    const way=this.hub.adapters?.workflows
    if(result?.goal && category==='Chat' && way!==undefined){
      // Contract 5.18, 8: the goal that a chat made gets its chat as a whole row, and the answer waits for it.
      const was=plans(this.hub,'goals').find(goal=>goal.id===result.goal.id)
      if(was){
        await way.put(this.hub,'goals',{...was,chatId:entry.row.id},was)
        result.goal.chatId=entry.row.id
      }
    }else if(result?.goal && category==='Chat' && this.hub.data.goals.includes(result.goal)){
      result.goal.chatId=entry.row.id
      this.hub.save()
    }
    return result
  }
  view(self){
    const group=this.hub.data.usage[this.hub.identity(self).id]
    // Resolve visible names at read time. A removed machine, revoked share
    // or another sender's parent reference must not leak into the view.
    const names=new Map(this.hub.devices?.(self).map(d=>[d.id,d.name]))
    const sessions=(group?.sessions||[]).map(({sender,...row})=>{
      const here=sender===self
      const work=(row.work||earlier(row)).map(({host,target,parentChatId,...item})=>({...item,
        ...(names.has(host)?{host:names.get(host)}:{}),...(names.has(target)?{target:names.get(target)}:{}),
        ...(here && parentChatId?{parentChatId}:{})}))
      return {...row,here,work}
    })
    const total=group?.total||blank()
    const actors=group?.actors||earlier(total)
    const history=timeline(group?.timeline)
    const shown={total,actors,sessions,...(history?{timeline:history}:{}),estimated:(total.measured||0)<total.calls,currency:'USD',provider:modelInfo(this.hub,self).model}
    return this.also && this.hub.identity(self).id==='owner' ? this.also(shown,self) : shown
  }
}
