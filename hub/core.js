import { workflowsFor } from './agent-goals.js'
import { baseId, platformFor, defaultName } from './coordinator.js'
import { markWritten, notesOffline, plans, plansOffline } from './local-work.js'
import { requestText } from '../web/workflows.js'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { unattended, eligible, matchesIntent } from './requests.js'
import { ClipStorage } from './files.js'
import { clipTextFits } from './clip-store.js'
import { privatePairing } from './pairing-code.js'
import { destinations, setDestination, checkTarget, routing } from './destinations.js'
import { desktop, windowsActions, phoneActions, phoneAI, windowsApps } from './planner.js'
import { sha } from './engine-identity.js'
import { accountsFor, holding, named, of as personOf, withdraw } from './people.js'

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
  const {other}=link,{cloud}=hub.data
  const goals=plans(hub,'goals'),schedules=plans(hub,'schedules')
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
export const clipWay=hub=>{
  const way=hub.adapters?.clipboard
  if(!way || way.offline) throw notesRefused()
  return way
}
export const secret = () => randomBytes(32).toString('base64url')
const digest = s => createHash('sha256').update(s).digest('hex')
const active = job => ['pending','running'].includes(job.status)
const involved = (job,id) => job.target===id || job.from===id
const retention=[7,30,90,0]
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

// A paired computer keeps its link at this answer, unlike at 401 or 403.
export const updateNeeded=()=>Object.assign(new Problem(409,'Update Luma on that computer'),{code:'update_needed'})

