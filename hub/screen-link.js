// Screen links are outbound from the paired desktop over its existing
// authenticated route. One request at a time. Neither a picture nor input is
// ever a durable job. An ambiguous delivery ends the session.
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'

const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
const label=value=>typeof value==='string' && value.trim() && value.length<=100 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value)
const gone='The shared screen is no longer available.'
const desktop=new Set(['macos','windows','linux'])
const recent=16000

// The coordinator accepts announcements only from the paired device itself.
// A restarted receiver has a new instance id and cannot inherit a session.
export class ScreenRelay {
  hosts=new Map()
  constructor(service){this.service=service}
  eligible(viewer,target){
    const {hub,now}=this.service
    const host=this.hosts.get(target)
    const sender=hub.clipOwner(viewer)
    if(!sender || (sender.platform==='web' && !(Date.parse(sender.expiresAt)>now())) ||
      !host || viewer===target || host.device!==hub.clipOwner(target) ||
      now()-host.at>=recent || hub.identity(viewer).id!==host.device.accountId) return
    return host
  }
  sweep(){
    const {hub,now}=this.service
    for(const [key,host] of this.hosts) if(host.device!==hub.clipOwner(key) || now()-host.at>=recent) this.hosts.delete(key)
  }
  // A command has exactly one delivery. A new poll never replays a click.
  forward(s,command,signal){
    const {service}=this
    requireThat(!s.command && !s.cancel.signal.aborted && s.active,409,'Wait for the screen to respond.')
    return new Promise((resolve,reject)=>{
      const abort=()=>finish()
      const cancel=()=>{
        if(command.op==='activate' && s.command?.delivered) return abort()
        if(s.command?.delivered) return
        finish({ok:false})
      }
      const timer=setTimeout(abort,5000)
      function finish(value){
        clearTimeout(timer)
        s.cancel.signal.removeEventListener('abort',abort)
        signal.removeEventListener('abort',cancel)
        s.command=null
        if(value) resolve(value)
        else {reject(new Problem(409,gone));if(service.session===s) service.stop()}
      }
      s.command={key:randomUUID(),command,finish,at:service.now(),delivered:false}
      s.cancel.signal.addEventListener('abort',abort,{once:true})
      if(signal!==s.cancel.signal) signal.addEventListener('abort',cancel,{once:true})
      s.wake?.()
    })
  }
  async exchange(self,data){
    const {service}=this,{hub,now}=service
    const device=hub.clipOwner(self)
    requireThat(self!==baseId && desktop.has(device?.platform) && uuid(data.instance),403,'Only a paired desktop can host a screen.')
    let host=this.hosts.get(self)
    const current=service.session
    const s=current?.remote && current.target===self?current:null
    if(data.enabled===false){
      if(host?.instance===data.instance){
        this.hosts.delete(self)
        if(s) service.stop()
      }
      return {session:null}
    }
    requireThat(data.enabled===true,400,'Choose whether to receive requests.')
    if(host?.instance!==data.instance || host.device!==device){
      if(s) service.stop()
      host={instance:data.instance,device,namedButtons:data.namedButtons===true,automation:data.automation===true}
      this.hosts.set(self,host)
    }
    host.at=now()
    if(!s || service.session!==s || s.remote!==host) return {session:null}
    if(data.id===s.id && data.stop===true){service.stop();return {session:null}}
    if(data.id===s.id && data.active===true){
      if(!s.active){
        requireThat(Number.isSafeInteger(data.until) && data.until>now(),409,gone)
        s.active=true
        s.viewer=now()
        s.until=Math.min(data.until,now()+300000)
        s.agent=!s.manual && data.agent===true
        s.automation=s.agent && s.canAutomate && host.automation && data.automation===true
      }
      s.host=now()
      if(data.reply){
        const cmd=s.command
        const softFailure=['inspect','activate'].includes(cmd?.command?.op) && data.reply.result?.ok===false
        if(!cmd?.delivered || cmd.key!==data.reply.key || !(data.reply.result?.ok===true || softFailure)){
          service.stop()
          return {session:null}
        }
        cmd.finish(data.reply.result)
      }
      // Return the next command on the same exchange when possible.
      if(!s.command && !s.wake) await new Promise(resolve=>{
        const finish=()=>{clearTimeout(timer);s.cancel.signal.removeEventListener('abort',finish);s.wake=null;resolve()}
        const timer=setTimeout(finish,1750)
        s.cancel.signal.addEventListener('abort',finish,{once:true})
        s.wake=finish
      })
    }else if(s.active){
      if(data.id===s.id) service.stop()
      return {session:null}
    }
    service.expire()
    if(service.session!==s) return {session:null}
    const session={id:s.id,name:s.name,account:s.account,until:s.until,active:s.active,manual:!!s.manual,canAutomate:s.canAutomate}
    if(data.id===s.id && s.active && s.command && !s.command.delivered){
      const cmd=s.command
      cmd.delivered=true
      return {session,task:{key:cmd.key,command:cmd.command,expires:cmd.at+4600}}
    }
    return {session}
  }
}

