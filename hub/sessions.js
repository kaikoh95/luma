// What the phone and Windows apps and the screen ask of a chat. Every turn is the engine's: hub.adapters.chat
// (hub/chat-today.js) answers ask, handle, list, clear and forget. Nothing here keeps a chat.
import {Problem,requireThat} from './core.js'
import {baseId} from './coordinator.js'
import {validate} from './planner.js'
import {browserPage} from './agent-public-page.js'
import {execution} from '../web/usage-report.js'
import {AgentHandoffs} from './agent-handoffs.js'
import {PhonePreviews} from './phone-previews.js'

export const blank=()=>({requests:0,calls:0,input:0,output:0,cost:0,failed:0,ms:0,measured:0,
  cached:0,cacheWrite:0,external:0,unpriced:0,missingUsage:0,unavailable:0,reportedCosts:0,reportedUSD:0})
export const counters=Object.keys(blank())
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

const busy=state=>state==='queued'||state==='running'
const current=state=>busy(state)||state==='waiting'
const stopped='Stopped. Actions already running on a machine may still finish.'
const paused='Paused by you. Review the verified work before continuing.'
// What today says to a client, by name: hub/chat-today.js answers in the same words (Contract 5.13, 7).
const sentences=Object.freeze({stopped,paused,request:'Choose a chat and enter a message.',retired:'This turn has left chat history. Check History before sending a new request.',resume:'This checkpoint changed. Reopen the original chat and check its machine.',steer:'The task changed. Check its result before steering.',busy:'This chat is working. Steer it or stop the current turn.',forget:'Stop active work in this chat before deleting it.',pause:'Pause is available between verified steps. Check the latest progress or use Stop.',control:'Choose the exact turn to stop or pause.',watch:'Choose a turn and progress cursor.'})
// A class at v1 whose adapter is not there cannot be reached, and today's code never runs in its place.
const engineOffline=()=>Object.assign(new Problem(503,'coordinator_offline'),{code:'coordinator_offline'})
// An operation that v1 has no more. A paired computer keeps its link at this, unlike at 401 or 403 (Contract 6.4).
const gone=()=>Object.assign(new Problem(409,'Update Luma on that computer'),{code:'update_needed'})
// A device supplies its own receipt text. Only these coordinator labels can
// enter a later model request, never that text or the device action payload.
function actionDetail(job){
  switch(job?.status){
    case 'pending': return job.approvedUntil?'Waiting for the machine':'Waiting for approval'
    case 'running': return 'Running on the machine'
    case 'done': return 'Action completed'
    case 'declined': return 'Action declined'
    case 'cancelled': return 'Action cancelled'
    case 'failed': return 'Action failed'
    default: return 'History cleared'
  }
}
// Only coordinator-confirmed work can create a result card. Never expose
// model arguments, arbitrary tool payloads or a different file revision.
function publishedStep(step,files){
  const {title,detail,state,target,jobId,tool,saved,sha256}=step
  const out={title,detail,state,target,jobId}
  if(state!=='done') return out
  if(tool==='machines.act' && jobId && target) out.kind='action'
  if(tool==='browser' || tool==='liveBrowser' || tool==='agents.delegate' && step.browserReviewed) out.kind='browser'
  if(['files.write','files.edit','data.query'].includes(tool) && saved && sha256 &&
    files?.some(f=>f.name===saved && f.sha256===sha256)) Object.assign(out,{kind:'file',saved,sha256})
  return out
}

