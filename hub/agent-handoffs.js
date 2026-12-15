// An owner decision belongs to one live turn. Keep the prompt, answer and
// resolver out of chatRuns, checkpoints, activity receipts and stream events.
import {randomUUID} from 'node:crypto'
import {Problem,requireThat} from './core.js'
import {publicPage} from './agent-public-page.js'

const decisions=new Map([['question','answer'],['approval','approve'],['browser','continue']])
const expired='This request is no longer active. Check the latest turn.'
const restricted='Only the owner can respond from the original workspace.'
const plain=(value,max,multiline=false)=>typeof value==='string' && value.length<=max && value.trim() &&
  value.isWellFormed() && !/[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(multiline?value.replace(/[\r\n]/g,''):value)
const privateAnswer='Keep passwords, keys and verification codes out of Agent. Enter them directly on the trusted site.'
// Best effort only. A person may need to sign in on their machine, but the
// browser handoff accepts only continue/decline and never takes that input.
function sensitive(text){
  const value=text.normalize('NFKC').replace(/\p{Cf}/gu,'')
  return /\b(?:pass(?:word|wd|phrase|code)s?|pin|otp|one[- ]?time (?:code|password)|(?:verification|sign[- ]?in|security|recovery|backup|login) codes?|(?:api|private|secret)[ _-]?keys?|secret|(?:access|auth|refresh|session)[ _-]?token|bearer)\b/i.test(value) ||
    /(?:luma:\/\/pair\?|\/#join=|https?:\/\/[^/\s]+:[^/\s]+@|(?:token|cookie|code)\s*[:=])/i.test(value) ||
    /\b(?:(?:sk-|xai-|gh[pousr]_|github_pat_|AIza)[\w-]{10,}|eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,})/.test(value) ||
    /^(?:\d[ -]?){4,8}$/.test(value.trim()) ||
    value.split(/\s+/).some(part=>/^[\w+/=-]{32,}$/.test(part) && /[a-z]/i.test(part) && /\d/.test(part))
}

export class AgentHandoffs {
  #turns=new WeakMap()
  #pending=new Map()
  constructor(sessions){this.sessions=sessions}
  bind(row,info){
    if(!info?.canConfigure || !info.runRevision || row.scheduleId || row.account!=='owner') return
    const {self,chatId,turnId}=row
    this.#turns.set(row,{self,chatId,turnId,sender:this.sessions.hub.clipOwner(self),
      provider:info.provider,name:info.name,revision:info.runRevision})
  }
  release(row){
    this.#turns.delete(row)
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
    hub.device(row.target,self)
    if(row.requestedTarget && row.requestedTarget!==row.target) hub.device(row.requestedTarget,self)
  }
  has(row){return this.#pending.has(row)}
  // Only a completed wait belongs to the durable run. A live start time
  // would turn an interrupted wait into hours of downtime on restart.
  inputWaitMs(row,until=Date.now()){
    const total=row.agent.inputWaitMs??0,start=this.#pending.get(row)?.started
    return start!==undefined && until>start?total+(until-start):total
  }
  async request(row,input,signal){
    this.#check(row)
    requireThat(!signal?.aborted && !this.has(row),409,expired)
    const {kind,message,origin,action,machine,website}=input||{}
    requireThat(decisions.has(kind) && plain(message,1000,true),400,'Choose a short, plain-text request.')
    if(kind==='question') requireThat(!sensitive(message),400,privateAnswer)
    const prompt={message}
    for(const [key,value,max] of [['origin',origin,300],['action',action,500],['machine',machine,100]]){
      if(value===undefined) continue
      requireThat(plain(value,max),400,'Use short, plain-text request details.')
      prompt[key]=value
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
      this.#check(row)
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
    if(entry) return {id:entry.id,kind:entry.kind,...(full?entry.prompt:{})}
  }
  respond(row,data){
    const {handoffId,decision,answer}=data
    const entry=this.#current(row)
    requireThat(entry && entry.id===handoffId,409,expired)
    requireThat(Object.keys(data).every(k=>['op','chatId','turnId','handoffId','decision','answer'].includes(k)) &&
      (decision==='decline' || decision===decisions.get(entry.kind)) &&
      (decision==='answer' || !Object.hasOwn(data,'answer')),400,'Choose a response for this request.')
    if(decision==='answer'){
      requireThat(plain(answer,1000,true),400,'Write a plain-text answer of up to 1,000 characters.')
      requireThat(!sensitive(answer),400,privateAnswer)
      entry.finish({decision,answer:answer.trim()})
    }else if(decision==='decline') entry.finish(null,'You declined the request.')
    else entry.finish({decision})
    return {ok:true}
  }
}