export class Hub {
  async withModel(call){
    this.sessions?.check()
    return await call()
  }
  constructor(dir,{hostPlatform=platformFor(),execute,name='',catalog={apps:[],browsers:[]}}={}) {
    this.hostPlatform=hostPlatform
    this.file = join(dir,'luma.json')
    this.catalog=catalog
    this.execute = execute
    this.seen = new Map()
    // The first start may have written the file with nothing but its own mark: what it does not hold gets its first value.
    this.data = existsSync(this.file) ? JSON.parse(readFileSync(this.file,'utf8')) : {}
    this.data.devices ??= []
    this.data.jobs ??= []
    this.data.timers ??= []
    this.data.profile ??= {}
    this.data.profile.name ??= name
    this.data.network ??= null
    this.data.accounts ??= [{id:'owner',role:'owner',name:this.data.profile.name||'Owner'}]
    this.data.shares ??= []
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
    this.files=new ClipStorage(dir)
    this.invite = null
    // Approval is a short-lived handoff, never a durable instruction to replay.
    let expired=!!this.data.pool && Object.hasOwn(this.data.pool,'autoRun')
    if(expired) delete this.data.pool.autoRun
    for(const job of this.data.jobs) if(job.status==='pending' && (job.accountRun || job.capacityRun || job.approvedUntil)){
      this.clearApproval(job)
      expired=true
    }
    if(expired) this.save()
    this.maintain()
  }
  // Always replace the file atomically. There is one writer per running hub.
  save() {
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
    let dirty = false
    if(this.data.cloud?.removals && !(this.data.cloud.expires>Date.now())){
      delete this.data.cloud.removals
      dirty=true
    }
    // While the rows cannot be reached a browser that ran out stays: its goals and schedules cannot be let go.
    for(const d of plansOffline(this)?[]:this.data.devices.slice()) if(d.platform==='web' && !(Date.parse(d.expiresAt)>Date.now())) {
      this.unpair(d.id,false,true)
      dirty=true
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
      if(!adapter || adapter.offline || plansOffline(this)) throw notesRefused()
      const clips=clipWay(this)
      if(this.invite?.accountId===accountId) this.invite=null
      withdraw(this,member)
      for(const device of this.data.devices.filter(d=>d.accountId===accountId))
        this.unpair(device.id,false)
      this.data.accounts=accounts.filter(a=>a.id!==accountId)
      this.data.shares=this.data.shares.filter(s=>s.accountId!==accountId)
      this.save()
      // The rows of the member go, and a failure is told.
      const ways=[adapter,this.adapters?.workflows,clips].filter(Boolean)
      return ways.reduce((before,way)=>before.then(()=>way.forget(this,accountId)),Promise.resolve()).then(()=>({ok:true}))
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
  // A code of the owner's account gives full control: none is made or used while somebody else watches.
  refuseWatched(accountId){
    requireThat(accountId!=='owner' || !this.assistance?.othersWatching?.(),409,
      'Somebody else is watching this screen. Stop sharing first, then pair with your own code.')
  }
  // A code of the owner's account that is made while their device drives this screen counts as that device's.
  driving(accountId){
    return accountId==='owner'?this.assistance?.driving?.()??[]:[]
  }
  createInvite(accountId='owner',host=null,code=secret()) {
    this.account(accountId)
    this.refuseWatched(accountId)
    const issuers=this.driving(accountId)
    this.invite = {code,expires:Date.now()+300000,accountId,host,...(issuers.length?{issuers}:{})}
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
  pair({name,platform,capabilities,code,catalog,clipSync,mobileAI,phoneScreen,browserId},browser=false,invitation=undefined) {
    const i=invitation??this.invite
    if(i?.code===code) this.refuseWatched(i.accountId)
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
    // How the portal names this browser, so that it is not shown as found again.
    if(browser && typeof browserId==='string' && /^[a-f0-9]{32}$/.test(browserId)) extra.browserId=browserId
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
    const device={id, accountId:i.accountId, host:i.host,...(i.cloudPin?{cloudPin:i.cloudPin}:{}), name:plainName(name), platform, capabilities:allowed, hash:digest(token),pairedAt:new Date().toISOString(),...extra}
    // Who issued the code, and who issued theirs: a stop reaches all that a pairing paired.
    const issuers=[...new Set([...(i.issuer?[i.issuer]:[]),...(i.issuers??[])])]
    const known=id=>this.data.devices.find(d=>d.id===id)
    if(issuers.length) device.issuedBy=[...new Set(issuers.flatMap(id=>[...(known(id)?.issuedBy??[]),id]))].slice(-20)
    // The owner's own pairing has full control at once. A code of a stopped or unpaired device gives a stopped one.
    // Only who issued this code counts: a pairing that was given control back pairs as any other.
    if(i.accountId==='owner' && this.assistance?.trustEligible){
      const stopped=issuers.some(id=>id.startsWith('linked:')?id==='linked:'+this.data.screenLinkStopped:
        !known(id) || known(id).screenStopped || this.data.cloud?.unverifiedChatLinks?.includes(id))
      if(stopped) device.screenStopped=true
    }
    this.data.devices.push(device)
    if(i===this.invite) this.invite=null
    this.seen.set(id,Date.now())
    this.save()
    return {token,deviceId:id,account:named(this.account(i.accountId)),...(extra.clipSync!==undefined?{clipSync:extra.clipSync}:{})}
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
    if(d.accountId!=='owner' && !personOf(this,d.accountId).on) throw Object.assign(new Problem(403,'access_off'),{code:'access_off'})
    this.seen.set(d.id,Date.now())
    return d.id
  }
  // ranOut: the hub lets an expired browser go by itself. That is no choice of the owner about what it paired.
  unpair(id,persist=true,ranOut=false) {
    requireThat(id!==baseId,400,'The coordinator cannot unpair itself.')
    this.identity(id)
    const way=this.adapters?.workflows
    if(plansOffline(this)) throw notesRefused()
    if(this.invite?.issuer===id) this.invite=null
    // Persist removal with the same atomic write that drops the device. The
    // relay accepts at most 64 routes per key. Only the opaque route handle
    // survives, never a device token, account, name or request history.
    const device=this.clipOwner(id)
    const pin=device.cloudPin
    const cloud=this.data.cloud
    if(pin && cloud?.expires>Date.now())
      cloud.removals=[...new Set([...(cloud.removals||[]),pin])].slice(-64)
    this.data.shares=this.data.shares.filter(s=>s.deviceId!==id)
    this.data.devices=this.data.devices.filter(d=>d.id!==id)
    // What is unpaired is shown as found again.
    const near=device.browserId||device.portalId
    if(near && this.data.foundLater) this.data.foundLater=this.data.foundLater.filter(one=>one!==near)
    this.data.destinations=this.data.destinations.filter(d=>d.sender!==id)
    this.files.cancelUploads(id)
    const told=[this.sessions?.remove(id)]
    this.pairedMachines?.remove?.(id)
    this.seen.delete(id)
    this.assistance?.unpaired(id)
    // Those that it paired stay paired, without full control.
    if(!ranOut) this.assistance?.stopPaired?.(id)
    // Its goals and schedules are kept as tombstones, and nothing starts them.
    if(way) told.push(way.forget(this,id))
    // What this browser kept of the owner's notes goes with it.
    if(device.accountId!=='owner') told.push(this.adapters?.notes?.drop?.(this,[id+':owner']))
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
    const {jobs,timers,profile}=this.data
    for(const job of jobs) if(job.status==='pending' && job.approvedUntil && Date.now()>=job.approvedUntil){
      this.clearApproval(job)
    }
    const visible=jobs.filter(j=>involved(j,self)).filter((j,i)=>i<100 || active(j))
    const account=this.identity(self)
    // Native clients use this list directly for their destination picker.
    // Session management remains in managedDevices on the host.
    const devices=this.devices(self).filter(d=>d.id===self || d.platform!=='web')
    const clipSync=!!this.clipOwner(self).clipSync
    const shared=this.adapters?.clipboard?.state(this,self)??{clips:[],revision:0,days:90}
    const work=linkedWork(this,self)
    const workflows=workflowsFor(this,self)
    const localWorkflowCount=self!==baseId && workflows?Math.max(0,plans(this,'workflows').length-workflows.length):0
    const phoneScreen=this.sessions?.phonePreviews?.status(self)
    return {self,account:account.id==='owner'?account:holding(this,account),accounts:accountsFor(this,account.id),devices,...(phoneScreen?{phoneScreen}:{}),destinations:destinations(this,self),
      ...(this.sessions?{chatSessions:this.sessions.list(self),browserSessions:this.sessions.browsers(self)}:{}),
      ...(work?{linkedWork:work}:{}),
      agent:this.agentState(self),
      unattended:[...unattended],canAutoRun:true,canSkipNext:true,
      shares:this.data.shares.filter(s=>devices.some(d=>d.id===s.deviceId && !d.shared)),
      clipSync,clipRetentionDays:shared.days,clipRevision:shared.revision,
      clips:shared.clips,...(shared.cursor?{clipCursor:shared.cursor}:{}),
      workflows,...(localWorkflowCount?{localWorkflowCount}:{}),
      schedules:plans(this,'schedules',self).filter(s=>s.owner===self),
      goals:plans(this,'goals',self).filter(goal=>(goal.owner||baseId)===self),
      canThink:this.intelligence(self).enabled,
      jobs:self===baseId?this.reviewJobs(self,visible):visible,
      ...this.unpairStops(self),
      ...(this.clipPaster(self)?{clipPaste:this.data.profile.clipSync===true}:{}),
      ...(self===baseId && this.heldClip?{clipHeld:true}:{}),
      ...(self!==baseId && this.clipOwner(self).platform==='web'?{browserSession:{expiresAt:this.clipOwner(self).expiresAt}}:{}),
      ...(self===baseId?{
        // The last publication is retrieved only by the note's own editor.
        notes:(this.adapters?.notes?.notebook(this,null)??[]).map(({published,withheld,...note})=>note),
        ...(notesOffline(this)?{notesOffline:true}:{}),
        timers,profile,appCatalog:this.catalog,windowsApps,macCatalogs:Object.fromEntries(this.data.devices.filter(d=>d.catalog && d.accountId===account.id).map(d=>[d.id,d.catalog])),
        managedDevices:this.data.devices.map(({id,accountId,name,platform,host,expiresAt,cloudPin})=>({id,accountId,name,platform,host,expiresAt,...(cloudPin?{cloud:true}:{})}))}: {})}
  }
  // For the questions that ask to unpair: whose full control each unpairing would stop.
  unpairStops(self){
    const names=id=>this.assistance?.pairedNames?.(id)??[]
    if(self!==baseId){
      const own=names(self)
      return own.length?{unpairStops:own}:{}
    }
    const linked=this.assistance?.link?.link.info?.id
    const rows=[...this.data.devices.map(d=>d.id),...(linked?['linked:'+linked]:[])].map(id=>[id,names(id)]).filter(row=>row[1].length)
    return rows.length?{pairedBy:Object.fromEntries(rows)}:{}
  }
  clipOwner(self) {
    return self===baseId?this.data.profile:this.data.devices.find(d=>d.id===self)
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
    const page=clipWay(this).page(this,self,{before})
    requireThat(page,409,'Clipboard history changed. Return to the latest clips.')
    return page
  }
  // The owner's own paired browser may share the text of its own clipboard, as this computer, while sharing is on
  // here. A browser is no sender of its own: the rule of who sends stays as it is, and a member's never pastes.
  clipPaster(self){
    const d=self===baseId?undefined:this.clipOwner(self)
    return d?.platform==='web' && d.accountId==='owner' && !d.screenStopped && Date.parse(d.expiresAt)>Date.now() &&
      (!d.cloudPin || !!this.ownWeb?.(self))
  }
  clipShare(way,text){
    requireThat(typeof text==='string' && text.trim(),400,'Enter some text to share.')
    requireThat(clipTextFits(text),413,'This text is over 500 KB, the most one clip carries. Share it as a file.')
    requireThat(!privatePairing(text),400,'Keep pairing invitations out of clipboard history.')
    return way.send(this,baseId,text)
  }
  clipboard(self,data) {
    const way=clipWay(this)
    this.maintain()
    let done
    if(Object.hasOwn(data,'paste')){
      requireThat(Object.keys(data).length===1 && this.clipPaster(self),403,'Only your own paired browser can paste here.')
      requireThat(this.data.profile.clipSync===true,403,'Turn on clipboard sharing on that computer first.')
      return this.clipShare(way,data.paste).then(()=>({ok:true}))
    }
    // The one copy that was kept on this computer because it looks private: its owner shares it with a press.
    if(Object.hasOwn(data,'shareHeld')){
      const text=this.heldClip
      requireThat(Object.keys(data).length===1 && self===baseId && text,409,'That copy is no longer held.')
      this.heldClip=undefined
      const {here,there}=this.heldRoute??{here:true}
      const local=here && this.data.profile.clipSync===true?this.clipShare(way,text):undefined
      return Promise.all([local,there?this.sendLinked?.(text,there):false]).then(([,sent])=>{
        // What could go nowhere stays held, in sight.
        if(!local && !sent){
          this.heldClip??=text
          throw new Problem(409,'That copy could not be shared now.')
        }
        return {ok:true}
      })
    }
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
        done=way.retention(this,self,data.retentionDays)
      }
      if(data.enabled===false) this.files.cancelUploads(self)
      if(typeof data.enabled==='boolean') owner.clipSync=data.enabled
      if(self===baseId){
        if(!owner.clipSync){
          owner.autoClip=owner.autoMedia=false
          this.heldClip=undefined
        }
        else{
          if(data.auto!==undefined) owner.autoClip=data.auto
          if(data.autoMedia!==undefined) owner.autoMedia=data.autoMedia
        }
      }
    } else {
      requireThat(owner.clipSync,403,'Enable clipboard sync on this device first.')
      if (data.delete) done=way.remove(this,self,data.delete)
      else if (self===baseId && data.clear===true) done=way.clear(this,self)
      else if (self===baseId && typeof data.autoMedia==='boolean') owner.autoMedia=data.autoMedia
      else if (self===baseId && typeof data.auto==='boolean') owner.autoClip=data.auto
      else {
        requireThat(typeof data.text==='string' && data.text.trim(),400,'Enter some text to share.')
        requireThat(clipTextFits(data.text),413,'This text is over 500 KB, the most one clip carries. Share it as a file.')
        requireThat(!privatePairing(data.text),400,'Keep pairing invitations out of clipboard history.')
        done=way.send(this,self,data.text)
      }
    }
    this.save()
    return done?done.then(()=>({ok:true})):{ok:true}
  }
  // Whether Luma intelligence is on and which route luma.ask gets for the one who asks, as the pages and apps read it.
  intelligence(self){
    const link=this.providerLink
    const route=link?.state().on===true?link.routed('luma.ask',this.identity(self).id==='owner'?null:this.identity(self).id):null
    if(!route) return {enabled:false,provider:'commands',name:'No model selected',local:true}
    return {enabled:true,provider:route.provider,...(route.model?{model:route.model}:{}),name:route.name,local:!route.external}
  }
  hasAI(self){
    return this.intelligence(self).enabled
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
    const job={id:randomUUID(),from:self,fromAccountName:from.accountName,fromDeviceName:from.name,target,text:message,...proposal,status:'pending',result:'',createdAt:timestamp()}
    if (step) step.jobId=job.id
    jobs.unshift(job)
    this.data.jobs=jobs.filter((j,i)=>i<500 || active(j))
    this.save()
    return {reply:self===target?'Ready for your approval.':'Waiting for '+device.name+' to approve.',job}
  }
  async resolve(self,id,{status,result,approval,scope}) {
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
    this.save()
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
        if(!adapter) throw notesRefused()
        await adapter.save(this,{id,text:job.value,source:job.from||baseId})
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
  edit({kind,id,name}) {
    if (kind==='profile') {
      if (name!==undefined) this.data.profile.name=name===''?'':plainName(name)
    } else if (kind==='notes' || kind==='timers') {
      const adapter=this.adapters?.notes
      if(kind==='notes'){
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
