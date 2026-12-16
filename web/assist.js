// The active screen is kept outside render() so polling never recreates
// a pointer surface under the user's hand. No screen or keystroke is stored.
export function screenFor(a,id){
  if(Array.isArray(a?.targets)) return a.targets.find(d=>d.id===id)
  if(id==='mac' && a?.available) return {id,platform:'macos',canRequest:a.canRequest,namedButtons:a.namedButtons}
}
export function assistancePanel({owner=false,state,api,refresh,button,esc,icon,modal,$,toast,close,handlers,chatId,terminal,before,
  destination=()=>'mac',selected=()=>true,machineName=()=>'Coordinator Mac'}){
  const main=$('main'), host=document.createElement('section')
  host.id='live-assist'
  if(before) before.before(host)
  else main.querySelector('header').after(host)
  const bridge=owner ? handlers?.lumaAssist : undefined
  let active='',signature='',pending=false,latest=null,plan=null,revision=0
  let resize,expires,sending=false,frameTag='',nextRead=0
  let work=null,workStamp='',workBusy=false,workVersion=0,hostActive=false,formChat=''
  const wrongMachine='Choose an available computer in the machine picker to request its screen.'
  const access=()=>state()?.assistance
  const session=()=>access()?.session
  const hostPlatform=()=>access()?.hostPlatform||'macos'
  const canReview=()=>!!bridge || ['windows','linux'].includes(hostPlatform())
  const hosting=s=>!!s && owner && (s.hosting??(!s.target || s.target===state().self))
  const assigned=s=>s?.target||'mac'
  const target=()=>screenFor(access(),destination())
  const viewer=s=>!!s && !hosting(s) && !s.hosting && s.until>Date.now() &&
    (!s.sender || !state()?.self || s.sender===state().self) && assigned(s)===destination() &&
    selected() && target()?.canRequest===true && (!owner || destination()!==state().self)
  const locked=()=>workBusy || work?.stage==='running' || (work?.stage==='waiting' && work.chatId!==chatId())
  const send=(op,extra={})=>{
    const s=session()
    if(owner && ['access','upstream','terminalAccess'].includes(op)) return api('assist',{op,...extra})
    if(op==='request'){
      if(s || !selected() || !target()?.canRequest || (owner && destination()===state().self))
        return Promise.reject(new Error(wrongMachine))
      return api('assist',{op,target:destination()})
    }
    if(!s || (op!=='stop' && (hosting(s)?!['approve','heartbeat'].includes(op):!viewer(s))))
      return Promise.reject(new Error('Screen access changed. Check your connection.'))
    return api('assist',{op,id:s.id,...(!hosting(s)?{target:assigned(s)}:{}),...extra})
  }
  function clearPlan(discard=false){
    const old=plan
    revision++
    plan=null
    clearTimeout(expires)
    $('#live-plan')?.replaceChildren()
    if($('#live-marker')) $('#live-marker').hidden=true
    if(discard && old && old.session===session()?.id && target()?.namedButtons)
      void send('discard',{plan:old.id,chatId:old.chat}).catch(()=>{})
  }
  function currentReview(){
    return plan && plan.session===session()?.id && plan.chat===chatId() && viewer(session()) && !locked() && plan.until>Date.now()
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
    const s=session(),local=hosting(s)
    const visible=s && (local || viewer(s))
    const id=s?.active && visible && s.until>Date.now()?s.id:''
    if($('dialog[open] #assist-consent') && (!local || s.active || $('[data-do="assist-approve"]')?.dataset.id!==s.id && canReview())) close()
    if(s?.permissionRequired && $('dialog[open] #assist-setup')) $('#assist-setup').hidden=false
    if($('dialog[open] #live-goal') && (formChat!==chatId() || !s?.automation)) close()
    if(active!==id){
      active=id
      frameTag=''
      nextRead=0
      latest=null
      work=null
      workStamp=''
      workBusy=false
      workVersion++
      clearPlan()
      if($('dialog[open] #live-text, dialog[open] #live-goal')) close()
    }
    if(hostActive!==!!(active&&local)){
      hostActive=!!(active&&local)
      bridge?.postMessage({active:hostActive})
    }
    if(plan && !currentReview()) clearPlan(true)
    const signatureNext=JSON.stringify(s && [s.id,s.target,s.active,s.agent,s.automation,s.name,s.account,local,!!visible,id,s.connecting,s.permissionRequired])
    if(signatureNext===signature) return syncWork(s)
    resize?.disconnect()
    signature=signatureNext
    host.classList.remove('expanded')
    if(!s){
      host.replaceChildren()
      if($('dialog[open] #assist-consent')) close()
      return
    }
    const title=local?(s.active?'Sharing with '+s.name:s.connecting?'Connecting '+s.name:s.name+' requests screen control'):
      !visible?'Screen connection unavailable':s.active?machineName()+' · Live':
      s.permissionRequired?'Waiting for Mac permissions · '+machineName():
      (target()?.platform==='macos'?'Waiting for Mac approval · ':'Waiting for approval · ')+machineName()
    host.innerHTML=`<div class="live-bar">${icon('Monitor')}<span class="cut" title="${esc(title)}">${esc(title)}</span>
      <time id="live-time"></time>${!s.active&&local&&!s.connecting?button('assist-review','Review','primary',s.id):''}${button('assist-stop',s.active?'Stop':local?'Decline':'Cancel','danger',s.id)}</div>`
    if(s.permissionRequired && !s.active){
      const tip=document.createElement('p')
      tip.className='setup-notice'
      tip.setAttribute('role','status')
      tip.textContent=local?'Review Screen Recording and Accessibility in Mac permissions. Then choose Review to approve this request.':
        'On '+machineName()+', open Luma → Mac permissions. Check Screen Recording and Accessibility, then review the request on that Mac.'
      host.append(tip)
    }
    if(!active || local) return
    host.insertAdjacentHTML('beforeend',`<div class="live-stage">
      <div class="live-picture">
        <img alt="Live desktop on ${esc(machineName())}. Click to interact." id="live-frame" draggable="false">
        <span hidden id="live-marker" aria-hidden="true"></span>
      </div>
      <div id="live-work" hidden></div>
      <div class="live-tools">
        <button class="btn" data-do="assist-zoom">Expand</button>
        <button class="btn" data-do="assist-type">Type</button>
        <select id="live-key" aria-label="Send a key"><option value="">Key…</option>${['return','escape','tab','backspace','left','right','up','down'].map(k=>`<option>${k}</option>`).join('')}</select>
        <button class="btn" data-do="assist-up" aria-label="Scroll up">↑</button><button class="btn" data-do="assist-down" aria-label="Scroll down">↓</button>
      </div><div id="live-terminal" class="row" hidden></div><div id="live-feedback" role="status">Connecting…</div>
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
    syncWork(s)
    tick()
  }
  const feedback=text=>{if($('#live-feedback')) $('#live-feedback').textContent=text}
  const liveWork=()=>['running','waiting'].includes(work?.stage)
  function setWork(next){
    if(!next || typeof next.chatId!=='string' || !['running','waiting','complete','stopped','failed'].includes(next.stage)) return
    work=next
    if(liveWork()) clearPlan()
    renderWork()
  }
  function renderTerminal(s){
    const row=$('#live-terminal')
    if(!row) return
    const enabled=!!terminal && s?.terminalV1===true && s.id===active && viewer(s) && !s.manual
    const key=enabled?s.id+':'+(s.terminalRef||''):''
    if(row.dataset.key!==key){
      row.dataset.key=key
      row.hidden=!enabled
      row.innerHTML=enabled?button('assist-terminal','tmux sessions','',s.id)+
        (s.terminalRef?button('assist-detach','Detach','',s.id):''):''
    }
    for(const b of row.children) b.disabled=workBusy || liveWork()
    if(enabled && s.terminalRef){
      if(plan) clearPlan()
      $('#live-work').hidden=true
    }
  }
  function syncWork(s){
    renderTerminal(s)
    if(!active || !s?.automation || hosting(s)) return
    const stamp=JSON.stringify(s.work||null)
    if(stamp!==workStamp && !workBusy){
      workStamp=stamp
      if(s.work) return setWork(s.work)
    }
    renderWork()
  }
  function renderWork(){
    const area=$('#live-work')
    renderTerminal(session())
    if(!area || !session()?.automation || session()?.terminalRef) return
    const same=work?.chatId===chatId(),stage=same?work.stage:''
    const controls=liveWork()?same?
      (stage==='running'?button('assist-takeover','Take over','primary',active):button('assist-resumeGoal','Hand back','primary',active))+
        button('assist-stopGoal','End task','danger',active):'':
      button('assist-task','App task','',active)
    const detail=same?[work.application,work.detail,Number.isInteger(work.steps)?work.steps+' '+(work.steps===1?'step':'steps'):''].filter(Boolean).join(' · '):
      liveWork()?'Return to the original chat for task controls.':'Run a task in the current app.'
    if(area.hidden){
      area.hidden=false
      area.innerHTML='<span class="run-luma" aria-hidden="true"><i></i><b></b><em></em></span><div class="work-state" role="status" aria-atomic="true"></div><div class="work-actions"></div>'
    }
    const info=area.querySelector('.work-state'),actions=area.lastElementChild
    const mood=stage==='waiting'?'handback':stage==='running'?'working':''
    if(area.dataset.mood!==mood) area.dataset.mood=mood
    const label=({running:'Working',waiting:'Your turn',complete:'Complete',stopped:'Stopped',failed:'Needs attention'})[stage]
    const text=[label,detail].filter(Boolean).join(' · ')
    if(info.textContent!==text) info.textContent=text
    info.dataset.stage=stage
    const key=liveWork()?(same?stage:'other'):'idle'
    if(actions.dataset.stage!==key){
      const focused=actions.contains(document.activeElement)
      actions.dataset.stage=key
      actions.innerHTML=controls
      if(focused){info.tabIndex=-1;info.focus({preventScroll:true})}
    }
    for(const b of actions.children) b.disabled=workBusy
    for(const el of host.querySelectorAll('.live-tools button:not([data-do=assist-zoom]), #live-key')) el.disabled=locked()
    $('#live-frame')?.setAttribute('aria-disabled',String(locked()))
  }
  async function taskControl(op,id,initialText){
    const s=session(),chat=chatId()
    if(!s?.active || !s.automation || id!==active || !viewer(s) || workBusy || !chat || document.hidden) return
    if((op==='goal'||op==='resumeGoal'||op==='task') && (!latest || Date.now()-latest>=5000))
      return toast('Wait for a fresh screen before starting an app task.')
    if(op==='task'){
      if(liveWork()) return
      formChat=chat
      modal('App task',`<p><strong>${esc(machineName())}</strong></p><label for="live-goal">What should Luma do in the current app?</label>
        <textarea id="live-goal" rows="3" maxlength="1000" autocomplete="off" spellcheck="false" placeholder="For example, switch to the week view"></textarea>
        <p>The coordinator’s AI provider receives your task, app name and visible control labels in one foreground window. Luma can activate buttons there without asking at each step. It skips text fields.</p>
        <p class="meta">Keep private details out. You can take over or end the task at any time. This goal stays out of chat history.</p>
        <div class="row">${button('assist-goal','Start','primary',id)}${button('close','Cancel')}</div>`)
      if(initialText && $('dialog[open] #live-goal')) $('dialog[open] #live-goal').value=initialText
      return
    }
    const text=op==='goal'?$('#live-goal')?.value.trim():undefined
    if(op==='goal'){
      if(liveWork() || chat!==formChat || !$('dialog[open] #live-goal')) return
      if(!text || text.length>1000) return toast('Enter a task of up to 1,000 characters.')
      close()
    }else if(!liveWork() || work.chatId!==chat || (op==='takeover' && work.stage!=='running') ||
        (op==='resumeGoal' && work.stage!=='waiting')) return
    const version=++workVersion
    workBusy=true
    clearPlan(true)
    renderWork()
    try{
      const result=await send(op,{chatId:chat,...(text?{text}:{})})
      if(version!==workVersion || id!==active || chat!==chatId() || !viewer(session())) return
      if(result?.ok!==true || result.work?.chatId!==chat) throw new Error()
      setWork(result.work)
    }catch{
      if(version===workVersion && id===active) feedback('Task update unconfirmed. Check the screen before trying again.')
    }finally{
      if(workVersion===version){
        workBusy=false
        renderWork()
        void refresh(true)
      }
    }
  }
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
    const time=$('#live-time')
    if(time){
      const elapsed=s.active && Number.isSafeInteger(s.started)
      const seconds=elapsed?Math.max(0,Math.floor((Date.now()-s.started)/1000)):left
      const label=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')
      if(time.textContent!==label) time.textContent=label
      time.title=elapsed?'Time connected':s.active?'Time remaining':'Request expires in'
    }
    if(left<=0 || (active && !hosting(s) && !viewer(s))) return status()
    if(!active || pending) return
    if(hosting(s)){
      if(canReview() && performance.now()>=nextRead){
        nextRead=performance.now()+1000
        send('heartbeat').catch(()=>{})
      }
      return
    }
    // An immediate refresh on opening can coincide with the interval.
    // Leave the current frame in place when the interval lands too soon.
    if(document.hidden || sending || workBusy || performance.now()<nextRead || (latest && Date.now()-latest>=0 && Date.now()-latest<400)) return
    pending=true
    const version=workVersion
    reviewState()
    try {
      const seen=latest?frameTag:''
      const frame=await send('frame',{frameTag:seen})
      const picture=$('#live-frame')
      if(active!==s.id || !picture || !viewer(session()) || session()?.id!==s.id || document.hidden) return
      if(frame.work && !workBusy && version===workVersion) setWork(frame.work)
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
      nextRead=performance.now()+(unchanged?950:assigned(s)==='mac'?420:690)
    }catch(e){if(active===s.id){latest=null;frameTag='';nextRead=performance.now()+975;feedback(e.message);toast(e.message)}}
    finally{pending=false;reviewState()}
  }
  setInterval(tick,500)
  async function input(command){
    if(!active||sending) return
    if(locked()) return feedback('Take over the app task before sending input.')
    const id=active,review=plan
    if(command) clearPlan()
    if(!viewer(session())) return feedback(wrongMachine)
    if(!command && !currentReview()) return reviewState()
    if(!command && pending) return feedback('Screen updating. Review the new frame before running these steps.')
    if(!latest || Date.now()-latest>5000) return feedback('Wait for a fresh screen.')
    sending=true
    reviewState()
    try{
      if(pending) await new Promise(r=>setTimeout(r,140))
      if(active!==id || session()?.id!==id || !viewer(session()) || locked()) return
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
    const local=hosting(s),mac=hostPlatform()==='macos'
    if(action==='assist-terminal-access' && owner && a?.upstream?.terminalAvailable){
      const allowed=a.upstream.terminalDirect
      return modal('Linked tmux access',`<p>${esc(state().linkedMac?.accountName||'Linked pool')} · ${allowed?'Allowed':'Off'}</p>
        <p class="setup-notice">The pool owner can view terminals, type commands, create and end tmux sessions from the coordinator and its signed-in web workspace without asking each time. Commands run as your desktop user.</p>
        <p>No screen is shared. Turning this off detaches Luma and leaves tmux sessions running.</p>
        <div class="row">${button(allowed?'assist-terminal-off':'assist-terminal-on',allowed?'Turn off':'Allow tmux access',allowed?'danger':'primary')}${button('close','Cancel')}</div>`)
    }
    if(['assist-terminal-on','assist-terminal-off'].includes(action) && owner && a?.upstream?.terminalAvailable &&
       (action==='assist-terminal-off' || state().linkedMac?.online)) return notify('terminalAccess',{allow:action==='assist-terminal-on'})
    if(action==='assist-upstream' && owner && a?.upstream && (a.upstream.enabled || state().linkedMac?.online)){
      const allowed=a.upstream.enabled
      return modal('Linked screen requests',`<p>Allow my account in the linked pool to request this screen.</p>
        <p class="setup-notice">Review every request here. A viewer can see the main display, type, scroll and click until either side stops or disconnects. You decide whether to allow app tasks each time.</p>
        <div class="row">${button(allowed?'assist-disconnect':'assist-connect',allowed?'Turn off':'Allow requests',allowed?'danger':'primary')}${button('close','Cancel')}</div>`)
    }
    if(['assist-connect','assist-disconnect'].includes(action) && owner && a?.upstream && (action==='assist-disconnect' || state().linkedMac?.online))
      return notify('upstream',{allow:action==='assist-connect'})
    if(action==='assist-access' && owner && (a?.hostAvailable??a?.available)){
      const account=state().accounts.find(p=>p.id===id)
      if(!account) return
      const allowed=a?.accounts?.includes(id)
      const trust=mac && id==='owner' && Number.isInteger(a.trustedCount)
      return modal('Screen control · This '+(mac?'Mac':'computer'),`<p>${esc(account.name)} · ${!allowed?'Off':trust && a.trustedCount?'Full control for '+a.trustedCount+' trusted pairing'+(a.trustedCount===1?'':'s'):'Ask each time'}</p>
        <p class="setup-notice">${allowed?'Turning this off also ends an active session.':'Allow paired devices and signed-in browsers on this account to request screen control. This permission is separate from shared actions.'}</p>
        <p>Ask each time requires approval here. The viewer can see the main display, click, scroll and type until either side stops or disconnects.</p>
        ${trust?'<p>Full control skips future prompts for one pairing. For a web workspace, that includes every browser signed into the linked account. Finish setup on this Mac.</p>'+
          (window.webkit?.messageHandlers?.lumaPermissions?button('mac-full-control',a.trustedCount?'Manage full control…':'Set up full control…','primary'):'<p class="meta">In the Mac app, open Luma → Mac permissions.</p>'):''}
        <div class="row">${button(allowed?'assist-revoke':'assist-allow',allowed?'Turn off':'Allow requests',allowed?'danger':'primary',id)}${button('close','Cancel')}</div>`)
    }
    if(owner && (action==='assist-revoke'||action==='assist-allow')) return notify('access',{accountId:id,allow:action==='assist-allow'})
    if(action==='assist-stop' && s && (!id || id===s.id)){
      clearPlan()
      return notify('stop')
    }
    if(action==='assist-request'){
      if(!selected()) return modal('Screen control',wrongMachine)
      if(!target()?.canRequest) return modal('Screen control is off','Ask the owner to allow screen control requests for your account in Machine pool on the selected computer.')
      return notify('request')
    }
    if(action==='assist-review' && local && id===s.id && !s.connecting && !s.active && s.until>Date.now()){
      return modal(mac?'Share the main display?':'Share a window or screen?',`<p id="assist-consent">${esc(s.name)} on ${esc(s.account)} wants to see and control this ${mac?'Mac':'computer'} until either side stops or disconnects.</p>
        ${mac && handlers?.lumaPermissions?`<div id="assist-setup" ${s.permissionRequired?'':'hidden'}><p class="setup-notice">Check Screen Recording and Accessibility for Luma and its helper on this Mac. Return here to approve again.</p>${button('mac-permissions','Mac permissions…')}</div>`:''}
        ${s.inventoryV1===true?'<p>The pool owner can check tmux counts and session names during this session.</p>':''}
        <p class="setup-notice">Close private windows first. This person can click, type and scroll. Stay nearby and use Stop${mac?' Sharing in the menu bar':''} at any time.</p>
        ${canReview()?`${s.manual?'<p>Manual control only. Agent stays paused during this handoff.</p>':`<label class="toggle"><input type="checkbox" id="allow-agent">Also allow reviewed agent steps</label>
          <p class="meta">The viewer must confirm each plan before Luma sends input.</p>`}
          ${a.automation===true?`<label class="toggle"><input type="checkbox" id="allow-automation">Allow app tasks</label>
            <p class="meta">Includes reviewed steps. The coordinator’s AI provider can receive app and control names. Luma may activate ordinary buttons in one foreground window without approval at each step. It skips text fields.</p>`:''}
          ${s.terminalOffer && !s.manual?`<label class="toggle"><input type="checkbox" id="allow-terminal">Allow tmux attachment</label>
            <p class="meta">The owner can view and type in an existing tmux session inside Luma, including content outside your shared window. Agent screen actions pause while attached. Stopping sharing disconnects this client.</p>`:''}
          ${mac?'':'<p class="meta">Choose what to share in the system picker after approval. The session starts only when you confirm there.</p>'}
          <div class="row">${button('assist-approve','Share screen','primary',s.id)}${button('assist-stop','Decline','danger',s.id)}</div>`:
          '<p>Review this request in the Luma Mac app. macOS Screen Recording and Accessibility permission are required.</p>'}`)
    }
    if(action==='assist-approve' && local && canReview() && !s.connecting && !s.active && s.id===id && s.until>Date.now() && $('dialog[open] #assist-consent')){
      const automation=a.automation===true && !!$('#allow-automation')?.checked
      return notify('approve',{agent:automation || !!$('#allow-agent')?.checked,...(a.automation===true?{automation}:{}),...(s.terminalOffer && $('#allow-terminal')?.checked?{terminal:true}:{})})
    }
    if(!s?.active || !viewer(s)) return
    if(action==='assist-terminal'||action==='assist-detach'){
      if(!terminal || !s.terminalV1 || s.manual || s.id!==active || id!==active || workBusy || liveWork() || document.hidden) return
      if(action==='assist-terminal') return terminal.open(s)
      if(s.terminalRef) return terminal.detach(s)
      return
    }
    if(s.terminalRef && ['assist-task','assist-goal','assist-resumeGoal','assist-run'].includes(action)) return feedback('Detach tmux first.')
    if(['assist-task','assist-goal','assist-takeover','assist-resumeGoal','assist-stopGoal'].includes(action)) return taskControl(action.slice(7),id)
    if(locked() && action!=='assist-zoom') return feedback('Take over the app task before sending input.')
    if(action==='assist-zoom'){
      const big=host.classList.toggle('expanded')
      $('[data-do="assist-zoom"]').textContent=big?'Shrink':'Expand'
    }
    if(action==='assist-type') modal('Send text',`<strong>${esc(machineName())}</strong><p>Check the focused field first. Keep passwords and codes out of remote input.</p><label for="live-text">Text</label><input autocomplete="off" maxlength="500" id="live-text"><div class="row">${button('assist-send','Send text','primary',active)}</div>`)
    if(action==='assist-send' && id===active && $('dialog[open] #live-text')){
      const text=$('#live-text').value
      close()
      await input({op:'type',text})
    }
    if(action==='assist-up'||action==='assist-down') await input({op:'scroll',x:.5,y:.5,dy:action==='assist-up'?-480:480})
    if(action==='assist-run' && plan?.id===id) await input(null)
    if(action==='assist-discard') clearPlan(true)
  }
  async function chat(text){
    if(!/^(?:agent|control mac)\s*:/i.test(text)) return
    if(!selected() || (/^control mac/i.test(text) && destination()!=='mac')) return wrongMachine
    if(!session()?.active || !viewer(session()) || !session()?.agent) return 'Start a screen session with agent steps enabled on the selected computer first.'
    if(session()?.terminalRef) return 'Detach tmux before starting Agent screen actions.'
    if(locked()) return 'Take over the app task before sending other input.'
    if(sending) return 'Wait for the current input to finish.'
    clearPlan()
    const id=active,chat=chatId(),request=revision
    const instruction=text.slice(text.indexOf(':')+1).trim()
    if(/^(?:please\s+)?(?:click|tap)\b/i.test(instruction) && !target()?.namedButtons)
      return 'Update Luma on this computer for reviewed buttons. You can still click in the live preview.'
    const result=await send('plan',{text:instruction,chatId:chat})
    if(!id || id!==active || !$('#live-plan')) return 'Screen session ended.'
    if(request!==revision || chat!==chatId() || !viewer(session()) || locked()) return 'Screen review cancelled.'
    const until=Math.min(session().until,result.expires??Date.now()+30000)
    plan={id:result.plan,chat,session:id,until,point:result.marker}
    expires=setTimeout(reviewState,Math.max(0,until-Date.now()+1))
    $('#live-plan').innerHTML=`<ol>${result.steps.map(s=>'<li>'+esc(s)+'</li>').join('')}</ol>
      <div class="row">${button('assist-run',target()?.platform==='macos'?'Run on Mac':'Run steps','primary',plan.id)}${button('assist-discard','Discard')}</div>`
    reviewState()
    return 'Review the proposed steps below the screen. No input has been sent.'
  }
  if(owner) window.addEventListener('lumaStopAssist',()=>{
    if(hosting(session())) send('stop').catch(()=>{}).finally(()=>refresh(true))
  })
  document.addEventListener('close',event=>{
    if(event.target.open || event.target.tagName!=='DIALOG') return
    for(const field of event.target.querySelectorAll('#live-goal,#live-text')) field.value=''
  },true)
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden && active && !hosting(session())){
      latest=null
      frameTag=''
      $('#live-frame')?.removeAttribute('src')
      clearPlan()
    }
  })
  // Resolve the destination again at the moment a task opens. The existing
  // screen consent and Start flow are the only route to input on this desktop.
  function appTask(){
    const s=session(),chat=chatId()
    if(!s?.active || !s.agent || !s.automation || s.manual || s.terminalRef || !viewer(s) ||
      s.id!==active || !chat || liveWork() || workBusy || !$('#live-frame')?.getClientRects().length) return
    const key=JSON.stringify([s.id,chat,assigned(s)])
    return {key,name:machineName(),review(text){
      if(!text || text.length>1000 || key!==appTask()?.key || document.hidden) throw Error('Reopen the active shared screen first.')
      return taskControl('task',s.id,text)
    }}
  }
  return {status,command,chat,appTask,get reviewing(){return !!currentReview()},get taskActive(){return workBusy || (liveWork() && work.chatId===chatId())},changeChat:()=>clearPlan(true)}
}
