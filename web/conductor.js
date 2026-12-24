import icons from '/icons.js'
import {voiceSession} from '/voice-session.js'
import {popupBrowser,browserResults} from '/browser-review.js'
import {chatProviderPicker} from '/agent-routing.js'
import {composerActions,composerFiles} from '/agent-files.js'
import {renderRich,delegatedTasks,hasRemoteShortcut} from '/chat-rich.js'
import {markReferences,mentionField,requestText} from '/workflows.js'

const pages=new Map(Object.entries({chats:'Chats',browsers:'Browsers',desktops:'Desktops',organizer:'Notes',goals:'Goals',schedules:'Schedules',
  workflows:'Workflows',clips:'Clipboard',machines:'Constellation',universes:'Universes',advanced:'Advanced',
  activity:'History',settings:'Settings',account:'Account',usage:'Usage'}))
const stages={requesting:'Connecting…',listening:'Listening',waiting:'Working',speaking:'Speaking',paused:'Mic paused',held:'Call on hold'}
const active=row=>row && ['running','waiting','queued','review','checking','sending'].includes(row.state)
const needs=row=>row && (row.needsInput || row.agent?.handoff || row.agent?.pending || row.state==='review' || row.state==='waiting' && row.jobId)
const canJoin=row=>!!(row?.luma && !row.linked && !row.browserStart && (needs(row) || row.delegates?.some(needs)))
const exact=(a,b)=>a && b && a.chatId===b.chatId && a.turnId===b.turnId
const face='<span class="run-luma" aria-hidden="true"><i></i><b></b><em></em><span class="la-laptop"></span><span class="la-receiver"></span></span>'
const wave='<span class="la-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>'

// A call belongs to its starting conversation. Navigation moves the controls
// and leaves the machine, provider and exact reply binding untouched.
function chatVoice(trigger,{editor,context,fields,show,result},voice,submit,sessions,panel,prompt,syncRequest){
  const bar=document.createElement('section')
  bar.className='la-chat-call'
  bar.hidden=true
  bar.setAttribute('aria-label','Voice call')
  bar.innerHTML=`<div><strong role="status"></strong><small dir="auto"></small></div>
    <button type="button" data-open>Open chat</button>
    <button type="button" data-mic></button>
    <button type="button" data-audio></button>
    <button type="button" data-skip>Interrupt</button>
    <button type="button" data-end>End call</button>`
  editor.form.before(bar)
  const label=bar.querySelector('strong'),heard=bar.querySelector('small')
  const [back,mic,audio,skip,end]=bar.querySelectorAll('button')
  trigger.dataset.voiceStart=''
  trigger.setAttribute('aria-description','Your speech service transcribes audio. Finished phrases are sent as chat messages. Existing drafts stay editable.')
  let ref,notice=''
  function draw(){
    const {active,paused,phase,muted,canSpeak,error}=voice.state()
    if(!active){
      if(ref && error) notice=error
      ref=undefined
      heard.textContent=''
    }
    const atChat=trigger.getClientRects().length && (!ref || context()?.id===ref.id)
    const docked=!!ref && !atChat
    const parent=docked?document.body:editor.form.parentNode
    if(bar.parentNode!==parent) parent.insertBefore(bar,docked?null:editor.form)
    bar.classList.toggle('la-docked',docked)
    bar.hidden=!active && !notice || active && !ref && (!atChat || !panel.hidden)
    const title=active?'End call':'Call Luma'
    if(trigger.title!==title){
      trigger.title=title
      trigger.setAttribute('aria-label',title)
      trigger.setAttribute('aria-pressed',String(active))
    }
    if(bar.hidden) return
    bar.dataset.phase=phase
    const status=notice || error || (phase!=='held' && prompt()) || stages[phase] || 'On call'
    if(label.textContent!==status) label.textContent=status
    back.hidden=!docked || !ref.turnId || !!ref.sending
    mic.hidden=!active
    mic.textContent=paused?'Resume mic':'Pause mic'
    audio.hidden=!active || !canSpeak
    audio.textContent=muted?'Unmute voice':'Mute voice'
    skip.hidden=phase!=='speaking'
    end.textContent=active?'End call':'Dismiss'
  }
  function stop(message=''){
    notice=message
    ref=undefined
    voice.stop()
    draw()
  }
  function speak(reply){
    ref.waiting=false
    notice=''
    voice.speak(reply)
  }
  function track(source,{chatId,turnId,target}){
    if(!ref || !voice.state().active || ref.sending || source!==ref.id ||
        target!==ref.target || !chatId || !turnId || ref.turnId===turnId) return
    Object.assign(ref,{id:chatId,chatId,turnId,waiting:true,draft:false})
    notice=''
    voice.wait()
    return {ref,turnId}
  }
  function rejected(binding,reply){
    if(!binding || ref!==binding.ref || ref.turnId!==binding.turnId || !ref.waiting) return
    speak(reply || 'The message was not sent. You can try again.')
  }
  function sync(){
    if(!ref || ref.sending || !ref.turnId) return draw()
    const row=sessions().find(s=>exact(s,ref))
    if(ref.waiting){
      const reply=result(ref.chatId,ref.turnId)
      if(reply) speak(reply)
      else if(row && ['failed','stopped'].includes(row.state))
        speak(row.state==='stopped'?'The task stopped. I’m still here.':
          'The task could not finish. You can check the details in chat.')
    }
    draw()
  }
  async function transcript(text){
    const bound=ref,here=context()
    const same=here?.id===bound.id
    // Never send a half-written draft, attachment or steering instruction.
    if(bound.draft || same && (here.draft || editor.value)){
      if(!same) return stop('Your draft is unchanged.')
      editor.value=(editor.value+' '+text).trim()
      editor.dispatchEvent(new Event('input',{bubbles:true}))
      return stop('Dictation added. Review your message before sending.')
    }
    if(same && (here.blocked || here.target!==bound.target || here.turnId!==bound.turnId))
      return speak('Check the selected machine and wait for the chat to sync before trying again.')
    bound.sending=true
    try{
      const next=await submit(text,bound.chatId,bound.turnId,bound.options,bound.id)
      if(ref!==bound) return
      const reveal=!bound.chatId && context()?.id===bound.id && bound.id!==next.chatId
      Object.assign(bound,{id:next.chatId,chatId:next.chatId,turnId:next.turnId,waiting:true})
      if(reveal) await show(next.chatId,next.turnId)
      if(ref!==bound) return
      bound.sending=false
      if(next.receipt?.reply) speak(next.receipt.reply)
      sync()
    }catch(error){
      if(ref===bound){
        bound.sending=false
        speak(error.message||'Open Chats to check your message.')
      }
    }
  }
  trigger.onclick=()=>{
    if(voice.state().active) return stop()
    stop()
    const data=context()
    if(!data || data.blocked) return stop('Check your connection and selected machine before calling.')
    try{
      const wait=!data.draft && !editor.value && sessions().some(row=>exact(row,data) && canJoin(row))
      ref={...data,waiting:wait,draft:!wait && (data.draft || data.running || !!editor.value),options:{target:data.target,...fields()}}
      if(!voice.start({wait})) ref=undefined
      else if(wait) void syncRequest()
    }catch(error){stop(error.message)}
  }
  back.onclick=()=>{if(ref?.turnId) void show(ref.chatId,ref.turnId).catch(error=>stop(error.message))}
  mic.onclick=()=>voice.pause(!voice.state().paused)
  audio.onclick=()=>voice.mute(!voice.state().muted)
  skip.onclick=()=>voice.interrupt()
  end.onclick=()=>{stop();trigger.focus({preventScroll:true})}
  editor.addEventListener('input',()=>{if(!ref && notice) stop()})
  return {stop,sync,draw,transcript,track,rejected,bound:()=>!!ref,turn:()=>ref?.waiting && ref,draft:text=>{heard.textContent=text}}
}

