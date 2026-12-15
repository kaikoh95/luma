const $=id=>document.getElementById(id)
const text=new TextEncoder(), utf8=new TextDecoder()
const encode=bytes=>{
  let s=''
  for(let i=0;i<bytes.length;i+=4096) s+=String.fromCharCode(...bytes.subarray(i,i+4096))
  return btoa(s).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
const decode=str=>Uint8Array.from(atob(str.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0))
const digest=async str=>crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',text.encode(str)),'AES-GCM',false,['encrypt','decrypt'])
async function seal(key,aad,value){
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:text.encode(aad)},key,text.encode(JSON.stringify(value)))
  const packet=new Uint8Array(12+bytes.byteLength)
  packet.set(iv)
  packet.set(new Uint8Array(bytes),12)
  return encode(packet)
}
async function read(key,aad,packet){
  const bytes=decode(packet)
  const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12),additionalData:text.encode(aad)},key,bytes.subarray(12))
  return JSON.parse(utf8.decode(data))
}
const storage='luma.workspace.v1',chatId=crypto.randomUUID()
let peer,account,binding,working=false,timer,available=false
let generation=0, refreshID=0, screen, assistance, dismissed='', expiry, freshness, nextFrameAt=0
const dialog=$('screen-dialog')
const previewText='Set a 10 minute timer'
const screenError='Screen session ended. Check access on the Mac before reconnecting.'
const signInError='Sign in to open your web workspace.'
const rememberedStorage='luma.workspace.remember.v1'
const rememberedAAD=rememberedStorage+'|'+location.origin
const rememberLifetime=30*86400000
let changes
try{changes=new BroadcastChannel(storage)}catch{}
let canRemember=false, remembered='', until=0, forgetTimer
function localCopy(){
  try{return localStorage.getItem(rememberedStorage)||''}catch{return ''}
}
function removeCopy(expected){
  if(!expected || localCopy()!==expected) return
  try{localStorage.removeItem(rememberedStorage)}catch{}
}
function validPeer(p){
  return typeof p?.id==='string' && p.id.length>0 && p.id.length<=128 &&
    typeof p.pin==='string' && /^[a-f0-9]{64}$/.test(p.pin) &&
    typeof p.token==='string' && /^[\w-]{43}$/.test(p.token)
}
function preference(){
  $('remember-option').hidden=!canRemember
  $('remember-now').hidden=!canRemember || !!remembered
  $('forget').textContent=remembered?'Forget this browser':'Forget this tab'
  $('remember-note').hidden=!canRemember
  $('remember-note').textContent=remembered
    ? 'Saved for this account on this browser. Sign in again to reconnect.'
    : 'Only this tab is paired. Remember it on a personal device to reconnect after signing in.'
}
function invalidate(message){
  const previous=remembered, id=peer?.id
  reset()
  removeCopy(previous)
  if(id) changes?.postMessage({forget:id})
  status(message,true)
}
function checkCopy(){
  if(!remembered) return true
  if(localCopy()!==remembered || Date.now()>=until){
    invalidate('This browser’s saved pairing has ended. Join with a fresh invitation.')
    return false
  }
  return true
}
function watchCopy(packet,expires){
  remembered=packet
  until=expires
  clearTimeout(forgetTimer)
  // Timeouts are signed 32-bit values. Recheck the expiry once a day.
  function expire(){
    if(remembered && checkCopy()) forgetTimer=setTimeout(expire,Math.min(86400000,until-Date.now()))
  }
  expire()
  preference()
}
function observeForget(){
  if(!peer && !remembered) return
  removeCopy(remembered)
  reset()
  status('The pairing was removed in another tab.')
}
changes?.addEventListener('message',e=>{
  if(e.data?.forget && e.data.forget===peer?.id) observeForget()
})
window.addEventListener('storage',e=>{
  if((e.key===null || e.key===rememberedStorage) && remembered && localCopy()!==remembered) observeForget()
})

