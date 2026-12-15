import {quickActions} from '/workspace-actions.js'
import {automations} from '/workspace-automations.js'
import {clipboardPanel} from '/workspace-clips.js'
import {organizer} from '/workspace-organizer.js'
import {view} from '/workspace-view.js'
import {createChats} from '/workspace-chat.js'
import {accountKey,openPools,exchange,linkPool,invitation,legacyAccess,removeLegacy} from '/workspace-pools.js'

const $=id=>document.getElementById(id)
const dialog=$('screen-dialog')
const previewText='Ask Luma anything…'
const signInError='Sign in to open your web workspace.'
const screenError='Screen session ended. Check access on the Mac before reconnecting.'
let peer,account,binding,key,pools=[],chats,chatId,latest,working=false,timer,available=false
let generation=0, refreshID=0, screen, assistance, dismissed='', expiry, freshness, nextFrameAt=0
let initiatedScreen,loadingChats=false,staleHistory=false,selectedMachine=''
const turns=new Map(),destinations=new Map(),recovering=new Set()
let steering
const inFlight=t=>['queued','running','waiting'].includes(t?.state)
const options={task,run,go:view.go,status,chatId:()=>chatId}
const palette=quickActions(options)
$('command-palette').onclick=()=>palette.open()
if(!/Mac|iPhone|iPad/.test(navigator.platform)) $('action-shortcut').textContent='Ctrl /'
const automation=automations(options),clipboard=clipboardPanel(options),organize=organizer(options)
document.querySelector('.workspace').addEventListener('workspacepage',({detail})=>{
  if(!peer || !latest) return
  if(detail==='clips') clipboard.render(latest)
  if(detail==='organizer') void organize.open()
})
let changes
try{changes=new BroadcastChannel('luma.workspace.sessions')}catch{}