// The panel owns one foreground conversation. Replies reach it by exact turn,
// never by title, arrival order, or the machine selected in another chat.
export function mountConductor({submit,open,navigate,stop,screen=()=>undefined,discover,references,settings,voiceRequest,readBrowser,phonePanel,mountClipboard,
  currentChat=()=>undefined,readChat=()=>undefined,renderMessages,popupChat,followUps,mainVoice,chatDraft,chatFrame}){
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
    <button class="la-chats la-menu-toggle" type="button" aria-label="Chats" title="Chats" aria-expanded="false" aria-controls="la-list" hidden>
      <svg viewBox="0 0 24 24" aria-hidden="true">${icons.MessageSquareText}</svg>
      <svg class="la-menu-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <button class="la-clipboard-toggle la-menu-toggle" type="button" aria-label="Clipboard history" title="Clipboard history" aria-expanded="false" aria-controls="la-clipboard" hidden>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 3h6v5H9z"/></svg>
      <svg class="la-menu-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <button class="la-pin" data-luma-float type="button" aria-pressed="false" hidden>Float</button>
    <button class="la-view" type="button" aria-label="Open chat" title="Open chat" hidden>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"/></svg>
    </button>
    <button class="la-collapse" aria-label="Minimize Luma" title="Minimize" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div>
    <div id="la-list" role="group" aria-label="Luma chats" hidden>
      <button class="la-new" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg>New chat</button>
      <div class="la-threads"></div>
    </div>
    <section id="la-clipboard" aria-label="Clipboard history" hidden></section>
    <div class="la-body">
      <div class="la-hero"><div class="la-orb">${face}</div>
        <h2 role="status">How can I help?</h2>
        <p class="la-intro">Talk or type to take notes, build workflows and coordinate your machines.</p>
      </div>
      <div class="la-log" role="log" aria-label="Conversation" aria-live="polite"></div>
      <div class="la-preview" role="region" aria-label="Chat messages" hidden></div>
      <p class="la-heard" dir="auto" hidden></p>
      <div class="la-progress" role="status" hidden></div>
      <div class="la-live"></div>
      <div class="la-actions">
        <button class="la-settings" type="button" hidden>Open Settings</button>
        <button class="la-browser" type="button" aria-haspopup="dialog" hidden>Open browser</button>
        <button class="la-back" type="button" hidden>Back to draft</button>
        <button class="la-reveal" type="button" hidden></button>
      </div>
      <p class="la-warning" role="status" hidden></p>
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
      <div class="la-remotes"></div>
      <div class="la-queued" hidden><span role="status" dir="auto"></span>
        <button type="button" class="la-edit">Edit</button><button type="button" class="la-cancel-queue">Cancel</button>
      </div>
      <form class="la-compose"><textarea aria-label="Ask Luma" placeholder="Ask Luma…" rows="1" dir="auto"></textarea>
        <div class="la-tools">
          <label class="la-machine">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-4 0h8"/></svg>
            <select class="la-target" aria-label="Run on"></select>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </label>
          <button class="la-more" type="button" hidden></button>
          <div class="la-extras" id="la-extras" role="group" hidden>
            <button class="la-steer" type="button" aria-pressed="false" hidden>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg><span>Steer</span>
            </button>
            <button class="la-options" type="button" hidden></button>
          </div>
          <button type="submit" title="Send" aria-label="Send to Luma" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg><span hidden></span></button>
          <button class="la-stop" type="button" aria-label="Stop task" title="Stop this task without a Continue option" hidden>
            <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3" width="14" height="14" rx="3" fill="currentColor"/></svg>
          </button>
        </div>
      </form>
      <div class="la-call">
        <button class="la-start" data-voice-start type="button">${wave}Start voice</button>
        <button class="la-mic" type="button" hidden>Pause mic</button>
        <button class="la-sound" type="button" hidden>Mute voice</button>
        <button class="la-skip" type="button" hidden>Interrupt</button>
        <button class="la-end" type="button" hidden>End call</button>
      </div>
      <small class="la-privacy" id="la-voice-hint"></small>
    </div>`
  document.body.append(panel)
  const $=s=>panel.querySelector(s)
  const button=root.firstElementChild,hangup=root.lastElementChild,box=$('textarea'),log=$('.la-log'),body=$('.la-body')
  const switcher=$('.la-chats'),list=$('#la-list'),preview=$('.la-preview')
  const clipRoot=$('#la-clipboard'),clipButton=$('.la-clipboard-toggle')
  // Where the class chat stands at v1 the app draws the chat into this frame, and today's parts of the panel rest.
  const chatHost=document.createElement('div')
  chatHost.className='la-chat-frame'
  chatHost.hidden=true
  let panelHead=$('h2')
  while(panelHead.parentNode!==panel) panelHead=panelHead.parentNode
  panelHead.after(chatHost)
  function frameChat(){
    const frame=chatHost,made=!desktop && chatFrame?.()
    const framed=!!made && made.popup({panel,frame,keep:[panelHead,clipRoot],open:!panel.hidden})
    if(!framed) frame.hidden=true
    else trigger.hidden=hangup.hidden=switcher.hidden=fresh.hidden=true
    return framed
  }
  const clipView=mountClipboard?.(clipRoot,()=>toggle(false))
  clipButton.hidden=!clipView
  if(clipView){
    clipButton.setAttribute('aria-keyshortcuts','Alt+Shift+V')
    clipButton.title='Clipboard history · '+(/Mac|iPhone|iPad/.test(navigator.platform)?'⌥⇧V':'Alt+Shift+V')
  }
  const live=$('.la-live'),remoteTools=$('.la-remotes')
  const fresh=$('.la-new'),threads=$('.la-threads')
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
  let pinned=false,visibleMood='',wakeLauncher=false
  let scope='',available=false,reason='',ticket,reply,action,sessions=[],busy=false,issue='',revision=0,speakingTurn,externalCallTurn
  // Floating drafts own the destination, references and files they submit.
  // A page change underneath the panel must never redirect a voice request.
  const target=$('.la-target'),options=$('.la-options'),extras=$('.la-extras')
  const picker=chatProviderPicker({button:options,discover,settings:settings && (()=>visit(settings)),
    changed:()=>{issue='';draw()}})
  const uploads=composerFiles(box,extras)
  const refs=mentionField(box,{references,buttonHost:extras,machine:target,enabled:()=>available,checkLength:false})
  box.after(refs.element)
  const steerButton=$('.la-steer'),viewButton=$('.la-view')
  extras.prepend(steerButton,options)
  const {close:closeActions,update:updateActions}=composerActions($('.la-more'),extras)
  document.addEventListener('focusin',event=>{
    if(!list.hidden && !list.contains(event.target) && event.target!==switcher) closeList()
  })
  const sendButton=box.form.querySelector('button[type=submit]'),fields=[$('.la-tools'),refs.element,$('.la-attachments')]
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
  let request,callGeneration=0
  let call=voiceSession({
    onState:state=>{
      if(!state.active){
        callGeneration++
        speakingTurn=externalCallTurn=undefined
        resetRequest()
      }
      draw()
      inline.draw()
    },
    onDraft:text=>{ inline.draft(text);if(inline.bound()) return;$('.la-heard').textContent=text;$('.la-heard').hidden=!text;if(text) bottom() },
    onTranscript:text=>{
      if(request) return void answerQuestion(request,text)
      if(inline.bound()) return void inline.transcript(text)
      if(!desktop && hasDraft()){
        end()
        const value=(box.value+' '+text).trim()
        box.value=value
        box.dispatchEvent(new Event('input',{bubbles:true}))
        issue='Dictation added. Review your draft before sending.'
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
  let returned=[]
  const syncResults=browserResults(readBrowser)
  const syncBrowser=popupBrowser($('.la-browser'),readBrowser)
  const tasks=delegatedTasks((id,turn)=>visit(()=>open(id,turn)))
  $('.la-actions').before(tasks.group)
  const children=()=>current()?.delegates||[]
  function attention(){
    return children().find(needs) || (needs(current())?current():null)
  }
  // Only the active call's exact turn may ask a question. A summary is
  // enough to pause for review, never enough to read or answer a prompt.
  function resetRequest(){
    request?.controller.abort()
    request=undefined
  }
  function reviewTarget(){
    const binding=inline.bound()?inline.turn():externalCallTurn || (speakingTurn && ticket?.turnId===speakingTurn && ticket)
    const parent=binding && sessions.find(row=>exact(row,binding) && !row.linked && row.luma)
    if(!parent) return
    const child=parent.delegates?.find(needs)
    if(!child) return needs(parent)?parent:undefined
    return sessions.find(row=>exact(row,child) && row.parentChatId===parent.chatId &&
      row.parentTurnId===parent.turnId && !row.linked) || child
  }
  const requestKey=row=>row && JSON.stringify([scope,row.chatId,row.turnId,row.target,
    row.agent?.handoff?.id,row.agent?.handoff?.kind,row.jobId,row.offerId])
  function matches(item){
    return request===item && call.state().active && available && !document.hidden &&
      requestKey(reviewTarget())===item.key && !document.querySelector('dialog[open]')
  }
  function reviewInChat(item){
    if(item!==request) return
    item.label='Review in chat · Mic paused'
    item.answerable=false
    call.speak('Please review the next step in chat. I’ll wait here.',{wait:true})
  }
  async function question(item){
    const {session:row}=await voiceRequest({op:'status',...item.ref},
      AbortSignal.any([item.controller.signal,AbortSignal.timeout(15000)]))
    const prompt=row?.agent?.handoff
    if(!matches(item) || !exact(item.ref,row) || row.state!=='running' || row.target!==item.target ||
       row.agent?.pending || prompt?.kind!=='question' || prompt.id!==item.id ||
       typeof prompt.message!=='string' || !prompt.message.trim() || prompt.message.length>1000 ||
       row.parentChatId!==item.parentChatId || row.parentTurnId!==item.parentTurnId) throw Error()
    return prompt.message
  }
  async function syncRequest(){
    const row=reviewTarget(),key=requestKey(row)
    if(request?.key===key) return
    resetRequest()
    call.wait()
    if(!row) return
    const {chatId,turnId,target,parentChatId,parentTurnId}=row
    const h=row.agent?.handoff
    const item=request={key,ref:{chatId,turnId},target,parentChatId,parentTurnId,id:h?.id,
      controller:new AbortController(),label:'Checking request…'}
    if(!voiceRequest || !h?.id || h.kind!=='question' || row.agent.pending || row.browserStart) return reviewInChat(item)
    try{
      const message=await question(item)
      item.message=message
      item.label='Answer by voice or in chat'
      item.answerable=true
      call.speak(message)
    }catch{reviewInChat(item)}
  }
  async function answerQuestion(item,text){
    if(!item.answerable) return
    item.answerable=false
    item.label='Checking answer…'
    inline.draw()
    try{
      if(!matches(item) || text.length>1000 || await question(item)!==item.message ||
          document.querySelector('#handoff-answer')?.value.trim()) return reviewInChat(item)
      // Only a question can receive an answer. Approvals and control changes
      // always stay on screen. Never replay a response after a lost receipt.
      const result=await voiceRequest({op:'respond',...item.ref,handoffId:item.id,decision:'answer',answer:text},
        AbortSignal.any([item.controller.signal,AbortSignal.timeout(15000)]))
      if(!result?.ok) throw Error()
      item.label='Answer sent'
      inline.draw()
      draw()
    }catch{reviewInChat(item)}
  }
  function bottom(){
    body.scrollTop=body.scrollHeight
    const review=live.querySelector('#agent-handoff:not([hidden])')
    if(review) body.scrollTop+=Math.min(0,review.getBoundingClientRect().top-$('.la-hero').getBoundingClientRect().bottom-8)
  }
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
    if(!reading) bottom()
  }
  // A selected thread can be continued without navigating the main page.
  // Keep drafts in memory, scoped to this workspace and conversation.
  const drafts=new Map()
  let reading,steering,lastPageChat,listKey='',previewKey=''
  const selectable=row=>row.luma && row.chatId && row.turnId && !row.parentChatId
  // Established conversations use the main workspace's in-memory draft.
  // The popup still owns unsent new chats and drafts tied to a specific UI.
  let syncingDraft=false
  const draftId=()=>(reading||ticket)?.chatId
  const popupDraft=()=>({value:box.value,refs:refs.snapshot(),files:uploads.snapshot(),
    start:box.selectionStart,end:box.selectionEnd,direction:box.selectionDirection})
  const sameItems=(a,b)=>a.length===b.length && a.every((item,index)=>item===b[index])
  function sameDraft(a,b){
    const bindings=[...(a?.refs||[])],other=b?.refs
    return (a?.value||'')===(b?.value||'') && sameItems(a?.files||[],b?.files||[]) &&
      bindings.length===(other?.size||0) && bindings.every(([key,value])=>other.get(key)===value)
  }
  function loadSharedDraft(id=draftId()){
    if(!chatDraft || !id || desktop) return false
    const saved=chatDraft.read(id)
    if(!saved) return false
    if(!sameDraft(popupDraft(),saved)){
      box.value=saved.value||''
      refs.restore(saved.refs)
      uploads.restore(saved.files)
      if(saved.start!==undefined) box.setSelectionRange(saved.start,saved.end,saved.direction)
    }
    return true
  }
  function saveSharedDraft(id=draftId(),draft=popupDraft()){
    if(!chatDraft || !id || desktop || syncingDraft) return false
    if(!chatDraft.read(id)) return false
    syncingDraft=true
    try{chatDraft.write(id,draft)}
    finally{syncingDraft=false}
    return true
  }
  function sentSharedDraft(id,sent){
    if(!id || !sameDraft(chatDraft?.read(id),sent)) return
    saveSharedDraft(id,{value:'',files:[],refs:new Map()})
  }
  function syncFromPage(){
    if(syncingDraft || busy || panel.hidden || currentChat()!==draftId() || !draftId() || !loadSharedDraft()) return
    controls()
    syncSwitcher()
  }
  chatDraft?.editor.addEventListener('input',syncFromPage)
  chatDraft?.editor.addEventListener('lumaDraftChange',syncFromPage)
  let archived=new Set()
  const listed=row=>selectable(row) && !archived.has(row.chatId)
  const selected=()=>reading && sessions.find(row=>selectable(row) && exact(reading,row))
  const visibleTurn=()=>reading?selected():current()
  const waiting=()=>reading?!selected() || active(selected()):!!tracking() || active(current())
  const canStop=()=>(!visibleTurn()?.linked || visibleTurn()?.linkedControl===true) && ['queued','running','waiting'].includes(visibleTurn()?.state)
  const canSteer=()=>canStop() && !visibleTurn().browserStart && !visibleTurn().linkedStopOnly
  let stopButton=$('.la-stop'),stopRef
  const queueBar=$('.la-queued')
  const queued=()=>followUps?.get(visibleTurn()?.chatId)
  const canQueue=()=>followUps && !steering && !busy && canStop() && !queued()
  function syncStop(shown){
    // A press begun before a thread switch must not stop the replacement turn.
    if(!canStop()){
      stopRef=undefined
      stopButton.hidden=true
      return
    }
    if(!exact(stopRef,shown)){
      const replacement=stopButton.cloneNode(true)
      const ref={chatId:shown.chatId,turnId:shown.turnId}
      replacement.onclick=()=>{if(replacement.isConnected && !replacement.hidden) void stopTask(ref)}
      stopButton.replaceWith(replacement)
      stopButton=replacement
      stopRef=ref
    }
    stopButton.hidden=false
    stopButton.disabled=busy
  }
  function changeQueue(edit){
    const entry=queued()
    if(!entry || busy || entry.checking || edit && hasDraft()) return
    followUps.cancel(entry)
    if(edit){
      box.value=entry.text
      refs.restore(entry.bindings || entry.draft?.refs)
      uploads.restore(entry.savedFiles || entry.draft?.files)
      saveSharedDraft()
    }
    draw()
    box.focus({preventScroll:true})
  }
  $('.la-edit').onclick=()=>changeQueue(true)
  $('.la-cancel-queue').onclick=()=>changeQueue(false)
  function selectThread(row){
    const from=(reading||ticket)?.chatId||''
    const next=row && !exact(row,ticket)?{chatId:row.chatId,turnId:row.turnId}:undefined
    const to=(next||ticket)?.chatId||''
    if(from!==to){
      if(chatDraft?.read(from)) drafts.delete(from)
      else if(hasDraft()) drafts.set(from,{text:box.value,files:uploads.snapshot(),refs:refs.snapshot(),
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
    if(from!==to) loadSharedDraft(to)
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
    threads.replaceChildren()
    switcher.setAttribute('aria-expanded','false')
    if(focus) switcher.focus({preventScroll:true})
  }
  function showThread(row){
    if(busy) return
    if(call.state().active && !inline.bound() && !exact(row,reading||ticket)) end()
    closeList()
    selectThread(row)
    draw()
    bottom()
    box.focus({preventScroll:true})
  }
  const listButtons=()=>[...list.querySelectorAll('button:not([hidden])')]
  function syncSwitcher(){
    fresh.hidden=busy || !!desktop || hasDraft() || !selected() && !log.childElementCount
    switcher.hidden=!!desktop || fresh.hidden && !sessions.some(listed)
    switcher.disabled=busy
    if(switcher.hidden || busy) closeList()
  }
  function renderList(){
    const id=currentChat(),rows=sessions.filter(listed)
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
    const focus=threads.contains(document.activeElement),previous=document.activeElement?.dataset.turn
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
    threads.replaceChildren(...nodes)
    if(focus) (nodes.find(el=>previous && el.dataset.turn===previous)||threads.querySelector('button')||switcher).focus()
  }
  function openList(last=false){
    if(busy || desktop || switcher.hidden) return
    closeActions()
    closeClipboard()
    list.hidden=false
    switcher.setAttribute('aria-expanded','true')
    renderList()
    ;(listButtons().at(last?-1:0)||switcher).focus()
  }
  switcher.onclick=()=>{
    closeClipboard()
    if(list.hidden) openList()
    else closeList(true)
  }
  clipButton.onclick=()=>clipRoot.hidden?openClipboard():closeClipboard(true)
  switcher.onkeydown=event=>{
    if(!['ArrowDown','ArrowUp'].includes(event.key)) return
    event.preventDefault()
    openList(event.key==='ArrowUp')
  }
  list.onkeydown=event=>{
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return
    event.preventDefault()
    const items=listButtons(),index=items.indexOf(document.activeElement)
    items.at(event.key==='Home'?0:event.key==='End'?-1:(index+(event.key==='ArrowDown'?1:-1))%items.length)?.focus()
  }
  function showMessages(row,local){
    const dest=reading?preview:log
    preview.hidden=!reading
    if(!row){
      if(preview.childElementCount || preview.textContent) preview.replaceChildren()
      previewKey=''
      return
    }
    const rows=local?.messages||[]
    const key=JSON.stringify([dest===log,row.chatId,row.turnId,local?.version??rows])
    if(previewKey===key){
      // The desktop patches its own per-turn components on live changes.
      if(local?.chat) renderMessages(dest,row,local)
      return
    }
    const follow=body.scrollHeight-body.clientHeight-body.scrollTop<80
    previewKey=key
    if(!local){
      if(reading) preview.textContent='Waiting for this conversation to sync…'
      return
    }
    // The transcript stays scoped to the exact row supplied by the host.
    // Repaint only on changes and preserve the reader's position and details.
    const expanded=new Set([...dest.querySelectorAll('details[open][data-key]')].map(d=>d.dataset.key))
    if(renderMessages) renderMessages(dest,row,local)
    else dest.replaceChildren(...rows.map(m=>message(m.role==='user'?requestText(m.text):m.text,m.role==='user')).filter(Boolean))
    for(const item of dest.querySelectorAll('details[data-key]')) if(expanded.has(item.dataset.key)) item.open=true
    if(follow) bottom()
  }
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
  function openClipboard(){
    if(!scope || !clipView || document.querySelector('dialog[open]')) return false
    closeList()
    closeActions()
    clipRoot.hidden=false
    clipButton.setAttribute('aria-expanded','true')
    if(panel.hidden) toggle(true)
    else draw()
    void clipView.open()
    return true
  }
  function closeClipboard(focus=false){
    if(clipRoot.hidden) return
    clipRoot.hidden=true
    clipButton.setAttribute('aria-expanded','false')
    clipView.reset()
    if(focus) clipButton.focus({preventScroll:true})
  }
  function toggle(show){
    if(show && !scope) return
    closeList()
    if(show && clipRoot.hidden){
      const id=currentChat()
      if(id && id!==lastPageChat && !desktop && !hasDraft() && !busy && !call.state().active){
        const row=sessions.find(r=>r.chatId===id && selectable(r))
        if(row) selectThread(row)
      }
      lastPageChat=id
      if(!busy) loadSharedDraft()
      syncTools()
      chosen=target.value
    }else{
      closeActions()
      picker.close()
    }
    if(!show) closeClipboard()
    if(!show && pinned) floating?.postMessage('restore')
    if(!show){syncBrowser();syncResults();phonePanel?.()}
    panel.hidden=!show
    if(!show) frameChat()
    if(!show) popupChat?.({})
    inline.draw()
    hangup.hidden=show || !call.state().active || inline.bound()
    button.setAttribute('aria-expanded',String(show))
    if(show){
      fit()
      draw()
      const primary=desktop?goal:box
      if(clipRoot.hidden){
        ;(primary.disabled?$('.la-collapse'):primary).focus({preventScroll:true})
        bottom()
      }
    }else if(panel.contains(document.activeElement)) button.focus({preventScroll:true})
  }
  function clear(reset=true){
    closeActions()
    closeList()
    stopRef=undefined
    if(reset){
      drafts.clear()
      queueBar.hidden=true
      queueBar.firstChild.textContent=''
    }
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
    issue=box.value=''
    chosen=undefined
    if(reset) picker.clear()
    const draft=drafts.get('')
    drafts.delete('')
    box.value=draft?.text||''
    chosen=draft?.target
    uploads.restore(draft?.files)
    refs.restore(draft?.refs)
    syncTools()
    if(reset || !inline.bound()) call.stop()
    log.replaceChildren()
    tasks.sync()
    draw()
  }
  function controls(){
    if(busy) closeActions()
    const entry=queued()
    queueBar.hidden=!entry || !!desktop
    if(!entry && queueBar.firstChild.textContent) queueBar.firstChild.textContent=''
    if(entry){
      const copy=(entry.review?'Needs review · ':'Queued · ')+entry.text
      if(queueBar.firstChild.textContent!==copy) queueBar.firstChild.textContent=copy
      $('.la-edit').hidden=!entry.review
      $('.la-edit').disabled=busy || !!entry.checking || hasDraft()
      $('.la-cancel-queue').disabled=busy || !!entry.checking
      $('.la-cancel-queue').textContent=entry.review?'Discard':'Cancel'
    }
    const queue=canQueue(),reply=queue && followUps.manualReply?.(visibleTurn(),target.value)
    const typing=!!box.value.trim(),follow=!!(steering || queue),pending=waiting(),caption=sendButton.lastElementChild
    const label=steering?'Steer this chat':reply?'Send follow-up':queue?'Queue follow-up':'Send to Luma'
    if(sendButton.getAttribute('aria-label')!==label){
      sendButton.setAttribute('aria-label',label)
      sendButton.title=steering?'Replace the running task':reply?'Send without confirming the device step':
        queue?'Send after this task finishes':label
      sendButton.classList.toggle('la-queue',follow)
      caption.hidden=!follow
      caption.textContent=steering?'Steer':reply?'Send':queue?'Queue':''
    }
    sendButton.hidden=canStop() && (!typing || !follow)
    sendButton.disabled=!available || busy || (pending && !follow) || !typing
    box.placeholder=steering?'What should I change?':reply?'Send a follow-up…':queue?'Queue a follow-up…':
      pending && !canSteer()?'Reply when this task finishes…':pending?'Choose Steer in More actions to change this task…':'Ask Luma…'
    if(box.readOnly===busy) return
    box.readOnly=busy
    for(const el of fields) el.inert=busy
  }
  function draw(){
    // What the frame hid comes back before today's parts are drawn, and is hidden again at the end.
    chatFrame?.()?.release()
    const voice=call.state(),inCall=voice.active,pending=waiting() || busy
    const handoff=reading?attentionFor(selected()||{}):attention()
    const phase=inCall && voice.phase!=='waiting'?voice.phase:
      handoff?'review':pending || localRun || inCall?'working':'idle'
    const status=phase==='review'?'Your turn':phase==='working'?'Working':stages[phase]||'Luma'
    // The launcher reflects work throughout the workspace. The call retains
    // its own turn so a background task cannot interrupt a new conversation.
    const attentionNeeded=visibleMood==='handback' || visibleMood==='waiting' || sessions.some(row=>active(row) && attentionFor(row))
    const other=attentionNeeded?'review':visibleMood==='working' || sessions.some(active)?'working':'idle'
    const headline=phase==='idle'?other:phase
    if(wakeLauncher && scope){
      wakeLauncher=false
      if(headline==='idle' && panel.hidden && !document.hidden &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches)
        button.setAttribute('data-wake','')
    }
    if(headline!=='idle' || !panel.hidden) button.removeAttribute('data-wake')
    // A single, continuously mounted receiver rises on pickup and lowers on
    // hangup. Changing speech turns never restarts the pickup transition.
    for(const face of [button,$('.la-orb')]){
      if(!inCall && face.hasAttribute('data-call')) delete face.dataset.call
      if(inCall && face.dataset.call!==voice.phase) face.dataset.call=voice.phase
    }
    const mood=inCall && headline!=='working'?'calling':headline==='review'?(visibleMood==='handback'?'handback':'waiting'):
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
    if(hangup.hidden!==(!inCall || !panel.hidden || inline.bound())) hangup.hidden=!inCall || !panel.hidden || inline.bound()
    if(panel.hidden) return
    const row=selected()
    if(reading && !row && !busy){
      issue='This chat changed. Choose its latest turn in Chats.'
    }
    if(steering && !busy && (!canSteer() || !exact(steering,visibleTurn()))){
      steering=undefined
      issue='This task changed. Review your message before sending.'
    }
    syncSwitcher()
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
    goal.form.hidden=!desktop
    box.form.hidden=!!desktop
    goal.disabled=!!localRun
    review.disabled=!!localRun || !available || !goal.value.trim() || inCall
    review.hidden=!!localRun
    $('.la-permissions').hidden=desktop?.key!=='local' || !!localRun || !window.webkit?.messageHandlers?.lumaPermissions
    $('.la-cancel').hidden=!localRun
    $('.la-start').lastChild.textContent=desktop?'Dictate task':hasDraft()?'Dictate message':'Start voice'
    const shown=visibleTurn(),local=shown && readChat(shown)
    const hasStory=!!shown || !!log.childElementCount
    panel.classList.toggle('la-used',hasStory)
    const heading=shown?titleFor(shown,local):status==='Luma'?(hasStory?'Ready for more':'How can I help?'):status
    if($('h2').textContent!==heading) $('h2').textContent=heading
    $('.la-intro').hidden=hasStory || inCall || !!desktop
    if(desktop && !inCall) $('h2').textContent=desktop.name
    log.hidden=!!desktop || !!reading
    live.hidden=remoteTools.hidden=!!desktop
    $('.la-actions').hidden=!!desktop
    const message=row?[stateLabel(row),active(row) && row.detail!==stateLabel(row) && row.detail].filter(Boolean).join(' · '):
      handoff?(request?.message || 'Waiting for your input'):pending?current()?.detail||'Connecting to your agent…':''
    $('.la-progress').hidden=!message || !!desktop
    if($('.la-progress').textContent!==message) $('.la-progress').textContent=message
    $('.la-settings').hidden=available || !!row
    viewButton.hidden=!!desktop || (!ticket && !row)
    viewButton.title=local?'Expand chat':'Open chat'
    viewButton.setAttribute('aria-label',viewButton.title)
    const saved=drafts.has(ticket?.chatId||'')
    $('.la-back').hidden=!reading || busy || (!ticket && !saved)
    $('.la-back').textContent=saved?'Back to draft':'Back to my chat'
    if(action) $('.la-reveal').textContent=action.noteId?'View note':action.workflowId?'View workflow':'Open '+pages.get(action.page)
    syncStop(shown)
    steerButton.hidden=busy || !canSteer()
    steerButton.lastElementChild.textContent=steering?'Cancel steering':'Steer'
    steerButton.setAttribute('aria-pressed',String(!!steering))
    updateActions()
    showMessages(shown,local)
    preview.hidden=!!desktop || !reading
    popupChat?.(!desktop && local && shown?{row:shown,host:live,remoteTools,target:target.value}:{})
    $('.la-reveal').hidden=!action || !!row || hasRemoteShortcut(remoteTools,action.page)
    phonePanel?.(body,desktop?undefined:shown)
    syncResults(!desktop && shown && (!reading || local) && available && !busy?returned:[],
      tab=>tab.browserChatId===shown.chatId?(row?preview:log):null)
    syncBrowser(!panel.hidden && !desktop && available && !busy?visibleTurn():undefined)
    tasks.sync(desktop?undefined:visibleTurn(),devices)
    $('.la-start').hidden=inCall || !voice.supported || !!localRun
    $('.la-start').disabled=!available || busy || (pending && !steering && (hasDraft() || !canJoin(visibleTurn())))
    $('.la-mic').hidden=$('.la-end').hidden=!inCall
    $('.la-mic').textContent=voice.paused?'Resume mic':'Pause mic'
    $('.la-mic').disabled=pending && voice.paused && !request?.answerable
    $('.la-sound').hidden=!inCall || !voice.canSpeak
    $('.la-sound').textContent=voice.muted?'Unmute voice':'Mute voice'
    $('.la-skip').hidden=voice.phase!=='speaking'
    $('.la-privacy').textContent=!voice.supported?'Voice recognition is unavailable here. Type or use keyboard dictation.':
      desktop?'Dictation uses your speech service. Review the text before starting.':
      hasDraft()?'Your speech service adds dictation to this draft. Review before sending.':
      inCall?voice.phase==='held'?stages.held:request?.label || 'Each finished phrase goes to your agent. End call stops the mic. Tasks continue.':
      'Your '+(voice.source==='mac'?'Mac':'browser')+' may send audio to its speech service. Finished phrases go to your agent as chat.'
    const compact=hasStory && !desktop
    const voiceButton=$('.la-start'),primary=stopButton.hidden?sendButton:stopButton
    if(compact && voiceButton.nextElementSibling!==primary) primary.before(voiceButton)
    if(!compact && voiceButton.parentNode!==$('.la-call')) $('.la-call').prepend(voiceButton)
    voiceButton.setAttribute('aria-describedby','la-voice-hint')
    voiceButton.title=$('.la-privacy').textContent
    $('.la-privacy').hidden=compact && !inCall
    const warning=issue||voice.error||(!available && reason)||''
    $('.la-warning').textContent=warning
    $('.la-warning').hidden=!warning
    controls()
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
  function receive(packet){
    if(!exact(tracking(),packet)) return false
    reply=String(packet.reply||'Open chat for the latest result.')
    const page=packet.lumaAction?.page
    action=pages.has(page)?packet.lumaAction:undefined
    issue=''
    if(!current() || !readChat(current())) line(reply)
    previewKey=''
    const voice=call.state()
    if(voice.active && !inline.bound() && speakingTurn===ticket.turnId){
      resetRequest()
      call.speak(reply)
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
    const queue=!spoken && canQueue()
    if(!text || !available || busy || (waiting() && !steering && !queue) ||
        (steering && (!canSteer() || !exact(steering,visibleTurn())))){
      if(spoken){
        issue='Wait for the current task, then try again.'
        if(waiting()) call.wait()
        else call.listen()
        draw()
      }
      return
    }
    const version=revision,route=contextForChat()
    const ref=reading||ticket
    const history=reading?[...preview.childNodes]:null
    const generation=callGeneration,sent=!spoken?popupDraft():undefined
    const onCall=()=>generation===callGeneration && call.state().active && !inline.bound()
    if(onCall() && !queue){resetRequest();call.wait()}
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
      if(queue){
        followUps.add(ref,message,opts,sent)
        sentSharedDraft(ref.chatId,sent)
        box.value=''
        refs.restore()
        uploads.restore()
        syncTools()
        return
      }
      const next=await submit(message,ref?.chatId,ref?.turnId,opts)
      if(version!==revision) return
      if(!next?.chatId || !next.turnId) throw Error('Check the conversation before sending again.')
      if(!ref) picker.fields(route,next.chatId)
      if(history) log.replaceChildren(...history)
      reading=steering=undefined
      ticket={chatId:next.chatId,turnId:next.turnId}
      if(sent){
        sentSharedDraft(ref?.chatId,sent)
        box.value=''
        refs.restore()
        uploads.restore()
        loadSharedDraft()
      }
      syncTools()
      if(inline.bound()) inline.track?.(ref?.chatId,{...ticket,target:route.target})
      speakingTurn=onCall()?ticket.turnId:undefined
      reply=undefined
      line([requestText(message),...(opts.attachments||[]).map(f=>f.name)].join('\n'),true)
      if(next.receipt) receive({...next.receipt,...ticket})
    }catch(error){
      if(version!==revision) return
      if(!box.value && !spoken) box.value=text
      issue=error.message||'Check Chats before sending again.'
      if(onCall()) call.speak(issue)
    }finally{
      if(version===revision){busy=false;draw();bottom()}
    }
  }
  function trackCall(source,next){
    const binding=inline.track?.(source,next)
    if(binding || inline.bound() || !call.state().active || busy || desktop) return binding
    const ref=reading||ticket
    if(!ref || ref.chatId!==source || next.chatId!==source || next.turnId===ref.turnId ||
        next.target!==contextForChat().target) return
    externalCallTurn={chatId:next.chatId,turnId:next.turnId}
    resetRequest()
    call.wait()
    return externalCallTurn
  }
  function finishExternalCallTurn(binding,text){
    if(!binding || externalCallTurn!==binding) return
    externalCallTurn=undefined
    resetRequest()
    call.speak(text)
  }
  function sync(data){
    agent=data.agent
    devices=(data.devices||[]).filter(d=>d.platform!=='web')
    defaultTarget=data.defaultTarget
    available=!!data.scope && !!data.available
    if(scope!==data.scope){
      inline.stop()
      visibleMood=''
      lastPageChat=undefined
      scope=data.scope||''
      clear()
      toggle(false)
    }
    clipView?.render(data.clipboardState||{})
    providerRevision=data.providerRevision
    sessions=data.sessions||[]
    returned=data.returned||[]
    archived=new Set(data.archivedChatIds)
    reason=data.reason||'Select a provider in Settings to start.'
    if(root.hidden!==!scope) root.hidden=trigger.hidden=!scope
    if(data.checking || call.state().active && !available){
      call.hold('workspace',true)
      draw()
      return
    }
    if(call.state().active && (inline.bound() || !steering)) void syncRequest()
    inline.sync()
    // The main composer or another window may have advanced this thread.
    // Follow its latest turn without moving a draft into a different chat.
    const ref=reading||ticket
    const latest=!busy && ref && sessions.find(s=>selectable(s) && s.chatId===ref.chatId)
    if(latest && !exact(ref,latest) && (!externalCallTurn || exact(latest,externalCallTurn))){
      if(call.state().active && !inline.bound() && !externalCallTurn) end()
      const review=hasDraft() || steering
      reading={chatId:latest.chatId,turnId:latest.turnId}
      if(ticket?.chatId===latest.chatId) ticket=reply=action=undefined
      steering=undefined
      if(!review) chosen=latest.requestedTarget||latest.target
      issue=review?'This chat continued elsewhere. Review your draft before sending.':''
    }else if(!busy && steering && !canSteer() && call.state().active && !inline.bound()){
      end()
    }
    if(externalCallTurn){
      const pending=externalCallTurn,row=sessions.find(s=>exact(s,pending))
      const answer=mainVoice?.result(pending.chatId,pending.turnId)
      if(answer || row && ['stopped','failed'].includes(row.state)){
        reading={chatId:pending.chatId,turnId:pending.turnId}
        finishExternalCallTurn(pending,answer || row.detail || 'Open the chat to check this task.')
      }
    }
    const row=current()
    if(!busy && tracking() && row && ['stopped','failed'].includes(row.state)){
      receive({...ticket,reply:row.detail||'Open the chat to check this task.'})
    }
    call.hold('workspace',false)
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
    if(!inline.bound()) end()
    issue=''
    desktop=desktop?undefined:machine()
    $('.la-desktop p').textContent=''
    draw()
    ;(desktop?goal:box).focus()
  }
  goal.oninput=()=>{review.disabled=!goal.value.trim() || !available || call.state().active || !!localRun}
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
  const inline=mainVoice?chatVoice(trigger,mainVoice,call,submit,()=>sessions,panel,()=>request?.label,syncRequest):
    {sync(){},stop(){},draw(){},draft(){},bound:()=>false}
  hangup.onclick=$('.la-end').onclick=end
  fresh.onclick=()=>{
    if(list.hidden || fresh.hidden || busy || desktop || hasDraft()) return
    clear(false)
    chosen=target.value
    box.focus({preventScroll:true})
  }
  $('.la-back').onclick=()=>showThread()
  $('.la-collapse').onclick=()=>toggle(false)
  $('.la-settings').onclick=()=>visit(()=>navigate({page:'settings'}))
  viewButton.onclick=()=>{
    const ref=visibleTurn() || attention() || ticket
    if(ref) void visit(()=>open(ref.chatId,ref.turnId))
  }
  $('.la-reveal').onclick=()=>{if(action) void visit(()=>navigate(action))}
  $('.la-start').onclick=()=>{
    issue=''
    if(!available || busy || call.state().active) return
    const join=waiting() && !steering
    if(join && (hasDraft() || !canJoin(visibleTurn()))) return
    inline.stop()
    if(call.start({wait:join}) && join){
      // Rejoin the existing question before opening the microphone. A new
      // call must not submit the answer as a separate chat message.
      if(reading){
        log.replaceChildren(...preview.childNodes)
        ticket=reading
        reading=reply=action=undefined
      }
      speakingTurn=ticket.turnId
      void syncRequest()
    }
    draw()
  }
  $('.la-mic').onclick=()=>call.pause(!call.state().paused)
  $('.la-sound').onclick=()=>call.mute(!call.state().muted)
  $('.la-skip').onclick=()=>call.interrupt()
  steerButton.onclick=()=>{
    if(busy || !canSteer()) return
    const {chatId,turnId}=visibleTurn()
    steering=steering?undefined:{chatId,turnId}
    if(call.state().active && !inline.bound()){
      resetRequest()
      if(steering) call.listen()
      else{call.wait();void syncRequest()}
    }
    draw()
    box.focus({preventScroll:true})
  }
  async function stopTask(t){
    if(!exact(t,visibleTurn()) || !canStop() || busy) return
    steering=undefined
    const version=revision
    busy=true
    draw()
    try{await stop(t.chatId,t.turnId)}catch(error){
      if(version===revision) issue=error.message||'Open chat to check the current task.'
    }finally{if(version===revision){busy=false;draw()}}
  }
  box.form.onsubmit=event=>{event.preventDefault();void send(box.value,false)}
  box.addEventListener('lumaDraftChange',()=>{
    saveSharedDraft()
    controls()
  })
  box.oninput=()=>{
    saveSharedDraft()
    controls()
    syncSwitcher()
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
    if(clipView && event.code==='KeyV' && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey &&
       !event.getModifierState('AltGraph') && !event.target.closest?.('.session-view,.luma-dropdown') &&
       !button.closest('[hidden],[inert]') && button.getClientRects().length){
      event.preventDefault()
      event.stopPropagation()
      if(!event.repeat) openClipboard()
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
    if(event.target.closest?.('.luma-dropdown') || (!root.contains(event.target) && !panel.contains(event.target))) return
    if(event.key==='Escape' && !clipRoot.hidden){
      event.preventDefault()
      event.stopImmediatePropagation()
      closeClipboard(true)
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
  // The panel is a companion to the page. Modals cover it temporarily.
  const dialogs=new MutationObserver(records=>{
    if(records.some(r=>r.target.tagName==='DIALOG' || r.removedNodes.length && [...r.removedNodes].some(n=>n.nodeName==='DIALOG')))
      call.hold('dialog',!!document.querySelector('dialog[open]'))
  })
  // Switching workspace pages can hide the composer without fetching state.
  const visibility=new MutationObserver(()=>inline.draw())
  for(let node=trigger;node && node!==document.body;node=node.parentElement)
    visibility.observe(node,{attributeFilter:['hidden','data-page']})
  document.getElementById('target')?.addEventListener('change',()=>inline.draw())
  dialogs.observe(document.body,{attributeFilter:['open'],childList:true,subtree:true})
  window.addEventListener('pagehide',()=>{end();toggle(false)})
  window.addEventListener('pageshow',()=>draw())
  document.addEventListener('lumaWorkspaceVisible',()=>{
    wakeLauncher=true
    draw()
  },{once:true})
  for(const event of ['animationend','animationcancel']) button.addEventListener(event,({animationName})=>{
    if(animationName==='la-launch-stretch') button.removeAttribute('data-wake')
  })
  function chatMood(mood){
    if(visibleMood===mood) return
    visibleMood=mood
    draw()
  }
  // Prefill only. The native bridge requires a real Review task gesture
  // and confirms the foreground app before it starts a local action.
  function reviewLocalClick(text){
    const dest=machine()
    if(!scope || !available || dest?.key!=='local' || busy || waiting() || localRun ||
       call.state().active || goal.value.trim() && goal.value.trim()!==text) return false
    desktop=dest
    issue=''
    goal.value=text
    $('.la-desktop p').textContent='Review the button and switch to the app when prompted.'
    toggle(true)
    return true
  }
  return {sync,receive,tracking,chatMood,reviewLocalClick,openClipboard,
    trackCall,rejectCall(turn,reply){
      if(turn && turn===externalCallTurn) finishExternalCallTurn(turn,reply)
      else inline.rejected?.(turn,reply)
    }}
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
