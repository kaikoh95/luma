import {explicitButton,nativeDesktopStep,macConnection,connectionMessage} from '/desktop-button.js'
import {chatAgent,chatProviderPicker,phoneTurn} from '/agent-routing.js'
import {chatBeams,chatRemotes} from '/chat-remotes.js'
import {phonePreview} from '/phone-preview.js'
import {composerFiles,checkChatSize} from '/agent-files.js'
import {browserFields,browserReview,describeTakeover,tabHost,browserIndex,mountBrowsers,returnedBrowsers,browserMonitor} from '/browser-review.js'
import {workflowLibrary,bindReferenceNavigation,referenceSource,mentionField,promptLimit,universeReferences} from '/workflows.js'
import {mountConductor,wakeLuma} from '/conductor.js'
import {workspaceAccounts} from '/workspace-accounts.js'
import {sidebarStorage} from '/sidebar.js'
import {workspaceAgent,actionDetails,actionNames} from '/workspace-agent.js'
import {agentSettings} from '/workspace-agent-settings.js'
import {automations} from '/workspace-automations.js'
import {clipboardPanel,attachment} from '/workspace-clips.js'
import {organizer} from '/workspace-organizer.js'
import {workPanel,pausedByUser,resumable,readyRows} from '/workspace-progress.js'
import {view} from '/workspace-view.js'
import {phoneSummary,remoteHeader,remoteDesktops,desktopControl,inputQueue,bannerStack,manualStep,connectionStep,nativeHints,validNativeStep,pendingReview,libraryHeader,libraryBlank,profileName} from '/sidebar.js'
import {tmuxReceipt,tmuxCard,chatReply,loadSessionView} from '/tmux-card.js'
import {renderOutputs,chatResults,chatApprovalScope,chatAvatar} from '/chat-rich.js'
import {createChats} from '/workspace-chat.js'
import {followUps,linkedSession,linkedChildTurn,linkedProgress,linkedChatFeed,mergeLinkedTurns,screenTaskTurn} from '/chat-history.js'
import {workspacePath,currentWorkspace} from '/workspace-routes.js'
import * as poolAPI from '/workspace-pools.js'
import {paced,pageDoors,sessionBlocks,showOpenPage,terminalAccess,waitsOn} from '/workspace-machines.js'
import {CANNOT_OPEN,boxHandover,chatPages,clearDevice,portalChats,unsentNote} from '/workspace-chats.js'

const {accountKey,openPools,exchange,linkPool,invitation,legacyAccess,removeLegacy}=poolAPI
let startupRequest=poolAPI.takeComputerRequest?.(true)
const $=id=>document.getElementById(id)
const agentLog=$('agent-log')
$('chat-live').insertAdjacentHTML('afterbegin',chatAvatar)
const dialog=$('screen-dialog')
const previewText='Ask Luma…'
const signInError='Sign in to open your web workspace.'
const screenError='Screen session ended. Check access on the selected computer before reconnecting.'
let lastRequests='',outbound
let peer,account,binding,key,pools=[],chats,chatId,latest,working=false,timer,available=false
let generation=0, refreshID=0, screen, assistance, dismissed='', expiry, freshness
let online=navigator.onLine!==false, refreshRead, recheck=false, grantTimer, healthTimer
let lastSync=0, failures=0, wakeQueued=false, paused=false, pendingPool
let fastThrough=0,stateAfter=0,lastHistory=0,historyAfter=0,historyFailures=0,historyWrites=0
const revoked='Your access to this Constellation expired or was removed.'
const poolDrafts=new Map()
let initiatedScreen,initiatedTarget,manualScreen,loadingChats=false,staleHistory=false,selectedMachine=''
const turns=new Map(),destinations=new Map(),recovering=new Set()
const linkedFeed=linkedChatFeed()
const head=id=>linkedSession(latest,chats?.linkedTurn(id))||turns.get(id)
let popup
// Where a product of v1 takes the place of a page of today (Contract 5.2): <page>:{class,load}.
const pages={}
let engineShell,engineLoading,enginePage,seeds,products,entries,universeAsk=null,newChats
// The sentence of unsent edits stands beside the button of the sign-out (Contract 5.11, 6).
const unsent=unsentNote($('signout'),{scope:$('logout-scope')})
// The shell draws Luma intelligence in a dialog, so its host is no part of the page.
const setupHost=document.createElement('div')
const productHost=document.createElement('div')
productHost.className='page'
// The names by which a product asks for a page that the portal knows by another.
const portalPages={home:'overview',notes:'organizer',clipboard:'clips',pool:'machines'}
const portalNames={clips:'clipboard'}
const sections=page=>document.querySelectorAll('.workspace [data-page="'+page+'"]')
// Draws the product of this page in place of today's, or leaves the product that was there. True where one is drawn.
function syncProduct(page=view.route()){
  // Storage stands in the menu only where its class is at v1.
  const storage=sidebarStorage(!!(latest?.engine && engineShell?.on('storage')))
  if(storage) storage.onclick=()=>view.go('storage')
  if(page!=='universes') universeAsk=null
  const product=latest?.engine && engineShell && {...pages,...window.lumaPages}[page]
  const panels=sections(page)
  // The page chat is a product only with a chat of v1 (Contract 5.14, 9).
  const mounts=!!product && panels.length>0 && engineShell.on(product.class) && (page!=='chat' || !!newChats?.open())
  if(enginePage && (!mounts || enginePage!==page)){
    // A product reads its place while its nodes still stand in the page, so it is parked before they leave.
    engineShell.park(enginePage)
    productHost.remove()
    if(enginePage===page) for(const panel of panels) panel.hidden=false
    enginePage=undefined
  }
  if(!mounts) return false
  for(const panel of panels) panel.hidden=true
  if(!productHost.isConnected) panels[0].before(productHost)
  const seed=seeds.seed(page,enginePage!==page)
  enginePage=page
  // Universes get what a link or an opener asked for and the graphs, Storage the takes of this device.
  const own=entries.entrySeed(portalNames[page]||page,{go:universeAsk??currentWorkspace().id,graphs,
    takes:entries.deviceTakes({state:()=>latest,scope:()=>engineShell.shell.scope()})})
  void engineShell.mount(page,productHost,product.load,page==='notes'?{references,recordingKey,id:seed?.id??null}:own!==undefined?own:newChats?.seed(page)??seed)
  return true
}
async function loadEngine(){
  const version=generation
  try{
    const [{createShell,pageSeeds},loaded,{pageClock},listed]=await Promise.all([import('./engine-shell.js'),import('./workspace-products.js'),import('./engine-client.js'),import('./page-entries.js')])
    if(version!==generation) return
    products=loaded
    entries=listed
    // Universes, Clipboard and Storage of v1 (Contracts 5.21 and 5.22). The portal knows Clipboard as clips.
    const {clipboard,...named}=entries.entryPages()
    Object.assign(pages,products.productPages(),chatPages())
    Object.assign(pages,named,{clips:clipboard})
    seeds=pageSeeds()
    const made=createShell({surface:'portal',
      send:paced((entry,input,{signal,long}={})=>task('engine',{entry,input},undefined,signal,{long}),{clock:pageClock}),
      today:(op,data,signal)=>task(op,data,undefined,signal),
      state:()=>latest,
      go:(route,id)=>{
        seeds.went(portalPages[route]||route,id)
        if(route==='universes') universeAsk=id||null
        if(route==='chat') return id?showChat(id):view.go('chat')
        if(route==='new') return showChat()
        if(route==='agent-setup') return $('agent-setup').click()
        view.go(portalPages[route]||route,true,id)
      },
      toast:(text,warn)=>status(text,warn),
      modal:element=>{
        modal('Luma','')
        $('screen-dialog-content').append(element)
        return ()=>{if(element.isConnected && dialog.open) closeDialog()}
      },
      scope:()=>JSON.stringify([generation,latest?.self,latest?.account?.id]),
      online:()=>online})
    // The outbox has a scope only once the list of links has come and one of them is open (Contract 5.14, 1).
    const chatsNow=portalChats({engine:made,
      link:()=>peer && pools.some(p=>p.pool===peer.pool)?{pool:peer.pool,pools:pools.map(p=>p.pool)}:null})
    await chatsNow.restore().catch(console.error)
    if(version!==generation){chatsNow.dispose();made.dispose();return}
    engineShell=made
    newChats=chatsNow
    handOver()
    // The page that stands is drawn again, so that today's code of it stops where a product takes its place.
    if({...pages,...window.lumaPages}[view.route()]) view.go(view.route(),false)
    syncPeople()
  }catch(error){
    if(version===generation) engineLoading=undefined
    console.error(error)
  }
}
// Where Usage of v1 stands in place of today's, today's numbers and sessions are not drawn.
const usageIsProduct=()=>!!(latest?.engine && engineShell?.on('providers'))
function syncPeople(){
  if(!engineShell) return
  sessionBlocks(engineShell)
  products.peopleAgents(engineShell,{element:$('connected-agents'),record:agentRecord})
}
// The connections of the record at the portal (Contract 5.27), sent as the ops of computers are.
const agentRecord={state:()=>sender()({op:'recordState',workspace:null}),
  disconnect:(workspace,connection)=>sender()({op:'recordDisconnect',workspace,connection})}
// The shell, where this page has the doors of Luma's browser and of a live session (Contract 5.20).
const browserShell=()=>latest?.engine && engineShell?.on('browser')?engineShell.shell:null
// Nothing of one account or computer is seen by the next, and no held answer of it is kept.
// The chats of today's box go to the coordinator, by the page that has its key (Contract 5.13, 9).
function handOver(){
  if(!newChats.on() || !peer) return
  const link=peer,version=generation,send=sender()
  boxHandover({client:engineShell.shell.engine,self:link.id,pool:link.pool,key:poolAPI.privateChatKey?.(link)||key,
    load:()=>send({op:'transcript',id:link.pool})}).run().then(report=>{
    if(version===generation && report.waiting) status(CANNOT_OPEN,true)
  },error=>console.error(error?.code||'handover_failed'))
}
function dropEngine(){
  newChats?.dispose()
  newChats=undefined
  engineShell?.dispose()
  engineShell=engineLoading=enginePage=undefined
  productHost.remove()
}
const activeChat=()=>popup?.id||chatId
const matchesPopup=row=>!popup || (row?.linked?
  row.chatId===popup.id && row.turnId===popup.turnId && linkedLuma(popup.id,popup.turnId):
  ownerLumaTurn(row,popup.id,popup.turnId))
const linkedBusy=id=>inFlight(chats?.linkedTurn(id))
const linkedNotice='This task is running on the linked computer. Live controls are unavailable for this turn.'
// Keep local receipts separate from the owner’s combined view of current tasks.
function visibleTurns(){
  const rows=new Map(turns)
  if(chats) for(const t of chats.linkedTurns()) rows.set(t.chatId,linkedSession(latest,t))
  return rows
}
let steering,continuation
const followUp='Continue from the last verified step and finish the remaining work.'
const inFlight=t=>['queued','running','waiting'].includes(t?.state)
const queued=followUps()
const drafts=new Map()
const discover=(data,signal)=>task('agent',data,undefined,signal)
$('workspace-chat-profile').onclick=()=>$('workspace-preferences').showModal()
const settings=()=>$('agent-setup').click()
const permissions=chatProviderPicker({button:$('ask').querySelector('.la-options'),discover,settings,
  changed:refreshComposer})
const editor=$('text')
let universe,accountUniverse,coordinatorUniverse,universeChoice
const universeRuntime={
  status:()=>task('universeEnrollment',{op:'status'}),
  async enroll(automatic=false){
    const target=peer,login=binding
    const unchanged=()=>{if(peer!==target || binding!==login || !accountUniverse?.unlocked()) throw Error('The workspace changed. Reopen Universes.')}
    const dataKey=await accountUniverse.enrollmentKey()
    unchanged()
    const {challenge}=await task('universeEnrollment',{op:'start',...(automatic?{automatic:true}:{})})
    unchanged()
    const {key,box}=await sender()({op:'authorizeUniverse',challenge})
    unchanged()
    return task('universeEnrollment',{op:'finish',challenge,key,box,dataKey})
  },
  remove:()=>task('universeEnrollment',{op:'remove'})
}
let universeView
function coordinatorUniverseSender(target,scope){
  return (data,signal)=>{
    if(!target || peer!==target || generation!==scope) throw Error('Reopen Universes in the current workspace.')
    return task('localUniverse',data,undefined,signal)
  }
}
const references=referenceSource(()=>latest,(query,signal)=>task('organizer',query,undefined,signal),async(query,signal)=>{
  const target=peer,scope=generation, login=binding
  const send=coordinatorUniverseSender(target,scope)
  const [local,{universeClient,universeRelay,searchUniverses}]=await Promise.all([
    target?send({op:'status'},signal).catch(()=>null):null,import('/universe-client.js')
  ])
  if(signal.aborted || scope!==generation || target!==peer || login!==binding) return []
  const available=[]
  if(local?.available){
    coordinatorUniverse??=universeClient(universeRelay(send))
    available.push({label:'Coordinator · '+local.id,client:coordinatorUniverse,unlock:()=>send({op:'key'})})
  }
  if(accountUniverse?.unlocked())
    available.push({label:'Linked workspace'+(local?.linkedId?' · '+local.linkedId:''),client:accountUniverse})
  return searchUniverses(available,query,signal)
})
// OPENED of Contract 5.21 for the page of Universes of v1: what universePage gets today, the clients of today
// among them, so that a graph that is open for a mention is not unlocked twice.
const graphs={async open(choice){
  const target=peer,scope=generation,local=choice==='local'
  const send=coordinatorUniverseSender(target,scope)
  const [{universeClient,universeHttp,universeRelay},found,recording]=await Promise.all([
    import('/universe-client.js'),target?send({op:'status'}).catch(()=>null):null,recordingKey()])
  accountUniverse??=universeClient(universeHttp())
  if(found?.available) coordinatorUniverse??=universeClient(universeRelay(send))
  return {client:(local?coordinatorUniverse:accountUniverse)??null,recordingKey:recording,
    runtime:local?{local:true,unlock:()=>send({op:'key'})}:target?universeRuntime:null,
    identity:(local?found?.id:found?.linkedId)??null,
    devices:()=>(latest?.devices||[]).filter(d=>d.platform!=='web' && !d.shared && d.accountId==='owner'),
    deviceScope:()=>local?found?.id:target?.pool,
    references:id=>(latest?.workflows||[]).filter(row=>universeReferences(JSON.stringify(row)).includes(id)).map(row=>row.name),
    mentionReferences:references,discover,
    classify:target?(id,draft)=>task('universeClassify',{id,draft,...(local?{scope:'local'}:{})}):null,
    destination:found?.available?async()=>{
      const other=local?accountUniverse:coordinatorUniverse
      if(!local && !other.unlocked()) await other.unlockWithDataKey(()=>send({op:'key'}))
      return other
    }:null}
}}
bindReferenceNavigation(references)
references.chats=()=>currentHistory()?chats.list().map(row=>({...row,items:chats.messages(row.id)})):[]
const chatRefs=mentionField(editor,{references,checkLength:false,buttonHost:$('ask').querySelector('.grow'),
  enabled:()=>!!latest?.agent?.enabled,machine:$('target')})
editor.after(chatRefs.element)
const uploads=composerFiles(editor,$('ask').querySelector('.grow'))
const results=chatResults(editor,{open:openLuma,navigate:navigateLuma,issue:message=>status(message,true)})
const fine=matchMedia('(hover:hover) and (pointer:fine)')
// Keep a screen command tied to its original viewer, including when the
// share ends while someone is still typing a quoted button name.
let screenDraft
function typedScreenButton(){
  if(screenDraft || assistance?.session) return explicitButton(editor.value.trim())
}
function screenCommand(){
  return !!typedScreenButton() || /^\s*control mac\s*:/i.test(editor.value) ||
    (/^\s*agent\s*:/i.test(editor.value) && (!!assistance?.session || screenDraft || !latest?.agent?.enabled))
}
function refreshComposer(){
  const live=assistance?.session
  if(!/^\s*(?:(?:agent|control mac)\s*:|(?:please +)?(?:click|tap)\b)/i.test(editor.value)) screenDraft=undefined
  else if(live && !screenDraft) screenDraft={id:live.id,target:live.target||'mac'}
  agent.controls()
  syncSend()
}
function sizeEditor(){
  if(!editor.offsetWidth) return
  const top=editor.scrollTop
  editor.style.height='24px'
  const max=Math.max(48,Math.min(120,Math.floor(innerHeight/100)*24))
  editor.style.height=Math.min(max,Math.max(24,editor.scrollHeight))+'px'
  editor.style.overflowY=editor.scrollHeight>max?'auto':'hidden'
  editor.scrollTop=top
}
function focusEditor(){
  if(!editor.offsetWidth || document.querySelector('dialog[open]') || $('desk').hidden || !$('connect').hidden) return
  editor.focus({preventScroll:true})
}
function keepDraft(){
  if(!chatId || $('chat').hidden) return
  if(!editor.value && !continuation && !uploads.pending){drafts.delete(chatId);return}
  drafts.set(chatId,{value:editor.value,refs:chatRefs.snapshot(),files:uploads.snapshot(),screenDraft,continuation,start:editor.selectionStart,end:editor.selectionEnd,
    direction:editor.selectionDirection,top:editor.scrollTop})
}
function loadDraft(){
  const item=drafts.get(chatId)
  editor.value=item?.value||''
  chatRefs.restore(item?.refs)
  uploads.restore(item?.files)
  screenDraft=item?.screenDraft
  continuation=item?.continuation
  paintTurn()
  refreshComposer()
  sizeEditor()
  if(item){
    editor.setSelectionRange(item.start,item.end,item.direction)
    editor.scrollTop=item.top
  }
}
editor.addEventListener('input',()=>{
  // Replacing a follow-up (including Select All, Delete) must not turn it
  // into a fresh Agent request. Only cancel or submission releases the link.
  if(continuation) paintTurn()
  sizeEditor()
  refreshComposer()
})
const feed=$('chat')
let live,liveLoading,progress
// A watch can paint coordinator stage labels, checks and run counts. It cannot
// replace a receipt, publish model output, or change any approval controls.
function watchedTurn(){
  const chatId=activeChat(),t=head(chatId)
  if(!matchesPopup(t)) return
  if(t?.agent?.live===true && ['running','queued'].includes(t.state) && (popup || !feed.hidden) && !document.hidden &&
     currentHistory() && latest.account.role==='owner' && t.chatId===chatId && (!t.self || t.self===peer.id) &&
     (!t.accountId || t.accountId===latest.account.id) && (t.linked?controlsLinked(t):chats.needsReply(chatId,t.turnId))) return t
}
function elapsedRun(){
  const el=$('live-elapsed'),stamp=progress?.session.agent.startedAt
  const minutes=Math.floor((Date.now()-Date.parse(stamp))/60000)
  const label=minutes>=60?Math.floor(minutes/60)+' hr '+minutes%60+' min elapsed':
    minutes>=0?(minutes?minutes+' min':'<1 min')+' elapsed':''
  if(el.textContent===label) return
  el.textContent=label
  el.hidden=!label
  if(label) el.dateTime='PT'+minutes+'M'
  else el.removeAttribute('datetime')
}
function showProgress(update){
  const t=watchedTurn()
  if(update && (t?.turnId!==update.session.turnId || t.chatId!==update.session.chatId ||
     (update.session.self && update.session.self!==peer.id) ||
     (update.session.accountId && update.session.accountId!==latest.account.id) ||
     update.cursor<t.agent.serial || (progress?.session.turnId===t.turnId && update.cursor<progress.cursor))) return
  const lastInput=progress?.session.agent?.handoff
  progress=update
  agent.checks(update?.session)
  handoff.sync()
  if(chats && lastInput?.id!==update?.session.agent?.handoff?.id){
    drawProgress(chats.list())
    refreshComposer()
  }
  elapsedRun()
  const panel=$('chat-live'),last=update?.events.at(-1)
  if(!last) panel.querySelector('details').open=false
  panel.hidden=!last
  const machine=last && latest.devices.find(d=>d.id===(last.target||t.target))
  const previous=last && update.events.findLast(e=>e.seq<last.seq && e.kind==='tool' && e.text!==last.text)
  const set=(id,text)=>{if($(id).textContent!==text) $(id).textContent=text}
  set('live-machine',last?['Agent',machine?.name].filter(Boolean).join(' · '):'')
  set('live-stage',last?last.text:'')
  set('live-previous',previous?'Earlier · '+previous.text:'')
  $('live-previous').hidden=!previous
}
function followRun(){
  const t=watchedTurn()
  if(progress && (t?.turnId!==progress.session.turnId || t.chatId!==progress.session.chatId)) showProgress()
  if(t?.linked){
    live?.follow(null)
    showProgress(linkedProgress(t))
    return
  }
  if(live) return live.follow(t||null)
  if(!t || liveLoading) return
  liveLoading=import('/run-stream.js').then(({runStream})=>{
    live=runStream({
      read:(data,signal)=>task('sessions',data,undefined,signal),
      update:showProgress,interval:1300,
      finish:payload=>{
        if(progress!==payload || !watchedTurn()) return
        // A full state read started before this event may still be in flight.
        if(working){wakeQueued=true;return}
        cancelRead()
        void refreshState()
      }
    })
    followRun()
  }).catch(()=>{}) // Normal state sync and Stop remain available.
}
let follow=true
const transcript=$('chat-feed')
const scroller=()=>getComputedStyle(transcript).overflowY==='auto'?transcript:feed
for(const area of [feed,transcript]) area.addEventListener('scroll',()=>{
  if(area===scroller()) follow=area.scrollHeight-area.clientHeight-area.scrollTop<80
},{passive:true})
const followTail=()=>{
  if(!follow || feed.hidden || popup || document.querySelector('dialog[open]') || !$('transcript').childElementCount ||
     document.activeElement?.closest('.chat-outputs')) return
  const area=scroller()
  // A phone may fit the request or the composer but not both. Keep the
  // question visible without moving focus or interrupting a steering draft.
  const card=$('agent-handoff').hidden ? agentLog.querySelector('.agent-request:not(.awaiting)') :
    !$('handoff-body').hidden && $('agent-handoff')
  if(card && !(document.activeElement===editor && (editor.value || steering))){
    if(!card.contains(document.activeElement))
      area.scrollTop+=card.getBoundingClientRect().top-area.getBoundingClientRect().top-10
  }else area.scrollTop=area.scrollHeight
}
// A preview restores focus to its opener. On smaller screens the sticky
// composer can cover that control, even while the browser considers it in
// view. Keep the focused result visible without jumping past other results.
function revealFocusedOutput(){
  const control=document.activeElement
  if(popup || feed.hidden || !control?.closest('#agent-log .chat-outputs,#agent-log .agent-files') ||
     document.querySelector('dialog[open]')) return
  const frame=scroller().getBoundingClientRect()
  const top=frame.top+8,bottom=Math.min(frame.bottom,$('controls').getBoundingClientRect().top)-8
  const focus=control.getBoundingClientRect()
  if(!focus.height || bottom<=top || focus.top>=top && focus.bottom<=bottom) return
  const card=control.closest('.chat-output')?.getBoundingClientRect()
  const box=card && card.height<=bottom-top?card:focus
  scroller().scrollTop+=box.top<top?box.top-top:box.bottom-bottom
}
agentLog.addEventListener('focusin',revealFocusedOutput)
window.addEventListener('resize',()=>{sizeEditor();followTail();revealFocusedOutput()})
const tailWatcher=new ResizeObserver(followTail)
tailWatcher.observe($('chat-feed'))
tailWatcher.observe($('controls'))
document.fonts.ready.then(sizeEditor)
$('ask').addEventListener('click',e=>{
  if(!e.target.closest('textarea,button,input,select,label,a')) focusEditor()
})
$('send').addEventListener('mousedown',e=>{if(e.button===0 && document.activeElement===editor) e.preventDefault()})
const agent=workspaceAgent({task,run,session,status,screenCommand,showProvider,reviewAction,approvalScope:chatApprovalScope,
  outputs:{render:renderOutputs,visible:turn=>(popup || !feed.hidden) && !document.hidden && currentHistory() &&
    turn===turns.get(activeChat()) && turn.chatId===activeChat() &&
    matchesPopup(turn) && chats.atTurn(turn.chatId,turn.turnId,!inFlight(turn)),
    activity:job=>{
      const card=[...$('jobs').children].find(el=>el.dataset.job===job.id)
      if(!card || working) return
      view.go('activity')
      card.focus({preventScroll:true})
      card.scrollIntoView({block:'center'})
    }},
  fileQuestion:{problem:fileQuestionProblem,prepare:prepareFileQuestion},focus:focusEditor,connected:currentHistory,current:()=>{
  const version=generation
  return ()=>current(version)
}})
const banners=bannerStack($('alerts'))
const renderWaiting=inputQueue($('waiting-input'))
function updateWaiting(entries){
  renderWaiting(entries)
  banners.sync(workspaceScope())
}
const handoff=agentHandoff()
// Luma starts a separate coordinator conversation. Only an explicit Open
// switches the visible machine chat, including its draft and permissions.
function resultTabs(){
  return currentHistory()?returnedBrowsers(latest).filter(t=>chats.hasReceipt(t.browserChatId,t.browserTurnId)):[]
}
async function readBrowser(data,signal){
  const version=generation
  await session(false,signal)
  const returned=resultTabs().some(t=>t.chatId===data.chatId && t.turnId===data.turnId)
  if(version!==generation || document.hidden || lumaReason() || data.op==='stop' && !returned ||
     !returned && !(ownerLumaTurn(head(data.chatId),data.chatId,data.turnId) &&
       chats.needsReply(data.chatId,data.turnId))) throw Error(lumaUnavailable)
  if(data.op==='stop') holdFollowUp(data.chatId,data.turnId)
  const result=await task('sessions',data,undefined,signal)
  await session(false,signal)
  if(version!==generation || data.op==='status' && !ownerLumaTurn(result?.session,data.chatId,data.turnId)) throw Error(lumaUnavailable)
  if(data.op==='stop') void refreshState(true)
  return result
}
const monitor=browserMonitor($('chat-browser-live'),readBrowser)
const phone=phonePreview((floating,shown)=>{
  if(!currentHistory() || wakeQueued || (!floating && feed.hidden)) return
  const row=floating?shown:turns.get(chatId)
  if(!ownTurn(row) || chats.linkedTurn(row.chatId) || !chats.hasLocal(row.chatId)) return
  // Sending a follow-up briefly leaves no committed turn. Only an existing
  // phone share can remain visible in that same chat while it syncs.
  const exact=chats.atTurn(row.chatId,row.turnId,false) || chats.atTurn(row.chatId,row.turnId,true)
  return {scope:[generation,peer.id,peer.pool],state:latest,chatId:row.chatId,turnId:exact?row.turnId:undefined}
},async(data,signal)=>{
  if(data.op!=='phonePreview') await session(false,signal)
  const result=await task('sessions',data,undefined,signal)
  await session(false,signal)
  return result
})
const assistant=mountConductor({discover,settings,references,screen:()=>screen?.appTask(),submit:submitLuma,open:openLuma,navigate:navigateLuma,stop:stopLuma,
  readBrowser,phonePanel:phone.panel,popupChat,chatFrame:()=>newChats?.on()?newChats:null,
  mountClipboard:(root,close)=>clipboardPanel({
    root,openPage:()=>{close();view.go('clips')},status,
    task:async (op,data)=>{
      if(!online || recheck) throw Error('Reconnect to see clipboard history.')
      return task(op,data)
    },
    run:async work=>{await session(false);await work()}
  }),
  followUps:{
    get:queued.get,
    manualReply:({chatId:id,turnId},target)=>head(id)?.turnId===turnId && !!handoff.manualReply(id,target),
    cancel(entry){queued.remove(entry.chatId);syncSend()},
    add({chatId:id,turnId},text,options,draft){
      const turn=head(id),target=options.target
      if(!currentHistory() || working || !(turn?.linked?linkedLuma(id,turnId) && controlsLinked(turn):ownerLumaTurn(turn,id,turnId)) || !inFlight(turn)) throw Error(lumaUnavailable)
      const device=latest.devices.find(d=>d.id===target && d.platform!=='web' && d.online && d.capabilities?.length)
      if(!device) throw Error('Choose an online machine.')
      const request={...options,text,chatId:id,turnId:crypto.randomUUID(),agent:true,luma:true,background:true,modelFirst:true,context:chatContext(id)}
      checkChatSize(request)
      queueMessage(turn,request,{text:draft.value,label:device.name,bindings:draft.refs,savedFiles:draft.files,floating:true})
      syncSend()
    }
  },
  renderMessages:(log,row,local)=>view.renderMessages(log,local.messages,portalActivity(row.chatId,true)),
  async voiceRequest(data,signal){
    if(document.hidden || lumaReason()) throw Error(lumaUnavailable)
    const result=await task('sessions',data,undefined,signal)
    if(data.op==='status'){
      await session(false,signal)
      if(!ownTurn(result?.session,data.chatId,data.turnId)) throw Error(lumaUnavailable)
    }else void refreshState(true)
    return result
  },
  mainVoice:{editor,
    context(){
      if(feed.hidden || !chatId) return
      const row=head(chatId),target=$('target').value
      return {id:chatId,chatId:row?chatId:undefined,turnId:row?.turnId,target,
        draft:uploads.pending || !!continuation || !!steering || !!queued.get(chatId),running:inFlight(row),
        blocked:!target || working || !!lumaReason() || !permissionContext().eligible}
    },
    fields:()=>permissions.fields(permissionContext()),
    show:openLuma,
    result(id,turn){
      if(currentHistory() && chats.atTurn(id,turn,true)){
        const last=chats.messages(id).at(-1)
        if(last?.role==='assistant') return last.text
      }
    }
  },
  chatDraft:{
    editor,
    read(id){
      if(!id || !currentHistory() || !head(id)?.luma) return
      if(!feed.hidden && chatId===id){
        if(continuation || steering || screenDraft || screenCommand()) return
        return {value:editor.value,refs:chatRefs.snapshot(),files:uploads.snapshot(),
          start:editor.selectionStart,end:editor.selectionEnd,direction:editor.selectionDirection}
      }
      const saved=drafts.get(id)
      if(!saved?.screenDraft && !saved?.continuation) return saved||{}
    },
    write(id,draft){
      if(!feed.hidden && chatId===id){
        editor.value=draft.value
        chatRefs.restore(draft.refs)
        uploads.restore(draft.files)
        if(draft.start!==undefined) editor.setSelectionRange(draft.start,draft.end,draft.direction)
        editor.dispatchEvent(new Event('input',{bubbles:true}))
      }else if(draft.value || draft.files.length) drafts.set(id,draft)
      else drafts.delete(id)
    }
  },
  currentChat:()=>feed.hidden?undefined:chatId,readChat:row=>{
    const {chatId:id,turnId}=row
    if(!currentHistory() || (row.linked ? !linkedLuma(id,turnId) :
       !ownerLumaTurn(row,id,turnId) || !ownerLumaTurn(head(id),id,turnId) ||
       !(chats.atTurn(id,turnId,true) || chats.atTurn(id,turnId,false)))) return
    const messages=transcriptMessages(id)
    return {title:messages.find(m=>m.role==='user')?.text,messages}
  }})
