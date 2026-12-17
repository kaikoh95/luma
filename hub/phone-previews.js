// Frames belong to the running phone action and its originating chat.
// Never attach image bytes to a job, event, receipt or provider request.
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {phoneActions} from './planner.js'
import {validFrame} from './browser-frame.js'

const unavailable='This phone preview is no longer available.'
const lifetime=12000
const deliveries=4000
const belongs=(row,job)=>row.self===job.from && row.account==='owner' && !row.historyCleared &&
  !row.scheduleId && !row.goalId && !row.agentGoalId && row.state!=='stopped' &&
  (row.jobId===job.id || row.agent?.pending===job.id ||
    row.agent?.steps.some(step=>step.jobId===job.id && step.target===job.target))

export class PhonePreviews {
  #claims=new Map()
  #screens=new Map()
  constructor(sessions){this.sessions=sessions}
  permitted(job){
    const {hub}=this.sessions
    const phone=hub.clipOwner(job.target)
    const viewer=hub.clipOwner(job.from)
    return !this.sessions.closed && phone?.accountId==='owner' && phoneActions(phone.platform)?.includes(job.action) &&
      phone.capabilities.includes(job.action) && (job.from===baseId ||
        viewer?.platform==='web' && viewer.accountId==='owner' && Date.parse(viewer.expiresAt)>Date.now())
  }
  claim(job){
    if(!this.permitted(job)) return false
    const row=this.sessions.rows.find(row=>belongs(row,job))
    if(!row) return false
    this.#claims.set(job,{row})
    return true
  }
  release(job){
    const entry=this.#claims.get(job)
    if(!entry) return
    clearTimeout(entry.expiry)
    clearTimeout(entry.end)
    this.#claims.delete(job)
  }
  clear(device){
    for(const session of this.#screens.values()){
      if(!device || device===session.job.target || device===session.job.from) this.endScreen(session)
    }
    for(const job of this.#claims.keys()){
      if(!device || device===job.target || device===job.from) this.release(job)
    }
  }
  finish(job){
    const entry=this.#claims.get(job)
    if(!entry) return
    // A short action's receipt can reach the hub ahead of its first frame.
    entry.end=setTimeout(()=>this.release(job),lifetime).unref()
  }
  publish(self,data){
    const {jobId,image,stop}=data
    const job=this.sessions.hub.data.jobs.find(j=>j.id===jobId && j.target===self)
    const entry=this.#claims.get(job)
    requireThat(job && entry,404,unavailable)
    if(stop===true && Object.keys(data).length===3){
      this.release(job)
      return {ok:true}
    }
    const now=Date.now()
    requireThat(this.permitted(job) && belongs(entry.row,job) && this.sessions.rows.includes(entry.row) &&
      (job.status==='running' || (job.status==='done' || job.status==='failed') &&
        now-Date.parse(job.finishedAt)<=deliveries),409,unavailable)
    requireThat(Object.keys(data).length===3 && typeof image==='string' &&
      image.length<=20000 && validFrame(image),400,'Send a small JPEG phone preview.')
    requireThat(!entry.frame || now-entry.frame.at>=600,429,'Wait for the next phone frame.')
    entry.frame={image,at:now}
    clearTimeout(entry.expiry)
    entry.expiry=setTimeout(()=>{delete entry.frame},lifetime).unref()
    return {ok:true}
  }
  // Sharing a task panel never enrolls a phone in screen sharing. A fresh
  // request is answered only by that phone, via the native OS picker.
  endScreen(session){
    clearTimeout(session.timer)
    clearTimeout(session.expiry)
    this.#screens.delete(session.id)
    delete session.frame
  }
  renew(session,ttl=90000){
    clearTimeout(session.timer)
    session.expiresAt=Date.now()+ttl
    session.timer=setTimeout(()=>this.endScreen(session),ttl).unref()
  }
  current(session){
    if(!session) return false
    const {job,row}=session
    if(Date.now()>=session.expiresAt || !this.permitted(job) || !this.sessions.rows.includes(row) ||
       row.state==='stopped' || row.historyCleared || ['cancelled','declined','expired'].includes(job.status) ||
       this.sessions.hub.clipOwner(job.target)?.phoneScreen!==true){
      this.endScreen(session)
      return false
    }
    return true
  }
  describe(session){
    const {id,scope,expiresAt}=session
    return {id,state:scope?'sharing':'requested',expiresAt,...(scope?{scope}:{})}
  }
  status(self){
    for(const session of this.#screens.values()){
      const {job,row}=session
      if((job.from!==self && job.target!==self) || !this.current(session)) continue
      if(self===job.target) return {...this.describe(session),jobId:job.id,viewer:job.fromDeviceName}
      // Navigating between pages within the owner's workspace retains an
      // already-consented stream. Requests alone cannot extend the deadline.
      if(session.scope && session.expiresAt-Date.now()<60000) this.renew(session)
      return {...this.describe(session),jobId:job.id,target:job.target,chatId:row.chatId,
        turnId:row.turnId,rootChatId:row.parentChatId||row.chatId}
    }
  }
  request(row,jobId){
    const {hub}=this.sessions
    const job=hub.data.jobs.find(j=>j.id===jobId && j.from===row.self)
    requireThat(job && belongs(row,job) && this.permitted(job) &&
      (job.status==='pending' || job.status==='running' ||
        ['done','failed'].includes(job.status) && Date.now()-Date.parse(job.finishedAt)<60000),409,unavailable)
    const phone=hub.device(job.target,row.self)
    requireThat(phone.online && phone.phoneScreen,409,'Open the latest Luma app on your phone.')
    for(const other of this.#screens.values()){
      if(!this.current(other)) continue
      if(other.job===job && other.row===row) return {screen:this.describe(other)}
      requireThat(other.job.from!==job.from && other.job.target!==job.target,409,'Finish the current phone share first.')
    }
    const session={id:randomUUID(),job,row}
    this.#screens.set(session.id,session)
    this.renew(session,180000)
    return {screen:this.describe(session)}
  }
  control(self,data){
    const {id,action,image,scope}=data
    const session=this.#screens.get(id)
    requireThat(session && (session.job.from===self || session.job.target===self),404,unavailable)
    if(action==='stop' && Object.keys(data).length===3){
      this.endScreen(session)
      return {ok:true}
    }
    requireThat(self===session.job.target && this.current(session),403,unavailable)
    requireThat(action==='frame' && Object.keys(data).length===5 && ['app','screen'].includes(scope) &&
      (!session.scope || session.scope===scope) && typeof image==='string' && image.length<=20000 &&
      validFrame(image),400,'Send a valid screen preview for this request.')
    const now=Date.now()
    requireThat(!session.frame || now-session.frame.at>=500,429,'Wait for the next screen frame.')
    if(!session.scope) this.renew(session)
    session.scope=scope
    session.frame={image,at:now}
    clearTimeout(session.expiry)
    session.expiry=setTimeout(()=>this.endScreen(session),lifetime).unref()
    return {ok:true}
  }
  read(row,jobId,heartbeat){
    for(const session of this.#screens.values()){
      if(session.row!==row || session.job.id!==jobId || !this.current(session)) continue
      if(session.scope && session.expiresAt-Date.now()<60000) this.renew(session)
      const screen=this.describe(session)
      const ageMs=session.frame && Date.now()-session.frame.at
      if(heartbeat || !session.frame || ageMs<0 || ageMs>=lifetime) return {screen,preview:null}
      return {screen,preview:{image:session.frame.image,ageMs,live:ageMs<3000}}
    }
    const job=this.sessions.hub.data.jobs.find(j=>j.id===jobId && j.from===row.self)
    requireThat(job && belongs(row,job) && this.permitted(job),404,unavailable)
    const entry=this.#claims.get(job)
    if(heartbeat || entry?.row!==row || !entry.frame) return {preview:null}
    const {image,at}=entry.frame,ageMs=Date.now()-at
    if(ageMs<0 || ageMs>=lifetime || job.finishedAt && Date.now()-Date.parse(job.finishedAt)>=lifetime)
      return {preview:null}
    return {preview:{image,ageMs,live:job.status==='running' && ageMs<3000}}
  }
}
