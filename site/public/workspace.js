import {explicitButton} from '/desktop-button.js'
import {chatBeams,chatRemotes,browsersPage,remoteStyles} from '/chat-remotes.js'
import {bindReferenceNavigation,referenceSource,universeReferences} from '/workflows.js'
import {mountConductor,wakeLuma} from '/conductor.js'
import {workspaceAccounts} from '/workspace-accounts.js'
import {sidebarStorage,phoneSummary,remoteHeader,remoteDesktops,desktopControl,bannerStack,profileName} from '/sidebar.js'
import {loadSessionView} from '/tmux-card.js'
import {view} from '/workspace-view.js'
import {currentWorkspace} from '/workspace-routes.js'
import * as poolAPI from '/workspace-pools.js'
import {paced,pageDoors,sessionBlocks,terminalAccess} from '/workspace-machines.js'
import {CANNOT_OPEN,MEMBER_HIDDEN,boxHandover,boxName,chatPages,clearDevice,computerNotice,portalChats,unsentNote} from '/workspace-chats.js'
import {askHandover,cameOverNotice} from '/came-over.js'
import {releaseTag,releasePage} from '/release.js'
import {workspaceHistory} from '/workspace-history.js'
import {agentAlerts} from '/workspace-alerts.js'
import {destinations,labels as actionNames} from '/destinations.js'
import {sealPassword,unlockForm} from '/screen-unlock.js'
import {kindOf,loadingShell,skeletonClass} from '/loading-shell.js'
const {accountKey,openPools,exchange,linkPool,pairingCode,legacyAccess,removeLegacy}=poolAPI
let startupRequest=poolAPI.takeComputerRequest?.(true)
const $=id=>document.getElementById(id)
const dialog=$('screen-dialog')
const signInError='Sign in to open your web workspace.'
const screenError='Screen session ended. Check access on the selected computer before reconnecting.'
let peer,account,binding,key,pools=[],latest,working=false,timer,available=false
let generation=0, refreshID=0, screen, assistance, dismissed='', expiry, freshness
let online=navigator.onLine!==false, refreshRead, recheck=false, grantTimer, healthTimer
let lastSync=0, failures=0, wakeQueued=false, paused=false, pendingPool
let stateAfter=0
// Set once the screen module has loaded. endingChip is a share whose End was pressed.
let chipFor=()=>null, chipID, endingChip=''
const revoked='Your access to this Constellation expired or was removed.'
let initiatedScreen,initiatedTarget,wantedTarget='mac'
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
const portalNames={clips:'clipboard',organizer:'notes'}
const sections=page=>document.querySelectorAll('.workspace [data-page="'+page+'"]')
// Draws the product of this page in place of today's, or leaves the product that was there. True where one is drawn.
function syncProduct(page=view.route()){
  queueMicrotask(paintChip)
  // Storage stands in the menu only where its class is at v1.
  const storage=sidebarStorage(!!(latest?.engine && engineShell?.on('storage')))
  if(storage) storage.onclick=()=>view.go('storage')
  if(page!=='universes') universeAsk=null
  const name=portalNames[page]||page
  const product=latest?.engine && engineShell && {...pages,...window.lumaPages}[name]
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
  // The sheet gives the page of a product the place of its heading by this name.
  productHost.dataset.product=name
  if(!productHost.isConnected) panels[0].before(productHost)
  const seed=seeds.seed(name,enginePage!==page)
  enginePage=page
  // Universes get what a link or an opener asked for and the graphs, Storage the takes of this device.
  const own=entries.entrySeed(name,{go:universeAsk??currentWorkspace().id,graphs,
    takes:entries.deviceTakes({state:()=>latest,scope:()=>engineShell.shell.scope()})})
  void engineShell.mount(page,productHost,product.load,name==='notes'?{references,recordingKey,id:seed?.id??null}:own!==undefined?own:newChats?.seed(page)??seed)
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
    Object.assign(pages,products.productPages(),chatPages())
    Object.assign(pages,entries.entryPages())
    seeds=pageSeeds()
    const made=createShell({surface:'portal',
      send:paced((entry,input,{signal,long}={})=>task('engine',{entry,input},undefined,signal,{long}),{clock:pageClock}),
      today:(op,data,signal)=>task(op,data,undefined,signal),
      state:()=>latest,
      go:(route,id)=>{
        seeds.went(route,id)
        if(route==='universes') universeAsk=id||null
        if(route==='chat') return id?showChat(id):view.go('chat')
        if(route==='new') return showChat(undefined,'chat',id?.text)
        if(route==='agent-setup') return $('agent-setup').click()
        view.go(portalPages[route]||route,true,id)
      },
      toast:(text,warn)=>status(text,warn),
      title:text=>{if(view.route()==='chat') $('page').textContent=text==='New chat'?'Chat':text},
      modal:(element,{title,size='medium'}={})=>{
        modal(title||window.LumaModal.titleOf(element),'',size)
        $('screen-dialog-content').append(element)
        return ()=>{if(element.isConnected && dialog.open) closeDialog()}
      },
      scope:()=>JSON.stringify([generation,latest?.self,latest?.account?.id]),
      online:()=>online,
      doors:chatDoors})
    // The outbox has a scope only once the list of links has come and one of them is open (Contract 5.14, 1).
    const chatsNow=portalChats({engine:made,alerts,
      link:()=>peer && pools.some(p=>p.pool===peer.pool)?{pool:peer.pool,pools:pools.map(p=>p.pool)}:null})
    await chatsNow.restore().catch(console.error)
    if(version!==generation){chatsNow.dispose();made.dispose();return}
    engineShell=made
    newChats=chatsNow
    handOver()
    alerts.sync(made.on('chat') && latest?.account?.role==='owner')
    // The page that stands is drawn again, so that today's code of it stops where a product takes its place.
    // Every page gets the menu of this shell, also one that has no product.
    if({...pages,...window.lumaPages}[portalNames[view.route()]||view.route()]) view.go(view.route(),false)
    else syncProduct()
    engineFailed=false
    updatePageLoading()
    syncPeople()
  }catch(error){
    if(version===generation){
      engineLoading=undefined
      engineFailed=true
      updatePageLoading()
    }
    console.error(error)
  }
}
function syncPeople(){
  if(!engineShell) return
  sessionBlocks(engineShell)
  products.peopleAgents(engineShell,{element:$('connected-agents'),record:agentRecord})
}
// The connections of the record at the portal (Contract 5.27), sent as the ops of computers are.
const agentRecord={state:()=>sender()({op:'recordState',workspace:null}),
  disconnect:(workspace,connection)=>sender()({op:'recordDisconnect',workspace,connection})}