function lostSession(){
  account=binding=key=null
  available=false
  pools=[]
  reset()
  $('account-name').textContent=''
  status(signInError,true)
  throw new Error(signInError)
}
function status(value,warn=false){
  // Avoid interrupting screen readers with every background heartbeat.
  $('status').setAttribute('aria-live',value.startsWith('Synced at ')?'off':'polite')
  $('status').textContent=value
  $('status').classList.toggle('warn',warn)
}
function reset(){
  generation++
  refreshID++
  dismissed=''
  latestAccess=initiatedScreen=latest=chats=peer=null
  staleHistory=loadingChats=false
  selectedMachine=''
  turns.clear()
  destinations.clear()
  recovering.clear()
  steering=null
  paintTurn()
  clearScreen()
  notice()
  clearTimeout(timer)
  palette.reset()
  automation.reset()
  clipboard.reset()
  organize.reset()
  view.reset()
  $('external-model').hidden=true
  $('model').removeAttribute('aria-label')
  $('model').title='How chat works'
  $('external-model').textContent=$('model').textContent=$('ai-description').textContent=''
  $('destinations').replaceChildren()
  delete $('destinations').dataset.key
  $('load-failed').hidden=true
  $('legacy-link')?.remove()
  for(const id of ['machines','grants','jobs','offers','target','pool-picker','recent-chats']) $(id).replaceChildren()
  $('desk').hidden=true
  $('connect').hidden=!account || !available
  $('signin').hidden=!!account
  $('headline').textContent='Your machine pool'
  $('ticket').value=$('text').value=$('link').value=$('reply').textContent=''
  $('ticket').hidden=$('copy').hidden=true
  $('expires').textContent=''
}
function current(version){
  if(version!==generation || !binding) throw new Error(signInError)
}
async function session(legacy=false){
  const version=generation
  const headers={'X-Luma-Workspace':'1'}
  if(!key) headers['X-Luma-Pools']='1'
  if(legacy) headers['X-Luma-Remember']='1'
  const response=await fetch('/api/session',{cache:'no-store',redirect:'error',headers,signal:AbortSignal.timeout(8000)})
  if(version!==generation) throw new Error(signInError)
  if(response.status===401 || response.status===403) lostSession()
  if(!response.ok) throw new Error('Unable to verify sign-in.')
  const next=await response.json()
  if(version!==generation) throw new Error(signInError)
  if(!next.user?.email || typeof next.binding!=='string' || !next.binding ||
     (binding && binding!==next.binding) || (account && account.email!==next.user.email)) lostSession()
  if(!next.sync && available) lostSession()
  const imported=key || (next.sync && await accountKey(next.poolKey))
  if(version!==generation) throw new Error(signInError)
  key=imported
  account=next.user
  binding=next.binding
  available=next.sync===true
  $('account-name').textContent=account.email
  return next
}
// Bind the request to the initiating session as well as the HttpOnly cookie.
// A sign-in change in a different tab cannot redirect an in-flight message.
function sender(){
  const version=generation,login=binding
  return async payload=>{
    current(version)
    const response=await fetch('/api/tasks',{method:'POST',cache:'no-store',redirect:'error',
      headers:{'Content-Type':'application/json','X-Luma-Binding':login},
      body:JSON.stringify(payload),signal:AbortSignal.timeout(50000)})
    current(version)
    if(response.status===401) lostSession()
    if(!response.ok){
      const error=new Error(response.status===429?'Too many requests. Wait a moment before trying again.':
        response.status===403?'Access has changed. Refresh to check your account.':
        payload.op==='send'?'No delivery confirmation. Check your coordinator and activity before resending.':
        'Could not sync this account. Try refreshing.')
      error.status=response.status
      throw error
    }
    const value=await response.json()
    current(version)
    return value
  }
}
function invalidate(message){
  pools=pools.filter(p=>p.pool!==peer?.pool)
  reset()
  status(message,true)
  if(pools.length) void selectPool(pools[0]).catch(()=>status(message,true))
}
async function task(op,data={},id){
  const target=peer,version=generation
  if(!target) throw new Error(signInError)
  try{
    const result=await exchange(target,op,data,id,sender())
    current(version)
    return result.data
  }catch(error){
    if(version===generation && (error.status===401 || (op==='state' && error.status===403))){
      await session()
      current(version)
      invalidate('This pool has expired or its owner removed access.')
    }
    throw error
  }
}
function notice(message=''){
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
  nextFrameAt=0
  assistance=null
  $('live-frame')?.removeAttribute('src')
  closeDialog()
  screen?.status()
  $('screen-access').hidden=true
  $('text').placeholder=previewText
}
function node(type,content){
  const el=document.createElement(type)
  if(content!=null) el.textContent=content
  return el
}
function button(parent,label,action,minor=true){
  const el=node('button',label)
  if(minor) el.className='minor'
  el.onclick=()=>run(action)
  parent.append(el)
}
function renderScreen(next){
  if(!screen || !available || !next?.available || document.hidden) return clearScreen()
  const live=next.session
  if(live && (live.id!==initiatedScreen || !next.canRequest || live.sender!==peer?.id || live.id===dismissed || live.until<=Date.now())){
    return clearScreen()
  }
  if(assistance?.session?.id!==live?.id){
    clearTimeout(freshness)
    closeDialog()
  }
  assistance=next
  clearTimeout(expiry)
  if(live){
    expiry=setTimeout(()=>{clearScreen();void refreshState()},Math.max(0,live.until-Date.now()))
  }
  $('screen-access').hidden=!!live
  $('request-screen').disabled=!next.canRequest
  $('screen-help').textContent=next.canRequest
    ? 'The Mac owner approves each session for up to five minutes. You can stop at any time.'
    : 'Off. Ask the Mac owner to allow screen control requests for your account in Accounts.'
  $('text').placeholder=live?.active && live.agent ? 'Try “Agent: scroll down then press tab” to preview steps' : previewText
  screen.status()
}

