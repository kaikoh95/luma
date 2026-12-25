import {key,go,lost,onLost} from './local-key.js'
import {explicitButton} from '/desktop-button.js'
import {chatBeams,chatRemotes,browsersPage,remoteStyles} from '/chat-remotes.js'
import {composerFiles,composerMenu} from './agent-files.js'
import {mountConductor,wakeLuma} from './conductor.js'
import {bindReferenceNavigation,referenceSource,mentionField,universeReferences} from './workflows.js'
import {modelPicker,providerBadge} from './model-settings.js'
import {liveSessions,ownerRow as belongsToOwner,waitingChats} from './live-sessions.js'
import {readChats,localConversation,screenTaskTurn,recordScreenTask} from './chat-history.js'
import {localReader} from './local-snapshot.js'
import {poolPanel} from './pool.js'
import {loadSessionView} from './tmux-card.js'
import {ownerScreens,overlays,screenPath,parsePage,writeRoute,notePathId,universeNodePathId,pageOf,stoppedSentence} from './routes.js'
import {destinations,machines} from './destinations.js'
import {assistancePanel,screenFor,desktopGuide,desktopBlocked,refreshDisplaySettings} from './assist.js'
import {remoteDesktops,desktopControl,workspaceHome,chartView,mountSidebar,sidebarStorage,inputQueue,bannerStack,sidebarMachine,chatMachine,selectSidebarPage,titles,bindAccountMenu,profileName,libraryHeader,remoteHeader,blankMarkup} from './sidebar.js'
import {usageChart} from './usage-chart.js'
import icons from './icons.js'
import { accountsPanel } from './accounts.js'
import { schedulesPanel } from './schedules.js'
import { connectionControls, validPairingCode } from './links.js'
import { mediaPanel } from './media.js'
import {kindOf,loadingShell,sheets} from './loading-shell.js'

const $ = selector=>document.querySelector(selector)
const $$ = selector=>Array.from(document.querySelectorAll(selector))

const esc = value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const icon = (key,cls='')=>`<svg aria-hidden="true" class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${icons[key]||icons.Sparkles}</svg>`
mountSidebar()
const accountMenu=bindAccountMenu()
for(const node of $$('[data-icon]')) node.innerHTML=icon(node.dataset.icon)
const input=$('#input'), dialog=$('#dialog'), content=$('#content'), main=$('main')
const machinePicker=composerMenu($('#target'),$('#target-menu'),()=>$$('#target-menu button:enabled'),
  {anchor:'trigger',returnToDraft:focusComposer})
const handlers=window.webkit?.messageHandlers
// The last key a request used, for the few callers that cannot wait for one.
let token=null
function linkedNote(){
  const legacy=location.pathname==='/notes' && location.hash.startsWith('#note/')
  return notePathId(legacy?'/notes/'+location.hash.slice(6):location.pathname)
}
if(location.hash){
  const note=linkedNote()
  history.replaceState(null,'',note?'/notes/'+note:location.pathname)
}
let state={profile:{},devices:[],jobs:[],timers:[],notes:[],goals:[],clips:[],addresses:[]}
let view='home',target='mac',toastTimer,online=false,invite=null
const drafts=new Map()
const homeDraft=Symbol('unsent first message')
const screenDraft=Symbol('unsent screen message')
let screenCommandOrigin
function bindScreenCommand(){
  const share=state.assistance?.session
  const text=input.value.trim()
  if(!/^(?:(?:agent|control mac)\s*:|(?:please +)?(?:click|tap)\b)/i.test(text)) screenCommandOrigin=undefined
  else if(!screenCommandOrigin && share?.hosting===false) screenCommandOrigin={id:share.id,target:share.target}
}
const firstDraft=()=>state.assistance?.session?.hosting===false?screenDraft:homeDraft
const scopeOf=s=>JSON.stringify([s.self,s.account?.id,s.pool?.coordinatorId,s.pool?.id])
const workflowScope=s=>JSON.stringify([scopeOf(s),s.cloud?.machineId,s.cloud?.signedIn])
let agentSetupQueued=false
const canUseAgent=()=>state.agent?.enabled===true && belongsToOwner({},state)
const discover=(data,signal)=>api('agent',data,signal)
let localUniverse,linkedUniverse
const localUniverseRuntime={local:true,unlock:()=>api('local-universe-unlock',{})}
const universeRuntime={link:'https://luma.kaikoh.io/workspace/universes',
  unlock:()=>api('universe-unlock',{}),
  status:()=>api('universe-enrollment',{op:'status'}),remove:()=>api('universe-enrollment',{op:'remove'})}
function universeClients(universeClient,universeHttp){
  const headers=()=>({Authorization:'Bearer '+token})
  localUniverse??=universeClient(universeHttp('/v1/local-universe',headers))
  linkedUniverse??=universeClient(universeHttp('/v1/universe',headers))
}
// OPENED of Contract 5.21 for the page of Universes of v1: what universePage gets today, the clients of today
// among them, so that a graph that is open for a mention is not unlocked twice.
const graphs={async open(choice){
  const [{universeClient,universeHttp},spaces]=await Promise.all([import('./universe-client.js'),api('universe-spaces',{recording:true})])
  universeClients(universeClient,universeHttp)
  const local=choice==='local'
  return {client:local?localUniverse:linkedUniverse,runtime:local?localUniverseRuntime:universeRuntime,
    identity:local?spaces.id:spaces.linkedId,recordingKey:spaces.recordingKey,
    devices:()=>state.devices.filter(d=>d.platform!=='web' && !d.shared && d.accountId==='owner'),
    deviceScope:()=>local?spaces.id:state.cloud?.machineId,
    references:id=>(state.workflows||[]).filter(row=>universeReferences(JSON.stringify(row)).includes(id)).map(row=>row.name),
    mentionReferences:references,discover,
    classify:(id,draft)=>api('universe-classify',{id,draft,...(local?{scope:'local'}:{})}),
    destination:spaces.linkedId?async()=>{
      const other=local?linkedUniverse:localUniverse
      if(!other.unlocked()) await other.unlockWithDataKey(local?universeRuntime.unlock:localUniverseRuntime.unlock)
      return other
    }:null}
}}
const references=referenceSource(()=>state,(query,signal)=>api('organizer',query,signal),async(query,signal)=>{
  const [spaces,{universeClient,universeHttp,searchUniverses}]=await Promise.all([
    api('universe-spaces',{},signal),import('./universe-client.js')
  ])
  signal.throwIfAborted()
  universeClients(universeClient,universeHttp)
  const available=[{label:'Coordinator · '+spaces.id,client:localUniverse,unlock:localUniverseRuntime.unlock}]
  if(spaces.ready) available.push({label:'Linked workspace · '+spaces.linkedId,client:linkedUniverse,unlock:universeRuntime.unlock})
  return searchUniverses(available,query,signal)
})
bindReferenceNavigation(references)
references.chats=()=>[]
const chatRefs=mentionField(input,{references,checkLength:false,buttonHost:$('#composer .flex'),
  enabled:()=>canUseAgent() && view==='home',
  machine:{
    current:()=>target,
    allows:id=>!!targetDevice(id) && (state.assistance?.session?.hosting!==false || state.assistance.session.target===id),
    select:id=>{
      target=id
      delete input.dataset.reviewTarget
      render()
    }
  }
})
input.after(chatRefs.element)
const uploads=composerFiles(input,$('#composer .flex'))
let routed=false
// Chats of before stay in this browser until the page of chats hands them to the coordinator.
const localChats=()=>localStorage.getItem('chats')||'[]'
const actions={
  timer:['Timer','violet','Set a timer'],
  note:['StickyNote','amber','Save a note'],
  launch:['AppWindow','teal','Open an app'],
  clipboard:['Clipboard','blue','Copy text'],
  window:['PanelsTopLeft','blue','Tile a window'],
  volume:['Volume2','violet','Set volume'],
  browse:['Globe','teal','Open in a browser'],
  open_url:['Globe','teal','Open a link'],
  maps:['MapPin','amber','Search Maps'],
  shortcut:['Layers3','blue','Run a Shortcut'],
  ask_ai:['Sparkles','teal','Ask device AI'],
  reminder:['ListChecks','violet','Add reminder'],
  goal:['Sparkles','teal','Start a goal']
}
const badges={pending:['Clock3','Pending'],running:['RefreshCw','Running'],done:['CircleCheck','Done'],failed:['CircleAlert','Failed'],cancelled:['CircleX','Cancelled'],declined:['CircleX','Declined'],expired:['Clock3','Expired']}
const targetDevice = id=>state.devices.find(d=>d.id===id)
const deviceName = id=>{
  const d=targetDevice(id)
  return esc(d?.shared?d.accountName+' · '+d.name:d?.name||'Unpaired device')
}
const deviceIcon = d=>icon(d?.platform==='web'?'Globe':['macos','windows','linux'].includes(d?.platform)?'Laptop':'Smartphone')
const presence = d=>`<i class="dot ${d.online?'online':''}" title="${d.online?'Online':'Offline'}"></i>`
const dates=new Intl.DateTimeFormat([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
const when=value=>{
  const date=new Date(value)
  return Number.isFinite(+date)?dates.format(date):'—'
}
const button=(action,title,style='',id='')=>`<button class="btn ${style}" data-do="${action}" data-id="${esc(id)}">${title}</button>`
const small=(action,key,title,id='')=>`<button class="icon" data-do="${action}" aria-label="${title}" title="${title}" data-id="${esc(id)}">${icon(key)}</button>`
const tile=key=>`<span class="tile ${actions[key]?.[1]||'teal'}">${icon(actions[key]?.[0])}</span>`
const empty=blankMarkup
const pending=()=>online?state.jobs.filter(j=>j.status==='pending' && !j.approvedUntil && (j.target==='mac' || canReview(j))):[]
const nativeTimers=new Set()
function toast(message) {
  if(dialog.open){
    $('#modal-error').classList.remove('copy-ok')
    $('#modal-error').textContent=message
    return
  }
  $('#toast').textContent=message
  $('#toast').hidden=false
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>$('#toast').hidden=true,3500)
}
const readDashboardSnapshot=localReader()
async function api(path,data,signal,headers,again) {
  token=await key()
  if(!token) throw Object.assign(new Error('Open the dashboard again.'),{status:401})
  const res=await fetch('/v1/'+path,{
    signal,method:data?'POST':'GET',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...headers},
    body:data?JSON.stringify(data):undefined
  })
  if(res.status===401){
    // A linked path can pass on the other machine's refusal. Ask once more.
    if(!again && path.startsWith('linked/')) return api(path,data,signal,headers,true)
    lost()
  }
  const result=await res.json()
  if(!res.ok) throw Object.assign(new Error(result.error||'Unable to reach Luma.'),{status:res.status,...(result.code&&{code:result.code})})
  return result
}
// Where a product of v1 takes the place of a page of today (Contract 5.2): <page>:{class,load}.
const pages={}
let chatTitle='',engineShell,enginePage,seeds,products,entries,universeAsk=null,machineWork,pageDoors,chats,usageChat=null,thisMac=null,openingMac=false
// The shell draws Luma intelligence in a dialog, so its host is no part of the page.
const setupHost=document.createElement('div')
async function loadEngine(){
  try{
    const {createShell,pageSeeds}=await import('./engine-shell.js')
    seeds=pageSeeds()
    products=await import('./app-products.js')
    // Universes, Clipboard and Storage of v1 (Contracts 5.21 and 5.22).
    entries=await import('./page-entries.js')
    Object.assign(pages,products.appPages({icon,modelPicker}))
    Object.assign(pages,entries.entryPages())
    engineShell=createShell({surface:'app',
      send:(entry,input,{signal}={})=>api('engine',{entry,input},signal),
      today:(op,data,signal)=>api(op,data,signal),
      state:()=>state,
      go:(route,id)=>{seeds.went(route,id);if(route==='universes'){universeAsk=id||null;id=universeNodePathId('/universes/'+id)};if(route==='agent-setup') void openSetupEntry(); else if(route==='beams' && machineWork) machineWork.goBeams($('#use-beams'),navigate); else if(route==='chat' || route==='new' || ownerScreens.includes(route)) navigate(route,id)},
      toast,
      modal:(element,{title,size='medium'}={})=>{
        modal(title||window.LumaModal.titleOf(element),'',size)
        $('#modal .modal-body').append(element)
        return ()=>{if(element.isConnected && dialog.open) close(false)}
      },
      scope:()=>scopeOf(state),
      online:()=>online,
      title:text=>{chatTitle=text;if(view==='chat') $('#page').textContent=text},
      mood:value=>{chats?.stand(value);assistant.redraw()},
      doors:{clipFiles:()=>clipFiles,remotes:chat=>chatDoors.remotes(chat),screenStep:(chat,draft)=>chatDoors.screenStep(chat,draft)}})
    // Chats (Contract 5.14, 9).
    const made=await import('./app-chats.js')
    Object.assign(pages,made.chatPages())
    chats=made.appChats({shell:engineShell.shell,on:()=>engineShell.on('chat'),navigate,storage:localStorage,list:()=>JSON.parse(localChats())})
    // Work on a machine (Contract 5.20).
    const work=await import('./app-machines.js')
    await work.sessionBlocks(engineShell.shell,engineShell.on)
    pageDoors=work.pageDoors(engineShell.shell)
    $('#chat-browsers').prepend(openPageForm)
    machineWork=work
  }catch(error){console.error(error)}
}
// One state read per window. If a mutation finishes mid-read, wait for a
// fresh snapshot before acknowledging it. Ordinary focus events share the read.
let polling,pollTimer,reread=false,lastAuto,stopped=false
onLost(()=>{stopped=true;clearTimeout(pollTimer)})
function schedulePoll(elapsed=0){
  clearTimeout(pollTimer)
  if(polling || stopped) return
  const idle=document.hidden && !handlers && !invite && !state.assistance?.session && !state.assistance?.upstream?.enabled &&
    !state.timers.length && !state.goals.some(g=>g.state==='active') &&
    !state.jobs.some(j=>j.status==='running'||j.status==='pending')
  pollTimer=setTimeout(refresh,idle?10000:Math.max(250,2000-elapsed))
}
function refresh(force=false) {
  if(polling){
    if(force) reread=true
    return polling
  }
  clearTimeout(pollTimer)
  polling=(async()=>{
    let start
    try{
      do {
        start=performance.now()
        reread=false
        await readState()
      } while(reread)
    }finally{
      polling=null
      schedulePoll(performance.now()-start)
    }
  })()
  return polling
}
async function readState() {
  try {
    const updated=await readDashboardSnapshot(headers=>api('state',undefined,AbortSignal.timeout(15000),headers))
    if(reread) return
    online=true
    const activeGoals=new Set(state.goals.filter(g=>g.state==='active').map(g=>g.id))
    const finished=updated.goals.some(g=>g.state==='review' && activeGoals.has(g.id))
    if(scopeOf(updated)!==scopeOf(state)){
      drafts.clear()
      uploads.restore()
      chatRefs.restore()
    }
    if(state.cloud?.machineId!==updated.cloud?.machineId || state.cloud?.signedIn!==updated.cloud?.signedIn) linkedUniverse?.lock()
    const previousDraft=firstDraft()
    state=updated
    // After the state is stored: the shell and every part it loads read the engine from it.
    if(state.engine && !engineShell) await loadEngine()
    if(previousDraft===screenDraft && firstDraft()===homeDraft && view==='home' &&
      !input.value && !uploads.pending && drafts.has(homeDraft)) restoreFirstDraft()
    if(finished) celebrate()
    if(!targetDevice(target)){
      target='mac'
      if(input.value.trim() || view==='chat') {
        input.dataset.reviewTarget='required'
        toast('Your previous machine is unavailable. Choose a destination before sending.')
      }
    }
    const opted=!!(state.clipSync && state.profile.autoClip)
    const media=!!(state.clipSync && state.profile.autoMedia)
    const capture=opted+'/'+media
    if(lastAuto!==capture) {
      handlers?.lumaClipboard?.postMessage({enabled:opted,media})
      lastAuto=capture
    }
    for(const t of state.timers) if(!nativeTimers.has(t.id) && t.endsAt>Date.now()) {
      handlers?.lumaTimer?.postMessage({id:t.id,endsAt:t.endsAt})
      nativeTimers.add(t.id)
    }
    const timerIDs=new Set(state.timers.map(t=>t.id))
    for(const id of nativeTimers) if(!timerIDs.has(id)){
      handlers?.lumaTimer?.postMessage({id,cancel:true})
      nativeTimers.delete(id)
    }
    updateSyncPanel()
    const added=invite && state.managedDevices.find(d=>d.accountId===invite.accountId && !invite.ids.includes(d.id))
    if(added) pairingCompleted(added)
    if(!routed) {
      routed=true
      if(location.pathname==='/' && !history.state?.chat && (state.cloud?.signedIn || state.cloud?.paired))
        writeRoute(screenPath('overview'),true)
      await wakeLuma()
      await restoreRoute()
    } else render()
    if(agentSetupQueued) requestAgentSetup()
  } catch(e) {
    if(reread) return
    wakeLuma({immediate:true})
    if(online || !routed) toast(e.message)
    online=false
    previews?.close()
    assist.status()
    engineShell?.update(state)
    if([401,403].includes(e.status) && (pairingSession || invite || workspacePanel)) close(false)
    renderConnection()
    if(waitingBanner.isConnected || outboundReview || view==='pool' || view==='advanced' ||
      (view==='activity' && $('#ready-heading'))) render()
    if(!routed && !stopped){
      main.dataset.view='list'
      content.innerHTML=empty('LockKeyhole','Open your private Luma link','Launch Luma.app or use the link printed by npm start.')
    }
  }
}
async function post(path,data) {
  const result=await api(path,data)
  await refresh(true)
  return result
}
// Every pairing started here ends in this one place, when its new device appears.
function pairingCompleted(device){
  const own=invite.signIn || invite.workspace
  invite=null
  if(own){
    syncPanel()
    toast('Workspace paired')
  }else{
    close()
    toast(device.name+' connected')
  }
  celebrate()
}
// Beside a code of the owner's account on a Mac that can share its screen.
function fullControlNote(at){
  if(!at || invite?.accountId!=='owner' || !Number.isInteger(state.assistance?.trustedCount)) return
  const note=document.createElement('p')
  note.textContent='The browser or computer that uses this code gets full control of this Mac, until you stop it or unpair it.'
  at.append(note)
}
let countdownTimer
function updateTimers(){
  clearTimeout(countdownTimer)
  if(!invite && !workspacePanel?.deadline && !state.timers.length) return
  let ticking=false
  const now=Date.now()
  for(const el of $$('[data-deadline]')) {
    const seconds=Math.max(0,Math.ceil((+el.dataset.deadline-now)/1000))
    if(seconds) ticking=true
    const time=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
    if(!time[0]) time.shift()
    const label=seconds?time.map(n=>String(n).padStart(2,'0')).join(':'):'Time’s up'
    if(el.textContent!==label){
      el.textContent=label
      // Hiding a countdown doesn't cancel its alarm.
      const banner=el.closest('[data-banner-key^="timer:"]')
      if(!seconds && banner){
        const stop=banner.querySelector('[data-do=stop-timer]')
        banner.dataset.bannerKey='elapsed:'+stop.dataset.id
        stop.textContent='Remove timer'
      }
    }
  }
  if(workspacePanel?.deadline<=now) signInFailure('This code expired. Sign in again for a new code.')
  if(invite && invite.expires<=now && $('#invitation')) {
    const {workspace,accountId}=invite
    invite=null
    $('#invitation').innerHTML='<p>This code expired.</p>'+(workspace?button('cloud-info','Back to Luma sync','primary'):button('people-pair','Create a new code','primary',accountId))
  }
  if(ticking || invite) countdownTimer=setTimeout(updateTimers,500)
}
// Cache only the data a mounted region displays. Background samples, catalogs
// and unrelated conversations must not tear down focused controls.
const sections=new Map()
function changed(key,fields){
  const next=JSON.stringify(fields)
  if(sections.get(key)===next) return false
  sections.set(key,next)
  return true
}
function renderConnection(){
  if(!changed('privacy',online?[true,withAI(),state.intelligence]:[false])) return
  const button=$('#privacy')
  const ai=online && withAI()
  const status=!online?'Disconnected':ai?providerBadge(state.intelligence):'Set up Chat'
  const symbol=!online?'WifiOff':ai && state.intelligence?.local===false?'Globe':'ShieldCheck'
  button.classList.toggle('offline',!online)
  button.title=online && ai?state.intelligence?.name||status:status
  button.querySelector('svg').outerHTML=icon(symbol)
  $('#privacy-status').textContent=status
}
let updateOverview
let methodsVersion=0
async function renderAccountMethods(){
  const panel=$('#passport-settings')
  const cloud=state.cloud
  const visible=view==='account' && cloud?.signedIn===true && ownerRow({})
  if(!panel || !changed('account-methods',[visible,cloud?.machineId,cloud?.email,cloud?.methods,cloud?.profileUpdated])) return
  const version=++methodsVersion
  panel.hidden=!visible
  const list=panel.querySelector('ul')
  if(!visible){
    list.replaceChildren()
    return
  }
  list.setAttribute('aria-busy','true')
  panel.querySelector('.method-update span').textContent=cloud.methods && cloud.profileUpdated ?
    'Checked '+new Date(cloud.profileUpdated).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):
    'Confirm your account in your browser to check the status.'
  try{
    const {showMethods}=await import('./account-methods.js')
    if(version===methodsVersion) showMethods(panel,cloud.methods??null,cloud.profileUpdated?'Unavailable':'Not checked')
  }catch{
    if(version!==methodsVersion) return
    list.textContent='Reload to view sign-in methods.'
    list.setAttribute('aria-busy','false')
  }
}
function renderRail(waiting,attention){
  sidebarStorage(!!engineShell?.on('storage'))
  const hasSync=!!state.cloud && ownerRow({})
  if(changed('workspace-link',[hasSync,state.cloud?.signedIn,state.cloud?.paired,state.cloud?.email,state.cloud?.machineId,state.cloud?.name,state.account?.name,state.profile?.name])){
    const entry=$('#workspace-link')
    const signedIn=state.cloud?.signedIn===true
    $('#account-status').textContent=signedIn?(state.cloud.paired?'Signed in · Paired':'Signed in'):'Local account'
    $('#account-identity').textContent=(signedIn && state.cloud.email) || state.account?.name || 'Luma'
    const displayName=signedIn && state.cloud.name!==state.cloud.email && state.cloud.name
    profileName(displayName || state.profile?.name || state.account?.name || (signedIn && state.cloud.email) || 'Account',
      signedIn && state.cloud.email,$('#account-status').textContent)
    $('#local-badge').hidden=$('#account-signin').hidden=!hasSync || signedIn
    $('#signout').hidden=$('#desktop-signout-note').hidden=!hasSync || !signedIn || !state.cloud.machineId
    entry.hidden=!hasSync
    entry.querySelector('span').textContent=signedIn && state.cloud.paired?'Manage Luma sync':'Connect to portal'
    entry.dataset.do=signedIn && state.cloud.paired?'cloud-info':'cloud-sign-in'
  }
  renderAccountMethods()
  if(changed('devices',[state.devices,state.linkedMac?.accountName,state.linkedMac?.online])){
    const list=$('#devices')
    list.replaceChildren(...machines(state).map(device=>{
      const button=sidebarMachine(device)
      button.dataset.do='device'
      return button
    }))
    if(state.linkedMac) list.insertAdjacentHTML('beforeend',`<button data-do="link-open">${icon('Link2')}<span class="cut">${esc(state.linkedMac.accountName)} · Linked</span>${presence(state.linkedMac)}</button>`)
  }
  const count=String(waiting+attention.length+linkedPending()||'')
  if($('#count').textContent!==count) $('#count').textContent=count
  if(changed('nav',view)){
    const child=['activity','install'].includes(view)
    selectSidebarPage(view)
    $('#settings-index').hidden=view!=='settings'
    $('#settings-permissions').hidden=!handlers?.lumaPermissions
    $('#workspace-account').hidden=view!=='account'
    if(view==='account') $('#workspace-account').scrollTop=0
    content.hidden=view==='settings'||view==='account'
    $('#workspace>.settings-back').hidden=!child
    if(view==='settings') $('#settings-index').scrollTop=0
  }
}
function renderControls(){
  uploads.sync(canUseAgent() && state.agent.chatProviders===true && state.agent.lumaAgent===true,'')
  const d=targetDevice(target)
  if(!d) return
  if(!changed('controls',[view,state.devices,target,input.dataset.reviewTarget,canUseAgent(),state.profile.name,new Date().getHours()])) return
  if(input.placeholder!=='Ask Luma…') input.placeholder='Ask Luma…'
  $('#target').innerHTML=input.dataset.reviewTarget?icon('CircleAlert')+'<span class="cut">Choose device</span>'+icon('ChevronDown'):
    deviceIcon(d)+`<span class="cut">${deviceName(d.id)}</span>`+(!d.online?presence(d):'')+icon('ChevronDown')
  const menu=$('#target-menu')
  const menuFocus=menu.contains(document.activeElement)?document.activeElement.dataset:null
  menu.innerHTML='<div class="side-heading" aria-hidden="true">Run on</div>'+machines(state).map(dst=>
    `<button role="menuitemradio" aria-checked="${dst.id===target}" tabindex="-1" data-do="select" data-id="${esc(dst.id)}">${deviceIcon(dst)}<span class="cut">${deviceName(dst.id)}</span>${presence(dst)}${dst.id===target?icon('Check','icon-check'):''}</button>`).join('')+
    '<button role="menuitem" tabindex="-1" data-do="dest-edit">'+icon('Settings')+'Saved destinations</button><button role="menuitem" tabindex="-1" data-do="pair">'+icon('Plus')+'Add a computer</button>'
  if(menuFocus){
    const same=$$('#target-menu button').find(b=>b.dataset.do===menuFocus.do && b.dataset.id===menuFocus.id)
    ;(same||menu.querySelector('button'))?.focus({preventScroll:true})
  }
  const hour=new Date().getHours()
  const first=state.profile.name?.split(' ')[0]?.slice(0,25)
  $('#greeting').textContent='Good '+(hour<12?'morning':hour<18?'afternoon':'evening')+(first?', '+first:'')
  updateSubmit()
}
const approving=new Set()
let outboundReview
function canReview(job){
  if(!online || state.self!=='mac' || !state.account?.id || job?.canReview!==true ||
    job.from!=='mac' || job.target==='mac' || job.status!=='pending' || job.approvedUntil || approving.has(job.id) ||
    typeof job.value!=='string' || !job.value || !Object.hasOwn(actions,job.action) || job.action==='shortcut') return false
  const device=targetDevice(job.target)
  return device?.online===true && !device.shared && device.accountId===state.account.id &&
    device.capabilities.includes(job.action)
}
const jobElement=id=>$$('#content .job[data-job]').find(node=>node.dataset.job===id)
const valueTitle=action=>'Exact value'+(action==='timer'?' in seconds':action==='volume'?' in percent':'')
const releaseJob=job=>job.target===state.self
  ?api('jobs/'+encodeURIComponent(job.id)+'/resolve',{status:'running'})
  :api('jobs/'+encodeURIComponent(job.id)+'/approve',{},AbortSignal.timeout(15000))
