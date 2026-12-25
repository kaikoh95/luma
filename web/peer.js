import {key,go,lost,onLost} from './local-key.js'
import {chartView,blankMarkup} from './sidebar.js'
import {poolPanel} from './pool.js'
import {parsePage,writeRoute,screenPath,ownerScreens} from './routes.js'
import {destinations,machines} from './destinations.js'
import {assistancePanel,screenFor} from './assist.js'
import {usagePage} from './metrics.js'
import {actorTotals,sessionWork} from './usage-report.js'
import icons from './icons.js'
import {mediaPanel} from './media.js'
import {agentChecks} from './agent-files.js'

const linked=!!parsePage(location.pathname)?.linked
const readView=()=>parsePage(location.pathname,!linked)?.screen||'home'
if(linked) window.lumaNavigate=screen=>{
  if(ownerScreens.includes(screen)) void go(screenPath(screen)).catch(e=>toast(e.message))
}
const handlers=linked?window.webkit?.messageHandlers:undefined
const base=linked?'/v1/linked/':'/v1/'
const captureBridge=linked && handlers?.lumaClipboard
let captureStamp,preferencesKey,changingCapture=false
function capturePolicy(s){
  const c=s?.linkedCapture,d=s?.devices?.find(v=>v.id===s.self)
  if(!captureBridge || s?.account?.id!=='owner' || s.account.role!=='owner' || d?.platform!=='macos' ||
     d.shared || d.accountId!=='owner' || !c || c.id!==s.self || typeof c.auto!=='boolean' || typeof c.autoMedia!=='boolean' ||
     ![c.id,c.key].every(id=>typeof id==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))) return
  return {id:c.id,key:c.key,auto:s.clipSync===true && c.auto,autoMedia:s.clipSync===true && c.autoMedia}
}
function capture(s){
  if(!captureBridge) return
  const policy=!changingCapture && capturePolicy(s)
  // Older native bridges only understand these top-level flags. Always
  // leave their local watcher off while viewing the linked account.
  const packet={enabled:false,media:false,...(policy?{linked:policy}:{})}
  const stamp=JSON.stringify(packet)
  if(stamp===captureStamp) return
  captureBridge.postMessage(packet)
  captureStamp=stamp
}
const timers=new Set()
const join=!linked&&new URLSearchParams(location.hash.slice(1)).get('join')
if(location.hash) history.replaceState(null,'',location.pathname)
const $=s=>document.querySelector(s)
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icon=(key,cls='')=>`<svg aria-hidden="true" class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${icons[key]||icons.Sparkles}</svg>`
const button=(action,title,style='',id='')=>`<button class="btn ${style}" data-do="${action}" data-id="${esc(id)}">${title}</button>`
const small=(action,key,title,id='')=>`<button class="icon" data-do="${action}" title="${title}" aria-label="${title}" data-id="${esc(id)}">${icon(key)}</button>`
const listTitle=(title,actions='')=>`<div class="list-title"><h2>${title}</h2>${actions}</div>`
const empty=blankMarkup
const when=date=>new Date(date).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
const dialog=$('#dialog'), input=$('#input'), content=$('#content'), main=$('main')
for(const el of document.querySelectorAll('[data-icon]')) el.innerHTML=icon(el.dataset.icon)
for(const el of document.querySelectorAll('.mascot')) el.append($('#character').content.cloneNode(true))
if(linked) {
  // The local watcher can outlive a navigation in the native window.
  // Never reuse its coordinator-specific consent in the linked Constellation.
  capture()
  window.addEventListener('pagehide',()=>{generation++;capture()})
  window.addEventListener('pageshow',event=>{if(event.persisted) void refresh(true)})
  $('#linked-status').hidden=false
  document.title='Luma · Linked coordinator'
  const back=$('aside .install')
  back.href='/'
  back.innerHTML=icon('Laptop')+'Back to this machine'
  // A plain link would load the page without a key.
  for(const link of document.querySelectorAll('a[href="/"]')) link.onclick=event=>{
    event.preventDefault()
    void go('/').catch(e=>toast(e.message))
  }
  onLost(()=>{generation++;capture();$('#linked-status').hidden=true;$('#app').hidden=true})
} else {
  $('#connect').hidden=false
  $('#code').value=join||''
}
function conversationID(){
  // Private HTTP origins may not expose crypto.randomUUID.
  const bytes=crypto.getRandomValues(new Uint8Array(16))
  bytes[6]=(bytes[6]&15)|64
  bytes[8]=(bytes[8]&63)|128
  return Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/,'$1-$2-$3-$4-')
}
let chatId=conversationID(),steering=null
const canUseAgent=()=>data?.account?.id==='owner' && data.account.role==='owner' && data.agent?.enabled===true
const running=turn=>['running','queued','waiting'].includes(turn?.state)
// Older coordinators use the stable wire ID "mac", including on Linux and Windows.
const coordinator=s=>s.pool?.coordinatorId||s.pool?.machines?.find(d=>d.coordinator)?.id||'mac'
const scope=s=>[s.self,s.account.id,coordinator(s),s.pool?.id,s.account.role]
const own=t=>data && t && (t.self===undefined || t.self===data.self) &&
  (t.accountId===undefined || t.accountId===data.account.id)
