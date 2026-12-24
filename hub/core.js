import {workflowsFor} from './agent-goals.js'
import {baseId,platformFor,defaultName} from './coordinator.js'
import {markLocalNote,markWritten,notesOffline,plans,plansOffline} from './local-work.js'
import {requestText} from '../web/workflows.js'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { readTiming, separateSteps, replayCommand, unattended, eligible, matchesIntent } from './requests.js'
import {ClipStorage} from './files.js'
import {recoverNotePreviews,pruneNotePreviews} from './note-previews.js'
import {NoteFiles} from './note-files.js'
import {privatePairing} from './pairing-code.js'
import {destinations,setDestination,checkTarget,routing} from './destinations.js'
import {observe,readIntent,sessionCheck} from './observations.js'
import {inferenceMode} from './intelligence.js'
import {modelNavigation,wantsNavigation} from './navigation.js'
import { desktop, windowsActions, phoneActions, phoneAI, devicePrompt, plan, validate, routeCommand, windowsApps, delayStep } from './planner.js'
import {sha} from './engine-identity.js'

// One enrolled coordinator and its bound owner workspace see each other's goals and schedules by title.
const enrolled=id=>typeof id==='string' && /^[0-9a-f]{32}$/.test(id)
const uuid=id=>typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
function binding(hub,self){
  const {cloud,devices}=hub.data
  if(!enrolled(cloud?.machineId) || cloud.signedOut || !(cloud.expires>Date.now()) ||
    !hub.workspaceOwner || !hub.workspacePool) return
  const candidates=devices.filter(d=>d.accountId==='owner' && d.platform==='web' && d.cloudPin &&
    Date.parse(d.expiresAt)>Date.now() && hub.workspaceOwner(d.id))
  if(candidates.length!==1) return
  const {id,cloudPin}=candidates[0]
  if(!uuid(id) || self!==baseId && self!==id || cloud.removals?.includes(cloudPin) || cloud.unverifiedChatLinks?.includes(id)) return
  const pool=hub.workspacePool(id)
  if(!enrolled(pool) || hub.identity(self).role!=='owner') return
  return {other:self===baseId?id:baseId,scope:[self,id,pool,cloud.machineId]}
}

// Linked plans never become local goals or timers. A title is the first
// line only, without the embedded copies or note names from a reference.
function workTitle(value,fallback){
  if(typeof value!=='string') return fallback
  const title=requestText(value).split(/[\r\n]/,1)[0]
    .replace(/@(Workflow|Goal|Schedule|Note|Machine|Tool|Diagram)\[[^\]]*\]/gu,'@$1')
    .replace(/[\p{C}\s]+/gu,' ').trim()
  return Array.from(title).slice(0,80).join('')||fallback
}
export function linkedWork(hub,self){
  const link=binding(hub,self)
  if(!link) return
  const {other}=link,{cloud,goals,schedules}=hub.data
  const heldGoals=new Set(cloud.localWork?.goalIds),heldSchedules=new Set(cloud.localWork?.scheduleIds)
  return {
    goals:goals.filter(g=>(g.owner||baseId)===other && !g.scheduleId && uuid(g.id) && !heldGoals.has(g.id) &&
      ['planned','active','blocked','review','complete','cancelled'].includes(g.state)).map(g=>{
      // A routine's brief can be the entire body of a note command.
      const title=g.steps?.some(step=>step.action==='note')?'Note routine':workTitle(g.brief,'Goal')
      return {id:g.id,title,state:g.state}
    }),
    schedules:schedules.filter(s=>s.owner===other && uuid(s.id) && !heldSchedules.has(s.id) &&
      ['active','paused','finished'].includes(s.status)).map(s=>{
      const next=typeof s.nextAt==='string'?Date.parse(s.nextAt):NaN
      return {id:s.id,title:workTitle(s.name,'Schedule'),status:s.status,
        ...(Number.isFinite(next)?{nextAt:new Date(next).toISOString()}:{})}
    })
  }
}

export class Problem extends Error {
  constructor(status,message) { super(message); this.status = status }
}
export function requireThat(condition,status,message) {
  if (!condition) throw new Problem(status,message)
}
// Notes live on the new rows and these cannot be reached.
export const notesRefused=()=>Object.assign(new Problem(503,'coordinator_offline'),{code:'coordinator_offline'})
// The clips on the new rows (Contract 5.22): undefined is today's store, and a host in fault is refused.
export const clipWay=hub=>{
  const way=hub.adapters?.clipboard
  if(way===null || way?.offline) throw notesRefused()
  return way
}
export const secret = () => randomBytes(32).toString('base64url')
const digest = s => createHash('sha256').update(s).digest('hex')
const active = job => ['pending','running'].includes(job.status)
const involved = (job,id) => job.target===id || job.from===id
const retention=[7,30,90,0]
const clipDays=days=>retention.includes(days)?days:90
const timestamp = () => new Date().toISOString()
function localAI(platform,report){
  if(platform==='ios' && typeof report?.apple==='boolean') return {apple:report.apple}
  if(platform==='android' && typeof report?.gemini==='boolean') return {gemini:report.gemini}
}
function supportedActions(supported,platform,accountId,capabilities,mobileAI){
  const ai=phoneAI({platform,accountId,capabilities,mobileAI,shared:false})
  return supported.filter(c=>capabilities.includes(c) && (c!=='ask_ai' || ai))
}
const text = (v,max=2000) => {
  requireThat(typeof v==='string' && v.trim() && v.length<=max,400,'Check the message length and try again.')
  return v.trim()
}
const plainName = v => {
  const value = text(v,60)
  requireThat(!/[\p{C}]/u.test(value),400,'Please use a name without control characters.')
  return value
}

// An operation that v1 has no more. A paired computer keeps its link at this, unlike at 401 or 403 (Contract 6.4).
export const updateNeeded=()=>Object.assign(new Problem(409,'Update Luma on that computer'),{code:'update_needed'})

