// A headless session is an account- and sender-bound conversation worker.
// The coordinator outlives a browser tab. It never replays an uncertain
// operation after restart. Only typed actions reach authorized machines.
import {referencePrompt,requestText} from '../web/workflows.js'
import {randomUUID,createHash} from 'node:crypto'
import {sessionFollowUp} from './observations.js'
import {AsyncLocalStorage} from 'node:async_hooks'
import {isDeepStrictEqual} from 'node:util'
import {baseId} from './coordinator.js'
import {devicePrompt,validate} from './planner.js'
import {Problem,requireThat} from './core.js'
import {agentHost,runUsage} from './metrics.js'
import {execution} from '../web/usage-report.js'
import {RunEvents,delegateActivity} from './run-events.js'
import {AgentHandoffs} from './agent-handoffs.js'
import {PhonePreviews} from './phone-previews.js'
import {prepareWorkflow,runWorkflow} from './workflow-run.js'
import {updateAgentGoal} from './agent-goals.js'
import {recordAgentRun} from './agent-schedules.js'
import {currentDraft} from './agent-drafts.js'
import {joinUniverse,universeGuide} from './universe.js'
import {checkDelegate,checkLuma} from './luma-agent.js'
import {browserPage,publicPage} from './agent-public-page.js'
import {checkedAttachments} from './agent-tools.js'
import {archiveChat,archiveId,forgetArchive,readLinkedHistory,checkLinkedTurn,linkedTurnForControl,
  linkedSession,linkedContext,respondLinkedDevice} from './linked-history.js'
import {interactive,markLocalChat} from './local-work.js'

const valid=value=>typeof value==='string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const busy=state=>state==='queued'||state==='running'
const current=state=>busy(state)||state==='waiting'
const stamp=(at=Date.now())=>new Date(at).toISOString()
const stopped='Stopped. Actions already running on a machine may still finish.'
const paused='Paused by you. Review the verified work before continuing.'
// What today says to a client, by name: hub/chat-today.js answers in the same words (Contract 5.13, 7).
const sentences=Object.freeze({stopped,paused,request:'Choose a chat and enter a message.',retired:'This turn has left chat history. Check History before sending a new request.',resume:'This checkpoint changed. Reopen the original chat and check its machine.',steer:'The task changed. Check its result before steering.',busy:'This chat is working. Steer it or stop the current turn.',forget:'Stop active work in this chat before deleting it.',pause:'Pause is available between verified steps. Check the latest progress or use Stop.',control:'Choose the exact turn to stop or pause.',watch:'Choose a turn and progress cursor.'})
// A class at v1 whose adapter is not there cannot be reached, and today's code never runs in its place.
const engineOffline=()=>Object.assign(new Problem(503,'coordinator_offline'),{code:'coordinator_offline'})
const newestFirst=(a,b)=>a.updatedAt<b.updatedAt?1:a.updatedAt>b.updatedAt?-1:0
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
// The worker drops this private snapshot before starting any tool. Check
// for old or incomplete receipts too, even when the client saw a checkpoint.
const recoverable=row=>!!(row.agent?.recovery && !row.jobId && !row.goalId && !row.offerId &&
  !row.agent.pending && !row.agent.steps.some(s=>s.state==='running'||(s.jobId && s.state!=='done')))
const safeError=e=>e instanceof Problem?e.message:'This turn couldn’t finish. Check History before retrying.'
const signature=({text,target,agent,resumeTurnId,modelFirst,agentPermission,luma,agentChoice,attachments,browserStart,browserOnly,workflow,previousHandoffId,previousTurnId,linked})=>createHash('sha256')
  .update(linked?'linked:'+previousTurnId+':':'')
  .update(previousHandoffId?'manual:'+previousTurnId+':'+previousHandoffId+':':'')
  .update(workflow?'workflow:'+JSON.stringify([workflow.id,workflow.version,workflow.input])+':':'')
  .update(browserOnly?'inline:':browserStart?'browser:':'')
  .update(luma?'luma:':'').update(modelFirst?'model:':'')
  .update(agentChoice?'provider:'+JSON.stringify(Object.entries(agentChoice).sort(([a],[b])=>a.localeCompare(b)))+':':'')
  .update(attachments?'files:'+JSON.stringify(attachments.map(({name,sha256})=>[name,sha256]))+':':'')
  .update(agentPermission?'permission:'+agentPermission+':':'').update(JSON.stringify(
  resumeTurnId?[text,target,'agent',resumeTurnId]:agent?[text,target,'agent']:[text,target])).digest('hex')
const retiredId=(self,turn)=>createHash('sha256').update('luma.turn.v1:'+self+':'+turn.toLowerCase()).digest('base64url')
const retryWindow=24*3600000,retiredLimit=1024
const maxConcurrent=6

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