const matches=(msg,t)=>own(t) && t.chatId===chatId && t.turnId===msg.turnId
// Retain only validated checklist markup for this open conversation. A watch
// packet never becomes a receipt. The final ask, status or stop response does.
const receipts=new Map()
function receipt(msg,session){
  if(!matches(msg,session) || !['complete','failed','stopped'].includes(session.state) ||
    (data.account.role && data.account.role!=='owner')) return
  const checks=agentChecks(session.agent?.checks)
  if(checks) receipts.set(msg.turnId,checks.outerHTML)
}
const activeTurn=()=>data?.chatSessions?.find(t=>own(t) && t.chatId===chatId && running(t) && !receipts.has(t.turnId))
let progress,loadingProgress,chatMarkup
function followRun(){
  const session=view==='chat' && activeTurn()
  if(!data || session?.agent?.live!==true || !['running','queued'].includes(session.state) ||
    (session.self && session.self!==data.self)) return progress?.follow(null)
  if(!progress){
    loadingProgress??=import('./chat-progress.js').then(({chatProgress})=>{
      progress=chatProgress({content,read:(body,signal)=>api('sessions',body,signal),finish:()=>refresh(true)})
      followRun()
      if(data) turnBar()
    }).catch(()=>{}) // Older coordinators continue using ordinary status polling.
    return
  }
  const reply=Array.from(content.querySelectorAll('[data-reply]')).find(n=>n.dataset.reply===session.turnId)
  progress.follow(session,scope(data),reply,data.devices)
}
const pending=new WeakSet()
const unfinished=job=>job?.status==='pending'||job?.status==='running'
function matchesJob(msg,job,session){
  return !!job?.id && job.from===data.self && (!job.fromAccountId || job.fromAccountId===data.account.id) &&
    (!job.turnId || job.turnId===msg.turnId) && (!job.chatId || job.chatId===chatId) &&
    (!msg.job || (msg.job.id===job.id && msg.job.target===job.target)) &&
    (!session?.jobId || (session.jobId===job.id && session.target===job.target))
}
// An ask or exact status response binds a job to the turn. The job can then
// finish independently, even when a newer turn replaces this one in state.
function syncReceipt(msg){
  if(!unfinished(msg.job)) return
  const current=data.jobs.find(j=>j.id===msg.job.id)
  if(current && matchesJob(msg,current) && !(msg.job.status==='running' && current.status==='pending')){
    msg.job=current
  }
}
function accept(msg,session,result){
  if((session && !matches(msg,session)) || (result.job && !matchesJob(msg,result.job,session))) return false
  if(!result.background) receipt(msg,session)
  Object.assign(msg,{reply:result.background?session?.detail:result.reply,background:!!result.background,
    job:result.job,goal:result.goal,offerId:result.offerId})
  syncReceipt(msg)
  return true
}
async function checkTurns(){
  const thread=messages
  for(const msg of thread){
    if(thread!==messages) return
    syncReceipt(msg)
    if((!msg.background && !unfinished(msg.job)) || pending.has(msg)) continue
    const state=data.chatSessions?.find(t=>matches(msg,t))
    if(!state || ['running','queued'].includes(state.state)) continue
    // The regular state read carries active jobs. Only ask for the exact
    // receipt again if the job aged out of the list before we saw it finish.
    if(!msg.background && state.state==='waiting') continue
    if(msg.job && state.jobId!==msg.job.id) continue
    pending.add(msg)
    try{
      const {session,result}=await api('sessions',{op:'status',chatId,turnId:msg.turnId})
      if(!result || !session || thread!==messages || (!msg.background && !unfinished(msg.job))) continue
      if(state.jobId && (session.jobId!==state.jobId || session.target!==state.target)) continue
      if(!accept(msg,session,result)) continue
      if(unfinished(msg.job) && data.chatSessions?.some(t=>matches(msg,t) && !running(t))) fingerprint=''
      render()
    }catch{if(thread===messages) fingerprint=''}finally{pending.delete(msg)}
  }
}
function turnBar(){
  const turn=activeTurn()
  if(!turn || steering!==turn.turnId) steering=null
  $('#session-bar').hidden=!turn
  // Leave step announcements to the live entry. The controls also have a
  // status region, so don't announce unchanged content on each state read.
  const live=view==='chat' && progress && turn?.agent?.live && ['queued','running'].includes(turn.state)
  const title=turn?[live?'Agent task':turn.detail,device(turn.target)?.name].filter(Boolean).join(' · '):''
  const hint=!turn?'':steering?'Sending will replace unfinished steps. Started actions may still finish.':'This task continues on the coordinator.'
  if($('#session-state').textContent!==title) $('#session-state').textContent=title
  if($('#session-hint').textContent!==hint) $('#session-hint').textContent=hint
  const steer=$('[data-do="steer-turn"]')
  steer.setAttribute('aria-pressed',String(!!steering))
  steer.textContent=steering?'Keep working':'Steer'
  const notice=$('#provider-notice'),ai=data.intelligence
  const summary=messages.length || turn?'':canUseAgent()?(data.agent.name||'Agent')+(data.agent.external?
    ' · External. This provider receives prompts and tool results. Charges may apply.':
    ' · Luma can work on your authorized machines.'):
    ai?.enabled && ai.local===false?ai.name+' receives prompts and recent context. Provider charges may apply.':''
  notice.hidden=!summary
  if(notice.textContent!==summary) notice.textContent=summary
  if(summary) input.setAttribute('aria-describedby','provider-notice')
  else input.removeAttribute('aria-describedby')
  input.placeholder=target?'Ask Luma…':machines(data).length?'Choose a machine…':'Ask the owner for device access'
}
if(linked) window.lumaReloadStatus=()=>busy?'busy':
  input.value || document.querySelector('dialog[open]') || $('#code')?.value?'draft':'ready'