const operations=new Set(['request','frame','input','plan','run','stop'])
async function screenAPI(path,data){
  const current=peer, identity=binding, email=account?.email, live=assistance?.session
  const id=live?.id, op=data.op
  if(!current || !identity || path!=='assist' || !operations.has(op)) throw new Error(screenError)
  function valid(){
    if(document.hidden || !available || !assistance?.canRequest || current!==peer ||
        identity!==binding || email!==account?.email) return false
    if(op==='request') return !assistance.session && data.target==='mac'
    const s=assistance.session
    return s && s.id===id && id===data.id && s.sender===current.id && s.until>Date.now() &&
      (op==='stop' || (s.active && (!['run','plan'].includes(op) || s.agent)))
  }
  try{
    // The panel requests an immediate first frame. Its periodic tick may follow
    // before the Mac's 400 ms minimum interval, especially just after approval.
    if(op==='frame' && nextFrameAt>performance.now()){
      await new Promise(resolve=>setTimeout(resolve,nextFrameAt-performance.now()))
    }
    // Frame polling, direct input and agent steps each require a current website session.
    await session()
    if(!valid()) throw new Error(screenError)
    if(op==='stop'){
      dismissed=id
      clearScreen()
    }
    const result=await task('assist',data)
    // A relay round trip can outlast the website session. Recheck before showing sensitive content.
    if(op==='frame' || op==='plan') await session()
    if(op!=='stop' && !valid()) throw new Error(screenError)
    if(op==='frame'){
      nextFrameAt=performance.now()+425
      if(typeof result.image!=='string' || result.image.length>650000 || !result.image.startsWith('data:image/jpeg;base64,'))
        throw new Error('Screen image unavailable.')
      clearTimeout(freshness)
      freshness=setTimeout(()=>{
        if(assistance?.session?.id!==id) return
        clearScreen()
        notice('Screen updates paused. Refresh to check the connection.')
      },12000)
    }
    if(op==='request'){initiatedScreen=result.session?.id;renderScreen(result)}
    return result
  }catch(error){
    if(current===peer && id===assistance?.session?.id &&
       ((op==='frame' && error.status!==429) || error.status===403 || !error.status)){
      clearScreen()
      if(op==='frame') notice('The screen connection ended. Refresh to check access on the Mac.')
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
  $('live-text')?.focus()
}
const actions=new Set(['assist-request','assist-stop','assist-type','assist-send','assist-up','assist-down',
  'assist-zoom','assist-run','assist-discard'])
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
  finally{if(el.isConnected) el.disabled=action==='assist-request' && !assistance?.canRequest}
})
dialog.addEventListener('close',()=>{if(!dialog.open) $('screen-dialog-content').replaceChildren()})
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && !dialog.open && $('live-assist')?.classList.contains('expanded'))
    void screen.command('assist-zoom')
})
// Screen assistance is optional. A missing panel must not disable ordinary messages.
let latestAccess
import('/assist.js').then(({assistancePanel})=>{
  screen=assistancePanel({
    state:()=>({assistance}),api:screenAPI,refresh:refreshState,button:screenButton,esc,modal,
    $:selector=>document.querySelector(selector),toast:notice,close:closeDialog,chatId:()=>chatId,
    icon:()=>'<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="3"/><path d="M8 21h8m-4-4v4"/></svg>'
  })
  if(peer && latestAccess) renderScreen(latestAccess)
  latestAccess=null
}).catch(()=>{clearScreen()})

