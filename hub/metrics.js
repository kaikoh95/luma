import {baseId} from './coordinator.js'
import {AsyncLocalStorage} from 'node:async_hooks'
import {randomUUID} from 'node:crypto'
import {execution} from '../web/usage-report.js'
import {activeOptions} from './cli-preferences.js'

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
  return {provider,model:settings?.model?label+' · '+settings.model:label,local,execution:settings}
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
  const missing=failed && !exact
  const input=inputKnown?actual.input:failed?0:estimate(query)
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
        this.entry(sender,job?.chatId||job?.id,job?.chatId?'Chat':job?'Goal':'Model')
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
        output={error:true,usage:error?.usage,reportedCost:error?.reportedCost}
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
  paired(self,selection,usage,settings){
    const entry=this.context.getStore()
    if(!entry || entry.row.sender!==self) throw new Error('Missing chat usage scope')
    const counts=runUsage(usage)
    // The originating chat already accounts for this one request. Its
    // machine reports provider counters, never a second request.
    counts.requests=0
    if(!counts.calls || Object.values(counts).some(n=>n>Number.MAX_SAFE_INTEGER)) return
    if(entry.run) increment(entry.run,counts)
    const snapshot=execution(settings)
    const name=selection.name.split(' · ')[0]
    this.record(entry,counts,{provider:'paired',model:snapshot?.model?name+' · '+snapshot.model:selection.name,
      execution:snapshot,local:!selection.external})
  }
  async agent(self,selected,prompt,call){
    const entry=this.context.getStore()
    if(!entry || entry.row.sender!==self) throw new Error('Missing chat usage scope')
    const info=modelInfo(this.hub,self,selected),rates={...selected.rates},start=performance.now()
    if(entry.agent) entry.agent.execution=info.execution
    let output
    try{
      output=await call()
      return output
    }catch(error){
      output={error:true,usage:error?.usage,reportedCost:error?.reportedCost,execution:error?.execution}
      throw error
    }finally{
      this.recordCall(entry,info,rates,prompt,output,start)
    }
  }
  recordCall(entry,info,rates,query,output,start){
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
    this.record(entry,counts,info)
  }
  entry(self,id,category){
    const account=this.hub.identity(self).id
    const group=this.hub.data.usage[account]??={total:blank(),sessions:[]}
    if(typeof id!=='string'||!uuid.test(id)) id=randomUUID()
    id=id.toLowerCase()
    const prior=group.sessions.find(row=>row.id===id && row.sender===self)
    const row=prior||{id,sender:self,category,...blank()}
    return {group,row}
  }
  record({group,row},counts,info){
    // Concurrent detached calls can finish in either order for the same chat.
    row=group.sessions.find(item=>item.id===row.id && item.sender===row.sender)||row
    if(info){
      const {execution:settings,...model}=info
      if(settings) row.execution=settings
      else delete row.execution
      byModel(group.total,model,counts,16)
      byModel(row,model,counts,4)
    }
    increment(group.total,counts)
    increment(row,counts)
    const now=Date.now()
    row.updatedAt=new Date(now).toISOString()
    daily(group,counts,now)
    group.sessions=[row,...group.sessions.filter(e=>e!==row)].slice(0,250)
    this.hub.save()
  }
  // Human-only tabs share the async worker scope but only a validated
  // handoff counts as an AI request. Retry and stop never increment it.
  startBrowserTask(self,chatId){
    this.record(this.entry(self,chatId,'Chat'),{requests:1})
  }
  async track(self,chatId,category,fn,{deferRequest=false}={}){
    const entry=this.entry(self,chatId,category)
    if(!deferRequest) this.record(entry,{requests:1})
    const result=await this.context.run(entry,fn)
    if(result?.goal && category==='Chat' && this.hub.data.goals.includes(result.goal)){
      result.goal.chatId=entry.row.id
      this.hub.save()
    }
    return result
  }
  view(self){
    const group=this.hub.data.usage[this.hub.identity(self).id]
    const sessions=(group?.sessions||[]).map(({sender,...row})=>({...row,here:sender===self}))
    const total=group?.total||blank()
    const history=timeline(group?.timeline)
    return {total,sessions,...(history?{timeline:history}:{}),estimated:(total.measured||0)<total.calls,currency:'USD',provider:modelInfo(this.hub,self).model}
  }
}