let deliveredTurn
const readyToNavigate=new Set()
const lumaUnavailable='This Luma run changed. Refresh the workspace and open the latest chat.'
function lumaReason(chatTarget){
  if(!online) return 'You’re offline. Luma will reconnect automatically.'
  if(failures) return 'Reconnecting to your coordinator…'
  if(recheck || paused || wakeQueued) return 'Checking your connection…'
  if(!currentHistory()){
    if(Date.now()-lastSync>=20000) return 'Waiting for your coordinator…'
    if(assistance?.session && !handoff.manual()) return 'Finish screen sharing to resume chat sync.'
    return 'Syncing chats with your coordinator…'
  }
  if(latest.account?.id!=='owner' || latest.account.role!=='owner') return 'Luma needs an owner workspace.'
  const agent=chatAgent(latest.agent,chatTarget)
  if(agent?.enabled!==true && !agent?.phoneOnly) return 'Choose an agent provider in Settings.'
  if(agent.lumaAgent!==true || !Array.isArray(latest.chatSessions)) return 'Update Luma on the coordinator.'
  return ''
}
function ownTurn(t,id=t?.chatId,turn=t?.turnId){
  return !!(!t?.linked && id && turn && t?.chatId===id && t.turnId===turn && peer && latest?.self===peer.id &&
    (!t.self || t.self===peer.id) && (!t.accountId || t.accountId===latest.account.id))
}
function ownerLumaTurn(row,id,turnId){
  return latest?.account?.id==='owner' && latest.account.role==='owner' &&
    row?.luma && !row.parentChatId && ownTurn(row,id,turnId)
}
function linkedLuma(id,turnId){
  const t=chats?.linkedTurn(id)
  return latest?.account?.id==='owner' && latest.account.role==='owner' && t?.luma && t.turnId===turnId
}
// Shared history alone never confers control. Only the coordinator can
// mark an exact, current linked turn as eligible for Stop or Steer.
function controlsLinked(t,steer=false){
  return !!(t?.linked && t.linkedControl===true && (!steer || !t.linkedStopOnly) && inFlight(t) &&
    peer && latest?.self===peer.id && latest.account?.id==='owner' && latest.account.role==='owner' &&
    chats?.linkedTurn(t.chatId)?.turnId===t.turnId)
}
function linkedStatus(t){
  return t?.linkedReview?t.detail:linkedNotice
}
function workspaceScope(){
  return peer && latest?.self===peer.id && peer.expires>Date.now() && binding ?
    JSON.stringify([generation,peer.pool,peer.id,latest.account?.id,latest.account?.role]):''
}
function syncLuma(){
  const scope=workspaceScope()
  const reason=lumaReason()
  if(!scope) deliveredTurn=undefined
  const sessions=[]
  if(scope && latest.account?.id==='owner' && latest.account.role==='owner') for(const t of visibleTurns().values()){
    if(!t.linked && !ownTurn(t)) continue
    sessions.push(t)
  }
  const checking=!!scope && latest.account?.id==='owner' && latest.account.role==='owner' &&
    latest.agent?.enabled===true && latest.agent?.lumaAgent===true && !!reason
  assistant.sync({scope,clipboardState:latest,returned:resultTabs(),agent:latest?.agent,devices:latest?.devices,defaultTarget:$('target').value,available:!!scope && !reason,checking,reason,sessions,archivedChatIds:latest?.archivedChatIds})
  phone.sync()
}
function tracking(t){
  const ref=assistant.tracking()
  return !!(ref && ownerLumaTurn(t,ref.chatId,ref.turnId) && ownerLumaTurn(turns.get(ref.chatId),ref.chatId,ref.turnId))
}
function lumaReceipt(t,result){
  return {chatId:t.chatId,turnId:t.turnId,reply:chatReply(result,result.job?.result||result.reply||t.detail),
    ...(t.state==='complete' && result.lumaAction?{lumaAction:result.lumaAction}:{})}
}
async function lumaRequest(send,refresh=true){
  if(working) throw Error('Finish the current request before starting another.')
  const version=generation
  let failure,response
  await run(async()=>{
    current(version)
    if(document.hidden || !currentHistory()) throw Error('Refresh the workspace and try again.')
    try{response=await send(version)}
    catch(error){failure=error}
  },refresh)
  current(version)
  if(failure) throw failure
  if(!response) throw Error('Reconnect to your Constellation and check the latest status.')
  return response
}
async function submitLuma(text,id,previous,options={},freshId){
  const message=text.trim(),turnId=crypto.randomUUID()
  if(!message) throw Error('Enter a message.')
  return lumaRequest(async version=>{
    const reason=lumaReason()
    if(reason) throw Error(reason)
    const prior=id && head(id),steer=options.steer===true
    if(!!id!==!!previous || (steer ? !previous || options.previousTurnId!==previous : options.previousTurnId!==undefined))
      throw Error(lumaUnavailable)
    if(prior?.linked){
      if(!linkedLuma(id,previous) || (steer && !controlsLinked(prior,true))) throw Error(lumaUnavailable)
      if(!steer && linkedBusy(id)) throw Error(linkedStatus(prior))
    }else if(id && (!ownerLumaTurn(prior,id,previous) || inFlight(prior)!==steer ||
        !(chats.atTurn(id,previous,true) || steer && chats.atTurn(id,previous,false)))) throw Error(lumaUnavailable)
    if(!id && freshId && head(freshId)) throw Error(lumaUnavailable)
    id||=freshId||blankChat()
    const ref={chatId:id,turnId}
    const target=options.target||prior?.requestedTarget||prior?.target||'mac'
    if(!latest.devices.some(d=>d.id===target && d.platform!=='web' && d.online && d.capabilities?.length))
      throw Error('Choose an online machine.')
    const linked=steer && prior.linked
    const context=linked?'':chatContext(id)
    const request={...options,...ref,text:message,target,agent:true,modelFirst:true,luma:true,background:true,context,
      ...(linked?{linked:true}:{})}
    checkChatSize(request)
    // Keep the exact previous turn available if the coordinator declines a
    // steering request. Enqueue the stop receipt before the replacement so
    // the new prompt remains the latest message while it is running.
    if(steer && queued.get(id)?.turnId===previous) queued.review(id)
    const writePrompt=()=>append('user',message,'Luma',undefined,turnId,id)
    let writing=prior?undefined:writePrompt(),result
    try{result=await task('ask',request)}
    catch(error){
      current(version)
      if(prior && !(error.status>=400 && error.status<500)) void writePrompt()
      throw error
    }
    await session()
    current(version)
    const t=result.session
    if(!ownerLumaTurn(t,id,turnId)) throw Error(lumaUnavailable)
    if(steer && !linked && chats.needsReply(id,previous))
      void append('assistant','Stopped to follow your updated instructions.',undefined,undefined,previous,id)
    writing??=writePrompt()
    destinations.set(id,target)
    if(inFlight(t)) fastThrough=Date.now()+4800
    rememberTurn(t)
    if(result.background) return ref
    await writing
    current(version)
    await recordResult(t,result)
    return inFlight(t)?ref:{...ref,receipt:lumaReceipt(t,result)}
  })
}
async function stopLinked(id,turnId,version){
  const t=head(id)
  if(!currentHistory() || !controlsLinked(t) || t.turnId!==turnId) throw Error(lumaUnavailable)
  holdFollowUp(id,turnId)
  const result=await task('sessions',{op:'stop',chatId:id,turnId,linked:true})
  await session()
  current(version)
  // The original sender owns the stop receipt. Read it from shared history.
  if(result?.ok!==true) throw Error(lumaUnavailable)
  return true
}
async function stopLuma(id,turnId){
  return lumaRequest(async version=>{
    const row=head(id)
    if(linkedLuma(id,turnId)) return stopLinked(id,turnId,version)
    if(!id || !turnId || !ownerLumaTurn(row,id,turnId) || !inFlight(row)) throw Error(lumaUnavailable)
    holdFollowUp(id,turnId)
    const {session:t,result}=await task('sessions',{op:'stop',chatId:id,turnId})
    await session()
    current(version)
    if(!ownerLumaTurn(t,id,turnId) || !ownerLumaTurn(turns.get(id),id,turnId)) throw Error(lumaUnavailable)
    rememberTurn(t)
    if(result) await recordResult(t,result)
    return true
  })
}
async function openLuma(id,turnId){
  const row=head(id),source=chats,page=location.href
  const linked=t=>{
    if(t?.linked) return t.turnId===turnId && (linkedLuma(id,turnId) || linkedChildTurn(t,head(t.parentChatId)))
    if(!ownTurn(t,id,turnId) || turns.get(id)?.turnId!==turnId) return false
    if(row.luma) return t.luma===true
    const parent=turns.get(row.parentChatId)
    return parent?.luma && ownTurn(parent,row.parentChatId,row.parentTurnId) &&
      t.parentChatId===parent.chatId && t.parentTurnId===parent.turnId &&
      parent.delegates?.some(d=>d.chatId===id && d.turnId===turnId && d.target===(t.requestedTarget||t.target))
  }
  const valid=()=>source===chats && currentHistory() && !document.hidden && location.href===page && linked(row)
  if(working || !valid()) throw Error(lumaUnavailable)
  // A delegation has no browser transcript until the owner chooses it.
  if(!row.linked && !row.luma && !source.messages(id).length){
    await lumaRequest(async version=>{
      if(!valid()) throw Error(lumaUnavailable)
      const {session:t,result,delegatedPrompt:prompt}=await task('sessions',{op:'status',chatId:id,turnId})
      await session()
      current(version)
      if(!valid() || !linked(t) || typeof prompt!=='string' || !prompt.trim())
        throw Error(lumaUnavailable)
      turns.set(id,t)
      const name=latest.devices.find(d=>d.id===(t.requestedTarget||t.target))?.name
      if(!source.messages(id).length) await append('user',prompt,name,undefined,turnId,id)
      if(!valid()) throw Error(lumaUnavailable)
      if(result) await recordResult(t,result)
      return true
    },false)
  }
  if(!valid() || !source.messages(id).length) throw Error(lumaUnavailable)
  if(view.route()==='organizer' && view.go('chat')===false) return
  showChat(id)
}
async function navigateLuma({page,noteId,workflowId}){
  // A poll can finish while another request has the save lock. Notes and
  // other live pages need to be able to load immediately on navigation.
  if(working){
    const version=generation,origin=location.href
    await new Promise(resolve=>readyToNavigate.add(resolve))
    if(version!==generation || origin!==location.href || document.hidden) return
  }
  // Accept named pages only. No model-supplied URLs or command dispatch.
  if(!currentHistory() || working || !['chats','browsers','desktops','organizer','goals','schedules','workflows','clips','machines',
    'advanced','activity','settings','account','usage'].includes(page)) throw Error('Open this page from the current workspace.')
  if(view.go(page,true,noteId)===false) return
  if(page==='workflows' && workflowId) workflowPage.reveal(workflowId)
}
function chatContext(id){
  return chats.messages(id).slice(-8).map(m=>m.role+': '+m.text).join('\n').slice(-1300)
}

