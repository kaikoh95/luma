// Loaded on demand only for coordinators that advertise live Agent turns.
// A watch response can update this view, never the transcript or an action.
import {linkedProgress} from './chat-history.js'
import {runStream} from './run-stream.js'
import {syncChecks} from './agent-files.js'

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
