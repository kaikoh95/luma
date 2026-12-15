// The active screen is kept outside render() so polling never recreates
// a pointer surface under the user's hand. No screen or keystroke is stored.
export function assistancePanel({owner=false,state,api,refresh,button,esc,icon,modal,$,toast,close,handlers,chatId,selected=()=>true,machineName=()=>'Coordinator Mac'}){
  const main=$('main'), host=document.createElement('section')
  host.id='live-assist'
  main.querySelector('header').after(host)
  const bridge=owner ? handlers?.lumaAssist : undefined
  let active='',signature='',pending=false,latest=null,plan=null,revision=0
  let resize,expires,sending=false,frameTag='',nextRead=0
  const wrongMachine='Choose the Mac coordinator for screen control. Your selected machine cannot share its screen.'
  const session=()=>state()?.assistance?.session
  const send=(op,extra={})=>{
    if(!owner && op!=='stop' && !selected()) return Promise.reject(new Error(wrongMachine))
    return api('assist',{op,id:session()?.id,...(!owner?{target:'mac'}:{}),...extra})
  }
  function clearPlan(discard=false){
    const old=plan
    revision++
    plan=null
    clearTimeout(expires)
    $('#live-plan')?.replaceChildren()
    if($('#live-marker')) $('#live-marker').hidden=true
    if(discard && old && old.session===session()?.id && state()?.assistance?.namedButtons)
      void send('discard',{plan:old.id,chatId:old.chat}).catch(()=>{})
  }
  function currentReview(){
    return plan && plan.session===session()?.id && plan.chat===chatId() && selected() && plan.until>Date.now()
  }
  function positionMarker(){
    const marker=$('#live-marker'),image=$('#live-frame'),point=plan?.point
    if(!marker || !image) return
    marker.hidden=!point || !latest || !image.clientWidth || !currentReview()
    if(marker.hidden) return
    marker.style.left=(image.offsetLeft+point.x*image.clientWidth)+'px'
    marker.style.top=(image.offsetTop+point.y*image.clientHeight)+'px'
  }
  const notify=async(op,extra)=>{
    await send(op,extra)
    close()
    await refresh(true)
  }
  function status(){
    const a=state()?.assistance
    const s=a?.session
    const id=s?.active?s.id:''
    if(active!==id){
      active=id
      frameTag=''
      nextRead=0
      latest=null
      clearPlan()
      bridge?.postMessage({active:!!active})
      if(!id && $('#assist-consent')) close()
    }
    if(plan && !currentReview()) clearPlan(true)
    const signatureNext=JSON.stringify(s||null)
    if(signatureNext===signature) return
    resize?.disconnect()
    signature=signatureNext
    host.classList.remove('expanded')
    if(!s){
      host.replaceChildren()
      if($('#assist-consent')) close()
      return
    }
    host.innerHTML=`<div class="live-bar">${icon('Monitor')}<span class="cut">${s.active?(owner?'Sharing with '+esc(s.name):esc(machineName())+' · Live'):(owner?esc(s.name)+' requests screen control':'Waiting for Mac approval · '+esc(machineName()))}</span>
      <time id="live-time"></time>${!s.active&&owner?button('assist-review','Review','primary'):''}${button('assist-stop',s.active?'Stop':owner?'Decline':'Cancel','danger')}</div>`
    if(!active || owner) return
    host.insertAdjacentHTML('beforeend',`<div class="live-stage">
      <div class="live-picture">
        <img alt="Live Mac desktop. Click to interact." id="live-frame" draggable="false">
        <span hidden id="live-marker" aria-hidden="true"></span>
      </div>
      <div class="live-tools">
        <button class="btn" data-do="assist-zoom">Expand</button>
        <button class="btn" data-do="assist-type">Type</button>
        <select id="live-key" aria-label="Send a key"><option value="">Key…</option>${['return','escape','tab','backspace','left','right','up','down'].map(k=>`<option>${k}</option>`).join('')}</select>
        <button class="btn" data-do="assist-up" aria-label="Scroll up">↑</button><button class="btn" data-do="assist-down" aria-label="Scroll down">↓</button>
      </div><div id="live-feedback" role="status">Connecting…</div>
      <div id="live-plan"></div>
    </div>`)
    const image=$('#live-frame')
    resize=new ResizeObserver(positionMarker)
    resize.observe(image)
    resize.observe(image.parentElement)
    image.addEventListener('click',e=>{
      const r=image.getBoundingClientRect()
      if(r.width&&r.height) input({op:'click',x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height})
    })
    $('#live-key').onchange=e=>{
      if(e.target.value) input({op:'key',key:e.target.value})
      e.target.value=''
    }
    tick()
  }
  const feedback=text=>{if($('#live-feedback')) $('#live-feedback').textContent=text}
  // A refresh can outlive the user's click. Keep the review visibly
  // unavailable until we have the new frame. Never queue a click for later.
  function reviewState(){
    if(plan && !currentReview()){
      clearPlan(true)
      feedback('Review expired or chat changed. Ask again to preview the new steps.')
    }
    positionMarker()
    const run=$('[data-do="assist-run"]')
    if(!run) return
    const busy=pending || sending || !latest || Date.now()-latest>5000
    run.setAttribute('aria-disabled',String(busy))
    run.style.cursor=busy?'progress':''
    if(busy) run.setAttribute('aria-describedby','live-feedback')
    else run.removeAttribute('aria-describedby')
  }
  async function tick(){
    const s=session()
    if(!s) return
    const left=Math.max(0,Math.ceil((s.until-Date.now())/1000))
    if($('#live-time')) $('#live-time').textContent=Math.floor(left/60)+':'+String(left%60).padStart(2,'0')
    if(!active || pending || !selected()) return
    if(owner){
      if(bridge) send('heartbeat').catch(()=>{})
      return
    }
    // An immediate refresh on opening can coincide with the interval.
    // Leave the current frame in place when the interval lands too soon.
    if(document.hidden || sending || performance.now()<nextRead || (latest && Date.now()-latest>=0 && Date.now()-latest<400)) return
    pending=true
    reviewState()
    try {
      const seen=latest?frameTag:''
      const frame=await send('frame',{frameTag:seen})
      const picture=$('#live-frame')
      if(active!==s.id || !picture || !selected() || session()?.id!==s.id) return
      const unchanged=seen && frame.unchanged===true && seen===frame.frameTag && !frame.image && picture.complete && picture.naturalWidth
      if(!unchanged){
        if(typeof frame.image!=='string' || !frame.image.startsWith('data:image/jpeg;base64,'))
          throw new Error('The screen changed. Refreshing the view.')
        if(!latest) feedback(s.agent?'Click to control or try Agent: click “Compose” in chat.':'Click to control. Agent steps are off.')
        picture.src=frame.image
        frameTag=typeof frame.frameTag==='string' && /^[a-f0-9-]{36}$/i.test(frame.frameTag)?frame.frameTag:''
      }
      latest=Date.now()
      // Avoid starving approved input with overlapping frame requests.
      nextRead=performance.now()+(unchanged?950:420)
    }catch(e){if(active===s.id){latest=null;frameTag='';nextRead=performance.now()+975;feedback(e.message);toast(e.message)}}
    finally{pending=false;reviewState()}
  }
  setInterval(tick,owner?1100:500)
  async function input(command){
    if(!active||sending) return
    const id=active,review=plan
    if(command) clearPlan()
    if(!selected()) return feedback(wrongMachine)
    if(!command && !currentReview()) return reviewState()
    if(!command && pending) return feedback('Screen updating. Review the new frame before running these steps.')
    if(!latest || Date.now()-latest>5000) return feedback('Wait for a fresh screen.')
    sending=true
    reviewState()
    try{
      if(pending) await new Promise(r=>setTimeout(r,140))
      if(active!==id || session()?.id!==id || !selected()) return
      if(!command && (review!==plan || !currentReview())) return
      if(!latest || Date.now()-latest>5000) return feedback('Wait for a fresh screen.')
      if(pending) return feedback('Screen updating. Try again.')
      pending=true
      feedback('Sending…')
      try{
        if(command) await send('input',{input:command})
        else {
          clearPlan()
          await send('run',{plan:review.id,chatId:review.chat})
        }
        if(active!==id || session()?.id!==id) return
        nextRead=0
        feedback(command?'Input sent':'Steps sent. Check the screen.')
      } finally{pending=false}
    }catch(e){if(active===id) feedback(e.message)}
    finally{sending=false;reviewState()}
  }
  async function command(action,id){
    const a=state()?.assistance, s=a?.session
    if(action==='assist-access'){
      const account=state().accounts.find(p=>p.id===id)
      const allowed=a?.accounts.includes(id)
      return modal('Screen control · This Mac',`<p>${esc(account.name)} · ${allowed?'Can ask to connect':'Off'}</p>
        <p class="setup-notice">${allowed?'Turning this off also ends an active session.':'Allow paired devices and signed-in browsers on this account to request screen control. This permission is separate from shared actions.'}</p>
        <p>This Mac must approve each session. The requester can see the main display, click, scroll and type for up to five minutes. You decide whether agent steps are allowed each time.</p>
        <div class="row">${button(allowed?'assist-revoke':'assist-allow',allowed?'Turn off':'Allow requests',allowed?'danger':'primary',id)}${button('close','Cancel')}</div>`)
    }
    if(action==='assist-revoke'||action==='assist-allow') return notify('access',{accountId:id,allow:action==='assist-allow'})
    if(action==='assist-stop'){
      clearPlan()
      return notify('stop')
    }
    if(action==='assist-request'){
      if(!selected()) return modal('Screen control',wrongMachine)
      if(!a?.canRequest) return modal('Screen control is off','Ask the Mac owner to open Accounts, choose your account and allow screen control requests for This Mac.')
      return notify('request',{target:'mac'})
    }
    if(action==='assist-review' && s && owner){
      return modal('Share the main display?',`<p id="assist-consent">${esc(s.name)} on ${esc(s.account)} wants to see and control this Mac for five minutes.</p>
        <p class="setup-notice">Close private windows first. This person can click, type and scroll. Stay nearby and use Stop Sharing in the menu bar at any time.</p>
        ${bridge?`<label class="toggle"><input type="checkbox" id="allow-agent">Also allow reviewed agent steps</label>
          <p class="meta">Includes typing, keys, scrolling and pressing a named button in a supported app. The viewer must confirm each plan.</p>
          <div class="row">${button('assist-approve','Share for 5 minutes','primary',s.id)}${button('assist-stop','Decline','danger')}</div>`:
          '<p>Review this request in the Luma Mac app. macOS Screen Recording and Accessibility permission are required.</p>'}`)
    }
    if(action==='assist-approve' && owner && bridge && s?.id===id) return notify('approve',{agent:!!$('#allow-agent')?.checked,id})
    if(!s?.active || owner) return
    if(action==='assist-zoom'){
      const big=host.classList.toggle('expanded')
      $('[data-do="assist-zoom"]').textContent=big?'Shrink':'Expand'
    }
    if(action==='assist-type') modal('Type on the Mac',`<p>Check the focused field first. Keep passwords and codes out of remote input.</p><label for="live-text">Text</label><input autocomplete="off" maxlength="500" id="live-text"><div class="row">${button('assist-send','Send text','primary')}</div>`)
    if(action==='assist-send'){
      const text=$('#live-text').value
      close()
      await input({op:'type',text})
    }
    if(action==='assist-up'||action==='assist-down') await input({op:'scroll',x:.5,y:.5,dy:action==='assist-up'?-480:480})
    if(action==='assist-run' && plan?.id===id) await input(null)
    if(action==='assist-discard') clearPlan(true)
  }
  async function chat(text){
    if(/^(?:please )?(?:take control of|control|connect to|show (?:me )?the screen (?:on|of)) (?:my |the )?(?:mac|hub mac|mac screen|this mac)[.!]?$/i.test(text)){
      if(!selected()) return wrongMachine
      if(!state()?.assistance?.canRequest) return 'Screen control is off. Ask the Mac owner to allow requests for your account in Accounts.'
      await send('request',{target:'mac'})
      return 'Waiting for someone at the Mac to approve. They can stop sharing at any time.'
    }
    if(!/^(?:agent|control mac)\s*:/i.test(text)) return
    if(!selected()) return wrongMachine
    if(!session()?.active || !session()?.agent) return 'Start a screen session with agent steps enabled at the Mac first.'
    if(sending) return 'Wait for the current input to finish.'
    clearPlan()
    const id=active,chat=chatId(),request=revision
    const instruction=text.slice(text.indexOf(':')+1).trim()
    if(/^(?:please\s+)?(?:click|tap)\b/i.test(instruction) && !state()?.assistance?.namedButtons)
      return 'Update Luma on the Mac for reviewed buttons. You can still click in the live preview.'
    const result=await send('plan',{text:instruction,chatId:chat})
    if(!id || id!==active || !$('#live-plan')) return 'Screen session ended.'
    if(request!==revision || chat!==chatId() || !selected()) return 'Screen review cancelled.'
    const until=Math.min(session().until,result.expires??Date.now()+30000)
    plan={id:result.plan,chat,session:id,until,point:result.marker}
    expires=setTimeout(reviewState,Math.max(0,until-Date.now()+1))
    $('#live-plan').innerHTML=`<ol>${result.steps.map(s=>'<li>'+esc(s)+'</li>').join('')}</ol>
      <div class="row">${button('assist-run','Run on Mac','primary',plan.id)}${button('assist-discard','Discard')}</div>`
    reviewState()
    return 'Review the proposed steps below the screen. No input has been sent.'
  }
  if(owner) window.addEventListener('lumaStopAssist',()=>send('stop').catch(()=>{}).finally(()=>refresh(true)))
  return {status,command,chat,changeChat:()=>clearPlan(true)}
}