function reviewOutbound(id){
  const find=()=>state.jobs.find(j=>j.id===id)
  const job=find()
  if(!canReview(job)) return toast('This request is no longer available to review here.')
  const scope=scopeOf(state)
  const device=targetDevice(job.target)
  const matches=()=>{
    const next=find(),destination=targetDevice(job.target)
    return canReview(next) && next.target===job.target && next.createdAt===job.createdAt &&
      next.action===job.action && next.value===job.value && next.summary===job.summary &&
      destination.name===device.name && destination.platform===device.platform
  }
  const grant=false
  modal('Review request',`<section id="outbound-review">
    <div class="outbound-target">${deviceIcon(device)}<div>Destination<bdi>${esc(device.name)}</bdi></div></div>
    <div class="outbound-label">Action</div>
    <div class="outbound-action">${tile(job.action)}<div><b>${actions[job.action][2]}</b><div dir="auto">${esc(job.summary)}</div></div></div>
    <div class="outbound-label" id="outbound-label">${valueTitle(job.action)}</div>
    <pre id="outbound-value" dir="auto" tabindex="0" aria-labelledby="outbound-label"></pre>
    <p id="outbound-hint" role="status">${grant?'For this chat only · '+esc(grant):'The destination can run this once without another prompt. Wait for its receipt to confirm it ran.'}</p>
    <div class="row" data-actions><button type="button" class="btn primary" id="outbound-confirm" aria-describedby="outbound-hint">
      <span>${grant?'Approve once':'Approve &amp; run on <bdi>'+esc(device.name)+'</bdi>'}</span></button>
      ${grant?'<button type="button" class="btn" id="outbound-chat" aria-describedby="outbound-hint">Approve for this chat</button>':''}
      ${button('close','Back')}</div>
  </section>`,'medium')
  // Setting the text node directly preserves CRLF and leading newlines too.
  $('#outbound-value').textContent=job.value
  const confirm=$('#outbound-confirm'),hint=$('#outbound-hint'),back=$('#dialog [data-do=close].btn')
  let sent=false,stale=false
  const mounted=()=>outboundReview?.validate===validate && dialog.open && confirm.isConnected
  function invalidate(message){
    stale=true
    confirm.disabled=true
    confirm.textContent='Approval unavailable'
    hint.textContent=message
    if(document.activeElement===document.body) back.focus({preventScroll:true})
    return false
  }
  function validate(){
    if(!mounted()) return false
    if(scope!==scopeOf(state)){
      close(false)
      toast('Your account changed. Reopen the request to review it.')
      return false
    }
    if(stale) return false
    if(sent) return true
    if(!online) return invalidate('Disconnected. Reopen this review after reconnecting.')
    return matches() || invalidate('The request or destination changed. Close and review its latest status.')
  }
  outboundReview={id,validate}
  async function submit(){
    if(confirm.disabled || !validate()) return
    if(document.activeElement===confirm) back.focus({preventScroll:true})
    confirm.disabled=true
    confirm.textContent='Checking request…'
    hint.textContent='Checking the latest request and device access…'
    // A dismissal, failed read, or change in either party cancels this check.
    await refresh(true)
    if(!validate()) return
    sent=true
    approving.add(id)
    confirm.textContent='Sending approval…'
    hint.textContent='Sending this approval once. Closing this window won’t cancel it.'
    back.textContent='Close'
    render()
    let problem
    try{
      await releaseJob(job)
    }catch(error){
      problem=error.status && error.status<500?error.message:
        'Couldn’t confirm delivery. Check the destination before approving again.'
    }
    await refresh(true)
    approving.delete(id)
    render()
    if(!mounted()) return
    if(problem) return invalidate(problem)
    close()
    const latest=find()
    toast(latest?.status==='pending' && latest.approvedUntil>Date.now()?
      'Approved. Waiting for the device receipt.':'Approval sent. Check the latest status.')
  }
  confirm.onclick=()=>submit()
}
function jobCard(job){
  if(!job) return '<p class="meta">Receipt no longer available.</p>'
  const [symbol,status]=badges[job.status]
  const origin=job.fromDeviceName && job.from!=='mac'?esc(job.fromAccountName+' · '+job.fromDeviceName):deviceName(job.from)
  const route=job.from===job.target?deviceName(job.target):origin+' → '+deviceName(job.target)
  const approval=job.status==='pending' && job.target==='mac'
  // Keep legacy job review available for ordinary requests. A stale Agent
  // proposal must not turn back into an unguarded local Run button here.
  const sending=approving.has(job.id),review=canReview(job)
  const reviewButton=review?`<button class="btn primary" aria-haspopup="dialog" data-do="review-outbound" data-id="${esc(job.id)}">
    ${icon('ShieldCheck')}<span>Review on <bdi>${deviceName(job.target)}</bdi></span></button>`:''
  const controls=approval && !sending?
    button('run','Approve & run','primary',job.id)+button('decline','Decline','',job.id):
    job.status==='pending' && job.from==='mac' && !sending?reviewButton+button('cancel','Cancel request','',job.id):
    ''
  const hint=job.approvedUntil>Date.now()?'Approved. Waiting for a receipt from the destination.':
    sending?'Sending approval…':review?'Review here or on the destination.':'Open Luma on the destination to review this request.'
  return `<article class="job" data-job="${esc(job.id)}" tabindex="-1"><div class="job-head">${tile(job.action)}<div class="meta">${route}<br>${when(job.createdAt)}</div>
    <span class="status ${job.status}">${icon(symbol)}${status}</span></div><h3 dir="auto">${esc(job.summary)}</h3>
    ${job.result?'<div class="result">'+esc(job.result)+'</div>':''}
    ${approval && job.action==='shortcut'?'<div class="result">Review the named shortcut before running. It can perform multiple actions.</div>':''}
    ${false && !sending && job.status==='pending' && !job.approvedUntil?'<div class="result">Check the current request and device access in History.</div>':
      !approval && job.status==='pending'?`<div class="result">${hint}</div>`:''}
    ${controls?'<div class="row">'+controls+'</div>':''}</article>`
}
function listTitle(title,action=''){
  return `<div class="list-title"><h2>${title}</h2>${action}</div>`
}
// The machine picker is local to this view. Changing it must never send a
// command, request a screen or change a conversation's destination.
let advancedMachine='mac'
const desktopMachines=()=>state.devices.filter(d=>['macos','linux','windows'].includes(d.platform))
function advancedAccess(machine=advancedMachine){
  const device=desktopMachines().find(d=>d.id===machine)
  const own=ownerRow({}) && state.account.role==='owner' && device && !device.shared && device.accountId===state.account.id
  const reachable=online && device?.online && state.pool?.machines?.some(m=>m.id===machine && m.status!=='offline')
  const local=machine==='mac'
  const inspect=own && reachable && pool.canInspect()
  const screen=own && reachable && !local && screenFor(state.assistance,machine)?.canRequest===true &&
    !state.assistance?.session
  return {device,own,reachable,local,inspect,screen}
}
function advanced(){
  const {device,own,reachable,local,inspect,screen}=advancedAccess()
  const supported=['macos','linux'].includes(device?.platform)
  const status=!online?'Reconnect to the coordinator to check sessions.':
    !device?'The previous machine is unavailable. Choose another machine.':
    !own?'Only the owner can check sessions on their own machines.':
    !reachable?'This machine is offline. Reconnect it and try again.':
    !supported?'Choose a Mac or Linux computer to use tmux.':
    inspect?'':!local && screenFor(state.assistance,advancedMachine)?.inventoryV1?
      (screen && screenFor(state.assistance,advancedMachine)?.trusted===true?'Connect to the desktop to check sessions.':
        screen?'Request screen access for this session or enable linked tmux access in Constellation on that computer.':
        'Waiting for a compatible screen session on this machine.'):
    local?'Session information is unavailable on this computer.':'On this computer, open Constellation and enable linked tmux access.'
  return libraryHeader('advanced').outerHTML+`<section class="advanced-tools">
    <label for="advanced-machine">Machine</label>
    <select id="advanced-machine" aria-describedby="advanced-status">${device?'':'<option value="" selected disabled>Choose a machine</option>'}
      ${desktopMachines().map(d=>`<option value="${esc(d.id)}" ${d===device?'selected':''}>${deviceName(d.id)} · ${d.id==='mac'?'Coordinator':d.platform==='macos'?'Mac':d.platform==='linux'?'Linux':'Windows'}${d.online?'':' · Offline'}</option>`).join('')}
    </select>
    ${device && own && reachable?'<div id="advanced-sharing" class="desktop-card"></div>':''}
    <details id="advanced-tmux" class="advanced-tmux" data-key="advanced-tmux">
      <summary><h2>tmux sessions</h2></summary>
      <p id="advanced-status" role="status" ${status?'':'hidden'}>${status}</p>
      <div id="advanced-sessions"></div>
    </details></section>`
}
function syncAdvancedSessions(){
  if(view!=='advanced') return
  const host=$('#advanced-sessions')
  if($('#advanced-tmux').open) void pool.inspect(host)
  else{
    pool.dismissInventory()
    if(host.hasChildNodes()) host.replaceChildren()
  }
}
function hostShareScope(access){
  if(view!=='desktops' && !remotes.showing('desktops') && (view!=='advanced' || advancedMachine!=='mac')) return
  const {own,reachable}=access??advancedAccess("mac"),{assistance:a,cloud}=state
  if(own && reachable && !a?.session && (a?.hostAvailable??a?.available) &&
    a?.accounts?.includes(state.account.id) && cloud?.enabled && cloud.paired)
    return JSON.stringify([scopeOf(state),cloud.machineId])
}
// Keep this card separate from the mounted terminal. Incoming requests,
// access changes and trusted connections must not replace its input field.
window.addEventListener('lumaMacDisplayChange',refreshDisplaySettings)
function renderScreenCard(){
  const card=$('#advanced-sharing')
  if(!card) return
  const access=advancedAccess(),{device,local,screen}=access,a=state.assistance
  const s=assist.sessionFor(device.id)
  let status,actions=''
  if(s){
    status=local?s.active?'Sharing with '+s.name:s.connecting?'Connecting to '+s.name:s.name+' requests screen control.':
      s.active?'You’re viewing this screen.':s.permissionRequired?'Waiting for Mac permissions.':
      s.connecting?'Connecting to the desktop…':'Waiting for approval on this computer.'
    if(local && !s.active && !s.connecting) actions=button('assist-review','Review request','primary',s.id)
    if(!local && s.active) actions=button('assist-view','View screen','primary',s.id)
    actions+=button('assist-stop',s.active?'Stop sharing':local && !s.connecting?'Decline':'Cancel request','danger',s.id)
  }else if(a?.session){
    status='Finish the current screen session before starting another.'
  }else if(!local){
    const access=screenFor(a,device.id),blocked=desktopBlocked(access?.blocked)
    const trusted=screen && access?.trusted===true
    status=blocked || (trusted?'Full control · Connect without another approval.':
      screen?'Either person can stop sharing.':'Screen control is unavailable. Check linked screen requests in Constellation on that computer.')
    if(screen && !blocked) actions=button('advanced-screen',trusted?'Connect':'Request control','primary',device.id)
  }else if(!(a?.hostAvailable??a?.available)){
    status='Screen sharing is unavailable on this computer. Check the installed Luma app and its screen permissions.'
    if(handlers?.lumaPermissions) actions=button('mac-permissions','Mac permissions…','primary')
  }else{
    const allowed=a.accounts?.includes(state.account.id)
    if(!allowed){
      status='Screen requests are off for your paired devices.'
      actions=button('assist-access','Set up screen access','primary',state.account.id)
    }else{
      const paired=hostShareScope(access)
      status=paired?'View and control this screen from your paired workspace on another device.':
        'Request this screen from a paired device, or connect your web workspace.'
      if(paired) actions=button('share-screen',icon('QrCode')+'Share this screen','primary')
      else if(state.cloud) actions=button('cloud-info','Connect workspace','primary')
      actions+=button('assist-access','Manage access','soft',state.account.id)
    }
    if(a.upstream && (a.upstream.enabled || state.linkedMac?.online))
      actions+=button('assist-upstream','Manage access','soft')
  }
  if(!changed('screen-card',[device.id,device.platform,status,actions]) && card.childElementCount) return
  const guideOpen=card.querySelector('.desktop-guide')?.open
  card.innerHTML=`<div class="screen-info"><h2>Screen sharing</h2><p class="meta" role="status">${esc(status)}</p></div>
    ${actions?`<div class="screen-actions">${actions}</div>`:''}
    <div class="screen-help">${desktopGuide(device.platform,local)}</div>`
  if(guideOpen) card.querySelector('.desktop-guide').open=true
}
async function shareScreen(){
  const scope=hostShareScope()
  if(!scope) return toast('Check screen access and your paired workspace first.')
  const name=advancedAccess("mac").device.name
  modal('Share this screen',`<p>Scan on another device and sign in to your paired workspace.</p>
    <div id="screen-qr" role="status">Preparing link…</div>
    <p>In <b>Remotes → Desktops</b>, find ${state.pool.configured?'<b>'+esc(name)+'</b>':'the coordinator'} and choose <b>Connect</b> or <b>Request control</b>. Review any request here.</p>
    <p class="meta">The link opens Desktops. It doesn’t grant access or start sharing.</p>`)
  const panel=$('#screen-qr')
  const current=()=>dialog.open && panel.isConnected && scope===hostShareScope()
  try{
    const {url,qr}=await api('browser/screen-qr')
    if(!current()) return
    panel.innerHTML=`<img class="qr" alt="Open Desktops in the web workspace" src="${esc(qr)}">
      <div class="center"><p>${esc(url)}</p><button type="button" class="btn soft">${icon('Copy')}Copy link</button></div>`
    panel.querySelector('button').onclick=()=>copy(url,current).catch(e=>{if(current()) $('#modal-error').textContent=e.message})
  }catch{
    if(current()) panel.textContent='Open your linked web workspace on the other device.'
  }
}
async function openScreenControls(id,trustedOnly=false){
  const fromChat=remotes.showing('desktops')
  const chosen=fromChat || view==='desktops'?id!==state.self && advancedAccess(id).screen:view==='pool'?online && id!==state.self && id!=='mac' && targetDevice(id)?.online &&
    screenFor(state.assistance,id)?.canRequest && !state.assistance.session:
    view==='advanced' && id===advancedMachine && advancedAccess().screen
  if(!chosen) return toast('Review the selected machine and screen access first.')
  if(assist.taskActive) return toast('Finish the screen task first.')
  // Preserve the draft. Never redirect it to another machine.
  if(fromChat){
    if(target!==id && (input.value || uploads.pending || input.dataset.reviewTarget))
      return toast('Send or clear your draft before you switch computers.')
  }else startBlankChat(screenDraft)
  target=id
  renderControls()
  const fromPool=view==='pool',thread=screenChatID
  await assist.command(trustedOnly?'assist-connect-trusted':'assist-request')
  if(fromPool && view==='pool' && screenChatID===thread && target===id &&
     state.assistance?.session?.target===id && !state.assistance.session.hosting) navigate('home')
}
function activityPage(){
  return libraryHeader('activity').outerHTML+`
    <div id="activity-problem"></div>
    <div id="work-panel"></div>
    <div id="scheduled-work"></div>
    <div id="activity-goals"></div>
    <div id="scheduled-next"></div>
    <div class="heading">Device requests</div>
    <div class="list" id="activity-requests"></div>
    <div class="heading">Recent activity</div>
    <div class="list" id="activity-history"></div>`
}
function updateActivityList(list,entries,placeholder){
  if(!entries.length){
    if(!list.firstElementChild || list.firstElementChild.matches('.job')) list.innerHTML=placeholder
    return
  }
  const keep=new Set(entries.map(row=>row.node))
  for(const child of [...list.children]) if(!keep.has(child)) child.remove()
  if(!list.firstElementChild){
    list.innerHTML=entries.map(row=>row.markup).join('')
    entries.forEach((row,i)=>{row.node=list.children[i]})
    return
  }
  entries.forEach((row,i)=>{
    const at=list.children[i]
    if(!row.node){
      if(at) at.insertAdjacentHTML('beforebegin',row.markup)
      else list.insertAdjacentHTML('beforeend',row.markup)
      row.node=list.children[i]
    }else if(row.node!==at) list.insertBefore(row.node,at||null)
  })
}
let mountedActivity
function activityPatch(replace){
  const prior=replace?null:mountedActivity
  const {live,next}=schedules.agenda()
  const sections={
    'activity-problem':state.lanProblem?'<div class="error">'+esc(state.lanProblem)+'</div>':'',
    'work-panel':liveSessions({state,history:[],esc,icon,online,busy:()=>false}),
    'scheduled-work':live,'activity-goals':'','scheduled-next':next
  }
  const updates=Object.keys(sections).filter(key=>prior?.sections[key]!==sections[key])
  const rows=new Map(),requests=[],history=[]
  let updateJobs=prior?.rows.size!==state.jobs.length
  for(const job of state.jobs){
    const list=job.status==='pending'||job.status==='running'?requests:history
    const priorRow=prior?.rows.get(job.id)
    // Never reuse a stale Approve or Schedule button when a device goes
    // offline, sharing changes, or an approval expires between snapshots.
    const key=JSON.stringify([job,deviceName(job.from),deviceName(job.target),!!targetDevice(job.target),
      canReview(job),approving.has(job.id),job.approvedUntil>Date.now()])
    const node=priorRow?.key===key?priorRow.node:null
    if(!node || priorRow.index!==list.length) updateJobs=true
    const row={key,node,index:list.length,markup:node?null:jobCard(job)}
    rows.set(job.id,row)
    list.push(row)
  }
  if(!updates.length && !updateJobs) return
  return ()=>{
    if(!prior){content.innerHTML=activityPage();media.prune()}
    for(const key of updates) document.getElementById(key).innerHTML=sections[key]
    if(updateJobs){
      updateActivityList($('#activity-requests'),requests,'<div class="meta">No pending device requests.</div>')
      updateActivityList($('#activity-history'),history,empty('History','No finished actions yet','Receipts for requests on this machine will appear here.'))
      for(const row of rows.values()) row.markup=null
    }
    mountedActivity={scope:scopeOf(state),sections,rows}
  }
}
function withAI(){return state.canThink && (state.intelligence?.enabled ?? state.profile.intelligence)}
const ownerRow=(s,data=state)=>belongsToOwner(s,data)
const needsInput=()=>waitingChats({state,history:[],online})
function openWaiting({id}){
  navigate('chat',id)
}
let beamPage,updateDesktops,requestingDesktop,browserPage
async function desktopQueueAction(session,op,chatId,before){
  if(!online || state.assistance?.session?.id!==session.id) return
  try{await api('assist',{op,id:session.id,target:session.target,chatId,...(before?{before}:{})})}
  catch(error){toast(error.message)}
  finally{void refresh(true)}
}
// A card that a draft holds back says why (plan 04, Blocked navigation).
function heldDesktop(id,card){
  return machineWork?machineWork.heldCard(card,remotes.showing('desktops') && reviewTarget()!==id && !!(input.value || uploads.pending)):card
}
// This Mac opens from its own card: one screens.control, with no session and no picture (Contract 3D).
function localDesktop(a,card){
  if(!machineWork) return card
  const said=thisMac && thisMac.view===view?thisMac:null
  return machineWork.localCard(card,{online:card.online,busy:!!(card.session || a?.session),system:!!(a?.hostAvailable??a?.available),
    grant:!!a?.accounts?.includes(state.account.id),said,pending:openingMac,
    permissions:handlers?.lumaPermissions?()=>handlers.lumaPermissions.postMessage('open'):undefined,
    async open(){
      if(openingMac) return
      const at={view}
      openingMac=true
      render()
      try{thisMac={...at,...await machineWork.openDesktop(engineShell.shell)}}
      finally{openingMac=false;render()}
    },
    back(){
      thisMac=null
      if(remotes.showing('desktops')) remotes.close()
      else history.back()
    }})
}
function desktopCards(){
  const a=state.assistance
  if(!ownerRow({}) || state.account.role!=='owner') return []
  return desktopMachines().filter(d=>!d.shared && d.accountId===state.account.id).map(d=>{
    const access=advancedAccess(d.id)
    const device={...d,online:!!(online && d.online)}
    const session=assist.sessionFor(d.id)
    if(!access.local) return heldDesktop(d.id,desktopControl(device,{
      session,queueAction:desktopQueueAction,chatTitle:()=>undefined,ready:!requestingDesktop && (!remotes.showing('desktops') || reviewTarget()===d.id ||
        !(input.value || uploads.pending || input.dataset.reviewTarget)),
      available:access.screen,occupied:!!a?.session,
      trusted:screenFor(a,d.id)?.trusted,blocked:desktopBlocked(screenFor(a,d.id)?.blocked),
      pending:requestingDesktop===d.id,
      async request(trustedOnly){
        if(requestingDesktop) return
        requestingDesktop=d.id
        render()
        try{await openScreenControls(d.id,trustedOnly)}
        catch(error){toast(error.message)}
        finally{requestingDesktop=null;render()}
      },
      view:id=>assist.command('assist-view',id),
      stop:id=>assist.command('assist-stop',id).catch(e=>toast(e.message))
    }))
    const actions=[]
    const add=(action,text,id='',kind='primary')=>actions.push({key:action+'-'+id,text,kind,
      run:()=>command(action,id).catch(e=>toast(e.message))})
    let message
    if(session){
      message=session.active?'Sharing with '+session.name:session.connecting?'Connecting to '+session.name:session.name+' requests screen control.'
      if(!session.active && !session.connecting) add('assist-review','Review request',session.id)
      add('assist-stop',session.active?'Stop sharing':!session.connecting?'Decline':'Cancel request',session.id,'danger')
    }else if(a?.session) message='Another screen session is in progress.'
    else if(!device.online || !(a?.hostAvailable??a?.available)){
      message='Screen sharing is unavailable. Check the installed app and screen permissions.'
      if(handlers?.lumaPermissions) add('mac-permissions','Mac permissions…')
    }else if(handlers?.lumaPermissions && Number.isInteger(a.trustedCount)){
      message=a.trustedCount?'Full control · '+a.trustedCount+' trusted '+(a.trustedCount===1?'pairing':'pairings')+'.':
        'Each pairing of your own has full control from the start.'
      add('mac-full-control','Manage full control')
      if(hostShareScope(access)) add('share-screen','Share this screen','','soft')
      add('assist-access',a.accounts?.includes(state.account.id)?'Manage requests':'Ask each time',state.account.id,'soft')
    }else if(!a.accounts?.includes(state.account.id)){
      message='Screen requests are off for your paired devices.'
      add('assist-access','Set up screen access',state.account.id)
    }else{
      message='Request this screen from another paired device.'
      if(hostShareScope(access)) add('share-screen','Share this screen')
      else if(state.cloud) add('cloud-info','Connect workspace')
      add('assist-access','Manage access',state.account.id,'soft')
    }
    return localDesktop(a,{...device,local:true,message,actions,session,queueAction:desktopQueueAction,chatTitle:()=>undefined})
  })
}
// The pages of v1 stand in the place of the pages of before (Contract 6.3).
function stoppedNote(){
  const note=document.createElement('p')
  note.className='luma-empty'
  note.setAttribute('role','alert')
  note.textContent=stoppedSentence
  return note
}
let homeNotice,aiLine,homeChats=[],homeRead=0
async function readHomeChats(){
  const version=++homeRead,client=engineShell?.shell.engine
  if(!client) return
  try{
    const {items}=await client.call('chats.list',{limit:50})
    if(version!==homeRead) return
    homeChats=items.map(c=>({id:c.id,title:c.title,time:c.at,archived:c.archived,
      input:c.state==='waiting' || c.state==='attention'?'Your turn':undefined,phase:c.state==='running'?'running':undefined}))
    if(view==='overview') render()
  }catch{}
}
function pagePatch(){
  if(view!=='beams' && beamPage){beamPage.stop();beamPage=null}
  if(view!=='desktops') updateDesktops=null
  if(view!=='browsers' && browserPage){browserPage.dispose();browserPage=null}
  if(view!=='universes') universeAsk=null
  if(view!=='activity') mountedActivity=null
  if(view!=='overview') updateOverview=null
  // The line about the AI that was found stands above the message box, which Home has and the overview has not.
  aiLine?.stand(view==='home')
  $('#home-call').hidden=!chats?.on()
  if(engineShell && !aiLine && view==='home') void import('./ai-choice.js').then(({aiHomeLine})=>{
    if(aiLine) return
    aiLine=aiHomeLine(engineShell.shell)
    aiLine.stand(view==='home')
    $('#chat-remote-tools').before(aiLine.element)
  })
  const page=pageOf(view,state.engine,engineShell?{...pages,...window.lumaPages}:{})
  const product=page==='stopped'?null:page
  const mounts=!!product && engineShell.on(product.class)
  // A product reads its place while its nodes still stand in the page, so it is parked before anything draws.
  if(enginePage && (!mounts || enginePage!==view)){engineShell.park(enginePage);enginePage=undefined}
  if(mounts){
    const seed=seeds.seed(view,enginePage!==view),name=enginePage=view
    sections.delete('page')
    // The pages of chats get their chat and the outbox, and the browser's list is handed over in the background
    // once one of them stands.
    // Universes get what a link or an opener asked for and the graphs, Storage the takes of this device.
    const own=entries.entrySeed(name,{go:universeAsk??universeNodePathId(location.pathname),graphs,
      takes:entries.deviceTakes({state:()=>state,scope:()=>scopeOf(state)}),files:clipFiles})
    const given=name==='notes'?{references,recordingKey:null,id:seed?.id??null}:name==='usage'?{chat:usageChat}:own!==undefined?own:chats?.seed(name)??seed
    return ()=>{
      const host=name==='clipboard'?clipPlace():content
      if(!host) return engineShell.park(name)
      void engineShell.mount(name,host,product.load,given).then(made=>{if(made && (name==='chat' || name==='chats')) chats?.stood()})
    }
  }
  const names=state.devices.map(d=>[d.id,d.name,d.shared,d.accountName])
  if(page==='stopped'){
    if(changed('page',[view,'stopped'])) return ()=>content.replaceChildren(stoppedNote())
    return
  }
  let data
  switch(view){
    case 'activity': data=scopeOf(state);break
    case 'overview':case 'desktops':case 'beams': data=scopeOf(state);break
    case 'browsers': data=[scopeOf(state),!!pageDoors && owns()];break
    case 'advanced': data=advanced();break
    case 'pool': data=[state.pool,state.devices,state.assistance?.targets,!!state.assistance?.session,online,scopeOf(state)];break
  }
  const replace=changed('page',[view,data])
  if(view==='install' && replace) return ()=>{
    media.prune()
    content.innerHTML='<div id="install-page"><div class="luma-skeleton page-load cards-load" role="status" aria-label="Loading downloads"></div></div>'
    const host=$('#install-page')
    import('/install-page.js').then(async({installPage,styles})=>{
      await sheets(document,styles)
      if(host.isConnected) installPage(host,{privateAccess:true,pool:()=>navigate('pool'),beams:()=>navigate('beams')})
    }).catch(()=>{host.textContent='Could not load the installer. Reload Luma to try again.'})
  }
  if(view==='pool'){
    // Capacity updates should leave focused member controls in place.
    const mount=!content.querySelector('#pool-members')
    const accessChanged=changed('members',[state.account,state.accounts,names,state.managedDevices,state.shares,state.addresses,
      state.webOrigin,state.linkedMac,state.cloud?.enabled,state.cloud?.signedIn,state.cloud?.paired,state.cloud?.email,
      state.assistance?.available,state.assistance?.hostAvailable,
      state.assistance?.upstream,state.assistance?.accounts,state.assistance?.trustedCount])
    if(!replace && !mount && !accessChanged) return
    return ()=>{
      if(mount) content.innerHTML='<div id="pool-machines"></div><section id="pool-members" aria-label="People"></section>'
      if(mount || replace){
        const board=$('#pool-machines')
        const template=document.createElement('template')
        template.innerHTML=pool.render(connections.moveEntry())
        const current=board.querySelector('[data-constellation]')
        const next=template.content.querySelector('[data-constellation]')
        if(current && next){
          // Keep keyboard focus and selection through capacity updates.
          while(current.nextSibling) current.nextSibling.remove()
          while(next.nextSibling) current.parentElement.append(next.nextSibling)
        }else board.replaceChildren(template.content)
      }
      chartView($('#pool-machines [data-constellation]'),state)
      if(mount || accessChanged) $('#pool-members').innerHTML=people.render()
      if(mount) media.prune()
    }
  }
  if(view==='beams') return ()=>{
    if(replace && !beamPage){
      content.replaceChildren(document.createElement('section'))
      const host=content.firstChild
      loadingShell(host,{label:'Loading Beams',kind:kindOf('beams')})
      Promise.all([import('/beam-view.js'),remoteStyles()]).then(([{mountBeams,beamSetupPrompt}])=>{
        if(view==='beams' && host.isConnected && !beamPage) beamPage=mountBeams(host,{
          send:beamSend,go:navigate,openChat:id=>navigate('chat',id),machines:()=>state.devices||[],
          async startSetup(target,browser){
            await chats?.send({text:beamSetupPrompt(browser),machine:target==='mac'?null:target,more:false})
          }
        })
      }).catch(()=>{if(host.isConnected) host.textContent='Could not open Beams. Reopen Remotes to try again.'})
    }
  }
  if(view==='browsers'){
    if(replace || !browserPage) return ()=>{
      browserPage?.dispose()
      media.prune()
      content.innerHTML='<section id="browsers"></section>'
      browserPage=browsersPage($('#browsers'),{doors:pageDoors && owns()?pageDoors:null,header:remoteHeader('browsers',null,navigate)})
    }
  }
  if(view==='desktops') return ()=>{
    if(replace || !updateDesktops){
      media.prune()
      content.innerHTML='<section id="desktops"></section>'
      updateDesktops=remoteDesktops($('#desktops'),navigate)
      placeScreen()
      assist.status()
    }
    updateDesktops(desktopCards())
  }
  if(view==='overview') return ()=>{
    if(replace || !updateOverview){
      media.prune()
      updateOverview=workspaceHome(content,{go:page=>navigate(page),create:()=>navigate('new'),openChat:id=>navigate('chat',id),
        openReviews:()=>navigate('chats'),usageChart})
      void readHomeChats()
    }
    updateOverview({state,chats:homeChats,devices:state.devices.filter(d=>d.platform!=='web'),name:state.profile?.name||state.account?.name})
    if(engineShell && !homeNotice) void import('./came-over.js').then(({cameOverNotice})=>{
      homeNotice??=cameOverNotice(engineShell.shell)
      if(view==='overview') content.prepend(homeNotice.element)
    })
    else if(homeNotice && content.firstElementChild!==homeNotice.element) content.prepend(homeNotice.element)
  }
  if(view==='activity') return activityPatch(replace)
  if(!replace) return
  return ()=>{
    content.innerHTML=view==='advanced'?data:''
    media.prune()
  }
}
// At v1 the clipboard of the app is today's page without its rows (Contract 5.22): today's sender and the way to
// the switches of the device stay, and the page of v1 stands in the place of today's list. Null where sharing is
// off: today's page then says so and nothing is mounted.
let clipDrawn
function clipPlace(){
  if(clipDrawn!==content.firstChild || !$('#clip-results')!==!state.clipSync){
    content.innerHTML=media.render()
    clipDrawn=content.firstChild
    content.querySelector('.filter-bar')?.remove()
    $('#clip-summary')?.replaceChildren()
    const more=$('#clip-more')
    if(more) more.hidden=true
  }
  return $('#clip-results')
}
function recoverFocus(node){
  if(!node || node.isConnected || dialog.open) return
  let next
  if(node.dataset.job) next=jobElement(node.dataset.job)
  else if(node.id) next=document.getElementById(node.id)
  else if(node.dataset.do) next=$$('[data-do]').find(el=>el.dataset.do===node.dataset.do &&
    el.dataset.id===node.dataset.id && el.getClientRects().length)
  else if(node.matches('summary')){
    const key=node.parentElement?.dataset.key
    if(key) next=$$('#content details[data-key]').find(el=>el.dataset.key===key)?.querySelector('summary')
  }
  next?.focus({preventScroll:true})
}
let previews
function previewScope(){
  return online && view==='home' && scopeOf(state)
}
$('#preview-open').onclick=async()=>{
  const key=previewScope()
  if(!key) return
  try{
    const {workPreview}=await import('/work-preview.js')
    if(key!==previewScope()) return
    previews??=workPreview({scope:previewScope,
      list:async()=>state.clipSync?state.clips:[],
      read:async(clip,signal)=>{
        const result=await fetch('/v1/clips/'+clip.id,{headers:{Authorization:'Bearer '+token},signal})
        if(!result.ok) throw Error()
        return result.blob()
      }})
    previews.toggle()
  }catch{toast('Could not open the preview. Try reopening Luma.')}
}
const lumaError='That is not available now.'
const assistant=mountConductor({chatFrame:()=>chats,navigate:navigateLuma,screen:()=>assist.appTask(),settings:requestAgentSetup})
async function navigateLuma({page}){
  const dest=({organizer:'notes',machines:'pool',clips:'clipboard'})[page]||page
  if(!online || !ownerRow({}) || !ownerScreens.includes(dest) || overlays.includes(dest) || dialog.open) return
  navigate(dest)
}
const macPermissionHints=new Map([
  ['both','Allow Accessibility and Screen Recording to share and control this Mac.'],
  ['screenRecording','Allow Screen Recording to share this Mac’s display.'],
  ['accessibility','Allow Accessibility for remote clicks and typing.'],
  ['input','Allow input control for remote clicks and typing.'],
  ['helper','Reopen Luma to refresh the helper’s access, then check again.']
])