// Keep the real, exact-status controls directly under the live chat turn.
// Reuse this single form, including any unsent answer and its current focus.
agentLog.before($('agent-handoff'))
const options={task,run,go:view.go,status,chatId:()=>chatId}
const agentPreferences=agentSettings({task,session,run,status,
  // New Chat is available immediately after Save, even if the following
  // state read is slow. Keep the disclosure in sync with that saved model.
  saved({enabled,provider,name,external,tools,modelLed,revision,permissionModes,chatPermission}){
    if(!latest?.agent?.canConfigure) return
    latest.agent={...latest.agent,enabled,provider,name,external,tools,modelLed,revision,permissionModes,chatPermission}
    agentPreferences.render(latest)
    agent.controls()
    paintTurn()
    if(chats) drawProgress(chats.list())
  }
})
const todaySetup=$('agent-setup').onclick
$('agent-setup').onclick=event=>{
  const allowed=latest?.agent?.canConfigure
  if(!products?.openSetup(engineShell,pages['agent-setup'],{allowed,host:setupHost})) todaySetup.call($('agent-setup'),event)
}
const automation=automations({...options,references,openScheduled}),clipboard=clipboardPanel(options)
let browserPage,updateDesktops
// The same authorized screen follows the viewer between Desktops and
// chat. Never create another frame reader or another access grant.
const assisted=$('screen-notice').parentElement
const screenAnchor=document.createComment('Desktop viewer')
$('screen-notice').before(screenAnchor)
const assistAnchor=document.createComment('Shared screen in chat')
assisted.before(assistAnchor)
function closeDesktops(){
  if(!updateDesktops) return
  assistAnchor.after(assisted)
  $('desktops').replaceChildren()
  updateDesktops=null
}
function showDesktops(){
  const host=$('desktops')
  if(!peer || !latest || latest.self!==peer.id || !host || host.hidden || view.route()!=='desktops') return
  if(!updateDesktops){
    updateDesktops=remoteDesktops(host,page=>view.go(page==='pool'?'machines':page))
    host.querySelector('.remote-desktops').before(assisted)
  }
  updateDesktops(desktopCards('desktops'))
}
async function desktopQueueAction(live,op,chatId,before){
  const scope=generation,current=peer
  const valid=()=>scope===generation && current===peer && !document.hidden && available &&
    latest?.assistance?.session?.id===live.id && live.sender===current?.id && latest.account?.role==='owner'
  try{
    if(!valid()) return
    await session()
    if(valid()) await task('assist',{op,id:live.id,target:live.target,chatId,...(before?{before}:{})})
  }catch(error){if(valid()) notice(error.message)}
  finally{if(valid()) void refreshState()}
}
function desktopCards(source='chat'){
  if(!peer || !latest || latest.self!==peer.id) return []
  const owner=latest.account.id==='owner' && latest.account.role==='owner'
  const computers=latest.devices.filter(d=>owner && d.shared===false && d.accountId===latest.account.id &&
    ['macos','linux','windows'].includes(d.platform))
  return computers.map(d=>{
    const session=screen?.sessionFor(d.id)
    return desktopControl(d,{
      session:session?.id===initiatedScreen?session:null,
      queueSession:latest.assistance?.session?.target===d.id?latest.assistance.session:undefined,
      queueAction:desktopQueueAction,chatTitle:id=>chats?.list().find(chat=>chat.id===id)?.title,
      ready:!!screen && !working && !accessRequest && screenReady() &&
        (source!=='chat' || screenDestination()===d.id || !popup && !editor.value && !inFlight(head(chatId)) && !continuation),
      trusted:screenTarget(assistance,d.id)?.trusted,blocked:desktopBlocked(screenTarget(latest.assistance,d.id)?.blocked),
      available:screenTarget(latest.assistance,d.id)?.canRequest===true && screenTarget(assistance,d.id)?.canRequest===true,
      occupied:!!(assistance?.session || latest.assistance?.session || handoff.manual()),
      pending:accessRequest===d.id,
      request:(trustedOnly)=>requestControl(d.id,source,trustedOnly),
      reconnect:source==='desktops' && previousDesktop(d.id)?()=>reconnectDesktop(d.id):undefined,
      view:id=>screen.command('assist-view',id),
      stop:id=>screen.command('assist-stop',id).catch(()=>notice('Could not confirm the end of sharing. Check the selected computer.'))
    })
  })
}
function closeBrowsers(){
  browserPage?.dispose()
  browserPage=undefined
}
function showBrowsers(){
  if(!peer || !chats || !latest || latest.self!==peer.id || $('browsers')?.hidden || view.route()!=='browsers') return
  const data=browserData()
  if(browserPage) return browserPage.update(data)
  browserPage=mountBrowsers($('browsers'),data,{libraryHeader:(key,create)=>remoteHeader(key,create,page=>view.go(page)),
    libraryBlank,...browserActions(()=>view.route()==='browsers')})
}
function browserData(){
  return browserIndex(latest,chats.list(),visibleTurns(),lumaReason())
}
function browserActions(visible,back){
  const version=generation,sender=peer.id,history=chats
  const id=activeChat()
  const source=back && (chats.hasLocal(id) || head(id))?id:null
  const connected=()=>version===generation && peer?.id===sender && history===chats && visible()
  function continueChat(){
    const t=head(source)
    if(!connected() || !currentHistory() || activeChat()!==source || !ownTurn(t,source) || inFlight(t) ||
      t.parentChatId || working || !chats.hasReceipt(source,t.turnId)) return null
    return {chatId:source,turnId:t.turnId}
  }
  return {discover,continueChat:source?continueChat:undefined,
    call:(path,body,signal)=>{
      if(!connected()) throw Error(lumaUnavailable)
      if(path==='sessions' && body.op==='stop') holdFollowUp(body.chatId,body.turnId)
      return task(path,body,undefined,signal)
    },
    refresh:()=>{if(connected()) void refreshState()},
    promote:async({session:t,result})=>{
      const {chatId:id,turnId,browserPrompt:message}=t
      if(!connected() || !ownerLumaTurn(t,id,turnId) || source && source!==id) throw Error(lumaUnavailable)
      if(!chats.atTurn(id,turnId,true) && !chats.atTurn(id,turnId,false)){
        if(!source && chats.messages(id).length) throw Error(lumaUnavailable)
        await append('user',message,'Luma',undefined,turnId,id)
      }
      if(!connected()) return
      if(!source) destinations.set(id,t.requestedTarget||t.target)
      rememberTurn(t)
      if(result) await recordResult(t,result)
      if(!connected()) return
      if(inFlight(t)) fastThrough=Date.now()+4800
      back?.()
      if(!back || id!==popup?.id) showChat(id)
      void refreshState()
    },
    settings:()=>view.go('settings'),
    open:({chatId:id,turnId})=>{
      if(working) return status('Finish the current request before opening this chat.',true)
      if(!ownTurn(head(id),id,turnId)) return status('This chat changed. Open Chats to see the latest turn.',true)
      back?.()
      if(!back || id!==popup?.id) showChat(id)
    }}
}
const beamSend=data=>task('beam',data)
let beamPage,beamWorkflows
function syncBeamWorkflows(page=view.route()){
  if(page===enginePage) page=''
  if(page!=='workflows'){
    beamWorkflows?.stop();beamWorkflows=undefined
    return
  }
  if(!beamWorkflows && (latest?.beams?.length || latest?.beamWorkflowCount))
    import('/beam-view.js').then(({mountBeams})=>{
      if(view.route()==='workflows' && peer && !beamWorkflows)
        beamWorkflows=mountBeams($('beam-workflows'),{send:beamSend,portal:true,go:page=>view.go(page),workflows:true})
    }).catch(()=>{})
}
const beamChat=chatBeams({send:beamSend,portal:true,go:page=>view.go(page),context:()=>{
  const chat=activeChat()
  return {chat,scope:peer?.id,target:popup?.target||$('target').value||'mac',enabled:!!(chat && peer && latest?.account?.id==='owner' && (popup || !feed.hidden)),active:latest?.beamChats?.includes(chat)}
}})
const remotes=chatRemotes({
  context:()=>(popup || !feed.hidden) && peer && chats && latest?.self===peer.id &&
    JSON.stringify([generation,peer.id,activeChat(),popup?.target]),
  desktopCards,desktopTarget:screenDestination,screen:()=>screen,go:page=>view.go(page==='pool'?'machines':page),
  browserActions,browserData:()=>({...browserData(),chatId:activeChat()}),
  ...pageDoors(browserShell)
})
const openPagePart=$('chat-browsers').querySelector('.cr-open-page')
// The current page keeps its own draft, machine and route. A verified
// floating conversation borrows the single set of live controls.
function popupChat({row,host,remoteTools,target}={}){
  if(row?.chatId===popup?.id && row?.turnId===popup?.turnId && host===popup?.host && target===popup?.target) return
  popup=host && row && {id:row.chatId,turnId:row.turnId,host,target,
    editor:host.closest('#la-panel').querySelector('.la-compose textarea')}
  remotes.mount(remoteTools)
  // A dialog below the hidden Chat page cannot open from other pages.
  const remote=$('chat-remote-dialog')
  if(popup){
    if(remote.parentNode!==$('desk')) $('desk').append(remote)
    if(!host.contains($('chat-live'))) host.append($('chat-live'))
    if(!host.closest('#la-panel').contains(agentLog)) host.append(agentLog)
  }else if(!popup){
    $('chat-remotes').prepend(remote)
    $('reply').before($('chat-live'))
    $('offers').before(agentLog)
  }
  if(chats && latest){
    drawAgent()
    agent.syncOutputs()
    handoff.waiting(chats.list())
    followRun()
  }
  handoff.sync()
  syncRemotes()
}
function syncRemotes(){
  showOpenPage($('chat-browsers'),openPagePart,!!browserShell())
  const viewer=$('live-assist')
  if(viewer) remotes.place(viewer,screenAnchor)
  remotes.sync()
  beamChat.sync()
  syncBeamWorkflows()
}
const workflowPage=workflowLibrary($('workflows'),{libraryHeader,libraryBlank,notify:status,discover,references,
  async run(text,workflow){
    if(view.route()!=='workflows' || !online || !available) throw Error('Reconnect to run this workflow.')
    const ref=await submitLuma(text,undefined,undefined,{workflow})
    if(view.route()==='workflows') showChat(ref.chatId)
  },
  async save(data){
    if(working || !online || !available || view.route()!=='workflows') throw Error('Reconnect before saving workflows.')
    const scope=generation
    let result
    await run(async()=>{
      if(scope===generation && view.route()==='workflows') result=await task('goals',data)
    })
    return result
  },
  use(kind,brief,diagram){
    if(working || !online || !available || view.route()!=='workflows' || !latest?.agent?.enabled)
      return status('Reconnect and choose a provider to use this workflow.',true)
    if(kind!=='chat') return automation.fromNote(kind,brief)
    const id=blankChat()
    showChat(id)
    if(chatId!==id) return
    $('text').value=brief
    if(diagram) chatRefs.addDiagram(diagram)
    $('text').dispatchEvent(new Event('input',{bubbles:true}))
    focusEditor()
  }
})
// Domain-separated key for this origin and owner pairing. Neither it nor
// any media is written to the portal, the coordinator or synchronized chat.
async function recordingKey(){
  const p=peer
  if(!p?.token || !p.pool || latest?.self!==p.id || latest.account?.id!=='owner' ||
    latest.account.role!=='owner' || !crypto.subtle) return
  const bytes=new TextEncoder().encode(JSON.stringify(['luma.recording.local.v1',location.origin,p.pool,p.id,p.token]))
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  if(peer===p) return btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
const organize=organizer({...options,references,recordingKey,openPlan:automation.fromNote,canSchedule:automation.canScheduleAgent,
  reopen:()=>view.go('organizer'),
  // A retained editor may finish a checkpoint behind another page. Wait for
  // the current action, then check the original peer and editor before sending.
  async editorRun(fn){
    const version=generation
    while(working && version===generation) await new Promise(resolve=>readyToNavigate.add(resolve))
    if(version===generation && !paused) return run(fn,false)
  },
  // Navigation can overlap another action. Start a fresh notebook read as
  // soon as the workspace is free, without waiting for the next sync tick.
  async read(fn){
    const version=generation
    while(working && version===generation) await new Promise(resolve=>readyToNavigate.add(resolve))
    if(version===generation && view.route()==='organizer' && !paused) return run(fn,false)
  },
  canPlan:()=>available && online && !paused && !wakeQueued && !recheck && !failures &&
    peer?.expires>Date.now() && latest?.self===peer.id && latest.account?.id==='owner' && latest.account.role==='owner'
})
const work=workPanel({open:({id,route,goalId,jobId,turnId,scheduleId,input})=>{
  if(input) return handoff.review(input)
  if(route==='scheduledChat') return openScheduled({scheduleId,id,turnId})
  if(route==='checkpoint'){
    if(working) return status('Finish the current request before opening a conversation.',true)
    if(!checkpoints().some(row=>row.id===id && row.turnId===turnId))
      return status('This checkpoint changed. Refresh and review the chat.',true)
    return showChat(id)
  }
  if(route==='request'){
    if(working || !latest?.self || turns.get(id)?.jobId!==jobId) return
    const request=latest.jobs.find(j=>j.id===jobId && j.from===latest.self && j.status==='pending' && j.canReview)
    const card=request && [...$('jobs').children].find(node=>node.dataset.job===jobId)
    if(!card) return status('This request changed. Check its latest status.',true)
    card.focus({preventScroll:true})
    card.scrollIntoView({block:'center'})
    return
  }
  if(route==='schedule'){
    if(working || !latest?.self) return
    const goal=latest.goals.find(g=>g.id===goalId && g.owner===latest.self && g.scheduleId && ['blocked','active','review'].includes(g.state))
    if(goal) automation.review(goal)
    return
  }
  if(working || !latest || !turns.has(id)) return
  if(route==='goal') return automation.review(latest.goals.find(g=>g.id===goalId && g.owner===latest.self))
  if(route==='machines'){
    showChat(id,'machines')
    const offerId=turns.get(id).offerId
    const choice=[...$('offers').children].find(el=>el.dataset.offer===offerId)||
      $('offers').querySelector('article')||document.querySelector('[data-page="machines"] h1')
    choice.tabIndex=-1
    choice.focus()
    return
  }
  showChat(id)
  if(route==='proposal'){
    const card=agentLog.querySelector('.agent-request')
    if(card){card.tabIndex=-1;card.focus();card.scrollIntoView({block:'nearest'})}
  }
}})
let previews
const previewScope=()=>peer && latest && online && chatId && !$('chat').hidden &&
  JSON.stringify([generation,peer.id,peer.pool,latest.account.id,chatId])
$('preview-open').onclick=async()=>{
  const key=previewScope()
  if(!key) return notice('Reconnect before opening a preview.')
  try{
    const {workPreview}=await import('/work-preview.js')
    if(key!==previewScope()) return
    previews??=workPreview({scope:previewScope,verified:true,
      list:async signal=>{
        const result=await task('clips',{op:'list'},undefined,signal)
        return result.enabled?result.clips:[]
      },
      read:(clip,signal,update)=>attachment((op,data)=>task(op,data,undefined,signal),clip,()=>signal.throwIfAborted(),update)})
    previews.toggle()
  }catch{notice('Could not open the preview. Reload this page to try again.')}
}
// Keep the current unsent conversation reachable from Chats.
// Its text stays in the in-memory draft map for this Constellation.
document.querySelector('.workspace').addEventListener('workspaceleavechat',()=>{
  if(!chatId || !chats || !latest || !peer) return
  keepDraft()
  drawProgress(chats.list())
})
let initialPage='chat',firstHistory=false
function updatePageLoading(){
  // Chat history can be usable before the first machine snapshot arrives.
  // Keep existing content and drafts in place during all later reads.
  const history=initialPage==='chat' || initialPage==='chats'
  const waiting=peer && online && !failures && !paused && !$('status').classList.contains('warn') &&
    (history?firstHistory:!latest && !['settings','account'].includes(initialPage))
  const loader=$('page-loading')
  if(!loader) return
  if(waiting){
    const message='Loading '+$('page').textContent+'…'
    if(loader.firstElementChild.textContent!==message) loader.firstElementChild.textContent=message
    loader.classList.toggle('welcome-load',initialPage==='chat')
  }
  const hidden=!waiting
  if(loader.hidden!==hidden) loader.hidden=hidden
}
document.querySelector('.workspace').addEventListener('workspacepage',({detail})=>{
  initialPage=detail
  if(detail==='account') void unsent.ask()
  // A page that a product draws is no page of today's: none of its code runs below.
  if(syncProduct(detail)) detail=''
  syncPeople()
  if(detail!=='settings') $('workspace-preferences').close()
  if(!peer && account && detail!=='universes'){
    $('desk').hidden=true
    $('connect').hidden=false
  }
  if(detail==='universes'){
    const scopeAtOpen=generation
    const host=$('universes')
    const node=currentWorkspace().id
    if(universeView) universeView.show(node)
    else {
      const loader=document.createElement('div')
      loader.className='luma-skeleton page-load'
      loader.setAttribute('role','status')
      loader.setAttribute('aria-label','Loading Universes')
      host.replaceChildren(loader)
      const target=peer
      const send=coordinatorUniverseSender(target,scopeAtOpen)
      const localState=target?send({op:'status',entry:node}).catch(()=>null):null
      Promise.all([import('/universe-page.js'),localState]).then(async ([{universePage,universeClient,universeHttp,universeRelay},localState])=>{
        const recording=await recordingKey()
        if(view.route()!=='universes' || generation!==scopeAtOpen || $('desk').hidden || universeView) return
        accountUniverse??=universeClient(universeHttp())
        const linked=accountUniverse.unlocked() || await accountUniverse.status().then(value=>value.exists,()=>null)
        if(localState && !localState.available && linked===false){
          // First use on a paired client initializes the same coordinator graph as desktop.
          await send({op:'key'})
          localState=await send({op:'status'})
        }
        if(localState?.available) coordinatorUniverse??=universeClient(universeRelay(send))
        if(!loader.isConnected || generation!==scopeAtOpen || universeView) return
        function open(choice){
          universeView?.dispose()
          universeChoice=choice
          const local=choice==='local'
          universe=local?coordinatorUniverse:accountUniverse
          universeView=universePage(host,{client:universe,recordingKey:recording,
            runtime:local?{local:true,unlock:()=>send({op:'key'})}:target?universeRuntime:undefined,
            identity:local?localState.id:localState?.linkedId,spaces:linked && localState?.available?{active:choice,local:localState.id,localLabel:'Coordinator',
              linked:localState.linkedId||'Account',destination:async()=>{
                const other=local?accountUniverse:coordinatorUniverse
                if(!local && !other.unlocked()) await other.unlockWithDataKey(()=>send({op:'key'}))
                return other
              },open:next=>{
                history.replaceState(history.state,'',workspacePath('universes'))
                open(next)
              }}:undefined,
            link:id=>workspacePath('universes',id),navigate:id=>view.go('universes',true,id),
            classify:target?(id,draft)=>task('universeClassify',{id,draft,...(local?{scope:'local'}:{})}):undefined,
            devices:()=>(latest?.devices||[]).filter(d=>d.platform!=='web' && !d.shared && d.accountId==='owner'),
            deviceScope:()=>local?localState.id:target?.pool,
            mentionReferences:references,discover,references:id=>(latest?.workflows||[]).filter(row=>universeReferences(JSON.stringify(row)).includes(id)).map(row=>row.name)})
          universeView.show(currentWorkspace().id)
        }
        const requested=new URLSearchParams(location.search).get('space')
        open(localState?.available && (!linked || requested && requested!==localState.linkedId || localState.entryLocal ||
          (!requested && !node && universeChoice!=='linked'))?'local':'linked')
      }).catch(error=>{if(loader.isConnected) host.textContent=error.message||'Could not load Universes. Reopen this page to try again.'})
    }
  }else if(universeView){
    universeView.dispose()
    universeView=undefined
  }
  phone.sync()
  refreshMethods()
  updatePageLoading()
  if(detail==='desktops') showDesktops()
  else closeDesktops()
  screen?.status()
  syncRemotes()
  if(detail==='beams' && !beamPage){
    const host=$('beams')
    import('/beam-view.js').then(({mountBeams,beamSetupPrompt})=>{
      if(view.route()==='beams' && !beamPage) beamPage=mountBeams(host,{
        send:beamSend,portal:true,go:page=>view.go(page),openChat:id=>showChat(id),machines:()=>latest?.devices||[],
        async startSetup(target,browser){
          const {chatId}=await submitLuma(beamSetupPrompt(browser),undefined,undefined,{target})
          if(view.route()==='beams') showChat(chatId)
        }
      })
    }).catch(()=>{if(view.route()==='beams') host.textContent='Could not open Beams. Reopen Remotes to try again.'})
  }
  else if(detail!=='beams' && beamPage){beamPage.stop();beamPage=undefined}
  syncBeamWorkflows(detail)
  if(detail==='browsers') showBrowsers()
  else closeBrowsers()
  if(move && move.page!==detail) closeMove()
  if(detail!=='chat') previews?.close()
  agent.syncOutputs()
  followRun()
  handoff.sync()
  if(outbound && outbound.page!==detail) outbound.close()
  if(detail!=='advanced') $('advanced-tmux').open=false
  if(inventory && !inventory.active() && !inventory.kept()) clearInventory()
  if(detail!=='chat') agent.closeFiles()
  // One set of review controls, reachable from chat and Constellation.
  if(detail==='machines'){
    $('machines').before($('offers'))
    if(latest) view.showMap(latest)
  }
  else if(!popup && !agentLog.closest('.message') && $('offers').previousElementSibling!==agentLog) $('offers').before(agentLog)
  if(!peer || !latest) return
  if(chats) handoff.waiting(chats.list())
  renderMachineWarning()
  if(detail==='chat'){
    sizeEditor()
    if(fine.matches && !document.querySelector('dialog[open]')) focusEditor()
  }
  if(detail==='clips' && online && !recheck && !paused) clipboard.render(latest)
  if(detail==='advanced'){
    renderAdvanced()
    $('advanced-title').focus({preventScroll:true})
  }
  if(detail==='organizer') void organize.open()
})
let changes,passportSession,signingOut=false
try{changes=new BroadcastChannel('luma.workspace.sessions')}catch{}

// Carry only the current named panel to sign-in. Never copy the URL, a
// pairing link, a pool identifier or a chat draft into the sign-in flow.
const continueLogin=$('auth-passport'),headerLogin=$('account-login')
let guestProject,rememberDevice,loginAttempt
function signInLink(){
  const page=view.route()
  const suffix=page==='overview'||page==='chat'?'':'-'+page
  $('workspace-login').href='/#signin-workspace'+suffix
  $('workspace-signup').href='/#signup-workspace'+suffix
}
function accountHeader(){
  $('account-name').textContent=account?.email||''
  profileName(account?.name||account?.email||'Account',account?.email,account?'Signed in · Web workspace':'')
  headerLogin.hidden=!!account
  // One preference control follows the account across login and sign-out.
  const guest=$('guest-actions'),picker=guest.querySelector('details')
  guest.hidden=!!account
  picker.open=false
  const host=account?$('account-panel').querySelector('.appearance'):picker
  host.append(document.querySelector('luma-appearance'))
  releaseLogin()
  $('auth-error').hidden=true
}
function configureLogin(project){
  guestProject=project?.passportClientId?project:null
  const registration=project?.email===true && project.signup!==false
  $('auth-subtitle').textContent=guestProject?
    project.signup===false?'Use your existing kaikoh.io account. New registrations are closed.':
      'Sign in or create an account on kaikoh.io to see your devices and chats.':
    'Access your workspace, devices and chats.'
  continueLogin.hidden=!guestProject
  $('workspace-login').hidden=!!guestProject
  $('workspace-signup').hidden=!!guestProject || !registration
}
for(const link of [$('workspace-login'),$('workspace-signup')]) link.addEventListener('click',()=>rememberDevice?.())
function releaseLogin(){
  clearTimeout(loginAttempt?.timer)
  loginAttempt=null
  headerLogin.disabled=continueLogin.disabled=false
  continueLogin.removeAttribute('aria-busy')
}
window.addEventListener('pagehide',releaseLogin)
headerLogin.onclick=continueLogin.onclick=async event=>{
  if(account || $('signin').hidden || loginAttempt) return
  if(!guestProject) return $('workspace-login').click()
  const trigger=event.currentTarget
  const attempt=loginAttempt={project:guestProject,version:generation,page:view.route()}
  const valid=()=>attempt===loginAttempt && !$('signin').hidden && !account &&
    attempt.version===generation && guestProject===attempt.project
  const fail=message=>{
    if(!valid()) return
    releaseLogin()
    $('auth-error').textContent=message
    $('auth-error').hidden=false
    trigger.focus()
  }
  headerLogin.disabled=continueLogin.disabled=true
  continueLogin.setAttribute('aria-busy','true')
  $('auth-error').hidden=true
  attempt.timer=setTimeout(()=>fail('Sign-in didn’t open. Please try again.'),12000)
  try{
    const [{startWorkspacePassport},{sequence}]=await Promise.all([import('/auth-client.js'),import('/passport-session.js')])
    await sequence(async()=>{
      if(!valid()) return
      rememberDevice?.()
      await startWorkspacePassport(attempt.project,attempt.page)
    })
  }catch{fail('Couldn’t start sign-in. Check your connection and browser storage, then try again.')}
}
window.addEventListener('hashchange',signInLink)
signInLink()
let methodsRequest
function refreshMethods(){
  const panel=$('passport-settings')
  if(!panel) return
  const email=account?.email
  if(!email || !binding || $('account-passport').hidden || $('workspace-account').hidden || $('desk').hidden){
    methodsRequest?.abort()
    methodsRequest=null
    panel.hidden=true
    panel.querySelector('ul').replaceChildren()
    return
  }
  if(document.hidden || methodsRequest) return
  const read=methodsRequest=new AbortController()
  const sessionBinding=binding
  const current=()=>read===methodsRequest && sessionBinding===binding && email===account?.email
  panel.hidden=false
  panel.querySelector('ul').setAttribute('aria-busy','true')
  const result=fetch('/api/session',{headers:{'X-Luma-Methods':'1','X-Luma-Binding':sessionBinding},
    cache:'no-store',credentials:'same-origin',redirect:'error',signal:signalFor(8000,read.signal)})
    .then(async response=>{
      if(!response.ok) return null
      const data=await response.json()
      return data.user?.email===email?data.methods??null:null
    }).catch(()=>null)
  import('/account-methods.js').then(async({showMethods})=>{
    if(!current()) return
    showMethods(panel,undefined)
    const methods=await result
    if(current()) showMethods(panel,methods)
  }).catch(()=>{
    if(!current()) return
    const list=panel.querySelector('ul')
    list.textContent='Reload to view sign-in methods.'
    list.setAttribute('aria-busy','false')
  }).finally(()=>{if(read===methodsRequest) methodsRequest=null})
}
function clearAccount(){
  universeView?.dispose();universeView=undefined
  accountUniverse?.lock()
  accountUniverse=undefined
  account=binding=key=null
  sessionExpires=0
  refreshMethods()
  available=false
  pools=[]
  reset()
}
function lostSession(problem){
  clearAccount()
  if(problem) status(problem,true)
  throw new Error(signInError)
}
function status(value,warn=false){
  // A late operation may still report a sign-in requirement after reset.
  // The guest page already presents that action.
  if(!account && value===signInError) return
  if($('status').textContent!==value) $('status').textContent=value
  $('status').classList.toggle('warn',warn)
}
// Only changes of connection state are announced. Relative age and the
// unambiguous local timestamp update independently of assistive announcements.
function health(){
  updatePageLoading()
  syncLuma()
  if(browserPage) showBrowsers()
  if(!online || failures || !(peer?.expires>Date.now()) || !(Date.parse(latest?.browserSession?.expiresAt)>Date.now()))
    syncMove()
  if(inventory && !inventory.active() && !inventory.kept()) clearInventory()
  clearTimeout(healthTimer)
  if(live && !watchedTurn()) followRun()
  handoff.sync()
  if(progress) elapsedRun()
  const bar=$('sync-health'),label=$('sync-label'),age=$('sync-age'),refresh=$('refresh')
  if(!peer) bar.hidden=refresh.hidden=true
  refresh.setAttribute('aria-busy',String(!!refreshRead))
  if(!peer){
    label.textContent=age.textContent=''
    age.removeAttribute('datetime')
    bar.removeAttribute('title')
    delete bar.dataset.state
    refresh.title='Refresh workspace'
    return
  }
  const elapsed=Math.max(0,Math.floor((Date.now()-lastSync)/1000))
  const state=!online?'offline':failures?'retry':!lastSync || recheck?'connecting':elapsed>=20?'stale':'fresh'
  if(bar.dataset.state!==state){
    bar.dataset.state=state
    // Poll silently while healthy. The retry control is useful only when
    // the coordinator is slow or unreachable and the browser has a network.
    refresh.hidden=state!=='stale' && state!=='retry'
    $('usage-sync').hidden=state==='fresh'
    renderAdvanced()
    if(continuation || resumable(turns.get(chatId)) || turns.get(chatId)?.scheduleDraft) paintTurn()
  }
  // A chat quota can recover between two coordinator polls. A completed
  // run slows those polls down, so use this existing health tick to resume
  // the transcript independently once its retry interval has elapsed.
  if(staleHistory && state==='fresh' && historyAfter && Date.now()>=historyAfter &&
      !working && !paused && !document.hidden && peer.expires>Date.now() && latest?.self===peer.id &&
      (!assistance?.session || handoff.manual())) void syncChats()
  const historyLabel=assistance?.session && !handoff.manual()?'Chat sync paused':'Syncing chats'
  const nextLabel=({offline:'Offline',retry:'Reconnecting',connecting:lastSync?'Checking access':'Connecting',
    stale:'Waiting for coordinator',fresh:staleHistory || Date.now()-lastHistory>=20000?historyLabel:'Synced'})[state]
  const quiet=state==='fresh' && !staleHistory
  if(bar.hidden!==quiet) bar.hidden=quiet
  if(label.textContent!==nextLabel) label.textContent=nextLabel
  const since=elapsed<10?'just now':elapsed<60?Math.floor(elapsed/5)*5+'s ago':elapsed<3600?Math.floor(elapsed/60)+'m ago':Math.floor(elapsed/3600)+'h ago'
  const relative=!quiet && lastSync?(state==='fresh'?'':'Last sync ')+since:''
  if(age.textContent!==relative) age.textContent=relative
  if(lastSync && age.dateTime!==new Date(lastSync).toISOString()){
    age.dateTime=new Date(lastSync).toISOString()
    bar.title='Last coordinator update '+new Date(lastSync).toLocaleString()
    refresh.title='Refresh workspace · '+bar.title
  }
  syncSend()
  hideStaleCheckpoints()
  if(!document.hidden && lastSync) healthTimer=setTimeout(health,elapsed<60?1000:15000)
}
function syncSend(){
  const t=head(chatId),linked=controlsLinked(t),active=linked || inFlight(t) && ownTurn(t,chatId)
  const disabled=working || !online || recheck || !latest || failures>0 ||
    linkedBusy(chatId) && !linked
  const send=$('send'),queue=$('session-queue')
  let stop=$('session-stop')
  const id=active?t.turnId:'',key=active?[generation,chatId,id,linked].join('/'):''
  // Replace the control when its turn changes. A pointer released after
  // a refresh cannot stop a replacement run, even in the same chat.
  if(stop.dataset.turn!==key){
    const replacement=stop.cloneNode(true)
    replacement.dataset.turn=key
    replacement.onclick=event=>{
      const row=head(chatId)
      if(replacement.isConnected && !replacement.hidden && row?.turnId===id &&
         (linked?controlsLinked(row):ownTurn(row,chatId,id))) interruptTurn('stop',event)
    }
    stop.replaceWith(replacement)
    stop=replacement
  }
  const typing=!!editor.value.trim()
  send.disabled=disabled
  // A verified owner can still interrupt an exact turn during read backoff.
  stop.disabled=working || !online || !latest || !peer || peer.expires<=Date.now()
  queue.disabled=disabled
  send.hidden=active && (linked || !screenCommand())
  stop.hidden=!send.hidden
  queue.hidden=!send.hidden || !typing || (!steering && !!queued.get(chatId))
  const reply=active && !steering && handoff.manualReply(chatId,$('target').value)
  const label=steering?'Steer':reply?'Send':'Queue'
  if(queue.textContent!==label){
    queue.textContent=label
    queue.setAttribute('aria-label',steering?'Steer task':reply?'Send follow-up':'Queue follow-up')
    queue.title=steering?'Send updated instructions':reply?'Send without confirming the device step':'Send after this task finishes'
    $('queue-help').textContent=reply?'Press Enter to send new instructions now. Sending a message does not confirm the device step.':
      'Press Enter to queue a follow-up after this task. Keep this tab open.'
  }
  if(!working && currentHistory() && !loadingChats && !historyWrites && !document.hidden) checkFollowUps()
  showFollowUp(queued.get(chatId))
}
function showFollowUp(entry){
  const bar=$('queued-follow-up'),label=bar.firstElementChild
  const copy=entry?(entry.review?'Needs review · ':'Queued · ')+entry.text:''
  if(label.textContent!==copy) label.textContent=copy
  bar.hidden=!entry
  $('edit-follow-up').hidden=!entry?.review
  $('edit-follow-up').disabled=working || !!editor.value || !!continuation || uploads.pending
  $('cancel-follow-up').disabled=working
  const cancel=entry?.review?'Discard':'Cancel'
  if($('cancel-follow-up').textContent!==cancel) $('cancel-follow-up').textContent=cancel
}
function holdFollowUp(id,turnId){
  if(!turnId || queued.get(id)?.turnId!==turnId) return
  queued.review(id)
  if(id===chatId && !queued.get(id)?.floating) editFollowUp()
}
function editFollowUp(){
  const entry=queued.get(chatId)
  if(!entry || editor.value || continuation || uploads.pending) return
  queued.remove(chatId)
  editor.value=entry.text
  chatRefs.restore(entry.bindings)
  uploads.restore(entry.savedFiles)
  editor.dispatchEvent(new Event('input'))
}
$('edit-follow-up').onclick=()=>{
  if(working) return
  editFollowUp()
  focusEditor()
}
$('cancel-follow-up').onclick=()=>{
  if(working) return
  queued.remove(chatId)
  syncSend()
  focusEditor()
}
function cancelRead(){
  refreshID++
  refreshRead?.abort()
  refreshRead=null
  clearTimeout(timer)
}
function reset(keepDrafts=false){
  $('workspace-preferences').close()
  $('workspace-connection').open=false
  universeView?.dispose()
  coordinatorUniverse?.lock()
  coordinatorUniverse=universeView=undefined
  universe=accountUniverse
  universeChoice=undefined
  remotes.close()
  accountView.reset()
  closeMove()
  closeComputer()
  handoff.reset()
  clearInventory()
  terminalWrite=accessRequest=undefined
  advancedTarget=''
  $('advanced-tmux').open=false
  $('advanced-machine').replaceChildren()
  $('advanced-machine').disabled=$('advanced-stop').hidden=$('advanced-screen').hidden=true
  for(const id of ['advanced-status','advanced-inventory','advanced-guide','advanced-attach']) $(id).textContent=''
  live?.stop()
  if(progress) showProgress()
  outbound?.close()
  previews?.close()
  dropEngine()
  generation++
  cancelRead()
  clearTimeout(grantTimer)
  if(!keepDrafts) poolDrafts.clear()
  pendingPool=null
  recheck=wakeQueued=false
  lastSync=failures=0
  fastThrough=stateAfter=lastHistory=historyAfter=historyFailures=historyWrites=0
  dismissed=''
  latestAccess=initiatedScreen=initiatedTarget=manualScreen=latest=chats=peer=null
  firstHistory=false
  runAlerts.reset()
  health()
  status('')
  staleHistory=loadingChats=false
  selectedMachine=''
  linkedFeed.clear()
  turns.clear()
  tmuxChecks.clear()
  lastRequests=''
  drafts.clear()
  queued.clear()
  chatRefs.restore()
  uploads.restore()
  results.cancel()
  results.sync()
  permissions.clear()
  screenDraft=undefined
  agent.reset()
  agentPreferences.reset()
  destinations.clear()
  recovering.clear()
  steering=continuation=null
  paintTurn()
  clearScreen()
  notice()
  clearTimeout(timer)
  work.reset()
  updateWaiting()
  closeBrowsers()
  closeDesktops()
  beamPage?.stop();beamPage=undefined
  beamWorkflows?.stop();beamWorkflows=undefined
  workflowPage.reset()
  automation.reset()
  clipboard.reset()
  organize.reset()
  view.reset()
  $('external-model').hidden=true
  editor.removeAttribute('aria-describedby')
  $('external-model').textContent=$('ai-description').textContent=''
  $('agent-settings').textContent=''
  $('agent-settings').hidden=true
  $('destinations').replaceChildren()
  delete $('destinations').dataset.key
  $('load-failed').hidden=true
  $('legacy-link')?.remove()
  $('offline-pools')?.remove()
  $('backup-browser').close()
  $('save-pool-key').hidden=true
  $('link-private').checked=true
  for(const id of ['machines','jobs','offers','target','pool-picker']) $(id).replaceChildren()
  $('desk').hidden=true
  $('connect').hidden=!account || !available
  $('signin').hidden=!!account
  if(!account){
    showUpdate(false)
    accountHeader()
    signInLink()
  }
  $('headline').textContent='Your Constellation'
  $('pool-duration').hidden=true
  $('pool-duration').textContent=''
  $('ticket').value=$('text').value=$('link').value=$('reply').textContent=''
  $('ticket').hidden=$('copy').hidden=true
  $('expires').textContent=''
}
function current(version){
  if(version!==generation || !binding) throw new Error(signInError)
}
function signalFor(ms,stop){
  const timeout=AbortSignal.timeout(ms)
  return stop && AbortSignal.any?AbortSignal.any([stop,timeout]):timeout
}
function throttled(response){
  const error=new Error('Too many requests. Wait a moment before trying again.')
  error.status=429
  const value=response.headers.get('Retry-After')
  if(value){
    const wait=/^\d+$/.test(value)?Number(value)*1000:Date.parse(value)-Date.now()
    if(Number.isFinite(wait) && wait>0) error.retryAfter=Math.min(wait,2147483647)
  }
  return error
}
function retryAt(error,count){
  if(error.status!==429) return 0
  const wait=error.retryAfter||Math.min(60000,10000*2**Math.min(count-1,3))
  return Date.now()+wait+Math.floor(Math.random()*350)
}
// Compare only verified session responses with this tab's original bundle.
// An older, slower request must not undo a more recent deployment check.
const revisionPattern=/^[0-9a-f]{16}$/
const [moduleRevision,...extraVersions]=new URL(import.meta.url).searchParams.getAll('v')
let sessionRead=0,lastRevisionRead=0,sessionExpires=0
function showUpdate(visible){
  const notice=$('workspace-update'),button=$('account-button')
  if(notice.hidden===!visible) return
  if(!visible && account && notice.contains(document.activeElement)) button.focus({preventScroll:true})
  notice.hidden=!visible
  button.toggleAttribute('data-update',visible)
  button.title=visible?'Account menu · Workspace update available':'Account menu'
  $('update-status').textContent=visible?'Workspace update available in the account menu.':''
}
async function readWorkspaceSession(headers,signal){
  const {readSession}=await import('/passport-session.js')
  return readSession({cache:'no-store',redirect:'error',headers,signal})
}
async function session(legacy=false,stop){
  const read=++sessionRead
  const version=generation
  const headers={'X-Luma-Workspace':'1'}
  if(!key) headers['X-Luma-Pools']='1'
  if(legacy) headers['X-Luma-Remember']='1'
  const {response,data:next}=await readWorkspaceSession(headers,signalFor(12000,stop))
  stop?.throwIfAborted()
  if(version!==generation) throw new Error(signInError)
  if(response.status===401) lostSession()
  if(response.status===429) throw throttled(response)
  if(!response.ok) throw Object.assign(new Error('Unable to verify sign-in.'),{status:response.status})
  const passport=!!next.supabase?.passportClientId
  $('account-passport').hidden=!passport || !next.user || next.provider!=='supabase'
  // A tab can open signed in and later lose its session through another tab.
  if(!account || !next.user) configureLogin(next.supabase)
  if(next.user===null) lostSession()
  if(!next.user?.email || typeof next.binding!=='string' || !next.binding) lostSession('Unable to verify sign-in.')
  if(binding && binding!==next.binding){
    // A regular wake can notice a switch before any message arrives. Stop
    // this operation and open the current account separately, without replay.
    checkAccount()
    lostSession()
  }
  if(account && account.email!==next.user.email) lostSession()
  if(!next.sync && available) lostSession('Cross-network sync is not enabled. Open Luma on a paired computer.')
  const imported=key || (next.sync && await accountKey(next.poolKey))
  if(version!==generation) throw new Error(signInError)
  key=imported
  account=next.user
  const shared=passport && next.provider==='supabase' && location.origin==='https://luma.kaikoh.io'
  if(shared) passportSession??=import('/passport-session.js').catch(()=>null)
  $('logout-scope').hidden=!shared
  unsent.describe()
  binding=next.binding
  const expires=Number(response.headers.get('X-Luma-Session-Expires'))
  if(Number.isSafeInteger(expires)) sessionExpires=Math.max(sessionExpires,expires)
  available=next.sync===true
  if($('account-name').textContent!==account.email) accountHeader()
  if($('passport-settings')?.hidden && !$('workspace-account').hidden) refreshMethods()
  const revision=response.headers.get('X-Luma-Revision')
  if(read>lastRevisionRead && !extraVersions.length && revisionPattern.test(moduleRevision) && revisionPattern.test(revision)){
    lastRevisionRead=read
    showUpdate(revision!==moduleRevision)
  }
  return next
}
// Bind the request to the initiating session as well as the HttpOnly cookie.
// A sign-in change in a different tab cannot redirect an in-flight message.
function sender(stop,operation){
  const version=generation,login=binding
  return async payload=>{
    current(version)
    stop?.throwIfAborted()
    if(sessionExpires && sessionExpires<=Date.now()+60000){
      await session(false,stop)
      current(version)
      if(login!==binding) throw new Error(signInError)
    }
    // Only replaceable reads get a shorter deadline. A mutating request may
    // already be running on the machine when a response takes a long time.
    const timeout=['transcript','pools'].includes(payload.op)?8000:operation==='state' && stop?12000:50000
    const response=await fetch('/api/tasks',{method:'POST',cache:'no-store',redirect:'error',
      headers:{'Content-Type':'application/json','X-Luma-Binding':login},
      body:JSON.stringify(payload),signal:signalFor(timeout,stop)})
    stop?.throwIfAborted()
    current(version)
    if(response.status===401) lostSession()
    if(!response.ok){
      // A portal-level denial is a revoked account grant. An encrypted
      // per-action denial from the coordinator is handled separately.
      if(response.status===403 && peer && operation!=='unpair' && (payload.pin===peer.pin && ['send','chatMessage','noteFile'].includes(payload.op) ||
          payload.id===peer.pool && ['transcript','saveTranscript'].includes(payload.op))){
        invalidate(revoked)
        throw new Error(revoked)
      }
      if(response.status===429) throw throttled(response)
      const error=new Error(response.status===403?'Access has changed. Refresh to check your account.':
        ['send','chatMessage'].includes(payload.op)?'No delivery confirmation. Check your coordinator and activity before resending.':
        'Could not sync this account. Try refreshing.')
      error.status=response.status
      throw error
    }
    const value=await response.json()
    stop?.throwIfAborted()
    current(version)
    return value
  }
}
function invalidate(message){
  pools=pools.filter(p=>p.pool!==peer?.pool)
  reset()
  status(message,true)
  if(pools.length && !document.hidden) void selectPool(firstPool()).catch(()=>status(message,true))
}
async function task(op,data={},id,stop,options){
  const target=peer,version=generation
  if(!target) throw new Error(signInError)
  try{
    const result=await exchange(target,op,data,id,sender(stop,op),options)
    stop?.throwIfAborted()
    current(version)
    return result.data
  }catch(error){
    if(version===generation && !stop?.aborted && (error.status===401 || (op==='state' && error.status===403)))
      invalidate(revoked)
    throw error
  }
}
// A one-off owner view. Keep names out of chat, machine cards and their
// background refresh cycle. Dropping the view also cancels the relay request.
let inventory,advancedTarget=''
const tmuxChecks=new Map()
function canOpenInventory(check){
  if(!check) return false
  if(!check.access) return !!inventoryDevice(check.target)
  // A navigation hint for the signed-in owner. It never authorizes a read.
  return latest?.account?.id==='owner' && latest.account.role==='owner' && latest.self===peer?.id &&
    latest.devices.some(d=>d.id===check.target && d.online && !d.shared && d.accountId==='owner' &&
      ['macos','linux'].includes(d.platform))
}
function rememberCheck(t,result){
  const receipt=tmuxReceipt(t,result)
  if(!canOpenInventory(receipt) || t.self && t.self!==peer?.id) return
  tmuxChecks.set(t.chatId,receipt)
  if(tmuxChecks.size>64) tmuxChecks.delete(tmuxChecks.keys().next().value)
}
function attendedScreen(id){
  const live=assistance?.session
  // This tab must have requested the exact, still approved screen. An
  // account-wide snapshot alone cannot confer access on a second browser.
  return live?.id && live.id===initiatedScreen && live.id===latest?.assistance?.session?.id &&
    live.target===id && id===initiatedTarget && screenDestination()===id && live.sender===peer?.id &&
    live.hosting===false && live.active===true && live.until>Date.now() &&
    !live.manual && live.id!==manualScreen?.id && !handoff.manual() &&
    screenTarget(assistance,id)?.canRequest===true ? live : undefined
}
function attendedInventory(id){
  const live=attendedScreen(id)
  if(live?.inventoryV1===true && screenTarget(assistance,id)?.inventoryV1===true) return live.id
}
function inventoryDevice(id='mac'){
  if(latest?.account?.id!=='owner' || latest.account.role!=='owner' ||
     !peer || latest.self!==peer.id || !(peer.expires>Date.now()) ||
     !(Date.parse(latest.browserSession?.expiresAt)>Date.now()) ||
     (id==='mac'?latest.browserSession.inventoryV1!==true:!directHost(id) && !attendedInventory(id))) return
  return latest.devices.find(d=>d.id===id && d.accountId===latest.account.id && d.shared===false &&
    d.online && ['macos','linux'].includes(d.platform))
}
// Only the bound owner workspace gets a direct terminal on its coordinator.
// Other hosts still need a grant from the selected destination.
function directHost(id){
  return id==='mac'?latest?.browserSession?.ownerTerminalV1:
    latest?.browserSession?.pairingV1 && screenTarget(latest.assistance,id)?.terminalDirect===true
}
function terminalScreen(target){
  if(directHost(target) && inventoryDevice(target) &&
    assistance?.session?.target!==target && latest.assistance?.session?.target!==target && !handoff.manual()) return {direct:true,id:'owner',target}
  const live=attendedScreen(target)
  if(live?.terminalV1!==true || live.terminalInline!==true || !inventoryDevice(target) || document.hidden || !available ||
    !online || paused || recheck || failures || Date.now()-lastSync>=20000 || screen?.reviewing || screen?.taskActive ||
    ['running','waiting'].includes(live.work?.stage) || [...turns.values()].some(t=>t.agent && (inFlight(t) || t.agent.handoff))) return
  return live
}
const validRef=ref=>typeof ref==='string' && /^[a-f0-9]{32}$/.test(ref)
// An absent array denotes an older, single-client host. A session marked
// "attached" in the inventory may belong to someone else entirely.
function terminalAllows(grant,op,ref){
  if(!grant || !validRef(ref)) return false
  const refs=Array.isArray(grant.terminalRefs)?grant.terminalRefs:undefined
  if(op==='terminalAttach') return refs?!refs.includes(ref):!grant.terminalRef
  return refs?refs.includes(ref):grant.terminalRef===ref
}
let terminalWrite,accessRequest
const terminalOps=['terminalAttach','terminalDetach','terminalFrame','terminalInput']
async function terminalCommand(op,live,ref,active,input,signal){
  const {id,target}=live
  const read=op==='terminalFrame',change=op==='terminalAttach'||op==='terminalDetach'
  const eligible=()=>{
    const current=terminalScreen(target)
    return current?.id===id && !current.direct && active() && !working && terminalAllows(current,op,ref)
  }
  if(terminalWrite || !eligible()) throw Error('Check the current screen and refresh tmux sessions.')
  const scope=generation
  if(!read) terminalWrite=live
  try{
    const result=await screenAPI('assist',{op,id,target,ref,...(op==='terminalInput'?{input}:{})},eligible,signal)
    if(result?.ok!==true || generation!==scope || terminalScreen(target)?.id!==id || !active() ||
       (!change && !eligible())) throw Error()
    if(read) return result.frame
  }catch(error){
    // The status says whether the grant was taken away or only the link was lost.
    throw Object.assign(Error(read?'Terminal unavailable. Check your screen access.':'Change not confirmed. Check the shared screen before trying again.'),{status:error?.status})
  }finally{
    if(!read && terminalWrite===live) terminalWrite=undefined
    if(change && scope===generation && assistance?.session?.id===id){
      cancelRead()
      await refreshState()
    }
  }
}
const advancedPage=$('advanced'),stage=advancedPage.parentElement,tmuxPanel=$('advanced-tmux')
const screenReady=()=>online && !document.hidden && !paused && !recheck && !failures && available &&
  peer?.expires>Date.now() && latest?.self===peer.id && Date.now()-lastSync<20000 &&
  $('connect').hidden && !$('desk').hidden && !stage.inert
const advancedReady=()=>screenReady() && !advancedPage.hidden
// Selecting a machine never sends a request. Bind an explicit click to its
// visible machine and the current account again after sign-in verification.
function canRequestAccess(target,source,thread){
  return screenReady() && !working && !!screen && !!chats &&
    (!thread || thread===(source==='chat'?activeChat():chatId) && target===screenDestination()) &&
    (source==='chat'?remotes.showing('desktops'):source==='desktops'?view.route()==='desktops' && !$('desktops').hidden:
      source==='pool'?!$('machines').closest('[data-page]').hidden:
      !advancedPage.hidden && target===advancedTarget && $('advanced-machine').value===target) &&
    latest.devices.find(d=>d.id===target)?.online!==false &&
    screenTarget(latest.assistance,target)?.canRequest===true && !desktopBlocked(screenTarget(latest.assistance,target)?.blocked) &&
    screenTarget(assistance,target)?.canRequest===true && !assistance.session && !latest.assistance.session && !handoff.manual() &&
    !document.querySelector(source==='chat'?'dialog[open]:not(#chat-remote-dialog)':'dialog[open]')
}
let desktopGuide,desktopBlocked=()=>''
function renderAdvanced(){
  if(!latest || !peer || advancedPage.hidden) return
  const picker=$('advanced-machine'),control=$('advanced-screen'),stop=$('advanced-stop')
  const ready=advancedReady(),owner=latest.account.id==='owner' && latest.account.role==='owner'
  const platforms={macos:'macOS',windows:'Windows',linux:'Linux'}
  const devices=latest.devices.filter(d=>d.shared===false && d.accountId===latest.account.id && Object.hasOwn(platforms,d.platform))
  if(!advancedTarget) advancedTarget=inventoryDevice()?.id || devices.find(d=>d.online)?.id || ''
  const device=devices.find(d=>d.id===advancedTarget)
  const options=devices.map(d=>[d.id,d.name+(d.online?'':' · Offline'),!d.online])
  if(!device) options.unshift(['',devices.length?'Choose a machine':'No connected computers',true])
  if(options.length!==picker.length || options.some(([id,name,disabled],i)=>picker[i].value!==id ||
    picker[i].text!==name || picker[i].disabled!==disabled)){
    picker.replaceChildren(...options.map(([id,name,disabled])=>Object.assign(new Option(name,id),{disabled})))
  }
  picker.value=device?.id||''
  picker.disabled=!ready || !!accessRequest || !devices.some(d=>d.online)
  const set=(id,text)=>{if($(id).textContent!==text) $(id).textContent=text}
  const here=ready && device?.online
  const supported=owner && here && device.platform!=='windows' && (device.id==='mac'?
    latest.browserSession?.inventoryV1===true:screenTarget(latest.assistance,device.id)?.inventoryV1===true)
  const authorized=here && screen && screenTarget(latest.assistance,device.id)?.canRequest===true &&
    screenTarget(assistance,device.id)?.canRequest===true
  const occupied=assistance?.session || latest.assistance?.session || handoff.manual()
  const current=authorized && assistance.session?.target===device.id && assistance.session
  const trusted=authorized && screenTarget(assistance,device.id)?.trusted===true
  const live=tmuxPanel.open && here && terminalScreen(device.id)
  const browse=tmuxPanel.open && here && inventoryDevice(device.id)
  set('advanced-status',!ready?'Waiting for a connection':!device?'Choose an online computer':
    [platforms[device.platform],device.id==='mac'?'Coordinator':'',device.online?'Online':'Offline'].filter(Boolean).join(' · '))
  set('advanced-inventory',!tmuxPanel.open?'':!owner?'Only the Constellation owner can check tmux sessions.':
    !here?'Choose an online computer to check sessions.':
    device.platform==='windows'?'Choose a supported Mac or Linux computer to check sessions.':
    !supported?'Update Luma on this computer to enable session checks.':
    browse?'Session names and terminal contents stay out of chat.':
    'Enable linked tmux access on this machine for an independent connection, or approve tmux in a screen session.')
  const help=$('advanced-help')
  $('advanced-sharing').hidden=!here || !desktopGuide
  if(desktopGuide && (!here || help.dataset.machine!==device.id || help.dataset.platform!==device.platform)){
    help.replaceChildren()
    help.dataset.machine=here?device.id:''
    help.dataset.platform=here?device.platform:''
    if(here) help.innerHTML=desktopGuide(device.platform)
  }
  control.hidden=!authorized || (!!occupied && !current)
  const blocked=authorized && desktopBlocked(screenTarget(latest.assistance,device.id)?.blocked)
  control.disabled=!!accessRequest || working || !!blocked
  control.textContent=current?'View screen':trusted?'Connect':'Request control'
  stop.hidden=!current
  stop.textContent=current?.active?'Stop sharing':'Cancel request'
  const sharingHint=trusted?'Full control · Connect without another approval.':'Either person can stop sharing at any time.'
  set('advanced-guide',blocked || (current?.permissionRequired?'Open Luma → Mac permissions on the selected Mac.':
    current && !current.active?current.connecting?'Connecting to the desktop…':'Waiting for screen approval on the selected machine.':
    current?'Screen sharing is on.':!authorized?'Screen control is unavailable for this computer.':
    occupied?'Finish the current screen session or handoff in chat first.':sharingHint))
  set('advanced-attach',!tmuxPanel.open || !supported?'':
    live?.direct?'Attach directly as the Constellation owner. Detach leaves the session running.':
    live?'Attach to see and type in tmux. Keep private steps off screen.':
    current && latest.assistance?.session?.terminalV1 && !latest.assistance.session.terminalInline?'Update Luma to use an inline terminal.':
    current && latest.assistance?.session?.terminalV1?'Finish Agent work and any handoff before attaching.':
    current?.active?'Browsing only. Ask for tmux access with your next screen request.':'')
  $('advanced-attach').classList.toggle('terminal-ready',!!live)
  if(inventory && !inventory.active() && !inventory.kept()) clearInventory()
  if(inventory) inventory.view?.sync()
  else if(browse) void mountInventory(device,live)
}
// The phone drawer and pairing sheet can cover Advanced without a route
// change. Drop any pending pane work and verify the list anew on return.
const advancedVisibility=new MutationObserver(()=>{
  if(!advancedPage.hidden) renderAdvanced()
})
advancedVisibility.observe(stage,{attributes:true,attributeFilter:['inert']})
advancedVisibility.observe($('connect'),{attributes:true,attributeFilter:['hidden']})
tmuxPanel.ontoggle=renderAdvanced
$('advanced-machine').onchange=()=>{
  clearInventory()
  advancedTarget=$('advanced-machine').value
  renderAdvanced()
}
function viewScreen(){
  view.go('chat')
  remotes.open('desktops')
}
function previousDesktop(target,snapshot=latest){
  const live=snapshot?.assistance?.session
  if(!snapshot || snapshot.self!==peer?.id || snapshot.account?.role!=='owner' ||
     !live?.id || live.id===initiatedScreen || live.target!==target || live.sender!==peer.id ||
     live.hosting || live.manual || ['running','waiting'].includes(live.work?.stage) ||
     live.until<=Date.now() || !screenTarget(snapshot.assistance,target)?.canRequest) return
  return live
}
async function reconnectDesktop(target){
  const version=generation,previous=previousDesktop(target)
  if(!previous || !screenReady() || accessRequest || working || view.route()!=='desktops' || handoff.manual()) return
  const current=()=>version===generation && view.route()==='desktops' && !document.hidden && !handoff.manual()
  accessRequest=target
  cancelRead()
  screenChoice()
  try{
    await session()
    const snapshot=await task('state')
    if(!current() || previousDesktop(target,snapshot)?.id!==previous.id) throw Error('The previous desktop changed.')
    const closed=await task('assist',{op:'stop',id:previous.id,target})
    if(!closed?.ok) throw Error('The previous connection could not be closed.')
    await refreshState()
    if(current()){
      if(!canRequestAccess(target,'desktops')) throw Error('Desktop access changed.')
      accessRequest=undefined
      await requestControl(target,'desktops')
    }
  }catch{
    if(current()) notice('Could not reopen the desktop. Refresh Desktops and try again.')
  }finally{
    if(version===generation){accessRequest=undefined;screenChoice();schedule()}
  }
}
async function requestControl(target,source='advanced',trustedOnly=false){
  if(working || accessRequest || !screenReady() || !target || !screenTarget(assistance,target)?.canRequest) return
  const blocked=desktopBlocked(screenTarget(latest.assistance,target)?.blocked)
  if(blocked) return notice(blocked)
  if(assistance?.session?.target===target && assistance.session.id===initiatedScreen) return viewScreen()
  if(!canRequestAccess(target,source)) return
  // A run of the open chat that waits for this very desktop is not left for a
  // blank chat: the chat, its draft and its target stay (plan 04).
  const scope=generation
  const waits=source!=='chat' && inFlight(head(chatId)) && await waitsOn(browserShell,target)
  if(scope!==generation || working || accessRequest || !canRequestAccess(target,source)) return
  // A standalone connection has its own composer, even on the same machine.
  // Keep the previous draft and its destination together in the chat list.
  const thread=source==='chat'?activeChat():waits?chatId:blankChat()
  if(source==='chat'){
    if(target!==screenDestination()){
      if(popup || editor.value || inFlight(head(chatId)) || continuation || ![...$('target').options].some(o=>o.value===target)) return
      $('target').value=target
      $('target').dispatchEvent(new Event('change'))
    }
  }else if(!waits){
    destinations.set(thread,target)
    showChat(thread,null)
  }
  const current=()=>canRequestAccess(target,source,waits?undefined:thread) &&
    (!trustedOnly || screenTarget(assistance,target)?.trusted===true)
  if(!current()) return
  accessRequest=target
  cancelRead()
  screenChoice()
  renderAdvanced()
  try{
    await screenAPI('assist',{op:'request',target,...(trustedOnly?{trustedOnly:true}:{})},current)
    if(scope!==generation) return
    if(source==='pool' && thread===chatId && assistance?.session?.target===target && !$('machines').closest('[data-page]').hidden) viewScreen()
    await refreshState()
    if(advancedReady() && !$('advanced-stop').hidden) $('advanced-stop').focus({preventScroll:true})
  }catch(error){
    if(scope===generation){
      await refreshState()
      const reason=scope===generation && desktopBlocked(screenTarget(latest.assistance,target)?.blocked)
      if(scope===generation) status(reason || (error.status===409 && error.message) || 'Screen request not confirmed. Refresh to check access before trying again.',true)
    }
  }finally{
    if(scope===generation){accessRequest=undefined;screenChoice();renderAdvanced();schedule()}
  }
}
$('advanced-screen').onclick=()=>{
  if(advancedReady() && !$('advanced-screen').hidden) void requestControl(advancedTarget)
}
$('advanced-stop').onclick=async()=>{
  const current=assistance?.session,stop=$('advanced-stop')
  if(!current || current.target!==advancedTarget || stop.hidden || stop.disabled) return
  stop.disabled=true
  try{await screen.command('assist-stop',current.id)}
  catch{status('Could not confirm the end of sharing. Check the selected computer.',true)}
  finally{stop.disabled=false}
}
function clearInventory(){
  const previous=inventory
  inventory=undefined
  previous?.release?.()
  previous?.controller.abort()
  previous?.view?.dispose()
  $('advanced-sessions').replaceChildren()
}
function viewingDesktop(viewer){
  if(!popup) return !feed.hidden
  return popup.target===viewer.target && currentHistory() && matchesPopup(head(popup.id))
}
function openInventory(trigger,viewer){
  if(working || !online || !peer || document.hidden || (viewer?!viewingDesktop(viewer):feed.hidden) ||
    document.querySelector('dialog[open]')) return
  const check=tmuxChecks.get(chatId)
  if(viewer){
    if(terminalScreen(viewer.target)?.id!==viewer.id) throw Error('Check the shared screen and finish any Agent work first.')
  }else if(!trigger?.isConnected || !currentHistory() || !canOpenInventory(check) ||
    check.turnId!==turns.get(chatId)?.turnId) return
  if($('live-assist')?.classList.contains('expanded')) void screen.command('assist-zoom')
  advancedTarget=viewer?.target||check.target
  tmuxPanel.open=true
  view.go('advanced')
}
async function mountInventory(device,live){
  const host=$('advanced-sessions'),scope=generation,controller=new AbortController()
  const sessionId=device.id==='mac'?undefined:attendedInventory(device.id)
  const client=live?.direct?crypto.randomUUID():undefined
  const source=peer,login=binding,owned={}
  const sameAccount=()=>generation===scope && source===peer && login===binding
  let attaching
  const direct=(op,ref,input,signal)=>task('workspaceTerminal',{target:device.id,client,op,ref,...(input?{input}:{})},undefined,signal)
  // Hold the same view across ordinary snapshots. An approval changing from
  // read-only to interactive needs a fresh set of short-lived client refs.
  const active=()=>inventory?.controller===controller && sameAccount() && tmuxPanel.open && advancedReady() &&
    device.id===advancedTarget && $('advanced-machine').value===device.id &&
    (!sessionId || attendedInventory(device.id)===sessionId) &&
    terminalScreen(device.id)?.id===live?.id && inventoryDevice(device.id)?.name===device.name
  const close=()=>{if(inventory?.controller===controller) clearInventory()}
  const load=async({countOnly})=>{
    if(!active()) throw Error('Reopen Advanced.')
    await session(false,controller.signal)
    if(!active()) throw Error('Reopen Advanced.')
    const result=client?await task('workspaceTerminal',{op:'inventory',target:device.id,countOnly,client},undefined,controller.signal):
      await task('inventory',{target:device.id,countOnly,...(sessionId?{sessionId}:{})},undefined,controller.signal)
    await session(false,controller.signal)
    if(!active()) throw Error('Reopen Advanced.')
    if(client){
      owned.terminalRef=result.terminalRef
      owned.terminalRefs=Array.isArray(result.terminalRefs)?result.terminalRefs:undefined
    }
    return result
  }
  // While its computer is away or its grant has ended the view stays, so
  // that each row can say why. It reads nothing then: load asks active().
  const kept=()=>inventory?.controller===controller && sameAccount() && tmuxPanel.open && !advancedPage.hidden &&
    device.id===advancedTarget && $('advanced-machine').value===device.id &&
    (terminalScreen(device.id)?.id ?? live?.id)===live?.id
  const access=()=>terminalAccess({browserOnline:online,device:latest?.devices.find(d=>d.id===device.id),
    live:terminalScreen(device.id),had:!!live,
    session:assistance?.session?.target===device.id && assistance.session.id===initiatedScreen?assistance.session:null})
  inventory={controller,active,kept,async release(){
    if(!client) return
    // Release only this view's direct clients. A pending attach may already
    // have reached the host. Never continue a cleanup under another login.
    const refs=new Set([...(owned.terminalRefs??[owned.terminalRef]),attaching])
    for(const ref of refs){
      if(!sameAccount()) break
      if(validRef(ref)) await direct('terminalDetach',ref).catch(()=>{}) // Lost tabs expire on the host.
    }
  }}
  try{
    const {sessionView}=await loadSessionView(host,controller.signal)
    if(!active()) return close()
    const command=async(op,ref,input)=>{
      if(!client) return terminalCommand(op,live,ref,active,input,controller.signal)
      if(!active() || attaching || !terminalAllows(owned,op,ref)) throw Error('Refresh this session.')
      if(op==='terminalAttach') attaching=ref
      try{
        const result=await direct(op,ref,input,controller.signal)
        if(!active() || !result?.ok || !terminalAllows(owned,op,ref)) throw Error('Session changed.')
        if(op==='terminalAttach'){
          if(owned.terminalRefs) owned.terminalRefs=[...owned.terminalRefs,ref]
          owned.terminalRef=ref
        }
        if(op==='terminalDetach'){
          owned.terminalRefs=owned.terminalRefs?.filter(r=>r!==ref)
          owned.terminalRef=owned.terminalRefs?.at(-1)
        }
        return result.frame
      }finally{if(op==='terminalAttach') attaching=undefined}
    }
    const grant=()=>active()?(client?owned:assistance.session):undefined
    const told={remote:true,online:()=>access().online,grant:()=>access().grant,
      ...(screenTarget(assistance,device.id)?.canRequest?{request:()=>requestControl(device.id)}:{})}
    const terminal=live?{...told,attach:ref=>command('terminalAttach',ref),detach:ref=>command('terminalDetach',ref),
      attached:()=>grant()?.terminalRef,refs:()=>grant()?.terminalRefs,
      frame:ref=>command('terminalFrame',ref),input:(ref,input)=>command('terminalInput',ref,input)}:told
    const manageSession=async change=>{
      if(!active() || attaching || owned.terminalRef || owned.terminalRefs?.length) throw Error('Detach before changing sessions.')
      const result=await task('workspaceTerminal',{op:'sessionManage',target:device.id,client,...change},undefined,controller.signal)
      if(!active() || !result?.ok) throw Error('Check the selected computer.')
      return result
    }
    const manage=client && (device.id==='mac'||screenTarget(latest.assistance,device.id)?.sessionManage)?
      {create:name=>manageSession({action:'create',name}),kill:ref=>manageSession({action:'kill',ref})}:undefined
    const view=sessionView({host,inline:true,active,load,close,machine:device.name,platform:device.platform,terminal,manage})
    if(active()) inventory.view=view
    else view.dispose()
  }catch{
    if(active()) host.textContent='Could not load tmux sessions. Reopen Advanced to try again.'
  }
}
function notice(message='',confirmed=false){
  $('screen-notice').classList.toggle('confirmed',confirmed)
  $('screen-notice').textContent=message
  $('screen-notice').hidden=!message
}
function closeDialog(){
  if(dialog.open) dialog.close()
  $('screen-dialog-content').replaceChildren()
}
function clearScreen(){
  clearTimeout(expiry)
  clearTimeout(freshness)
  const wasLive=!!assistance?.session
  assistance=null
  if(wasLive){
    if($('screen-notice').classList.contains('confirmed')) notice()
    if(inventory && !inventory.active() && !inventory.kept()) clearInventory()
    renderAdvanced()
  }
  if(wasLive) refreshComposer()
  $('live-frame')?.removeAttribute('src')
  closeDialog()
  screen?.status()
  syncRemotes()
  screenChoice()
  if(!latest) editor.placeholder=previewText
}
function node(type,content){
  const el=document.createElement(type)
  if(content!=null) el.textContent=content
  return el
}
// This guide only prepares prompts. Bind the names it displays to one
// verified owner and pool, including while the optional module loads.
const moveDialog=$('move-dialog')
let move
function moveOptions(){
  if(!available || !online || failures || !account || !binding || !(peer?.expires>Date.now()) ||
     latest?.self!==peer.id || latest.account?.id!=='owner' || latest.account.role!=='owner' ||
     !(Date.parse(latest.browserSession?.expiresAt)>Date.now()) || !latest.pool?.coordinatorId) return
  const rows=new Map(latest.pool.machines.map(row=>[row.id,row]))
  const own=latest.devices.filter(d=>d.accountId==='owner' && d.shared===false &&
    ['macos','linux','windows'].includes(d.platform) && rows.has(d.id))
  const current=own.find(d=>d.id===latest.pool.coordinatorId && rows.get(d.id).coordinator===true)
  if(!current) return
  const machines=own.filter(d=>d!==current && !rows.get(d.id).coordinator).map(({id,name})=>({id,name}))
  return {current:current.name,machines}
}
function closeMove(){
  if(!move) return
  const old=move
  move=null
  old.trigger.removeAttribute('aria-busy')
  old.panel?.dispose()
  if(moveDialog.open) moveDialog.close()
  // The focus goes back to the entry.
  if(!old.trigger.hidden) old.trigger.focus({preventScroll:true})
}
function syncMove(){
  const options=moveOptions()
  // Change coordinator has this one entry, and only the owner sees it.
  if($('move-coordinator').hidden!==!options) $('move-coordinator').hidden=!options
  if(move && (!options || !move.valid(options))) closeMove()
}
async function openMove(trigger){
  const options=moveOptions(),page='machines'
  if(!options || move || document.hidden || paused || recheck || view.route()!==page ||
    trigger.hidden || document.querySelector('dialog[open]')) return
  const stamp=JSON.stringify(options),scope=generation,source=peer,bound=binding
  const entry=move={page,trigger,valid:next=>scope===generation && source===peer && bound===binding &&
    page===view.route() && stamp===JSON.stringify(next)}
  trigger.setAttribute('aria-busy','true')
  try{
    const {hostMove}=await import('/host-move.js')
    if(move!==entry) return
    if(!entry.valid(moveOptions()) || document.hidden || paused || recheck || document.querySelector('dialog[open]'))
      return closeMove()
    entry.panel=hostMove($('move-panel'),{...options,agents:!!latest.engine?.agents,portalOrigin:location.origin,close:closeMove})
    trigger.removeAttribute('aria-busy')
    moveDialog.showModal()
    moveDialog.querySelector('[aria-selected=true]').focus({preventScroll:true})
  }catch{
    if(move!==entry) return
    closeMove()
    status('Couldn’t load the move guide. Refresh and try again.',true)
  }
}
$('move-coordinator').onclick=event=>openMove(event.currentTarget)
$('move-dismiss').onclick=closeMove
moveDialog.oncancel=event=>{event.preventDefault();closeMove()}
moveDialog.onclose=()=>{if(!moveDialog.open) closeMove()}
function button(parent,label,action,minor=true){
  const el=node('button',label)
  if(minor) el.className='minor'
  el.onclick=()=>run(action)
  parent.append(el)
}
// The coordinator holds immutable proposals. Bind a manual decision to the
// original sender, pool, job, destination, and (for an Agent) its live turn.
function reviewAction(job,turn,decision='review',trigger){
  if(working || outbound || !latest || !peer || document.querySelector('dialog[open]')) return
  const decline=decision==='decline',takeover=decision==='takeover',chatDecision=decision==='approveChat'
  const inline=takeover || decision==='approve' || chatDecision
  const grant=turn && !decline && !takeover && chatApprovalScope(job)
  if(chatDecision && !grant) return
  if(inline && (!turn || !trigger?.isConnected)) return
  const version=generation,source=peer,owner=latest.account.id,origin=activeChat(),surface=popup
  const page=turn?(surface?view.route():'chat'):'activity'
  const pending=state=>state.chatSessions?.find(t=>t.agent?.pending===job.id)
  const context=turn||pending(latest)
  const destination=latest.devices.find(d=>d.id===job.target)
  function proof(state){
    if(!state || version!==generation || peer!==source || state.self!==source.id || state.account.id!==owner ||
      !available || !online || paused || failures || recheck || document.hidden || peer.expires<=Date.now() ||
      (turn && (popup!==surface || (surface?!currentHistory() || !matchesPopup(turn):feed.hidden) ||
        wakeQueued || activeChat()!==origin || origin!==turn.chatId || turns.get(origin)?.turnId!==turn.turnId ||
        staleHistory || !chats?.needsReply(origin,turn.turnId)))) return
    const request=state.jobs.find(j=>j.id===job.id),device=state.devices.find(d=>d.id===request?.target)
    if(!request || request.from!==source.id || request.status!=='pending' || request.approvedUntil ||
       (request.fromAccountId && request.fromAccountId!==owner) || request.target!==job.target) return
    if(!decline && (request.canReview!==true || request.canApprove===false || !device?.online || device.shared!==false || device.platform==='web' ||
       device.accountId!==owner || !device.capabilities?.includes(request.action) || typeof request.value!=='string')) return
    const row=pending(state)
    if(row || context){
      if(!row || !context || row.chatId!==context.chatId || row.turnId!==context.turnId || !inFlight(row) ||
         state.chatSessions.some(t=>t!==row && t.agent?.pending===job.id) ||
         (row.self && row.self!==source.id) || (row.accountId && row.accountId!==owner)) return
      const step=row.agent.steps.find(item=>item.jobId===request.id)
      if(!decline && ((!state.agent?.enabled && !phoneTurn(state.agent,row)) || state.account.role!=='owner' || !step || step.target!==request.target || step.state!=='running')) return
      if(takeover && (row.agent.takeoverJob!==request.id || row.target!==request.target ||
        (row.requestedTarget && row.requestedTarget!==row.target) || row.scheduleId)) return
    }
    return JSON.stringify([request.id,request.createdAt,request.action,request.value,request.summary,device?.name,chatApprovalScope(request),
      row?.chatId,row?.turnId,row?.updatedAt,row?.target,row?.agent.provider,row && state.agent?.revision,row && state.agent?.runRevision])
  }
  const original=proof(latest)
  const changed='This request changed. Check the current proposal before reviewing it again.'
  if(!original) return status(changed,true)
  // Keep regular History requests on their existing one-shot confirmation
  // path. Only Agent proposals have a live step to recheck before approval.
  if(!context){
    if(!confirm('Run on '+destination.name+'?\n\n'+job.summary+(job.summary?.includes(job.value)?'':'\n\n'+job.value))) return
    return run(()=>{
      if(proof(latest)!==original) return status(changed,true)
      return task('approve',{},job.id)
    })
  }
  // The inline controls authorize only the exact, fully displayed proposal.
  // Both paths share one fresh-state check and one non-retrying dispatch.
  let submitted=false,modal,message,cancel,send,sendChat
  const close=()=>{
    if(outbound?.close!==close) return
    outbound=null
    modal?.close()
    modal?.remove()
    if(inline) trigger.removeAttribute('aria-busy')
  }
  const valid=()=>outbound?.close===close && proof(latest)===original &&
    (inline?trigger.isConnected && !document.querySelector('dialog[open]'):modal.open)
  const check=()=>{
    if(!submitted && !valid()){close();status(changed,true)}
  }
  outbound={close,page,check}
  const progress=text=>{if(inline) status(text);else message.textContent=text}
  const submit=async(forChat=false)=>{
    if(forChat && !grant) return
    if(working || submitted || !valid()) return check()
    if(inline) trigger.setAttribute('aria-busy','true')
    else{
      send.disabled=true
      if(sendChat) sendChat.disabled=true
    }
    progress('Checking the latest request…')
    await run(async()=>{
      if(!valid()) return check()
      const snapshot=await task('state')
      await session()
      current(version)
      if(!valid()) return check()
      render(snapshot)
      if(!valid()) return check()
      submitted=true
      if(cancel) cancel.disabled=true
      progress(takeover?'Preparing handoff…':decline?'Declining…':'Sending approval…')
      try{
        if(takeover){
          const result=await task('sessions',{op:'takeover',jobId:job.id,chatId:origin,turnId:turn.turnId})
          if(result?.ok!==true) throw Error()
        }else await (decline?task('resolve',{status:'cancelled'},job.id):task('approve',forChat?{scope:'chat'}:{},job.id))
        if(valid()) status(takeover?'Request cancelled. Waiting for the manual step.':decline?'Request declined.':'Approved. Waiting for the machine’s receipt.')
      }catch{
        if(valid()) status('Decision unconfirmed. Checking History for the latest status.',true)
      }finally{close()}
    })
    if(outbound?.close===close) close()
  }
  if(inline) return submit(chatDecision)
  modal=node('dialog')
  const title=node('h2',decline?'Decline this action?':'Confirm this action')
  modal.className='outbound-review'
  title.id='outbound-title'
  title.tabIndex=-1
  modal.setAttribute('aria-labelledby',title.id)
  const controls=node('div')
  send=node('button',decline?'Decline action':grant?'Approve once':'Approve & run on '+destination.name)
  cancel=node('button','Cancel')
  message=node('p',decline?'This cancels only the pending request.':grant?'For this chat only · '+grant:
    'This allows one run. The machine will send a receipt when it finishes.')
  message.setAttribute('role','status')
  controls.className='outbound-buttons'
  cancel.className='minor'
  controls.append(cancel,send)
  if(grant){
    message.id='outbound-chat-scope'
    sendChat=node('button','Approve for this chat')
    sendChat.className='minor'
    sendChat.setAttribute('aria-describedby',message.id)
    sendChat.onclick=event=>{if(event.isTrusted) void submit(true)}
    controls.append(sendChat)
  }
  modal.append(title,actionDetails(job,destination),message,controls)
  cancel.onclick=modal.onclose=close
  send.onclick=()=>submit()
  document.body.append(modal)
  modal.showModal()
  title.focus()
}
const pageMachine=()=>$('target').value||(!$('target').length && !selectedMachine?'mac':'')
// Once granted, the viewer stays bound to its original machine, even if
// the popup closes over a different chat. A new request uses its own picker.
function screenDestination(){
  if(initiatedScreen && (assistance?.session?.id===initiatedScreen || latest?.assistance?.session?.id===initiatedScreen))
    return initiatedTarget
  return popup?.target||pageMachine()
}
const screenOptions=a=>a?.targets??(a?.available?[{id:'mac',canRequest:a.canRequest}]:[])
const screenTarget=(a=assistance,id=screenDestination())=>screenOptions(a).find(d=>d.id===id)
const screenName=()=>{
  const item=screenTarget()||screenOptions(assistance).find(d=>d.canRequest)||screenOptions(assistance)[0]
  return latest?.devices.find(d=>d.id===item?.id)?.name||item?.name||'Coordinator Mac'
}
const screenSelected=()=>!!screenTarget() && (!assistance?.session || (assistance.session.target||'mac')===screenDestination())
function labelScreenControl(button,target,live){
  const trusted=target?.canRequest && target.trusted===true
  button.textContent=live?'View screen':trusted?'Connect':'Request control'
  button.title=desktopBlocked(target?.blocked) || (live?'View screen':trusted?'Full control · Connect without another approval.':
    target?.canRequest?'Request screen control. Either person can stop sharing.':
    'The owner can allow screen requests in Constellation on this machine.')
}
function screenChoice(){
  showDesktops()
  for(const button of $('machines').querySelectorAll('[data-screen-target]')){
    const id=button.dataset.screenTarget
    const live=assistance?.session?.target===id && assistance.session.id===initiatedScreen
    const target=screenTarget(assistance,id)
    labelScreenControl(button,target,live)
    button.disabled=!screen || !!accessRequest || !target?.canRequest || !!desktopBlocked(target?.blocked) ||
      !live && !!(assistance?.session || latest?.assistance?.session || handoff.manual())
  }
}
function addScreenControl(card,id,access){
  const target=screenTarget(access,id)
  if(!target) return
  const control=node('button')
  control.className='minor'
  control.dataset.screenTarget=id
  control.disabled=true
  labelScreenControl(control,target)
  control.onclick=()=>{if(control.isConnected && !control.disabled) void requestControl(id,'pool')}
  card.append(control)
}
function renderScreen(next){
  if(!screen || !available || (!screenOptions(next).length && !next?.ended) || document.hidden) return clearScreen()
  const live=next.session
  if(live && (live.id!==initiatedScreen || live.hosting || (live.target||'mac')!==initiatedTarget ||
      initiatedTarget!==screenDestination() || !screenTarget(next)?.canRequest ||
      live.sender!==peer?.id || live.id===dismissed || live.until<=Date.now())){
    return clearScreen()
  }
  if(assistance?.session?.id!==live?.id){
    clearTimeout(freshness)
    closeDialog()
  }
  // A person controls a guided screen. Even if the Mac offers reviewed
  // Agent steps, this session stays manual until it ends.
  if(live && !handoff.sameScreen(live.id)) return clearScreen()
  if(live && handoff.manual() && live.id!==manualScreen?.id) manualScreen={id:live.id}
  assistance=live && live.id===manualScreen?.id?{...next,session:{...live,agent:false,automation:false,work:undefined}}:next
  // The shared toolbar also serves native viewers. Only advertise its
  // controls here once this tab has independently verified the grant.
  if(live?.terminalV1 && !terminalScreen(live.target))
    assistance={...assistance,session:{...assistance.session,terminalV1:false,terminalRef:undefined,terminalRefs:undefined}}
  if(live) refreshComposer()
  clearTimeout(expiry)
  if(live){
    expiry=setTimeout(()=>{clearScreen();void refreshState()},Math.max(0,live.until-Date.now()))
  }
  screenChoice()
  if(live){
    const placeholder=live.active && assistance.session.agent?'Try Agent: click “Compose” or Agent: scroll down':previewText
    if(editor.placeholder!==placeholder) editor.placeholder=placeholder
  }
  screen.status()
  syncRemotes()
}

const taskControls=['goal','takeover','resumeGoal','stopGoal']
const operations=new Set(['request','frame','heartbeat','input','plan','run','discard','stop',...terminalOps,...taskControls])
async function screenAPI(path,data,guard,signal){
  const current=peer, identity=binding, email=account?.email, live=assistance?.session
  const id=live?.id, op=data.op
  const guided=op==='request' && handoff.screenGate()
  if(!current || !identity || path!=='assist' || !operations.has(op)) throw new Error(screenError)
  function valid(){
    if(document.hidden || !available || !screenTarget()?.canRequest || current!==peer ||
        identity!==binding || email!==account?.email) return false
    if(!screenSelected() || data.target!==screenDestination()) return false
    if(taskControls.includes(op) && (!assistance.session?.automation || live?.id===manualScreen?.id ||
       handoff.manual() || !guard?.(data.chatId))) return false
    if(op==='request') return !assistance.session && (guided?guided.valid():!handoff.manual())
    if(op!=='stop' && !handoff.sameScreen(id)) return false
    if((op==='plan'||op==='run') && (id===manualScreen?.id || handoff.manual())) return false
    const s=assistance.session
    return s && !s.hosting && (s.target||'mac')===initiatedTarget && id===initiatedScreen && s.id===id && id===data.id && s.sender===current.id && s.until>Date.now() &&
      (op==='stop' || (s.active && (!['run','plan'].includes(op) || s.agent)))
  }
  try{
    // Frame polling, direct input and agent steps each require a current website session.
    await session(false,signal)
    if((guard || terminalOps.includes(op)) && !guard?.()) throw Object.assign(new Error(screenError),{status:409})
    if(!valid() || ((op==='plan'||op==='run') && data.chatId!==activeChat())) throw new Error(screenError)
    if(op==='stop'){
      dismissed=id
      clearScreen()
    }
    const request=guided?.handoffId?{...data,handoffId:guided.handoffId}:data
    const result=await task('assist',request,undefined,signal)
    // A relay round trip can outlast the website session. Recheck before showing sensitive content.
    if(op==='frame' || op==='heartbeat' || op==='plan' || taskControls.includes(op) || terminalOps.includes(op)) await session(false,signal)
    if(op!=='stop' && !valid()) throw new Error(screenError)
    if(op==='frame'){
      const unchanged=result.unchanged===true && !result.image && typeof data.frameTag==='string' &&
        result.frameTag===data.frameTag && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.frameTag)
      if(!unchanged && (typeof result.image!=='string' || result.image.length>650000 || !result.image.startsWith('data:image/jpeg;base64,')))
        throw new Error('Screen image unavailable.')
    }
    if(op==='heartbeat' && result?.ok!==true) throw new Error(screenError)
    if(op==='frame' || op==='heartbeat'){
      clearTimeout(freshness)
      freshness=setTimeout(()=>{
        if(assistance?.session?.id!==id) return
        clearScreen()
        notice('Screen updates paused. Refresh to check the connection.')
      },12000)
    }
    if(op==='request'){
      initiatedScreen=result.session?.id
      initiatedTarget=data.target
      if(initiatedScreen && guided) manualScreen={id:initiatedScreen,key:guided.key}
      renderScreen(result)
    }
    return result
  }catch(error){
    if(!signal?.aborted && current===peer && id===assistance?.session?.id &&
       ((op==='frame' && error.status!==429) || error.status===403 || !error.status)){
      clearScreen()
      if(op==='frame') notice('The screen connection ended. Refresh to check access on the selected computer.')
      schedule()
    }
    throw error
  }
}
function esc(value){
  return String(value).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
}
function screenButton(action,label,kind='',id=''){
  return '<button type="button" data-do="'+esc(action)+'" data-id="'+esc(id)+'" class="btn '+esc(kind)+'">'+esc(label)+'</button>'
}
function modal(title,content){
  $('screen-title').textContent=title
  $('screen-dialog-content').innerHTML=content
  dialog.showModal()
  ;($('live-text')||$('live-goal'))?.focus()
}
const actions=new Set(['assist-open-chat','assist-save-chat','assist-request','assist-reconnect','assist-stop','assist-type','assist-send','assist-up','assist-down',
  'assist-terminal','assist-detach',
  'assist-zoom','assist-run','assist-discard','assist-task','assist-goal','assist-takeover','assist-resumeGoal','assist-stopGoal'])
