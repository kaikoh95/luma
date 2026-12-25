import icons from '/icons.js'

const face='<span class="run-luma" aria-hidden="true"><i></i><b></b><em></em><span class="la-laptop"></span><span class="la-receiver"></span></span>'

// The panel shows the v1 chat in its frame. The Mac app task form is its only other mode.
export function mountConductor({chatFrame,navigate,screen=()=>undefined}){
  const root=document.getElementById('luma-agent')
  root.innerHTML=`<button type="button" class="la-launch" aria-label="Luma" aria-controls="la-panel" aria-haspopup="dialog" aria-expanded="false">${face}</button>`
  const panel=document.createElement('section')
  panel.id='la-panel'
  panel.hidden=true
  panel.setAttribute('role','dialog')
  panel.setAttribute('aria-label','Luma')
  panel.innerHTML=`<div class="la-bar">
    <button class="la-resize" type="button" aria-label="Resize Luma" aria-description="Drag or use the arrow keys. Double-click or press Enter to reset." title="Drag to resize · Double-click to reset">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13 13 5M6 19 19 6"/></svg>
    </button>
    <strong>Luma</strong>
    <button class="la-pin" data-luma-float type="button" aria-pressed="false" hidden>Float</button>
    <button class="la-collapse" aria-label="Minimize Luma" title="Minimize" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>
    <div class="la-body">
      <div class="la-hero"><div class="la-orb">${face}</div>
        <h2 role="status">How can I help?</h2>
      </div>
    </div>
    <div class="la-foot">
      <button class="la-context" type="button" hidden aria-pressed="false"></button>
      <form class="la-desktop" hidden>
        <label for="la-goal">What should Luma do in the current app?</label>
        <input id="la-goal" placeholder="Switch to the week view" maxlength="1000" autocomplete="off" spellcheck="false" enterkeyhint="go">
        <small>App names and ordinary controls go to your provider. Handle private steps yourself.</small>
        <button data-luma-app-task type="submit" disabled>Review task</button>
        <button class="la-permissions" data-do="mac-permissions" type="button" hidden>Mac permissions</button>
        <button class="la-cancel" type="button" hidden>Stop task</button>
        <p role="status"></p>
      </form>
    <div class="la-actions">
        <button class="la-settings" type="button" hidden>Open Settings</button>
      </div>
    <p class="la-warning" role="status" hidden></p>
  </div>`
  document.body.append(panel)
  const $=s=>panel.querySelector(s)
  const button=root.firstElementChild,bar=$('.la-bar'),foot=$('.la-foot')
  // The place of the name of the Universe (web/universe-label.js), held from the first paint.
  const universe=document.createElement('button')
  universe.type='button'
  universe.className='la-universe'
  universe.setAttribute('data-empty','')
  root.append(universe)
  // Found before the chat stands in the panel: the chat has a heading of its own, which this must never write.
  const hero=$('h2')
  const chatHost=document.createElement('div')
  chatHost.className='la-chat-frame'
  chatHost.hidden=true
  bar.after(chatHost)
  // The caller releases the frame before drawing, so this comes after the panel's own parts are set.
  function frameChat(){
    const frame=chatHost,made=!desktop && chatFrame?.()
    if(!made || !made.popup({panel,frame,keep:[bar,foot],open:!panel.hidden,changed:draw})) frame.hidden=true
  }
  const native=window.webkit?.messageHandlers?.lumaAppTask
  const goal=$('#la-goal'),review=$('[data-luma-app-task]'),context=$('.la-context')
  let desktop,localRun,providerRevision
  const machine=()=>screen() || (native && providerRevision?{key:'local',name:'This Mac'}:undefined)
  const floating=window.webkit?.messageHandlers?.lumaFloat
  const panelKey=floating?'⌘L':/Mac|iPhone|iPad/.test(navigator.platform)?'⌥⇧L':'Alt+Shift+L'
  button.dataset.hotkey=panelKey
  button.setAttribute('aria-keyshortcuts',floating?'Meta+L':'Alt+Shift+L')
  let pinned=false,wakeLauncher=false
  let scope='',available=false,reason='',issue='',revision=0
  function fit(){
    const viewport=window.visualViewport
    if(panel.hidden || !viewport) return
    const reduced=viewport.height<innerHeight-80
    panel.toggleAttribute('data-keyboard',reduced)
    if(!reduced) return
    panel.style.setProperty('--la-bottom',Math.max(0,innerHeight-viewport.height-viewport.offsetTop)+'px')
    panel.style.setProperty('--la-height',viewport.height+'px')
  }
  window.visualViewport?.addEventListener('resize',fit)
  window.visualViewport?.addEventListener('scroll',fit)
  // Keep deliberate changes on this panel only. CSS temporarily constrains
  // them on rotation or keyboard display without overwriting the user's size.
  const grip=$('.la-resize')
  let drag
  function sizePanel(start,dx,dy){
    if(dx) panel.style.setProperty('--la-user-width',Math.min(innerWidth,Math.max(350,start.width-dx))+'px')
    if(dy) panel.style.setProperty('--la-user-height',Math.min(innerHeight,Math.max(360,start.height-dy))+'px')
  }
  grip.onpointerdown=event=>{
    if(event.button!==0 || !event.isPrimary || drag) return
    grip.setPointerCapture(event.pointerId)
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,frame:panel.getBoundingClientRect(),
      width:panel.style.getPropertyValue('--la-user-width'),height:panel.style.getPropertyValue('--la-user-height')}
  }
  grip.onpointermove=event=>{
    if(event.pointerId!==drag?.id) return
    if(event.clientX===drag.x) panel.style.setProperty('--la-user-width',drag.width)
    if(event.clientY===drag.y) panel.style.setProperty('--la-user-height',drag.height)
    sizePanel(drag.frame,event.clientX-drag.x,event.clientY-drag.y)
  }
  grip.onlostpointercapture=()=>{drag=undefined}
  function resetSize(){
    panel.style.removeProperty('--la-user-width')
    panel.style.removeProperty('--la-user-height')
  }
  grip.ondblclick=resetSize
  grip.onclick=event=>{if(event.detail===0) resetSize()}
  grip.onkeydown=event=>{
    const delta={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[event.key]
    if(!delta) return
    event.preventDefault()
    sizePanel(panel.getBoundingClientRect(),...delta)
  }
  function toggle(show){
    if(show && !scope) return
    if(!show && pinned) floating?.postMessage('restore')
    panel.hidden=!show
    if(!show) frameChat()
    button.setAttribute('aria-expanded',String(show))
    if(show){
      fit()
      draw()
      ;(desktop && !goal.disabled?goal:$('.la-collapse')).focus({preventScroll:true})
    }else if(panel.contains(document.activeElement)) button.focus({preventScroll:true})
  }
  function clear(){
    revision++
    if(localRun) native?.postMessage({op:'stopGoal',chatId:localRun})
    localRun=desktop=undefined
    goal.value=$('.la-desktop p').textContent=''
    issue=''
    draw()
  }
  function draw(){
    // What the frame hid comes back before the panel's own parts are set, and is hidden again at the end.
    chatFrame?.()?.release()
    const chat=chatFrame?.()?.mood?.()
    const phase=localRun || chat==='working'?'working':chat==='waiting'?'review':'idle'
    const mood=phase==='review'?'waiting':phase
    if(wakeLauncher && scope){
      wakeLauncher=false
      if(phase==='idle' && panel.hidden && !document.hidden &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches)
        button.setAttribute('data-wake','')
    }
    if(phase!=='idle' || !panel.hidden) button.removeAttribute('data-wake')
    if(root.dataset.phase!==phase || button.dataset.mood!==mood){
      root.dataset.phase=phase
      button.dataset.mood=mood
      const label=phase==='working'?'Luma · Working':phase==='review'?'Luma · Your turn':'Luma'
      button.title=(phase!=='idle'?label:'Ask Luma')+' · '+panelKey
      button.setAttribute('aria-label',label)
    }
    if(panel.dataset.phase!==phase) panel.dataset.phase=phase
    if($('.la-orb').dataset.mood!==mood) $('.la-orb').dataset.mood=mood
    if(panel.hidden) return
    const dest=machine()
    if(desktop && !localRun && desktop.key!==dest?.key){
      desktop=undefined
      goal.value=''
      issue='The active computer changed. Choose a screen again.'
    }
    context.hidden=!desktop && (!available || !dest)
    context.disabled=!!localRun
    context.textContent=desktop?'Back to Luma':'Work on screen · '+(dest?.name||'')
    context.setAttribute('aria-pressed',String(!!desktop))
    goal.form.hidden=!desktop
    goal.disabled=!!localRun
    review.disabled=!!localRun || !available || !goal.value.trim()
    review.hidden=!!localRun
    $('.la-permissions').hidden=desktop?.key!=='local' || !!localRun || !window.webkit?.messageHandlers?.lumaPermissions
    $('.la-cancel').hidden=!localRun
    const words=desktop?desktop.name:'How can I help?'
    if(hero.textContent!==words) hero.textContent=words
    $('.la-settings').hidden=available
    const warning=issue||(!available && reason)||''
    $('.la-warning').textContent=warning
    $('.la-warning').hidden=!warning
    frameChat()
  }
  async function visit(fn){
    const version=revision
    issue=''
    toggle(false)
    try{await fn()}catch(error){
      if(version===revision){
        issue=error.message||'Open the latest chat to continue.'
        toggle(true)
      }
    }
  }
  function sync(data){
    const next=data.scope||''
    available=!!next && !!data.available
    if(scope!==next){
      scope=next
      clear()
      toggle(false)
    }
    providerRevision=data.providerRevision
    reason=data.reason||'Select a provider in Settings to start.'
    root.hidden=!scope
    draw()
  }
  context.onclick=()=>{
    if(localRun) return
    issue=''
    desktop=desktop?undefined:machine()
    $('.la-desktop p').textContent=''
    draw()
    ;(desktop?goal:$('.la-collapse')).focus()
  }
  goal.oninput=()=>{review.disabled=!goal.value.trim() || !available || !!localRun}
  // Let Enter activate Review task natively. The Mac checks for a trusted
  // click on that button before offering its separate confirmation sheet.
  goal.onkeydown=event=>{
    if(event.key==='Enter' && (event.isComposing || event.keyCode===229 || event.repeat ||
      event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)) event.preventDefault()
  }
  goal.form.onsubmit=async event=>{
    event.preventDefault()
    if(event.submitter!==review || review.disabled || panel.hidden) return
    const text=goal.value.trim(),dest=machine()
    if(!desktop || !available || !dest || dest.key!==desktop.key || !text || text.length>1000 || localRun) return
    issue=''
    if(dest.key==='local' && native){
      localRun=crypto.randomUUID()
      $('.la-desktop p').textContent='Check the request on this Mac.'
      native.postMessage({op:'goal',chatId:localRun,text,providerRevision})
      draw()
    }else if(dest.review){
      await visit(()=>dest.review(text))
    }
  }
  $('.la-cancel').onclick=()=>{
    if(localRun) native.postMessage({op:'stopGoal',chatId:localRun})
  }
  if(native) window.addEventListener('lumaAppTask',({detail})=>{
    if(!localRun || detail?.chatId!==localRun) return
    $('.la-desktop p').textContent=[detail.application,detail.detail||detail.stage].filter(Boolean).join(' · ')
    if(['complete','stopped','failed'].includes(detail.stage)){
      localRun=undefined
      if(detail.stage==='complete') goal.value=''
    }
    draw()
  })
  if(floating){
    const pin=$('.la-pin')
    pin.hidden=false
    pin.onclick=()=>floating.postMessage(pinned?'restore':'pin')
    window.addEventListener('lumaFloat',({detail})=>{
      pinned=detail?.pinned===true
      pin.setAttribute('aria-pressed',String(pinned))
      pin.textContent=pinned?'Restore':'Float'
      panel.classList.toggle('la-floating',pinned)
      if(detail?.error) issue='Leave full screen to float Luma.'
      draw()
    })
    window.addEventListener('lumaConductor',()=>toggle(true))
  }
  button.onclick=()=>toggle(panel.hidden)
  $('.la-collapse').onclick=()=>toggle(false)
  $('.la-settings').onclick=()=>visit(()=>navigate({page:'settings'}))
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented || event.isComposing || !scope || document.querySelector('dialog[open]')) return
    if(event.code==='KeyV' && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey &&
       !event.getModifierState('AltGraph') && !event.target.closest?.('.session-view,.luma-dropdown') &&
       !button.closest('[hidden],[inert]') && button.getClientRects().length){
      event.preventDefault()
      event.stopPropagation()
      if(!event.repeat) void visit(()=>navigate({page:'clips'}))
      return
    }
    // The Mac app delivers ⌘L from its View menu. Leave the browser's
    // address bar and the remote terminal's own keyboard handling alone.
    if(!floating && event.code==='KeyL' && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey &&
       !event.getModifierState('AltGraph') && !event.target.closest?.('.session-view') &&
       !button.closest('[hidden],[inert]') && button.getClientRects().length){
      event.preventDefault()
      event.stopPropagation()
      if(!event.repeat) toggle(true)
      return
    }
    if(event.target.closest?.('.luma-dropdown,.luma-popup-sheet:not([hidden]),.luma-popup-menu[aria-expanded=true]') || (!root.contains(event.target) && !panel.contains(event.target))) return
    if(event.key==='Escape' && !panel.hidden){
      event.preventDefault()
      event.stopImmediatePropagation()
      toggle(false)
    }
  },true)
  window.addEventListener('pagehide',()=>toggle(false))
  window.addEventListener('pageshow',()=>draw())
  document.addEventListener('lumaWorkspaceVisible',()=>{
    wakeLauncher=true
    draw()
  },{once:true})
  for(const event of ['animationend','animationcancel']) button.addEventListener(event,({animationName})=>{
    if(animationName==='la-launch-stretch') button.removeAttribute('data-wake')
  })
  // Prefill only. The native bridge requires a real Review task gesture
  // and confirms the foreground app before it starts a local action.
  function reviewLocalClick(text){
    const dest=machine()
    if(!scope || !available || dest?.key!=='local' || localRun ||
       goal.value.trim() && goal.value.trim()!==text) return false
    desktop=dest
    issue=''
    goal.value=text
    $('.la-desktop p').textContent='Review the button and switch to the app when prompted.'
    toggle(true)
    return true
  }
  return {sync,reviewLocalClick,redraw:draw}
}

