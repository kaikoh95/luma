// A headless session is an account- and sender-bound conversation worker.
// The coordinator outlives a browser tab. It never replays an uncertain
// operation after restart. Only typed actions reach authorized machines.
import {randomUUID,createHash} from 'node:crypto'
import {AsyncLocalStorage} from 'node:async_hooks'
import {setTimeout as delay} from 'node:timers/promises'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'

const valid=value=>typeof value==='string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const busy=state=>state==='queued'||state==='running'
const current=state=>busy(state)||state==='waiting'
const stamp=()=>new Date().toISOString()
const stopped='Stopped. Actions already running on a machine may still finish.'
const safeError=e=>e instanceof Problem?e.message:'This turn couldn’t finish. Check Activity before retrying.'
const signature=({text,target})=>createHash('sha256').update(JSON.stringify([text,target])).digest('hex')

export class ChatSessions {
  constructor(hub,metrics,{grace=320}={}){
    this.hub=hub
    this.metrics=metrics
    this.grace=grace
    this.scope=new AsyncLocalStorage()
    this.active=new Map()
    this.goals=new Map()
    this.closed=false
    hub.data.chatRuns??=[]
    let dirty=false
    for(const row of hub.data.chatRuns){
      if(!busy(row.state)) continue
      dirty=true
      if(row.jobId || row.goalId) this.finish(row,{reply:'Check Activity for the latest result.'})
      else this.mark(row,'failed','Interrupted by a coordinator restart. Check Activity before retrying.')
    }
    if(dirty) hub.save()
  }
  get rows(){return this.hub.data.chatRuns}
  mark(row,state,detail){
    row.state=state
    row.detail=detail
    row.updatedAt=stamp()
  }
  signal(){return this.scope.getStore()?.controller.signal}
  check(){
    const entry=this.scope.getStore()
    if(!entry) return
    const {row,controller}=entry
    requireThat(!this.closed && !controller.signal.aborted,409,stopped)
    requireThat(this.hub.identity(row.self).id===row.account,403,'This account lost access.')
  }
  async waitForModel(){
    const entry=this.scope.getStore()
    if(!entry || !this.hub.thinking) return
    const {row,controller}=entry
    this.mark(row,'queued','Waiting for the model')
    this.hub.save()
    const end=Date.now()+60000
    while(this.hub.thinking){
      requireThat(Date.now()<end,429,'The model is busy. Please retry.')
      await delay(80,undefined,{signal:controller.signal})
      this.check()
    }
    this.mark(row,'running','Planning your request')
  }
  trackJob(job){
    const row=this.scope.getStore()?.row
    if(row && row.self===job.from){row.jobId=job.id;row.target=job.target}
  }
  placement(self,offerId,result){
    const row=this.rows.find(r=>r.self===self && r.offerId===offerId)
    if(!row) return
    delete row.offerId
    if(result?.job) this.finish(row,result)
    else this.mark(row,'stopped','Machine choice discarded.')
    this.hub.save()
  }
  async write(goal,fn){
    const controller=new AbortController()
    this.goals.set(goal.id,controller)
    try{return await fn(controller.signal)}finally{this.goals.delete(goal.id)}
  }
  stopWriting(goalId){this.goals.get(goalId)?.abort()}
  references(row){
    const job=row.jobId && this.hub.data.jobs.find(j=>j.id===row.jobId && j.from===row.self)
    const goal=row.goalId && this.hub.data.goals.find(g=>g.id===row.goalId && (g.owner||baseId)===row.self)
    return {job,goal}
  }
  summary(row){
    const {chatId,turnId,updatedAt,jobId,goalId}=row
    let {target,state,detail}=row
    const {job,goal}=this.references(row)
    if(!busy(state) && state!=='stopped'){
      if(goal){
        const step=goal.steps[goal.index]
        target=step?.target||goal.target
        state=({blocked:'failed',cancelled:'stopped',planned:'review',active:'waiting',review:'review',complete:'complete'})[goal.state]||state
        detail=goal.state==='active'?'Step '+(goal.index+1)+' of '+goal.steps.length+' · '+(step?.title||'Working'):
          goal.state==='blocked'?'Goal needs attention':goal.state==='planned'?'Plan ready for review':
          goal.state==='review'?'Result ready for review':goal.state==='cancelled'?'Goal stopped':'Goal complete'
      }else if(job){
        state=({pending:'waiting',running:'waiting',cancelled:'stopped',done:'complete'})[job.status]||'failed'
        detail=job.status==='pending'?(job.approvedUntil?'Waiting for the machine':'Waiting for approval'):
          job.status==='running'?'Running on the machine':job.status==='done'?'Action completed':'Action '+job.status
      }else if(row.offerId){
        const offer=this.hub.pool?.offers.get(row.offerId)
        state=offer && offer.expires>this.hub.pool.now()?'review':'stopped'
        detail=state==='review'?'Choose a machine in Machine pool':'Machine choice expired.'
      }else if(jobId||goalId){
        state='complete'
        detail='History cleared'
      }
    }
    return {chatId,turnId,state,target,...(row.requestedTarget && row.requestedTarget!==target?{requestedTarget:row.requestedTarget}:{}),updatedAt,jobId,goalId,detail:String(detail||'').slice(0,140)}
  }
  list(self){
    const seen=new Set(),result=[]
    for(const row of this.rows){
      if(row.self!==self || seen.has(row.chatId)) continue
      seen.add(row.chatId)
      result.push(this.summary(row))
    }
    return result
  }
  status(row){
    const session=this.summary(row)
    if(busy(row.state)) return {session}
    const {job,goal}=this.references(row)
    const reply=row.state==='stopped'?row.detail:job?.result||row.reply||row.detail
    return {session,result:{reply,engine:row.engine,job:job||null,goal:goal||undefined,timing:row.timing,offerId:row.offerId}}
  }
  finish(row,result){
    if(result.job){row.jobId=result.job.id;row.target=result.job.target}
    if(result.goal) row.goalId=result.goal.id
    row.timing=result.timing
    row.offerId=result.offerId
    row.engine=result.engine
    row.reply=String(result.reply||'').slice(0,10000)
    this.mark(row,result.failed?'failed':'complete',result.failed?'Model request failed':'Finished')
  }
  stop(row){
    if(!current(this.summary(row).state)) return
    const {job,goal}=this.references(row)
    this.mark(row,'stopped',stopped)
    this.active.get(row)?.abort()
    if(job?.status==='pending') Object.assign(job,{status:'cancelled',result:'Stopped from chat.'})
    if(goal?.state==='active') this.hub.goalRunner.handle({op:'cancel',id:goal.id},row.self)
    if(row.offerId) this.hub.pool?.offers.delete(row.offerId)
    this.hub.save()
  }
  clearHistory(self){
    this.hub.data.chatRuns=this.rows.filter(row=>row.self!==self || current(this.summary(row).state))
  }
  remove(self){
    for(const row of this.rows) if(row.self===self){
      this.active.get(row)?.abort()
      if(row.goalId) this.stopWriting(row.goalId)
    }
    this.hub.data.chatRuns=this.rows.filter(r=>r.self!==self)
  }
  close(){
    this.closed=true
    for(const c of [...this.active.values(),...this.goals.values()]) c.abort()
  }
  handle(self,{chatId,turnId,op}){
    this.hub.maintain()
    const account=this.hub.identity(self).id
    requireThat(valid(chatId) && (turnId===undefined||valid(turnId)),400,'Choose a chat session.')
    const matches=r=>r.self===self && r.account===account && r.chatId===chatId
    if(op==='forget'){
      requireThat(!this.rows.some(r=>matches(r) && current(this.summary(r).state)),409,'Stop active work in this chat before deleting it.')
      for(const r of this.rows) if(matches(r) && r.offerId) this.hub.pool?.offers.delete(r.offerId)
      this.hub.data.chatRuns=this.rows.filter(r=>!matches(r))
      this.hub.save()
      return {ok:true}
    }
    const row=this.rows.find(r=>matches(r) && (!turnId || r.turnId===turnId))
    requireThat(row,404,'Chat turn unavailable.')
    requireThat(op==='status' || (op==='stop' && turnId===row.turnId),400,'Choose the exact turn to stop.')
    if(op==='stop') this.stop(row)
    return this.status(row)
  }
  async ask(self,input){
    const {chatId,background,turnId=randomUUID(),steer,previousTurnId,text,target=self}=input
    requireThat((background===undefined || typeof background==='boolean') &&
      (steer===undefined || typeof steer==='boolean'),400,'Choose a valid turn mode.')
    if(!valid(chatId) && !background && !steer)
      return this.metrics.track(self,chatId,'Chat',()=>this.hub.ask(self,input))
    requireThat(valid(chatId) && valid(turnId) && typeof text==='string' && text.trim() && text.length<=2000,400,'Choose a chat and a short message.')
    this.hub.maintain()
    const account=this.hub.identity(self).id
    const prev=this.rows.filter(r=>r.self===self && r.account===account)
    const repeat=prev.find(r=>r.turnId===turnId)
    if(repeat){
      requireThat(repeat.chatId===chatId && repeat.signature===signature({text,target}),409,'This turn was already sent.')
      const {session,result}=this.status(repeat)
      return result?{...result,session}:{session,background:true}
    }
    const thread=prev.filter(r=>r.chatId===chatId)
    const prior=thread[0]
    this.hub.device(target,self)
    if(steer===true){
      requireThat(prior && previousTurnId===prior.turnId && current(this.summary(prior).state),409,'The task changed. Check its result before steering.')
      this.stop(prior)
    }else requireThat(!prior || !(background?current(this.summary(prior).state):busy(prior.state)),409,'This chat is working. Steer it or stop the current turn.')
    requireThat(prev.filter(r=>busy(r.state)).length<6,429,'Finish one of your active turns first.')
    const row={chatId,turnId,self,account,target,requestedTarget:target,signature:signature({text,target}),text,updatedAt:stamp(),state:'running',detail:'Working on your request'}
    // Keep only bounded conversation memory. Long-lived goals and receipts
    // have their own storage and are referenced rather than duplicated.
    const retained=new Set(prev.filter(r=>current(this.summary(r).state)||r.state==='queued'||r.state==='running'))
    for(const prevRow of prev.slice(0,79)) retained.add(prevRow)
    this.hub.data.chatRuns=[row,...this.rows.filter(r=>r.self!==self || retained.has(r))]
    this.hub.save()
    const controller=new AbortController()
    this.active.set(row,controller)
    const recent=thread.slice(0,4).reverse().map(r=>'User: '+r.text+'\nLuma: '+(r.reply||r.detail)).join('\n')
    const history=typeof input.context==='string' && input.context.trim()?input.context:recent
    const context=(history+(steer?'\nThe previous task was interrupted. Updated instructions supersede it.':'')).slice(-1300)
    const worker=this.scope.run({row,controller},async()=>{
      try{
        const result=await this.metrics.track(self,chatId,'Chat',()=>this.hub.ask(self,{...input,context}))
        this.check()
        this.finish(row,result)
        this.hub.save()
        return {...result,session:this.summary(row)}
      }catch(e){
        if(!controller.signal.aborted && this.rows.includes(row)){
          this.mark(row,'failed',safeError(e))
          this.hub.save()
        }
        if(!background && !controller.signal.aborted) throw e
        return {reply:row.detail,job:null,session:this.summary(row)}
      }finally{this.active.delete(row)}
    })
    if(!background) return worker
    let timer
    try{
      return await Promise.race([worker,new Promise(resolve=>{
        timer=setTimeout(()=>resolve({background:true,session:this.summary(row)}),this.grace)
      })])
    }finally{clearTimeout(timer)}
  }
}