export class ChatSessions {
  // Only an exact reply can carry an inspector receipt. Never add it to
  // summaries, persisted chat runs, watch events or a model's context.
  #tmux=new WeakMap()
  #workers=new WeakMap()
  // Human-only browser windows are never history. Keep the live worker
  // reachable for exact status, controls and cancellation until handoff.
  #manual=new Set()
  #closedBrowsers=new Map()
  get maxDelegates(){return maxConcurrent-1}
  get sentences(){return sentences}
  get inTurn(){return !!this.scope.getStore()?.row}
  constructor(hub,metrics,{grace=320}={}){
    this.hub=hub
    this.metrics=metrics
    this.grace=grace
    this.scope=new AsyncLocalStorage()
    this.active=new Map()
    this.events=new RunEvents(this)
    this.handoffs=new AgentHandoffs(this)
    this.phonePreviews=new PhonePreviews(this)
    this.goals=new Map()
    this.closed=false
    hub.data.chatRuns??=[]
    let dirty=false
    for(const row of hub.data.chatRuns){
      if(!busy(row.state)) continue
      dirty=true
      if(row.agent){
        const a=row.agent
        // Decide before withdraw removes evidence of an unfinished action.
        const recover=recoverable(row)
        if(recover) Object.assign(a,{resume:true,checkpoint:a.recovery})
        else {delete a.resume;delete a.checkpoint}
        this.withdraw(row)
        this.mark(row,'failed',recover?
          'The coordinator restarted. Review verified work and choose Continue to finish the task.':
          'Interrupted by a coordinator restart. Check History and saved files before retrying.')
      }else if(row.jobId || row.goalId) this.finish(row,{reply:'Check History for the latest result.'})
      else this.mark(row,'failed','Interrupted by a coordinator restart. Check History before retrying.')
    }
    if(dirty) hub.save()
  }
  get rows(){return this.hub.data.chatRuns}
  get liveRows(){return this.#manual.size?[...this.#manual,...this.rows]:this.rows}
  browsers(self){
    return [...this.#manual].filter(r=>r.self===self && r.luma && r.browserOnly && busy(r.state))
      .map(row=>this.summary(row,true))
  }
  promoteBrowser(row,prompt,source,binding){
    requireThat(this.#manual.has(row) && row.browserOnly && row.browserReturned,409,
      'Finish browsing before handing the tab to Luma.')
    const hosted=row.goalSelection?.paired===true
    if(source!==undefined){
      requireThat(!hosted && row.luma && row.account==='owner' && valid(source?.chatId) && valid(source.turnId) &&
        Object.keys(source).length===2,400,'Choose the current chat and its latest turn.')
      const {self,account}=row
      const thread=this.rows.filter(t=>t.self===self && t.account===account && t.chatId===source.chatId)
      const prior=thread[0]
      requireThat(prior?.turnId===source.turnId && interactive(prior) && !prior.goalSelection?.paired &&
        !prior.historyCleared && !this.hub.data.chatArchives?.[self]?.includes(source.chatId) &&
        (!row.browserChatId || row.browserChatId===source.chatId &&
          thread.some(t=>t.turnId===row.browserTurnId && !t.historyCleared)) && !this.hub.agent.importing.has(prior) &&
        thread.every(t=>!this.active.has(t) && !current(this.summary(t,true).state)) &&
        ['complete','stopped','failed'].includes(this.summary(prior,true).state),409,
        'The original chat changed or is still working. Check the latest turn before handing back this tab.')
      checkLinkedTurn(this,self,source.chatId,row.turnId,retiredId,prior)
      // Rebind the live handoff before remember() publishes it. All sender,
      // provider, device and turn checks remain pinned to the same worker.
      binding.chatId=row.chatId=source.chatId
    }else if(!hosted) checkLinkedTurn(this,row.self,row.chatId,row.turnId,retiredId)
    delete row.browserOnly
    delete row.browserAddress
    delete row.browserOrigin
    delete row.browserChatId
    delete row.browserTurnId
    delete row.browserReturned
    row.text=row.agent.goal=prompt
    row.browserDelegated=true
    // A paired host is only a worker. The originating account owns the chat.
    if(!hosted){
      this.#manual.delete(row)
      this.remember(row)
    }
    this.metrics.startBrowserTask(row)
  }
  closeBrowser(row){
    if(!this.#manual.delete(row) || !row.luma) return
    // An open may fail before the next poll. Keep a small, redacted receipt
    // for the submitting client so a network retry cannot reopen the site.
    const {self,account,chatId,turnId,state,target,signature}=row
    const session={chatId,turnId,state,target,browserStart:true,browserOnly:true,detail:row.detail,updatedAt:row.updatedAt}
    const result={reply:row.reply||row.detail,job:null}
    this.#closedBrowsers.set(retiredId(self,turnId),{self,account,signature,session,result})
    if(this.#closedBrowsers.size>32) this.#closedBrowsers.delete(this.#closedBrowsers.keys().next().value)
  }
  mark(row,state,detail,at){
    row.state=state
    row.detail=detail
    row.updatedAt=stamp(at)
    // Freeze the wall clock once. An interrupted run loaded at startup has
    // no trustworthy end time, so never count downtime as a running task.
    const agent=row.agent
    if(agent && this.active.has(row)) agent.inputWaitMs??=0
    if(agent && !busy(state) && this.active.has(row) && agent.elapsedMs===undefined){
      const elapsed=Date.parse(row.updatedAt)-Date.parse(agent.startedAt)
      if(Number.isSafeInteger(elapsed) && elapsed>=0) agent.elapsedMs=elapsed
    }
    if(row.scheduleId) recordAgentRun(this.hub,row)
    if(row.agentGoalId) updateAgentGoal(this.hub,row)
  }
  signal(){return this.scope.getStore()?.controller.signal}
  check(){
    const entry=this.scope.getStore()
    if(!entry) return
    const {row,controller}=entry
    requireThat(!this.closed && !controller.signal.aborted,409,stopped)
    requireThat(this.hub.identity(row.self).id===row.account,403,'This account lost access.')
  }
  // One cancellable ticket per waiting turn. Only the individual model
  // call occupies the slot. Tool use and human review can run concurrently.
  #modelQueue=new Set()
  waitForModel(){
    this.check()
    const entry=this.scope.getStore(),{row,controller:{signal}}=entry
    entry.beforeQueue=row.agent?row.detail:'Planning your request'
    this.mark(row,'queued','Waiting for the model')
    this.hub.save()
    return new Promise((resolve,reject)=>{
      const cancel=()=>{
        this.#modelQueue.delete(grant)
        reject(new Problem(409,stopped))
      }
      const grant=()=>{
        this.#modelQueue.delete(grant)
        signal.removeEventListener('abort',cancel)
        resolve()
      }
      if(signal.aborted) return cancel()
      this.#modelQueue.add(grant)
      signal.addEventListener('abort',cancel,{once:true})
    })
  }
  handoffModel(){
    const next=this.#modelQueue.values().next().value
    if(!next) return false
    next()
    return true
  }
  modelReady(){
    const {row,beforeQueue}=this.scope.getStore()
    this.hub.device(row.requestedTarget||row.target,row.self)
    this.mark(row,'running',beforeQueue)
    this.hub.save()
  }
  trackJob(job){
    const row=this.scope.getStore()?.row
    if(row && row.self===job.from){
      if(row.agent) row.agent.pending=job.id
      else row.jobId=job.id
      row.target=job.target
    }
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
  // Contract 5.18, 8: the goals of today come from the adapter of the workflows where there is one.
  goalRows(self){
    const way=this.hub.adapters?.workflows
    return way===undefined?this.hub.data.goals:way?way.rows(this.hub,'goals',self):[]
  }
  // A new row, or one in place of was. With the adapter it answers a Promise.
  putGoal(row,was){
    const way=this.hub.adapters?.workflows
    if(way===undefined){
      if(was) Object.assign(was,row)
      else this.hub.data.goals.unshift(row)
      return
    }
    if(!way) throw engineOffline()
    return way.put(this.hub,'goals',row,was)
  }
  references(row){
    const job=row.jobId && this.hub.data.jobs.find(j=>j.id===row.jobId && j.from===row.self)
    const goal=row.goalId && this.goalRows(row.self).find(g=>g.id===row.goalId && (g.owner||baseId)===row.self)
    return {job,goal}
  }
  children(row){
    if(!row.luma || !row.delegating) return []
    return this.rows.filter(child=>child.self===row.self && child.account===row.account &&
      child.parentChatId===row.chatId && child.parentTurnId===row.turnId)
  }
  delegates(row,include=()=>true){
    const children=this.children(row)
    if(!children.length || !this.hub.agent.canConfigure(row.self)) return []
    const visible=new Set(this.hub.devices(row.self).map(d=>d.id))
    const latest=new Set(),result=[]
    for(const child of children){
      const {chatId,turnId,target}=child
      if(latest.has(chatId) || !visible.has(target)) continue
      latest.add(chatId)
      if(!include(child)) continue
      const pending=child.agent?.pending
      const job=pending && this.hub.data.jobs.find(j=>j.id===pending && j.from===row.self)
      const needsInput=busy(child.state) && (this.handoffs.has(child) || job?.status==='pending' && !job.approvedUntil)
      const review=child.agent?.resume || currentDraft(this.hub,child)
      const state=needsInput?'waiting':review?'review':child.state
      const detail=({running:'Working',queued:'Waiting for the model',waiting:'Waiting for input',
        review:'Review required',failed:'Needs attention',complete:'Finished',stopped:'Stopped'})[state]
      // The task's destination can differ from the computer running its AI.
      // Read the child's recorded provider, even if the owner changed defaults.
      const provider=child.agent?.provider,host=agentHost(child)
      const activity=state==='running' && delegateActivity(child,job)
      result.push({chatId,turnId,target,state,detail,
        ...(typeof provider==='string' && provider.trim() && visible.has(host)?{provider,host}:{}),
        ...(activity?{activity}:{}),...(needsInput?{needsInput:true}:{})})
    }
    return result.reverse()
  }
  async delegate(parent,tasks){
    const {self}=parent
    this.check()
    requireThat(this.scope.getStore()?.row===parent && parent.luma && !parent.parentChatId && !parent.delegating,
      409,'This request cannot start more chats.')
    checkLuma(this.hub,self)
    requireThat(this.hasCapacity(self,tasks.length),429,'Finish an active chat before delegating this batch.')
    // Carry forward the owner's explicit permission selection. The planner
    // cannot override it or reset a restricted chat to a wider default.
    const permissions=parent.agentPermission?{agentPermission:parent.agentPermission,
      agentRevision:this.hub.agent.authorize(self).revision}:{}
    parent.delegating=true
    // Each child has its own abort controller, usage context, machine
    // binding and exact-turn receipt. Never use a model-supplied chat ID.
    const children=await Promise.allSettled(tasks.map(async({machine,prompt})=>{
      const chatId=randomUUID()
      let result=await this.ask(self,{chatId,turnId:randomUUID(),target:machine,
        text:prompt.trim(),agent:true,modelFirst:true,...permissions},undefined,undefined,parent)
      // Steering replaces a turn. Follow the authorized replacement without
      // replaying the original instruction or accepting an unrelated chat.
      while(result.session?.state==='stopped'){
        this.check()
        const next=this.children(parent).find(child=>child.chatId===chatId)
        if(!next || next.turnId===result.session.turnId) break
        result=await (this.#workers.get(next)||this.status(next))
      }
      return result
    }))
    this.check()
    return children.filter(c=>c.status==='fulfilled' && c.value.session?.state==='complete' &&
      !c.value.session.agent?.resume && !c.value.session.scheduleDraft).length
  }
  withdraw(row){
    if(!row.agent) return
    delete row.agent.recovery
    const job=this.hub.data.jobs.find(j=>j.id===row.agent.pending && j.from===row.self)
    if(job?.status==='pending') Object.assign(job,{status:'cancelled',result:'Withdrawn by the agent session.'})
    delete row.agent.pending
    for(const s of row.agent.steps) if(s.state==='running'){
      s.state='failed'
      s.detail='Stopped. Check History before retrying.'
    }
  }
  // Keep encrypted portal messages compatible with earlier clients. Settings
  // come from retained receipts, scoped to this web sender and conversation.
  executionHistory(self,chatId){
    if(self===baseId) return
    const sender=this.hub.clipOwner(self)
    if(sender?.platform!=='web' || sender.accountId!=='owner' || !(Date.parse(sender.expiresAt)>Date.now())) return
    const history=new Map()
    for(const turn of this.rows){
      if(turn.self!==self || turn.account!=='owner' || chatId && turn.chatId!==chatId) continue
      if(!history.has(turn.chatId)){
        history.set(turn.chatId,{latest:turn,previous:[]})
        continue
      }
      const {previous}=history.get(turn.chatId)
      if(previous.length>=32 || !turn.agent?.execution || turn.historyCleared || !interactive(turn) ||
        !valid(turn.turnId) || !['complete','failed','stopped'].includes(turn.state)) continue
      const settings=execution(turn.agent.execution)
      if(settings) previous.push({turnId:turn.turnId,execution:settings})
    }
    return history
  }
  summary(row,compact=false,history){
    // Revalidation may close a revoked handoff and change the row's stamp.
    const handoff=this.handoffs.view(row)
    const browserControl=this.handoffs.browserControl(row)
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
        detail=actionDetail(job)
      }else if(row.offerId){
        const offer=this.hub.pool?.offers.get(row.offerId)
        state=offer && offer.expires>this.hub.pool.now()?'review':'stopped'
        detail=state==='review'?'Choose a machine in Constellation':'Machine choice expired.'
      }else if(jobId||goalId){
        state='complete'
        detail='History cleared'
      }
    }
    let agent
    if(row.agent){
      const {provider,maxSteps,pending,files,steps,autoSteps,rounds,resume}=row.agent
      let canResume=false
      const wasPaused=state==='stopped' && row.agent.paused===true
      if(resume && !pending && (state==='failed'||state==='complete'||wasPaused)){
        // A turn can outlive its sender or provider. Availability here is
        // only for presentation. ask() verifies the current grant again.
        try{
          const settings=this.hub.agent?.state(row.self)
          canResume=settings?.enabled===true && (!row.chatSelection || row.chatSelection.revision===settings.runRevision)
        }catch{}
      }
      const {checks}=row.agent
      const settings=execution(row.agent.execution)
      const takeoverJob=pending && this.handoffs.takeoverJob(row)
      agent={provider,...(row.agent.modelLed?{modelLed:true,host:agentHost(row)}:{maxSteps}),pending,autoSteps:!!autoSteps,rounds,usage:runUsage(row.agent.usage),
        ...(settings?{execution:settings}:{}),
        ...(takeoverJob?{takeoverJob}:{}),...(handoff?{handoff}:{}),...(browserControl?{browserControl}:{}),
        ...(checks?{checks:compact?{total:checks.total,verified:checks.verified}:checks}:{}),
        live:true,serial:this.events.serial(row),
        ...(Number.isSafeInteger(row.agent.stepCount)?{stepCount:row.agent.stepCount}:{}),
        ...(Number.isSafeInteger(row.agent.elapsedMs)?{elapsedMs:row.agent.elapsedMs}:{}),
        ...(Number.isSafeInteger(row.agent.inputWaitMs)?{inputWaitMs:row.agent.inputWaitMs}:{}),
        ...(typeof row.agent.startedAt==='string'?{startedAt:row.agent.startedAt}:{}),
        ...(wasPaused?{paused:true}:{}),...(this.canPause(row)?{canPause:true}:{}),
        resume:canResume,files:compact?[]:files,
        steps:(compact?steps.slice(-1):steps).map(s=>publishedStep(s,compact?null:files))}
    }
    const prior=history?.get(chatId)
    return {chatId,turnId,state,target,...(currentDraft(this.hub,row)?{scheduleDraft:true}:{}),...(state==='review' && row.offerId?{offerId:row.offerId}:{}),
      ...(prior?.latest===row && prior.previous.length && interactive(row) && !row.historyCleared?{previousExecutions:prior.previous}:{}),
      ...(row.luma?{luma:true,delegates:this.delegates(row)}:{}),
      ...(row.browserStart?{browserStart:true}:{}),
      ...(row.browserOnly?{browserOnly:true,browserOrigin:row.browserOrigin}:{}),
      ...(row.browserOnly && row.browserChatId?{browserChatId:row.browserChatId,browserTurnId:row.browserTurnId}:{}),
      ...(row.browserDelegated?{browserDelegated:true}:{}),
      ...(row.luma && state==='complete' && row.state==='complete' && row.lumaAction &&
        this.hub.agent.canConfigure(row.self)?{lumaAction:row.lumaAction}:{}),
      ...(row.parentChatId?{parentChatId:row.parentChatId,parentTurnId:row.parentTurnId}:{}),
      ...(row.agentGoalId?{agentGoalId:row.agentGoalId}:{}),
      ...(row.scheduleId?{scheduleId:row.scheduleId,scheduleName:row.scheduleName}:{}),
      ...(agent || row.hadAgent?{hadAgent:true}:{}),...(agent?{agent}:row.usage?{usage:runUsage(row.usage)}:{}),
      ...(row.requestedTarget && row.requestedTarget!==target?{requestedTarget:row.requestedTarget}:{}),updatedAt,jobId,goalId,detail:String(detail||'').slice(0,140)}
  }
  list(self){
    const way=this.hub.adapters?.chat
    if(way===null) return []
    const seen=new Set(),result=[],history=this.executionHistory(self)
    for(const row of this.rows){
      if(row.self!==self || seen.has(row.chatId)) continue
      seen.add(row.chatId)
      result.push(this.summary(row,result.length>=12 && !busy(row.state),history))
    }
    return way?[...way.list(this.hub,self),...result].sort(newestFirst):result
  }
  publicTurn(row){
    return this.summary(row,false,this.executionHistory(row.self,row.chatId))
  }
  status(row){
    const session=this.publicTurn(row)
    if(busy(row.state)) return {session}
    const {job,goal}=this.references(row)
    const reply=row.state==='stopped'?row.detail:row.jobId?job?.result||session.detail:row.reply||row.detail
    const receipt=this.#tmux.get(row)
    const live=(row.state==='complete' || row.state==='failed' && receipt?.tmux?.access) && receipt
    const action=session.lumaAction
    return {session,result:{reply,...live,...(action?{lumaAction:action}:{}),engine:row.engine,job:job||null,goal:goal||undefined,timing:row.timing?.mode==='agent' && !session.scheduleDraft?undefined:row.timing,offerId:row.offerId}}
  }
  finish(row,result){
    if(row.agent) delete row.agent.recovery
    if(result.job){row.jobId=result.job.id;row.target=result.job.target}
    else if(!row.agent && result.engine?.type==='observation' && typeof result.observedTarget==='string')
      row.target=result.observedTarget
    if(result.goal) row.goalId=result.goal.id
    row.timing=result.timing
    if(row.luma && !result.failed && result.lumaAction) row.lumaAction=result.lumaAction
    row.offerId=result.offerId
    row.engine=result.engine
    row.reply=String(result.reply||'').slice(0,10000)
    if(row.engine?.type==='observation' && row.engine.name==='tmux'){
      if(result.tmux) this.#tmux.set(row,{tmux:result.tmux})
      else if(row.reply.includes('\n• ')){
        // Older readers may return a list. Keep exact duplicate requests
        // idempotent without storing that list on disk.
        this.#tmux.set(row,{reply:row.reply})
        row.reply='Session details omitted. Ask for a fresh check.'
      }
    }
    this.mark(row,result.failed?'failed':'complete',result.failed?(row.agent?'Task needs attention':'Model request failed'):'Finished')
  }
  canPause(row){
    return !this.closed && busy(row.state) && this.active.has(row) && !this.handoffs.has(row) &&
      !this.active.get(row).signal.aborted && recoverable(row)
  }
  pause(row){
    if(row.state==='stopped' && row.agent?.paused) return
    requireThat(this.canPause(row),409,sentences.pause)
    this.hub.agent.authorize(row.self)
    // No await between checking the boundary, marking the exact turn and
    // signalling its worker. Late decisions must fail check() before dispatch.
    const agent=row.agent
    Object.assign(agent,{paused:true,resume:true,checkpoint:agent.recovery})
    delete agent.recovery
    this.mark(row,'stopped',paused)
    this.active.get(row).abort()
    this.hub.save()
  }
  // With the adapter of the workflows the answer is a Promise (Contract 5.18, 8). Nobody waits for it here, so a
  // refusal is told and rejects nothing.
  async cancelGoal(goal,self){
    try{await this.hub.goalRunner.handle({op:'cancel',id:goal.id},self)}
    catch(error){console.error('Goals: '+(error.code||'cancel_failed'))}
  }
  stop(row){
    this.handoffs.clearApprovals(row.self,row.chatId)
    if(!current(this.summary(row).state)) return
    const {job,goal}=this.references(row)
    this.mark(row,'stopped',stopped)
    this.withdraw(row)
    this.active.get(row)?.abort()
    for(const child of this.children(row)) this.stop(child)
    if(job?.status==='pending') Object.assign(job,{status:'cancelled',result:'Stopped from chat.'})
    const cancelled=goal?.state==='active'?this.cancelGoal(goal,row.self):undefined
    if(row.offerId) this.hub.pool?.offers.delete(row.offerId)
    this.hub.save()
    return cancelled
  }
  // A delayed client retry can arrive after deletion or history eviction.
  // Store only the opaque proof and its expiry with the history update.
  retire(rows){
    if(!rows.length) return
    const expires=Date.now()+retryWindow
    const ledger=this.hub.data.retiredTurns??=[]
    for(const row of rows) if(valid(row.turnId)) ledger.push([retiredId(row.self,row.turnId),expires])
    if(ledger.length>retiredLimit) ledger.splice(0,ledger.length-retiredLimit)
  }
  prune(oldRows,remember=true){
    const retained=new Set(this.rows)
    const discarded=oldRows.filter(row=>!retained.has(row))
    if(discarded.length) this.events.notify()
    if(remember) this.retire(discarded)
    for(const row of discarded) if(row.offerId) this.hub.pool?.offers.delete(row.offerId)
    if(!this.hub.agent) return
    const keep=new Set(this.rows.map(r=>r.self+'|'+r.chatId)),removed=new Set()
    for(const row of oldRows){
      const key=row.self+'|'+row.chatId
      if(!(row.agent || row.hadAgent) || keep.has(key) || removed.has(key)) continue
      removed.add(key)
      this.handoffs.clearApprovals(row.self,row.chatId)
      this.hub.agent.forget(row.self,row.chatId).catch(()=>{})
    }
  }
  clearHistory(self){
    const way=this.hub.adapters?.chat
    if(way===null) return Promise.reject(engineOffline())
    this.handoffs.clearApprovals(self)
    forgetArchive(this.hub,self)
    const old=this.rows
    this.hub.data.chatRuns=this.rows.filter(row=>row.self!==self || current(this.summary(row).state))
    // Active turns remain controllable after clearing, but must never be republished.
    for(const row of this.rows) if(row.self===self) row.historyCleared=true
    this.prune(old)
    if(way) return way.clear(this.hub,self)
  }
  remove(self){
    this.phonePreviews.clear(self)
    this.handoffs.clearApprovals(self)
    this.hub.agent?.cancelCheck?.(self)
    for(const [key,item] of this.#closedBrowsers) if(item.self===self) this.#closedBrowsers.delete(key)
    for(const row of this.liveRows) if(row.self===self){
      this.#manual.delete(row)
      this.active.get(row)?.abort()
      if(row.goalId) this.stopWriting(row.goalId)
    }
    const old=this.rows
    this.hub.data.chatRuns=this.rows.filter(r=>r.self!==self)
    this.prune(old,false)
    // What the device asked of the engine: stopped, and its chats kept and hidden.
    const way=this.hub.adapters?.chat
    if(way!==undefined) return way?way.forget(this.hub,self):Promise.reject(engineOffline())
  }
  close(){
    this.closed=true
    this.phonePreviews.clear()
    this.hub.agent?.machines?.close?.()
    this.events.notify()
    this.hub.agent?.cancelCheck?.()
    for(const c of [...this.active.values(),...this.goals.values()]) c.abort()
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
  handle(self,data,{signal}={}){
    const way=this.hub.adapters?.chat
    if(way!==undefined){
      if(!way) return Promise.reject(engineOffline())
      if(way.handles(this.hub,self,data.op,data)) return way.handle(this.hub,self,data,signal)
    }
    const {chatId,turnId,op,after}=data
    if(data.linked!==undefined){
      const {linked,handoffId,decision,answer,browserMode,input,previewId,controlId}=data
      const length=Object.keys(data).length
      const status=op==='status' && (length===4 || length===5 && valid(handoffId))
      const respond=op==='respond' && valid(handoffId) && (
        length===6 && ['decline','approve','continue','takeover'].includes(decision) ||
        length===7 && (decision==='answer' && typeof answer==='string' ||
          decision==='approve' && browserMode==='visible') ||
        length===8 && decision==='click' && valid(previewId) && valid(controlId))
      const preview=op==='browserPreview' && length===5 && valid(handoffId)
      const surface=op==='browserSurface' && length===6 && valid(handoffId) && input &&
        typeof input==='object' && !Array.isArray(input)
      requireThat(linked===true && valid(chatId) && valid(turnId) && (op==='stop' && length===4 ||
        status || respond || preview || surface),400,'Choose the exact linked turn and request.')
      this.hub.maintain()
      const row=linkedTurnForControl(this,self,chatId,turnId)
      if(status) return {session:linkedSession(this,self,row,handoffId)}
      if(preview || surface){
        const exact=()=>linkedSession(this,self,linkedTurnForControl(this,self,chatId,turnId),handoffId).agent?.handoff
        const handoff=exact()
        requireThat(handoff?.liveTab && handoff.browserMode==='background' &&
          (preview?handoff.canPreview===true:handoff.kind==='browser' && handoff.canControl===true),
          409,'Check the current browser request.')
        const view=preview?this.handoffs.preview(row,handoffId,signal):this.handoffs.surface(row,handoffId,input,signal)
        return view.then(value=>{exact();return value})
      }
      if(respond){
        // Validate the linked review first. The worker rechecks the same
        // pending ID, decision, provider and original sender synchronously.
        const status=linkedSession(this,self,row,handoffId)
        if(status.agent?.handoff?.deviceAction)
          return respondLinkedDevice(this,self,row,{handoffId,decision,...(answer!==undefined?{answer}:{}),
            ...(browserMode!==undefined?{browserMode}:{}),...(previewId!==undefined?{previewId}:{}),...(controlId!==undefined?{controlId}:{})})
        const {linked:_,...response}=data
        return this.handoffs.respond(row,response)
      }
      this.stop(row)
      return {ok:true}
    }
    if(op==='openSite'){
      requireThat(Object.keys(data).length===3 && typeof data.target==='string' && typeof data.url==='string',
        400,'Choose a machine and site.')
      return this.openSite(self,data)
    }
    if(op==='watch'){
      requireThat(valid(chatId) && valid(turnId) && Number.isSafeInteger(after) && after>=0,400,sentences.watch)
      return this.events.watch(self,chatId,turnId,after,signal)
    }
    this.hub.maintain()
    const account=this.hub.identity(self).id
    if(op==='phoneScreen') return this.phonePreviews.control(self,data)
    if(op==='phoneFrame') return this.phonePreviews.publish(self,data)
    if(op==='history') return readLinkedHistory(this,self,data)
    if(op==='archive') return archiveChat(this,self,data)
    requireThat((valid(chatId) || op==='forget' && archiveId(chatId)) && (turnId===undefined||valid(turnId)),400,'Choose a chat session.')
    const matches=r=>r.self===self && r.account===account && r.chatId===chatId
    if(op==='forget'){
      requireThat(!this.liveRows.some(r=>matches(r) && current(this.summary(r).state)),409,sentences.forget)
      this.handoffs.clearApprovals(self,chatId)
      forgetArchive(this.hub,self,chatId)
      const discarded=this.rows.filter(matches)
      for(const r of discarded) if(r.offerId) this.hub.pool?.offers.delete(r.offerId)
      const artifacts=discarded.some(r=>r.agent || r.hadAgent)
      this.retire(discarded)
      this.hub.data.chatRuns=this.rows.filter(r=>!matches(r))
      this.hub.save()
      if(artifacts) return this.hub.agent.forget(self,chatId).then(()=>({ok:true}))
      return {ok:true}
    }
    const row=this.liveRows.find(r=>matches(r) && (!turnId || r.turnId===turnId))
    if(!row && turnId && (op==='status' || op==='stop')){
      const receipt=this.#closedBrowsers.get(retiredId(self,turnId))
      if(receipt?.account===account && receipt.session.chatId===chatId && receipt.session.turnId===turnId)
        return {session:receipt.session,result:receipt.result}
    }
    requireThat(row,404,'Chat turn unavailable.')
    if(op==='browserSurface'){
      requireThat(turnId===row.turnId && valid(data.handoffId) && Object.keys(data).length===5 &&
        data.input && typeof data.input==='object' && !Array.isArray(data.input),400,'Choose the exact browser handoff.')
      return this.handoffs.surface(row,data.handoffId,data.input,signal)
    }
    if(op==='phonePreview' || op==='requestPhoneScreen'){
      const heartbeat=op==='phonePreview' && data.heartbeat===true
      requireThat(turnId===row.turnId && valid(data.jobId) && Object.keys(data).length===(heartbeat?5:4),400,'Choose the exact phone action.')
      if(op==='requestPhoneScreen') return this.phonePreviews.request(row,data.jobId)
      return this.phonePreviews.read(row,data.jobId,heartbeat)
    }
    if(op==='browserPreview'){
      requireThat(turnId===row.turnId && valid(data.handoffId) && Object.keys(data).length===4,
        400,'Choose the exact turn and browser request.')
      return this.handoffs.preview(row,data.handoffId,signal)
    }
    if(op==='takeover'){
      requireThat(turnId===row.turnId && valid(data.jobId) && Object.keys(data).length===4,400,'Choose the exact turn and action.')
      return this.handoffs.takeAction(row,data.jobId)
    }
    if(op==='respond'){
      requireThat(turnId===row.turnId && valid(data.handoffId),400,'Choose the exact turn and request.')
      return this.handoffs.respond(row,data)
    }
    requireThat(op==='status' || ((op==='stop'||op==='pause') && turnId===row.turnId),400,sentences.control)
    if(op==='pause'){
      requireThat(row===this.rows.find(matches),409,'This chat has moved on. Check the current turn.')
      this.pause(row)
    }
    if(op==='stop') this.stop(row)
    const status=this.status(row)
    // Keep regular snapshots stable between transitions. An exact owner
    // status request can include the live portion without a timer or save.
    if(op==='status' && turnId===row.turnId && status.session.agent?.handoff){
      status.session.agent.handoff=this.handoffs.view(row,true)
      status.session.agent.inputWaitMs=this.handoffs.inputWaitMs(row)
    }
    if(op==='status' && turnId===row.turnId && row.browserDelegated) status.session.browserPrompt=row.text
    if(op==='status' && row.agentGoalId) status.goalPrompt=row.text
    if(op==='status' && row.scheduleId) status.scheduledPrompt=row.text
    if(op==='status' && row.parentChatId && turnId===row.turnId){
      checkLuma(this.hub,self)
      this.hub.device(row.requestedTarget,self)
      status.delegatedPrompt=row.text
    }
    // Return the original task only for an exact review of this sender's
    // latest resumable turn. It never belongs in state polls or event feeds.
    if(op==='status' && turnId===row.turnId && status.session.agent?.resume && row===this.rows.find(matches) &&
      typeof row.agent.goal==='string')
      status.session.agent.goal=row.agent.goal
    return status
  }
  hasCapacity(self,requested=1){
    if(requested>maxConcurrent) return false
    let count=0
    for(const row of this.liveRows) if(row.self===self && busy(row.state) && ++count+requested>maxConcurrent) return false
    return true
  }
  remember(row){
    const {self,account}=row,scheduled=!!row.scheduleId
    const prev=this.rows.filter(r=>r.self===self && r.account===account)
    // Keep only bounded conversation memory. Long-lived goals and receipts
    // have their own storage and are referenced rather than duplicated.
    const retained=new Set(prev.filter(r=>current(this.summary(r).state)||r.state==='queued'||r.state==='running'))
    // A frequent timer must never displace an interactive chat or its
    // workspace. Retain scheduled history in its own bounded window.
    let regular=scheduled?80:79,automatic=scheduled?31:32
    for(const old of prev){
      const remaining=old.scheduleId?automatic--:regular--
      if(remaining>0) retained.add(old)
    }
    const old=this.rows
    this.hub.data.chatRuns=[row,...this.rows.filter(r=>r.self!==self || retained.has(r))]
    markLocalChat(this.hub,row)
    this.prune(old)
    this.hub.save()
  }
  // A retained tab is an in-memory capability supplied by the local agent
  // or its paired host. It must never come from an external ask payload.
  #returnBrowser(row,held){
    const browserStart=held.origin+'/'
    const input={chatId:randomUUID(),turnId:randomUUID(),target:row.requestedTarget,agent:true,luma:true,
      background:true,modelFirst:true,browserOnly:true,browserStart,text:'Browse '+browserStart}
    void this.ask(row.self,input,undefined,undefined,undefined,undefined,
      {held,selection:row.chatSelection,browserChatId:row.chatId,browserTurnId:row.turnId})
      .catch(()=>held.close?.()).catch(()=>{})
  }
  async ask(self,input,scheduled,agentGoal,parent,goalSelection,continuation){
    // Contract 5.13, 7: a chat of the owner goes to the engine. The hub's own asks stay.
    const way=this.hub.adapters?.chat
    if(way!==undefined && !scheduled && !agentGoal && !parent && !goalSelection && !continuation &&
      input.workflow===undefined && input.browserStart===undefined){
      if(!way) throw engineOffline()
      if(way.handles(this.hub,self,'ask',input)) return way.ask(this.hub,self,input)
    }
    if(agentGoal && this.hub.adapters?.workflows===null) throw engineOffline()
    const {chatId,background,turnId=randomUUID(),steer,previousTurnId,resumeTurnId,text,luma=false,target=luma?baseId:self}=input
    requireThat((background===undefined || typeof background==='boolean') &&
      (steer===undefined || typeof steer==='boolean'),400,'Choose a valid turn mode.')
    const modelFirst=input.modelFirst===true,agentPermission=input.agentPermission
    requireThat(typeof luma==='boolean' && (!luma || modelFirst && input.agent===true && !scheduled && !agentGoal && !parent),
      400,'Open a Luma chat to use account actions.')
    if(luma || parent) checkLuma(this.hub,self)
    const {agentChoice,browserStart,browserOnly,workflow,previousHandoffId}=input
    if(input.linked!==undefined) requireThat(input.linked===true && steer===true && background===true &&
      valid(input.turnId) && valid(previousTurnId) && !resumeTurnId &&
      !scheduled && !agentGoal && !parent && !goalSelection && !continuation,400,
      'Steer the current linked task with a new turn.')
    if(previousHandoffId!==undefined) requireThat(valid(previousHandoffId) && valid(previousTurnId) &&
      steer===true && background===true && input.agent===true && !scheduled && !agentGoal && !parent &&
      !continuation && !goalSelection,400,'Send a follow-up from the waiting chat.')
    if(workflow!==undefined) requireThat(luma && target===baseId && !steer && !resumeTurnId && !previousTurnId &&
      !browserStart && !input.attachments && !agentPermission && !agentChoice && valid(workflow?.id) && valid(workflow?.version) &&
      Object.keys(workflow).every(k=>['id','version','input'].includes(k)),400,'Start a saved workflow in its own Luma chat.')
    requireThat(browserOnly===undefined || browserOnly===true && browserStart!==undefined,
      400,'Choose a page to open in Browsers.')
    if(browserStart!==undefined){
      // Paired desktop hosts supply selection internally. A client cannot
      // claim to be a host by adding a field to its request.
      const hosted=goalSelection?.paired && goalSelection.chat && self===baseId && target===baseId
      requireThat((luma || hosted) && background===true && modelFirst && input.agent===true &&
        !scheduled && !agentGoal && !parent && !steer && !previousTurnId && !resumeTurnId &&
        input.attachments===undefined && agentPermission===undefined &&
        (browserOnly?browserPage(browserStart):publicPage(browserStart)).href===browserStart && text==='Browse '+browserStart,
        400,'Start a new browser task with a public HTTPS page.')
    }
    if(agentChoice!==undefined) requireThat(luma && !resumeTurnId && agentPermission===undefined &&
      agentChoice && typeof agentChoice==='object' && !Array.isArray(agentChoice),400,'Choose one provider for a new Luma turn.')
    if(input.attachments!==undefined) requireThat(luma && !resumeTurnId,400,'Add files in a new Luma turn.')
    const attachments=input.attachments===undefined?undefined:checkedAttachments(input.attachments)
    if(parent){
      this.check()
      requireThat(this.scope.getStore()?.row===parent && parent.luma && parent.delegating &&
        parent.self===self && !parent.parentChatId,403,'This request cannot delegate work.')
      checkDelegate(this.hub,self,target)
    }
    if(agentPermission!==undefined)
      requireThat(modelFirst && input.agent===true && !scheduled && !agentGoal && !resumeTurnId &&
        typeof agentPermission==='string' && /^[a-zA-Z_-]{1,40}$/.test(agentPermission),400,'Choose a valid chat permission.')
    const prefix=typeof text==='string' && /^agent:\s*/i.exec(text.trim())
    const agent=!!prefix || input.agent===true
    // Only a user-authored command can request an immediate phone response.
    // A delegate, scheduled turn or resumed model cannot grant this authority.
    const typed=prefix?text.trim().slice(prefix[0].length):text
    const directPhone=typeof typed==='string' && !parent && !scheduled && !agentGoal && !resumeTurnId &&
      !goalSelection && !workflow && !continuation && !browserStart && devicePrompt(typed)
    if(directPhone) requireThat(!attachments,400,'Ask device AI accepts one line of text without attachments.')
    requireThat(resumeTurnId===undefined || (valid(resumeTurnId) && agent && !steer),400,'Continue an Agent task in the original chat.')
    requireThat(input.agent===undefined || typeof input.agent==='boolean',400,'Choose a valid agent mode.')
    if(!valid(chatId) && !background && !steer && !agent)
      return this.metrics.track(self,chatId,'Chat',()=>this.hub.ask(self,input),{directPhone})
    requireThat(valid(chatId) && valid(turnId) && typeof text==='string' && text.trim() && text.isWellFormed(),400,sentences.request)
    this.hub.maintain()
    const account=this.hub.identity(self).id
    const prev=this.liveRows.filter(r=>r.self===self && r.account===account)
    const proofOfInput=signature({text,target,agent,resumeTurnId,modelFirst,agentPermission,luma,agentChoice,attachments,browserStart,browserOnly,workflow,previousHandoffId,previousTurnId,linked:input.linked})
    const closed=this.#closedBrowsers.get(retiredId(self,turnId))
    if(closed){
      requireThat(closed.session.chatId===chatId && closed.session.turnId===turnId && closed.account===account &&
        closed.signature===proofOfInput,409,'This browser was already closed.')
      return {...closed.result,session:closed.session}
    }
    const repeat=prev.find(r=>r.turnId===turnId)
    if(repeat){
      requireThat(repeat.chatId===chatId && repeat.signature===proofOfInput,409,'This turn was already sent.')
      const {session,result}=this.status(repeat)
      return result?{...result,session}:{session,background:true}
    }
    const linkedPrior=input.linked && linkedTurnForControl(this,self,chatId,previousTurnId)
    if(!scheduled && !agentGoal && !parent) checkLinkedTurn(this,self,chatId,turnId,retiredId,linkedPrior)
    const proof=retiredId(self,turnId)
    requireThat(!this.hub.data.retiredTurns?.some(([id,until])=>id===proof && until>Date.now()),
      409,sentences.retired)
    const phoneChoice=!directPhone && typeof agentChoice?.id==='string' && agentChoice.id.startsWith('phone:')?
      this.hub.agent.chatSelection(self,target,agentChoice):undefined
    let allowed
    if(agent && !directPhone){
      requireThat(this.hub.agent && (!prefix || prefix[0].length<text.trim().length),400,'Describe your task after Agent.')
      allowed=this.hub.agent.authorize(self,phoneChoice)
      if(agentPermission) requireThat(allowed.canConfigure && allowed.revision && input.agentRevision===allowed.revision &&
        allowed.permissionModes?.some(mode=>mode.id===agentPermission),409,'The provider or its permissions changed. Check this chat and try again.')
      if(resumeTurnId && input.agentRevision!==undefined) requireThat(allowed.runRevision && input.agentRevision===allowed.runRevision,
        409,'Luma intelligence settings changed. Review the current provider and permissions before continuing.')
    }
    const thread=prev.filter(r=>r.chatId===chatId)
    const prior=linkedPrior||thread[0]
    const device=this.hub.device(target,self)
    const linked=steer || resumeTurnId
    if(workflow) requireThat(!prior,409,'Start a new chat for this workflow.')
    const steps=workflow && prepareWorkflow(this.hub,self,workflow,text)
    if(luma) requireThat(!prior?.parentChatId && !prior?.agentGoalId && !prior?.scheduleId &&
      !prior?.goalSelection?.paired && device.platform!=='web',
      409,'Use a separate Luma chat for account work.')
    if(prior?.luma) requireThat(luma,409,'Continue this task in Luma.')
    const delegated=linked && prior?.parentChatId
    if(delegated){
      checkLuma(this.hub,self)
      requireThat(agent && modelFirst && !luma && target===prior.requestedTarget,409,'Continue on the assigned machine.')
      checkDelegate(this.hub,self,target)
    }
    let choice=directPhone?undefined:agentChoice
    if(browserStart){
      requireThat(!prior && device.online && !device.shared && device.platform!=='web' &&
        account==='owner' && device.accountId===account,409,'Choose a new chat on an online computer you own.')
      if(target!==baseId) checkDelegate(this.hub,self,target)
      choice=this.hub.agent.browserChoice(self,target,agentChoice,browserOnly)
    }
    const chatSelection=phoneChoice || continuation?.selection || (choice?this.hub.agent.chatSelection(self,target,choice):
      parent?.chatSelection?{...parent.chatSelection,target}:(resumeTurnId || delegated)?prior?.chatSelection:undefined)
    if(browserStart && chatSelection) requireThat(chatSelection.host===target,409,'The browser host changed. Choose the machine again.')
    if(chatSelection){
      requireThat(chatSelection.target===target && chatSelection.revision===allowed?.revision &&
        agentPermission===undefined,409,'This chat’s provider changed. Review your settings and start a new turn.')
      requireThat(!attachments || chatSelection.host===baseId,400,
        'Chat files stay on the coordinator. Select a coordinator provider to attach files.')
    }
    if(attachments) requireThat(allowed?.canImport && !this.hub.agent.importing.has(prior),409,
      'Wait for the previous file to finish and check your chat settings.')
    if(agent && referencePrompt(text) && requestText(text).includes('@Machine[')){
      requireThat(device.platform!=='web' && device.online && device.capabilities.length,409,
        'The mentioned machine is unavailable. Reconnect or choose another computer.')
    }
    // Never take receipts or a previous prompt from the browser. Only the
    // latest stopped-at-a-checkpoint turn in this sender's chat can resume.
    if(resumeTurnId) requireThat(prior && prior.turnId===resumeTurnId &&
      (prior.requestedTarget||prior.target)===target && this.summary(prior).agent?.resume,
      409,sentences.resume)
    let manualContext,linkedHistory,beamSteer
    if(steer===true){
      requireThat(!prior?.browserStart,409,'Use the browser handoff or stop this task before sending a new request.')
      requireThat(prior && previousTurnId===prior.turnId && current(this.summary(prior).state),409,sentences.steer)
      if(previousHandoffId){
        // Recheck the exact owner request immediately before interrupting.
        // A reply queued for a manual step must never cancel a newer review.
        const wait=linkedPrior?linkedSession(this,self,prior,previousHandoffId).agent?.handoff:this.handoffs.view(prior,true)
        requireThat(wait?.kind==='manual' && wait.nativeStep && wait.id===previousHandoffId &&
          wait.machineId===target && !directPhone && !prior.workflow && !prior.scheduleId &&
          !!prior.luma===luma && agentPermission===prior.agentPermission &&
          isDeepStrictEqual(chatSelection,prior.chatSelection),409,
          'The request, machine or provider changed. Review your follow-up before sending.')
        manualContext='\nUnfinished step (context only): '+JSON.stringify(wait.message)+
          '\nThe user sent a follow-up. No approval or completion was recorded. Verify the current state before acting.'
      }
      // A linked replacement occupies a slot on the requesting sender.
      // Check it before interrupting the other sender's exact worker.
      if(linkedPrior){
        requireThat(this.hasCapacity(self),429,'Finish one of your active turns first.')
        linkedHistory=linkedContext(this,self,linkedPrior)
      }
      if(!linkedPrior && agent && luma && target===baseId) beamSteer=this.hub.beams?.steering(chatId,prior.turnId)
      this.stop(prior)
    }else requireThat(!prior || !(background?current(this.summary(prior).state):busy(prior.state)),409,sentences.busy)
    requireThat(this.hasCapacity(self),429,'Finish one of your active turns first.')
    const row={chatId,turnId,self,account,target,requestedTarget:target,signature:proofOfInput,text,updatedAt:stamp(),state:'running',detail:'Working on your request'}
    if(luma) row.luma=true
    if(browserStart) row.browserStart=true
    if(browserOnly) Object.assign(row,{browserOnly:true,browserAddress:browserStart,browserOrigin:new URL(browserStart).origin})
    if(browserOnly && luma && continuation?.held)
      Object.assign(row,{browserChatId:continuation.browserChatId,browserTurnId:continuation.browserTurnId})
    if(chatSelection) row.chatSelection=chatSelection
    if(parent || delegated){
      row.parentChatId=parent?.chatId||prior.parentChatId
      row.parentTurnId=parent?.turnId||prior.parentTurnId
    }
    if(agentPermission && !directPhone){
      row.agentPermission=agentPermission
      row.permissionProvider=allowed.provider
    }else if(!directPhone && (resumeTurnId || delegated) && prior?.agentPermission){
      requireThat(allowed.canConfigure && prior.permissionProvider===allowed.provider &&
        allowed.permissionModes?.some(mode=>mode.id===prior.agentPermission),409,'The permission for this checkpoint is no longer available.')
      row.agentPermission=prior.agentPermission
      row.permissionProvider=allowed.provider
    }
    if(goalSelection) row.goalSelection=goalSelection
    if(agentGoal){
      row.agentGoalId=agentGoal.id
      const put=this.putGoal(agentGoal,null)
      if(put) await put
    }
    else if(agent && prior?.agentGoalId && (steer || resumeTurnId)){
      const goal=this.goalRows(self).find(g=>g.id===prior.agentGoalId && g.owner===self && g.chatId===chatId && g.turnId===prior.turnId)
      if(goal){
        const moved=this.putGoal({...goal,turnId,currentTarget:target},goal)
        if(moved) await moved
        row.agentGoalId=goal.id
        if(prior.goalSelection) row.goalSelection=prior.goalSelection
        updateAgentGoal(this.hub,row)
      }
    }
    if(scheduled){
      Object.assign(row,{scheduleId:scheduled.id,scheduleName:scheduled.name})
      if(scheduled.useDevicePolicy===true) row.useDevicePolicy=true
      if(scheduled.nativeSchedule) row.nativeSchedule=scheduled.nativeSchedule
    }
    if(agent || thread.some(r=>r.agent || r.hadAgent)) row.hadAgent=true
    if(browserOnly) this.#manual.add(row)
    else this.remember(row)
    const controller=new AbortController()
    this.active.set(row,controller)
    if(allowed) this.handoffs.bind(row,allowed)
    // A client's history can include local tmux session names. Rebuild
    // context from this sender's verified rows when that tool was used.
    const privateRead=r=>r.engine?.type==='observation' && r.engine.name==='tmux'
    // Refresh only a read the same sender actually completed in the
    // immediately preceding turn. No client-provided history or command
    // is replayed, and a change of target breaks the chain.
    const refresh=!modelFirst && !resumeTurnId && !scheduled && !steer && target===baseId && prior?.target===target &&
      prior.state==='complete' && privateRead(prior) && prior.liveQuery &&
      sessionFollowUp(typed,prior.liveQuery)
    const query=refresh||typed
    // A client can still have the original “waiting” reply after a remote
    // action finishes. Rebuild these turns from the sender's current receipts.
    const recent=thread.slice(0,4)
    const useClient=!browserStart && !recent.some(r=>r.jobId) && !thread.some(privateRead) &&
      typeof input.context==='string' && input.context.trim()
    const history=linkedPrior?linkedHistory:useClient?input.context:recent.reverse().map(r=>{
      if(r.jobId){
        const {job}=this.references(r)
        const where=r.target===baseId?'Coordinator':'Paired machine'
        return 'Luma: '+where+' · '+actionDetail(job)
      }
      return 'User: '+r.text+'\nLuma: '+(privateRead(r)?'Live session details omitted.':r.reply||r.detail)
    }).join('\n')
    const context=(history+(manualContext || (steer?'\nThe previous task was interrupted. Updated instructions supersede it.':''))).slice(-1300).toWellFormed()
    const worker=this.scope.run({row,controller},async()=>{
      let retained
      const retainBrowser=allowed?.canConfigure && account==='owner' && (luma || continuation?.offer) &&
        device.online && !device.shared && device.accountId===account?held=>{retained=held}:undefined
      try{
        const knowledgeRequest=resumeTurnId && prior?.agent?.goal?[prior.agent.goal,query].join('\n\n'):query
        const knowledge=goalSelection?.paired && goalSelection.universe
          ? goalSelection.universe
          : !browserOnly && this.hub.universe?.wants(self,knowledgeRequest,parent)
            ? await this.hub.universe.prepare(row,knowledgeRequest,parent,{allowImage:!!(agent && modelFirst && !directPhone &&
                row.requestedTarget===baseId && !row.chatSelection?.paired && !row.goalSelection?.paired)})
            : undefined
        this.check()
        const knowledgeContext=joinUniverse(knowledge)
        if(knowledgeContext && directPhone) throw new Problem(409,'Choose a coordinator or desktop agent to use this Universe material.')
        if(knowledgeContext && device.shared) throw new Problem(403,'Choose a machine on your own account to use Universe knowledge.')
        const result=await this.metrics.track(self,chatId,'Chat',()=>{
          if(steps) return runWorkflow(this,row,steps,allowed)
          if(agent && !directPhone) return this.hub.agent.run(self,{text:query,context,knowledge,modelFirst,attachments,browserStart,
            retainBrowser,held:continuation?.held,beamSteer,advise:input.advise,inventorySession:input.inventorySession},row,resumeTurnId?prior.agent:undefined)
          row.usage=this.metrics.startRun(self,chatId)
          return this.hub.ask(self,{...input,text:query,context},knowledgeContext?universeGuide+'\n'+knowledgeContext:undefined)
        },{turn:row,agent,directPhone,deferRequest:browserOnly})
        this.check()
        if(!modelFirst && !result.failed && privateRead(result)) row.liveQuery=query
        if(result.failed) this.withdraw(row)
        this.finish(row,result)
        this.hub.save()
        if(luma) void this.hub.universe?.review(row,result)
        if(retained && row.state==='complete' && !this.closed){
          if(luma) this.#returnBrowser(row,retained)
          else continuation.offer(retained)
          retained=undefined
        }
        return {...result,session:this.publicTurn(row)}
      }catch(e){
        if(!controller.signal.aborted && this.liveRows.includes(row)){
          this.withdraw(row)
          this.mark(row,'failed',safeError(e))
          this.hub.save()
        }
        if(!background && !controller.signal.aborted) throw e
        return {reply:row.detail,job:null,session:this.publicTurn(row)}
      }finally{
        this.active.delete(row)
        this.#workers.delete(row)
        this.handoffs.release(row)
        this.closeBrowser(row)
        if(retained?.close) void retained.close().catch(()=>{})
        if(continuation?.held?.close && !continuation.held.claimed) void continuation.held.close().catch(()=>{})
      }
    })
    if(row.parentChatId) this.#workers.set(row,worker)
    if(!background) return worker
    let timer
    try{
      return await Promise.race([worker,new Promise(resolve=>{
        timer=setTimeout(()=>resolve({background:true,session:this.publicTurn(row)}),this.grace)
      })])
    }finally{clearTimeout(timer)}
  }
}