function permissionWarning(){
  const reason=window.lumaMacPermissionReview
  const hint=handlers?.lumaPermissions && macPermissionHints.get(reason)
  return hint?`<div class="alert mac-permission-warning" data-banner-key="permissions:${reason}" role="status">
    ${icon('ShieldCheck')}<div class="flex"><strong>Check Mac permissions</strong><small>${hint}</small></div>
    <button type="button" data-do="mac-permissions">Review permissions ${icon('ChevronRight')}</button></div>`:''
}

window.addEventListener('lumaMacPermissionChange',()=>{
  if(!handlers?.lumaPermissions || !main.dataset.page) return
  renderAlerts(pending(),needsInput())
  updateTimers()
})

const alerts=$('#alerts'),notifications=bannerStack(alerts)
const waitingBanner=document.createElement('button')
waitingBanner.type='button'
waitingBanner.id='handoff-next'
waitingBanner.className='alert handoff-jump'
waitingBanner.innerHTML=icon('MessageSquareText')+'<span role="status"></span><strong></strong>'+icon('ChevronRight')
const updateWaiting=inputQueue(waitingBanner)
const linkedPending=()=>online && state.linkedMac?.pending||0
function reviewPending(id){
  if(!pending().some(j=>j.id===id)) return toast('This request has changed.')
  navigate('activity')
  if(view!=='activity') return
  const card=jobElement(id)
  card?.focus({preventScroll:true})
  card?.scrollIntoView({block:'center'})
}
function timerBanner({id,endsAt}){
  const elapsed=endsAt<=Date.now()
  return `<div class="alert" data-banner-key="${elapsed?'elapsed':'timer'}:${esc(id)}">
    ${icon('Timer')}<time data-deadline="${esc(endsAt)}"></time><span class="flex"></span>
    <button type="button" data-do="stop-timer" data-id="${esc(id)}">${elapsed?'Remove timer':'Stop timer'}</button></div>`
}
// Once, after the update that gave each of the owner's pairings full control: which have it, and a stop for each.
function controlReview(){
  const held=state.assistance?.controlReview
  if(!held?.length) return ''
  const words=d=>d.name+(d.platform==='web'?' (browser)':'')+(d.paired?', paired '+new Date(d.paired).toLocaleDateString():'')
  const row=d=>'<li><span>'+esc(words(d))+(d.unverified?
    '<small>No full control: this link is not verified. Pair it again.</small></span>':
    '</span>'+button('control-stop','Stop','soft',esc(d.id)))+'</li>'
  return '<strong>These pairings of yours now have full control of this Mac.</strong><ul>'+held.map(row).join('')+
    '</ul>'+button('control-done','Done','soft')
}
// It stands open over the page, not among the notifications that fold behind the bell.
function renderControlReview(){
  const review=controlReview()
  if(!changed('control-review',review)) return
  $('#control-review').innerHTML=review
  $('#control-review').hidden=!review
}
function renderAlerts(waiting,attention){
  const displayed=chats?.opened()?.chat
  const entries=attention.filter(row=>row.chatId!==displayed).map(({chatId:id,turnId:turn,id:handoff,kind})=>({
    key:JSON.stringify([scopeOf(state),id,turn,handoff]),kind,
    open:()=>openWaiting({id})
  }))
  for(const job of view==='activity'?[]:waiting) entries.push({
    key:JSON.stringify([scopeOf(state),job.id]),kind:'device',
    title:job.summary,open:()=>reviewPending(job.id)
  })
  // Only a count crosses from a linked coordinator. Its own Requests page
  // supplies the individual rows and handles review.
  const count=linkedPending()
  if(count){
    const id=state.linkedMac.id
    entries.push({key:JSON.stringify([scopeOf(state),'linked',id]),kind:'linked',count,
      title:count+(count===1?' request':' requests')+' on linked coordinator',open:()=>{
        if(!linkedPending() || state.linkedMac.id!==id) return toast('This request has changed.')
        void go(screenPath('activity',true)).catch(e=>toast(e.message))
      }})
  }
  const work=state.cloud?.signedIn && state.cloud.localWork
  const localPrompt=work && !work.reviewed
    ?`<button type="button" class="alert handoff-jump" data-banner-key="local-work" data-do="cloud-info">
      ${icon('Laptop')}<span>${workCount(work)} on this computer only</span><strong>Review sync</strong>${icon('ChevronRight')}</button>`:''
  const permission=permissionWarning(),warning=view==='pool'?'':pool.warning(target)
  const machine=warning && state.pool.machines.find(m=>m.id===target)
  const pressure=machine && JSON.stringify(['pressure',target,machine.status,[...(machine.pressure||[])].sort()])
  const readingsChanged=changed('pressure-readings',warning)
  if(changed('alerts',[permission,pressure,localPrompt,state.timers])){
    // The queue, note activity and stack controls have their own lifetimes.
    for(const row of alerts.querySelectorAll(':scope > .alert:not(.ne-background)')) if(row!==waitingBanner) row.remove()
    alerts.insertAdjacentHTML('beforeend',permission+warning+localPrompt+state.timers.map(timerBanner).join(''))
    if(warning) alerts.querySelector('.pool-warning').dataset.bannerKey=pressure
  }else if(warning && readingsChanged){
    // Refresh readings without replaying the animation or replacing a focused button.
    const updated=document.createElement('template')
    updated.innerHTML=warning
    alerts.querySelector('.pool-warning .flex').replaceWith(updated.content.querySelector('.flex'))
  }
  updateWaiting(entries)
  if(!entries.length) waitingBanner.remove()
  else if(!waitingBanner.isConnected) alerts.prepend(waitingBanner)
  notifications.sync(workflowScope(state))
}

