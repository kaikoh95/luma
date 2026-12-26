import {baseId} from './coordinator.js'
// A desktop is both a self-contained hub and an independently revocable
// client of a trusted coordinator. Never merge their accounts, jobs or data.
import {randomUUID} from 'node:crypto'
import {MacLink,mainOld} from './mac-link.js'
import {createPairedMachine} from './model-paired.js'
import {Problem,requireThat} from './core.js'
import {validate} from './planner.js'
import {eligible} from './requests.js'

export class LinkedMac {
  constructor(dir,hub,send){
    this.link=new MacLink(dir,send)
    this.machine=createPairedMachine(hub,()=>this.wake())
    this.hub=hub
    this.pending=0
    this.online=false
    this.claims=new Set()
    this.attempted=new Map(hub.data.linkAttempts||[])
    this.outward=null
    this.refused=false
    // Set by hub/server.js: told once when the main computer refuses this link.
    this.lost=null
    // Set by hub/server.js.
    this.updater=undefined
    this.login=undefined
    this.peerId=undefined
  }
  get info() {
    return this.link.connected?{...this.link.info,pending:this.pending,online:this.online}:null
  }
  async snapshot(){
    let state
    try{
      state=await this.link.call('state')
      const peer=this.link.info
      requireThat(peer && state?.self===peer.id && Array.isArray(state.jobs),502,'The linked hub sent an unexpected response.')
      // While the main computer has no v1 the link stays and no write leaves.
      this.link.old=state.v1!==true
      if(this.link.old) throw mainOld()
    }catch(error){this.link.stopCapture?.();throw error}
    // The other machine's engine is not this one's: the page goes on with today's paths.
    delete state.engine
    const mac=this.hub.device(baseId)
    for(const job of state.jobs) if(job.target===state.self && job.status==='pending'){
      const checked=validate(job.action,job.value,mac)
      job.summary=checked.summary||'Unsupported request. Decline it or check the installed apps.'
    }
    this.pending=state.jobs.filter(j=>j.target===state.self && j.status==='pending').length
    this.online=true;this.refused=false
    // A linked Mac may offer repeat access only for the current owner
    // pairing. The machine name and account label are display data only.
    const machine=state.devices?.find(d=>d.id===state.self), before=this.ownerLink
    this.ownerLink=state.account?.id==='owner' && state.account.role==='owner' &&
      machine?.accountId==='owner' && !machine.shared && machine.platform==='macos'?state.self:undefined
    // The owner's own coordinator reaches this Mac from now on, so its requests are asked for.
    if(this.ownerLink && this.ownerLink!==before) this.ownerFound?.()
    // Capture must come from a capable local adapter, never the upstream state.
    return {...state,localTimers:this.hub.data.timers,linkedCapture:this.link.captureState?.(state)}
  }
  authorized(state,job){
    const account=state.account?.id
    if(!account || !job?.from || state.self!==this.link.info?.id || job.target!==state.self ||
       job.fromAccountId!==account || !Number.isSafeInteger(job.approvedUntil) ||
       job.approvedUntil<=Date.now() || job.approvedUntil>Date.now()+90000) return false
    const mine=state.devices.find(d=>d.id===state.self)
    const sender=state.devices.find(d=>d.id===job.from)
    if(!mine || mine.shared || mine.accountId!==account || !mine.capabilities.includes(job.action) ||
       (sender && (sender.shared || sender.accountId!==account))) return false
    // Older coordinators only mark approved placements with approvedUntil.
    if((job.accountRun!==true || job.capacityRun) && !['note','timer'].includes(job.action)) return false
    return eligible(this.hub.device(baseId),job,true)
  }
  // The engine hears when the link is made, moved or lost. hub/server.js sets outward.
  linkChanged(){
    try{this.outward?.linkChanged()}catch{}
  }
  // A link that the coordinator refused counts once, until it answers again.
  refusedBy(){
    if(this.refused) return
    this.refused=true
    if(this.peerId) this.lost?.('linked:'+this.peerId)
    this.linkChanged()
  }
  // No page reaches it: handle() never takes the word.
  get madeLink(){
    const fail=(status,code)=>Object.assign(new Error('link_failed'),{status},code==='update_needed'?{code}:{})
    const call=async(path,data,signal)=>{
      if(signal?.aborted) throw fail(0)
      const {promise:gone,reject}=Promise.withResolvers()
      const end=()=>reject(fail(0))
      signal?.addEventListener('abort',end,{once:true})
      try{return await Promise.race([this.link.call(path,data),gone])}
      catch(error){
        if(error?.message==='link_failed') throw error
        if(error?.status===401) this.refusedBy()
        // A status of the other end stays. No answer, and an answer that was none, is 0.
        throw fail(error?.relayStatus ?? (Number.isInteger(error?.status) && ![502,503].includes(error.status)?error.status:0),error?.code)
      }finally{signal?.removeEventListener('abort',end)}
    }
    return {info:()=>this.link.pairing,connector:(message,{signal}={})=>call('connector',message,signal),
      work:(workcall,{signal}={})=>call('agent',workcall,signal)}
  }
  wake(){
    if(this.polling) this.requested=true
    else void this.poll()
  }
  async poll(){
    if(!this.link.connected || this.polling || this.hub.sessions?.closed) return
    clearTimeout(this.followUp)
    this.polling=true
    this.peerId=this.link.info?.id
    try{
      const current=await this.snapshot()
      await this.tellPortalId(current)
      await this.machine.poll(this.link,current).catch(()=>{})
      const row=this.hub.pool?.readings.get(baseId)
      const mine=current.devices?.find(d=>d.id===current.self)
      const own=current.account?.id==='owner' && current.account.role==='owner' &&
        mine && !mine.shared && mine.accountId==='owner'
      const ownerMac=own && mine.platform==='macos'
      const word=ownerMac?this.login?.word():undefined
      const luma=own && this.updater?{...this.updater.told(),...(word && {login:word})}:undefined
      const told=luma && JSON.stringify(luma)
      const display=ownerMac ? this.hub.pool?.localDisplay : undefined
      const review=ownerMac ? this.hub.pool?.localMacPermissionReview : undefined
      if(row && this.link.info?.id===current.self && Date.now()-row.at<15000 &&
         (!this.reported || row.at-this.reported>=9000 || display!==this.reportedDisplay || review!==this.reportedReview || told!==this.reportedLuma)){
        this.reported=row.at
        this.reportedDisplay=display
        this.reportedReview=review
        this.reportedLuma=told
        // Legacy coordinators use this capability to offer Approve & run.
        const answer=await this.link.call('resources',{...row.metrics,autoRun:true,...(display && {virtualDisplay:display}),
          ...(review && {macPermissionReview:review}),...(luma && {luma})}).catch(()=>{})
        if(ownerMac && typeof answer?.login==='boolean') this.login?.want(answer.login)
        if(ownerMac && answer?.update && this.updater){
          await this.updater.asked(answer.update).catch(()=>{})
          // The next report tells the outcome.
          this.reported=0
          this.wake()
        }
      }
      for(const [id,until] of this.attempted) if(until<=Date.now()) this.attempted.delete(id)
      const ready=current.jobs.find(j=>j.status==='pending' && this.authorized(current,j) &&
        !this.claims.has(j.id) && !this.attempted.has(j.id))
      if(ready){
        this.attempted.set(ready.id,ready.approvedUntil)
        this.hub.data.linkAttempts=[...this.attempted]
        this.hub.save()
        await this.handle('jobs/'+ready.id+'/resolve',{status:'running',action:ready.action,value:ready.value,
          approval:ready.approvedUntil,account:current.account.id,from:ready.from,accountRun:ready.accountRun,capacityRun:ready.capacityRun})
      }
    }catch(error){
      if(error?.status===401 || error?.status===403) this.refusedBy()
      if(error?.status===401 || error?.status===403) this.machine.disconnect()
      if(error?.status===401 || error?.status===403) this.ownerLink=undefined
      this.online=false
      this.pending=0
    }
    finally{
      this.polling=false
      const requested=this.requested
      this.requested=false
      if((requested || this.online && this.machine.busy()) && !this.hub.sessions?.closed){
        this.followUp=setTimeout(()=>this.poll(),requested?0:900)
        this.followUp.unref()
      }
    }
  }
  // Through the portal the two Macs tell each other how the portal names them.
  async tellPortalId(current){
    const info=this.link.info,own=this.hub.data.cloud?.machineId
    if(!info || info.host!=='https://luma.kaikoh.io' || !own || !current.v1 || this.hub.data.linkedPortal?.peer===info.id) return
    try{
      const {id}=await this.link.call('portalId',{id:own})
      this.hub.data.linkedPortal={peer:info.id,...(typeof id==='string'?{id}:{})}
      this.hub.save()
    }catch{ /* A main computer before the update has no such word. */ }
  }
  // Joins the main computer with the code of a pairing. Its invitation is there a moment later.
  async joinByCode({pin,code},{relay,name,control,current=()=>true,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
    const mac=this.hub.device(baseId)
    const link='luma://pair?'+new URLSearchParams({url:'https://luma.kaikoh.io',pin,code})
    let info
    for(let n=0;;n++){
      requireThat(current(),409,'This code was cancelled.')
      try{
        info=await this.link.pair(link,name,this.hub.catalog,mac.capabilities,mac.platform,this.hub.data.profile,relay)
        break
      }catch(error){
        // 403: the main computer has not made its invitation yet.
        if(error.relayStatus!==403 || n>=20) throw error
      }
      await wait(1500)
    }
    this.pending=0;this.online=true;this.refused=false;this.peerId=info.id
    this.link.setHostGoals(info.id,true)
    // A code of one's own account is this Mac's yes that the other computer is one's own, so nothing is left to turn
    // on. A code for someone else, or one that a driven screen may have shown, never is.
    try{this.hub.assistance?.link?.adopt(control===true && this.link.ownPaired===true)}catch{ /* This computer cannot share its screen. */ }
    this.linkChanged()
    await this.poll()
    return this.link.info?.accountName
  }
  async handle(path,data){
    if(path==='engine') throw Object.assign(new Problem(409,'not_here'),{code:'not_here'})
    if(path==='pair' && data){
      const mac=this.hub.device(baseId)
      const info=await this.link.pair(data.link,data.name,this.hub.catalog,mac.capabilities,mac.platform,this.hub.data.profile)
      if(data.hostGoals===true){
        this.link.setHostGoals(info.id,true)
        this.wake()
      }
      this.hub.assistance?.link?.adopt(this.link.ownPaired===true && data.mine===true)
      this.pending=0;this.online=true;this.refused=false;this.linkChanged()
      return this.link.info
    }
    if(path==='host-goals' && data){
      const info=this.link.setHostGoals(data.id,data.enabled)
      if(!info.hostGoals){
        this.machine.disconnect()
        await this.link.call('agent',{op:'machinePoll',instance:this.machine.instance}).catch(()=>{})
      }else this.wake()
      return info
    }
    if(path==='state' && !data) return this.snapshot()
    if(path==='clipboard' && data){
      if(this.link.clipboard) return this.link.clipboard(data)
      requireThat(!Object.hasOwn(data,'automatic') && !Object.hasOwn(data,'localCapture'),409,'Automatic clipboard sharing is unavailable on this link.')
    }
    if((path==='unpair'||path==='forget') && data){
      this.machine.disconnect()
      this.hub.assistance?.link?.disconnect()
    }
    if(path==='agent') requireThat(!['machinePoll','machineWatch','engineWork'].includes(data?.op),403,'Only the receiving desktop can host tasks.')
    if(path==='assist') requireThat(data?.op!=='host',403,'Screen offers must come from this desktop.')
    if((path==='unpair'||path==='forget') && data){
      try{return await (path==='unpair'?this.link.unlink():this.link.forget())}
      finally{this.linkChanged()}
    }
    
    if(/^jobs\/[a-f0-9-]{36}\/resolve$/.test(path)){
      const id=path.split('/')[1]
      requireThat(['running','declined','cancelled'].includes(data?.status),400,'Choose an action on the receiving machine.')
      if(data.status!=='running') return this.link.call(path,{status:data.status})
      requireThat(!this.claims.has(id),409,'The action is already running.')
      this.claims.add(id)
      try{
        const state=await this.snapshot()
        const before=state.jobs.find(j=>j.id===id && j.target===this.link.info?.id)
        const preview=validate(before?.action,before?.value,this.hub.device(baseId))
        requireThat(before?.status==='pending' && preview.action && preview.action===data.action && preview.value===data.value,409,'The request changed. Review it again.')
        const permission=j=>!data.approval || (this.authorized(state,j) && j.accountRun===data.accountRun && j.capacityRun===data.capacityRun &&
          j.from===data.from && j.fromAccountId===data.account && j.approvedUntil===data.approval)
        requireThat(permission(before),409,'Approval changed.')
        const {job}=await this.link.call(path,{status:'running',...(data.approval?{approval:data.approval}:{})})
        const device=this.link.info?.id
        const checked=validate(job?.action,job?.value,this.hub.device(baseId))
        requireThat(permission(job) && device && job?.status==='running' && job.target===device && job.id===id &&
          checked.action && checked.value===job.value && checked.action===data.action && checked.value===data.value,
          409,'The request changed. No action ran. Check the linked hub.')
        const receipt={id:randomUUID(),action:checked.action,value:checked.value}
        await this.hub.runLocal(receipt)
        requireThat(this.link.info?.id===device,409,'The connection changed after execution. Check the result before retrying.')
        try{return await this.link.call(path,{status:receipt.status,result:receipt.result})}
        catch {throw new Error('Receipt not delivered. Check this computer before retrying.')}
      } finally {this.claims.delete(id)}
    }
    requireThat(data && ['goals','schedules','ask','sessions','agent','assist','destinations','shares','clipboard','placement'].includes(path),404,'Unknown linked operation.')
    return this.link.call(path,data)
  }
}
