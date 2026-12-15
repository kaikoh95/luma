import {baseId} from './coordinator.js'
import {AsyncLocalStorage} from 'node:async_hooks'
import {randomUUID} from 'node:crypto'

// Account aggregates are separate from the development cost tracker. Only
// numbers and identifiers are persisted, never the model payload or response.
const blank=()=>({requests:0,calls:0,input:0,output:0,cost:0,failed:0,ms:0})
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const increment=(total,counts)=>{
  for(const key of Object.keys(blank())) total[key]+=(counts[key]||0)
}
const estimate=value=>value?Math.ceil(Buffer.byteLength(JSON.stringify(value))/4):0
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
    if(think) hub.think=async(query,args,job)=>{
      const entry=this.context.getStore() || (job && this.entry(job.owner||baseId,job.chatId||job.id,job.chatId?'Chat':'Goal'))
      if(!entry) return think(query,args)
      const start=performance.now()
      let output
      try{
        output=await think(query,args)
        return output
      }finally{
        const available=output?.available!==false
        const actual=output?.usage
        const measured=v=>Number.isSafeInteger(v)&&v>=0&&v<10000000
        const exact=measured(actual?.input)&&measured(actual?.output)
        if(hub.ai) entry.row.model=hub.ai.info().name
        if(exact){
          entry.row.measured=(entry.row.measured||0)+1
          entry.group.total.measured=(entry.group.total.measured||0)+1
        }
        this.record(entry,{calls:available?1:0,input:exact?actual.input:available?estimate(query):0,output:exact?actual.output:available&&!output?.error?estimate(output):0,
          failed:!available||!output||output.error?1:0,ms:Math.round(performance.now()-start)})
      }
    }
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
  record({group,row},counts){
    increment(group.total,counts)
    increment(row,counts)
    row.updatedAt=new Date().toISOString()
    group.sessions=[row,...group.sessions.filter(e=>e!==row)].slice(0,250)
    this.hub.save()
  }
  async track(self,chatId,category,fn){
    const entry=this.entry(self,chatId,category)
    this.record(entry,{requests:1})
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
    return {total:group?.total||blank(),sessions,estimated:true,currency:'USD',provider:this.hub.ai?.info().name||'On-device'}
  }
}
