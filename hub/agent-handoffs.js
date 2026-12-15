// An owner decision belongs to one live turn. Keep the prompt, answer and
// resolver out of chatRuns, checkpoints, activity receipts and stream events.
import {randomUUID} from 'node:crypto'
import {Problem,requireThat} from './core.js'
import {publicPage} from './agent-public-page.js'
import {baseId} from './coordinator.js'

const decisions=new Map([['question','answer'],['approval','approve'],['browser','continue'],['computer','continue']])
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
    /(?:luma:\/\/pair\?|\/#join=|https?:\/\/[^/\s]+:[^/\s]+@|(?:token|cookie|code)\s*[:=])/i.test(value) ||
    /\b(?:(?:sk-|xai-|gh[pousr]_|github_pat_|AIza)[\w-]{10,}|eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,})/.test(value) ||
    /^(?:\d[ -]?){4,8}$/.test(value.trim()) ||
    value.split(/\s+/).some(part=>/^[\w+/=-]{32,}$/.test(part) && /[a-z]/i.test(part) && /\d/.test(part))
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
const manualAction='Do this yourself. Keep private information off screen and end screen sharing before continuing.'

export class AgentHandoffs {
  #turns=new WeakMap()
  #pending=new Map()
  #offers=new WeakMap()
  constructor(sessions){this.sessions=sessions}
  bind(row,info){
    if(!info?.canConfigure || !info.runRevision || row.scheduleId || row.account!=='owner') return
    const {self,chatId,turnId,requestedTarget}=row
    this.#turns.set(row,{self,chatId,turnId,sender:this.sessions.hub.clipOwner(self),
      requestedTarget,machine:this.sessions.hub.clipOwner(requestedTarget),
      provider:info.provider,name:info.name,revision:info.runRevision})
  }
  release(row){
    this.#turns.delete(row)
    this.#offers.delete(row)
    this.#pending.get(row)?.finish()
  }
  #check(row){
    const {hub,active,closed,rows}=this.sessions
    const turn=this.#turns.get(row)
    requireThat(turn,403,restricted)
    const {self,chatId,turnId,sender,revision,provider,name}=turn
    requireThat(!closed && active.has(row) && !active.get(row).signal.aborted &&
      row.state==='running' && row.agent && !row.agent.pending && !row.scheduleId &&
      row.self===self && row.account==='owner' && row.chatId===chatId && row.turnId===turnId &&
      rows.find(r=>r.self===self && r.chatId===chatId)===row,409,expired)
    requireThat(sender===hub.clipOwner(self) && hub.identity(self).id==='owner' &&
      hub.agent.canConfigure(self),403,restricted)
    const current=hub.agent.state(self)
    requireThat(current?.enabled && current.runRevision===revision && current.provider===provider &&
      current.name===name && row.agent.provider===name,409,expired)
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
  has(row){return this.#pending.has(row)}
  // Only a completed wait belongs to the durable run. A live start time
  // would turn an interrupted wait into hours of downtime on restart.
  inputWaitMs(row,until=Date.now()){
    const total=row.agent.inputWaitMs??0,start=this.#pending.get(row)?.started
    return start!==undefined && until>start?total+(until-start):total
  }
  async request(row,input,signal){
    const target=this.#check(row)
    requireThat(!signal?.aborted && !this.has(row),409,expired)
    const {kind,message,origin,action,machine,website}=input||{}
    requireThat(decisions.has(kind) && plain(message,1000,true),400,'Choose a short, plain-text request.')
    if(kind==='question') requireThat(!sensitive(message),400,privateAnswer)
    const prompt={message}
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
        target.id===baseId && !target.shared && target.online && publicPage(origin).origin===origin,
        400,'Check the live tab on your coordinator.')
      prompt.liveTab=input.liveTab
    }
    if(website!==undefined){
      const invalid='Choose a public page on the site under review.'
      requireThat(kind==='browser' && origin,400,invalid)
      const url=publicPage(website)
      requireThat(url.origin===origin && !sensitive(decodeURIComponent(url.href)),400,invalid)
      prompt.website=url.href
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
      this.#pending.delete(row)
      abort.removeEventListener('abort',cancel)
      if(result) resolve(result)
      else reject(new Problem(409,error))
      if(row.agent===agent) this.sessions.events.handoff(row,false,end)
    }
    this.#pending.set(row,{id:randomUUID(),kind,prompt,finish,controller,agent,started,target:row.target})
    abort.addEventListener('abort',cancel,{once:true})
    this.sessions.events.handoff(row,true,started)
    return promise
  }
  #current(row){
    const entry=this.#pending.get(row)
    if(!entry) return
    try{
      const target=this.#check(row)
      if(entry.kind==='computer') entry.prompt.machine=this.#computer(row,target,entry.prompt.machineId)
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
    if(full && entry.kind==='computer') result.canRequestScreen=row.self!==baseId && result.machineId===baseId &&
      this.sessions.hub.assistance?.status(row.self)?.canRequest===true
    return result
  }
  // Between browser operations, the owner can take control even while a
  // model is thinking. Each offer expires before its decision is processed.
  offer(row,tab,take){
    const offer={id:randomUUID(),tab,take}
    this.#offers.set(row,offer)
    return ()=>this.#offers.delete(row)
  }
  browserControl(row){
    const offer=this.#offers.get(row)
    if(offer && row.state==='running' && !this.has(row)){
      try{
        const target=this.#check(row)
        if(target.id===baseId && target.online && !target.shared) return {id:offer.id,tab:offer.tab}
      }catch{/* This workspace is no longer allowed to take over. */}
    }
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
    requireThat(Object.keys(data).every(k=>['op','chatId','turnId','handoffId','decision','answer'].includes(k)) &&
      (decision==='decline' || decision===decisions.get(entry.kind) ||
        (decision==='takeover' && entry.kind==='approval' && !!entry.prompt.liveTab)) &&
      (decision==='answer' || !Object.hasOwn(data,'answer')),400,'Choose a response for this request.')
    // Only the host sees pending and live sessions belonging to other senders.
    if(entry.kind==='computer' && entry.prompt.machineId===baseId && decision==='continue')
      requireThat(!this.sessions.hub.assistance?.status(baseId)?.session,409,'End the screen request or sharing session before continuing.')
    if(decision==='answer'){
      requireThat(plain(answer,1000,true),400,'Write a plain-text answer of up to 1,000 characters.')
      requireThat(!sensitive(answer),400,privateAnswer)
      entry.finish({decision,answer:answer.trim()})
    }else if(decision==='decline') entry.finish(null,'You declined the request.')
    else entry.finish({decision})
    return {ok:true}
  }
}