$('target').addEventListener('change',()=>{selectedMachine=$('target').value;destinations.set(chatId,selectedMachine)})
function renderSettings(state,devices,name){
  const model=state.intelligence
  const enabled=state.canThink && model?.enabled!==false
  const engine=enabled?(model?.name||'On-device AI'):'Built-in commands'
  const external=enabled && model?.local===false
  const label=(external?'External · ':'')+engine
  $('model').textContent=label
  $('model').title=label+' · How chat works'
  $('model').setAttribute('aria-label',$('model').title)
  $('model').classList.toggle('external',external)
  const alert=$('external-model')
  alert.hidden=!external
  const disclosure=external?engine+' can receive prompts, recent messages and app names for matching. API charges may apply.':''
  if(alert.textContent!==disclosure) alert.textContent=disclosure
  $('ai-description').textContent=enabled
    ?(external?disclosure+' Writing goals and AI plans also use this provider.':engine+' runs on the coordinator for questions, writing and plans.')+
      ' Exact commands and live checks run directly. Change the model in Settings on the coordinator.'
    :'Built-in commands and live checks are available. To chat with AI, enable a model in Settings on your coordinator.'
  const parent=$('destinations')
  const pins=new Map((state.destinations||[]).map(p=>[p.action,p.target]))
  const key=JSON.stringify([state.destinations,devices.map(d=>[d.id,name(d.id),d.capabilities])])
  if(parent.dataset.key===key) return
  parent.dataset.key=key
  const actionNames={open_url:'Open link',browse:'Browse',launch:'Open app',maps:'Maps',timer:'Timer',note:'Note',
    volume:'Volume',window:'Window',clipboard:'Copy text',reminder:'Reminder',shortcut:'Shortcut'}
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
function render(state){
  if(state.self!==peer.id){
    invalidate('The pool identity changed. Check your account.')
    throw new Error('The pool identity changed. Check your account.')
  }
  const focused=document.activeElement
  const section=focused?.closest('#machines,#jobs,#offers,#usage,#device-list')
  const focusLabel=section && (focused.getAttribute('aria-label')||focused.textContent)
  $('headline').textContent=state.account.name+'’s pool'
  $('desk').hidden=false
  latest=state
  turns.clear()
  for(const t of state.chatSessions||[]) turns.set(t.chatId,t)
  const devices=state.devices.filter(d=>d.platform!=='web')
  const name=id=>{
    const d=devices.find(d=>d.id===id)
    return d?(d.shared?d.accountName+' · ':'')+d.name:'Unavailable'
  }
  renderSettings(state,devices,name)
  palette.render(state)
  automation.render(state)
  clipboard.render(state)
  organize.render(state)
  // A disappearing or offline destination must not silently select a
  // different machine for a draft the user has already started writing.
  const previous=selectedMachine || turns.get(chatId)?.requestedTarget || turns.get(chatId)?.target || $('target').value
  const machineNodes=[],options=[]
  for(const d of devices){
    const card=node('article')
    const row=state.pool.machines.find(r=>r.id===d.id)
    card.dataset.state=row?.status
    const platform=({windows:'Windows',macos:'macOS',ios:'iPhone',android:'Android',linux:'Linux'})[d.platform]||d.platform
    card.append(node('strong',name(d.id)),node('small',[row?.coordinator?'Coordinator':platform,d.online?'Online':'Offline',row?.status==='limited'?'Near capacity':''].filter(Boolean).join(' · ')))
    if(row?.usage) card.append(node('p',Object.entries(row.usage).map(([k,n])=>({cpu:'CPU',memory:'Memory',disk:'Storage'})[k]+' '+Math.round(n)+'%').join(' · ')))
    card.append(node('small',d.capabilities.map(c=>c[0]?.toUpperCase()+c.slice(1).replaceAll('_',' ')).join(' · ')))
    card.append(node('small',d.shared?'Shared machine · Requests need owner review':
      state.canAutoRun?'Your machine · Direct actions run without another prompt':'Review on the destination'))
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
    machineNodes.push(card)
    if(d.online && d.capabilities.length) options.push(new Option(name(d.id),d.id))
  }
  const grants=[node('p','Linked as '+state.account.name+' · '+(state.account.id==='owner'?'Pool owner':'Pool member'))]
  const own=(state.shares||[]).filter(s=>devices.some(d=>d.id===s.deviceId && !d.shared))
  for(const s of own){
    const recipient=state.accounts?.find(a=>a.id===s.accountId)?.name||'Another member'
    grants.push(node('p',recipient+' can request '+s.capabilities.map(c=>c.replaceAll('_',' ')).join(', ')+' on '+name(s.deviceId)+'.'))
  }
  if(!own.length) grants.push(node('p','Your machines are private to your account.'))
  $('grants').replaceChildren(...grants)
  $('machines').replaceChildren(...(machineNodes.length?machineNodes:[node('p','Ask your pool owner to share a machine with this account.')]))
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
  const offers=state.pool.offers.map(o=>{
    const article=node('article')
    article.append(node('strong',name(o.original)+' is near capacity'),node('p',o.summary))
    const choose=(target,approve=false)=>async()=>{
      const r=await task('placement',{id:o.id,target,approve})
      await reply(r.reply||'Request discarded.',name(target||o.original),r.job?.id)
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
  const jobs=state.jobs.slice(0,10).map(j=>{
    const el=node('article')
    el.append(node('strong',j.summary),node('small',name(j.target)+' · '+j.status))
    if(j.result) el.append(node('p',j.result))
    else if(j.status==='pending') el.append(node('p',j.approvedUntil?'Approved. Waiting for the machine to respond.':
      j.canReview?'Review the proposed action here or on the destination.':'Waiting for review on the destination.'))
    if(j.status==='pending' && j.from===peer.id && j.canReview){
      button(el,'Run on '+name(j.target),async()=>{
        if(!confirm('Run this exact action on '+name(j.target)+'?\n\n'+j.summary)) return
        const result=await task('approve',{},j.id)
        status(result.reply||'Sent to the machine.')
      },false)
    }
    if(j.status==='done' && j.from===peer.id) button(el,'Turn into schedule',async()=>{
      const {goal}=await task('goals',{op:'fromJob',id:j.id})
      automation.review(goal,{})
    })
    if(j.status==='pending' && j.from===peer.id) button(el,'Cancel request',()=>task('resolve',{status:'cancelled'},j.id))
    return el
  })
  $('jobs').replaceChildren(...(jobs.length?jobs:[node('p','Your first request will appear here.')]))
  if(screen) renderScreen(state.assistance)
  else latestAccess=state.assistance
  drawChats()
  view.render(state,{chatId,name:account.name||state.account.name})
  if(section && focusLabel && !focused.isConnected){
    const same=[...section.querySelectorAll('button,summary')].find(el=>(el.getAttribute('aria-label')||el.textContent)===focusLabel)
    same?.focus({preventScroll:true})
  }
  status(staleHistory?'Chat history is waiting to sync.':'Synced at '+new Date().toLocaleTimeString(),staleHistory)
}

function paintTurn(){
  const t=turns.get(chatId),active=inFlight(t)
  if(!active || t.turnId!==steering) steering=null
  const bar=$('chat-session')
  bar.hidden=!active && t?.state!=='review' && t?.state!=='stopped' && !(t?.state==='failed' && t.goalId)
  bar.toggleAttribute('data-working',active)
  const name=latest?.devices.find(d=>d.id===t?.target)?.name
  const detail=bar.hidden?'':steering?'Your next message replaces unfinished work. Started actions may still finish.':
    [t.detail,name].filter(Boolean).join(' · ')
  if($('session-detail').textContent!==detail) $('session-detail').textContent=detail
  $('session-steer').hidden=$('session-stop').hidden=!active
  $('session-goal').hidden=!t?.goalId
  $('session-steer').setAttribute('aria-pressed',String(!!steering))
  $('session-steer').textContent=steering?'Cancel steering':'Steer'
  const title=steering?'Send updated instructions':'Send message'
  $('send').title=title
  $('send').setAttribute('aria-label',title)
  if(!assistance?.session) $('text').placeholder=steering?'Change the plan…':previewText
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
  if(!result || !chats?.needsReply(t.chatId,t.turnId)) return
  const text=result.job?.result || result.reply || t.detail
  const label=latest?.devices.find(d=>d.id===t.target)?.name
  if(t.chatId===chatId) $('reply').textContent=text
  await append('assistant',text,machineLabel(result,label),result.job?.id,t.turnId,t.chatId)
}
// After a reload (or another signed-in browser finishes a turn), reconcile
// the exact reply against the encrypted transcript. Never repeat an action.
async function recoverTurn(t){
  if(working || !chats || ['queued','running'].includes(t.state) ||
    !chats.needsReply(t.chatId,t.turnId) || recovering.has(t.turnId)) return
  recovering.add(t.turnId)
  const version=generation
  try{
    const {session:state,result}=await task('sessions',{op:'status',chatId:t.chatId,turnId:t.turnId})
    await session()
    current(version)
    if(state?.turnId===t.turnId && turns.get(t.chatId)?.turnId===t.turnId) await recordResult(state,result)
  }catch{
    if(version===generation) status('A reply is waiting to sync. Luma will check again.',true)
  }finally{recovering.delete(t.turnId)}
}
$('session-goal').onclick=()=>{
  const goal=latest?.goals.find(g=>g.id===turns.get(chatId)?.goalId)
  if(goal) automation.review(goal)
  else view.go('goals')
}
$('session-steer').onclick=()=>{
  const t=turns.get(chatId)
  if(working || !inFlight(t)) return
  steering=steering?null:t.turnId
  paintTurn()
  $('text').focus()
}
$('session-stop').onclick=()=>{
  const t=turns.get(chatId)
  if(!inFlight(t)) return
  run(async()=>{
    const version=generation
    const {session:state,result}=await task('sessions',{op:'stop',chatId,turnId:t.turnId})
    await session()
    current(version)
    rememberTurn(state)
    await recordResult(state,result)
    status(state.detail)
  })
}
function drawChats(){
  if(!chats) return
  paintTurn()
  for(const t of turns.values()) void recoverTurn(t)
  const threads=chats.list()
  const list=threads.map(({id,title})=>{
    const item=node('button',title||'Untitled chat')
    item.title=title
    if(inFlight(turns.get(id))){
      item.setAttribute('data-running','')
      item.setAttribute('aria-label',title+' · Working')
    }
    item.dir='auto'
    if(chatId===id) item.setAttribute('aria-current','page')
    item.onclick=()=>showChat(id)
    return item
  })
  if(document.activeElement?.parentNode!==$('recent-chats')) $('recent-chats').replaceChildren(...list)
  const jobs=new Map(latest?.jobs.filter(j=>j.from===peer?.id).map(j=>[j.id,j]))
  view.chat(chats.messages(chatId).map(row=>{
    const job=jobs.get(row.jobId)
    if(!job) return row
    const note={pending:job.approvedUntil?'Approved · Awaiting receipt':'Waiting for review',running:'Running',
      done:'Completed',failed:'Failed',declined:'Declined',cancelled:'Cancelled'}[job.status]||job.status
    const text=job.result || (job.status==='pending' && job.approvedUntil?row.text:job.summary||note)
    return {...row,target:[row.target,note].filter(Boolean).join(' · '),text}
  }))
  if($('clear-chat')) $('clear-chat').disabled=!threads.some(t=>t.id===chatId)
}
function showChat(id=crypto.randomUUID()){
  if(working || !chats) return
  if(selectedMachine && chatId) destinations.set(chatId,selectedMachine)
  chatId=id
  if(latest){
    selectedMachine=destinations.get(id)||turns.get(id)?.requestedTarget||turns.get(id)?.target||selectedMachine
    const select=$('target')
    if(selectedMachine && ![...select.options].some(o=>o.value===selectedMachine)){
      const option=new Option('Choose a machine','')
      option.disabled=true
      select.prepend(option)
      select.value=''
    }else select.value=selectedMachine
  }
  $('text').value=''
  $('reply').textContent=''
  $('text').focus()
  drawChats()
  if(latest) view.render(latest,{chatId,name:account.name||latest.account.name})
  view.go('chat')
  $('text').focus()
}
$('new-chat').onclick=()=>showChat()
if($('clear-chat')) $('clear-chat').onclick=()=>{
  if(!chats || !confirm('Delete this conversation from all browsers on your account? Machine activity and usage will remain.')) return
  run(async()=>{
    const active=chats
    try{
      if(Array.isArray(latest?.chatSessions)){
        if(inFlight(turns.get(chatId))) throw new Error('Stop this task before deleting the chat.')
        await task('sessions',{op:'forget',chatId})
        turns.delete(chatId)
        destinations.delete(chatId)
      }
      await active.clear(chatId)
      if(chats!==active) return
      chatId=crypto.randomUUID()
      view.go('chat')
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
  const saving=active.append(id,{role,text,target,jobId,turnId})
  // Paint the message immediately, including on a slow connection.
  await Promise.resolve()
  if(active===chats) drawChats()
  try{
    await saving
    if(active===chats) staleHistory=false
  }catch{
    if(active===chats){
      staleHistory=true
      status('Chat history is waiting to sync.',true)
    }
  }
  if(chats===active) drawChats()
}
function reply(message,target,jobId,turnId){
  $('reply').textContent=message
  return append('assistant',message,target,jobId,turnId)
}
async function syncChats(first=false){
  const active=chats
  if(!active || loadingChats) return
  loadingChats=true
  try{
    await active.refresh()
    if(active!==chats) return
    staleHistory=false
    if(first && !chatId) chatId=active.list()[0]?.id||crypto.randomUUID()
    drawChats()
  }catch{
    if(active===chats){
      staleHistory=true
      chatId??=crypto.randomUUID()
      status('Chat history is waiting to sync.',true)
    }
  }finally{if(active===chats) loadingChats=false}
}
function selector(){
  $('pool-picker').replaceChildren(...pools.map((p,i)=>new Option(p.title||'Pool '+(i+1),p.pool)))
  if(peer) $('pool-picker').value=peer.pool
}
async function selectPool(selected,snapshot){
  reset()
  if(!selected) return
  peer=selected
  const version=generation
  chatId=null
  selector()
  const send=sender(),id=peer.pool
  chats=createChats({pool:id,key,load:()=>send({op:'transcript',id}),
    save:data=>send({op:'saveTranscript',id,...data})})
  $('connect').hidden=true
  $('desk').hidden=false
  view.link(false)
  // Linking a new pool starts in its chat. A page reload restores the existing tab.
  if(snapshot && location.hash) history.replaceState(null,'',location.pathname+location.search)
  view.go(view.route(),false)
  status('Connecting to your pool…')
  await syncChats(true)
  current(version)
  if(snapshot) render(snapshot)
  else void refreshState()
}
async function listPools(){
  const version=generation
  const {pools:grants}=await sender()({op:'pools'})
  const list=await openPools(key,grants)
  current(version)
  pools=list
  return list
}
async function connect(target,old){
  status('Checking your access with the coordinator…')
  const version=generation
  const {pool,state}=await linkPool(key,target,sender())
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
  await selectPool(matching||pools[0])
  if(!peer) status('No pools linked yet.')
  if(old && !matching){
    const box=node('article')
    box.id='legacy-link'
    box.className='setup-step'
    const content=node('div')
    content.append(node('h2','Already connected here?'),
      node('p','Give every browser signed in to '+account.email+' access to the same authorized machines.'))
    button(content,'Link existing pool to my account',()=>connect(old,old),false)
    box.append(content)
    $('connect-title').closest('.intro').after(box)
  }
}
$('pool-picker').onchange=e=>{
  const selected=pools.find(x=>x.pool===e.target.value)
  if(!selected || selected===peer) return
  if(working || assistance?.session){selector();status('Finish the current request or screen session before switching.',true);return}
  run(()=>selectPool(selected),false)
}
function schedule(){
  clearTimeout(timer)
  const active=[...turns.values()].filter(inFlight)
  const delay=active.some(t=>t.state!=='waiting')?1100:active.length?2600:8500
  if(peer && !document.hidden) timer=setTimeout(refreshState,assistance?.session && !assistance.session.active ? 2000 : delay)
}
// A long reply and a state refresh may overlap. A stale refresh must never
// render data from an earlier account or a different pool.
async function refreshState(){
  clearTimeout(timer)
  if(!peer || document.hidden) return
  const id=++refreshID
  try{
    await session()
    if(id!==refreshID || !available || !peer) return
    if(!assistance?.session) void syncChats()
    const snapshot=await task('state')
    if(id!==refreshID || document.hidden) return
    await session()
    if(id===refreshID && available && !document.hidden) render(snapshot)
  }catch(e){
    if(id!==refreshID) return
    clearScreen()
    status(e.name==='Error'?e.message:'Could not refresh this workspace.',true)
  }finally{if(id===refreshID) schedule()}
}
async function run(fn,refresh=true){
  if(working) return
  working=true
  clearTimeout(timer)
  refreshID++
  if(assistance?.session && !assistance.session.active) schedule()
  const controls=[...document.querySelectorAll('#issue,#join button,#send,#disconnect,#pool-picker,#new-chat,#session-stop,#session-steer,#legacy-link button,#refresh')]
    .filter(el=>!el.disabled)
  controls.forEach(el=>el.disabled=true)
  $('ask').setAttribute('aria-busy','true')
  try{
    await session()
    if(!available) throw new Error('Cross-network sync is not enabled. Open Luma on a paired computer.')
    await fn?.()
    if(refresh && peer) void refreshState()
  }catch(e){
    status(e.name==='Error'?e.message:'The connection could not be verified. Check activity before retrying.',true)
    if($('desk').hidden && $('connect').hidden && $('signin').hidden){
      $('load-failed').hidden=false
    }
  }finally{
    working=false
    controls.forEach(el=>el.disabled=false)
    $('ask').removeAttribute('aria-busy')
    schedule()
  }
}
$('issue').onclick=()=>run(async()=>{
  const {ticket}=await sender()({op:'issue'})
  if(!/^[a-zA-Z0-9_-]{43}$/.test(ticket)) throw new Error('Try signing in again.')
  $('ticket').value='luma://sync?'+ticket
  $('ticket').hidden=$('copy').hidden=false
  $('expires').textContent='Valid once for five minutes. Paste only on your coordinator.'
  status('Copy the code and paste it into Luma sync.')
  setTimeout(()=>{if($('ticket').value.endsWith(ticket)){$('ticket').value='';$('ticket').hidden=$('copy').hidden=true;$('expires').textContent='Code expired.'}},300000)
})
$('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText($('ticket').value);status('Private setup code copied.')}
  catch{$('ticket').select();status('Use your keyboard to copy the selected code.')}
}
$('join').onsubmit=e=>{
  e.preventDefault()
  run(async()=>{
    const raw=$('link').value.trim()
    $('link').value=''
    await connect(invitation(raw))
  },false)
}
$('ask').onsubmit=e=>{
  e.preventDefault()
  if(!peer || !chatId || working) return
  const version=generation, message=$('text').value.trim(), target=$('target').value
  const label=$('target').selectedOptions[0]?.textContent
  run(async()=>{
    current(version)
    if(!message) throw new Error('Enter a message.')
    const screenReply=await screen?.chat(message)
    if(screenReply!==undefined){
      // Do not include screen input or live images in synced history.
      if(version!==generation) return
      $('reply').textContent=screenReply
      notice(screenReply)
      $('text').value=''
      return
    }
    if(!target || target!==$('target').value) throw new Error('Select an available machine.')
    const prior=turns.get(chatId),previousTurnId=steering
    if(inFlight(prior) && !previousTurnId) throw new Error('Choose Steer to change this task or start a new chat.')
    const turnId=Array.isArray(latest?.chatSessions)?crypto.randomUUID():undefined
    const context=chats.messages(chatId).slice(-8).map(m=>m.role+': '+m.text).join('\n').slice(-1300)
    $('text').value=''
    $('text').dispatchEvent(new Event('input'))
    $('reply').textContent=''
    status('Sending to '+label+'…')
    const writing=append('user',message,label.slice(0,160),undefined,turnId)
    let answer,result
    try{
      result=await task('ask',{text:message,target,context,advise:true,chatId,
        ...(turnId?{turnId,background:true}:{}),...(previousTurnId?{previousTurnId,steer:true}:{})})
      answer=result.job?.result||result.reply||'Sent. Review the request in Activity.'
    }catch(error){
      answer=error.name==='Error'?error.message:'Delivery wasn’t confirmed. Check Activity before resending.'
    }
    await writing
    current(version)
    await session()
    current(version)
    if(result?.session){
      rememberTurn(result.session)
      if(previousTurnId && chats.needsReply(chatId,previousTurnId)){
        await append('assistant','Stopped to follow your updated instructions.',undefined,undefined,previousTurnId)
        current(version)
      }
      if(result.background){status('Working on the coordinator. You can close this tab.');return}
    }
    if(!result && turnId){
      // Delivery might have succeeded. Leave this turn available for recovery.
      status(answer,true)
      return
    }
    await reply(answer,machineLabel(result,label),result?.job?.id,turnId)
    current(version)
    if(result?.goal) automation.review(result.goal,result.timing)
    status(staleHistory?'Chat history is waiting to sync.':'Up to date',staleHistory)
  })
}
$('disconnect').onclick=()=>{
  if(working || !peer || !confirm('Remove this pool from every browser signed in to this account? This deletes the synced chats and cancels its pending work, goals and schedules.')) return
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
    changes?.postMessage({removed:id})
    invalidate(offline?'Account access removed. Confirm pending work on the coordinator.':'Pool removed from this account.')
  },false)
}
$('signout').onclick=async()=>{
  try{
    const res=await fetch('/api/session',{method:'DELETE',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
    if(!res.ok) throw new Error()
    changes?.postMessage({signedOut:true})
    account=binding=key=null
    pools=[]
    reset()
    location.replace('/workspace')
  }catch{status('Could not sign out. Check your connection and try again.',true)}
}
$('refresh').onclick=()=>run(async()=>{
  const active=peer
  if(!active) return
  await listPools()
  if(!pools.some(x=>x.pool===active.pool)){
    invalidate('This pool has expired or its owner removed access.')
    return
  }
  selector()
})
changes?.addEventListener('message',event=>{
  if(event.data?.signedOut){try{lostSession()}catch{}}
  else if(peer && event.data?.removed===peer.pool) invalidate('This pool was removed from the account.')
  else if(event.data?.linked && !working && account){
    if(!peer) void run(restore,false)
    else void listPools().then(selector).catch(()=>{})
  }
})
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    refreshID++
    clearTimeout(timer)
    clearScreen()
  }else if(peer) void refreshState()
  else if(account && !working) void run(async()=>{
    // Switching to the installed app to copy an invitation is part of setup.
    // Keep the form and any unexpired setup code if the pool is still unlinked.
    const availablePools=await listPools()
    if(availablePools.length) await selectPool(availablePools[0])
  },false)
})
window.addEventListener('pagehide',clearScreen)
window.addEventListener('pageshow',e=>{if(e.persisted) location.reload()})
await run(restore,false)
