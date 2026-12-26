import {screenIssue,inputOps,refusals} from './screen-interruption.js'
import {PairedTerminal,directTerminal,checkDirect,pollDirect,trimInventory} from './paired-terminal.js'
import {terminalOp,terminalRef,terminalState,terminalInput} from './terminal.js'
// Screen links are outbound from the paired desktop over its existing
// authenticated route. One request at a time. Neither a picture nor input is
// ever a durable job. An ambiguous delivery ends the session.
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {screenOn,terminalMay} from './people.js'
import {Problem,requireThat} from './core.js'
import {inventoryOwner,localInventory} from './session-inventory.js'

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
  ownerViewer(viewer,host){
    const {hub}=this.service
    return host.device.accountId==='owner' && host.device.platform==='macos' && inventoryOwner(hub,viewer) &&
      (viewer===baseId || hub.ownWeb?.(viewer)===true && !hub.clipOwner(viewer)?.screenStopped)
  }
  eligible(viewer,target){
    const {hub,now}=this.service
    const host=this.hosts.get(target)
    const sender=hub.clipOwner(viewer)
    if(!sender || (sender.platform==='web' && !(Date.parse(sender.expiresAt)>now())) ||
      !host || viewer===target || host.device!==hub.clipOwner(target) ||
      now()-host.at>=recent) return
    // A person with screen on reaches a machine that is ticked for them.
    const who=hub.identity(viewer).id
    if(who!==host.device.accountId && !(host.device.accountId==='owner' && screenOn(hub,who,target))) return
    return host
  }
  direct(self,target,command,signal){return directTerminal(this,self,target,command,signal)}
  forget(key){
    const host=this.hosts.get(key)
    this.hosts.delete(key)
    host?.wake?.()
    host?.direct?.finish()
  }
  sweep(){
    const {hub,now}=this.service
    for(const [key,host] of this.hosts) if(host.device!==hub.clipOwner(key) || now()-host.at>=recent) this.forget(key)
  }
  // A command has exactly one delivery. A new poll never replays a click.
  forward(s,command,signal,valid){
    const {service}=this
    // A read can wait behind the current frame. Keep input on its original
    // single-delivery path and never let an inventory replace a screen command.
    const read=command.op==='inventory' || terminalOp(command.op)
    const slot=read?'inventory':'command'
    requireThat(!read || typeof valid==='function' && valid(),403,'This session check is unavailable.')
    requireThat(!s[slot] && !s.cancel.signal.aborted && s.active,409,'Wait for the screen to respond.')
    return new Promise((resolve,reject)=>{
      const abort=()=>finish()
      const cancel=()=>{
        if(s[slot]?.delivered) return
        finish({ok:false})
      }
      const timer=setTimeout(()=>{
        const pending=s[slot]
        if(command.op==='activate' && pending?.delivered){
          s.uncertainReply=pending.key
          return finish({ok:false})
        }
        if(read && !pending?.delivered) return finish({ok:false})
        abort()
      },5000)
      function finish(value){
        if(s[slot]?.finish!==finish) return
        clearTimeout(timer)
        s.cancel.signal.removeEventListener('abort',abort)
        signal.removeEventListener('abort',cancel)
        s[slot]=null
        if(value) resolve(value)
        else {reject(new Problem(409,gone));if(service.session===s) service.stop(inputOps.has(command.op)?'uncertain':undefined)}
      }
      s[slot]={key:randomUUID(),command,finish,at:service.now(),delivered:false,valid}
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
    if(data.taskControl){
      const {op,chatId,before}=data.taskControl
      requireThat(s?.id===data.id && s.active && s.remote===host && host.device===device && host.instance===data.instance &&
        device.accountId==='owner' && data.enabled===true && data.active===true && s.automation && !s.manual && s.task &&
        ['takeover','resumeGoal','stopGoal','moveGoal'].includes(op),403,'The desktop task is unavailable.')
      return s.task.handle({op,chatId,before})
    }
    if(Object.hasOwn(data,'directCheck')) return checkDirect(host,data,device,now)
    if(Object.hasOwn(data,'inventoryCheck')){
      // Confirm only the live request, without fetching a whole device
      // snapshot, changing any grants or renewing the viewer heartbeat.
      const read=s?.inventory
      const ok=!!(read?.delivered && uuid(data.inventoryCheck) && read.key===data.inventoryCheck &&
        s.id===data.id && s.remote===host && host.instance===data.instance && host.device===device &&
        device.accountId==='owner' && data.enabled===true && data.inventoryV1===true &&
        (read.command.op==='inventory'?read.command.countOnly===data.countOnly && data.terminalOp===undefined:
          terminalOp(read.command.op) && s.terminalV1 && data.terminalV1===true && data.terminalInline===true &&
          data.terminalOp===read.command.op && data.ref===read.command.ref && data.countOnly===undefined) && now()-read.at<4600 && !s.task?.running && read.valid())
      return {ok}
    }
    if(data.enabled===false){
      if(host?.instance===data.instance){
        this.forget(self)
        if(s) service.stop()
      }
      return {session:null}
    }
    requireThat(data.enabled===true,400,'Choose whether to receive requests.')
    if(host?.instance!==data.instance || host.device!==device){
      if(s) service.stop()
      this.forget(self)
      host={instance:data.instance,device,namedButtons:data.namedButtons===true,automation:data.automation===true}
      this.hosts.set(self,host)
    }
    host.at=now()
    host.inventoryV1=data.inventoryV1===true && device.accountId==='owner' && ['macos','linux'].includes(device.platform)
    host.terminalV1=host.inventoryV1 && data.terminalV1===true
    host.terminalInline=host.terminalV1 && data.terminalInline===true
    host.screenRequests=data.screenRequests!==false
    // It can stream its screen over a direct line of its own to a viewer of this computer.
    host.live=data.live===true && device.accountId==='owner' && device.platform==='macos'
    // It takes the messages of a live drag.
    host.liveDrag=data.liveDrag===true && device.platform==='macos'
    host.blocked=host.screenRequests?screenIssue(data.blocked)?.screenReason:undefined
    host.ownerAccess=host.screenRequests && typeof data.ownerAccess==='boolean'?data.ownerAccess:undefined
    if(host.terminalGrant!==data.terminalGrant) host.direct?.finish()
    host.terminalGrant=data.terminalGrant
    host.terminalDirect=host.terminalInline && data.terminalDirect===true && uuid(host.terminalGrant)
    const directState=host.terminalDirect?terminalState(data.directRef,data.directRefs):{}
    host.terminalRef=directState.terminalRef
    host.terminalRefs=directState.terminalRefs
    if(!host.terminalDirect) host.wake?.()
    if(!s || service.session!==s || s.remote!==host){
      const direct=await pollDirect(this,host,data)
      return direct?{session:null,direct}:{session:null}
    }
    if(!host.screenRequests){service.stop();return {session:null}}
    // Offer the scope before local approval. A client upgrade or re-enable
    // during an existing screen session cannot add permission retrospectively.
    if(!host.inventoryV1 || s.manual || !terminalMay(hub,s.sender,s.target)) s.inventoryV1=false
    else if(!s.active && data.id!==s.id) s.inventoryV1??=true
    if(!host.terminalInline || !s.inventoryV1) s.terminalOffer=false
    if(data.stop===true){
      if(data.id===s.id) service.stop(data.screenReason)
      return {session:null}
    }
    if(s.terminalV1 && (!s.terminalOffer || data.terminalApproved!==true)){service.stop();return {session:null}}
    if(data.id===s.id && !s.active){
      s.permissionRequired=data.permissionRequired===true
      s.resumeAfterPermissions=s.ownerRequest && host.ownerAccess===true && s.permissionRequired
      s.connecting=s.ownerRequest && data.connecting===true && !s.permissionRequired
    }
    if(data.id===s.id && data.active===true){
      requireThat(Number.isSafeInteger(data.until) && data.until>now(),409,gone)
      s.hostUntil=data.until
      if(!s.active){
        s.terminalV1=s.terminalOffer===true && data.terminalApproved===true
        s.active=true
        s.started=s.viewer=now()
        s.until=Math.min(data.until,now()+60000)
        s.agent=!s.manual && data.agent===true
        s.automation=s.agent && s.canAutomate && host.automation && data.automation===true
      }
      s.host=now()
      if(s.terminalV1){
        const state=terminalState(data.terminalRef,data.terminalRefs)
        s.terminalRef=state.terminalRef
        s.terminalRefs=state.terminalRefs
      }
      if(data.reply?.key && data.reply.key===s.uncertainReply){
        // A late receipt for an already uncertain activation cannot consume
        // the next command. This key is valid only within this live grant.
        s.uncertainReply=undefined
      }else if(data.reply){
        const cmd=s.inventory?.key===data.reply.key?s.inventory:s.command
        const softFailure=(terminalOp(cmd?.command?.op) || ['inspect','activate','inventory','direct','directEnd'].includes(cmd?.command?.op) ||
          inputOps.has(cmd?.command?.op) && refusals.has(data.reply.result?.code)) && data.reply.result?.ok===false
        if(!cmd?.delivered || cmd.key!==data.reply.key || !(data.reply.result?.ok===true || softFailure)){
          service.stop()
          return {session:null}
        }
        cmd.finish(data.reply.result)
      }
      // Return the next command on the same exchange when possible.
      if(!s.command && !s.inventory && !s.wake) await new Promise(resolve=>{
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
    const control=service.taskControl(s)
    const queue=s.task?.queue()
    const session={id:s.id,name:s.name,account:s.account,until:s.until,active:s.active,manual:!!s.manual,canAutomate:s.canAutomate,
      ...(s.ownerRequest?{ownerRequest:true}:{}),...(s.trustedOnly?{trustedOnly:true}:{}),
      ...(control?.stage==='waiting'?{taskPaused:true}:{}),
      ...(control?{taskControl:{chatId:control.chatId,stage:control.stage}}:{}),
      ...(queue?.length?{taskQueue:queue.map(task=>task.chatId)}:{}),
      ...(s.terminalOffer && !s.manual?{terminalOffer:true,terminalInline:true}:{}),
      ...(s.inventoryV1 && !s.manual?{inventoryV1:true}:{})}
    const cmd=s.command||s.inventory
    if(data.id===s.id && s.active && cmd && !cmd.delivered && !s.inventory?.delivered){
      if(cmd===s.inventory && (!cmd.valid() || s.task?.running || now()-cmd.at>=4600)){
        cmd.finish({ok:false})
        return {session}
      }
      cmd.delivered=true
      return {session,task:{key:cmd.key,command:cmd.command,expires:cmd.at+4600}}
    }
    return {session}
  }
}

// At the destination, only the local owner dashboard can accept a request.
// A packet from the coordinator can never stand in for that decision.
export class LinkedScreen {
  terminal=new PairedTerminal(this)
  instance=randomUUID()
  retired=new Set()
  constructor(service,link){
    Object.assign(this,{service,link})
  }
  // This Mac's own yes for exactly this link, given by linking it here or by the switch. What the other computer
  // answers about itself is never one.
  get enabled(){
    const id=this.link.info?.id
    return !!id && this.service.hub.data.screenLink===id
  }
  // That the link is the person's own computer is a yes of its own: given by linking it as such, or by Turn on at
  // this Mac. Requests that are on, or a later answer of the other computer, never make one.
  get own(){
    const id=this.link.info?.id
    return !!id && this.service.hub.data.ownLink===id
  }
  adopt(own){
    const {hub}=this.service
    if(own){
      if(!this.listening) this.instance=randomUUID()
      hub.data.screenLink=hub.data.ownLink=this.link.info.id
    }else{
      delete hub.data.screenLink
      delete hub.data.terminalLink
      delete hub.data.ownLink
    }
    hub.save()
    this.poll()
  }
  get listening(){return this.enabled || this.terminal.enabled}
  get inventoryV1(){return this.listening && ['macos','linux'].includes(this.service.hub.hostPlatform)}
  get current(){
    const s=this.service.session
    return s?.upstream && this.enabled && s.upstream===this.link.info.id?s:undefined
  }
  // Remember only an authenticated native choice for this coordinator.
  // The linked computer can revoke screen access independently of tmux.
  setTrust(enabled){
    const {hub}=this.service
    const wasEnabled=this.enabled,wasOwn=this.own
    if(enabled){
      if(!this.listening) this.instance=randomUUID()
      hub.data.screenLink=hub.data.ownLink=this.link.info.id
      delete hub.data.screenLinkStopped
    }else{
      delete hub.data.ownLink
      delete hub.data.screenLinkTrust
      // The stop of full control, kept until it is given again.
      hub.data.screenLinkStopped=this.link.info.id
      delete hub.data.terminalLink
      this.terminal.clear()
      this.directReply=null
      this.service.stopPaired('linked:'+this.link.info.id)
      if(this.current) this.service.stop()
    }
    try{hub.save()}catch(error){
      delete hub.data.screenLinkTrust
      if(!wasEnabled) delete hub.data.screenLink
      if(!wasOwn) delete hub.data.ownLink
      throw error
    }
    if(!this.current) this.poll()
  }
  setTerminal(allow){
    const {hub}=this.service
    requireThat(this.terminal.available && typeof allow==='boolean',409,'Connect a desktop with tmux first.')
    if(allow===this.terminal.enabled) return
    if(allow){
      // The switch for the terminals alone is a yes for them: it lifts a stop and gives nothing else back.
      const stopped=hub.data.screenLinkStopped
      delete hub.data.screenLinkStopped
      hub.data.terminalLink=this.link.info.id
      try{hub.save()}catch(error){delete hub.data.terminalLink;hub.data.screenLinkStopped=stopped;throw error}
    }else{
      if(!this.enabled) return this.disconnect()
      delete hub.data.terminalLink
      this.terminal.clear()
      this.directReply=null
      hub.save()
    }
    this.poll()
  }
  set(allow){
    requireThat(this.link.info && this.service.adapter && typeof allow==='boolean',409,'Add this computer to a Constellation first.')
    if(!allow){
      if(this.current) this.service.stop()
      const {data}=this.service.hub,id=this.link.info.id
      // A stop that holds: it takes the terminals and what the link paired, also while the other computer is away.
      data.screenLinkStopped=id
      delete data.ownLink
      delete data.terminalLink
      this.terminal.clear()
      this.directReply=null
      this.service.stopPaired('linked:'+id)
      delete data.screenLink
      delete data.screenLinkTrust
      if(!this.terminal.enabled) this.disconnect()
      else this.poll()
      this.service.hub.save()
      return
    }
    if(this.enabled) return
    if(!this.listening) this.instance=randomUUID()
    delete this.service.hub.data.screenLinkStopped
    this.service.hub.data.screenLink=this.link.info.id
    this.service.hub.save()
    this.poll()
  }
  disconnect(){
    if(this.current) this.service.stop()
    if(this.listening) this.send({enabled:false}).catch(()=>{})
    this.terminal.clear()
    this.directReply=null
    this.instance=randomUUID()
    clearTimeout(this.timer)
    const {data}=this.service.hub
    if(data.screenLink || data.ownLink || data.terminalLink || data.screenLinkTrust){
      delete data.ownLink
      delete this.service.hub.data.terminalLink
      delete this.service.hub.data.screenLink
      delete this.service.hub.data.screenLinkTrust
      this.service.hub.save()
    }
  }
  end(s,screenReason){
    this.retired.add(s.id)
    if(this.retired.size>128) this.retired.delete(this.retired.values().next().value)
    if(this.enabled && s.upstream===this.link.info.id) this.send({id:s.id,stop:true,...(screenReason?{screenReason}:{})}).catch(()=>{})
  }
  close(){
    this.closed=true
    clearTimeout(this.timer)
    this.terminal.clear()
    if(this.listening) this.send({enabled:false}).catch(()=>{})
  }
  send(data){
    const {adapter}=this.service
    const pairing=this.enabled && this.service.linkedPairing()
    const blocked=this.enabled && this.service.desktopIssue()?.screenReason
    const directRefs=this.terminal.enabled?this.terminal.localRefs:undefined
    return this.link.call('assist',{op:'host',instance:this.instance,enabled:true,
      ...(!this.enabled?{screenRequests:false}:{}),
      ...(pairing?{ownerAccess:pairing.trusted}:{}),...(blocked?{blocked}:{}),
      ...(pairing?.trusted && this.service.direct.stream?{live:true}:{}),
      ...(this.service.hub.hostPlatform==='macos'?{liveDrag:true}:{}),
      ...(directRefs?{terminalDirect:true,terminalGrant:this.terminal.grant,directRef:directRefs.at(-1),directRefs}:{}),
      automation:adapter?.automation===true,namedButtons:adapter?.namedButtons!==false,
      ...(this.inventoryV1?{inventoryV1:true}:{}),
      ...(this.inventoryV1 && this.service.hub.terminal?{terminalV1:true,terminalInline:true}:{}),...data})
  }
  async inventory(s,task,offer){
    const {service}=this,{hub}=service
    const current=()=>{
      service.expire()
      return !this.closed && this.current===s && this.inventoryV1 && s.inventoryV1 && offer.inventoryV1===true &&
        s.active && !s.manual && !offer.manual && !s.trusted
    }
    const valid=()=>current() && service.now()<task.expires
    let timer
    try{
      const {op,countOnly,ref}=task.command
      const writing=terminalOp(op)
      const typing=op==='terminalInput'
      if(Object.keys(task.command).length!==(typing?3:2) || (typing && !terminalInput(task.command.input)) || !valid()) return {ok:false}
      if(writing?(!s.terminalV1 || !hub.terminal || !terminalRef(ref) || offer.terminalOffer!==true || offer.terminalInline!==true):
        op!=='inventory' || typeof countOnly!=='boolean') return {ok:false}
      const budget=Math.min(3500,task.expires-service.now()-450)
      if(budget<=0) return {ok:false}
      const signal=AbortSignal.any([s.cancel.signal,AbortSignal.timeout(budget)])
      const check=await Promise.race([
        this.send({id:s.id,inventoryCheck:task.key,...(writing?{terminalOp:op,ref}:{countOnly})}),
        new Promise(resolve=>{timer=setTimeout(resolve,Math.min(1700,budget))})
      ])
      if(check?.ok!==true || !valid()) return {ok:false}
      if(writing){
        let opened=false
        const allowed=()=>current() && s.terminalV1 && (opened || service.now()<task.expires)
        s.frameAt=0
        s.match=s.offered=null
        const result=await hub.terminal.handle(s,task.command,allowed)
        if(!valid()){service.stop();return {ok:false}}
        opened=true
        return result
      }
      const inventory=await localInventory(hub,countOnly,valid,signal,s.terminalV1?s:null)
      trimInventory(inventory)
      return valid()?{ok:true,inventory}:{ok:false}
    }catch{return {ok:false}}
    finally{clearTimeout(timer)}
  }
  async poll(){
    if(this.closed || !this.listening || !this.service.adapter && !this.terminal.enabled || this.busy) return
    clearTimeout(this.timer)
    this.busy=true
    const {service,instance}=this,device=this.link.info.id
    let next=3400
    try{
      // A delayed poll must never release a completed read after local
      // consent has expired or the sharing computer has gone to sleep.
      if(this.current) service.expire()
      const s=this.current
      if(s?.opening){next=500;return}
      if(s?.active) next=0
      const at=service.now()
      const directReply=this.directReply
      this.directReply=null
      const r=await this.send(s?{id:s.id,active:s.active,agent:s.agent,automation:s.automation,until:s.until,
        ...(s.trusted && !s.active?{connecting:true}:{}),
        ...(s.permissionRequired?{permissionRequired:true}:{}),
        ...(s.terminalV1?{terminalApproved:true,...service.hub.terminal?.status(s)}:{}),
        ...(s.reply?{reply:s.reply}:{})}:this.terminal.enabled?{wait:true,directReply}:{})
      if(this.closed || instance!==this.instance || !this.listening || device!==this.link.info.id) return
      service.expire()
      const offer=r?.session
      if(!offer){
        if(s && s===this.current) service.stop()
        if(!s && this.terminal.enabled){
          next=120
          if(r?.direct){
            const result=await this.terminal.receive(r.direct)
            if(instance===this.instance && this.terminal.enabled) this.directReply={key:r.direct.key,result}
            next=0
          }
        }
        return
      }
      requireThat(uuid(offer.id) && label(offer.name) && label(offer.account) &&
        Number.isSafeInteger(offer.until) && offer.until>service.now(),409,gone)
      if(!s){
        if(!this.enabled || !service.adapter || this.retired.has(offer.id) || service.session || service.hub.terminal?.current || offer.active){
          await this.send({id:offer.id,stop:true})
          return
        }
        const localIssue=service.desktopIssue()
        if(localIssue){
          await this.send({id:offer.id,stop:true,screenReason:localIssue.screenReason})
          return
        }
        if(offer.trustedOnly===true && (!offer.ownerRequest || !service.linkedPairing()?.trusted || offer.manual===true)){
          await this.send({id:offer.id,stop:true})
          return
        }
        await service.incoming({id:offer.id,upstream:device,name:offer.name,account:offer.account,
          ownerRequest:offer.ownerRequest===true,trustedOnly:offer.trustedOnly===true,
          terminalOffer:!!(service.hub.terminal && offer.terminalOffer===true && offer.terminalInline===true && this.inventoryV1 && offer.inventoryV1===true && offer.manual!==true),
          inventoryV1:this.inventoryV1 && offer.inventoryV1===true && offer.manual!==true,
          until:Math.min(offer.until,service.now()+60000),manual:offer.manual===true,canAutomate:offer.canAutomate===true && offer.manual!==true})
        next=900
        return
      }
      if(this.current!==s) return
      requireThat(offer.id===s.id,409,gone)
      requireThat(!s.ownerRequest || offer.ownerRequest===true,409,gone)
      if(offer.manual===true) service.manualOnly(s)
      const active=offer.taskControl
      s.upstreamControl=!s.manual && uuid(active?.chatId) && ['running','waiting'].includes(active.stage)?
        {...active,detail:active.stage==='waiting'?'Waiting for handback':'Working in the approved window'}:undefined
      s.upstreamQueue=!s.manual && Array.isArray(offer.taskQueue)?offer.taskQueue.filter(uuid).slice(0,16)
        .map(chatId=>({chatId,stage:'queued',detail:'Waiting for desktop control'})):undefined
      if(offer.taskPaused===true || s.taskPaused){
        s.taskPaused=offer.taskPaused===true
        s.match=s.offered=null
        s.taskCheckedAt=0
      }
      if(this.current!==s) return
      s.reply=null
      s.viewer=service.now()
      next=s.active?0:1000
      if(!r.task) return
      const task=r.task
      requireThat(s.active && offer.active===true && uuid(task.key) && !s.used.has(task.key) &&
        service.now()-at<6500 && Number.isSafeInteger(task.expires) && task.expires>service.now() &&
        task.expires<=service.now()+6000,409,gone)
      // Delivery is single use. Keep a replay window beyond the maximum
      // packet lifetime, rather than imposing a session-wide frame count.
      for(const [key,until] of s.used){
        if(until>service.now()) break
        s.used.delete(key)
      }
      requireThat(s.used.size<1800,409,gone)
      s.used.set(task.key,service.now()+60000)
      const result=task.command?.op==='inventory' || terminalOp(task.command?.op)?await this.inventory(s,task,offer):await service.receive(s,task.command)
      if(s!==this.current) return
      s.reply={key:task.key,result}
    }catch{
      next=3500
      if(instance===this.instance && this.current) service.stop()
    }finally{
      this.busy=false
      if(!this.closed && this.listening){
        this.timer=setTimeout(()=>this.poll(),next)
        this.timer.unref()
      }
    }
  }
}