let data, target='mac', view='home', messages=[], busy=false, timer, generation=0, fingerprint=''
let renderedTargets=''
const device=id=>data.devices.find(d=>d.id===id)
const deviceName=id=>{
  const d=device(id)
  return esc(d?.shared?d.accountName+' · '+d.name:d?.name||'Unpaired device')
}
// What this pairing paired loses full control when it goes: say so where it asks.
const unpairNote=()=>data.unpairStops?'<p>Full control also stops for '+esc(data.unpairStops.join(', '))+', which this one paired. They stay paired.</p>':''
const machineLabel=d=>(d.id===coordinator(data)?'Coordinator · ':'')+deviceName(d.id)+(d.id===data.self?' · Here':'')
const pool=poolPanel({state:()=>data,linked,button,icon,esc,modal,api,refresh,toast,$,resolved(id,result){
  const msg=messages.find(m=>m.offerId===id)
  if(msg){
    delete msg.offerId
    if(result.job && !matchesJob(msg,result.job)) return
    msg.job=result.job
    msg.reply=result.reply||'Request discarded.'
  }
}})
const media=mediaPanel({state:()=>data||{clipSync:false,clips:[]},api,button,small,esc,icon,modal,toast,$,listTitle,empty,deviceName,when,withAI:()=>false,token:linked?key:undefined,base,handlers,refresh,dialog})
function modal(title,body,size='small') {
  const sheet=window.LumaModal.open({title,size,host:dialog})
  sheet.body.id='modal'
  sheet.heading.id='modal-title'
  sheet.issue.id='modal-error'
  const content=document.createElement('div')
  content.className='modal-body'
  content.innerHTML=body
  sheet.body.append(content)
  sheet.actions()
  content.querySelector('[autofocus]')?.focus()
}
function toast(message) {
  if(dialog.open) {$('#modal-error').textContent=message;return}
  $('#toast').textContent=message
  $('#toast').hidden=false
  clearTimeout(timer)
  timer=setTimeout(()=>$('#toast').hidden=true,3500)
}
function reset() {
  capture()
  progress?.stop()
  receipts.clear()
  chatMarkup=null
  generation++
  chatId=conversationID()
  steering=null
  input.removeAttribute('aria-describedby')
  $('#provider-notice').hidden=true
  $('#provider-notice').textContent=''
  data=null;assist.status();messages=[];target='mac';view='home';fingerprint=''
  renderedTargets=''
  dialog.close()
  input.value=''
  for(const s of ['#modal','#content','#devices','#greeting','#target','#privacy']) $(s).replaceChildren()
  media.prune()
  $('#app').hidden=true
  if(linked) {void go('/',{replace:true}).catch(e=>toast(e.message));return}
  $('#connect').hidden=false
  $('#pair').disabled=false
  $('#app').className=''
}
async function api(path,body,signal,again) {
  const headers=body?{'Content-Type':'application/json'}:{}
  if(linked){
    const bearer=await key()
    if(!bearer) throw new Error('Open the dashboard again.')
    headers.Authorization='Bearer '+bearer
  }
  const response=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',redirect:'error',cache:'no-store',
    signal,headers,body:body?JSON.stringify(body):undefined})
  if(signal?.aborted) throw signal.reason
  if(linked && response.status===401){
    // It may be the other machine that refused. The link is gone by the next
    // request, so a good key then gets 409 and a dead one 401 again.
    if(!again) return api(path,body,signal,true)
    lost()
    throw new Error('Open the dashboard again.')
  }
  // Contract 6.4: the main computer has no v1 yet. The link stays, and the page says so.
  if(linked && response.status===409){
    const refused=await response.clone().json().catch(()=>null)
    if(refused?.code==='update_needed') throw Object.assign(new Error(refused.error),{status:409})
  }
  if((response.status===401 && path!=='pair') || (linked && path==='state' && response.status===409)) {
    reset()
    throw new Error(linked?'Machine disconnected.':'Connect this browser with a new invite.')
  }
  const result=await response.json()
  if(!response.ok) throw Object.assign(new Error(result.error||'Could not complete the request.'),{status:response.status})
  return result
}
async function refresh(force=false) {
  const request=++generation
  try {
    const next=await api('state')
    if(request!==generation) return
    if(data && JSON.stringify(scope(data))!==JSON.stringify(scope(next))) {
      reset()
      // The native linked view navigates away. A direct browser can
      // display its new authenticated state once old work has been cleared.
      if(linked) return
    }
    capture(next)
    const stamp=JSON.stringify(next)
    if(!force && fingerprint===stamp) return
    fingerprint=stamp
    const initial=!data
    data=next
    if(initial){
      view=readView()
      const live=data.chatSessions?.find(t=>own(t) && running(t))
      if(live){
        chatId=live.chatId
        target=live.requestedTarget||live.target
        messages=[{turnId:live.turnId,background:true,text:'Background task',reply:live.detail}]
        if(view==='home') view='chat'
      }else{
        const available=machines(data)
        target=available.find(d=>d.id===coordinator(data))?.id||available.find(d=>!d.shared)?.id||available[0]?.id||''
      }
    }
    void checkTurns()
    $('#linked-status').hidden=true
    if(handlers?.lumaTimer) {
      for(const t of data.localTimers||[]) if(!timers.has(t.id) && t.endsAt>Date.now()) {
        handlers.lumaTimer.postMessage({id:t.id,endsAt:t.endsAt})
        timers.add(t.id)
      }
      for(const id of timers) if(!data.localTimers?.some(t=>t.id===id)) {
        handlers.lumaTimer.postMessage({id,cancel:true})
        timers.delete(id)
      }
    }
    // Once chosen, a missing machine requires a new explicit selection.
    if(!machines(data).some(d=>d.id===target) && !screenOnly()) target=''
    $('#app').hidden=false
    $('#connect').hidden=true
    $('#privacy').classList.remove('offline')
    if(initial && $('#code').value) toast('Already connected. Disconnect in Settings before using another invite.')
    $('#code').value=''
    render()
  } catch(e) {
    if(request!==generation) return
    capture()
    if(!data) {
      if(linked) {
        $('#linked-status .luma-skeleton')?.remove()
        $('#linked-status p').textContent=e.message
        return
      }
      $('#pair').disabled=false
      if(request===generation) $('#pair-error').textContent=e.message
    } else {
      progress?.stop()
      fingerprint=''
      $('#privacy').classList.add('offline')
      assist.status()
      $('#privacy').textContent='Offline'
    }
  }
}
if(!linked) $('#join-form').onsubmit=async e=>{
  e.preventDefault()
  $('#pair').disabled=true
  $('#pair-error').textContent=''
  try {
    let code=$('#code').value.trim()
    if(/^https?:\/\//i.test(code)) {
      const url=new URL(code)
      if(url.origin!==location.origin) throw new Error('Open the invite at the address it was issued for.')
      code=new URLSearchParams(url.hash.slice(1)).get('join')||''
    }
    if(!/^[a-zA-Z0-9_-]+$/.test(code)) throw new Error('Paste a browser invite or its code.')
    await api('pair',{code,name:$('#name').value.trim(),platform:'web',capabilities:['clipboard','open_url']})
    $('#code').value=''
    await refresh(true)
  } catch(e){$('#pair-error').textContent=e.message}
  finally {$('#pair').disabled=false}
}
const actions={
  note:['StickyNote','Save a note'], timer:['Timer','Set a timer'],
  clipboard:['Clipboard','Copy text'], open_url:['Globe','Open a link'],
  maps:['MapPin','Search Maps'],launch:['AppWindow','Open an app'],
  reminder:['ListChecks','Add reminder'],volume:['Volume2','Set volume'],
  window:['PanelsTopLeft','Tile window'],browse:['Globe','Open in browser'],
  shortcut:['Layers3','Run Shortcut']
}
const screenChoices=()=>data.assistance?.targets??(data.assistance?.canRequest?[{id:'mac',name:'Coordinator Mac',canRequest:true}]:[])
const screenOnly=(id=target)=>!device(id) && screenChoices().some(t=>t.id===id && t.canRequest)
const screenID=()=>target||(!machines(data).length?'mac':'')
function options(){
  const available=machines(data),screens=screenChoices().filter(t=>screenOnly(t.id))
  if(!available.length && !screens.length) return '<option value="">No machines</option>'
  return (target?'':'<option value="">Choose a machine</option>')+
    available.map(d=>`<option value="${esc(d.id)}" ${d.id===target?'selected':''}>${machineLabel(d)}${d.online?'':' · Offline'}</option>`).join('')+
    screens.map(t=>`<option value="${esc(t.id)}" ${t.id===target?'selected':''}>${esc(t.name)} · Screen only</option>`).join('')
}
function render() {
  assist.status()
  main.dataset.view=['home','chat'].includes(view)?view:'list'
  $('#page').textContent=({pool:'Constellation',activity:'Requests',goals:'Goals',schedules:'Schedules',usage:'Usage',clipboard:'Clipboard'})[view]||(linked?'Linked coordinator':'Companion')
  turnBar()
  $('#greeting').textContent='Hello, '+data.account.name
  $('#privacy').innerHTML=icon('ShieldCheck')+'<span class="cut">'+esc(data.account.name)+'</span>'
  const pending=data.jobs.filter(j=>j.target===data.self && j.status==='pending').length
  $('#inbox').hidden=!pending
  const request=$('[data-do="assist-request"]')
  request.hidden=!screenFor(data.assistance,screenID()) || !!data.assistance?.session
  request.title=request.getAttribute('aria-label')+(device(target)?.name?' on '+device(target).name:'')
  $('#count').textContent=$('#inbox').textContent=pending||''
  for(const el of document.querySelectorAll('nav button,aside button[data-do=usage]')) el.classList.toggle('selected',el.dataset.do===view)
  $('#devices').innerHTML=machines(data).map(d=>`<button data-do="device" data-id="${esc(d.id)}" aria-pressed="${d.id===target}">${icon(d.platform==='web'?'Globe':['macos','windows','linux'].includes(d.platform)?'Laptop':'Smartphone')}<span class="cut">${machineLabel(d)}</span><i class="dot ${d.online?'online':''}"></i></button>`).join('')
  // Preserve the open machine list and keyboard position through background refreshes.
  const picker=$('#target'),choices=options()
  if(choices!==renderedTargets){
    picker.innerHTML=choices
    renderedTargets=choices
  }
  picker.disabled=(!machines(data).length && !screenChoices().some(t=>t.canRequest)) || !!data.assistance?.session
  $('#send').disabled=busy||!input.value.trim()
  const opened=new Map(Array.from(content.querySelectorAll('.usage-row,.usage-current'),item=>[item.dataset.key,item.open]))
  const usageFocus=view==='usage' && content.contains(document.activeElement) && document.activeElement.closest('details')?.dataset.key
  $('#alerts').innerHTML=pool.warning(target)
  if(view==='clipboard' && data.clipSync && $('#clip-results')) return media.sync()
  const keep=view==='chat' && !!chatMarkup
  const top=content.scrollTop,pinned=content.scrollHeight-content.clientHeight-top<64
  const focus=keep && content.contains(document.activeElement)?document.activeElement:null
  const html=view==='pool'?pool.render():view==='usage'?usagePage({metrics:data.metrics,id:messages.length?chatId:null,
    session:data.chatSessions?.find(t=>own(t) && t.chatId===chatId),esc,icon}):view==='clipboard'?media.render():view==='goals'?goals():view==='schedules'?schedules():
    view==='activity'?listTitle('Requests')+(data.jobs.length?'<div class="list">'+data.jobs.map(jobCard).join('')+'</div>':empty('Inbox','No requests yet','Incoming actions and sent requests appear here.')):
    view==='chat'?'<div class="chat">'+messages.map(message).join('')+'</div>':''
  if(!keep || html!==chatMarkup) content.innerHTML=html
  if(view==='usage'){
    if(data.metrics?.actors?.length) content.querySelector('.usage-info').before(actorTotals(data.metrics.actors))
    content.querySelectorAll('.usage-row').forEach((node,i)=>sessionWork(node,data.metrics.sessions[i]))
  }
  if(view==='pool') chartView(content.querySelector('[data-constellation]'),data)
  chatMarkup=view==='chat'?html:null
  followRun()
  if(keep) content.scrollTop=pinned?content.scrollHeight:top
  if(focus?.dataset.do && !focus.isConnected){
    const next=Array.from(content.querySelectorAll('[data-do]')).find(el=>
      el.dataset.do===focus.dataset.do && el.dataset.id===focus.dataset.id)
    next?.focus({preventScroll:true})
  }
  for(const item of content.querySelectorAll('.usage-row,.usage-current')){
    if(opened.has(item.dataset.key)) item.open=opened.get(item.dataset.key)
    if(usageFocus===item.dataset.key) item.querySelector('summary')?.focus({preventScroll:true})
  }
  media.prune()
  if($('#search')) media.search()
}
function navigate(next) {
  $('#app').classList.remove('nav-open')
  if(next==='new' && (busy || activeTurn() || assist.taskActive)) return toast('Finish or stop this task before starting a new chat here.')
  if(next==='new') {assist.changeChat();receipts.clear();chatId=conversationID();messages=[];input.value='';next='home'}
  view=next
  writeRoute(screenPath(next==='chat'?'home':next,linked),false,next==='chat'?{chat:true}:null)
  render()
  content.scrollTop=0
}
window.addEventListener('popstate',()=>{
  if(!data) return
  dialog.close()
  navigate(history.state?.chat && messages.length?'chat':readView())
})
function jobCard(j,reply) {
  const incoming=j.target===data.self
  const sender=esc([j.fromAccountName,j.fromDeviceName].filter(Boolean).join(' · '))
  return `<article class="job" data-job="${esc(j.id)}"><div class="job-head"><span class="tile teal">${icon(actions[j.action]?.[0])}</span>
    <div class="meta">${incoming?'From '+sender:'To '+deviceName(j.target)}<br>${when(j.createdAt)}</div><span class="status ${esc(j.status)}">${esc(j.status)}</span></div>
    <h3>${esc(j.summary)}</h3>${incoming && j.status==='pending'?'<div class="pre result">'+esc(j.value)+'</div>':''}
    ${j.result && j.result!==reply?'<div class="result">'+esc(j.result)+'</div>':''}
    ${j.status==='pending'?'<div class="row">'+(incoming?button('approve','Approve','primary',j.id)+button('decline','Decline','',j.id):button('cancel','Cancel request','',j.id))+'</div>':''}</article>`
}
function message(m) {
  const job=m.job
  let reply=m.reply
  if(job && !unfinished(job)){
    reply=job.result || ({done:'Action completed.',declined:'Action declined.',cancelled:'Action cancelled.',failed:'Action failed.'})[job.status] || 'Check Requests for the latest status.'
  }else if(job && !m.stopped){
    if(job.status==='running') reply='Running on the machine.'
    else reply=job.approvedUntil?'Waiting for the machine to report back.':'Waiting for approval.'
  }
  // Never show approval controls for a pending request no longer in state.
  const card=job && (!unfinished(job) || data.jobs.some(j=>j.id===job.id && j.status===job.status && matchesJob(m,j)))
  return `<div class="user bubble">${esc(m.text)}</div><div class="answer"><img class="avatar" src="/orb.png" alt="Luma"><div>${receipts.get(m.turnId)||''}<div class="bubble" data-reply="${esc(m.turnId)}">${esc(reply)}</div>${pool.choice(m.offerId)}${card?jobCard(job,linked?reply:undefined):''}${m.goal?button('goals','Review plan','primary'):''}</div></div>`
}
input.oninput=()=>$('#send').disabled=busy||!input.value.trim()
input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#composer').requestSubmit()}}
$('#target').onchange=e=>{if(!data.assistance?.session) target=e.target.value;render()}
$('#composer').onsubmit=async e=>{
  e.preventDefault()
  const text=input.value.trim(),destination=target
  if(!text||busy) return
  if(!destination && (linked || machines(data).length)){
    toast('Choose a machine before sending.')
    return $('#target').focus()
  }
  const useAgent=canUseAgent()
  const prior=activeTurn(),turnId=conversationID(),previousTurnId=steering
  if(prior && !steering) return toast('Choose Steer to change this task, or stop it first.')
  const msg={text,turnId,reply:'Thinking…'}
  messages.push(msg)
  busy=true;input.value=''
  navigate('chat')
  content.scrollTop=content.scrollHeight
  try {
    const reply=data.assistance?.session || /^control mac\s*:/i.test(text)?await assist.chat(text):undefined
    if(!messages.includes(msg)) return
    if(reply) msg.reply=reply
    else if(useAgent && !canUseAgent()){
      msg.reply='Agent is unavailable. Check the coordinator before sending again.'
      input.value=text
    }
    else if(screenOnly()){
      msg.reply='This selection allows screen requests only. Use the monitor button to connect.'
      input.value=text
    } else if(!destination || destination!==target || !machines(data).some(d=>d.id===destination)){
      msg.reply='The previous machine is unavailable. Choose a destination to resend.'
      if(!input.value) input.value=text
    } else {
      const {session,...answer}=await api('ask',{text,target:destination,chatId,advise:true,modelFirst:true,
        ...(useAgent?{agent:true}:{}),
        ...(Array.isArray(data.chatSessions)?{turnId,background:true}:{}),
        ...(previousTurnId?{steer:true,previousTurnId}:{})})
      if(!messages.includes(msg)) return
      if(!accept(msg,session,answer)) throw Error('The chat changed. Check the latest result.')
      if(session && data){
        data.chatSessions=[session,...(data.chatSessions||[]).filter(t=>t.chatId!==chatId)]
        if(previousTurnId){
          const previous=messages.find(m=>m.turnId===previousTurnId)
          if(previous) Object.assign(previous,{background:false,stopped:true,reply:'Stopped to follow your updated instructions.'})
        }
      }
    }
    await refresh(true)
  } catch(e){msg.reply=e.message}
  finally {busy=false;if(data){render();if(view==='chat') content.scrollTop=content.scrollHeight}}
}

