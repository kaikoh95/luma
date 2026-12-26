// Luma task sync accepts an explicit list of application messages. It has no
// general file access or account administration. Screen sessions require local consent.
import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto'
import https from 'node:https'
import {baseId} from './coordinator.js'
import {windowsApps} from './planner.js'
import {workspaceTerminal} from './workspace-terminal.js'
import {sessionInventory} from './session-inventory.js'
import {handleOrganizer,noteUpload} from './organizer.js'
import {noteDocumentWrite,notePreviewRequest} from '../web/note-lines.js'
import {outline} from './outline.js'
import {handleClips,phoneClips,phoneClipboard} from './remote-clips.js'
import {workspaceStore,fingerprint} from './workspace-store.js'
import {workspaceSnapshot} from './state-sync.js'
import {boxChars,requestBytes,tooMuch} from './reference-payload.js'
import {Problem,requireThat} from './core.js'
import {of as personOf,unjoined} from './people.js'
import {limits} from './engine-contract.js'
import {appInvitation} from './pairing-code.js'
import {localInventory,localWorkStatus} from './local-work.js'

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
// Some dual-stack connections take longer than Node's default 250 ms to
// establish TCP. Give each address a chance before switching families.
// Keep this local to the relay, and never retry a POST after sending it.
const relayAgent=new https.Agent({keepAlive:true,maxFreeSockets:8,timeout:60000,
  autoSelectFamily:true,autoSelectFamilyAttemptTimeout:2400})
function post(payload,signal){
  return new Promise((resolve,reject)=>{
    const body=Buffer.from(JSON.stringify(payload))
    const req=https.request(site+'/api/tasks',{method:'POST',agent:relayAgent,signal,
      headers:{'content-type':'application/json','content-length':body.length}},resolve)
    req.on('error',reject)
    req.end(body)
  })
}
export async function service(payload,{signal,timeout=50000}={}){
  let relayStatus,portalCode
  try{
    const deadline=AbortSignal.timeout(timeout)
    const response=await post(payload,signal?AbortSignal.any([signal,deadline]):deadline)
    if(response.statusCode!==200){
      relayStatus=response.statusCode
      // A pairing is refused with a short word that says what to do.
      if(relayStatus===409 && payload.op.endsWith('Pair')){
        const parts=[]
        for await(const part of response){parts.push(part);if(parts.length>4) break}
        try{portalCode=JSON.parse(Buffer.concat(parts).toString()).code}catch{}
      }
      response.destroy()
      throw new Error()
    }
    const chunks=[]
    let total=0
    for await(const chunk of response){
      total+=chunk.length
      if(total>1048576) throw new Error()
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString())
  }catch{
    const error=new Problem(503,'Luma sync is unavailable. Check connectivity and the coordinator before retrying.')
    if(relayStatus) error.relayStatus=relayStatus
    if(typeof portalCode==='string') error.portalCode=portalCode
    throw error
  }
}
export const errorCode=e=>typeof e?.code==='string' && /^[a-z][a-z0-9_]{0,39}$/.test(e.code)?{code:e.code}:{}
export const coded=(status,code)=>Object.assign(new Problem(status,code),{code})
// The door of the engine refuses with a plain error that has a status.
export const doorProblem=e=>!(e instanceof Problem) && Number.isInteger(e?.status)?coded(e.status,e.code):e
const typed=['state','portalId','pair','clipboard','screens','view','ask','sessions','agent','resources','shares','placement','unpair','destinations','goals','schedules','resolve','assist','connector','people']
export async function cloudExchange(peer,path,body,send=service){
  const job=/^jobs\/([0-9a-f-]{36})\/resolve$/.exec(path)
  const op=job?'resolve':path
  requireThat(typed.includes(op),403,'This feature requires a direct private connection.')
  const data=body?JSON.parse(body.toString()):{}
  const pin=peer.pin,key=hash(peer.token||data.code),request=randomUUID()
  const box=seal({op,data,id:job?.[1],request,at:Date.now(),token:peer.token},key,pin,'request')
  const screen=op==='assist' && data.op==='host' && !!data.reply?.result?.image && box.length>32768
  const clipFile=op==='clipboard' && data.op==='write' || op==='agent' && data.op==='machinePoll' && !!data.done && box.length>32768
  // What is over the small size of a send goes one at a time, as a long message.
  const long=box.length>32768
  requireThat(box.length<=boxChars,413,tooMuch)
  try{
    const res=await send({op:op==='connector'?'connectorSend':clipFile?'clipFile':screen?'screen':long?'chatMessage':'send',pin,box})
    const message=unseal(res.box,key,pin,'response')
    requireThat(message.request===request && Number.isInteger(message.status) && message.data && typeof message.data==='object',502,'Unexpected response.')
    if(message.status!==200) throw Object.assign(new Problem(message.status,String(message.data.error||'Request rejected.').slice(0,360)),errorCode(message.data))
    return message.data
  }catch(e){
    if(e instanceof Problem) throw e
    throw new Problem(502,'Cannot verify this response. Check the coordinator before retrying.')
  }
}

