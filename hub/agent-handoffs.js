// An owner decision belongs to one live turn. Do not save review prompts,
// answers or resolvers. The initial browser task becomes a chat prompt.
import {randomUUID} from 'node:crypto'
import {Problem,requireThat} from './core.js'
import {publicPage,browserPage} from './agent-public-page.js'
import {nativeDesktopStep,macConnection} from '../web/desktop-button.js'
import {baseId} from './coordinator.js'
import {linkedManualScreen,linkedViewer} from './linked-history.js'
import {privatePairing} from './pairing-code.js'
import {browserErrorStatus,validFrame} from './browser-frame.js'

export const browserTaskQuestion='What would you like Luma to do in this tab?'
// A site may redirect its root to www. Offer only the submitted path in a
// fresh context, never a destination path or parameters supplied by the site.
export function wwwAlternative(start,destination){
  try{
    const url=new URL(start)
    if(url.hostname.startsWith('www.')) return
    const other=publicPage('https://www.'+url.hostname+url.pathname)
    if(publicPage(destination).origin===other.origin) return other
  }catch{ /* Ineligible redirects stay outside the approved origin. */ }
}

const decisions=new Map([['question','answer'],['approval','approve'],['browser','continue'],['computer','continue'],['manual','continue']])
const expired='This request is no longer active. Check the latest turn.'
const restricted='Only the owner can respond from the original workspace.'
const plain=(value,max,multiline=false)=>typeof value==='string' && value.length<=max && value.trim() &&
  value.isWellFormed() && !/[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(multiline?value.replace(/[\r\n]/g,''):value)
const privateAnswer='Keep passwords, keys and verification codes out of Agent. Enter them directly on the trusted site.'
// Best effort only. A person may need to sign in on their machine, but the
// browser handoff accepts only continue/decline and never takes that input.
export function sensitive(text){
  const value=text.normalize('NFKC').replace(/\p{Cf}/gu,'')
  return /\b(?:pass(?:word|wd|phrase|code)s?|pin|otp|one[- ]?time (?:code|password)|(?:verification|sign[- ]?in|security|recovery|backup|login) codes?|(?:api|private|secret)[ _-]?keys?|secret|(?:access|auth|refresh|session)[ _-]?token|bearer)\b/i.test(value) ||
    privatePairing(value) || /(?:\/#join=|https?:\/\/[^/\s]+:[^/\s]+@|(?:token|cookie|code)\s*[:=])/i.test(value) ||
    /\b(?:(?:sk-|xai-|gh[pousr]_|github_pat_|AIza)[\w-]{10,}|eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,})/.test(value) ||
    /^(?:\d[ -]?){4,8}$/.test(value.trim()) ||
    value.split(/\s+/).some(part=>/^[\w+/=-]{32,}$/.test(part) && /[a-z]/i.test(part) && /\d/.test(part))
}

// A native decision is scoped to one running worker. The machine identity
// comes from the active turn, never from provider text or the paired peer.
export function validNativeStep(input){
  if(!input || input.nativeStep!==true || !['approval','manual','question'].includes(input.kind) ||
    !plain(input.message,1000,true) || sensitive(input.message) ||
    Object.keys(input).some(k=>!['nativeStep','kind','message','action'].includes(k))) return false
  if(input.kind==='approval'){
    if(!plain(input.action,500) || sensitive(input.action)) return false
  }else if(Object.hasOwn(input,'action') || input.kind==='manual' && riskyInstruction(input.message)) return false
  return !/[\p{Cf}\u2028\u2029]/u.test(input.message+(input.action||''))
}

// A manual step is a plain instruction, never a request for privileged work
// or an answer. It grants no access to the selected device.
function riskyInstruction(text){
  const words=text.normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu,'').toLowerCase().replace(/[\s_.\p{Pd}]+/gu,' ')
  return sensitive(text) || sensitive(words) || /:\/\/|\b\d{4,8}\b/.test(words) ||
    /\b(?:codes?|pass ?(?:words?|phrases?|keys?)|credentials?|tokens?|recovery key|sign ?in|log ?in|unlock|authenticat\w*|verif\w*|(?:re|h)?captcha|robot check|human check|(?:2|two|multi) ?factor|2fa|mfa|one time|qr)\b/.test(words) ||
    /\b(?:security|privacy|permissions?|firewall|antivirus|gatekeeper|accessibility|full disk access|screen (?:recording|sharing|control)|remote (?:access|control)|admin(?:istrator)?|elevate|privileges?|bypass|disable (?:safeguards?|protection)|grant .{0,40}access)\b/.test(words) ||
    /\b(?:terminal|iterm2?|console|devtools|developer tools|shell|power ?shell|command (?:line|prompt)|cmd|scripts?|sudo|bash|zsh|ssh|run (?:a |the )?command)\b/.test(words)
}
const manualAction='Do this yourself, then continue. Stop sharing before any private step.'