const clipboardHint=!linked&&!navigator.clipboard?.write?
  '<p class="meta schedule-note">Your browser may limit clipboard access. If copy is unavailable, select text manually or save images as files.</p>':''
async function copyText(text) {
  if(navigator.clipboard?.writeText) {
    try {await navigator.clipboard.writeText(text);return}
    catch {throw new Error('Copy was blocked. Allow clipboard access or select the text manually.')}
  }
  // Private HTTP pages can lack the Clipboard API. Only run during a copy gesture.
  const field=document.createElement('textarea')
  const previous=document.activeElement
  field.readOnly=true
  field.value=text
  field.style.position='fixed'
  field.style.opacity='0'
  const container=dialog.open?dialog:document.body
  container.append(field)
  try {
    field.focus({preventScroll:true})
    field.select()
    field.setSelectionRange(0,field.value.length)
    if(!document.execCommand?.('copy')) throw new Error('Copy is unavailable. Select the text manually.')
  } finally {
    field.remove()
    previous?.focus({preventScroll:true})
  }
}
const resolve=(id,status,result)=>api('jobs/'+encodeURIComponent(id)+'/resolve',{status,result})
const assist=assistancePanel({state:()=>data,api,refresh,button,esc,icon,modal,$,toast,close:()=>dialog.close(),chatId:()=>chatId,
  destination:screenID,
  selected:()=>!!data && !$('#privacy').classList.contains('offline') && !!screenFor(data.assistance,screenID()),
  machineName:()=>device(screenID())?.name||screenFor(data.assistance,screenID())?.name||'Coordinator Mac'})
