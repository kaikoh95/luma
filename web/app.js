import {modelPicker,providerBadge} from './model-settings.js'
import {agentPanel} from './agent.js'
import {liveSessions,resumableSession,ownerRow as belongsToOwner,waitingChats,requestAttributes,manualDevice} from './live-sessions.js'
import {renderRich,renderOutputs} from './chat-rich.js'
import {readChats,mergeChats} from './chat-history.js'
import {localReader} from './local-snapshot.js'
import {poolPanel} from './pool.js'
import {tmuxReceipt,tmuxCard,chatReply} from './tmux-card.js'
import {ownerScreens,overlays,screenPath,parsePage,writeRoute} from './routes.js'
import {destinations,machines} from './destinations.js'
import {assistancePanel,screenFor} from './assist.js'
import {chatMeter,usageTotals,usageInfo,sessionPanel} from './metrics.js'
import {usageChart} from './usage-chart.js'
import {sessionSearch} from './usage-search.js'
import icons from './icons.js'
import { accountsPanel } from './accounts.js'
import { schedulesPanel,localRunMode } from './schedules.js'
import { connectionControls } from './links.js'
import { mediaPanel } from './media.js'

const $ = selector=>document.querySelector(selector)
const $$ = selector=>Array.from(document.querySelectorAll(selector))
const esc = value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const icon = (key,cls='')=>`<svg aria-hidden="true" class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${icons[key]||icons.Sparkles}</svg>`
for(const node of $$('[data-icon]')) node.innerHTML=icon(node.dataset.icon)
const input=$('#input'), dialog=$('#dialog'), content=$('#content'), main=$('main')
const handlers=window.webkit?.messageHandlers
const token = new URLSearchParams(location.hash.slice(1)).get('token') || sessionStorage.getItem('luma')
if(token) sessionStorage.setItem('luma',token)
if(location.hash && !(location.pathname==='/notes' && /^#note\/(new|[a-f0-9-]{36})$/i.test(location.hash))) history.replaceState(null,'',location.pathname)
let state={profile:{},devices:[],jobs:[],timers:[],notes:[],goals:[],clips:[],addresses:[]}
let view='home',target='mac',current=null,toastTimer,online=false,invite=null
const submitting=new Set(),statusRequests=new WeakMap(),drafts=new Map()
const homeDraft=Symbol('unsent first message')
const scopeOf=s=>JSON.stringify([s.self,s.account?.id,s.pool?.coordinatorId,s.pool?.id])
const turnStates={sending:'Sending',checking:'Checking status',running:'Running',queued:'Queued',waiting:'Waiting',review:'Review',complete:'Complete',stopped:'Stopped',failed:'Failed'}
// A large transcript is immutable between turns. Track only messages still
// requiring recovery, and refresh the index when a turn changes.
const watches=new WeakMap(),versions=new WeakMap()
const activePhase=phase=>['sending','checking','queued','running','waiting'].includes(phase)
function watch(chat){
  if(!watches.has(chat)){
    const pending=chat.items.filter(m=>m.turnId && (activePhase(m.phase)||!m.received))
    watches.set(chat,{pending,active:pending.findLast(m=>activePhase(m.phase))})
  }
  return watches.get(chat)
}
function changedTurn(chat,item){
  watches.delete(chat)
  versions.set(item,(versions.get(item)||0)+1)
}
const activeTurn=chat=>chat && watch(chat).active
const visibleTurn=()=>view==='chat'?activeTurn(current):null
let progress,loadingProgress
function followRun(){
  const turn=visibleTurn()
  const session=turn && state.chatSessions?.find(s=>s.chatId===current.id && s.turnId===turn.turnId)
  if(!online || session?.agent?.live!==true || !['running','queued'].includes(session.state) ||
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
  const anchor=rows.get(turn)?.node.querySelector('.answer>div>:is(.bubble,.job)')
  progress.follow(session,scopeOf(state),anchor,state.devices)
}
async function readProgress(body,signal){
  const scope=scopeOf(state)
  const packet=await api('sessions',body,signal)
  const row=packet?.session
  if(!signal.aborted && scope===scopeOf(state) && row?.chatId===body.chatId && row.turnId===body.turnId &&
     row.agent?.live && Number.isSafeInteger(packet.cursor) && row.agent.serial===packet.cursor &&
     (row.agent.handoff || row.agent.browserControl || handoff || handoffPulse || !$('#session-takeover').hidden)) syncHandoff(row)
  return packet
}
let agentDraft=false,agentSetupQueued=false
// Sample the owner's preference only when creating a fresh composer. Polling
// settings must never change the mode of an existing chat or draft.
const newChatMode=()=>state.agent?.enabled===true && state.agent.startInAgent!==false
const agentMode=()=>!!state.agent?.enabled && (view==='chat'?!!current?.agentMode:view==='home' && agentDraft)
const locked=()=>view==='chat' && (submitting.has(current) || ['sending','checking'].includes(visibleTurn()?.phase))
let routed=false
let historyList=[],historyBase=''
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
  const retained=new Set(historyList)
  if(!retained.size) drafts.delete(homeDraft)
  for(const c of previous.values()) if(!retained.has(c)) drafts.delete(c.id)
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
    historyList=historyList.filter((c,i)=>i<35 || activeTurn(c) || c===current)
    const raw=JSON.stringify(historyList)
    if(replace || raw!==historyBase) localStorage.setItem('chats',raw)
    historyBase=raw
  }catch { toast('Chat storage is full. Clear old history in Settings.') }
}
const actions={
  timer:['Timer','violet','Set a timer','Set a 25 minute timer','Start a countdown'],
  note:['StickyNote','amber','Save a note','Note ','Keep a thought on this device'],
  launch:['AppWindow','teal','Open an app','Open ','Launch a supported app'],
  clipboard:['Clipboard','blue','Copy text','Copy ','Write text to the clipboard'],
  window:['PanelsTopLeft','blue','Tile a window','Tile window left','Left, right, center or maximize'],
  volume:['Volume2','violet','Set volume','Set volume to 35%','Change the system output level'],
  browse:['Globe','teal','Open in a browser','Open ','Choose an installed browser and a website'],
  open_url:['Globe','teal','Open a link','Open https://','Send an HTTPS link to the browser'],
  maps:['MapPin','amber','Search Maps','Map ','Find a place or address'],
  shortcut:['Layers3','blue','Run a Shortcut','Run shortcut ','Use a named Apple Shortcut'],
  reminder:['ListChecks','violet','Add reminder','Remind me to ','Create an undated reminder'],
  goal:['Sparkles','teal','Start a goal','','Turn a writing brief or routine into steps']
}
const badges={pending:['Clock3','Pending'],running:['RefreshCw','Running'],done:['CircleCheck','Done'],failed:['CircleAlert','Failed'],cancelled:['CircleX','Cancelled'],declined:['CircleX','Declined'],expired:['Clock3','Expired']}
const targetDevice = id=>state.devices.find(d=>d.id===id)
const deviceName = id=>{
  const d=targetDevice(id)
  return esc(d?.shared?d.accountName+' · '+d.name:d?.name||'Unpaired device')
}
const catalogFor=d=>d.id==='mac'?state.appCatalog:state.macCatalogs?.[d.id]
const installed=d=>d.platform==='windows'?state.windowsApps||[]:catalogFor(d)?.apps||[]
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
const pending=()=>state.jobs.filter(j=>j.status==='pending' && j.target==='mac')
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
async function api(path,data,signal,headers) {
  const res=await fetch('/v1/'+path,{
    signal,method:data?'POST':'GET',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...headers},
    body:data?JSON.stringify(data):undefined
  })
  const result=await res.json()
  if(!res.ok) throw Object.assign(new Error(result.error||'Unable to reach Luma.'),{status:res.status})
  return result
}
// One state read per window. If a mutation finishes mid-read, wait for a
// fresh snapshot before acknowledging it. Ordinary focus events share the read.
let polling,pollTimer,reread=false,lastAuto
function schedulePoll(elapsed=0){
  clearTimeout(pollTimer)
  if(polling) return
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
    syncTurns(updated.chatSessions||[])
    online=true
    const activeGoals=new Set(state.goals.filter(g=>g.state==='active').map(g=>g.id))
    const finished=updated.goals.some(g=>g.state==='review' && activeGoals.has(g.id))
    if(scopeOf(updated)!==scopeOf(state)){
      tmuxReceipts=new WeakMap()
      leaveNote()
      progress?.stop()
      drafts.delete(homeDraft)
    }
    state=updated
    if(!state.agent?.enabled){
      agentDraft=false
      if(drafts.has(homeDraft)) drafts.get(homeDraft).agent=false
    }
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
      if(!current && !input.value && !history.state?.chat) agentDraft=newChatMode()
      routed=true
      await restoreRoute()
    } else render()
    if(agentSetupQueued) requestAgentSetup()
  } catch(e) {
    if(reread) return
    if(online || !routed) toast(e.message)
    online=false
    previews?.close()
    assist.status()
    $('#request-peer-screen').hidden=true
    progress?.stop()
    syncTakeover()
    if([401,403].includes(e.status)) clearHandoff()
    else handoff?.sync()
    agent.syncFiles()
    sections.delete('privacy')
    $('#privacy').innerHTML=icon('WifiOff')+'Disconnected'
    $('#privacy').classList.add('offline')
    if(outboundReview || $('#agent-decision') || view==='pool' || view==='advanced' || view==='schedules' || view==='notes' || $('#content [data-do=review-outbound], [data-handoff], .chat-state.input') ||
      (view==='chat' && $('#content .agent-continue, #content .chat-outputs, #session-bar [data-do=pause-turn], #content [data-do=review-schedule], #schedule-agent[data-chat]')) ||
      (view==='activity' && $('#ready-heading'))) render()
    else validateResume?.()
    if(!routed){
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
    if(el.textContent!==label) el.textContent=label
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
function renderRail(waiting,attention){
  if(changed('workspace-link',[!!state.cloud,state.cloud?.signedIn,state.cloud?.paired])){
    const entry=$('#workspace-link')
    const signedIn=state.cloud?.signedIn===true
    entry.hidden=!state.cloud
    entry.textContent=signedIn?(state.cloud.paired?'Linked':'Signed in'):'Sign in'
    entry.title=signedIn?'Manage Luma sync':'Sign in to link this machine'
    entry.dataset.do=signedIn?'cloud-info':'cloud-sign-in'
  }
  const rows=historyList.map(c=>{
    const item=activeTurn(c)||c.items.at(-1)
    const phase=attention.some(h=>h.chatId===c.id)?'input':
      item?.phase==='stopped' && item.agent?.paused===true?'paused':
      item && ['sending','checking','queued','running','waiting','review','failed'].includes(item.phase)?item.phase:''
    return [c.id,c.title,phase]
  })
  if(changed('recent',[view==='chat'?current?.id:null,rows])){
    const list=$('#recents')
    const existing=new Map(Array.from(list.querySelectorAll('button'),n=>[n.dataset.id,n]))
    if(!rows.length) list.replaceChildren()
    else if(!list.firstElementChild) list.innerHTML='<div class="side-heading">Recent</div>'
    rows.forEach(([id,title,phase],index)=>{
      let entry=existing.get(id)
      if(!entry){
        entry=document.createElement('button')
        entry.dataset.do='chat'
        entry.dataset.id=id
      }
      existing.delete(id)
      if(entry.querySelector('.cut')?.textContent!==title || entry.dataset.phase!==phase){
        entry.dataset.phase=phase
        entry.innerHTML=`<span class="cut">${esc(title)}</span>${phase?`<span class="chat-state ${phase}">${phase==='input'?'Needs you':phase==='paused'?'Paused':turnStates[phase]}</span>`:''}`
      }
      entry.classList.toggle('selected',current?.id===id && view==='chat')
      const before=list.children[index+1]||null
      if(entry!==before) list.insertBefore(entry,before)
    })
    for(const entry of existing.values()) entry.remove()
  }
  if(changed('devices',[state.devices,state.linkedMac?.accountName,state.linkedMac?.online])){
    $('#devices').innerHTML=machines(state).map(d=>`<button data-do="device" data-id="${esc(d.id)}">${deviceIcon(d)}<span class="cut">${deviceName(d.id)}</span>${presence(d)}</button>`).join('')+
      (state.linkedMac?`<button data-do="link-open">${icon('Link2')}<span class="cut">${esc(state.linkedMac.accountName)} · Linked</span>${presence(state.linkedMac)}</button>`:'')
  }
  const count=String(waiting+attention.length+(state.linkedMac?.pending||0)||'')
  if($('#count').textContent!==count) $('#count').textContent=count
  if(changed('nav',view)) for(const item of $$('nav [data-do],aside button[data-do=usage]')) item.classList.toggle('selected',item.dataset.do===view)
}
// Only the coordinator knows when the task is between tools. Stored progress
// may predate a restart, an approval or another window's Stop.
function canPause(task){
  if(!online || !task?.text?.trim() || !['queued','running'].includes(task.phase) || current?.items.at(-1)!==task) return false
  const session=state.chatSessions?.find(s=>s.chatId===current.id)
  return session?.turnId===task.turnId && session.state===task.phase && !session.agent?.pending && session.agent?.canPause===true
}
function renderControls(){
  const d=targetDevice(target)
  const request=$('#request-peer-screen')
  request.hidden=!!(handoffRequest()?.device || state.assistance?.session || !online || !d?.online || input.dataset.reviewTarget ||
    target===state.self || target==='mac' || !screenFor(state.assistance,target)?.canRequest)
  if(!request.hidden){
    const label='Request screen control on '+d.name
    if(request.title!==label){request.title=label;request.setAttribute('aria-label',label)}
  }
  if(!d) return
  syncTakeover()
  const task=visibleTurn(),steer=task && !locked()
  const pausable=canPause(task)
  const proposal=task?.agent?.pending && state.jobs.find(j=>j.id===task.agent.pending)
  const reviewing=proposal?.status==='pending' && !proposal.approvedUntil
  if(!changed('controls',[view,state.devices,target,input.dataset.reviewTarget,task?.turnId,task?.phase,reviewing,task?.assigned,task?.target,pausable,locked(),agentMode(),state.agent,withAI(),state.profile.name,new Date().getHours()])) return
  const bar=$('#session-bar')
  const stop=bar.querySelector('[data-do=stop-turn]'),focus=document.activeElement
  let pause=bar.querySelector('[data-do=pause-turn]')
  const focused=focus===pause || focus===stop
  if(pause && (!pausable || pause.dataset.id!==task.turnId)){
    pause.remove()
    pause=null
  }
  if(pausable){
    if(!pause){
      pause=$('#pause-control').content.firstElementChild.cloneNode(true)
      pause.dataset.id=task.turnId
      stop.before(pause)
    }
    pause.disabled=locked()
  }
  bar.hidden=!task || ['sending','checking'].includes(task.phase)
  if(!bar.hidden){
    const name=targetDevice(task.assigned||task.target)?.name||'Unavailable machine'
    const title=(reviewing?'Needs approval':turnStates[task.phase])+' · '+name
    if($('#session-state').textContent!==title) $('#session-state').textContent=title
    stop.dataset.id=task.turnId
    stop.disabled=locked()
  }
  if(focused && (bar.hidden || !focus.isConnected || focus.disabled)) focusComposer()
  agent.controls(agentMode(),view==='home')
  const hint=steer?'What should I change?':agentMode()?'Give Agent a task…':withAI()?'Ask Luma anything…':'What should I do on this device?'
  if(input.placeholder!==hint) input.placeholder=hint
  $('#send').title=steer?'Steer this chat':'Send message'
  $('#send').setAttribute('aria-label',$('#send').title)
  if(steer) input.setAttribute('aria-describedby','session-hint')
  else input.removeAttribute('aria-describedby')
  $('#target').innerHTML=input.dataset.reviewTarget?icon('CircleAlert')+'<span class="cut">Choose device</span>'+icon('ChevronDown'):
    deviceIcon(d)+`<span class="cut">${deviceName(d.id)}</span>`+(!d.online?presence(d):'')+icon('ChevronDown')
  const menu=$('#target-menu')
  const menuFocus=menu.contains(document.activeElement)?document.activeElement.dataset:null
  menu.innerHTML='<div class="side-heading">Send to</div>'+machines(state).map(dst=>
    `<button role="menuitem" data-do="select" data-id="${esc(dst.id)}">${deviceIcon(dst)}<span class="cut">${deviceName(dst.id)}</span>${presence(dst)}${dst.id===target?icon('Check','icon-check'):''}</button>`).join('')+
    '<button data-do="dest-edit">'+icon('Settings')+'Saved destinations</button><button data-do="pair">'+icon('Plus')+'Pair device</button>'
  if(menuFocus){
    const same=$$('#target-menu button').find(b=>b.dataset.do===menuFocus.do && b.dataset.id===menuFocus.id)
    ;(same||menu.querySelector('button'))?.focus({preventScroll:true})
  }
  const quick=['timer','note','launch','maps','clipboard'].filter(k=>d.capabilities.includes(k)).slice(0,3)
  $('#quick').innerHTML=[...quick,'goal'].map(key=>{
    const [ico,color,title]=actions[key]
    return `<button data-do="quick" data-id="${key}" title="${title}">${icon(ico,color)}<span>${title}</span></button>`
  }).join('')
  $('#tip').innerHTML=handlers?.lumaTimer?'Press <kbd>⌥</kbd><kbd>Space</kbd> to bring Luma forward':'Press <kbd>⌘</kbd><kbd>K</kbd> to start a new chat'
  const hour=new Date().getHours()
  const first=state.profile.name?.split(' ')[0]?.slice(0,25)
  $('#greeting').textContent='Good '+(hour<12?'morning':hour<18?'afternoon':'evening')+(first?', '+first:'')
  $('#send').disabled=locked() || !input.value.trim()
  $('#send').innerHTML=locked()?icon('RefreshCw','spin'):icon('ArrowUp')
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
function decisionFor(item,job){
  const settings=state.agent
  if(!job?.id || !online || locked() || !settings?.enabled || settings.canConfigure===false ||
    item!==visibleTurn() || item!==current?.items.at(-1) || !historyList.includes(current) ||
    !ownerRow(current) || !ownerRow(item) || !item.turnId || item.received || item.phase!=='running' ||
    item.jobId || item.agent?.pending!==job.id || job.status!=='pending' || job.from!==state.self ||
    job.approvedUntil || job.canApprove===false || job.canReview===false || approving.has(job.id) ||
    !Object.hasOwn(actions,job.action) || ['shortcut','goal'].includes(job.action) ||
    typeof job.value!=='string' || !job.value || (job.fromAccountId && job.fromAccountId!==state.account.id)) return
  const row=state.chatSessions?.find(s=>s.chatId===current.id)
  if(!ownerRow(row) || row.turnId!==item.turnId || row.state!=='running' || row.jobId || row.goalId ||
    row.agent?.pending!==job.id || row.agent.handoff || row.target!==job.target ||
    item.target!==(row.requestedTarget||row.target) || !settings.name || row.agent.provider!==settings.name ||
    item.agent.provider!==settings.name) return
  const local=job.target===state.self,device=targetDevice(job.target)
  if(!device?.online || device.shared || device.accountId!==state.account.id ||
    !device.capabilities.includes(job.action) || (!local && !canReview(job))) return
  const takeover=row.agent.takeoverJob===job.id
  const key=JSON.stringify([scopeOf(state),current.id,item.turnId,row.requestedTarget,job.id,job.createdAt,
    job.target,device.name,device.platform,job.action,job.value,job.summary,settings.provider,settings.name,
    settings.runRevision,settings.revision,settings.external,takeover])
  return {key,takeover,local,item,job,chat:current}
}
function sameDecision(proposal){
  const job=state.jobs.find(j=>j.id===proposal.job.id)
  return proposal.chat===current && decisionFor(proposal.item,job)?.key===proposal.key
}
const valueTitle=action=>'Exact value'+(action==='timer'?' in seconds':action==='volume'?' in percent':'')
const releaseJob=job=>job.target===state.self
  ?api('jobs/'+encodeURIComponent(job.id)+'/resolve',{status:'running'})
  :api('jobs/'+encodeURIComponent(job.id)+'/approve',{},AbortSignal.timeout(15000))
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
  modal('Review request',`<section id="outbound-review">
    <div class="outbound-target">${deviceIcon(device)}<div>Destination<bdi>${esc(device.name)}</bdi></div></div>
    <div class="outbound-label">Action</div>
    <div class="outbound-action">${tile(job.action)}<div><b>${actions[job.action][2]}</b><div dir="auto">${esc(job.summary)}</div></div></div>
    <div class="outbound-label" id="outbound-label">${valueTitle(job.action)}</div>
    <pre id="outbound-value" dir="auto" tabindex="0" aria-labelledby="outbound-label"></pre>
    <p id="outbound-hint" role="status">The destination can run this once without another prompt. Wait for its receipt to confirm it ran.</p>
    <div class="row"><button type="button" class="btn primary" id="outbound-confirm" aria-describedby="outbound-hint">
      <span>Approve &amp; run on <bdi>${esc(device.name)}</bdi></span></button>${button('close','Back')}</div>
  </section>`)
  // Setting the text node directly preserves CRLF and leading newlines too.
  $('#outbound-value').textContent=job.value
  const confirm=$('#outbound-confirm'),hint=$('#outbound-hint'),back=$('#outbound-review [data-do=close]')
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
  confirm.onclick=async()=>{
    if(confirm.disabled || !validate()) return
    if(document.activeElement===confirm) back.focus({preventScroll:true})
    confirm.disabled=true
    confirm.textContent='Checking request…'
    hint.textContent='Checking the latest request and device access…'
    // A dismissal, failed read, or change in either party cancels this check.
    await refresh(true)
    if(!validate()) return
    if(proposal && document.hidden) return invalidate('Reopen this review when you’re ready.')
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
}
function decisionCard(card,proposal){
  const {job,item,chat,takeover,local}=proposal
  const {id}=job,previous=decidedJobs.has(id)
  card.classList.add('agent-decision')
  card.id='agent-decision'
  card.setAttribute('aria-labelledby','decision-title')
  card.innerHTML=`<div class="decision-head">${tile(job.action)}
    <div><div class="decision-by"><bdi>${esc(item.agent.provider)}</bdi> · Needs approval</div>
      <h3 id="decision-title">${actions[job.action][2]} on <bdi>${deviceName(job.target)}</bdi></h3></div></div>
    ${job.summary && job.summary!==job.value?`<p class="decision-summary" dir="auto">${esc(job.summary)}</p>`:''}
    <div id="decision-label">${valueTitle(job.action)}</div>
    <pre id="decision-value" tabindex="0" dir="auto" aria-labelledby="decision-label"></pre>
    <p id="decision-status" tabindex="-1" role="status">${previous?'Check the device before trying again. Choose Review to check this request.':
      takeover?'Choose Take over to cancel this step and do it yourself.':'Agent waits for a receipt before continuing.'}</p>
    <div class="decision-buttons">
      ${previous?'':'<button type="button" class="btn primary" id="decision-once" aria-describedby="decision-title decision-value">Approve once</button>'}
      ${takeover && !previous?'<button type="button" class="btn" id="decision-takeover" aria-describedby="decision-status">Take over</button>':''}
      <button type="button" class="btn" id="decision-steer" aria-describedby="session-hint">Steer</button>
      <button type="button" class="btn" id="decision-review" aria-haspopup="dialog">Review</button>
      ${button(local?'decline':'cancel','Decline','',id)}
    </div>`
  card.querySelector('#decision-value').textContent=job.value
  const status=card.querySelector('#decision-status')
  let checking=false
  card.onclick=async event=>{
    const pressed=event.target.closest('button')
    if(!event.isTrusted || !pressed?.id || pressed.disabled || checking || event.detail>1) return
    const valid=()=>card.isConnected && !document.hidden && !dialog.open && sameDecision(proposal)
    if(!valid()) return toast('The request changed. Check the latest step.')
    if(pressed.id==='decision-steer') return focusComposer()
    if(pressed.id==='decision-review') return reviewOutbound(id,proposal)
    const take=pressed.id==='decision-takeover'
    if(decidedJobs.has(id) || (take?!takeover:pressed.id!=='decision-once')) return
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
      }else await releaseJob(job)
    }catch(error){
      notice=error.status && error.status<500?error.message:
        'Couldn’t confirm your decision. Check the machine before trying again.'
    }finally{
      await refresh(true)
      approving.delete(id)
      render()
    }
    if(current!==chat || view!=='chat') return
    if(notice) toast(notice)
    else if(take && visibleTurn()===item && handoff?.node && document.activeElement===document.body){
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
    job.status==='done' && job.from==='mac' && targetDevice(job.target)?button('sched-job',icon('CalendarClock')+'Schedule','',job.id):''
  const hint=job.approvedUntil>Date.now()?'Approved. Waiting for a receipt from the destination.':
    sending?'Sending approval…':review?'Review here or on the destination.':'Open Luma on the destination to review this request.'
  return `<article class="job" data-job="${esc(job.id)}" tabindex="-1"><div class="job-head">${tile(job.action)}<div class="meta">${route}<br>${when(job.createdAt)}</div>
    <span class="status ${job.status}">${icon(symbol)}${status}</span></div><h3 dir="auto">${esc(job.summary)}</h3>
    ${job.result?'<div class="result">'+esc(job.result)+'</div>':''}
    ${approval && job.action==='shortcut'?'<div class="result">Review the named shortcut before running. It can perform multiple actions.</div>':''}
    ${guarded && !sending && job.status==='pending' && !job.approvedUntil?'<div class="result">Check the current request and device access in Dashboard.</div>':
      !approval && job.status==='pending'?`<div class="result">${hint}</div>`:''}
    ${controls?'<div class="row">'+controls+'</div>':''}</article>`
}
const avatar=(()=>{
  const mark=$('.art .orb').cloneNode(true)
  mark.querySelector('.face').removeAttribute('style')
  return mark.outerHTML
})()
const chatBusy=chat=>submitting.has(chat) || !!activeTurn(chat)
function checkpoint(){
  if(view!=='chat' || !current || !historyList.includes(current) || chatBusy(current)) return
  const session=state.chatSessions?.find(s=>s.chatId===current.id)
  const destination=resumableSession({state,session,chat:current,online})
  if(!destination) return
  const device=targetDevice(destination)
  const scope=JSON.stringify([scopeOf(state),state.agent,session.updatedAt,device.name,device.accountId,device.accountName])
  return {turnId:session.turnId,target:destination,scope,revision:state.agent.revision}
}
function chatTurn(msg,i,job,activeGoal,files,canContinue,canSchedule,outputs){
  const progress=msg.detail || ({sending:'Sending…',checking:'Checking with the coordinator…',running:'Working in the background…',queued:'Queued on the coordinator.',waiting:'Waiting for a result.',stopped:'Stopped.',failed:'This request could not finish.',complete:'Complete.',review:'Ready for your review.'})[msg.phase]
  return `${msg.text?`<div class="user bubble">${esc(msg.text)}</div>`:''}
    <div class="answer ${job?.status==='pending'?'waiting':''}">${avatar}<div>
    ${agent.trace(msg,i,files,outputs)}
    ${msg.jobId || (msg.agent?.pending && job)?jobCard(job,msg):`<div class="bubble">${msg.reply?'':esc(progress || 'Request interrupted. Check the dashboard.')}</div>
    ${pool.choice(msg.offerId)}
    ${canContinue?`<div class="agent-continue">${button('continue-agent','Continue','',msg.turnId)}<span>Pick up from verified work</span></div>`:''}
    ${canSchedule?`<div class="row plan-chat"><button type="button" class="btn primary" data-do="review-schedule" data-id="${esc(msg.turnId)}" aria-haspopup="dialog">${icon('CalendarClock')}Review schedule</button></div>`:''}
    ${activeGoal?`${msg.detail && activeGoal.state!=='planned'?`<p class="meta turn-detail">${esc(msg.detail)}</p>`:''}<div class="row plan-chat">${msg.timing?button('plan-time',icon('CalendarClock')+'Review schedule','primary',i):''}${button('sched-view',activeGoal.state==='planned'?'Review plan':'View goal',msg.timing?'':'primary',msg.goalId)}</div>`:''}
    ${msg.reply?`<div class="answer-label">${msg.model?`<span dir="auto">${esc(msg.model)}</span>`:''}${small('copy-answer','Copy','Copy answer',i)}${small('save-answer','StickyNote','Save answer as note',i)}</div>`:''}`}
    </div></div>`
}
// A running Agent can report new steps every poll. Patch just that answer and
// the meter, keeping earlier file buttons, selections and disclosures intact.
let mountedChat,rows=new WeakMap()
let tmuxReceipts=new WeakMap()
const resultScopes=new WeakMap()
function resultScope(){
  if(!online || view!=='chat' || !current || !ownerRow(current) || !historyList.includes(current) ||
     state.agent?.canConfigure===false || agent.fileChat()!==current) return
  const session=state.chatSessions?.find(s=>s.chatId===current.id)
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
    if(!valid() || !link.isConnected || link.hidden || dialog.open || visibleTurn()!==msg) return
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
  const msg=visibleTurn()
  const link=msg && rows.get(msg)?.outputs?.node?.querySelector('.output-jump')
  if(activeLink && link!==activeLink) activeLink.hidden=true
  activeLink=link
  if(!link) return
  const label=online && handoff?'Review request':online && takeoverKey?'View tab controls':''
  if(link.textContent!==label) link.textContent=label
  if(link.hidden===!!label) link.hidden=!label
}
function turnOutputs(msg,index,latest,scope,previous){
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
  const thread=current,turnId=msg.turnId
  const key=JSON.stringify([scope,turnId,index,steps,files.map(f=>[f,a.files.indexOf(f)]),steps.map(s=>machine(s.target))])
  if(previous?.key===key) return previous
  const node=document.createElement('div'),shown=new Set()
  const valid=()=>thread===current && thread.items[index]===msg && msg.turnId===turnId && scope===resultScope()
  const rendered=renderOutputs(node,{agent:{steps,files},machine,valid,
    fileActions:file=>{
      shown.add(file.name)
      return agent.fileActions(file,index,a.files.indexOf(file))
    },
    read:(file,signal)=>agent.verifiedText(thread,file,signal),
    actions:step=>step.kind==='browser'?resultLink(msg,valid):null})
  if(rendered) return {node,key,shown}
}
function clearResults(){
  for(const host of $$('#content .chat-outputs')) renderOutputs(host)
}
function chatPatch(names){
  const fresh=current!==mountedChat
  const devicesChanged=changed('chatDevices',names)
  const latestFiles=new Map()
  const jobs=new Map(state.jobs.map(job=>[job.id,job]))
  const goals=new Map(state.goals.map(g=>[g.id,g]))
  const offers=new Map(state.pool?.offers?.map(o=>[o.id,o]))
  const files=m=>Array.isArray(m.agent?.files)?m.agent.files:[]
  current.items.forEach((m,i)=>files(m).forEach(f=>latestFiles.set(f?.name,i)))
  const updates=[]
  const resumable=checkpoint(),draft=scheduleDraft()
  const canInspect=pool.canInspect(),scope=resultScope()
  current.items.forEach((msg,i)=>{
    const job=jobs.get(msg.jobId||msg.agent?.pending)
    const goal=goals.get(msg.goalId)
    const canContinue=!!resumable && resumable.turnId===msg.turnId && i===current.items.length-1
    const decision=msg.agent?.pending && job?.status==='pending'?decisionFor(msg,job):null
    const key=JSON.stringify([versions.get(msg),job,canReview(job),approving.has(job?.id),decision?.key,goal?.state,offers.get(msg.offerId),canContinue,msg===draft,
      tmuxReceipts.has(msg) && canInspect,files(msg).map(f=>latestFiles.get(f?.name)),msg.agent && scope])
    const row=rows.get(msg)
    if(!fresh && !devicesChanged && row?.key===key) return
    const outputs=turnOutputs(msg,i,latestFiles,scope,fresh?null:row?.outputs)
    updates.push({msg,key,decision,outputs,markup:chatTurn(msg,i,job,goal,latestFiles,canContinue,msg===draft,outputs)})
  })
  const meterChanged=changed('meter',state.metrics?.sessions?.find(m=>m.id===current.id && m.here)||null)
  if(!fresh && !updates.length && !meterChanged) return
  return ()=>{
    if(fresh){
      clearResults()
      content.innerHTML='<div class="chat"></div>'
      media.prune()
      mountedChat=current
      rows=new WeakMap()
    }
    const list=content.firstElementChild
    for(const {msg,key,decision,outputs,markup} of updates){
      const row=rows.get(msg)
      const node=row?.node||document.createElement('div')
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
      if(decision) decisionCard(node.querySelector('.job'),decision)
      const bubble=node.querySelector('.answer .bubble')
      if(bubble && msg.reply){
        if(!msg.offerId && !msg.goalId && !msg.timing && (!msg.phase || msg.phase==='complete'))
          renderRich(bubble,msg.reply)
        else bubble.textContent=msg.reply
      }
      const check=canInspect && tmuxReceipts.get(msg)
      if(check && check.chatId===current.id && check.turnId===msg.turnId)
        tmuxCard(bubble,check,pool.inspect)
      if(!row) list.append(node)
      rows.set(msg,{node,key,outputs})
    }
    if(fresh || meterChanged){
      const meter=chatMeter(state.metrics,current.id,icon)
      if(fresh) content.insertAdjacentHTML('beforeend',meter)
      else content.lastElementChild.outerHTML=meter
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
function advancedAccess(){
  const device=desktopMachines().find(d=>d.id===advancedMachine)
  const own=ownerRow({}) && state.account.role==='owner' && device && !device.shared && device.accountId===state.account.id
  const reachable=online && device?.online && state.pool?.machines?.some(m=>m.id===advancedMachine && m.status!=='offline')
  const local=advancedMachine==='mac'
  const inspect=own && reachable && pool.canInspect()
  const screen=own && reachable && !local && screenFor(state.assistance,advancedMachine)?.canRequest===true &&
    !state.assistance?.session
  return {device,own,reachable,local,inspect,screen}
}
function advanced(){
  const {device,own,reachable,local,inspect,screen}=advancedAccess()
  const control=inspect && pool.inventoryAccess()
  const status=!online?'Reconnect to the coordinator to check sessions.':
    !device?'The previous machine is unavailable. Choose another machine.':
    !own?'Only the owner can check sessions on their own machines.':
    !reachable?'This machine is offline. Reconnect it and try again.':
    control?.interactive?'Check sessions, show names and choose Attach. Only the client opened by Luma can be detached here.':
    inspect && !local?'Screen sharing approved. Check session counts, then choose whether to show names before sharing ends.':
    !local && screenFor(state.assistance,advancedMachine)?.inventoryV1===true?'Start an approved screen session with this paired computer to check tmux.':
    !local?'This paired computer cannot report tmux sessions. Use its terminal instead.':
    !inspect?'Session inventory requires a Mac or Linux coordinator.':
    'Check attached and detached session counts first. You can reveal names in the next view.'
  const guide=control?.interactive?
      (local?'Work in the visible terminal on this computer.':'Control the visible terminal in the live screen above.')+
      ' Detach leaves your session and other clients running.':
    local?'Attach or detach in this computer’s terminal. Checking sessions leaves them running.':
    inspect?'Attach or detach manually in the shared computer’s terminal. Stop sharing when you finish.':
    screen?'Open screen controls, then request access. After someone approves, return here or use the terminal yourself.':
    state.assistance?.session?'Finish the current screen session before choosing another computer.':
    'Use the terminal on this computer in person. Remote control requires an online paired computer with screen requests enabled.'
  return listTitle('Advanced')+`<section class="advanced-tools">
    <label for="advanced-machine">Machine</label>
    <select id="advanced-machine" aria-describedby="advanced-status">${device?'':'<option value="" selected disabled>Choose a machine</option>'}
      ${desktopMachines().map(d=>`<option value="${esc(d.id)}" ${d===device?'selected':''}>${deviceName(d.id)} · ${d.id==='mac'?'Coordinator':d.platform==='macos'?'Mac':d.platform==='linux'?'Linux':'Windows'}${d.online?'':' · Offline'}</option>`).join('')}
    </select>
    <article><div class="row"><span class="tile teal">${icon('Layers3')}</span><h3>tmux sessions</h3><span class="badge">${control?.ref?'Attached':control?.interactive?'Interactive':'Read only'}</span></div>
      <p id="advanced-status" role="status">${status}</p>
      <button type="button" class="btn ${inspect?'primary':''}" aria-haspopup="dialog" aria-describedby="advanced-status" data-do="pool-inventory" ${inspect?'':'disabled'}>${icon(inspect?'Monitor':'LockKeyhole')}Check sessions</button>
    </article>
    <article><div class="row"><span class="tile blue">${icon('MousePointer2')}</span><h3>Terminal control</h3></div>
      <p>${guide}</p>
      ${control?.ref && local?button('pool-detach','Detach','',control.ref):''}
      ${screen?button('advanced-screen',icon('ArrowUpRight')+'Open screen controls','',device.id):''}
    </article></section>`
}
function openScreenControls(id){
  if(view!=='advanced' || id!==advancedMachine || !advancedAccess().screen) return toast('Review the selected machine and screen access first.')
  navigate('home')
  if(view!=='home') return
  if(input.value && (target!==id || input.dataset.reviewTarget)){
    $('#target').focus()
    return toast('Your draft still has its original destination. Review the machine before requesting a screen.')
  }
  target=id
  delete input.dataset.reviewTarget
  renderControls()
  $('#request-peer-screen').focus()
}
function dashboard(){
  const waiting=[],finished=[]
  for(const job of state.jobs) (['pending','running'].includes(job.status)?waiting:finished).push(job)
  const active=state.goals.filter(g=>!['complete','cancelled'].includes(g.state))
  const blocked=active.filter(g=>!g.scheduleId && g.state==='blocked')
  const happening=active.filter(g=>!g.scheduleId && g.state==='active')
  const focus=[...blocked,...happening].slice(0,4)
  return listTitle('Dashboard',button('pair',icon('Plus')+'Pair device'))+
    `<div class="stats">
      <button class="stat" data-do="target-list"><strong>${state.devices.filter(d=>d.online).length} / ${state.devices.length}</strong>Online devices</button>
      <button class="stat" data-do="goals"><strong>${active.length}</strong>Open goals</button>
      <button class="stat" data-do="notes"><strong>${state.notes.length}</strong>Saved notes</button>
    </div>${state.lanProblem?'<div class="error">'+esc(state.lanProblem)+'</div>':''}
    <div id="work-panel"></div>
    <div id="scheduled-work"></div>
    ${focus.length?`<div class="heading">Goals in progress</div>
    <div class="agenda">${focus.map(g=>`<button data-do="sched-view" data-id="${g.id}">${icon(g.state==='blocked'?'CircleAlert':'ListChecks')}<span class="flex cut">${esc(g.scheduleName||g.brief)}</span><span class="meta">${g.state==='blocked'?'Needs help':g.index+' / '+g.steps.length+' steps'}</span>${icon('ChevronRight')}</button>`).join('')}</div>`:''}
    <div id="scheduled-next"></div>
    <div class="heading">Device requests</div>
    <div class="list">${waiting.map(jobCard).join('')||'<div class="meta">No pending device requests.</div>'}</div>
    <div class="heading">Recent activity</div>
    <div class="list">${finished.map(jobCard).join('')||empty('History','No finished actions yet','Receipts for requests on this machine will appear here.')}</div>`
}
let notebook,openingNote,noteRemoval,notePlan,library,notesSeen,noteReads
function leaveNote(){
  noteReads?.abort()
  openingNote=undefined
  notebook?.close()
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
  ;(action||$('#note-library input[type="search"]'))?.focus({preventScroll:true})
}
function sameNotes(a,b){
  // Small unchanged sections are sent in full. The larger ones reuse their
  // immutable array until the snapshot changes.
  return a===b || a?.length===b?.length && a?.every((row,i)=>{
    const next=b[i]
    return next.id===row.id && next.text===row.text && next.pinned===row.pinned &&
      next.createdAt===row.createdAt && next.updatedAt===row.updatedAt
  })
}
async function editNote(id,pointer){
  if(view!=='notes' || notebook || openingNote || dialog.open || !noteReads) return
  const attempt=openingNote={},signal=noteReads.signal
  const active=()=>!signal.aborted && view==='notes' && (openingNote===attempt || notebook===attempt)
  try{
    const [{notePage},data]=await Promise.all([
      import('/note-editor.js'),api('organizer',{op:'draft',id:id||undefined},signal)])
    if(!active() || dialog.open) return
    if(id && (data.note?.id!==id || !data.note.version)) throw Error('Reopen this note from the current list.')
    notebook=attempt
    attempt.editor=notePage(content,{...data,pointer,filters:noteFilters,
      request:(options,endpoint='organizer')=>{
        if(!active()) throw Error('Reopen this workspace before saving.')
        return api(endpoint,options)
      },
      refresh:result=>library?.update(result),
      closed:(nextId,saved)=>{
        if(notebook!==attempt) return
        notebook=undefined
        if(saved){
          toast('Note saved.')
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
  }finally{if(openingNote===attempt) openingNote=undefined}
}
const linkedNote=()=>/^#note\/(new|[a-f0-9-]{36})$/i.exec(location.hash)?.[1]
function openLinkedNote(){
  const id=linkedNote()
  if(!id || view!=='notes' || notebook || !library) return
  void editNote(id==='new'?undefined:id,false).catch(error=>{
    if(view==='notes' && linkedNote()===id) history.replaceState(null,'',location.pathname)
    toast(error.message)
  })
}
function notes(){
  return listTitle('Notes',button('edit-note',icon('Plus')+'New note','primary'))+
    '<div id="note-library" aria-busy="true"></div>'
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
          throw Error('Review Agent settings before scheduling this task.')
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
      else goalForm(task,'routine',state.self)
      notePlan=id
      return true
    }
    const pane=library=noteLibrary(host,{
      plan,canSchedule:schedules.canSchedule,
      load:async data=>{
        if(!active()) throw Error('Reopen Notes.')
        const snapshot=await api('organizer',data,data.op==='list'?signal:undefined)
        if(active() && data.op!=='list') void refresh(true)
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
function stepTarget(g,s,i){
  if(s.kind!=='action' || state.devices.length<2 && !s.target) return ''
  const id=s.target||g.target
  if(g.state!=='planned') return `<span class="step-target">${deviceName(id)}</span>`
  return `<button class="step-target" data-do="retarget" data-id="${g.id}/${i}">${deviceName(id)}${icon('ChevronDown')}</button>`
}
function goals(){
  return listTitle('Goals',button('goal',icon('Plus')+'New goal','primary'))+ (state.goals.map(g=>{
    const active=g.steps[g.index]
    const mode=localRunMode(g,state.unattended)
    const job=state.jobs.find(j=>j.id===active?.jobId)
    const next={planned:['start','Approve plan'],blocked:['retry','Retry this step'],review:['accept','Mark complete']}
    const done=['cancelled','complete'].includes(g.state)
    return `<article class="goal" id="goal-${g.id}" tabindex="-1" aria-labelledby="goal-title-${g.id}"><div class="row"><span class="badge">${goalStatus[g.state]}</span><span class="meta">${g.index} / ${g.steps.length} · ${g.steps.some(s=>s.target && s.target!==g.target)?'Across devices':deviceName(g.target)}</span></div>
      ${g.scheduleName?`<div class="schedule-note meta">${icon('CalendarClock')} ${esc(g.scheduleName)} · ${when(g.createdAt)}</div>`:''}
      <h3 id="goal-title-${g.id}">${esc(g.brief)}</h3>
      ${g.steps.map((s,i)=>`<div class="step ${s.state}">${icon(({done:'CircleCheck',running:'Hourglass',blocked:'CircleAlert',queued:'CircleDashed'})[s.state]||'CircleX')}<div>${esc(s.title)} ${stepTarget(g,s,i)}
        ${s.kind==='wait' && s.state==='running'?`<time class="remaining" data-deadline="${s.until}"></time>`:''}
        ${s.detail && ['draft','check','revise'].includes(s.kind) && s.state==='done'?
          `<details data-key="${g.id}-${i}" ${i===2?'open':''}><summary>${i===2?'Final draft':'Read '+(i===1?'review':'draft')}</summary><p class="pre">${esc(s.detail)}</p></details>`:
          s.detail?`<div class="meta">${esc(s.detail)}</div>`:''}</div></div>`).join('')}
      ${g.state==='active' && job?jobCard(job):''}
      ${g.state==='planned'?`<p class="meta">${g.mode==='write'?'Luma will draft, review and revise your text before you review the result.':mode==='simple'?'Approving this plan runs these steps in order on this machine without asking again.':mode==='optional'?'Approve the plan to start. You can review each action as it comes up or approve all steps now.':'Each action will wait for approval on the receiving device.'}</p>`:''}
      ${g.state==='planned' && mode==='optional'?
        `<label class="toggle approve-steps"><input type="checkbox" id="approve-${g.id}">Approve all listed actions on this machine for this run</label>`:''}
      ${g.state==='review'?'<p class="meta">Check the results before marking this goal complete.</p>':''}
      <div class="row">${next[g.state]?button('g-'+next[g.state][0],next[g.state][1],'primary',g.id):''}
      ${g.mode==='write' && g.steps[2].state==='done'?button('final-copy',icon('Copy')+'Copy draft','',g.id):''}
      ${g.mode==='write' && g.state==='review'?button('revise','Request changes','',g.id):''}
      ${['complete','planned','review'].includes(g.state)?button('sched-add',icon('CalendarClock')+'Schedule','',g.id):''}
      ${done?button('repeat','Use again','',g.id):''}
      ${button(done?'g-remove':'g-cancel',done?'Remove':'Stop','',g.id)}</div></article>`
  }).join('')||empty('ListChecks','What would you like to finish?','Give Luma a writing brief or build a sequence of actions.'))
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
const needsInput=()=>waitingChats({state,history:historyList,online})
function openWaiting({id,turn,handoff:marker,kind}){
  if(!resumeHistory()) return
  const request=needsInput().find(h=>h.chatId===id && h.turnId===turn && h.id===marker && h.kind===kind)
  if(!request) return toast('This request changed. Check the Dashboard for the latest status.')
  navigate('chat',id)
  if(handoff){
    handoff.node.tabIndex=-1
    handoff.node.focus({preventScroll:true})
  }
}
// The transcript holds progress only. The focused turn gets one transient
// review, populated exclusively from an exact, owner-scoped status read.
let handoff,handoffPulse,manualShare
const responding=new Set()
const handoffKinds={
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
  const item=visibleTurn()
  if(!item || item!==current.items.at(-1) || item.phase!=='running' || !state.agent?.enabled ||
     !ownerRow(current) || !ownerRow(item) || !historyList.includes(current)) return
  const chatId=current.id,turnId=item.turnId
  const row=state.chatSessions?.find(s=>s.chatId===chatId)
  if(!ownerRow(row) || row.turnId!==turnId || row.state!=='running' || !row.agent) return
  const scope=JSON.stringify([scopeOf(state),chatId,turnId,state.agent.runRevision||state.agent.revision])
  // A watch can arrive before the ordinary poll. Retain only its marker,
  // never a full prompt or a stream response from another turn.
  if(handoffPulse && (scope!==handoffPulse.scope || row.agent.serial>=handoffPulse.serial)) handoffPulse=null
  if(ownerRow(pulse) && pulse.chatId===chatId && pulse.turnId===turnId &&
    pulse.agent.serial>Math.max(row.agent.serial??-1,handoffPulse?.serial??-1)){
    const h=pulse.state==='running' && pulse.agent.handoff
    handoffPulse={scope,serial:pulse.agent.serial,marker:h?{id:h.id,kind:h.kind}:null,
      control:pulse.state==='running' && !pulse.agent.pending && pulse.target==='mac'?pulse.agent.browserControl:null}
  }
  const marker=handoffPulse?handoffPulse.marker:row.agent.handoff
  return {item,row,scope,chatId,turnId,marker,control:handoffPulse?handoffPulse.control:row.agent.browserControl}
}
function handoffRequest(pulse){
  const {marker,item,row,scope,chatId,turnId}=interactiveTurn(pulse)||{}
  if(!marker || !Object.hasOwn(handoffKinds,marker.kind) || typeof marker.id!=='string' || !marker.id) return
  const device=marker.kind==='computer'?manualDevice(state,row,item):null
  if(marker.kind==='computer' && !device) return
  return {chatId,turnId,handoffId:marker.id,kind:marker.kind,device,
    key:JSON.stringify([scope,marker.id,marker.kind,device?.id,device?.name])}
}
// Browser offers are transient, one per planning interval. Never restore
// one from transcript data or silently transfer a click to a newer offer.
const requestedTabs=new Set()
let takeoverKey
function tabOffer(){
  if(!online || locked() || state.agent?.canConfigure!==true) return
  const {row,item,control,marker,scope,chatId,turnId}=interactiveTurn()||{}
  if(!control || marker || row.agent.handoff || row.agent.pending || row.scheduleId || row.jobId ||
      item.received || row.target!=='mac' || typeof control.id!=='string' || typeof control.tab!=='string' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(control.id) ||
      !/^b[1-9]\d{0,7}$/.test(control.tab) || requestedTabs.has(control.id)) return
  const host=targetDevice('mac')
  if(!host?.online || host.shared || host.accountId!==state.account.id) return
  return {chatId,turnId,handoffId:control.id,key:JSON.stringify([scope,control.id,control.tab])}
}
function syncTakeover(){
  const offer=tabOffer()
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
      if(current?.id===chatId && visibleTurn()?.turnId===turnId)
        toast(error.status===409?'That tab is no longer available.':'Takeover unconfirmed. Check this task before continuing.')
    }finally{void refresh(true)}
  }:null
}
function clearHandoff(){
  handoff?.dispose()
  handoff=handoffPulse=null
}
function syncHandoff(pulse){
  const request=handoffRequest(pulse)
  const bar=$('#session-bar'),turn=visibleTurn()
  const mood=!turn?.agent?'':['computer','browser'].includes(request?.kind)?'handback':
    request || turn.phase!=='running' || turn.agent.pending || !online?'waiting':'working'
  if(bar.dataset.mood!==mood) bar.dataset.mood=mood
  syncTakeover()
  if(!request){
    handoff?.dispose()
    handoff=null
    syncResultLink()
    if(!visibleTurn()) handoffPulse=null
    return
  }
  if(handoff?.key!==request.key){
    handoff?.dispose()
    handoff=online?handoffCard(request):null
  }
  handoff?.sync()
  syncResultLink()
}
function handoffCard({chatId,turnId,handoffId,kind,key,device}){
  const card=$('#handoff-card').content.firstElementChild.cloneNode(true)
  const get=name=>card.querySelector('#handoff-'+name)
  const field=get('answer'),confirm=get('confirm'),decline=get('decline'),retry=get('retry')
  const takeover=get('takeover'),request=get('request'),stop=get('stop')
  let offered=false
  const eligible=()=>device && offered && device.id!=='mac' && device.id===target &&
    !input.dataset.reviewTarget && screenFor(state.assistance,target)?.canRequest===true && !state.assistance.session
  const [title,label,decision,hint]=handoffKinds[kind]
  const currentCard=()=>handoff?.node===card && key===handoffRequest()?.key
  const validAnswer=()=>!!field.value.trim() && field.value.length<=1000
  let read,phase='new',reviewed,website,liveTab,nextOpen=0
  const heading=get('heading')
  const symbol=device?deviceIcon(device):icon(kind==='browser'?'Globe':kind==='approval'?'ShieldCheck':'Sparkles')
  heading.innerHTML=symbol+title
  if(device) confirm.setAttribute('aria-describedby','handoff-message handoff-hint')
  get('hint').textContent=hint
  get('question').hidden=kind!=='question'
  confirm.textContent=label
  const site=get('site')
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
         !online || locked() || phase!=='ready' || responding.has(key) || performance.now()<nextOpen){
        e.preventDefault()
        return
      }
      nextOpen=performance.now()+1500
    }
    site.append(link)
  }
  function update(){
    const blocked=phase!=='ready' || !online || locked() || responding.has(key)
    if(blocked && site.firstElementChild) hideLink()
    else if(!blocked && website && !site.firstElementChild) enableLink()
    field.readOnly=blocked
    confirm.disabled=blocked || (kind==='question' && !validAnswer())
    takeover.disabled=blocked || takeover.hidden
    decline.disabled=blocked
    if(device){
      const live=state.assistance?.session,connected=live?.id && live.id===manualShare?.id
      const note=live?connected?(live.active?'Stop sharing before handing back.':'Waiting for approval. Cancel to work at the device instead.'):
        'End screen sharing before handing back.':offered && target!==device.id?'Select '+device.name+' in the machine picker.':
        eligible()?'Optional · Ask for up to five minutes of manual control. Someone at the other computer must approve. Sign in only with sharing off.':''
      if(get('screen-note').textContent!==note) get('screen-note').textContent=note
      get('screen').hidden=!note
      request.hidden=!eligible()
      request.disabled=blocked || request.hidden
      stop.hidden=!connected
      const label=live?.active?'Stop sharing':'Cancel request'
      if(stop.textContent!==label) stop.textContent=label
      confirm.disabled=blocked || !!live || (offered && target!==device.id)
      decline.disabled=blocked || !!connected
    }
  }
  function show(next,text){
    const pinned=content.scrollHeight-content.clientHeight-content.scrollTop<80
    phase=next
    get('body').hidden=!reviewed || ['changed','sent'].includes(next)
    get('status').classList.toggle('sr-agent',next==='ready')
    get('status').textContent=next==='ready'?heading.textContent:text
    retry.hidden=!['changed','error'].includes(next)
    update()
    if(pinned && card.isConnected){
      content.scrollTop=content.scrollHeight
      // For long requests show the start of the review before its controls.
      if(next==='ready') content.scrollTop+=Math.min(0,card.getBoundingClientRect().top-content.getBoundingClientRect().top-8)
    }
  }
  function erase(){
    field.value=''
    reviewed=null
    website=liveTab=undefined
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
  async function verify(choice){
    if(!online || !currentCard() || read || responding.has(key)) return
    if(choice && ((!liveTab && choice!=='screen') || !reviewed || phase!=='ready' || locked() || document.hidden)) return
    const controller=read=new AbortController()
    const deadline=setTimeout(()=>controller.abort(),15000)
    show('checking','Checking this request…')
    try{
      const {session}=await api('sessions',{op:'status',chatId,turnId},controller.signal)
      if(!currentCard() || controller!==read) return
      if(controller.signal.aborted) return show('error','This check timed out. Check again before responding.')
      const h=session?.agent?.handoff
      if(!ownerRow(session) || session.chatId!==chatId || session.turnId!==turnId || session.state!=='running' ||
         h?.id!==handoffId || h.kind!==kind || typeof h.message!=='string' || !h.message.trim() || h.message.length>1000 ||
         [['origin',300],['action',500],['machine',100]].some(([k,max])=>h[k]!==undefined && (typeof h[k]!=='string' || h[k].length>max))) return changed()
      if(h.website!==undefined && (kind!=='browser' || !handoffSite(h.website,h.origin))) return changed()
      if(h.liveTab!==undefined && (!['approval','browser'].includes(kind) || h.website!==undefined ||
          typeof h.liveTab!=='string' || !/^b[1-9]\d{0,7}$/.test(h.liveTab) ||
          !h.machine?.trim() || !h.action?.trim() || !h.origin?.trim())) return changed()
      if(device && (h.machineId!==device.id || typeof h.canRequestScreen!=='boolean' || h.origin!==undefined ||
        (h.canRequestScreen && (device.id==='mac' || !['macos','windows','linux'].includes(device.platform) || h.machine!==device.name)) ||
        !h.machine?.trim() || !h.action?.trim() ||
        manualDevice(state,session,visibleTurn())?.id!==device.id)) return changed()
      const identity=JSON.stringify([h.message,h.machine,h.origin,h.action,h.website,h.machineId,h.canRequestScreen,h.liveTab,session.target])
      if(reviewed && reviewed!==identity) return changed()
      // A live tab can change independently while the person is using it.
      // Recheck the exact private status before returning or taking control.
      if(choice){
        if(!online || locked() || document.hidden) return show('error','Check the request again before responding.')
        if(choice==='screen'){
          if(!eligible()) return changed()
          const result=await api('assist',{op:'request',target:device.id},controller.signal)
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
        return respond(choice)
      }
      reviewed=identity
      offered=h.canRequestScreen===true
      website=h.website
      liveTab=h.liveTab
      const returning=liveTab && kind==='browser'
      takeover.hidden=!liveTab || kind!=='approval'
      confirm.textContent=returning?'Hand back to agent':website?'Hand back to Agent':label
      if(liveTab){
        heading.innerHTML=icon('Globe')+(returning?'Your turn in Luma Browser':'Review a Luma Browser action')
        confirm.setAttribute('aria-describedby','handoff-message handoff-hint')
      }
      get('hint').textContent=returning?
        'Use this same tab on the machine shown. When you hand back, visible content, including signed-in details, may go to the selected AI provider. Close sensitive pages or decline.':
        liveTab?'Approve this action once or take over the same tab on the machine shown and complete the step yourself.':
        website?'Check the address yourself. Complete any private step in your own browser. Agent cannot see that browser or use your session. Never share passwords or codes in chat. Hand back to Agent only when ready.':hint
      get('message').textContent=h.message
      if(device){
        const caption=document.createElement('span'),name=document.createElement('bdi')
        name.textContent=h.machine
        caption.append('Your turn on ',name)
        heading.innerHTML=symbol
        heading.append(caption)
      }
      const details=card.querySelector('dl')
      details.replaceChildren()
      const fields=device?[['Privacy',h.action]]:
        [['Machine',h.machine],website?['Website',website]:['Origin',h.origin],['Action',h.action]]
      for(const [label,value] of fields){
        if(!value) continue
        const term=document.createElement('dt'),item=document.createElement('dd')
        term.textContent=label
        item.dir='auto'
        item.textContent=value
        details.append(term,item)
      }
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
  async function respond(choice){
    if(!currentCard() || !online || locked() || phase!=='ready' || responding.has(key) ||
      (choice==='answer' && !validAnswer()) || (device && choice==='continue' &&
        (state.assistance?.session || (offered && target!==device.id)))) return
    responding.add(key)
    show('sending','Sending your response…')
    try{
      const result=await api('sessions',{op:'respond',chatId,turnId,handoffId,decision:choice,
        ...(choice==='answer'?{answer:field.value.trim()}:{})},AbortSignal.timeout(15000))
      if(!currentCard()) return
      if(result?.ok!==true) throw Error()
      erase()
      show('sent','Response received. Waiting for Agent…')
    }catch(error){
      if(!currentCard()) return
      if([401,403,404,409,410].includes(error.status)) changed()
      else show('error','Delivery is uncertain. Check this request again before responding.')
    }finally{
      responding.delete(key)
      void refresh(true)
    }
  }
  request.onclick=e=>{
    if(e.isTrusted && !request.disabled && eligible()) void verify('screen')
  }
  stop.onclick=async e=>{
    if(!e.isTrusted || !currentCard() || !manualShare || state.assistance?.session?.id!==manualShare.id) return
    stop.disabled=true
    try{await assist.command('assist-stop',manualShare.id)}
    catch(error){toast(error.message)}
    finally{stop.disabled=false}
  }
  field.oninput=update
  confirm.onclick=()=>liveTab?verify(decision):respond(decision)
  takeover.onclick=()=>{if(!takeover.hidden && !takeover.disabled && kind==='approval') void verify('takeover')}
  decline.onclick=()=>respond('decline')
  retry.onclick=()=>verify()
  function sync(){
    const list=content.querySelector('.chat')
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
  return {node:card,key,sync,dispose(){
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
function scheduleDraft(){
  if(view!=='chat' || !current || !schedules.canSchedule() || !ownerRow(current) ||
     !historyList.includes(current) || chatBusy(current)) return
  const item=current.items.at(-1)
  if(!item?.turnId || !ownerRow(item) || !item.received || item.phase!=='complete' ||
     item.jobId || item.goalId || item.offerId) return
  if(draftSession(state.chatSessions?.find(row=>row.chatId===current.id),current.id,item.turnId)) return item
}
const draftKey=t=>t && JSON.stringify([t.mode,t.brief,t.target,t.timeZone,t.firstAt,t.cadence,t.minutes,t.needsTime,t.date,t.day])
async function reviewSchedule(turnId){
  if(dialog.open || !resumeHistory()) return
  const chat=current,item=scheduleDraft()
  const stale=()=>toast('This schedule draft changed or is no longer available. Check the latest reply.')
  if(!item || item.turnId!==turnId) return stale()
  const ticket=++openingSchedule,chatId=chat.id,owner=scopeOf(state),revision=state.agent.revision
  const key=draftKey(item.timing),original=item.text,receipt=item.reply
  const retained=()=>ticket===openingSchedule && view==='chat' && current===chat && historyList.includes(chat)
  const valid=()=>retained() && owner===scopeOf(state) && scheduleDraft()===item && item.turnId===turnId &&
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
async function openScheduled(chatId,turnId,scheduleId){
  const unavailable=()=>toast('This scheduled chat is no longer available.')
  const latest=()=>state.chatSessions?.find(s=>s.chatId===chatId)
  const matches=row=>scheduledRow(row) && row.chatId===chatId && row.turnId===turnId && row.scheduleId===scheduleId
  if(!online || !resumeHistory()) return
  const before=latest()
  if(!ownerRow(before)) return unavailable()
  // A follow-up may already be the latest turn. Keep the whole conversation.
  if(retainedChat(chatId,turnId) || retainedChat(chatId,before.turnId)) return navigate('chat',chatId)
  if(!matches(before) || historyList.some(c=>c.id===chatId)) return unavailable()
  const ticket=++openingSchedule,scope=scopeOf(state)
  const {session,scheduledPrompt,result}=await api('sessions',{op:'status',chatId,turnId},AbortSignal.timeout(15000))
  if(ticket!==openingSchedule || dialog.open || !online || scope!==scopeOf(state) || !resumeHistory()) return
  const currentRow=latest()
  if(!ownerRow(currentRow)) return unavailable()
  if(retainedChat(chatId,turnId) || retainedChat(chatId,currentRow.turnId)) return navigate('chat',chatId)
  if(!matches(session) || !matches(currentRow) || historyList.some(c=>c.id===chatId) ||
     typeof scheduledPrompt!=='string' || !scheduledPrompt.trim() || scheduledPrompt.length>2000 ||
     (!activePhase(session.state) && !result) ||
     (activePhase(session.state) && !activePhase(currentRow.state))) return unavailable()
  const target=session.requestedTarget||session.target
  const item={turnId,text:scheduledPrompt,target}
  const chat={id:chatId,title:session.scheduleName||'Scheduled Agent task',target,agentMode:true,items:[item]}
  if(!receiveTurn(chat,item,session,result)) return unavailable()
  historyList.unshift(chat)
  persist()
  navigate('chat',chatId)
}
// Only the visible page needs a comparison. Keep pool telemetry and the
// complete clipboard out of chat snapshots, and vice versa.
function pagePatch(){
  if(view!=='usage' && sections.delete('usage-chart')){
    updateSessions=null
    sections.delete('usage-rows')
    sections.delete('usage-total')
  }
  const names=state.devices.map(d=>[d.id,d.name,d.shared,d.accountName])
  if(view==='chat'){
    sections.delete('page')
    sections.delete('work')
    sections.delete('scheduled')
    sections.delete('upcoming')
    return chatPatch(names)
  }
  if(mountedChat){clearResults();mountedChat=null;rows=new WeakMap()}
  let data
  switch(view){
    case 'clipboard': data=[scopeOf(state),state.clipSync,state.account?.name,state.clipRetentionDays,state.clipRevision,state.clipCursor,state.clips,names,withAI()];break
    case 'activity': data=[state.jobs,state.devices,online,scopeOf(state),[...approving],state.goals.filter(g=>!g.scheduleId),
      state.goals.filter(g=>!['complete','cancelled'].includes(g.state)).length,state.notes.length,state.lanProblem];break
    case 'goals': data=[state.goals,state.jobs,names,state.unattended,state.jobs.map(canReview),[...approving]];break
    case 'notes': data=scopeOf(state);break
    case 'pool': data=[state.pool,state.devices,state.cloud?.enabled,!!state.linkedMac,online,scopeOf(state),state.account?.role];break
    case 'advanced': data=advanced();break
    case 'usage': data=scopeOf(state);break
    case 'schedules': data=[state.schedules,names,state.devices.map(d=>d.online),state.canSkipNext,
      state.agent,scopeOf(state),online,state.account?.role,state.chatSessions?.map(s=>[s.chatId,s.turnId,s.scheduleId,s.state,ownerRow(s),s.agent?.pending,s.agent?.paused,s.agent?.resume]),
      state.schedules.map(s=>s.status==='active' && Date.parse(s.nextAt)>Date.now()),
      state.goals.filter(g=>g.scheduleId).map(g=>[g.id,g.scheduleId,g.state,g.target,g.index,g.steps[g.index]]),
      state.jobs.map(j=>[j.id,j.status,j.approvedUntil>Date.now()])];break
    case 'accounts': data=[state.account,state.accounts,names,state.managedDevices,state.shares,state.addresses,
      state.webOrigin,state.linkedMac,state.cloud?.enabled,state.assistance?.available,state.assistance?.hostAvailable,state.assistance?.upstream,state.assistance?.accounts];break
  }
  const replace=changed('page',[view,data])
  // Reuse the mounted search field and selection across background reads.
  if(!replace && view==='notes' && library && notesSeen!==state.notes){
    const stale=!sameNotes(notesSeen,state.notes)
    notesSeen=state.notes
    if(stale) return ()=>{void library?.reload()}
  }
  if(view==='activity'){
    const live=liveSessions({state,history:dashboardChats(),esc,icon,online,busy:chatBusy})
    const {live:scheduled,next}=schedules.agenda()
    const updateLive=changed('work',live)
    const updateScheduled=changed('scheduled',scheduled)
    const updateNext=changed('upcoming',next)
    if(!updateLive && !updateScheduled && !updateNext && !replace) return
    return ()=>{
      if(replace){content.innerHTML=dashboard();media.prune()}
      if(replace || updateLive) $('#work-panel').innerHTML=live
      if(replace || updateScheduled) $('#scheduled-work').innerHTML=scheduled
      if(replace || updateNext) $('#scheduled-next').innerHTML=next
    }
  }
  sections.delete('work')
  sections.delete('scheduled')
  sections.delete('upcoming')
  if(view==='usage'){
    const metrics=state.metrics||{}
    const totalChanged=changed('usage-total',metrics.total||{})
    const chartChanged=changed('usage-chart',metrics.timeline||null)
    const titles=usageTitles()
    const rowsChanged=changed('usage-rows',[metrics.sessions,current?.id,titles])
    if(!replace && !totalChanged && !chartChanged && !rowsChanged) return
    return ()=>{
      // Preserve chart controls and the selected day across state updates.
      if(replace){
        const prior=$('#usage-chart')
        if(prior) usageChart(prior,null)
        content.innerHTML='<div id="usage-totals"></div><div id="usage-chart" hidden></div><div id="usage-info"></div><div id="usage-sessions"></div>'
        updateSessions=sessionPanel($('#usage-sessions'),{esc,icon,open:entry=>openSession(data,entry)})
        media.prune()
      }
      if(replace || totalChanged){
        $('#usage-totals').innerHTML=usageTotals(metrics.total)
        $('#usage-info').innerHTML=usageInfo(metrics.total,esc)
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
    content.innerHTML=view==='advanced'?data:({pool:pool.render,notes,goals,clipboard:media.render,accounts:people.render})[view]?.()||''
    media.prune()
    if(view==='clipboard') media.search()
    if(view==='notes') void mountLibrary($('#note-library'))
  }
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
function render(scroll=false) {
  $('#preview-open').hidden=!previewScope()
  previews?.sync()
  pool.syncInventory()
  if(notePlan && !ownerRow({})) close(false)
  assist.status()
  const was=main.dataset.page
  const lastDecision=view==='chat' && $('#agent-decision')?.dataset.job
  const focused=was===view?document.activeElement:null
  const patch=pagePatch()
  const old=patch?content.scrollTop:0
  const follow=patch && view==='chat' && was==='chat' && content.scrollHeight-content.clientHeight-old<80
  if(was!==view){
    if(view!=='notes') leaveNote()
    main.dataset.page=view
    main.dataset.view=['home','chat'].includes(view)?view:'list'
  }
  if(changed('title',[view,current?.title])){
    $('#page').textContent=({home:'Companion',pool:'Machine pool',advanced:'Advanced',chat:current?.title,goals:'Goals',activity:'Dashboard',notes:'Notes',clipboard:'Clipboard',accounts:'Accounts',schedules:'Schedules',usage:'Usage'})[view]
    $('#page').className='cut'
  }
  if(online && changed('privacy',[withAI(),state.intelligence])){
    $('#privacy').classList.remove('offline')
    const model=withAI()?state.intelligence?.name||'AI':'Built-in commands'
    const external=withAI() && state.intelligence?.local===false
    $('#privacy').innerHTML=icon(external?'Globe':'ShieldCheck')+(withAI()?providerBadge(state.intelligence):'Local mode')
    $('#privacy').title='Settings · '+model
  }
  $('#app').classList.toggle('plain',localStorage.getItem('plain')==='true')
  $('#app').classList.toggle('thinking',['sending','checking','queued','running'].includes(visibleTurn()?.phase))
  const waiting=pending().length,attention=needsInput()
  renderRail(waiting,attention)
  renderControls()
  agent.syncFiles()
  const warning=['chat','home'].includes(view)?pool.warning(target):''
  const next=view==='home' || view==='chat' && !handoffRequest()?attention[0]:null
  if(changed('alerts',[view,warning,state.linkedMac?.pending,waiting,state.timers,next,attention.length])){
    const jump=next?`<div class="alert handoff-jump">${icon('MessageSquareText')}
      <span role="status">${attention.length===1?next.label:attention.length+' chats need your input'}</span>
      <button type="button" id="handoff-next" data-do="chat" data-id="${esc(next.chatId)}" ${requestAttributes(next,esc)}>
        ${attention.length===1?'Open chat':'Open first'}${icon('ChevronRight')}</button></div>`:''
    $('#alerts').innerHTML=jump+warning+(state.linkedMac?.pending?`<div class="alert">${icon('Inbox')}${state.linkedMac.pending} on linked coordinator<span class="flex"></span><button data-do="link-open">Review ${icon('ChevronRight')}</button></div>`:'')+(waiting && !['activity','goals','chat'].includes(view)?
      `<div class="alert">${icon('Inbox')}${waiting} awaiting approval<span class="flex"></span><button data-do="activity">Review ${icon('ChevronRight')}</button></div>`:'')+
      state.timers.map(t=>`<div class="alert">${icon('Timer')}<time data-deadline="${t.endsAt}"></time><span class="flex"></span>${small('stop-timer','X','Dismiss timer',t.id)}</div>`).join('')
  }
  if(patch){
    const details=new Map($$('#content details[data-key]').map(n=>[n.dataset.key,n.open]))
    const checked=new Set($$('.approve-steps input:checked').map(n=>n.id))
    patch()
    for(const checkbox of $$('.approve-steps input')) checkbox.checked=checked.has(checkbox.id)
    for(const d of $$('#content details[data-key]')) if(details.has(d.dataset.key)) d.open=details.get(d.dataset.key)
  }
  followRun()
  syncHandoff()
  if(scroll || follow){
    content.scrollTop=view==='chat'?content.scrollHeight:0
    const decision=view==='chat' && $('#agent-decision')
    if(decision && (scroll || lastDecision!==decision.dataset.job)){
      // A small screen can fit the choices without the text being approved.
      // Lead with the proposal, respecting the user's scroll during polls.
      content.scrollTop+=Math.min(0,decision.getBoundingClientRect().top-content.getBoundingClientRect().top-8)
    }
  }else if(patch) content.scrollTop=old
  recoverFocus(focused)
  outboundReview?.validate()
  library?.syncPlan()
  schedules.validate()
  validateResume?.()
  if(was!==view && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    content.animate([{opacity:.4,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],{duration:210,easing:'ease-out'})
  updateTimers()
}
const sheets=new Map([['install','link-access'],['tailscale','link-guide'],['join','link-mac'],['pair','pair'],['settings','settings']])
async function restoreRoute(){
  if(notebook?.editor){
    if(location.pathname==='/notes' && linkedNote()===notebook.editor.id) return
    if(notebook.editor.dirty){
      history.pushState(null,'','/notes')
      notebook.editor.restore()
      notebook.editor.requestClose()
      return
    }
    notebook.close()
    notebook=undefined
  }
  const route=parsePage(location.pathname)
  const chat=history.state?.chat
  if(dialog.open) close(false)
  if(chat && historyList.some(c=>c.id===chat)) return navigate('chat',chat,false)
  const screen=route?.screen||'home'
  if(overlays.includes(screen)){
    navigate(screen==='settings'?'home':'accounts',null,false)
    return command(sheets.get(screen))
  }
  navigate(screen,null,false)
  if(screen==='notes') openLinkedNote()
}
window.addEventListener('popstate',()=>{if(online) restoreRoute().catch(e=>toast(e.message))})
function requestAgentSetup(){
  agentSetupQueued=!online
  if(!online) return
  if(!state.agent) return toast('Open Agent settings on the coordinator.')
  if(dialog.open && invite) return toast('Finish pairing before setting up Agent.')
  if(dialog.open && $('#agent-config')) return
  agent.command('agent-setup').catch(e=>toast(e.message))
}
window.addEventListener('lumaAgentSetup',requestAgentSetup)
window.lumaNavigate=screen=>{
  if(!ownerScreens.includes(screen)) return false
  if(dialog.open && invite) return false
  writeRoute(screenPath(screen))
  if(online) restoreRoute().catch(e=>toast(e.message))
  return true
}
function selection(){
  return {value:input.value,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,scroll:input.scrollTop}
}
function focusComposer(position){
  if(dialog.open || !['home','chat'].includes(view) || $('#app').classList.contains('nav-open')) return
  const range=position||selection()
  if(document.activeElement!==input) input.focus({preventScroll:true})
  if(range.value===input.value){
    if(input.selectionStart!==range.start || input.selectionEnd!==range.end || input.selectionDirection!==range.direction)
      input.setSelectionRange(range.start,range.end,range.direction)
    input.scrollTop=range.scroll
  }
}
function navigate(next,id,push=true) {
  if(manualShare && manualShare.id===state.assistance?.session?.id && (next==='new' || next==='home' || (next==='chat' && current?.id!==id)))
    return toast('Stop screen control before switching chats.')
  if(assist.taskActive && (next==='new' || (next==='home' && current) || (next==='chat' && id && current?.id!==id)))
    return toast('End the app task before switching chats.')
  if(notebook?.editor){
    notebook.editor.requestClose()
    if(notebook) return
  }
  openingSchedule++
  $('#app').classList.remove('nav-open')
  $('#target-menu').hidden=true
  $('#target').setAttribute('aria-expanded','false')
  let position
  // A first message has no chat ID. Keep it separate from every retained
  // conversation when the user visits a list, opens a chat and goes Back.
  if(view==='home' && (next==='chat'?!!id:!['home','new'].includes(next))){
    drafts.set(homeDraft,{...selection(),target,review:input.dataset.reviewTarget,agent:agentDraft})
  }
  if(view==='chat' && current && (next!=='chat' || id && current.id!==id)){
    if(input.value) drafts.set(current.id,selection())
    else drafts.delete(current.id)
  }
  if(next==='new') {
    screenChatID=crypto.randomUUID()
    assist.changeChat()
    drafts.delete(homeDraft)
    agentDraft=newChatMode()
    delete input.dataset.reviewTarget
    current=null
    input.value=''
    next='home'
  }else if(next==='home' && view!=='home'){
    current=null
    position=drafts.get(homeDraft)
    drafts.delete(homeDraft)
    input.value=position?.value||''
    if(position){
      agentDraft=!!state.agent?.enabled && position.agent
      const valid=targetDevice(position.target)
      target=valid?position.target:'mac'
      if(position.review || !valid) input.dataset.reviewTarget='required'
      else delete input.dataset.reviewTarget
    }
  }
  if(next==='chat' && id && (view!=='chat' || current?.id!==id)){
    current=historyList.find(c=>c.id===id)
    const dst=current?.target||current?.items.at(-1)?.target||'mac'
    position=drafts.get(id)
    input.value=position?.value||''
    if(targetDevice(dst)){
      target=dst
      delete input.dataset.reviewTarget
    }else{
      target='mac'
      input.dataset.reviewTarget='required'
      toast('The previous machine is unavailable. Choose a destination before sending.')
    }
  }
  if(next==='chat' && !current) next='home'
  if(next==='advanced' && view!=='advanced'){
    const session=state.assistance?.session
    advancedMachine=session?.active && session.hosting===false && session.target===target?target:'mac'
  }
  view=next
  if(push) writeRoute(screenPath(next==='chat'?'home':next),false,next==='chat'?{chat:current.id}:null)
  document.title='Luma'+(next==='chat'||next==='home'?'':' · '+next[0].toUpperCase()+next.slice(1))
  render(true)
  if(['home','chat'].includes(view)){adjust();focusComposer(position)}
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
  sizeComposer()
  $('#send').disabled=locked() || !input.value.trim()
}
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
  item.phase=result?.failed?'failed':session?.state||'complete'
  item.detail=session?.detail||''
  item.assigned=session?.target
  if(session?.agent) {
    // Older completed summaries omit files and all but the final step.
    if(!item.agent || !item.received || ['queued','running','waiting'].includes(item.phase)) item.agent=transcriptAgent(session.agent)
    // A provider may finalize usage after Pause or Stop. Merge only these
    // fields so a compact summary cannot erase the full trace or files.
    else{
      if(typeof session.agent.resume==='boolean') item.agent.resume=session.agent.resume
      if(session.agent.usage) item.agent.usage=session.agent.usage
    }
  }
  item.jobId=session?.jobId||result?.job?.id
  item.goalId=session?.goalId||result?.goal?.id
  if(result){
    item.received=true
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
    item.detail='This turn is unavailable. Check the dashboard before trying again.'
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
    session.jobId && item.jobId!==session.jobId || session.goalId && item.goalId!==session.goalId ||
    item.agent && typeof session.agent?.resume==='boolean' && item.agent.resume!==session.agent.resume ||
    item.agent && session.agent?.usage && JSON.stringify(item.agent.usage)!==JSON.stringify(session.agent.usage) ||
    (!item.received || ['queued','running','waiting'].includes(session.state)) && JSON.stringify(item.agent)!==JSON.stringify(transcriptAgent(session.agent))
}
function syncTurns(sessions){
  let changed=false
  const summaries=new Map(sessions.map(s=>[s.chatId,s]))
  const known=new Set(historyList.map(c=>c.id))
  for(const s of sessions){
    if(s.scheduleId || !['running','queued','waiting'].includes(s.state) || known.has(s.chatId)) continue
    // The local transcript may have been erased while the coordinator was busy.
    known.add(s.chatId)
    historyList.push({id:s.chatId,title:'Background task',target:s.requestedTarget||s.target,agentMode:!!s.agent,items:[]})
    changed=true
  }
  for(const chat of historyList){
    if(submitting.has(chat)) continue
    const session=summaries.get(chat.id)
    let item=session && chat.items.findLast(msg=>msg.turnId===session.turnId)
    if(session && !session.scheduleId && !item && ['running','queued','waiting'].includes(session.state)){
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
  statusRequests.delete(item)
  submitting.add(chat)
  renderControls()
  handoff?.sync()
  try{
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
function continueAgent(id){
  if(!resumeHistory()) return
  const resume=checkpoint(),chat=current,last=current?.items.at(-1)
  if(!resume || resume.turnId!==id) return toast('Check the latest result before continuing.')
  const original=last.text,receipt=last.reply,owner=scopeOf(state)
  // Keep any unsent composer text, selection and destination independent.
  modal('Continue Agent task',`<p id="resume-scope">Continue in this chat on ${deviceName(resume.target)} with ${esc(state.agent.name)}${state.agent.external?' · External':''}. Send starts a new turn using verified results and current tool permissions.</p>
    <label for="resume-prompt">Follow-up instructions</label>
    <textarea id="resume-prompt" rows="4" maxlength="2000" aria-describedby="resume-scope" dir="auto">Continue the task from the verified results. Finish the remaining work.</textarea>
    <div class="row"><button class="btn primary" id="resume-send" type="button">Send</button>${button('close','Cancel')}</div>`)
  const prompt=$('#resume-prompt'),send=$('#resume-send')
  let checking=false
  const valid=()=>{
    if(validateResume!==valid || !dialog.open || !send.isConnected) return false
    if(owner!==scopeOf(state) || !historyList.includes(chat)){
      close(false)
      $('#modal').replaceChildren()
      toast('This chat is no longer available here.')
      return false
    }
    const next=checkpoint()
    if(chat===current && last===current.items.at(-1) && original===last.text && receipt===last.reply &&
      next?.turnId===id && next.target===resume.target && next.scope===resume.scope) return true
    validateResume=null
    send.disabled=true
    send.textContent='Send'
    prompt.readOnly=true
    $('#modal-error').textContent=online?'The chat, machine or Agent settings changed. Close and review the latest result.':
      'Disconnected. Reconnect and reopen the latest result to continue.'
    return false
  }
  validateResume=valid
  prompt.oninput=()=>{if(!checking && valid()) send.disabled=!prompt.value.trim()}
  prompt.focus()
  prompt.select()
  send.onclick=async()=>{
    if(checking || !valid()) return
    const message=prompt.value.trim()
    if(!message) return
    checking=true
    prompt.readOnly=true
    send.disabled=true
    send.textContent='Checking…'
    // A restart, a new turn in another window or Cancel during this read
    // invalidates this review. Only this explicit click may start a new turn.
    await refresh(true)
    if(!valid() || !resumeHistory() || !valid()) return
    close()
    ask(message,true,resume).catch(e=>toast(e.message))
  }
}
async function ask(message,fromComposer=false,resume=null){
  const text=message.trim()
  if(!text) return
  const destination=resume?.target||target
  if((!resume && input.dataset.reviewTarget) || !targetDevice(destination)) return toast('Choose a destination before sending this draft.')
  const share=state.assistance?.session
  if(fromComposer && !resume && share?.hosting===false && share.target===target && /^(?:agent|control mac)\s*:/i.test(text)){
    try{
      const message=await assist.chat(text)
      if(message) toast(message)
      if(input.value.trim()===text && assist.reviewing){input.value='';adjust()}
    }catch(error){toast(error.message)}
    return
  }
  if(assist.taskActive && (!current || view!=='chat')) return toast('End the app task before starting a chat.')
  // Only a message the user submits in this composer may replace its active task.
  if(visibleTurn() && !fromComposer) navigate('new')
  if(locked()) return
  const prior=visibleTurn()
  const explicitAgent=fromComposer && /^agent:\s*\S/i.test(text)
  if(explicitAgent && !state.agent?.enabled) return toast('Agent is unavailable. Check Agent settings before sending.')
  const useAgent=!!resume || fromComposer && (agentMode() || explicitAgent)
  if(!prior && !useAgent && /^(?:goal|routine|plan actions):\s*./i.test(text)) {
    const kind=text.split(':')[0].toLowerCase()
    const selection=kind==='goal'?'write':kind==='routine'?'routine':'suggest'
    if(selection!=='routine' && !withAI()) return toast('Choose an AI model in Settings or try a routine.')
    goalForm(text.slice(text.indexOf(':')+1).trim(),selection)
    return
  }
  if(!current || view!=='chat') {
    current={id:crypto.randomUUID(),title:text.split('\n')[0].slice(0,72),agentMode:useAgent,items:[]}
    agentDraft=false
    historyList.unshift(current)
  }
  const chat=current,item={text,target:destination,turnId:crypto.randomUUID(),phase:'sending'}
  if(useAgent && !resume) chat.agentMode=true
  const context=chat.items.slice(-3).filter(m=>m.text).map(m=>'Human: '+m.text+(m.reply?'\nLuma: '+m.reply:'')).join('\n').slice(-1300).replace(/^[\uDC00-\uDFFF]/,'')
  if(prior) statusRequests.delete(prior)
  chat.target=target
  chat.items.push(item)
  changedTurn(chat,item)
  submitting.add(chat)
  if(!resume) input.value=''
  adjust()
  navigate('chat')
  persist()
  try {
    const result=await api('ask',{text,target:item.target,context,chatId:chat.id,turnId:item.turnId,advise:true,background:true,
      ...(useAgent?{agent:true}:{}),...(resume?{resumeTurnId:resume.turnId,agentRevision:resume.revision}:{}),
      steer:!!prior,...(prior?{previousTurnId:prior.turnId}:{})})
    if(!receiveTurn(chat,item,result.session,result.background?null:result)) throw Error('Session changed.')
    if(prior){
      changedTurn(chat,prior)
      prior.phase='stopped'
      prior.detail='Stopped for your new instructions. Actions already running can still finish.'
      // The new turn replaces the previous summary. Read its final steps by
      // turn ID so a withdrawn proposal never looks like it's still running.
      prior.received=!prior.agent
    }
  }catch(error){
    changedTurn(chat,item)
    if(error.status && error.status<500){
      item.phase='failed'
      item.received=true
      item.reply=error.message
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
  if(workspacePanel || invite?.workspace || picker || validateResume || outboundReview || agent.hasFilesOpen() || $('#schedule-agent[data-chat]')) close(false)
})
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
  if(!dialog.open) dialog.showModal()
}
function close(sync=true){
  if($('#sync-ticket')) $('#sync-ticket').value=''
  workspacePanel=null
  if($('#workspace-signin') || $('#sync-panel')) $('#modal').replaceChildren()
  noteRemoval=undefined
  const review=outboundReview,fromSchedule=dialog.open && !!$('#schedule-agent[data-chat]')
  outboundReview=null
  validateResume=null
  clearPicker()
  agent.releaseFiles()
  if(sync && overlays.includes(parsePage(location.pathname)?.screen))
    writeRoute(screenPath(view==='chat'?'home':view),true,view==='chat'?{chat:current?.id}:null)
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
function actionPalette(){
  const device=targetDevice(target)
  if(!device) return
  const entries=device.capabilities.map(key=>({
    title:actions[key][2],detail:actions[key][4],symbol:tile(key),
    run:()=>quick(key)
  }))
  const canListSessions=()=>{
    const d=targetDevice(target)
    return online && !input.dataset.reviewTarget && state.self==='mac' && target===state.self &&
      state.account?.id==='owner' && state.account.role==='owner' && d?.online && !d.shared && d.accountId==='owner' &&
      state.pool?.coordinatorId===target && ['macos','linux'].includes(d.platform)
  }
  if(canListSessions()){
    const scope=scopeOf(state),title='List tmux sessions'
    entries.splice(2,0,{title,detail:'Check counts in chat · Show names on request',
      symbol:`<span class="tile blue">${icon('Monitor')}</span>`,run:()=>{
        if(!canListSessions() || scope!==scopeOf(state)) return toast('Check the selected coordinator and try again.')
        const away=!['home','chat'].includes(view)
        const saved=away && drafts.get(homeDraft)
        if(input.value || saved?.value) return toast('Finish your draft before adding this check.')
        if(visibleTurn() || locked()) return toast('Finish this task or open a new chat first.')
        if(saved && (saved.review || saved.target!==target)) return toast('Select the coordinator in chat first.')
        if(away) navigate('home')
        input.value=title
        adjust()
        focusComposer()
      }})
  }
  const extra=(title,key,detail,run)=>entries.push({title,detail,symbol:`<span class="tile teal">${icon(key)}</span>`,run})
  extra('New goal','ListChecks','Preview a plan',()=>goalForm())
  if(withAI()) extra('Plan actions with AI','Sparkles','Turn a request into editable steps',()=>goalForm('','suggest'))
  extra('Clipboard history','Clipboard','Search shared clips',()=>{navigate('clipboard');$('#search')?.focus()})
  extra('Saved destinations','Settings','Always use a specific machine for an action',()=>command('dest-edit'))
  extra('Schedules','CalendarClock','Set up recurring work',()=>navigate('schedules'))
  extra('Install on another device','Download','Download apps and copy AI setup prompts',()=>command('link-access'))
  extra('Set up Tailscale','ShieldCheck','Copy instructions and an AI installation prompt',()=>command('link-guide'))
  extra('Join another coordinator','Link2','Manage a linked machine',()=>command('link-mac'))
  extra('Accounts','UsersRound','Link or share a device',()=>navigate('accounts'))
  extra('Machine pool','Layers3','Capacity and machine choices',()=>navigate('pool'))
  extra('Usage','Sparkles','AI tokens and costs by chat',()=>navigate('usage'))
  if(state.agent) extra('Agent settings','Layers3','Models by feature, skills and connectors',()=>agent.command('agent-setup'))
  extra('AI settings','Settings','Manual AI provider settings',settings)
  extra('Dashboard','History','Check devices and approvals',()=>navigate('activity'))
  extra('New chat','SquarePen','Start fresh',()=>navigate('new'))
  if(device.capabilities.includes('launch')){
    const apps=installed(device)
    for(const name of apps) extra('Open '+name,'AppWindow',device.name,()=>ask('Open '+name))
  }
  for(const d of state.devices) extra('Use '+d.name,d.platform==='macos'?'Laptop':'Monitor',d.online?'Online':'Offline',()=>command('select',d.id))
  for(const [key,name] of [['5','Short break'],['25','Focus session'],['45','Deep work']]) {
    if(device.capabilities.includes('timer')) extra(name,'Timer',key+' minutes',()=>ask('Set a '+key+' minute timer'))
  }
  modal('Quick actions',`<input aria-label="Search actions" autocomplete="off" class="search" id="palette" placeholder="Search actions, apps and devices…">
    <div id="matches" role="listbox" aria-label="Actions"></div>
    <div class="meta row">${deviceIcon(device)}${deviceName(target)}<span class="flex"></span><kbd>↑ ↓</kbd> Navigate <kbd>↵</kbd> Select</div>`)
  const box=$('#palette'),list=$('#matches')
  let items=[],index=0
  function fill(){
    const query=box.value.toLowerCase().trim()
    items=entries.filter(item=>query.split(/\s+/).every(q=>(item.title+' '+item.detail).toLowerCase().includes(q)))
    index=0
    list.innerHTML=items.map((item,i)=>`<button type="button" tabindex="-1" role="option" aria-selected="${i===0}" id="result-${i}" data-search-index="${i}">${item.symbol}<span>${esc(item.title)}<small>${esc(item.detail)}</small></span>${icon('ArrowUpRight')}</button>`).join('')||'<p class="meta">No matches. Try “timer” or “clipboard”.</p>'
    list.scrollTop=0
    box.setAttribute('aria-activedescendant','result-0')
  }
  function select(i){
    const item=items[i]
    if(!item) return
    close()
    Promise.resolve(item.run()).catch(e=>toast(e.message))
  }
  list.onclick=e=>{
    const option=e.target.closest('[data-search-index]')
    if(option) select(+option.dataset.searchIndex)
  }
  box.oninput=fill
  box.onkeydown=e=>{
    if(e.isComposing) return
    if(e.key==='Enter') {e.preventDefault();select(index)}
    else if(items.length && ['ArrowDown','ArrowUp'].includes(e.key)){
      e.preventDefault()
      list.children[index].setAttribute('aria-selected','false')
      index=(index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length
      const active=list.children[index]
      active.setAttribute('aria-selected','true')
      active.scrollIntoView({block:'nearest'})
      box.setAttribute('aria-activedescendant',active.id)
    }
  }
  fill()
  box.focus()
}
function settings(){
  modal('Settings',`${agent.settingsEntry()}
    <section class="model-settings" aria-label="AI settings"></section>
    ${handlers?.lumaPermissions?`<button class="agent-settings permissions-entry" data-do="mac-permissions">${icon('ShieldCheck')}<span>Mac permissions<small>Review access for this Mac and choose what to allow</small></span>${icon('ChevronRight')}</button>`:''}
    <div class="profile-fields"><div>
    <label for="name">Your first name</label><input id="name" maxlength="40" value="${esc(state.profile.name)}"></div>
    <div><label for="appearance">Appearance</label>
    <select id="appearance">${[['system','Use system setting'],['light','Light'],['dark','Dark']].map(([id,title])=>`<option value="${id}" ${localStorage.getItem('appearance')===id?'selected':''}>${title}</option>`).join('')}</select></div></div>
    <label class="toggle"><input type="checkbox" id="character" ${localStorage.getItem('plain')==='true'?'':'checked'}>Animated character</label>
    <div class="row save-preferences">${button('save-settings','Save settings','primary')}${button('clip-settings','Clipboard sync')}</div>
    <details class="local-history"><summary>Local history</summary>
      <p class="meta">Clearing history removes this browser’s chats and the coordinator’s finished requests. Goals, notes, timers, shared clips and separate web workspace chats stay.</p>
      ${button('clear-history','Clear history','danger')}</details>`)
  $('#modal .modal-body').append($('#settings-help').content.cloneNode(true))
  picker=modelPicker({root:$('.model-settings'),api,dialog,icon,state:()=>state,refresh})
}
async function saveSettings(){
  const active=picker,name=$('#name').value.trim()
  const plain=String(!$('#character').checked),appearance=$('#appearance').value
  if(/[\p{C}]/u.test(name)) throw new Error('Please use a name without control characters.')
  const changes=await active?.save()
  if(!changes) return
  await api('edit',{kind:'profile',name,...changes})
  localStorage.setItem('plain',plain)
  localStorage.setItem('appearance',appearance)
  window.dispatchEvent(new Event('lumaTheme'))
  await refresh(true)
  if(active===picker && dialog.open) close()
}
function clipSettings(){
  modal('Clipboard sync',`<p>Share text, images and files with devices on ${esc(state.account.name)}. Native apps need a direct connection and sync enabled.</p>
    <p class="meta">Authorized web workspaces on this account can also view, copy and download your shared clips over Luma sync, including automatic captures.</p>
    <label class="toggle"><input type="checkbox" id="enabled" ${state.clipSync?'checked':''}>Enable shared clipboard</label>
    <div id="clip-policy"></div>
    ${handlers?.lumaClipboard?`<label class="toggle"><input type="checkbox" id="automatic" ${state.profile.autoClip?'checked':''} ${state.clipSync?'':'disabled'}>Automatically share new text copies</label>
    <p class="meta">New plain text copies are shared while Luma is open. Sensitive text filters can miss secrets.</p>
    <label class="toggle"><input type="checkbox" id="automatic-media" ${state.profile.autoMedia?'checked':''} ${state.clipSync?'':'disabled'}>Automatically share copied images and files</label>
    <p class="meta">Uploads the full contents of new images and files you copy, up to 32 MiB each. This can include confidential documents. Leave off to choose each file.</p>`:
    '<p class="meta">Paste to share manually here. Luma.app on Mac also supports optional automatic capture.</p>'}
    <p class="meta">Turning off sync hides this device’s clips from the web workspace. Existing clips stay on the coordinator until deleted or expired.</p>
    <div class="row">${button('save-clips','Save','primary')}${state.clipSync?button('clear-clips','Clear shared clips','danger'):''}</div>`)
  media.settings($('#enabled'),true)
}
function goalForm(brief='',mode='',destination=target,forSchedule=false){
  const ai=state.canThink && (state.intelligence?.enabled ?? state.profile.intelligence)
  modal(forSchedule?'Plan a scheduled task':'New goal',`<input type="hidden" id="for-schedule" value="${forSchedule?'yes':'no'}"><label for="mode">Workflow</label>
    <select id="mode">${ai?'<option value="write">Write, review and revise with AI</option><option value="suggest">Plan actions with AI</option>':''}<option value="routine">Run actions in sequence</option></select>
    <div id="brief-prompt"></div>
    <label for="brief">Your brief</label><textarea rows="5" id="brief" maxlength="1500"></textarea>
    <div class="row">${button('create-goal','Preview steps','primary')}</div>`)
  const update=()=>{
    const write=$('#mode').value==='write'
    const suggest=$('#mode').value==='suggest'
    $('#modal [data-do="create-goal"]').textContent=suggest?'Suggest actions':'Preview steps'
    $('#brief-prompt').innerHTML=write?
      '<p class="meta">Luma will draft, critique, revise and save a draft on this machine. Check facts before using it.</p>':
      `<label for="goal-device">Destination</label><select id="goal-device">${machines(state).map(d=>`<option value="${d.id}" ${destination===d.id?'selected':''}>${esc(d.name)}</option>`).join('')}</select>
        <p class="meta">${suggest?'Describe what you want to do. You can edit the suggestions before approving anything.':'Use one command per line. Add “Wait 10 minutes” between actions to pause and resume.'}</p>`
    $('#brief').placeholder=write?'Draft a friendly invite for a Saturday picnic at 11 am. Include what to bring.':suggest?'Prepare for 20 minutes of focus. Set the volume to 20%, open Notes and start a timer.':'Note start a focus session\nSet a 25 minute timer'
  }
  if(mode && (ai || mode==='routine')) $('#mode').value=mode
  $('#brief').value=brief.slice(0,1500)
  $('#mode').onchange=update
  update()
  $('#brief').focus()
}
const workspaceURL='https://luma.kaikoh.io/workspace'
const workspaceLink=(label,fragment='')=>`<a id="workspace-signin" href="${esc(workspaceURL+fragment)}" target="_blank" rel="noopener noreferrer" class="btn">${label}${icon('ArrowUpRight')}</a>`
const accountChoice=id=>`<label for="pair-account">Who is this for?</label>
  <select id="pair-account" aria-describedby="pair-access">${state.accounts.map(a=>`<option value="${esc(a.id)}" ${a.id===id?'selected':''}>${esc(a.name)} · ${a.role==='owner'?'Owner':'Member'}</option>`).join('')}</select>
  <p id="pair-access" role="status"></p>`
const pairAccount=id=>state.accounts.find(a=>a.id===id)
const pairScope=a=>a && JSON.stringify([scopeOf(state),a.id,a.role,a.name])
let workspacePanel
const workspaceIdentity=()=>JSON.stringify([scopeOf(state),state.cloud?.machineId,state.cloud?.email])
const canPairWorkspace=()=>online && ownerRow({}) && state.cloud?.signedIn===true && state.cloud.enabled && !state.cloud.paired
function signInFailure(message){
  const root=$('#sync-signin')
  if(!root || !workspacePanel) return
  delete workspacePanel.deadline
  root.innerHTML='<p role="status"></p>'+button('cloud-sign-in','Sign in again','primary')
  root.firstElementChild.textContent=message
}
// The existing authenticated state poll drives this sheet. Only explicit
// button presses issue challenges or invitations. Neither enters storage.
function updateSyncPanel(){
  const live=state.cloud,panel=workspacePanel
  if(invite && invite.scope!==pairScope(pairAccount(invite.accountId))){
    close()
    return toast('Pool membership changed. Choose who to pair again.')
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
  if(live.signedIn!==panel.signedIn || live.paired!==panel.paired || live.machineId!==panel.machineId ||
     live.enabled!==panel.enabled || live.email!==panel.email){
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
  const join=`<div class="sync-join"><div><b>Joining another pool?</b>
    <p>Use an invitation from the computer that manages it.</p></div>
    ${button('link-mac',state.linkedMac?'Linked coordinator':'Join another pool')}</div>`
  const fallback=connected?'':`<details id="sync-fallback"><summary>Use a one-time coordinator code</summary>
    <p>Choose <b>Connect coordinator</b> in your signed-in web workspace, then <b>Copy private code</b>.</p>
    <label for="sync-ticket">One-time coordinator code</label>
    <input type="password" id="sync-ticket" placeholder="luma://sync?…" maxlength="90" autocomplete="off" spellcheck="false" aria-describedby="sync-hint">
    <p id="sync-hint">Paste the code here within five minutes. Pairing is a separate step.</p>
    <div class="row">${button('cloud-enable','Connect','primary')}${button('cloud-copy','Copy website link')}</div></details>`
  const signIn=`<p>${live.paired?'Sign in with your linked account to manage this computer.':'Use Google, email or a passkey in your browser. You choose when to pair this workspace.'}</p>
    <div id="sync-signin">${start?'<p role="status">Getting a matching code…</p>':
      button('cloud-sign-in','Sign in','primary')}</div>${fallback}`
  const pairedView=`<p>Your web workspace is paired. Keep Luma running on this computer to use it from your browser.</p>
    <div class="row">${workspaceLink('Open workspace')}${button('pair','Pair a device or member')}</div>`
  const pair=`<h3>Connect your chats</h3>
    <p>Pairing gives your signed-in workspace owner access to this pool, including shared clipboard history. Confirm in your browser.</p>
    <div class="row">${button('cloud-pair-workspace','Pair this workspace','primary')}${button('pair','Pair a device or member')}</div>`
  const unavailable='<p>This registration expired or belongs to another portal. Disconnect it to set up Luma sync again.</p>'
  modal(signedIn?'Luma sync':'Sign in to Luma',`<div id="sync-panel" class="sync-setup">
    ${identity}${!signedIn?signIn:!live.enabled?unavailable:live.paired?pairedView:pair}
    ${!signedIn && live.enabled?`<div class="row">${button('pair','Pair a device or member')}</div>`:''}
    <details><summary>How Luma sync works</summary>
      <p>Keep codes and links private. The portal relays encrypted tasks and sees connection times, IP addresses and message sizes. Keep this computer online. Your coordinator stays linked until you disconnect.</p>
      <p>On a new Mac, shared clipboard history can start with future text, image and file copies. Review Clipboard settings first if needed.</p></details>
    ${join}
    ${connected || signedIn?'<div class="row">'+button('cloud-off','Disconnect sync','danger')+'</div>':''}</div>`)
  const {paired,enabled,machineId,email}=live
  workspacePanel={scope:scopeOf(state),signedIn:live.signedIn,paired,enabled,machineId,email}
  const field=$('#sync-ticket')
  if(field) field.onkeydown=event=>{
    if(event.key==='Enter' && !event.isComposing) $('#modal [data-do=cloud-enable]').click()
  }
}
async function signIn(){
  if(!online || !ownerRow({}) || !state.cloud) return toast('Reconnect to your coordinator and try again.')
  if(state.cloud.signedIn===true) return syncPanel()
  syncPanel(true)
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
function pairForm(accountId=state.account.id){
  if(!pairAccount(accountId)) return toast('This membership is no longer available. Check Accounts.')
  const hosts=state.addresses
  const selected=hosts.find(h=>h.kind==='lan')?.host || state.network || hosts.find(h=>h.kind==='tailscale')?.host
  modal('Pair a device',`<div class="sync-setup">
    ${accountChoice(accountId)}
    <div class="row">${button('people-add',icon('Plus')+'Add pool member')}</div>
    <hr><h3>Luma sync</h3>
    <p>Connect across networks. Web workspaces can read clips and files shared with the selected account. Screen access needs separate approval.</p>
    <div class="row">${state.cloud?.enabled?button('cloud-browser','Pair web workspace','primary')+button('cloud-app','Pair app'):''}${button('cloud-info',state.cloud?.enabled?'Manage sync':'Set up Luma sync')}</div>
    <hr>${hosts.length?`<label for="address">Direct connection · Same private network</label>
    <select id="address">${hosts.map(h=>`<option value="${esc(h.host)}" ${h.host===selected?'selected':''}>${esc(h.name)} · ${esc(h.host)}</option>`).join('')}</select>
    <p>New desktop pairs start with shared clipboard history on. Supported Mac and Windows apps can share future copies, including images and files. Protected copies are skipped. Sensitive information can still be shared. Existing opt-outs stay off. Manage in Clipboard.</p>
    <div class="row">${button('invite','Create pairing code',state.cloud?.enabled?'':'primary')}</div>`:'<p>No direct network available.</p>'}
    ${state.webOrigin?'<div class="row">'+button('link-browser','Link browser')+'</div>':''}
    <hr><div class="row">${button('link-access',icon('Download')+'Get the apps')}${button('link-mac',state.linkedMac?'Linked coordinator':'Join another coordinator')}</div></div>`)
  const choice=$('#pair-account')
  const describe=()=>{
    const account=pairAccount(choice.value)
    $('#pair-access').textContent=!account?'Membership changed. Reopen Accounts.':account.role==='owner'?
      'Owner access is for your own devices and sign-in. For someone else, choose or add a pool member.':
      account.name+' joins as a member with their own sign-in and clipboard. They can use only their machines and the access you share in Accounts.'
  }
  choice.onchange=describe
  describe()
}
async function createInvite(browser=false,cloud=false,owner=false){
  const choice=owner?$('#sync-panel'):$('#pair-account')
  if(!choice || owner && !canPairWorkspace()) return toast('Reopen Luma sync to review this workspace.')
  const accountId=owner?'owner':choice.value
  const account=pairAccount(accountId),scope=pairScope(account)
  if(!scope || !online || !ownerRow({})) throw Error('Check the connection and choose a current pool member.')
  const workspace=owner && workspaceIdentity()
  const ids=state.managedDevices.map(d=>d.id)
  const info=cloud?await api('invite',{accountId,cloud,browser}):browser?await api('browser/invite',{accountId}):await api('invite',{host:$('#address').value,accountId})
  if(!dialog.open || !choice.isConnected || scope!==pairScope(pairAccount(accountId)) ||
     (owner?(!canPairWorkspace() || workspaceIdentity()!==workspace):choice.value!==accountId)){
    if(!invite) await api('invite/cancel',{})
    return
  }
  invite={...info,ids,accountId,workspace,scope}
  if(owner){
    const prefix='luma://pair?url='+encodeURIComponent(new URL(workspaceURL).origin)+'&pin='
    if(typeof info.link!=='string' || !info.link.startsWith(prefix) || !/^[a-f0-9]{64}&code=[A-Za-z0-9_-]{43}$/.test(info.link.slice(prefix.length)) ||
       !Number.isSafeInteger(info.expires) || info.expires<=Date.now()){
      invite=null
      await api('invite/cancel',{})
      throw Error('Couldn’t verify this invitation. Check your workspace and try again.')
    }
    modal('Pair this workspace',`<div class="sync-setup" id="invitation">
      <h3>Finish in your browser</h3><p>Check the signed-in account and confirm <b>Pair this workspace</b>. Your workspace will have owner access to this pool.</p>
      <p>Private link · Expires in <time data-deadline="${info.expires}"></time></p>
      <div class="row">${workspaceLink('Open workspace','#pair='+encodeURIComponent(info.link))}</div>
      <details><summary>Pair manually</summary>
        <p>Paste this private link under <b>Link a machine pool</b> in your signed-in workspace.</p>
        <div class="row">${button('copy-invite',icon('Copy')+'Copy pairing link')}</div></details></div>`)
    updateTimers()
    $('#workspace-signin').focus()
    return
  }
  const member=account.role==='member',name=esc(account.name)
  const access=member?`Share this one-use invitation privately with <b>${name}</b>. They join as a member without owner rights.`:
    `This invitation grants <b>owner access</b> as ${name}. Use it only for your own devices. Keep it private.`
  const instructions=member?
    `${name} signs in with their own web account, pastes the link under <b>Link a machine pool</b> and chooses <b>Link pool</b>.`:
    'In your browser, paste the link under <b>Link a machine pool</b>, then choose <b>Link pool</b>.'
  modal(cloud&&browser?'Link web workspace':browser?'Sign in to this browser':'Scan with your device',`<div class="center" id="invitation"><p>${access}</p>
    <img class="qr" alt="One-time pairing QR code" src="${info.qr}">
    <p>Expires in <time data-deadline="${info.expires}"></time></p><br>
    ${button('copy-invite',icon('Copy')+'Copy pairing link','primary')}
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
    el.focus()
    el.select()
    const ok=document.execCommand('copy')
    el.remove()
    if(!ok) throw new Error('Copy failed. Allow clipboard access first.')
  }
  if(!valid()) return
  if(dialog.open) {$('#modal-error').textContent='Copied';$('#modal-error').classList.add('copy-ok')}
  else toast('Copied')
}
function quick(key){
  if(key==='goal') return goalForm()
  const d=targetDevice(target)
  if(key==='browse' && catalogFor(d)?.browsers.length) return modal('Open in a browser',`<div class="choices">${catalogFor(d).browsers.map(b=>`<button data-do="draft-browser" data-id="${esc(b)}">${icon('Globe')}${esc(b)}${icon('ArrowUpRight')}</button>`).join('')}</div>`)
  const list=key==='timer'?['5 minutes','15 minutes','25 minutes','1 hour']:
    key==='launch'?installed(d):[]
  if(list.length) return modal(actions[key][2],`<p>On ${deviceName(target)}</p><div class="choices">${list.map(name=>
    `<button data-do="preset" data-id="${key==='timer'?'Set a timer for ':'Open '}${esc(name)}">${tile(key)}${esc(name)}${icon('ArrowUpRight')}</button>`).join('')}</div>
    ${button('draft','Type a different request','',key)}`)
  draft(key)
}
function draft(key){
  close()
  if(!['home','chat'].includes(view)) navigate('new')
  input.value=actions[key][3]
  input.focus()
  adjust()
}
async function command(action,id='',checkpointId,pointer=false){
  if(action==='review-outbound') return reviewOutbound(id)
  if(action==='continue-agent') return continueAgent(id)
  if(action==='agent-toggle'){
    if(!state.agent?.enabled) return agent.command('agent-setup')
    const next=!agentMode()
    if(view==='chat' && current){current.agentMode=next;persist()}
    else agentDraft=next
    agent.command('agent-dismiss')
    renderControls()
    focusComposer()
    return
  }
  if(action.startsWith('agent-')) return agent.command(action,id)
  for(const [screen,key] of sheets) if(key===action || (screen==='pair' && action==='people-pair')) writeRoute(screenPath(screen))
  if(action==='assist-request' && handoffRequest()?.device) return toast('Review this step in chat to request a screen.')
  if(action.startsWith('assist-')) return assist.command(action,id)
  if(action.startsWith('dest-')) return destinationCommand(action,id)
  if(action==='link-browser'){
    const selected=$('#dialog[open] #pair-account')?.value || id
    if(selected && !pairAccount(selected)) throw Error('This membership is no longer available. Check Accounts.')
    return connections.command(action,selected)
  }
  if(action.startsWith('link-')) return connections.command(action,id)
  if(action==='cloud-app'||action==='cloud-browser') return createInvite(action==='cloud-browser',true)
  if(action==='cloud-sign-in') return signIn()
  if(action==='cloud-pair-workspace') return createInvite(true,true,true)
  if(action==='cloud-info') return syncPanel()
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
    if(op==='retry') return confirmModal('Retry this step?','Check the receiving device first. An action with a missing receipt may have already run.','retry-confirm','Retry',id)
    if(op==='remove') return confirmModal('Remove this goal?','The plan and drafts will be removed. Saved notes and action receipts stay.','remove-confirm','Remove',id)
    const goal=state.goals.find(g=>g.id===id)
    const autoRun=op==='start' && (goal && localRunMode(goal,state.unattended)==='simple' || !!$('#approve-'+id)?.checked)
    await post('goals',{op,id,autoRun})
    if(op==='accept') celebrate()
    return
  }
  switch(action){
    case 'pause-turn':await interruptTurn(id,'pause');break
    case 'stop-turn':await interruptTurn(id,'stop');break
    case 'advanced-screen':return openScreenControls(id)
    case 'advanced': case 'pool': case 'usage': case 'accounts': case 'schedules': case 'new': case 'activity': case 'goals': case 'notes': case 'clipboard': case 'chat':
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
      $('#app').classList.toggle(matchMedia('(max-width:760px)').matches?'nav-open':'folded');break
    case 'close':close();break
    case 'target': {
      const menu=$('#target-menu')
      menu.hidden=!menu.hidden
      $('#target').setAttribute('aria-expanded',String(!menu.hidden))
      if(!menu.hidden) menu.querySelector('button')?.focus()
      else focusComposer()
      break
    }
    case 'target-list':
      modal('Devices','<div class="choices">'+machines(state).map(d=>
        `<button data-do="device" data-id="${d.id}">${deviceIcon(d)}${esc(d.name)}${presence(d)}</button>`).join('')+'</div>'+button('pair','Pair device'));break
    case 'device': {
      const d=targetDevice(id)
      modal(deviceName(id),`<p>${d.online?'Online':'Offline'} · ${esc(d.platform)}</p><strong>Available actions</strong>
        <p>${d.capabilities.map(k=>actions[k]?.[2]).join(' · ')}</p>
        <div class="row">${button('select','Send a request','primary',id)}${d.shared?'':button('people-grant','Share device','','/'+id)}${id==='mac'?button('pair','Pair a device'):d.shared?'':button('disconnect','Unpair','danger',id)}</div>`)
      break
    }
    case 'select':
      if(state.assistance?.session?.hosting===false && state.assistance.session.target!==id) return toast('Stop screen control before switching machines.')
      if(!targetDevice(id)) throw new Error('Device no longer available.')
      delete input.dataset.reviewTarget
      target=id
      if(view==='chat' && current){current.target=id;persist()}
      close()
      $('#app').classList.remove('nav-open')
      if(!['chat','home'].includes(view)) navigate('new')
      render()
      focusComposer()
      break
    case 'disconnect':confirmModal('Unpair device?','Future requests and clipboard sync will stop. Existing data on the other device stays there.','unpair','Unpair',id);break
    case 'unpair':await post('unpair',{id});close();break
    case 'pair':pairForm();break
    case 'invite':await createInvite();break
    case 'copy-invite':await copy(invite?.link);break
    case 'mac-full-control':
    case 'mac-permissions':
      if(handlers?.lumaPermissions){close();handlers.lumaPermissions.postMessage(action==='mac-full-control'?'fullControl':'open')}
      break
    case 'settings':settings();break
    case 'save-settings':await saveSettings();break
    case 'clear-history':confirmModal('Clear local history?','This removes local chats, their Agent files and finished receipts. Active tasks keep running and remain available to stop.','erase','Clear history');break
    case 'erase':
      await post('edit',{kind:'history'})
      historyList=[];current=null;drafts.clear();persist(true);syncTurns(state.chatSessions||[]);close();navigate('new');break
    case 'actions':actionPalette();break
    case 'quick':
      if(view==='notes') target='mac'
      quick(id);break
    case 'draft-browser':draft('browse');input.value='Open '+id+' and go to ';adjust();break
    case 'draft':draft(id);break
    case 'preset':close();await ask(id);break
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
      const body=media.changes(),auto=$('#automatic')?.checked,autoMedia=$('#automatic-media')?.checked
      if(body.retentionDays!==undefined){
        if(auto!==undefined) Object.assign(body,{auto:body.enabled && auto,autoMedia:body.enabled && autoMedia})
        await api('clipboard',body)
      }else{
        await api('clipboard',body)
        if(body.enabled && auto!==undefined) await api('clipboard',{auto})
        if(body.enabled && autoMedia!==undefined) await api('clipboard',{autoMedia})
      }
      close();await refresh(true);navigate('clipboard');break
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
      goalForm('Summarize the following text and list any next steps.\n\n'+value,'write')
      if(value.length>1430) toast('Only the beginning fits in the brief. Review it before continuing.')
      break
    }
    case 'retarget':{
      const [gid,n]=id.split('/')
      const step=state.goals.find(g=>g.id===gid)?.steps[+n]
      if(!step) return
      modal('Choose where to run this step','<p>'+esc(step.title)+'</p><div class="choices">'+state.devices.filter(d=>d.capabilities.includes(step.action)).map(d=>
        `<button data-do="change-step" data-id="${id}/${d.id}">${deviceIcon(d)}${esc(d.name)}${presence(d)}</button>`).join('')+'</div>')
      break
    }
    case 'change-step':{
      const [goalId,index,dst]=id.split('/')
      await post('goals',{op:'retarget',id:goalId,index:Number(index),target:dst})
      close();break
    }
    case 'repeat':{
      const g=state.goals.find(g=>g.id===id)
      if(g) goalForm(g.brief,g.mode,g.target)
      break
    }
    case 'revise':
      modal('Request changes','<label for="feedback">What needs to improve?</label><textarea id="feedback" rows="4" maxlength="700"></textarea><p class="meta">Luma will review the latest draft again and update the goal’s note.</p><div class="row">'+button('revise-start','Review and revise','primary',id)+'</div>')
      $('#feedback').focus();break
    case 'revise-start':await post('goals',{op:'revise',id,brief:$('#feedback').value});close();break
    case 'final-copy':await copy(state.goals.find(g=>g.id===id)?.steps[2]?.detail);break
    case 'review-schedule':return reviewSchedule(id)
    case 'plan-time':{
      const msg=current.items[+id]
      schedules.form(msg.goalId,msg.timing)
      break
    }
    case 'goal':goalForm();break
    case 'create-goal':{
      const forSchedule=$('#for-schedule').value==='yes'
      if($('#mode').value==='suggest'){
        const dst=$('#goal-device').value
        const btn=$('#modal [data-do="create-goal"]')
        btn.textContent='Planning…'
        let suggestion
        try {suggestion=await api('outline',{target:dst,brief:$('#brief').value})}
        finally {if(btn.isConnected) btn.textContent='Suggest actions'}
        if(!btn.isConnected || !dialog.open) break
        goalForm(suggestion.commands.join('\n'),'routine',dst,forSchedule)
        $('#brief-prompt').insertAdjacentHTML('beforeend','<p class="heading">Review the suggested commands. Edit anything missing or incorrect.</p>')
        if(suggestion.skipped) toast('Some suggestions were unsupported and have been left out.')
        break
      }
      const {goal}=await post('goals',{op:'create',mode:$('#mode').value,brief:$('#brief').value,target:$('#goal-device')?.value||'mac'})
      if(forSchedule) return schedules.form(goal.id)
      close();navigate('goals');break
    }
    case 'retry-confirm':case 'remove-confirm':
      await post('goals',{op:action.split('-')[0],id});close();break
  }
}
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-do]')
  if(button?.dataset.do!=='target'){
    $('#target-menu').hidden=true
    $('#target').setAttribute('aria-expanded','false')
  }
  if(!button || button.disabled) return
  const action=button.dataset.do
  const disable=!['target','sidebar','stop-turn','pause-turn'].includes(action)
  if(disable) button.disabled=true
  try {
    if(action==='chat' && button.dataset.handoff) return openWaiting(button.dataset)
    await command(action,button.dataset.id,button.dataset.checkpoint,event.detail>0)
  }
  catch(e) {toast(e.message);await refresh()}
  finally {if(disable) button.disabled=false}
})
document.addEventListener('input',e=>{
  if(e.target.id==='input') adjust()
  if(e.target.id==='search') media.search()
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
dialog.addEventListener('click',e=>{if(e.target===dialog) close()})
$('#composer').onsubmit=e=>{e.preventDefault();ask(input.value,true)}
document.addEventListener('keydown',e=>{
  if(dialog.open || e.isComposing) return
  if((e.metaKey||e.ctrlKey) && e.key==='/') {e.preventDefault();actionPalette();return}
  if(e.key==='Escape') {
    const restore=!$('#target-menu').hidden || $('#app').classList.contains('nav-open')
    $('#target-menu').hidden=true
    $('#target').setAttribute('aria-expanded','false')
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
    ask(input.value,true)
  }
})
window.addEventListener('lumaFocus',()=>{if(!handoff?.node.contains(document.activeElement)) focusComposer()})
window.addEventListener('lumaReview',()=>{close();navigate('activity')})
for(const [event,open] of [
  ['lumaHistory',()=>{navigate('clipboard');$('#search')?.focus()}],
  ['lumaSchedules',()=>navigate('schedules')],
  ['lumaActions',()=>actionPalette()]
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
const ui={state:()=>state,button,small,esc,icon,modal,confirmModal,close,post,toast,$,actions,listTitle,deviceIcon,pairForm,deviceName,navigate,when,goalForm,empty,withAI,handlers,token,refresh,dialog}
const pool=poolPanel({...ui,owner:true,api,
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
let screenChatID=crypto.randomUUID()
const assist=assistancePanel({...ui,api,owner:true,destination:()=>target,
  terminal:{
    open(s){
      if(s.id!==state.assistance?.session?.id || s.target!==target || s.id===manualShare?.id) return
      if(view!=='advanced' || advancedMachine!==s.target) navigate('advanced')
      if(view==='advanced' && advancedMachine===s.target) return pool.inspect($('[data-do="assist-terminal"]'))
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
  selected:()=>online && !input.dataset.reviewTarget && target!=='mac' && target!==state.self && !!targetDevice(target)?.online &&
    (!manualShare || state.assistance?.session?.id!==manualShare.id || manualShare.key===handoffRequest()?.key),
  machineName:()=>targetDevice(target)?.name||'Selected computer',chatId:()=>current?.id||screenChatID})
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
  thread.agentMode=true
  persist()
  agent.command('agent-dismiss')
  input.value=lead+'Summarize its main points in this chat.'
  renderControls()
  adjust()
  focusComposer({...selection(),start:lead.length,end:input.value.length,direction:'forward'})
}
const agent=agentPanel({...ui,api,copy,fileDraft,chat:()=>view==='chat'?current:null,scope:()=>scopeOf(state),online:()=>online})
const destinationCommand=destinations({...ui,api})
const connections=connectionControls({...ui,api,copy,createInvite})
const people=accountsPanel({...ui,connections}),schedules=schedulesPanel({...ui,openScheduled,ownerRow,
  scope:()=>scopeOf(state),online:()=>online}),media=mediaPanel({...ui,api})
window.addEventListener('focus',()=>refresh())
document.addEventListener('visibilitychange',()=>document.hidden?schedulePoll():refresh())
await refresh(true)
