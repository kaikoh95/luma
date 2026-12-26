import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {randomUUID} from 'node:crypto'
import {phoneActions,validate} from './planner.js'
import {unattended} from './schedules.js'
import {checkTarget} from './destinations.js'

export const defaults={cpu:15,memory:15,disk:10}
const dimensions=Object.keys(defaults)
// Storage is a separate warning. A low disk reading says nothing about
// available CPU or memory for a timer, app action or another request.
const compute=['cpu','memory']
const staleMs=35000
// Only a reason to open Mac permissions can travel with the owner's readings.
// Never forward grant flags or treat this advisory as authorization.
const macWarnings=new Set(['both','screenRecording','accessibility','input','helper'])
function virtualDisplay(report){
  if((report?.count===0 || report?.count===1) && typeof report.automatic==='boolean')
    return Object.freeze({count:report.count,automatic:report.automatic})
}
export function normalize(sample){
  requireThat(sample && typeof sample==='object' && !Array.isArray(sample),400,'Send one machine reading.')
  const m={}
  if('cores' in sample){
    requireThat(Number.isInteger(sample.cores)&&sample.cores>=1&&sample.cores<=65536,400,'Invalid core count.')
    m.cores=sample.cores
  }
  if('cpuPercent' in sample){
    requireThat(Number.isFinite(sample.cpuPercent)&&sample.cpuPercent>=0&&sample.cpuPercent<=100,400,'Invalid CPU reading.')
    m.cpuPercent=Math.round(sample.cpuPercent*10)/10
  }
  for(const key of ['memory','disk']){
    const total=key+'TotalBytes',available=key+'AvailableBytes'
    if(total in sample||available in sample){
      requireThat(Number.isSafeInteger(sample[total])&&sample[total]>0,400,'Invalid total capacity.')
      m[total]=sample[total]
      if(available in sample){
        requireThat(Number.isSafeInteger(sample[available])&&sample[available]>=0&&sample[available]<=sample[total],400,'Invalid available capacity.')
        m[available]=sample[available]
      }
    }
  }
  requireThat(Object.keys(m).length,400,'No supported resource counters.')
  return m
}
export function loadOf(m){
  const usage={}
  if(m.cpuPercent!==undefined) usage.cpu=m.cpuPercent
  for(const key of ['memory','disk']) if(m[key+'AvailableBytes']!==undefined)
    usage[key]=100*(1-m[key+'AvailableBytes']/m[key+'TotalBytes'])
  return usage
}
export class MachinePool {
  // A placement approval belongs to the exact in-memory request. It never
  // survives a restart or turns into permission for another job.
  #approvals=new WeakMap()
  #display
  #permissionReview
  constructor(hub,{now=Date.now,sample}={}){
    this.hub=hub
    this.now=now
    this.sample=sample
    this.readings=new Map()
    this.offers=new Map()
    this.refresh()
  }
  get reserve(){return this.hub.data.pool?.reserve||defaults}
  configure(self,{name,reserve}){
    requireThat(self===baseId,403,'Only the main computer can change resource settings.')
    requireThat(typeof name==='string' && name.trim().length>0 && name.trim().length<=48 && !/\p{C}/u.test(name),400,'Choose a machine name up to 48 characters.')
    const limits={}
    for(const k of dimensions){
      const n=reserve?.[k]
      requireThat(Number.isInteger(n)&&n>=5&&n<=50,400,'Use a reserve from 5% to 50%.')
      limits[k]=n
    }
    this.hub.data.pool={name:name.trim().normalize('NFC'),reserve:limits}
    this.hub.save()
    return {ok:true}
  }
  refresh(){
    const now=this.now()
    for(const [id] of this.readings) if(id!==baseId && !this.hub.data.devices.some(d=>d.id===id)) this.readings.delete(id)
    for(const [id,r] of this.offers) if(r.expires<=now) this.offers.delete(id)
    if(this.sample) try{this.record(baseId,this.sample())}catch{ /* fail closed on missing telemetry */ }
  }
  // The native app refreshes this independently of the resource sampler.
  // Never infer an empty inventory from a missing or expired report.
  observeDisplay(header){
    if(this.hub.hostPlatform!=='macos') return
    const match=/^([01])-(auto|manual)$/.exec(header)
    if(!match){this.#display=undefined;return}
    if(this.#display?.header!==header)
      this.#display={header,value:virtualDisplay({count:Number(match[1]),automatic:match[2]==='auto'})}
    this.#display.at=this.now()
  }
  get localDisplay(){
    if(this.#display && this.now()-this.#display.at<=staleMs) return this.#display.value
  }
  observeMacPermissions(value){
    if(this.hub.hostPlatform!=='macos') return
    this.#permissionReview=macWarnings.has(value)?{value,at:this.now()}:undefined
  }
  get localMacPermissionReview(){
    if(this.#permissionReview && this.now()-this.#permissionReview.at<=staleMs) return this.#permissionReview.value
  }
  record(self,sample){
    const d=this.hub.device(self,self)
    requireThat(d.platform!=='web',403,'Browsers cannot report machine capacity.')
    const phone=phoneActions(d.platform) && (Array.isArray(sample?.capabilities) || typeof sample?.phoneScreen==='boolean' ||
      typeof sample?.mobileAI?.[d.platform==='ios'?'apple':'gemini']==='boolean')
    if(phone && Object.keys(sample).every(k=>['capabilities','mobileAI','phoneScreen','autoRun'].includes(k))){
      this.hub.reportPhone(self,sample)
      return {ok:true}
    }
    const metrics=normalize(sample)
    if(phone) this.hub.reportPhone(self,sample)
    const at=this.now()
    const prior=this.readings.get(self)
    const series=prior && at-prior.at<=staleMs?[...prior.series]:[]
    if(prior && at-prior.at<2000) series.pop()
    series.push(metrics.cpuPercent??null)
    const reading={at,metrics,series:series.slice(-16)}
    if(phoneActions(d.platform)) reading.autoRun=sample.autoRun===true
    if(self!==baseId && d.accountId==='owner' && d.platform==='macos'){
      if(sample.virtualDisplay) reading.virtualDisplay=virtualDisplay(sample.virtualDisplay)
      if(macWarnings.has(sample.macPermissionReview)) reading.macPermissionReview=sample.macPermissionReview
    }
    this.readings.set(self,reading)
    return {ok:true}
  }
  // A machine's own report, which may bring back a word for it.
  report(self,data){
    this.record(self,data)
    this.updates?.heard(self,data.luma)
    return {ok:true,...this.updates?.answer(self)}
  }
  describe(device){
    const {id,online,shared}=device
    const row=this.readings.get(id)
    const fresh=online && row && this.now()-row.at<=staleMs
    const usage=fresh?loadOf(row.metrics):{}
    const pressure=dimensions.filter(k=>Number.isFinite(usage[k]) && usage[k]+this.reserve[k]>=100-1e-6)
    const status=!online?'offline':!fresh?(row?'stale':'unknown'):
      compute.some(k=>pressure.includes(k))?'limited':compute.some(k=>Number.isFinite(usage[k]))?'ready':'unknown'
    const result={id,status,coordinator:id===baseId}
    if(!shared){
      result.pressure=pressure
      if(row) result.sampledAt=row.at
      if(fresh) Object.assign(result,{metrics:row.metrics,usage,series:row.series})
      if(online && device.mobileAI) result.mobileAI=device.mobileAI
      if(online && device.accountId==='owner' && device.platform==='macos'){
        const display=id===baseId?this.localDisplay:fresh && row.virtualDisplay
        if(display) result.virtualDisplay=display
        const review=id===baseId?this.localMacPermissionReview:fresh && row.macPermissionReview
        if(review) result.macPermissionReview=review
      }
    }
    return result
  }
  state(self){
    const machines=this.hub.devices(self).filter(d=>d.platform!=='web').map(d=>{
      const row=this.describe(d),luma=this.updates?.row(d)
      return luma?{...row,luma}:row
    })
    const offers=[]
    for(const [id,offer] of this.offers) if(offer.sender===self && offer.expires>this.now()){
      try{
        const from=checkTarget(this.hub,self,offer.original,offer.proposal.action)
        const next=this.recommend(self,from,offer.proposal)
        offers.push({id,original:offer.original,alternative:next?.id,autoRun:!!next && this.canRun(self,next.id,offer.proposal),summary:offer.proposal.summary,expires:offer.expires})
      }catch{this.offers.delete(id)}
    }
    const coordinator=machines.find(d=>d.coordinator)
    return {machines,offers,coordinatorId:coordinator?.id,reserve:this.reserve,configured:!!this.hub.data.pool}
  }
  headroom(device,pressure=[]){
    const report=this.describe({...device,shared:false})
    if(report.status!=='ready' || compute.some(k=>pressure.includes(k) && report.usage[k]===undefined)) return
    const remaining=compute.map(k=>report.usage[k]===undefined?null:100-report.usage[k]-this.reserve[k])
    const margin=Math.min(...remaining.filter(x=>x!==null))
    if(margin>=5) return margin-remaining.filter(x=>x===null).length*5
  }
  // Use private readings internally. An account with an action grant learns
  // the machine's availability, never another account's counters or workload.
  recommend(self,from,proposal){
    const source=this.describe({...from,shared:false})
    if(source.status!=='limited' || this.hub.data.destinations.some(d=>d.sender===self && d.action===proposal.action)) return
    const candidates=[]
    for(const d of this.hub.devices(self)){
      if(!d.online || d.id===from.id || d.platform==='web' || !d.capabilities.includes(proposal.action)) continue
      const margin=this.headroom(d,source.pressure)
      if(margin===undefined) continue
      const target=this.hub.device(d.id,self)
      const checked=validate(proposal.action,proposal.value,target)
      if(checked.action!==proposal.action || checked.value!==proposal.value) continue
      const running=this.hub.data.jobs.filter(j=>j.target===d.id && j.status==='running').length
      const score=margin-running*5
      candidates.push({id:d.id,score,shared:d.shared})
    }
    return candidates.sort((a,b)=>Number(a.shared)-Number(b.shared)||b.score-a.score)[0]
  }
  offer(self,device,message,proposal){
    const next=this.recommend(self,device,proposal)
    if(!next) return
    const id=randomUUID(),expires=this.now()+120000
    this.offers.set(id,{sender:self,original:device.id,message,proposal,expires})
    return {job:null,offerId:id,reply:'The selected machine is busy. Keep it or choose another machine for this request.'}
  }
  canRun(self,target,{action},pressure){
    const d=this.hub.device(target,self)
    if(d.shared || d.platform==='web' || !d.capabilities.includes(action) || this.headroom(d,pressure)===undefined) return false
    // Only local approval on this coordinator covers other action types.
    if(target===self && self===baseId) return unattended.has(action)
    if(phoneActions(d.platform) && !this.readings.get(target)?.autoRun) return false
    return action==='note' || action==='timer'
  }
  validApproval(job){
    const grant=this.#approvals.get(job)
    if(!grant) return !job.capacityRun
    return job.capacityRun===true && grant.id===job.id && grant.from===job.from &&
      grant.target===job.target && grant.account===job.fromAccountId && grant.until===job.approvedUntil &&
      grant.action===job.action && grant.value===job.value && this.canRun(job.from,job.target,job,grant.pressure)
  }
  clearApproval(job){this.#approvals.delete(job)}
  decide(self,{id,target,approve}){
    const offer=this.offers.get(id)
    requireThat(offer && offer.sender===self && offer.expires>this.now(),409,'This choice expired. Send a new request.')
    if(target===null){this.offers.delete(id);this.hub.sessions?.placement(self,id);return {ok:true}}
    // Only the old loop made an offer in the agent's name. The engine makes none, so one is refused.
    requireThat(!offer.agent,403,'Agent action access changed.')
    const {proposal,message,original}=offer
    const current=checkTarget(this.hub,self,original,proposal.action)
    if(target!==original){
      const best=this.recommend(self,current,proposal)
      requireThat(best && best.id===target,409,'Availability or permissions changed. Check your Constellation again.')
    }
    const d=checkTarget(this.hub,self,target,proposal.action)
    const verified=validate(proposal.action,proposal.value,d)
    requireThat(d.online && verified.action===proposal.action && verified.value===proposal.value,409,'The selected machine or action is unavailable.')
    const approved=approve===true
    if(approved) requireThat(target!==original && this.canRun(self,target,verified),403,'Automatic approval is unavailable. Review the destination again.')
    const result=this.hub.enqueue(self,d,message,verified)
    this.offers.delete(id)
    if(approved && target!==baseId){
      const job=result.job
      this.hub.authorizeRemote(self,job)
      job.capacityRun=true
      this.#approvals.set(job,{id:job.id,from:self,account:job.fromAccountId,target,until:job.approvedUntil,
        action:verified.action,value:verified.value,pressure:this.describe({...current,shared:false}).pressure})
      result.reply='Approved for '+d.name+'. Waiting for its receipt.'
      this.hub.save()
    }
    this.hub.sessions?.placement(self,id,result)
    if(approved && target===baseId){
      return this.hub.resolve(target,result.job.id,{status:'running'}).then(({job})=>({job,reply:job.result}))
    }
    return result
  }
}
