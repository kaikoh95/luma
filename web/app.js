import {key,go,lost,onLost} from './local-key.js'
import {explicitButton,nativeDesktopStep,macConnection,connectionMessage} from '/desktop-button.js'
import {chatAgent,chatProviderPicker,phoneTurn} from './agent-routing.js'
import {chatBeams,chatRemotes} from '/chat-remotes.js'
import {phonePreview} from '/phone-preview.js'
import {composerFiles,checkChatSize,composerMenu} from './agent-files.js'
import {browserFields,browserReview,describeTakeover,tabHost,browserIndex,mountBrowsers,returnedBrowsers,browserMonitor} from '/browser-review.js'
import {clipboardPanel} from './workspace-clips.js'
import {mountConductor,wakeLuma} from './conductor.js'
import {workflowLibrary,bindReferenceNavigation,referenceSource,mentionField,referenceReceipt,universeReferences} from './workflows.js'
import {modelPicker,providerBadge} from './model-settings.js'
import {agentPanel} from './agent.js'
import {liveSessions,resumableSession,ownerRow as belongsToOwner,waitingChats,manualDevice} from './live-sessions.js'
import {renderRich,renderOutputs,chatResults,chatApprovalScope,chatAvatar} from './chat-rich.js'
import {readChats,mergeChats,linkedSession,linkedChildTurn,linkedChatFeed,localConversation,projectPortalChats,screenTaskTurn,recordScreenTask,followUps} from './chat-history.js'
import {localReader} from './local-snapshot.js'
import {poolPanel} from './pool.js'
import {tmuxReceipt,tmuxCard,chatReply,loadSessionView} from './tmux-card.js'
import {ownerScreens,overlays,screenPath,parsePage,writeRoute,notePathId,universeNodePathId} from './routes.js'
import {destinations,machines} from './destinations.js'
import {assistancePanel,screenFor,desktopGuide,desktopBlocked,refreshDisplaySettings} from './assist.js'
import {remoteHeader,remoteDesktops,desktopControl,linkedAutomation,workspaceHome,chartView,chatLibrary,pendingReview,mountSidebar,sidebarStorage,stopChatOnEscape,inputQueue,bannerStack,manualStep,connectionStep,nativeHints,validNativeStep,sidebarMachine,chatMachine,selectSidebarPage,titles,bindAccountMenu,profileName,libraryHeader,libraryBlank,openingNotePage} from './sidebar.js'
import {currentUsage,conversationUsage,usageTotals,sessionPanel} from './metrics.js'
import {actorTotals,delegatedUsage,renderUsageInfo} from './usage-report.js'
import {usageChart} from './usage-chart.js'
import {sessionSearch} from './usage-search.js'
import icons from './icons.js'
import { accountsPanel } from './accounts.js'
import { schedulesPanel } from './schedules.js'
import { connectionControls, validPairingCode } from './links.js'
import { mediaPanel } from './media.js'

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
let view='home',target='mac',current=null,toastTimer,online=false,invite=null
const submitting=new Set(),statusRequests=new WeakMap(),drafts=new Map()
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
const turnStates={sending:'Sending',checking:'Checking status',running:'Running',queued:'Queued',waiting:'Waiting',review:'Review',complete:'Complete',stopped:'Stopped',failed:'Failed'}
// A large transcript is immutable between turns. Track only messages still
// requiring recovery, and refresh the index when a turn changes.
const watches=new WeakMap(),versions=new WeakMap()
const activePhase=phase=>['sending','checking','queued','running','waiting'].includes(phase)
function watch(chat){
  if(!watches.has(chat)){
    const pending=chat.items.filter(m=>!m.linked && m.turnId && (activePhase(m.phase)||!m.received))
    watches.set(chat,{pending,active:pending.findLast(m=>activePhase(m.phase))})
  }
  return watches.get(chat)
}
function changedTurn(chat,item){
  watches.delete(chat)
  versions.set(item,(versions.get(item)||0)+1)
}
const activeTurn=chat=>chat && watch(chat).active
// Control is available only for the exact head authorized by the coordinator.
function controlTurn(chat){
  const last=chat?.items.at(-1)
  if(last?.linked && activePhase(last.phase))
    return online && ownerRow(chat) && last.linkedControl===true?last:null
  return activeTurn(chat)
}
const visibleTurn=()=>view==='chat'?controlTurn(current):null
const browserTask=(turn=visibleTurn())=>!!turn && state.chatSessions?.some(row=>
  row.browserStart && row.chatId===current.id && row.turnId===turn.turnId)
const browserHint='Press Enter to queue a follow-up. Use the browser controls in chat for this task.'
const queuedMessages=followUps()
let steering
let progress,loadingProgress
function followRun(){
  const turn=reviewTurn()
  const session=turn && shownSession(reviewChat())
  if(!online || session?.agent?.live!==true || session.turnId!==turn.turnId || !['running','queued'].includes(session.state) ||
    (session.self && session.self!==state.self)) return progress?.follow(null)
  if(!progress){
    loadingProgress??=import('./chat-progress.js').then(({chatProgress})=>{
      progress=chatProgress({content,read:readProgress,finish:()=>refresh(true)})
      followRun()
    }).catch(()=>{}) // Ordinary state and receipt polling still work on older installations.
    return
  }
  // A pending device action replaces the usual answer bubble. Keep that
  // proposal fully visible, with its own controls, alongside the live entry.
  const node=popup?popup.host.closest('.la-body').querySelector(':is(.la-log,.la-preview):not([hidden]) .chat-turn:last-of-type'):rows.get(turn)?.node
  const anchor=node?.querySelector('.answer>div>:is(.bubble,.job)')
  progress.follow(session,scopeOf(state),anchor,state.devices)
}
async function readProgress(body,signal){
  const scope=scopeOf(state)
  const packet=await api('sessions',body,signal)
  const row=packet?.session
  if(!signal.aborted && scope===scopeOf(state) && row?.chatId===body.chatId && row.turnId===body.turnId &&
     row.agent?.live && Number.isSafeInteger(packet.cursor) && row.agent.serial===packet.cursor &&
     (row.agent.handoff || row.agent.browserControl || handoff || handoffPulse || !$('#session-takeover').hidden)){
    syncHandoff(row)
    renderControls()
  }
  return packet
}
let agentSetupQueued=false
// Resolve availability from the current owner snapshot at send time. Neither
// a draft nor a saved conversation chooses the provider for its next turn.
const canUseAgent=()=>state.agent?.enabled===true && belongsToOwner({},state)
const discover=(data,signal)=>api('agent',data,signal)
const permissions=chatProviderPicker({button:$('#composer .la-options'),discover,settings:requestAgentSetup})
function permissionContext(){
  const chatId=view==='chat'?current?.id:''
  const row=chatId && state.chatSessions?.find(s=>s.chatId===chatId)
  const agent=chatAgent(state.agent,target)
  return {agent,scope:scopeOf(state),chatId,target,machineName:targetDevice(target)?.name,
    eligible:(canUseAgent() || agent?.phoneOnly && belongsToOwner({},state)) && !input.dataset.reviewTarget && !row?.parentChatId && !row?.scheduleId && !row?.agentGoalId &&
      !row?.goalId && !(chatId && current?.automation)}
}
let universe,localUniverse,linkedUniverse,universeChoice
const localUniverseRuntime={local:true,unlock:()=>api('local-universe-unlock',{})}
const universeRuntime={link:'https://luma.kaikoh.io/workspace/universes',
  unlock:()=>api('universe-unlock',{}),
  status:()=>api('universe-enrollment',{op:'status'}),remove:()=>api('universe-enrollment',{op:'remove'})}