// Nothing of one account or computer is seen by the next, and no held answer of it is kept.
// The chats that only this browser can read go to the coordinator, and only after a clear yes (Contract 6.9).
function handOver(){
  if(!newChats.on() || !peer || computerNotice({state:latest,release:releaseTag})) return
  const link=peer,version=generation,send=sender()
  const handover=boxHandover({client:engineShell.shell.engine,self:link.id,pool:link.pool,key:poolAPI.privateChatKey?.(link)||key,
    load:()=>send({op:'transcript',id:link.pool})})
  void (async()=>{
    const {rows}=await handover.read()
    if(version!==generation || rows && !rows.length) return
    const report=await askHandover({box:await boxName(link.id),host:document.querySelector('.workspace .stage'),
      run:async()=>version===generation?handover.run():null})
    if(version===generation && report?.waiting) status(CANNOT_OPEN,true)
  })().catch(error=>console.error(error?.code||'handover_failed'))
}
function dropEngine(){
  alerts.reset()
  newChats?.dispose()
  newChats=undefined
  engineShell?.dispose()
  engineShell=engineLoading=enginePage=undefined
  productHost.remove()
}
const discover=(data,signal)=>task('agent',data,undefined,signal)
$('workspace-chat-profile').onclick=()=>$('workspace-preferences').showModal()
const settings=()=>$('agent-setup').click()
let accountUniverse,coordinatorUniverse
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
const dialogs=()=>document.querySelector('dialog[open]')
const banners=bannerStack($('alerts'))
function workspaceScope(){
  return peer && latest?.self===peer.id && peer.expires>Date.now() && binding ?
    JSON.stringify([generation,peer.pool,peer.id,latest.account?.id,latest.account?.role]):''
}
// The call of Luma shows the chat of v1 in its frame. Nothing of a turn of before reaches it.
const assistant=mountConductor({discover,settings,references,
  submit:async()=>{throw Error('Open the chat to continue.')},
  stop:async()=>{},open:id=>showChat(id),navigate:({page}={})=>{if(page) view.go(page)},
  popupChat:()=>{},chatFrame:()=>newChats?.on()?newChats:null,screen:()=>screen?.appTask()})
