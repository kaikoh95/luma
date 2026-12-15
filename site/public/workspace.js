import {workspaceAgent} from '/workspace-agent.js'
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
const drafts=new Map()
const editor=$('text')
const fine=matchMedia('(hover:hover) and (pointer:fine)')
// A draft addressed to an approved screen must stay out of synced chats,
// even if the screen session ends while its author is still typing.
let screenDraft=false
function typedMode(){
  if(!/^\s*(?:agent|control mac)\s*:/i.test(editor.value)) return ''
  if(/^\s*agent:/i.test(editor.value) && latest?.agent?.enabled && !assistance?.session && !screenDraft) return 'agent'
  return 'screen'
}
function refreshMode(){
  if(!/^\s*agent:/i.test(editor.value)) screenDraft=false
  else if(assistance?.session) screenDraft=true
  agent.controls()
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
  if(!chatId) return
  if(!editor.value){drafts.delete(chatId);return}
  drafts.set(chatId,{value:editor.value,screenDraft,start:editor.selectionStart,end:editor.selectionEnd,
    direction:editor.selectionDirection,top:editor.scrollTop})
}
function loadDraft(){
  const item=drafts.get(chatId)
  editor.value=item?.value||''
  screenDraft=!!item?.screenDraft
  refreshMode()
  sizeEditor()
  if(item){
    editor.setSelectionRange(item.start,item.end,item.direction)
    editor.scrollTop=item.top
  }
}
editor.addEventListener('input',()=>{sizeEditor();refreshMode()})
const feed=$('chat')
let follow=true
feed.addEventListener('scroll',()=>{
  follow=feed.scrollHeight-feed.clientHeight-feed.scrollTop<80
},{passive:true})
const followTail=()=>{
  if(follow && !feed.hidden && !document.querySelector('dialog[open]') && $('transcript').childElementCount)
    feed.scrollTop=feed.scrollHeight
}
window.addEventListener('resize',()=>{sizeEditor();followTail()})
const tailWatcher=new ResizeObserver(followTail)
tailWatcher.observe($('chat-feed'))
tailWatcher.observe($('controls'))
document.fonts.ready.then(sizeEditor)
$('ask').addEventListener('click',e=>{
  if(!e.target.closest('textarea,button,input,select,label,a')) focusEditor()
})
$('send').addEventListener('mousedown',e=>{if(e.button===0 && document.activeElement===editor) e.preventDefault()})
const agent=workspaceAgent({task,run,session,status,typedMode,showProvider,focus:focusEditor,current:()=>{
  const version=generation
  return ()=>current(version)
}})
const options={task,run,go:view.go,status,chatId:()=>chatId}
const palette=quickActions(options)
$('command-palette').onclick=()=>palette.open()
if(!/Mac|iPhone|iPad/.test(navigator.platform)) $('action-shortcut').textContent='Ctrl /'
const automation=automations(options),clipboard=clipboardPanel(options),organize=organizer(options)
document.querySelector('.workspace').addEventListener('workspacepage',({detail})=>{
  if(!peer || !latest) return
  if(detail==='chat'){
    sizeEditor()
    if(fine.matches && !document.querySelector('dialog[open]')) focusEditor()
  }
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
  drafts.clear()
  screenDraft=false
  agent.reset()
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
  $('model').classList.remove('external')
  editor.removeAttribute('aria-describedby')
  $('model').removeAttribute('aria-label')
  $('model').title='How chat works'
  $('external-model').textContent=$('model').textContent=$('ai-description').textContent=''
  $('agent-settings').textContent=''
  $('agent-settings').hidden=true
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
  const wasLive=!!assistance?.session
  assistance=null
  if(wasLive) refreshMode()
  $('live-frame')?.removeAttribute('src')
  closeDialog()
  screen?.status()
  $('screen-access').hidden=true
  if(!latest) editor.placeholder=previewText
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
  if(live) refreshMode()
  clearTimeout(expiry)
  if(live){
    expiry=setTimeout(()=>{clearScreen();void refreshState()},Math.max(0,live.until-Date.now()))
  }
  $('screen-access').hidden=!!live
  $('request-screen').disabled=!next.canRequest
  $('screen-help').textContent=next.canRequest
    ? 'The Mac owner approves each session for up to five minutes. You can stop at any time.'
    : 'Off. Ask the Mac owner to allow screen control requests for your account in Accounts.'
  if(live){
    const placeholder=live.active && live.agent?'Try “Agent: scroll down then press tab” to preview steps':previewText
    if(editor.placeholder!==placeholder) editor.placeholder=placeholder
  }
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
function providerInfo(state,useAgent){
  if(useAgent){
    const {name,external}=state.agent
    const engine=name||'Agent provider'
    return {engine,external:!!external,
      disclosure:engine+' receives your prompt, recent messages and tool results. Provider charges may apply.'}
  }
  const model=state.intelligence
  const enabled=state.canThink && model?.enabled!==false
  const engine=enabled?(model?.name||'On-device AI'):'Built-in commands'
  const external=enabled && model?.local===false
  return {enabled,engine,external,disclosure:engine+' can receive prompts, recent messages and app names for matching. API charges may apply.'}
}
function showProvider(state,useAgent,typed){
  const {engine,external,disclosure}=providerInfo(state,useAgent)
  const label=(external?'External · ':'')+engine
  const button=$('model'),alert=$('external-model'),hint=$('agent-description')
  const title=(useAgent?'Agent · ':'')+label+' · How chat works'
  if(button.textContent!==label) button.textContent=label
  if(button.title!==title){
    button.title=title
    button.setAttribute('aria-label',title)
  }
  button.classList.toggle('external',!!external)
  const agentText=useAgent?(external?'Agent':engine)+' · Up to '+state.agent.maxSteps+' steps':
    typed==='screen'?'Mac screen command · Kept out of chat history':''
  hint.hidden=!agentText
  if(hint.textContent!==agentText) hint.textContent=agentText
  alert.hidden=!external
  const warning=!external?'':typed==='screen'
    ?engine+' can receive screen instructions to suggest steps. API charges may apply.':disclosure
  if(alert.textContent!==warning) alert.textContent=warning
  const description=[agentText && hint.id,warning && alert.id].filter(Boolean).join(' ')
  if(description!==(editor.getAttribute('aria-describedby')||'')){
    if(description) editor.setAttribute('aria-describedby',description)
    else editor.removeAttribute('aria-describedby')
  }
  if(!assistance?.session){
    const placeholder=steering?'Change the plan…':useAgent?'Give Agent a task…':previewText
    if(editor.placeholder!==placeholder) editor.placeholder=placeholder
  }
}
function renderSettings(state,devices,name){
  const {enabled,engine,external,disclosure}=providerInfo(state,false)
  $('ai-description').textContent=enabled
    ?(external?disclosure+' Writing goals and AI plans also use this provider.':engine+' runs on the coordinator for questions, writing and plans.')+
      ' Exact commands and live checks run directly. Change the model in Settings on the coordinator.'
    :'Built-in commands and live checks are available. To chat with AI, enable a model in Settings on your coordinator.'
  const agentSettings=$('agent-settings')
  agentSettings.hidden=!state.agent?.enabled
  if(state.agent?.enabled){
    const ai=providerInfo(state,true)
    agentSettings.textContent='In Agent mode, '+(ai.external?ai.disclosure:ai.engine+' runs on the coordinator.')+
      ' Agent uses only tools the owner allows. Change the provider and permissions in Agent settings on the coordinator.'
  }else agentSettings.textContent=''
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
  const firstSnapshot=!latest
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
  if(firstSnapshot){
    sizeEditor()
    if(fine.matches && document.activeElement===document.body) focusEditor()
  }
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
  agent.controls()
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
  const pinned=feed.scrollHeight-feed.clientHeight-feed.scrollTop<80
  paintTurn()
  for(const t of turns.values()) void recoverTurn(t)
  agent.render(latest,chatId,turns.get(chatId))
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
  if(pinned && $('transcript').childElementCount) feed.scrollTop=feed.scrollHeight
  if($('clear-chat')) $('clear-chat').disabled=!threads.some(t=>t.id===chatId)
}
function showChat(id=crypto.randomUUID()){
  if(working || !chats) return
  keepDraft()
  follow=true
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
  $('reply').textContent=''
  drawChats()
  if(latest) view.render(latest,{chatId,name:account.name||latest.account.name})
  view.go('chat')
  loadDraft()
  focusEditor()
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
      drafts.delete(chatId)
      agent.forget(chatId)
      chatId=crypto.randomUUID()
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
  if(!latest) return status('Wait for the coordinator to finish connecting.',true)
  const raw=editor.value,useAgent=agent.selected(),typed=typedMode()
  const version=generation, message=raw.trim(), target=$('target').value
  if(fine.matches || document.activeElement===editor) focusEditor()
  const clearSent=()=>{
    if(raw!==editor.value) return
    editor.value=''
    drafts.delete(chatId)
    editor.dispatchEvent(new Event('input'))
  }
  const label=$('target').selectedOptions[0]?.textContent
  run(async()=>{
    current(version)
    if(!message) throw new Error('Enter a message.')
    if(typed==='agent' && /^agent:\s*$/i.test(message)) throw new Error('Describe your task after “Agent:”.')
    if(typed==='screen' && !screen) throw new Error('Screen assistance is unavailable.')
    const screenReply=typed==='agent'?undefined:await screen?.chat(message)
    if(typed==='screen' && screenReply===undefined) throw new Error('Screen assistance is unavailable.')
    if(screenReply!==undefined){
      // Do not include screen input or live images in synced history.
      if(version!==generation) return
      $('reply').textContent=screenReply
      notice(screenReply)
      clearSent()
      return
    }
    if(!target || target!==$('target').value) throw new Error('Select an available machine.')
    const prior=turns.get(chatId),previousTurnId=steering
    if(inFlight(prior) && !previousTurnId) throw new Error('Choose Steer to change this task or start a new chat.')
    const turnId=Array.isArray(latest?.chatSessions)?crypto.randomUUID():undefined
    const context=chats.messages(chatId).slice(-8).map(m=>m.role+': '+m.text).join('\n').slice(-1300)
    if(typed==='agent') agent.activate()
    clearSent()
    $('reply').textContent=''
    status('Sending to '+label+'…')
    const writing=append('user',message,label.slice(0,160),undefined,turnId)
    let answer,result
    try{
      result=await task('ask',{text:message,target,context,advise:true,chatId,...(useAgent?{agent:true}:{}),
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
      if(!editor.value && message && result===undefined && /^Enable an available provider|^Agent access|^Choose a tool/.test(answer)){
        editor.value=raw
        sizeEditor()
        refreshMode()
      }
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
