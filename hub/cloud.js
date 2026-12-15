// Luma task sync accepts an explicit list of application messages. It has no
// general file access or account administration. Screen sessions require local consent.
import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto'
import {windowsApps} from './planner.js'
import {eligible} from './requests.js'
import {handleOrganizer} from './organizer.js'
import {outline} from './outline.js'
import {handleClips} from './remote-clips.js'
import {Problem,requireThat} from './core.js'

export const site='https://luma.kaikoh.io'
const pinPattern=/^[a-f0-9]{64}$/
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const credential=/^[a-zA-Z0-9_-]{43}$/
const hash=s=>createHash('sha256').update(s).digest('hex')
const aad=(pin,dir)=>Buffer.from('luma.task.v1:'+dir+':'+pin)
export function seal(data,key,pin,dir){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv)
  cipher.setAAD(aad(pin,dir))
  return Buffer.concat([iv,cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()]).toString('base64url')
}
export function unseal(box,key,pin,dir){
  if(typeof box!=='string'||!/^[-_a-zA-Z0-9]+$/.test(box)) throw new Problem(400,'Invalid message.')
  const bytes=Buffer.from(box,'base64url')
  const decipher=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),bytes.subarray(0,12))
  decipher.setAAD(aad(pin,dir))
  decipher.setAuthTag(bytes.subarray(-16))
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString('utf8'))
}
export async function service(payload){
  try{
    const response=await fetch(site+'/api/tasks',{method:'POST',redirect:'error',
      headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(50000)})
    if(!response.ok) throw new Error()
    const chunks=[]
    let total=0
    for await(const chunk of response.body){
      total+=chunk.length
      if(total>1048576) throw new Error()
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString())
  }catch{
    throw new Problem(503,'Luma sync is unavailable. Check connectivity and the coordinator before retrying.')
  }
}
const typed=['state','pair','ask','sessions','agent','resources','shares','placement','unpair','destinations','goals','schedules','resolve','assist']
export async function cloudExchange(peer,path,body,send=service){
  const job=/^jobs\/([0-9a-f-]{36})\/resolve$/.exec(path)
  const op=job?'resolve':path
  requireThat(typed.includes(op),403,'This feature requires a direct private connection.')
  const data=body?JSON.parse(body.toString()):{}
  const pin=peer.pin,key=hash(peer.token||data.code),request=randomUUID()
  const box=seal({op,data,id:job?.[1],request,at:Date.now(),token:peer.token},key,pin,'request')
  requireThat(box.length<=32768,413,'Shorten your request.')
  try{
    const res=await send({op:'send',pin,box})
    const message=unseal(res.box,key,pin,'response')
    requireThat(message.request===request && Number.isInteger(message.status) && message.data && typeof message.data==='object',502,'Unexpected response.')
    if(message.status!==200) throw new Problem(message.status,String(message.data.error||'Request rejected.').slice(0,360))
    return message.data
  }catch(e){
    if(e instanceof Problem) throw e
    throw new Problem(502,'Cannot verify this response. Check the coordinator before retrying.')
  }
}