function syncLuma(){
  const scope=latest?.engine && !computerNotice({state:latest,release:releaseTag})?workspaceScope():''
  assistant.sync({scope,agent:latest?.agent,devices:latest?.devices,available:!!scope,sessions:[],
    archivedChatIds:latest?.archivedChatIds})
}
function showChat(id,page='chat',text,machine){
  // Every way to a chat leads to the page of v1, and with no ID to a new chat.
  if(newChats?.on()){
    const was=newChats.open()?.chat
    void newChats.show(id,text,machine).then(shown=>{
      if(!shown) return
      // A screen review belongs to the chat it was typed in.
      if(newChats.open()?.chat!==was) screen?.changeChat()
      if(page) view.go(page)
      else syncProduct()
    },console.error)
  }
}
$('new-chat').onclick=()=>showChat()
$('agent-setup').onclick=()=>{
  products?.openSetup(engineShell,pages['agent-setup'],{allowed:latest?.agent?.canConfigure,host:setupHost})
}
let updateDesktops
// The same authorized screen follows the viewer between Desktops and
// chat. Never create another frame reader or another access grant.
const assisted=$('screen-notice').parentElement
const screenAnchor=document.createComment('Desktop viewer')
$('screen-notice').before(screenAnchor)
const assistAnchor=document.createComment('Shared screen in chat')
assisted.before(assistAnchor)
function closeDesktops(){
  closeBrowsers()
  if(!updateDesktops) return
  assistAnchor.after(assisted)
  $('desktops').replaceChildren()
  updateDesktops=null
}
function showDesktops(){
  showBrowsers()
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
function desktopCards(source='desktops'){
  if(!peer || !latest || latest.self!==peer.id) return []
  const owner=latest.account.id==='owner' && latest.account.role==='owner'
  const computers=latest.devices.filter(d=>owner && d.shared===false && d.accountId===latest.account.id &&
    ['macos','linux','windows'].includes(d.platform))
  return computers.map(d=>{
    const session=screen?.sessionFor(d.id)
    return desktopControl(d,{
      session:session?.id===initiatedScreen?session:null,
      queueSession:latest.assistance?.session?.target===d.id?latest.assistance.session:undefined,
      queueAction:desktopQueueAction,chatTitle:()=>undefined,
      full:screenTarget(latest.assistance,d.id)?.fullControl,change:changeFullControl,
      locked:screenTarget(latest.assistance,d.id)?.grant==='locked',
      getControl:screenTarget(latest.assistance,d.id)?.grant?
        ()=>getFullControl(screenTarget(latest.assistance,d.id)?.grant==='locked'):undefined,
      ready:!!screen && !working && !accessRequest && screenReady(),
      trusted:screenTarget(assistance,d.id)?.trusted,blocked:desktopBlocked(screenTarget(latest.assistance,d.id)?.blocked),
      available:screenTarget(latest.assistance,d.id)?.canRequest===true && screenTarget(assistance,d.id)?.canRequest===true,
      occupied:!!(assistance?.session || latest.assistance?.session),
      pending:accessRequest===d.id,
      request:(trustedOnly)=>requestControl(d.id,source,trustedOnly),
      reconnect:source==='desktops' && previousDesktop(d.id)?()=>reconnectDesktop(d.id):undefined,
      view:id=>screen.command('assist-view',id),
      stop:id=>screen.command('assist-stop',id).catch(()=>notice('Could not confirm the end of sharing. Check the selected computer.'))
    })
  })
}
const beamSend=data=>task('beam',data)
const remoteDoors=pageDoors(()=>engineShell?.on('browser') && owns()?engineShell.shell:null)
// The tab Browsers of Remotes: the same page as in the app.
let browserPage
function closeBrowsers(){
  browserPage?.dispose()
  browserPage=undefined
}
function showBrowsers(){
  const host=$('browsers')
  if(!peer || !latest || latest.self!==peer.id || !host || host.hidden || view.route()!=='browsers') return
  const door=!!engineShell?.on('browser') && owns()
  if(browserPage?.door===door) return
  closeBrowsers()
  browserPage=browsersPage(host,{doors:door?remoteDoors:null,header:remoteHeader('browsers',null,page=>view.go(page))})
  browserPage.door=door
}
// The opened chat whose desktops or Beams stand, while the page it was opened from stands.
let remoteFor=null
const owns=()=>latest?.account?.id==='owner' && latest.account.role==='owner' && latest.engine?.role!=='member'
const doorChat=()=>remoteFor && owns() && remoteFor.route===view.route() && remoteFor.chat===newChats?.open()?.chat &&
  workspaceScope()?remoteFor.chat:null
const beamChat=chatBeams({send:beamSend,portal:true,go:page=>view.go(page),context:()=>{
  const chat=doorChat()
  return {chat,scope:peer?.id,target:'mac',enabled:!!chat,active:latest?.beamChats?.includes(chat)}
}})
const remotes=chatRemotes({
  context:()=>{
    const chat=doorChat()
    return !!chat && JSON.stringify([workspaceScope(),chat])
  },
  desktopCards:()=>desktopCards('chat'),desktopTarget:screenDestination,screen:()=>screen,
  go:page=>view.go(page==='pool'?'machines':page),
  messageBox:()=>remoteFor?.write,
  ...remoteDoors
})
function syncRemotes(){
  const viewer=$('live-assist')
  if(viewer) remotes.place(viewer,screenAnchor)
  remotes.sync()
  beamChat.sync()
  paintChip()
}
function paintChip(){
  const s=assistance?.session
  const chip=s?chipFor({session:s,self:peer?.id,initiated:initiatedScreen,name:screenName(),now:Date.now(),
    onScreen:!!$('live-assist')?.getClientRects().length}):null
  const shown=!!chip && chip.id!==endingChip
  chipID=chip?.id
  $('screen-chip').hidden=!shown
  if(shown) $('screen-chip-show').setAttribute('aria-label','Show the shared screen of '+chip.name)
  $('link-pool')?.classList.toggle('chipped',shown)
}
$('screen-chip-show').onclick=()=>{
  const id=chipID
  if(!id || !screen) return
  view.go('desktops')
  void screen.command('assist-view',id)
}
$('screen-chip-end').onclick=async()=>{
  const id=chipID
  if(!id || !screen) return
  endingChip=id
  paintChip()
  try{await screen.command('assist-stop',id)}
  catch{
    // The share may still run: show it again at the next state.
    if(dismissed===id) dismissed=''
    status('Screen sharing did not stop. Try again.',true)
    await refreshState()
  }finally{
    endingChip=''
    paintChip()
  }
}
function openDesktops(chat){
  remoteFor={chat,route:view.route()}
  remotes.open('desktops')
  if(!remotes.showing('desktops')) remoteFor=null
  syncRemotes()
}
const chatDoors={
  welcome:()=>$('welcome'),
  remotes:chat=>owns()?{
    desktops:()=>{
      openDesktops(chat)
      if(remotes.showing('desktops')) void desktopCards('chat').find(device=>device.id===screenDestination())?.connect?.()
    },
    beams:()=>{
      remoteFor={chat,route:view.route()}
      beamChat.sync()
      $('use-beams').click()
    },
    ...(engineShell?.on('browser')?{browsers:write=>{
      remoteFor={chat,route:view.route(),write}
      remotes.open('browsers')
      if(!remotes.showing('browsers')) remoteFor=null
      syncRemotes()
    }}:{})
  }:{},
  // The same check as in the app. Without a viewed screen the words go to Luma as any message.
  screenStep(chat,draft){
    const text=draft.text.trim(),button=explicitButton(text),share=assistance?.session
    if(!screen || !owns() || !share || share.hosting || !(button || /^(?:agent|control mac)\s*:/i.test(text))) return null
    return (async()=>{
      if(draft.files.length || draft.references.length){
        notice('Remove the attachments to type a screen step.')
        return false
      }
      if(share.active && share.agent && !share.manual) openDesktops(chat)
      const message=await screen.chat(button?'Agent: Click “'+button+'”':text)
      if(message) notice(message)
      return screen.reviewing
    })()
  }
}
$('chat-remote-dialog').addEventListener('close',()=>{
  if($('chat-remote-dialog').open) return
  remoteFor=null
  syncRemotes()
})
let beamPage
async function recordingKey(){
  const p=peer
  if(!p?.token || !p.pool || latest?.self!==p.id || latest.account?.id!=='owner' ||
    latest.account.role!=='owner' || !crypto.subtle) return
  const bytes=new TextEncoder().encode(JSON.stringify(['luma.recording.local.v1',location.origin,p.pool,p.id,p.token]))
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  if(peer===p) return btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
let initialPage='chat',engineFailed=false
const PRODUCT_PAGES=['chat','chats','organizer','goals','schedules','workflows','universes','clips','storage','usage']
function updatePageLoading(){
  // Keep existing content in place during all later reads.
  const waiting=peer && online && !failures && !paused && !$('status').classList.contains('warn') &&
    (!latest || (latest.engine && !engineShell && !engineFailed && PRODUCT_PAGES.includes(initialPage)))
  const loader=$('page-loading')
  if(!loader) return
  if(waiting){
    const message='Loading '+$('page').textContent+'…'
    if(loader.firstElementChild.textContent!==message) loader.firstElementChild.textContent=message
    const shape=skeletonClass(kindOf(initialPage))
    if(loader.className!==shape) loader.className=shape
  }
  const hidden=!waiting
  if(loader.hidden!==hidden) loader.hidden=hidden
}
document.querySelector('.workspace').addEventListener('workspacepage',({detail})=>{
  initialPage=detail
  if(detail==='account') void unsent.ask()
  // A member has no page of the owner.
  if(latest?.engine?.role==='member' && MEMBER_HIDDEN.includes(detail)) return void queueMicrotask(()=>view.go('overview'))
  // A page that a product draws is no page of today's: none of its code runs below.
  if(syncProduct(detail)) detail=''
  syncRemotes()
  syncPeople()
  if(detail!=='settings') $('workspace-preferences').close()
  if(!peer && account){
    $('desk').hidden=true
    $('connect').hidden=false
  }
  refreshMethods()
  updatePageLoading()
  if(detail==='desktops') showDesktops()
  else closeDesktops()
  if(detail==='browsers') showBrowsers()
  screen?.status()
  paintChip()
  if(detail==='beams' && !beamPage){
    const host=$('beams')
    loadingShell(host,{label:'Loading Beams',kind:kindOf('beams')})
    Promise.all([import('/beam-view.js'),remoteStyles()]).then(([{mountBeams}])=>{
      if(view.route()==='beams' && !beamPage) beamPage=mountBeams(host,{
        send:beamSend,portal:true,go:page=>view.go(page),openChat:id=>showChat(id),machines:()=>latest?.devices||[],
        async startSetup(){showChat()}
      })
    }).catch(()=>{if(view.route()==='beams') host.textContent='Beams could not be loaded.'})
  }
  else if(detail!=='beams' && beamPage){beamPage.stop();beamPage=undefined}
  if(move && move.page!==detail) closeMove()
  if(detail!=='advanced') $('advanced-tmux').open=false
  if(inventory && !inventory.active() && !inventory.kept()) clearInventory()
  if(!peer || !latest) return
  if(detail==='machines') view.showMap(latest)
  if(detail==='advanced'){
    renderAdvanced()
    $('advanced-title').focus({preventScroll:true})
  }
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
  if(!online || failures || !(peer?.expires>Date.now()) || !(Date.parse(latest?.browserSession?.expiresAt)>Date.now()))
    syncMove()
  if(inventory && !inventory.active() && !inventory.kept()) clearInventory()
  clearTimeout(healthTimer)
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
  }
  const nextLabel=({offline:'Offline',retry:'Reconnecting',connecting:lastSync?'Checking access':'Connecting',
    stale:'Waiting for coordinator',fresh:'Synced'})[state]
  const quiet=state==='fresh'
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
  if(!document.hidden && lastSync) healthTimer=setTimeout(health,elapsed<60?1000:15000)
}
function cancelRead(){
  refreshID++
  refreshRead?.abort()
  refreshRead=null
  clearTimeout(timer)
}
function reset(){
  $('workspace-preferences').close()
  $('workspace-connection').open=false
  coordinatorUniverse?.lock()
  coordinatorUniverse=undefined
  accountView.reset()
  closeMove()
  closeComputer()
  clearInventory()
  terminalWrite=accessRequest=undefined
  advancedTarget=''
  $('advanced-tmux').open=false
  $('advanced-machine').replaceChildren()
  $('advanced-machine').disabled=$('advanced-stop').hidden=$('advanced-screen').hidden=true
  for(const id of ['advanced-status','advanced-inventory','advanced-guide','advanced-attach']) $(id).textContent=''
  dropEngine()
  document.querySelector('.came-over-question')?.remove()
  generation++
  cancelRead()
  clearTimeout(grantTimer)
  pendingPool=null
  recheck=wakeQueued=false
  lastSync=failures=0
  stateAfter=0
  dismissed=''
  latestAccess=initiatedScreen=initiatedTarget=latest=peer=null
  wantedTarget='mac'
  health()
  status('')
  clearScreen()
  notice()
  clearTimeout(timer)
  banners.sync(workspaceScope())
  closeDesktops()
  beamPage?.stop();beamPage=undefined
  view.reset()
  showComputerState(null)
  homeNotice?.dispose()
  homeNotice=undefined
  $('load-failed').hidden=true
  $('legacy-link')?.remove()
  $('offline-pools')?.remove()
  $('backup-browser').close()
  $('save-pool-key').hidden=true
  $('link-private').checked=true
  for(const id of ['machines','pool-picker','destinations']) $(id).replaceChildren()
  requestLog.reset()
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
  $('ticket').value=$('link').value=''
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
// A one-off owner view. Keep names out of machine cards and their background refresh cycle. Dropping the view also
// cancels the relay request.
let inventory,advancedTarget=''
function attendedScreen(id){
  const live=assistance?.session
  // This tab must have requested the exact, still approved screen. An
  // account-wide snapshot alone cannot confer access on a second browser.
  return live?.id && live.id===initiatedScreen && live.id===latest?.assistance?.session?.id &&
    live.target===id && id===initiatedTarget && screenDestination()===id && live.sender===peer?.id &&
    live.hosting===false && live.active===true && live.until>Date.now() && !live.manual &&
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
    assistance?.session?.target!==target && latest.assistance?.session?.target!==target) return {direct:true,id:'owner',target}
  const live=attendedScreen(target)
  if(live?.terminalV1!==true || live.terminalInline!==true || !inventoryDevice(target) || document.hidden || !available ||
    !online || paused || recheck || failures || Date.now()-lastSync>=20000 || screen?.reviewing || screen?.taskActive ||
    ['running','waiting'].includes(live.work?.stage)) return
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
function canRequestAccess(target,source){
  return screenReady() && !working && !!screen &&
    (source==='chat'?!!remotes.showing('desktops'):
      source==='desktops'?view.route()==='desktops' && !$('desktops').hidden:
      source==='pool'?!$('machines').closest('[data-page]').hidden:
      !advancedPage.hidden && target===advancedTarget && $('advanced-machine').value===target) &&
    latest.devices.find(d=>d.id===target)?.online!==false &&
    screenTarget(latest.assistance,target)?.canRequest===true && !desktopBlocked(screenTarget(latest.assistance,target)?.blocked) &&
    screenTarget(assistance,target)?.canRequest===true && !assistance.session && !latest.assistance.session &&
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
  const occupied=assistance?.session || latest.assistance?.session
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
  view.go('desktops')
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
  if(!previous || !screenReady() || accessRequest || working || view.route()!=='desktops') return
  const current=()=>version===generation && view.route()==='desktops' && !document.hidden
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
      await requestControl(target,'desktops',screenTarget(assistance,target)?.trusted===true)
    }
  }catch{
    if(current()) notice('Could not reopen the desktop. Refresh Desktops and try again.')
  }finally{
    if(version===generation){accessRequest=undefined;screenChoice();schedule()}
  }
}
async function requestControl(target,source='advanced',trustedOnly=false){
  if(working || accessRequest || !screenReady() || !target || !screenTarget(assistance,target)?.canRequest) return
  const seen=screenTarget(latest.assistance,target)
  if(seen?.grant==='locked') return getFullControl(true)
  if(seen?.unlock){
    wantedTarget=target
    viewScreen()
    screen.showUnlock()
    return
  }
  const blocked=desktopBlocked(seen?.blocked)
  if(blocked) return notice(blocked)
  if(assistance?.session?.target===target && assistance.session.id===initiatedScreen) return viewScreen()
  wantedTarget=target
  const scope=generation
  const current=()=>canRequestAccess(target,source) && (!trustedOnly || screenTarget(assistance,target)?.trusted===true)
  if(!current()) return
  accessRequest=target
  cancelRead()
  screenChoice()
  renderAdvanced()
  try{
    await screenAPI('assist',{op:'request',target,...(trustedOnly?{trustedOnly:true}:{})},current)
    if(scope!==generation) return
    if(source==='pool' && assistance?.session?.target===target && !$('machines').closest('[data-page]').hidden) viewScreen()
    await refreshState()
    if(advancedReady() && !$('advanced-stop').hidden) $('advanced-stop').focus({preventScroll:true})
  }catch(error){
    if(scope===generation){
      await refreshState()
      const reason=scope===generation && desktopBlocked(screenTarget(latest.assistance,target)?.blocked)
      if(scope===generation) status(reason || ([403,409].includes(error.status) && error.message) || 'Screen request not confirmed. Refresh to check access before trying again.',true)
    }
  }finally{
    if(scope===generation){accessRequest=undefined;screenChoice();renderAdvanced();schedule()}
  }
}
$('advanced-screen').onclick=()=>{
  if(advancedReady() && !$('advanced-screen').hidden) void requestControl(advancedTarget,'advanced',screenTarget(assistance,advancedTarget)?.trusted===true)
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
const viewingDesktop=()=>view.route()==='desktops'
function openInventory(viewer){
  if(working || !online || !peer || document.hidden || !viewingDesktop() || dialogs()) return
  if(terminalScreen(viewer.target)?.id!==viewer.id) throw Error('This screen session changed. Open it again.')
  if($('live-assist')?.classList.contains('expanded')) void screen.command('assist-zoom')
  advancedTarget=viewer.target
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
  $('live-frame')?.removeAttribute('src')
  closeDialog()
  screen?.status()
  screenChoice()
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
  el.className=minor?'btn':'btn primary'
  el.onclick=()=>run(action)
  parent.append(el)
}
const requestLog=workspaceHistory({host:$('jobs'),state:()=>latest,send:(op,data,id)=>task(op,data,id),run,say:status})
const alerts=agentAlerts({card:$('run-alert-settings'),toggle:$('run-alert-toggle'),info:$('run-alert-state'),
  open:id=>{$('workspace-preferences').close();showChat(id)}})
// The saved destinations of this link, and the dialog of the app that changes them.
const destinationCommand=destinations({state:()=>latest,api:(op,data)=>task(op,data),refresh:async()=>{},
  button:screenButton,esc,icon:()=>'',modal,$:selector=>document.querySelector(selector),toast:status,close:closeDialog})
function renderDestinations(state){
  const name=id=>state.devices.find(d=>d.id===id)?.name||'Unavailable'
  const rows=(state.destinations||[]).map(r=>node('p',(actionNames[r.action]||r.action)+' · '+name(r.target)))
  const edit=node('button','Saved destinations')
  edit.type='button'
  edit.className='btn'
  edit.onclick=()=>run(()=>destinationCommand('dest-edit',''),false)
  $('destinations').replaceChildren(...rows,edit)
}
$('screen-dialog').addEventListener('click',event=>{
  const el=event.target.closest('button[data-do^="dest-"]')
  if(el) void run(()=>destinationCommand(el.dataset.do,el.dataset.id))
})
// Once granted, the viewer stays bound to its original machine. A new request names its own.
function screenDestination(){
  if(initiatedScreen && (assistance?.session?.id===initiatedScreen || latest?.assistance?.session?.id===initiatedScreen))
    return initiatedTarget
  return wantedTarget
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
      !live && !!(assistance?.session || latest?.assistance?.session)
  }
  syncRemotes()
}
function addScreenControl(card,id,access){
  const target=screenTarget(access,id)
  if(!target) return
  const control=node('button')
  control.className='btn'
  control.dataset.screenTarget=id
  control.disabled=true
  labelScreenControl(control,target)
  control.onclick=()=>{if(control.isConnected && !control.disabled) void requestControl(id,'pool',screenTarget(assistance,id)?.trusted===true)}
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
  assistance=next
  // The shared toolbar also serves native viewers. Only advertise its
  // controls here once this tab has independently verified the grant.
  if(live?.terminalV1 && !terminalScreen(live.target))
    assistance={...assistance,session:{...assistance.session,terminalV1:false,terminalRef:undefined,terminalRefs:undefined}}
  clearTimeout(expiry)
  if(live){
    expiry=setTimeout(()=>{clearScreen();void refreshState()},Math.max(0,live.until-Date.now()))
  }
  screen.status()
  screenChoice()
}
const taskControls=['goal','takeover','resumeGoal','stopGoal']
const unlockOps=['unlockStart','unlock']
const operations=new Set([...unlockOps,'request','frame','heartbeat','input','plan','run','discard','stop',...terminalOps,...taskControls])
async function screenAPI(path,data,guard,signal){
  const current=peer, identity=binding, email=account?.email, live=assistance?.session
  const id=live?.id, op=data.op
  if(!current || !identity || path!=='assist' || !operations.has(op)) throw new Error(screenError)
  function valid(){
    if(document.hidden || !available || !screenTarget()?.canRequest || current!==peer ||
        identity!==binding || email!==account?.email) return false
    if(!screenSelected() || data.target!==screenDestination()) return false
    if(taskControls.includes(op) && (!assistance.session?.automation || !guard?.(data.chatId))) return false
    if(op==='request' || unlockOps.includes(op)) return !assistance.session
    if(op!=='stop' && (id!==initiatedScreen || initiatedTarget!==screenDestination())) return false
    const s=assistance.session
    return s && !s.hosting && (s.target||'mac')===initiatedTarget && id===initiatedScreen && s.id===id && id===data.id && s.sender===current.id && s.until>Date.now() &&
      (op==='stop' || (s.active && (!['run','plan'].includes(op) || s.agent)))
  }
  try{
    // Frame polling, direct input and agent steps each require a current website session.
    await session(false,signal)
    if((guard || terminalOps.includes(op)) && !guard?.()) throw Object.assign(new Error(screenError),{status:409})
    if(!valid()) throw new Error(screenError)
    if(op==='stop'){
      dismissed=id
      clearScreen()
    }
    const result=await task('assist',data,undefined,signal)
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
      renderScreen(result)
    }
    return result
  }catch(error){
    // A failed unlock leaves the form and its words.
    if(!signal?.aborted && current===peer && !unlockOps.includes(op) && id===assistance?.session?.id &&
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
function modal(title,content,size='small'){
  const sheet=window.LumaModal.open({title,size,host:dialog})
  sheet.heading.id='screen-title'
  const body=document.createElement('div')
  body.id='screen-dialog-content'
  body.innerHTML=content
  sheet.body.append(body)
  sheet.actions()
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
// Screen assistance is optional. A missing panel must not disable the rest of the page.
let latestAccess
import('/assist.js').then(({assistancePanel,desktopGuide:guide,desktopBlocked:block,sharedChip})=>{
  chipFor=sharedChip
  desktopGuide=guide
  desktopBlocked=block
  screen=assistancePanel({
    relay:true,explicitButton,
    canReconnect:ended=>ended.id===initiatedScreen && ended.target===initiatedTarget && screenReady(),
    canSaveScreenChat:()=>false,
    taskChat:()=>null,
    screenChat:async()=>false,
    openScreenChat:()=>{},
    state:()=>({assistance,self:peer?.id}),destination:screenDestination,selected:screenSelected,machineName:screenName,api:screenAPI,refresh:refreshState,button:screenButton,esc,modal,
    before:$('screen-notice'),$:selector=>document.querySelector(selector),
    toast:notice,close:closeDialog,chatId:()=>newChats?.open()?.chat??null,
    terminal:{
      open(live){openInventory(live)},
      async detach(live){
        const active=()=>viewingDesktop() && !dialogs()
        await terminalCommand('terminalDetach',live,live.terminalRef,active)
        if(active()) notice('Terminal detached from this screen.',true)
      }
    },
    icon:()=>'<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="3"/><path d="M8 21h8m-4-4v4"/></svg>'
  })
  if(peer && latestAccess) renderScreen(latestAccess)
  renderAdvanced()
  latestAccess=null
}).catch(()=>{clearScreen()})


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
// Full control that was given to another of the owner's pairings in the last day.
function renderControlNotice(){
  const granted=latest?.assistance?.granted||[]
  identifyWarning($('control-notice'),granted.map(n=>n.at))
  $('control-notice').hidden=!granted.length
  $('control-notice-text').textContent=granted.map(n=>n.name+' · '+
    new Date(n.at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})).join('; ')
}
// The Mac's password gives this pairing full control, and unlocks a locked Mac. It is sealed here for the helper.
function getFullControl(locked){
  const current=peer
  if(!current) return
  const sheet=window.LumaModal.open({title:'Give full control',size:'small'})
  const words=(locked?'This Mac is locked. ':'')+'Type its password to give this browser full control'+
    (locked?' and unlock it.':'. It can then see and use the screen without asking on the Mac.')
  async function submit(password){
    const send=data=>task('assist',{target:'mac',...data})
    try{
      await session()
      if(current!==peer) return ''
      const started=await send({op:'grantStart'})
      const sealed=await sealPassword(password,{id:started.id,device:current.id,key:started.key})
      const reply=await send({op:'grant',id:started.id,...sealed})
      if(!reply.granted) return reply.wait?'Try again in '+reply.wait+(reply.wait===1?' minute.':' minutes.'):
        'That password did not work.'
      sheet.close()
      notice(!locked || reply.unlocked?'This browser has full control.':'This browser has full control. '+
        (reply.layout?"This Mac's keyboard layout cannot type that password, so it is still locked.":
          'The Mac is still locked.'))
      void refreshState()
      return ''
    }catch(error){return error.message}
  }
  sheet.body.append(unlockForm(document,{submit,cancel:()=>sheet.close(),words,action:'Give full control'}))
}
async function changeFullControl(deviceId){
  const current=peer
  try{
    await session()
    if(current===peer) await task('assist',{op:'untrust',target:'mac',deviceId})
  }catch{notice('Full control did not stop. Try again.')}
  finally{void refreshState()}
}
let homeNotice
const computerState=$('computer-state')
// Contract 6.9: a computer without v1 gets one sentence and no product page, and the page sends no write.
function showComputerState(said){
  computerState.hidden=!said
  computerState.querySelector('p').textContent=said?.text||''
  const link=computerState.querySelector('a')
  link.hidden=!said?.download
  if(said?.download) link.href=releasePage
}
// A member's menu has no entry of the owner.
function syncMember(member){
  for(const page of MEMBER_HIDDEN) for(const item of document.querySelectorAll('.workspace [data-nav="'+page+'"]')) item.hidden=member
  $('agent-setup').hidden=member
}
function showNotice(said){
  dropEngine()
  clearScreen()
  closeDesktops()
  syncLuma()
  $('desk').hidden=true
  $('connect').hidden=true
  showComputerState(said)
  void revealWorkspace()
}
function render(state){
  if(state.self!==peer.id){
    invalidate('The Constellation identity changed. Check your account.')
    throw new Error('The Constellation identity changed. Check your account.')
  }
  const focused=document.activeElement
  const section=focused?.closest('#machines')
  const focusLabel=section && (focused.getAttribute('aria-label')||focused.textContent)
  const focusKey=el=>el?.closest('article')?.dataset.machine
  const row=focusKey(focused)
  $('headline').textContent=state.account.role==='owner'?state.account.name+'’s Constellation':'Shared Constellation'
  const duration=$('pool-duration'),linkLabel=poolDuration(peer)
  if(duration.textContent!==linkLabel) duration.textContent=linkLabel
  duration.hidden=!linkLabel
  latest=state
  lastSync=Date.now()
  failures=0
  recheck=false
  const said=computerNotice({state,release:releaseTag,kept:!!poolAPI.privateChatKey?.(peer)})
  if(said){
    showNotice(said)
    status('')
    health()
    return
  }
  showComputerState(null)
  $('desk').hidden=false
  syncMember(state.engine.role==='member')
  const agent=state.account.id==='owner' && state.account.role==='owner' && state.agent?.canConfigure===true?state.agent:null
  $('agent-management').hidden=!agent
  const summary=!agent?'':(agent.enabled && [agent.name,agent.external?'External':''].filter(Boolean).join(' · ')) ||
    'Choose an AI account, API connection or local model on your coordinator.'
  if($('agent-summary').textContent!==summary) $('agent-summary').textContent=summary
  accountView.render(state,account.email,generation,online && peer.expires>Date.now())
  syncMove()
  const devices=state.devices.filter(d=>d.platform!=='web')
  const name=id=>{
    const d=devices.find(d=>d.id===id)
    return d?(d.shared?d.accountName+' · ':'')+d.name:'Unavailable'
  }
  if(state.engine) engineLoading??=loadEngine()
  engineShell?.update(state)
  syncProduct()
  syncPeople()
  const machineNodes=[]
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
    if(d.online && d.capabilities.length){
      const chat=node('button','Chat on '+d.name)
      chat.className='btn'
      // The computer that answers has another ID in the list of the chat.
      chat.onclick=async()=>{
        const listed=d.id==='mac' && await engineShell?.shell.engine?.call('providers.list',{}).catch(()=>null)
        showChat(undefined,'chat',undefined,d.id==='mac'?listed?.own:d.id)
      }
      card.append(chat)
    }
    if(d.online) addScreenControl(card,d.id,state.assistance)
    machineNodes.push(card)
  }
  for(const d of screenOptions(state.assistance)){
    if(d.canRequest && !devices.some(device=>device.id===d.id)){
      const card=node('article')
      card.dataset.machine=d.id
      card.append(node('strong',d.name||'Coordinator'),node('small','Screen only'))
      addScreenControl(card,d.id,state.assistance)
      machineNodes.push(card)
    }
  }
  const grants=[]
  const own=(state.shares||[]).filter(s=>devices.some(d=>d.id===s.deviceId && !d.shared))
  for(const s of own){
    const recipient=state.accounts?.find(a=>a.id===s.accountId)?.name||'Another member'
    grants.push(node('p',recipient+' can request '+s.capabilities.map(c=>c.replaceAll('_',' ')).join(', ')+' on '+name(s.deviceId)+'.'))
  }
  if(!own.length) grants.push(node('p','You haven’t shared any device actions with other members.'))
  $('grants').replaceChildren(...grants)
  requestLog.render(state)
  renderDestinations(state)
  alerts.sync(!!newChats?.on() && state.account.role==='owner')
  $('machines').replaceChildren(...(machineNodes.length?machineNodes:[node('p','Ask the Constellation owner to share a computer with you.')]))
  renderMacWarnings()
  renderControlNotice()
  banners.sync(workspaceScope())
  if(screen) renderScreen(state.assistance)
  else latestAccess=state.assistance
  renderAdvanced()
  view.render(state,{name:account.name||state.account.name})
  if(engineShell && !homeNotice) homeNotice=cameOverNotice(engineShell.shell)
  if(homeNotice && $('overview').firstElementChild!==homeNotice.element) $('overview').prepend(homeNotice.element)
  if(section && focusLabel && !focused.isConnected){
    const same=[...section.querySelectorAll('button')].find(el=>
      focusKey(el)===row && (el.getAttribute('aria-label')||el.textContent)===focusLabel)
    same?.focus({preventScroll:true})
  }
  status('')
  health()
  void revealWorkspace()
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
    choose.className='btn primary'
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
  const leave='Remove this Constellation link'
  button(detail,leave,async()=>{
    if(!await window.LumaModal.confirm({title:leave,intro:label+'. Remove this link for all your browsers? Work on the offline computer may continue.',action:'Remove',danger:true})) return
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
async function selectPool(selected,snapshot){
  reset()
  $('connect-title').textContent='Connect your computer'
  if(!selected) return
  if(selected.offline || selected.locked) return waitForPool(selected)
  peer=selected
  const version=generation
  selector()
  health()
  expireGrant()
  current(version)
  $('save-pool-key').hidden=!poolAPI.privateChatKey?.(peer)
  $('connect').hidden=true
  $('desk').hidden=false
  view.link(false)
  // A new Constellation opens on its overview. Reloads retain named pages.
  if(snapshot) history.replaceState(null,'','/workspace')
  view.go(view.route(),false)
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
  await selectPool(pool,state)
  changes?.postMessage({linked:pool.pool})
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
    await selectPool(active)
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
    }else if(!selected.offline) await selectPool(selected)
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
  const delay=stateAfter?Math.max(0,stateAfter-Date.now()):
    failures?Math.min(30000,2000*2**Math.min(failures-1,4)):assistance?.session && !assistance.session.active?2000:8500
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
      render(snapshot)
    }
  }catch(e){
    if(id!==refreshID) return
    failures++
    // One failed read leaves the viewer to its own stale timers. A refusal or a second failure removes it.
    if(failures>1 || [401,403].includes(e.status)) clearScreen()
    stateAfter=Math.max(stateAfter>Date.now()?stateAfter:0,retryAt(e,failures))
    const said=computerNotice({state:latest,error:e,release:releaseTag,kept:!!poolAPI.privateChatKey?.(peer)})
    if(e.code==='preparing' && said) showNotice(said)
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
    if(accountCheckQueued) checkAccount()
    controls.forEach(el=>el.disabled=false)
    health()
    if(wakeQueued){wakeQueued=false;wake()}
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
    const version=generation
    const target=await pairingCode($('link').value.trim())
    await poolAPI.joinComputer(target,{
      claim:challenge=>sender()({op:'claimDevice',challenge}),
      link:invited=>connect(invited,null,$('link-private').checked),
      alive:()=>current(version)
    })
    // A code that failed stays in the field, to be checked against the computer.
    $('link').value=''
  },false)
}
$('disconnect').onclick=async()=>{
  if(working || !peer) return
  const asked=peer.pool,stops=latest?.unpairStops
  const yes=await window.LumaModal.confirm({title:'Disconnect?',intro:'Remove this Constellation from every browser signed in to this account? The coordinator will be asked to remove the link, synced chats and pending work. If it is offline, check that computer separately.'+
    (stops?' Full control also stops for '+stops.join(', ')+', which this browser paired. They stay paired.':''),action:'Disconnect',danger:true})
  // What was asked about may be gone by now, or another one may be open.
  if(!yes || working || peer?.pool!==asked) return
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
  }
  cancelRead()
  clearTimeout(healthTimer)
  clearScreen()
}
function wake(){
  if(peer && peer.expires<=Date.now()) return invalidate(revoked)
  if(document.hidden || !online) return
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
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) pause()
  else wake()
  paintChip()
})
window.addEventListener('offline',()=>{
  online=false
  cancelRead()
  clearScreen()
  if(latest) engineShell?.update(latest)
  if(peer){
    recheck=true
    status('')
    if(!latest) revealWorkspace({immediate:true})
    health()
  }else status('Offline. Waiting for a connection.',true)
})
window.addEventListener('online',()=>{online=true;if(!document.hidden) wake()})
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