const desktops=['macos','windows','linux']
// The one no, as createPaired gives it: before input is read, and with no other field.
const carriedNo=message=>({v:1,re:typeof message?.id==='string' && uuid.test(message.id)?message.id:null,code:'not_connected'})
export function carriedLines({hub,outward,account,now=()=>Date.now()}){
  const buckets=new Map()
  const deviceOf=self=>hub.data.devices.find(d=>d.id===self)
  // The sender is made from the authenticated pairing and never from the message.
  const call=({device,route,message,bytes,signal})=>{
    if(!device) return carriedNo(message)
    const native=desktops.includes(device.platform),owner=device.accountId==='owner'
    const sender={id:device.id,native,deviceClass:native?'desktop':device.platform==='web'?'web':'phone',standing:owner?'owner':'member',
      accountId:owner?account:device.accountId}
    if(!native || !owner) return carriedNo(message)
    return outward.paired({sender,route,message,bytes,signal})
  }
  return {
    call,
    // POST /v1/connector, on the paired listener alone. self is the device that signed in.
    async direct({self,local,browser,req,signal}){
      if(local || browser) throw new Problem(404,'Unknown endpoint.')
      const at=now(),last=buckets.get(self)
      if(buckets.size>1000) buckets.clear()
      const counter=last && at<last.end?last:{n:0,end:at+60000}
      buckets.set(self,counter)
      requireThat(++counter.n<=limits.callsPerMinute.paired,429,'Please wait a minute.')
      requireThat(/^application\/json\b/i.test(req.headers['content-type']||''),415,'Please send JSON.')
      const parts=[]
      let size=0
      for await(const part of req){
        const bytes=Buffer.from(part)
        size+=bytes.length
        requireThat(size<=requestBytes,413,tooMuch)
        parts.push(bytes)
      }
      let message
      try{message=JSON.parse(Buffer.concat(parts,size).toString('utf8'))}catch{throw new Problem(400,'Invalid JSON.')}
      return call({device:deviceOf(self),route:'direct',message,bytes:size,signal})
    },
    // WORKCALL of a native pairing. The far side reads 400, 404 and a 409 with the code update_needed as update_needed, and every other status as offline.
    async work(self,data,signal){
      requireThat(desktops.includes(deviceOf(self)?.platform),403,'Device not allowed.')
      try{return await outward.work(self,data,signal)}
      catch(error){
        const code=typeof error?.code==='string'?error.code:'coordinator_offline'
        throw coded(code==='update_needed'?404:code==='invalid_input'?400:code==='not_found'?403:503,code)
      }
    },
    wake:()=>outward.wake()
  }
}
// With open true no key is put in and none is needed.
export const openSend=(cloud,send)=>async(body,options={})=>{
  if(options.open!==true) return send(body,options)
  try{return await cloud.send(body,{signal:options.signal,timeout:8000})}
  catch(error){throw Object.assign(Error('send_failed'),{status:error.relayStatus??0})}
}
const untilRemoved=Date.UTC(9999,11,31)
const batchSize=8,capacity=24
const retryDelay=attempt=>Math.min(15000,300*2**Math.min(attempt,6))
const shortRead=({op,data})=>(op==='workspaceTerminal' && data.op!=='sessionManage') || ['resources','state','catalog','inventory'].includes(op) ||
  (op==='agent' && (data.op==='machineWatch' || data.op==='engineWork')) ||
  (op==='clips' && (data.op==='list'||data.op==='read')) || (op==='clipboard' && data.op==='read') ||
  (op==='localUniverse' && ['read','status','key'].includes(data.op)) ||
  (op==='organizer' && (['list','draft','published','previewHistory','previewRead'].includes(data.op)||(data.op==='attachment' && data.action==='read'))) ||
  (op==='sessions' && (data.op==='status'||data.op==='history'||data.op==='watch'||data.op==='browserPreview'||data.op==='phonePreview'||data.op==='phoneFrame'||data.op==='phoneScreen')) ||
  (op==='assist' && ['frame','heartbeat','host'].includes(data.op))
// Serialize changes from a pairing. Independent chats have their own worker
// and turn IDs. Never queue Pause, Stop or a receipt behind a waiting turn.
function lane({op,data,id},self){
  // Checks and file imports guard their own slots. Never hold an owner’s
  // permission change behind either operation while it is still pending.
  if(op==='agent' && (data.op==='check' || data.op==='import')) return
  if(shortRead({op,data}) || op==='unpair' || (op==='sessions' && (data.op==='stop'||data.op==='pause'||data.op==='respond'||data.op==='takeover'||data.op==='browserSurface')) ||
    (op==='assist' && ['stop','untrust','takeover','stopGoal','direct','directEnd'].includes(data.op)) || (op==='ask' && data.steer===true)) return
  if(['resolve','approve'].includes(op) && uuid.test(id)) return self+':job:'+id
  if(op==='shares') return self+':grants'
  if(op==='sessions' && data.op==='archive') return self+':archive'
  if(['ask','sessions'].includes(op) && uuid.test(data.chatId)) return self+':chat:'+data.chatId
  return self
}