const destinationCommand=destinations({state:()=>data,api,refresh,button,esc,icon,modal,$,toast,close:()=>dialog.close()})
async function command(action,id) {
  if(action==='close') return dialog.close()
  if(!data) return
  if(action==='steer-turn' || action==='stop-turn'){
    const turn=activeTurn()
    if(!turn || busy) return
    if(action==='steer-turn'){
      steering=steering?null:turn.turnId
      render()
      return input.focus()
    }
    busy=true
    try{
      const msg=messages.find(m=>m.turnId===turn.turnId)
      const {session,result}=await api('sessions',{op:'stop',chatId,turnId:turn.turnId})
      if(msg && messages.includes(msg) && matches(msg,session) &&
        accept(msg,session,{...result,reply:result?.reply||session.detail})) msg.stopped=true
      await refresh(true)
    }finally{busy=false;if(data) render()}
    return
  }
  if(action.startsWith('pool-')) return pool.command(action,id)
  if(action.startsWith('assist-')) return assist.command(action,id)
  if(action.startsWith('dest-')) return destinationCommand(action,id)
  if(action==='sidebar') return $('#app').classList.toggle(matchMedia('(max-width:760px)').matches?'nav-open':'folded')
  if(['new','pool','activity','clipboard','goals','schedules','usage'].includes(action)){dialog.close();return navigate(action)}
  if(action==='device') {
    if(data.assistance?.session && id!==target) return toast('Stop screen control before switching machines.')
    target=id
    return navigate(messages.length?'chat':'home')
  }
  if(action==='approve') {
    if(linked) {
      const request=data.jobs.find(j=>j.id===id && j.status==='pending' && j.target===data.self)
      if(!request) throw new Error('This request is no longer pending.')
      const {job}=await api('jobs/'+encodeURIComponent(id)+'/resolve',{status:'running',action:request.action,value:request.value})
      toast(job.result||job.status)
      return refresh(true)
    }
    throw new Error('Only installed devices can receive requests.')
  }
  if(action==='cancel'||action==='decline') {
    await resolve(id,action==='cancel'?'cancelled':'declined')
    return refresh(true)
  }
  if(linked && action==='settings') return modal('Linked coordinator',`<strong>${esc(data.account.name)} · ${deviceName(data.self)}</strong>
    Requests need approval on the receiving device. Your clipboard history belongs to this linked account.
    <strong>Appearance</strong><luma-appearance></luma-appearance>
    <div class="row">${button('dest-edit','Saved destinations')}${button('unpair','Disconnect','danger')}${data.accounts?.length>1?button('mac-share','Share this machine'):''}${button('close','Done')}</div>`)
  if(linked && action==='unpair') return modal('Disconnect this machine?','This removes its goals and schedules from the other coordinator. You’ll need a new invite to reconnect.<div class="row">'+unpairNote()+button('confirm-unpair','Disconnect','danger')+button('close','Cancel')+'</div>')
  if(linked && action==='mac-share') return shareMac()
  if(linked && action==='mac-save') {
    const capabilities=Array.from(document.querySelectorAll('#modal input[name=grant]:checked'),el=>el.value)
    await api('shares',{deviceId:data.self,accountId:$('#share-account').value,capabilities})
    dialog.close();toast(capabilities.length?'Sharing updated':'Access removed');return refresh(true)
  }
  if(action==='settings') return modal('Browser settings',`<strong>${esc(data.account.name)} · ${deviceName(data.self)}</strong>
    This profile stays signed in ${data.browserSession?.expiresAt?'until '+when(data.browserSession.expiresAt):'for up to 30 days'} unless revoked. Chats stay in this tab. Requests are saved on the coordinator.${clipboardHint}
    <strong>Appearance</strong><luma-appearance></luma-appearance>
    <div class="row">${button('dest-edit','Saved destinations')}${button('unpair','Disconnect','danger')}${button('close','Done')}</div>`)
  if(action==='unpair') return modal('Disconnect this browser?','Your browser’s goals and schedules will be removed. You’ll need another invite to reconnect.<div class="row">'+unpairNote()+button('confirm-unpair','Disconnect','danger')+button('close','Cancel')+'</div>')
  if(action==='confirm-unpair') {capture();await api('unpair',{});writeRoute('/',true);reset();return}
  if(action.startsWith('files-')) return media.command(action,id)
  if(action==='clip-settings'){
    const policy=capturePolicy(data)
    preferencesKey=policy?.key
    modal('Clipboard sync',`Share clips with authorized devices and web workspaces on ${esc(data.account.name)}. Turning sync off hides shared clips here. Existing clips stay on the coordinator until deleted or expired.${clipboardHint}
      <label class="check"><input type="checkbox" id="clip-sync" ${data.clipSync?'checked':''}>Enable on this ${linked?'machine':'browser'}</label>
      <div id="clip-policy"></div>
      ${policy?`<label class="check"><input type="checkbox" id="linked-text" ${policy.auto?'checked':''}>Automatically share new text copies</label>
        <label class="check"><input type="checkbox" id="linked-media" ${policy.autoMedia?'checked':''}>Automatically share copied images and files</label>
        <p class="meta">While this linked workspace is open, new copies including Universal Clipboard items go to ${esc(data.account.name)}. Files are shared in full, up to 32 MiB each. Protected copies are skipped. Filters can miss sensitive data.</p>`:
        '<p class="meta">Share manually with Paste, Add files or Share text. This view does not monitor your clipboard.</p>'}
      <div class="row">${button('save-clips','Save','primary')}</div>`)
    media.settings($('#clip-sync'),linked)
    if(policy){
      const toggle=()=>{$('#linked-text').disabled=$('#linked-media').disabled=!$('#clip-sync').checked}
      $('#clip-sync').addEventListener('change',toggle)
      toggle()
    }
    return
  }
  if(action==='share-clip') return modal('Share text',`<label for="clip-text">Share with ${esc(data.account.name)}</label>
    <textarea id="clip-text" maxlength="1800" rows="5" autofocus></textarea><div class="row">${button('send-clip','Share','primary')}</div>`)
  if(action==='copy-clip') {
    const clip=media.find(id)
    if(!clip?.text) throw Error('This clip is no longer available.')
    await copyText(clip.text)
    return toast('Copied')
  }
  if(action==='delete-clip') return modal('Delete this clip?','This removes it from all devices in your account.<div class="row">'+button('confirm-delete','Delete','danger',id)+button('close','Cancel')+'</div>')
  if(['confirm-delete','send-clip','save-clips'].includes(action)) {
    const source=dialog.querySelector('[data-do="'+action+'"]')
    const body=action==='confirm-delete'?{delete:id}:action==='save-clips'?media.changes():{text:$('#clip-text').value}
    if(action==='save-clips' && preferencesKey){
      const current=capturePolicy(data)
      if(!current || current.key!==preferencesKey) throw Error('Linked account changed. Reopen Manage to review sharing.')
      body.localCapture={...current,auto:body.enabled && $('#linked-text').checked,autoMedia:body.enabled && $('#linked-media').checked}
      changingCapture=true
      capture()
    }
    try{await api('clipboard',body)}
    finally{if(body.localCapture) changingCapture=false}
    await refresh(true)
    if(source?.isConnected && dialog.open) dialog.close()
    return
  }
  return goalCommand(action,id)
}
document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-do]')
  if(!el||el.disabled) return
  el.disabled=true
  try {await command(el.dataset.do,el.dataset.id)}
  catch(error) {toast(error.message);await refresh(true)}
  finally {el.disabled=false}
})
document.addEventListener('input',e=>{if(e.target.id==='search') media.search()})
document.addEventListener('change',e=>{
  if(e.target.id==='repeat-type') $('#interval').hidden=e.target.value!=='interval'
  if(e.target.id==='mode') $('#destination').hidden=e.target.value==='write'
})
if(linked) {
  window.addEventListener('lumaHistory',()=>{if(data){dialog.close();navigate('clipboard');$('#search')?.focus()}})
  window.addEventListener('lumaSchedules',()=>{if(data){dialog.close();navigate('schedules')}})
}
refresh()
const poll=setInterval(()=>{if((data||linked)&&!document.hidden&&!busy) refresh()},3000)
if(linked) onLost(()=>clearInterval(poll))
document.addEventListener('visibilitychange',()=>{if(!document.hidden && data) refresh()})