$('desk').addEventListener('click',async event=>{
  const el=event.target.closest('button[data-do]')
  if(!el || el.disabled) return
  const {do:action,id}=el.dataset
  if(action==='close') return closeDialog()
  if(!actions.has(action) || !screen || !peer) return
  notice()
  el.disabled=true
  try{await screen.command(action,id)}
  catch(error){if(peer) notice(error.message)}
  finally{if(el.isConnected) el.disabled=action==='assist-request' && (!screenTarget()?.canRequest || !screenSelected())}
})
dialog.addEventListener('close',()=>{if(!dialog.open) $('screen-dialog-content').replaceChildren()})
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && !document.querySelector('dialog[open]') && $('live-assist')?.classList.contains('expanded'))
    void screen.command('assist-zoom')
})
// Screen assistance is optional. A missing panel must not disable ordinary messages.
let latestAccess
import('/assist.js').then(({assistancePanel,desktopGuide:guide,desktopBlocked:block})=>{
  desktopGuide=guide
  desktopBlocked=block
  screen=assistancePanel({
    relay:true,explicitButton,
    canReconnect:ended=>ended.id===initiatedScreen && ended.target===initiatedTarget && !handoff.manual() && screenReady(),
    canSaveScreenChat:()=>!!chats && !loadingChats,
    taskChat(){
      if(!remotes.showing('desktops')) return
      const chatId=activeChat()
      if(!chats || !chatId || chats.linkedTurn(chatId) || inFlight(head(chatId)) || historyWrites) return null
      if(!chats.hasLocal(chatId)) return {chatId}
      const previousTurnId=chats.latestReceipts().get(chatId)
      return previousTurnId && chats.hasReceipt(chatId,previousTurnId)?{chatId,previousTurnId}:null
    },
    async screenChat(data){
      const source=chats,session=assistance?.session
      if(!source || !peer || peer.id!==latest?.self || peer.expires<=Date.now() || !session?.active ||
        session.hosting || session.manual || data.target!==(session.target||'mac')) return false
      const turn=screenTaskTurn(data)
      historyWrites++
      try{
        await source.screenTask(turn)
        if(source!==chats) return false
        destinations.set(turn.chatId,turn.target)
        historySynced()
      }catch(error){
        if(source===chats) historyError(error)
        throw error
      }finally{
        if(source===chats) historyWrites--
      }
      drawChats()
    },
    openScreenChat(id){
      if(!chats?.hasLocal(id) || peer?.id!==latest?.self) return notice('This chat is no longer available.')
      remotes.close()
      if(popup?.id!==id) showChat(id)
    },
    state:()=>({assistance,self:peer?.id}),destination:screenDestination,selected:screenSelected,machineName:screenName,api:screenAPI,refresh:refreshState,button:screenButton,esc,modal,
    before:$('screen-notice'),$:selector=>document.querySelector(selector),
    toast:notice,close:closeDialog,chatId:activeChat,
    terminal:{
      open(live){remotes.close();openInventory(null,live)},
      async detach(live){
        const chat=activeChat(),surface=popup
        const active=()=>surface===popup && chat===activeChat() && viewingDesktop(live) &&
          !document.querySelector('dialog[open]:not(#chat-remote-dialog)')
        await terminalCommand('terminalDetach',live,live.terminalRef,active)
        if(active()) notice('Detached the Luma client. Screen sharing is still on.',true)
      }
    },
    icon:()=>'<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="3"/><path d="M8 21h8m-4-4v4"/></svg>'
  })
  if(peer && latestAccess) renderScreen(latestAccess)
  renderAdvanced()
  latestAccess=null
}).catch(()=>{clearScreen()})