export class CloudTasks {
  constructor(hub,services,send=service){
    this.hub=hub
    this.services=services
    this.send=send
    this.routes=new Map()
    this.stopped=false
    this.last=0
    this.delay=0
    this.busy=false
  }
  get active(){return this.hub.data.cloud?.expires>Date.now()}
  get status(){
    return {enabled:this.active,connected:this.active && this.last>Date.now()-65000,
      expires:this.hub.data.cloud?.expires,available:this.hub.data.devices.filter(d=>d.cloudPin).length}
  }
  async setup({ticket,disable}){
    const hub=this.hub
    if(disable===true){
      const key=hub.data.cloud?.key
      delete hub.data.cloud
      if(hub.invite?.cloudPin) hub.invite=null
      for(const d of [...hub.data.devices]) if(d.cloudPin) hub.unpair(d.id,false)
      this.routes.clear()
      hub.save()
      if(key) await this.send({op:'disable',key}).catch(()=>{})
      return {ok:true}
    }
    requireThat(!hub.data.cloud && !this.enabling,409,'Disconnect the previous cloud link first.')
    const value=String(ticket||'').trim().replace(/^luma:\/\/sync\?/,'')
    requireThat(credential.test(value),400,'Paste the setup code from your signed-in Luma website.')
    this.enabling=true
    try{
      const {key,expires}=await this.send({op:'register',ticket:value})
      requireThat(credential.test(key) && Number.isSafeInteger(expires) && expires>Date.now(),502,'Invalid registration.')
      hub.data.cloud={key,expires}
      hub.save()
      this.delay=0
      this.last=Date.now()
      return {ok:true}
    }finally{this.enabling=false}
  }
  async invite(accountId,browser){
    this.hub.account(accountId)
    requireThat(this.active,403,'Connect Luma sync first.')
    const pin=randomBytes(32).toString('hex'),key=this.hub.data.cloud.key
    await this.send({op:'create',key,pin})
    requireThat(this.hub.data.cloud?.key===key,409,'Sync settings changed.')
    const ticket=this.hub.createInvite(accountId)
    ticket.cloudPin=pin
    ticket.browser=browser===true
    this.delay=0
    return {link:'luma://pair?'+new URLSearchParams({url:site,pin,code:ticket.code}),expires:ticket.expires}
  }
  async process(task,key){
    if(this.stopped || key!==this.hub.data.cloud?.key || !this.active || !task || typeof task.box!=='string' ||
       task.box.length>32768 || !pinPattern.test(task.pinHash) || typeof task.id!=='string') return
    const hub=this.hub,i=hub.invite
    const pending=i?.cloudPin && hash(i.cloudPin)===task.pinHash && i.expires>Date.now()
    const peer=pending?null:hub.data.devices.find(d=>d.cloudPin && hash(d.cloudPin)===task.pinHash)
    if(!pending && !peer) return
    const pin=pending?i.cloudPin:peer.cloudPin,secret=pending?hash(i.code):peer.hash
    let msg
    try{msg=unseal(task.box,secret,pin,'request')}catch{return}
    const request=msg?.request
    if(!uuid.test(request)) return
    let status=200,data
    try{
      requireThat(Number.isSafeInteger(msg.at) && Math.abs(Date.now()-msg.at)<60000,409,'Request expired. Check your clock.')
      requireThat(msg.data && typeof msg.data==='object' && !Array.isArray(msg.data) && JSON.stringify(msg.data).length<=16384,400,'Invalid task data.')
      if(pending){
        requireThat(msg.op==='pair' && msg.data.code===i.code && (msg.data.platform==='web')===i.browser,403,'Wrong invitation type.')
        await this.send({op:'activate',key,pin})
        requireThat(!this.stopped && i===hub.invite && key===hub.data.cloud?.key,409,'Pairing changed.')
        data=hub.pair(msg.data,i.browser)
        this.routes.set(pin,true)
      }else{
        requireThat(typeof msg.token==='string' && credential.test(msg.token) && hash(msg.token)===peer.hash,401,'Unpaired device.')
        const self=hub.authenticate(msg.token,peer.platform==='web',pin)
        requireThat(self===peer.id,403,'Device mismatch.')
        // Persist mutation IDs before execution. A delayed duplicate across a
        // process restart can only retrieve a conflict, never repeat an action.
        if(!['resources','state','clips','catalog'].includes(msg.op) && !(msg.op==='sessions' && msg.data.op==='status') && !(msg.op==='assist' && msg.data.op==='frame')){
          peer.history=(peer.history||[]).filter(r=>r.until>Date.now())
          requireThat(peer.history.length<120 && !peer.history.some(r=>r.id===request),409,'Duplicate or too many requests. Check activity.')
          peer.history.push({id:request,until:msg.at+61000})
          hub.save()
        }else{
          this.readIds??=new Map()
          for(const [r,end] of this.readIds) if(end<Date.now()) this.readIds.delete(r)
          requireThat(!this.readIds.has(request) && msg.at>this.started,409,'Refresh this request.')
          this.readIds.set(request,msg.at+61000)
        }
        data=await this.handle(self,msg)
      }
    }catch(e){
      status=e instanceof Problem?e.status:400
      data={error:e instanceof Problem?e.message:'Unable to process this task.'}
    }
    if(this.stopped || key!==hub.data.cloud?.key) return
    let box=seal({request,status,data},secret,pin,'response')
    if(box.length>760000) box=seal({request,status:413,data:{error:'Task history is too large. Connect directly.'}},secret,pin,'response')
    await this.send({op:'result',key,id:task.id,box})
  }
  handle(self,{op,data,id}){
    const hub=this.hub,{metrics,goals,schedules,assistance}=this.services
    switch(op){
      case 'state': {
        if(data.report) try{hub.pool.record(self,data.report)}catch{ /* best effort */ }
        const state=hub.state(self)
        const jobs=state.jobs.filter((j,n)=>n<18 || ['pending','running'].includes(j.status))
          .map(job=>{
            if(job.status!=='pending' || job.from!==self || job.approvedUntil) return job
            const own=state.devices.find(d=>d.id===job.target && !d.shared && d.online)
            return own && eligible(hub.device(own.id,self),job,true)?{...job,canReview:true}:job
          })
        return {...state,intelligence:hub.ai?.info(self),clipSync:false,clips:[],jobs,metrics:metrics.view(self),pool:hub.pool.state(self),assistance:assistance.status(self)}
      }
      case 'assist': {
        requireThat(assistance.status(self).available && ['request','frame','input','plan','run','stop'].includes(data.op),403,'Screen assistance is unavailable.')
        if(data.op==='plan' && assistance.status(self).session?.agent)
          return metrics.track(self,data.chatId,'Chat',()=>assistance.handle(self,data))
        return assistance.handle(self,data)
      }
      case 'ask': return hub.sessions.ask(self,data)
      case 'agent': return hub.agent.handle(self,data)
      case 'sessions': return hub.sessions.handle(self,data)
      case 'catalog': {
        requireThat(hub.clipOwner(self)?.platform==='web',403,'Open your web workspace to search installed apps.')
        const d=hub.device(data.target,self)
        requireThat(!d.shared && d.online && d.platform!=='web',403,'Choose one of your own online machines.')
        const names=list=>(list||[]).filter(name=>typeof name==='string' && name.length<=180 && !/[\\/\p{C}]/u.test(name)).slice(0,300)
        return {apps:d.capabilities.includes('launch')?names(d.platform==='windows'?windowsApps:d.apps):[],
          browsers:d.capabilities.includes('browse')?names(d.browsers):[]}
      }
      case 'approve': {
        requireThat(hub.clipOwner(self)?.platform==='web' && uuid.test(id) && !Object.keys(data).length,403,'Review the original request in Activity.')
        return hub.approveOwn(self,id)
      }
      case 'organizer': return handleOrganizer(hub,self,data)
      case 'clips': return handleClips(hub,self,data)
      case 'outline': return metrics.track(self,data.chatId,'Chat',()=>outline(hub,data,self))
      case 'placement': return hub.pool.decide(self,data)
      case 'resources': return hub.pool.record(self,data)
      case 'resolve':
        requireThat(uuid.test(id),400,'Invalid request reference.')
        return hub.resolve(self,id,data)
      case 'destinations': return hub.destination(self,data)
      case 'shares': return hub.share(self,data)
      case 'goals': return goals.handle(data,self)
      case 'schedules': return schedules.handle(data,self)
      case 'unpair': return hub.unpair(self)
      default: throw new Problem(403,'This feature needs a direct private connection.')
    }
  }
  started=Date.now()-1
  async poll(){
    if(this.busy || this.stopped || !this.active || this.delay>Date.now()) return
    const hub=this.hub,key=hub.data.cloud.key
    const pins=new Set(hub.data.devices.map(d=>d.cloudPin).filter(Boolean))
    for(const pin of this.routes.keys()) if(!pins.has(pin)){
      this.routes.delete(pin)
      this.send({op:'remove',pin,key}).catch(()=>{})
    }
    for(const pin of pins) this.routes.set(pin,true)
    if(!pins.size && !hub.invite?.cloudPin) return
    this.busy=true
    try{
      const {tasks}=await this.send({op:'receive',key})
      if(this.stopped || key!==hub.data.cloud?.key) return
      requireThat(Array.isArray(tasks),502,'Malformed task data.')
      this.last=Date.now()
      this.delay=Date.now()+(tasks.length?0:150)
      await Promise.allSettled(tasks.slice(0,8).map(t=>this.process(t,key)))
    }catch{this.delay=Date.now()+12000}
    finally{this.busy=false}
  }
}