// A fresh server check supplies a stable account key only on explicit save or
// restore. Import directly as a non-exportable key and never store that key.
function importKey(next){
  if(next.provider!=='supabase' || next.sync!==true || !/^[a-zA-Z0-9_-]{43}$/.test(next.rememberKey||''))
    throw new Error('Sign in again to remember this browser.')
  return crypto.subtle.importKey('raw',decode(next.rememberKey),'AES-GCM',false,['encrypt','decrypt'])
}
async function wrappingKey(){
  return importKey(await session(true))
}
async function rememberPeer(){
  const version=generation, current=peer, previous=localCopy()
  if(!canRemember || !current || remembered) throw new Error(signInError)
  const key=await wrappingKey()
  const expires=Date.now()+rememberLifetime
  const packet=await seal(key,rememberedAAD,{peer:current,expires})
  const tab=await seal(await digest(binding),storage,{...current,remembered:packet})
  await session()
  if(!canRemember || version!==generation || peer!==current || localCopy()!==previous) throw new Error(signInError)
  try{
    localStorage.setItem(rememberedStorage,packet)
    sessionStorage.setItem(storage,tab)
  }catch{
    removeCopy(packet)
    throw new Error('This browser could not save the pairing. Storage may be disabled.')
  }
  watchCopy(packet,expires)
}