$('target').addEventListener('change',()=>{
  if(assistance?.session && (assistance.session.target||'mac')!==pageMachine()){
    $('target').value=selectedMachine
    notice('Stop screen control before switching machines.')
    return
  }
  selectedMachine=$('target').value
  destinations.set(chatId,selectedMachine)
  refreshComposer()
  if(assistance) screenChoice()
  paintTurn()
})
function permissionContext(){
  const turn=turns.get(chatId),target=$('target').value
  return {agent:chatAgent(latest?.agent,target),chatId,target,scope:peer?.pool,machineName:$('target').selectedOptions[0]?.textContent,
    eligible:!!(chatId && latest?.account?.role==='owner' && latest.self===peer?.id &&
      !continuation && !turn?.parentChatId && !turn?.goalId && !turn?.agentGoalId && !turn?.scheduleId && !screenCommand())}
}
function agentChat(ctx){
  return ctx.eligible && (ctx.agent?.enabled || ctx.agent?.phoneOnly) && ctx.agent.chatProviders===true && ctx.agent.lumaAgent===true
}
function syncChatControls(){
  const ctx=permissionContext(),unified=agentChat(ctx)
  permissions.sync(ctx)
  uploads.sync(unified && !ctx.agent.phoneOnly,ctx.chatId)
  return ctx
}
function providerInfo(state,useAgent,selection){
  if(useAgent){
    const {name,external}=selection||state.agent
    const engine=name||'Agent provider'
    // The task destination can differ from the computer providing the AI.
    const host=selection?.host||state.pool?.coordinatorId||'mac'
    const machine=state.devices?.find(d=>d.id===host && d.platform!=='web')?.name||'your paired computer'
    return {engine,external:!!external,
      disclosure:'Luma Intelligence sends your prompt, recent messages and tool results to '+
        engine+', your selected provider on '+machine+'. Your provider’s rates and limits apply.'}
  }
  const model=state.intelligence
  const enabled=state.canThink && model?.enabled!==false
  const engine=enabled?(model?.name||'On-device AI'):'Set up Chat'
  const external=enabled && model?.local===false
  return {enabled,engine,external,disclosure:engine+' can receive prompts, recent messages and app names for matching. API charges may apply.'}
}
function showProvider(state,screenInput){
  const ctx=syncChatControls()
  const useAgent=(state.agent?.enabled || agentChat(ctx)) && !screenInput
  const {engine,external,disclosure}=providerInfo(state,useAgent,permissions.selection(ctx))
  const alert=$('external-model'),hint=$('agent-description')
  const agentText=agentChat(ctx)?'':useAgent?engine+' · Automatic progress':
    screenInput?'Mac screen command · Kept out of chat history':engine
  hint.hidden=!agentText
  if(hint.textContent!==agentText) hint.textContent=agentText
  const empty=chatId && chats && !head(chatId) && !chats.hasLocal(chatId)
  alert.hidden=!external || (!screenInput && !empty)
  const warning=alert.hidden?'':screenInput
    ?engine+' can receive screen instructions to suggest steps. API charges may apply.':disclosure
  if(alert.textContent!==warning) alert.textContent=warning
  const turn=head(chatId),active=inFlight(turn) && !screenInput
  const description=[agentText && hint.id,warning && alert.id,
    active && !steering && (turn.linked && !controlsLinked(turn)?'session-detail':'queue-help')].filter(Boolean).join(' ')
  if(description!==(editor.getAttribute('aria-describedby')||'')){
    if(description) editor.setAttribute('aria-describedby',description)
    else editor.removeAttribute('aria-describedby')
  }
  if(!assistance?.session){
    const placeholder=steering?'Change the plan…':active && turn.linked && !controlsLinked(turn)?'Reply when this task finishes…':active?
      handoff.manualReply(chatId,$('target').value)?'Send a follow-up…':'Queue a follow-up…':previewText
    if(editor.placeholder!==placeholder) editor.placeholder=placeholder
  }
}
// State and watch events contain routing markers only. Project safe fields
// explicitly, so even a detailed status never enters alerts or the sidebar.
const inputLabels={question:'Question',approval:'Approval',browser:'Browser',computer:'Your turn',manual:'Your turn'}
function computerDevice(state,id){
  if(state.agent?.canConfigure!==true) return
  return state.devices?.find(d=>d.id===id && d.online===true && !d.shared && d.accountId===state.account.id &&
    d.platform!=='web')
}
function waitingInput(state,t){
  const h=t?.agent?.handoff
  if(!h || t.state!=='running' || t.agent.pending || !t.chatId || !t.turnId ||
    state?.self!==peer?.id || state?.account?.id!=='owner' || state.account.role!=='owner' ||
    state.agent?.enabled!==true || state.agent.canConfigure===false ||
    (t.self && t.self!==state.self) || (t.accountId && t.accountId!==state.account.id) ||
    typeof h.id!=='string' || !h.id || h.id.length>128 || !Object.hasOwn(inputLabels,h.kind) ||
    (h.kind==='computer' && ((t.requestedTarget||t.target)!==t.target || !computerDevice(state,t.target)))) return
  return {id:t.chatId,turnId:t.turnId,handoffId:h.id,label:inputLabels[h.kind],generation}
}
// The opt-in and active lock live in this document only. No preference,
// device ID or notification payload goes to a notification service.
const runAlerts=agentAlerts()
function agentAlerts(){
  const card=$('run-alert-settings'),toggle=$('run-alert-toggle'),info=$('run-alert-state')
  const supported=window.isSecureContext && typeof window.Notification==='function' &&
    typeof Notification.requestPermission==='function' && typeof navigator.locks?.request==='function'
  const permission=()=>supported?Notification.permission:'unsupported'
  const eligible=s=>s?.account?.role==='owner' && s.agent?.canConfigure===true && s.self===peer?.id
  const same=(a,s=latest)=>a===choice && peer===a.source && binding===a.binding && account?.name===a.profile &&
    peer?.expires>Date.now() && available && eligible(s) && s.account.id===a.owner
  let choice,reason='',background,notice,displayed,jump
  function paint(){
    card.hidden=!eligible(latest)
    const on=!!choice?.release,asking=!!choice && !on
    const blocked=!supported?'This browser can’t show alerts from an open tab.':
      permission()==='denied'?'Notifications are blocked. Allow them in your browser’s site settings to enable alerts.':''
    toggle.disabled=!!blocked
    toggle.setAttribute('aria-disabled',String(asking || !!blocked))
    toggle.setAttribute('aria-checked',String(on))
    const label=on?'On':'Off'
    if(toggle.textContent!==label) toggle.textContent=label
    const message=blocked || reason || (asking?'Waiting for permission…':
      'Only for this tab and Constellation. Reloading, signing out or switching Constellations turns alerts off.')
    if(info.textContent!==message) info.textContent=message
  }
  function dismiss(){
    const prior=notice
    notice=displayed=null
    prior?.close()
  }
  function stopReading(){
    clearTimeout(background?.timer)
    background?.read?.abort()
    background=null
    dismiss()
  }
  function reset(message=''){
    stopReading()
    jump=null
    reason=message
    choice?.release?.()
    choice=null
    paint()
  }
  toggle.onclick=async event=>{
    if(choice) return choice.release?reset():undefined
    if(!event.isTrusted || document.hidden || !supported || !eligible(latest)) return
    if(!online || failures || recheck || peer.expires<=Date.now() || Date.now()-lastSync>20000)
      return reset('Refresh this workspace before enabling alerts.')
    const a=choice={source:peer,binding,profile:account.name,owner:latest.account.id,seen:new Set()}
    reason=''
    paint()
    try{
      // Request permission directly from this user gesture, never on load.
      const allowed=permission()==='default'?await Notification.requestPermission():permission()
      if(choice!==a) return
      if(allowed!=='granted' || !same(a) || document.hidden) return reset('Alerts are off. Enable them here when you’re ready.')
      // Lock names can be inspected from other same-origin pages. Keep
      // account names, grant IDs and authentication material out of them.
      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(a.source.pool))
      const scope=Array.from(new Uint8Array(hash)).slice(0,16).map(n=>n.toString(16).padStart(2,'0')).join('')
      if(choice!==a) return
      await navigator.locks.request('luma.agent-alerts.'+scope,{ifAvailable:true},lock=>{
        if(choice!==a) return
        if(!lock) return reset('Another tab has alerts on for this Constellation. Turn them off there first.')
        if(!same(a) || document.hidden || permission()!=='granted') return reset()
        return new Promise(resolve=>{a.release=resolve;paint()})
      })
    }catch{if(choice===a) reset('Couldn’t enable alerts in this browser.')}
  }

  // Keep only routing IDs and phases. A fresh baseline never emits alerts.
  function observe(state,sessions){
    const runs=new Map(),schedules=new Map()
    let due=Infinity
    for(const s of state.schedules||[]){
      if(s.owner!==state.self || s.template?.mode!=='agent') continue
      schedules.set(s.id,s.lastGoalId)
      if(s.status==='active' && Number.isFinite(Date.parse(s.nextAt))) due=Math.min(due,Date.parse(s.nextAt))
    }
    for(const t of sessions){
      if(!t.agent || !t.chatId || !t.turnId || (t.self && t.self!==state.self) ||
        (t.accountId && t.accountId!==state.account.id)) continue
      const active=inFlight(t)
      if(active) due=0
      const job=t.agent.pending && state.jobs.find(j=>j.id===t.agent.pending && j.from===state.self)
      const review=active && job?.status==='pending' && !job.approvedUntil
      const input=waitingInput(state,t)
      const kind=input?'input':review?'review':t.state==='failed'?'attention':
        t.state==='complete'?(t.agent.resume?'attention':'finished'):''
      runs.set(t.turnId,{chat:t.chatId,turn:t.turnId,schedule:t.scheduleId,active,kind,input,
        at:Date.parse(t.updatedAt),key:input?'input|'+input.handoffId:kind && t.turnId+'|'+(review?job.id:'end')})
    }
    return {runs,schedules,due}
  }
  function notify(item){
    dismiss()
    const a=choice,body=item.input?'An Agent task needs your input.':item.kind==='review'?'An Agent task needs review.':
      item.kind==='finished'?'An Agent task finished.':'An Agent task needs attention.'
    try{
      const n=notice=new Notification('Luma',{body})
      displayed=item
      n.onerror=()=>{if(notice===n) reset('This browser couldn’t display an alert from an open tab.')}
      n.onclick=()=>{
        if(notice!==n || !same(a) || permission()!=='granted' || !online) return
        jump={...item,until:Date.now()+15000}
        dismiss()
        window.focus()
        if(!document.hidden) wake()
      }
    }catch{reset('This browser couldn’t display an alert from an open tab.')}
  }
  function changed(b,next){
    let selected
    if(displayed && next.runs.get(displayed.turn)?.key!==displayed.key) dismiss()
    for(const item of next.runs.values()){
      if(!item.key || b.seen.has(item.key)) continue
      if(b.seen.size>=256) b.seen.delete(b.seen.values().next().value)
      b.seen.add(item.key)
      const old=b.last.runs.get(item.turn)
      // A scheduled run can start and finish entirely between checks.
      const scheduled=item.schedule && !old && b.last.schedules.has(item.schedule) &&
        b.last.schedules.get(item.schedule)!==item.turn && next.schedules.get(item.schedule)===item.turn
      if(!(old?.active && old.chat===item.chat || scheduled) || b.errors ||
         !(item.at>=b.since-3000 && item.at<=Date.now()+60000 && Date.now()-item.at<90000)) continue
      if(!selected || item.input || (!selected.input && item.kind==='review')) selected=item
    }
    if(selected && (!displayed?.input || selected.input)) notify(selected)
    b.last=next
    b.since=Date.now()
  }
  function queue(b){
    if(background!==b || !document.hidden || !online || !Number.isFinite(b.last.due)) return
    const delay=Math.max(b.last.due-Date.now()+5000,stateAfter-Date.now(),12000*2**Math.min(b.errors,4))
    b.timer=setTimeout(()=>poll(b),Math.min(delay,2147483647))
  }
  async function poll(b){
    if(background!==b || !document.hidden || !online || working) return
    const control=b.read=new AbortController(),signal=signalFor(15000,control.signal)
    const valid=(s=latest)=>{
      if(b!==background || !document.hidden || !online || signal.aborted) return false
      if(same(b.a,s) && permission()==='granted') return true
      reset()
      return false
    }
    try{
      if(!valid()) return
      await session(false,signal)
      if(!valid()) return
      // The ordinary reader is suspended. Reuse the encrypted conditional
      // snapshot transport without loading history or rendering the page.
      const state=await task('state',{},undefined,signal)
      if(!valid(state)) return
      await session(false,signal)
      if(!valid(state)) return
      changed(b,observe(state,state.chatSessions||[]))
      b.errors=0
    }catch(error){
      if(b!==background) return
      dismiss()
      b.errors++
      stateAfter=Math.max(stateAfter,retryAt(error,b.errors))
    }finally{queue(b)}
  }
  function hide(){
    if(!choice?.release || background || working || !online || !document.hidden) return
    if(!same(choice) || permission()!=='granted') return reset()
    const last=observe(latest,turns.values())
    const seen=choice.seen
    for(const item of last.runs.values()) if(item.key) seen.add(item.key)
    while(seen.size>256) seen.delete(seen.values().next().value)
    const errors=failures || recheck || Date.now()-lastSync>=20000?1:0
    background={a:choice,last,seen,errors,since:Date.now()}
    queue(background)
  }
  function render(){
    if(choice && (!same(choice) || (choice.release && permission()!=='granted'))) return reset()
    paint()
    // The click is only an intent. Wait for the normal foreground session,
    // grant and state checks before routing anywhere.
    const item=jump
    if(item?.input && loadingChats) return
    jump=null
    if(!item || document.hidden || working || item.until<Date.now() || document.querySelector('dialog[open]:not(#workspace-preferences)')) return
    const t=turns.get(item.chat)
    const current=t?.turnId===item.turn && observe(latest,[t]).runs.get(item.turn)
    if(!current || (item.input && current.key!==item.key)) return
    $('workspace-preferences').close()
    if(item.input && chats?.messages(item.chat).length) return handoff.review(item.input)
    if(!staleHistory && chats?.messages(item.chat).length) return showChat(item.chat)
    if(item.schedule && !inFlight(t) && automation.locate('schedule',item.schedule)) return
    view.go('activity')
    const target=document.querySelector('[data-page=activity] h1')
    target.tabIndex=-1
    target.focus()
  }
  return {reset,hide,stopReading,render,historyReady(){if(jump?.input) render()}}
}
function renderSettings(state,devices,name){
  agentPreferences.render(state)
  const {enabled,engine,external,disclosure}=providerInfo(state,false)
  $('ai-description').textContent=enabled
    ?(state.agent?.enabled?'Fallback model · ':'')+(external?disclosure:engine+' runs on the coordinator.')
    :state.agent?.enabled?'':state.agent?.canConfigure?'Choose a provider in Luma intelligence.':
      'Ask the coordinator owner to set up a chat provider.'
  const agentSettings=$('agent-settings')
  agentSettings.hidden=!state.agent?.enabled
  if(state.agent?.enabled){
    const ai=providerInfo(state,true)
    agentSettings.textContent=(ai.external?ai.disclosure:ai.engine+' runs on the coordinator.')+
      ' Every chat can work across authorized machines and connected services.'
  }else agentSettings.textContent=''
  const parent=$('destinations')
  const pins=new Map((state.destinations||[]).map(p=>[p.action,p.target]))
  const key=JSON.stringify([state.destinations,devices.map(d=>[d.id,name(d.id),d.capabilities])])
  if(parent.dataset.key===key) return
  parent.dataset.key=key
  const actions=new Set([...devices.flatMap(d=>d.capabilities),...pins.keys()])
  const selected=document.activeElement?.dataset?.action
  parent.replaceChildren(...[...actions].sort().map(action=>{
    const label=node('label',actionNames[action]||action)
    const picker=node('select')
    picker.dataset.action=action
    const current=pins.get(action)||''
    picker.append(new Option('Follow chat',''))
    for(const d of devices.filter(d=>d.capabilities.includes(action))) picker.append(new Option(name(d.id),d.id))
    if(current && ![...picker.options].some(o=>o.value===current)){
      const missing=new Option('Unavailable',current)
      missing.disabled=true
      picker.append(missing)
    }
    picker.value=current
    picker.onchange=async()=>{
      const target=picker.value
      picker.value=current
      if(working || current===target) return
      if(target && latest?.jobs.some(j=>j.status==='pending' && j.from===peer?.id && j.action===action && j.target!==target)
        && !confirm('This will cancel conflicting pending requests. Change the destination?')) return
      picker.disabled=true
      try{
        await run(async()=>{
          await task('destinations',{action,target})
          picker.value=target
          delete parent.dataset.key
          status('Destination updated.')
        })
      }finally{picker.disabled=false}
    }
    label.append(picker)
    return label
  }))
  if(selected) [...parent.querySelectorAll('select')].find(el=>el.dataset.action===selected)?.focus({preventScroll:true})
}
function machinePressure(row){
  const high=row?.pressure||[]
  const busy=high.includes('cpu') && high.includes('memory')?'High CPU and memory use':
    high.includes('cpu')?'High CPU':high.includes('memory')?'High memory use':
    row?.status==='limited' && !high.includes('disk')?'Busy':''
  return [busy,high.includes('disk')?'Low storage':''].filter(Boolean).join(' · ')
}
function machineReadings(usage){
  return Object.entries(usage||{}).map(([k,n])=>({cpu:'CPU',memory:'Memory',disk:'Storage'})[k]+' '+
    (Number.isFinite(n)?Math.round(n)+'%':'—')).join(' · ')
}
const macHints=new Map([
  ['both','Allow Accessibility and Screen Recording to share and control this Mac.'],
  ['screenRecording','Allow Screen Recording to share this Mac’s display.'],
  ['accessibility','Allow Accessibility for remote clicks and typing.'],
  ['input','Allow input control for remote clicks and typing.'],
  ['helper','Reopen Luma on this Mac to refresh access, then check again.']
])
const macGuide=$('mac-guide')
$('mac-review').onclick=()=>{if(!$('mac-warning').hidden) macGuide.showModal()}
// A reading refresh or renamed machine is still the same notification.
// Only a different machine or warning should bring back a dismissed row.
const warningKeys=new WeakMap()
let warningSerial=0
function identifyWarning(element,identity){
  const key=JSON.stringify(identity)
  if(key===warningKeys.get(element)) return
  warningKeys.set(element,key)
  element.dataset.bannerKey=element.id+'-'+(++warningSerial)
}
let permissionKey=''
function renderMacWarnings(){
  const warnings=[],reasons=[]
  if(latest?.account?.role==='owner') for(const row of latest.pool?.machines||[]){
    const hint=macHints.get(row.macPermissionReview)
    if(!hint) continue
    const device=latest.devices.find(d=>d.id===row.id)
    if(device?.online && device.platform==='macos' && !device.shared){
      warnings.push([device.name,hint])
      reasons.push([device.id,row.macPermissionReview])
    }
  }
  identifyWarning($('mac-warning'),reasons.sort())
  const key=JSON.stringify(warnings)
  if(key===permissionKey) return
  permissionKey=key
  $('mac-warning').hidden=!warnings.length
  if(!warnings.length && macGuide.open) macGuide.close()
  $('mac-summary').textContent=warnings.length>1?warnings.length+' Macs need access for screen sharing or control.':
    warnings.length?warnings[0].join(' · '):''
  $('mac-reviews').replaceChildren(...warnings.map(([name,hint])=>{
    const item=node('li')
    item.append(node('strong',name),node('span',hint))
    return item
  }))
}
function renderMachineWarning(){
  renderMacWarnings()
  const target=$('target')
  const banner=$('machine-warning')
  const row=latest?.pool?.machines?.find(r=>r.id===target.value)
  const pressure=machinePressure(row)
  const label=pressure?target.selectedOptions[0].text+' · '+pressure:''
  const readings=pressure?machineReadings(row.usage):''
  if($('machine-pressure').textContent!==label) $('machine-pressure').textContent=label
  if($('machine-load').textContent!==readings) $('machine-load').textContent=readings
  const hidden=!pressure || view.route()==='machines'
  identifyWarning(banner,pressure && [row.id,pressure])
  if(banner.hidden!==hidden) banner.hidden=hidden
  banners.sync(workspaceScope())
}
function render(state){
  previews?.sync()
  if(state.self!==peer.id){
    invalidate('The Constellation identity changed. Check your account.')
    throw new Error('The Constellation identity changed. Check your account.')
  }
  const focused=document.activeElement
  // Session rows manage focus by their own keys. Several buttons can
  // have identical text even when they open different conversations.
  const section=focused?.closest('.usage-sessions')?null:focused?.closest('#machines,#jobs,#offers,#usage,#device-list')
  const focusLabel=section && (focused.getAttribute('aria-label')||focused.textContent)
  const focusKey=el=>{
    const data=el?.closest('article')?.dataset
    return data?.job||data?.offer||data?.machine
  }
  const row=focusKey(focused)
  $('headline').textContent=state.account.role==='owner'?state.account.name+'’s Constellation':'Shared Constellation'
  const duration=$('pool-duration'),linkLabel=poolDuration(peer)
  if(duration.textContent!==linkLabel) duration.textContent=linkLabel
  duration.hidden=!linkLabel
  $('desk').hidden=false
  const firstSnapshot=!latest
  latest=state
  chatRefs.refresh()
  lastSync=Date.now()
  failures=0
  recheck=false
  accountView.render(state,account.email,generation,online && peer.expires>Date.now())
  syncMove()
  turns.clear()
  for(const t of state.chatSessions||[]) turns.set(t.chatId,t)
  const devices=state.devices.filter(d=>d.platform!=='web')
  const name=id=>{
    const d=devices.find(d=>d.id===id)
    return d?(d.shared?d.accountName+' · ':'')+d.name:'Unavailable'
  }
  if(state.engine) engineLoading??=loadEngine()
  engineShell?.update(state)
  syncProduct()
  syncPeople()
  renderSettings(state,devices,name)
  if(enginePage!=='workflows') workflowPage.render(state.account?.role==='owner'?state.workflows:undefined,
    JSON.stringify([generation,state.self,state.account?.id]),state.agent?.enabled,state)
  if(enginePage!=='goals' && enginePage!=='schedules') automation.render(state)
  if(enginePage!=='clips') clipboard.render(state)
  if(enginePage!=='organizer') organize.render(state)
  // A disappearing or offline destination must not silently select a
  // different machine for a draft the user has already started writing.
  const previous=selectedMachine || head(chatId)?.requestedTarget || head(chatId)?.target || $('target').value
  const machineNodes=[],options=[]
  for(const d of devices){
    const card=node('article')
    const row=state.pool.machines.find(r=>r.id===d.id)
    card.dataset.state=row?.status
    card.dataset.machine=d.id
    const platform=({ios:'iOS',android:'Android',windows:'Windows',macos:'macOS',linux:'Linux'})[d.platform]||d.platform
    card.append(node('strong',name(d.id)),node('small',[row?.coordinator?'Coordinator':platform,d.online?'Online':'Offline',
      machinePressure(row)].filter(Boolean).join(' · ')))
    if(row?.usage) card.append(node('p',machineReadings(row.usage)))
    card.append(node('small',d.shared?'Shared machine · Requests need owner review':
      state.canAutoRun?'Your machine · Direct actions run without another prompt':'Review on the destination'))
    const phone=phoneSummary(d)
    if(phone) card.append(node('small',phone))
    if(d.online && d.capabilities.length) {
      const select=node('button','Chat on '+d.name)
      select.className='minor'
      select.onclick=()=>{
        $('target').value=d.id
        $('target').dispatchEvent(new Event('change'))
        view.go('chat')
        $('text').focus()
      }
      card.append(select)
    }
    if(d.online) addScreenControl(card,d.id,state.assistance)
    machineNodes.push(card)
    if(d.online && d.capabilities.length) options.push(new Option(name(d.id),d.id))
  }
  for(const d of screenOptions(state.assistance)){
    if(d.canRequest && !devices.some(device=>device.id===d.id)){
      const card=node('article')
      card.dataset.machine=d.id
      card.append(node('strong',d.name||'Coordinator'),node('small','Screen only'))
      addScreenControl(card,d.id,state.assistance)
      machineNodes.push(card)
    }
    if(d.canRequest && !options.some(option=>option.value===d.id))
      options.push(new Option((d.name||'Coordinator Mac')+' · Screen only',d.id))
  }
  const grants=[]
  const own=(state.shares||[]).filter(s=>devices.some(d=>d.id===s.deviceId && !d.shared))
  for(const s of own){
    const recipient=state.accounts?.find(a=>a.id===s.accountId)?.name||'Another member'
    grants.push(node('p',recipient+' can request '+s.capabilities.map(c=>c.replaceAll('_',' ')).join(', ')+' on '+name(s.deviceId)+'.'))
  }
  if(!own.length) grants.push(node('p','You haven’t shared any device actions with other members.'))
  $('grants').replaceChildren(...grants)
  $('machines').replaceChildren(...(machineNodes.length?machineNodes:[node('p','Ask the Constellation owner to share a computer with you.')]))
  if(previous && !options.some(option=>option.value===previous)){
    const missing=new Option('Choose a machine','')
    missing.disabled=true
    options.unshift(missing)
  }
  const select=$('target')
  if(options.length!==select.length || options.some((opt,i)=>opt.value!==select.options[i].value ||
     opt.text!==select.options[i].text || opt.disabled!==select.options[i].disabled)){
    select.replaceChildren(...options)
  }
  if(previous) select.value=options.some(opt=>opt.value===previous)?previous:''
  selectedMachine=previous||select.value
  renderMachineWarning()
  const offers=state.pool.offers.map(o=>{
    const article=node('article')
    article.dataset.offer=o.id
    const source=state.chatSessions?.find(t=>t.offerId===o.id)?.chatId
    article.append(node('strong','Choose a machine for this request'),node('p',o.summary))
    const choose=(target,approve=false)=>async()=>{
      const r=await task('placement',{id:o.id,target,approve})
      const text=r.reply||'Request discarded.',label=name(target||o.original)
      if(!source || chatId===source) await reply(text,label,r.job?.id)
      else if(chats.list().some(t=>t.id===source)) await append('assistant',text,label,r.job?.id,undefined,source)
    }
    if(o.alternative){
      if(o.autoRun) button(article,'Approve & run on '+name(o.alternative),choose(o.alternative,true),false)
      button(article,'Send for review on '+name(o.alternative),choose(o.alternative),o.autoRun)
    }
    button(article,'Keep '+name(o.original),choose(o.original))
    button(article,'Discard',choose(null))
    return article
  })
  $('offers').replaceChildren(...offers)
  // Recent receipts must never displace an older pending approval. Bind a
  // focused control to the job, even when several requests have the same label.
  const requests=state.jobs.filter((j,i)=>i<10 || ['pending','running'].includes(j.status))
  const requestKey=JSON.stringify([requests,devices.map(d=>[d.id,d.name,d.accountName,d.shared])])
  if(requestKey!==lastRequests){
    lastRequests=requestKey
    const jobs=requests.map(j=>{
      const el=node('article')
      el.dataset.job=j.id
      el.tabIndex=-1
      el.append(node('strong',j.summary),node('small',name(j.target)+' · '+j.status))
      if(j.result) el.append(node('p',j.result))
      else if(j.status==='pending') el.append(node('p',j.approvedUntil?'Approved. Waiting for the machine to respond.':
        j.canReview?'Review the proposed action here or on the destination.':'Waiting for review on the destination.'))
      if(j.status==='pending' && j.from===peer.id && j.canReview){
        const approve=node('button','Run on '+name(j.target))
        approve.setAttribute('aria-haspopup','dialog')
        approve.onclick=()=>{if(approve.isConnected) reviewAction(j)}
        el.append(approve)
      }
      if(j.status==='pending' && j.from===peer.id) button(el,'Cancel request',()=>task('resolve',{status:'cancelled'},j.id))
      return el
    })
    $('jobs').replaceChildren(...(jobs.length?jobs:[node('p','Your first request will appear here.')]))
  }
  if(screen) renderScreen(state.assistance)
  else latestAccess=state.assistance
  renderAdvanced()
  drawChats()
  view.render(state,{chatId,name:account.name||state.account.name,todayUsage:!usageIsProduct()})
  if(firstSnapshot) sizeEditor()
  if(section && focusLabel && !focused.isConnected){
    const same=[...section.querySelectorAll('button,summary,article[tabindex]')].find(el=>
      focusKey(el)===row && el.localName===focused.localName && (el.getAttribute('aria-label')||el.textContent)===focusLabel)
    same?.focus({preventScroll:true})
  }
  status(staleHistory?'Chat history is waiting to sync.':'',staleHistory)
  outbound?.check()
  health()
  runAlerts.render()
  const source=chats
  const synced=linkedFeed.sync(state,data=>task('sessions',data),rows=>{
    if(!source || source!==chats) return
    source.linked(rows,mergeLinkedTurns)
    drawChats()
    health()
  })
  void synced.finally(async()=>{
    if(source!==chats) return
    await revealWorkspace()
    if(source!==chats) return
    if(firstSnapshot && fine.matches && document.activeElement===document.body && editor.offsetWidth){
      focusEditor()
      if(document.activeElement===editor) editor.toggleAttribute('data-quiet-focus',true)
    }
  })
  return synced
}

