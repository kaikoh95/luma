// Loaded on demand only for coordinators that advertise live Agent turns.
// A watch response can update this view, never the transcript or an action.
import {syncChecks} from './agent-files.js'

// A turn of a linked computer brings its own steps and is not watched.
function linkedProgress(session){
  const {agent}=session
  const events=(agent.steps||[]).slice(-3).filter(s=>s.title).map((step,seq)=>
    ({seq,kind:'tool',text:step.title,target:step.target}))
  const text=session.detail || events.at(-1)?.text || 'Working on your request'
  if(events.at(-1)?.text!==text) events.push({seq:events.length,kind:'progress',text,target:session.target})
  return {session,cursor:agent.serial,events}
}

// One foreground read at a time. The coordinator holds this read until an
// update or heartbeat. This works through the same authenticated encrypted
// relay, paired Mac connection and local API as the rest of chat.
const running=state=>state==='running' || state==='queued'
const natural=n=>Number.isSafeInteger(n) && n>=0
const kinds=new Set(['progress','tool','job','terminal'])
function merge(previous,reply,reader){
  const {session,events,cursor,ended}=reply||{}
  if(session?.chatId!==reader.chatId || session?.turnId!==reader.turnId ||
     !session.agent?.live || session.agent.serial!==cursor || !natural(cursor) ||
     !Array.isArray(events) || events.length>128 || ended!==!running(session.state)) return
  let last=-1
  const recent=new Map(previous.map(event=>[event.seq,event]))
  for(const event of events){
    const {seq,kind,state,text,target}=event||{}
    if(!natural(seq) || seq<=last || seq>cursor || typeof text!=='string' || text.length>220 ||
       /[\p{C}]/u.test(text) || !kinds.has(kind) || typeof state!=='string' ||
       (target!==undefined && typeof target!=='string')) return
    recent.set(seq,{seq,kind,state,text,...(target?{target}:{})})
    last=seq
  }
  return {session,events:[...recent.values()].slice(-8),cursor,ended}
}

function runStream({read,update,finish,interval=250}){
  let active
  const release=reader=>{
    clearTimeout(reader.timer)
    reader.cancel?.abort()
    reader.cancel=null
  }
  function stop(){
    if(!active) return
    const old=active
    active=null
    release(old)
    document.removeEventListener('visibilitychange',visibility)
    window.removeEventListener('pagehide',hide)
    window.removeEventListener('pageshow',visibility)
  }
  function hide(){if(active) release(active)}
  function visibility(){
    if(document.hidden) return hide()
    if(active && !active.done && !active.cancel) schedule(active,0)
  }
  function schedule(reader,ms){
    if(reader!==active || reader.done || document.hidden) return
    clearTimeout(reader.timer)
    reader.timer=setTimeout(()=>watch(reader),ms)
  }
  async function watch(reader){
    if(reader!==active || reader.done || reader.cancel || document.hidden) return
    const cancel=reader.cancel=new AbortController()
    const valid=()=>reader===active && reader.cancel===cancel && !document.hidden
    const deadline=setTimeout(()=>cancel.abort(),17000)
    const start=performance.now()
    let wait=0,payload
    try{
      const {chatId,turnId,cursor:after}=reader
      const response=await read({op:'watch',chatId,turnId,after},cancel.signal)
      if(!valid() || cancel.signal.aborted) return
      payload=merge(reader.events,response,reader)
      if(!payload) throw new Error('Invalid run update')
      reader.failures=0
      // A more recent normal state read may have overtaken this packet.
      if(payload.cursor<reader.floor || (reader.sent && reader.cursor===payload.cursor && !payload.ended)) return
      reader.cursor=reader.floor=payload.cursor
      reader.events=payload.events
      reader.sent=true
      reader.done=payload.ended
      update(payload)
      if(reader.done && valid()) finish?.(payload)
    }catch(error){
      if(!valid()) return
      if([400,401,403,404,410].includes(error.status)){
        // Normal state sync owns revocation and recovery. Never dispatch an
        // action, append to transcript, or retry the user's original turn.
        reader.done=true
        reader.events=[]
        return
      }
      wait=error.status===429?15000:Math.min(12000,500*2**Math.min(5,reader.failures++))
    }finally{
      clearTimeout(deadline)
      if(valid()){
        reader.cancel=null
        schedule(reader,Math.max(wait,interval-(performance.now()-start)))
      }
    }
  }
  function follow(session){
    if(!session?.agent?.live || !session.chatId || !session.turnId ||
       !natural(session.agent.serial) || !running(session.state)) return stop()
    if(active && active.chatId===session.chatId && active.turnId===session.turnId){
      active.floor=Math.max(active.floor,session.agent.serial)
      return
    }
    stop()
    active={chatId:session.chatId,turnId:session.turnId,cursor:0,floor:session.agent.serial,
      events:[],cancel:null,done:false,sent:false,failures:0}
    document.addEventListener('visibilitychange',visibility)
    window.addEventListener('pagehide',hide)
    window.addEventListener('pageshow',visibility)
    schedule(active,0)
  }
  return {follow,stop}
}