// Keep the first read and wake on the same opaque backdrop. The caller can
// restore keyboard focus once the app is visible beneath the dissolve.
let waking
export function wakeLuma({immediate=false}={}){
  // A second snapshot must not bypass a wake that's already in progress.
  if(waking) return waking
  const app=document.querySelector('body > [data-luma-pending]')
  if(!app) return
  const splash=document.querySelector('body > .la-splash')
  const face=splash?.querySelector('.la-sleeper')
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const reveal=()=>{
    app.removeAttribute('data-luma-pending')
    app.inert=false
  }
  function finish(){
    splash?.remove()
    document.dispatchEvent(new Event('lumaWorkspaceVisible'))
  }
  if(immediate || !face || reduced.matches){
    reveal()
    if(immediate) splash?.remove()
    else finish()
    return
  }

  // A cached response can arrive before the first paint. Count time already
  // spent sleeping on screen, but let a hidden window paint when it opens.
  const frame=()=>new Promise(done=>requestAnimationFrame(done))
  const delay=ms=>new Promise(done=>setTimeout(done,ms))
  function animations(element,names){
    return (element.getAnimations?.({subtree:true})||[]).filter(a=>names.includes(a.animationName))
  }
  async function play(names){
    const steps=animations(splash,names)
    if(!steps.length) return
    // Use the actual effects, including CSS duration overrides. A suspended
    // animation should not strand a visible app if a browser drops events.
    const end=Math.max(...steps.map(a=>a.effect.getComputedTiming().endTime))
    let guard
    try{
      await Promise.race([
        Promise.allSettled(steps.map(a=>a.finished)),
        new Promise(done=>{guard=setTimeout(done,(Number.isFinite(end)?end:0)+1500)})
      ])
    }finally{clearTimeout(guard)}
  }
  async function animate(){
    splash.inert=true
    const hidden=document.hidden
    await frame()
    const slept=hidden?0:animations(face,['la-breathe'])[0]?.currentTime||0
    if(slept<210) await delay(210-slept)
    await frame()
    if(reduced.matches) return
    splash.classList.add('la-awake')
    face.dataset.mood='awake'
    await play(['la-stretch','la-eyes-open','la-spark','la-reach','la-dream-away'])
    // Give the open eyes a visible beat before fading to the workspace.
    await frame()
    await delay(130)
    await frame()
  }
  waking=animate().catch(()=>{}).then(()=>{
    reveal()
    splash.classList.add('la-dissolve')
    void play(['la-wake-out']).catch(()=>{}).finally(finish)
    waking=null
  })
  return waking
}