async function restore(){
  const version=generation
  let current
  const stored=sessionStorage.getItem(storage)
  if(stored) try{
    const value=await read(await digest(binding),storage,stored)
    if(validPeer(value)) current=value
  }catch{sessionStorage.removeItem(storage)}
  if(version!==generation) throw new Error(signInError)
  // Existing tab-only v1 pairings keep their original behavior and never opt in.
  if(current && !current.remembered){peer=current;return}
  const packet=localCopy()
  if(!packet || !canRemember){
    if(!canRemember) removeCopy(packet)
    return
  }
  const key=await wrappingKey()
  if(version!==generation || localCopy()!==packet) return
  let value
  try{
    if(packet.length>4096) throw new Error()
    value=await read(key,rememberedAAD,packet)
    if(!validPeer(value?.peer) || !Number.isSafeInteger(value.expires) ||
       value.expires<=Date.now() || value.expires>Date.now()+rememberLifetime) throw new Error()
  }catch{
    removeCopy(packet)
    return
  }
  const tab=await seal(await digest(binding),storage,{...value.peer,remembered:packet})
  await session()
  if(version!==generation || localCopy()!==packet || !canRemember) return
  sessionStorage.setItem(storage,tab)
  peer=value.peer
  watchCopy(packet,value.expires)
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
function lostSession(){
  account=binding=null
  available=canRemember=false
  reset()
  $('account-name').textContent=''
  status(signInError,true)
  throw new Error(signInError)
}
function status(value,warn=false){
  $('status').textContent=value
  $('status').classList.toggle('warn',warn)
}
function reset(){
  generation++
  refreshID++
  dismissed=''
  latestAccess=null
  clearScreen()
  notice()
  clearTimeout(timer)
  peer=null
  clearTimeout(forgetTimer)
  remembered=''
  until=0
  $('remember').checked=false
  preference()
  try{sessionStorage.removeItem(storage)}catch{}
  $('machines').replaceChildren()
  $('jobs').replaceChildren()
  $('offers').replaceChildren()
  $('target').replaceChildren()
  $('desk').hidden=true
  $('connect').hidden=!account || !available
  $('signin').hidden=!!account
  $('headline').textContent='Connect your devices'
  $('ticket').value=$('text').value=$('link').value=$('reply').textContent=''
  $('ticket').hidden=$('copy').hidden=true
  $('expires').textContent=''
}
async function session(remember=false){
  if(!checkCopy()) throw new Error('This pairing has been forgotten.')
  const version=generation
  const headers={'X-Luma-Workspace':'1'}
  if(remember) headers['X-Luma-Remember']='1'
  const response=await fetch('/api/session',{cache:'no-store',redirect:'error',headers,signal:AbortSignal.timeout(8000)})
  if(version!==generation) throw new Error(signInError)
  if(response.status===401 || response.status===403) lostSession()
  if(!response.ok) throw new Error('Unable to verify sign-in.')
  const next=await response.json()
  if(version!==generation) throw new Error(signInError)
  if(!next.user?.email || typeof next.binding!=='string' || !next.binding) lostSession()
  if((binding && binding!==next.binding) || (account && account.email!==next.user.email)){
    // Never use an in-memory pairing across sessions. If a new login arrived
    // in a different tab, retain the ciphertext only for the same subject.
    const previous=remembered
    if(previous){
      if(!remember) return session(true)
      try{await read(await importKey(next),rememberedAAD,previous)}
      catch{removeCopy(previous)}
    }
    lostSession()
  }
  account=next.user
  binding=next.binding
  available=next.sync===true
  canRemember=available && next.provider==='supabase'
  $('account-name').textContent=account.email
  if(!available) clearScreen()
  return next
}
async function send(payload){
  const response=await fetch('/api/tasks',{method:'POST',cache:'no-store',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(50000)})
  if(!response.ok){
    const error=new Error('No delivery confirmation. Check your coordinator and activity before resending.')
    error.status=response.status
    throw error
  }
  return response.json()
}
async function task(op,data={},id,invite){
  const version=generation, target=invite||peer
  if(!target) throw new Error(signInError)
  const {pin,code,token}=target
  const request=crypto.randomUUID()
  const key=await digest(token||code)
  const box=await seal(key,'luma.task.v1:request:'+pin,{op,data,id,request,at:Date.now(),token})
  if(box.length>32768) throw new Error('Shorten your request.')
  if(generation!==version || (!invite && peer!==target)) throw new Error(signInError)
  let result
  try{result=await send({op:'send',pin,box})}
  catch(error){
    if(!invite && version===generation && target===peer && [401,403].includes(error.status)){
      error.message='The pairing expired or was revoked. Join with a fresh invitation.'
      invalidate(error.message)
    }
    throw error
  }
  const message=await read(key,'luma.task.v1:response:'+pin,result.box)
  if(message.request!==request) throw new Error('Unverified response. Check the coordinator.')
  if(version!==generation || (!invite && peer!==target)) throw new Error(signInError)
  if(message.status!==200){
    if(!invite && (message.status===401 || (op==='state' && message.status===403)))
      invalidate('The coordinator no longer recognizes this pairing.')
    const error=new Error(String(message.data?.error||'The coordinator declined this request.').slice(0,320))
    error.status=message.status
    throw error
  }
  return message.data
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
  if(live && (!next.canRequest || live.sender!==peer?.id || live.id===dismissed || live.until<=Date.now())){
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
    if(op==='request') renderScreen(result)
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
document.querySelector('.workspace').addEventListener('click',async event=>{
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

function render(state){
  if(state.self!==peer.id){
    invalidate('The account changed. Verify your pairing.')
    throw new Error('The account changed. Verify your pairing.')
  }
  $('headline').textContent=state.account.name+'’s pool'
  $('desk').hidden=false
  $('connect').hidden=true
  const devices=state.devices.filter(d=>d.platform!=='web')
  const name=id=>{
    const d=devices.find(d=>d.id===id)
    return d?(d.shared?d.accountName+' · ':'')+d.name:'Unavailable'
  }
  const previous=$('target').value
  const machineNodes=[],options=[]
  for(const d of devices){
    const card=node('article')
    const row=state.pool.machines.find(r=>r.id===d.id)
    card.dataset.state=row?.status
    const platform=({windows:'Windows',macos:'macOS',ios:'iPhone',android:'Android',linux:'Linux'})[d.platform]||d.platform
    card.append(node('strong',name(d.id)),node('small',[row?.coordinator?'Coordinator':platform,d.online?'Online':'Offline',row?.status==='limited'?'Near capacity':''].filter(Boolean).join(' · ')))
    if(row?.usage) card.append(node('p',Object.entries(row.usage).map(([k,n])=>({cpu:'CPU',memory:'Memory',disk:'Storage'})[k]+' '+Math.round(n)+'%').join(' · ')))
    card.append(node('small',d.capabilities.map(c=>c[0]?.toUpperCase()+c.slice(1).replaceAll('_',' ')).join(' · ')))
    machineNodes.push(card)
    if(d.online && d.capabilities.length) options.push(new Option(name(d.id),d.id))
  }
  $('machines').replaceChildren(...(machineNodes.length?machineNodes:[node('p','Ask your pool owner to share a machine with this account.')]))
  $('target').replaceChildren(...options)
  if(options.some(option=>option.value===previous)) $('target').value=previous
  const offers=state.pool.offers.map(o=>{
    const article=node('article')
    article.append(node('strong',name(o.original)+' is near capacity'),node('p',o.summary))
    const choose=(target,approve=false)=>async()=>{
      const r=await task('placement',{id:o.id,target,approve})
      $('reply').textContent=r.reply||'Request discarded.'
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
    if(j.status==='pending' && j.from===peer.id) button(el,'Cancel request',()=>task('resolve',{status:'cancelled'},j.id))
    return el
  })
  $('jobs').replaceChildren(...(jobs.length?jobs:[node('p','Your first request will appear here.')]))
  if(screen) renderScreen(state.assistance)
  else latestAccess=state.assistance
  status('Synced at '+new Date().toLocaleTimeString()+' · Tasks run on the selected machine.')
}
function schedule(){
  clearTimeout(timer)
  if(peer && !document.hidden) timer=setTimeout(refreshState,assistance?.session && !assistance.session.active ? 2000 : 8500)
}
// A slow state refresh must leave chat and Stop available. Only the latest refresh can render.
async function refreshState(){
  clearTimeout(timer)
  if(!peer || document.hidden) return
  const id=++refreshID
  try{
    await session()
    if(id!==refreshID || !available || !peer) return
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
  // A long chat request can overlap the Mac owner's one-minute review window.
  if(assistance?.session && !assistance.session.active) schedule()
  const controls=document.querySelectorAll('button:not([data-do])')
  controls.forEach(el=>el.disabled=true)
  try{
    await session()
    if(!available) throw new Error('Cross-network sync is not enabled. Open the dashboard on a paired computer to use local features.')
    await fn?.()
    if(refresh && peer) void refreshState()
  }catch(e){
    status(e.name==='Error'?e.message:'The connection could not be verified. Check activity on the coordinator before retrying.',true)
  }finally{
    working=false
    controls.forEach(el=>el.disabled=false)
    schedule()
  }
}
$('issue').onclick=()=>run(async()=>{
  const {ticket}=await send({op:'issue'})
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
    const params=new URLSearchParams(raw.slice('luma://pair?'.length))
    const pin=params.get('pin'),code=params.get('code')
    if(!raw.startsWith('luma://pair?') || params.size!==3 || params.get('url')!==location.origin ||
      !/^[a-f0-9]{64}$/.test(pin) || !/^[A-Za-z0-9_-]{43}$/.test(code))
      throw new Error('Use a fresh Pair web workspace invitation from your coordinator.')
    const version=generation, optIn=canRemember && $('remember').checked
    const r=await task('pair',{platform:'web',capabilities:[],name:'Web workspace',code},undefined,{pin,code})
    const joined={id:r.deviceId,pin,token:r.token}
    if(!validPeer(joined)) throw new Error('Pairing could not be confirmed.')
    const packet=await seal(await digest(binding),storage,joined)
    await session()
    if(version!==generation || !available) throw new Error(signInError)
    peer=joined
    sessionStorage.setItem(storage,packet)
    $('connect').hidden=true
    $('desk').hidden=false
    preference()
    if(optIn) await rememberPeer()
  })
}
$('ask').onsubmit=e=>{
  e.preventDefault()
  run(async()=>{
    const text=$('text').value.trim(),target=$('target').value
    if(!text) throw new Error('Enter a message.')
    const screenReply=await screen?.chat(text)
    if(screenReply!==undefined){
      $('reply').textContent=screenReply
      $('text').value=''
      return
    }
    if(!target) throw new Error('Select an available machine and enter a message.')
    const result=await task('ask',{text,target,advise:true,chatId})
    $('reply').textContent=result.reply||'Sent. Review recent requests.'
    $('text').value=''
  })
}
$('remember-now').onclick=()=>run(async()=>{
  const current=peer
  const response=await task('state')
  if(current!==peer || response.self!==current.id){
    invalidate('The pairing changed. Join with a fresh invitation.')
    return
  }
  await rememberPeer()
},false)
$('disconnect').onclick=()=>{
  if(working || !peer || !confirm('Unpair this web workspace and remove its pending requests, goals and schedules?')) return
  const current=peer
  invalidate('Removed from this browser. Contacting the coordinator…')
  run(async()=>{
    try{await task('unpair',{},undefined,current)}
    catch{throw new Error('Forgotten here. Remove the browser on the coordinator to confirm revocation.')}
    status('Workspace unpaired.')
  },false)
}
$('forget').onclick=()=>invalidate('Forgotten here. Remove this browser in Accounts on the coordinator.')
$('refresh').onclick=refreshState
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    refreshID++
    clearTimeout(timer)
    clearScreen()
  }else if(peer) void refreshState()
})
window.addEventListener('pagehide',clearScreen)
window.addEventListener('pageshow',e=>{if(e.persisted) location.reload()})
await run(async()=>{
  await restore()
  if(!peer){reset();status('Set up sync on a coordinator or join a pool by invitation.')}
  else {
    preference()
    $('desk').hidden=false
    status('Checking this pairing with the coordinator…')
  }
})