const digits=new Intl.NumberFormat()
export function chatProgress({content,read,finish}){
  let key,audience,slot,devices,latest,panel,ended=false,announcement,started,clock
  const allowed=s=>(!s.self || s.self===audience[0]) && (!s.accountId || s.accountId===audience[1])
  // Refresh only the time label on a minute boundary, outside the live region.
  function elapsed(){
    clearTimeout(clock)
    if(!panel?.isConnected || document.hidden || !Number.isFinite(started)) return
    const ms=Math.max(0,Date.now()-started)
    const minutes=Math.floor(ms/60000)
    const hours=minutes>=60?digits.format(Math.floor(minutes/60))+' hr':''
    const rest=minutes%60?digits.format(minutes%60)+' min':''
    const text=[hours,rest].filter(Boolean).join(' ') || 'Under 1 min'
    const time=panel.querySelector('time')
    if(time.textContent!==text){
      time.dateTime='PT'+minutes+'M'
      time.textContent=text
    }
    clock=setTimeout(elapsed,60000-ms%60000)
  }
  const stream=runStream({
    read,finish,
    update(payload){
      if(!allowed(payload.session)) return
      if(payload.ended){
        ended=true
        clear()
        return
      }
      latest=payload
      draw()
    }
  })
  function clear(){
    document.removeEventListener('visibilitychange',elapsed)
    clearTimeout(clock)
    started=undefined
    clearTimeout(announcement)
    announcement=null
    if(panel) syncChecks(panel)
    panel?.remove()
    if(slot?.classList.contains('bubble')) slot.hidden=false
    panel=slot=devices=latest=null
  }
  function stop(){
    stream.stop()
    clear()
    key=audience=null
    ended=false
  }
  function follow(session,scope,placeholder,targets){
    if(!session || !placeholder?.isConnected) return stop()
    const identity=JSON.stringify([scope,session.chatId,session.turnId,!!session.linked])
    if(key!==identity){
      stop()
      key=identity
      // The desktop passes its serialized scope and the peer passes the array.
      audience=Array.isArray(scope)?scope:JSON.parse(scope)
    }
    if(!allowed(session)) return stop()
    if(!session.linked) stream.follow(session)
    if(ended) return
    if(slot!==placeholder && slot?.classList.contains('bubble')) slot.hidden=false
    slot=placeholder
    devices=targets
    // State refreshes and watches may arrive in either order. Keep the newest
    // stage attached even if an ordinary state read recreated the answer.
    if(!latest || session.agent.serial>latest.cursor || session.linked && session.detail!==latest.session.detail){
      latest=session.linked?linkedProgress(session):{session,cursor:session.agent.serial,events:[]}
    }
    draw()
  }
  function draw(){
    if(!slot?.isConnected || !latest) return
    const scroll=slot.closest('.la-body') || content
    const pinned=scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<64
    const top=scroll.scrollTop
    if(!panel){
      panel=document.createElement('details')
      panel.className='run-progress progress-strip'
      panel.setAttribute('aria-label','Live Agent progress')
      panel.innerHTML='<summary><span dir="auto" class="progress-stage"></span>'+
        '<span class="sr-agent" role="status" aria-live="polite" aria-atomic="true"></span></summary>'+
        '<div class="run-progress-head"><span></span><bdi></bdi></div>'+
        '<ol aria-label="Previous updates"></ol><small><time aria-live="off"></time><span></span></small>'
    }
    const {session,events}=latest
    const event=events.at(-1)
    const stage=event?.text || session.detail || 'Working on your request'
    const target=event?.target || session.target
    const device=devices.find(d=>d.id===target)
    const name=device?[device.shared && device.accountName,device.name].filter(Boolean).join(' · '):'Device unavailable'
    function show(selector,text){
      const node=panel.querySelector(selector)
      if(node.textContent!==text) node.textContent=text
    }
    show('.run-progress-head span',session.state==='queued'?'Agent queued':'Live progress')
    show('bdi',name)
    show('.progress-stage',stage)
    const recent=[...new Set(events.slice(0,-1).reverse().map(e=>e.text).filter(s=>s && s!==stage))].slice(0,2)
    const list=panel.querySelector('ol')
    if(recent.length!==list.children.length || recent.some((s,i)=>s!==list.children[i].textContent)){
      list.replaceChildren(...recent.map(text=>{
        const item=document.createElement('li')
        item.dir='auto'
        item.textContent=text
        return item
      }))
    }
    const calls=session.agent.usage?.calls
    show('small span',Number.isSafeInteger(calls) && calls>0?digits.format(calls)+' model call'+(calls===1?'':'s'):'')
    // A full state refresh may recreate this answer with an older receipt.
    // Reuse the same checklist slot, always from the newest accepted serial.
    const anchor=slot.previousElementSibling?.matches('.agent-checks')?slot.previousElementSibling:slot
    if(anchor.previousElementSibling!==panel){
      if(slot.classList.contains('bubble')) slot.hidden=true
      anchor.before(panel)
    }
    syncChecks(panel,session.agent.checks)
    const start=Date.parse(session.agent.startedAt)
    if(Number.isFinite(start) && started!==start){
      started=start
      document.addEventListener('visibilitychange',elapsed)
      elapsed()
    }
    // Coalesce short bursts and do not announce meter or heartbeat changes.
    const spoken=panel.querySelector('[role=status]')
    if(!announcement && spoken.textContent!==stage+' · '+name){
      announcement=setTimeout(()=>{
        announcement=null
        show('[role=status]',panel.querySelector('.progress-stage').textContent+' · '+panel.querySelector('bdi').textContent)
      },850)
    }
    scroll.scrollTop=pinned?scroll.scrollHeight:top
  }
  return {follow,stop}
}
