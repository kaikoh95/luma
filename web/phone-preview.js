import icons from './icons.js'

const actions={
  ask_ai:'Ask on-device AI',timer:'Start a timer',maps:'Open Maps',open_url:'Open a link',
  note:'Save a note',clipboard:'Copy to clipboard',reminder:'Create a reminder'
}
const states={running:'Running',done:'Completed',failed:'Failed'}
const ttl=12000
const icon=name=>`<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
const text=(el,value)=>{if(el.textContent!==value) el.textContent=value}
const active=s=>s?.id && ['requested','sharing'].includes(s.state) && s.expiresAt>Date.now()
const refOf=({chatId,turnId,jobId})=>({chatId,turnId,jobId})
const declined='The screen request was declined or expired.'

// The chat on screen, transcript and agent prose cannot authorize a view. The hub puts on a chat's session the
// phone tasks that this viewer asked for, and it judges every read and request again.
function phoneTask({state,chatId,scope}={},session,closed){
  if(!scope || !chatId || !state?.self || state.account?.id!=='owner' || state.account.role!=='owner' ||
    state.cloud?.paired && !state.cloud.signedIn) return
  const channel=JSON.stringify([scope,chatId])
  const device=id=>state.devices.find(d=>d.id===id && d.accountId===state.account.id &&
    d.shared===false && ['android','ios'].includes(d.platform))
  // Screen consent outlives a single action. Keep the original reference
  // across turns, including when the corresponding job leaves recent History.
  const advertised=state.phoneScreen
  const screen=session?.channel===channel?session:
    (advertised?.rootChatId||advertised?.chatId)===chatId?advertised:null
  if(active(screen) && screen.id!==closed){
    const phone=device(screen.target)
    if(!phone || !screen.chatId || !screen.turnId || !screen.jobId) return
    const ref=refOf(screen)
    return {channel,key:JSON.stringify([channel,ref,phone.id]),ref,phone,screen}
  }
  // Newest first. Give an active task priority over a recent receipt.
  let last
  for(const job of state.chatSessions?.find(row=>row.chatId===chatId)?.phoneTasks||[]){
    if(!Object.hasOwn(actions,job.action)) continue
    const running=job.status==='pending' || job.status==='running'
    if(!running && (last || !['done','failed'].includes(job.status))) continue
    const phone=device(job.target)
    if(!phone) continue
    const age=Date.now()-Date.parse(job.finishedAt)
    if(!running && !(age>=0 && age<(phone.phoneScreen?60000:ttl))) continue
    const ref=refOf(job)
    const item={channel,key:JSON.stringify([channel,ref,phone.id]),ref,job,phone,
      preview:job.status==='running' || (!running && age<ttl)}
    if(running) return item
    last=item
  }
  return last
}

// Nothing of the panel is built before there is a task or a shared screen to show.
export function phonePreview(dock,context,send){
  let view,timer
  const look=()=>{
    if(phoneTask(context())) view=panel(dock,context,send)
    else{
      timer=setTimeout(look,1000)
      // Under node, a view that nothing disposed does not hold the process.
      timer.unref?.()
    }
  }
  look()
  return {dispose(){clearTimeout(timer);view?.dispose()}}
}

// The page of a chat and the popup each show it above their composer, in dock. Pixels are decoded
// into a disposable canvas, never written to chat, notifications or storage.
function panel(dock,context,send){
  const document=dock.ownerDocument,window=document.defaultView
  const card=document.createElement('section')
  card.className='phone-task'
  card.setAttribute('aria-label','Phone task')
  card.innerHTML=`<div class="pt-head">
    <button type="button" class="pt-toggle" aria-expanded="true" aria-controls="phone-task-details">
      ${icon('Smartphone')}<bdi></bdi><span role="status"></span>${icon('ChevronDown')}
    </button>
    <button type="button" class="pt-stop" hidden></button>
    <button type="button" class="pt-dismiss" aria-label="Dismiss phone preview" title="Dismiss phone preview">${icon('X')}</button>
  </div>
  <div id="phone-task-details">
    <div class="pt-copy"><strong dir="auto"></strong><small role="status"></small>
      <button type="button" class="pt-request" hidden>Request screen</button>
    </div>
    <figure hidden><canvas role="img"></canvas><figcaption></figcaption></figure>
    <button type="button" class="pt-enlarge" aria-haspopup="dialog" hidden>Larger view</button>
  </div>`
  const viewer=document.createElement('dialog')
  viewer.className='pt-viewer'
  viewer.setAttribute('aria-labelledby','pt-title')
  viewer.innerHTML=`<div><strong id="pt-title" dir="auto"></strong>
    <button type="button" aria-label="Close larger view">${icon('X')}</button></div>
    <p role="status"></p><button type="button" class="pt-stop">Stop sharing</button>`
  const pick=s=>card.querySelector(s)
  const toggle=pick('.pt-toggle'),details=pick('#phone-task-details'),caption=pick('figcaption')
  const image=pick('canvas'),figure=pick('figure'),hint=pick('small'),dismiss=pick('.pt-dismiss')
  const ask=pick('.pt-request'),stop=pick('.pt-stop'),enlarge=pick('.pt-enlarge')
  const viewerStop=viewer.querySelector('.pt-stop')
  let key,dismissed,request,next=0,timer,frame,session,closed,command,notice='',done=false
  const current=()=>phoneTask(context(),session,closed)
  const visible=()=>!document.hidden && card.isConnected && card.getClientRects().length>0
  function shrink(){
    if(viewer.open) viewer.close()
    enlarge.before(figure)
    viewer.remove()
  }
  function clearFrame(){
    frame=undefined
    figure.hidden=true
    image.width=image.height=0
    caption.textContent=''
  }
  function pause(){
    clearTimeout(timer)
    request?.abort()
    request=undefined
    clearFrame()
  }
  function end(message){
    closed=session?.id
    session=undefined
    notice=message
    clearFrame()
    shrink()
  }
  function paint({phone,job}){
    const pending=job?.status==='pending',running=job?.status==='running'
    const showing=session?.state==='sharing',app=session?.scope==='app'
    const status=session?(showing?'Sharing':'Requested'):
      pending?(job.approvedUntil?'Waiting for phone':'Needs approval'):states[job.status]
    text(pick('bdi'),phone.name)
    text(pick('.pt-toggle span'),status)
    card.dataset.state=session?.state||job.status
    text(pick('strong'),session?(app?'Luma app only':'Phone screen'):
      job.action==='timer' && job.summary?job.summary:actions[job.action])
    if(frame){
      const age=Date.now()-frame.time
      if(age<0 || age>=ttl) clearFrame()
      else{
        const live=(running || showing) && frame.live && age<3000
        figure.toggleAttribute('data-live',live)
        text(caption,live?(session && !app?'Live · Phone screen':'Live · Luma app'):'Last frame · '+Math.floor(age/1000)+'s ago')
      }
    }
    const message=notice || (command?(session?'Stopping…':'Requesting access…'):
      session && !showing?'Waiting for approval on '+phone.name+'. Open Luma there to accept or decline.':
      showing?(app?'View only. Other apps stay private.':frame?'View only.':'Waiting for the phone’s screen…'):
      frame?'Only the Luma task panel is shared.':
      !phone.online?'Phone offline. Open Luma on the phone to reconnect.':
      pending?(job.approvedUntil?'Keep Luma open on the phone.':'Review this action before it runs.'):
      running?'For a live task view, turn on “Share task previews” in Luma on your phone.':
      job.status==='done'?'The phone returned a receipt.':'Check the task in History.')
    text(hint,message)
    image.setAttribute('aria-label',showing?(app?'Shared Luma app':'Shared phone screen'):'Luma task panel on the phone')
    text(viewer.querySelector('strong'),phone.name+(app?' · Luma only':''))
    text(viewer.querySelector('p'),message)
    stop.hidden=!session
    dismiss.hidden=!!session || !!command
    ask.hidden=!!session || !phone.online || phone.phoneScreen!==true
    ask.disabled=stop.disabled=viewerStop.disabled=!!command
    text(stop,showing?'Stop sharing':'Cancel request')
    enlarge.hidden=!showing || !frame
  }
  function attach(item,screen){
    session={...item.ref,channel:item.channel,target:item.phone.id,id:screen.id,
      expiresAt:screen.expiresAt,state:screen.state,scope:screen.scope}
  }
  async function poll(item){
    const controller=request=new AbortController()
    const deadline=setTimeout(()=>controller.abort(),5000)
    const start=Date.now(),heartbeat=details.hidden
    next=start+(heartbeat && session?.state==='sharing'?25000:1000)
    const valid=()=>request===controller && !controller.signal.aborted && visible() && current()?.key===item.key
    let bitmap
    try{
      const {preview,screen}=await send({op:'phonePreview',...item.ref,...(heartbeat?{heartbeat:true}:{})},controller.signal)
      if(!valid()) return
      if(session && (!active(screen) || session.id!==screen.id)){
        end(session.state==='requested'?declined:'Screen sharing ended.')
        return
      }
      if(active(screen)){
        attach(item,screen)
        if(session.state==='requested') return clearFrame()
      }
      if(heartbeat || details.hidden) return clearFrame()
      const {image:data,ageMs,live}=preview||{}
      if(typeof data!=='string' || data.length>20000 || !data.startsWith('/9j/') ||
        !Number.isFinite(ageMs) || ageMs<0 || ageMs>=ttl || typeof live!=='boolean') return clearFrame()
      const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0))
      bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}))
      if(!valid() || Date.now()-start+ageMs>=ttl) return
      image.width=bitmap.width
      image.height=bitmap.height
      image.getContext('2d').drawImage(bitmap,0,0)
      frame={time:start-ageMs,live}
      figure.hidden=false
    }catch(error){
      if(request===controller){
        clearFrame()
        if(session && [401,403,404,410].includes(error.status)) end('Screen sharing is no longer available.')
      }
    }finally{
      bitmap?.close()
      clearTimeout(deadline)
      if(request===controller){
        request=undefined
        sync()
      }
    }
  }
  // Request and stop are explicit, one-shot owner decisions. Never replay a
  // lost acknowledgement, infer consent from pairing, or switch the phone.
  async function decide(cancel){
    const item=current()
    if(!visible() || !item || item.key!==key || command || !!session!==cancel ||
      !cancel && (item.phone.phoneScreen!==true || !item.phone.online || details.hidden)) return
    pause()
    notice=''
    const controller=command=new AbortController()
    const deadline=setTimeout(()=>controller.abort(),10000)
    paint(item)
    try{
      const data=cancel?{op:'phoneScreen',id:session.id,action:'stop'}:{op:'requestPhoneScreen',...item.ref}
      const result=await send(data,controller.signal)
      if(command!==controller || current()?.key!==item.key) return
      if(cancel && result.ok===true) end('Screen sharing ended.')
      else if(!cancel && active(result.screen)) attach(item,result.screen)
      else throw Error()
    }catch{
      if(command===controller) notice=cancel?'Couldn’t confirm the stop. Check Luma on the phone.':
        'Couldn’t confirm screen access. Check Luma on the phone.'
    }finally{
      clearTimeout(deadline)
      if(command===controller){
        command=undefined
        next=0
        sync()
      }
    }
  }
  function sync(){
    clearTimeout(timer)
    if(done) return
    if(session && !active(session)) end(session.state==='requested'?declined:'Screen sharing expired.')
    const item=current()
    if(key!==item?.key){
      pause()
      shrink()
      command?.abort()
      command=session=undefined
      notice=''
      key=item?.key
      next=0
      details.hidden=false
      toggle.setAttribute('aria-expanded','true')
    }
    if(item?.screen && !session){
      pause()
      attach(item,item.screen)
      next=0
    }
    if(!item || !session && key===dismissed || document.hidden){
      pause()
      shrink()
      card.remove()
      // Nothing tells a view that a phone took up a task: it looks again.
      timer=setTimeout(sync,1000)
      // Under node, a view that nothing disposed does not hold the process.
      timer.unref?.()
      return
    }
    if(card.parentNode!==dock) dock.append(card)
    paint(item)
    const now=Date.now()
    let wait=1000
    if(!visible() || !session && (details.hidden || !item.phone.online || !item.preview)){
      if(request || frame) pause()
    }else if(!command){
      if(!request && now>=next) void poll(item)
      if(!request) wait=Math.min(wait,next-now)
      if(frame) wait=Math.min(wait,frame.time+ttl-now)
    }
    timer=setTimeout(sync,Math.max(10,wait))
  }
  toggle.onclick=()=>{
    pause()
    details.hidden=!details.hidden
    toggle.setAttribute('aria-expanded',String(!details.hidden))
    if(!details.hidden) next=0
    sync()
  }
  dismiss.onclick=()=>{dismissed=key;sync()}
  ask.onclick=()=>decide(false)
  stop.onclick=viewerStop.onclick=()=>decide(true)
  enlarge.onclick=()=>{
    if(!session || !frame || current()?.key!==key) return
    document.body.append(viewer)
    viewer.querySelector('p').before(figure)
    viewer.showModal()
  }
  viewer.querySelector('button').onclick=shrink
  viewer.oncancel=event=>{event.preventDefault();shrink()}
  viewer.onclick=e=>{
    if(e.target!==viewer) return
    const rect=viewer.getBoundingClientRect()
    if(e.clientX<rect.left || e.clientX>rect.right || e.clientY<rect.top || e.clientY>rect.bottom) shrink()
  }
  const leave=()=>{pause();shrink();card.remove()}
  document.addEventListener('visibilitychange',sync)
  window?.addEventListener?.('pagehide',leave)
  sync()
  return {
    dispose(){
      done=true
      clearTimeout(timer)
      command?.abort()
      leave()
      document.removeEventListener('visibilitychange',sync)
      window?.removeEventListener?.('pagehide',leave)
    }
  }
}