// A model may flag any effect. Known high-impact controls must also
// supply a concrete assessment before a proposal can reach the person.
const consequential=/\b(delete|erase|destroy|discard|overwrite|remove|revoke|publish|share|submit|send|transfer|purchase|grant|invite|unsubscribe|terminate|reset|disable|make public|cancel subscription|close account|empty trash|drop|purge|wipe|deploy|merge|commit|apply changes|replace|allow access|export|email|post|buy|pay|place order|book|subscribe|refund)\b/i
function assessment(input,prompt){
  const {action,impact,alternative}=input
  for(const [key,value] of Object.entries({impact,alternative})){
    if(value===undefined) continue
    requireThat(plain(value,180) && !sensitive(value),400,'Describe the effect and safer option briefly, without private data.')
    prompt[key]=value.trim()
  }
  if(impact!==undefined || alternative!==undefined || consequential.test(action.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/[\s_\p{Pd}]+/gu,' '))){
    requireThat(prompt.impact && prompt.alternative && prompt.impact!==prompt.alternative,400,
      'Check the target and consequences first. Include impact and alternative in this action, or hand the tab to the person.')
  }
}

export class AgentHandoffs {
  #turns=new WeakMap()
  #pending=new Map()
  #offers=new WeakMap()
  #actions=new WeakMap()
  #approvals=new Map()
  constructor(sessions){this.sessions=sessions}
  bind(row,info){
    if(!info?.canConfigure || !info.runRevision || row.scheduleId || row.account!=='owner') return
    const {self,chatId,turnId,requestedTarget}=row
    this.#turns.set(row,{self,chatId,turnId,sender:this.sessions.hub.clipOwner(self),
      requestedTarget,machine:this.sessions.hub.clipOwner(requestedTarget),
      provider:info.provider,name:info.name,revision:info.runRevision,
      selected:row.chatSelection?.name||row.goalSelection?.name||info.name})
  }
  release(row){
    this.#turns.delete(row)
    this.#actions.delete(row)
    this.#offers.delete(row)
    this.#pending.get(row)?.finish()
  }
  #check(row,pending){
    const {hub,active,closed,liveRows}=this.sessions
    const turn=this.#turns.get(row)
    requireThat(turn,403,restricted)
    const {self,chatId,turnId,sender,revision,provider,name}=turn
    requireThat(!closed && active.has(row) && !active.get(row).signal.aborted &&
      row.state==='running' && row.agent && (!row.agent.pending || row.agent.pending===pending) && !row.scheduleId &&
      row.self===self && row.account==='owner' && row.chatId===chatId && row.turnId===turnId &&
      liveRows.find(r=>r.self===self && r.chatId===chatId)===row,409,expired)
    requireThat(sender===hub.clipOwner(self) && hub.identity(self).id==='owner' &&
      hub.agent.canConfigure(self),403,restricted)
    const current=hub.agent.state(self)
    requireThat(current?.enabled && current.runRevision===revision && current.provider===provider &&
      current.name===name && row.agent.provider===turn.selected,409,expired)
    const target=hub.device(row.target,self)
    if(row.requestedTarget && row.requestedTarget!==row.target) hub.device(row.requestedTarget,self)
    return target
  }
  #computer(row,target,id){
    const turn=this.#turns.get(row)
    requireThat(id===turn.requestedTarget && id===row.requestedTarget && id===target.id &&
      turn.machine===this.sessions.hub.clipOwner(id) && target.accountId===row.account &&
      !target.shared && target.platform!=='web',403,'Choose the original device on your own account.')
    requireThat(target.online && plain(target.name,100),409,'The selected device is unavailable.')
    return target.name
  }
  // A manual takeover withdraws one immutable proposal. The cancel and
  // claim happen in the same tick. Only this live worker can enter the wait.
  offerAction(row,job){
    if(!this.#turns.has(row) || row.scheduleId || row.requestedTarget!==job.target ||
      row.account!=='owner' || job.action==='shortcut') return
    const action={job,agent:row.agent,claimed:false}
    this.#actions.set(row,action)
    return action
  }
  takeoverJob(row){
    const action=this.#actions.get(row)
    if(!action || action.claimed || action.agent!==row.agent) return
    const {job}=action
    if(row.agent?.pending!==job.id || job.from!==row.self || job.status!=='pending' ||
      job.approvedUntil || !this.sessions.hub.data.jobs.includes(job) || this.has(row) ||
      !row.agent.steps.some(s=>s.jobId===job.id && s.state==='running' && s.target===job.target)) return
    try{
      const target=this.#check(row,job.id)
      this.#computer(row,target,job.target)
      this.sessions.hub.reviewTarget(row.self,job)
      return job.id
    }catch{return}
  }
  canReviewAction(row,job){
    try{
      return this.#check(row,job.id).id===job.target && row.agent.pending===job.id
    }catch{return false}
  }
  // Only immutable proposals from this live, owner-initiated conversation
  // qualify. Never broaden an approval to another host or an arbitrary URL.
  #scope(self,job){
    const row=this.sessions.liveRows.find(r=>r.self===self && r.agent?.pending===job.id)
    if(!row || row.parentChatId || row.agentGoalId || row.workflow || row.historyCleared ||
       row.chatSelection?.phone || row.browserOnly || row.scheduleId || job.from!==self ||
       this.sessions.hub.data.chatArchives?.[self]?.includes(row.chatId) ||
       this.takeoverJob(row)!==job.id) return
    const turn=this.#turns.get(row)
    let description,origin,browser
    if(job.action==='note') description='Save notes'
    else if(job.action==='open_url'||job.action==='browse'){
      try{
        const link=job.action==='browse'?JSON.parse(job.value):{url:job.value}
        origin=publicPage(link.url).origin
        browser=link.browser
        description='Open links from '+origin+(browser?' in '+browser:'')
      }catch{return}
    }else return
    const label=description+' on '+this.sessions.hub.device(job.target,self).name
    const choice=row.chatSelection
    const key=JSON.stringify([self,row.chatId,job.target,job.action,origin,browser,turn.revision,
      turn.selected,choice?.id,choice?.providerRevision,choice?.options,row.agentPermission])
    return {key,label,chatId:row.chatId,self,sender:turn.sender,machine:turn.machine}
  }
  approvalHint(self,job){
    const grant=this.#scope(self,job)
    return grant?{canApproveChat:true,approvalScope:grant.label}:{}
  }
  remember(self,job){
    const grant=this.#scope(self,job)
    requireThat(grant,409,'Review this action once in the current chat.')
    this.#approvals.set(grant.key,grant)
    if(this.#approvals.size>128) this.#approvals.delete(this.#approvals.keys().next().value)
    return ()=>{if(this.#approvals.get(grant.key)===grant) this.#approvals.delete(grant.key)}
  }
  approved(self,job){
    if(!this.#approvals.size) return false
    const next=this.#scope(self,job)
    const old=next && this.#approvals.get(next.key)
    return !!old && old.sender===next.sender && old.machine===next.machine && old.label===next.label
  }
  clearApprovals(self,chatId){
    for(const [key,grant] of this.#approvals)
      if(grant.self===self && (!chatId || chatId===grant.chatId)) this.#approvals.delete(key)
  }
  async takeAction(row,jobId){
    requireThat(jobId && jobId===this.takeoverJob(row),409,'This action is no longer waiting for you.')
    const action=this.#actions.get(row)
    action.claimed=true
    try{
      await this.sessions.hub.resolve(row.self,jobId,{status:'cancelled'})
      return {ok:true}
    }catch(error){
      this.#actions.delete(row)
      throw error
    }
  }
  // Advisory UI flags alone cannot authorize a guided session. Any
  // applicable private browser step takes precedence over an ordinary one.
  screenMode(self,target){
    let mode
    for(const [row,entry] of this.#pending){
      if(row.target!==target || row.self!==self && !linkedViewer(this.sessions,self,row)) continue
      if(entry.kind==='browser'){
        if(!entry.screenCheck?.()) return 'private'
        mode='manual'
      }else if(entry.kind==='computer' || entry.kind==='manual') mode='manual'
    }
    return mode
  }
  manualScreen(self,target,id){
    for(const [row,entry] of this.#pending){
      if(entry.id!==id || row.target!==target || entry.kind!=='manual' || entry.prompt.machineId!==target) continue
      const prompt={kind:entry.kind,...entry.prompt}
      if(row.self!==self && !linkedManualScreen(this.sessions,self,row,prompt)) return false
      return nativeDesktopStep(prompt) && this.#current(row)===entry
    }
    return false
  }
  // Only the authenticated Mac launcher can claim a chat button. The
  // request stays live through confirmation, countdown and foreground check.
  claimLocalButton(id){
    for(const [row,entry] of this.#pending){
      const button=entry.prompt.localButton
      if(entry.id!==id || !button || entry.claimed || this.#current(row)!==entry) continue
      entry.claimed=true
      const current=()=>this.#current(row)===entry
      return {id,action:entry.prompt.action,...button,current,
        pressed(){if(current()) entry.finish({decision:'pressed'})}}
    }
    throw new Problem(409,expired)
  }
  desktopReserved(target){
    for(const [row,entry] of this.#pending)
      if((entry.prompt.machineId||row.target)===target && ['browser','computer','manual'].includes(entry.kind)) return true
    return false
  }
  has(row){return this.#pending.has(row)}
  // Only a completed wait belongs to the durable run. A live start time
  // would turn an interrupted wait into hours of downtime on restart.
  inputWaitMs(row,until=Date.now()){
    const total=row.agent.inputWaitMs??0,start=this.#pending.get(row)?.started
    return start!==undefined && until>start?total+(until-start):total
  }
  async request(row,input,signal,pairedTarget,localButton){
    const target=this.#check(row)
    requireThat(!signal?.aborted && !this.has(row),409,expired)
    const {kind,message,origin,action,machine,website}=input||{}
    requireThat(decisions.has(kind) && plain(message,1000,true),400,'Choose a short, plain-text request.')
    if(kind==='question') requireThat(!sensitive(message),400,privateAnswer)
    if(row.browserOnly){
      const tab=kind==='browser' && input.browserMode==='background' && origin===row.browserOrigin
      const task=kind==='question' && row.browserReturned && message===browserTaskQuestion
      const alternative=kind==='approval' && !input.liveTab && !input.canOpenWindow && !row.browserReturned &&
        input.browserMode==='background' && row.browserOrigin===new URL(row.browserAddress).origin &&
        wwwAlternative(row.browserAddress,origin)
      requireThat(tab || task || alternative && action==='Open '+alternative.href,409,
        'Review the open tab before giving Luma a task.')
    }
    const prompt={message}
    // Only a chat using the selected desktop's own provider can mirror
    // reviews. The peer never supplies the machine identity.
    const paired=pairedTarget!==undefined
    if(input.nativeStep===true){
      const machineId=paired?pairedTarget:baseId
      const selection=row.chatSelection
      requireThat(validNativeStep(input) && !row.browserOnly && !row.scheduleId &&
        (!paired || machineId!==baseId && selection?.chat && selection.host===machineId &&
          selection.target===machineId && (row.luma || row.parentChatId)),409,expired)
      prompt.nativeStep=true
      prompt.machineId=machineId
      prompt.machine=this.#computer(row,target,machineId)
      // Keep both checks in the same manual handoff, including when an
      // older worker mentions only the possible trust step on the phone.
      prompt.message=macConnection(input,target.platform) || message
      if(localButton){
        requireThat(!paired && row.self===baseId && target.id===baseId && target.platform==='macos' &&
          !row.parentChatId && !row.goalSelection?.paired && kind==='approval' &&
          action==='Click “'+localButton.label+'” in '+localButton.application,409,expired)
        prompt.localButton={application:localButton.application,label:localButton.label}
      }
    }else if(paired){
      const selection=row.chatSelection
      requireThat((kind==='browser' || kind==='approval') && origin && action && selection?.chat &&
        pairedTarget!==baseId && pairedTarget===selection.host && pairedTarget===selection.target &&
        (row.luma || row.parentChatId) && machine===this.#computer(row,target,pairedTarget),403,restricted)
      prompt.machineId=pairedTarget
    }
    requireThat(kind!=='manual' || prompt.nativeStep,400,'Choose a supported request.')
    if(kind==='computer'){
      requireThat(Object.keys(input).every(key=>['kind','message','machineId'].includes(key)) &&
        typeof input.machineId==='string' && !riskyInstruction(message),400,'Ask for a simple manual step without private information or security changes.')
      prompt.machineId=input.machineId
      prompt.machine=this.#computer(row,target,input.machineId)
      prompt.action=manualAction
    }else for(const [key,value,max] of [['origin',origin,300],['action',action,500],['machine',machine,100]]){
      if(value===undefined) continue
      requireThat(plain(value,max),400,'Use short, plain-text request details.')
      prompt[key]=value
    }
    if(input.liveTab!==undefined){
      requireThat((kind==='approval'||kind==='browser') && typeof input.liveTab==='string' &&
        /^b[1-9]\d{0,7}$/.test(input.liveTab) && origin && action && machine && !website &&
        (target.id===baseId || paired) && !target.shared && target.online && publicPage(origin).origin===origin,
        400,'Check the live tab on the selected computer.')
      prompt.liveTab=input.liveTab
      if(kind==='approval') assessment(input,prompt)
    }
    if(website!==undefined){
      const invalid='Choose a public page on the site under review.'
      requireThat(kind==='browser' && origin,400,invalid)
      const url=publicPage(website)
      requireThat(url.origin===origin && !sensitive(decodeURIComponent(url.href)),400,invalid)
      prompt.website=url.href
      if(row.browserOnly && browserErrorStatus(input.browserStatus)) prompt.browserStatus=input.browserStatus
    }
    const {browserMode,canOpenWindow,preview}=input
    if(browserMode!==undefined){
      requireThat(['approval','browser'].includes(kind) && ['background','visible'].includes(browserMode) &&
        (target.id===baseId || paired) && target.online && !target.shared && origin && action && machine &&
        publicPage(origin).origin===origin,400,'Check this browser request.')
      prompt.browserMode=browserMode
      if(canOpenWindow!==undefined){
        requireThat(typeof canOpenWindow==='boolean' && browserMode==='background' && !input.liveTab &&
          kind==='approval',400,'Check the window choice.')
        prompt.canOpenWindow=canOpenWindow
      }
      if(typeof preview==='function' && input.liveTab && kind==='approval' && browserMode==='background')
        prompt.canPreview=true
      if(input.liveTab && browserMode==='background' &&
        (kind==='browser'?typeof input.surface==='function':input.canControl===true)) prompt.canControl=true
    }
    const controller=this.sessions.active.get(row),agent=row.agent,started=Date.now()
    const abort=signal && signal!==controller.signal?AbortSignal.any([controller.signal,signal]):controller.signal
    const {promise,resolve,reject}=Promise.withResolvers()
    const cancel=()=>finish()
    const finish=(result,error=expired)=>{
      if(this.#pending.get(row)?.finish!==finish) return
      // Stop records the terminal wall clock before aborting its worker.
      const end=row.state==='running'?Date.now():Date.parse(row.updatedAt)
      if(row.agent===agent) agent.inputWaitMs=this.inputWaitMs(row,end)
      const local=this.sessions.hub.assistance
      const stopLocal=localButton && local?.session?.button?.id===this.#pending.get(row).id
      this.#pending.delete(row)
      if(stopLocal) local.stop()
      abort.removeEventListener('abort',cancel)
      if(result) resolve(result)
      else reject(new Problem(409,error))
      if(row.agent===agent) this.sessions.events.handoff(row,false,end)
    }
    const screenCheck=kind==='browser' && prompt.liveTab && typeof input.screenCheck==='function'?input.screenCheck:undefined
    this.#pending.set(row,{id:randomUUID(),kind,prompt,finish,controller,agent,started,target:row.target,screenCheck,
      ...(prompt.canPreview?{preview}:{}),...(prompt.canControl && kind==='browser'?{surface:input.surface}:{})})
    // Apply manual-only or private scope before surfacing the handoff.
    // Local app tasks also check reservations from other workspaces.
    const screen=this.sessions.hub.assistance
    if(screen?.session && (screen.session.nativeTask || kind==='computer' || kind==='browser' || kind==='manual')) screen.expire()
    abort.addEventListener('abort',cancel,{once:true})
    this.sessions.events.handoff(row,true,started)
    return promise
  }
  #current(row){
    const entry=this.#pending.get(row)
    if(!entry) return
    try{
      const target=this.#check(row)
      if(entry.prompt.nativeStep){
        const id=entry.prompt.machineId
        requireThat((id===baseId || id===row.chatSelection?.host && id===row.chatSelection?.target) &&
          entry.prompt.machine===this.#computer(row,target,id),409,expired)
      }else if(entry.kind==='computer') entry.prompt.machine=this.#computer(row,target,entry.prompt.machineId)
      else if(entry.prompt.machineId) requireThat(entry.prompt.machineId===row.chatSelection?.host &&
        entry.prompt.machine===this.#computer(row,target,entry.prompt.machineId),409,expired)
      if(entry.controller===this.sessions.active.get(row) && entry.agent===row.agent && entry.target===row.target)
        return entry
    }catch{ /* Never publish old requests from a revoked sender or provider. */ }
    entry.finish()
  }
  revalidate(){
    for(const row of this.#pending.keys()) this.#current(row)
  }
  view(row,full=false){
    const entry=this.#current(row)
    if(!entry) return
    const result={id:entry.id,kind:entry.kind,...(full?entry.prompt:{})}
    if(full && row.self!==baseId && entry.screenCheck?.() &&
      this.sessions.hub.assistance?.status(row.self)?.canRequest===true) result.canRequestScreen=true
    if(full && entry.kind==='computer'){
      const access=this.sessions.hub.assistance?.status(row.self)
      result.canRequestScreen=result.machineId!==row.self && (access?.targets?.some(t=>
        t.id===result.machineId && t.canRequest===true) ?? (result.machineId===baseId && access?.canRequest===true))
    }
    return result
  }
  // Between browser operations, the owner can take control even while a
  // model is thinking. Each offer expires before its decision is processed.
  offer(row,tab,take,browserMode,canControl,machineId,preview){
    const offer={id:randomUUID(),tab,take,browserMode,canControl,machineId}
    if(browserMode==='background' && canControl===true && typeof preview==='function') offer.preview=preview
    this.#offers.set(row,offer)
    return ()=>this.#offers.get(row)===offer && this.#offers.delete(row)
  }
  browserControl(row){
    const offer=this.#offers.get(row)
    if(offer && row.state==='running' && !this.has(row)){
      try{
        const target=this.#check(row)
        const paired=offer.machineId && target.id!==baseId && row.chatSelection?.chat &&
          row.chatSelection.host===offer.machineId && row.chatSelection.target===offer.machineId &&
          (row.luma || row.parentChatId) && this.#computer(row,target,offer.machineId)
        if((target.id===baseId || paired) && target.online && !target.shared)
          return {id:offer.id,tab:offer.tab,...(paired?{machineId:target.id}:{}),...(offer.browserMode?{browserMode:offer.browserMode}:{}),
            ...(offer.canControl===true?{canControl:true}:{}),...(offer.preview?{canPreview:true}:{})}
      }catch{/* This workspace is no longer allowed to take over. */}
    }
  }
  // One current layout per paused tab. Consume it *before* sending a
  // mutation, including on transport failure. Never replay a lost click.
  async surface(row,handoffId,input,signal){
    const entry=this.#current(row)
    requireThat(entry && entry.id===handoffId && entry.surface && !entry.reading && !signal?.aborted,409,expired)
    const {viewId,...command}=input
    const {op,ref,value,direction}=command,count=Object.keys(input).length
    if(op==='inspect') requireThat(count===1,400,expired)
    else{
      const snapshot=entry.snapshot
      requireThat(snapshot && viewId===snapshot.id && performance.now()<snapshot.expires,409,'Refresh the tab before acting.')
      if(op==='navigate') requireThat(count===3 && snapshot.navigation &&
        browserPage(command.url).origin===entry.prompt.origin,400,'Open another site in a new browser.')
      else if(op==='history') requireThat(count===3 && ['back','forward'].includes(direction) &&
        snapshot.navigation?.[direction]===true,409,'Check this tab’s history again.')
      else if(op==='scroll') requireThat(count===3 && ['up','down'].includes(direction),400,expired)
      else{
        requireThat(['click','fill','select'].includes(op) && snapshot.refs.get(ref)?.op===op &&
          (op==='click'?count===3:(count===4 || count===5 && command.submit===true &&
            op==='fill' && snapshot.refs.get(ref).search) && plain(value,500) && !sensitive(value)),400,'Choose a current control and leave out private data.')
      }
    }
    delete entry.snapshot
    entry.reading=true
    try{
      const view=await entry.surface(command)
      requireThat(this.#current(row)===entry && !signal?.aborted,409,expired)
      const id=randomUUID()
      if(!view.private) entry.snapshot={id,navigation:view.navigation,expires:performance.now()+30000,refs:new Map(view.controls.map(c=>[c.ref,{op:c.op,search:c.search===true}]))}
      return {handoffId,liveTab:entry.prompt.liveTab,viewId:id,view}
    }finally{entry.reading=false}
  }
  async preview(row,handoffId,signal){
    const offer=this.#offers.get(row)
    if(offer && offer.id===handoffId){
      // The owner can observe this exact planning interval, without a
      // handoff, approval choice or reusable action identifier.
      const valid=()=>!signal?.aborted && this.browserControl(row)?.id===handoffId
      requireThat(offer.preview && !offer.reading && valid(),409,expired)
      offer.reading=true
      try{
        const frame=await offer.preview()
        requireThat(valid() && validFrame(frame),409,expired)
        return {handoffId,liveTab:offer.tab,preview:{frame}}
      }finally{offer.reading=false}
    }
    const entry=this.#current(row)
    requireThat(entry?.id===handoffId && entry.preview && !entry.reading && !signal?.aborted,409,expired)
    entry.reading=true
    delete entry.choice
    try{
      const {text,controls,frame}=await entry.preview()
      requireThat(entry===this.#current(row) && !signal?.aborted,409,expired)
      const previewId=randomUUID(),refs=new Map()
      const preview={text,controls:controls.map(({manualRef,...publicControl})=>{
        if(!manualRef) return publicControl
        const controlId=randomUUID()
        refs.set(controlId,manualRef)
        return {...publicControl,controlId}
      })}
      if(validFrame(frame)) preview.frame=frame
      entry.choice={previewId,refs,expires:performance.now()+30000}
      return {handoffId,liveTab:entry.prompt.liveTab,previewId,preview}
    }finally{entry.reading=false}
  }
  respond(row,data){
    const {handoffId,decision,answer}=data
    if(decision==='takeover' && handoffId && this.browserControl(row)?.id===handoffId){
      requireThat(Object.keys(data).every(k=>['op','chatId','turnId','handoffId','decision'].includes(k)),400,expired)
      const offer=this.#offers.get(row)
      this.#offers.delete(row)
      offer.take()
      return {ok:true}
    }
    const entry=this.#current(row)
    requireThat(entry && entry.id===handoffId,409,expired)
    if(decision==='click'){
      const choice=entry.choice
      requireThat(entry.preview && Object.keys(data).length===7 && choice && !entry.reading &&
        choice.previewId===data.previewId && choice.expires>performance.now() && choice.refs.has(data.controlId),
        409,'Check the current browser preview before choosing a button.')
      entry.finish({decision,ref:choice.refs.get(data.controlId)})
      return {ok:true}
    }
    requireThat(Object.keys(data).every(k=>['op','chatId','turnId','handoffId','decision','answer','browserMode','continueChat'].includes(k)) &&
      (!Object.hasOwn(data,'continueChat') || decision==='answer' && row.browserOnly && row.luma) &&
      (!Object.hasOwn(data,'browserMode') || (decision==='approve' && entry.prompt.canOpenWindow===true &&
        data.browserMode==='visible')) &&
      (decision==='decline' || decision===(entry.prompt.localButton?'continue':decisions.get(entry.kind)) ||
        (decision==='takeover' && entry.kind==='approval' && !!entry.prompt.liveTab)) &&
      (decision==='answer' || !Object.hasOwn(data,'answer')),400,'Choose a response for this request.')
    // The viewer may not see a competing request for the same host.
    if((entry.kind==='computer' || entry.kind==='manual' || entry.prompt.liveTab || entry.prompt.localButton) && decision==='continue'){
      requireThat(!entry.reading,409,'Wait for the browser to finish the current step.')
      const assistance=this.sessions.hub.assistance
      assistance?.expire()
      const share=assistance?.session
      if(share?.target===(entry.prompt.machineId||baseId)){
        requireThat(share.active && share.manual && (share.sender===row.self || linkedViewer(this.sessions,share.sender,row)) && !share.upstream && !share.nativeTask &&
          (entry.kind==='computer' || entry.kind==='manual' || entry.screenCheck?.()),409,'End the screen request or sharing session before continuing.')
        requireThat(!share.controlling && !share.terminalBusy && !share.pendingAction,409,'Wait for the current screen action to finish.')
      }
    }
    if(row.browserOnly && decision==='approve') row.browserOrigin=entry.prompt.origin
    if(row.browserOnly && decision==='continue' && entry.kind==='browser')
      row.browserReturned=!!entry.prompt.canControl
    if(decision==='answer'){
      requireThat(plain(answer,1000,true),400,'Write a plain-text answer of up to 1,000 characters.')
      requireThat(!sensitive(answer),400,privateAnswer)
      const promote=row.browserOnly
      if(data.continueChat!==undefined) this.#computer(row,this.sessions.hub.device(row.target,row.self),row.target)
      if(promote) this.sessions.promoteBrowser(row,answer.trim(),data.continueChat,this.#turns.get(row))
      entry.finish({decision,answer:answer.trim()})
      if(promote) return {ok:true,session:{...this.sessions.summary(row),browserPrompt:row.text}}
    }else if(decision==='decline') entry.finish(null,'You declined the request.')
    else entry.finish({decision,...(data.browserMode?{browserMode:data.browserMode}:{})})
    return {ok:true}
  }
}