function goals() {
  const labels={planned:'Ready to start',active:'In progress',blocked:'Needs attention',review:'Ready for review',complete:'Complete',cancelled:'Stopped'}
  return listTitle('Goals',button('new-goal',icon('Plus')+'New goal','primary'))+(data.goals.map(g=>{
    const btn=(action,title,style='')=>button(action,title,style,g.id)
    const step=g.steps[g.index], finished=['complete','cancelled'].includes(g.state)
    return `<article class="goal"><div class="row"><span class="badge">${labels[g.state]}</span><span class="meta">${g.index} / ${g.steps.length} · ${g.mode==='write'?'AI writing':deviceName(g.target)}</span></div>
      <h3>${esc(g.brief)}</h3>
      ${g.steps.map(s=>`<div class="step ${esc(s.state)}">${icon(s.state==='done'?'CircleCheck':s.state==='blocked'?'CircleAlert':'CircleDashed')}<div>${esc(s.title)}
        ${s.detail?'<div class="meta">'+esc(s.detail)+'</div>':''}</div></div>`).join('')}
      ${g.state==='planned'&&g.mode==='routine'?'<div class="meta">Starting approves eligible steps on your own paired machines. Shared machines and sensitive actions still need review on the destination.</div>':''}
      <div class="row">
        ${g.state==='planned'?btn('g-start','Start','primary'):''}
        ${g.state==='active'&&step?.jobId?btn('activity','View requests','primary'):''}
        ${g.state==='review'?btn('g-accept','Mark complete','primary'):''}
        ${g.state==='blocked'?btn('retry','Retry step','primary'):''}
        ${g.mode==='write'&&['review','complete'].includes(g.state)?btn('copy-goal','Copy draft'):''}
        ${['planned','review','complete'].includes(g.state)?btn('schedule','Schedule'):''}
        ${finished?btn('remove-goal','Remove'):btn('g-cancel','Stop')}
      </div></article>`
  }).join('')||empty('ListChecks','Plan your next task','Create a routine with up to eight steps.'))
}
function schedules() {
  return listTitle('Schedules',button('goals',icon('Plus')+'Schedule a goal','primary'))+
    `<div class="intro-panel"><strong>${icon('CalendarClock')} Run a goal on your time</strong><p>Choose Schedule on a planned or finished goal. Keep the coordinator running. Each device action still needs approval.</p></div>`+
    data.schedules.map(s=>`<article class="goal">
      <div class="row"><span class="badge">${esc(s.status)}</span><span class="meta flex">${s.cadence==='interval'?'Every '+esc(s.minutes)+' min':esc(s.cadence)} · ${esc(s.timeZone)}</span>${small('delete-schedule','Trash2','Delete schedule',s.id)}</div>
      <h3>${esc(s.name)}</h3>${s.nextAt&&s.status==='active'?'<div class="next-run">'+icon('Clock3')+'Next · '+when(s.nextAt)+' local time</div>':''}
      ${s.lastAt?'<div class="meta">Last run · '+when(s.lastAt)+' · '+esc(s.lastResult)+'</div>':''}
      <div class="row">${s.status==='finished'?'':s.status==='paused'?button('s-resume','Resume','',s.id):button('s-pause','Pause','',s.id)}
        ${button('s-run','Run now','',s.id)}${s.lastAt?button('goals','View runs'):''}</div></article>`).join('')
}
async function goalCommand(action,id) {
  const g=data.goals.find(item=>item.id===id)
  if(action==='new-goal') return modal('New goal',`<label for="mode">Goal type</label>
    <select id="mode"><option value="routine">Device routine</option>${data.canThink?'<option value="write">AI writing</option>':''}</select>
    <div id="destination"><label for="goal-device">Device</label><select id="goal-device">${options()}</select><div class="meta">Enter one action per line, up to eight.</div></div>
    <label for="brief">What should Luma do?</label><textarea id="brief" rows="5" maxlength="1500"></textarea>
    <div class="row">${button('create-goal','Preview plan','primary')}</div>`)
  if(action==='copy-goal') {await copyText(g.steps.find(s=>s.kind==='revise').detail);return toast('Copied draft')}
  if(action==='retry') return modal('Retry this step?','Check whether the last attempt worked before repeating it.<div class="row">'+button('g-retry','Retry','primary',id)+'</div>')
  if(action==='remove-goal'||action==='delete-schedule') return modal('Remove '+(g?'goal':'schedule')+'?','This cannot be undone.<div class="row">'+button(g?'g-remove':'s-remove','Remove','danger',id)+button('close','Cancel')+'</div>')
  if(action==='schedule') {
    const first=new Date(Date.now()+3600000)
    const local=new Date(first.getTime()-first.getTimezoneOffset()*60000).toISOString().slice(0,16)
    return modal('Schedule goal',`<div class="plan-preview">${g.mode==='write'?esc(g.brief):deviceName(g.target)}${g.steps.map(s=>'<div class="plan-line">'+icon('CircleCheck')+esc(s.title)+'</div>').join('')}</div>
      <label for="schedule-name">Name</label><input id="schedule-name" value="${esc(g.brief.split('\n')[0].slice(0,60))}" maxlength="60">
      <label for="first-run">First run · ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}</label><input id="first-run" type="datetime-local" value="${local}">
      <label for="repeat-type">Repeat</label><select id="repeat-type"><option value="once">Once</option><option value="daily">Daily</option><option value="weekdays">Weekdays</option><option value="weekly">Weekly</option><option value="interval">Interval</option></select>
      <div id="interval" hidden><label for="minutes">Minutes between runs</label><input type="number" id="minutes" value="60" min="5" max="10080"></div>
      <p class="meta schedule-note">Writing runs automatically. Device actions need approval each time.</p>
      <div class="row">${button('sched-create','Create schedule','primary',id)}</div>`,'medium')
  }
  const scheduling=action.startsWith('s-')||action==='sched-create'
  if(action==='create-goal') await api('goals',{op:'create',target:$('#goal-device').value,mode:$('#mode').value,brief:$('#brief').value})
  else if(action==='sched-create') {
    const date=new Date($('#first-run').value)
    if(!(date>Date.now())) throw new Error('Choose a future date and time.')
    await api('schedules',{op:'create',goalId:id,name:$('#schedule-name').value,firstAt:date.toISOString(),timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,cadence:$('#repeat-type').value,minutes:Number($('#minutes').value),autoRun:false})
  } else if(/^[gs]-/.test(action)) await api(scheduling?'schedules':'goals',{op:action.slice(2),id})
  else return
  dialog.close()
  await refresh(true)
  if(data) navigate(scheduling?'schedules':'goals')
}


function shareMac() {
  const accounts=data.accounts.filter(a=>a.id!==data.account.id)
  modal('Share this machine',`<label for="share-account">Allow requests from</label>
    <select id="share-account">${accounts.map(a=>`<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
    <div class="grant-grid"></div><div class="meta">Each request needs approval here. Clear all permissions to revoke access.</div>
    <div class="row">${button('mac-save','Save access','primary')}${button('close','Cancel')}</div>`,'medium')
  const account=$('#share-account')
  account.onchange=()=>{
    const granted=data.shares.find(s=>s.deviceId===data.self && s.accountId===account.value)?.capabilities||[]
    $('.grant-grid').innerHTML=Object.keys(actions).filter(k=>device(data.self).capabilities.includes(k)).map(k=>
      `<label class="check"><input type="checkbox" name="grant" value="${k}" ${granted.includes(k)?'checked':''}>${actions[k][1]}</label>`).join('')
  }
  account.onchange()
}
