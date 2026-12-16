import {voiceSession} from '/voice-session.js'
import {chatProviderPicker} from '/agent-routing.js'
import {composerActions,composerFiles} from '/agent-files.js'
import {renderRich} from '/chat-rich.js'
import {markReferences,mentionField,requestText} from '/workflows.js'

const pages=new Map(Object.entries({chats:'Chats',browsers:'Browsers',organizer:'Notes',goals:'Goals',schedules:'Schedules',
  workflows:'Workflows',clips:'Clipboard',machines:'Constellation',advanced:'Advanced',
  activity:'History',settings:'Settings',usage:'Usage'}))
const stages={requesting:'Connecting…',listening:'Listening',waiting:'Working',speaking:'Speaking',paused:'Mic paused'}
const active=row=>row && ['running','waiting','queued','review','checking','sending'].includes(row.state)
const needs=row=>row && (row.needsInput || row.agent?.handoff || row.agent?.pending || row.state==='review' || row.state==='waiting' && row.jobId)
const exact=(a,b)=>a && b && a.chatId===b.chatId && a.turnId===b.turnId
const face='<span class="run-luma" aria-hidden="true"><i></i><b></b><em></em><span class="la-laptop"></span></span>'
const wave='<span class="la-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>'

// The panel owns one foreground conversation. Replies reach it by exact turn,
// never by title, arrival order, or the machine selected in another chat.
export function mountConductor({submit,open,navigate,stop,screen=()=>undefined,discover,references,settings,
  currentChat=()=>undefined,readChat=()=>undefined}){
  const root=document.getElementById('luma-agent')
  root.innerHTML=`<button type="button" class="la-launch" aria-label="Luma" aria-controls="la-panel" aria-haspopup="dialog" aria-expanded="false">${face}</button>
    <button type="button" class="la-hangup" hidden title="End call" aria-label="End call"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17c-1 0-2-3-1-5 4-6 16-6 20 0 1 2 0 5-1 5l-5-2v-3a15 15 0 0 0-8 0v3Z"/></svg></button>`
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
    <button class="la-chats" type="button" aria-expanded="false" aria-controls="la-list" hidden>Chats
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <button class="la-pin" data-luma-float type="button" aria-pressed="false" hidden>Float</button>
    <button class="la-new" type="button" hidden>New</button>
    <button class="la-collapse" aria-label="Minimize Luma" title="Minimize" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>
    <div id="la-list" role="group" aria-label="Luma chats" hidden></div>
    <div class="la-body">
      <div class="la-hero"><div class="la-orb">${face}</div>
        <h2 role="status">How can I help?</h2>
        <p class="la-intro">Talk or type to take notes, build workflows and coordinate your machines.</p>
      </div>
      <div class="la-log" role="log" aria-label="Conversation" aria-live="polite"></div>
      <div class="la-preview" role="region" aria-label="Recent messages" hidden></div>
      <p class="la-heard" dir="auto" hidden></p>
      <div class="la-progress" role="status" hidden></div>
      <div class="la-children"></div>
      <div class="la-actions">
        <button class="la-settings" type="button" hidden>Open Settings</button>
        <button class="la-view" type="button" hidden>Open chat</button>
        <button class="la-back" type="button" hidden>Back to draft</button>
        <button class="la-reveal" type="button" hidden></button>
        <button class="la-steer" type="button" aria-pressed="false" hidden>Steer</button>
        <button class="la-stop" type="button" hidden>Stop task</button>
      </div>
      <p class="la-warning" role="status" hidden></p>
    </div>
    <div class="la-foot">
      <button class="la-context" type="button" hidden aria-pressed="false"></button>
      <div class="la-desktop" hidden>
        <label for="la-goal">What should Luma do in the current app?</label>
        <input id="la-goal" placeholder="Switch to the week view" maxlength="1000" autocomplete="off" spellcheck="false">
        <small>App names and ordinary controls go to your provider. Handle private steps yourself.</small>
        <button data-luma-app-task type="button">Review task</button>
        <button class="la-cancel" type="button" hidden>Stop task</button>
        <p role="status"></p>
      </div>
      <form><textarea aria-label="Ask Luma" placeholder="Ask Luma…" maxlength="2000" rows="1" dir="auto"></textarea>
        <div class="la-tools">
          <select class="la-target" aria-label="Run on"></select>
          <button class="la-more" type="button" hidden></button>
          <div class="la-extras" id="la-extras" role="group" hidden>
            <button class="la-options" type="button" hidden></button>
          </div>
          <button type="submit" title="Send" aria-label="Send to Luma" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button>
        </div>
      </form>
      <div class="la-call">
        <button class="la-start" data-voice-start type="button">${wave}Start voice</button>
        <button class="la-mic" type="button" hidden>Pause mic</button>
        <button class="la-sound" type="button" hidden>Mute voice</button>
        <button class="la-skip" type="button" hidden>Interrupt</button>
        <button class="la-end" type="button" hidden>End call</button>
      </div>
      <small class="la-privacy"></small>
    </div>`
  document.body.append(panel)
  const $=s=>panel.querySelector(s)
  const button=root.firstElementChild,hangup=root.lastElementChild,box=$('textarea'),log=$('.la-log'),body=$('.la-body')
  const switcher=$('.la-chats'),list=$('#la-list'),preview=$('.la-preview')
  const trigger=document.createElement('button')
  trigger.setAttribute('aria-label','Call Luma')
  trigger.title='Call Luma'
  trigger.type='button'
  trigger.className='la-voice'
  trigger.dataset.lumaCall=''
  trigger.innerHTML=wave
  trigger.hidden=true
  document.getElementById('send')?.before(trigger)
  const native=window.webkit?.messageHandlers?.lumaAppTask
  const goal=$('#la-goal'),review=$('[data-luma-app-task]'),context=$('.la-context')
  let desktop,localRun,providerRevision
  const machine=()=>screen() || (native && providerRevision?{key:'local',name:'This Mac'}:undefined)
  const floating=window.webkit?.messageHandlers?.lumaFloat
  const panelKey=floating?'⌘L':/Mac|iPhone|iPad/.test(navigator.platform)?'⌥⇧L':'Alt+Shift+L'
  button.dataset.hotkey=panelKey
  button.setAttribute('aria-keyshortcuts',floating?'Meta+L':'Alt+Shift+L')
  let pinned=false,visibleMood=''
  let scope='',available=false,reason='',ticket,reply,action,sessions=[],busy=false,issue='',revision=0,childrenKey='',speakingTurn
  // Floating drafts own the destination, references and files they submit.
  // A page change underneath the panel must never redirect a voice request.
  const target=$('.la-target'),options=$('.la-options'),extras=$('.la-extras')
  const picker=chatProviderPicker({button:options,discover,settings:settings && (()=>visit(settings)),
    changed:()=>{issue='';draw()}})
  const uploads=composerFiles(box,extras)
  const refs=mentionField(box,{references,buttonHost:extras,machine:target,enabled:()=>available})
  box.after(refs.element)
  extras.prepend(options)
  const {close:closeActions,update:updateActions}=composerActions($('.la-more'),extras)
  document.addEventListener('focusin',event=>{
    if(!list.hidden && !list.contains(event.target) && event.target!==switcher) closeList()
  })
  const sendButton=$('form button[type=submit]'),fields=[$('.la-tools'),refs.element,$('.la-attachments')]
  let agent,defaultTarget,devices=[],machineKey='',chosen
  const contextForChat=()=>({scope,agent,eligible:available,chatId:(reading||ticket)?.chatId||'',
    target:target.value,machineName:devices.find(d=>d.id===target.value)?.name})
  function syncTools(){
    const selected=chosen || devices.find(d=>d.id===defaultTarget && d.online)?.id ||
      devices.find(d=>d.id==='mac' && d.online)?.id || devices.find(d=>d.online)?.id || 'mac'
    const signature=JSON.stringify([selected,devices.map(d=>[d.id,d.name,d.online,d.shared,d.accountName])])
    if(machineKey!==signature){
      machineKey=signature
      const list=devices.map(d=>{
        const name=[d.shared && d.accountName,d.name,!d.online && 'Offline'].filter(Boolean).join(' · ')
        const option=new Option(name,d.id)
        option.disabled=!d.online
        return option
      })
      if(!devices.some(d=>d.id===selected)){
        const missing=new Option(chosen?'Unavailable':'Coordinator',selected)
        missing.disabled=!!chosen
        list.unshift(missing)
      }
      target.replaceChildren(...list)
      target.value=selected
      target.title='Run on · '+target.selectedOptions[0].text
    }
    picker.sync(contextForChat())
    uploads.sync(available && agent?.chatProviders===true,revision)
    refs.refresh()
    updateActions()
  }
  target.onchange=()=>{
    chosen=target.value
    issue=''
    syncTools()
    draw()
  }
  const hasDraft=()=>!!box.value.trim() || uploads.pending
  let call=voiceSession({
    onState:()=>draw(),
    onDraft:text=>{ $('.la-heard').textContent=text;$('.la-heard').hidden=!text;if(text) bottom() },
    onTranscript:text=>{
      if(!desktop && hasDraft()){
        end()
        const value=(box.value+' '+text).trim()
        if(value.length>box.maxLength) issue='That phrase is too long to add to your draft.'
        else{
          box.value=value
          box.dispatchEvent(new Event('input',{bubbles:true}))
          issue='Dictation added. Review your draft before sending.'
        }
        draw()
        bottom()
        return
      }
      if(!desktop) return void send(text,true)
      end()
      const value=(goal.value+' '+text).trim().replace(/\s+/g,' ')
      if(value.length>1000) issue='The app task is too long. Try a shorter instruction.'
      else goal.value=value
      draw()
    }
  })
  const current=()=>ticket && sessions.find(row=>exact(row,ticket) && row.luma)
  const tracking=()=>ticket && !reply?{...ticket}:null
  const children=()=>current()?.delegates||[]
  function attention(){
    return children().find(needs) || (needs(current())?current():null)
  }
  function bottom(){body.scrollTop=body.scrollHeight}
  function message(text,mine){
    if(!text) return
    const item=document.createElement(mine?'p':'div')
    item.dir='auto'
    item.className=mine?'la-mine':'la-reply'
    if(mine){
      item.textContent=text
      markReferences(item)
    }else renderRich(item,text)
    return item
  }
  function line(text,mine=false){
    if(!text) return
    log.append(message(text,mine))
    while(log.childElementCount>12) log.firstChild.remove()
    if(!reading) bottom()
  }
  // A selected thread can be continued without navigating the main page.
  // Keep drafts in memory, scoped to this workspace and conversation.
  const drafts=new Map()
  let reading,steering,lastPageChat,listKey='',previewKey=''
  const selectable=row=>row.luma && row.chatId && row.turnId && !row.parentChatId
  const selected=()=>reading && sessions.find(row=>selectable(row) && exact(reading,row))
  const visibleTurn=()=>reading?selected():current()
  const waiting=()=>reading?!selected() || active(selected()):!!tracking() || active(current())
  const canStop=()=>!visibleTurn()?.linked && ['queued','running','waiting'].includes(visibleTurn()?.state)
  const canSteer=()=>canStop() && !visibleTurn().browserStart
  const steerButton=$('.la-steer')
  function selectThread(row){
    const from=(reading||ticket)?.chatId||''
    const next=row && !exact(row,ticket)?{chatId:row.chatId,turnId:row.turnId}:undefined
    const to=(next||ticket)?.chatId||''
    if(from!==to){
      if(hasDraft()) drafts.set(from,{text:box.value,files:uploads.snapshot(),refs:refs.snapshot(),
        start:box.selectionStart,end:box.selectionEnd,direction:box.selectionDirection,target:target.value})
      else drafts.delete(from)
      const draft=drafts.get(to)
      drafts.delete(to)
      chosen=draft?.target||row?.requestedTarget||row?.target||current()?.requestedTarget||current()?.target
      box.value=draft?.text||''
      if(draft) box.setSelectionRange(draft.start,draft.end,draft.direction)
      uploads.restore(draft?.files)
      refs.restore(draft?.refs)
    }
    steering=undefined
    issue=''
    reading=next
    syncTools()
  }
  const attentionFor=row=>needs(row) || row.delegates?.some(needs)
  const stateLabel=row=>attentionFor(row)?'Needs you':active(row)?'Working':
    row.state==='failed'?'Failed':row.state==='stopped'?'Stopped':'Complete'
  const titleFor=(row,local)=>requestText(String(local?.title||row.scheduleName||'Luma chat')).split('\n')[0].trim().slice(0,88)
  function closeList(focus=false){
    if(list.hidden) return
    list.hidden=true
    listKey=''
    list.replaceChildren()
    switcher.setAttribute('aria-expanded','false')
    if(focus) switcher.focus({preventScroll:true})
  }
  function showThread(row){
    if(busy) return
    if(call.state().active) end()
    closeList()
    selectThread(row)
    draw()
    bottom()
    box.focus({preventScroll:true})
  }
  function renderList(){
    const id=currentChat(),rows=sessions.filter(selectable)
    const groups=[['Current chat',rows.filter(r=>r.chatId===id)],
      ['In progress',rows.filter(r=>r.chatId!==id && active(r))],
      ['Recent',rows.filter(r=>r.chatId!==id && !active(r))]]
    const entries=groups.map(([label,items])=>[label,items.sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt))
      .slice(0,label==='Recent'?6:items.length).map(row=>({
        chatId:row.chatId,turnId:row.turnId,title:titleFor(row,readChat(row)),state:stateLabel(row),
        machine:devices.find(d=>d.id===(row.requestedTarget||row.target))?.name,
        current:!!exact(reading||ticket,row)
      }))])
    const key=JSON.stringify(entries)
    if(key===listKey) return
    listKey=key
    const focus=list.contains(document.activeElement),previous=document.activeElement?.dataset.turn
    const nodes=[]
    for(const [label,items] of entries){
      if(!items.length) continue
      const heading=document.createElement('strong')
      heading.textContent=label
      nodes.push(heading)
      for(const row of items){
        const entry=document.createElement('button'),title=document.createElement('bdi'),detail=document.createElement('small')
        entry.type='button'
        entry.dataset.turn=row.turnId
        if(row.current) entry.setAttribute('aria-current','true')
        title.textContent=row.title
        detail.textContent=[row.state,row.machine].filter(Boolean).join(' · ')
        entry.append(title,detail)
        entry.onclick=()=>{
          if(!list.contains(entry)) return
          const latest=sessions.find(item=>selectable(item) && exact(item,row))
          if(latest) showThread(latest)
        }
        nodes.push(entry)
      }
    }
    list.replaceChildren(...nodes)
    if(focus) (nodes.find(el=>previous && el.dataset.turn===previous)||list.querySelector('button')||switcher).focus()
  }
  function openList(last=false){
    if(busy || desktop || switcher.hidden) return
    closeActions()
    if(call.state().active) end()
    list.hidden=false
    switcher.setAttribute('aria-expanded','true')
    renderList()
    ;([...list.querySelectorAll('button')].at(last?-1:0)||switcher).focus()
  }
  switcher.onclick=()=>list.hidden?openList():closeList(true)
  switcher.onkeydown=event=>{
    if(!['ArrowDown','ArrowUp'].includes(event.key)) return
    event.preventDefault()
    openList(event.key==='ArrowUp')
  }
  list.onkeydown=event=>{
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return
    event.preventDefault()
    const items=[...list.querySelectorAll('button')],index=items.indexOf(document.activeElement)
    items.at(event.key==='Home'?0:event.key==='End'?-1:(index+(event.key==='ArrowDown'?1:-1))%items.length)?.focus()
  }
  function showMessages(row,local){
    const rows=local?.messages?.slice(-6)||[]
    const key=row?JSON.stringify([row.chatId,row.turnId,rows]):''
    preview.hidden=!row
    if(previewKey===key) return
    previewKey=key
    preview.replaceChildren(...rows.map(m=>message(m.role==='user'?requestText(m.text):m.text,m.role==='user')).filter(Boolean))
    if(row && !rows.length) preview.textContent='Open the chat to see the latest messages.'
    if(row) bottom()
  }
  let opener=button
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
  function toggle(show,focusVoice=false){
    if(show && !scope) return
    closeList()
    if(show){
      const id=currentChat()
      if(id && id!==lastPageChat && !desktop && !hasDraft() && !busy && !call.state().active){
        const row=sessions.find(r=>r.chatId===id && selectable(r))
        if(row) selectThread(row)
      }
      lastPageChat=id
      syncTools()
      chosen=target.value
    }else{
      closeActions()
      picker.close()
    }
    if(!show && pinned) floating?.postMessage('restore')
    panel.hidden=!show
    hangup.hidden=show || !call.state().active
    button.setAttribute('aria-expanded',String(show))
    if(show){
      opener=focusVoice?trigger:button
      fit()
      draw()
      const primary=focusVoice && !$('.la-start').hidden?$('.la-start'):desktop?goal:box
      ;(primary.disabled?$('.la-collapse'):primary).focus({preventScroll:true})
      bottom()
    }else if(panel.contains(document.activeElement)) (opener.getClientRects().length?opener:button).focus({preventScroll:true})
  }
  function clear(reset=true){
    closeActions()
    closeList()
    if(reset) drafts.clear()
    steering=undefined
    reading=undefined
    showMessages()
    $('h2').textContent='How can I help?'
    $('.la-progress').textContent=$('.la-heard').textContent=$('.la-warning').textContent=''
    revision++
    if(localRun) native?.postMessage({op:'stopGoal',chatId:localRun})
    localRun=desktop=undefined
    goal.value=$('.la-desktop p').textContent=''
    ticket=reply=action=speakingTurn=undefined
    busy=false
    issue=childrenKey=box.value=''
    chosen=undefined
    if(reset) picker.clear()
    const draft=drafts.get('')
    drafts.delete('')
    box.value=draft?.text||''
    chosen=draft?.target
    uploads.restore(draft?.files)
    refs.restore(draft?.refs)
    syncTools()
    call.stop()
    log.replaceChildren()
    $('.la-children').replaceChildren()
    draw()
  }
  function controls(){
    if(busy) closeActions()
    sendButton.disabled=!available || busy || (waiting() && !steering) || !box.value.trim()
    if(box.readOnly===busy) return
    box.readOnly=busy
    for(const el of fields) el.inert=busy
  }
  function draw(){
    const voice=call.state(),inCall=voice.active,pending=waiting() || busy
    const handoff=reading?attentionFor(selected()||{}):attention()
    const status=handoff?'Your turn':pending || localRun?'Working':inCall?stages[voice.phase]||'On call':'Luma'
    const phase=handoff?'review':pending || localRun?'working':inCall?voice.phase:'idle'
    // The launcher reflects work throughout the workspace. The call retains
    // its own turn so a background task cannot interrupt a new conversation.
    const attentionNeeded=visibleMood==='handback' || visibleMood==='waiting' || sessions.some(row=>active(row) && attentionFor(row))
    const other=attentionNeeded?'review':visibleMood==='working' || sessions.some(active)?'working':'idle'
    const headline=phase==='idle'?other:phase
    const mood=headline==='review'?(visibleMood==='handback'?'handback':'waiting'):
      headline==='working' || headline==='waiting'?'working':headline==='listening'?'waiting':'idle'
    if(root.dataset.phase!==headline || button.dataset.mood!==mood){
      root.dataset.phase=headline
      button.dataset.mood=mood
      const label=headline==='idle'?'Luma':'Luma · '+(headline==='review'?'Your turn':
        headline==='working'?'Working':stages[headline]||'On call')
      button.title=(headline==='idle'?'Ask Luma':label)+' · '+panelKey
      button.setAttribute('aria-label',label)
    }
    if(panel.dataset.phase!==headline) panel.dataset.phase=headline
    if($('.la-orb').dataset.mood!==mood) $('.la-orb').dataset.mood=mood
    if(hangup.hidden!==(!inCall || !panel.hidden)) hangup.hidden=!inCall || !panel.hidden
    if(panel.hidden) return
    const row=selected()
    if(reading && !row && !busy){
      issue='This chat changed. Choose its latest turn in Chats.'
    }
    if(steering && !busy && (!canSteer() || !exact(steering,visibleTurn()))){
      steering=undefined
      issue='This task changed. Review your message before sending.'
    }
    switcher.hidden=!!desktop || !sessions.some(selectable)
    switcher.disabled=busy
    if(switcher.hidden || busy) closeList()
    if(!list.hidden) renderList()
    const dest=machine()
    if(desktop && !localRun && desktop.key!==dest?.key){
      desktop=undefined
      goal.value=''
      issue='The active computer changed. Choose a screen again.'
      if(inCall){end();return}
    }
    context.hidden=!desktop && (!available || !dest || pending)
    context.disabled=!!localRun
    context.textContent=desktop?'Back to Luma':'Work on screen · '+(dest?.name||'')
    context.setAttribute('aria-pressed',String(!!desktop))
    $('.la-desktop').hidden=!desktop
    $('form').hidden=!!desktop
    goal.disabled=!!localRun
    review.disabled=!!localRun || !available || !goal.value.trim() || inCall
    review.hidden=!!localRun
    $('.la-cancel').hidden=!localRun
    $('.la-start').lastChild.textContent=desktop?'Dictate task':hasDraft()?'Dictate message':'Start voice'
    const hasStory=!!row || !!log.childElementCount,local=row && readChat(row)
    panel.classList.toggle('la-used',hasStory)
    const heading=row?titleFor(row,local):status==='Luma'?(hasStory?'Ready for more':'How can I help?'):status
    if($('h2').textContent!==heading) $('h2').textContent=heading
    $('.la-intro').hidden=hasStory || inCall || !!desktop
    if(desktop && !inCall) $('h2').textContent=desktop.name
    log.hidden=!!desktop || !!row
    $('.la-actions').hidden=!!desktop
    $('.la-children').hidden=!!desktop || !!row
    $('.la-new').hidden=!hasStory || busy || !!desktop || hasDraft()
    const message=row?[stateLabel(row),active(row) && row.detail!==stateLabel(row) && row.detail].filter(Boolean).join(' · '):
      handoff?'Review the next step in chat.':pending?current()?.detail||'Connecting to your agent…':''
    $('.la-progress').hidden=!message || !!desktop
    if($('.la-progress').textContent!==message) $('.la-progress').textContent=message
    $('.la-settings').hidden=available || !!row
    $('.la-view').hidden=!ticket && !row
    $('.la-view').textContent=(row?attentionFor(row):handoff)?'Review in chat':'Open chat'
    const saved=drafts.has(ticket?.chatId||'')
    $('.la-back').hidden=!reading || busy || (!ticket && !saved)
    $('.la-back').textContent=saved?'Back to draft':'Back to my chat'
    $('.la-reveal').hidden=!action || !!row
    if(action) $('.la-reveal').textContent=action.noteId?'View note':action.workflowId?'View workflow':'Open '+pages.get(action.page)
    $('.la-stop').hidden=busy || !canStop()
    steerButton.hidden=busy || !canSteer()
    steerButton.textContent=steering?'Cancel steering':'Steer'
    steerButton.setAttribute('aria-pressed',String(!!steering))
    box.placeholder=steering?'What should I change?':pending && !canSteer()?'Reply when this task finishes…':pending?'Choose Steer to change this task…':'Ask Luma…'
    showMessages(row,local)
    const key=JSON.stringify(children())
    if(key!==childrenKey){
      childrenKey=key
      $('.la-children').replaceChildren(...children().map((row,index)=>{
        const link=document.createElement('button')
        link.type='button'
        const name=row.machineName||row.name||'Task '+(index+1)
        link.textContent=name+' · '+(needs(row)?'Review':row.detail||row.state)+' ↗'
        link.onclick=()=>visit(()=>open(row.chatId,row.turnId))
        return link
      }))
    }
    $('.la-start').hidden=inCall || !voice.supported || !!localRun
    $('.la-start').disabled=!available || busy || (pending && !steering)
    $('.la-mic').hidden=$('.la-end').hidden=!inCall
    $('.la-mic').textContent=voice.paused?'Resume mic':'Pause mic'
    $('.la-mic').disabled=pending && voice.paused
    $('.la-sound').hidden=!inCall || !voice.canSpeak
    $('.la-sound').textContent=voice.muted?'Unmute voice':'Mute voice'
    $('.la-skip').hidden=voice.phase!=='speaking'
    $('.la-privacy').textContent=!voice.supported?'Voice recognition is unavailable here. Type or use keyboard dictation.':
      desktop?'Dictation uses your speech service. Review the text before starting.':
      hasDraft()?'Your speech service adds dictation to this draft. Review before sending.':
      inCall?'Each finished phrase goes to your agent. End call stops the mic. Tasks continue.':
      'Your '+(voice.source==='mac'?'Mac':'browser')+' may send audio to its speech service. Finished phrases go to your agent as chat.'
    const warning=issue||voice.error||(!available && reason)||''
    $('.la-warning').textContent=warning
    $('.la-warning').hidden=!warning
    controls()
  }
  async function visit(fn){
    const version=revision
    issue=''
    if(call.state().active) call.stop()
    toggle(false)
    try{await fn()}catch(error){
      if(version===revision){
        issue=error.message||'Open the latest chat to continue.'
        toggle(true)
      }
    }
  }
  function receive(packet){
    if(!exact(tracking(),packet)) return false
    reply=String(packet.reply||'Open chat for the latest result.')
    const page=packet.lumaAction?.page
    action=pages.has(page)?packet.lumaAction:undefined
    issue=''
    line(reply)
    const voice=call.state()
    if(voice.active && speakingTurn===ticket.turnId){
      if(voice.paused) call.listen()
      else call.speak(reply)
    }
    speakingTurn=undefined
    draw()
    if(!reading) bottom()
    // Navigation only moves the workspace for a live request. A minimized
    // panel leaves an explicit result link instead of interrupting editing.
    if(action && !reading && list.hidden && !panel.hidden && !document.hidden && !document.querySelector('dialog[open]')){
      const version=revision
      Promise.resolve().then(()=>version===revision && action && navigate(action)).catch(error=>{
        if(version===revision){issue=error.message||'Use the result link to open this page.';draw()}
      })
    }
    return true
  }
  async function send(raw,spoken){
    const text=raw.trim()
    if(!text || !available || busy || text.length>2000 || (waiting() && !steering) ||
        (steering && (!canSteer() || !exact(steering,visibleTurn())))){
      if(spoken){
        call.stop()
        issue=text.length>2000?'That phrase was too long. Try a shorter request.':'Wait for the current task, then try again.'
        draw()
      }
      return
    }
    const version=revision,route=contextForChat()
    const ref=reading||ticket
    const history=reading?[...preview.childNodes]:null
    if(!spoken && call.state().active) call.stop()
    issue=''
    action=undefined
    busy=true
    draw()
    try{
      if(target.selectedOptions[0]?.disabled) throw Error('Choose an online machine before sending.')
      const message=spoken?text:refs.read().trim()
      const opts={target:route.target,...picker.fields(route),
        ...(steering?{steer:true,previousTurnId:steering.turnId}:{}),
        ...uploads.fields({remote:picker.selection(route)?.remote})}
      const next=await submit(message,ref?.chatId,ref?.turnId,opts)
      if(version!==revision) return
      if(!next?.chatId || !next.turnId) throw Error('Open Chats to check if your message arrived.')
      if(!ref) picker.fields(route,next.chatId)
      if(history) log.replaceChildren(...history)
      reading=steering=undefined
      ticket={chatId:next.chatId,turnId:next.turnId}
      if(!spoken){
        box.value=''
        refs.restore()
        uploads.restore()
      }
      syncTools()
      speakingTurn=spoken && call.state().active?ticket.turnId:undefined
      reply=undefined
      line([requestText(message),...(opts.attachments||[]).map(f=>f.name)].join('\n'),true)
      if(next.receipt) receive({...next.receipt,...ticket})
    }catch(error){
      if(version!==revision) return
      call.stop()
      if(!box.value) box.value=text
      issue=error.message||'Check Chats before sending again.'
    }finally{
      if(version===revision){busy=false;draw();bottom()}
    }
  }
  function sync(data){
    agent=data.agent
    devices=(data.devices||[]).filter(d=>d.platform!=='web')
    defaultTarget=data.defaultTarget
    available=!!data.scope && !!data.available
    if(scope!==data.scope){
      visibleMood=''
      lastPageChat=undefined
      scope=data.scope||''
      clear()
      toggle(false)
    }
    providerRevision=data.providerRevision
    sessions=data.sessions||[]
    reason=data.reason||'Select a provider in Settings to start.'
    if(root.hidden!==!scope) root.hidden=trigger.hidden=!scope
    if(call.state().active && (!available || (reading?attentionFor(selected()||{}):attention()))){
      call.stop()
      issue=available?'The call ended for a private step. Review the request in chat.':'Connection changed. The call ended.'
    }
    // The main composer or another window may have advanced this thread.
    // Follow its latest turn without moving a draft into a different chat.
    const ref=reading||ticket
    const latest=!busy && ref && sessions.find(s=>selectable(s) && s.chatId===ref.chatId)
    if(latest && !exact(ref,latest)){
      if(call.state().active) end()
      const review=hasDraft() || steering
      reading={chatId:latest.chatId,turnId:latest.turnId}
      if(ticket?.chatId===latest.chatId) ticket=reply=action=undefined
      steering=undefined
      if(!review) chosen=latest.requestedTarget||latest.target
      issue=review?'This chat continued elsewhere. Review your draft before sending.':''
    }else if(!busy && steering && !canSteer() && call.state().active){
      end()
    }
    const row=current()
    if(!busy && tracking() && row && ['stopped','failed'].includes(row.state)){
      call.stop()
      receive({...ticket,reply:row.detail||'Open the chat to check this task.'})
    }
    if(!panel.hidden || call.state().active) syncTools()
    draw()
  }
  function end(){
    call.stop()
    speakingTurn=undefined
    draw()
  }
  context.onclick=()=>{
    if(localRun || waiting() || busy) return
    end()
    issue=''
    desktop=desktop?undefined:machine()
    $('.la-desktop p').textContent=''
    draw()
    ;(desktop?goal:box).focus()
  }
  goal.oninput=()=>{review.disabled=!goal.value.trim() || !available || call.state().active || !!localRun}
  review.onclick=async()=>{
    const text=goal.value.trim(),dest=machine()
    if(!desktop || !available || !dest || dest.key!==desktop.key || !text || text.length>1000 || localRun || call.state().active) return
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
  trigger.onclick=()=>toggle(true,true)
  hangup.onclick=$('.la-end').onclick=end
  $('.la-new').onclick=()=>{
    if(busy || desktop || hasDraft()) return
    clear(false)
    chosen=target.value
    box.focus({preventScroll:true})
  }
  $('.la-back').onclick=()=>showThread()
  $('.la-collapse').onclick=()=>toggle(false)
  $('.la-settings').onclick=()=>visit(()=>navigate({page:'settings'}))
  $('.la-view').onclick=()=>{
    const ref=reading?selected():attention()||ticket
    if(ref) void visit(()=>open(ref.chatId,ref.turnId))
  }
  $('.la-reveal').onclick=()=>{if(action) void visit(()=>navigate(action))}
  $('.la-start').onclick=()=>{
    issue=''
    if(available && (!waiting() || steering) && !busy) call.start()
    draw()
  }
  $('.la-mic').onclick=()=>call.pause(!call.state().paused)
  $('.la-sound').onclick=()=>call.mute(!call.state().muted)
  $('.la-skip').onclick=()=>call.interrupt()
  steerButton.onclick=()=>{
    if(busy || !canSteer()) return
    end()
    const {chatId,turnId}=visibleTurn()
    steering=steering?undefined:{chatId,turnId}
    draw()
    box.focus({preventScroll:true})
  }
  $('.la-stop').onclick=async()=>{
    const t=visibleTurn()
    if(!active(t) || !canStop() || !available || busy) return
    steering=undefined
    end()
    const version=revision
    busy=true
    draw()
    try{await stop(t.chatId,t.turnId)}catch(error){
      if(version===revision) issue=error.message||'Open chat to check the current task.'
    }finally{if(version===revision){busy=false;draw()}}
  }
  $('form').onsubmit=event=>{event.preventDefault();void send(box.value,false)}
  box.oninput=()=>{
    controls()
    $('.la-new').hidden=(!reading && !log.childElementCount) || busy || !!desktop || hasDraft()
    if(!desktop) $('.la-start').lastChild.textContent=hasDraft()?'Dictate message':'Start voice'
  }
  box.onkeydown=event=>{
    if(event.key==='Enter' && !event.isComposing && !event.shiftKey){
      event.preventDefault()
      void send(box.value,false)
    }
  }
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented || event.isComposing || !scope || document.querySelector('dialog[open]')) return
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
    if(event.key==='Escape' && !list.hidden){
      event.preventDefault()
      event.stopImmediatePropagation()
      closeList(true)
      return
    }
    if(event.key==='Escape' && !extras.hidden){
      event.preventDefault()
      event.stopImmediatePropagation()
      closeActions(true)
      return
    }
    if(event.key==='Escape' && !panel.hidden && !box.hasAttribute('aria-controls')){
      event.preventDefault()
      event.stopImmediatePropagation()
      toggle(false)
    }
  },true)
  document.addEventListener('pointerdown',event=>{
    if(!panel.hidden && !root.contains(event.target) && !panel.contains(event.target) && !trigger.contains(event.target) &&
      !event.target.closest('.ar-chat-floating,.dg-editor')) toggle(false)
  },true)
  // Hide the call before reviewing a modal or switching windows. No spoken
  // permission or private credentials are used as an approval.
  const dialogs=new MutationObserver(records=>{
    const opened=records.filter(r=>r.target.tagName==='DIALOG' && r.target.open)
    if(!opened.length) return
    if(call.state().active) end()
    if(opened.some(r=>!r.target.matches('.ar-chat-floating,.dg-editor'))) toggle(false)
  })
  dialogs.observe(document.body,{attributeFilter:['open'],subtree:true})
  window.addEventListener('pagehide',()=>{end();toggle(false)})
  window.addEventListener('pageshow',()=>draw())
  function chatMood(mood){
    if(visibleMood===mood) return
    visibleMood=mood
    draw()
  }
  return {sync,receive,tracking,chatMood}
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
  if(immediate || !face || reduced.matches){
    reveal()
    splash?.remove()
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
    void play(['la-wake-out']).catch(()=>{}).finally(()=>splash.remove())
    waking=null
  })
  return waking
}