// At the destination, only the local owner dashboard can accept a request.
// A packet from the coordinator can never stand in for that decision.
export class LinkedScreen {
  instance=randomUUID()
  retired=new Set()
  constructor(service,link){
    Object.assign(this,{service,link})
  }
  get enabled(){return !!this.link.info && this.service.hub.data.screenLink===this.link.info.id}
  get current(){
    const s=this.service.session
    return s?.upstream && this.enabled && s.upstream===this.link.info.id?s:undefined
  }
  set(allow){
    requireThat(this.link.info && this.service.adapter && typeof allow==='boolean',409,'Connect this desktop to a pool first.')
    if(!allow){
      if(this.current) this.service.stop()
      this.disconnect()
      return
    }
    if(this.enabled) return
    this.instance=randomUUID()
    this.service.hub.data.screenLink=this.link.info.id
    this.service.hub.save()
    this.poll()
  }
  disconnect(){
    if(this.current) this.service.stop()
    if(this.enabled) this.send({enabled:false}).catch(()=>{})
    this.instance=randomUUID()
    clearTimeout(this.timer)
    if(this.service.hub.data.screenLink){
      delete this.service.hub.data.screenLink
      this.service.hub.save()
    }
  }
  end(s){
    this.retired.add(s.id)
    if(this.retired.size>128) this.retired.delete(this.retired.values().next().value)
    if(this.enabled && s.upstream===this.link.info.id) this.send({id:s.id,stop:true}).catch(()=>{})
  }
  close(){
    this.closed=true
    clearTimeout(this.timer)
    if(this.enabled) this.send({enabled:false}).catch(()=>{})
  }
  send(data){
    const {adapter}=this.service
    return this.link.call('assist',{op:'host',instance:this.instance,enabled:true,
      automation:adapter?.automation===true,namedButtons:adapter?.namedButtons!==false,...data})
  }
  async poll(){
    if(this.closed || !this.enabled || !this.service.adapter || this.busy) return
    clearTimeout(this.timer)
    this.busy=true
    const {service,instance}=this,device=this.link.info.id
    let next=3400
    try{
      const s=this.current
      if(s?.opening){next=500;return}
      if(s?.active) next=0
      const at=service.now()
      const r=await this.send(s?{id:s.id,active:s.active,agent:s.agent,automation:s.automation,until:s.until,
        ...(s.reply?{reply:s.reply}:{})}:{})
      if(this.closed || instance!==this.instance || !this.enabled || device!==this.link.info.id) return
      service.expire()
      const offer=r?.session
      if(!offer){
        if(s && s===this.current) service.stop()
        return
      }
      requireThat(uuid(offer.id) && label(offer.name) && label(offer.account) &&
        Number.isSafeInteger(offer.until) && offer.until>service.now(),409,gone)
      if(!s){
        if(this.retired.has(offer.id) || service.session || offer.active){
          await this.send({id:offer.id,stop:true})
          return
        }
        service.incoming({id:offer.id,upstream:device,name:offer.name,account:offer.account,
          until:Math.min(offer.until,service.now()+60000),manual:offer.manual===true,canAutomate:offer.canAutomate===true && offer.manual!==true})
        next=900
        return
      }
      if(this.current!==s) return
      requireThat(offer.id===s.id,409,gone)
      s.reply=null
      s.viewer=service.now()
      next=s.active?0:1000
      if(!r.task) return
      const task=r.task
      requireThat(s.active && offer.active===true && uuid(task.key) && !s.used.has(task.key) &&
        service.now()-at<6500 && Number.isSafeInteger(task.expires) && task.expires>service.now() &&
        task.expires<=service.now()+6000,409,gone)
      s.used.add(task.key)
      requireThat(s.used.size<=1800,409,gone)
      const result=await service.receive(s,task.command)
      if(s!==this.current) return
      s.reply={key:task.key,result}
    }catch{
      next=3500
      if(instance===this.instance && this.current) service.stop()
    }finally{
      this.busy=false
      if(!this.closed && this.enabled){
        this.timer=setTimeout(()=>this.poll(),next)
        this.timer.unref()
      }
    }
  }
}