// The stream and state carry markers only. Keep the exact prompt and reply
// out of the transcript, composer drafts, notifications and progress events.
function publicHandoffSite(value,origin){
  // Check the original authority too. URL normalizes away empty credentials,
  // explicit default ports, traversal segments and some numeric hosts.
  if(typeof value!=='string' || value.length>495 || /[\s\\?#\p{C}]/u.test(value)) return false
  const raw=/^https:\/\/([a-z0-9.-]+)(\/.*)?$/i.exec(value)
  if(!raw) return false
  try{
    const url=new URL(value),host=url.hostname
    if(url.origin!==origin || url.href.length>495 || host!==raw[1].toLowerCase() || host.length>253 ||
      !/\.[a-z]{2,63}$/.test(host) ||
      /\.(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$/.test(host) ||
      !host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      url.pathname.includes('//')) return false
    return (raw[2]||'').split('/').every(part=>{
      const text=decodeURIComponent(part).normalize('NFKC')
      return text!=='.' && text!=='..' && /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(text)
    })
  }catch{return false}
}
function agentHandoff(){
  const card=$('agent-handoff'),body=$('handoff-body'),answer=$('handoff-answer'),facts=$('handoff-facts')
  const confirm=$('handoff-confirm'),decline=$('handoff-decline'),retry=$('handoff-check'),info=$('handoff-status')
  const takeover=$('handoff-takeover')
  let takeTab=$('session-takeover'),takeKey
  const share=$('handoff-screen'),hint=$('handoff-screen-note'),askScreen=$('handoff-request')
  const stopScreen=$('handoff-stop'),viewScreen=$('handoff-view')
  const choices={question:['Agent has a question','Send answer','answer'],
    manual:manualStep,
    computer:['Your turn','Hand back to Agent','continue'],
    approval:['Review this action','Approve once','approve'],browser:['Take over in the browser','Continue','continue']}
  const sent=new Set(),answers=new Map()
  let active,browserPanel,readingTab=false
  const ours=(row,id=activeChat())=>row?.chatId===id && (!row.self || row.self===peer.id) &&
    (!row.accountId || row.accountId===latest.account.id) && row.state==='running' && !row.agent?.pending
  function interactiveTurn(id){
    if(!peer || !chats || !binding || !account || !available || peer.expires<=Date.now() ||
        latest?.self!==peer.id || latest.account?.id!=='owner' || latest.account.role!=='owner' ||
        latest.agent?.enabled!==true || latest.agent.canConfigure===false) return
    const base=head(id)
    if(!base?.turnId || !ours(base,id)) return
    if(base.linked) return controlsLinked(base)?base:undefined
    const row=progress?.session?.turnId===base.turnId && progress.session.chatId===id &&
      progress.cursor>base.agent?.serial?progress.session:base
    if(ours(row,id) && chats.needsReply(id,row.turnId)) return row
  }
  function marker(id,row=interactiveTurn(id)){
    if(!row) return
    const input=waitingInput(latest,row)
    if(!input) return
    const h=row.agent.handoff
    const ref={chatId:id,turnId:row.turnId,handoffId:h.id,...(row.linked?{linked:true}:{})}
    const key=JSON.stringify([generation,peer.pool,peer.id,ref,h.kind,latest.agent.revision,row.target])
    return {key,ref,kind:h.kind,target:row.target,input}
  }
  function waiting(threads){
    const all=new Map(),entries=[]
    if(currentHistory()){
      for(const {id,title} of threads){
        const item=marker(id)
        if(!item || sent.has(item.key)) continue
        all.set(id,item.input)
        if((view.route()!=='chat' && !popup) || id!==activeChat())
          entries.push({key:item.key,kind:item.kind,title,open:()=>review(item.input)})
      }
      const version=generation
      for(const job of view.route()==='activity'?[]:latest.jobs){
        if(job.from!==peer.id || job.status!=='pending' || job.approvedUntil || !job.canReview) continue
        entries.push({key:JSON.stringify([version,job.id]),kind:'device',title:job.summary,open:()=>{
          if(working || assistance?.session) return status('Finish the current request before switching pages.',true)
          if(version!==generation || !ready() || !latest.jobs.some(j=>j.id===job.id && j.from===peer.id &&
            j.status==='pending' && !j.approvedUntil && j.canReview)) return status('This request changed.',true)
          const card=[...$('jobs').children].find(el=>el.dataset.job===job.id)
          if(!card) return status('This request changed.',true)
          view.go('activity')
          card.focus({preventScroll:true})
          card.scrollIntoView({block:'center'})
        }})
      }
    }
    updateWaiting(entries)
    return all
  }
  function review(input){
    if(input.generation!==generation || document.hidden || document.querySelector('dialog[open]')) return
    const next=marker(input.id)
    if(!ready() || !next || sent.has(next.key) || next.ref.turnId!==input.turnId ||
      next.ref.handoffId!==input.handoffId || next.input.label!==input.label)
      return status('This request changed. Refresh to check the latest task.',true)
    if(working || assistance?.session) return status('Finish the current request before switching chats.',true)
    if(input.id!==chatId && answer.value){
      answer.focus()
      return status('Finish or clear your answer before switching chats.',true)
    }
    showChat(input.id)
    if(active?.key===next.key && !card.hidden){
      $('handoff-title').focus({preventScroll:true})
      $('handoff-title').scrollIntoView({block:'start'})
    }
  }
  function clear(){
    if(active?.kind==='question' && answer.value && !sent.has(active.key)){
      answers.set(active.key,answer.value)
      if(answers.size>32) answers.delete(answers.keys().next().value)
    }
    browserPanel?.dispose()
    browserPanel=null
    active?.request?.abort()
    active=null
    card.hidden=body.hidden=retry.hidden=takeover.hidden=true
    card.removeAttribute('data-handoff-kind')
    $('handoff-title').textContent=hint.textContent=''
    share.hidden=true
    facts.replaceChildren()
    answer.value=info.textContent=$('handoff-message').textContent=$('handoff-help').textContent=''
  }
  function reset(){clear();monitor();sent.clear();answers.clear();takeTab.hidden=true;takeTab.onclick=null;takeKey=undefined}
  const ready=()=>currentHistory() && !document.hidden && !wakeQueued && $('connect').hidden && !$('desk').hidden
  // Only accept a current sender's live offer. Read the watch marker when
  // newer than the snapshot, never from saved conversation contents.
  function tabOffer(){
    if(!ready() || !popup && feed.hidden || sharing() || latest.agent?.canConfigure!==true) return
    const chatId=activeChat()
    const row=visibleTurn(),control=row?.agent?.browserControl
    if(!control || row.agent.handoff || turns.get(chatId)?.agent?.handoff ||
        row.scheduleId || row.jobId || sent.has(control.id) || !tabHost(latest,row,control)) return
    const ref={chatId,turnId:row.turnId,handoffId:control.id}
    return {ref,tab:control.tab,canPreview:control.canPreview,mode:control.browserMode,canControl:control.canControl,
      key:JSON.stringify([generation,peer.pool,peer.id,ref,row.target,control.tab,control.browserMode,control.canControl,latest.agent.runRevision||latest.agent.revision])}
  }
  function visibleTurn(){
    const row=interactiveTurn(activeChat())
    if(matchesPopup(row)) return row
  }
  function syncTakeover(){
    const offer=tabOffer()
    const turn=ready() && (popup || !feed.hidden) && visibleTurn()
    monitor(offer,turn && JSON.stringify([generation,peer.pool,peer.id,turn.chatId,turn.turnId]),tabOffer)
    const host=popup && offer?popup.host:$('chat-session')
    if(takeTab.parentNode!==host) host.append(takeTab)
    takeTab.disabled=working
    if(offer?.key===takeKey) return
    if(takeKey){
      // Cancel a pending tap when the coordinator changes the offered tab.
      if(takeTab===document.activeElement) $('session-detail').focus({preventScroll:true})
      const next=takeTab.cloneNode(true)
      takeTab.replaceWith(next)
      takeTab=next
    }
    takeKey=offer?.key
    takeTab.hidden=!offer
    if(offer) describeTakeover(takeTab,offer.mode,offer.canControl)
    takeTab.onclick=offer?()=>{
      if(working || document.querySelector('dialog[open]') || takeTab.hidden || tabOffer()?.key!==offer.key) return
      if(takeTab===document.activeElement) $('session-detail').focus({preventScroll:true})
      run(async()=>{
        // run() verifies the web account. A newer turn or tab may have
        // replaced this one during that read. Never retry a lost response.
        if(document.querySelector('dialog[open]') || tabOffer()?.key!==offer.key) return
        sent.add(offer.ref.handoffId)
        if(sent.size>64) sent.delete(sent.values().next().value)
        syncTakeover()
        try{
          const result=await task('sessions',{op:'respond',decision:'takeover',...offer.ref},undefined,AbortSignal.timeout(15000))
          if(result?.ok!==true) throw Error()
        }catch(error){
          if(turns.get(activeChat())?.turnId===offer.ref.turnId)
            status(error.status===409?'That tab is no longer available.':'Takeover unconfirmed. Check this task before continuing.',true)
        }
      })
    }:null
  }
  function currentMarker(){
    const row=(popup || !feed.hidden) && visibleTurn()
    return row && marker(row.chatId,row)
  }
  const valid=item=>active===item && ready() && currentMarker()?.key===item.key
  // The marker alone must suppress normal screen actions, but can never
  // grant them. A live browser needs its own explicit exact-status grant.
  const manual=()=>[active?.kind,head(chatId)?.agent?.handoff?.kind,head(activeChat())?.agent?.handoff?.kind].some(kind=>['computer','browser','manual'].includes(kind))
  const returning=item=>item?.kind==='browser' && !!item.details?.liveTab && !item.details.website
  const guided=item=>item?.kind==='computer' || returning(item) ||
    item?.kind==='manual' && (item.details?.canRequestScreen===true || !!item.details?.connection)
  const selected=item=>popup?popup.target===item.target:selectedMachine===item.target && $('target').value===item.target
  const sharing=()=>assistance?.session || latest?.assistance?.session
  function canShare(item){
    return guided(item) && item.details?.canRequestScreen===true &&
      (!returning(item) || (item.target==='mac' && computerDevice(latest,item.target)?.name===item.details.machine)) &&
      selected(item) && screen && !sharing() && screenTarget()?.canRequest===true &&
      screenTarget(latest.assistance)?.canRequest===true && !desktopBlocked(screenTarget(latest.assistance,item.target)?.blocked) &&
      ['macos','windows','linux'].includes(computerDevice(latest,item.target)?.platform)
  }
  // Consumed synchronously by the existing assist request. Recheck the same
  // handoff and selection after session verification, before dispatch.
  function screenGate(){
    const item=active,ticket=item?.screenTicket
    if(!ticket) return
    item.screenTicket=null
    return {key:item.key,handoffId:item.kind==='manual'?item.ref.handoffId:undefined,
      valid:()=>item.request===ticket && valid(item) && !working && canShare(item)}
  }
  function sameScreen(id){
    // The viewer grant is bound to this signed-in tab and computer, not
    // to the chat turn that originally asked the person to take over.
    return id===initiatedScreen && initiatedTarget===screenDestination()
  }
  function manualReady(item){
    const live=assistance?.session
    return item.details?.canRequestScreen===true && selected(item) && live?.active && live.manual===true &&
      sameScreen(live.id) && !live.hosting && live.sender===peer?.id && live.until>Date.now() &&
      (live.target||'mac')===item.target && screenTarget()?.canRequest===true
  }
  function guide(item,busy){
    const live=sharing(),local=assistance?.session,matched=selected(item),eligible=canShare(item)
    const browser=returning(item)
    const trusted=screenTarget(assistance,item.target)?.trusted===true
    const requestLabel=item.details.connection?(trusted?'Open desktop':'Request desktop access'):
      trusted?(item.kind==='manual'?'Open desktop':'Connect'):browser?'Request control':'Request screen'
    if(askScreen.textContent!==requestLabel) askScreen.textContent=requestLabel
    const connected=manualReady(item)
    const status=connected?(item.kind==='manual'?'Sharing stays on. Continue when you’ve finished the step.':
      'Sharing stays on. Hand back when you’re done.'):live?local?
      (local.active?'Sharing is on. Stop sharing before handing back.':local.permissionRequired?'Waiting for Mac permissions.':
        local.connecting?'Connecting to the desktop…':'Waiting for approval on the selected computer. Cancel the request to work at the device instead.'):
      'End the screen session on the selected computer before handing back.':
      desktopBlocked(screenTarget(latest.assistance,item.target)?.blocked) ||
      (!matched?'Select '+item.details.machine+' in the machine picker to hand back this task.':
      eligible && trusted?(item.kind==='manual'?'Use the desktop here. Some prompts require you at the device.':
        'Optional · Connect for manual control. Keep private steps off screen.'):
      eligible && (browser || item.kind==='manual')?'Optional · Request manual control. Someone at the computer must approve. Keep private steps off screen.':
      eligible?'Optional · Request screen control. Someone at that computer must approve.':
      item.details.connection?'Desktop access is unavailable for this request. A prompt shown only on the connected phone needs to be reviewed there.':'')
    if(hint.textContent!==status) hint.textContent=status
    askScreen.hidden=!eligible
    askScreen.disabled=busy || askScreen.hidden
    viewScreen.hidden=!local?.active
    stopScreen.hidden=!local
    const label=local?.active?'Stop sharing':'Cancel request'
    if(stopScreen.textContent!==label) stopScreen.textContent=label
    share.hidden=!status
    confirm.disabled=busy || !matched || (!!live && !connected)
    decline.disabled=busy || (!!local && !connected)
  }
  function siteLink(item,website){
    const link=$('handoff-site-template').content.firstElementChild.cloneNode(true)
    link.onclick=link.onauxclick=event=>{
      if(!event.isTrusted || working || !valid(item) || item.request || sent.has(item.key) ||
        body.hidden || !facts.contains(link) || item.details?.website!==website || link.getAttribute('href')!==website)
        event.preventDefault()
    }
    return link
  }
  function controls(){
    const busy=!!active?.request || !active?.details || !ready() || working
    const link=$('handoff-site')
    if(link){
      if(busy) link.removeAttribute('href')
      else link.setAttribute('href',active.details.website)
    }
    browserPanel?.block(busy)
    answer.readOnly=decline.disabled=busy
    takeover.disabled=busy || takeover.hidden
    confirm.disabled=busy || (active.kind==='question' && (!answer.value.trim() || answer.value.length>1000))
    if(guided(active) && active.details && !body.hidden) guide(active,busy)
    if(readingTab) confirm.disabled=true
  }
  function notice(message,canRetry=false){
    browserPanel?.dispose()
    browserPanel=null
    const focused=card.contains(document.activeElement)
    body.hidden=takeover.hidden=true
    retry.hidden=!canRetry
    facts.replaceChildren()
    share.hidden=true
    hint.textContent=''
    $('handoff-title').textContent=choices[active.kind][0]
    $('handoff-message').textContent=$('handoff-help').textContent=''
    info.classList.remove('sr-only')
    info.textContent=message
    if(focused) (canRetry?retry:info).focus({preventScroll:true})
  }
  function present(item,details){
    // A checked request can grow after the initial transcript scroll. Keep
    // the heading in view unless the reader has scrolled up into history.
    const panel=popup?.host.closest('.la-body')
    const pinned=panel && panel.clientHeight && panel.scrollHeight-panel.clientHeight-panel.scrollTop<80
    const {message,action,origin,machine,website,liveTab,connection}=details
    const question=item.kind==='question',guided=item.kind==='computer'
    const returning=liveTab && item.kind==='browser'
    if(liveTab) $('handoff-title').textContent=returning?'Your turn in Luma Browser':'Review a Luma Browser action'
    if(guided) $('handoff-title').textContent='Your turn on '+machine
    card.toggleAttribute('data-connection-review',!!connection)
    if(connection) $('handoff-title').textContent=connectionStep[0]
    $('handoff-message').textContent=connection?connectionMessage(connection,true):message
    const rows=guided?[['Before you continue',action]]:[[connection?'Running on':'Machine',machine],['Website',origin],['Action',action]]
    for(const [label,value] of rows){
      if(!value) continue
      const entry=node('dd',value)
      entry.dir='auto'
      if(website && label==='Website'){
        entry.className='handoff-origin'
        entry.replaceChildren(node('span',origin),siteLink(item,website))
      }
      facts.append(node('dt',label),entry)
    }
    const provider=latest.agent.name||'the selected provider'
    $('handoff-help').textContent=connection?'Continue setup after reviewing any prompts, or if no prompt is showing.':details.nativeStep?nativeHints[item.kind]:details.canControl && liveTab?
        (returning?'Hand back when you’re ready for the agent to see the updated page.':'Review the action once or take over the tab yourself.'):
        details.browserMode==='background' && liveTab?'Check the proposed action. To complete a private step, use your own browser.':guided?
      'Sign in only at the device with sharing off. Agent receives your decision and never sees the screen.':
      question?
      'Your answer goes to '+provider+'. Leave out passwords, keys, verification codes and other secrets.':
      returning?'Use this same tab on the machine shown. When you hand back, visible content, including signed-in details, may go to the selected AI provider. Close sensitive pages or decline.':
      liveTab?'Approve this action once or take over the same tab on the machine shown and complete the step yourself.':
      website?'Open the site in a new tab. Agent can’t see or control that tab. Complete the private step yourself, then return here. Handing back shares only your decision.':
      item.kind==='browser'?'Complete the step yourself in the visible browser'+(machine?' on the machine above':'')+'. Return here and choose Continue when finished.':
      'Approve only if you recognize this request and want Agent to proceed.'
    $('handoff-response').hidden=!question
    takeover.hidden=item.kind!=='approval' || !(liveTab || details.deviceAction && details.canTakeover)
    confirm.textContent=connection?connectionStep[1]:returning?'Hand back to agent':website?'Hand back to Agent':choices[item.kind][1]
    item.details=details
    browserPanel?.dispose()
    browserPanel=browserReview({dock:$('chat-browser-review'),anchor:facts,kind:item.kind,confirm,takeover,ref:item.ref,details,
      openDesktop:website=>remotes.open('desktops',{website}),
      busy:value=>{readingTab=value;if(active===item) controls()},
      valid:()=>active===item && ready() && !working && !item.request && valid(item) && !sent.has(item.key),
      read:async(data,signal)=>{
        await session(false,signal)
        if(!valid(item) || !ready() || working || item.request) throw Error()
        const preview=await task('sessions',data,undefined,signal)
        await session(false,signal)
        return preview
      },reply:(choice,extras)=>void check(item,choice,extras)})
    body.hidden=false
    info.classList.add('sr-only')
    info.textContent=$('handoff-title').textContent+'. Your response is needed.'
    controls()
    if(pinned){
      const top=panel.querySelector('.la-hero').getBoundingClientRect().bottom
      panel.scrollTop+=card.getBoundingClientRect().top-top-8
    }else followTail()
  }
  async function exact(item,signal){
    const {chatId,turnId,handoffId}=item.ref
    await session(false,signal)
    if(!valid(item)) return
    const {session:row}=await task('sessions',{op:'status',chatId,turnId,...(item.ref.linked?{linked:true,handoffId}:{})},undefined,signal)
    await session(false,signal)
    if(!valid(item) || !ours(row) || !!row.linked!==!!item.ref.linked || !matchesPopup(row) || row.turnId!==turnId || row.target!==item.target) return
    const h=row.agent?.handoff
    if(!h || h.id!==handoffId || h.kind!==item.kind || typeof h.message!=='string' ||
      !h.message.trim() || h.message.length>1000) return
    const {message,action,origin,machine,website,liveTab}=h
    if(website!==undefined && (item.kind!=='browser' || !publicHandoffSite(website,origin))) return
    if(h.machineId!==undefined && item.kind!=='computer' && (h.machineId!==item.target ||
      (row.requestedTarget||row.target)!==item.target || computerDevice(latest,item.target)?.name!==machine)) return
    for(const [field,max] of [[action,500],[origin,300],[machine,100]])
      if(field!==undefined && (typeof field!=='string' || field.length>max)) return
    if(h.deviceAction!==undefined){
      if(!item.ref.linked || item.kind!=='approval' || h.deviceAction!==true ||
        typeof h.canTakeover!=='boolean' || !action || !h.machineId || origin!==undefined) return
      return {message,action,machine,deviceAction:true,canTakeover:h.canTakeover}
    }
    if(item.kind==='manual' || h.nativeStep!==undefined){
      if(!validNativeStep(h)) return
      const connection=macConnection(h,computerDevice(latest,h.machineId)?.platform)
      return {message,action,machine,machineId:h.machineId,nativeStep:true,connection,canRequestScreen:item.ref.linked?h.canRequestScreen===true:!!connection || nativeDesktopStep(h)}
    }
    if(liveTab!==undefined && (!['approval','browser'].includes(item.kind) || website!==undefined ||
        typeof liveTab!=='string' || !/^b[1-9]\d{0,7}$/.test(liveTab) ||
        !machine?.trim() || !action?.trim() || !origin?.trim())) return
    if(item.kind==='computer'){
      const {machineId,canRequestScreen}=h
      if(machineId!==item.target || (row.requestedTarget||row.target)!==machineId ||
        computerDevice(latest,machineId)?.name!==machine || typeof canRequestScreen!=='boolean' ||
        !machine?.trim() || !action?.trim() || origin!==undefined) return
      return {message,action,machine,machineId,canRequestScreen}
    }
    if(item.kind==='browser' && liveTab && website===undefined && h.canRequestScreen===true &&
      item.target==='mac' && publicHandoffSite(origin,origin) && computerDevice(latest,item.target)?.name===machine){
      // Withhold on explicit private instructions even if an older peer
      // attaches an inappropriate grant. Never infer permission from text.
      const words=(message+' '+action+' '+origin).normalize('NFKC').replace(/[\p{Cf}]/gu,'').replace(/[_\W]+/g,' ')
      if(!/\b(?:log ?in|sign ?in|auth(?:entication|enticate)?|sso|password|passcode|passkey|credentials?|verification|verify|security|private|challenge|(?:h|re)?captcha|otp|2fa|mfa|payment|checkout)\b/i.test(words))
        return {message,action,origin,machine,liveTab,canRequestScreen:true}
    }
    return {message,action,origin,machine,website,liveTab,...browserFields(h)}
  }
  async function check(item,decision,extra){
    if(!item || item.request || !valid(item) || sent.has(item.key) || (decision && !item.details)) return
    if(decision==='takeover' && (item.kind!=='approval' || !(item.details.liveTab || item.details.canTakeover))) return
    const handback=guided(item) && decision==='continue'
    if(handback && (!selected(item) || (sharing() && !manualReady(item)))) return
    const response=decision==='answer'?answer.value.trim():null
    if(decision==='answer' && (!response || response.length>1000)) return
    const request=item.request=new AbortController()
    const current=()=>item.request===request && valid(item)
    const same=()=>item.request===request && active===item
    const focus=decision && card.contains(document.activeElement)
    retry.hidden=true
    info.classList.remove('sr-only')
    info.textContent=decision==='screen'?'Checking screen access…':decision?'Checking your response…':'Checking the request…'
    controls()
    try{
      const details=await exact(item,request.signal)
      if(!current()) return
      if(!details || (item.details && JSON.stringify(item.details)!==JSON.stringify(details))){
        item.details=null
        answer.value=''
        return notice('The request changed. Check the latest request before responding.',true)
      }
      if(!decision) return present(item,details)
      if(working || (response && answer.value.trim()!==response))
        return notice('The chat changed. Review the request again.',true)
      if(decision==='screen'){
        if(!canShare(item)) return notice('Screen access changed. Check the task again.',true)
        item.screenTicket=request
        await screen.command('assist-request')
        if(current()){
          info.textContent=''
          if(focus && assistance?.session) stopScreen.focus({preventScroll:true})
        }
        return
      }
      if(handback && (!selected(item) || (sharing() && !manualReady(item)))){
        info.textContent='Check the selected computer and sharing status before handing back.'
        return
      }
      // Reserve the ID before dispatch. A lost acknowledgement must never
      // replay a private answer, even after switching away and coming back.
      sent.add(item.key)
      if(sent.size>64) sent.delete(sent.values().next().value)
      const data={op:'respond',...item.ref,decision,...extra,...(response?{answer:response}:{})}
      answer.value=''
      item.details=null
      notice('Sending your response…')
      if(focus) info.focus({preventScroll:true})
      const result=await task('sessions',data,undefined,request.signal)
      if(!same()) return
      if(result?.ok!==true) throw Error()
      notice(decision==='decline'?'Request declined.':'Response sent. Waiting for Agent.')
    }catch(error){
      if(!same()) return
      if(decision==='screen'){
        notice('Screen access could not be confirmed. Check the selected computer before continuing.',true)
        void refreshState(true)
        return
      }
      if(error.status===409 && (handback || item.kind==='manual' && decision==='continue')){
        // A different sender can be sharing the Mac. A definite refusal
        // permits a fresh review, never an automatic retry.
        sent.delete(item.key)
        item.details=null
        return notice('Agent couldn’t continue. Finish any screen or browser action, then review this step again.',true)
      }
      if([401,403,404,409,410].includes(error.status)){
        item.details=null
        answer.value=''
        notice('This request is no longer available. Check the latest task status.')
      }else if(sent.has(item.key)) notice('Delivery unconfirmed. Check the task status before taking further action.')
      else notice('Could not verify this request. Check your connection.',true)
    }finally{
      if(same()){
        item.request=null
        controls()
        if(item.kind==='manual') refreshComposer()
        if(sent.has(item.key) && !working) void refreshState()
      }
    }
  }
  function sync(){
    syncTakeover()
    if(assistance?.session && !sameScreen(assistance.session.id)) clearScreen()
    const next=currentMarker()
    const turn=head(activeChat())
    const mood=!turn?.agent || !inFlight(turn)?'':['computer','browser','manual'].includes(next?.kind)?'handback':
      next || turn.state!=='running' || turn.agent.pending || !available?'waiting':'working'
    assistant.chatMood(mood)
    if(active && next?.key!==active.key) clear()
    if(!popup || next){
      const anchor=agentLog.closest('.message')?(popup?.host.firstChild || $('offers')):agentLog
      if(anchor.isConnected && card.nextElementSibling!==anchor) anchor.before(card)
    }else if(card.parentNode!==transcript) $('offers').before(card)
    if(assistance) screenChoice()
    if(!next) return
    if(!ready()){
      if(active && !active.suspended){
        active.request?.abort()
        active.request=null
        active.suspended=true
        notice('Reconnect to check this request.')
      }
      return
    }
    if(active && !active.suspended) return controls()
    if(working) return
    if(!active && answers.has(next.key)){
      answer.value=answers.get(next.key)
      answers.delete(next.key)
    }
    active??=next
    active.suspended=false
    card.dataset.handoffKind=next.kind
    card.hidden=false
    $('handoff-title').textContent=choices[next.kind][0]
    if(sent.has(next.key)) return notice('Response attempted. Checking the latest task status.')
    void check(active)
  }
  answer.oninput=controls
  askScreen.onclick=event=>{
    if(event.isTrusted && !askScreen.disabled && !body.hidden && canShare(active)) void check(active,'screen')
  }
  viewScreen.onclick=()=>{
    const bar=$('live-assist')?.querySelector('.live-bar')
    if(!bar || !assistance?.session?.active || !guided(active) || !valid(active)) return
    follow=false
    remotes.open('desktops')
  }
  stopScreen.onclick=async event=>{
    const item=active
    if(!event.isTrusted || !guided(item) || !screen || !assistance?.session || stopScreen.disabled) return
    stopScreen.disabled=true
    try{
      await screen.command('assist-stop')
      if(valid(item) && !confirm.disabled) confirm.focus({preventScroll:true})
    }catch{
      if(active===item) notice('Check the Mac to confirm sharing has stopped.',true)
    }finally{stopScreen.disabled=false}
  }
  confirm.onclick=()=>{if(active && !body.hidden && !confirm.disabled) void check(active,choices[active.kind][2])}
  takeover.onclick=()=>{if(active && !body.hidden && !takeover.hidden && !takeover.disabled) void check(active,'takeover')}
  decline.onclick=()=>{if(active && !body.hidden && !decline.disabled) void check(active,'decline')}
  retry.onclick=()=>{if(active && !retry.hidden) void check(active)}
  // A chat message may replace a native manual wait on its original host.
  // Approval, browser, screen handback and question controls stay separate.
  function manualReply(id,target){
    const row=head(id)
    if(!(row?.linked?controlsLinked(row,true):ownTurn(row,id)) || row.state!=='running' || row.target!==target || (row.requestedTarget||row.target)!==target ||
      row.agent?.pending || row.agent?.browserControl || row.browserStart || row.browserOnly ||
      row.goalId || row.jobId || row.scheduleId) return
    const item=marker(id)
    if(item?.kind!=='manual' || item.target!==target || sent.has(item.key) ||
      active?.key===item.key && (active.request || !active.details)) return
    return item.ref.handoffId
  }
  return {sync,reset,waiting,review,manual,manualReply,screenGate,sameScreen}
}

const canPause=t=>t?.agent?.canPause===true && !t.browserStart && !t.agent.pending && ['queued','running'].includes(t.state)
function draftTurn(t){
  return t?.scheduleDraft===true && t.state==='complete' && t.chatId===chatId && t.turnId &&
    !t.jobId && !t.offerId && !t.goalId && !t.scheduleId && !t.agent?.pending &&
    (!t.self || t.self===peer?.id) && (!t.accountId || t.accountId===latest?.account?.id)
}
function canReviewDraft(t){
  return draftTurn(t) && currentHistory() && latest.account?.id==='owner' && latest.account.role==='owner' &&
    automation.canScheduleAgent() && !assistance?.session &&
    chats.hasReceipt(chatId,t.turnId) && chats.latestReceipts().get(chatId)===t.turnId
}
function resumeProblem(t,draft){
  if(!peer || peer.expires<=Date.now() || latest?.self!==peer.id || !online || recheck || failures)
    return 'Reconnect to verify this checkpoint.'
  if(!resumable(t) || t.chatId!==chatId || (draft && (draft.turnId!==t.turnId || draft.chatId!==chatId ||
     draft.self!==peer.id || draft.pool!==peer.pool || draft.target!==(t.requestedTarget||t.target))))
    return 'This task changed. Cancel the continuation and review the chat.'
  if(draft?.problem) return draft.problem
  if(!latest.agent?.enabled) return 'Agent is unavailable. Review Luma intelligence before continuing.'
  if(draft && (draft.revision!==latest.agent.revision || draft.provider!==latest.agent.provider))
    return 'Luma intelligence settings changed. Cancel the continuation and review the new settings.'
  if(staleHistory || chats?.needsReply(chatId,t.turnId)) return 'Waiting for the confirmed reply to sync before continuing.'
  if(!chats?.hasReceipt(chatId,t.turnId)) return 'Continue needs the original prompt and reply in this chat.'
  if(assistance?.session || screenDraft) return 'Finish the screen session before continuing.'
  if(!$('target').value || $('target').value!==(t.requestedTarget||t.target)) return 'Select the original machine to continue this task.'
  if(!latest.devices.some(d=>d.id===$('target').value && d.online===true && d.platform!=='web'))
    return 'Reconnect the original machine to continue this task.'
  if(draft && (screenCommand() || steering)) return 'Finish the current action or cancel the continuation.'
  return ''
}
function paintTurn(){
  renderMachineWarning()
  handoff.sync()
  const t=head(chatId),active=inFlight(t)
  results.sync(t && (ownTurn(t) || t.linked && linkedLuma(t.chatId,t.turnId))?t:null,latest?.devices)
  if(!active || t.browserStart || t.turnId!==steering || t.linked && !controlsLinked(t,true)) steering=null
  const bar=$('chat-session')
  const next=$('agent-continue')
  const checkpoint=resumable(t)
  const schedule=!continuation && !checkpoint && !!canReviewDraft(t)
  $('session-schedule').hidden=!schedule
  const reason=continuation || checkpoint?resumeProblem(t,continuation):''
  next.hidden=!continuation && (!checkpoint || !!reason)
  next.textContent=continuation?'Cancel continuation':'Continue'
  const linkedWarning=t?.linked && active && (!controlsLinked(t) || t.linkedReview)
  const liveAction=active && (linkedWarning || steering || t.goalId || t.agent?.handoff || !$('session-takeover').hidden)
  bar.hidden=!schedule && !reason && next.hidden && !liveAction && t?.state!=='review' && t?.state!=='stopped' && !(t?.state==='failed' && t.goalId)
  bar.toggleAttribute('data-working',active)
  bar.toggleAttribute('data-draft',schedule)
  bar.toggleAttribute('data-paused',pausedByUser(t))
  const name=latest?.devices.find(d=>d.id===(checkpoint?t.requestedTarget||t.target:t?.target))?.name
  const detail=bar.hidden && !active?'':linkedWarning && !steering?linkedStatus(t):schedule?'Agent draft · Nothing scheduled yet':reason?(pausedByUser(t)?'Paused. ':'')+reason:continuation?
    [name,providerInfo(latest,true).engine,'Edit the follow-up and send to continue.'].filter(Boolean).join(' · '):
    steering?'Your next message replaces unfinished work. Started actions may still finish.':
    pausedByUser(t)?t.detail:
    checkpoint?'Agent saved a checkpoint. Review the reply before continuing.':
    [t.detail,name].filter(Boolean).join(' · ')
  if($('session-detail').textContent!==detail) $('session-detail').textContent=detail
  const controlled=active && ownTurn(t,chatId)
  $('session-steer').hidden=!(controlled && !t.browserStart || controlsLinked(t,true))
  $('session-pause').hidden=!controlled || !canPause(t)
  $('session-goal').hidden=!t?.goalId
  $('session-steer').setAttribute('aria-checked',String(!!steering))
  $('session-steer').lastElementChild.textContent=steering?'Cancel steering':'Steer'
  syncChatControls()
  syncSend()
  const title=continuation?'Send follow-up to continue':steering?'Send updated instructions':'Send message'
  $('send').title=title
  $('send').setAttribute('aria-label',title)
}
function rememberTurn(t){
  if(!t) return
  turns.set(t.chatId,t)
  drawChats()
}
function machineLabel(result,fallback){
  const actual=result?.job?.target
  const machine=latest?.devices.find(d=>d.id===actual)?.name || fallback
  return [machine,result?.engine?.name].filter(Boolean).join(' · ').slice(0,160)
}
async function recordResult(t,result){
  if(!result || !chats) return
  if(!inFlight(t) && tracking(t)){
    deliveredTurn=t.turnId
    assistant.receive(lumaReceipt(t,result))
  }
  if(!chats.needsReply(t.chatId,t.turnId)) return
  if(resumable(t) && (typeof result.reply!=='string' || !result.reply.trim())) return
  rememberCheck(t,result)
  const text=chatReply(result,result.job?.result || result.reply || t.detail)
  const label=latest?.devices.find(d=>d.id===t.target)?.name
  if(t.chatId===chatId) $('reply').textContent=text
  await append('assistant',text,machineLabel(result,label),result.job?.id,t.turnId,t.chatId)
}
// After a reload (or another signed-in browser finishes a turn), reconcile
// the exact reply against the encrypted transcript. Never repeat an action.
async function recoverTurn(t){
  // A second browser might already have saved the text. Only an exact
  // status read can supply the navigation receipt to the tracking widget.
  const receipt=t.luma && !inFlight(t) && t.turnId!==deliveredTurn && tracking(t) && chats?.hasReceipt(t.chatId,t.turnId)
  if(working || !chats || paused || document.hidden || !online || recheck || failures ||
    loadingChats || historyWrites || Date.now()<historyAfter || ['queued','running'].includes(t.state) ||
    (!receipt && !chats.needsReply(t.chatId,t.turnId)) || recovering.has(t.turnId)) return
  recovering.add(t.turnId)
  const version=generation
  try{
    const {session:state,result}=await task('sessions',{op:'status',chatId:t.chatId,turnId:t.turnId})
    await session()
    current(version)
    const latestTurn=turns.get(t.chatId)
    if(state?.turnId!==t.turnId || state.chatId!==t.chatId || latestTurn?.turnId!==t.turnId) return
    if(resumable(latestTurn) && !resumable(state)) return
    if(latestTurn.luma && (!state.luma || !ownTurn(state))) return
    await recordResult(state,result)
  }catch(error){
    if(version!==generation) return
    if(error.status===429){
      stateAfter=retryAt(error,++failures)
      health()
      schedule()
    }
    status('A reply is waiting to sync. Luma will check again.',true)
  }finally{if(version===generation) recovering.delete(t.turnId)}
}
$('session-goal').onclick=()=>{
  const goal=latest?.goals.find(g=>g.id===turns.get(chatId)?.goalId)
  if(goal) automation.review(goal)
  else view.go('goals')
}
// The marker and chat receipt identify a draft. Only an explicit review
// reads the task and timing, and the coordinator binds creation to this turn.
$('session-schedule').onclick=async()=>{
  const button=$('session-schedule'),t=turns.get(chatId)
  if(working || button.hidden || !canReviewDraft(t)) return
  const source=chats,version=generation,draft={chatId,turnId:t.turnId}
  const stale='This schedule draft is no longer available. Refresh the conversation and review the latest reply.'
  const valid=()=>version===generation && chats===source && chatId===draft.chatId && !feed.hidden &&
    !document.hidden && !wakeQueued && turns.get(chatId)?.turnId===draft.turnId && canReviewDraft(turns.get(chatId))
  button.setAttribute('aria-busy','true')
  try{
    await run(async()=>{
      if(!valid()) throw new Error(stale)
      const {session:row,result}=await task('sessions',{op:'status',...draft})
      const engine=result?.engine
      const draftSource=engine?.type==='command' && engine.name==='Schedule draft' ||
        engine?.type==='model' && engine.name && engine.name===row?.agent?.provider
      if(!valid() || !draftTurn(row) || row.turnId!==draft.turnId || !draftSource ||
         result.job || result.goal || result.offerId || result.failed)
        throw new Error(stale)
      // Another tab can clear a conversation without replacing the turn.
      try{await source.refresh()}
      catch(error){
        if(chats===source){historyError(error);paintTurn()}
        throw new Error(stale)
      }
      current(version)
      if(chats!==source || document.hidden) return
      historySynced()
      drawChats()
      const state=await task('state')
      await session()
      current(version)
      if(chats!==source || document.hidden) return
      render(state)
      if(!valid() || document.querySelector('dialog[open]')) throw new Error(stale)
      button.focus({preventScroll:true})
      automation.reviewDraft(result.timing,draft,valid)
    },false)
  }finally{button.removeAttribute('aria-busy')}
}
$('agent-continue').onclick=()=>{
  if(working) return
  if(continuation){
    continuation=null
    if(editor.value===followUp) editor.value=''
  }else{
    const t=turns.get(chatId)
    if(resumeProblem(t)) return paintTurn()
    if(editor.value){
      status('Your draft is still here. Clear it before preparing a follow-up.',true)
      focusEditor()
      return
    }
    const {provider,revision}=latest.agent
    continuation={chatId,turnId:t.turnId,target:t.requestedTarget||t.target,provider,revision,self:peer.id,pool:peer.pool}
    editor.value=followUp
  }
  status('')
  paintTurn()
  editor.dispatchEvent(new Event('input'))
  focusEditor()
}
$('session-steer').onclick=()=>{
  const t=head(chatId)
  if(working || !inFlight(t) || t.browserStart || !(ownTurn(t,chatId) || controlsLinked(t,true))) return
  steering=steering?null:t.turnId
  paintTurn()
  agent.controls()
  $('text').focus()
}
function interruptTurn(op,event){
  const t=head(chatId)
  if(working || !inFlight(t)) return
  if(t.linked){
    if(op!=='stop' || !controlsLinked(t)) return
    const version=generation
    return run(async()=>{
      current(version)
      if(chatId===t.chatId) await stopLinked(t.chatId,t.turnId,version)
    })
  }
  if(!ownTurn(t,chatId) || (op==='pause' && !canPause(t))) return
  const more=$('ask').querySelector('.la-more')
  const version=generation,keyboard=event.detail===0 && [event.currentTarget,more].includes(document.activeElement)
  holdFollowUp(chatId,t.turnId)
  const same=()=>version===generation && chatId===t.chatId && turns.get(chatId)?.turnId===t.turnId
  run(async()=>{
    if(!same()) return
    let response
    try{
      response=await task('sessions',{op,chatId:t.chatId,turnId:t.turnId})
    }catch(error){
      if(!same()) return
      if(op!=='pause' || error.status===429) throw error
      // The task can finish before Pause arrives, or its reply can be lost.
      // Let run() read the new state once. Never replay a control request.
      status(error.status===409?'The task changed. Checking its status…':'Pause unconfirmed. Checking the task…',true)
      return
    }
    await session()
    current(version)
    const {session:state,result}=response
    if(!same() || state?.chatId!==t.chatId || state.turnId!==t.turnId) return
    rememberTurn(state)
    if(op==='stop' || !inFlight(state)) await recordResult(state,result)
    if(!same()) return
    status(state.detail)
    if(keyboard && pausedByUser(state) && [more,document.body].includes(document.activeElement) && !$('agent-continue').hidden)
      $('agent-continue').focus({preventScroll:true})
  })
}
$('session-pause').onclick=event=>interruptTurn('pause',event)
// The coordinator starts a separate chat for each run. Only an explicit
// Open chat may bring its prompt and receipt into encrypted browser history.
async function openScheduled({id,turnId,scheduleId,agentGoalId}){
  if(working) return status('Finish the current request before opening a conversation.',true)
  const version=generation,source=chats,page=location.href
  const unavailable='This chat is no longer available in this workspace.'
  const valid=t=>t?.chatId===id && (!t.self || t.self===peer.id) &&
    (!t.accountId || t.accountId===latest.account.id)
  const scoped=()=>version===generation && chats===source && !document.hidden && page===location.href &&
    currentHistory() && latest.account?.role==='owner'
  if(!scoped()) return status('Refresh the workspace before opening this chat.',true)
  if(assistance?.session) return status('Finish screen control before opening a scheduled chat.',true)
  const goal=agentGoalId && latest.goals.find(g=>g.owner===peer.id && g.id===agentGoalId && g.mode==='agent' &&
    g.chatId===id && g.turnId===turnId)
  const schedule=latest.schedules.find(s=>s.id===scheduleId),row=turns.get(id)
  if(!id || !turnId || (agentGoalId?!goal || scheduleId:!scheduleId) || !valid(row) || (schedule && (schedule.owner!==peer.id ||
    schedule.template?.mode!=='agent' || !schedule.history?.some(h=>h.id===turnId && h.chatId===id))))
    return status(unavailable,true)
  // Follow-up turns replace the coordinator summary. Never substitute an
  // earlier turn for the current one or reinsert a prompt above later work.
  if(row.turnId!==turnId){
    if((goal || schedule) && source.messages(id).length) return showChat(id)
    return status(unavailable,true)
  }
  if(row.scheduleId!==scheduleId || row.agentGoalId!==agentGoalId) return status(unavailable,true)
  let verified=false
  await run(async()=>{
    if(!scoped()) return
    const {session:t,scheduledPrompt,goalPrompt,result}=await task('sessions',{op:'status',chatId:id,turnId})
    await session()
    if(!scoped()) return
    const prompt=goal?goalPrompt:scheduledPrompt
    if(!valid(t) || t.turnId!==turnId || t.agentGoalId!==agentGoalId || t.scheduleId!==scheduleId || turns.get(id)?.turnId!==turnId ||
       typeof prompt!=='string' || !prompt.trim() || [...prompt].length>promptLimit(prompt) ||
       (row.requestedTarget||row.target)!==(t.requestedTarget||t.target)) throw new Error(unavailable)
    turns.set(id,t)
    if(!source.messages(id).length)
      await append('user',prompt,latest.devices.find(d=>d.id===(t.requestedTarget||t.target))?.name,undefined,turnId,id)
    if(!scoped() || !source.messages(id).length) return
    if(!inFlight(t)) await recordResult(t,result)
    verified=true
  },false)
  if(verified && scoped() && turns.get(id)?.turnId===turnId) showChat(id)
}
function openUsageChat(source,id){
  if(working) return status('Finish the current request before opening a conversation.',true)
  if(!peer || source!==chats || peer.expires<=Date.now() || latest?.self!==peer.id || staleHistory ||
      !latest.metrics?.sessions?.some(row=>row.here===true && row.category==='Chat' && row.id===id) ||
      !source.list().some(thread=>thread.id===id && thread.title)){
    return status('This chat is no longer available in the current workspace.',true)
  }
  showChat(id)
}
function transcriptMessages(id){
  const jobs=new Map(latest?.jobs.filter(j=>j.from===peer?.id).map(j=>[j.id,j]))
  const currentTurn=turns.get(id)
  const receipts=!staleHistory && ownTurn(currentTurn,id) && peer.expires>Date.now()?currentTurn:undefined
  return chats.messages(id,receipts).map(row=>{
    const job=jobs.get(row.jobId)
    if(!job) return row
    const note={pending:job.approvedUntil?'Approved · Awaiting receipt':'Waiting for review',running:'Running',
      done:'Completed',failed:'Failed',declined:'Declined',cancelled:'Cancelled'}[job.status]||job.status
    const text=job.result || (job.status==='pending' && job.approvedUntil?row.text:job.summary||note)
    return {...row,target:[row.target,note].filter(Boolean).join(' · '),text}
  })
}
function portalActivity(id,floating=false){
  const turn=head(id)
  const panel=agentLog
  if(floating?!popup || popup.id!==id:!!popup) return
  return {panel,park:()=>floating?popup.host.append(panel):$('offers').before(panel),
    turnId:!panel.hidden && turn?.agent && matchesPopup(turn)?turn.turnId:undefined}
}
function drawAgent(){
  const id=activeChat(),turn=head(id)
  agent.render(latest,id,matchesPopup(turn)?turn:undefined,!turn?.linked && chats.hasLocal(id),progress?.session,!!popup)
  const activity=portalActivity(id,!!popup)
  if(activity?.turnId){
    const log=popup?popup.host.closest('#la-panel'):$('transcript')
    const body=log.querySelector('[data-activity-turn="'+CSS.escape(activity.turnId)+'"] .body')
    if(body && body.previousElementSibling!==agentLog){
      body.parentElement.querySelector('.agent-history-receipt')?.remove()
      body.before(agentLog)
    }
  }
}
function drawChats(){
  syncLuma()
  showBrowsers()
  showDesktops()
  previews?.sync()
  if(!chats) return
  const area=scroller(),pinned=area.scrollHeight-area.clientHeight-area.scrollTop<80
  const source=chats,threads=source.list()
  drawAgent()
  paintTurn()
  for(const t of turns.values()) if(!chats.linkedTurn(t.chatId)) void recoverTurn(t)
  drawProgress(threads)
  // A transcript refresh or deletion can change the titles independently
  // of the counters. Only use the current pool's history, before drafts.
  if(latest && peer && latest.self===peer.id){
    const permitted=!staleHistory && peer.expires>Date.now()
    const turn=turns.get(chatId)
    const exact=permitted && turn?.chatId===chatId && turn?.turnId &&
      (!turn.self || turn.self===peer.id) && (!turn.accountId || turn.accountId===latest.account.id) &&
      (source.atTurn(chatId,turn.turnId,false) || source.atTurn(chatId,turn.turnId,true))
    if(!usageIsProduct()) view.sessions(latest.metrics?.sessions,permitted?threads:[],chatId,id=>openUsageChat(source,id),
      exact?turn:null,threads.some(t=>t.id===chatId))
  }
  view.chat(transcriptMessages(chatId),portalActivity(chatId))
  remotes.sync()
  beamChat.sync()
  agent.syncOutputs()
  // A synced transcript is not evidence of a live read. Match this tab's
  // receipt to the confirmed latest prompt and answer before mounting.
  const check=tmuxChecks.get(chatId)
  const body=$('transcript').lastElementChild
  if(body?.classList.contains('assistant') && (check || body.querySelector('.tmux-card'))){
    const show=check && currentHistory() && canOpenInventory(check) &&
      turns.get(chatId)?.turnId===check.turnId && chats.latestReceipts().get(chatId)===check.turnId
    tmuxCard(body.querySelector('.body'),show?check:null,openInventory)
  }
  followRun()
  if(pinned && $('transcript').childElementCount) followTail()
  if($('clear-chat')){
    const button=$('clear-chat'),linked=chats.linkedTurn(chatId)
    button.disabled=!chats.hasLocal(chatId) || linkedBusy(chatId)
    button.title=linked?'Messages from the linked computer stay on that computer.':'Delete messages saved by this workspace.'
  }
}
function currentHistory(){
  return chats && peer && available && latest?.self===peer.id && peer.expires>Date.now() &&
    online && !paused && !recheck && !failures && !staleHistory && Date.now()-Math.min(lastSync,lastHistory)<20000
}
function fileQuestionProblem(){
  const chatId=activeChat(),t=turns.get(chatId)
  if(!currentHistory() || document.hidden || !popup && feed.hidden || wakeQueued ||
     !matchesPopup(t) || popup?.editor.readOnly)
    return 'Reconnect and reopen this chat before asking Agent.'
  if(latest.account?.id!=='owner' || latest.account.role!=='owner' || !latest.agent?.enabled ||
      !t?.turnId || t.chatId!==chatId || (t.self && t.self!==peer.id) || (t.accountId && t.accountId!==latest.account.id))
    return 'Agent is unavailable for this chat.'
  if(screenDraft || assistance?.session || latest.assistance?.session) return 'Finish screen assistance before asking Agent.'
  if((!popup && (steering || continuation)) || t.agent?.resume || t.scheduleDraft)
    return 'Finish the current review or follow-up before asking Agent.'
  if((popup?.editor||editor).value) return 'Your message is still in the composer. Send or clear it first.'
  if(working || historyWrites || t.state!=='complete' || t.agent?.pending ||
      !chats.hasReceipt(chatId,t.turnId) || chats.latestReceipts().get(chatId)!==t.turnId)
    return 'Wait for a completed reply in this chat before asking Agent.'
  if(!latest.devices.some(d=>d.id===(popup?.target||$('target').value) && d.online && d.platform!=='web'))
    return 'Choose an online machine in chat before asking Agent.'
}
async function prepareFileQuestion(name,valid,signal){
  // Recheck the exact chat and its latest receipt, including changes in
  // another browser. Only stage text after both checks have succeeded.
  const source=chats
  await source.refresh()
  if(!valid() || source!==chats) return
  historySynced()
  drawChats()
  if(!valid() || fileQuestionProblem()) return
  const snapshot=await task('state',{},undefined,signal)
  await session(false,signal)
  if(!valid() || source!==chats || fileQuestionProblem()) return
  render(snapshot)
  if(!valid() || fileQuestionProblem()) return
  const prefix='Read the chat file "'+name+'" as data. '
  agent.closeFiles()
  const field=popup?.editor||editor
  field.value=prefix+'Summarize its main points in this chat.'
  field.dispatchEvent(new Event('input'))
  if(popup) field.focus({preventScroll:true})
  else focusEditor()
  field.setSelectionRange(prefix.length,field.value.length)
}
function checkpoints(threads){
  return currentHistory()?readyRows(latest,threads||chats.list(),turns,chats.latestReceipts()):[]
}
function hideStaleCheckpoints(){
  if(!chats || currentHistory()) return
  agent.clearOutputs()
  if(!online || failures || staleHistory || !agent.holdPicker()) agent.closeFiles()
  if(!$('ready-progress').hidden || !$('waiting-input').hidden || $('chat-library')?.querySelector('[data-state=attention]')) drawProgress(chats.list())
}
async function archiveChat(chatId,archived){
  const source=chats
  const result=await lumaRequest(()=>task('sessions',{op:'archive',chatId,archived}))
  if(chats!==source || !result?.ok || !Array.isArray(result.archivedChatIds)) throw Error()
  latest.archivedChatIds=result.archivedChatIds
  drawChats()
}
function drawProgress(threads){
  const rows=checkpoints(threads)
  const waiting=handoff.waiting(threads)
  work.render(latest,threads,visibleTurns(),rows,waiting)
  const onHold=new Set(rows.filter(row=>row.badge==='Paused').map(row=>row.id))
  // A blank conversation has no encrypted history entry yet. Keep a link to
  // its composer in this Constellation and tab without copying draft content into
  // search, the sidebar, device requests or the shared transcript.
  const sent=new Set(threads.map(c=>c.id))
  const local=[]
  for(const id of drafts.keys()) if(!sent.has(id)){
    const device=latest?.devices.find(d=>d.id===destinations.get(id))
    const name=device?.name||'This tab'
    local.push({id,title:'Unsent draft'+(local.length?' '+(local.length+1):'')+' · '+name})
  }
  const archived=latest?.archivedChatIds && new Set(latest.archivedChatIds)
  const current=visibleTurns(),review=pendingReview(currentHistory() && latest)
  const saved=threads.map(row=>({...row,archived:archived?.has(row.id),review:review(current.get(row.id))}))
  view.recent([...local.reverse(),...saved],current,showChat,onHold,waiting,handoff.review,archiveChat)
}
function blankChat(){
  return crypto.randomUUID()
}
function showChat(id,page='chat'){
  // At v1 every way to a chat leads to the new page, and with no ID to a new chat.
  if(newChats?.on()){
    void newChats.show(id).then(shown=>{
      if(!shown) return
      if(page) view.go(page)
      else syncProduct()
    },console.error)
    return
  }
  if(working || !chats) return
  outbound?.close()
  results.cancel()
  permissions.close()
  keepDraft()
  id??=blankChat()
  if(assistance?.session && id!==chatId){
    if(handoff.manual() && manualScreen?.key && manualScreen.id===assistance.session.id)
      return notice('Stop screen control before switching chats.')
    const destination=destinations.get(id)||head(id)?.requestedTarget||head(id)?.target
    if(destination && destination!==(assistance.session.target||'mac')){
      notice('Stop screen control before opening a chat on another machine.')
      return
    }
    screen?.changeChat()
  }
  follow=true
  if(selectedMachine && chatId) destinations.set(chatId,selectedMachine)
  chatId=id
  if(latest){
    selectedMachine=destinations.get(id)||head(id)?.requestedTarget||head(id)?.target||selectedMachine
    const select=$('target')
    if(selectedMachine && ![...select.options].some(o=>o.value===selectedMachine)){
      const option=new Option('Choose a machine','')
      option.disabled=true
      select.prepend(option)
      select.value=''
    }else select.value=selectedMachine
  }
  if(assistance) screenChoice()
  $('reply').textContent=''
  drawChats()
  if(latest) view.render(latest,{chatId,name:account.name||latest.account.name,todayUsage:!usageIsProduct()})
  if(page) view.go(page)
  loadDraft()
  if(page==='chat') focusEditor()
  health()
}
$('new-chat').onclick=()=>showChat()
if($('clear-chat')) $('clear-chat').onclick=()=>{
  if(!chats?.hasLocal(chatId) || linkedBusy(chatId) ||
      !confirm('Delete this chat’s portal messages across your browsers? Messages from the computer, activity and usage stay.')) return
  run(async()=>{
    const active=chats
    try{
      const id=chatId
      if(inFlight(turns.get(id))) throw new Error('Stop this task before deleting the chat.')
      // Verify what this browser saw against the latest encrypted history
      // before asking the coordinator to forget a finished chat and its files.
      await active.clear(id,async()=>{
        if(chats!==active || id!==chatId) throw new Error('Workspace changed. Check your chat again.')
        if(Array.isArray(latest?.chatSessions)) await task('sessions',{op:'forget',chatId:id})
      })
      if(chats!==active || id!==chatId) return
      turns.delete(id)
      queued.remove(id)
      destinations.delete(id)
      drafts.delete(id)
      agent.forget(id)
      permissions.forget(id)
      chatId=blankChat()
      view.go('chat')
      loadDraft()
      status('Chat deleted.')
    }catch(error){
      if(error.status===409) throw new Error('New messages arrived. Review the conversation before deleting.')
      throw error
    }finally{drawChats()}
  },false)
}
async function append(role,text,target,jobId,turnId,id=chatId){
  const active=chats
  if(!active) return
  historyWrites++
  const saving=active.append(id,{role,text,target,jobId,turnId})
  // Paint the message immediately, including on a slow connection.
  await Promise.resolve()
  if(active===chats) drawChats()
  try{
    await saving
    if(active===chats) historySynced()
  }catch(error){
    if(active===chats) historyError(error)
  }finally{
    if(active===chats) historyWrites--
  }
  if(chats===active) drawChats()
}
function reply(message,target,jobId,turnId){
  $('reply').textContent=message
  return append('assistant',message,target,jobId,turnId)
}
function historySynced(){
  if(staleHistory && ['Chat history is waiting to sync.','Update Luma on the coordinator to sync chats.'].includes($('status').textContent))
    status('')
  lastHistory=Date.now()
  historyAfter=historyFailures=0
  staleHistory=false
}
function historyError(error){
  staleHistory=true
  followRun()
  hideStaleCheckpoints()
  historyAfter=retryAt(error,++historyFailures)||Date.now()+Math.min(30000,2500*2**Math.min(historyFailures-1,4))
  status(error?.status===426?'Update Luma on the coordinator to sync chats.':'Chat history is waiting to sync.',true)
}
// Chat storage has its own account-wide quota. A successful conditional
// write already incorporates the latest verified transcript. Ongoing
// steps and resources only need the coordinator state, not another pull.
async function syncChats(first=false,force=false){
  const active=chats
  if(!active || loadingChats || historyWrites || Date.now()<historyAfter ||
     (!first && !force && !staleHistory && Date.now()-lastHistory<8000)) return
  loadingChats=true
  try{
    await active.refresh()
    if(active!==chats) return
    historySynced()
    if(first && !chatId) chatId=active.list()[0]?.id||blankChat()
  }catch(error){
    if(active===chats){
      chatId??=crypto.randomUUID()
      historyError(error)
    }
  }finally{
    if(active===chats){
      loadingChats=false
      drawChats()
      health()
      runAlerts.historyReady()
    }
  }
}
function selector(){
  $('pool-picker').replaceChildren(...pools.map((p,i)=>new Option(p.title||'Constellation '+(i+1),p.pool)))
  if(peer) $('pool-picker').value=peer.pool
}
function expireGrant(){
  clearTimeout(grantTimer)
  if(!peer) return
  const left=peer.expires-Date.now()
  if(left<=0) return invalidate(revoked)
  grantTimer=setTimeout(expireGrant,Math.min(left,2147483647))
}
function firstPool(){
  return pools.find(p=>!p.offline && !p.locked)||pools[0]
}
function poolDuration(link){
  if(!Number.isSafeInteger(link?.expires)) return ''
  return link.expires===253402214400000?'Linked until you disconnect':'Expires '+new Date(link.expires).toLocaleString()
}
// Without the coordinator, the portal can verify a grant but cannot retrieve
// its encrypted name or device access. Never send a task to a placeholder.
function waitForPool(selected){
  const scope=generation
  const article=node('article'),content=node('div'),actions=node('div')
  article.id='offline-pools'
  article.className='setup-step'
  actions.className='row'
  if(selected.locked){
    content.append(node('h2','Unlock this Constellation'),node('p','In a trusted browser, open this Constellation and choose Save browser key from your account menu. Select that file here. Luma checks the file on this device.'))
    const file=node('input'),choose=node('button','Choose key file'),message=node('p')
    file.type='file'
    file.hidden=true
    file.accept='.lumakey'
    file.setAttribute('aria-label','Browser key file')
    message.setAttribute('role','status')
    actions.append(choose,file)
    content.append(message)
    choose.onclick=()=>{if(!working) file.click()}
    file.onchange=()=>{
      const [selectedFile]=file.files
      file.value=''
      if(!selectedFile || scope!==generation) return
      if(selectedFile.size>512){message.textContent='Choose a Luma browser key file.';return}
      void run(async()=>{
        try{
          const data=await selectedFile.text()
          current(scope)
          await poolAPI.importPoolKey(key,selected,data)
          current(scope)
          const match=(await listPools()).find(p=>p.pool===selected.pool)
          if(!match) return invalidate(revoked)
          await selectPool(match,null,true)
        }catch(error){if(scope===generation) message.textContent=error.message}
      },false)
    }
  }else{
    content.append(node('h2','Waiting for your coordinator'),
      node('p','Open Luma on the computer that manages this Constellation. Your workspace will reconnect automatically.'))
    button(actions,'Try again',async()=>{
      const list=await listPools()
      const match=list.find(p=>p.pool===selected.pool)
      showAlternatives()
      if(match?.offline) return status('Still waiting for your coordinator.',true)
      if(!match){reset();return status(revoked,true)}
      await selectPool(match,null,true)
    })
  }
  const alternatives=new Map()
  function showAlternatives(){
    const ready=pools.filter(p=>!p.offline && p.pool!==selected.pool)
    for(const [id,el] of alternatives) if(!ready.some(p=>p.pool===id)){
      el.remove()
      alternatives.delete(id)
    }
    for(const {pool,title} of ready){
      if(!alternatives.has(pool)){
        button(actions,'Open '+title,async()=>{
          const match=(await listPools()).find(item=>item.pool===pool)
          if(!match) throw new Error(revoked)
          await selectPool(match,null,true)
        })
        alternatives.set(pool,actions.lastElementChild)
      }else alternatives.get(pool).textContent='Open '+title
    }
  }
  if(!selected.locked) pendingPool={id:selected.pool,attempts:0,showAlternatives}
  showAlternatives()
  const detail=node('details'),label='Link ending in '+selected.pool.slice(-6)
  detail.append(node('summary',label+' · Link settings'),node('p',poolDuration(selected)+'. Removing this link signs all your browsers out of this Constellation. Check pending work on the coordinator.'))
  button(detail,'Remove this Constellation link',async()=>{
    if(!confirm(label+'. Remove this link for all your browsers? Work on the offline computer may continue.')) return
    await sender()({op:'leave',id:selected.pool})
    poolAPI.forgetPoolKey?.(selected)
    void clearDevice({pool:selected.pool,notes:null})
    changes?.postMessage({removed:selected.pool})
    pools=pools.filter(p=>p.pool!==selected.pool)
    await selectPool(firstPool(),null,true)
  })
  content.append(actions,detail)
  const icon=node('span','…')
  icon.className='step'
  article.append(icon,content)
  $('connect-title').closest('.intro').after(article)
  $('connect-title').textContent='Your Constellation'
  status(selected.locked?'Browser key required.':'Coordinator offline. Your Constellation is still linked.')
  schedule()
}
async function selectPool(selected,snapshot,switching=false){
  if(switching && peer){
    keepDraft()
    // Chromium can replay the old textarea caret on the next click after
    // reset. Its document selection points just before the editor.
    const selection=document.getSelection()
    if(selection?.isCollapsed && selection.anchorNode?.childNodes[selection.anchorOffset]===editor)
      selection.removeAllRanges()
    poolDrafts.set(peer.pool,{chatId,drafts:new Map(drafts),destinations:new Map(destinations),selectedMachine})
  }
  reset(switching)
  $('connect-title').textContent='Connect your computer'
  if(!selected) return
  if(selected.offline || selected.locked) return waitForPool(selected)
  peer=selected
  firstHistory=true
  const version=generation
  chatId=null
  selector()
  health()
  expireGrant()
  current(version)
  const send=sender(),id=peer.pool
  const browserKey=poolAPI.privateChatKey?.(peer)
  $('save-pool-key').hidden=!browserKey
  chats=createChats({pool:id,key:browserKey||key,conditional:true,load:known=>send({op:'transcript',id,...known}),
    save:data=>send({op:'saveTranscript',id,...data})})
  $('connect').hidden=true
  $('desk').hidden=false
  view.link(false)
  // A new Constellation opens on its overview. Reloads retain named pages.
  if(snapshot) history.replaceState(null,'','/workspace')
  view.go(view.route(),false)
  const saved=poolDrafts.get(id)
  if(saved){
    chatId=saved.chatId
    selectedMachine=saved.selectedMachine
    for(const entry of saved.drafts) drafts.set(...entry)
    for(const entry of saved.destinations) destinations.set(...entry)
    poolDrafts.delete(id)
    loadDraft()
  }
  await syncChats(true)
  current(version)
  firstHistory=false
  updatePageLoading()
  if(snapshot) render(snapshot)
  else void refreshState()
}
async function listPools(stop,includeOffline=false){
  const version=generation
  const {pools:grants}=await sender(stop)({op:'pools'})
  const list=await openPools(key,grants)
  stop?.throwIfAborted()
  current(version)
  // An active browser can lose a coordinator temporarily. Never mistake
  // an acknowledged, still-authorized offline grant for account revocation.
  pools=list.map(p=>p.offline && p.pool===peer?.pool && p.expires===peer.expires ? peer : p)
  for(const id of poolDrafts.keys()) if(!list.some(p=>p.pool===id)) poolDrafts.delete(id)
  return includeOffline?list:pools
}
const backupDialog=$('backup-browser')
$('save-pool-key').onclick=()=>{
  if(peer && poolAPI.privateChatKey(peer) && !working) backupDialog.showModal()
}
$('backup-close').onclick=()=>backupDialog.close()
backupDialog.onclick=e=>{
  if(e.target!==backupDialog) return
  const r=backupDialog.getBoundingClientRect()
  if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) backupDialog.close()
}
$('backup-save').onclick=()=>{
  if(!peer || working || !backupDialog.open) return
  const selected=peer
  void run(async()=>{
    if(peer!==selected || !backupDialog.open) return
    const backup=poolAPI.exportPoolKey(selected)
    const a=node('a')
    a.href=URL.createObjectURL(new Blob([backup],{type:'application/octet-stream'}))
    a.download='Luma-'+selected.pool.slice(-6)+'.lumakey'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),30000)
    backupDialog.close()
  },false)
}
async function connect(target,old,privateLink=false){
  status('Checking your access with the coordinator…')
  const version=generation
  const {pool,state}=await linkPool(key,target,sender(),{privateLink})
  await session()
  current(version)
  if(old) removeLegacy(old)
  pools=[...pools,pool]
  await selectPool(pool,state,!!peer)
  changes?.postMessage({linked:pool.pool})
  if(privateLink && peer===pool && !backupDialog.open) backupDialog.showModal()
}
async function restore(){
  const version=generation
  await listPools()
  const old=await legacyAccess(binding,async()=>(await session(true)).rememberKey)
  current(version)
  const matching=old && pools.find(p=>p.id===old.id && p.pin===old.pin)
  if(matching) removeLegacy(old)
  await selectPool(matching||firstPool())
  if(!pools.length) status('No Constellations linked yet.')
  if(!peer && account && view.route()==='universes'){
    $('connect').hidden=true
    $('desk').hidden=false
    view.go('universes',false)
  }
  if(old && !matching){
    const box=node('article')
    box.id='legacy-link'
    box.className='setup-step'
    const content=node('div')
    content.append(node('h2','Already connected here?'),
      node('p','Give every browser signed in to '+account.email+' access to the same authorized machines.'))
    button(content,'Link existing Constellation to my account',()=>connect(old,old),false)
    box.append(content)
    $('connect-title').closest('.intro').after(box)
  }
}
$('pool-picker').onchange=e=>{
  const selected=pools.find(x=>x.pool===e.target.value)
  if(!selected || selected.pool===peer?.pool) return
  if(working || assistance?.session){selector();status('Finish the current request or screen session before switching.',true);return}
  if(!online){selector();status('Reconnect to switch Constellations.',true);return}
  run(async()=>{
    const list=await listPools()
    const active=list.find(x=>x.pool===selected.pool)
    if(!active){selector();throw new Error(revoked)}
    await selectPool(active,null,true)
  },false).finally(()=>{if(peer) selector()})
}
// Retry discovery only. Never re-run a link, message, approval or any other
// write. An offline pool stays selected even when a different one wakes first.
function waitingForSetup(){
  return $('ticket').value || $('link').value || document.activeElement===$('link') || document.querySelector('dialog[open]')
}
async function retryPool(){
  clearTimeout(timer)
  const pending=pendingPool
  if(!pending || peer || !online || document.hidden || paused || working || refreshRead) return
  if(pending.after>Date.now() || waitingForSetup()) return schedule()
  pending.attempts++
  if(!pending.id) return run(restore,false)
  const id=++refreshID
  const {signal:stop}=refreshRead=new AbortController()
  try{
    await session(false,stop)
    const list=await listPools(stop)
    if(id!==refreshID || document.hidden || waitingForSetup()) return
    const selected=list.find(p=>p.pool===pending.id)
    if(!selected){
      reset()
      status(revoked,true)
    }else if(!selected.offline) await selectPool(selected,null,true)
    else pending.showAlternatives()
  }catch(error){
    if(id===refreshID) pending.after=retryAt(error,pending.attempts)
  }finally{
    if(id===refreshID){
      refreshRead=null
      schedule()
    }
  }
}
function schedule(){
  clearTimeout(timer)
  if(!online || document.hidden || refreshRead || paused) return
  if(!peer){
    if(pendingPool && !working){
      const delay=pendingPool.after>Date.now()?pendingPool.after-Date.now():Math.min(30000,2000*2**Math.min(pendingPool.attempts,4))
      timer=setTimeout(retryPool,delay+Math.floor(Math.random()*300))
    }
    return
  }
  // The sending tab gets an early burst. Keep the sustained rate modest:
  // every signed-in browser on this grant shares its delivery allowance.
  const active=[...turns.values()].filter(inFlight)
  const focused=active.some(t=>t.state!=='waiting' && (tracking(t) || t.chatId===chatId && !$('chat').hidden))
  const automation=latest?.goals.some(g=>g.owner===peer.id && g.state==='active')
  const delay=stateAfter?Math.max(0,stateAfter-Date.now()):
    failures?Math.min(30000,2000*2**Math.min(failures-1,4)):
    assistance?.session && !assistance.session.active?2000:
    focused && Date.now()<fastThrough?1050:
    focused || automation?2400:active.some(t=>t.state!=='waiting')?3700:active.length?4700:8500
  const jitter=failures?0:Math.floor(Math.random()*300)
  timer=setTimeout(()=>refreshState(),delay+jitter)
}
// Only reads are replaceable. A lost acknowledgement for a write must be
// reconciled with its original turn ID, never replayed on reconnect.
async function refreshState(verify=false){
  clearTimeout(timer)
  if(!peer || document.hidden || paused || !online || refreshRead) return
  // A reconnect must still re-check account membership during a delivery
  // cooldown. Never replay a mutation or postpone a user's Stop request.
  if(!verify && stateAfter>Date.now()){schedule();return}
  const id=++refreshID
  const control=refreshRead=new AbortController()
  const stop=control.signal
  health()
  try{
    await session(false,stop)
    if(id!==refreshID || !available || !peer) return
    if(verify || recheck || failures){
      const list=await listPools(stop,true)
      if(id!==refreshID) return
      const match=list.find(p=>p.pool===peer.pool)
      if(match?.offline && match.expires===peer.expires) throw new Error('Coordinator offline.')
      if(!match || match.id!==peer.id || match.pin!==peer.pin || match.token!==peer.token)
        return invalidate(revoked)
      selector()
    }
    if(stateAfter>Date.now()) return
    const snapshot=await task('state',{},undefined,stop)
    if(id!==refreshID || document.hidden) return
    await session(false,stop)
    if(id===refreshID && available && !document.hidden){
      stateAfter=0
      // Load promptly on a new remote turn, or when a reply could have
      // arrived. The first transcript was already loaded by selectPool.
      const changed=latest && snapshot.chatSessions?.some(t=>{
        const prior=turns.get(t.chatId)
        return prior?.turnId!==t.turnId || (inFlight(prior) && prior.state!==t.state &&
          !['queued','running'].includes(t.state) && chats.needsReply(t.chatId,t.turnId))
      })
      if((!assistance?.session || assistance.session.manual || handoff.manual()) && snapshot.self===peer.id) void syncChats(false,verify || recheck || !!failures || changed)
      render(snapshot)
    }
  }catch(e){
    if(id!==refreshID) return
    clearScreen()
    failures++
    stateAfter=Math.max(stateAfter>Date.now()?stateAfter:0,retryAt(e,failures))
    if(!$('status').classList.contains('warn')) status('')
  }finally{
    if(id===refreshID){
      refreshRead=null
      if(!latest) revealWorkspace({immediate:true})
      health()
      schedule()
    }
  }
}
async function run(fn,refresh=true){
  if(working) return
  if(!online){
    status(peer?'Reconnect before sending a request.':'You’re offline. Reconnect to open your workspace.',true)
    return
  }
  const version=generation
  working=true
  cancelRead()
  health()
  if(assistance?.session && !assistance.session.active) schedule()
  const controls=[...document.querySelectorAll('#issue,#join button,#send,#disconnect,#pool-picker,#new-chat,#session-stop,#session-queue,#session-pause,#session-steer,#legacy-link button,#refresh')]
    .filter(el=>!el.disabled)
  controls.forEach(el=>el.disabled=true)
  $('ask').setAttribute('aria-busy','true')
  try{
    await session()
    if(!available) throw new Error('Cross-network sync is not enabled. Open Luma on a paired computer.')
    await fn?.()
    if(refresh && peer && !wakeQueued) void refreshState()
  }catch(e){
    if(version!==generation) return
    status(e.name==='Error'?e.message:'The connection could not be verified. Check History before retrying.',true)
    if(fn===restore && !peer){
      if(e.status>=500 || e.status===429 || e.status===408 || ['TimeoutError','TypeError'].includes(e.name)){
        pendingPool??={attempts:0}
        pendingPool.after=retryAt(e,pendingPool.attempts+1)
        status('Waiting for a connection. Luma will retry automatically.')
      }else pendingPool=null
    }
    if($('desk').hidden && $('connect').hidden && $('signin').hidden){
      $('load-failed').hidden=false
    }
  }finally{
    working=false
    for(const ready of readyToNavigate) ready()
    readyToNavigate.clear()
    if(accountCheckQueued) checkAccount()
    controls.forEach(el=>el.disabled=false)
    $('ask').removeAttribute('aria-busy')
    health()
    if(wakeQueued){wakeQueued=false;wake()}
    else if(document.hidden) runAlerts.hide()
    else schedule()
  }
}
const accountView=workspaceAccounts({
  host:$('account-details'),link:()=>view.link(),computers:()=>showComputer(),report:message=>status(message),
  send:async data=>{
    const version=generation
    if(!online || !peer || peer.expires<=Date.now()) throw Error('Reconnect to your Constellation.')
    await session()
    current(version)
    if(!available || !peer || peer.expires<=Date.now() || latest?.self!==peer.id ||
       data.op==='create' && (document.hidden || paused || recheck || failures)) throw Error('Reconnect to your Constellation.')
    return task('devicePairing',data)
  }
})
// Registration and account access are separate, single-use decisions. Bind
// each confirmation to the displayed account. Never replay either on wake.
const computerReview=$('computer-review'),confirmComputer=$('computer-confirm'),computerReply=$('computer-reply')
let computerRequest,computerTimer,computerRead,recordShown
function closeComputer(){
  recordShown?.dispose?.()
  recordShown?.place.remove()
  recordShown=undefined
  computerRequest=undefined
  clearTimeout(computerTimer)
  computerRead?.abort()
  computerRead=undefined
  if(computerReview.open) computerReview.close()
  $('pair-lock').hidden=true
  $('pair-private').checked=true
  $('computer-list').replaceChildren()
  $('computer-list').hidden=$('device-code').hidden=$('computer-refresh').hidden=confirmComputer.hidden=true
  for(const id of ['computer-title','computer-description','computer-email','computer-help','device-code','computer-reply','signin-next']) $(id).textContent=''
  $('signin-next').hidden=true
  rememberDevice=undefined
}
function computerMessage(text,warn=false){
  computerReply.classList.toggle('warn',warn)
  if(computerReply.textContent!==text) computerReply.textContent=text
}
// A native sign-in can resume after the provider callback. A modal would
// appear above the loading screen, even while the workspace is still inert.
async function revealWorkspace(options){
  await wakeLuma(options)
  if(startupRequest){
    const request=startupRequest
    startupRequest=undefined
    showComputer(request)
  }
}
function showComputer(request){
  closeComputer()
  if(!account || !binding){
    const hint=$('signin-next')
    hint.hidden=false
    hint.textContent=request?.challenge?'Sign in first, then compare the code on the computer with the one shown here.':
      'Sign in, then return to the Luma app and open a fresh pairing link. This browser does not keep private invitations.'
    if(request?.challenge) rememberDevice=()=>poolAPI.rememberComputer?.(request)
    return
  }
  if(!available || working || assistance?.session || document.querySelector('dialog[open]'))
    return status('Finish the current task and reopen the link from Luma.',true)
  $('computer-email').textContent=account.email
  const title=$('computer-title'),description=$('computer-description'),help=$('computer-help')
  const code=$('device-code'),cancel=$('computer-close')
  cancel.textContent='Close'
  if(!request){
    title.textContent='Signed-in computers'
    description.textContent='Sign-in alone grants no machine control. To connect your Constellation, choose Pair this workspace in Luma on your coordinator.'
    $('computer-refresh').hidden=false
  }else if(request.invalid || request.expires<=Date.now()){
    title.textContent='Open a fresh link'
    description.textContent='This request is invalid or expired. Start again from Luma on your computer.'
  }else{
    const pairing=!!request.pair
    title.textContent=pairing?'Pair this workspace?':'Check the code'
    $('pair-lock').hidden=!pairing
    description.textContent=pairing?'This links the Constellation to your account. Only accept an invitation from a coordinator you trust.':
      'Compare this code with Luma on the computer you’re signing in to. Continue only if they match and you started this request.'
    if(!pairing){
      code.textContent=request.challenge.slice(0,8).toUpperCase()
      code.hidden=false
    }
    help.textContent=pairing?'Pairing can grant owner access, including shared clipboard history. The invitation determines which machines and actions you can use.':
      'The computer will show your email. Signing in does not grant control. Pairing your workspace is a separate step.'
    computerRequest={...request,scope:generation}
    computerTimer=setTimeout(()=>showComputer({invalid:true}),request.expires-Date.now())
    confirmComputer.textContent=pairing?'Pair this workspace':'Sign in on computer'
    confirmComputer.disabled=confirmComputer.hidden=false
    cancel.textContent='Cancel'
  }
  computerMessage('')
  computerReview.showModal()
  title.focus()
  if(!request) void listComputers()
}
async function listComputers(wait=false){
  if(!computerReview.open || $('computer-refresh').hidden || computerRead) return
  const controller=computerRead=new AbortController(),scope=generation
  const valid=()=>controller===computerRead && scope===generation && computerReview.open
  const labels={macos:'Mac',windows:'Windows',linux:'Linux'}
  const list=$('computer-list'),refresh=$('computer-refresh')
  const end=Date.now()+(wait?10000:0)
  // While no computer answers the owner still ends a connection here (Contract 5.6). recordList draws nothing
  // where the portal refuses, so nobody else sees a row.
  if(!recordShown){
    const shown=recordShown={place:node('div')}
    list.after(shown.place)
    import('/connected-agents.js').then(page=>{
      if(recordShown===shown) shown.dispose=page.recordList?.(shown.place,agentRecord)
    }).catch(console.error)
  }
  async function read(){
    if(!valid()) return
    refresh.disabled=true
    try{
      await session(false,controller.signal)
      const {computers}=await sender(controller.signal)({op:'myComputers'})
      if(!valid()) return
      if(!Array.isArray(computers)) throw Error()
      const rows=computers.filter(c=>typeof c?.id==='string' && /^[a-f0-9]{32}$/.test(c.id) &&
        typeof c.paired==='boolean' && typeof c.label==='string' && Object.hasOwn(labels,c.label))
      list.replaceChildren(...rows.map(c=>{
        const li=node('li')
        li.append(node('strong',labels[c.label]+' · '+c.id.slice(0,6).toUpperCase()),node('small',c.paired?'Paired':'Ready to pair'))
        return li
      }))
      list.hidden=!rows.length
      computerMessage(rows.length?'':Date.now()<end?'Waiting for Luma on your computer…':'No computers are signed in yet. Open Luma on your computer to sign in.')
      if(Date.now()<end && !document.hidden){
        computerTimer=setTimeout(read,Math.min(2500,end-Date.now()))
        return
      }
    }catch{
      if(valid()) computerMessage('Could not refresh computers. Check your connection, then try again.',true)
    }
    if(valid()){refresh.disabled=false;computerRead=undefined}
  }
  computerMessage('Checking signed-in computers…')
  await read()
}
confirmComputer.onclick=async()=>{
  const request=computerRequest
  if(!request || working || !computerReview.open || document.hidden || request.scope!==generation) return
  if(request.expires<=Date.now()) return showComputer({invalid:true})
  clearTimeout(computerTimer)
  confirmComputer.disabled=true
  computerMessage('Verifying your account…')
  await run(async()=>{
    if(request!==computerRequest || document.hidden || request.expires<=Date.now()) return
    try{
      if(request.pair) return await connect(request.pair,null,$('pair-private').checked)
      const result=await sender()({op:'claimDevice',challenge:request.challenge})
      if(request!==computerRequest) return
      if(result.ok!==true || typeof result.linked!=='boolean') throw Error()
      $('device-code').hidden=confirmComputer.hidden=true
      $('device-code').textContent=''
      $('computer-title').textContent='Sign-in approved'
      $('computer-description').textContent=result.linked?'This computer is already paired with your account.':
        'Return to Luma on your computer and choose Pair this workspace to connect your Constellation.'
      $('computer-help').textContent='Signing in does not grant machine control.'
      $('computer-close').textContent='Done'
      $('computer-refresh').hidden=false
      $('computer-title').focus()
      computerRequest=undefined
      void listComputers(true)
    }catch(error){
      if(request!==computerRequest) return
      if(request.pair && error.name==='BrowserStorageError') return computerMessage(error.message,true)
      computerMessage(!request.pair && error.status===409?'This code expired, was already used or belongs to another account. Start again from your computer.':
        'Could not confirm this request. Check the computer before opening a new link.',true)
    }
  },false)
  if(request===computerRequest){
    if(!computerReply.classList.contains('warn')) computerMessage('Check your connection and open a fresh link from Luma.',true)
    computerRequest=undefined
    $('device-code').hidden=confirmComputer.hidden=true
    $('device-code').textContent=''
    $('computer-close').textContent='Close'
    $('computer-close').focus()
  }
}
$('computer-refresh').onclick=()=>{
  if(computerRead) return
  void listComputers()
}
$('computer-close').onclick=closeComputer
computerReview.oncancel=event=>{event.preventDefault();closeComputer()}
$('show-computers').onclick=$('account-computers').onclick=()=>showComputer()
window.addEventListener('hashchange',()=>{
  const request=poolAPI.takeComputerRequest?.()
  if(!request) return
  if(document.querySelector('body > [data-luma-pending]')) startupRequest=request
  else showComputer(request)
})
$('issue').onclick=()=>run(async()=>{
  const {ticket}=await sender()({op:'issue'})
  if(!/^[a-zA-Z0-9_-]{43}$/.test(ticket)) throw new Error('Try signing in again.')
  $('ticket').value='luma://sync?'+ticket
  $('ticket').hidden=$('copy').hidden=false
  $('expires').textContent='Valid once for five minutes. Paste only on your coordinator.'
  status('Paste this code in the desktop app under Use a one-time coordinator code.')
  setTimeout(()=>{if($('ticket').value.endsWith(ticket)){$('ticket').value='';$('ticket').hidden=$('copy').hidden=true;$('expires').textContent='Code expired.'}},300000)
})
$('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText($('ticket').value);status('Code copied. Return to Luma on your computer and choose Connect.')}
  catch{$('ticket').select();status('Use your keyboard to copy the selected code.')}
}
$('join').onsubmit=e=>{
  e.preventDefault()
  run(async()=>{
    const raw=$('link').value.trim()
    $('link').value=''
    await connect(invitation(raw),null,$('link-private').checked)
  },false)
}
async function verifyContinuation(draft,raw,version){
  // A different browser can delete the prompt, replace this turn or change
  // Agent while the follow-up is being edited. Recheck only on explicit Send.
  const check=()=>{
    current(version)
    const reason=resumeProblem(turns.get(chatId),draft)
    if(reason) throw new Error(reason)
    if(draft!==continuation || editor.value!==raw) throw new Error('Review the edited follow-up before sending.')
  }
  check()
  const active=chats
  try{await active.refresh()}
  catch(error){
    if(chats===active){historyError(error);paintTurn()}
    throw new Error('Chat history could not be verified. Check the conversation before continuing.')
  }
  current(version)
  historySynced()
  drawChats()
  check()
  const snapshot=await task('state')
  await session()
  current(version)
  render(snapshot)
  check()
}
function queueMessage(turn,request,draft){
  const {chatId,target}=request
  if(!queued.add({chatId,turnId:turn.turnId,linked:!!turn.linked,target,request,...draft,scope:followUpScope(),
      provider:followUpProvider(chatId,target),manualHandoffId:handoff.manualReply(chatId,target)}))
    throw Error('Edit or discard the earlier follow-up first.')
}
function followUpScope(){
  return JSON.stringify([generation,peer?.pool,peer?.id,latest?.account.id,latest?.account.role])
}
function followUpProvider(id,target){
  const agent=chatAgent(latest.agent,target),device=latest.devices.find(d=>d.id===target)
  const choice=permissions.selection({scope:peer.pool,agent,chatId:id,target,eligible:true})
  return JSON.stringify([agent?.enabled,agent?.lumaAgent,agent?.chatProviders,agent?.provider,agent?.revision,agent?.runRevision,agent?.name,
    agent?.external,latest.intelligence?.name,device?.accountId,device?.shared,choice])
}
// A queued instruction stays local to the originating pool and tab. Never
// apply the foreground chat's machine, draft or provider to another chat.
function readyFollowUp(entry){
  const {chatId:id,target,turnId,request}=entry,t=head(id)
  const selected=entry.floating?(popup?.id===id?popup.target:target):id===chatId?$('target').value:destinations.get(id)
  if(entry.scope!==followUpScope()){queued.remove(id);return false}
  const exact=t?.linked?t.turnId===turnId && (controlsLinked(t) || chats.hasLinkedReceipt(id,turnId)):ownTurn(t,id,turnId)
  if(!exact || !!t?.linked!==entry.linked || !inFlight(t) && t.state!=='complete' || selected!==target ||
    !latest.devices.some(d=>d.id===target && d.online && d.capabilities?.length) ||
    followUpProvider(id,target)!==entry.provider ||
    request.inventorySession && attendedInventory(target)!==request.inventorySession){
    queued.review(id)
    return false
  }
  const manualHandoffId=handoff.manualReply(id,target)
  if(entry.manualHandoffId && entry.manualHandoffId!==manualHandoffId){
    queued.review(id)
    return false
  }
  if(manualHandoffId && (t.linked || chats.atTurn(id,turnId,false))){
    entry.manualHandoffId=manualHandoffId
    return true
  }
  if(t.state!=='complete' || t.browserOnly || t.agent?.pending || t.agent?.handoff || t.agent?.browserControl ||
    chats.needsReply(id,turnId)) return false
  if(t.linked || chats.atTurn(id,turnId,true) && chats.hasReceipt(id,turnId)) return true
  queued.review(id)
  return false
}
function checkFollowUps(){
  for(const entry of queued.values()){
    if(entry.review || entry.checking || !readyFollowUp(entry)) continue
    // Allow the current render, including any settings and receipt updates,
    // to finish before the ordinary submission lock takes effect.
    queueMicrotask(()=>void deliverFollowUp(entry))
    return
  }
}
async function deliverFollowUp(entry){
  const {chatId:id,target,request}=entry
  if(working || loadingChats || historyWrites || !currentHistory() || document.hidden ||
    document.querySelector('dialog[open]') || queued.get(id)!==entry || entry.review || entry.checking || !readyFollowUp(entry)) return
  entry.checking=true
  const version=generation,manualHandoffId=entry.manualHandoffId
  await run(async()=>{
    // Another tab can change the turn or transcript while a reply is arriving.
    await chats.refresh()
    current(version)
    historySynced()
    const snapshot=await task('state')
    current(version)
    // A changed revision may contain a newer linked turn. Verify the pages
    // before allowing this draft to leave the originating tab.
    const synced=render(snapshot)
    if((entry.linked || snapshot.linkedChatRevision) && (!await synced || !linkedFeed.current(latest))) return
    current(version)
    if(queued.get(id)!==entry || entry.review || !currentHistory() || document.hidden ||
      document.querySelector('dialog[open]') || !readyFollowUp(entry) || manualHandoffId!==entry.manualHandoffId) return
    if(manualHandoffId) Object.assign(request,{steer:true,previousTurnId:entry.turnId,previousHandoffId:manualHandoffId})
    const turn=head(id)
    if(manualHandoffId && turn.linked) request.linked=true
    request.context=request.linked?'':chatContext(id)
    checkChatSize(request)
    if(queued.check({chatId:id,turnId:turn.turnId,scope:followUpScope(),target,
      provider:followUpProvider(id,target),phase:turn.state,received:turn.state==='complete',manualHandoffId})!==entry) return
    await deliverMessage(request,entry)
  })
  if(queued.get(id)===entry){
    queued.review(id)
    if(chatId===id) showFollowUp(entry)
  }
}
$('ask').onsubmit=e=>{
  e.preventDefault()
  if(!peer || !chatId || working) return
  const turn=head(chatId),previousTurnId=steering
  const linked=turn?.linked && inFlight(turn)
  if(linked && (!controlsLinked(turn,!!previousTurnId) || previousTurnId && previousTurnId!==turn.turnId)) return status(linkedStatus(turn),true)
  if(linked && (continuation || screenCommand())) return status('Send updated chat instructions to steer this task.',true)
  if(!latest || recheck || !online || failures) return status('Wait for the coordinator to finish connecting.',true)
  const raw=editor.value,screenInput=screenCommand(),button=typedScreenButton(),viewer=screenDraft
  const ctx=permissionContext()
  const useAgent=(latest.agent?.enabled || agentChat(ctx)) && !screenInput
  const version=generation,target=$('target').value,bindings=chatRefs.snapshot()
  let message
  try{message=chatRefs.read().trim()}catch(e){return status(e.message,true)}
  if(message!==raw.trim() && !useAgent)
    return status(screenInput?'Screen commands cannot include chat references.':'Connect an agent provider to use references.',true)
  const resume=continuation
  const luma=!!head(chatId)?.luma || agentChat(ctx)
  const savedFiles=uploads.snapshot()
  let permission,files
  try{
    permission=useAgent && !resume?permissions.fields(ctx):{}
    files=uploads.fields({allowed:!resume && useAgent && luma,remote:permissions.selection(ctx)?.remote})
  }catch(error){return status(error.message,true)}
  if(fine.matches || document.activeElement===editor) focusEditor()
  const clearSent=()=>{
    if(raw!==editor.value) return
    if(continuation===resume) continuation=null
    editor.value=''
    uploads.restore()
    chatRefs.restore()
    drafts.delete(chatId)
    editor.dispatchEvent(new Event('input'))
    if(resume) paintTurn()
  }
  const label=$('target').selectedOptions[0]?.textContent
  const inventorySession=target!=='mac' && attendedInventory(target)
  const fields={...files,text:message,target,advise:true,chatId,modelFirst:true,...(useAgent?{agent:true,...permission}:{}),
    ...(luma?{luma:true}:{}),...(inventorySession?{inventorySession}:{})}
  const pending=queued.get(chatId)
  if(pending && !pending.review && !steering && !screenInput)
    return status('A follow-up is already queued. Cancel it first to replace it.',true)
  if(!screenInput && !resume && !steering && inFlight(turn)){
    if(!message) return status('Enter a follow-up.',true)
    if(!(linked || ownTurn(turn,chatId)) || !target || !latest.devices.some(d=>d.id===target && d.online && d.capabilities?.length))
      return status('Choose an available machine for your follow-up.',true)
    const request={...fields,turnId:crypto.randomUUID(),background:true,context:chatContext(chatId)}
    try{checkChatSize(request)}catch(error){return status(error.message,true)}
    try{queueMessage(turn,request,{text:raw,label,bindings,savedFiles})}catch(error){return status(error.message,true)}
    destinations.set(chatId,target)
    clearSent()
    return
  }
  run(async()=>{
    current(version)
    if(!message) throw new Error('Enter a message.')
    if(resume){
      if(!useAgent || target!==resume.target)
        throw new Error('Continue on the original machine or cancel the continuation.')
      await verifyContinuation(resume,raw,version)
    }
    if(screenInput && (popup && chatId!==popup.id || viewer?.id!==assistance?.session?.id ||
      viewer && (viewer.target!==screenDestination() || viewer.target!==pageMachine())))
      throw Error('The shared desktop changed. Clear the draft and enter the command again on the intended screen.')
    if(screenInput && assistance?.session?.active && assistance.session.agent && !assistance.session.manual && !handoff.manual()) remotes.open('desktops')
    const screenReply=screenInput && !resume && message===raw.trim()?await screen?.chat(button?'Agent: Click “'+button+'”':message):undefined
    if(screenInput && screenReply===undefined) throw new Error('Screen assistance is unavailable.')
    if(screenReply!==undefined){
      // Do not include screen input or live images in synced history.
      if(version!==generation) return
      $('reply').textContent=screenReply
      notice(screenReply)
      if(!button || screen.reviewing) clearSent()
      return
    }
    if(!target || target!==$('target').value) throw new Error('Select an available machine.')
    if(!latest.devices.some(d=>d.id===target && d.online && d.capabilities.length))
      throw new Error('This machine supports screen sharing only. Open Remotes → Desktops to connect.')
    const prior=head(chatId)
    if(chatId!==fields.chatId || previousTurnId!==steering ||
       (previousTurnId && previousTurnId!==prior?.turnId) ||
       (linked ? !currentHistory() || !controlsLinked(prior,true) : linkedBusy(chatId))) throw Error(lumaUnavailable)
    if(inFlight(prior) && !previousTurnId) throw new Error('This task changed. Review your follow-up.')
    const turnId=Array.isArray(latest?.chatSessions)?crypto.randomUUID():undefined
    if(prior?.luma){
      if(!useAgent) throw Error('Choose an agent provider to continue this Luma chat, or start a new chat.')
      const reason=lumaReason(target)
      if(reason || !(prior.linked?linkedLuma(chatId,prior.turnId):ownTurn(prior))) throw Error(reason||lumaUnavailable)
    }
    const context=linked?'':chatContext(chatId)
    if(inventorySession && attendedInventory(target)!==inventorySession) throw Error('The screen session changed.')
    const request={...fields,context,...(linked?{linked:true}:{}),
        ...(resume?{resumeTurnId:resume.turnId,agentRevision:latest.agent.revision}:{}),
        ...(turnId?{turnId,background:true}:{}),...(previousTurnId?{previousTurnId,steer:true}:{})}
    checkChatSize(request)
    if(previousTurnId) queued.review(chatId)
    clearSent()
    await deliverMessage(request,{label,text:raw,bindings,savedFiles,resume})
  })
}
async function deliverMessage(request,entry){
  const {label,text:raw,bindings,savedFiles,resume,scope}=entry
  const {turnId,chatId:id,text:message,previousTurnId,previousHandoffId,luma}=request,version=generation
  const here=()=>id===chatId
  const callTurn=luma && assistant.trackCall(id,request)
  if(here() && luma) results.request(id,turnId)
  if(here()) $('reply').textContent=''
  status('Sending to '+label+'…')
  // A stale handoff or linked turn must not leave a phantom prompt
  // hiding the current request. Wait for the coordinator before updating that transcript.
  const writePrompt=()=>append('user',message,label.slice(0,160),undefined,turnId,id)
  let writing=previousHandoffId || request.linked?undefined:writePrompt()
  let answer,result
  try{
    result=await task('ask',request)
    answer=chatReply(result,result.job?.result||result.reply||'Sent. Review the request in History.')
  }catch(error){
    current(version)
    if(error.status>=400 && error.status<500) assistant.rejectCall(callTurn,error.message)
    if(previousHandoffId && error.status>=400 && error.status<500){
      if(queued.add({...entry,checking:false})) holdFollowUp(id,previousTurnId)
      status('The task changed. Review your follow-up before sending it again.',true)
      return
    }
    const rejected=error.status>=400 && error.status<500
    if(here() && (request.linked || scope || savedFiles.length || request.agentChoice) && rejected && !editor.value && !uploads.pending){
      editor.value=raw
      chatRefs.restore(bindings)
      uploads.restore(savedFiles)
      editor.dispatchEvent(new Event('input'))
    }
    if(request.linked && rejected){
      status(error.message||'The task changed. Check the latest chat before steering again.',true)
      return
    }
    writing??=writePrompt()
    if(resume && rejected && !editor.value){
      current(version)
      resume.problem='Continuation declined. Cancel and review this chat before continuing.'
      continuation=resume
      editor.value=raw
      chatRefs.restore(bindings)
      editor.dispatchEvent(new Event('input'))
      paintTurn()
      throw error
    }
    answer=error.name==='Error'?error.message:'Delivery wasn’t confirmed. Check History before resending.'
  }
  // Background control is independent of the history queue. A slow
  // encrypted save must not leave Stop disabled on a running turn.
  if((previousHandoffId || request.linked) && result){
    current(version)
    if(!ownTurn(result.session,id,turnId)) throw Error('This task changed. Check the chat before resending.')
    if(!request.linked && chats.needsReply(id,previousTurnId))
      void append('assistant','Stopped to follow your updated instructions.',undefined,undefined,previousTurnId,id)
    writing=writePrompt()
  }
  if(!result?.background) await writing
  current(version)
  await session()
  current(version)
  if(result?.session){
    if(scope && !ownTurn(result.session,id,turnId)) throw Error('This task changed. Check the chat before resending.')
    if(inFlight(result.session)) fastThrough=Date.now()+4800
    rememberTurn(result.session)
    rememberCheck(result.session,result)
    if(previousTurnId && !previousHandoffId && !request.linked && chats.needsReply(id,previousTurnId)){
      const stopped=append('assistant','Stopped to follow your updated instructions.',undefined,undefined,previousTurnId,id)
      if(!result.background) await stopped
      current(version)
    }
    if(result.background){status('Working on the coordinator. You can close this tab.');return}
  }
  if(!result && turnId){
    // Delivery might have succeeded. Leave this turn available for recovery.
    if(here() && !resume && !editor.value && message && result===undefined && /^Enable an available provider|^Agent access|^Choose a tool/.test(answer)){
      editor.value=raw
      chatRefs.restore(bindings)
      sizeEditor()
      refreshComposer()
    }
    status(answer,true)
    return
  }
  if(resumable(result?.session) && (typeof result.reply!=='string' || !result.reply.trim())) return
  if(!here()) return append('assistant',answer,machineLabel(result,label),result?.job?.id,turnId,id)
  await reply(answer,machineLabel(result,label),result?.job?.id,turnId)
  current(version)
  if(result?.timing?.mode==='prompt' && !result.job && latest?.self===peer.id)
    automation.review({owner:peer.id,brief:result.timing.brief,target:result.timing.target},result.timing)
  else if(result?.goal) automation.review(result.goal,result.timing)
  status(staleHistory?'Chat history is waiting to sync.':'Up to date',staleHistory)
}
$('disconnect').onclick=()=>{
  if(working || !peer || !confirm('Remove this Constellation from every browser signed in to this account? The coordinator will be asked to remove the link, synced chats and pending work. If it is offline, check that computer separately.')) return
  run(async()=>{
    const id=peer.pool
    // The coordinator may revoke its route before the final reply is delivered.
    let offline=false
    try{await task('unpair')}catch{offline=true}
    if(!binding || peer?.pool!==id) return
    try{await sender()({op:'leave',id})}catch(e){
      if(![403,404].includes(e.status)) throw e
      if((await listPools()).some(p=>p.pool===id)) throw e
    }
    poolAPI.forgetPoolKey?.(peer)
    void clearDevice({pool:id,notes:engineShell?.shell.scope()??null})
    changes?.postMessage({removed:id})
    invalidate(offline?'Account access removed. Confirm pending work on the coordinator.':'Constellation removed from this account.')
  },false)
}
async function signOutLocally(){
  const res=await fetch('/api/session',{method:'DELETE',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
  if(!res.ok) throw new Error()
  const result=await res.json()
  if(!result.ok) throw new Error()
  accountCheckVersion++
  clearTimeout(accountCheckTimer)
  try{changes?.postMessage({signedOut:true})}catch{}
  clearAccount()
  $('signin').hidden=true
  return result
}
$('signout').onclick=async()=>{
  if(signingOut || !account) return
  signingOut=true
  document.body.inert=true
  runAlerts.reset()
  try{
    const shared=await passportSession
    const complete=shared?await shared.signOut(signOutLocally):!(await signOutLocally()).passport
    // What this browser kept leaves it before the page does. A clear that fails never stops the sign-out.
    await clearDevice()
    location.replace(complete?'/':'/#finish-sign-out')
  }catch{
    signingOut=false
    document.body.inert=false
    status('Could not sign out. Check your connection and try again.',true)
  }
}
$('refresh').onclick=()=>{
  if(!peer || working || refreshRead) return
  if(!online) return status('You’re offline. Luma will refresh when you reconnect.',true)
  if(stateAfter>Date.now()) return status('Updates are paused briefly. Luma will retry automatically.')
  void refreshState(true)
}
// Same-origin messages are hints only. A late sign-out notification must
// never discard a current draft or interrupt a request in another tab.
let accountCheckQueued=false,accountCheckTimer,accountCheckVersion=0
function checkAccount(){
  if(signingOut) return
  const version=++accountCheckVersion
  clearTimeout(accountCheckTimer)
  accountCheckQueued=working || document.hidden || !online
  if(accountCheckQueued) return
  accountCheckTimer=setTimeout(async()=>{
    if(working || document.hidden || !online){accountCheckQueued=true;return}
    const snapshot=generation, previous=binding
    try{
      const {response,data}=await readWorkspaceSession({'X-Luma-Workspace':'1'},signalFor(12000))
      // A confirmed expired session follows the same quiet guest transition
      // as a successful session check with no user. Keep transient failures separate.
      const expired=response.status===401
      if(!expired && !response.ok) return
      const next=expired?{user:null}:data
      if(version!==accountCheckVersion) return
      if(snapshot!==generation || previous!==binding) return checkAccount()
      if(working || document.hidden || !online){accountCheckQueued=true;return}
      if(next.user===null){
        if(account && next.supabase) configureLogin(next.supabase)
        if(account) clearAccount()
        return
      }
      if(!next.user?.email || typeof next.binding!=='string' || !next.binding || next.binding===binding) return
      if(account) clearAccount()
      void run(restore,false)
    }catch{ /* Keep the current view on transport failures. */ }
  },120)
}
changes?.addEventListener('message',event=>{
  if(event.data?.signedOut || event.data?.sessionChanged) checkAccount()
  else if(event.data?.removed){
    const id=event.data.removed
    poolDrafts.delete(id)
    if(peer && id===peer.pool) return invalidate('This Constellation was removed from the account.')
    pools=pools.filter(p=>p.pool!==id)
    if(peer) selector()
  }
  else if(event.data?.linked && !working && account){
    if(pendingPool) void retryPool()
    else if(!peer) void run(restore,false)
    else void listPools().then(selector).catch(()=>{})
  }
})
function pause(event){
  paused=true
  if(peer && latest) syncLuma()
  clearInventory()
  if(event?.type==='pagehide'){
    closeMove()
    closeComputer()
    handoff.reset()
    clipboard.reset()
  }
  else handoff.sync()
  followRun()
  if(event?.type==='pagehide') agent.closeFiles()
  hideStaleCheckpoints()
  cancelRead()
  clearTimeout(healthTimer)
  clearScreen()
  if(event?.type==='pagehide') runAlerts.reset()
  else runAlerts.hide()
}
function wake(){
  if(peer && peer.expires<=Date.now()) return invalidate(revoked)
  if(document.hidden || !online) return
  runAlerts.stopReading()
  paused=false
  if(working){wakeQueued=true;return}
  if(accountCheckQueued) checkAccount()
  if(peer){
    if(refreshRead) return
    recheck=true
    void refreshState(true)
  }else if(pendingPool) void retryPool()
  // A native file picker can hide the page on mobile. Keep its file input
  // mounted when focus returns so the pending selection can be imported.
  else if(account && $('offline-pools')) checkAccount()
  else if(account) void run(async()=>{
    // Switching to the installed app to copy an invitation is part of setup.
    // Keep the form and any unexpired setup code if the pool is still unlinked.
    const availablePools=await listPools()
    if(availablePools.length && !firstPool().offline) await selectPool(firstPool())
  },false)
  else if($('signin').hidden) void run(restore,false)
  else checkAccount()
}
document.addEventListener('visibilitychange',()=>document.hidden?pause():wake())
window.addEventListener('offline',()=>{
  online=false
  clipboard.reset()
  runAlerts.stopReading()
  cancelRead()
  clearScreen()
  if(peer){
    recheck=true
    status('')
    if(!latest) revealWorkspace({immediate:true})
    health()
  }else status('Offline. Waiting for a connection.',true)
})
window.addEventListener('online',()=>{online=true;document.hidden?runAlerts.hide():wake()})
window.addEventListener('pagehide',pause)
window.addEventListener('pageshow',e=>{if(e.persisted) wake()})
window.addEventListener('focus',()=>{
  if(!document.hidden && !$('workspace-account').hidden) refreshMethods()
  if(peer && !working && !document.hidden && (paused || failures || Date.now()-lastSync>=15000)) wake()
  else if(!document.hidden && !working && !peer && !refreshRead) checkAccount()
})
await run(restore,false)
if(!peer || !online || failures || !available || $('desk').hidden){
  const ready=online && !failures && $('load-failed').hidden && (!$('signin').hidden || !$('connect').hidden)
  revealWorkspace({immediate:!ready})
}
if(!online && $('desk').hidden && $('connect').hidden && $('signin').hidden) $('load-failed').hidden=false
