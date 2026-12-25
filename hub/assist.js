import {screenPointer} from './screen-pointer.js'
import {DirectLine} from './screen-direct.js'
import {dropTerminals} from './workspace-terminal.js'
import {screenIssue,inputOps,refusals} from './screen-interruption.js'
import {directOwner} from './paired-terminal.js'
import {inventoryOwner} from './session-inventory.js'
import {terminalOp,terminalRef,terminalState,terminalInput,terminalResult} from './terminal.js'
import {baseId} from './coordinator.js'
import {randomUUID,createHash} from 'node:crypto'
import {LinkedScreen,ScreenRelay} from './screen-link.js'
import {DesktopTask,permittedLabel} from './desktop-task.js'
import {localTaskReady} from './local-app-task.js'
import {Problem,requireThat} from './core.js'
import {hubHelper} from './helper-calls.js'
import {ScreenUnlock} from './screen-unlock.js'
import {parseAnswer,requestFor} from './intelligence.js'

const point=n=>Number.isFinite(n) && n>=0 && n<=1
const keys=['return','escape','tab','backspace','delete','left','right','up','down']
const modifiers=['cmd','ctrl','alt','shift']
// Who a direct line is for where the viewer is on the computer at the other end of the link. No device has this name.
const upstreamLine=Symbol('upstream viewer')
// A viewer whose tab is hidden keeps its share for this long without a word. A browser slows such a tab to one
// timer a minute. Anybody else keeps the 15 s of a viewer that is there.
const viewerQuiet=15000, hiddenQuiet=600000
function control(input){
  const {op,x,y,dy,text,key}=input||{}
  const pointer=screenPointer(input)
  if(pointer) return pointer
  if(op==='scroll' && Number.isInteger(dy) && dy!==0 && Math.abs(dy)<=1200 && point(x) && point(y)) return {op,x,y,dy}
  if(op==='type' && typeof text==='string' && text.length>0 && text.length<=500 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return {op,text}
  if(op==='key'){
    const mods=input.mods
    if(mods===undefined && keys.includes(key)) return {op,key}
    if(Array.isArray(mods) && mods.length>0 && new Set(mods).size===mods.length && mods.every(m=>modifiers.includes(m)) &&
      (keys.includes(key) || typeof key==='string' && /^[a-z0-9 \-=[\]\\;',./`]$/.test(key))) return {op,key,mods}
  }
  requireThat(false,400,'Choose a supported pointer, scroll, text or keyboard action.')
}
function interpret(line){
  const m=/^(?:please )?(?:press (return|escape|tab|backspace|left|right|up|down)|scroll (up|down)(?: (\d{1,4})(?: pixels)?)?|type (.+))$/i.exec(line.trim())
  if(!m) return
  if(m[1]) return control({op:'key',key:m[1].toLowerCase()})
  if(m[2]) return control({op:'scroll',x:.5,y:.5,dy:(m[2].toLowerCase()==='down'?1:-1)*Number(m[3]||400)})
  return control({op:'type',text:m[4]})
}
// Resolve only a title the person actually supplied. Screen pixels and
// accessible names on the machine never enter a provider prompt.
function requestedButton(line){
  const intent=/^(?:please\s+)?(?:click|tap)\s+(.+)$/iu.exec(line.trim())
  if(!intent) return
  const raw=intent[1].replace(/^(?:the\s+)?button\s+/i,'').trim()
  const quoted=/^(?:"([^"]+)"|“([^”]+)”|'([^']+)')(?:\s+button)?[.!]?$/.exec(raw)
  const label=(quoted?quoted[1]||quoted[2]||quoted[3]:raw).normalize('NFC')
  requireThat(label && label.trim()===label && label.length<=96 && !/[\p{C}\p{Zl}\p{Zp}\uF700-\uF8FF]/u.test(label) &&
    (quoted || !/["“”]|\s+then\s+/i.test(raw)),400,'Ask for one visible button by title, such as Click “Compose”.')
  return label
}
function display(c){
  if(c.op==='scroll') return 'Scroll '+(c.dy>0?'down ':'up ')+Math.abs(c.dy)+' pixels'
  if(c.op==='key') return 'Press '+c.key
  return 'Type “'+c.text+'”'
}
const operations={click:'click',rightClick:'right click',doubleClick:'double click',secondClick:'second click',
  middleClick:'middle click',move:'pointer move',drag:'drag',dragStart:'drag',dragMove:'drag',dragEnd:'drag',
  scroll:'scroll',type:'typing',key:'key press',pressLabel:'button press'}
const refused=(op,reason)=>Object.assign(new Problem(409,'The '+(operations[op]||'input')+' was not sent. '+reason),{refused:true})
// What a Mac says beside an input that it made.
const notes=new Set(['prompt','hidden'])
// A screenReason ends the share, save that of Secure Input, which only says why this one input was not made.
const oneInput=result=>result?.ok===false && (!result.screenReason || result.screenReason==='secure-input')
// Only the grants persist. A live session, frames, control events and plans
// never enter a job, receipt, history file, scheduler or model context.
export class Assistance {
  constructor(hub,adapter,now=Date.now){
    this.hub=hub
    this.adapter=adapter
    this.now=now
    this.session=null
    this.busy=false
    this.relay=new ScreenRelay(this)
    this.direct=new DirectLine(this)
    hub.data.assistAccounts??=[]
    if(!hub.data.controlRule) this.adoptRule()
    // Only the Mac app's helper can unlock, and only this Mac.
    this.unlocker=adapter?.unlock?new ScreenUnlock(adapter.unlock,{now,failures:hub.data.unlockFailures,
      keep:failures=>{hub.data.unlockFailures=failures;hub.save()}}):null
    if(adapter?.begin) adapter.onStop=reason=>{if(this.session && !this.session.remote) this.stop(reason)}
  }
  // Once, at the first start under this rule. 1.0.2 left no mark where a grant was taken back, but its notices
  // name who had one, and a notice without the owner's screen access says that the access was turned off.
  // Older choices left nothing behind.
  adoptRule(){
    const {data}=this.hub
    const given=data.controlNotices??[]
    const off=given.length>0 && !data.assistAccounts.includes('owner')
    const own=data.devices.filter(d=>d.accountId==='owner')
    for(const d of own) if(off || !d.screenTrusted && given.some(n=>n.id===d.id)) d.screenStopped=true
    data.controlRule=2
  }
  attach(link){
    this.link=new LinkedScreen(this,link)
    if(this.link.listening) this.link.poll()
  }
  allowed(self){
    const d=this.hub.data.devices.find(d=>d.id===self)
    return !!this.adapter && !!d && this.hub.data.accounts.some(a=>a.id===d.accountId) &&
      (this.hub.data.assistAccounts.includes(d.accountId) || this.full(d)) &&
      (d.platform!=='web'||Date.parse(d.expiresAt)>this.now())
  }
  // Only a browser may send this Mac's password. A linked computer, sharing its own screen or not, may not.
  browser(id){
    const d=this.hub.data.devices.find(d=>d.id===id)
    return !!this.unlocker && d?.platform==='web' && Date.parse(d.expiresAt)>this.now()
  }
  // Full control of the owner's own pairing.
  mayUnlock(id){
    return this.browser(id) && this.trusted(id)
  }
  // A pairing that the owner stopped. The Mac's password gives it back (the card, or a locked Mac).
  mayGrant(id){
    return this.browser(id) && this.candidates().some(d=>d.id===id && d.screenStopped)
  }
  // Of the owner's account, while that account still has the owner's role.
  ownAccount(d){
    return d.accountId==='owner' && this.hub.data.accounts.some(a=>a.id==='owner' && a.role==='owner')
  }
  // The owner's own pairings. A member, a guest or another account has none.
  candidates(){
    return this.hub.data.devices.filter(d=>this.ownAccount(d) && this.trustEligible?.(d))
  }
  // Each of them has full control from the moment it is paired, until the owner stops it or unpairs it.
  full(d){
    return this.ownAccount(d) && !d.screenStopped && !!this.trustEligible?.(d)
  }
  trusted(id){
    return this.allowed(id) && this.candidates().some(d=>d.id===id && this.full(d))
  }
  // Which accounts may ask for the screen. The owner of this Mac needs no switch, for their own tasks there either,
  // unless they have stopped each pairing they have.
  accounts(){
    const held=this.hub.data.assistAccounts, mine=this.candidates()
    return held.includes('owner') || !this.trustEligible || mine.length && !mine.some(d=>this.full(d))?held:[...held,'owner']
  }
  // Somebody who is not the owner with full control sees this Mac's screen, or is about to.
  othersWatching(){
    const s=this.watching()
    return !!s && !this.ownSession(s)
  }
  // The owner's devices that drive this screen now: a code that is made meanwhile could be of their making.
  driving(){
    const s=this.watching()
    if(!s || !this.ownSession(s)) return []
    const id=s.upstream?'linked:'+s.upstream:s.sender
    return id===baseId?[]:[id]
  }
  watching(){
    this.expire()
    const s=this.session
    if(s && !s.remote && !s.nativeTask && (s.active || s.opening)) return s
  }
  // As strict as full control itself. A linked computer's word that its viewer is the owner is not enough.
  ownSession(s){
    if(s.upstream){
      const linked=this.linkedPairing()
      return !!s.ownerRequest && !!linked?.trusted && linked.id==='linked:'+s.upstream
    }
    const d=this.hub.data.devices.find(d=>d.id===s.sender)
    return !!d && this.full(d)
  }
  // The owner's browser links whose workspace was never verified: no full control until they are paired again.
  unverified(){
    const links=this.hub.data.cloud?.unverifiedChatLinks??[]
    return this.hub.data.devices.filter(d=>this.ownAccount(d) && d.platform==='web' && links.includes(d.id))
      .map(d=>({id:d.id,name:d.name,platform:d.platform,...(d.pairedAt?{paired:d.pairedAt}:{})}))
  }
  linkedPairing(){
    const peer=this.link?.link?.info
    if(!this.trustEligible || !peer?.id || !this.link.isOwnerLink?.(peer.id)) return
    const trusted=this.link.enabled && this.hub.data.ownLink===peer.id && this.hub.data.screenLinkStopped!==peer.id
    return {id:'linked:'+peer.id,name:peer.accountName||'Linked account',platform:'coordinator',
      trusted,agent:trusted}
  }
  // A native grant can cover the live request only when the authenticated
  // pairing, request ID and permissions still match at confirmation time.
  pairingFor(s){
    if(!s || s.remote || s.nativeTask) return
    if(s.upstream){
      if(s.ownerRequest && this.link?.current===s) return this.linkedPairing()
      return
    }
    const d=this.candidates().find(d=>d.id===s.sender)
    if(d) return {id:d.id,trusted:this.trusted(d.id),agent:this.trusted(d.id)}
  }
  pendingPairing(){
    const s=this.session
    if(s && !s.active && !s.opening && !s.checking && !s.trusted && s.until>this.now()){
      const pairing=this.pairingFor(s)
      if(pairing && !pairing.trusted) return pairing.id
    }
  }
  trustList(){
    const direct=this.accounts().includes('owner')
    const linked=this.linkedPairing()
    const devices=this.candidates().map(d=>({id:d.id,name:d.name,platform:d.platform,
      ...(linked?{requests:direct}:{}),
      // Every web pairing has the same name: say what it is and when it was made.
      ...(d.platform==='web'?{kind:d.cloudPin?'workspace':'link'}:{}),...(d.pairedAt?{paired:d.pairedAt}:{}),
      trusted:this.trusted(d.id)}))
    if(linked) devices.push({...linked,requests:this.link.enabled})
    const pending=this.pendingPairing()
    for(const d of devices) if(d.id===pending) d.requestId=this.session.id
    const unverified=this.unverified()
    return {devices,requests:direct || !!(linked && this.link.enabled),...(unverified.length?{unverified}:{})}
  }
  // The native proof stands for this device, so its grant is saved even where the request
  // expired behind the macOS prompt or a share is open.
  setTrust({deviceId,enabled,requestId}){
    this.expire()
    const linked=this.linkedPairing()
    const upstream=!!linked && deviceId===linked.id
    const d=this.candidates().find(d=>d.id===deviceId)
    requireThat((d || upstream) && typeof enabled==='boolean',400,'Check the selected pairing.')
    // Only a request of this same pairing that still waits goes on without a press.
    // A manual one does so only where the confirmation named it.
    const pending=enabled && this.pendingPairing()===deviceId && (!this.session.manual || requestId===this.session.id)
    if(upstream){
      this.link.setTrust(enabled)
    }else{
      this.setDeviceTrust(d,enabled)
    }
    if(pending){
      this.session.trusted=true
      this.session.permissionRequired=false
    }
    return this.trustList()
  }
  setDeviceTrust(d,enabled){
    const stopped=d.screenStopped
    if(enabled) this.grant(d)
    else this.revoke(d)
    try{this.hub.save()}catch(error){
      // What was not saved did not happen, but a share that was stopped stays stopped.
      if(stopped) d.screenStopped=true
      else delete d.screenStopped
      throw error
    }
  }
  // Full control again, from the Mac's panel or with the Mac's password from that device. The caller saves.
  grant(d){
    delete d.screenStopped
  }
  // The stop is kept with the pairing and with all that it paired, and ends what they watch on this Mac, at once.
  revoke(d){
    this.stopOne(d)
    this.stopPaired(d.id)
  }
  stopOne(d){
    d.screenStopped=true
    delete d.trustAgent
    dropTerminals(d)
    this.unpaired(d.id)
  }
  // The owner's pairings that came of this one's codes, or of theirs.
  issuedBy(id){
    return this.hub.data.devices.filter(d=>d.accountId==='owner' && d.issuedBy?.includes(id))
  }
  stopPaired(id){
    for(const d of this.issuedBy(id)) this.stopOne(d)
  }
  // Whose full control ends where this pairing is unpaired, by name, for the question that asks to unpair it.
  pairedNames(id){
    return this.issuedBy(id).filter(d=>this.full(d)).map(d=>d.name)
  }
  unpaired(id){
    this.unlocker?.drop(id)
    if(this.session?.sender===id) this.stop()
  }
  // Native display preparation is a read-only preflight. It cannot approve
  // an offer, begin capture or renew the Stop Sharing indicator heartbeat.
  async displayReady(id){
    const s=this.session
    const current=()=>{
      this.expire()
      requireThat(s && this.session===s && s.id===id && s.target===baseId && !s.remote && !s.nativeTask &&
        !s.checking && !s.opening && !s.permissionRequired && !s.cancel.signal.aborted &&
        (s.active || (s.trusted && this.pairingFor(s)?.trusted)) && this.adapter?.checkAccess,
        403,'This screen session is no longer authorized.')
    }
    current()
    const granted=await this.adapter.checkAccess(s.cancel.signal)
    current()
    requireThat(granted===true,409,'Check Screen Recording and Accessibility in Mac permissions.')
    return {ok:true,id}
  }
  // Show Stop Sharing in the native host before activating input.
  async confirmIndicator(id){
    this.expire()
    const s=this.session
    // A manually approved share can outlive a hidden WebKit view. Only
    // the authenticated native Stop Sharing indicator can keep it alive.
    if(s && s.id===id && s.active && !s.remote && !s.trusted && !s.nativeTask){
      s.host=this.now()
      return {ok:true}
    }
    const pairing=this.pairingFor(s)
    requireThat(s && s.id===id && s.trusted && !s.checking && !s.permissionRequired && !s.remote && pairing?.trusted,
      403,'Trusted sharing is no longer available.')
    if(!s.active){
      const agent=!s.manual && pairing.agent
      await this.handle(baseId,{op:'approve',id,agent,automation:agent},s)
    }
    requireThat(this.session===s && s.active,409,'Sharing stopped.')
    s.host=this.now()
    return {ok:true}
  }
  stop(reason){
    const s=this.session
    if(!s) return
    // 'lost' is a silence: the page that had the share may connect again by itself.
    const issue=!s.nativeTask && (reason==='lost' || reason==='uncertain'?{screenReason:reason}:screenIssue(reason))
    this.session=null
    this.direct.close()
    // Keep only an opaque, short-lived status for the two participants.
    // It never enters a session history, a receipt, or a subsequent grant.
    this.interruption=issue?{id:s.id,sender:s.sender,target:s.target,instance:s.remote?.instance,
      upstream:s.upstream,reason:issue.screenReason,until:this.now()+(reason==='lost'?43200000:45000)}:undefined
    s.task?.stop()
    s.cancel.abort()
    if(!s.remote) this.adapter?.end?.()
    if(s.upstream) this.link.end(s,issue?.screenReason)
  }
  observeDesktop(reason){
    // Secure Input guards the keyboard alone, so a report of it names no block and clears an older one.
    if(reason==='ready' || reason==='secure-input'){
      this.desktopBlock=undefined
      return
    }
    const issue=screenIssue(reason)
    if(!issue) return
    this.desktopBlock={reason,until:this.now()+20000}
    if(this.session && !this.session.remote && !this.session.nativeTask) this.stop(reason)
  }
  desktopIssue(){
    return this.desktopBlock?.until>this.now()?screenIssue(this.desktopBlock.reason):undefined
  }
  ended(self){
    const e=this.interruption
    if(!e || this.session) return
    if(e.upstream && (!this.link?.enabled || this.link.link.info?.id!==e.upstream)) return
    if(e.instance){
      if(self!==e.sender) return
      const host=this.relay.eligible(self,e.target)
      if(!host?.screenRequests || host.instance!==e.instance) return
    }else if(self!==baseId && (e.upstream || self!==e.sender || !this.allowed(self))) return
    return {id:e.id,target:e.target,reason:e.reason}
  }
  // The direct line is for the owner's own verified pairing on a link with its own key, and for no other viewer.
  // The clipboard and the list of windows are for the owner's own verified pairing on this Mac alone.
  ownViewer(s,self){
    return this.hub.hostPlatform==='macos' && s.sender===self && s.active && !s.manual && !s.remote && !s.upstream &&
      this.ownSession(s)
  }
  // With a text the Mac's clipboard gets it and it is pasted; without one, what is copied there is answered. The text
  // stands in no status, error or log.
  async clipboard(s,self,{text},recheck){
    requireThat(this.ownViewer(s,self),403,'The clipboard is for your own browser alone.')
    requireThat(s.frameAt && this.now()-s.frameAt<6000,409,'The screen is not current. Try again.')
    requireThat(text===undefined || typeof text==='string' && text.length>0 && text.length<=20000 && !text.includes('\0'),
      400,'That is too much to paste at once.')
    requireThat(!this.busy,409,'The Mac is busy. Try again.')
    this.busy=true
    try{
      recheck()
      const result=await this.dispatch(s,text===undefined?{op:'copied'}:{op:'paste',text},s.cancel.signal,{person:true})
      recheck()
      requireThat(result?.ok,409,(!s.remote && result?.error)||(text===undefined?'The Mac did not copy.':'The Mac did not paste.'))
      return text===undefined?{ok:true,text:typeof result.text==='string'?result.text.slice(0,20000):''}:{ok:true}
    }finally{this.busy=false}
  }
  // Which display or window of this Mac is looked at. Only what the last list named can be chosen.
  async choose(s,self,data,recheck){
    requireThat(this.ownViewer(s,self),403,'Choosing a window is for your own browser alone.')
    if(data.op==='screens'){
      const result=await this.dispatch(s,{op:'screens'})
      recheck()
      requireThat(result?.ok && Array.isArray(result.screens) && Array.isArray(result.windows),409,'The Mac did not list its windows.')
      s.listed={displays:new Set(result.screens.map(x=>x.display)),windows:new Set(result.windows.map(x=>x.window))}
      return {ok:true,screens:result.screens,windows:result.windows}
    }
    // A viewer that draws a pointer of its own has the Mac's left out of its pictures. What is looked at stays.
    if(data.keep===true){
      requireThat(typeof data.pointer==='boolean',400,'Check the request.')
      s.bare=!data.pointer
      s.frameTag=undefined
      this.direct.restream(s)
      return {ok:true}
    }
    const {display,window}=data
    requireThat(window===undefined || s.listed?.windows.has(window),409,'That window closed.')
    requireThat(display===undefined || s.listed?.displays.has(display),409,'That display is gone.')
    if(window!==undefined){
      const result=await this.dispatch(s,{op:'front',view:{window}})
      recheck()
      requireThat(result?.ok,409,'That window closed.')
    }
    s.bare=data.pointer===false
    this.look(s,window!==undefined?{window}:display!==undefined?{display}:undefined)
    return {ok:true}
  }
  // A new part of the screen: no press is taken until a picture of it has been sent.
  look(s,view){
    this.release(s)
    s.view=view
    s.fingerprint=undefined
    s.frameTag=undefined
    s.frameAt=0
    this.direct.restream(s)
  }
  // What the helper is told to look at.
  viewed(s){
    return s.bare?{...s.view,pointer:false}:s.view
  }
  viewClosed(s){
    this.release(s)
    s.view=undefined
    s.fingerprint=undefined
    s.frameTag=undefined
    s.frameAt=0
  }
  directReady(s,self){
    if(!s || this.session!==s || !s.active || s.manual || s.remote || s.nativeTask) return false
    // A Mac behind the main one streams for the main computer's viewer, which that computer has checked: here the
    // link must be the person's own and the request theirs.
    if(s.upstream) return self===upstreamLine && s.ownerRequest===true && this.link?.current===s && this.ownSession(s)
    return s.sender===self && s.target===baseId && s.hiddenSince===undefined && this.hub.directViewer?.(self)===true &&
      this.ownSession(s)
  }
  // The main computer's side of a direct line to the Mac behind it: the same gate for its viewer, then the set-up
  // words go on over the sealed link. The pictures and presses do not pass here.
  mayRelayDirect(s,self){
    return !!s?.remote && s.active && !s.manual && s.sender===self && s.remote.live===true &&
      s.remote.ownerAccess===true && s.hiddenSince===undefined && this.hub.directViewer?.(self)===true &&
      this.relay.ownerViewer(self,s.remote)
  }
  async relayDirect(s,self,{op,sdp},recheck){
    requireThat(op==='directEnd' || this.mayRelayDirect(s,self),403,'No direct line for this viewer.')
    requireThat(sdp===undefined || typeof sdp==='string' && sdp.length<=20000,400,'Invalid direct line answer.')
    for(;s.capturing;) await s.capturing
    recheck()
    requireThat(!this.busy,409,'The Mac is busy. Try again.')
    this.busy=true
    try{
      const result=await this.relay.forward(s,{op,...(sdp===undefined?{}:{sdp})},s.cancel.signal)
      recheck()
      requireThat(result?.ok,409,'No direct line to that Mac.')
      if(sdp!==undefined || op==='directEnd') return {ok:true}
      requireThat(typeof result.sdp==='string' && result.sdp.length<=20000,502,'No direct line to that Mac.')
      return {sdp:result.sdp}
    }finally{this.busy=false}
  }
  // A press that came over a direct line. On a Mac behind the main one it has no session request of its own.
  async directInput(s,self,input){
    if(!s.upstream) return this.handle(self,{op:'input',id:s.id,input})
    requireThat(this.mayDirect(s,self) && s.frameAt && this.now()-s.frameAt<6000,409,'Wait for a fresh screen.')
    requireThat(!this.busy,409,'The Mac is busy. Try again.')
    const command=control(input)
    this.busy=true
    try{
      const result=await this.dispatch(s,command,s.cancel.signal,{person:true})
      const reason=oneInput(result) && (result.error||'The press was not sent.')
      if(reason) throw refused(command.op,reason)
      requireThat(result?.ok,409,'Screen input unavailable.')
      return {ok:true,...(notes.has(result.note)?{note:result.note}:{})}
    }catch(error){
      if(this.session===s && !error.refused) this.stop('uncertain')
      throw error
    }finally{this.busy=false}
  }
  mayDirect(s,self){
    this.expire()
    return this.directReady(s,self)
  }
  close(){this.direct.shutdown();this.stop();this.unlocker?.close();this.interruption=undefined;this.link?.close();for(const id of this.relay.hosts.keys()) this.relay.forget(id)}
  // A turn can ask the current viewer to take over an existing share. Drop
  // any higher privileges for the rest of this grant. Never leave an active
  // terminal or an uncertain automated action running behind a handoff.
  manualOnly(s){
    if(s!==this.session || s.manual) return
    if(s.opening || s.runningPlan || s.pendingAction || s.terminalBusy || this.attached(s) || s.inventory?.delivered)
      return this.stop()
    s.manual=true
    this.release(s)
    this.direct.close(s)
    s.agent=s.automation=s.canAutomate=s.terminalV1=s.terminalOffer=s.inventoryV1=false
    s.plan=s.review=s.match=s.offered=null
    if(s.chatControl || s.task?.running || s.task?.status()?.stage==='waiting' || s.task?.queue().length) s.task.stop()
  }
  expire(){
    if(this.interruption?.until<=this.now()) this.interruption=undefined
    this.relay.sweep()
    const s=this.session
    if(!s) return
    const now=this.now()
    if(s.nativeTask){
      if(s.until<=now || !localTaskReady(this,s.providerRevision)) this.stop()
      return
    }
    const mode=!s.upstream && this.hub.sessions?.handoffs?.screenMode?.(s.sender,s.target)
    if(mode==='private') return this.stop()
    if(mode==='manual'){
      if(!s.active && s.trustedOnly) return this.stop()
      this.manualOnly(s)
    }
    if(this.session!==s) return
    this.rereadTrust(s)
    const authorized=s.upstream?this.link.current===s:s.remote?
      this.relay.eligible(s.sender,s.target)===s.remote:this.allowed(s.sender)
    const away=this.hidden(s)
    const lost=s.active && (now-s.host>9000 || now-s.viewer>(away?hiddenQuiet:viewerQuiet))
    if(lost) return this.stop('lost')
    if((s.until<=now && !away) || !authorized || (s.trusted && !this.pairingFor(s)?.trusted) ||
      (s.remote && s.ownerRequest && !this.relay.ownerViewer(s.sender,s.remote)) ||
      (s.trustedOnly && (s.remote?s.remote.ownerAccess!==true:!s.trusted))) return this.stop()
    // Keep a bounded deadline on the wire for stale clients. A state read
    // alone never extends it. Both sides must still be in contact.
    if(s.active) s.until=Math.min(s.host,away?now:s.viewer)+60000
    if(s.active && s.remote) s.until=Math.min(s.until,s.hostUntil)
  }
  // Hidden, and still there a moment later: a closed tab says it at most once and keeps the 15 s.
  hidden(s){
    return s.hiddenSince!==undefined && s.viewer-s.hiddenSince>=2000 && this.ownSession(s)
  }
  // A linked computer that has just restarted gets its owner link after a request can
  // arrive. A guest has no pairing here, and a manual share always takes a press.
  rereadTrust(s){
    if(s.active || s.opening || s.checking || s.trusted || s.manual || s.remote || s.until<=this.now() ||
      !this.pairingFor(s)?.trusted) return
    s.trusted=true
    // A failed check ends the request.
    this.checkPermissions(s).catch(()=>{})
  }
  async incoming(offer){
    this.interruption=undefined
    this.session={...offer,target:baseId,used:new Map(),cancel:new AbortController(),active:false,agent:false,automation:false}
    this.session.trusted=!!this.pairingFor(this.session)?.trusted
    await this.checkPermissions(this.session)
  }
  async checkPermissions(offer){
    if(!offer.trusted || !this.adapter.checkAccess) return
    offer.checking=true
    try{
      offer.permissionRequired=!await this.adapter.checkAccess(offer.cancel.signal)
      offer.permissionCheckedAt=this.now()
    }catch{
      if(this.session===offer) this.stop()
      throw new Problem(409,'Check screen and input permissions on the Mac.')
    }finally{offer.checking=false}
    this.expire()
    requireThat(this.session===offer,409,'Screen request ended.')
  }
  async refreshPendingPermissions(){
    this.expire()
    const s=this.session
    if(!s?.trusted || !s.permissionRequired || s.remote || s.active || s.checking || s.opening ||
        this.now()-s.permissionCheckedAt<1500) return
    await this.checkPermissions(s)
  }
  status(self){
    this.expire()
    const owner=self===baseId
    const s=this.session?.nativeTask?null:this.session
    const hosting=owner && !!s && !s.remote
    const visible=s && (hosting || s.sender===self)
    const targets=[]
    const hostAvailable=!!this.adapter
    const namedButtons=hostAvailable && this.adapter.namedButtons!==false
    if(!owner && hostAvailable){
      const d=this.hub.allDevices()[0]
      targets.push({id:baseId,name:this.hub.data.pool?.name||d.name,platform:d.platform,
        // A device with full control sees the owner's pairings, and may stop it or give it again.
        ...(this.trusted(self)?{fullControl:this.candidates().map(c=>({id:c.id,name:c.name,self:c.id===self,
          ...(c.screenStopped?{stopped:true}:{}),...(c.pairedAt?{paired:c.pairedAt}:{})}))}:{}),
        canRequest:this.allowed(self),namedButtons,automation:!!this.adapter.automation,
        ...(this.allowed(self) && this.desktopIssue()?{blocked:this.desktopIssue().screenReason}:{}),
        ...(this.desktopIssue()?.screenReason==='locked' && this.mayUnlock(self)?{unlock:true}:{}),
        ...(this.mayGrant(self)?{grant:this.desktopIssue()?.screenReason==='locked'?'locked':true}:{}),
        // Only report this viewer’s existing pairing. Granting trust
        // requires the native permissions panel on the receiving Mac.
        ...(this.candidates().some(d=>d.id===self)?{trusted:this.trusted(self)}:{})})
    }
    for(const [id,host] of this.relay.hosts){
      if(!this.relay.eligible(self,id)) continue
      const {name,platform}=host.device
      const direct=directOwner(this,self,host)
      if(!host.screenRequests && !direct) continue
      targets.push({id,name,platform,canRequest:host.screenRequests,namedButtons:host.namedButtons,automation:host.automation,
        ...(host.screenRequests && host.blocked?{blocked:host.blocked}:{}),
        ...(host.ownerAccess!==undefined && this.relay.ownerViewer(self,host)?{trusted:host.ownerAccess}:{}),
        ...(direct?{terminalDirect:true,terminalInline:true,sessionManage:true,
          ...(owner?terminalState(host.terminalRef,host.terminalRefs):{})}:{}),
        ...(host.inventoryV1?{inventoryV1:true}:{})})
    }
    const work=visible && s.task?.status(),ended=this.ended(self)
    const control=visible && this.taskControl(s)
    const queue=visible && (s.task?.queue() || s.upstreamQueue)
    return {
      ...(ended?{ended}:{}),
      available:hostAvailable || !!targets.length,hostAvailable,hostPlatform:this.hub.hostPlatform,
      namedButtons:visible && s.remote?s.remote.namedButtons:namedButtons,targets,
      automation:!!(hostAvailable && this.adapter.automation && (!s || hosting && s.canAutomate)),
      ...(owner && this.link?.link.info && (hostAvailable || this.link.terminal.available)?{upstream:{enabled:this.link.enabled,
        ...(this.linkedPairing()?.trusted?{own:true}:{}),
        ...(this.linkedPairing()?.trusted?{trusted:true}:{}),
        ...(this.link.terminal.available?{terminalAvailable:true,terminalDirect:this.link.terminal.enabled}:{})}}:{}),
      ...(owner && this.hub.terminal?{sessionManage:true,terminalV1:true,terminalInline:true,...this.hub.terminal.status(this.hub)}:{}),
      ...(owner && this.trustEligible?{trustedCount:this.candidates().filter(d=>this.full(d)).length+Number(!!this.linkedPairing()?.trusted)}:{}),
      ...(owner?{accounts:this.accounts()}:{canRequest:this.allowed(self)}),
      session:visible?{id:s.id,sender:s.sender,name:s.name,account:s.account,until:s.until,active:s.active,agent:s.agent,
        ...(s.active?{started:s.started}:{}),
        ...(this.direct.stream && this.directReady(s,self) || this.mayRelayDirect(s,self)?{direct:true}:{}),
        ...(this.ownViewer(s,self)?{clipboard:true,choose:true}:{}),
        // Whether the computer that is shown takes a drag as it happens, or only the whole one.
        ...((s.remote?s.remote.liveDrag:this.hub.hostPlatform==='macos')?{liveDrag:true}:{}),...(s.permissionRequired?{permissionRequired:true}:{}),
        ...(hosting && visible && this.pendingPairing()?{canRemember:true}:{}),
        ...(s.permissionRequired && (s.trusted || s.resumeAfterPermissions)?{resumesAfterPermissions:true}:{}),
        ...(!s.active && !s.permissionRequired && (s.trusted || s.connecting)?{connecting:true}:{}),
        ...(s.active && s.automation && s.agent && !hosting && s.vision && !s.manual?
          {vision:true,visionName:s.visionName}:{}),
        automation:!!s.automation,hosting,target:s.target,...(s.manual?{manual:true}:{}),
        ...(s.terminalOffer && !s.manual && hosting && !s.active?{terminalOffer:true}:{}),
        ...(s.terminalV1 && !s.manual && s.active?{terminalV1:true,terminalInline:true,...this.terminalStatus(s)}:{}),
        ...(s.inventoryV1 && !s.manual && (s.upstream || s.active && s.remote?.inventoryV1)?{inventoryV1:true}:{}),...(work?{work}:{}),...(queue?.length?{queue}:{}),...(control?{control}:{})}:null
    }
  }
  taskControl(s){
    const work=s.task?.status()
    return s.chatControl?{chatId:s.chatControl.chatId,stage:s.chatControl.paused?'waiting':'running',
      detail:s.chatControl.paused?'Waiting for handback':'Working in the approved window'}:
      ['running','waiting'].includes(work?.stage)?work:s.upstreamControl
  }
  // `person` marks what a person pressed or typed in the viewer: no plan, task or model says it. `relayed` marks what
  // came through a relay.
  async dispatch(s,command,signal=s.cancel.signal,{person=false,relayed=false}={}){
    requireThat(!signal.aborted && s===this.session && s.active,409,'Screen session ended.')
    if((s.view || s.bare) && !s.remote && !command.view && (command.op==='frame' || command.op==='copied' || command.op==='paste' || inputOps.has(command.op)))
      command={...command,view:this.viewed(s)}
    // Only the hub says that a press, a key or a paste is the owner's own, which a prompt of the Mac takes from nobody else.
    if(person && !s.remote && (inputOps.has(command.op) || command.op==='paste') && this.ownSession(s))
      command={...command,own:true}
    // A Mac behind this one is told which input is a person's, and says `own` itself.
    if(person && s.remote && inputOps.has(command.op)) command={...command,person:true}
    // Through a relay the places of a drag may be a second apart, so the helper waits longer before it lets go.
    if(relayed && !s.remote && (command.op==='dragStart' || command.op==='dragMove')) command={...command,relayed:true}
    // The button of a live drag may be down on this Mac from here on.
    if(!s.remote && command.op==='dragStart') s.held=true
    else if(command.op==='dragEnd') s.held=false
    if(s.nativeTask) requireThat(command.op==='inspect' || command.op==='activate' && command.scope===s.preview?.scope,
      403,'Choose a visible app control.')
    if(s.remote) return this.relay.forward(s,command,signal)
    const result=await this.adapter(command,['--assist'],signal)
    const issue=result?.ok===false && screenIssue(result.screenReason)
    if(issue && this.session===s){
      this.stop(issue.screenReason)
      throw issue
    }
    return result
  }
  // Lets the button of a live drag go, where the viewer stops looking at what it was pressed on. The helper does so
  // by itself too, after a short silence and when its pipe closes.
  release(s){
    if(!s?.held) return
    s.held=false
    void Promise.resolve(this.adapter?.({op:'release'},['--assist'],s.cancel.signal)).catch(()=>{})
  }
  async receive(s,raw){
    // Treat upstream as untrusted. Reconstruct the exact native command on
    // this desktop. No generic native command or selector crosses the link.
    this.expire()
    requireThat(this.link.current===s && s.active && raw && typeof raw.op==='string',403,'No active local approval.')
    const {op}=raw
    if(this.attached(s) && ['locate','pressLabel','inspect','activate'].includes(op))
      throw new Problem(403,'Detach tmux first.')
    if(op==='directEnd'){
      this.release(s)
      this.direct.close(s)
      return {ok:true}
    }
    if(op==='direct'){
      try{
        return {ok:true,...await this.direct.handle(s,upstreamLine,raw.sdp===undefined?{}:{sdp:raw.sdp})}
      }catch{return {ok:false}}
    }
    let command
    const hash=v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v)
    if(op==='frame'){
      if(raw.taskOnly===true) requireThat(raw.checkOnly===true && !s.manual && !s.taskPaused && s.agent &&
        s.automation && this.adapter.automation && !this.attached(s) && !s.terminalBusy,403,'App tasks are off.')
      command={op}
    }else if(op==='locate' || op==='pressLabel'){
      requireThat(!s.taskPaused && s.agent && this.adapter.namedButtons!==false && typeof raw.label==='string' &&
        raw.label.trim() && raw.label.length<=96 && !/[\p{C}]/u.test(raw.label),403,'Review a visible button first.')
      if(op==='pressLabel') requireThat(hash(raw.signature) && s.match?.signature===raw.signature &&
        s.match.label===raw.label && this.now()-s.match.at<30000,403,'Button changed.')
      command={op,label:raw.label,...(op==='pressLabel'?{signature:raw.signature}:{})}
      s.match=null
    }else if(op==='inspect'||op==='activate'){
      requireThat(!s.taskPaused && s.agent && s.automation && this.adapter.automation,403,'App tasks are off.')
      if(op==='inspect') command={op}
      else{
        requireThat(hash(raw.scope) && hash(raw.signature) && raw.scope===s.scope &&
          s.offered?.has(raw.signature) && this.now()-s.inspected<6000,403,'Control changed.')
        command={op,scope:raw.scope,signature:raw.signature}
      }
      s.offered=null
    }else{
      const {person,...input}=raw
      command=control(input)
    }
    // Only the control inspection/activation pair may rely on a task
    // refresh. It never qualifies a manual click, key or reviewed plan.
    const taskControl=op==='inspect' || op==='activate'
    if(op!=='frame') requireThat(s.frameAt && this.now()-s.frameAt<6500 ||
      taskControl && s.taskCheckedAt && this.now()-s.taskCheckedAt<6000,409,'Wait for a fresh screen.')
    const result=await this.dispatch(s,command,s.cancel.signal,{person:inputOps.has(op) && raw.person===true,relayed:true})
    if(this.link.current===s && (op==='inspect' || op==='activate') && !result?.ok) return {ok:false}
    // One refused input goes back as a reply, so that the share goes on at both ends.
    if(this.link.current===s && inputOps.has(op) && oneInput(result))
      return {ok:false,code:result.code==='password_field'?'password_field':result.screenReason?'secure_input':'refused'}
    requireThat(result?.ok && this.link.current===s,409,'Screen input unavailable.')
    if(op==='frame'){
      requireThat(typeof result.image==='string' && result.image.length<=530000 &&
        result.image.startsWith('data:image/jpeg;base64,'),409,'Screen unavailable.')
      if(raw.checkOnly===true){
        if(raw.taskOnly!==true) return {ok:true}
        requireThat(s.active && !s.manual && !s.taskPaused && s.agent && s.automation && this.adapter.automation &&
          !this.attached(s) && !s.terminalBusy,403,'App tasks are off.')
        s.taskCheckedAt=this.now()
        s.offered=null
        // A visual task needs a fresh image every time. Do not read or
        // update the viewer cache, or send pixels on the health check.
        return {ok:true,taskOnly:true,...(raw.vision===true?{image:result.image}:{})}
      }
      s.frameAt=this.now()
      // Suppress an unchanged picture before it traverses the first link.
      // Never let a stale or reloaded viewer skip its initial full image.
      const digest=createHash('sha256').update(result.image).digest('hex')
      if(s.sentTag && s.sentTag===raw.known && digest===s.sentDigest)
        return {ok:true,unchanged:true,tag:s.sentTag}
      s.sentDigest=digest
      s.sentTag=randomUUID()
      return {ok:true,image:result.image,tag:s.sentTag}
    }
    if(op==='locate'){
      s.match={label:raw.label,signature:result.signature,at:this.now()}
      return {ok:true,signature:result.signature,x:result.x,y:result.y,application:result.application}
    }
    if(op==='inspect'){
      if(!hash(result.scope) || (s.scope && s.scope!==result.scope) || !Array.isArray(result.controls)) return {ok:false}
      s.scope=result.scope
      s.inspected=this.now()
      const controls=result.controls.slice(0,40).filter(c=>permittedLabel(c?.label) && hash(c.signature))
        .map(({label,role,checked,signature})=>({label,role,checked,signature}))
      s.offered=new Set(controls.map(c=>c.signature))
      return {ok:true,application:result.application,scope:s.scope,controls}
    }
    return {ok:true,...(inputOps.has(op) && notes.has(result.note)?{note:result.note}:{})}
  }
  terminalStatus(s){
    return s.remote?terminalState(s.terminalRef,s.terminalRefs):this.hub.terminal?.status(s)
  }
  attached(s){return this.terminalStatus(s)?.terminalRef}
  async terminal(s,self,data){
    const {op,ref,target}=data,{hub}=this
    const valid=()=>{
      this.expire()
      return this.session===s && s.active && s.terminalV1===true && !s.manual && !s.upstream &&
        s.sender===self && s.target===target && inventoryOwner(hub,self) &&
        (!s.remote || s.inventoryV1 && s.remote.terminalInline && hub.device(target,self).online)
    }
    const typing=op==='terminalInput'
    requireThat(terminalRef(ref) && Object.keys(data).length===(typing?5:4) && (!typing || terminalInput(data.input)) && valid(),403,'No approved terminal on this screen.')
    requireThat(!s.terminalBusy && !s.chatControl && !s.task?.running && s.task?.status()?.stage!=='waiting' &&
      !s.plan && !s.review && !s.controlling,409,'Finish current input or Agent work before using tmux.')
    const state=this.terminalStatus(s)
    const attached=state?.terminalRefs?.includes(ref)??(state?.terminalRef===ref)
    requireThat(op==='terminalAttach'?!attached && (!!state?.terminalRefs || !state?.terminalRef):attached,
      409,'Update the current session list first.')
    s.viewer=this.now()
    s.terminalBusy=true
    s.frameAt=0
    try{
      const command=typing?{op,ref,input:data.input}:{op,ref}
      const result=s.remote?await this.relay.forward(s,command,s.cancel.signal,valid):
        await hub.terminal.handle(s,command,valid)
      requireThat(valid() && result?.ok,409,'Check the terminal on the selected computer and refresh the session list.')
      return terminalResult(op,result)
    }finally{
      s.terminalBusy=false
      s.frameAt=0
    }
  }
  async handle(self,data,nativeApproval,relayed=false){
    const {op,id}=data
    this.expire()
    const owner=self===baseId
    const hub=this.hub
    const s=this.session
    if(op==='host') return this.relay.exchange(self,data)
    if(op==='terminalAccess'){
      requireThat(owner && this.link,403,'Only the receiving desktop can grant linked tmux access.')
      this.link.setTerminal(data.allow)
      return this.status(self)
    }
    if(op==='upstream'){
      requireThat(owner && this.link,403,'Only the host can enable screen requests.')
      this.link.set(data.allow)
      return this.status(self)
    }
    if(op==='access'){
      requireThat(owner && typeof data.allow==='boolean',403,'Only this desktop can change its screen access.')
      const account=hub.account(data.accountId)
      const grants=new Set(hub.data.assistAccounts)
      if(data.allow) grants.add(account.id)
      else {
        grants.delete(account.id)
        if(this.interruption && hub.clipOwner(this.interruption.sender)?.accountId===account.id) this.interruption=undefined
        // Turning the owner's own access off is a stop of each of their pairings.
        for(const d of hub.data.devices) if(d.accountId===account.id){
          if(account.id==='owner') this.revoke(d)
          else this.unlocker?.drop(d.id)
        }
      }
      hub.data.assistAccounts=[...grants]
      hub.save()
      return this.status(self)
    }
    // A stop only. Full control comes back at the Mac's own panel or with its password, never from here.
    if(op==='untrust'){
      requireThat(owner || this.trusted(self),403,'This device may not change full control.')
      const linked=this.linkedPairing()
      if(linked && data.deviceId===linked.id) this.link.setTrust(false)
      else{
        const d=hub.data.devices.find(d=>d.id===data.deviceId && d.accountId==='owner')
        requireThat(d,404,'This pairing is gone.')
        this.revoke(d)
        hub.save()
      }
      return this.status(self)
    }
    if(op==='grantStart' || op==='grant'){
      requireThat(data.target===baseId && this.mayGrant(self),403,'This device may not get full control.')
      if(op==='grantStart') return this.unlocker.start(self,true)
      const reply=await this.unlocker.send(self,data,true)
      // The pairing may have gone while the Mac checked.
      const d=reply.granted && this.candidates().find(d=>d.id===self)
      if(d){
        this.grant(d)
        try{hub.save()}catch(error){d.screenStopped=true;throw error}
      }
      return reply
    }
    if(op==='unlockStart' || op==='unlock'){
      requireThat(data.target===baseId && this.mayUnlock(self),403,'This device may not unlock this Mac.')
      return op==='unlockStart'?this.unlocker.start(self):this.unlocker.send(self,data)
    }
    requireThat(!s?.nativeTask,409,'Screen sharing is busy. Try again shortly.')
    if(owner && op==='stop' && !id && !s?.remote){this.stop();return {ok:true}}
    if(op==='request'){
      const target=data.target
      const remote=target!==baseId && this.relay.eligible(self,target)
      requireThat(target===baseId?this.allowed(self):remote?.screenRequests,403,'The receiving desktop must allow screen requests for your account.')
      requireThat(target!==baseId || !hub.terminal?.current,409,'Detach the current tmux client before sharing this screen.')
      const issue=remote?screenIssue(remote.blocked):this.desktopIssue()
      if(issue) throw issue
      requireThat(!s,409,'Another screen request or session is already active.')
      const d=hub.device(self,self)
      const mode=hub.sessions?.handoffs?.screenMode?.(self,target)
      requireThat(mode!=='private',403,'Finish the private step at the computer with sharing off.')
      const trustedOnly=data.trustedOnly===true
      if(trustedOnly) requireThat(mode!=='manual' && data.handoffId===undefined &&
        (remote?remote.ownerAccess===true && this.relay.ownerViewer(self,remote):this.trusted(self)),
        403,'Full control is no longer available. Review screen access before connecting.')
      const guided=data.handoffId!==undefined
      if(guided) requireThat(hub.sessions.handoffs.manualScreen(self,target,data.handoffId),
        409,'That request changed. Check the current step before opening the desktop.')
      const manual=mode==='manual' || guided
      const agent=hub.agentState?.(self,'desktop.task')
      const revision=agent?.runRevision
      const canAutomate=!!(!manual && d.accountId==='owner' && revision && (remote||this.adapter).automation===true)
      const terminalOffer=!manual && !!(remote?remote.terminalInline:hub.terminal) && inventoryOwner(hub,self)
      this.interruption=undefined
      const offer=this.session={terminalOffer,trustedOnly,id:randomUUID(),cancel:new AbortController(),target,remote,sender:self,name:d.name,
        account:d.accountName,trusted:!remote && this.trusted(self),active:false,agent:false,automation:false,manual,canAutomate,providerRevision:revision,until:this.now()+60000}
      if(remote && this.relay.ownerViewer(self,remote)){
        offer.ownerRequest=true
        offer.connecting=remote.ownerAccess===true
      }
      remote?.wake?.()
      // Pin the recipient alongside the provider revision. Discovery
      // advertises image support only. Each task opts in independently.
      const images=canAutomate && hub.helperTakesPictures?.({self,purpose:'desktop'})
      // Check that the trusted pairing still has macOS permissions.
      await this.checkPermissions(offer)
      if(images && this.session===offer && !offer.manual &&
          hub.agentState?.(self,'desktop.task')?.runRevision===revision){
        offer.vision=true
        offer.visionName=agent.name
      }
      return this.status(self)
    }
    const hosting=owner && s && !s.remote
    requireThat(s && s.id===id && (hosting || s.sender===self),403,'Screen session unavailable.')
    if(op==='stop'){this.stop(hosting?data.screenReason:undefined);return {ok:true}}
    requireThat(data.target===undefined || data.target===s.target,403,'The selected screen changed.')
    if(op==='approve'){
      requireThat(hosting && !s.active && !s.opening && (!s.trusted || nativeApproval===s),403,'Approve only at the receiving desktop.')
      requireThat(!hub.terminal?.current,409,'Detach the local tmux client before sharing this screen.')
      s.terminalV1=!!(s.terminalOffer && !s.manual && hub.terminal && (data.terminal===true || s.trusted && nativeApproval===s))
      s.agent=!s.manual && data.agent===true
      s.automation=!!(s.agent && data.automation===true && s.canAutomate && this.adapter.automation)
      const until=s.until
      if(this.adapter.begin){
        s.opening=true
        try{
          const grant=await this.adapter.begin({name:s.name,account:s.account,agent:s.agent,automation:s.automation,until},s.cancel.signal)
          this.expire()
          if(grant?.permissionRequired && this.session===s){
            // Do not preserve any requested control modes on a failed start.
            s.agent=s.automation=s.terminalV1=false
            s.permissionRequired=true
            s.permissionCheckedAt=this.now()
            throw new Problem(409,'Open Mac permissions to check Screen Recording and Accessibility. Return here to approve again.')
          }
          requireThat(grant?.ok===true && this.session===s,409,'Screen request ended.')
        }catch(error){
          if(this.session===s && s.permissionRequired) throw error
          const issue=screenIssue(error?.screenReason)
          if(this.session===s) this.stop(issue?.screenReason)
          if(issue) throw issue
          throw new Problem(409,'The desktop did not start sharing. Check its local approval and permissions.')
        }finally{s.opening=false}
      }
      s.active=true
      // A code that is open now was made to be shown on this screen, which somebody else now sees.
      if(!this.ownSession(s)){
        if(hub.invite?.accountId==='owner') hub.invite=null
        this.cloud?.cancelPairing()
      // The own device that drives now sees an open code.
      }else this.cloud?.addIssuers?.(this.driving())
      s.permissionRequired=false
      s.started=s.host=s.viewer=this.now()
      s.until=s.started+60000
      if(s.upstream) this.link.poll()
      return this.status(self)
    }
    requireThat(s.active,403,'Wait for approval on the receiving desktop.')
    if(hosting && op==='heartbeat'){if(!s.trusted) s.host=this.now();return {ok:true}}
    const queueOp=['stopGoal','moveGoal','takeover','resumeGoal'].includes(op)
    if(hosting && queueOp){
      requireThat(s.automation && !s.manual,403,'App tasks are unavailable.')
      if(s.upstream){
        const {chatId,before}=data
        return this.link.send({id:s.id,active:true,until:s.until,taskControl:{op,chatId,before}})
      }
      requireThat(s.task,409,'The desktop task ended.')
      return s.task.handle(data)
    }
    requireThat(!hosting && !s.upstream,403,'Only the approved requester can control this session.')
    // A viewer can navigate away without ending their share. Check the
    // same display through the native helper so its own lock, permission
    // and inactivity safeguards remain in force. Never deliver pixels or
    // authorize input against a heartbeat.
    const checkOnly=op==='heartbeat'
    if(checkOnly) requireThat(data.target===s.target,403,'Check the selected screen.')
    // A hidden viewer sends nothing but that it is there. Input waits for a picture seen after it came back.
    if(checkOnly && data.hidden===true && this.ownSession(s)){
      s.hiddenSince??=this.now()
      s.frameAt=0
      this.release(s)
      this.direct.close(s)
    }else if(checkOnly || op==='frame') delete s.hiddenSince
    else requireThat(s.hiddenSince===undefined,409,'Open the tab to control the screen.')
    if(s.remote && (op==='direct' || op==='directEnd')) return this.relayDirect(s,self,data,()=>{
      requireThat(this.session===s,403,'Screen session ended.')
    })
    if(op==='directEnd'){
      this.release(s)
      this.direct.close(s)
      return {ok:true}
    }
    if(op==='direct') return this.direct.handle(s,self,data)
    if(terminalOp(op)) return this.terminal(s,self,data)
    if(s.terminalBusy && op==='input') throw new Problem(409,'Wait for the terminal to update.')
    if((s.terminalBusy || this.attached(s)) && ['plan','run','goal','resumeGoal'].includes(op))
      throw new Problem(409,'Detach tmux before using Agent on this screen.')
    // Do not queue input against an old picture while the peer reads a list.
    if(s.inventory?.delivered && ['input','run','plan','goal','resumeGoal'].includes(op))
      throw new Problem(409,'Wait for the session check and a fresh screen.')
    if(['goal','stopGoal','moveGoal','takeover','resumeGoal'].includes(op)){
      requireThat(s.automation,403,'App tasks were not approved on the sharing computer.')
      s.task??=new DesktopTask(this,s)
      return s.task.handle(data)
    }
    const capture=op==='frame' || checkOnly
    requireThat(capture || !s.task?.running && (!s.chatControl || s.chatControl.paused),409,'Take over the app task before sending input.')
    if(s.task?.status()?.stage==='waiting' || s.chatControl?.paused) requireThat(!['plan','run'].includes(op),409,'End the paused task before planning other input.')
    s.viewer=this.now()
    if(checkOnly && (this.busy || s.capturing || s.viewer-Math.max(s.lastFrame||0,s.lastCheck||0)<1500)) return {ok:true}
    const recheck=()=>{
      this.expire()
      requireThat(this.session===s,403,'Screen session ended.')
    }
    if(op==='clipboard') return this.clipboard(s,self,data,recheck)
    if(op==='screens' || op==='view') return this.choose(s,self,data,recheck)
    if(op==='discard'){
      if(s.plan?.id===data.plan && s.plan?.chatId===data.chatId) s.review=s.plan=null
      return {ok:true}
    }
    if(op==='plan'){
      requireThat(s.agent,403,'The desktop owner has not enabled agent steps in this session.')
      // Replacing a review invalidates it even if lookup or planning fails.
      const ticket=s.review=randomUUID()
      s.plan=null
      const text=data.text
      requireThat(typeof text==='string' && text.trim() && text.length<=1000,400,'Describe a short sequence.')
      requireThat(data.chatId===undefined || typeof data.chatId==='string' && data.chatId.length>0 && data.chatId.length<=96,400,'Invalid screen conversation.')
      const title=requestedButton(text)
      const reviewed=(commands,steps,extra={})=>{
        recheck()
        requireThat(ticket===s.review,409,'This screen review was replaced.')
        const expires=Math.min(s.until,this.now()+30000)
        s.plan={id:ticket,commands,expires,chatId:data.chatId}
        return {plan:ticket,steps,expires,...extra}
      }
      if(title){
        requireThat(!/\b(?:allow|trust|authorize|grant access|unlock|sign in|password|passcode)\b/i.test(title.normalize('NFKC')),
          400,'Review this prompt yourself on the device.')
        requireThat(s.frameAt && this.now()-s.frameAt<6000,409,'Wait for a current frame before choosing a button.')
        requireThat(!this.locating,409,'Wait for the previous button check to finish.')
        this.locating=true
        try{
          const match=await this.dispatch(s,{op:'locate',label:title})
          recheck()
          requireThat(match?.ok && point(match.x) && point(match.y) &&
            typeof match.signature==='string' && /^[0-9a-f]{64}$/.test(match.signature) &&
            typeof match.application==='string' && match.application.trim() && match.application.length<=128 &&
            !/[\p{C}\p{Zl}\p{Zp}]/u.test(match.application),409,
            'Could not identify one visible button. Check the foreground app and exact button title, or click the preview yourself.')
          const command={op:'pressLabel',label:title,signature:match.signature}
          return reviewed([command],['Click “'+title+'” in '+match.application],{marker:{x:match.x,y:match.y}})
        }finally{this.locating=false}
      }
      requireThat(!/(?:^|\n\s*|,\s*|\s+then\s+)(?:please\s+)?(?:click|tap)\b/i.test(text.trim()),400,
        'Review one named button at a time. Send typing or key steps separately.')
      const lines=text.split(/\n|,?\s+then\s+/i).map(t=>t.trim()).filter(Boolean)
      let commands=lines.map(interpret)
      if(commands.some(c=>!c)){
        requireThat(hub.hasAI(self),400,'Use one step per line, for example “Scroll down” or “Press tab”.')
        const prompt=requestFor({text,capabilities:[],context:'Only propose explicit instructions. Formats are Scroll up, Scroll down, Type [exact requested text], Press [tab, escape, return, left, right, up, down or backspace]. Never infer coordinates or invent content. Return an empty array if unsure.'},'--outline')
        // Contract 6.7: one call through the engine's port.
        const result=await hub.withModel(async()=>{
          const made=await hubHelper(hub,{self,purpose:'outline',signal:s.cancel.signal,
            input:{system:prompt.system||null,user:prompt.user,schema:prompt.format??null}})
          try{return made.ok?parseAnswer(made.value,prompt.format):null}catch{return null}
        })
        recheck()
        commands=Array.isArray(result?.commands)?result.commands.map(x=>typeof x==='string'&&interpret(x)):[]
      }
      requireThat(commands.length>0 && commands.length<=6 && commands.every(Boolean),422,'Use up to six explicit scroll, key or typing steps.')
      return reviewed(commands,commands.map(display))
    }
    if(capture){
      if(op==='frame'){
        // Pictures are taken one after another.
        for(let pending;(pending=s.capturing || this.busy && s.pendingAction);){
          await pending
          recheck()
        }
        // Through a relay there is one command at a time.
        requireThat(!s.remote || !this.busy,409,'Wait for the current screen update.')
        requireThat(!s.lastFrame || this.now()-s.lastFrame>=110,429,'Wait for the next frame.')
      }
      return this.capture(s,data,checkOnly,recheck)
    }
    requireThat(s.frameAt && this.now()-s.frameAt<6000,409,'Wait for a fresh screen before sending input.')
    let controls
    if(op==='run'){
      requireThat(s.agent && s.plan && s.plan.id===data.plan,403,'Review a current plan first.')
      requireThat(s.plan.expires>this.now() && s.plan.chatId===data.chatId,409,'This review expired or the chat changed. Ask again.')
      controls=s.plan.commands
    }else{
      requireThat(op==='input',400,'Unknown screen operation.')
      controls=[control(data.input)]
    }
    s.review=null
    s.plan=null
    // A click of a person does not wait for a picture on this Mac. Through a relay it takes its turn after one.
    for(;s.remote && s.capturing;){
      await s.capturing
      recheck()
    }
    requireThat(!this.busy,409,'Wait for the current screen update.')
    this.busy=true
    s.controlling=true
    // A plan that runs ends the share where the share turns manual (manualOnly).
    s.runningPlan=op==='run'
    let note
    try{
      for(const command of controls){
        recheck()
        const result=await this.dispatch(s,command,s.cancel.signal,{person:op==='input',relayed})
        recheck()
        // The helper answered no to this one input: it was not made. The share and everything else stay.
        // From another computer only one of the fixed words is taken.
        const reason=s.remote?result?.ok===false && inputOps.has(command.op) && refusals.get(result.code):
          oneInput(result) && (result.error||(result.screenReason?'Secure Input is on for this Mac.':'This computer did not accept it.'))
        if(reason) throw refused(command.op,reason)
        requireThat(result?.ok,409,(!s.remote && result?.error)||'Check screen access on the sharing computer.')
        if(notes.has(result.note)) note=result.note
        if(controls.length>1) await new Promise(done=>setTimeout(done,350))
      }
    } catch(error){
      // An input whose answer is lost may have arrived: the share ends, and the page that had it may come back.
      if(this.session===s && !error.refused) this.stop('uncertain')
      throw error
    } finally{this.busy=false;s.controlling=s.runningPlan=false}
    const done={ok:true,...(note?{note}:{})}
    if(op!=='input' || data.picture!==true) return done
    // The answer to an input brings what the screen looks like a moment later.
    await new Promise(next=>setTimeout(next,120))
    try{
      for(;s.capturing;) await s.capturing
      recheck()
      if(s.remote && this.busy) return done
      return {...done,frame:await this.capture(s,{frameTag:data.frameTag},false,recheck)}
    }catch{return done}
  }
  async capture(s,data,checkOnly,recheck){
    let taken
    s.capturing=new Promise(resolve=>taken=resolve)
    if(s.remote) this.busy=true
    try{
      recheck()
      let command
      if(checkOnly){
        s.lastCheck=this.now()
        command=s.remote?{op:'frame',checkOnly:true}:{op:'frame'}
      }else{
        s.lastFrame=this.now()
        const known=s.remote && s.frameTag && data.frameTag===s.frameTag && s.receivedTag
        command={op:'frame',...(known?{known}:{})}
      }
      let result=await this.dispatch(s,command)
      recheck()
      // The chosen window closed: the whole screen is shown, and the viewer is told once.
      const closed=!s.remote && result?.code==='window_gone' && !!s.view
      if(closed){
        this.viewClosed(s)
        result=await this.dispatch(s,command)
        recheck()
      }
      requireThat(result?.ok,409,(!s.remote && result?.error)||'Check screen access on the sharing computer.')
      if(checkOnly) return {ok:true}
      if(s.remote && command.known && result.unchanged===true && result.tag===command.known){
        s.frameAt=this.now()
        return {unchanged:true,frameTag:s.frameTag,...(s.task?{work:s.task.status()}:{})}
      }
      if(s.remote) s.receivedTag=typeof result.tag==='string' && /^[a-f0-9-]{36}$/.test(result.tag)?result.tag:undefined
      requireThat(typeof result.image==='string' && result.image.length<650000 && result.image.startsWith('data:image/jpeg;base64,'),502,'Screen image unavailable.')
      s.frameAt=this.now()
      // Keep a private fingerprint for one live session only. Return a
      // random tag so viewers cannot compare screens across sessions.
      const work={...(s.task?{work:s.task.status()}:{}),...(closed?{viewClosed:true}:{})}
      if(data.frameTag!==undefined){
        const fingerprint=createHash('sha256').update(result.image).digest('hex')
        const same=fingerprint===s.fingerprint
        if(!same){
          s.fingerprint=fingerprint
          s.frameTag=randomUUID()
        }
        if(same && s.frameTag===data.frameTag) return {unchanged:true,frameTag:s.frameTag,...work}
        return {image:result.image,frameTag:s.frameTag,...work}
      }
      return {image:result.image,...work}
    } catch(error){
      if(this.session===s) this.stop()
      throw error
    } finally{
      if(s.remote) this.busy=false
      s.capturing=null
      taken()
    }
  }
}

// Connect as a command (screens.control, Contract 3D). It runs on the machine that is to be opened, so that machine
// is this one. It connects under a grant that is there already, or takes the live session that this viewer opened.
// It makes no grant and widens none, and it calls no model. sleep is handed in by a test alone.
export function connectWork({assist,sessions,account:hostAccount=()=>null,sleep=ms=>new Promise(done=>setTimeout(done,ms))}){
  const answer=(outcome,code,id)=>({outcome,proof:id?'read_back':null,revision:null,
    evidence:id?{kind:'observation',ref:id,sha:'sha256:'+createHash('sha256').update(id).digest('hex')}:null,
    data:[],...(code?{code}:{})})
  // Who asked: the app of this Mac, or one paired page or device. Nothing else has a screen to look from.
  const viewer=requester=>requester.kind==='coordinator'?baseId:['web','device'].includes(requester.kind)?requester.id:null
  const account=self=>{try{return assist.hub.identity(self).id}catch{return null}}
  // At this Mac's own app the person sits at the desktop: the grant is the owner's screen access, and no pairing.
  const granted=(self,owner)=>self===baseId?owner!=null && owner===hostAccount() && assist.accounts().includes('owner'):
    !!self && account(self)===owner && assist.allowed(self)
  function ready(command){
    return command.action==='screens.control' && assist.adapter && !assist.desktopIssue()?null:'unsupported'
  }
  async function permitted(){
    if(!assist.adapter.checkAccess) return true
    try{return await assist.adapter.checkAccess(new AbortController().signal)===true}catch{return false}
  }
  // The share of this machine that a viewer of this account has. One of another machine or account is not looked at.
  function found(owner){
    assist.expire()
    const s=assist.session
    return s && !s.nativeTask && !s.remote && !s.upstream && s.target===baseId && account(s.sender)===owner?s:null
  }
  // Approval alone is not a sign of life: the indicator of this Mac or a picture has to be heard from after it.
  const live=s=>s.active && (s.host>s.started || !!s.frameAt)

  async function perform(command,{may}){
    if(ready(command)) return answer('failed','unsupported')
    const self=viewer(command.requester), owner=command.requester.account
    if(granted(self,owner) && !await permitted()) return answer('failed','unsupported')
    const session=sessions.begin({operation:command.operation,run:command.run,step:command.step,account:owner,
      workspace:command.workspace,kind:'screen',count:1,asks:true,
      target:{machine:command.input.machine,title:assist.hub.data.pool?.name||assist.hub.allDevices()[0].name},
      hooks:{takeover:null,frame:null,input:null,private:null,
        handback:by=>granted(by.viewer==='app'?baseId:by.viewer,owner)?{ok:true}:{ok:false,code:'target_not_granted'},
        allowed:by=>granted(by.viewer==='app'?baseId:by.viewer,owner)?null:'target_not_granted'}})
    session.at(1)
    // asked: the request of this operation, so that a person who declines it is not asked again.
    let asked=null, taken=null, other=null, outcome='stopped'
    const end=result=>{
      outcome=result.code==='target_not_granted'?'expired':result.outcome
      return result
    }
    try{
      for(;;){
        const over=assist.now()>=command.deadline
        if(over && !granted(self,owner)) return end(answer('failed','target_not_granted'))
        if(!may().ok){
          if(over) outcome='expired'
          return answer('stopped')
        }
        if(assist.desktopIssue()) return end(answer('failed','unsupported'))
        // No picture of the desktop the person sits at, and no share: a fresh answer of the helper is the live sign.
        if(self===baseId && granted(self,owner)){
          if(!await permitted()) return end(answer('failed','unsupported'))
          if(!may().ok) return answer('stopped')
          return end(answer('done',undefined,command.input.machine))
        }
        if(self===baseId || !self){
          session.hold('person_step')
          await sleep(500)
          continue
        }
        let s=found(owner)
        const allowed=granted(self,owner)
        // Continue on 'other_session' is the person's word to use that connection.
        if(other && session.turn()==='agent'){taken=other;other=null}
        if(!s && !assist.session && !asked && allowed){
          if(!await permitted()) return end(answer('failed','unsupported'))
          try{
            const request=assist.handle(self,{op:'request',target:baseId})
            asked=assist.session?.sender===self?assist.session.id:true
            await request
          }catch{asked??=true}
          continue
        }
        if(s && allowed && (s.sender===self || s.id===taken)){
          if(s.permissionRequired) return end(answer('failed','unsupported'))
          if(live(s)) return end(answer('done',undefined,s.id))
          // The person has yet to confirm on the Mac. Under a trusted pairing the app confirms by itself.
          if(!s.active && !s.trusted) session.hold('person_step')
        }else if(s && allowed){
          other=s.id
          session.hold('other_session')
        }else{
          other=null
          session.hold('person_step')
        }
        await sleep(500)
      }
    }finally{
      // A request of this operation that nobody confirmed does not stay on the screen of the Mac.
      if(assist.session && assist.session.id===asked && !assist.session.active) assist.stop()
      session.end(outcome)
    }
  }
  return Object.freeze({actions:Object.freeze(['screens.control']),ready,perform})
}