// A turn that an import kept as today's row. Nothing runs it any more, so it is never shown as running.
export class ChatSessions {
  constructor(hub,metrics){
    this.hub=hub
    this.metrics=metrics
    this.closed=false
    // Empty for good: what is left of the old turns reads these until it is deleted.
    this.active=new Map()
    this.goals=new Map()
    this.handoffs=new AgentHandoffs(this)
    this.phonePreviews=new PhonePreviews(this)
  }
  get rows(){return []}
  get liveRows(){return []}
  get sentences(){return sentences}
  get inTurn(){return false}
  browsers(){return []}
  signal(){}
  check(){requireThat(!this.closed,409,stopped)}
  placement(){}
  stopWriting(){}
  hasCapacity(){return true}
  way(){
    const way=this.hub.adapters?.chat
    if(!way) throw engineOffline()
    return way
  }
  goalRows(self){
    const way=this.hub.adapters?.workflows
    return way===undefined?this.hub.data.goals:way?way.rows(this.hub,'goals',self):[]
  }
  references(row){
    const job=row.jobId && this.hub.data.jobs.find(j=>j.id===row.jobId && j.from===row.self)
    const goal=row.goalId && this.goalRows(row.self).find(g=>g.id===row.goalId && (g.owner||baseId)===row.self)
    return {job,goal}
  }
  summary(row,compact=false){
    const {chatId,turnId,updatedAt,jobId,goalId}=row
    let {target,state,detail}=row
    const {job,goal}=this.references(row)
    if(busy(state)) state='failed'
    else if(state!=='stopped'){
      if(goal){
        const step=goal.steps[goal.index]
        target=step?.target||goal.target
        state=({blocked:'failed',cancelled:'stopped',planned:'review',active:'waiting',review:'review',complete:'complete'})[goal.state]||state
        detail=goal.state==='active'?'Step '+(goal.index+1)+' of '+goal.steps.length+' · '+(step?.title||'Working'):
          goal.state==='blocked'?'Goal needs attention':goal.state==='planned'?'Plan ready for review':
          goal.state==='review'?'Result ready for review':goal.state==='cancelled'?'Goal stopped':'Goal complete'
      }else if(job){
        state=({pending:'waiting',running:'waiting',cancelled:'stopped',done:'complete'})[job.status]||'failed'
        detail=actionDetail(job)
      }else if(jobId||goalId){
        state='complete'
        detail='History cleared'
      }
    }
    let agent
    if(row.agent){
      const {provider,maxSteps,files=[],steps=[],autoSteps,rounds,checks}=row.agent
      const settings=execution(row.agent.execution)
      agent={provider,...(row.agent.modelLed?{modelLed:true,host:agentHost(row)}:{maxSteps}),autoSteps:!!autoSteps,rounds,
        usage:runUsage(row.agent.usage),...(settings?{execution:settings}:{}),
        ...(checks?{checks:compact?{total:checks.total,verified:checks.verified}:checks}:{}),
        live:true,serial:0,
        ...(Number.isSafeInteger(row.agent.stepCount)?{stepCount:row.agent.stepCount}:{}),
        ...(Number.isSafeInteger(row.agent.elapsedMs)?{elapsedMs:row.agent.elapsedMs}:{}),
        ...(typeof row.agent.startedAt==='string'?{startedAt:row.agent.startedAt}:{}),
        resume:false,files:compact?[]:files,
        steps:(compact?steps.slice(-1):steps).map(s=>publishedStep(s,compact?null:files))}
    }
    return {chatId,turnId,state,target,
      ...(row.luma?{luma:true,delegates:[]}:{}),
      ...(row.parentChatId?{parentChatId:row.parentChatId,parentTurnId:row.parentTurnId}:{}),
      ...(row.agentGoalId?{agentGoalId:row.agentGoalId}:{}),
      ...(row.scheduleId?{scheduleId:row.scheduleId,scheduleName:row.scheduleName}:{}),
      ...(agent || row.hadAgent?{hadAgent:true}:{}),...(agent?{agent}:row.usage?{usage:runUsage(row.usage)}:{}),
      ...(row.requestedTarget && row.requestedTarget!==target?{requestedTarget:row.requestedTarget}:{}),
      updatedAt,jobId,goalId,detail:String(detail||'').slice(0,140)}
  }
  status(row){
    const session=this.summary(row)
    const {job,goal}=this.references(row)
    const reply=row.state==='stopped'?row.detail:row.jobId?job?.result||session.detail:row.reply||row.detail
    return {session,result:{reply,engine:row.engine,job:job||null,goal:goal||undefined,timing:row.timing}}
  }
  list(self){
    return this.phonePreviews.mark(self,this.hub.adapters?.chat?.list(this.hub,self)??[])
  }
  clearHistory(self){
    this.handoffs.clearApprovals(self)
    try{return this.way().clear(this.hub,self)}
    catch(error){return Promise.reject(error)}
  }
  remove(self){
    this.phonePreviews.clear(self)
    this.handoffs.clearApprovals(self)
    // What the device asked of the engine: stopped, and its chats kept and hidden.
    try{return this.way().forget(this.hub,self)}
    catch(error){return Promise.reject(error)}
  }
  close(){
    this.closed=true
    this.phonePreviews.clear()
    this.hub.pairedMachines?.close?.()
  }
  // A direct owner click opens the OS browser. No model, page inspection or
  // second navigation if the receiving machine loses its acknowledgement.
  async openSite(self,{target,url}){
    const hub=this.hub
    hub.maintain()
    requireThat(hub.identity(self).id==='owner' && (self===baseId || hub.clipOwner(self)?.platform==='web'),
      403,'Open Browsers from the owner workspace.')
    const device=hub.device(target,self)
    requireThat(device.online && !device.shared && device.platform!=='web',403,'Choose one of your online machines.')
    const link=browserPage(url).href
    const proposal=validate('open_url',link,device)
    requireThat(proposal.action==='open_url' && proposal.value===link,400,'Choose a supported machine and public HTTPS address.')
    const {job}=hub.enqueue(self,device,'Open '+link,proposal)
    const receipt=await hub.approveOwn(self,job.id)
    return {status:receipt.job.status}
  }
  async handle(self,data,{signal}={}){
    const {chatId,turnId,op}=data
    if(op==='openSite'){
      requireThat(Object.keys(data).length===3 && typeof data.target==='string' && typeof data.url==='string',
        400,'Choose a machine and site.')
      return this.openSite(self,data)
    }
    // The browser of an old turn is gone with the old turn.
    if(op==='browserSurface' || op==='browserPreview') throw gone()
    if(op==='phoneScreen' || op==='phoneFrame'){
      this.hub.maintain()
      this.hub.identity(self)
      return op==='phoneScreen'?this.phonePreviews.control(self,data):this.phonePreviews.publish(self,data)
    }
    if(op==='phonePreview' || op==='requestPhoneScreen'){
      this.hub.maintain()
      this.hub.identity(self)
      return op==='phonePreview'?this.phonePreviews.read(self,data):this.phonePreviews.request(self,data)
    }
    const way=this.way()
    if(!way.handles(this.hub,self,op,data)) throw gone()
    return way.handle(this.hub,self,data,signal)
  }
  async ask(self,input,...own){
    const way=this.way()
    // A goal of the old runtime with the rows of goals out of reach: nothing runs, and nothing is written.
    if(own[1] && this.hub.adapters.workflows===null) throw engineOffline()
    // The asks of the old runtime itself, a saved workflow and a browser window of a turn are not taken.
    if(own.some(Boolean) || input.workflow!==undefined || input.browserStart!==undefined ||
      !way.handles(this.hub,self,'ask',input)) throw gone()
    return way.ask(this.hub,self,input)
  }
}