let universeView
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
references.chats=()=>historyList.map(chat=>({...chat,items:chat.items.filter(item=>ownerRow(item))}))
const chatRefs=mentionField(input,{references,checkLength:false,buttonHost:$('#composer .flex'),
  enabled:()=>canUseAgent() && ['home','chat'].includes(view),
  machine:{
    current:()=>target,
    allows:id=>!!targetDevice(id) && (state.assistance?.session?.hosting!==false || state.assistance.session.target===id),
    select:id=>{
      target=id
      delete input.dataset.reviewTarget
      if(view==='chat' && current){current.target=id;persist()}
      render()
    }
  }
})
input.after(chatRefs.element)
const uploads=composerFiles(input,$('#composer .flex'))
const results=chatResults(input,{open:openLuma,navigate:navigateLuma,issue:toast})
function agentChat(ctx){
  return ctx.eligible && ctx.agent?.chatProviders===true && ctx.agent.lumaAgent===true
}
const linkedWork=()=>view==='chat' && current?.items.at(-1)?.linked && activePhase(current.items.at(-1).phase) && !visibleTurn()
const locked=()=>view==='chat' && (linkedWork() || submitting.has(current) || ['sending','checking'].includes(visibleTurn()?.phase))
let routed=false
let historyList=[],historyBase=''
const linkedFeed=linkedChatFeed()
let portalTurns=[]
const linkedMessage='This task started in the portal. Live controls are unavailable for this turn.'
function projectHistory(items=portalTurns){
  portalTurns=items
  historyList=projectPortalChats(historyList,items,chat=>{
    watches.delete(chat)
    if(chat===current) mountedChat=null
  })
  if(current && !historyList.includes(current)){
    // A removed link should neither expose its transcript nor turn a draft
    // into an automatic submission in a different conversation.
    current=null
    if(view==='chat'){
      view='home'
      writeRoute(screenPath('home'),true)
    }
  }
}
function linkedHead(chat){
  const end=chat?.items.at(-1)
  if(!end?.linked) return
  const {turnId,updatedAt,target,requestedTarget,luma,phase,linkedControl,linkedStopOnly,agent,delegates,parentChatId,parentTurnId}=end
  return linkedSession(state,{chatId:chat.id,turnId,target,requestedTarget,luma,state:phase,updatedAt,
    linked:true,linkedControl,linkedStopOnly,agent,delegates,parentChatId,parentTurnId,detail:activePhase(phase) && !linkedControl?linkedMessage:''})
}
const shownSession=chat=>linkedHead(chat) || state.chatSessions?.find(s=>s.chatId===chat?.id)
function displayedSessions(){
  const sessions=state.chatSessions||[]
  if(!portalTurns.length) return sessions
  const heads=new Map(sessions.map(s=>[s.chatId,s]))
  for(const c of historyList){
    const linked=linkedHead(c)
    if(linked) heads.set(c.id,linked)
  }
  return [...heads.values()].sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt))
}
function recentChats(){
  if(!portalTurns.length) return historyList
  const times=new Map(displayedSessions().map(s=>[s.chatId,Date.parse(s.updatedAt)||0]))
  return [...historyList].sort((a,b)=>(times.get(b.id)||0)-(times.get(a.id)||0))
}
const localChats=()=>localStorage.getItem('chats')||'[]'
try { historyBase=localChats();historyList=readChats(historyBase) } catch {}
function reconcileHistory(){
  const raw=localChats()
  if(raw===historyBase) return false
  const previous=new Map(historyList.map(c=>[c.id,c]))
  historyList=mergeChats(readChats(historyBase),historyList,readChats(raw),chat=>{
    watches.delete(chat)
    for(const item of chat.items) statusRequests.delete(item)
    if(chat===current) mountedChat=null
  })
  historyBase=raw
  if(portalTurns.length) projectHistory()
  const retained=new Set(historyList)
  if(!retained.size){drafts.delete(homeDraft);drafts.delete(screenDraft);permissions.clear()}
  for(const c of previous.values()) if(!retained.has(c)){drafts.delete(c.id);permissions.forget(c.id);queuedMessages.remove(c.id)}
  if(current && !retained.has(current)){
    current=null
    if(view==='chat'){
      view='home'
      input.value=''
      adjust()
      writeRoute(screenPath('home'),true)
    }
  }
  return true
}
window.addEventListener('storage',event=>{
  if(event.storageArea!==localStorage || event.key!==null && event.key!=='chats') return
  try{
    if(reconcileHistory() && routed) render()
  }catch{toast('Could not refresh the local chat list.')}
})
const persist=(replace=false)=>{
  try{
    if(!replace) reconcileHistory()
    const saved=[]
    historyList=historyList.filter(c=>{
      const local=localConversation(c)
      if(!local) return true
      if(saved.length>=35 && !activeTurn(c) && c!==current && !queuedMessages.get(c.id)) return false
      saved.push(local)
      return true
    })
    const raw=JSON.stringify(saved)
    if(replace || raw!==historyBase) localStorage.setItem('chats',raw)
    historyBase=raw
  }catch { toast('Chat storage is full. Clear old history in Settings.') }
}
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
const empty=(key,title,detail)=>`<div class="empty">${icon(key)}<strong>${title}</strong><p>${detail}</p></div>`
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
let engineShell,enginePage,seeds,products,entries,universeAsk=null,machineWork,pageDoors,chats,thisMac=null,openingMac=false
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
      modal:element=>{
        modal('Luma','')
        $('#modal .modal-body').append(element)
        return ()=>{if(element.isConnected && dialog.open) close(false)}
      },
      scope:()=>scopeOf(state),
      online:()=>online})
    // Chats (Contract 5.14, 9): nothing of them is loaded while the class chat stands at today.
    const chatsOn=()=>engineShell.on('chat')
    if(chatsOn()){
      const made=await import('./app-chats.js')
      Object.assign(pages,made.chatPages())
      chats=made.appChats({shell:engineShell.shell,on:chatsOn,navigate,storage:localStorage,list:()=>JSON.parse(localChats())})
    }
    // Work on a machine (Contract 5.20): nothing of it is loaded while the class browser stands at today.
    if(engineShell.on('browser')){
      const made=await import('./app-machines.js')
      await made.sessionBlocks(engineShell.shell,engineShell.on)
      pageDoors=made.pageDoors(engineShell.shell)
      $('#chat-browsers').prepend(openPageForm)
      machineWork=made
    }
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
    !historyList.some(activeTurn) && !state.jobs.some(j=>j.status==='running'||j.status==='pending')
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
    await linkedFeed.sync(updated,data=>api('sessions',data,AbortSignal.timeout(6000)),projectHistory)
    if(reread) return
    if(updated.engine && !engineShell) await loadEngine()
    if(reread) return
    syncTurns(updated.chatSessions||[])
    online=true
    const activeGoals=new Set(state.goals.filter(g=>g.state==='active').map(g=>g.id))
    const finished=updated.goals.some(g=>g.state==='review' && activeGoals.has(g.id))
    if(scopeOf(updated)!==scopeOf(state)){
      queuedMessages.clear()
      steering=null
      tmuxReceipts=new WeakMap()
      leaveNote()
      progress?.stop()
      drafts.clear()
      permissions.clear()
      uploads.restore()
      chatRefs.restore()
    }else if(workflowScope(updated)!==workflowScope(state)) leaveNote()
    if(state.cloud?.machineId!==updated.cloud?.machineId || state.cloud?.signedIn!==updated.cloud?.signedIn){
      linkedUniverse?.lock()
      universeChoice=undefined
      if(universeView){universeView.dispose();universeView=undefined;sections.delete('page')}
    }
    const previousDraft=firstDraft()
    state=updated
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
    if(invite && state.managedDevices.some(d=>d.accountId===invite.accountId && !invite.ids.includes(d.id))){
      const paired=state.managedDevices.find(d=>d.accountId===invite.accountId && !invite.ids.includes(d.id))
      invite=null
      close()
      toast(paired.name+' connected')
      celebrate()
    }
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
    phone.sync()
    previews?.close()
    assist.status()
    progress?.stop()
    syncTakeover()
    if([401,403].includes(e.status)){
      leaveNote()
      linkedFeed.clear()
      if(portalTurns.length){projectHistory([]);render()}
      clearHandoff()
      if(pairingSession || invite || workspacePanel) close(false)
    }
    else handoff?.sync()
    agent.syncFiles()
    renderConnection()
    if(waitingBanner.isConnected || outboundReview || $('#agent-decision') || view==='pool' || view==='advanced' || view==='schedules' || view==='notes' || $('#content [data-do=review-outbound], [data-handoff], [data-state=attention] .cl-state') ||
      (view==='chat' && $('#content .agent-continue, #content .chat-outputs, #session-pause:not([hidden]), #content [data-do=review-schedule], #schedule-agent[data-chat]')) ||
      (view==='activity' && $('#ready-heading'))) render()
    else validateResume?.()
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
let countdownTimer
function updateTimers(){
  clearTimeout(countdownTimer)
  if(!invite && !workspacePanel?.deadline && !state.timers.length && view!=='goals') return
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
let chatIndex,updateOverview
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
  // Only a stored name that changed replaces what stands in the field.
  if(changed('profile-name',state.profile?.name)) $('#profile-name').value=state.profile?.name||''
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
    entry.querySelector('span').textContent=signedIn?(state.cloud.paired?'Manage Luma sync':'Pair this workspace'):'Sign in or create account'
    entry.dataset.do=signedIn?'cloud-info':'cloud-sign-in'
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
// Only the coordinator knows when the task is between tools. Stored progress
// may predate a restart, an approval or another window's Stop.
function canPause(task){
  if(!online || !task?.text?.trim() || !['queued','running'].includes(task.phase) || current?.items.at(-1)!==task) return false
  const session=state.chatSessions?.find(s=>s.chatId===current.id)
  return session?.turnId===task.turnId && !session.browserStart && session.state===task.phase && !session.agent?.pending && session.agent?.canPause===true
}
function renderControls(){
  const ctx=permissionContext()
  const row=ctx.chatId && latestLuma(ctx.chatId)
  results.sync(row && row.turnId===current?.items.at(-1)?.turnId?row:null,state.devices)
  if(view==='home' || view==='chat'){
    permissions.sync(ctx)
  }else permissions.close()
  const d=targetDevice(target)
  if(!d) return
  syncTakeover()
  const task=visibleTurn(),browser=browserTask(task)
  const active=!!task && !['sending','checking'].includes(task.phase)
  if(steering && (task!==steering || browser || task?.linkedStopOnly || !active)) steering=null
  const pausable=canPause(task)
  const proposal=task?.agent?.pending && state.jobs.find(j=>j.id===task.agent.pending)
  const reviewing=proposal?.status==='pending' && !proposal.approvedUntil
  const queue=view==='chat' && queuedMessages.get(current?.id)
  const reply=active && manualReplyId()
  if(!changed('controls',[view,ctx.chatId,state.devices,target,input.dataset.reviewTarget,task?.turnId,task?.phase,reviewing,task?.assigned,task?.target,task?.linked,task?.linkedStopOnly,browser,pausable,!!steering,reply,queue?.turnId,queue?.review,locked(),canUseAgent(),state.agent,withAI(),state.profile.name,new Date().getHours()])){
    if(view==='home' || view==='chat') uploads.sync(agentChat(ctx) && !ctx.agent.phoneOnly,ctx.chatId)
    return
  }
  const bar=$('#session-bar')
  const steer=$('#session-steer'),pause=$('#session-pause'),focus=document.activeElement
  let stop=$('#session-stop')
  // A press begun on one turn must never stop its successor.
  if(stop.dataset.id!==(active?task.turnId:'')){
    const previous=stop
    stop=previous.cloneNode(true)
    stop.dataset.id=active?task.turnId:''
    previous.replaceWith(stop)
    if(focus===previous) focusComposer()
  }
  pause.hidden=!pausable
  pause.disabled=locked()
  pause.dataset.id=pausable?task.turnId:''
  pause.toggleAttribute('data-do',pausable)
  if(pausable) pause.dataset.do='pause-turn'
  steer.hidden=!active || browser || !!task?.linkedStopOnly
  steer.disabled=locked()
  steer.setAttribute('aria-checked',String(!!steering))
  steer.lastElementChild.textContent=steering?'Cancel steering':'Steer'
  if(view==='home' || view==='chat') uploads.sync(agentChat(ctx) && !ctx.agent.phoneOnly,ctx.chatId)
  bar.hidden=!active
  $('#send').hidden=active
  if(active){
    const name=targetDevice(task.assigned||task.target)?.name||'Unavailable machine'
    const title=(reviewing?'Needs approval':turnStates[task.phase])+' · '+name
    if($('#session-state').textContent!==title) $('#session-state').textContent=title
    $('#session-hint').textContent=browser?browserHint:steering?$('#steer-help').textContent:
      reply?'Press Enter to send new instructions now. Sending a message does not confirm the device step.':
      'Press Enter to send a follow-up when this task finishes. Choose Steer in More actions to change the task now.'
    stop.disabled=locked()
  }
  if((focus===pause || focus===steer || focus===stop) && (!active || focus.hidden || focus.disabled)) focusComposer()
  agent.controls(canUseAgent() || !!ctx.agent?.phoneOnly,view==='home')
  const hint=linkedWork()?'Reply when this task finishes…':steering?'What should I change?':
    reply?'Send a follow-up…':active?'Queue a follow-up…':'Ask Luma…'
  if(input.placeholder!==hint) input.placeholder=hint
  if(active) input.setAttribute('aria-describedby','session-hint')
  else input.removeAttribute('aria-describedby')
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
  $('#queued-follow-up').hidden=!queue
  $('#queued-follow-up span').textContent=queue?(queue.review?'Needs review · ':'Queued · ')+queue.text:''
  $('#edit-follow-up').hidden=!queue?.review
  $('#cancel-follow-up').textContent=queue?.review?'Discard':'Cancel'
  updateSubmit()
  $('#send').innerHTML=locked() && !linkedWork()?icon('RefreshCw','spin'):icon('ArrowUp')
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
// A proposal is actionable only in its originating owner's current turn.
// The selected composer destination may already belong to the next message.
const decidedJobs=new Set()
function decisionFor(item,job,floating){
  const thread=floating || current
  const settings=state.agent
  const row=state.chatSessions?.find(s=>s.chatId===thread?.id)
  const phone=phoneTurn(settings,row)
  if(!job?.id || !online || (floating?submitting.has(thread):locked()) || (!settings?.enabled && !phone) || settings.canConfigure===false ||
    item!==(floating?activeTurn(thread):visibleTurn()) || item!==thread?.items.at(-1) || !historyList.includes(thread) ||
    !ownerRow(thread) || !ownerRow(item) || !item.turnId || item.received || item.phase!=='running' ||
    item.jobId || item.agent?.pending!==job.id || job.status!=='pending' || job.from!==state.self ||
    job.approvedUntil || job.canApprove===false || job.canReview===false || approving.has(job.id) ||
    !Object.hasOwn(actions,job.action) || ['shortcut','goal'].includes(job.action) ||
    typeof job.value!=='string' || !job.value || (job.fromAccountId && job.fromAccountId!==state.account.id)) return
  if(!ownerRow(row) || row.turnId!==item.turnId || row.state!=='running' || row.jobId || row.goalId ||
    row.agent?.pending!==job.id || row.agent.handoff || row.target!==job.target ||
    item.target!==(row.requestedTarget||row.target) || (!phone && (!settings.name || row.agent.provider!==settings.name)) ||
    item.agent.provider!==row.agent.provider) return
  const local=job.target===state.self,device=targetDevice(job.target)
  if(!device?.online || device.shared || device.accountId!==state.account.id ||
    !device.capabilities.includes(job.action) || (!local && !canReview(job))) return
  const takeover=row.agent.takeoverJob===job.id
  const key=JSON.stringify([scopeOf(state),thread.id,item.turnId,row.requestedTarget,job.id,job.createdAt,
    job.target,device.name,device.platform,job.action,job.value,job.summary,settings.provider,row.agent.provider,
    settings.runRevision,settings.revision,settings.external,takeover,chatApprovalScope(job)])
  return {key,takeover,local,item,job,chat:thread,floating}
}
function sameDecision(proposal){
  const job=state.jobs.find(j=>j.id===proposal.job.id)
  return proposal.chat===(proposal.floating?popup?.chat:current) && decisionFor(proposal.item,job,proposal.floating)?.key===proposal.key
}
const valueTitle=action=>'Exact value'+(action==='timer'?' in seconds':action==='volume'?' in percent':'')
function releaseJob(job,forChat=false){
  if(forChat && !chatApprovalScope(job)) throw Error('This approval is no longer available.')
  const grant=forChat?{scope:'chat'}:{}
  return job.target===state.self
    ?api('jobs/'+encodeURIComponent(job.id)+'/resolve',{status:'running',...grant})
    :api('jobs/'+encodeURIComponent(job.id)+'/approve',grant,AbortSignal.timeout(15000))
}
function reviewOutbound(id,proposal){
  const find=()=>state.jobs.find(j=>j.id===id)
  const job=find()
  if(proposal?!sameDecision(proposal):!canReview(job)) return toast('This request is no longer available to review here.')
  const scope=scopeOf(state)
  const device=targetDevice(job.target)
  const matches=()=>{
    const next=find(),destination=targetDevice(job.target)
    if(proposal) return sameDecision(proposal)
    return canReview(next) && next.target===job.target && next.createdAt===job.createdAt &&
      next.action===job.action && next.value===job.value && next.summary===job.summary &&
      destination.name===device.name && destination.platform===device.platform
  }
  const grant=proposal && chatApprovalScope(job)
  modal('Review request',`<section id="outbound-review">
    <div class="outbound-target">${deviceIcon(device)}<div>Destination<bdi>${esc(device.name)}</bdi></div></div>
    <div class="outbound-label">Action</div>
    <div class="outbound-action">${tile(job.action)}<div><b>${actions[job.action][2]}</b><div dir="auto">${esc(job.summary)}</div></div></div>
    <div class="outbound-label" id="outbound-label">${valueTitle(job.action)}</div>
    <pre id="outbound-value" dir="auto" tabindex="0" aria-labelledby="outbound-label"></pre>
    <p id="outbound-hint" role="status">${grant?'For this chat only · '+esc(grant):'The destination can run this once without another prompt. Wait for its receipt to confirm it ran.'}</p>
    <div class="row"><button type="button" class="btn primary" id="outbound-confirm" aria-describedby="outbound-hint">
      <span>${grant?'Approve once':'Approve &amp; run on <bdi>'+esc(device.name)+'</bdi>'}</span></button>
      ${grant?'<button type="button" class="btn" id="outbound-chat" aria-describedby="outbound-hint">Approve for this chat</button>':''}
      ${button('close','Back')}</div>
  </section>`)
  // Setting the text node directly preserves CRLF and leading newlines too.
  $('#outbound-value').textContent=job.value
  const confirm=$('#outbound-confirm'),hint=$('#outbound-hint'),back=$('#outbound-review [data-do=close]')
  const chat=$('#outbound-chat')
  let sent=false,stale=false
  const mounted=()=>outboundReview?.validate===validate && dialog.open && confirm.isConnected
  function invalidate(message){
    stale=true
    confirm.disabled=true
    if(chat) chat.disabled=true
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
  async function submit(forChat){
    if(confirm.disabled || !validate()) return
    if(document.activeElement===confirm || document.activeElement===chat) back.focus({preventScroll:true})
    confirm.disabled=true
    if(chat) chat.disabled=true
    confirm.textContent='Checking request…'
    hint.textContent='Checking the latest request and device access…'
    // A dismissal, failed read, or change in either party cancels this check.
    await refresh(true)
    if(!validate()) return
    if(proposal && document.hidden) return invalidate('Reopen this review when you’re ready.')
    sent=true
    approving.add(id)
    confirm.textContent='Sending approval…'
    hint.textContent=forChat?'Approving for this chat. Closing this window won’t cancel it.':'Sending this approval once. Closing this window won’t cancel it.'
    back.textContent='Close'
    render()
    let problem
    try{
      await releaseJob(job,forChat)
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
  confirm.onclick=()=>submit(false)
  if(chat) chat.onclick=event=>{if(event.isTrusted) void submit(true)}
}
function decisionCard(card,proposal){
  const {job,item,chat,takeover,local}=proposal
  const {id}=job,previous=decidedJobs.has(id)
  const grant=!previous && chatApprovalScope(job)
  card.classList.add('agent-decision')
  card.id='agent-decision'
  card.setAttribute('aria-labelledby','decision-title')
  card.innerHTML=`<div class="decision-head">${tile(job.action)}
    <div><div class="decision-by"><bdi>${esc(item.agent.provider)}</bdi> · Needs approval</div>
      <h3 id="decision-title">${actions[job.action][2]} on <bdi>${deviceName(job.target)}</bdi></h3></div></div>
    ${job.summary && job.summary!==job.value?`<p class="decision-summary" dir="auto">${esc(job.summary)}</p>`:''}
    <div id="decision-label">${valueTitle(job.action)}</div>
    <pre id="decision-value" tabindex="0" dir="auto" aria-labelledby="decision-label"></pre>
    ${grant?`<p id="decision-scope">For this chat only · <bdi>${esc(grant)}</bdi></p>`:''}
    <p id="decision-status" tabindex="-1" role="status">${previous?'Check the device before trying again. Choose Review to check this request.':
      takeover?'Choose Take over to cancel this step and do it yourself.':'Agent waits for a receipt before continuing.'}</p>
    <div class="decision-buttons">
      ${previous?'':'<button type="button" class="btn primary" id="decision-once" aria-describedby="decision-title decision-value">Approve once</button>'}
      ${grant?'<button type="button" class="btn" id="decision-chat" aria-describedby="decision-title decision-value decision-scope">Approve for this chat</button>':''}
      ${takeover && !previous?'<button type="button" class="btn" id="decision-takeover" aria-describedby="decision-status">Take over</button>':''}
      <button type="button" class="btn" id="decision-steer" aria-describedby="steer-help">Steer</button>
      <button type="button" class="btn" id="decision-review" aria-haspopup="dialog">Review</button>
      ${button(local?'decline':'cancel','Decline','',id)}
    </div>`
  card.querySelector('#decision-value').textContent=job.value
  const status=card.querySelector('#decision-status')
  // The page can show another job while this dialog is open. Keep IDs
  // and accessibility references unique on each surface.
  if(proposal.floating){
    for(const element of [card,...card.querySelectorAll('[id],[aria-labelledby],[aria-describedby]')]){
      for(const name of ['id','aria-labelledby','aria-describedby']){
        const value=element.getAttribute(name)
        if(value) element.setAttribute(name,value.replace(/(^| )(agent-decision|decision-)/g,'$1popup-$2'))
      }
    }
  }
  let checking=false
  card.onclick=async event=>{
    const pressed=event.target.closest('button')
    if(!event.isTrusted || !pressed?.id || pressed.disabled || checking || event.detail>1) return
    const valid=()=>card.isConnected && !document.hidden && !dialog.open && sameDecision(proposal)
    if(!valid()) return toast('The request changed. Check the latest step.')
    const action=pressed.id.replace(/^popup-/,'')
    if(action==='decision-steer'){
      if(!proposal.floating) return setSteering(item)
      const steer=$('#la-panel .la-steer')
      if(steer.getAttribute('aria-pressed')!=='true') steer.click()
      return
    }
    if(action==='decision-review') return reviewOutbound(id,proposal)
    const take=action==='decision-takeover',forChat=action==='decision-chat'
    if(decidedJobs.has(id) || (take?!takeover:forChat?!grant:action!=='decision-once')) return
    checking=true
    status.textContent='Checking this step and its destination…'
    if(card.contains(document.activeElement)) status.focus({preventScroll:true})
    for(const b of card.querySelectorAll('button')) b.disabled=true
    // No optimistic execution. A new turn, host, permission, provider or
    // navigation during this read invalidates this particular click.
    await refresh(true)
    if(!valid() || decidedJobs.has(id)){
      if(card.isConnected){
        checking=false
        for(const b of card.querySelectorAll('button')) b.disabled=false
        status.textContent='Check the latest step before trying again.'
      }
      return
    }
    decidedJobs.add(id)
    if(decidedJobs.size>64) decidedJobs.delete(decidedJobs.values().next().value)
    approving.add(id)
    status.textContent=take?'Requesting control…':'Sending your approval…'
    let notice
    try{
      if(take){
        const result=await api('sessions',{op:'takeover',jobId:id,chatId:chat.id,turnId:item.turnId},AbortSignal.timeout(15000))
        if(result?.ok!==true) throw Error()
      }else await releaseJob(job,forChat)
    }catch(error){
      notice=error.status && error.status<500?error.message:
        'Couldn’t confirm your decision. Check the machine before trying again.'
    }finally{
      await refresh(true)
      approving.delete(id)
      render()
    }
    if(proposal.floating?popup?.chat!==chat:current!==chat || view!=='chat') return
    if(notice) toast(notice)
    else if(take && reviewTurn()===item && handoff?.node && document.activeElement===document.body){
      handoff.node.tabIndex=-1
      handoff.node.focus()
    }
  }
}
function jobCard(job,turn){
  if(!job) return '<p class="meta">Receipt no longer available.</p>'
  const [symbol,status]=badges[job.status]
  const origin=job.fromDeviceName && job.from!=='mac'?esc(job.fromAccountName+' · '+job.fromDeviceName):deviceName(job.from)
  const route=job.from===job.target?deviceName(job.target):origin+' → '+deviceName(job.target)
  const approval=job.status==='pending' && job.target==='mac'
  // Keep legacy job review available for ordinary requests. A stale Agent
  // proposal must not turn back into an unguarded local Run button here.
  const guarded=turn?.agent?.pending===job.id && job.action!=='shortcut' &&
    (approval || state.agent?.canConfigure!==undefined || !state.agent?.enabled || job.canApprove===false)
  const sending=approving.has(job.id),review=!guarded && canReview(job)
  const reviewButton=review?`<button class="btn primary" aria-haspopup="dialog" data-do="review-outbound" data-id="${esc(job.id)}">
    ${icon('ShieldCheck')}<span>Review on <bdi>${deviceName(job.target)}</bdi></span></button>`:''
  const controls=approval && !sending?
    (guarded?'':button('run','Approve & run','primary',job.id))+button('decline','Decline','',job.id):
    job.status==='pending' && job.from==='mac' && !sending?reviewButton+button('cancel','Cancel request','',job.id):
    ''
  const hint=job.approvedUntil>Date.now()?'Approved. Waiting for a receipt from the destination.':
    sending?'Sending approval…':review?'Review here or on the destination.':'Open Luma on the destination to review this request.'
  return `<article class="job" data-job="${esc(job.id)}" tabindex="-1"><div class="job-head">${tile(job.action)}<div class="meta">${route}<br>${when(job.createdAt)}</div>
    <span class="status ${job.status}">${icon(symbol)}${status}</span></div><h3 dir="auto">${esc(job.summary)}</h3>
    ${job.result?'<div class="result">'+esc(job.result)+'</div>':''}
    ${approval && job.action==='shortcut'?'<div class="result">Review the named shortcut before running. It can perform multiple actions.</div>':''}
    ${guarded && !sending && job.status==='pending' && !job.approvedUntil?'<div class="result">Check the current request and device access in History.</div>':
      !approval && job.status==='pending'?`<div class="result">${hint}</div>`:''}
    ${controls?'<div class="row">'+controls+'</div>':''}</article>`
}
const chatBusy=chat=>submitting.has(chat) || !!activeTurn(chat)
function checkpoint(thread=view==='chat'?current:null){
  if(!thread || !historyList.includes(thread) || chatBusy(thread)) return
  const session=state.chatSessions?.find(s=>s.chatId===thread.id)
  const destination=resumableSession({state,session,chat:thread,online})
  if(!destination) return
  const device=targetDevice(destination)
  const scope=JSON.stringify([scopeOf(state),state.agent,session.updatedAt,device.name,device.accountId,device.accountName])
  return {turnId:session.turnId,target:destination,scope,revision:state.agent.revision}
}
function chatTurn(msg,i,job,activeGoal,files,canContinue,canSchedule,outputs){
  const progress=msg.detail || ({sending:'Sending…',checking:'Checking with the coordinator…',running:'Working in the background…',queued:'Queued on the coordinator.',waiting:'Waiting for a result.',stopped:'Stopped.',failed:'This request could not finish.',complete:'Complete.',review:'Ready for your review.'})[msg.phase]
  return `${msg.text?`<div class="user bubble">${esc(msg.text)}</div>`:''}
    <div class="answer ${job?.status==='pending'?'waiting':''}">${chatAvatar}<div>
    ${agent.trace(msg,i,files,outputs)}
    ${msg.jobId || (msg.agent?.pending && job)?jobCard(job,msg):`<div class="bubble">${msg.reply?'':esc(progress || 'Request interrupted. Check History.')}</div>
    ${pool.choice(msg.offerId)}
    ${canContinue?`<div class="agent-continue">${button('continue-agent','Continue','',msg.turnId)}<span>Pick up from verified work</span></div>`:''}
    ${canSchedule?`<div class="row plan-chat"><button type="button" class="btn primary" data-do="review-schedule" data-id="${esc(msg.turnId)}" aria-haspopup="dialog">${icon('CalendarClock')}Review schedule</button></div>`:''}
    ${msg.timing?.mode==='prompt' && schedules.canSchedule()?button('plan-time',icon('CalendarClock')+'Review schedule','primary',i):''}
    ${activeGoal?`${msg.detail && activeGoal.state!=='planned'?`<p class="meta turn-detail">${esc(msg.detail)}</p>`:''}<div class="row plan-chat">${msg.timing?button('plan-time',icon('CalendarClock')+'Review schedule','primary',i):''}${button('sched-view',activeGoal.state==='planned'?'Review plan':'View goal',msg.timing?'':'primary',msg.goalId)}</div>`:''}
    ${msg.reply?`<div class="answer-label">${msg.model?`<span dir="auto">${esc(msg.model)}</span>`:''}${small('copy-answer','Copy','Copy answer',i)}${small('save-answer','StickyNote','Save answer as note',i)}</div>`:''}`}
    </div></div>`
}
// A running Agent can report new steps every poll. Patch just that answer,
// keeping earlier file buttons, selections and disclosures intact.
let mountedChat,rows=new WeakMap()
let tmuxReceipts=new WeakMap()
const resultScopes=new WeakMap()
function resultScope(floating){
  const thread=floating || current
  if(!online || (!floating && view!=='chat') || !thread || !ownerRow(thread) || !historyList.includes(thread) ||
     state.agent?.canConfigure===false || agent.fileChat(thread)!==thread) return
  const session=state.chatSessions?.find(s=>s.chatId===thread.id)
  if(ownerRow(session)) return scopeOf(state)
}
// Link to the existing, live approval surface. A past browser receipt never
// performs a takeover, opens a URL or replays an action.
function resultLink(msg,valid){
  const link=document.createElement('button')
  link.type='button'
  link.className='output-toggle output-jump'
  link.hidden=true
  link.onclick=()=>{
    if(!valid() || !link.isConnected || link.hidden || dialog.open || reviewTurn()!==msg) return
    const dest=handoff && handoffRequest()?.key===handoff.key?handoff.node:
      takeoverKey && tabOffer()?.key===takeoverKey?$('#session-takeover'):null
    if(!dest || dest.hidden) return
    if(dest===handoff?.node) dest.tabIndex=-1
    dest.focus({preventScroll:true})
    dest.scrollIntoView({block:'nearest'})
  }
  return link
}
let activeLink
function syncResultLink(){
  const msg=reviewTurn()
  const link=msg && (popup?popup.host.closest('.la-body').querySelector(':is(.la-log,.la-preview):not([hidden]) .chat-turn:last-of-type'):rows.get(msg)?.outputs?.node)?.querySelector('.output-jump')
  if(activeLink && link!==activeLink) activeLink.hidden=true
  activeLink=link
  if(!link) return
  const label=online && handoff?'Review request':online && takeoverKey?'View tab controls':''
  if(link.textContent!==label) link.textContent=label
  if(link.hidden===!!label) link.hidden=!label
}
function turnOutputs(msg,index,latest,scope,previous,floating){
  const a=msg.agent
  if(!scope || !ownerRow(msg)) return false
  if(!msg.turnId || !Array.isArray(a?.steps)) return
  const steps=a.steps.slice(-32).filter(s=>s?.state==='done' && ['file','action','browser'].includes(s.kind))
  if(!steps.length) return
  if(!resultScopes.has(msg)) resultScopes.set(msg,scope)
  if(resultScopes.get(msg)!==scope) return false
  const files=Array.isArray(a.files)?a.files.slice(0,16).filter(f=>agent.validFile(f) && latest.get(f.name)===index):[]
  const machine=id=>{
    const d=targetDevice(id)
    return d?.shared?d.accountName+' · '+d.name:d?.name
  }
  const thread=floating || current,turnId=msg.turnId
  const receipt=step=>step.kind==='action' && state.jobs.find(j=>j.id===step.jobId &&
    j.from===state.self && j.target===step.target && j.status==='done' &&
    (!j.fromAccountId || j.fromAccountId===state.account.id))
  const key=JSON.stringify([scope,turnId,index,steps,files.map(f=>[f,a.files.indexOf(f)]),steps.map(s=>[machine(s.target),!!receipt(s)])])
  if(previous?.key===key) return previous
  const node=document.createElement('div'),shown=new Set()
  const valid=()=>thread===(floating?popup?.chat:current) && thread.items[index]===msg && msg.turnId===turnId && scope===resultScope(floating)
  const rendered=renderOutputs(node,{agent:{steps,files},machine,valid,
    fileActions:file=>{
      shown.add(file.name)
      return agent.fileActions(file,index,a.files.indexOf(file))
    },
    read:(file,signal)=>agent.verifiedText(thread,file,signal),
    actions:step=>{
      if(step.kind==='browser') return resultLink(msg,valid)
      if(!receipt(step)) return
      const link=document.createElement('button')
      link.type='button'
      link.className='output-toggle'
      link.textContent='View in History'
      link.onclick=()=>{
        if(!valid() || !link.isConnected || dialog.open || !receipt(step)) return
        navigate('activity')
        if(view!=='activity') return
        const card=jobElement(step.jobId)
        card?.focus({preventScroll:true})
        card?.scrollIntoView({block:'center'})
      }
      return link
    }})
  if(rendered) return {node,key,shown}
}
function clearResults(){
  for(const host of $$('#content .chat-outputs')) renderOutputs(host)
}
function canOpenInventory(check){
  if(!check || !online || !ownerRow({})) return false
  const id=check.target
  if(id==='mac') return pool.canInspect()
  const d=targetDevice(id)
  return !!(d?.online && !d.shared && d.accountId==='owner' && ['macos','linux'].includes(d.platform) &&
    (check.access || (target===id && !input.dataset.reviewTarget && pool.inventoryAccess(id))))
}
function decorateTurn(node,msg,decision){
  if(msg.text?.includes('@')) referenceReceipt(node.querySelector('.user.bubble'))
  if(decision) decisionCard(node.querySelector('.job'),decision)
  const bubble=node.querySelector('.answer .bubble')
  if(bubble && msg.reply){
    if(!msg.offerId && !msg.goalId && !msg.timing && (!msg.phase || msg.phase==='complete'))
      renderRich(bubble,msg.reply)
    else bubble.textContent=msg.reply
  }
  return bubble
}
// Both surfaces patch the same chat components. Only the mount point and
// the destination for draft and file actions differ.
const panelThreads=new WeakMap()
function popupTranscript(dest,row,{chat}){
  const names=state.devices.map(d=>[d.id,d.name,d.shared,d.accountName,d.online])
  chatPatch(names,chat,dest)?.()
  dest.onclick=async event=>{
    const button=event.target.closest('[data-do]')
    if(!button) return
    event.stopPropagation()
    if(!event.isTrusted || button.disabled || !dest.contains(button) || popup?.chat!==chat ||
        lumaTurn(row.chatId,row.turnId)?.chat!==chat) return
    const {do:action,id}=button.dataset
    try{
      if(action==='copy-answer') return await copy(chat.items[+id]?.reply)
      if(action==='save-answer'){
        const box=$('#la-panel .la-compose textarea')
        if(box.value) return toast('Finish your draft before saving this answer.')
        box.value='Note '+chat.items[+id].reply.slice(0,1800)
        box.dispatchEvent(new Event('input',{bubbles:true}))
        box.focus()
        return
      }
      if(['agent-open','agent-copy','agent-download'].includes(action))
        return await agent.command(action,id,()=>popup?.chat)
      if(action==='continue-agent') return continueAgent(id,chat)
      if(action==='review-schedule') return await reviewSchedule(id,chat)
      if(action==='plan-time') return planTime(chat.items[+id])
      await command(action,id,button.dataset.checkpoint,event.detail>0)
    }catch(error){toast(error.message)}
  }
}
function planTime(item){
  return schedules.planAgent(item.timing?.brief||item.text,undefined,item.timing)
}
function chatPatch(names,thread=current,dest){
  const panel=dest && panelThreads.get(dest)
  const fresh=dest?!panel || panel.chat!==thread || panel.items.length>thread.items.length ||
    panel.items.some((m,i)=>m!==thread.items[i] || panel.rows.get(m)?.node.parentNode!==dest):thread!==mountedChat
  const devicesChanged=dest?panel?.names!==JSON.stringify(names):changed('chatDevices',names)
  const cache=fresh?new WeakMap():dest?panel.rows:rows
  const floating=dest && thread
  const latestFiles=new Map()
  const jobs=new Map(state.jobs.map(job=>[job.id,job]))
  const goals=new Map(state.goals.map(g=>[g.id,g]))
  const offers=new Map(state.pool?.offers?.map(o=>[o.id,o]))
  const files=m=>Array.isArray(m.agent?.files)?m.agent.files:[]
  thread.items.forEach((m,i)=>files(m).forEach(f=>latestFiles.set(f?.name,i)))
  const updates=[]
  const resumable=checkpoint(thread),draft=scheduleDraft(thread)
  const scope=resultScope(floating)
  thread.items.forEach((msg,i)=>{
    if(dest && !ownerRow(msg)) return
    const job=jobs.get(msg.jobId||msg.agent?.pending)
    const goal=goals.get(msg.goalId)
    const canContinue=!!resumable && resumable.turnId===msg.turnId && i===thread.items.length-1
    const decision=msg.agent?.pending && job?.status==='pending'?decisionFor(msg,job,floating):null
    const live=msg.linked && activePhase(msg.phase) && i===thread.items.length-1?linkedHead(thread):null
    const detail=live?.detail
    const display=live?{...msg,agent:live.agent,detail}:msg
    const key=JSON.stringify([versions.get(msg),live?.agent,detail,job,canReview(job),approving.has(job?.id),decision?.key,goal?.state,offers.get(msg.offerId),canContinue,msg===draft,
      canOpenInventory(tmuxReceipts.get(msg)),files(msg).map(f=>latestFiles.get(f?.name)),msg.agent && scope])
    const row=cache.get(msg)
    if(!fresh && !devicesChanged && row?.key===key) return
    const outputs=turnOutputs(msg,i,latestFiles,scope,row?.outputs,floating)
    updates.push({msg,key,decision,outputs,markup:chatTurn(display,i,job,goal,latestFiles,canContinue,msg===draft,outputs)})
  })
  if(!fresh && !updates.length) return
  return ()=>{
    if(dest){
      if(fresh){
        for(const host of dest.querySelectorAll('.chat-outputs')) renderOutputs(host)
        dest.replaceChildren()
      }
      panelThreads.set(dest,{chat:thread,items:thread.items.slice(),rows:cache,names:JSON.stringify(names)})
    }else if(fresh){
      clearResults()
      content.innerHTML='<div class="chat"></div>'
      media.prune()
      mountedChat=thread
      rows=cache
    }
    const list=dest || content.firstElementChild
    for(const {msg,key,decision,outputs,markup} of updates){
      const row=cache.get(msg)
      const node=row?.node||document.createElement('div')
      // In a popup a live patch can replace just one turn between transcript updates.
      const expanded=dest && row && [...node.querySelectorAll('details[data-key][open]')].map(d=>d.dataset.key)
      if(!row) node.className='chat-turn'
      if(outputs && outputs===row?.outputs){
        // Keep the disclosure connected during progress and usage updates.
        // Its selection, keyboard focus, scroll position and verified bytes survive.
        while(node.firstChild && node.firstChild!==outputs.node) node.firstChild.remove()
        node.insertAdjacentHTML('afterbegin',markup)
      }else{
        if(row?.outputs) renderOutputs(row.outputs.node)
        node.innerHTML=markup
        if(outputs) node.append(outputs.node)
      }
      if(expanded?.length) for(const d of node.querySelectorAll('details[data-key]')) if(expanded.includes(d.dataset.key)) d.open=true
      const bubble=decorateTurn(node,msg,decision)
      if(dest && msg.reply) bubble?.classList.add('la-reply')
      const check=tmuxReceipts.get(msg)
      if(canOpenInventory(check) && check.chatId===thread.id && check.turnId===msg.turnId)
        tmuxCard(bubble,check,()=>{
          if(!canOpenInventory(check) || (dest?popup?.chat!==thread:view!=='chat' || current!==thread)) return
          navigate('advanced',check.target)
        })
      if(!row) list.append(node)
      cache.set(msg,{node,key,outputs})
    }
  }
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
  if(view!=='desktops' && (view!=='advanced' || advancedMachine!=='mac')) return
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
  if(['computer','manual'].includes(handoffRequest()?.kind) || assist.taskActive) return toast('Finish the current handoff before requesting access.')
  // Preserve the originating chat. Never redirect a draft to another machine.
  if(fromChat && popup){
    if(reviewTarget()!==id) return toast('Select this computer in the popup first.')
  }else if(fromChat){
    if(target!==id && (input.value || uploads.pending || visibleTurn() || input.dataset.reviewTarget))
      return toast('Finish the draft or active turn before choosing another machine.')
  }else startBlankChat(screenDraft)
  if(!fromChat || !popup) target=id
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
function activityGoals(){
  const goals=state.goals.filter(g=>!g.scheduleId)
  const focus=[...goals.filter(g=>g.state==='blocked'),...goals.filter(g=>g.state==='active')].slice(0,4)
  return focus.length?`<div class="heading">Goals in progress</div>
    <div class="agenda">${focus.map(g=>`<button data-do="sched-view" data-id="${esc(g.id)}">${icon(g.state==='blocked'?'CircleAlert':'ListChecks')}<span class="flex cut">${esc(g.scheduleName||g.brief)}</span><span class="meta">${g.state==='blocked'?'Needs help':g.index+' / '+g.steps.length+' steps'}</span>${icon('ChevronRight')}</button>`).join('')}</div>`:''
}
// Keep pending controls, receipts and keyboard focus attached when an
// unrelated request moves, finishes or disappears from the bounded history.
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
    'work-panel':liveSessions({state,history:dashboardChats(),esc,icon,online,busy:chatBusy}),
    'scheduled-work':live,'activity-goals':activityGoals(),'scheduled-next':next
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
let notebook,openingNote,noteRemoval,notePlan,library,notesSeen,noteReads
function leaveNote(keepBackground=false){
  noteReads?.abort()
  openingNote=undefined
  if(keepBackground!==true || !notebook?.editor?.parked){
    notebook?.close()
    notebook=undefined
  }
  if((noteRemoval || notePlan) && dialog.open) close(false)
  library?.dispose()
  library=notesSeen=noteRemoval=noteReads=undefined
  if(view==='notes') sections.delete('page')
}
window.addEventListener('pagehide',leaveNote)
window.addEventListener('pageshow',event=>{if(event.persisted && view==='notes') void refresh(true)})
const noteConflict=error=>error?.status===404 || error?.status===409
function focusNote(id,plan=false){
  if(!id || view!=='notes' || dialog.open || document.activeElement!==document.body) return
  const row=$$('#note-library [data-note]').find(card=>card.dataset.note===id)
  const action=plan && row?.querySelector('.nl-plan') || row?.querySelector('[data-do="edit-note"]')
  ;(action||$('#note-library .library-blank button')||$('#note-library input[type="search"]'))?.focus({preventScroll:true})
}
function sameNotes(a,b){
  // Small unchanged sections are sent in full. The larger ones reuse their
  // immutable array until the snapshot changes.
  return a===b || a?.length===b?.length && a?.every((row,i)=>{
    const next=b[i]
    return next.id===row.id && next.text===row.text && next.pinned===row.pinned &&
      next.createdAt===row.createdAt && next.updatedAt===row.updatedAt && next.draft===row.draft
  })
}
async function editNote(id,pointer){
  if(view!=='notes' || notebook || openingNote || dialog.open || !noteReads) return
  const attempt=openingNote={},signal=noteReads.signal
  const done=openingNotePage(content)
  signal.addEventListener('abort',done,{once:true})
  const active=()=>notebook===attempt || !signal.aborted && view==='notes' && openingNote===attempt
  try{
    const [{notePage},data]=await Promise.all([
      import('/note-editor.js'),api('organizer',{op:'draft',id:id||undefined},signal)])
    if(!active() || dialog.open) return
    if(id && (data.note?.id!==id || !data.note.version)) throw Error('Reopen this note from the current list.')
    done()
    notebook=attempt
    attempt.editor=notePage(content,{...data,references,pointer,filters:noteFilters,reopen:()=>navigate('notes'),
      request:(options,endpoint='organizer')=>{
        if(!active()) throw Error('Reopen this workspace before saving.')
        return api(endpoint,options)
      },
      refresh:result=>library?.update(result),
      closed:(nextId,saved,published)=>{
        if(notebook!==attempt) return
        notebook=undefined
        if(saved){
          toast(published?'Published in your notebook.':published===false?'Draft saved.':'Note saved.')
          if(data.autosave) void Promise.resolve(library?.reload()).then(()=>focusNote(nextId))
          void refresh(true)
        }
        focusNote(id)
      }
    })
    attempt.close=()=>attempt.editor.dispose()
  }catch(error){
    if(notebook===attempt) notebook=undefined
    if(signal.aborted || openingNote!==attempt) return
    if(noteConflict(error)) void library?.reload()
    throw error
  }finally{
    signal.removeEventListener('abort',done)
    done()
    if(openingNote===attempt) openingNote=undefined
  }
}
function openLinkedNote(){
  const id=linkedNote()
  if(!id || view!=='notes' || notebook || !library) return
  void editNote(id==='new'?undefined:id,false).catch(error=>{
    if(view==='notes' && linkedNote()===id) writeRoute('/notes',true)
    toast(error.message)
  })
}
function notes(){
  return libraryHeader('notes','edit-note').outerHTML+
    '<div id="note-library" aria-busy="true"><div class="luma-skeleton" role="status" aria-label="Opening Notes"></div></div>'
}

const noteFilters=()=>library?{notePage:library.page,noteQuery:library.query,noteFilter:library.filter}:{}
async function removeNote(id){
  const review=noteRemoval
  if(!review || review.id!==id || view!=='notes' || !dialog.open) return
  try{
    const result=await api('organizer',{...noteFilters(),op:'remove',kind:'notes',id,version:review.version})
    if(noteRemoval===review){
      library?.update(result)
      close()
      focusNote(id)
    }
    void refresh(true)
  }catch(error){
    if(noteRemoval!==review) return
    if(noteConflict(error)){
      $('#modal [data-do="erase-note"]')?.remove()
      $('#modal .row [data-do="close"]')?.focus()
      void library?.reload()
    }
    throw error
  }
}
async function mountLibrary(host){
  notebook?.editor?.resume?.()
  noteReads?.abort()
  const {signal}=noteReads=new AbortController()
  const active=()=>!signal.aborted && view==='notes' && host.isConnected && host===document.getElementById('note-library')
  try{
    const [{noteLibrary},{noteLines}]=await Promise.all([import('/note-library.js'),import('/note-lines.js')])
    if(!active()) return
    notesSeen=state.notes
    const scope=scopeOf(state)
    async function plan({note,line,text,kind},request){
      const task=text.trim(),schedule=kind==='schedule',revision=state.agent?.revision
      const changed='The note or task changed. Refresh Notes and choose an open task.'
      const check=()=>{
        if(!active() || request?.aborted || notebook || openingNote || dialog.open)
          throw Error('Reopen this task in Notes.')
        if(!online) throw Error('Reconnect to the coordinator before planning this task.')
        if(scope!==scopeOf(state) || !ownerRow({})) throw Error('Open Notes as the coordinator owner.')
        if(schedule && (!schedules.canSchedule() || state.agent.revision!==revision))
          throw Error('Review Luma intelligence before scheduling this task.')
      }
      check()
      if(!task || !['goal','schedule'].includes(kind)) throw Error('Enter a task to review.')
      if(task.length>1500) throw Error('Shorten the task to 1,500 characters.')
      if(!note?.id || !note.version || !noteLines(note.text).some(row=>row.line===line && !row.checked))
        throw Error(changed)
      // Check the saved line, never sending the edited task in a validation read.
      const {id,version}=note,before=state.notes
      let result
      try{result=await api('organizer',{op:'draft',id,version,checkLine:line},request||signal)}
      catch(error){
        if(noteConflict(error)) throw Error(changed)
        if(error.status===401 || error.status===403) throw Error('Open Notes as the coordinator owner.')
        throw Error('Couldn’t verify this task. Reconnect and try again.')
      }
      check()
      const saved=result?.note
      // Older coordinators return a complete draft. The exact text and version
      // must match the locally parsed open task before opening either form.
      if(saved?.id!==id || saved.version!==version ||
        (Object.hasOwn(result,'openLine')?result.openLine!==line:saved.text!==note.text)) throw Error(changed)
      if(before!==state.notes){
        const latest=state.notes.find(row=>row.id===id)
        if(!latest || !sameNotes([note],[latest])) throw Error(changed)
      }
      if(schedule) schedules.planAgent(task)
      else schedules.agentGoal(task)
      notePlan=id
      return true
    }
    const pane=library=noteLibrary(host,{
      plan,canSchedule:schedules.canSchedule,blank:libraryBlank('notes','edit-note'),
      load:async data=>{
        if(!active()) throw Error('Reopen Notes.')
        const read=['list','published','attachment','publicNoteStatus'].includes(data.op)
        const snapshot=await api('organizer',data,read?signal:undefined)
        if(active() && !read) void refresh(true)
        return snapshot
      },
      edit:(note,event)=>editNote(note.id,event?.detail>0).catch(error=>toast(error.message)),
      copy:note=>copy(note.text),
      remove:note=>{
        if(!active() || notebook || openingNote || dialog.open) return
        confirmModal('Delete this note?','The note will be removed from this machine. Its action receipt or goal may still contain the original text.','erase-note','Delete',note.id)
        noteRemoval={id:note.id,version:note.version}
      },
      status:toast
    })
    host.removeAttribute('aria-busy')
    await pane.reload()
    if(active()) openLinkedNote()
  }catch{
    if(!active()) return
    library?.dispose()
    library=undefined
    host.removeAttribute('aria-busy')
    const retry=document.createElement('button')
    retry.className='btn'
    retry.textContent='Reload notes'
    retry.onclick=()=>{retry.disabled=true;void mountLibrary(host)}
    host.replaceChildren(retry)
  }
}
const goalStatus={planned:'Ready to start',active:'In progress',blocked:'Needs help',review:'Ready to review',complete:'Complete',cancelled:'Stopped'}
function withAI(){return state.canThink && (state.intelligence?.enabled ?? state.profile.intelligence)}
function goals(){
  const items=state.goals.filter(g=>g.mode==='agent' && g.owner===state.self)
  const header=libraryHeader('goals','goal')
  header.lastElementChild.disabled=!schedules.canGoal()
  const linked=linkedAutomation('goals',state.linkedWork?.goals,'portal')
  if(!schedules.canGoal() && !items.length && !linked){
    const setup=libraryBlank('goals')
    setup.querySelector('h2').textContent='Connect an agent to get started'
    setup.querySelector('p').textContent='Choose a provider in Luma intelligence and reconnect to the coordinator.'
    setup.insertAdjacentHTML('beforeend',button('agent-setup','Luma intelligence','primary'))
    return header.outerHTML+setup.outerHTML
  }
  return header.outerHTML+ (items.map(g=>{
    const done=g.state!=='active'
    return `<article class="goal" id="goal-${g.id}" tabindex="-1" aria-labelledby="goal-title-${g.id}">
      <div class="row"><span class="badge">${goalStatus[g.state]}</span><span class="meta">${deviceName(g.currentTarget||g.target)} · ${when(g.createdAt)}</span></div>
      <h3 id="goal-title-${g.id}">${esc(g.brief)}</h3>
      <p class="meta">${esc(g.steps[0]?.detail)}</p>
      <div class="row">${button('goal-chat',icon('MessageSquareText')+'View chat','primary',g.id)}
      ${done && schedules.canGoal()?button('repeat','Use again','',g.id):''}
      ${schedules.canSchedule()?button('goal-schedule',icon('CalendarClock')+'Schedule','',g.id):''}
      ${button(done?'g-remove':'g-cancel',done?'Remove':'Stop','',g.id)}</div></article>`
  }).join('')+(linked?.outerHTML||'')||libraryBlank('goals','goal').outerHTML)
}
let updateSessions
const usageTitles=()=>state.self && state.account?.id?
  historyList.map(c=>({id:c.id,title:c.items.length?c.title:''})):[]
function openSession(scope,entry){
  if(!online || view!=='usage' || scope!==scopeOf(state)) return toast('Refresh Usage before opening this chat.')
  // A different window may have cleared history before its storage event.
  try {reconcileHistory()} catch {return toast('Could not check local history.')}
  const match=sessionSearch(state.metrics?.sessions,usageTitles()).find(e=>e.key===entry.key)
  if(!match?.title || match.title!==entry.title || match.row.here!==true || match.row.id!==entry.row.id){
    render()
    return toast('This chat is no longer available here.')
  }
  navigate('chat',match.row.id)
}
// Scheduled Agent runs begin without a local user message. Show a temporary
// dashboard link, and only fetch the original task when its owner opens it.
const ownerRow=(s,data=state)=>belongsToOwner(s,data)
const needsInput=()=>waitingChats({state:{...state,chatSessions:displayedSessions()},history:historyList,online})
function openWaiting({id,turn,handoff:marker,kind}){
  if(!resumeHistory()) return
  const request=needsInput().find(h=>h.chatId===id && h.turnId===turn && h.id===marker && h.kind===kind)
  if(!request) return toast('This request changed. Check History for the latest status.')
  navigate('chat',id)
  if(handoff){
    handoff.node.tabIndex=-1
    handoff.node.focus({preventScroll:true})
  }
}
// The transcript holds progress only. The focused turn gets one transient
// review, populated exclusively from an exact, owner-scoped status read.
let handoff,handoffPulse,manualShare,popup
// Only the active surface owns the live review, progress and remote viewer.
// Keep the underlying page's draft, device selection and route independent.
const reviewChat=()=>popup?.chat || (view==='chat'?current:null)
const reviewTurn=()=>controlTurn(reviewChat())
const reviewTarget=()=>popup?.target || target
const reviewChoosing=()=>!popup && input.dataset.reviewTarget
const reviewLocked=()=>popup?submitting.has(popup.chat) || ['sending','checking'].includes(reviewTurn()?.phase):locked()
const takeoverAnchor=document.createComment('Tab control')
$('#session-takeover').before(takeoverAnchor)
function popupChat({row,host,remoteTools,target:machine}){
  const entry=host && row && lumaTurn(row.chatId,row.turnId)
  if(!entry && !popup) return
  if(entry && entry.item===popup?.item && popup.target===machine && popup.host===host) return
  popup=entry?{...entry,host,target:machine}:null
  remotes.mount(popup?remoteTools:null)
  const take=$('#session-takeover')
  if(popup){
    if(take.parentNode!==host) host.prepend(take)
  }else takeoverAnchor.after(take)
  placeScreen()
  renderAlerts(pending(),needsInput())
  syncHandoff()
  followRun()
  remotes.sync()
  beamChat.sync()
}
const responding=new Set()
// Returning to the same chat must not offer a second click on a button
// already submitted for native review. Never store the action in history.
const submittedButtons=new WeakMap()
const macTaskId=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
function localMacHost(session,machine){
  if(!session || session.target!=='mac' || state.self!=='mac' || session.parentChatId || session.agentGoalId ||
    session.browserStart || location.pathname==='/linked' || location.pathname.startsWith('/linked/')) return false
  const host=manualDevice(state,session,reviewTurn())
  return host?.platform==='macos' && host.name===machine
}
function validLocalButton({localButton,...step},session){
  if(!validNativeStep(step) || step.kind!=='approval' || step.machineId!=='mac' || !macTaskId(step.id) ||
    !localMacHost(session,step.machine) || !localButton || typeof localButton!=='object' ||
    Array.isArray(localButton) || Object.keys(localButton).length!==2) return false
  const {label,application}=localButton
  return [label,application].every(value=>typeof value==='string' && value.length>0 && value.length<=96 &&
    value===value.trim() && value===value.normalize('NFC') && !/[\p{C}\p{Zl}\p{Zp}“”"]/u.test(value)) &&
    step.action==='Click “'+label+'” in '+application
}
const handoffKinds={
  manual:manualStep,
  question:['Agent has a question','Send answer','answer','Your answer goes to the Agent provider. Never share passwords, keys, verification codes or other secrets.'],
  approval:['Review this action','Approve once','approve','Approve only if you recognize this action and its destination.'],
  computer:['Your turn on a device','Hand back to Agent','continue','Do this step yourself. This request does not share your screen or give Agent control. Sign in only on the device. Keep passwords and codes out of chat. Hand back when you’re ready.'],
  browser:['Your turn in the browser','Continue','continue','Complete this step yourself in the visible browser window. Continue when you’re done.']
}
// Only the canonical, public address from the exact owner status response.
// Inspect the original spelling too. URL silently drops a default port.
function handoffSite(address,origin){
  if(typeof address!=='string' || address.length>495 || /[\s\\?#\p{C}]/u.test(address)) return false
  try{
    const url=new URL(address),host=url.hostname
    if(url.href!==address || url.protocol!=='https:' || url.origin!==origin || url.username || url.password || url.port ||
       host.length>253 || !/\.[a-z]{2,63}$/.test(host) || url.pathname.includes('//') ||
       /(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$/.test(host)) return false
    const safe=raw=>{
      const part=decodeURIComponent(raw).normalize('NFKC')
      return part!=='.' && part!=='..' && /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(part) &&
        !/(?:^|[-_. ])(?:log[-_ ]?(?:in|out|on)|sign[-_ ]?(?:in|out|up)|register|sso|oauth2?|auth|authorize|authentication|callback|accounts?|admin|sessions?|password|passcode|reset|verify|activate|confirm|invites?|join|pair|unsubscribe|webhooks?|checkout|payment|billing|delete|tokens?|secret|api[-_ ]?key|bearer|private)(?:$|[-_. ])/i.test(part) &&
        !/(?:^|[._-])(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|eyJ)[\w-]{8,}|[a-z\d]{32,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i.test(part)
    }
    return host.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v) && safe(v)) &&
      url.pathname.split('/').every(safe)
  }catch{return false}
}
function interactiveTurn(pulse){
  const current=reviewChat(),item=reviewTurn()
  if(!item || item!==current.items.at(-1) || item.phase!=='running' || !state.agent?.enabled ||
     !ownerRow(current) || !ownerRow(item) || !historyList.includes(current)) return
  const chatId=current.id,turnId=item.turnId
  const row=shownSession(current)
  if(!ownerRow(row) || row.turnId!==turnId || row.state!=='running' || !row.agent) return
  const scope=JSON.stringify([scopeOf(state),chatId,turnId,state.agent.runRevision||state.agent.revision])
  // A watch can arrive before the ordinary poll. Retain only its marker,
  // never a full prompt or a stream response from another turn.
  if(handoffPulse && (scope!==handoffPulse.scope || row.agent.serial>=handoffPulse.serial)) handoffPulse=null
  if(ownerRow(pulse) && pulse.chatId===chatId && pulse.turnId===turnId &&
    pulse.agent.serial>Math.max(row.agent.serial??-1,handoffPulse?.serial??-1)){
    const h=pulse.state==='running' && pulse.agent.handoff
    handoffPulse={scope,serial:pulse.agent.serial,marker:h?{id:h.id,kind:h.kind}:null,
      control:pulse.state==='running' && !pulse.agent.pending && pulse.target===row.target?pulse.agent.browserControl:null}
  }
  const marker=handoffPulse?handoffPulse.marker:row.agent.handoff
  return {item,row,scope,chatId,turnId,marker,control:handoffPulse?handoffPulse.control:row.agent.browserControl}
}
function handoffRequest(pulse){
  const {marker,item,row,scope,chatId,turnId}=interactiveTurn(pulse)||{}
  if(!marker || !Object.hasOwn(handoffKinds,marker.kind) || typeof marker.id!=='string' || !marker.id) return
  const remoteManual=marker.kind==='manual' && row.target!==state.self
  const device=marker.kind==='computer' || remoteManual?manualDevice(state,row,item):null
  if(marker.kind==='computer' && !device) return
  return {chatId,turnId,handoffId:marker.id,kind:marker.kind,device,linked:row.linked,
    key:JSON.stringify([scope,marker.id,marker.kind,device?.id,device?.name,row.linked])}
}
// Browser offers are transient, one per planning interval. Never restore
// one from transcript data or silently transfer a click to a newer offer.
const requestedTabs=new Set()
let takeoverKey
function tabOffer(){
  if(!online || reviewLocked() || state.agent?.canConfigure!==true) return
  const {row,item,control,marker,scope,chatId,turnId}=interactiveTurn()||{}
  if(!control || marker || row.agent.handoff || row.agent.pending || row.scheduleId || row.jobId ||
      item.received || requestedTabs.has(control.id) || !tabHost(state,row,control)) return
  return {chatId,turnId,handoffId:control.id,tab:control.tab,canPreview:control.canPreview,mode:control.browserMode,canControl:control.canControl,
    key:JSON.stringify([scope,row.target,control.id,control.tab,control.browserMode,control.canControl])}
}
function syncTakeover(){
  const offer=tabOffer()
  const turn=interactiveTurn()
  monitor(offer,turn && online && !reviewLocked() && turn.scope,tabOffer)
  if(offer?.key===takeoverKey) return
  let take=$('#session-takeover')
  if(takeoverKey){
    // A press begun on the previous offer must not land on its replacement.
    if(document.activeElement===take){
      const bar=$('#session-bar')
      bar.tabIndex=-1
      bar.focus({preventScroll:true})
    }
    const next=take.cloneNode(true)
    take.replaceWith(next)
    take=next
  }
  takeoverKey=offer?.key
  take.hidden=!offer
  if(offer) describeTakeover(take,offer.mode,offer.canControl)
  syncResultLink()
  take.onclick=offer?async()=>{
    if(document.hidden || dialog.open || !take.isConnected || take.hidden || tabOffer()?.key!==offer.key) return
    const {chatId,turnId,handoffId}=offer
    requestedTabs.add(handoffId)
    if(requestedTabs.size>64) requestedTabs.delete(requestedTabs.values().next().value)
    syncTakeover()
    try{
      const result=await api('sessions',{op:'respond',decision:'takeover',chatId,turnId,handoffId},AbortSignal.timeout(15000))
      if(!result?.ok) throw Error()
    }catch(error){
      if(reviewChat()?.id===chatId && reviewTurn()?.turnId===turnId)
        toast(error.status===409?'That tab is no longer available.':'Takeover unconfirmed. Check this task before continuing.')
    }finally{void refresh(true)}
  }:null
}
function clearHandoff(){
  monitor()
  handoff?.dispose()
  handoff=handoffPulse=null
}
function syncHandoff(pulse){
  const request=handoffRequest(pulse)
  const turn=reviewTurn()
  const mood=!turn?.agent?'':['computer','browser','manual'].includes(request?.kind)?'handback':
    request || turn.phase!=='running' || turn.agent.pending || !online?'waiting':'working'
  assistant.chatMood(mood)
  syncTakeover()
  if(!request){
    handoff?.dispose()
    handoff=null
    syncResultLink()
    if(!reviewTurn()) handoffPulse=null
    return
  }
  if(handoff?.key!==request.key){
    handoff?.dispose()
    handoff=online?handoffCard(request):null
  }
  handoff?.sync()
  syncResultLink()
}
function handoffCard({chatId,turnId,handoffId,kind,key,device,linked}){
  const card=$('#handoff-card').content.firstElementChild.cloneNode(true)
  const get=name=>card.querySelector('#handoff-'+name)
  const field=get('answer'),confirm=get('confirm'),decline=get('decline'),retry=get('retry')
  const takeover=get('takeover'),request=get('request'),stop=get('stop'),viewScreen=get('view')
  let offered=false,connectionReview=false
  const screenBlock=()=>device && desktopBlocked(screenFor(state.assistance,device.id)?.blocked)
  const eligible=()=>device && offered && device.id!=='mac' && device.id===reviewTarget() &&
    !reviewChoosing() && !screenBlock() && screenFor(state.assistance,reviewTarget())?.canRequest===true && !state.assistance.session
  const connectedShare=()=>{
    const live=state.assistance?.session
    if(device && live?.id && !live.hosting && live.sender===state.self && live.target===device.id &&
      (live.id===manualShare?.id || live.manual)) return live
  }
  const manualReady=()=>{
    const live=connectedShare()
    return offered && live?.active && live.manual===true && live.until>Date.now() &&
      device.id===reviewTarget() && !reviewChoosing() && screenFor(state.assistance,reviewTarget())?.canRequest===true
  }
  const [title,label,decision,hint]=handoffKinds[kind]
  const currentCard=()=>handoff?.node===card && key===handoffRequest()?.key
  const validAnswer=()=>!!field.value.trim() && field.value.length<=1000
  let browserPanel,read,phase='new',reviewed,website,liveTab,nativeStep,deviceAction,nextOpen=0,readingTab=false,localButton
  const heading=get('heading')
  const symbol=device?deviceIcon(device):icon(kind==='browser'?'Globe':kind==='approval'?'ShieldCheck':kind==='manual'?'Monitor':'Sparkles')
  heading.innerHTML=symbol+title
  if(device) confirm.setAttribute('aria-describedby','handoff-message handoff-hint')
  get('hint').textContent=hint||''
  get('question').hidden=kind!=='question'
  confirm.textContent=label
  const site=get('site')
  function buttonMode(mode){
    localButton.mode=mode
    confirm.toggleAttribute('data-luma-app-task',mode==='review')
    confirm.textContent=mode==='review'?'Review on Mac':mode==='pending'?'Waiting for Mac…':manualStep[1]
    get('hint').textContent=mode==='review'?'Review the click on this Mac. Luma checks the foreground app and button before acting.':
      mode==='pending'?'Check the confirmation on this Mac. Luma will continue after the click.':
      'Finish this step yourself on the Mac, then continue. Luma will check the result.'
  }
  function buttonResult({detail}){
    if(localButton?.mode!=='pending' || detail?.chatId!==handoffId || !['failed','stopped','complete'].includes(detail.stage)) return
    window.removeEventListener('lumaAppTask',buttonResult)
    if(!currentCard()) return
    // Only the host can confirm the click and resume the worker.
    if(detail.stage==='complete') return void refresh(true)
    buttonMode('manual')
    update()
  }
  function reviewButton(event){
    if(!event.isTrusted || event.defaultPrevented || event.button!==0 || document.hidden || !document.hasFocus() ||
      !confirm.isConnected || confirm.disabled || !currentCard() || !online || reviewLocked() || phase!=='ready' ||
      responding.has(key) || localButton.mode==='pending') return
    if(!localMacHost(interactiveTurn()?.row,localButton.machine) || state.agent.runRevision!==localButton.revision) return changed()
    if(localButton.mode==='manual') return verify('continue')
    const bridge=window.webkit?.messageHandlers?.lumaAppTask
    if(!bridge?.postMessage) return buttonMode('manual')
    // The launcher checks the original trusted click synchronously. No await
    // or inferred approval between this gesture and the native confirmation.
    submittedButtons.set(reviewTurn(),handoffId)
    buttonMode('pending')
    update()
    window.addEventListener('lumaAppTask',buttonResult)
    try{
      bridge.postMessage({op:'goal',chatId:handoffId,handoffId,text:localButton.action,providerRevision:localButton.revision})
    }catch{buttonResult({detail:{chatId:handoffId,stage:'failed'}})}
  }
  function hideLink(){
    site.firstElementChild?.removeAttribute('href')
    site.replaceChildren()
  }
  function enableLink(){
    const link=document.createElement('a')
    link.id='handoff-open-site'
    link.href=website
    link.target='_blank'
    link.rel='noopener noreferrer'
    link.draggable=false
    link.setAttribute('aria-describedby','handoff-hint')
    link.innerHTML='Open site'+icon('ArrowUpRight')
    link.onauxclick=e=>e.preventDefault()
    link.onclick=e=>{
      if(!e.isTrusted || e.defaultPrevented || e.button!==0 || document.hidden || !document.hasFocus() ||
         navigator.userActivation?.isActive===false || !link.isConnected || link.href!==website ||
         link.target!=='_blank' || link.rel!=='noopener noreferrer' || !currentCard() ||
         !online || reviewLocked() || phase!=='ready' || responding.has(key) || performance.now()<nextOpen){
        e.preventDefault()
        return
      }
      nextOpen=performance.now()+1500
    }
    site.append(link)
  }
  function update(){
    const blocked=phase!=='ready' || !online || reviewLocked() || responding.has(key)
    if(blocked && site.firstElementChild) hideLink()
    else if(!blocked && website && !site.firstElementChild) enableLink()
    browserPanel?.block(blocked)
    field.readOnly=blocked
    confirm.disabled=blocked || readingTab || localButton?.mode==='pending' || (kind==='question' && !validAnswer())
    takeover.disabled=blocked || takeover.hidden
    decline.disabled=blocked
    if(device && (kind==='computer' || offered)){
      const live=state.assistance?.session,connected=connectedShare(),ready=manualReady()
      const trusted=screenFor(state.assistance,device.id)?.trusted===true
      const requestLabel=connectionReview?(trusted?'Open desktop':'Request desktop access'):trusted?(kind==='manual'?'Open desktop':'Connect'):'Request screen'
      if(request.textContent!==requestLabel) request.textContent=requestLabel
      const note=ready?(kind==='manual'?'Sharing stays on. Continue when you’ve finished the step.':
        'Sharing stays on. Hand back when you’re done.'):live?connected?(live.active?'Stop sharing before handing back.':live.permissionRequired?'Waiting for Mac permissions.':
        live.connecting?'Connecting to the desktop…':'Waiting for approval. Cancel to work at the device instead.'):
        'End screen sharing before handing back.':screenBlock() || (offered && reviewTarget()!==device.id?'Select '+device.name+' in the machine picker.':
        eligible() && trusted?(kind==='manual'?'Use the desktop here. Some prompts require you at the device.':'Optional · Connect for manual control. Keep private steps off screen.'):
        eligible()?'Request desktop access. This computer may ask someone to approve sharing.':
        connectionReview?'Desktop access is unavailable for this request. A prompt shown only on the connected phone needs to be reviewed there.':'')
      if(get('screen-note').textContent!==note) get('screen-note').textContent=note
      get('screen').hidden=!note
      request.hidden=!eligible()
      request.disabled=blocked || request.hidden
      viewScreen.hidden=!ready
      viewScreen.disabled=blocked || !ready
      stop.hidden=!connected
      const label=live?.active?'Stop sharing':'Cancel request'
      if(stop.textContent!==label) stop.textContent=label
      confirm.disabled=blocked || readingTab || (!!live && !ready) || (offered && reviewTarget()!==device.id)
      decline.disabled=blocked || (!!connected && !ready)
    }else get('screen').hidden=true
  }
  function show(next,text){
    const content=popup?.host.closest('.la-body') || $('#content')
    const pinned=content.scrollHeight-content.clientHeight-content.scrollTop<80
    phase=next
    get('body').hidden=!reviewed || ['changed','sent'].includes(next)
    get('status').classList.toggle('sr-agent',next==='ready')
    get('status').textContent=next==='ready'?heading.textContent:text
    retry.hidden=!['changed','error'].includes(next)
    update()
    if(kind==='manual'){
      if(next==='ready') checkFollowUps()
      renderControls()
    }
    if(pinned && card.isConnected){
      content.scrollTop=content.scrollHeight
      // For long requests show the start of the review before its controls.
      if(next==='ready'){
        const top=popup?content.querySelector('.la-hero').getBoundingClientRect().bottom:content.getBoundingClientRect().top
        content.scrollTop+=Math.min(0,card.getBoundingClientRect().top-top-8)
      }
    }
  }
  function erase(){
    window.removeEventListener('lumaAppTask',buttonResult)
    confirm.removeAttribute('data-luma-app-task')
    localButton=undefined
    browserPanel?.dispose()
    browserPanel=null
    field.value=''
    reviewed=null
    website=liveTab=nativeStep=deviceAction=undefined
    offered=false
    takeover.hidden=true
    hideLink()
    heading.innerHTML=symbol+title
    get('message').textContent=''
    card.querySelector('dl').replaceChildren()
  }
  function changed(){
    erase()
    show('changed','This request changed or is no longer available. Check its status before responding.')
  }
  async function verify(choice,extra){
    if(!online || !currentCard() || read || responding.has(key)) return
    if(choice && ((!liveTab && !nativeStep && !deviceAction && choice!=='screen') || !reviewed || phase!=='ready' || reviewLocked() || document.hidden)) return
    const controller=read=new AbortController()
    const deadline=setTimeout(()=>controller.abort(),15000)
    show('checking','Checking this request…')
    try{
      const {session}=await api('sessions',{op:'status',chatId,turnId,...(linked?{linked:true,handoffId}:{})},controller.signal)
      if(!currentCard() || controller!==read) return
      if(controller.signal.aborted) return show('error','This check timed out. Check again before responding.')
      const h=session?.agent?.handoff
      if(!ownerRow(session) || !!session.linked!==!!linked || session.chatId!==chatId || session.turnId!==turnId || session.state!=='running' ||
         h?.id!==handoffId || h.kind!==kind || typeof h.message!=='string' || !h.message.trim() || h.message.length>1000 ||
         [['origin',300],['action',500],['machine',100]].some(([k,max])=>h[k]!==undefined && (typeof h[k]!=='string' || h[k].length>max))) return changed()
      if(h.localButton!==undefined){
        if(linked || !validLocalButton(h,session) || !localMacHost(interactiveTurn()?.row,h.machine)) return changed()
      }else if((kind==='manual' || h.nativeStep!==undefined) && !validNativeStep(h)) return changed()
      if(h.deviceAction!==undefined && (!linked || kind!=='approval' || h.deviceAction!==true ||
        typeof h.canTakeover!=='boolean' || !h.action || !h.machineId || h.origin!==undefined)) return changed()
      if(h.website!==undefined && (kind!=='browser' || !handoffSite(h.website,h.origin))) return changed()
      const host=h.machineId!==undefined && kind!=='computer'?targetDevice(h.machineId):undefined
      if(h.machineId!==undefined && kind!=='computer'){
        if(!host?.online || host.shared || host.platform==='web' || host.accountId!==state.account.id ||
            host.id!==session.target || host.name!==h.machine || session.target!==(session.requestedTarget||session.target)) return changed()
      }
      if(h.liveTab!==undefined && (!['approval','browser'].includes(kind) || h.website!==undefined ||
          typeof h.liveTab!=='string' || !/^b[1-9]\d{0,7}$/.test(h.liveTab) ||
          !h.machine?.trim() || !h.action?.trim() || !h.origin?.trim())) return changed()
      if(device && (h.machineId!==device.id || manualDevice(state,session,reviewTurn())?.id!==device.id)) return changed()
      if(kind==='computer' && (typeof h.canRequestScreen!=='boolean' || h.origin!==undefined ||
        (h.canRequestScreen && (device.id==='mac' || !['macos','windows','linux'].includes(device.platform) || h.machine!==device.name)) ||
        !h.machine?.trim() || !h.action?.trim())) return changed()
      const connection=macConnection(h,host?.platform)
      const identity=JSON.stringify([h.message,connection,h.machine,h.origin,h.action,h.website,h.machineId,h.canRequestScreen,h.liveTab,h.nativeStep,h.deviceAction,h.canTakeover,
        h.localButton?.label,h.localButton?.application,browserFields(h),session.target])
      if(reviewed && reviewed!==identity) return changed()
      // A live tab can change independently while the person is using it.
      // Recheck the exact private status before returning or taking control.
      if(choice){
        if(!online || reviewLocked() || document.hidden) return show('error','Check the request again before responding.')
        if(choice==='screen'){
          if(!eligible()) return changed()
          const result=await api('assist',{op:'request',target:device.id,...(kind==='manual'?{handoffId}:{})},controller.signal)
          const next=result.session
          if(next?.id && next.target===device.id && next.sender===state.self && !next.hosting) manualShare={id:next.id,key}
          await refresh(true)
          if(!currentCard() || controller!==read) return
          if(!next?.id || manualShare?.id!==next.id || next.id!==state.assistance?.session?.id)
            return show('error','Screen request unconfirmed. Check the other computer before trying again.')
          show('ready','')
          if(!stop.hidden) stop.focus({preventScroll:true})
          return
        }
        phase='ready'
        return respond(choice,extra)
      }
      reviewed=identity
      connectionReview=!!connection
      card.toggleAttribute('data-connection-review',connectionReview)
      offered=h.canRequestScreen===true || !linked && !!device && (!!connection || nativeDesktopStep(h))
      website=h.website
      liveTab=h.liveTab
      nativeStep=h.nativeStep
      deviceAction=h.deviceAction
      if(nativeStep) confirm.setAttribute('aria-describedby','handoff-message handoff-facts handoff-hint')
      const returning=liveTab && kind==='browser'
      takeover.hidden=kind!=='approval' || !(liveTab || deviceAction && h.canTakeover)
      confirm.textContent=returning?'Hand back to agent':website?'Hand back to Agent':label
      if(liveTab){
        heading.innerHTML=icon('Globe')+(returning?'Your turn in Luma Browser':'Review a Luma Browser action')
        confirm.setAttribute('aria-describedby','handoff-message handoff-hint')
      }
      get('hint').textContent=nativeStep?nativeHints[kind]:h.canControl && liveTab?
        (returning?'Hand back when you’re ready for the agent to see the updated page.':'Review the action once or take over the tab yourself.'):
        h.browserMode==='background' && liveTab?'Check the proposed action. To complete a private step, use your own browser.':returning?
        'Use this same tab on the machine shown. When you hand back, visible content, including signed-in details, may go to the selected AI provider. Close sensitive pages or decline.':
        liveTab?'Approve this action once or take over the same tab on the machine shown and complete the step yourself.':
        website?'Check the address yourself. Complete any private step in your own browser. Agent cannot see that browser or use your session. Never share passwords or codes in chat. Hand back to Agent only when ready.':hint
      if(connection){
        heading.innerHTML=symbol+connectionStep[0]
        confirm.textContent=connectionStep[1]
        get('hint').textContent='Continue setup after reviewing any prompts, or if no prompt is showing.'
      }
      get('message').textContent=connection?connectionMessage(connection,!!device):h.message
      if(h.localButton){
        const revision=state.agent.runRevision
        localButton??={action:h.action,machine:h.machine,revision}
        const available=typeof window.webkit?.messageHandlers?.lumaAppTask?.postMessage==='function' && macTaskId(revision) &&
          submittedButtons.get(reviewTurn())!==handoffId
        buttonMode(localButton.mode || (available?'review':'manual'))
      }
      if(kind==='computer'){
        const caption=document.createElement('span'),name=document.createElement('bdi')
        name.textContent=h.machine
        caption.append('Your turn on ',name)
        heading.innerHTML=symbol
        heading.append(caption)
      }
      const details=card.querySelector('dl')
      details.replaceChildren()
      const fields=kind==='computer'?[['Privacy',h.action]]:
        [[connection?'Running on':'Machine',h.machine],website?['Website',website]:['Origin',h.origin],['Action',h.action]]
      for(const [label,value] of fields){
        if(!value) continue
        const term=document.createElement('dt'),item=document.createElement('dd')
        term.textContent=label
        item.dir='auto'
        item.textContent=value
        details.append(term,item)
      }
      browserPanel?.dispose()
      browserPanel=browserReview({dock:$('#chat-browser-review'),anchor:details,kind,confirm,takeover,
        ref:{chatId,turnId,handoffId,...(linked?{linked:true}:{})},details:h,
        openDesktop:website=>remotes.open('desktops',{website}),
        busy:value=>{readingTab=value;if(currentCard()) update()},
        read:(data,signal)=>api('sessions',data,signal),
        valid:()=>currentCard() && phase==='ready' && online && !reviewLocked() && !responding.has(key),
        reply:(choice,extras)=>void verify(choice,extras)})
      show('ready','')
    }catch(error){
      if(!currentCard() || controller!==read) return
      if([401,403,404,409,410].includes(error.status)) return changed()
      show('error','Couldn’t verify the request. Check your connection and try again.')
    }finally{
      clearTimeout(deadline)
      if(read===controller) read=null
    }
  }
  async function respond(choice,extra){
    if(!currentCard() || !online || reviewLocked() || phase!=='ready' || responding.has(key) ||
      (choice==='answer' && !validAnswer()) || (device && (kind==='computer' || offered) && choice==='continue' &&
        ((state.assistance?.session && !manualReady()) || (offered && reviewTarget()!==device.id)))) return
    responding.add(key)
    show('sending','Sending your response…')
    try{
      const result=await api('sessions',{op:'respond',chatId,turnId,handoffId,decision:choice,...(linked?{linked:true}:{}),...extra,
        ...(choice==='answer'?{answer:field.value.trim()}:{})},AbortSignal.timeout(15000))
      if(!currentCard()) return
      if(result?.ok!==true) throw Error()
      erase()
      show('sent','Response received. Waiting for Agent…')
    }catch(error){
      if(!currentCard()) return
      if(error.status===409 && (liveTab || device || nativeStep) && choice==='continue')
        show('error','Luma couldn’t resume yet. Finish any screen or browser action, then check again.')
      else if([401,403,404,409,410].includes(error.status)) changed()
      else show('error','Delivery is uncertain. Check this request again before responding.')
    }finally{
      responding.delete(key)
      void refresh(true)
    }
  }
  request.onclick=e=>{
    if(e.isTrusted && !request.disabled && eligible()) void verify('screen')
  }
  viewScreen.onclick=e=>{
    if(e.isTrusted && !viewScreen.disabled && currentCard() && manualReady()) remotes.open('desktops')
  }
  stop.onclick=async e=>{
    const share=connectedShare()
    if(!e.isTrusted || !currentCard() || !share) return
    stop.disabled=true
    try{await assist.command('assist-stop',share.id)}
    catch(error){toast(error.message)}
    finally{stop.disabled=false}
  }
  field.oninput=update
  confirm.onclick=event=>localButton?reviewButton(event):liveTab || nativeStep || deviceAction?verify(decision):respond(decision)
  confirm.onkeydown=event=>{if(localButton && event.repeat) event.preventDefault()}
  takeover.onclick=()=>{if(!takeover.hidden && !takeover.disabled && kind==='approval') void verify('takeover')}
  decline.onclick=()=>deviceAction?verify('decline'):respond('decline')
  retry.onclick=()=>verify()
  function sync(){
    const content=popup?.host.closest('.la-body') || $('#content')
    const list=popup?.host || content.querySelector('.chat')
    if(list && card.parentElement!==list){
      const pinned=content.scrollHeight-content.clientHeight-content.scrollTop<80
      list.append(card)
      if(pinned) content.scrollTop=content.scrollHeight
    }
    if(!online && !['sending','sent','offline'].includes(phase)){
      read?.abort()
      read=null
      show('offline','Disconnected. Reconnect to verify this request.')
    }else if(online && ['new','offline'].includes(phase)) void verify()
    update()
  }
  return {node:card,key,sync,get canReply(){return phase==='ready' && !!nativeStep},dispose(){
    read?.abort()
    erase()
    card.remove()
  }}
}
const scheduledRow=(s,data=state)=>ownerRow(s,data) && s.scheduleId && s.chatId && s.turnId
function dashboardChats(){
  const known=new Set(historyList.map(c=>c.id))
  const extra=(state.chatSessions||[]).filter(s=>scheduledRow(s) && !known.has(s.chatId) && activePhase(s.state))
  return extra.length?[...historyList,...extra.map(s=>({id:s.chatId,title:s.scheduleName||'Scheduled Agent task',items:[]}))]:historyList
}
function retainedChat(chatId,turnId){
  return historyList.find(chat=>chat.id===chatId && ownerRow(chat) &&
    chat.items.some(item=>item.turnId===turnId && ownerRow(item)))
}
let openingSchedule=0
const draftSession=(row,chatId,turnId)=>ownerRow(row) && row.chatId===chatId && row.turnId===turnId &&
  row.state==='complete' && row.scheduleDraft===true && !row.jobId && !row.goalId
function scheduleDraft(thread=view==='chat'?current:null){
  if(!thread || !schedules.canSchedule() || !ownerRow(thread) ||
     !historyList.includes(thread) || chatBusy(thread)) return
  const item=thread.items.at(-1)
  if(!item?.turnId || !ownerRow(item) || !item.received || item.phase!=='complete' ||
     item.jobId || item.goalId || item.offerId) return
  if(draftSession(state.chatSessions?.find(row=>row.chatId===thread.id),thread.id,item.turnId)) return item
}
const draftKey=t=>t && JSON.stringify([t.mode,t.brief,t.target,t.timeZone,t.firstAt,t.cadence,t.minutes,t.needsTime,t.date,t.day])
async function reviewSchedule(turnId,floating){
  if(dialog.open || !resumeHistory()) return
  const chat=floating || current,item=scheduleDraft(chat)
  const stale=()=>toast('This schedule draft changed or is no longer available. Check the latest reply.')
  if(!item || item.turnId!==turnId) return stale()
  const ticket=++openingSchedule,chatId=chat.id,owner=scopeOf(state),revision=state.agent.revision
  const key=draftKey(item.timing),original=item.text,receipt=item.reply
  const retained=()=>ticket===openingSchedule && (floating?popup?.chat===chat:view==='chat' && current===chat) && historyList.includes(chat)
  const valid=()=>retained() && owner===scopeOf(state) && scheduleDraft(chat)===item && item.turnId===turnId &&
    state.agent.revision===revision && item.text===original && item.reply===receipt && draftKey(item.timing)===key
  // An exact result supplies the editable fields. A second state read checks
  // that the reviewed turn is still latest, including changes in other windows.
  const {session,result}=await api('sessions',{op:'status',chatId,turnId},AbortSignal.timeout(15000))
  if(dialog.open || !retained()) return
  await refresh(true)
  if(dialog.open || !resumeHistory() || !retained()) return
  const engine=result?.engine
  const source=engine?.type==='command' && engine.name==='Schedule draft' ||
    engine?.type==='model' && engine.name && engine.name===session?.agent?.provider
  if(!valid() || !draftSession(session,chatId,turnId) || !source ||
    result.job || result.goal || result.offerId || result.failed ||
    !result.timing || key && draftKey(result.timing)!==key) return stale()
  schedules.planAgent(result.timing.brief,{timing:result.timing,ref:{chatId,turnId},valid,retained,reconcile:resumeHistory})
}
async function openScheduled(chatId,turnId,scheduleId,agentGoalId){
  const unavailable=()=>toast('This chat is no longer available.')
  const latest=()=>state.chatSessions?.find(s=>s.chatId===chatId)
  const matches=row=>ownerRow(row) && row.chatId===chatId && row.turnId===turnId &&
    (agentGoalId?row.agentGoalId===agentGoalId && state.goals.some(g=>g.owner===state.self && g.id===agentGoalId &&
      g.chatId===chatId && g.turnId===turnId):scheduleId && row.scheduleId===scheduleId)
  if(!online || !resumeHistory()) return
  const before=latest()
  if(!ownerRow(before)) return unavailable()
  // A follow-up may already be the latest turn. Keep the whole conversation.
  if(retainedChat(chatId,turnId) || retainedChat(chatId,before.turnId)) return navigate('chat',chatId)
  if(!matches(before) || historyList.some(c=>c.id===chatId)) return unavailable()
  const ticket=++openingSchedule,scope=scopeOf(state)
  const {session,scheduledPrompt,goalPrompt,result}=await api('sessions',{op:'status',chatId,turnId},AbortSignal.timeout(15000))
  if(ticket!==openingSchedule || dialog.open || !online || scope!==scopeOf(state) || !resumeHistory()) return
  const currentRow=latest()
  if(!ownerRow(currentRow)) return unavailable()
  if(retainedChat(chatId,turnId) || retainedChat(chatId,currentRow.turnId)) return navigate('chat',chatId)
  const prompt=agentGoalId?goalPrompt:scheduledPrompt
  if(!matches(session) || !matches(currentRow) || historyList.some(c=>c.id===chatId) ||
     typeof prompt!=='string' || !prompt.trim() ||
     (!activePhase(session.state) && !result) ||
     (activePhase(session.state) && !activePhase(currentRow.state))) return unavailable()
  const target=session.requestedTarget||session.target
  const item={turnId,text:prompt,target}
  const chat={id:chatId,title:agentGoalId?prompt.slice(0,72):session.scheduleName||'Scheduled Agent task',target,automation:true,items:[item]}
  if(!receiveTurn(chat,item,session,result)) return unavailable()
  historyList.unshift(chat)
  persist()
  navigate('chat',chatId)
}
// Only the visible page needs a comparison. Keep pool telemetry and the
// complete clipboard out of chat snapshots, and vice versa.
let workflowPage,browserPage,beamPage,beamWorkflows,updateDesktops,requestingDesktop
function browserData(){
  const turns=new Map(displayedSessions().filter(r=>ownerRow(r)).map(r=>[r.chatId,r]))
  return browserIndex(state,recentChats(),turns,online?'':'Reconnect to start a browser.')
}
function browserActions(visible,back){
  const scope=scopeOf(state),source=back?reviewChat():null
  const connected=()=>scope===scopeOf(state) && ownerRow({}) && online && visible()
  function continueChat(){
    const row=displayedSessions().find(r=>r.chatId===source.id)
    if(!connected() || reviewChat()!==source || chatBusy(source) || !row?.turnId || !ownerRow(row) ||
      row.linked || row.parentChatId || activePhase(row.state) || !retainedChat(source.id,row.turnId)) return null
    return {chatId:source.id,turnId:row.turnId}
  }
  return {discover,continueChat:source?continueChat:undefined,
    call:(path,body,signal)=>{
      if(!connected()) throw Error(lumaError)
      return api(path,body,signal)
    },
    refresh:()=>void refresh(true),
    promote:({session,result})=>{
      const {chatId,turnId,browserPrompt:text}=session
      if(!connected() || !ownerRow(session) || !resumeHistory() || source && source.id!==chatId) throw Error(lumaError)
      if(!retainedChat(chatId,turnId)){
        if(source?reviewChat()!==source || !historyList.includes(source) || chatBusy(source):historyList.some(c=>c.id===chatId))
          throw Error(lumaError)
        const target=session.requestedTarget||session.target,item={turnId,text,target}
        const chat=source||{id:chatId,title:text.slice(0,72),target,luma:true,items:[]}
        if(!receiveTurn(chat,item,session,result)) throw Error(lumaError)
        chat.items.push(item)
        if(!source) historyList.unshift(chat)
        persist()
      }
      back?.()
      if(!back || popup?.chat.id!==chatId) navigate('chat',chatId)
      void refresh(true)
    },
    settings:()=>navigate('settings'),
    open:({chatId,turnId})=>{
      if(connected() && retainedChat(chatId,turnId)){
        back?.()
        if(!back || popup?.chat.id!==chatId) navigate('chat',chatId)
      }else toast('This chat changed. Open Chats to see the latest turn.')
    }}
}
async function desktopQueueAction(session,op,chatId,before){
  if(!online || state.assistance?.session?.id!==session.id) return
  try{await api('assist',{op,id:session.id,target:session.target,chatId,...(before?{before}:{})})}
  catch(error){toast(error.message)}
  finally{void refresh(true)}
}
// A card that a draft holds back says why (plan 04, Blocked navigation).
function heldDesktop(id,card){
  return machineWork?machineWork.heldCard(card,remotes.showing('desktops') && reviewTarget()!==id && !popup && !!(input.value || uploads.pending)):card
}
// This Mac opens from its own card: one screens.control, with no session and no picture (Contract 3D).
function localDesktop(a,card){
  if(!machineWork) return card
  const said=thisMac && thisMac.view===view && thisMac.current===current?thisMac:null
  return machineWork.localCard(card,{online:card.online,busy:!!(card.session || a?.session),system:!!(a?.hostAvailable??a?.available),
    grant:!!a?.accounts?.includes(state.account.id),said,pending:openingMac,
    async open(){
      if(openingMac) return
      const at={view,current}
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
      session,queueAction:desktopQueueAction,chatTitle:id=>historyList.find(chat=>chat.id===id)?.title,ready:!requestingDesktop && (!remotes.showing('desktops') || reviewTarget()===d.id ||
        !popup && !(input.value || uploads.pending || visibleTurn() || input.dataset.reviewTarget)),
      available:access.screen,occupied:!!a?.session || remotes.showing('desktops') && !!handoffRequest()?.device,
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
        'Choose a pairing for repeat access without a prompt, or approve each request.'
      add('mac-full-control',a.trustedCount?'Manage full control':'Set up full control')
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
    return localDesktop(a,{...device,local:true,message,actions,session,queueAction:desktopQueueAction,chatTitle:id=>historyList.find(chat=>chat.id===id)?.title})
  })
}
function useWorkflow(kind,brief,diagram){
  if(!online || view!=='workflows' || !schedules.canGoal()) return toast('Reconnect and choose a provider to use this workflow.')
  if(kind==='goal') return schedules.agentGoal(brief)
  if(kind==='schedule') return schedules.planAgent(brief)
  if(drafts.get(homeDraft)?.value) return toast('Send or clear the draft in New chat before adding a workflow.')
  navigate('new')
  if(view!=='home') return
  input.value=brief
  if(diagram) chatRefs.addDiagram(diagram)
  input.dispatchEvent(new Event('input',{bubbles:true}))
  renderControls()
  input.focus()
}
function pagePatch(){
  if(view!=='beams' && beamPage){beamPage.stop();beamPage=null}
  if(view!=='workflows' && beamWorkflows){beamWorkflows.stop();beamWorkflows=null}
  if(view!=='desktops') updateDesktops=null
  if(view!=='browsers' && browserPage){browserPage.dispose();browserPage=null}
  if(view!=='universes' && universeView){universeView.dispose();universeView=undefined}
  if(view!=='universes') universeAsk=null
  if(view!=='workflows' && workflowPage){workflowPage.reset();workflowPage=null}
  if(view!=='activity') mountedActivity=null
  if(view!=='usage' && sections.delete('usage-chart')){
    updateSessions=null
    sections.delete('usage-rows')
    sections.delete('usage-current')
    sections.delete('usage-total')
  }
  const product=state.engine && engineShell && {...pages,...window.lumaPages}[view]
  const mounts=!!product && engineShell.on(product.class)
  // A product reads its place while its nodes still stand in the page, so it is parked before anything draws.
  if(enginePage && (!mounts || enginePage!==view)){engineShell.park(enginePage);enginePage=undefined}
  if(mounts){
    const seed=seeds.seed(view,enginePage!==view),name=enginePage=view
    sections.delete('page')
    if(mountedChat){clearResults();mountedChat=null;rows=new WeakMap()}
    // The pages of chats get their chat and the outbox, and the browser's list is handed over in the background
    // once one of them stands.
    // Universes get what a link or an opener asked for and the graphs, Storage the takes of this device.
    const own=entries.entrySeed(name,{go:universeAsk??universeNodePathId(location.pathname),graphs,
      takes:entries.deviceTakes({state:()=>state,scope:()=>scopeOf(state)}),files:clipFiles})
    const given=name==='notes'?{references,recordingKey:null,id:seed?.id??null}:own!==undefined?own:chats?.seed(name)??seed
    return ()=>{
      const host=name==='clipboard'?clipPlace():content
      if(!host) return engineShell.park(name)
      void engineShell.mount(name,host,product.load,given).then(made=>{if(made && (name==='chat' || name==='chats')) chats?.stood()})
    }
  }
  const names=state.devices.map(d=>[d.id,d.name,d.shared,d.accountName])
  if(view!=='chats') chatIndex=null
  if(view!=='overview') updateOverview=null
  if(view==='chat'){
    sections.delete('page')
    return chatPatch(names)
  }
  if(mountedChat){clearResults();mountedChat=null;rows=new WeakMap()}
  let data
  switch(view){
    case 'clipboard': data=[scopeOf(state),state.clipSync,state.account?.name,state.clipRetentionDays,state.clipRevision,state.clipCursor,state.clips,names,withAI()];break
    case 'activity': data=scopeOf(state);break
    case 'workflows': data=[workflowScope(state),state.workflows,online,state.agent?.enabled,state.agent?.canConfigure,state.agent?.visualWorkflows,state.devices.map(d=>[d.id,d.name,d.online])];break
    case 'goals': data=[state.goals,state.linkedWork?.goals,names,online,state.agent?.revision,state.agent?.enabled];break
    case 'notes': data=scopeOf(state);break
    case 'overview':case 'chats':case 'browsers':case 'desktops':case 'beams': data=scopeOf(state);break
    case 'advanced': data=advanced();break
    case 'usage': data=scopeOf(state);break
    case 'schedules': data=[state.schedules,state.linkedWork?.schedules,names,state.devices.map(d=>d.online),state.canSkipNext,
      state.agent,scopeOf(state),online,state.account?.role,state.chatSessions?.map(s=>[s.chatId,s.turnId,s.scheduleId,s.state,ownerRow(s),s.agent?.pending,s.agent?.paused,s.agent?.resume]),
      state.schedules.map(s=>s.status==='active' && Date.parse(s.nextAt)>Date.now()),
      state.goals.filter(g=>g.scheduleId).map(g=>[g.id,g.scheduleId,g.state,g.target,g.index,g.steps[g.index]]),
      state.jobs.map(j=>[j.id,j.status,j.approvedUntil>Date.now()])];break
    case 'pool': data=[state.pool,state.devices,state.assistance?.targets,!!state.assistance?.session,online,scopeOf(state)];break
  }
  const replace=changed('page',[view,data])
  if(view==='universes' && replace) return ()=>{
    content.replaceChildren()
    const loader=document.createElement('div')
    loader.className='luma-skeleton page-load'
    loader.setAttribute('role','status')
    loader.setAttribute('aria-label','Loading Universes')
    content.append(loader)
    Promise.all([import('./universe-page.js'),api('universe-spaces',{recording:true,entry:universeNodePathId(location.pathname)})]).then(([{universePage,universeClient,universeHttp},spaces])=>{
      if(view!=='universes' || universeView || !loader.isConnected) return
      universeClients(universeClient,universeHttp)
      function open(choice){
        universeView?.dispose()
        universeChoice=choice
        const local=choice==='local'
        universe=local?localUniverse:linkedUniverse
        universeView=universePage(content,{client:universe,recordingKey:spaces.recordingKey,runtime:local?localUniverseRuntime:universeRuntime,
          identity:local?spaces.id:spaces.linkedId,spaces:spaces.linkedId?{active:choice,local:spaces.id,linked:spaces.linkedId,destination:async()=>{
            const other=local?linkedUniverse:localUniverse
            if(!other.unlocked()) await other.unlockWithDataKey(local?universeRuntime.unlock:localUniverseRuntime.unlock)
            return other
          },open:next=>{
            writeRoute(screenPath('universes'),true)
            open(next)
          }}:undefined,
          link:id=>screenPath('universes')+(id?'/'+id:''),
          navigate:id=>navigate('universes',id),
          devices:()=>state.devices.filter(d=>d.platform!=='web' && !d.shared && d.accountId==='owner'),
          deviceScope:()=>local?spaces.id:state.cloud?.machineId,
          mentionReferences:references,discover,references:id=>(state.workflows||[]).filter(row=>universeReferences(JSON.stringify(row)).includes(id)).map(row=>row.name),
          classify:(id,draft)=>api('universe-classify',{id,draft,...(local?{scope:'local'}:{})})})
        universeView.show(universeNodePathId(location.pathname))
      }
      const requested=new URLSearchParams(location.search).get('space')
      open(requested===spaces.id || spaces.entryLocal?'local':requested && requested===spaces.linkedId?'linked':spaces.linkedId && universeChoice==='linked'?'linked':spaces.ready && !universeChoice && !!universeNodePathId(location.pathname)?'linked':'local')
    }).catch(error=>{if(loader.isConnected) content.textContent=error.message||'Could not load Universes. Reopen this page to try again.'})
  }
  if(view==='install' && replace) return ()=>{
    media.prune()
    content.innerHTML='<div id="install-page"><div class="luma-skeleton page-load" role="status" aria-label="Loading downloads"></div></div>'
    const host=$('#install-page')
    import('/install-page.js').then(({installPage})=>{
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
        template.innerHTML=pool.render()
        const current=board.querySelector('[data-constellation]')
        const next=template.content.querySelector('[data-constellation]')
        if(current && next){
          // Keep keyboard focus and selection through capacity updates.
          while(current.nextSibling) current.nextSibling.remove()
          while(next.nextSibling) current.parentElement.append(next.nextSibling)
        }else board.replaceChildren(template.content)
      }
      chartView($('#pool-machines [data-constellation]'),state)
      if(mount || accessChanged) $('#pool-members').innerHTML=people.render()+connections.moveEntry()
      if(mount) media.prune()
    }
  }
  // Reuse the mounted search field and selection across background reads.
  if(!replace && view==='notes' && library && notesSeen!==state.notes){
    const stale=!sameNotes(notesSeen,state.notes)
    notesSeen=state.notes
    if(stale) return ()=>{void library?.reload()}
  }
  if(view==='beams') return ()=>{
    if(replace && !beamPage){
      content.replaceChildren(document.createElement('section'))
      const host=content.firstChild
      import('/beam-view.js').then(({mountBeams,beamSetupPrompt})=>{
        if(view==='beams' && host.isConnected && !beamPage) beamPage=mountBeams(host,{
          send:beamSend,go:navigate,openChat:id=>navigate('chat',id),machines:()=>state.devices||[],
          async startSetup(target,browser){
            const {chatId}=await submitLuma(beamSetupPrompt(browser),undefined,undefined,{target})
            if(view==='beams') navigate('chat',chatId)
          }
        })
      }).catch(()=>{if(host.isConnected) host.textContent='Could not open Beams. Reopen Remotes to try again.'})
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
  if(view==='browsers'){
    const data=browserData()
    if(!replace && browserPage) return ()=>browserPage.update(data)
    return ()=>{
      browserPage?.dispose()
      media.prune()
      content.innerHTML='<section id="browsers"></section>'
      browserPage=mountBrowsers($('#browsers'),data,{libraryHeader:(key,create)=>remoteHeader(key,create,navigate),
        libraryBlank,...browserActions(()=>view==='browsers')})
    }
  }
  if(view==='chats'||view==='overview'){
    const turns=new Map(displayedSessions().map(row=>[row.chatId,row]))
    const waiting=new Map(needsInput().map(h=>[h.chatId,h.label]))
    const archived=state.archivedChatIds && new Set(state.archivedChatIds)
    const review=pendingReview(online && state)
    const entries=recentChats().map(c=>{
      const row=turns.get(c.id),item=activeTurn(c)||c.items.at(-1)
      const turn=row?.turnId===item?.turnId?row:null
      return {id:c.id,title:c.title,input:waiting.get(c.id),mode:turn?.agent?.provider||item?.agent?.provider||(turn?.agent||item?.agent?'Agent':'Chat'),time:turn?.updatedAt,
        archived:archived?.has(c.id),review:review(turn),phase:item?.agent?.paused?'paused':turn?.state||item?.phase}
    })
    if(view==='overview') return ()=>{
      if(replace || !updateOverview){
        media.prune()
        updateOverview=workspaceHome(content,{go:page=>navigate(page),create:()=>navigate('new'),openChat:id=>navigate('chat',id),
          openReviews:()=>{navigate('chats');chatIndex?.showReviews()},usageChart})
      }
      updateOverview({state,chats:entries,devices:state.devices.filter(d=>d.platform!=='web'),name:state.profile?.name||state.account?.name})
    }
    const dirty=changed('library-chats',entries)
    if(!dirty && !replace) return
    return ()=>{
      if(replace){
        content.innerHTML='<section id="chat-library"></section>'
        chatIndex=chatLibrary($('#chat-library'),{
          create:()=>navigate('new'),
          open:id=>{
            if(view==='chats' && historyList.some(c=>c.id===id)) navigate('chat',id)
          },
          archive:(chatId,archived)=>post('sessions',{op:'archive',chatId,archived})
        })
        media.prune()
      }
      chatIndex.update(entries)
    }
  }
  if(view==='workflows') return replace?()=>{
    if(!workflowPage){
      content.replaceChildren(document.createElement('div'))
      workflowPage=workflowLibrary(content.firstChild,{libraryHeader,libraryBlank,notify:toast,use:useWorkflow,discover,references,
        run:async(text,workflow)=>{
          if(view!=='workflows' || !online) throw Error('Reconnect to run this workflow.')
          const ref=await submitLuma(text,undefined,undefined,{workflow})
          if(view==='workflows') navigate('chat',ref.chatId)
        },save:data=>{
        if(view!=='workflows' || !online) throw Error('Reconnect to save this workflow.')
        return post('goals',data)
      }})
      media.prune()
    }
    workflowPage.render(state.workflows,workflowScope(state),schedules.canGoal(),state)
    if(!beamWorkflows && (state.beams?.length || state.beamWorkflowCount) && !$('#beam-workflows')){
      const host=content.appendChild(document.createElement('section'))
      host.id='beam-workflows'
      import('/beam-view.js').then(({mountBeams})=>{
        if(view==='workflows' && host.isConnected) beamWorkflows=mountBeams(host,{send:beamSend,go:navigate,workflows:true})
      }).catch(()=>{if(host.isConnected) host.remove()})
    }
  }:undefined
  if(view==='activity') return activityPatch(replace)
  if(view==='usage'){
    const metrics=state.metrics||{}
    const totalChanged=changed('usage-total',[metrics.total,metrics.actors])
    const chartChanged=changed('usage-chart',metrics.timeline||null)
    const titles=usageTitles()
    const rowsChanged=changed('usage-rows',[metrics.sessions,current?.id,titles])
    const row=currentUsage(metrics,current?.id)
    const turn=row && state.chatSessions?.find(s=>s.chatId===current.id)
    const delegated=delegatedUsage(row,metrics.sessions)
    const currentChanged=changed('usage-current',[current?.id,row,delegated,turn?.turnId,turn?.state,turn?.agent?.usage||turn?.usage,turn?.agent?.execution])
    if(!replace && !totalChanged && !chartChanged && !rowsChanged && !currentChanged) return
    return ()=>{
      // Preserve chart controls and the selected day across state updates.
      if(replace){
        const prior=$('#usage-chart')
        if(prior) usageChart(prior,null)
        content.innerHTML=libraryHeader('usage').outerHTML+'<div id="usage-current"></div><div id="usage-totals"></div><div id="usage-chart" hidden></div><div id="usage-info"></div><div id="usage-sessions"></div>'
        updateSessions=sessionPanel($('#usage-sessions'),{esc,icon,open:entry=>openSession(data,entry)})
        media.prune()
      }
      if(replace || currentChanged) $('#usage-current').innerHTML=current?conversationUsage(row,turn,esc,delegated):''
      if(replace || totalChanged){
        $('#usage-totals').innerHTML=usageTotals(metrics.total)
        renderUsageInfo($('#usage-info'),metrics.total)
        if(metrics.actors?.length) $('#usage-info').prepend(actorTotals(metrics.actors))
      }
      if(replace || chartChanged) usageChart($('#usage-chart'),metrics.timeline)
      if(replace || rowsChanged) updateSessions(sessionSearch(metrics.sessions,titles),current?.id)
    }
  }
  if(!replace) return
  if(view==='schedules'){
    const patch=schedules.patch(content)
    if(patch) return ()=>{patch();media.prune()}
    return
  }
  return ()=>{
    if(view==='clipboard' && state.clipSync && $('#clip-results')) return media.sync()
    content.innerHTML=view==='advanced'?data:({notes,goals,clipboard:media.render})[view]?.()||''
    media.prune()
    if(view==='goals') for(const title of content.querySelectorAll('.goal h3')){
      referenceReceipt(title)
      const references=title.querySelector('.lm-receipt')
      if(references) title.after(references)
    }
    if(view==='clipboard') media.search()
    if(view==='notes') void mountLibrary($('#note-library'))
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
  return online && (view==='chat'||view==='home') && JSON.stringify([scopeOf(state),current?.id||''])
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
// The foreground page and its draft are independent of the account agent.
// Both the panel and ordinary chat read from the same durable turn journal.
function resultTabs(){
  return online?returnedBrowsers(state).filter(t=>retainedChat(t.browserChatId,t.browserTurnId)):[]
}
async function readBrowser(data,signal){
  const returned=resultTabs().some(t=>t.chatId===data.chatId && t.turnId===data.turnId)
  if(document.hidden || !canUseLuma() || !(returned || lumaTurn(data.chatId,data.turnId)) ||
    data.op==='stop' && !returned) throw Error(lumaError)
  const scope=scopeOf(state)
  const result=await api('sessions',data,signal)
  if(scope!==scopeOf(state) || data.op==='status' && !ownerRow(result?.session)) throw Error(lumaError)
  if(data.op==='stop') void refresh(true)
  return result
}
const monitor=browserMonitor($('#chat-browser-live'),readBrowser)
const phone=phonePreview((floating,shown)=>{
  if(!online || !ownerRow({}) || state.cloud?.paired && !state.cloud.signedIn) return
  const chat=floating?shown && !shown.linked && retainedChat(shown.chatId,shown.turnId):view==='chat' && current
  const item=chat?.items?.at(-1)
  if(!item?.turnId || item.linked || !ownerRow(item) || !ownerRow(chat) || !historyList.includes(chat) ||
      floating && item.turnId!==shown.turnId) return
  return {state,scope:workflowScope(state),chatId:chat.id,turnId:item.turnId}
},(data,signal)=>api('sessions',data,signal))
const assistant=mountConductor({chatFrame:()=>chats,references,discover,settings:requestAgentSetup,screen:()=>assist.appTask(),submit:submitLuma,stop:stopLuma,open:openLuma,navigate:navigateLuma,
  readBrowser,phonePanel:phone.panel,popupChat,
  mountClipboard:(root,close)=>clipboardPanel({
    root,openPage:()=>{close();navigate('clipboard')},status:toast,
    run:async work=>{if(!online) throw Error('Reconnect to see clipboard history.');await work()},
    async task(_,data){
      if(data.before){
        const page=await api('clipboard',{before:data.before},AbortSignal.timeout(12000))
        return {...page,enabled:true}
      }
      const current=await api('state',undefined,AbortSignal.timeout(12000))
      return {enabled:current.clipSync,clips:current.clips,clipCursor:current.clipCursor,clipRetentionDays:current.clipRetentionDays}
    },
    async readFile(clip,active,update){
      const response=await fetch('/v1/clips/'+encodeURIComponent(clip.id),{
        headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(20000)})
      if(!response.ok) throw Error('This clip is no longer available.')
      const blob=await response.blob()
      active()
      if(blob.size!==clip.size) throw Error('This attachment changed. Refresh Clipboard and try again.')
      update(blob.size)
      return blob
    },
    nativeCopy:handlers?.lumaMedia && (clip=>handlers.lumaMedia.postMessage({op:'copy',id:clip.id,name:clip.name,asFile:'false'}))
  }),
  followUps:{
    get:queuedMessages.get,
    manualReply:({chatId,turnId},machine)=>{
      const entry=lumaTurn(chatId,turnId)
      return !!entry && !!manualReplyId(entry.chat,entry.item,entry.row,machine)
    },
    cancel(entry){queuedMessages.remove(entry.chatId);renderControls()},
    add({chatId,turnId},text,options,draft){
      const entry=lumaTurn(chatId,turnId)
      if(!entry || !liveLumaTurn(entry) || submitting.has(entry.chat)) throw Error(lumaError)
      const request={...options,text,chatId,turnId:crypto.randomUUID(),agent:true,luma:true,background:true,modelFirst:true,context:chatContext(entry.chat)}
      checkChatSize(request)
      queueMessage(entry.chat,entry.item,request,draft,true)
      renderControls()
    }
  },
  async voiceRequest(data,signal){
    if(!canUseLuma() || document.hidden || dialog.open || !ownerRow({})) throw Error(lumaError)
    const result=await api('sessions',data,signal)
    if(data.op==='status' && !ownerRow(result?.session)) throw Error(lumaError)
    if(data.op==='respond') void refresh(true)
    return result
  },
  mainVoice:{editor:input,
    context(){
      if(!['home','chat'].includes(view)) return
      const chat=view==='chat'?current:undefined,item=chat?.items.at(-1)
      return {id:chat?.id||screenChatID,chatId:chat?.id,turnId:item?.turnId,target,
        draft:uploads.pending || locked() || !!steering || !!queuedMessages.get(chat?.id),running:!!visibleTurn(),
        blocked:!canUseLuma() || input.dataset.reviewTarget || !targetDevice(target)?.online || !permissionContext().eligible}
    },
    fields:()=>permissions.fields(permissionContext()),
    async show(id,turn){
      if(view==='home') permissions.fields(permissionContext(),id)
      await openLuma(id,turn)
    },
    result(id,turn){
      const item=lumaTurn(id,turn)?.item
      return item?.received && item.phase==='complete'?item.reply:undefined
    }
  },
  chatDraft:{
    editor:input,
    read(id){
      if(!id || !historyList.some(chat=>chat.id===id)) return
      if(view==='chat' && current?.id===id)
        return screenCommandOrigin || input.dataset.reviewTarget || steering?undefined:selection()
      const saved=drafts.get(id)
      if(!saved?.screenCommandOrigin) return saved||{}
    },
    write(id,draft){
      if(view==='chat' && current?.id===id){
        input.value=draft.value
        chatRefs.restore(draft.refs)
        uploads.restore(draft.files)
        if(draft.start!==undefined) input.setSelectionRange(draft.start,draft.end,draft.direction)
        input.dispatchEvent(new Event('input',{bubbles:true}))
        adjust()
      }else if(draft.value || draft.files.length) drafts.set(id,draft)
      else drafts.delete(id)
    }
  },
  currentChat:()=>view==='chat'?current?.id:undefined,readChat:row=>{
    if(!row.luma || row.parentChatId || !ownerRow(row)) return
    const entry=lumaTurn(row.chatId,row.turnId)
    if(!entry) return
    const {chat}=entry
    return {title:chat.title,chat}
  },renderMessages:popupTranscript})
const latestLuma=id=>displayedSessions().find(r=>r.chatId===id && ownerRow(r))
const lumaError='The chat changed. Open Chats to see the latest turn.'
function canUseLuma(){
  return online && canUseAgent() && state.agent.lumaAgent===true
}
// The panel can show a different chat from the foreground page. Resolve it
// against both the latest owner session and the end of its local transcript.
function lumaTurn(id,turnId){
  if(!online || !id || !turnId) return
  const row=latestLuma(id)
  if(!row?.luma || row.parentChatId || row.turnId!==turnId) return
  const chat=retainedChat(id,turnId),item=chat?.items.at(-1)
  if(chat?.luma && item?.turnId===turnId && ownerRow(item)) return {row,chat,item}
}
async function stopLinked(chatId,turnId){
  queuedMessages.review(chatId)
  const result=await api('sessions',{op:'stop',linked:true,chatId,turnId},AbortSignal.timeout(15000))
  if(result?.ok!==true) throw Error(lumaError)
}
function liveLumaTurn({row,chat,item}){
  return ['queued','running','waiting'].includes(row.state) && controlTurn(chat)===item &&
    !['sending','checking'].includes(item.phase)
}
function syncLuma(){
  const scope=ownerRow({})?scopeOf(state):''
  const sessions=scope?displayedSessions().filter(r=>(r.luma || r.parentChatId) && ownerRow(r)):[]
  assistant.sync({scope,clipboardState:state,returned:resultTabs(),agent:state.agent,devices:state.devices,defaultTarget:target,providerRevision:state.agent?.runRevision,available:canUseLuma(),reason:online?'Choose an agent provider in Settings.':'Reconnect to the coordinator to use Luma.',sessions,archivedChatIds:state.archivedChatIds})
  const t=assistant.tracking()
  const entry=t && lumaTurn(t.chatId,t.turnId)
  if(!entry || submitting.has(entry.chat)) return
  const {item,row}=entry
  if(item.received && item.phase===row.state && !activePhase(item.phase))
    assistant.receive({...t,reply:item.reply||item.detail,lumaAction:item.phase==='complete'?item.lumaAction:undefined})
}
async function submitLuma(text,id,turn,options={},voiceSource){
  if(!canUseLuma() || dialog.open || !resumeHistory()) throw Error('Reconnect and check Luma intelligence.')
  const scope=scopeOf(state),steer=options.steer===true
  if(!!id!==!!turn || (steer ? !turn || options.previousTurnId!==turn : options.previousTurnId!==undefined))
    throw Error(lumaError)
  const previous=lumaTurn(id,turn)
  if(id){
    if(!previous || submitting.has(previous.chat)) throw Error(lumaError)
    const {row,chat,item}=previous
    const finished=item.received && item.phase===row.state && !activePhase(row.state) && !activeTurn(chat)
    if(!(steer?liveLumaTurn(previous) && !item.linkedStopOnly:finished)) throw Error(lumaError)
  }
  const chat=previous?.chat||{id:crypto.randomUUID(),title:text.split('\n')[0].slice(0,72),target:'mac',luma:true,items:[]}
  const oldTarget=chat.target
  const context=chat.items.slice(-3).filter(m=>m.text && ownerRow(m))
    .map(m=>'Human: '+m.text+(m.reply?'\nLuma: '+m.reply:'')).join('\n').slice(-1300).replace(/^[\uDC00-\uDFFF]/,'')
  const destination=options.target||chat.target||'mac'
  if(!targetDevice(destination)?.online) throw Error('Choose an online machine.')
  const item={text,target:destination,turnId:crypto.randomUUID(),phase:'sending'}
  const ref={chatId:chat.id,turnId:item.turnId}
  const request={...options,...ref,agent:true,luma:true,modelFirst:true,background:true,text,target:destination,context,
    ...(steer && previous.item.linked?{linked:true,context:''}:{})}
  checkChatSize(request)
  if(!id) historyList.unshift(chat)
  if(steer){queuedMessages.review(chat.id);statusRequests.delete(previous.item)}
  chat.target=destination
  chat.items.push(item)
  changedTurn(chat,item)
  submitting.add(chat)
  persist()
  render()
  try{
    const result=await api('ask',request,AbortSignal.timeout(20000))
    if(scope!==scopeOf(state) || !historyList.includes(chat) || chat.items.at(-1)!==item ||
        !result.session?.luma || result.session.parentChatId || !ownerRow(result.session) ||
        !receiveTurn(chat,item,result.session,result.background?null:result)) throw Error(lumaError)
    if(steer && !previous.item.linked){
      const prior=previous.item
      changedTurn(chat,prior)
      prior.phase='stopped'
      prior.detail='Stopped for your new instructions. Actions already running can still finish.'
      prior.received=!prior.agent
    }
  }catch(error){
    if(scope!==scopeOf(state) || !historyList.includes(chat) || chat.items.at(-1)!==item) throw Error(lumaError)
    changedTurn(chat,item)
    if(error.status && error.status<500){
      // A declined follow-up leaves the original task available to steer or stop.
      if(previous){
        chat.items.pop()
        chat.target=oldTarget
        throw error
      }
      item.phase='failed'
      item.received=true
      item.reply=error.message
      throw error
    }
    item.phase='checking'
    item.detail='Checking whether the coordinator received this request…'
  }finally{
    submitting.delete(chat)
    if(scope===scopeOf(state)){
      persist()
      // Inline calls immediately reopen the exact accepted turn from state.
      const updated=refresh(true)
      render()
      if(voiceSource) await updated
    }
  }
  if(item.received && !activePhase(item.phase))
    ref.receipt={reply:item.reply||item.detail,lumaAction:item.phase==='complete'?item.lumaAction:undefined}
  return ref
}
async function stopLuma(chatId,turnId){
  if(dialog.open || !resumeHistory()) throw Error(lumaError)
  const entry=lumaTurn(chatId,turnId),scope=scopeOf(state)
  if(!entry || submitting.has(entry.chat) || !liveLumaTurn(entry)) throw Error(lumaError)
  const {chat,item}=entry
  queuedMessages.review(chat.id)
  statusRequests.delete(item)
  submitting.add(chat)
  renderControls()
  try{
    if(item.linked){await stopLinked(chatId,turnId);return}
    const {session,result}=await api('sessions',{op:'stop',chatId,turnId},AbortSignal.timeout(15000))
    if(scope!==scopeOf(state) || !session?.luma || session.parentChatId || !ownerRow(session) ||
      activeTurn(chat)!==item || lumaTurn(chatId,turnId)?.item!==item || !receiveTurn(chat,item,session,result)) throw Error(lumaError)
    persist()
  }finally{
    submitting.delete(chat)
    if(scope===scopeOf(state)){
      await refresh(true)
      render()
    }
  }
}
async function openLuma(chatId,turnId){
  const scope=scopeOf(state),valid=()=>online && scope===scopeOf(state) && !dialog.open && resumeHistory()
  if(!valid()) throw Error(lumaError)
  const row=latestLuma(chatId)
  const child=t=>{
    if(t?.chatId!==chatId || t.turnId!==turnId || !t.parentChatId || !ownerRow(t)) return false
    const parent=latestLuma(t.parentChatId)
    if(t.linked) return linkedChildTurn(t,parent)
    return !parent?.linked && parent?.luma && parent.turnId===t.parentTurnId &&
      parent.delegates?.some(d=>d.chatId===chatId && d.turnId===turnId && d.target===(t.requestedTarget||t.target))
  }
  if(row?.turnId!==turnId || (!row.luma && !child(row))) throw Error(lumaError)
  if(!retainedChat(chatId,turnId)){
    if(row.linked || !child(row)) throw Error(lumaError)
    const {session,result,delegatedPrompt:text}=await api('sessions',{op:'status',chatId,turnId},AbortSignal.timeout(15000))
    if(!valid() || !child(session) || !child(latestLuma(chatId)) || !text?.trim()) throw Error(lumaError)
    if(!retainedChat(chatId,turnId)){
      if(historyList.some(c=>c.id===chatId)) throw Error(lumaError)
      const target=session.requestedTarget||session.target,item={turnId,text,target}
      const chat={id:chatId,title:text.slice(0,72),target,items:[item]}
      if(!receiveTurn(chat,item,session,result)) throw Error(lumaError)
      historyList.unshift(chat)
      persist()
    }
  }
  navigate('chat',chatId)
}
async function navigateLuma({page,noteId,workflowId}){
  const dest=({organizer:'notes',machines:'pool',clips:'clipboard'})[page]||page
  if(!online || !ownerRow({}) || !ownerScreens.includes(dest) || overlays.includes(dest) || dialog.open) throw Error('Open this page in the current workspace.')
  const scope=scopeOf(state)
  if(noteId || workflowId) await refresh(true)
  if(!online || scope!==scopeOf(state) || dialog.open) return
  if(dest==='notes' && (notebook?.editor?.dirty || notebook?.editor?.busy || notebook?.editor?.parked))
    throw Error('Finish editing your note, then open this result.')
  navigate(dest)
  if(view!==dest) return
  if(dest==='notes' && noteId && noteId!=='new' && notePathId('/notes/'+noteId)){
    writeRoute('/notes/'+noteId,true)
    openLinkedNote()
  }
  if(dest==='workflows' && workflowId) workflowPage?.reveal(workflowId)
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
function renderAlerts(waiting,attention){
  const displayed=reviewChat()?.id
  const entries=attention.filter(row=>row.chatId!==displayed).map(({chatId:id,turnId:turn,id:handoff,kind})=>({
    key:JSON.stringify([scopeOf(state),id,turn,handoff]),kind,
    title:historyList.find(chat=>chat.id===id)?.title,
    open:()=>openWaiting({id,turn,handoff,kind})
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
  const linked=linkedWork()?`<div class="alert" data-banner-key="linked:${esc(current.items.at(-1).turnId)}" role="status">${linkedMessage}</div>`:''
  const machine=warning && state.pool.machines.find(m=>m.id===target)
  const pressure=machine && JSON.stringify(['pressure',target,machine.status,[...(machine.pressure||[])].sort()])
  const readingsChanged=changed('pressure-readings',warning)
  if(changed('alerts',[permission,pressure,linked,localPrompt,state.timers])){
    // The queue, note activity and stack controls have their own lifetimes.
    for(const row of alerts.querySelectorAll(':scope > .alert:not(.ne-background)')) if(row!==waitingBanner) row.remove()
    alerts.insertAdjacentHTML('beforeend',permission+warning+linked+localPrompt+state.timers.map(timerBanner).join(''))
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
  checkFollowUps()
  syncLuma()
  $('#preview-open').hidden=!previewScope()
  previews?.sync()
  pool.syncInventory()
  if(notePlan && !ownerRow({})) close(false)
  if(dialog.open && $('#screen-qr') && !hostShareScope()) close(false)
  const was=main.dataset.page
  const lastDecision=view==='chat' && $('#agent-decision')?.dataset.job
  const sameActivity=view!=='activity' || mountedActivity?.scope===scopeOf(state)
  const focused=was===view && sameActivity?document.activeElement:null
  engineShell?.update(state)
  const patch=pagePatch()
  const old=patch?content.scrollTop:0
  const follow=patch && current && view==='chat' && was==='chat' && content.scrollHeight-content.clientHeight-old<80
  if(was!==view){
    if(view!=='notes') leaveNote(true)
    main.dataset.page=view
    main.dataset.view=view==='home' || view==='chat' && !chats?.opened()?view:'list'
  }
  assist.status()
  placeScreen()
  if(changed('title',[view,current?.title])){
    $('#page').textContent=view==='chat'?current?.title??'Chat':titles[view]||'New chat'
    $('#page').className='cut'
  }
  renderConnection()
  $('#app').classList.toggle('plain',localStorage.getItem('plain')==='true')
  $('#app').classList.toggle('thinking',['sending','checking','queued','running'].includes(visibleTurn()?.phase))
  const waiting=pending(),attention=needsInput()
  chatRefs.refresh()
  renderRail(waiting.length,attention)
  renderControls()
  agent.syncFiles()
  renderAlerts(waiting,attention)
  phone.sync()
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
  followRun()
  syncHandoff()
  if(scroll || follow || !sameActivity){
    content.scrollTop=view==='chat' && current?content.scrollHeight:0
    const decision=view==='chat' && $('#agent-decision')
    if(decision && (scroll || lastDecision!==decision.dataset.job)){
      // A small screen can fit the choices without the text being approved.
      // Lead with the proposal, respecting the user's scroll during polls.
      content.scrollTop+=Math.min(0,decision.getBoundingClientRect().top-content.getBoundingClientRect().top-8)
    }
  }else if(patch) content.scrollTop=old
  recoverFocus(focused)
  if(view==='activity' && !dialog.open && focused && document.activeElement===document.body){
    const job=focused.closest('.job[data-job]')?.dataset.job
    if(job) (focused.isConnected && !focused.disabled?focused:jobElement(job))?.focus({preventScroll:true})
  }
  outboundReview?.validate()
  library?.syncPlan()
  schedules.validate()
  validateResume?.()
  if(was!==view && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    content.animate([{opacity:.4,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],{duration:210,easing:'ease-out'})
  updateTimers()
}
const sheets=new Map([['tailscale','link-guide'],['join','link-mac'],['pair','pair']])
async function restoreRoute(){
  const route=parsePage(location.pathname)
  if(notebook?.editor && !notebook.editor.parked && (route?.screen==='notes' || !notebook.editor.park?.())){
    if(linkedNote()===notebook.editor.id) return
    if(notebook.editor.dirty || notebook.editor.busy){
      const path=location.href,entry=history.state
      notebook.editor.restore()
      notebook.editor.requestClose(()=>{
        history.replaceState(entry,'',path)
        void restoreRoute()
      })
      return
    }
    notebook.close()
    notebook=undefined
  }
  const chat=history.state?.chat
  if(dialog.open) close(false)
  if(chat && chats?.on()) return navigate('chat',chats?.fromRoute(history.state),false)
  if(chat && historyList.some(c=>c.id===chat)) return navigate('chat',chat,false)
  const screen=route?.screen||'home'
  if(overlays.includes(screen)){
    navigate('pool',null,false)
    return command(sheets.get(screen))
  }
  navigate(screen,screen==='universes'?universeNodePathId(location.pathname):null,false)
  if(screen==='browsers' && view===screen) writeRoute(screenPath(screen),true)
  if(screen==='notes') openLinkedNote()
}
window.addEventListener('popstate',()=>{if(online) restoreRoute().catch(e=>toast(e.message))})
function requestAgentSetup(){
  agentSetupQueued=!online
  if(!online) return
  if(!state.agent) return toast('Open Luma intelligence on the coordinator.')
  if(dialog.open && invite) return toast('Finish pairing before setting up Agent.')
  if(dialog.open && $('#agent-config')) return
  Promise.resolve(openSetupEntry()).catch(e=>toast(e.message))
}
window.addEventListener('lumaAgentSetup',requestAgentSetup)
window.lumaReloadStatus=()=>{
  if(notebook?.editor?.busy || submitting.size) return 'busy'
  if(notebook?.editor?.dirty || input.value || document.querySelector('dialog[open]')) return 'draft'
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
  if(document.querySelector('dialog[open]') || !['home','chat'].includes(view) || $('#app').classList.contains('nav-open')) return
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
  permissions.forget()
  uploads.restore()
  chatRefs.restore()
  delete input.dataset.reviewTarget
  current=null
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
  if(manualShare && manualShare.id===state.assistance?.session?.id && manualShare.key===handoffRequest()?.key &&
    (next==='new' || next==='home' || (next==='chat' && current?.id!==id)))
    return toast('Stop screen control before switching chats.')
  if(notebook?.editor && !notebook.editor.parked && (next==='notes' || !notebook.editor.park?.()))
    return notebook.editor.requestClose(()=>navigate(next,id,push))
  openingSchedule++
  permissions.close()
  results.cancel()
  $('#app').classList.remove('nav-open')
  machinePicker.close()
  let position
  // A first message has no chat ID. Keep it separate from every retained
  // conversation when the user visits a list, opens a chat and goes Back.
  if(view==='home' && (next==='chat'?!!id:!['home','new'].includes(next))){
    drafts.set(firstDraft(),{...selection(),target,review:input.dataset.reviewTarget})
  }
  if(view==='chat' && current && (next!=='chat' || id && current.id!==id)){
    if(input.value || uploads.pending) drafts.set(current.id,selection())
    else drafts.delete(current.id)
  }
  if(next==='new') {
    startBlankChat(firstDraft())
    next='home'
  }else if(next==='home' && view!=='home'){
    current=null
    position=restoreFirstDraft()
  }
  // With the class chat at v1 the chat is the coordinator's, and the new page draws it.
  const opened=next==='chat' && id===undefined?chats?.opened():chats?.open(next==='chat'?id:null)
  if(opened){assist.changeChat();current=null}
  if(!opened && next==='chat' && id && (view!=='chat' || current?.id!==id)){
    assist.changeChat()
    current=historyList.find(c=>c.id===id)
    const dst=current?.target||current?.items.at(-1)?.target||'mac'
    position=drafts.get(id)
    input.value=position?.value||''
    screenCommandOrigin=position?.screenCommandOrigin
    chatRefs.restore(position?.refs)
    uploads.restore(position?.files)
    if(targetDevice(dst)){
      target=dst
      delete input.dataset.reviewTarget
    }else{
      target='mac'
      input.dataset.reviewTarget='required'
      toast('The previous machine is unavailable. Choose a destination before sending.')
    }
  }
  if(next==='chat' && !current && !opened) next='home'
  if(next==='advanced' && (view!=='advanced' || id)){
    const session=state.assistance?.session
    advancedMachine=id && desktopMachines().some(d=>d.id===id)?id:session?.active && session.hosting===false && session.target===target?target:'mac'
  }
  view=next
  if(push) writeRoute(screenPath(next==='chat'?'home':next)+(next==='universes' && id?'/'+id:''),false,next==='chat'?opened?chats.route():{chat:current.id}:null)
  if(next==='universes') universeView?.show(id)
  document.title=titles[next]?'Luma · '+titles[next]:'Luma'
  render(true)
  if(view==='advanced' && id && id===advancedMachine) $('#advanced-tmux').open=true
  if(view==='home' || view==='chat' && !opened){adjust();focusComposer(position)}
}
// Native field sizing follows wrapping and composition. On older WebKit,
// measure only once the composer is visible and never collapse it during polling.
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
  const blank=!input.value.trim(),active=!$('#session-bar').hidden
  $('#send').disabled=active || locked() || blank
  const queue=$('#session-queue')
  const reply=active && manualReplyId()
  queue.hidden=!active || blank || (!steering && !!queuedMessages.get(current?.id))
  queue.disabled=locked()
  queue.textContent=steering?'Steer':reply?'Send':'Queue'
  queue.setAttribute('aria-label',steering?'Steer this chat':reply?'Send follow-up':'Queue follow-up')
  queue.title=steering?'Replace the running task':reply?'Send without confirming the device step':'Send after this task finishes'
}
function setSteering(item){
  if(locked() || browserTask() || item && (item!==visibleTurn() || item.linkedStopOnly)) return
  steering=item
  renderControls()
  focusComposer()
}
$('#session-steer').onclick=()=>setSteering(steering?null:visibleTurn())
$('#session-queue').onclick=()=>{if(visibleTurn()) void ask(input.value)}
function celebrate(){
  $('#app').classList.add('celebrate')
  setTimeout(()=>$('#app').classList.remove('celebrate'),1200)
}
// Keep the selected destination separate from the actual receipt destination.
// A saved routing rule can send one action elsewhere without moving the chat.
function transcriptAgent(agent){
  if(!agent?.handoff && !agent?.browserControl && !agent?.takeoverJob) return agent
  const {handoff,browserControl,takeoverJob,...progress}=agent
  return progress
}
function receiveTurn(chat,item,session,result){
  if(session && (session.chatId!==chat.id || session.turnId!==item.turnId || !Object.hasOwn(turnStates,session.state))) return false
  changedTurn(chat,item)
  if(session?.luma) chat.luma=true
  item.phase=result?.failed?'failed':session?.state||'complete'
  item.detail=session?.detail||''
  item.assigned=session?.target
  if(session?.agent) {
    if(session.luma) item.luma=true
    if(session.parentChatId) item.delegated=true
    // Older completed summaries omit files and all but the final step.
    if(!item.agent || !item.received || ['queued','running','waiting'].includes(item.phase)) item.agent=transcriptAgent(session.agent)
    // A provider may finalize usage after Pause or Stop. Merge only these
    // fields so a compact summary cannot erase the full trace or files.
    else{
      if(typeof session.agent.resume==='boolean') item.agent.resume=session.agent.resume
      if(session.agent.host) item.agent.host=session.agent.host
      if(session.agent.usage) item.agent.usage=session.agent.usage
      if(session.agent.execution) item.agent.execution=session.agent.execution
    }
  }
  item.jobId=session?.jobId||result?.job?.id
  item.goalId=session?.goalId||result?.goal?.id
  if(result){
    item.received=true
    if(session?.luma && result.lumaAction) item.lumaAction=result.lumaAction
    if(!item.jobId) item.reply=chatReply(result,result.reply)
    const receipt=tmuxReceipt(session,result)
    if(receipt) tmuxReceipts.set(item,receipt)
    else tmuxReceipts.delete(item)
    item.offerId=result.offerId
    item.timing=result.timing
    if(result.engine?.type==='model') item.model=result.engine.name
  }
  return true
}
// Keep connections free for the user's actions during large recoveries.
const statusQueue=[]
let statusCount=0,saveTimer
function checkTurn(chat,item){
  if(statusRequests.has(item) || submitting.has(chat)) return
  const token={}
  statusRequests.set(item,token)
  statusQueue.push({chat,item,token})
  drainStatuses()
}
function drainStatuses(){
  while(statusCount<4 && statusQueue.length){
    const entry=statusQueue.shift()
    statusCount++
    readTurn(entry).finally(()=>{statusCount--;drainStatuses()})
  }
}
async function readTurn({chat,item,token}){
  const valid=()=>statusRequests.get(item)===token && historyList.includes(chat) && !submitting.has(chat)
  try{
    if(!valid()) return
    const {session,result}=await api('sessions',{op:'status',chatId:chat.id,turnId:item.turnId},AbortSignal.timeout(15000))
    if(!valid() || !session) return
    if(!result && !summaryChanged(item,session)) return
    if(!receiveTurn(chat,item,session,result)) return
  }catch(error){
    if(!valid() || ![400,403,404,410].includes(error.status)) return
    changedTurn(chat,item)
    item.phase='failed'
    item.received=true
    item.detail='This turn is unavailable. Check History before trying again.'
  }finally{if(statusRequests.get(item)===token) statusRequests.delete(item)}
  if(!saveTimer) saveTimer=setTimeout(flushStatuses,32)
}
function flushStatuses(){
  if(!saveTimer) return
  clearTimeout(saveTimer)
  saveTimer=null
  persist()
  render()
}
window.addEventListener('pagehide',flushStatuses)
function summaryChanged(item,session){
  return item.phase!==session.state || (item.detail||'')!==(session.detail||'') || item.assigned!==session.target ||
    item.agent && session.agent && (session.luma && !item.luma || session.parentChatId && !item.delegated ||
      session.agent.host && item.agent.host!==session.agent.host) ||
    session.jobId && item.jobId!==session.jobId || session.goalId && item.goalId!==session.goalId ||
    item.agent && typeof session.agent?.resume==='boolean' && item.agent.resume!==session.agent.resume ||
    item.agent && session.agent?.usage && JSON.stringify(item.agent.usage)!==JSON.stringify(session.agent.usage) ||
    item.agent && session.agent?.execution && JSON.stringify(item.agent.execution)!==JSON.stringify(session.agent.execution) ||
    (!item.received || ['queued','running','waiting'].includes(session.state)) && JSON.stringify(item.agent)!==JSON.stringify(transcriptAgent(session.agent))
}
function syncTurns(sessions){
  let changed=false
  const summaries=new Map(sessions.map(s=>[s.chatId,s]))
  const known=new Set(historyList.map(c=>c.id))
  for(const s of sessions){
    if(s.scheduleId || s.agentGoalId || s.parentChatId || !['running','queued','waiting'].includes(s.state) || known.has(s.chatId)) continue
    // The local transcript may have been erased while the coordinator was busy.
    known.add(s.chatId)
    historyList.push({id:s.chatId,title:'Background task',target:s.requestedTarget||s.target,items:[]})
    changed=true
  }
  for(const chat of historyList){
    if(submitting.has(chat)) continue
    const session=summaries.get(chat.id)
    let item=session && chat.items.findLast(msg=>msg.turnId===session.turnId)
    if(session && !session.scheduleId && !session.agentGoalId && !item && ['running','queued','waiting'].includes(session.state)){
      item={text:'',turnId:session.turnId,target:session.requestedTarget||session.target}
      chat.items.push(item)
      changedTurn(chat,item)
      changed=true
    }
    if(item && summaryChanged(item,session)){
      statusRequests.delete(item)
      if(receiveTurn(chat,item,session)) changed=true
    }
    for(const msg of watch(chat).pending){
      const unfinished=activePhase(msg.phase)
      if((msg!==item && unfinished) || (!msg.received && !['queued','running'].includes(msg.phase)))
        checkTurn(chat,msg)
    }
  }
  if(changed) persist()
  return changed
}
async function interruptTurn(id,op){
  const chat=current,item=visibleTurn(),owner=scopeOf(state)
  if(!item || item.turnId!==id || locked() || (op==='pause' && !canPause(item))) return
  // Even if the receipt races Stop, do not start another task.
  queuedMessages.review(chat.id)
  statusRequests.delete(item)
  submitting.add(chat)
  renderControls()
  handoff?.sync()
  try{
    if(item.linked){await stopLinked(chat.id,id);return}
    const {session,result}=await api('sessions',{op,chatId:chat.id,turnId:id},AbortSignal.timeout(15000))
    if(owner===scopeOf(state) && historyList.includes(chat) && activeTurn(chat)===item &&
      session && receiveTurn(chat,item,session,result)) persist()
  }catch(error){
    // A step may have started or finished between the poll and this click.
    // Refresh its receipt once. Never turn a failed Pause into a Stop.
    if(owner===scopeOf(state) && current===chat && visibleTurn()===item) toast(error.message)
  }finally{
    submitting.delete(chat)
    await refresh(true)
    render(view==='chat' && current===chat && chat.items.at(-1)===item)
  }
}
let validateResume
function resumeHistory(){
  try{
    if(reconcileHistory()) render()
    return true
  }catch{
    toast('Could not verify the saved chat. Reopen the chat before continuing.')
    return false
  }
}
function continueAgent(id,floating){
  if(!resumeHistory()) return
  const chat=floating || current,resume=checkpoint(chat),last=chat?.items.at(-1)
  if(!resume || resume.turnId!==id) return toast('Check the latest result before continuing.')
  const original=last.text,receipt=last.reply,owner=scopeOf(state)
  // Keep any unsent composer text, selection and destination independent.
  modal('Continue Agent task',`<p id="resume-scope">Continue in this chat on ${deviceName(resume.target)} with ${esc(state.agent.name)}${state.agent.external?' · External':''}. Send starts a new turn using verified results and current tool permissions.</p>
    <label for="resume-prompt">Follow-up instructions</label>
    <textarea id="resume-prompt" rows="4" aria-describedby="resume-scope" dir="auto">Continue the task from the verified results. Finish the remaining work.</textarea>
    <div class="row"><button class="btn primary" id="resume-send" type="button">Send</button>${button('close','Cancel')}</div>`)
  const prompt=$('#resume-prompt'),send=$('#resume-send')
  const followUp=mentionField(prompt,{references,checkLength:false})
  prompt.after(followUp.element)
  dialog.addEventListener('close',()=>followUp.dispose(),{once:true})
  let checking=false
  const valid=()=>{
    if(validateResume!==valid || !dialog.open || !send.isConnected) return false
    if(owner!==scopeOf(state) || !historyList.includes(chat)){
      close(false)
      $('#modal').replaceChildren()
      toast('This chat is no longer available here.')
      return false
    }
    const next=checkpoint(chat)
    if((floating?popup?.chat===chat:view==='chat' && chat===current) && last===chat.items.at(-1) && original===last.text && receipt===last.reply &&
      next?.turnId===id && next.target===resume.target && next.scope===resume.scope) return true
    validateResume=null
    send.disabled=true
    send.textContent='Send'
    prompt.readOnly=true
    $('#modal-error').textContent=online?'The chat, machine or Luma intelligence settings changed. Close and review the latest result.':
      'Disconnected. Reconnect and reopen the latest result to continue.'
    return false
  }
  validateResume=valid
  prompt.oninput=()=>{if(!checking && valid()) send.disabled=!prompt.value.trim()}
  prompt.focus()
  prompt.select()
  send.onclick=async()=>{
    if(checking || !valid()) return
    let message
    try{message=followUp.read().trim()}catch(e){$('#modal-error').textContent=e.message;return}
    if(!message) return
    checking=true
    prompt.readOnly=true
    followUp.refresh()
    send.disabled=true
    send.textContent='Checking…'
    // A restart, a new turn in another window or Cancel during this read
    // invalidates this review. Only this explicit click may start a new turn.
    await refresh(true)
    if(!valid() || !resumeHistory() || !valid()) return
    close()
    if(floating){
      const request={text:message,chatId:chat.id,turnId:crypto.randomUUID(),target:resume.target,agent:true,
        background:true,modelFirst:true,advise:true,luma:!!chat.luma,resumeTurnId:id,agentRevision:resume.revision,context:chatContext(chat)}
      try{checkChatSize(request);await deliver(chat,request,{resume,floating:true})}catch(e){toast(e.message)}
    }else ask(message,resume).catch(e=>toast(e.message))
  }
}
function chatContext(chat){
  return chat.items.slice(-3).filter(m=>m.text).map(m=>'Human: '+m.text+(m.reply?'\nLuma: '+m.reply:'')).join('\n').slice(-1300).replace(/^[\uDC00-\uDFFF]/,'')
}
// A queued instruction belongs to one conversation and its original machine
// and provider. Never look up a new destination in the foreground composer.
function queueProvider(chat,machine){
  const device=targetDevice(machine),a=chatAgent(state.agent,machine)
  return JSON.stringify([canUseAgent(),withAI(),a?.revision,a?.runRevision,a?.provider,a?.name,a?.external,
    device?.accountId,device?.shared,permissions.selection({scope:scopeOf(state),agent:a,chatId:chat.id,target:machine,eligible:true})])
}
function queueMessage(chat,prior,request,draft,floating=false){
  const {target}=request
  if(!online || !targetDevice(target)?.online) throw Error('Reconnect to this machine before queuing a follow-up.')
  if(!queuedMessages.add({chatId:chat.id,turnId:prior.turnId,linked:!!prior.linked,scope:workspaceIdentity(),target,
    provider:queueProvider(chat,target),text:draft.value.trim(),draft,request,floating}))
    throw Error('A follow-up is already queued. Cancel it first to replace it.')
}
function restoreFollowUp(entry){
  if(!entry || view!=='chat' || current?.id!==entry.chatId || input.value || uploads.pending) return false
  queuedMessages.remove(entry.chatId)
  input.value=entry.draft.value
  chatRefs.restore(entry.draft.refs)
  uploads.restore(entry.draft.files)
  input.dispatchEvent(new Event('lumaDraftChange'))
  adjust()
  return true
}
$('#edit-follow-up').onclick=()=>{
  if(!restoreFollowUp(queuedMessages.get(current?.id))) return toast('Finish or clear your current draft first.')
  renderControls()
  focusComposer()
}
$('#cancel-follow-up').onclick=()=>{
  queuedMessages.remove(current?.id)
  renderControls()
  focusComposer()
}
// Another client may have started a turn since the reply arrived. Read
// through any in-flight poll and revalidate before claiming the draft.
async function verifyFollowUp(entry){
  entry.checking=true
  try{
    await refresh(true)
    reconcileHistory()
    if(queuedMessages.get(entry.chatId)!==entry) return
    if(!online || (entry.linked || state.linkedChatRevision) && !linkedFeed.current(state)) queuedMessages.review(entry.chatId)
    checkFollowUps(entry)
  }catch{
    if(queuedMessages.get(entry.chatId)===entry) queuedMessages.review(entry.chatId)
  }finally{
    entry.checking=false
    render()
  }
}
// A manual pause can accept new instructions on its original machine. Never
// turn chat text into a handoff response, approval or claim of completion.
function manualReplyId(chat=current,item=visibleTurn(),row=shownSession(chat),machine=target){
  if(!online || !canUseAgent() || !ownerRow(chat) || !ownerRow(item) || !ownerRow(row) ||
    item!==chat.items.at(-1) || item.phase!=='running' || row.state!=='running' ||
    row.turnId!==item.turnId || item.target!==machine || manualDevice(state,row,item)?.id!==machine ||
    row.browserStart || row.browserOnly || row.agent?.browserControl) return
  if(chat===reviewChat()){
    const request=handoffRequest()
    if(request?.kind==='manual' && handoff?.key===request.key && handoff.canReply && !responding.has(request.key)) return request.handoffId
  }else if(row.agent?.handoff?.kind==='manual') return row.agent.handoff.id
}
function checkFollowUps(verified){
  for(const entry of queuedMessages.values()){
    if((verified || entry.checking) && entry!==verified) continue
    const {chatId,target:machine,request}=entry
    const chat=historyList.find(c=>c.id===chatId)
    if(!chat || entry.scope!==workspaceIdentity()){queuedMessages.remove(chatId);continue}
    if(submitting.has(chat)) continue
    const item=chat.items.at(-1)
    const row=shownSession(chat)
    const here=!entry.floating && chat===current && view==='chat'
    const provider=queueProvider(chat,machine)
    const manualHandoffId=manualReplyId(chat,item,row,machine)
    if(!targetDevice(machine)?.online || (here && (target!==machine || input.dataset.reviewTarget)) ||
      (entry.floating && popup?.chat===chat && popup.target!==machine) ||
      item?.turnId!==entry.turnId || !!item?.linked!==entry.linked || !row || row.turnId!==entry.turnId ||
      item.linked && (activePhase(item.phase)?!item.linkedControl:!item.reply) ||
      verified && entry.manualHandoffId!==manualHandoffId ||
      provider!==entry.provider || request.inventorySession && pool.inventoryAccess(machine)?.sessionId!==request.inventorySession)
      queuedMessages.review(chatId)
    if(entry.review || ['failed','stopped','review'].includes(item.phase)){
      queuedMessages.review(chatId)
      // If another draft is present, leave Edit in charge. A later poll
      // should never put the queued text back while the user is typing.
      if(here && !entry.offered){
        entry.offered=true
        if(restoreFollowUp(entry)) toast('Follow-up kept as a draft. Review before sending.')
      }
      continue
    }
    if(!online || row.browserOnly || row.agent?.pending || row.agent?.browserControl) continue
    if(!manualHandoffId && (item.phase!=='complete' || !item.received || row.state!=='complete' || row.agent?.handoff)) continue
    if(!verified){
      entry.manualHandoffId=manualHandoffId
      void verifyFollowUp(entry)
      continue
    }
    if(manualHandoffId) Object.assign(request,{steer:true,previousTurnId:item.turnId,previousHandoffId:manualHandoffId})
    if(manualHandoffId && item.linked) request.linked=true
    request.context=request.linked?'':chatContext(chat)
    try{checkChatSize(request)}catch{queuedMessages.review(chatId);continue}
    const ready=queuedMessages.check({chatId,turnId:item.turnId,scope:workspaceIdentity(),target:entry.floating?machine:chat.target||item.target,
      provider,phase:item.phase,received:item.received,manualHandoffId})
    if(ready){
      if(manualHandoffId) statusRequests.delete(item)
      void deliver(chat,request,{queued:ready,prior:manualHandoffId?item:null})
    }
  }
}
async function ask(message,resume=null){
  let text=message.trim()
  if(!text) return
  const share=state.assistance?.session
  if(!resume && screenCommandOrigin && (explicitButton(text) || /^(?:agent|control mac)\s*:/i.test(text)) &&
    (share?.id!==screenCommandOrigin.id ||
    share?.target!==screenCommandOrigin.target || share?.hosting!==false))
    return toast('The shared desktop changed. Clear this command and check the screen before trying again.')
  const button=!resume && (!visibleTurn() || share?.hosting===false) && explicitButton(text)
  if(!resume){
    try{
      const expanded=chatRefs.read().trim()
      if(expanded!==text){
        if(!canUseAgent()) return toast('Choose an available provider in Luma intelligence to send references.')
        if(button || state.assistance?.session?.hosting===false && /^(?:agent|control mac)\s*:/i.test(text))
          return toast('Send references separately from a screen command.')
        text=expanded
      }
    }catch(e){return toast(e.message)}
  }
  const destination=resume?.target||target
  if((!resume && input.dataset.reviewTarget) || !targetDevice(destination)) return toast('Choose a destination before sending this draft.')
  // Home at v1 (Contract 5.14, 9): a new chat with this draft, sent. A screen command keeps today's way.
  if(!resume && !button && view==='home' && chats?.on()) return void chats.send({text:message.trim(),
    machine:destination==='mac' || destination===state.self?null:destination,more:text!==message.trim() || !!uploads.pending},()=>startBlankChat(firstDraft()))
    .then(made=>{if(!made.sent) toast('Add the references and files in this chat, then send.')},e=>toast(e.message))
  if(button && !share && !locked() && destination===state.self && window.webkit?.messageHandlers?.lumaAppTask){
    if(uploads.pending) return toast('Remove attachments before sending a screen command.')
    if(!assistant.reviewLocalClick(text)) return toast('Finish the current task or draft in Work on screen first.')
    if(input.value.trim()===text){input.value='';adjust()}
    return
  }
  if(!resume && share?.hosting===false && (button || /^(?:agent|control mac)\s*:/i.test(text))){
    if(share.target!==target) return toast('Select the shared computer to review a screen action.')
    if(button && (locked() || visibleTurn() && !share.manual))
      return toast('Finish the current task before reviewing a screen action.')
    try{
      if(uploads.pending) return toast('Remove attachments before sending a screen command.')
      if(share.active && share.agent && !share.manual && share.id!==manualShare?.id) remotes.open('desktops')
      const message=await assist.chat(button?'Agent: Click “'+button+'”':text)
      if(message) toast(message)
      if(input.value.trim()===text && assist.reviewing){input.value='';adjust()}
    }catch(error){toast(error.message)}
    return
  }
  if(assist.taskActive && (!current || view!=='chat')) return toast('End the app task before starting a chat.')
  if(locked()) return
  const permission=permissionContext(),fresh=!current || view!=='chat'
  const phone=!!permission.agent?.phoneOnly && agentChat(permission) && !resume
  const prior=visibleTurn(),useAgent=canUseAgent() || phone
  if(prior?.linkedStopOnly && steering) return toast(browserHint)
  if(browserTask(prior) && steering) return toast(browserHint)
  if(!useAgent && (resume || /^agent:/i.test(text))) return toast('Agent is unavailable. Check Luma intelligence before sending.')
  const chat=fresh?{id:state.beamChats?.includes(screenChatID)?screenChatID:crypto.randomUUID(),title:text.split('\n')[0].slice(0,72),items:[]}:current
  const turnId=crypto.randomUUID()
  const luma=useAgent && (chat.luma || !resume && agentChat(permission))
  if(chat.luma && !canUseLuma() && !(online && phone)) return toast(online?
    'Choose an agent provider to continue this Luma chat, or start a new chat.':'Reconnect to the coordinator to continue this Luma chat.')
  const context=chatContext(chat)
  const inventorySession=destination!=='mac' && destination===target && !input.dataset.reviewTarget &&
    (!manualShare || state.assistance?.session?.id!==manualShare.id) && pool.inventoryAccess(target)?.sessionId
  let request
  try{
    const override=useAgent && !resume?permissions.fields(permission):{}
    const files=resume?{}:uploads.fields({allowed:luma,remote:permissions.selection(permission)?.remote})
    request={text,target:destination,context,chatId:chat.id,turnId,advise:true,background:true,modelFirst:true,
      ...files,...(inventorySession?{inventorySession}:{}),
      ...(useAgent?{agent:true,...override,...(luma?{luma:true}:{})}:{}),...(resume?{resumeTurnId:resume.turnId,agentRevision:resume.revision}:{}),
      ...(prior?.linked && steering===prior?{linked:true,context:''}:{}),
      steer:!!prior && steering===prior,...(prior && steering===prior?{previousTurnId:prior.turnId}:{})}
    checkChatSize(request)
    if(fresh && useAgent && !resume) permissions.fields(permission,chat.id)
  }catch(error){return toast(error.message)}
  if(prior && !request.steer){
    try{queueMessage(chat,prior,request,selection())}catch(error){return toast(error.message)}
    input.value=''
    uploads.restore()
    chatRefs.restore()
    drafts.delete(chat.id)
    input.dispatchEvent(new Event('lumaDraftChange'))
    adjust()
    if(manualReplyId()) checkFollowUps()
    renderControls()
    focusComposer()
    return
  }
  const callTurn=request.luma && assistant.trackCall(fresh?screenChatID:chat.id,{...request,chatId:chat.id})
  if(fresh){
    current=chat
    historyList.unshift(chat)
  }
  if(prior){
    queuedMessages.review(chat.id)
    statusRequests.delete(prior)
    steering=null
  }
  chat.target=target
  return deliver(chat,request,{prior,resume,callTurn})
}
async function deliver(chat,request,{prior,resume,queued,floating,callTurn}){
  if(queued && request.luma) callTurn=assistant.trackCall(chat.id,request)
  const scope=scopeOf(state)
  const item={text:request.text,target:request.target,turnId:request.turnId,phase:'sending'}
  chat.items.push(item)
  changedTurn(chat,item)
  submitting.add(chat)
  // Preserve the unsent bytes in memory until admission. Never persist
  // attachments in the local transcript or replay an uncertain delivery.
  const retryDraft=queued?.draft || (!resume && (request.linked || request.attachments || request.agentChoice)?selection():null)
  if(!queued && !floating){
    if(!resume){
      input.value=''
      uploads.restore()
      chatRefs.restore()
      drafts.delete(chat.id)
      input.dispatchEvent(new Event('lumaDraftChange'))
    }
    adjust()
    navigate('chat')
  }
  if(request.luma && current===chat && view==='chat') results.request(chat.id,item.turnId)
  persist()
  try {
    const result=await api('ask',request)
    if(!receiveTurn(chat,item,result.session,result.background?null:result)) throw Error('Session changed.')
    if(prior && !prior.linked){
      changedTurn(chat,prior)
      prior.phase='stopped'
      prior.detail=request.previousHandoffId?'Stopped to follow your updated instructions.':
        'Stopped for your new instructions. Actions already running can still finish.'
      // The new turn replaces the previous summary. Read its final steps by
      // turn ID so a withdrawn proposal never looks like it's still running.
      prior.received=!prior.agent
    }
  }catch(error){
    changedTurn(chat,item)
    if(error.status && error.status<500){
      assistant.rejectCall(callTurn,error.message)
      // A stale manual step rejected by the coordinator leaves its successor
      // actionable. A failed placeholder would hide the current review.
      if(queued && prior && historyList.includes(chat) && workspaceIdentity()===queued.scope && chat.items.at(-1)===item){
        chat.items.pop()
        rows.get(item)?.node.remove()
        if(queuedMessages.add({...queued,checking:false})) queuedMessages.review(chat.id)
        return
      }
      if(request.linked && chat.items.at(-1)===item){
        chat.items.pop()
        rows.get(item)?.node.remove()
        if(scope===scopeOf(state) && current===chat) toast(error.message)
      }else{
        item.phase='failed'
        item.received=true
        item.reply=error.message
      }
      if(retryDraft && historyList.includes(chat) && scopeOf(state)===scope){
        if(view==='chat' && current===chat){
          if(!input.value && !uploads.pending){
            input.value=retryDraft.value
            uploads.restore(retryDraft.files)
            chatRefs.restore(retryDraft.refs)
            input.dispatchEvent(new Event('lumaDraftChange'))
            adjust()
          }
        }else if(!drafts.has(chat.id)) drafts.set(chat.id,retryDraft)
      }
    }else{
      // The server may have accepted a turn despite a lost response. Never resend it.
      item.phase='checking'
      item.detail='Checking whether the coordinator received this request…'
    }
  }finally{
    submitting.delete(chat)
    persist()
    await refresh(true)
    render(view==='chat' && current===chat)
  }
}

let picker,returnToComposer
function clearPicker(){
  picker?.destroy()
  picker=null
}
window.addEventListener('pagehide',()=>{
  openingSchedule++
  clearHandoff()
  if(workspacePanel || invite || pairingSession || picker || validateResume || outboundReview || agent.hasFilesOpen() || $('#schedule-agent[data-chat]')) close(false)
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
  modal('Move Luma','<div id="host-move"></div>')
  const panel=hostMove($('#host-move'),{current:own.find(d=>d.id===state.self)?.name,machines,
    portalOrigin:new URL(workspaceURL).origin,local:true,agents:!!state.engine?.agents,close:()=>close(),
    call:async(entry,input)=>(await api('engine',{entry,input})).value,
    recordings:async()=>(await (await import('./page-entries.js')).deviceTakes({state:()=>state,scope:()=>scope})?.())||[]})
  // The focus goes back to the entry.
  dialog.addEventListener('close',()=>{panel.dispose();$('#pool-members [data-do=link-move]')?.focus({preventScroll:true})},{once:true})
  $('#host-move [aria-selected=true]').focus({preventScroll:true})
}
function modal(title,html){
  workspacePanel=null
  noteRemoval=notePlan=undefined
  pool.dismissInventory()
  agent.releaseFiles()
  outboundReview=null
  validateResume=null
  clearPicker()
  if(!dialog.open) returnToComposer=['home','chat'].includes(view)?{position:selection(),view,chat:current}:null
  dialog.scrollTop=0
  $('#modal').innerHTML=`<div class="modal-head"><h2 id="modal-title">${title}</h2>${small('close','X','Close')}</div><div class="modal-body">${html}<div role="status" class="error" id="modal-error"></div></div>`
  pairingSession=$('#pair-panel,#link-code,#pair-account')?pairingIdentity():null
  if(dialog.open) window.LumaModal.prepare(dialog)
  else dialog.showModal()
}
function close(sync=true){
  if($('#sync-ticket')) $('#sync-ticket').value=''
  workspacePanel=null
  if(pairingSession || $('#workspace-signin,#sync-panel,#invitation')) $('#modal').replaceChildren()
  pairingSession=null
  noteRemoval=undefined
  const review=outboundReview,fromSchedule=dialog.open && !!$('#schedule-agent[data-chat]')
  outboundReview=null
  validateResume=null
  clearPicker()
  agent.releaseFiles()
  if(sync && overlays.includes(parsePage(location.pathname)?.screen))
    writeRoute(screenPath(view==='chat'?'home':view),true,view==='chat'?chats?.route()??{chat:current?.id}:null)
  if(invite){
    invite=null
    api('invite/cancel',{}).catch(()=>{})
  }
  const restore=returnToComposer
  returnToComposer=null
  dialog.close()
  if(notePlan){
    $('#modal').replaceChildren()
    focusNote(notePlan,true)
    notePlan=undefined
  }
  if(review){
    $('#modal').replaceChildren()
    const card=jobElement(review.id)
    const next=card?.querySelector('[data-do=review-outbound],#decision-review') || card
    if(next) return next.focus({preventScroll:true})
  }
  // Return synchronously. A queued close event must never move focus
  // after the user has already started typing in another control.
  if(fromSchedule && restore?.chat===current && view==='chat'){
    const trigger=$('#content [data-do=review-schedule]')
    if(trigger) return trigger.focus({preventScroll:true})
  }
  if(restore && restore.view===view && restore.chat===current && restore.position.value===input.value) focusComposer(restore.position)
}
function confirmModal(title,description,action,label,id){
  modal(title,`<p>${description}</p><div class="row">${button(action,label,'danger',id)}${button('close','Cancel')}</div>`)
}
function preferences(){
  modal('Chat settings',`            <label class="toggle"><input type="checkbox" id="character" ${localStorage.getItem('plain')==='true'?'':'checked'}>Animated character</label>
    <div class="row save-preferences">${button('save-settings','Save settings','primary')}</div>
    <details class="local-history"><summary>Local history</summary>
      <p class="meta">Clearing history removes this browser’s chats and the coordinator’s finished requests. Goals, notes, timers, shared clips and separate web workspace chats stay.</p>
      ${button('clear-history','Clear history','danger')}</details>`)
  $('#modal .modal-body').append($('#settings-help').content.cloneNode(true))
}
async function saveSettings(){
  localStorage.setItem('plain',String(!$('#character').checked))
  await refresh(true)
  if(dialog.open) close()
}
// The name is edited in Account, by the button and by Enter.
async function saveName(event){
  event.preventDefault()
  const name=$('#profile-name').value.trim()
  if(/[\p{C}]/u.test(name)) return toast('Use a name without control characters.')
  try{
    await api('edit',{kind:'profile',name})
    await refresh(true)
    toast('Saved.')
  }catch(error){toast(error.message)}
}
$('#account-name').onsubmit=saveName
// The one form that takes a key: under today's dialog of Luma intelligence, or alone where that one is refused.
function connectionsForm(alone){
  if(alone) modal('Luma intelligence','')
  $('#modal .modal-body').insertAdjacentHTML('beforeend','<section class="connections" aria-label="Connections"><h3>Connections</h3><div class="model-settings"></div>'+button('save-keys','Save connection','primary')+'</section>')
  picker=modelPicker({root:$('#modal .model-settings'),api,dialog,icon,state:()=>state,refresh})
}
function showConnections(){
  const form=$('#modal .connections')
  form?.scrollIntoView({block:'start'})
  form?.querySelector('select,input,button')?.focus()
}
function openSetupEntry(){
  const configurable=agent.settingsEntry()!==''
  if(configurable && products?.openSetup(engineShell,pages['agent-setup'],{host:setupHost})) return
  const drawn=configurable?agent.command('agent-setup'):undefined
  connectionsForm(!configurable)
  return drawn
}
async function saveKeys(){
  const active=picker,changes=await active?.save()
  if(!changes) return
  if(changes.intelligence!==undefined) await api('edit',{kind:'profile',intelligence:changes.intelligence})
  await refresh(true)
  if(active===picker && dialog.open) close()
}
function clipSettings(){
  modal('Clipboard sync',`<p>Share text, images and files across linked devices and web workspaces on your account.</p>
    <p class="meta">Desktop apps need a direct connection with sync turned on. Your linked web workspaces can view, copy and download shared clips, including automatic captures.</p>
    <label class="toggle"><input type="checkbox" id="enabled" ${state.clipSync?'checked':''}>Enable shared clipboard</label>
    <div id="clip-policy"></div>
    ${handlers?.lumaClipboard?`<label class="toggle"><input type="checkbox" id="automatic" ${state.profile.autoClip?'checked':''} ${state.clipSync?'':'disabled'}>Automatically share new text copies</label>
    <p class="meta">Includes new text delivered by Apple Universal Clipboard while Luma is running. Filters can miss sensitive text.</p>
    <label class="toggle"><input type="checkbox" id="automatic-media" ${state.profile.autoMedia?'checked':''} ${state.clipSync?'':'disabled'}>Automatically share copied images and files</label>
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
const canPairWorkspace=()=>online && ownerRow({}) && state.cloud?.signedIn===true && state.cloud.enabled && !state.cloud.paired
function signInFailure(message){
  const root=$('#sync-signin')
  if(!root || !workspacePanel) return
  delete workspacePanel.deadline
  root.innerHTML='<p role="status"></p>'+button(workspacePanel.refresh?'refresh-methods':'cloud-sign-in','Try again','primary')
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
    (invite && (!ownerRow({}) || invite.scope!==pairScope(pairAccount(invite.accountId)) ||
      invite.cloud && (!live?.enabled || invite.cloud!==workspaceIdentity())))){
    close()
    return toast('Account or connection changed. Open Constellation and try again.')
  }
  if(invite?.workspace && (!canPairWorkspace() || workspaceIdentity()!==invite.workspace)){
    if(live?.paired===true && invite.workspace===workspaceIdentity()){
      invite=null
      syncPanel()
      toast('Workspace paired')
      celebrate()
    }else close(false)
    return
  }
  if(!panel || !dialog.open) return
  if(!live || panel.scope!==scopeOf(state) || !ownerRow({})) return close(false)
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
    $('#sync-panel :is([data-do=cloud-pair-workspace],#workspace-signin,[data-do=cloud-sign-in])')?.focus()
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
  const signIn=`<p>${live.paired?'Sign in with your linked account to manage this computer.':'Use Google, email or a passkey in your browser. You choose when to pair this workspace.'}</p>
    <div id="sync-signin">${start?'<p role="status">Getting a matching code…</p>':
      button('cloud-sign-in','Sign in','primary')}</div>${fallback}`
  const pairedView=`<p><strong id="sync-connection" role="status">${workspaceConnection(live)}</strong></p>
    ${state.beamSetup && !state.beams?.length?'<p><a href="/remotes/beams">Set up Beam in your browser</a></p>':''}
    <p>New work syncs automatically. Keep Luma running to continue in your browser.</p>
    <div class="row">${workspaceLink('Open workspace')}${button('pair','Add a computer')}</div>
    ${handlers?.lumaPermissions && Number.isInteger(state.assistance?.trustedCount)?
      '<p>Choose which pairings can control this Mac without asking each time.</p>'+button('mac-full-control','Set up full control…'):''}`
  const pair=`<h3>Connect your chats</h3>
    <p>Your workspace gets owner access to recent chats, notes, workflows and shared clipboard history. Confirm in your browser.</p>
    <div class="row">${button('cloud-pair-workspace','Pair this workspace','primary')}${button('pair','Add a computer')}</div>`
  const unavailable='<p>This registration expired or belongs to another portal. Disconnect it to set up Luma sync again.</p>'
  modal(signedIn?'Luma sync':'Sign in to Luma',`<div id="sync-panel" class="sync-setup">
    ${identity}${review}${!signedIn?signIn:!live.enabled?unavailable:live.paired?pairedView:pair}
    ${!signedIn && live.enabled?`<div class="row">${button('pair','Add a computer')}</div>`:''}
    <details><summary>How Luma sync works</summary>
      <p>Keep codes and links private. The portal relays encrypted tasks and sees connection times, IP addresses and message sizes. Keep this computer online. Your coordinator stays linked until you disconnect.</p>
      <p>On a new Mac, shared clipboard history can start with future text, image and file copies. Review Clipboard settings first if needed.</p></details>
    ${join}
    ${connected || signedIn?'<div class="row">'+button('cloud-off','Disconnect sync','danger')+'</div>':''}</div>`)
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
    modal('Refresh sign-in methods','<p>Confirm your linked account in your browser to update the status on this computer.</p><div id="sync-signin"><p role="status">Getting a matching code…</p></div>')
    const {signedIn,paired,enabled,machineId,email,localWork,profileUpdated}=state.cloud
    workspacePanel={scope:scopeOf(state),signedIn,paired,enabled,machineId,email,localRevision:localWork?.revision,
      refresh:true,updated:profileUpdated}
  }else if(state.cloud.signedIn) return syncPanel()
  else syncPanel(true)
  const panel=workspacePanel,root=$('#sync-signin')
  const valid=()=>panel===workspacePanel && dialog.open && root.isConnected && panel.scope===scopeOf(state) && ownerRow({})
  try{
    const {challenge,expires}=await api('cloud',{op:'signIn'},AbortSignal.timeout(18000))
    if(!valid()) return
    if(typeof challenge!=='string' || !/^[a-f0-9]{64}$/.test(challenge) || !Number.isSafeInteger(expires) || expires<=Date.now())
      return signInFailure('Couldn’t verify this code. Start a new sign-in.')
    panel.deadline=expires
    root.innerHTML=`<div class="sync-match"><span>Matching code</span><strong>${challenge.slice(0,8).toUpperCase()}</strong>
      <span>Expires in <time data-deadline="${expires}"></time></span></div>
      <p role="status">Match this code in your browser before choosing <b>Sign in on computer</b>.</p>
      <div class="row">${workspaceLink('Open sign-in','#device='+challenge)}</div>`
    updateTimers()
    if(document.activeElement===document.body || document.activeElement===$('#modal [data-do=close]'))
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
      ${advanced}</div>`)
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
      <div class="row">${enabled?button('cloud-app','Create member code','primary'):state.cloud?button('cloud-info','Set up Luma sync','primary'):''}</div>
      ${advanced}
    </div><div class="row">${button('pair','Back')}</div></div>`)
  const choice=$('#pair-account')
  const describe=()=>{
    const account=accounts.find(a=>a.id===choice?.value)
    $('#pair-access').textContent=account?
      account.name+' joins as a member with their own sign-in and clipboard. They can only use their computers and what you share.':
      'Members have their own clipboard and start without access to your computers.'
    $('#member-options').hidden=!account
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
  const shortCode=cloud && !browser && validPairingCode(info.shortCode) &&
    /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){5}$/.test(info.shortCode)?info.shortCode:''
  invite={link:info.link,expires:info.expires,shortCode,ids,accountId,workspace,scope,cloud:identity}
  if(owner){
    modal('Pair this workspace',`<div class="sync-setup" id="invitation">
      <h3>Finish in your browser</h3><p>Check the signed-in account and confirm <b>Pair this workspace</b>. Your workspace will have owner access to your devices.</p>
      <p>Private link · Expires in <time data-deadline="${info.expires}"></time></p>
      <div class="row">${workspaceLink('Open workspace','#pair='+encodeURIComponent(info.link))}</div>
      <details><summary>Pair manually</summary>
        <p>Paste this private link under <b>Pair your workspace</b> in your signed-in workspace.</p>
        <div class="row">${button('copy-invite',icon('Copy')+'Copy pairing link')}</div></details></div>`)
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
      <div class="row">${shortCode?button('copy-code',icon('Copy')+'Copy code','primary'):''}${linkButton}</div>
      <p>In Luma on the new computer, select <b>+</b> beside <b>Machines</b>, then <b>I have a code</b>. ${shortCode?'Enter the pairing code or paste the private link.':'Paste the private link there.'}</p>
      <p class="sync-hint">Expires in <time data-deadline="${info.expires}"></time> · Keep this window open until connected.</p>
      <details><summary>Show QR code</summary><img class="qr" alt="One-time pairing QR code" src="${esc(info.qr)}"></details>
      <div class="row">${button('close','Cancel pairing')}</div></div>`)
    updateTimers()
    $('#invitation .primary')?.focus({preventScroll:true})
    return
  }
  const instructions=member?
    `${name} signs in with their own web account, pastes the link under <b>Pair your workspace</b> and chooses <b>Pair workspace</b>.`:
    'In your browser, paste the link under <b>Pair your workspace</b>, then choose <b>Pair workspace</b>.'
  modal(cloud&&browser?'Link web workspace':browser?'Sign in to this browser':'Scan with your device',`<div class="center" id="invitation"><p>${access}</p>
    <img class="qr" alt="One-time pairing QR code" src="${esc(info.qr)}">
    <p>Expires in <time data-deadline="${info.expires}"></time></p><br>
    ${button('copy-invite',icon('Copy')+'Copy pairing link','primary')}
    ${!browser?'<p>In Luma on the new computer, select <b>+</b> beside <b>Machines</b>, then <b>I have a code</b>. Paste the private link and keep this window open until connected.</p>':''}
    ${cloud&&browser?`<div class="sync-setup"><p>${instructions} All browsers signed in to that profile can use this membership.</p>${workspaceLink(member?'Workspace website':'Open workspace')}</div>`:''}</div>`)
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
async function command(action,id='',checkpointId,pointer=false){
  if(action==='review-outbound') return reviewOutbound(id)
  if(action==='continue-agent') return continueAgent(id)
  if(action==='agent-setup') return openSetupEntry()
  if(action.startsWith('agent-')) return agent.command(action,id)
  for(const [screen,key] of sheets) if(key===action || (screen==='pair' && action==='people-pair')) writeRoute(screenPath(screen))
  if(action==='assist-view' && ['chat','home'].includes(view)) return remotes.open('desktops')
  if(action==='assist-request'){
    const request=handoffRequest()
    if(request?.kind==='manual') return toast('Finish the current step on your device before requesting access.')
    if(request?.device) return toast('Review this step in chat to request a screen.')
  }
  if(action.startsWith('assist-')) return assist.command(action,id)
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
  if(action.startsWith('g-')) {
    const op=action.slice(2)
    if(op==='remove') return confirmModal('Remove this goal?','Your chat and saved files will stay.','remove-confirm','Remove',id)
    if(op==='cancel') await post('goals',{op,id})
    return
  }
  switch(action){
    case 'pause-turn':await interruptTurn(id,'pause');break
    case 'stop-turn':await interruptTurn(id,'stop');break
    case 'advanced-screen':return openScreenControls(id)
    case 'share-screen':return shareScreen()
    case 'workflows': case 'overview': case 'chats': case 'browsers': case 'desktops': case 'beams': case 'universes': case 'advanced': case 'pool': case 'usage': case 'schedules': case 'new': case 'activity': case 'goals': case 'notes': case 'clipboard': case 'storage': case 'chat':
      if(action==='chat' && view==='activity' && !historyList.some(c=>c.id===id)){
        const row=state.chatSessions?.find(s=>s.chatId===id)
        if(scheduledRow(row)) return openScheduled(row.chatId,row.turnId,row.scheduleId)
      }
      if(action==='chat' && checkpointId){
        if(view!=='activity' || !resumeHistory()) return
        const chats=historyList.filter(c=>c.id===id)
        const session=state.chatSessions?.find(s=>s.chatId===id)
        if(chats.length!==1 || session?.turnId!==checkpointId || chatBusy(chats[0]) ||
          !resumableSession({state,chat:chats[0],session,online})) return toast('This checkpoint is no longer available.')
      }
      navigate(action,id)
      if(action==='clipboard' && handlers?.lumaMedia) $('#search')?.focus()
      break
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
      // A running task keeps its own machine and steering input.
      if(!['chat','home'].includes(view) || (visibleTurn() && target!==id)){
        navigate('home')
        if(view!=='home') return
      }
      delete input.dataset.reviewTarget
      target=id
      if(view==='chat' && current){current.target=id;persist()}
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
      if(dialog.open && $('#agent-config')) return showConnections()
      preferences();break
    case 'save-keys':await saveKeys();break
    case 'settings':navigate('settings');break
    case 'account-page':navigate('account');break
    case 'save-settings':await saveSettings();break
    case 'clear-history':confirmModal('Clear local history?','This removes local messages, their Agent files and finished receipts. Portal messages stay in the portal. Active tasks keep running and remain available to stop.','erase','Clear history');break
    case 'erase':
      await post('edit',{kind:'history'})
      historyList=[];current=null;drafts.clear();queuedMessages.clear();permissions.clear();persist(true);projectHistory();syncTurns(state.chatSessions||[]);close();navigate('new');break
    case 'run': case 'decline': case 'cancel': {
      const status={run:'running',decline:'declined',cancel:'cancelled'}[action]
      const {job}=await post('jobs/'+id+'/resolve',{status})
      if(job.status==='done') celebrate()
      break
    }
    case 'stop-timer':await post('edit',{kind:'timers',id});break
    case 'copy-answer':await copy(current.items[+id]?.reply);break
    case 'save-answer': {
      const answer=current.items[+id].reply
      if(visibleTurn()) navigate('new')
      target='mac'
      delete input.dataset.reviewTarget
      if(current){current.target=target;persist()}
      input.value='Note '+answer.slice(0,1800)
      renderControls();input.focus();adjust()
      if(answer.length>1800) toast('Review the excerpt. Notes accept 1,800 characters.')
      break
    }
    case 'edit-note':await editNote(id,pointer);break
    case 'erase-note':await removeNote(id);break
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
    case 'copy-clip':await copy(media.find(id)?.text);break
    case 'delete-clip':confirmModal('Delete this clip?','The clip will disappear from shared history on all devices.','erase-clip','Delete for everyone',id);break
    case 'erase-clip':await post('clipboard',{delete:id});close();break
    case 'share-clip':
      modal('Share text','<p>Synced devices on your account can read this clip.</p><label for="clip">Text to share</label><textarea id="clip" rows="5" maxlength="1800" placeholder="Paste or type text…"></textarea><div class="row">'+button('share','Share clip','primary')+'</div>')
      $('#clip').focus();break
    case 'share':await post('clipboard',{text:$('#clip').value});close();break
    case 'ai-clip':{
      const value=media.find(id)?.text
      if(!value) throw new Error('This text is no longer available.')
      schedules.agentGoal('Summarize the following text and list any next steps.\n\n'+value.slice(0,1940))
      if(value.length>1940) toast('Only the beginning fits in the brief. Review it before continuing.')
      break
    }
    case 'repeat':case 'goal-chat':case 'goal-schedule':{
      const goal=state.goals.find(g=>g.id===id && g.owner===state.self && g.mode==='agent')
      if(!goal) return toast('This goal has changed. Refresh Goals.')
      if(action==='goal-chat') return openScheduled(goal.chatId,goal.turnId,undefined,goal.id)
      if(action==='goal-schedule') return schedules.planAgent(goal.brief,undefined,{target:goal.currentTarget||goal.target,originalTarget:goal.target})
      return schedules.agentGoal(goal.brief,goal.target,goal.provider)
    }
    case 'review-schedule':return reviewSchedule(id)
    case 'plan-time':return planTime(current.items[+id])
    case 'goal':return schedules.agentGoal()
    case 'remove-confirm':
      await post('goals',{op:action.split('-')[0],id});close();break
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
    await command(action,button.dataset.id,button.dataset.checkpoint,event.detail>0)
  }
  catch(e) {toast(e.message);await refresh()}
  finally {if(disable) button.disabled=false}
})
document.addEventListener('input',e=>{
  if(e.target.id==='input'){bindScreenCommand();adjust()}
  if(e.target.id==='search' && enginePage!=='clipboard') media.search()
  if(e.target.id==='enabled') for(const field of $$('#automatic, #automatic-media')) field.disabled=!e.target.checked
})
document.addEventListener('change',e=>{
  if(view==='advanced' && e.target.id==='advanced-machine'){
    advancedMachine=e.target.value
    render()
    $('#advanced-machine')?.focus({preventScroll:true})
  }
})
dialog.addEventListener('cancel',event=>{event.preventDefault();close()})
$('#composer').onsubmit=e=>{e.preventDefault();ask(input.value)}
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
    else if(view==='chat') stopChatOnEscape(e)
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
window.addEventListener('lumaFocus',()=>{if(!handoff?.node.contains(document.activeElement)) focusComposer()})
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
  ['lumaHistory',()=>assistant.openClipboard()],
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
  inventoryScope:()=>online && (view==='chat' && current?scopeOf(state)+':'+current.id:
    view==='advanced' && location.pathname===screenPath('advanced') && (advancedMachine==='mac' ||
      (advancedMachine===target && !input.dataset.reviewTarget && (!manualShare || state.assistance?.session?.id!==manualShare.id))) && scopeOf(state)),
  resolved(id,result){
  const chat=historyList.find(c=>c.items.some(m=>m.offerId===id))
  const msg=chat?.items.find(m=>m.offerId===id)
  if(msg){
    changedTurn(chat,msg)
    delete msg.offerId
    msg.jobId=result.job?.id
    msg.reply=result.reply||'Request discarded.'
    persist()
  }
}})
let screenChatID=crypto.randomUUID(),savedScreenTask
const assist=assistancePanel({...ui,api,explicitButton,owner:true,before:$('#controls'),destination:reviewTarget,
  taskChat(){
    if(!remotes.showing('desktops')) return
    const current=reviewChat()
    if(!current) return {chatId:screenChatID}
    const last=current.items.at(-1)
    if(!ownerRow(current) || !last?.turnId || !ownerRow(last) || !last.received || last.linked || chatBusy(current)) return null
    return {chatId:current.id,previousTurnId:last.turnId}
  },
  screenChat(data){
    const session=state.assistance?.session
    if(!session?.active || session.hosting || session.manual || session.target!==data.target ||
      !resumeHistory()) return false
    const turn=screenTaskTurn(data)
    const {chat,item}=recordScreenTask(historyList,turn,savedScreenTask===turn.turnId)
    changedTurn(chat,item)
    persist()
    const saved=readChats(historyBase).find(c=>c.id===chat.id)?.items.find(m=>m.turnId===item.turnId)
    if(!saved?.screenTask || saved.reply!==item.reply) return false
    savedScreenTask=turn.turnId
    if(view==='home' && chat.id===screenChatID && !input.value && !uploads.pending) navigate('chat',chat.id)
    else render(view==='chat' && current===chat)
  },
  openScreenChat(id){
    if(!resumeHistory() || !historyList.some(c=>c.id===id && c.items.some(m=>m.screenTask)))
      return toast('This chat is no longer available.')
    remotes.close()
    navigate('chat',id)
  },
  terminal:{
    open(s){
      if(s.id!==state.assistance?.session?.id || s.target!==target || s.id===manualShare?.id) return
      remotes.close()
      if(view!=='advanced' || advancedMachine!==s.target) navigate('advanced',s.target)
      if(view==='advanced' && advancedMachine===s.target){
        const panel=$('#advanced-tmux')
        panel.open=true
        panel.scrollIntoView({block:'nearest'})
      }
    },
    async detach(s){
      if(s.id!==state.assistance?.session?.id || s.target!==target || s.id===manualShare?.id) return
      if(view!=='advanced' || advancedMachine!==s.target) navigate('advanced')
      if(view==='advanced' && advancedMachine===s.target) await pool.detach(s.terminalRef)
    }
  },
  state:()=>{
    const s=state.assistance?.session
    // A request opened from a manual handoff always stays manual, even
    // if the host also permitted app tasks. Never feed inputs into Agent.
    if(s && !s.hosting && s.id===manualShare?.id) return {...state,assistance:{...state.assistance,
      session:{...s,agent:false,automation:false,work:undefined,terminalV1:false,terminalRef:undefined}}}
    return state
  },
  canReconnect:()=>!handoffRequest()?.device,
  selected:()=>online && !reviewChoosing() && reviewTarget()!=='mac' && reviewTarget()!==state.self && !!targetDevice(reviewTarget())?.online,
  machineName:()=>targetDevice(reviewTarget())?.name||'Selected computer',chatId:()=>reviewChat()?.id||screenChatID})
// Preserve the one live viewer, its toolbar and stop button when switching
// between the desktop page and the compact chat view.
const liveScreen=$('#live-assist'),screenAnchor=document.createComment('Shared desktop')
$('#chat-remotes').append(screenAnchor,liveScreen)
function placeScreen(){
  if(!popup && view==='desktops'){
    const list=$('#desktops .remote-desktops')
    if(list && liveScreen.nextSibling!==list) list.before(liveScreen)
  }else remotes.place(liveScreen,screenAnchor)
}
const beamSend=data=>api('beam',data)
const beamChat=chatBeams({send:beamSend,go:navigate,context:()=>{
  const chat=reviewChat()?.id||screenChatID
  return {chat,scope:scopeOf(state),target:popup?.target||target||'mac',enabled:!!(online && state.account?.id==='owner' && (popup || view==='chat' || view==='home')),active:state.beamChats?.includes(chat)}
}})
const remotes=chatRemotes({
  context:()=>(popup || ['chat','home'].includes(view)) && state?.self && JSON.stringify([scopeOf(state),reviewChat()?.id||screenChatID,popup?.target]),
  screen:()=>assist,go:navigate,desktopCards,desktopTarget:reviewTarget,browserActions,
  openPage:address=>pageDoors.openPage(address),openPages:async()=>pageDoors?pageDoors.openPages():[],closePage:tab=>pageDoors.closePage(tab),
  browserData:()=>({...browserData(),chatId:reviewChat()?.id})
})
// The field and the list of open pages stand in the dialog only where the class browser is at v1.
const openPageForm=$('#chat-browsers .cr-open-page')
openPageForm.remove()
$('#chat-remote-dialog').addEventListener('close',()=>{thisMac=null})
function fileDraft(thread,name){
  if(view!=='chat' || current!==thread || !online || !state.agent?.enabled || chatBusy(thread))
    return 'Wait until this chat is ready and try again.'
  if(scheduleDraft() || checkpoint()) return 'Finish reviewing the latest task before asking about this file.'
  if(!targetDevice(target)?.online) return 'Choose an online machine in chat and try again.'
  if(input.value || input.dataset.reviewTarget)
    return 'Finish your current draft and check its destination before asking about this file.'
  if(!name) return
  const lead='Read the chat file "' + name + '" as data. '
  close(false)
  input.value=lead+'Summarize its main points in this chat.'
  renderControls()
  adjust()
  focusComposer({...selection(),start:lead.length,end:input.value.length,direction:'forward'})
}
const agent=agentPanel({...ui,api,copy,fileDraft,chat:()=>view==='chat'?current:null,scope:()=>scopeOf(state),online:()=>online})
const destinationCommand=destinations({...ui,api})
const connections=connectionControls({...ui,api,copy,createInvite,canMove:movable,move:openHostMove,
  canJoin:()=>online && ownerRow({}) && pairingSession===pairingIdentity()})
const people=accountsPanel({...ui,connections}),schedules=schedulesPanel({...ui,api,references,openScheduled,ownerRow,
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