export class Hub {
  thinking=false
  // One call at a time. A second one is refused and waits for nothing.
  async withModel(call){
    requireThat(!this.thinking,429,'I’m finishing another request. Try again in a moment.')
    this.thinking=true
    try{
      this.sessions?.check()
      return await call()
    }finally{this.thinking=false}
  }
  constructor(dir,{hostPlatform=platformFor(),execute,think,name='',catalog={apps:[],browsers:[]}}={}) {
    this.hostPlatform=hostPlatform
    this.file = join(dir,'luma.json')
    this.catalog=catalog
    this.execute = execute
    this.think = think
    this.seen = new Map()
    this.data = existsSync(this.file) ? JSON.parse(readFileSync(this.file,'utf8')) :
      { devices:[], jobs:[], notes:[], timers:[], profile:{ name, intelligence:true }, network:null }
    this.data.clips ??= []
    this.data.goals ??= []
    this.data.accounts ??= [{id:'owner',role:'owner',name:this.data.profile.name||'Owner'}]
    this.data.shares ??= []
    this.data.schedules ??= []
    this.data.destinations ??= []
    for (const d of this.data.devices) {
      d.accountId ??= 'owner'
      if(!d.cloudPin) d.host ??= this.data.network
      if(d.platform==='web'){
        d.capabilities=[]
        this.data.shares=this.data.shares.filter(s=>s.deviceId!==d.id)
        for(const job of this.data.jobs) if(job.target===d.id && job.status==='pending')
          Object.assign(job,{status:'cancelled',result:'Browsers can only send requests. Choose an installed device.'})
      }
    }
    for (const c of this.data.clips) c.accountId ??= 'owner'
    this.files=new ClipStorage(dir)
    this.noteFiles=new NoteFiles(this.files.root)
    this.invite = null
    // Approval is a short-lived handoff, never a durable instruction to replay.
    let expired=!!this.data.pool && Object.hasOwn(this.data.pool,'autoRun')
    if(expired) delete this.data.pool.autoRun
    for(const job of this.data.jobs) if(job.status==='pending' && (job.accountRun || job.capacityRun || job.approvedUntil)){
      this.clearApproval(job)
      expired=true
    }
    if(recoverNotePreviews(this.data)) expired=true
    if(expired) this.save()
    this.maintain()
  }
  // Always replace the file atomically. There is one writer per running hub.
  save() {
    pruneNotePreviews(this.data)
    markWritten(this)
    const tmp=this.file+'.next'
    writeFileSync(tmp,JSON.stringify(this.data),{mode:0o600})
    renameSync(tmp,this.file)
    
    // What the owner holds back, or lets go, reaches the rows of notes.
    const adapter=this.adapters?.notes
    const held=adapter && JSON.stringify(this.data.cloud?.localWork?.noteIds??[])
    if(adapter && held!==this.heldNotes){
      this.heldNotes=held
      adapter.localWork(this).catch(error=>{
        this.heldNotes=undefined
        console.error('Notes: '+(error.code||'local_work_failed'))
      })
    }
    // The same for the rows of saved workflows, goals and schedules (Contract 5.18, 8).
    const way=this.adapters?.workflows
    const work=this.data.cloud?.localWork
    const heldPlans=way && JSON.stringify([work?.workflowIds??[],work?.goalIds??[],work?.scheduleIds??[]])
    if(way?.localWork && heldPlans!==this.heldPlans){
      this.heldPlans=heldPlans
      way.localWork(this).catch(error=>{
        this.heldPlans=undefined
        console.error('Workflows: '+(error.code||'local_work_failed'))
      })
    }
  }
  maintain() {
    let dirty = false,gone=[]
    if(this.data.cloud?.removals && !(this.data.cloud.expires>Date.now())){
      delete this.data.cloud.removals
      dirty=true
    }
    // While the rows cannot be reached a browser that ran out stays: its goals and schedules cannot be let go.
    for(const d of plansOffline(this)?[]:this.data.devices.slice()) if(d.platform==='web' && !(Date.parse(d.expiresAt)>Date.now())) {
      this.unpair(d.id,false)
      dirty=true
    }
    // The old clips are left alone where the adapter is there.
    if(this.adapters?.clipboard===undefined){
      const now=Date.now(),cutoffs=new Map(this.data.accounts.map(a=>[a.id,clipDays(this.data.clipRetention?.[a.id])?now-clipDays(this.data.clipRetention?.[a.id])*86400000:-Infinity]))
      const current = this.data.clips.filter(c=>Date.parse(c.createdAt)>cutoffs.get(c.accountId))
      if (current.length!==this.data.clips.length) {
        const expired=new Set(this.data.clips.filter(c=>!(Date.parse(c.createdAt)>cutoffs.get(c.accountId))).map(c=>c.accountId))
        gone=this.takeClips(c=>!(Date.parse(c.createdAt)>cutoffs.get(c.accountId)))
        for(const id of expired) if(cutoffs.has(id)) this.clipsChanged(id)
        dirty=true
      }
    }
    for (const job of this.data.jobs) {
      if (job.status==='pending' && Date.now()-Date.parse(job.createdAt)>24*3600000) {
        Object.assign(job,{status:'expired', result:'No response within 24 hours.'})
        dirty=true
      }
      if (job.status==='running' && Date.now()-Date.parse(job.startedAt)>300000) {
        this.sessions?.phonePreviews?.release(job)
        Object.assign(job,{status:'failed', result:'No receipt. Check the device before trying again.'})
        dirty=true
      }
    }
    if (dirty) this.save()
    this.files.remove(gone)
  }
  // Clips leave the old list here. Their files go by the IDs this hands back, once the save stands: nothing goes
  // because luma.json does not name it (Contract 6.3).
  takeClips(leaves) {
    const gone=this.data.clips.filter(leaves)
    this.data.clips=this.data.clips.filter(c=>!leaves(c))
    return gone.map(c=>c.id)
  }
  account(id) {
    const account=this.data.accounts.find(a=>a.id===id)
    requireThat(account,404,'No such Luma account.')
    return account
  }
  ownerDevice(self){
    return this.identity(self).id==='owner' && (self===baseId || this.data.devices.some(d=>d.id===self &&
      (d.platform!=='web'||Date.parse(d.expiresAt)>Date.now())))
  }
  // Who may change settings and run what only the owner runs: this computer, and the owner's signed-in browser.
  canConfigure(self){
    if(self===baseId) return true
    const peer=this.clipOwner(self)
    return !!(peer?.platform==='web' && peer.cloudPin && peer.accountId==='owner' &&
      Date.parse(peer.expiresAt)>Date.now() && this.ownerDevice(self))
  }
  // Agent mode as the phone, Windows and Mac apps read it. Every ask goes to the engine, so the apps show the words
  // of the provider that the action gets, and runRevision changes with that choice. It has the form of a UUID because
  // the Mac app and hub/local-app-task.js take nothing else.
  agentState(self,action='luma.ask'){
    if(!this.canConfigure(self)) return null
    const enabled=this.providerLink?.state().on===true
    const route=this.providerLink?.routed?.(action)??null
    const hex=sha([enabled,route?.name??null,route?.external??null,route?.choice??null]).slice(7,39)
    return {canConfigure:true,canSchedule:true,visualWorkflows:true,enabled,startInAgent:enabled,
      ...(route?{name:route.name,external:route.external}:{}),
      runRevision:hex.replace(/^(.{8})(.{4})(.{4})(.{4})/,'$1-$2-$3-$4-')}
  }
  // /v1/agent: a paired computer polls its work here. Every other operation is gone (Contract 6.4).
  agentRequest(self,data,{signal}={}){
    requireThat(this.ownerDevice(self),403,'Agent access is limited to the owner account.')
    if(data.op==='machinePoll') return this.pairedMachines.poll(self,data)
    if(data.op==='machineWatch') return this.pairedMachines.watch(self,data,signal)
    throw updateNeeded()
  }
  identity(self) {
    if(self===baseId) return this.account('owner')
    const d=this.data.devices.find(d=>d.id===self)
    requireThat(d,401,'Your device is no longer paired.')
    return this.account(d.accountId)
  }
  manage({op,accountId,name}) {
    const accounts=this.data.accounts
    if(op==='remove') {
      const member=this.account(accountId)
      requireThat(member.role==='member',403,'The coordinator needs an owner.')
      const adapter=this.adapters?.notes
      if(adapter!==undefined && (!adapter || adapter.offline) || plansOffline(this)) throw notesRefused()
      const clips=clipWay(this)
      if(this.invite?.accountId===accountId) this.invite=null
      for(const device of this.data.devices.filter(d=>d.accountId===accountId))
        this.unpair(device.id,false)
      this.data.accounts=accounts.filter(a=>a.id!==accountId)
      this.data.shares=this.data.shares.filter(s=>s.accountId!==accountId)
      const gone=clips===undefined?this.takeClips(c=>c.accountId===accountId):[]
      if(clips===undefined){
        delete this.data.clipRevisions?.[accountId]
        delete this.data.clipRetention?.[accountId]
      }
      delete this.data.memberNotes?.[accountId]
      this.save()
      this.files.remove(gone)
      // The rows of the member go, and a failure is told.
      const ways=[adapter,this.adapters?.workflows,clips].filter(Boolean)
      if(ways.length) return ways.reduce((before,way)=>before.then(()=>way.forget(this,accountId)),Promise.resolve()).then(()=>({ok:true}))
      return {ok:true}
    }
    requireThat(['create','rename'].includes(op),400,'Unknown account action.')
    const display=plainName(name).normalize('NFKC').replace(/\s+/g,' ').trim()
    requireThat(display.length>0 && display.length<=40,400,'Enter an account name of up to 40 characters.')
    const account=op==='rename'?this.account(accountId):{id:randomUUID(),role:'member'}
    requireThat(!accounts.some(a=>a.id!==account.id && a.name.toLowerCase()===display.toLowerCase()),409,'That account name is already in use.')
    if(op==='create') {
      requireThat(accounts.length<20,409,'Remove an old member first.')
      accounts.push(account)
    }
    account.name=display
    this.save()
    return {ok:true,account}
  }
  allDevices() {
    return [{id:baseId,name:this.data.pool?.name||'This '+defaultName(this.hostPlatform),platform:this.hostPlatform,accountId:'owner',online:true,
      capabilities:this.execute?desktop:['note','timer']},
      ...this.data.devices.map(({id,name,platform,accountId,capabilities,cloudPin})=>({
        id,name,platform,accountId,capabilities,online:Date.now()-(this.seen.get(id)||0)<(cloudPin?45000:12000)
      }))]
  }
  devices(self=baseId) {
    const viewer=this.identity(self)
    const list=[]
    for(const device of this.allDevices()) {
      const shared=device.accountId!==viewer.id
      const grant=shared && this.data.shares.find(s=>s.deviceId===device.id && s.accountId===viewer.id)
      if(shared && !grant) continue
      if(shared) device.capabilities=device.capabilities.filter(c=>c!=='ask_ai' && grant.capabilities.includes(c))
      if(!shared && viewer.id==='owner' && phoneActions(device.platform)){
        const ai=localAI(device.platform,this.clipOwner(device.id)?.mobileAI)
        if(ai) device.mobileAI=ai
        if(this.clipOwner(device.id)?.phoneScreen===true) device.phoneScreen=true
      }
      if(device.id===baseId && self!==baseId) device.name=this.data.pool?.name||defaultName(this.hostPlatform)
      list.push({...device,shared,accountName:this.account(device.accountId).name})
    }
    return list
  }
  device(id,self=baseId) {
    const d=this.devices(self).find(d=>d.id===id)
    requireThat(d,404,'That device is unavailable to your account.')
    const catalog=d.id===baseId?this.catalog:this.data.devices.find(x=>x.id===id)?.catalog
    if(catalog){
      if(d.capabilities.includes('launch')) d.apps=catalog.apps
      if(d.capabilities.includes('browse')) d.browsers=catalog.browsers
    }
    return d
  }
  destination(self,data) { return setDestination(this,self,data) }
  share(self,{deviceId,accountId,capabilities}) {
    const account=this.identity(self)
    const d=this.device(deviceId,self)
    requireThat(!d.shared && (deviceId===self || self===baseId),403,'Only the device owner can share this device.')
    requireThat(this.account(accountId).id!==account.id,400,'This account already owns the device.')
    requireThat(Array.isArray(capabilities) && capabilities.every(c=>d.capabilities.includes(c)),400,'Choose only actions supported by this device.')
    requireThat(!capabilities.includes('ask_ai'),403,'On-device AI is available only to the owner.')
    const allowed=d.capabilities.filter(c=>capabilities.includes(c))
    this.data.shares=this.data.shares.filter(s=>s.deviceId!==deviceId || s.accountId!==accountId)
    if(allowed.length) this.data.shares.push({deviceId,accountId,capabilities:allowed})
    // An old request cannot become actionable again after access is withdrawn.
    for(const job of this.data.jobs) {
      if(job.target===deviceId && job.status==='pending' && this.identity(job.from).id===accountId && !allowed.includes(job.action))
        Object.assign(job,{status:'cancelled',result:'Sharing permission withdrawn.'})
    }
    this.save()
    return {ok:true}
  }
  createInvite(accountId='owner',host=null,code=secret()) {
    this.account(accountId)
    this.invite = {code,expires:Date.now()+300000,accountId,host}
    return this.invite
  }
  startClipboard(){
    // A new machine starts with future copies. Upgrades and reconnects
    // never undo a manual opt-out or collect the existing pasteboard.
    const profile=this.data.profile
    if(profile.clipSync!==undefined) return
    profile.clipSync=true
    if(this.hostPlatform==='macos'){
      profile.autoClip??=true
      profile.autoMedia??=true
    }
  }
  pair({name,platform,capabilities,code,catalog,clipSync,mobileAI,phoneScreen},browser=false) {
    const i=this.invite
    requireThat(i && i.expires>Date.now() && i.code===code,403,'This invite is invalid or has expired. Create a fresh code on the coordinator.')
    const supported=browser?platform==='web' && i.browser===true && []:
      !i.browser && (platform==='linux'?['timer','note']:platform==='macos'?desktop:platform==='windows'?windowsActions:phoneActions(platform))
    requireThat(supported && Array.isArray(capabilities),400,'Unsupported device.')
    const ai=i.accountId==='owner'?localAI(platform,mobileAI):undefined
    const allowed=supportedActions(supported,platform,i.accountId,capabilities,ai)
    // Direct browser profiles are still temporary. The account portal has
    // independent sign-in sessions and an explicit, revocable pairing.
    const expiry=i.cloudPin && this.data.cloud?.expires===Date.UTC(9999,11,31)?this.data.cloud.expires:Date.now()+30*86400000
    const extra=browser?{expiresAt:new Date(expiry).toISOString()}:{}
    if(ai) extra.mobileAI=ai
    if(phoneActions(platform) && i.accountId==='owner' && phoneScreen===true) extra.phoneScreen=true
    if(platform==='macos'){
      const names=list=>Array.isArray(list)?[...new Set(list.filter(n=>typeof n==='string' && n.trim() && n.length<=180 && !/[\p{C}\/\\]/u.test(n)))].slice(0,300):[]
      extra.catalog={apps:names(catalog?.apps),browsers:names(catalog?.browsers)}
    }
    requireThat(browser || allowed.length,400,'No supported actions.')
    requireThat(this.data.devices.length<20,409,'Remove a device before adding another.')
    const token=secret(), id=randomUUID()
    this.account(i.accountId)
    if(!browser && (!i.cloudPin || clipSync!==undefined) && ['macos','linux','windows'].includes(platform)){
      requireThat(clipSync===undefined || typeof clipSync==='boolean',400,'Choose whether to sync the clipboard.')
      extra.clipSync=clipSync!==false
      if(i.accountId==='owner' && extra.clipSync) this.startClipboard()
    }
    this.data.devices.push({id, accountId:i.accountId, host:i.host,...(i.cloudPin?{cloudPin:i.cloudPin}:{}), name:plainName(name), platform, capabilities:allowed, hash:digest(token),...extra})
    this.invite=null
    this.seen.set(id,Date.now())
    this.save()
    return {token,deviceId:id,account:this.account(i.accountId),...(extra.clipSync!==undefined?{clipSync:extra.clipSync}:{})}
  }
  // Only the paired endpoint can update its own discovered actions. Changes
  // never extend an existing share or resurrect a withdrawn request.
  reportPhone(self,{capabilities,mobileAI,phoneScreen}){
    const device=this.clipOwner(self),supported=phoneActions(device?.platform)
    requireThat(supported,403,'Only paired phones can update these actions.')
    const ai=device.accountId==='owner'?localAI(device.platform,mobileAI):undefined
    const advertised=Array.isArray(capabilities)?capabilities:device.capabilities
    const allowed=supportedActions(supported,device.platform,device.accountId,advertised,ai||device.mobileAI)
    const changed=allowed.join()!==device.capabilities.join()
    const canShare=device.accountId==='owner' && (phoneScreen===true ||
      (!Array.isArray(capabilities) && phoneScreen===undefined && device.phoneScreen===true))
    const sharingChanged=canShare!==(device.phoneScreen===true)
    if(!changed && !sharingChanged && (!ai || ai.apple===device.mobileAI?.apple && ai.gemini===device.mobileAI?.gemini)) return
    if(ai) device.mobileAI=ai
    if(canShare) device.phoneScreen=true
    else if(sharingChanged){
      delete device.phoneScreen
      this.sessions?.phonePreviews?.clear(self)
    }
    if(changed){
      device.capabilities=allowed
      for(const grant of this.data.shares) if(grant.deviceId===self)
        grant.capabilities=grant.capabilities.filter(c=>allowed.includes(c))
      this.data.shares=this.data.shares.filter(grant=>grant.deviceId!==self || grant.capabilities.length)
      for(const job of this.data.jobs) if(job.target===self && job.status==='pending' && !allowed.includes(job.action)){
        this.clearApproval(job)
        Object.assign(job,{status:'cancelled',result:'This action is no longer available on the phone.'})
      }
    }
    this.save()
  }
  authenticate(token,browser=false,pin=undefined) {
    const d=this.data.devices.find(d=>d.hash===digest(token))
    requireThat(d && d.cloudPin===pin && (d.platform==='web')===browser && (!browser||Date.parse(d.expiresAt)>Date.now()),401,'Your device is no longer paired.')
    this.seen.set(d.id,Date.now())
    return d.id
  }
  unpair(id,persist=true) {
    requireThat(id!==baseId,400,'The coordinator cannot unpair itself.')
    this.identity(id)
    const way=this.adapters?.workflows
    if(plansOffline(this)) throw notesRefused()
    if(this.invite?.issuer===id) this.invite=null
    // Persist removal with the same atomic write that drops the device. The
    // relay accepts at most 64 routes per key. Only the opaque route handle
    // survives, never a device token, account, name or request history.
    const device=this.clipOwner(id)
    // Encrypted desktop readers cache the visible history by account revision.
    if(this.adapters?.clipboard===undefined && device.clipSync && device.platform!=='web') this.clipsChanged(device.accountId)
    const pin=device.cloudPin
    const cloud=this.data.cloud
    if(pin && cloud?.expires>Date.now())
      cloud.removals=[...new Set([...(cloud.removals||[]),pin])].slice(-64)
    this.data.shares=this.data.shares.filter(s=>s.deviceId!==id)
    this.data.devices=this.data.devices.filter(d=>d.id!==id)
    this.data.destinations=this.data.destinations.filter(d=>d.sender!==id)
    this.files.cancelUploads(id)
    const told=[this.sessions?.remove(id)]
    this.pairedMachines?.remove?.(id)
    this.seen.delete(id)
    if(way===undefined){
      for (const goal of this.data.goals) if(goal.owner===id) goal.state='cancelled'
      this.data.goals=this.data.goals.filter(goal=>goal.owner!==id)
      this.data.schedules=this.data.schedules.filter(s=>s.owner!==id)
    // Contract 5.18, 8: its goals and schedules are kept as tombstones, and nothing starts them.
    }else told.push(way.forget(this,id))
    for (const job of this.data.jobs) {
      if (involved(job,id) && job.status==='pending') Object.assign(job,{status:'cancelled',result:'Device unpaired.'})
    }
    if(persist) this.save()
    const waits=told.filter(Boolean)
    if(!waits.length) return {ok:true}
    // A failure of the rows is told to whoever asked. Nobody waits where the hub itself lets a device go.
    const done=Promise.all(waits).then(()=>({ok:true}))
    if(persist) return done
    done.catch(error=>console.error('Unpair: '+(error.code||'forget_failed')))
    return {ok:true}
  }
  state(self) {
    this.maintain()
    const {jobs,notes,timers,profile}=this.data
    for(const job of jobs) if(job.status==='pending' && job.approvedUntil && Date.now()>=job.approvedUntil){
      this.clearApproval(job)
    }
    const visible=jobs.filter(j=>involved(j,self)).filter((j,i)=>i<100 || active(j))
    const account=this.identity(self)
    // Native clients use this list directly for their destination picker.
    // Session management remains in managedDevices on the host.
    const devices=this.devices(self).filter(d=>d.id===self || d.platform!=='web')
    const clipSync=!!this.clipOwner(self).clipSync
    const way=this.adapters?.clipboard
    const shared=way===undefined?null:way?.state(this,self)??{clips:[],revision:0,days:90}
    const work=linkedWork(this,self)
    const workflows=workflowsFor(this,self)
    const localWorkflowCount=self!==baseId && workflows?Math.max(0,plans(this,'workflows').length-workflows.length):0
    const phoneScreen=this.sessions?.phonePreviews?.status(self)
    return {self,account,accounts:this.data.accounts,devices,...(phoneScreen?{phoneScreen}:{}),destinations:destinations(this,self),
      ...(this.sessions?{chatSessions:this.sessions.list(self),browserSessions:this.sessions.browsers(self)}:{}),
      ...(work?{linkedWork:work}:{}),
      agent:this.agentState(self),
      unattended:[...unattended],canAutoRun:true,canSkipNext:true,
      shares:this.data.shares.filter(s=>devices.some(d=>d.id===s.deviceId && !d.shared)),
      clipSync,clipRetentionDays:shared?shared.days:clipDays(this.data.clipRetention?.[account.id]),clipRevision:shared?shared.revision:this.data.clipRevisions?.[account.id]||0,
      ...(shared?{clips:shared.clips,...(shared.cursor?{clipCursor:shared.cursor}:{})}:clipSync?this.clipPage(account.id):{clips:[]}),
      workflows,...(localWorkflowCount?{localWorkflowCount}:{}),
      schedules:plans(this,'schedules',self).filter(s=>s.owner===self),
      goals:plans(this,'goals',self).filter(goal=>(goal.owner||baseId)===self),
      canThink:this.ai?(self===baseId?this.ai.ready(self):this.ai.enabled(self)):!!this.think && (self===baseId || profile.intelligence),
      jobs:self===baseId?this.reviewJobs(self,visible):visible,
      ...(self!==baseId && this.clipOwner(self).platform==='web'?{browserSession:{expiresAt:this.clipOwner(self).expiresAt}}:{}),
      ...(self===baseId?{
        // The last publication is retrieved only by the note's own editor.
        notes:(this.adapters?.notes===undefined?notes:this.adapters.notes?.notebook(this,null)??[]).map(({published,withheld,...note})=>note),
        ...(notesOffline(this)?{notesOffline:true}:{}),
        timers,profile,appCatalog:this.catalog,windowsApps,macCatalogs:Object.fromEntries(this.data.devices.filter(d=>d.catalog && d.accountId===account.id).map(d=>[d.id,d.catalog])),
        managedDevices:this.data.devices.map(({id,accountId,name,platform,host,expiresAt,cloudPin})=>({id,accountId,name,platform,host,expiresAt,...(cloudPin?{cloud:true}:{})}))}: {})}
  }
  clipOwner(self) {
    return self===baseId?this.data.profile:this.data.devices.find(d=>d.id===self)
  }
  clipsChanged(id){
    const revisions=this.data.clipRevisions??={}
    revisions[id]=(revisions[id]||0)+1
  }
  clipSenders(accountId){
    return new Set(this.allDevices().filter(d=>d.accountId===accountId && d.platform!=='web' &&
      this.clipOwner(d.id)?.clipSync===true).map(d=>d.id))
  }
  clipEcho(self,latest){
    const age=Date.now()-Date.parse(latest.createdAt)
    if(!(age>=0 && age<5000)) return false
    if(latest.from===self) return true
    // An OS clipboard can deliver the same copy on two machines. Never
    // suppress a fresh share on the strength of an invisible sender.
    const senders=this.clipSenders(latest.accountId)
    return senders.has(self) && senders.has(latest.from)
  }
  clipPage(accountId,before,self){
    const way=clipWay(this)
    if(way){
      const page=way.page(this,self,{before})
      requireThat(page,409,'Clipboard history changed. Return to the latest clips.')
      return page
    }
    const clips=[]
    let found=before===undefined
    for(const clip of this.data.clips){
      if(clip.accountId!==accountId) continue
      if(!found){found=clip.id===before;continue}
      if(clips.length===50) return {clips,clipCursor:clips.at(-1).id}
      clips.push(clip)
    }
    requireThat(found,409,'Clipboard history changed. Return to the latest clips.')
    return {clips}
  }
  clipboard(self,data) {
    this.maintain()
    const way=clipWay(this)
    let done,gone=[]
    const accountId=this.identity(self).id
    const owner=this.clipOwner(self)
    if(Object.hasOwn(data,'before')){
      requireThat(owner.clipSync && !owner.cloudPin,403,'Enable clipboard sync on this device first.')
      requireThat(Object.keys(data).length===1 && typeof data.before==='string',400,'Invalid clipboard page.')
      return this.clipPage(accountId,data.before,self)
    }
    if (Object.hasOwn(data,'enabled') || Object.hasOwn(data,'retentionDays')) {
      const account=this.account(accountId)
      requireThat(Object.keys(data).every(k=>['enabled','retentionDays','auto','autoMedia'].includes(k)) &&
        ['enabled','auto','autoMedia'].every(k=>!Object.hasOwn(data,k)||typeof data[k]==='boolean'),400,'Invalid clipboard settings.')
      requireThat(self===baseId || (data.auto===undefined && data.autoMedia===undefined),403,'Choose automatic capture on this machine.')
      if(data.retentionDays!==undefined){
        requireThat(self===baseId || ['macos','linux','windows'].includes(owner.platform),403,'Choose retention on an installed desktop.')
        requireThat(retention.includes(data.retentionDays),400,'Choose a clipboard retention period.')
        if(way) done=way.retention(this,self,data.retentionDays)
        else{
          this.data.clipRetention??={}
          this.data.clipRetention[account.id]=data.retentionDays
        }
      }
      if(data.enabled===false) this.files.cancelUploads(self)
      if(typeof data.enabled==='boolean') owner.clipSync=data.enabled
      if(self===baseId){
        if(!owner.clipSync) owner.autoClip=owner.autoMedia=false
        else{
          if(data.auto!==undefined) owner.autoClip=data.auto
          if(data.autoMedia!==undefined) owner.autoMedia=data.autoMedia
        }
      }
      if(data.retentionDays!==undefined) this.maintain()
    } else {
      requireThat(owner.clipSync,403,'Enable clipboard sync on this device first.')
      if (data.delete && way) done=way.remove(this,self,data.delete)
      else if (data.delete) gone=this.takeClips(c=>c.id===data.delete && c.accountId===accountId)
      else if (self===baseId && data.clear===true && way) done=way.clear(this,self)
      else if (self===baseId && data.clear===true) gone=this.takeClips(c=>c.accountId===accountId)
      else if (self===baseId && typeof data.autoMedia==='boolean') owner.autoMedia=data.autoMedia
      else if (self===baseId && typeof data.auto==='boolean') owner.autoClip=data.auto
      else {
        text(data.text,1800)
        requireThat(!privatePairing(data.text),400,'Keep pairing invitations out of clipboard history.')
        if(way) done=way.send(this,self,data.text)
        else{
          const latest=this.data.clips.find(c=>c.accountId===accountId)
          if (latest && !latest.size && latest.text===data.text &&
              (latest.from===self || owner.platform==='web' || this.clipEcho(self,latest))) return {ok:true}
          this.data.clips=this.data.clips.filter(c=>c.accountId!==accountId || c.size || c.text!==data.text)
          this.data.clips.unshift({id:randomUUID(),from:self,accountId,kind:'text',text:data.text,createdAt:timestamp()})
        }
      }
    }
    if(way===undefined) this.clipsChanged(accountId)
    this.save()
    this.files.remove(gone)
    return done?done.then(()=>({ok:true})):{ok:true}
  }
  async ask(self,input,universeContext) {
    try {return await this.planRequest(self,input,universeContext)}
    catch(error){
      if(error.destination) return {reply:error.message,job:null}
      throw error
    }
  }
  // Distinct from terminal input. This operation cannot carry a command,
  // a working directory, a target selected by the model, or an attach ref.
  async createEmptySession(self,target,name){
    const {createTerminalSession,sessionName}=await import('./session-manage.js')
    this.sessions.check()
    const device=this.device(target,self)
    requireThat(this.canConfigure(self) && !device.shared && ['macos','linux'].includes(device.platform),
      403,'Choose a Mac or Linux desktop on your own account.')
    const engine={type:'observation',name:'tmux'}
    if(name!==undefined && name!=='' && !sessionName(name))
      return {engine,job:null,failed:true,reply:'Choose a session name of up to 60 letters, digits, underscores or hyphens. Start with a letter or digit.'}
    try{
      const result=await createTerminalSession(this,self,{target,name},this.sessions.signal())
      this.sessions.check()
      this.device(target,self)
      requireThat(result?.ok===true,409,'Open Advanced to verify the new session.')
      return {engine,job:null,reply:'Created an empty tmux session on '+device.name+'.',tmux:{created:true}}
    }catch(error){
      if(!(error instanceof Problem)) throw error
      return {engine,job:null,failed:true,reply:error.message,...(error.status===403?{tmux:{access:true}}:{})}
    }
  }
  // Interactive Chat is one model turn. Keep the existing command protocol
  // for older clients and explicitly invoked machine operations only.
  async conversation(self,{text:raw,target=self,context='',advise,inventorySession},universeContext){
    const message=text(raw,Infinity)
    const device=this.device(target,self)
    const setup=this.agentState(self)?.enabled?'Switch to Agent to use the configured assistant, or choose a Chat model in Settings → Luma intelligence.':
      this.canConfigure(self)?'Choose a model in Settings → Luma intelligence to start chatting.':'Ask the coordinator owner to enable a Chat model for this account.'
    if(!this.hasAI(self) || !this.think) return {reply:setup,job:null,failed:true}
    const route=routing(this,self,device)
    const capabilities=[...route.planner.capabilities]
    if(this.canConfigure(self) && !device.shared && ['macos','linux'].includes(device.platform))
      capabilities.push('tmux','tmux_create')
    const query={text:message,context:typeof context==='string'?context.slice(-1300):'',capabilities,
      browsers:route.planner.browsers,modelFirst:true,...(universeContext?{universeContext}:{})}
    const engine={type:'model',name:this.ai?.info(self).name||'Chat'}
    const result=await this.withModel(()=>{
      this.sessions.check()
      this.device(target,self)
      requireThat(this.hasAI(self),409,setup)
      return this.think(query,[],undefined,self)
    })
    this.sessions.check()
    const current=this.device(target,self)
    if(!this.hasAI(self) || result?.error || result?.available===false)
      return {reply:result?.error||setup,job:null,engine,failed:true}
    if(result?.action==='chat' && typeof result.reply==='string' && result.reply.trim())
      return {reply:result.reply.trim().slice(0,4000),job:null,engine}
    if(!capabilities.includes(result?.action))
      return {reply:'The model returned an unsupported response. Review your model in Luma intelligence.',job:null,engine,failed:true}
    if(result.action==='tmux') return sessionCheck(this,self,current,{filter:result.value||'all',countOnly:true,inventorySession})
    if(result.action==='tmux_create') return this.createEmptySession(self,target,result.value)
    // Resolve saved action preferences only after the model has selected an
    // action, and re-check both the pin and the live destination before use.
    const chosen=this.device(route.choose(result.action).id,self)
    const proposal=validate(result.action,result.value,chosen)
    if(!proposal.action) return {...proposal,job:null,engine,failed:true}
    const choice=advise===true && this.pool?.offer(self,chosen,message,proposal)
    if(choice) return {...choice,engine}
    return {...await this.dispatch(self,chosen,message,proposal),engine}
  }
  async planRequest(self,{text:raw,target=self,context='',advise=false,inventorySession,modelFirst},universeContext) {
    const original=text(raw,Infinity)
    // A direct phone question goes to the selected device as one literal
    // prompt, including words like "then" or "tomorrow". Never fall back.
    if(devicePrompt(original)){
      const {message,selected,error}=routeCommand(original,this.devices(self),target)
      if(error) return {reply:error,job:null,failed:true}
      const destination=this.device(selected,self)
      const device=routing(this,self,destination,message!==original || destination.id!==baseId).choose('ask_ai')
      if(!phoneAI(device) || !device.online)
        return {reply:'Choose an online phone with available on-device AI on your own account.',job:null,failed:true}
      const proposal=plan(message,device,this.devices(self))
      if(proposal?.action!=='ask_ai') return {reply:proposal?.reply||'Include a question after Ask device AI.',job:null,failed:true}
      return this.dispatch(self,device,message,proposal)
    }
    if(modelFirst===true) return this.conversation(self,{text:raw,target,context,advise,inventorySession},universeContext)
    const timing=this.goalRunner && !/^(?:note|copy|clipboard)\b/i.test(original)?readTiming(original):undefined
    if(timing?.error) return {reply:timing.error,job:null}
    const request=timing?.message||original
    // The owner's interactive Chat must never create a retired fixed plan
    // or silently send a prompt to an external provider.
    const promptOnly=this.canConfigure(self)
    if(timing && promptOnly){
      const {message,...when}=timing
      const route=routeCommand(message,this.devices(self),target===self?baseId:target)
      if(route.error) return {job:null,reply:route.error}
      return {job:null,reply:'Review the prompt and timing in Schedules. Nothing has run yet.',
        timing:{...when,mode:'prompt',brief:route.message,target:route.selected}}
    }
    // A suffix on the final step must never redirect the whole workflow.
    const lines=this.goalRunner?separateSteps(request):[request]
    const {message,selected,error}=routeCommand(lines[0],this.devices(self),target)
    if(error) return {reply:error,job:null}
    target=selected
    const selectedDevice=this.device(target,self)
    if(lines.length>1 && lines.some(line=>{
      const step=routeCommand(line,this.devices(self),target)
      return !step.error && ['tmux','unsupported'].includes(readIntent(step.message))
    })) return {failed:true,reply:'Check terminal sessions separately from other actions.',job:null}
    const observation=lines.length===1 && observe(this,self,selectedDevice,message,{timing,readTmux:this.readTmux,inventorySession})
    if(observation) return {...await observation,observedTarget:selectedDevice.id}
    const route=routing(this,self,this.device(target,self),lines[0]!==message)
    const parts=lines.length===1?(this.goalRunner?separateSteps(message):[message]):[message,...lines.slice(1)]
    if(promptOnly && parts.length>1) return {job:null,reply:'Choose a provider in Luma intelligence or start a goal for a multi-step request.'}
    if(parts.length>8) return {reply:'Choose up to eight actions for each plan.',job:null}
    const writing=timing && /^(?:draft|write|summari[sz]e|compose)\b/i.test(message) && !/^write (?:a )?note\b/i.test(message)
    const writingBrief=writing?[message,...lines.slice(1)].join(' then '):''
    const commands=[],targets=[]
    for(const part of writing?[]:parts) {
      const stepRoute=parts.length>1?routeCommand(part,this.devices(self),target):{message:part,selected:target}
      if(stepRoute.error) return {reply:stepRoute.error,job:null}
      const line=stepRoute.message
      const stepPlanner=part!==line?routing(this,self,this.device(stepRoute.selected,self),true):route
      const pause=delayStep(line)
      if(pause && (timing || parts.length>1)){
        if(pause.error) return {reply:pause.error,job:null}
        commands.push(line)
        targets.push(null)
        continue
      }
      const proposal=await this.suggest(self,stepPlanner.planner,line,context,stepPlanner.parse(line))
      this.sessions?.check()
      route.unchanged()
      if(proposal.reply) return proposal
      if(proposal.routine) {
        if(promptOnly) return {job:null,reply:'Open Goals to start this task in an Agent chat.'}
        if(parts.length>1) return {reply:'Please list one action per step for a multi-machine plan.',job:null}
        commands.push(proposal.routine)
        continue
      }
      const device=stepPlanner.choose(proposal.action)
      if(!timing && parts.length===1) {
        if(advise===true && message===request){
          const choice=this.pool?.offer(self,device,original,proposal)
          if(choice) return choice
        }
        return this.dispatch(self,device,original,proposal,{intent:message})
      }
      const normalized=replayCommand(proposal)
      const check=plan(normalized,device,this.devices(self))
      if(!normalized || /[\r\n]|\s+then\s+/i.test(normalized) || check?.action!==proposal.action || check?.value!==proposal.value)
        return {reply:'I can’t safely repeat that step. Try a shorter, single-line command.',job:null}
      commands.push(normalized)
      targets.push(device.id)
    }
    const {goal}=await this.goalRunner.handle({op:'create',mode:writing?'write':'routine',target,brief:writing?writingBrief:commands.join('\n')},self,route,targets)
    return {reply:timing?'I prepared a plan. Review the steps and timing before scheduling it.':'I prepared a step-by-step plan. Review it before starting.',job:null,goal,timing}
  }
  hasAI(self){
    return this.ai?this.ai.enabled(self):!!this.think && !!this.data.profile.intelligence
  }
  async suggest(self,device,message,context,proposal) {
    const target=device.id
    const intent=inferenceMode(message,device)
    const navigation=(!proposal || proposal.unmatched) && intent.allowNavigation && wantsNavigation(message,device)
    const conversational=!navigation && !intent.actions.length
    if ((!proposal || proposal.unmatched) && this.hasAI(self)) {
      try {
        const query={text:message,context:typeof context==='string'?context.slice(-1300):'',
          apps:intent.actions.includes('launch')?device.apps?.slice(0,140):undefined,
          browsers:navigation?device.browsers:undefined,capabilities:intent.actions}
        const result=await this.withModel(()=>{
          this.device(target,self)
          requireThat(this.hasAI(self),409,'The selected model changed. Review AI settings.')
          return this.think(query,navigation?['--navigate']:conversational?['--chat']:[],undefined,self)
        })
        const engine={type:'model',name:this.ai?.info(self).name||'On-device AI'}
        if(!result || result.error || result.available===false)
          proposal={reply:result?.error || 'The model is unavailable. Check AI settings on the coordinator or use an explicit command.',job:null,engine,failed:true}
        else if(navigation) proposal=modelNavigation(result,message,device,validate)
        else if(result.action==='chat' && typeof result.reply==='string' && result.reply.trim())
          proposal={reply:result.reply.trim().slice(0,4000),job:null,engine}
        else if(!intent.actions.includes(result.action))
          proposal={reply:'I’m unsure what you want me to do. Could you give me a little more detail?',job:null}
        else if(result.action==='routine' && typeof result.value==='string' && this.goalRunner)
          proposal={routine:result.value}
        else if(result.action!=='routine') proposal=validate(result.action,result.value,device)
      } catch (e) {
        if(e instanceof Problem) throw e
        proposal={reply:'The selected model couldn’t finish this request. Try a shorter message or an explicit command.',job:null,failed:true}
      }
    }
    this.identity(self)
    this.device(target,self)
    if (navigation && !this.hasAI(self)) return {reply:'The model is unavailable. Include a full HTTPS address and the browser name.',job:null}
    if (!proposal) return {reply:'I couldn’t turn that into an action. Try “Set a 10 minute timer” or ask “What can you do?”',job:null}
    return proposal
  }
  // Only freshly parsed requests and approved routine steps enter here.
  // Placement choices that request review continue to call enqueue directly.
  async dispatch(self,device,message,proposal,{intent=message,step,automatic=true}={}) {
    const queued=this.enqueue(self,device,message,proposal,step)
    const {job}=queued
    if(step) await Promise.resolve() // A cancellation can withdraw the persisted step.
    if(job.status!=='pending' || !automatic || (!step && self===baseId && device.id===baseId)) return queued
    const target=checkTarget(this,self,device.id,proposal.action)
    if(!eligible(target,proposal,!step) || !matchesIntent(intent,proposal,target,this.devices(self))) return queued
    return this.runAuthorized(self,target,job)
  }
  reviewTarget(self,job) {
    const target=checkTarget(this,self,job.target,job.action)
    requireThat(target.online && eligible(target,job,true),403,'Review this action on the receiving machine.')
    return target
  }
  // Compute the hint for this sender's view only. A stale pin or lost grant
  // must hide the button without hiding the original proposal or its receipt.
  reviewJobs(self,jobs) {
    return jobs.map(job=>{
      if(job.from!==self || job.status!=='pending' || job.approvedUntil) return job
      const scope=this.sessions?.handoffs?.approvalHint(self,job)
      if(job.target===self) return scope?.canApproveChat?{...job,...scope}:job
      try {this.reviewTarget(self,job)}
      catch(error){
        if(error instanceof Problem) return job
        throw error
      }
      return {...job,canReview:true,...scope}
    })
  }
  // A manual review from the originating account can release only the
  // immutable proposal already held by the coordinator. No replacement
  // arguments, cross-account review, or shortcut execution.
  approveOwn(self,id,{outboundOnly=false,scope}={}) {
    this.maintain()
    const job=this.data.jobs.find(j=>j.id===id && j.from===self && (!outboundOnly || j.target!==self))
    requireThat(job,404,'Request not found.')
    requireThat(job.status==='pending' && !job.approvedUntil,409,'This request has already been handled.')
    const target=this.reviewTarget(self,job)
    if(scope===undefined) return this.runAuthorized(self,target,job)
    requireThat(scope==='chat',400,'Choose a valid approval.')
    const undo=this.sessions.handoffs.remember(self,job)
    return this.runAuthorized(self,target,job).catch(error=>{undo();throw error})
  }
  clearApproval(job){
    delete job.approvedUntil
    delete job.accountRun
    delete job.capacityRun
    this.pool?.clearApproval?.(job)
  }
  authorizeRemote(self,job){
    job.accountRun=true
    job.fromAccountId=this.identity(self).id
    job.approvedUntil=Date.now()+60000
  }
  async runAuthorized(self,target,job){
    if(target.id===baseId){
      await this.resolve(baseId,job.id,{status:'running'})
      return {job,reply:job.result}
    }
    this.authorizeRemote(self,job)
    this.save()
    return {job,reply:'Sent to '+target.name+'. Waiting for its receipt.'}
  }
  enqueue(self,device,message,proposal,step) {
    const target=device.id
    const from=this.device(self,self)
    checkTarget(this,self,target,proposal.action)
    const jobs=this.data.jobs
    requireThat(jobs.filter(j=>j.from===self && active(j)).length<30,429,'Finish a pending request first.')
    const job={id:randomUUID(),from:self,fromAccountName:from.accountName,fromDeviceName:from.name,target,text:message,...proposal,status:'pending',result:'',createdAt:timestamp()}
    if (step) step.jobId=job.id
    if(job.action==='ask_ai') this.sessions?.metrics?.trackPhone(job)
    jobs.unshift(job)
    this.data.jobs=jobs.filter((j,i)=>i<500 || active(j))
    this.save()
    return {reply:self===target?'Ready for your approval.':'Waiting for '+device.name+' to approve.',job}
  }
  async resolve(self,id,{status,result,approval,usage,scope}) {
    this.maintain()
    const job=this.data.jobs.find(j=>j.id===id && involved(j,self))
    requireThat(job,404,'Request not found.')
    const receipt=['failed','done'].includes(status)
    requireThat((status==='cancelled'?job.from:job.target)===self,403,'Only the assigned device can do that.')
    requireThat(['cancelled','declined','running','done','failed'].includes(status),400,'Invalid status.')
    requireThat((receipt?'running':'pending')===job.status,409,'This request was already handled.')
    if (status==='running'){
      // A refresh can expire a grant between reading it and claiming the job.
      // Never let that delayed automatic claim become a manual approval.
      if(approval!==undefined) requireThat(Number.isSafeInteger(approval) && approval===job.approvedUntil,
        409,'Approval changed. Review the action on this device.')
      const device=checkTarget(this,job.from,job.target,job.action)
      const authorized=()=>job.accountRun===true && device.accountId===job.fromAccountId &&
        this.identity(job.from).id===job.fromAccountId && eligible(device,job,true) &&
        (this.pool?.validApproval?.(job)??!job.capacityRun)
      if(job.action==='ask_ai') requireThat(job.approvedUntil && authorized(),403,'Review this AI request from your own account.')
      if(job.approvedUntil && (Date.now()>=job.approvedUntil || !authorized())) {
        this.clearApproval(job)
        this.save()
        throw new Problem(409,'Approval changed. Review the action on this device.')
      }
    }
    if(scope!==undefined){
      requireThat(scope==='chat' && status==='running' && self===baseId && job.from===self && approval===undefined,
        403,'Approve only your own current action.')
      this.sessions.handoffs.remember(self,job)
    }
    if (receipt) {
      requireThat(self!==baseId,403,'The coordinator supplies its own receipt.')
      const value=typeof result==='string'?result.trim():''
      if(job.action==='ask_ai'){
        if(status==='done' && !value) status='failed'
        job.result=value.length>4000?value.slice(0,3999).replace(/[\uD800-\uDBFF]$/,'')+'…':value
      }else job.result=value.slice(0,600)
    }
    job.status=status
    if (status==='running') job.startedAt=timestamp()
    if(receipt && phoneActions(this.clipOwner(self)?.platform)){
      job.finishedAt=timestamp()
      this.sessions?.phonePreviews?.finish(job)
    }
    // Commit the phone's receipt and usage together, before notifying any
    // agent waiting on the action. Metrics.record persists the same hub.
    if(receipt && job.action==='ask_ai' && this.sessions?.metrics) this.sessions.metrics.recordPhone(job,usage)
    else this.save()
    if (self===baseId && status==='running') await this.runLocal(job)
    // Tell only the claiming phone that this job has an eligible viewer.
    // This is a routing hint. Sharing must still be enabled on the phone.
    else if(status==='running' && this.sessions?.phonePreviews?.claim(job))
      return {job:{...job,previewAllowed:true}}
    return {job}
  }
  async runLocal(job) {
    const id=job.id
    try {
      if (job.action==='note') {
        const adapter=this.adapters?.notes
        if(adapter===undefined){
          this.data.notes.unshift({id,text:job.value,createdAt:timestamp()})
          markLocalNote(this,job.from||baseId,id)
        }else{
          if(!adapter) throw notesRefused()
          await adapter.save(this,{id,text:job.value,source:job.from||baseId})
        }
        job.result='Saved in Luma Notes.'
      } else if (job.action==='timer') {
        this.data.timers.unshift({id,endsAt:Date.now()+Number(job.value)*1000,seconds:Number(job.value)})
        job.result='Timer started.'
      } else {
        const response=await this.execute({action:job.action,value:job.value})
        if (!response.ok) throw new Error(response.result||'The Mac couldn’t complete that action.')
        job.result=response.result||'Completed on this Mac.'
      }
      job.status='done'
    } catch(e) {
      job.status='failed'
      job.result=e.message
    }
    this.save()
    return {job}
  }
  edit({kind,id,name,intelligence}) {
    if (kind==='profile') {
      if (name!==undefined) this.data.profile.name=name===''?'':plainName(name)
      if (typeof intelligence==='boolean') this.data.profile.intelligence=intelligence
    } else if (kind==='notes' || kind==='timers') {
      const adapter=this.adapters?.notes
      if(kind==='notes' && adapter!==undefined){
        if(!adapter) throw notesRefused()
        return adapter.remove(this,id).then(()=>{this.save();return {ok:true}})
      }
      this.data[kind]=this.data[kind].filter(item=>item.id!==id)
    } else if (kind==='history') {
      // A failure to clear the chats of the engine is told, and then nothing else is cleared.
      const cleared=this.sessions?.clearHistory(baseId)
      const rest=()=>{
        this.data.jobs=this.data.jobs.filter(j=>!involved(j,baseId) || active(j))
        this.save()
        return {ok:true}
      }
      return cleared?cleared.then(rest):rest()
    } else throw new Problem(400,'Unknown change.')
    this.save()
    return {ok:true}
  }
}