function render(scroll=false) {
  $('#preview-open').hidden=!previewScope()
  previews?.sync()
  pool.syncInventory()
  if(dialog.open && $('#screen-qr') && !hostShareScope()) close(false)
  const was=main.dataset.page
  const sameActivity=view!=='activity' || mountedActivity?.scope===scopeOf(state)
  const focused=was===view && sameActivity?document.activeElement:null
  engineShell?.update(state)
  const patch=pagePatch()
  const old=patch?content.scrollTop:0
  if(was!==view){
    main.dataset.page=view
    main.dataset.view=view==='home' || view==='chat' && !chats?.opened()?view:'list'
  }
  assist.status()
  placeScreen()
  if(changed('title',view)){
    $('#page').textContent=view==='chat'?chatTitle||'Chat':titles[view]||'New chat'
    $('#page').className='cut'
  }
  renderConnection()
  $('#app').classList.toggle('plain',localStorage.getItem('plain')==='true')
  const waiting=pending(),attention=needsInput()
  chatRefs.refresh()
  renderRail(waiting.length,attention)
  renderControls()
  renderAlerts(waiting,attention)
  renderControlReview()
  const owner=ownerRow({})?scopeOf(state):''
  assistant.sync({scope:owner,agent:state.agent,devices:state.devices,providerRevision:state.agent?.runRevision,
    available:online && canUseAgent() && state.agent.lumaAgent===true,reason:online?'':'Reconnect to use Luma.'})
  if(patch){
    const details=new Map(sameActivity?$$('#content details[data-key]').map(n=>[n.dataset.key,n.open]):[])
    const checked=new Set($$('.approve-steps input:checked').map(n=>n.id))
    if(view!=='pool') engineShell?.park('connected-agents')
    patch()
    for(const checkbox of $$('.approve-steps input')) checkbox.checked=checked.has(checkbox.id)
    for(const d of $$('#content details[data-key]')) if(details.has(d.dataset.key)) d.open=details.get(d.dataset.key)
  }
  if(engineShell) products.peopleAgents(engineShell,{view,engine:state.engine,element:$('#connected-agents')})
  if(view==='advanced'){
    renderScreenCard()
    $('#advanced-tmux').ontoggle=syncAdvancedSessions
    syncAdvancedSessions()
  }
  remotes.sync()
  beamChat.sync()
  if(scroll || !sameActivity) content.scrollTop=0
  else if(patch) content.scrollTop=old
  recoverFocus(focused)
  if(view==='activity' && !dialog.open && focused && document.activeElement===document.body){
    const job=focused.closest('.job[data-job]')?.dataset.job
    if(job) (focused.isConnected && !focused.disabled?focused:jobElement(job))?.focus({preventScroll:true})
  }
  outboundReview?.validate()
  schedules.validate()
  if(was!==view && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    content.animate([{opacity:.4,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],{duration:210,easing:'ease-out'})
  updateTimers()
}
const pairSheets=new Map([['tailscale','link-guide'],['join','link-mac'],['pair','pair']])
async function restoreRoute(){
  const route=parsePage(location.pathname)
  const chat=history.state?.chat
  if(dialog.open) close(false)
  if(chat && chats?.on()) return navigate('chat',chats?.fromRoute(history.state),false)
  const screen=route?.screen||'home'
  if(overlays.includes(screen)){
    navigate('pool',null,false)
    return command(pairSheets.get(screen))
  }
  const id=screen==='universes'?universeNodePathId(location.pathname):screen==='notes'?linkedNote():null
  if(screen==='notes' && id) seeds?.went('notes',id)
  navigate(screen,id,false)
  if(screen==='browsers') writeRoute(screenPath(view),true)
}
window.addEventListener('popstate',()=>{if(online) restoreRoute().catch(e=>toast(e.message))})
function requestAgentSetup(){
  agentSetupQueued=!online
  if(!online) return
  if(!state.agent) return toast('Open Luma intelligence on the coordinator.')
  if(dialog.open && invite) return toast('Finish pairing before setting up Agent.')
  Promise.resolve(openSetupEntry()).catch(e=>toast(e.message))
}
window.addEventListener('lumaAgentSetup',requestAgentSetup)
window.lumaReloadStatus=()=>{
  if(input.value || document.querySelector('dialog[open]')) return 'draft'
  for(const draft of drafts.values()) if(draft.value) return 'draft'
  return 'ready'
}
window.lumaNavigate=screen=>{
  if(screen==='accounts') screen='pool'
  if(!ownerScreens.includes(screen)) return false
  if(dialog.open && invite) return false
  writeRoute(screenPath(screen))
  if(online) restoreRoute().catch(e=>toast(e.message))
  return true
}
function selection(){
  return {value:input.value,screenCommandOrigin,refs:chatRefs.snapshot(),files:uploads.snapshot(),start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,scroll:input.scrollTop}
}
// A mobile drawer stops being a dialog when the layout grows a fixed rail.
// Clear it before restoring the caret or switching back to a narrow window.
const compactRail=matchMedia('(max-width:760px)')
compactRail.addEventListener('change',()=>{
  $('#app').classList.remove('nav-open')
  accountMenu(false)
})
function focusComposer(position){
  if(document.querySelector('dialog[open]') || view!=='home' || $('#app').classList.contains('nav-open')) return
  const range=position||selection()
  if(document.activeElement!==input) input.focus({preventScroll:true})
  if(range.value===input.value){
    if(input.selectionStart!==range.start || input.selectionEnd!==range.end || input.selectionDirection!==range.direction)
      input.setSelectionRange(range.start,range.end,range.direction)
    input.scrollTop=range.scroll
  }
}
function startBlankChat(key){
  screenChatID=crypto.randomUUID()
  assist.changeChat()
  drafts.delete(key)
  uploads.restore()
  chatRefs.restore()
  delete input.dataset.reviewTarget
  input.value=''
  screenCommandOrigin=undefined
}
function restoreFirstDraft(){
  const key=firstDraft(),position=drafts.get(key)
  drafts.delete(key)
  input.value=position?.value||''
  screenCommandOrigin=position?.screenCommandOrigin
  chatRefs.restore(position?.refs)
  uploads.restore(position?.files)
  if(position){
    const valid=targetDevice(position.target)
    target=valid?position.target:'mac'
    if(position.review || !valid) input.dataset.reviewTarget='required'
    else delete input.dataset.reviewTarget
  }
  return position
}
function navigate(next,id,push=true) {
  $('#app').classList.remove('nav-open')
  machinePicker.close()
  let position
  // A first message has no chat ID. Keep it when the user visits a list and goes Back.
  if(view==='home' && (next==='chat'?!!id:!['home','new'].includes(next)))
    drafts.set(firstDraft(),{...selection(),target,review:input.dataset.reviewTarget})
  if(next==='new') {
    startBlankChat(firstDraft())
    // A page may hand a text to the new chat: it stands in the message box, not sent, and in no address.
    if(id?.text) input.value=id.text
    next='home'
  }else if(next==='home' && view!=='home') position=restoreFirstDraft()
  // The chat is the coordinator's, and the page of v1 draws it.
  const opened=next==='chat' && id===undefined?chats?.opened():chats?.open(next==='chat'?id:null)
  if(opened) assist.changeChat()
  // Usage shows the box of the chat that was looked at last, until Home.
  if(opened) usageChat=opened.chat
  else if(next==='home') usageChat=null
  if(next==='chat' && !opened) next='chats'
  if(next==='advanced' && (view!=='advanced' || id)){
    const session=state.assistance?.session
    advancedMachine=id && desktopMachines().some(d=>d.id===id)?id:session?.active && session.hosting===false && session.target===target?target:'mac'
  }
  view=next
  const tail=id && (next==='universes' || next==='notes' && notePathId('/notes/'+id))?'/'+id:''
  if(push) writeRoute(screenPath(next==='chat'?'home':next)+tail,false,next==='chat'?chats.route():null)
  document.title=titles[next]?'Luma · '+titles[next]:'Luma'
  render(true)
  if(view==='advanced' && id && id===advancedMachine) $('#advanced-tmux').open=true
  if(view==='home'){adjust();focusComposer(position)}
}
const nativeSize=CSS.supports('field-sizing','content')
function sizeComposer(){
  if(nativeSize || !input.clientWidth) return
  const top=input.scrollTop
  input.style.height='auto'
  input.style.height=input.scrollHeight+'px'
  if(top) input.scrollTop=top
}
if(!nativeSize){
  let width
  new ResizeObserver(([entry])=>{
    if(width!==entry.contentRect.width){width=entry.contentRect.width;sizeComposer()}
  }).observe(input)
  document.fonts.ready.then(sizeComposer)
}
$('#composer').addEventListener('click',e=>{
  if(!e.target.closest('button,textarea,label,input,select')) focusComposer()
})
function adjust(){
  if(!input.value) screenCommandOrigin=undefined
  chatRefs.refresh()
  sizeComposer()
  updateSubmit()
}
function updateSubmit(){
  $('#send').disabled=!input.value.trim()
}
function celebrate(){
  $('#app').classList.add('celebrate')
  setTimeout(()=>$('#app').classList.remove('celebrate'),1200)
}
// Whether typed words are a step for a screen: a named press on this Mac, or a step for the screen that is viewed.
function screenWords(text,button,share){
  return !!(button && !share && target===state.self && window.webkit?.messageHandlers?.lumaAppTask) ||
    share?.hosting===false && !!(button || /^(?:agent|control mac)\s*:/i.test(text))
}
// Hands a screen step to its review. It answers true where the words are done with: nothing is pressed here.
async function pressOnScreen(text,button,share,{pending,watch}){
  if(button && !share && target===state.self && window.webkit?.messageHandlers?.lumaAppTask){
    if(pending) return toast('Remove attachments before sending a screen command.')
    if(!assistant.reviewLocalClick(text)) return toast('Finish the current task or draft in Work on screen first.')
    return true
  }
  if(share?.hosting===false && (button || /^(?:agent|control mac)\s*:/i.test(text))){
    if(share.target!==target) return toast('Select the shared computer to review a screen action.')
    try{
      if(pending) return toast('Remove attachments before sending a screen command.')
      if(share.active && share.agent && !share.manual && true) watch()
      const message=await assist.chat(button?'Agent: Click “'+button+'”':text)
      if(message) toast(message)
      return assist.reviewing
    }catch(error){toast(error.message)}
  }
}
async function ask(message){
  let text=message.trim()
  if(!text) return
  const share=state.assistance?.session
  if(screenCommandOrigin && (explicitButton(text) || /^(?:agent|control mac)\s*:/i.test(text)) &&
    (share?.id!==screenCommandOrigin.id ||
    share?.target!==screenCommandOrigin.target || share?.hosting!==false))
    return toast('The shared desktop changed. Clear this command and check the screen before trying again.')
  const button=explicitButton(text)
  try{
    const expanded=chatRefs.read().trim()
    if(expanded!==text){
      if(!canUseAgent()) return toast('Set up Luma intelligence to use references.')
      if(button || share?.hosting===false && /^(?:agent|control mac)\s*:/i.test(text))
        return toast('A screen command takes no references.')
      text=expanded
    }
  }catch(e){return toast(e.message)}
  if(input.dataset.reviewTarget || !targetDevice(target)) return
  if(screenWords(text,button,share)){
    const taken=await pressOnScreen(text,button,share,{pending:!!uploads.pending,watch:()=>remotes.open('desktops')})
    if(taken===true && input.value.trim()===text){input.value='';adjust()}
    return
  }
  // Home (Contract 5.14, 9): a new chat with this draft, sent.
  if(!chats?.on()) return toast(stoppedSentence)
  return void chats.send({text:message.trim(),
    machine:target==='mac' || target===state.self?null:target,more:text!==message.trim() || !!uploads.pending},()=>startBlankChat(firstDraft()))
    .then(made=>{if(!made.sent) toast('Your draft is in the new chat. Send it there.')},e=>toast(e.message))
}
let picker,returnToComposer
function clearPicker(){
  picker?.destroy()
  picker=null
}
window.addEventListener('pagehide',()=>{
  if(workspacePanel || invite || pairingSession || picker || outboundReview || $('#schedule-agent[data-chat]')) close(false)
})
// Who may change the coordinator: the owner, on the coordinator itself. The entry and the dialog ask the same.
const movable=()=>online && state.self==='mac' && state.account?.id==='owner' && state.account.role==='owner'
async function openHostMove(){
  const scope=scopeOf(state)
  const valid=()=>view==='pool' && scope===scopeOf(state) && movable() && !dialog.open
  if(!valid()) return
  const {hostMove}=await import('/host-move.js')
  if(!valid()) return
  const own=state.devices.filter(d=>d.accountId==='owner' && d.shared===false && ['macos','linux','windows'].includes(d.platform))
  const machines=own.filter(d=>d.id!==state.self).map(({id,name})=>({id,name}))
  modal('Move Luma','<div id="host-move"></div>','medium')
  const panel=hostMove($('#host-move'),{current:own.find(d=>d.id===state.self)?.name,machines,
    portalOrigin:new URL(workspaceURL).origin,local:true,agents:!!state.engine?.agents,close:()=>close(),
    call:async(entry,input)=>(await api('engine',{entry,input})).value,
    recordings:async()=>(await (await import('./page-entries.js')).deviceTakes({state:()=>state,scope:()=>scope})?.())||[]})
  // The focus goes back to the entry.
  dialog.addEventListener('close',()=>{panel.dispose();$('#pool-machines [data-do=link-move]')?.focus({preventScroll:true})},{once:true})
  $('#host-move [aria-selected=true]').focus({preventScroll:true})
}
// Every sheet of the app is drawn in #dialog, which the modules hold on to.
let sheet
function modal(title,html,size='small'){
  // Another sheet takes the place of the pairing code, so the code is cancelled.
  if(invite?.signIn){
    invite=null
    api('invite/cancel',{}).catch(()=>{})
  }
  workspacePanel=null
  pool.dismissInventory()
  outboundReview=null
  clearPicker()
  if(!dialog.open) returnToComposer=view==='home'?{position:selection(),view}:null
  sheet=window.LumaModal.open({title,size,host:dialog,leave:()=>{close();return false}})
  sheet.body.id='modal'
  sheet.heading.id='modal-title'
  sheet.issue.id='modal-error'
  const content=document.createElement('div')
  content.className='modal-body'
  content.innerHTML=html
  sheet.body.append(content)
  sheet.actions()
  pairingSession=$('#pair-panel,#link-code,#pair-account')?pairingIdentity():null
}
function close(sync=true){
  if($('#sync-ticket')) $('#sync-ticket').value=''
  workspacePanel=null
  if(pairingSession || $('#workspace-signin,#sync-panel,#invitation')){
    $('#modal').replaceChildren()
    sheet?.footer.replaceChildren()
  }
  pairingSession=null
  const review=outboundReview
  outboundReview=null
  clearPicker()
  if(sync && overlays.includes(parsePage(location.pathname)?.screen))
    writeRoute(screenPath(view==='chat'?'home':view),true,view==='chat'?chats?.route():null)
  if(invite){
    invite=null
    api('invite/cancel',{}).catch(()=>{})
  }
  const restore=returnToComposer
  returnToComposer=null
  sheet?.close()
  if(review){
    $('#modal').replaceChildren()
    const card=jobElement(review.id)
    const next=card?.querySelector('[data-do=review-outbound],#decision-review') || card
    if(next) return next.focus({preventScroll:true})
  }
  // Return synchronously. A queued close event must never move focus
  // after the user has already started typing in another control.
  if(restore && restore.view===view && restore.position.value===input.value) focusComposer(restore.position)
}
function confirmModal(title,description,action,label,id){
  modal(title,`<p>${description}</p><div class="row">${button(action,label,'danger',id)}${button('close','Cancel')}</div>`)
}
function preferences(){
  const ai=withAI()?state.intelligence?.name||providerBadge(state.intelligence):'Set up Chat'
  modal('Chat and profile',`<button data-do="agent-setup" class="agent-settings">${icon('Layers3')}<span>Luma intelligence<small>Models by feature · ${esc(ai)}</small></span>${icon('ChevronRight')}</button>
    <section class="model-settings" aria-label="AI settings"></section>
    <div class="profile-fields">
    <label for="name">Your first name</label><input id="name" maxlength="80" autocomplete="name" value="${esc(state.profile?.name||'')}"></div>
    <label class="check"><input type="checkbox" id="character" ${localStorage.getItem('plain')==='true'?'':'checked'}>Animated character</label>
    <div class="row" data-actions>${button('save-settings','Save settings','primary')}${button('clip-settings','Clipboard sync')}</div>
    <details class="local-history"><summary>Local history</summary>
      <p class="meta">Clearing history removes this browser’s chats and the coordinator’s finished requests. Goals, notes, timers, shared clips and separate web workspace chats stay.</p>
      ${button('clear-history','Clear history','danger')}</details>`)
  $('#modal .modal-body').append($('#settings-help').content.cloneNode(true))
  picker=modelPicker({root:$('#modal .model-settings'),api,dialog,icon,state:()=>state,refresh})
  // Folded here, under the name it had: the keys are one part of this dialog.
  const manual=$('#modal #model-manual')
  manual.open=false
  manual.querySelector('summary').textContent='Manual AI provider · '+providerBadge(state.intelligence)
  const scope=$('#modal #model-scope')
  if(state.engine) api('engine',{entry:'providers.list',input:{}}).then(({value})=>{
    if(!scope.isConnected) return
    scope.insertAdjacentHTML('beforebegin','<label class="check"><input type="checkbox" id="ai">Luma intelligence is on</label>')
    const box=$('#modal #ai')
    box.checked=box.defaultChecked=value.on
  }).catch(()=>{}) // Only the owner may read or turn it.
}
async function saveSettings(){
  const active=picker,name=$('#name').value.trim()
  const plain=String(!$('#character').checked)
  if(/[\p{C}]/u.test(name)) throw Error('Your name has a character that cannot be used.')
  if(!await active?.save()) return
  const on=$('#modal #ai')
  if(on && on.checked!==on.defaultChecked) await api('engine',{entry:'providers.choose',input:{name:'providers.on',value:on.checked}})
  await api('edit',{kind:'profile',name})
  localStorage.setItem('plain',plain)
  await refresh(true)
  if(active===picker && dialog.open) close()
}
// The one form that takes a key: under today's dialog of Luma intelligence, or alone where that one is refused.
function connectionsForm(alone){
  if(alone) modal('Luma intelligence','','medium')
  $('#modal .modal-body').insertAdjacentHTML('beforeend','<section class="connections" aria-label="Connections"><h3>Connections</h3><div class="model-settings"></div><div class="row" data-actions>'+button('save-keys','Save connection','primary')+'</div></section>')
  picker=modelPicker({root:$('#modal .model-settings'),api,dialog,icon,state:()=>state,refresh})
}
function openSetupEntry(){
  const agent=state.agent
  const configurable=ownerRow({}) && state.self==='mac' && !!agent && agent.canConfigure!==false
  if(configurable && products?.openSetup(engineShell,pages['agent-setup'],{host:setupHost})) return
  connectionsForm(!configurable)
}
async function saveKeys(){
  const active=picker,changes=await active?.save()
  if(!changes) return
  await refresh(true)
  if(active===picker && dialog.open) close()
}
function clipSettings(){
  modal('Clipboard sync',`<p>Share text, images and files across linked devices and web workspaces on your account.</p>
    <p class="meta">Desktop apps need a direct connection with sync turned on. Your linked web workspaces can view, copy and download shared clips, including automatic captures.</p>
    <label class="check"><input type="checkbox" id="enabled" ${state.clipSync?'checked':''}>Enable shared clipboard</label>
    <div id="clip-policy"></div>
    ${handlers?.lumaClipboard?`<label class="check"><input type="checkbox" id="automatic" ${state.profile.autoClip?'checked':''} ${state.clipSync?'':'disabled'}>Automatically share new text copies</label>
    <p class="meta">Includes new text delivered by Apple Universal Clipboard while Luma is running. Filters can miss sensitive text.</p>
    <label class="check"><input type="checkbox" id="automatic-media" ${state.profile.autoMedia?'checked':''} ${state.clipSync?'':'disabled'}>Automatically share copied images and files</label>
    <p class="meta">Includes incoming clipboard images and entire local files, up to 32 MiB each. This can include confidential documents. Leave off to choose each file.</p>`:
    '<p class="meta">Paste to share manually here. Luma.app on Mac also supports optional automatic capture.</p>'}
    <p class="meta">Turning off sync hides this device’s clips from the web workspace. Existing clips stay on the coordinator until deleted or expired.</p>
    <div class="row">${button('save-clips','Save','primary')}${state.clipSync?button('clear-clips','Clear shared clips','danger'):''}</div>`)
  media.settings($('#enabled'),true)
}
const workspaceURL='https://luma.kaikoh.io/workspace'
const workspaceLink=(label,fragment='')=>`<a id="workspace-signin" href="${esc(workspaceURL+fragment)}" target="_blank" rel="noopener noreferrer" class="btn">${label}${icon('ArrowUpRight')}</a>`
const pairAccount=id=>state.accounts?.find(a=>a.id===id)
const pairScope=a=>a && JSON.stringify([scopeOf(state),a.id,a.role,a.name])
let workspacePanel,pairingSession,issuingInvite=false
const workspaceIdentity=()=>JSON.stringify([scopeOf(state),state.cloud?.machineId,state.cloud?.email,state.cloud?.signedIn])
const pairingIdentity=()=>JSON.stringify([workspaceIdentity(),state.account?.role,state.cloud?.enabled,state.accounts?.map(a=>[a.id,a.role,a.name])])
const canPairWorkspace=()=>online && ownerRow({}) && state.cloud?.signedIn===true && state.cloud.enabled
function signInFailure(message){
  const root=$('#sync-signin')
  if(!root || !workspacePanel) return
  delete workspacePanel.deadline
  if(invite?.signIn) invite=null
  root.innerHTML='<p role="status"></p><div class="row" data-actions>'+button(workspacePanel.refresh?'refresh-methods':'cloud-sign-in','Try again','primary')+'</div>'
  root.firstElementChild.textContent=message
}
function workspaceConnection(live){
  return live.connected?'Connected to the portal':'Reconnecting to the portal. Your pairing is saved.'
}
function workCount({chats,notes,workflows,goals,schedules}){
  const items=[[chats,'chat'],[notes,'note'],[workflows,'workflow'],[goals,'goal'],[schedules,'schedule']].filter(([count])=>Number.isSafeInteger(count) && count>0)
    .map(([count,type])=>count+' '+type+(count===1?'':'s'))
  return new Intl.ListFormat('en').format(items)
}
// The existing authenticated state poll drives this sheet. Only explicit
// button presses issue challenges or invitations. Neither enters storage.
function updateSyncPanel(){
  const live=state.cloud,panel=workspacePanel
  if((pairingSession && (!ownerRow({}) || pairingSession!==pairingIdentity())) ||
    (invite && (!ownerRow({}) || invite.scope!==(invite.signIn?scopeOf(state):pairScope(pairAccount(invite.accountId))) ||
      invite.cloud && (!live?.enabled || invite.cloud!==workspaceIdentity())))){
    close()
    return toast('Account or connection changed. Open Constellation and try again.')
  }
  if(invite?.workspace && (!canPairWorkspace() || workspaceIdentity()!==invite.workspace)){
    close(false)
    return
  }
  if(!panel || !dialog.open) return
  if(!live || panel.scope!==scopeOf(state) || !ownerRow({})) return close(false)
  // The code stays up through the sign-in, until the browser has paired.
  if(invite?.signIn){
    const failed=live.signInError||live.pairingError
    if(failed && !live.signInPending) signInFailure(String(failed).slice(0,240))
    return
  }
  if(panel.refresh && live.signedIn && panel.machineId===live.machineId && panel.updated!==live.profileUpdated){
    close()
    toast(live.methods?'Sign-in methods updated':'Couldn’t confirm sign-in methods. Try again later.')
    return
  }
  const connection=$('#sync-connection')
  if(connection && connection.textContent!==workspaceConnection(live)) connection.textContent=workspaceConnection(live)
  if(live.signedIn!==panel.signedIn || live.paired!==panel.paired || live.machineId!==panel.machineId ||
     live.enabled!==panel.enabled || live.email!==panel.email ||
     live.localWork?.revision!==panel.localRevision){
    syncPanel()
    $('#dialog :is([data-do=cloud-pair-workspace],#workspace-signin,[data-do=cloud-sign-in])')?.focus()
  }else if(panel.deadline && live.signInError && !live.signInPending)
    signInFailure(String(live.signInError).slice(0,240))
}
function syncPanel(start=false){
  const live=state.cloud
  if(!live || !ownerRow({})) return toast('Open Luma sync on the coordinator.')
  const signedIn=live.signedIn===true
  const connected=!!live.expires
  const duration=live.expires===253402214400000?'Linked until you disconnect':'Connected until '+new Date(live.expires).toLocaleDateString()
  const machine=/^[a-f0-9]{32}$/.test(live.machineId||'')?'Machine '+live.machineId.slice(0,6).toUpperCase():''
  const account=signedIn && live.email?esc(live.email):signedIn?'Signed in':connected?'Sync registered':''
  const identity=account?`<div class="sync-linked">${icon('CircleCheck')}<div><b>${account}</b><p>${[machine,connected && live.enabled && duration].filter(Boolean).join(' · ')}</p></div></div>`:''
  const work=signedIn && live.localWork
  const review=work?`<section class="sync-existing" aria-labelledby="sync-local-heading">
    <h3 id="sync-local-heading">${workCount(work)} on this computer only</h3>
    <p>Sync earlier work? Your linked workspace can read recent chats, edit notes and workflows, and see goal and schedule summaries. Originals stay here.</p>
    <div class="row">${button('cloud-share-work','Sync to my account','primary')}${work.reviewed?'':button('cloud-keep-work','Keep local')}</div>
    </section>`:''
  const join=`<div class="sync-join"><div><b>${state.linkedMac?'Already connected':'On the new computer?'}</b>
    <p>${state.linkedMac?'View or disconnect this link.':'Use a code or private link from Luma.'}</p></div>
    ${button('link-mac',state.linkedMac?'Manage connection':'I have a code')}</div>`
  const fallback=connected?'':`<details id="sync-fallback"><summary>Use a one-time coordinator code</summary>
    <p>Choose <b>Connect coordinator</b> in your signed-in web workspace, then <b>Copy private code</b>.</p>
    <label for="sync-ticket">One-time coordinator code</label>
    <input type="password" id="sync-ticket" placeholder="luma://sync?…" maxlength="90" autocomplete="off" spellcheck="false" aria-describedby="sync-hint">
    <p id="sync-hint">Paste the code here within five minutes. Pairing is a separate step.</p>
    <div class="row">${button('cloud-enable','Connect','primary')}${button('cloud-copy','Copy website link')}</div></details>`
  const signIn=`${start?'':'<p>'+(live.paired?'Sign in with your linked account to manage this computer.':'Get one code here and type it in your signed-in portal.')+'</p>'}
    <div id="sync-signin">${start?'<p role="status">Getting your code…</p>':
      '<div class="row" data-actions>'+button('cloud-sign-in','Connect to portal','primary')+'</div>'}</div>`
  const pairedView=`<p><strong id="sync-connection" role="status">${workspaceConnection(live)}</strong></p>
    ${state.beamSetup && !state.beams?.length?'<p><a href="/remotes/beams">Set up Beam in your browser</a></p>':''}
    <p>New work syncs automatically. Keep Luma running to continue in your browser.</p>
    <div class="row" data-actions>${workspaceLink('Open workspace')}${button('cloud-pair-workspace','Add another browser')}${button('pair','Add a computer')}</div>
    ${handlers?.lumaPermissions && Number.isInteger(state.assistance?.trustedCount)?
      '<p>Your own pairings control this Mac without asking. You can stop any of them.</p>'+button('mac-full-control','Manage full control…'):''}`
  const pair=`<h3>Connect your chats</h3>
    <p>Your workspace gets owner access to recent chats, notes, workflows and shared clipboard history. Confirm in your browser.</p>
    <div class="row" data-actions>${button('cloud-pair-workspace','Pair this workspace','primary')}${button('pair','Add a computer')}</div>`
  const unavailable='<p>This registration expired or belongs to another portal. Disconnect it to set up Luma sync again.</p>'
  const how=`<details><summary>How Luma sync works</summary>
      <p>Keep codes and links private. The portal relays encrypted tasks and sees connection times, IP addresses and message sizes. Keep this computer online. Your coordinator stays linked until you disconnect.</p>
      <p>On a new Mac, shared clipboard history can start with future text, image and file copies. Review Clipboard settings first if needed.</p></details>`
  const off=connected || signedIn?button('cloud-off','Disconnect sync','danger'):''
  // Until it is signed in, the code comes first and every other way is folded under it.
  modal(signedIn && live.paired?'Luma sync':'Connect to portal',signedIn?`<div id="sync-panel" class="sync-setup">
    ${identity}${review}${!live.enabled?unavailable:live.paired?pairedView:pair}
    ${how}
    ${join}
    <div class="row" data-actions>${off}</div></div>`:`<div id="sync-panel" class="sync-setup">
    ${signIn}
    <details><summary>Other ways</summary>
    ${identity}${fallback}
    ${live.enabled?`<div class="row">${button('pair','Add a computer')}</div>`:''}
    ${how}
    ${join}
    ${off?'<div class="row">'+off+'</div>':''}</details></div>`,'medium')
  const {paired,enabled,machineId,email}=live
  workspacePanel={scope:scopeOf(state),signedIn:live.signedIn,paired,enabled,machineId,email,localRevision:work?.revision}
  const field=$('#sync-ticket')
  if(field) field.onkeydown=event=>{
    if(event.key==='Enter' && !event.isComposing) $('#modal [data-do=cloud-enable]').click()
  }
}
async function signIn(refresh=false){
  if(!online || !ownerRow({}) || !state.cloud) return toast('Reconnect to your coordinator and try again.')
  $('#app').classList.remove('nav-open')
  if(refresh && state.cloud.signedIn){
    modal('Refresh sign-in methods','<p>Confirm your linked account in your browser to update the status on this computer.</p><div id="sync-signin"><p role="status">Getting a matching code…</p></div>','medium')
    const {signedIn,paired,enabled,machineId,email,localWork,profileUpdated}=state.cloud
    workspacePanel={scope:scopeOf(state),signedIn,paired,enabled,machineId,email,localRevision:localWork?.revision,
      refresh:true,updated:profileUpdated}
  }else if(state.cloud.signedIn){
    syncPanel()
    // Signed in and not yet paired: straight to the code.
    if(canPairWorkspace() && !state.cloud.paired) return createInvite(true,true,true)
    return
  }else syncPanel(true)
  const panel=workspacePanel,root=$('#sync-signin')
  const valid=()=>panel===workspacePanel && dialog.open && root.isConnected && panel.scope===scopeOf(state) && ownerRow({})
  try{
    const {challenge,expires,shortCode}=await api('cloud',{op:'signIn'},AbortSignal.timeout(18000))
    if(!valid()){
      // Closed while the code was on its way: nobody has seen it.
      if(!refresh && !dialog.open) api('invite/cancel',{}).catch(()=>{})
      return
    }
    if(typeof challenge!=='string' || !/^[a-f0-9]{64}$/.test(challenge) || !Number.isSafeInteger(expires) || expires<=Date.now() ||
       !refresh && !(validPairingCode(shortCode) && /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){5}$/.test(shortCode)))
      return signInFailure('Couldn’t verify this code. Start a new sign-in.')
    panel.deadline=expires
    if(refresh) root.innerHTML=`<div class="sync-match"><span>Matching code</span><strong>${challenge.slice(0,8).toUpperCase()}</strong>
      <span>Expires in <time data-deadline="${expires}"></time></span></div>
      <p role="status">Match this code in your browser before choosing <b>Sign in on computer</b>.</p>
      <div class="row">${workspaceLink('Open sign-in','#device='+challenge)}</div>`
    else{
      invite={signIn:true,shortCode,expires,accountId:'owner',ids:state.managedDevices.map(d=>d.id),scope:scopeOf(state)}
      root.innerHTML=`<div class="pair-ticket"><span>Pairing code</span><strong id="pair-code" dir="ltr">${esc(shortCode)}</strong>${button('copy-code',icon('Copy')+'Copy code')}</div>
        <p><b dir="ltr">${esc(new URL(workspaceURL).host)}</b></p>
        <p role="status">Sign in there, type this code and press <b>Connect</b>.</p>
        <p class="sync-hint">Expires in <time data-deadline="${expires}"></time></p>
        <div class="row" data-actions>${workspaceLink('Open portal')}</div>`
    }
    if(!refresh) fullControlNote(root)
    updateTimers()
    if(document.activeElement===document.body || document.activeElement===$('#modal-title'))
      $('#workspace-signin').focus({preventScroll:true})
  }catch{
    if(valid()) signInFailure('Couldn’t start sign-in. Check your connection and try again.')
  }
}
const pairChoice=(action,symbol,label,description)=>`<button type="button" class="pair-choice" data-do="${action}">
  ${icon(symbol)}<span><b>${label}</b><small>${description}</small></span>${icon('ChevronRight')}</button>`
function pairForm(accountId=state.account?.id){
  if(!ownerRow({}) || !online) return toast('Reconnect to Luma on your main computer.')
  const member=accountId!==state.account.id
  const accounts=state.accounts.filter(a=>a.role==='member' && a.id!=='owner')
  if(accountId && (member?!accounts.some(a=>a.id===accountId):pairAccount(accountId)?.role!=='owner'))
    return toast('This membership is no longer available. Check Constellation.')
  const hosts=state.addresses,enabled=state.cloud?.enabled
  const selected=hosts.find(h=>h.kind==='lan')?.host || state.network || hosts.find(h=>h.kind==='tailscale')?.host
  const advanced=`<details id="pair-options"><summary>More options</summary>
    ${!member?pairChoice('pair-member','UsersRound','Someone else’s computer','Choose a member or add one. They decide what to share.'):''}
    ${enabled?`<h3>Luma sync</h3>
    <div class="row">${button('cloud-browser','Pair web workspace')}${button('cloud-info','Manage sync')}</div>
    <p>Web workspaces can read clips and files shared with this account. Screen access requires separate permission.</p>`:''}
    ${hosts.length?`<label for="address">Direct connection · Same private network</label>
    <select id="address">${hosts.map(h=>`<option value="${esc(h.host)}" ${h.host===selected?'selected':''}>${esc(h.name)} · ${esc(h.host)}</option>`).join('')}</select>
    <p>Supported Mac and Windows apps can share future copies, including images and files, with this account. Protected copies are skipped. Manage sync in Clipboard.</p>
    <div class="row">${button('invite','Create private link')}</div>`:'<p>No direct network available.</p>'}
    ${state.webOrigin?'<div class="row">'+button('link-browser','Link browser')+'</div>':''}
    <div class="row">${button('install',icon('Download')+'Get the apps')}</div></details>`
  if(!member){
    const request=enabled?'cloud-app':state.cloud?'cloud-info':'pair-direct'
    const description=enabled?'Create a pairing code for owner access, including your shared clipboard.':
      state.cloud?'Set up Luma sync to get a code for another computer.':'Choose a direct connection on your private network.'
    modal('Add a computer',`<div id="pair-panel" class="sync-setup">
      <input type="hidden" id="pair-account" value="owner">
      ${pairChoice(request,'Laptop','My computer',description)}
      ${state.linkedMac?pairChoice('link-mac','Link2','Manage connection','This computer is already linked.'):
        pairChoice('link-mac','Keyboard','I have a code','Connect this computer with a code or private link.')}
      ${advanced}</div>`,'medium')
    $('#pair-panel .pair-choice').focus({preventScroll:true})
    return
  }
  modal('Someone else’s computer',`<div id="pair-panel" class="sync-setup">
    ${accounts.length?`<label for="pair-account">Who owns this computer?</label>
      <select id="pair-account" aria-describedby="pair-access">
        <option value="">Select a member</option>${accounts.map(a=>`<option value="${esc(a.id)}" ${a.id===accountId?'selected':''}>${esc(a.name)}</option>`).join('')}
      </select>`:''}
    <p id="pair-access" role="status"></p>
    <div class="row">${button('people-add',icon('Plus')+'Add member')}</div>
    <div id="member-options" hidden>
      ${advanced}
    </div><div class="row" data-actions>${button('pair','Back')}${enabled?button('cloud-app','Create member code','primary'):state.cloud?button('cloud-info','Set up Luma sync','primary'):''}</div></div>`,'medium')
  const choice=$('#pair-account')
  const describe=()=>{
    const account=accounts.find(a=>a.id===choice?.value)
    $('#pair-access').textContent=account?
      account.name+' joins as a member with their own sign-in and clipboard. They can only use their computers and what you share.':
      'Members have their own clipboard and start without access to your computers.'
    $('#member-options').hidden=!account
    const make=$('#dialog .primary')
    if(make) make.hidden=!account
    if(!enabled && account) $('#pair-options').open=true
  }
  if(choice) choice.onchange=describe
  describe()
  ;(choice||$('#pair-panel [data-do=people-add]')).focus({preventScroll:true})
}
async function createInvite(browser=false,cloud=false,owner=false){
  if(issuingInvite) return toast('Luma is already preparing an invitation.')
  const choice=owner?$('#sync-panel'):$('#pair-account')
  if(!choice || owner && !canPairWorkspace()) return toast('Reopen Luma sync to review this workspace.')
  const accountId=owner?'owner':choice.value
  const account=pairAccount(accountId),scope=pairScope(account)
  if(!scope || !online || !ownerRow({}) || (!owner && pairingSession!==pairingIdentity()) ||
      (cloud && !state.cloud?.enabled) || ($('#member-options') && account.role!=='member') ||
      (choice.type==='hidden' && account.role!=='owner')) throw Error('Check your connection and choose a current account in Constellation.')
  const identity=cloud && workspaceIdentity(),workspace=owner && identity
  const ids=state.managedDevices.map(d=>d.id)
  let info
  issuingInvite=true
  $('#modal-error').classList.add('copy-ok')
  $('#modal-error').textContent='Creating invitation…'
  try{
    info=cloud?await api('invite',{accountId,cloud,browser}):browser?await api('browser/invite',{accountId}):await api('invite',{host:$('#address').value,accountId})
    if(!dialog.open || !choice.isConnected || !online || !ownerRow({}) || scope!==pairScope(pairAccount(accountId)) ||
       (cloud && (workspaceIdentity()!==identity || !state.cloud?.enabled)) ||
       (owner?!canPairWorkspace():choice.value!==accountId)){
      if(!invite) await api('invite/cancel',{})
      return
    }
    const prefix='luma://pair?url='+encodeURIComponent(new URL(workspaceURL).origin)+'&pin='
    if(typeof info.link!=='string' || cloud && (!info.link.startsWith(prefix) || !/^[a-f0-9]{64}&code=[A-Za-z0-9_-]{43}$/.test(info.link.slice(prefix.length))) ||
       !Number.isSafeInteger(info.expires) || info.expires<=Date.now()){
      await api('invite/cancel',{})
      throw Error('Couldn’t verify this invitation. Check your workspace and try again.')
    }
  }finally{
    issuingInvite=false
    if(choice.isConnected) $('#modal-error').textContent=''
  }
  const shortCode=cloud && validPairingCode(info.shortCode) &&
    /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){5}$/.test(info.shortCode)?info.shortCode:''
  invite={link:info.link,expires:info.expires,shortCode,ids,accountId,workspace,scope,cloud:identity}
  if(owner){
    modal(state.cloud.paired?'Add another browser':'Connect to portal',`<div class="sync-setup" id="invitation">
      <p>Enter the pairing code in your signed-in workspace. Pairing grants owner access to your devices.</p>
      ${shortCode?`<div class="pair-ticket"><span>Pairing code</span><strong id="pair-code" dir="ltr">${esc(shortCode)}</strong></div>`:''}
      <p>Expires in <time data-deadline="${info.expires}"></time></p>
      <div class="row">${shortCode?button('copy-code',icon('Copy')+'Copy code','primary'):''}${workspaceLink('Open workspace',shortCode?'':'#pair='+encodeURIComponent(info.link))}</div></div>`,'medium')
    fullControlNote($('#modal .modal-body'))
    updateTimers()
    $('#workspace-signin').focus()
    return
  }
  const member=account.role==='member',name=esc(account.name)
  const access=member?`Share this one-use invitation privately with <b>${name}</b>. They join as a member without owner rights.`:
    `This invitation grants <b>owner access</b> as ${name}. Use it only for your own devices. Keep it private.`
  if(cloud && !browser){
    const linkButton=button('copy-invite',icon('Copy')+'Copy pairing link',shortCode?'':'primary')
    modal('Add a computer',`<div id="invitation" class="sync-setup">
      <p>${access}</p>
      ${shortCode?`<div class="pair-ticket"><span>Pairing code</span><strong id="pair-code" dir="ltr">${esc(shortCode)}</strong></div>`:''}
      <div class="row" data-actions>${shortCode?button('copy-code',icon('Copy')+'Copy code','primary'):''}${linkButton}</div>
      <p>In Luma on the new computer, select <b>+</b> beside <b>Machines</b>, then <b>I have a code</b>. ${shortCode?'Enter the pairing code or paste the private link.':'Paste the private link there.'}</p>
      <p class="sync-hint">Expires in <time data-deadline="${info.expires}"></time> · Keep this window open until connected.</p>
      <details><summary>Show QR code</summary><img class="qr" alt="One-time pairing QR code" src="${esc(info.qr)}"></details>
      <div class="row" data-actions>${button('close','Cancel pairing')}</div></div>`,'medium')
    fullControlNote($('#modal .modal-body'))
    updateTimers()
    $('#dialog .primary')?.focus({preventScroll:true})
    return
  }
  const instructions=member?
    `${name} signs in with their own web account, pastes the link under <b>Pair your workspace</b> and chooses <b>Pair workspace</b>.`:
    'In your browser, paste the link under <b>Pair your workspace</b>, then choose <b>Pair workspace</b>.'
  modal(cloud&&browser?'Link web workspace':browser?'Sign in to this browser':'Scan with your device',`<div class="center" id="invitation"><p>${access}</p>
    <img class="qr" alt="One-time pairing QR code" src="${esc(info.qr)}">
    <p>Expires in <time data-deadline="${info.expires}"></time></p>
    <div class="row" data-actions>${button('copy-invite',icon('Copy')+'Copy pairing link','primary')}</div>
    ${!browser?'<p>In Luma on the new computer, select <b>+</b> beside <b>Machines</b>, then <b>I have a code</b>. Paste the private link and keep this window open until connected.</p>':''}
    ${cloud&&browser?`<div class="sync-setup"><p>${instructions} All browsers signed in to that profile can use this membership.</p>${workspaceLink(member?'Workspace website':'Open workspace')}</div>`:''}</div>`,'medium')
  fullControlNote($('#modal .modal-body'))
  updateTimers()
}
async function copy(value,valid=()=>true){
  if(!value || !valid()) return
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    if(!valid()) return
    const el=document.createElement('textarea')
    el.value=value
    ;(dialog.open?dialog:document.body).append(el)
    let ok=false
    try{
      el.focus()
      el.select()
      ok=document.execCommand('copy')
    }finally{
      el.value=''
      el.remove()
    }
    if(!ok) throw new Error('Copy failed. Allow clipboard access first.')
  }
  if(!valid()) return
  if(dialog.open) {$('#modal-error').textContent='Copied';$('#modal-error').classList.add('copy-ok')}
  else toast('Copied')
}
async function command(action,id='',pointer=false){
  if(action==='review-outbound') return reviewOutbound(id)
  if(action==='agent-setup') return openSetupEntry()
  for(const [screen,key] of pairSheets) if(key===action || (screen==='pair' && action==='people-pair')) writeRoute(screenPath(screen))
  if(action==='assist-view' && view==='home') return remotes.open('desktops')
  if(action.startsWith('assist-')) return assist.command(action,id)
  if(action==='control-stop' || action==='control-done'){
    await api('assist',action==='control-stop'?{op:'untrust',deviceId:id}:{op:'reviewed'})
    return refresh()
  }
  if(action.startsWith('dest-')) return destinationCommand(action,id)
  if(action==='link-browser'){
    const selected=$('#dialog[open] #pair-account')?.value || id
    if(selected && !pairAccount(selected)) throw Error('This membership is no longer available. Check Constellation.')
    return connections.command(action,selected)
  }
  if(action==='install'){
    if(dialog.open) close()
    return navigate('install')
  }
  if(action.startsWith('link-')) return connections.command(action,id,pointer)
  if(action==='cloud-app'||action==='cloud-browser') return createInvite(action==='cloud-browser',true)
  if(action==='cloud-sign-in') return signIn()
  if(action==='refresh-methods') return signIn(true)
  if(action==='cloud-signout'){
    const {machineId,signedIn}=state.cloud||{}
    if(!online || !ownerRow({}) || !signedIn || !machineId) return toast('Reconnect to Luma and check your account.')
    await post('cloud',{op:'signOut',machineId})
    return toast('Signed out on this computer. Your devices stay linked.')
  }
  if(action==='cloud-pair-workspace') return createInvite(true,true,true)
  if(action==='cloud-info') return syncPanel()
  if(action==='cloud-share-work' || action==='cloud-keep-work'){
    const panel=workspacePanel,live=state.cloud
    if(!online || !panel?.localRevision || !dialog.open || !ownerRow({}) ||
       !live?.signedIn || panel.machineId!==live.machineId || panel.localRevision!==live.localWork?.revision)
      return toast('Reopen Luma sync to check your account and local work.')
    const share=action==='cloud-share-work'
    await post('cloud',{op:'localWork',machineId:panel.machineId,revision:panel.localRevision,action:share?'share':'keep'})
    if(state.cloud?.machineId===panel.machineId) toast(share?'Included in your account.':'Kept on this computer. You can sync later.')
    return
  }
  if(action==='cloud-copy') return copy(workspaceURL)
  if(action==='cloud-enable'){
    const field=$('#sync-ticket')
    if(!field.value.trim()){field.focus();throw Error('Paste your one-time coordinator code.')}
    await post('cloud',{ticket:field.value})
    field.value=''
    if(!dialog.open || !field.isConnected) return
    if(!online || !state.cloud?.enabled) throw Error('Check Luma sync for your connection status.')
    syncPanel()
    $('#sync-panel [data-do=cloud-sign-in], #sync-panel [data-do=cloud-pair-workspace]')?.focus()
    return
  }
  if(action==='cloud-off') return confirmModal('Disconnect sync?','This signs this computer out of Luma sync. All cloud-linked apps and browsers will be unpaired. Their pending requests, goals and schedules will be removed. Local pairings stay connected.','cloud-confirm','Disconnect')
  if(action==='cloud-confirm'){await post('cloud',{disable:true});return close()}
  if(action.startsWith('pool-')) return pool.command(action,id)
  if(action.startsWith('people-')) return people.command(action,id)
  if(action.startsWith('sched-')) return schedules.command(action,id)
  if(action.startsWith('files-')) return media.command(action,id)
  switch(action){
    case 'advanced-screen':return openScreenControls(id)
    case 'share-screen':return shareScreen()
    case 'workflows': case 'overview': case 'chats': case 'browsers': case 'desktops': case 'beams': case 'universes': case 'advanced': case 'pool': case 'usage': case 'schedules': case 'new': case 'activity': case 'goals': case 'notes': case 'clipboard': case 'storage': case 'chat':
      navigate(action,id)
      break
    case 'edit-note':navigate('notes');break
    case 'sidebar':
      accountMenu(false)
      $('#app').classList.toggle(compactRail.matches?'nav-open':'folded');break
    case 'close':close();break
    case 'target': machinePicker.toggle(pointer);break
    case 'device':
    case 'select': {
      const machine=targetDevice(id)
      if(!machine) throw new Error('Machine no longer available.')
      if(action==='device' && !chatMachine(machine)) return navigate('pool')
      if(state.assistance?.session?.hosting===false && state.assistance.session.target!==id) return toast('Stop screen control before switching machines.')
      // Restore the unsent composer before applying an explicit destination.
      if(view!=='home'){
        navigate('home')
        if(view!=='home') return
      }
      delete input.dataset.reviewTarget
      target=id
      close()
      $('#app').classList.remove('nav-open')
      render()
      focusComposer()
      break
    }
    case 'pair':pairForm();break
    case 'pair-member':pairForm('');break
    case 'pair-direct':
      $('#pair-options').open=true
      ;($('#address')||$('#pair-options summary')).focus()
      break
    case 'invite':await createInvite();break
    case 'copy-code':
    case 'copy-invite':{
      const active=invite
      if(!active || active.expires<=Date.now()) return updateTimers()
      return copy(action==='copy-code'?active.shortCode:active.link,()=>active===invite && dialog.open && active.expires>Date.now())
    }
    case 'mac-display':
      if(id==='displayReady' || id==='virtualDisplay') handlers?.lumaDisplaySetup?.postMessage(id)
      break
    case 'mac-full-control':
    case 'mac-permissions':
      if(handlers?.lumaPermissions){close();handlers.lumaPermissions.postMessage(action==='mac-full-control'?'fullControl':'open')}
      break
    case 'preferences':
      preferences();break
    case 'save-keys':await saveKeys();break
    case 'settings':navigate('settings');break
    case 'account-page':navigate('account');break
    case 'save-settings':await saveSettings();break
    case 'clear-history':confirmModal('Clear local history?','This removes local messages, their Agent files and finished receipts. Portal messages stay in the portal. Active tasks keep running and remain available to stop.','erase','Clear history');break
    case 'erase':
      await post('edit',{kind:'history'})
      localStorage.removeItem('chats');drafts.clear();close();navigate('new');break
    case 'run': case 'decline': case 'cancel': {
      const status={run:'running',decline:'declined',cancel:'cancelled'}[action]
      const {job}=await post('jobs/'+id+'/resolve',{status})
      if(job.status==='done') celebrate()
      break
    }
    case 'stop-timer':await post('edit',{kind:'timers',id});break
    case 'clip-settings':clipSettings();break
    case 'save-clips': {
      const source=$('#clip-policy')
      const body=media.changes(),auto=$('#automatic')?.checked,autoMedia=$('#automatic-media')?.checked
      if(body.retentionDays!==undefined){
        if(auto!==undefined) Object.assign(body,{auto:body.enabled && auto,autoMedia:body.enabled && autoMedia})
        await api('clipboard',body)
      }else{
        await api('clipboard',body)
        if(body.enabled && auto!==undefined) await api('clipboard',{auto})
        if(body.enabled && autoMedia!==undefined) await api('clipboard',{autoMedia})
      }
      await refresh(true)
      if(source?.isConnected && dialog.open){close();navigate('clipboard')}
      break
    }
    case 'clear-clips':confirmModal('Remove all clips?','This clears shared clipboard history on every synced device.','erase-clips','Clear for everyone');break
    case 'erase-clips':await post('clipboard',{clear:true});close();break
    case 'share-clip':
      modal('Share text','<p>Synced devices on your account can read this clip.</p><label for="clip">Text to share</label><textarea id="clip" rows="5" maxlength="1800" placeholder="Paste or type text…"></textarea><div class="row">'+button('share','Share clip','primary')+'</div>')
      $('#clip').focus();break
    case 'share':await post('clipboard',{text:$('#clip').value});close();break
  }
}
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-do]')
  if(button?.dataset.do!=='target') machinePicker.close()
  if(!button || button.disabled) return
  const action=button.dataset.do
  const disable=!['target','sidebar','stop-turn','pause-turn','agent-setup','preferences'].includes(action)
  if(disable) button.disabled=true
  try {
    if(action==='chat' && button.dataset.handoff) return openWaiting(button.dataset)
    await command(action,button.dataset.id,event.detail>0)
  }
  catch(e) {toast(e.message);await refresh()}
  finally {if(disable) button.disabled=false}
})
document.addEventListener('input',e=>{
  if(e.target.id==='input'){bindScreenCommand();adjust()}
  if(e.target.id==='enabled') for(const field of $$('#automatic, #automatic-media')) field.disabled=!e.target.checked
})
document.addEventListener('change',e=>{
  if(view==='advanced' && e.target.id==='advanced-machine'){
    advancedMachine=e.target.value
    render()
    $('#advanced-machine')?.focus({preventScroll:true})
  }
})
$('#composer').onsubmit=e=>{e.preventDefault();ask(input.value)}
$('#home-call').onclick=()=>void chats?.call().catch(e=>toast(e.message))
document.addEventListener('keydown',e=>{
  if(e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return
  if(e.key==='Escape') {
    if(!$('#account-panel').hidden){
      accountMenu(false)
      $('#account-button').focus()
      return
    }
    const restore=!$('#target-menu').hidden || $('#app').classList.contains('nav-open')
    machinePicker.close()
    $('#app').classList.remove('nav-open')
    if(restore) focusComposer()

  }
  if((e.metaKey||e.ctrlKey) && ['k',','].includes(e.key.toLowerCase())){
    e.preventDefault()
    if(e.key===',') command('settings')
    else navigate('new')
  }
  if(e.key==='Enter' && !e.shiftKey && e.target===input) {
    e.preventDefault()
    ask(input.value)
  }
})
window.addEventListener('lumaFocus',()=>focusComposer())
window.addEventListener('lumaReview',async()=>{
  await refresh(true)
  const s=state.assistance?.session
  if(s?.hosting && !s.active && !s.connecting && online){
    if(dialog.open && !$('#assist-consent')) return toast('Finish the open dialog, then choose Review.')
    if(!dialog.open) await assist.command('assist-review',s.id)
    return
  }
  if(!dialog.open) navigate('activity')
})
for(const [event,open] of [
  ['lumaHistory',()=>navigate('clipboard')],
  ['lumaSchedules',()=>navigate('schedules')]
]) window.addEventListener(event,async()=>{
  if(dialog.open) return
  if(!online) await refresh(true)
  if(online) open()
})
window.addEventListener('lumaClipboard',event=>{
  const text=event.detail?.text
  if(typeof text==='string' && state.clipSync && state.profile.autoClip && !text.startsWith('luma://pair?'))
    post('clipboard',{text}).catch(e=>toast(e.message))
})
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
document.addEventListener('pointermove',e=>{
  if(view!=='home' || reduced.matches) return
  const r=$('.art').getBoundingClientRect()
  const dx=e.clientX-r.x-r.width/2,dy=e.clientY-r.y-r.height/2
  const weight=Math.max(175,Math.hypot(dx,dy))
  $('.art .face').style.transform=`translate(${7*dx/weight}px,${6*dy/weight}px)`
})
const ui={state:()=>state,button,small,esc,icon,modal,confirmModal,close,post,toast,$,actions,listTitle,deviceIcon,pairForm,deviceName,navigate,when,empty,withAI,handlers,refresh,dialog}
const pool=poolPanel({...ui,owner:true,api,loadSessionView,
  inventoryTarget:()=>view==='advanced'?advancedMachine:'mac',
  inventoryScope:()=>online && view==='advanced' && location.pathname===screenPath('advanced') && (advancedMachine==='mac' ||
    (advancedMachine===target && !input.dataset.reviewTarget)) && scopeOf(state),
  resolved(){}})
const reviewTarget=()=>target
let screenChatID=crypto.randomUUID(),savedScreenTask
const assist=assistancePanel({...ui,api,explicitButton,owner:true,before:$('#controls'),destination:reviewTarget,
  taskChat:()=>remotes.showing('desktops')?{chatId:screenChatID}:undefined,
  screenChat(data){
    const session=state.assistance?.session
    if(!session?.active || session.hosting || session.manual || session.target!==data.target) return false
    // The record of a screen task is kept in this browser and handed to the coordinator with the chats of before.
    const turn=screenTaskTurn(data)
    const history=readChats(localChats())
    const {item,chat}=recordScreenTask(history,turn,savedScreenTask===turn.turnId)
    localStorage.setItem('chats',JSON.stringify(history.map(localConversation).filter(Boolean).slice(0,35)))
    const saved=readChats(localChats()).find(c=>c.id===chat.id)?.items.find(m=>m.turnId===item.turnId)
    if(!saved?.screenTask || saved.reply!==item.reply) return false
    savedScreenTask=turn.turnId
  },
  openScreenChat(){
    remotes.close()
    navigate('chats')
  },
  terminal:{
    open(s){
      if(s.id!==state.assistance?.session?.id || s.target!==target) return
      remotes.close()
      if(view!=='advanced' || advancedMachine!==s.target) navigate('advanced',s.target)
      if(view==='advanced' && advancedMachine===s.target){
        const panel=$('#advanced-tmux')
        panel.open=true
        panel.scrollIntoView({block:'nearest'})
      }
    },
    async detach(s){
      if(s.id!==state.assistance?.session?.id || s.target!==target) return
      if(view!=='advanced' || advancedMachine!==s.target) navigate('advanced')
      if(view==='advanced' && advancedMachine===s.target) await pool.detach(s.terminalRef)
    }
  },
  state:()=>state,
  canReconnect:()=>true,
  selected:()=>online && !input.dataset.reviewTarget && target!=='mac' && target!==state.self && !!targetDevice(target)?.online,
  machineName:()=>targetDevice(target)?.name||'Selected computer',
  chatId:()=>doorChat() || (view==='chat' && chats?.opened()?.chat) || screenChatID})
// Preserve the one live viewer, its toolbar and stop button when switching
// between the desktop page and the compact chat view.
const liveScreen=$('#live-assist'),screenAnchor=document.createComment('Shared desktop')
$('#chat-remotes').append(screenAnchor,liveScreen)
function placeScreen(){
  if(view==='desktops'){
    const list=$('#desktops .remote-desktops')
    if(list && liveScreen.nextSibling!==list) list.before(liveScreen)
  }else remotes.place(liveScreen,screenAnchor)
}
// The opened chat whose desktops or Beams stand, while the page it was opened from stands.
let remoteFor=null
const doorChat=()=>remoteFor && remoteFor.view===view && remoteFor.opened===chats?.opened()?.chat?remoteFor.chat:null
// Words for the box of Home, as the person's own typing.
function writeHome(words){
  input.focus()
  if(document.execCommand?.('insertText',false,words)) return
  input.value+=words
  input.dispatchEvent(new Event('input',{bubbles:true}))
}
const owns=()=>online && state.account?.id==='owner' && state.account.role==='owner' && state.engine?.role!=='member'
function openDesktops(chat){
  remoteFor={chat,view,opened:chats?.opened()?.chat}
  remotes.open('desktops')
  if(!remotes.showing('desktops')) remoteFor=null
  placeScreen()
  if(remotes.showing('desktops')) void desktopCards().find(device=>device.id===reviewTarget())?.connect?.()
}
function openBeams(chat){
  remoteFor={chat,view,opened:chats?.opened()?.chat}
  beamChat.sync()
  $('#use-beams').click()
}
function openBrowsers(chat,write){
  remoteFor={chat,view,opened:chats?.opened()?.chat,write}
  remotes.open('browsers')
  if(!remotes.showing('browsers')) remoteFor=null
}
const chatDoors={
  remotes:chat=>owns()?{desktops:()=>openDesktops(chat),beams:()=>openBeams(chat),
    ...(pageDoors?{browsers:write=>openBrowsers(chat,write)}:{})}:{},
  screenStep(chat,draft){
    const text=draft.text.trim(),button=explicitButton(text),share=state.assistance?.session
    if(!screenWords(text,button,share)) return null
    return pressOnScreen(text,button,share,{pending:!!(draft.files.length || draft.references.length),
      watch:()=>openDesktops(chat)}).then(taken=>taken===true)
  }
}
const beamSend=data=>api('beam',data)
const beamChat=chatBeams({send:beamSend,go:navigate,context:()=>{
  const opened=doorChat(),chat=opened||screenChatID
  return {chat,scope:scopeOf(state),target:opened?'mac':target||'mac',
    enabled:!!(online && state.account?.id==='owner' && (opened || view==='home')),active:state.beamChats?.includes(chat)}
}})
const remotes=chatRemotes({
  context:()=>{
    const chat=doorChat() || (view==='home'?screenChatID:null)
    return !!chat && !!state?.self && JSON.stringify([scopeOf(state),chat])
  },
  screen:()=>assist,go:navigate,desktopCards,desktopTarget:reviewTarget,
  messageBox:()=>doorChat()?remoteFor.write:writeHome,
  openPage:address=>pageDoors.openPage(address),openPages:async()=>pageDoors?pageDoors.openPages():[],closePage:tab=>pageDoors.closePage(tab)
})
// The field and the list of open pages stand in the dialog only where the class browser is at v1.
const openPageForm=$('#chat-browsers .cr-open-page')
openPageForm.remove()
$('#chat-remote-dialog').addEventListener('close',()=>{
  thisMac=null
  if(!$('#chat-remote-dialog').open) remoteFor=null
})
const destinationCommand=destinations({...ui,api})
const connections=connectionControls({...ui,api,copy,createInvite,canMove:movable,move:openHostMove,
  canJoin:()=>online && ownerRow({}) && pairingSession===pairingIdentity()})
const people=accountsPanel({...ui,connections}),schedules=schedulesPanel({...ui,api,references,ownerRow,
  openScheduled:chatId=>navigate('chat',chatId),
  scope:()=>scopeOf(state),online:()=>online}),media=mediaPanel({...ui,api,token:key})
// What today's page does for Download, Copy image and Preview of a clip's file, for the page of v1 (Contract 5.22):
// the native way where the app has it.
const clipFiles=(native=>{
  const send=(op,clip)=>native.postMessage({op,id:clip.id,name:clip.name,asFile:'false'})
  return {
    download:native?clip=>send('save',clip):async clip=>{
      const {url}=await media.resource(clip),link=document.createElement('a')
      link.href=url;link.download=clip.name;link.click()
    },
    copyImage:native?clip=>send('copy',clip):clip=>navigator.clipboard.write([new ClipboardItem({'image/png':media.png(clip)})]),
    preview:clip=>media.resource(clip).then(({blob})=>blob)
  }
})(handlers?.lumaMedia)
window.addEventListener('focus',()=>refresh())
document.addEventListener('visibilitychange',()=>document.hidden?schedulePoll():refresh())
await refresh(true)