export class CloudTasks {
  constructor(hub,services,send=service){
    this.hub=hub
    this.workspace=workspaceStore(hub)
    this.services=services
    // A share by somebody else cancels a sign-in code that is shown.
    if(services?.assistance) services.assistance.cloud=this
    this.send=send
    this.routes=new Map()
    this.stopped=false
    this.last=0
    this.delay=0
    this.controller=new AbortController()
    this.work=new Set()
    this.lanes=new Map()
    this.leaving=new Set()
    this.readIds=new Map()
    this.polls=[]
    this.failures=0
    this.empty=0
    // One way to pair, hub/pairing.js, set by hub/server.js.
    this.own=null
    // Set by hub/server.js. While null, the word connector is refused as an unknown operation.
    this.carried=null
  }
  get busy(){return !!this.receiving}
  current(key){return !this.stopped && this.active && this.hub.data.cloud?.key===key}
  route(pin){
    if(!this.routes.has(pin)) this.routes.set(pin,{controller:new AbortController()})
    return this.routes.get(pin)
  }
  // Drops a sign-in that waits for its code, and the pairing that code would make.
  cancelPairing(){
    this.own?.reset()
    this.signIn=null
    this.signInError=null
    this.pairing=this.pairingError=null
  }
  cancel(){
    this.cancelPairing()
    clearTimeout(this.timer)
    this.timer=null
    this.controller.abort()
    this.controller=new AbortController()
    this.receiving=null
    this.routes.clear()
    this.readIds.clear()
    this.leaving.clear()
    this.last=this.delay=this.failures=this.empty=0
    this.keepAfter=0
  }
  close(){
    this.hub.files?.cancelUploads?.()
    this.stopped=true
    this.cancel()
  }
  get samePortal(){
    // Profiles before 0.6.29 were only issued by the original service.
    return (this.hub.data.cloud?.origin??'https://luma.kaikoh.io')===site
  }
  get active(){return this.samePortal && this.hub.data.cloud?.expires>Date.now()}
  get signedIn(){return this.active && !!this.hub.data.cloud.machineId && !this.hub.data.cloud.signedOut}
  async publicNote(self,op,note,text){
    requireThat(this.signedIn && (self===baseId || this.engineOwner(self)),403,'Sign in on the coordinator to share a note.')
    const {key}=this.hub.data.cloud
    let result
    try{
      result=await this.send({op,key,note,...(text===undefined?{}:{text})},{signal:this.controller.signal,timeout:12000})
    }catch(error){
      if([400,404,405,501].includes(error.relayStatus))
        throw Object.assign(new Problem(503,'This portal version does not support public note links yet.'),{definitelyUnpublished:true})
      if(error.relayStatus===401 || error.relayStatus===403)
        throw Object.assign(new Problem(403,'Sign in to Luma on the coordinator to manage public links.'),{definitelyUnpublished:true})
      if(error.relayStatus===429)
        throw Object.assign(new Problem(429,'Too many public link requests. Try again in a moment.'),{definitelyUnpublished:true})
      throw new Problem(503,'The portal could not be reached to manage this public link. Try again.')
    }
    requireThat(result?.slug===null || typeof result?.slug==='string' && /^[\w-]{24}$/.test(result.slug),503,'Could not verify the public link.')
    return result
  }
  get status(){
    const {machineId,email,name,methods,profileUpdated}=this.hub.data.cloud||{}
    const pool=this.active && this.ownerPool()
    const localWork=this.signedIn && localWorkStatus(this.hub,pool)
    return {enabled:this.active,connected:this.active && this.last>Date.now()-65000,
      signedIn:this.signedIn,signInPending:!!this.signIn,
      ...(this.signInError?{signInError:this.signInError}:{}),
      ...(this.pairingError?{pairingError:this.pairingError}:{}),
      paired:!!pool,
      ...(this.own?{pairing:this.own.status}:{}),
      ...(localWork?{localWork}:{}),
      ...(this.signedIn?{machineId,email,...(name?{name}:{}),...(methods?{methods}:{}),...(profileUpdated?{profileUpdated}:{})}:{}),
      expires:this.hub.data.cloud?.expires,available:this.hub.data.devices.filter(d=>d.cloudPin).length}
  }
  ownerPool(){
    for(const d of this.hub.data.devices) if(d.accountId==='owner' && this.workspace.bound(d)) return this.workspace.pool(d)
  }
  // Migrate once, when the rows can be read. A linked owner already has access on upgrade. Without
  // a verified workspace, earlier work needs a decision before pairing.
  holdEarlier(){
    const {hub}=this
    const {cloud}=hub.data
    if(cloud?.machineId && !cloud.localWork){
      const linked=this.signedIn && hub.data.devices.some(d=>d.accountId==='owner' && this.workspace.bound(d) &&
        !cloud.removals?.includes(d.cloudPin) && !cloud.unverifiedChatLinks?.includes(d.id))
      cloud.localWork=linked?{chatIds:[],noteIds:[],workflowIds:[],goalIds:[],scheduleIds:[],reviewed:true}:localInventory(hub)
      try{hub.save()}catch(error){delete cloud.localWork;throw error}
    }
  }
  async startSignIn(){
    requireThat(!this.stopped && (!this.hub.data.cloud || this.active),409,'Check the current sync registration first.')
    const old=this.hub.data.cloud,expires=Date.now()+300000
    // A first or repeated sign-in shows one code, which pairs the browser too. A refresh of the methods does not.
    const invitation=this.signedIn?undefined:{...appInvitation(),expires}
    if(invitation){
      this.hub.refuseWatched('owner')
      invitation.issuers=this.hub.driving('owner')
    }
    const signIn={old,pool:this.ownerPool(),invitation,verifier:invitation?.verifier??randomBytes(32).toString('base64url'),expires}
    const challenge=hash(signIn.verifier),label=this.hub.hostPlatform
    requireThat(['macos','windows','linux'].includes(label),400,'Use the desktop app.')
    // A list that cannot be made is refused before the relay hears of this device.
    localInventory(this.hub,this.hub.data.cloud?.localWork)
    this.signIn=signIn
    this.signInError=null
    this.pairing=this.pairingError=null
    try{
      const result=await this.send(old?{op:'verifyDevice',key:old.key,id:signIn.pool||'0'.repeat(32),challenge,label}:
        {op:'startDevice',challenge,label},{signal:this.controller.signal,timeout:10000})
      requireThat(this.signIn===signIn && result?.ok===true,409,'Sign-in has changed.')
      void this.finishSignIn(signIn)
      return {challenge,expires,...(invitation?{shortCode:invitation.shortCode}:{})}
    }catch(err){if(this.signIn===signIn) this.signIn=null;throw err}
  }
  async finishSignIn(entry){
    if(entry!==this.signIn) return
    if(entry.expires<=Date.now()){
      this.signIn=null
      this.signInError='Sign-in expired. Start again on this computer.'
      return
    }
    const hub=this.hub,old=entry.old
    const retry=()=>setTimeout(()=>this.finishSignIn(entry),2200).unref()
    try{
      const update=await this.send({op:'finishDevice',verifier:entry.verifier},{signal:this.controller.signal,timeout:8000})
      if(entry!==this.signIn) return
      if(update?.pending===true) return retry()
      this.adopt(old,update,entry.pool)
      this.signIn=null
      this.last=Date.now()
      if(entry.invitation) await this.pairWith(entry.invitation)
    }catch(error){
      if(entry!==this.signIn) return
      if(error.relayStatus>=500 || error.status===503 && !error.relayStatus) return retry()
      this.signIn=null
      this.signInError='Sign-in was not completed. Check the account and try again.'
    }
  }
  // What the portal said at a sign-in or a pairing: whose this computer is now.
  adopt(old,update,pool){
    const hub=this.hub
      requireThat(hub.data.cloud===old && this.ownerPool()===pool && /^[0-9a-f]{32}$/.test(update?.id) &&
        (old?this.active && !update.key:credential.test(update.key) && update.expires===untilRemoved),409,'Sign-in changed.')
      const email=typeof update.email==='string' && update.email.length<=320 && !/[\p{C}]/u.test(update.email)?update.email:undefined
      const name=typeof update.name==='string' && update.name.length<=100 && !/[\p{C}]/u.test(update.name)?update.name.trim():undefined
      const {passkey,password,google}=update.methods||{}
      const methods=[passkey,password,google].every(value=>typeof value==='boolean')?{passkey,password,google}:undefined
      // First sign-in verifies only the workspace supplied to verifyDevice.
      // Earlier pending or additional links must prove their own binding
      // before they can share the coordinator's interactive conversations.
      const unverified=hub.data.devices.filter(d=>d.platform==='web' && d.accountId==='owner' && d.cloudPin &&
        (!old?.machineId || old.unverifiedChatLinks?.includes(d.id)) &&
        (!pool || this.workspace.pool(d)!==pool)).map(d=>d.id)
      const previous=old?.machineId && old.machineId!==update.id?undefined:old?.localWork
      hub.data.cloud={...(old||{key:update.key,origin:site,expires:untilRemoved}),machineId:update.id,email,
        name,methods,universeAccount:credential.test(update.universeAccount||'')?update.universeAccount:undefined,profileUpdated:Date.now(),
        localWork:this.signedIn && previous?previous:localInventory(hub,previous),
        ...(typeof update.proof==='string' && update.proof.length<=2048?{proof:update.proof}:{})}
      if(unverified.length) hub.data.cloud.unverifiedChatLinks=unverified
      else delete hub.data.cloud.unverifiedChatLinks
      delete hub.data.cloud.signedOut
      try{hub.save()}catch(error){hub.data.cloud=old;throw error}
      // An unsigned owner's pending web invitation did not require
      // this identity. Retire it on enrollment, leaving guest invites alone.
      const pending=hub.invite
      if(!old?.machineId && pending?.accountId==='owner' && pending.browser && pending.cloudPin) {
        this.route(pending.cloudPin).controller.abort()
        hub.invite=null
      }
    this.last=Date.now()
  }
  // The sign-in stands even where its invitation fails. The page then offers a new code.
  async pairWith(invitation,join){
    this.pairing=invitation
    this.pairingError=null
    // For a computer it is an invitation of a computer, which only the one that joins can take.
    try{await this.invite('owner',!join?.challenge,undefined,invitation,join?.challenge)}
    catch{
      if(this.pairing===invitation) this.pairingError='Signed in, but pairing could not start. Try again.'
    }
  }
  async setup(data){
    const {disable,op,machineId}=data
    if(op==='localWork'){
      const {revision,action}=data,hub=this.hub,cloud=hub.data.cloud
      requireThat(Object.keys(data).length===4 && (action==='share' || action==='keep') &&
        typeof revision==='string' && typeof machineId==='string',400,'Choose whether to share this local work.')
      requireThat(!this.stopped && !this.signIn && this.signedIn && machineId===cloud.machineId &&
        revision===localWorkStatus(hub,this.ownerPool())?.revision,409,'Local work or sign-in changed. Check the current selection.')
      const old=cloud.localWork
      cloud.localWork={...(action==='share'?{chatIds:[],noteIds:[],workflowIds:[],goalIds:[],scheduleIds:[]}:localInventory(hub,old)),reviewed:true}
      try{hub.save()}catch(error){cloud.localWork=old;throw error}
      return {ok:true}
    }
    if(op==='signIn') return this.startSignIn()
    if(op==='signOut'){
      // A machine registration binds future sign-ins to the same account.
      // End the local profile without disconnecting existing paired clients.
      const hub=this.hub,old=hub.data.cloud
      requireThat(this.signedIn && machineId===old.machineId && !disable,409,'Account changed. Check the current sign-in.')
      hub.data.cloud={...old,signedOut:true}
      delete hub.data.cloud.email
      delete hub.data.cloud.name
      delete hub.data.cloud.methods
      delete hub.data.cloud.profileUpdated
      try{hub.save()}catch(error){hub.data.cloud=old;throw error}
      this.own?.report(true)
      this.own?.reset()
      this.signIn=this.signInError=null
      if(hub.invite?.accountId==='owner' && hub.invite.browser && hub.invite.cloudPin){
        this.route(hub.invite.cloudPin).controller.abort()
        hub.invite=null
      }
      return {ok:true}
    }
    this.signIn=null
    this.signInError=null
    const hub=this.hub
    if(disable===true){
      const key=this.samePortal && hub.data.cloud?.key
      this.cancel()
      delete hub.data.cloud
      if(hub.invite?.cloudPin) hub.invite=null
      for(const d of [...hub.data.devices]) if(d.cloudPin) hub.unpair(d.id,false)
      hub.data.accounts=hub.data.accounts.filter(a=>!unjoined(a))
      for(const a of hub.data.accounts) delete a.invite
      hub.data.shares=hub.data.shares.filter(s=>hub.data.accounts.some(a=>a.id===s.accountId))
      hub.save()
      if(key) await this.send({op:'disable',key},{timeout:5000,signal:this.controller.signal}).catch(()=>{})
      return {ok:true}
    }
    requireThat(false,400,'Invalid request.')
  }
  pairingOwner(self){
    const d=this.hub.clipOwner(self)
    return !!(this.active && d?.accountId==='owner' && d.platform==='web' && this.workspace.bound(d) &&
      this.hub.identity(self).role==='owner')
  }
  // A web link whose workspace was verified as the owner's. One whose workspace was never proved is not one.
  ownLink(d){
    return d?.platform==='web' && !!this.workspace.bound(d) && !this.hub.data.cloud.unverifiedChatLinks?.includes(d.id)
  }
  // Whether a pairing of the owner's account counts as their own on this machine.
  ownPairing(d){
    return !d.cloudPin || !!this.active && (d.platform!=='web' || this.ownLink(d))
  }
  // The direct line of a screen: the owner's verified web pairing whose link key this browser alone holds. A standard
  // link's key can be derived by the portal, which could then put a certificate of its own into the offer.
  directViewer(self){
    return this.engineOwner(self) && this.workspace.privateLink(this.hub.clipOwner(self))
  }
  // The door takes the verified web workspace of the owner alone.
  engineOwner(self){
    return this.pairingOwner(self) && this.ownLink(this.hub.clipOwner(self))
  }
  engineMember(self){
    const d=this.hub.clipOwner(self)
    if(!this.active || d?.platform!=='web' || d.accountId==='owner' || !this.workspace.bound(d)) return null
    return personOf(this.hub,d.accountId).on?d.accountId:null
  }
  // STATE: the owner's field whole. A member gets its role and nothing of the owner's agents.
  engineState(self){
    const engine=this.engine?.state()
    if(!engine) return {}
    if(this.engineOwner(self)) return {engine}
    const {contract,classes,machine}=engine
    return this.engineMember(self)?{engine:{contract,classes,machine,role:'member'}}:{}
  }
  // A device that starts to drive this screen may have seen an open code.
  addIssuers(ids){
    if(!ids.length) return
    for(const i of [this.hub.invite?.accountId==='owner' && this.hub.invite,this.signIn?.invitation,this.pairing])
      if(i) i.issuers=[...new Set([...(i.issuers??[]),...ids])]
    this.own?.addIssuers(ids)
  }
  // A device that is gone or refused: what its codes would pair is dropped.
  dropIssuer(id){
    const made=i=>!!i && (i.issuer===id || !!i.issuers?.includes(id))
    if(made(this.signIn?.invitation)) this.signIn=null
    if(made(this.pairing)) this.pairing=null
    this.own?.dropIssuer(id)
    if(made(this.hub.invite)) this.hub.invite=null
    this.maintain()
  }
  async devicePairing(self,data){
    requireThat(this.pairingOwner(self),403,'Only a linked owner workspace can pair a computer.')
    // A paired browser shows or takes a code for this Mac.
    if(this.own && ['show','type','stop','unpair'].includes(data.op)){
      if(data.op==='show') return this.own.show({issuer:self})
      if(data.op==='type') return this.own.type(data.code,{issuer:self})
      // Unpair on the last screen: only the device that this browser's own code just paired.
      if(data.op==='unpair'){
        const paired=this.own.open?.issuer===self ? this.own.status.open?.result?.deviceId : undefined
        requireThat(!!paired && paired===data.id,403,'Unpair that device under People.')
        return this.hub.unpair(paired)
      }
      if(this.own.open?.issuer===self) this.own.cancel()
      return {ok:true}
    }
    const pending=this.hub.invite
    if(data.op==='cancel'){
      requireThat(typeof data.id==='string' && uuid.test(data.id) && Object.keys(data).length===2,400,'Invalid pairing request.')
      if(pending?.issuer===self && pending.invitationId===data.id){
        this.hub.invite=null
        this.maintain()
      }
      return {ok:true}
    }
    requireThat(data.op==='create' && typeof data.accountId==='string' && Object.keys(data).length===2,400,'Choose a person in this Constellation.')
    requireThat(!pending || pending.expires<=Date.now(),409,'An invitation is already open. Finish it or wait until it expires.')
    requireThat(this.hub.data.devices.length<20,409,'Remove a device on the coordinator before adding another.')
    return this.invite(data.accountId,false,self)
  }
  // ready is the invitation whose code the person already sees. Its 5 minutes began then.
  async invite(accountId,browser,issuer,ready,join){
    const account=this.hub.account(accountId),prior=this.hub.invite
    this.hub.refuseWatched(accountId)
    requireThat(this.active,403,'Connect Luma sync first.')
    requireThat(browser===undefined || typeof browser==='boolean',400,'Choose an invitation type.')
    const invitation=ready??appInvitation()
    // Who drove the screen when the person asked for this code, or first saw it. A code of the portal names its own.
    const drove=issuer?[]:[...(ready?.issuers??[]),...this.hub.driving(accountId)]
    const {pin}=invitation,key=this.hub.data.cloud.key
    const ownerWeb=browser && accountId==='owner'
    requireThat(!ownerWeb || (!this.signIn && !this.hub.data.cloud.signedOut),409,'Finish signing in before pairing your workspace.')
    const registration=this.hub.data.cloud
    const personal=ownerWeb && this.hub.data.cloud.machineId
    await this.send(join?{op:'createJoin',key,pin,challenge:join}:{op:personal?'createWorkspace':'create',key,pin},{signal:this.controller.signal,timeout:12000})
    requireThat(this.current(key) && (!ownerWeb || !this.signIn && registration===this.hub.data.cloud),409,'Sync settings changed.')
    this.route(pin)
    if(ready && this.pairing!==ready){
      this.maintain()
      throw new Problem(409,'This code was cancelled.')
    }
    if(issuer && (!this.pairingOwner(issuer) || prior!==this.hub.invite || !this.hub.data.accounts.includes(account))){
      this.maintain()
      throw new Problem(409,'Pairing changed. Check the account and try again.')
    }
    const ticket=this.hub.createInvite(accountId,null,invitation.code)
    ticket.cloudPin=pin
    if(ready) ticket.expires=Math.min(ticket.expires,ready.expires)
    ticket.browser=browser===true
    if(drove.length) ticket.issuers=[...new Set([...drove,...(ticket.issuers??[])])]
    if(issuer) Object.assign(ticket,{issuer,invitationId:randomUUID()})
    this.delay=0
    this.wake()
    return {link:'luma://pair?'+new URLSearchParams({url:site,pin,code:ticket.code}),expires:ticket.expires,
      shortCode:invitation.shortCode,...(issuer?{id:ticket.invitationId}:{})}
  }
  // Hold a queue slot only during ordered work. Slow result uploads must
  // never serialize subsequent changes or repeats of an already claimed ID.
  async ordered(self,msg,perform,traits){
    // An existing turn is a status lookup (or a conflict). The session
    // manager validates its sender, signature and target without replay.
    if(msg.op==='ask' && uuid.test(msg.data.turnId) &&
      this.hub.sessions.liveRows.some(r=>r.self===self && r.turnId===msg.data.turnId)) return perform()
    const name=traits?traits.lane===null?undefined:self+':'+traits.lane:lane(msg,self)
    if(!name) return perform()
    const prior=this.lanes.get(name)
    const {promise,resolve}=Promise.withResolvers()
    this.lanes.set(name,promise)
    try{
      if(prior) await prior
      return await perform()
    }finally{
      if(this.lanes.get(name)===promise) this.lanes.delete(name)
      resolve()
    }
  }
  // These messages only handle bounded, already encrypted records. Keep
  // them separate from the authenticated device command dispatcher.
  async storage(task,key){
    if(!this.current(key) || typeof task.id!=='string' || !/^[a-f0-9]{32}$/.test(task.id) ||
       typeof task.pinHash!=='string' || !pinPattern.test(task.pinHash)) return
    const peer=this.hub.data.devices.find(d=>d.cloudPin && hash(d.cloudPin)===task.pinHash)
    let result={status:403}
    if(peer && (peer.accountId==='owner' || personOf(this.hub,peer.accountId).on)){
      try{result=this.workspace.run(peer,task.storage)}catch{result={status:503}}
    }
    await this.send({op:'stored',key,id:task.id,result},{signal:this.controller.signal,timeout:10000})
  }
  async keepPairings(key){
    const {hub}=this,cloud=hub.data.cloud,{signal}=this.controller
    if(!this.watching || this.keeping || cloud?.expires===untilRemoved || this.keepAfter>Date.now()) return
    this.keeping=true
    try{
      const result=await this.send({op:'persist',key},{signal,timeout:10000})
      if(result?.expires!==untilRemoved) throw Error()
      if(signal.aborted || !this.current(key) || hub.data.cloud!==cloud) return
      const old=cloud.expires,changed=[]
      for(const d of hub.data.devices){
        if(d.platform!=='web'||!d.cloudPin||!(Date.parse(d.expiresAt)>Date.now())) continue
        changed.push([d,d.expiresAt])
        d.expiresAt=new Date(untilRemoved).toISOString()
      }
      cloud.expires=untilRemoved
      try{hub.save()}catch(error){
        cloud.expires=old
        for(const [d,date] of changed) d.expiresAt=date
        throw error
      }
    }catch{
      if(!signal.aborted) this.keepAfter=Date.now()+60000
    }finally{this.keeping=false}
  }
  async migrate(key){
    const {signal}=this.controller
    for(const d of this.hub.data.devices.slice()){
      if(signal.aborted || !this.current(key)) return
      if(d.platform!=='web' || !d.cloudPin || !(Date.parse(d.expiresAt)>Date.now())) continue
      const pin=d.cloudPin
      try{
        const {record}=await this.send({op:'legacy',key,pin},{signal,timeout:12000})
        if(!record || signal.aborted || !this.current(key) || !this.workspace.restore(d,record)) continue
        await this.send({op:'migrated',key,pin,id:record.pool,baseHash:fingerprint(record)},{signal,timeout:12000})
      }catch{} // A later poll retries without deleting or replacing either copy.
    }
  }
  async process(task,key){
    if(task?.storage) return this.storage(task,key)
    if(!this.current(key) || !task || typeof task.box!=='string' || task.box.length>boxChars ||
       typeof task.pinHash!=='string' || !pinPattern.test(task.pinHash) || typeof task.id!=='string' || task.id.length>64) return
    const received=performance.now()
    const hub=this.hub,i=hub.invite
    const pending=i?.cloudPin && hash(i.cloudPin)===task.pinHash && i.expires>Date.now()
    const peer=pending?null:hub.data.devices.find(d=>d.cloudPin && hash(d.cloudPin)===task.pinHash)
    // A pin that a browser has joined with is that browser's, whatever still stands in the account.
    const invited=pending||peer?null:hub.data.accounts.find(a=>a.invite && hash(a.invite.pin)===task.pinHash && a.invite.expires>Date.now())
    if((!pending && !peer && !invited) || (task.box.length>32768 && !peer)) return
    const invitation=invited?.invite
    const pin=pending?i.cloudPin:invited?invitation.pin:peer.cloudPin,secret=pending?hash(i.code):invited?invitation.key:peer.hash
    const signal=AbortSignal.any([this.controller.signal,this.route(pin).controller.signal])
    let msg
    try{msg=unseal(task.box,secret,pin,'request')}catch{return}
    const request=msg?.request
    if(typeof request!=='string' || !uuid.test(request)) return
    let status=200,data
    let recipient=peer,leaving=false
    const live=()=>this.current(key) && !signal.aborted
    const paired=()=>hub.data.devices.includes(recipient) && recipient.cloudPin===pin &&
      (recipient.platform!=='web' || Date.parse(recipient.expiresAt)>Date.now())
    try{
      requireThat(Number.isSafeInteger(msg.at) && Math.abs(Date.now()-msg.at)<60000,409,'Request expired. Check your clock.')
      const webOwner=peer?.platform==='web' && peer.accountId==='owner'
      let traits
      // Only the relay op and the op in the box together make a carried call.
      const classed=!!this.carried && !!peer && (task.class==='connector' || msg.op==='connector')
      const carriedCall=classed && task.class==='connector' && msg.op==='connector'
      // Said first, so that no other no stands in its place: the page tells the person that their access is off.
      if(peer && peer.accountId!=='owner' && !personOf(hub,peer.accountId).on) throw coded(403,'access_off')
      if(msg.op==='engine' && peer){
        if(!this.engine) throw coded(404,'engine_off')
        if(!this.engineOwner(peer.id) && !this.engineMember(peer.id)) throw coded(403,'not_owner')
        if(!msg.data || typeof msg.data!=='object' || Array.isArray(msg.data)) throw coded(400,'invalid_input')
        traits=this.engine.door.traits(msg.data)
        if(Buffer.byteLength(JSON.stringify(msg.data)??'')>requestBytes) throw coded(413,'too_large')
      }
      const upload=traits?.long==='file' ||
        webOwner && msg.op==='localUniverse' && msg.data?.op==='chunk' ||
        webOwner && msg.op==='organizer' && (noteDocumentWrite(msg.data) || notePreviewRequest(msg.data) || noteUpload(msg.data)) ||
        ['ios','android'].includes(peer?.platform) && msg.op==='clipboard' && msg.data?.op==='write'
      const size=msg.data && typeof msg.data==='object' && !Array.isArray(msg.data)?Buffer.byteLength(JSON.stringify(msg.data)):0
      requireThat(size<=requestBytes,413,tooMuch)
      requireThat(size>0 && size<=(pending||invited?16384:requestBytes),400,'Invalid task data.')
      if(invited){
        data=await this.join(invited,{task,msg,pin,key,signal,live})
        recipient=hub.data.devices.find(device=>device.id===data.deviceId)
      }else if(pending){
        requireThat(!i.browser || i.accountId!=='owner' || !this.signIn,409,'Finish signing in before pairing your workspace.')
        requireThat(msg.op==='pair' && msg.data.code===i.code && (msg.data.platform==='web')===i.browser,403,'Wrong invitation type.')
        data=await this.ordered(pin,msg,async()=>{
          requireThat(live() && i===hub.invite && i.expires>Date.now() && (!i.issuer || this.pairingOwner(i.issuer)),409,'Pairing changed.')
          await this.send({op:'activate',key,pin},{signal,timeout:12000})
          requireThat(live() && i===hub.invite && (!i.issuer || this.pairingOwner(i.issuer)) &&
            (!i.browser || i.accountId!=='owner' || !this.signIn),409,'Pairing changed.')
          const result=hub.pair(msg.data,i.browser)
          if(i.browser && i.accountId==='owner' && hub.data.cloud.machineId && hub.data.profile.clipSync===undefined){
            hub.startClipboard()
            hub.save()
          }
          recipient=hub.data.devices.find(device=>device.id===result.deviceId)
          return result
        })
      }else{
        requireThat(typeof msg.token==='string' && credential.test(msg.token) && hash(msg.token)===peer.hash,401,'Unpaired device.')
        const self=hub.authenticate(msg.token,peer.platform==='web',pin)
        requireThat(self===peer.id,403,'Device mismatch.')
        // Mutation IDs are stored before execution, so a duplicate after a restart gets a conflict and never repeats an action.
        if(!classed && (traits?!traits.read:!shortRead(msg) && !upload)){
          peer.history=(peer.history||[]).filter(r=>r.until>Date.now())
          requireThat(peer.history.length<120 && !peer.history.some(r=>r.id===request),409,'Duplicate or too many requests. Check History.')
          peer.history.push({id:request,until:msg.at+61000})
          hub.save()
        }else if(!classed){
          const readId=self+':'+request
          for(const [r,end] of this.readIds) if(end<Date.now()) this.readIds.delete(r)
          requireThat(this.readIds.size<1200 && !this.readIds.has(readId) && msg.at>this.started,409,'Refresh this request.')
          this.readIds.set(readId,msg.at+61000)
        }
        const perform=()=>{
          requireThat(live() && paired(),401,'Your device is no longer paired.')
          requireThat(Date.now()-msg.at<60000 && performance.now()-received<32000,409,'This request expired while waiting.')
          const result=classed?this.carry(peer,carriedCall,msg,signal):this.handle(self,msg,signal)
          if(msg.op==='unpair'){
            leaving=true
            this.leaving.add(pin)
          }
          return result
        }
        data=await (classed?perform():this.ordered(self,msg,perform,traits))
      }
    }catch(e){
      status=e instanceof Problem?e.status:400
      data={error:e instanceof Problem?e.message:'Unable to process this task.',...errorCode(e)}
    }
    try{
      if(!live() || (recipient && !leaving && !paired())) return
      let box=seal({request,status,data},secret,pin,'response')
      if(box.length>boxChars) box=seal({request,status:413,data:{error:'Task history is too large. Connect directly.'}},secret,pin,'response')
      // A lost acknowledgment can be retried with the identical result, never
      // the original command. The relay accepts the first delivery only.
      for(let n=0;n<2;n++){
        if(!live() || (recipient && !leaving && !paired()) || performance.now()-received>38000) return
        try{
          await this.send({op:'result',key,id:task.id,box},{signal,timeout:6500})
          break
        }catch(e){
          if(n || (e?.relayStatus && e.relayStatus<500)) return
        }
      }
    }finally{
      if(leaving){
        this.leaving.delete(pin)
        this.maintain()
      }
    }
  }
  // The invitation is for one address. The portal says whose session sent the message, and nothing in the box can.
  async join(account,{task,msg,pin,key,signal,live}){
    const hub=this.hub,invitation=account.invite
    requireThat(msg.op==='pair' && hash(String(msg.data.code))===invitation.key && msg.data.platform==='web',403,'Wrong invitation type.')
    const email=typeof task.email==='string'?task.email.trim().toLowerCase():''
    if(!email || email!==account.email) throw coded(403,'wrong_account')
    const stands=()=>{
      requireThat(live() && hub.data.accounts.includes(account) && account.invite===invitation && invitation.expires>Date.now(),409,'Pairing changed.')
      if(!personOf(hub,account.id).on) throw coded(403,'access_off')
    }
    return this.ordered(pin,msg,async()=>{
      stands()
      await this.send({op:'activate',key,pin},{signal,timeout:12000})
      stands()
      const result=hub.pair(msg.data,true,{accountId:account.id,code:msg.data.code,expires:invitation.expires,browser:true,cloudPin:pin,host:null})
      delete account.invite
      account.joined=true
      // The name of their profile, where it is one and nobody else has it.
      const name=typeof task.name==='string'?task.name.normalize('NFKC').replace(/\s+/g,' ').trim():''
      if(name && name.length<=40 && !/[\p{C}]/u.test(name) &&
          !hub.data.accounts.some(a=>a!==account && a.name.toLowerCase()===name.toLowerCase())) account.name=name
      hub.save()
      return {...result,account:{id:account.id,role:account.role,name:account.name}}
    })
  }
  // A mismatch between the relay class and the op in the box does nothing.
  carry(peer,whole,msg,signal){
    if(!whole) return carriedNo(msg.data)
    return this.carried.call({device:peer,route:'relay',message:msg.data,bytes:Buffer.byteLength(JSON.stringify(msg.data)),signal})
  }
  // Two Macs that are paired tell each other how the portal names them, so that neither shows the other as found.
  portalId(self,data){
    const d=this.hub.data.devices.find(d=>d.id===self)
    requireThat(d && desktops.includes(d.platform) && typeof data.id==='string' && /^[a-f0-9]{32}$/.test(data.id),400,'Invalid request.')
    if(d.portalId!==data.id){
      d.portalId=data.id
      this.hub.save()
    }
    return {id:this.hub.data.cloud?.machineId}
  }
  handle(self,{op,data,id},signal){
    const hub=this.hub,{goals,schedules,assistance}=this.services
    switch(op){
      case 'workspaceTerminal': return workspaceTerminal(this,self,data,signal)
      case 'devicePairing': return this.devicePairing(self,data)
      case 'people': {
        if(!this.engineOwner(self)) throw coded(403,'not_owner')
        return this.people.handle(data)
      }
      case 'state': {
        if(data.report) try{hub.pool.record(self,data.report)}catch{ /* best effort */ }
        const state=hub.state(self)
        if(state.browserSession && this.pairingOwner(self)){
          state.browserSession.pairingV1=true
          if(this.own){
            state.browserSession.pairingV2=true
            const open=this.own.status.open
            if(open?.issuer===self) state.browserSession.pairing=open
          }
          if(this.engineOwner(self) && hub.terminal && ['macos','linux'].includes(hub.hostPlatform)) state.browserSession.ownerTerminalV1=true
          if(hub.invite?.issuer===self && hub.invite.expires>Date.now())
            state.browserSession.openInvitation=hub.invite.invitationId
        }
        if(state.browserSession && state.account.id==='owner' && ['macos','linux'].includes(hub.hostPlatform))
          state.browserSession={...state.browserSession,inventoryV1:true}
        const visible=state.jobs.filter((j,n)=>n<18 || ['pending','running'].includes(j.status))
        const jobs=state.browserSession?hub.reviewJobs(self,visible):visible
        const native=['windows','macos','linux'].includes(hub.clipOwner(self)?.platform)
        const phone=['ios','android'].includes(hub.clipOwner(self)?.platform)
        const clips=phone?phoneClips(hub,self,state):native?{clipSyncV1:true}:{clipSync:false,clipRevision:undefined,clipRetentionDays:undefined}
        // A computer linked through the portal reads here that this coordinator has v1.
        return workspaceSnapshot({...state,v1:true,...this.engineState(self),intelligence:hub.intelligence(self),clips:[],...clips,clipCursor:undefined,jobs,metrics:hub.providerLink?.usage(self),pool:hub.pool.state(self),assistance:assistance.status(self)},data)
      }
      case 'assist': {
        const status=data.op!=='host' && assistance.status(self)
        requireThat(data.op==='host'?hub.clipOwner(self)?.platform!=='web':
          (status.available && ['request','frame','heartbeat','input','plan','run','discard','stop','direct','directEnd','clipboard','screens','view','unlockStart','unlock','untrust','grantStart','grant','goal','takeover','stopGoal','moveGoal','resumeGoal','terminalAttach','terminalDetach','terminalFrame','terminalInput'].includes(data.op)),403,'Screen assistance is unavailable.')
        return assistance.handle(self,data,undefined,true)
      }
      case 'engine': {
        // The account of the peer comes from its pairing. A workspace that is neither the owner's nor a member's has no door.
        const member=this.engineOwner(self)?null:this.engineMember(self)
        if(!member && !this.engineOwner(self)) throw coded(403,'not_owner')
        return this.engine.door.handle({surface:'portal',peer:member?{id:self,account:member}:{id:self},body:data,signal})
          .catch(error=>{throw doorProblem(error)})
      }
      case 'ask': return hub.sessions.ask(self,data)
      case 'agent': return data.op==='engineWork' && this.carried?this.carried.work(self,data,signal):hub.agentRequest(self,data,{signal})
      case 'localUniverse': return hub.universe.transferLocal(self,data)
      case 'universeClassify': return hub.universe.classify(self,data.id,data.scope==='local',data.draft)
      case 'universeEnrollment': return hub.universe.enrollment(self,data)
      case 'sessions': return hub.sessions.handle(self,data,{signal})
      case 'inventory': return sessionInventory(hub,self,data,signal)
      case 'catalog': {
        requireThat(hub.clipOwner(self)?.platform==='web',403,'Open your web workspace to search installed apps.')
        const d=hub.device(data.target,self)
        requireThat(!d.shared && d.online && d.platform!=='web',403,'Choose one of your own online machines.')
        const names=list=>(list||[]).filter(name=>typeof name==='string' && name.length<=180 && !/[\\/\p{C}]/u.test(name)).slice(0,300)
        return {apps:d.capabilities.includes('launch')?names(d.platform==='windows'?windowsApps:d.apps):[],
          browsers:d.capabilities.includes('browse')?names(d.browsers):[]}
      }
      case 'approve': {
        requireThat(hub.clipOwner(self)?.platform==='web' && uuid.test(id) && (!Object.keys(data).length || Object.keys(data).length===1 && data.scope==='chat'),403,'Review the original request in History.')
        return hub.approveOwn(self,id,{scope:data.scope})
      }
      case 'organizer': return handleOrganizer(hub,self,data)
      case 'clips': return handleClips(hub,self,data)
      case 'clipboard': return phoneClipboard(hub,self,data)
      case 'outline': return outline(hub,data,self)
      case 'placement': return hub.pool.decide(self,data)
      case 'resources': return hub.pool.report(self,data)
      case 'resolve':
        requireThat(uuid.test(id),400,'Invalid request reference.')
        return hub.resolve(self,id,data)
      case 'destinations': return hub.destination(self,data)
      case 'shares': return hub.share(self,data)
      case 'goals': return goals.handle(data,self)
      case 'schedules': return schedules.handle(data,self)
      case 'unpair': return hub.unpair(self)
      case 'portalId': return this.portalId(self,data)
      default: throw new Problem(403,'This feature needs a direct private connection.')
    }
  }
  started=Date.now()-1
  start(){
    this.watching=true
    this.maintain()
  }
  invited(){
    return this.hub.data.accounts.filter(a=>a.invite && a.invite.expires>Date.now()).map(a=>a.invite.pin)
  }
  // The regular server maintenance tick also covers an expired invitation,
  // unpair or account revocation while a long poll is still outstanding.
  maintain(){
    if(this.stopped) return
    try{this.workspace.prune()}catch{}
    if(!this.active){
      if(this.routes.size || this.receiving || this.timer) this.cancel()
      return
    }
    const {hub}=this,key=hub.data.cloud.key
    if(hub.data.cloud.expires!==untilRemoved) void this.keepPairings(key)
    const pins=new Set(hub.data.devices.map(d=>d.cloudPin).filter(Boolean))
    if(hub.invite?.cloudPin && hub.invite.expires>Date.now()) pins.add(hub.invite.cloudPin)
    for(const pin of this.invited()) pins.add(pin)
    for(const pin of pins) this.route(pin)
    for(const pin of hub.data.cloud.removals||[]) if(pinPattern.test(pin)) this.route(pin)
    let removing=Array.from(this.routes.values()).filter(row=>row.busy).length
    for(const [pin,row] of this.routes){
      if(pins.has(pin) || this.leaving.has(pin)) continue
      row.controller.abort()
      if(removing>=2 || row.busy || row.retry>Date.now()) continue
      row.busy=true
      removing++
      this.remove(key,pin,row).catch(()=>{})
    }
    if(!pins.size){
      this.receiving?.abort()
      clearTimeout(this.timer)
      this.timer=null
    }else this.wake()
  }
  async remove(key,pin,row){
    const {signal}=this.controller
    try{
      await this.send({op:'remove',key,pin},{signal,timeout:5000})
    }catch(e){
      if(signal.aborted) return
      if(![400,403,404].includes(e?.relayStatus)){
        row.failures=(row.failures||0)+1
        row.retry=Date.now()+retryDelay(row.failures)
        return
      }
    }finally{row.busy=false}
    if(signal.aborted || !this.current(key)) return
    const cloud=this.hub.data.cloud
    if(cloud.removals?.includes(pin)){
      const before=cloud.removals
      const remaining=before.filter(p=>p!==pin)
      if(remaining.length) cloud.removals=remaining
      else delete cloud.removals
      try{this.hub.save()}catch{
        cloud.removals=before
        row.retry=Date.now()+5000
        return
      }
    }
    this.routes.delete(pin)
  }
  wake(){
    if(!this.watching || this.stopped || !this.active || this.busy || this.timer ||
      this.work.size>capacity-batchSize) return
    this.timer=setTimeout(()=>{
      this.timer=null
      this.poll().catch(()=>{})
    },Math.max(0,this.delay-Date.now()))
    this.timer.unref()
  }
  async poll(){
    if(this.busy || this.stopped || !this.active || this.work.size>capacity-batchSize) return
    const hub=this.hub,key=hub.data.cloud.key
    if(!hub.data.devices.some(d=>d.cloudPin) && !(hub.invite?.cloudPin && hub.invite.expires>Date.now()) && !this.invited().length) return
    // Reserve space for a full relay batch. Rapid empty replies (for example
    // from a stale receiver after a restart) must not burn the poll allowance.
    const now=Date.now()
    this.polls=this.polls.filter(at=>at>now-60000)
    if(this.polls.length>=220) this.delay=Math.max(this.delay,this.polls[0]+60010)
    if(this.delay>now) return this.wake()
    this.polls.push(now)
    const controller=this.receiving=new AbortController()
    const signal=AbortSignal.any([controller.signal,this.controller.signal])
    try{
      const {tasks,migrate,record}=await this.send({op:'receive',key},{signal,timeout:46000})
      if(signal.aborted || !this.current(key)) return
      requireThat(Array.isArray(tasks) && tasks.length<=batchSize,502,'Malformed task data.')
      this.last=Date.now()
      if(record===true && this.carried) void Promise.try(()=>this.carried.wake()).catch(()=>{})
      if(migrate===true && !this.migrating && !(this.migrateAfter>this.last)){
        this.migrateAfter=this.last+30000
        this.migrating=this.migrate(key).catch(()=>{}).finally(()=>{this.migrating=null})
      }
      this.failures=0
      this.empty=tasks.length || this.last-now>=5000?0:this.empty+1
      this.delay=this.empty?this.last+Math.min(2000,250*2**Math.min(this.empty-1,3)):0
      for(const task of tasks){
        // Do not await inference, another peer's receipt, or an upload before
        // listening again. Release a slot on every terminal path.
        const job=this.process(task,key).catch(()=>{}).finally(()=>{
          this.work.delete(job)
          this.wake()
        })
        // A carried call may be held for long, and takes no place from the person's own requests.
        if(task.class!=='connector') this.work.add(job)
      }
    }catch(e){
      if(signal.aborted || !this.current(key)) return
      const forbidden=e?.relayStatus===403
      const wait=forbidden?60000:e?.relayStatus===429?12000:retryDelay(this.failures++)
      if(forbidden) this.last=0
      this.delay=Date.now()+wait
    }finally{
      if(this.receiving===controller) this.receiving=null
      this.wake()
    }
  }
}
