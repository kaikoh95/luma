import {sealPassword,unlockForm} from './screen-unlock.js'
import {desktopHands,notes,relayGap} from './desktop-hands.js'
import {desktopSurface,desktopViewer,deskClipboard,reconnector} from './desktop-view.js'
import {canStream,directLine} from './desktop-stream.js'
// The active screen is kept outside render() so polling never recreates
// a pointer surface under the user's hand. No screen or keystroke is stored.
// This copy is local to the software on the selected host. Show the same
// short preparation guide in the app, workspace and local grant sheet.
function displayLabel(key){
  const setup=window.lumaMacDisplaySetup
  if(!setup) return 'Checking…'
  if(key==='displayReady') return setup.displayReady?'On':'Off'
  if(setup.virtualDisplay) return 'On'
  if(!setup.virtualDisplayAvailable) return 'Unavailable'
  return setup.virtualDisplayAutomatic?'Auto':'Off'
}

export function refreshDisplaySettings(){
  for(const label of document.querySelectorAll('.display-options [data-id] span'))
    label.textContent=displayLabel(label.parentElement.dataset.id)
}

export function desktopGuide(platform,local=false) {
  const native=platform==='macos' && local && window.webkit?.messageHandlers?.lumaDisplaySetup
  const setting=(key,title)=>`<button type="button" class="btn soft" data-do="mac-display" data-id="${key}">${title}<span>${displayLabel(key)}</span></button>`
  const controls=native?`<div class="display-options" role="group" aria-label="Display settings on this Mac">
    ${setting('displayReady','Keep display ready')}${setting('virtualDisplay','Virtual display')}</div>`:''
  const setup=platform==='macos'?
    '<p>After pairing and granting screen and input access, Luma keeps the display ready for approved sessions unless you turn it off. A trusted connection may light the monitor. People nearby may see the desktop.</p>'+
    '<p>Without a monitor, <b>Virtual display</b> can add a screen automatically on supported Macs. This feature is experimental. Check that Luma Display is the main display in System Settings.</p>'+
    (native?'':'<p>Change these settings in <b>Advanced → Screen sharing</b> in Luma on that Mac.</p>'):
    platform==='windows'?'<p>When approving on the PC, select <b>Keep this PC and display awake while sharing</b>. Keep the approved window open and visible.</p>':
    platform==='linux'?'<p>On the Linux desktop, keep the selected Wayland display active. Confirm sharing in the system prompt.</p>':''
  return controls+'<details class="desktop-guide"><summary>Sharing with the monitor off</summary>'+
    '<p>Keep the computer awake, connected and unlocked. Sharing stops if the desktop locks or its display disappears.</p>'+
    setup+'<p>After site approval, browser tasks run in the background by default. Keep the computer awake. No display is needed.</p></details>'
}
export function screenFor(a,id){
  if(Array.isArray(a?.targets)) return a.targets.find(d=>d.id===id)
  if(id==='mac' && a?.available) return {id,platform:'macos',canRequest:a.canRequest,namedButtons:a.namedButtons}
}

// With the picture focused every key that the browser lets through goes to the computer. Ctrl+Option+Esc leaves it.
const desktopKeys={Enter:'return',Backspace:'backspace',Delete:'delete',Tab:'tab',Escape:'escape',
  ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right'}
// The step of one physical key press, or nothing where the press is not for the computer.
export function keyStep(e){
  const named=desktopKeys[e.key]
  const mods=[e.metaKey && 'cmd',e.ctrlKey && 'ctrl',e.altKey && 'alt',e.shiftKey && 'shift'].filter(Boolean)
  const printable=[...e.key].length===1 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(e.key)
  if(named) return mods.length?{op:'key',key:named,mods}:{op:'key',key:named}
  // Option and AltGr write characters of the layout, such as @: those are text.
  if(!e.metaKey && (!e.ctrlKey || e.getModifierState?.('AltGraph')) && (!e.altKey && !e.ctrlKey || printable && !/[a-z0-9]/i.test(e.key)))
    return printable?{op:'type',text:e.key}:undefined
  const code=/^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code||'')
  const key=/^[a-z0-9\-=[\]\\;',./`]$/i.test(e.key)?e.key.toLowerCase():(code?.[1]||code?.[2])?.toLowerCase()
  if(key) return {op:'key',key,mods}
}
export function desktopKeyboard(image,toggle,deck,send){
  const symbols=Object.fromEntries([..."1234567890-=[]\\;',./\x60"].map((c,i)=>[c,'!@#$%^&*()_+{}|:"<>?~'[i]]))
  let shift=false,caps=false,numbers=false,small=false
  function update(){
    for(const button of deck.querySelectorAll('[data-char]')){
      const c=button.dataset.char
      const label=shift && symbols[c] || (caps!==shift?c.toUpperCase():c)
      if(button.textContent!==label) button.textContent=label
    }
    for(const button of deck.querySelectorAll('[data-key=shift]')) button.setAttribute('aria-pressed',String(shift))
    deck.querySelector('[data-key=caps]')?.setAttribute('aria-pressed',String(caps))
  }
  function layout(){
    const active=deck.contains(document.activeElement) && document.activeElement.dataset.key
    deck.replaceChildren()
    deck.toggleAttribute('data-compact',small)
    let line
    const row=()=>{
      line=document.createElement('div')
      deck.append(line)
    }
    const key=(name,label,description)=>{
      const button=document.createElement('button')
      button.type='button'
      button.tabIndex=-1
      button.dataset.key=name
      button.textContent=label
      if(description){
        button.title=description
        button.setAttribute('aria-label',description)
      }
      line.append(button)
      return button
    }
    const chars=text=>{for(const c of text) key(c,c).dataset.char=c}
    const back=()=>key('backspace','⌫','Backspace')
    const arrows=()=>{
      key('left','←','Left arrow')
      key('down','↓','Down arrow')
      key('right','→','Right arrow')
    }
    row()
    key('escape','Esc','Esc · Escape')
    if(small){
      key('tab','Tab')
      key('left','←','Left arrow')
      key('up','↑','Up arrow')
      key('down','↓','Down arrow')
      key('right','→','Right arrow')
      row()
      chars(numbers?'1234567890':'qwertyuiop')
      row()
      chars(numbers?"\x60-=[]\\;'":'asdfghjkl')
      row()
      key('shift','⇧','Shift')
      chars(numbers?',./':'zxcvbnm')
      back()
      row()
      key('mode',numbers?'ABC':'123')
      chars(',')
      key('space','Space')
      chars('.')
      key('return','↵','Enter')
    }else{
      chars('\x601234567890-=')
      back()
      row()
      key('tab','Tab')
      chars('qwertyuiop[]\\')
      row()
      key('caps','Caps','Caps lock')
      chars("asdfghjkl;'")
      key('return','Enter')
      row()
      key('shift','⇧ Shift','Shift')
      chars('zxcvbnm,./')
      key('up','↑','Up arrow')
      row()
      key('space','Space')
      arrows()
    }
    update()
    const first=[...deck.querySelectorAll('button')].find(b=>b.dataset.key===active)||deck.querySelector('button')
    first.tabIndex=0
    if(active) first.focus({preventScroll:true})
  }
  function show(open){
    shift=caps=numbers=false
    toggle.setAttribute('aria-expanded',String(open))
    deck.hidden=!open
    if(!open) return deck.replaceChildren()
    small=deck.clientWidth<580
    layout()
    deck.scrollIntoView({block:'nearest'})
  }
  toggle.onclick=()=>show(deck.hidden)
  deck.onmousedown=e=>{if(document.activeElement===image) e.preventDefault()}
  // The entire keyboard is one tab stop. Navigate by key position, including
  // uneven rows and the inverted T of arrow keys on larger screens.
  deck.onfocusin=e=>{
    const old=deck.querySelector('[tabindex="0"]')
    if(old) old.tabIndex=-1
    e.target.tabIndex=0
  }
  deck.onkeydown=e=>{
    if(!e.key.startsWith('Arrow') || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    e.stopPropagation()
    const button=e.target,line=button.parentElement
    let next=e.key==='ArrowLeft'?button.previousElementSibling:button.nextElementSibling
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      const row=e.key==='ArrowUp'?line.previousElementSibling:line.nextElementSibling
      if(!row) return
      const center=b=>b.offsetLeft+b.offsetWidth/2,x=center(button)
      next=[...row.children].sort((a,b)=>Math.abs(center(a)-x)-Math.abs(center(b)-x))[0]
    }
    next?.focus()
  }
  deck.onclick=e=>{
    const button=e.target.closest('button')
    if(!button || deck.hidden || toggle.disabled || !deck.isConnected) return
    const {key,char}=button.dataset
    if(key==='mode'){
      numbers=!numbers
      shift=false
      return layout()
    }
    if(key==='shift') shift=!shift
    else if(key==='caps') caps=!caps
    else {
      send(char || key==='space'?{op:'type',text:char?button.textContent:' '}:{op:'key',key})
      shift=false
    }
    update()
  }
  image.onkeydown=e=>{
    if(document.activeElement!==image || e.isComposing || toggle.disabled) return
    if(e.key==='Escape' && e.ctrlKey && e.altKey){
      e.preventDefault()
      e.stopPropagation()
      return toggle.focus()
    }
    const step=keyStep(e)
    if(!step) return
    e.preventDefault()
    e.stopPropagation()
    if(step.key==='return' && e.repeat) return
    send(step)
  }
  return {
    close(){if(!deck.hidden) show(false)},
    resize(){
      // A phone fills this place with its own keyboard row, which is left as it is.
      if(deck.hidden || !deck.clientWidth || small===(deck.clientWidth<580) || !deck.querySelector('[data-key]')) return
      small=deck.clientWidth<580
      numbers=shift=caps=false
      layout()
    }
  }
}

const endedText=new Map([
  ['asleep','The display went to sleep. Wake it before reconnecting.'],
  ['locked','Locked desktop. Unlock the computer before connecting.'],
  ['console','The shared login session became unavailable. Return to that session, then reconnect.'],
  ['display','The shared display changed. Check the connected display before reconnecting.'],
  ['uncertain','The connection was lost before the computer answered. Check the last click.'],
  ['capture','Screen frames stopped. Check display power and capture permissions before reconnecting.']
])

// The frame in flight and the sign-in check come out of this. The hub gives a command 6 s.
const inputLimit=4000

export const desktopBlocked=reason=>endedText.get(reason)||''

// The header chip of a share that this tab looks away from. Nothing else is a reason for one.
export function sharedChip({session:s,self,initiated,name,now,onScreen}){
  return s?.active && !s.hosting && s.id===initiated && s.sender===self && s.until>now && !onScreen?{id:s.id,name}:null
}

export function assistancePanel({owner=false,relay=false,state,api,refresh,button,esc,icon,modal,$,toast,close,handlers,chatId,terminal,before,screenChat,openScreenChat,
  keyless=()=>false,taskChat=()=>undefined,explicitButton=()=>undefined,canSaveScreenChat=()=>true,canReconnect=()=>true,destination=()=>'mac',selected=()=>true,machineName=()=>'Coordinator Mac'}){
  const main=$('main'), host=document.createElement('section')
  host.id='live-assist'
  if(before) before.before(host)
  else main.querySelector('header').after(host)
  const bridge=owner ? handlers?.lumaAssist : undefined
  let active='',signature='',pending=null,latest=null,plan=null,revision=0,awaitingFrame
  let resize,keyboard,expires,sending=false,frameTag='',nextRead=0
  let timer,stale,epoch=0,pictureVersion=0,stopping='',scope=''
  let idle=0,idleUntil=0,budget=0,minimum=170,throttled=0
  let dismissed,away=false,nextPulse=0,unlockClosed=false
  // What went through the relay in the last minute, and whether an input of the hands is on its way.
  const spent=[]
  let delivering=false,pushedBack=0
  const recentSends=()=>{
    while(spent[0]<performance.now()-60000) spent.shift()
    return spent.length
  }
  // The unlock form, or the row that offers it, and the row's own Unlock button.
  let unlockBox,unlockRow,unlockPress
  // The share that this page had and did not end itself, and what keeps it while the tab is hidden.
  let had=null,keeping=null
  // A share that ended on an unanswered input says so once it is back.
  let checkLast=false,hands
  // The direct line of this share, and when it may next be tried.
  let screenSurface,viewer3,shrunk=''
  // The share that was lost, while it is brought back, and whether that was given up.
  let lost,gaveUp=''
  // The computer for which the tries are used up until a picture comes or the person asks, and the last session seen.
  let quit='',seen=''
  function comeBack(){
    if(document.hidden || session() || !lost || !selected() || destination()!==lost.target ||
      target()?.trusted!==true || !target()?.canRequest || target()?.blocked) return false
    if(lost.check) checkLast=true
    void send('request',{trustedOnly:true}).then(()=>refresh(true)).catch(()=>{})
  }
  const reconnect=reconnector({attempt:comeBack,gaveUp:()=>{gaveUp=lost?.id??'';quit=lost?.target??'';lost=undefined;void refresh(true)}})
  let line,lineFor='',lineTries=0,lineAfter=0,nextCheck=0,lineWhy='',heldUntil=0
  // Why this viewer elsewhere sees still pictures, as far as this page can tell.
  function stills(){
    if(!relay || line?.live) return ''
    if(!canStream()) return 'This browser cannot show the live picture.'
    if(keyless()) return 'Pair this browser again for the live picture.'
    if(session()?.direct!==true) return 'This computer offers this browser no live picture.'
    return ({setup:'The computer could not start the live picture.',network:'This network blocks the live picture. Try Wi-Fi.',
      picture:'This browser could not draw the live picture.',live:'The live picture dropped. Trying again.'})[lineWhy]??'Starting the live picture.'
  }
  function dropLine(){
    const old=line
    line=undefined
    old?.close()
  }
  // Still pictures run on until the line draws its first one, and come back when it closes or says nothing.
  function startLine(s,version){
    const {surface,canvas}=screenSurface??{}
    if(lineFor!==s.id){lineFor=s.id;lineTries=0;lineAfter=0}
    if(line || s.direct!==true || !canvas?.isConnected || !canStream() || lineTries>=3 || performance.now()<lineAfter) return
    const current=()=>line===made && connected(version)
    const made=directLine({canvas,
      signal:data=>send('direct',data),
      closed:()=>{viewer3?.whole();feedback('That window closed.')},
      picture:()=>{
        if(!current()) return
        surface.classList.add('live')
        alive(version,s)
      },
      ended:(wasLive,why)=>{
        lineWhy=why
        surface.classList.remove('live')
        viewer3?.state(relay?'slower':'live')
        lineTries=wasLive?0:lineTries+1
        lineAfter=performance.now()+10000
        if(line!==made) return
        line=undefined
        if(connected(version)) void send('directEnd').catch(()=>{}).finally(schedule)
        nextRead=0
      }
    })
    line=made
  }
  // The screen as shown is current: a press may be made on it for five seconds.
  function alive(version,s,started=Date.now()){
    const picture=$('#live-frame')
    latest=started
    // Only a picture says that the share is back: the next loss has its two minutes anew.
    reconnect.stop()
    lost=undefined
    quit=''
    viewer3?.state(!relay || line?.live?'live':'slower')
    viewer3?.fit(line?.live?screenSurface.canvas.width:picture?.naturalWidth,line?.live?screenSurface.canvas.height:picture?.naturalHeight)
    picture?.classList?.remove('stale')
    screenSurface?.canvas?.classList.remove('stale')
    if(checkLast){
      checkLast=false
      feedback('Reconnected. Check the last click.')
    }
    throttled=0
    updateTaskButtons()
    awaitingFrame?.()
    clearTimeout(stale)
    stale=setTimeout(()=>{
      if(version!==epoch) return
      // The picture stays, dimmed. No press is sent on it.
      latest=null
      frameTag=''
      picture?.classList?.add('stale')
      screenSurface?.canvas?.classList.add('stale')
      viewer3?.state('reconnecting')
      updateTaskButtons()
      feedback('Reconnecting…')
    },Math.min(5000+started,s.until)-Date.now())
  }
  function awake(){
    if(!keeping) return
    clearTimeout(keeping[0])
    clearInterval(keeping[1])
    keeping=null
  }
  function hide(){
    awake()
    if(!had) return
    const {id,target:at}=had
    const beat=()=>void Promise.resolve(api('assist',{op:'heartbeat',id,target:at,hidden:true})).catch(()=>{})
    beat()
    keeping=[setTimeout(beat,3000),setInterval(beat,30000)]
  }
  const after=ms=>new Promise(done=>setTimeout(done,ms))
  // Sends the sealed password, and connects once the Mac says that it is open. Answers with the words to show.
  async function unlock(password){
    const at=destination()
    try{
      const started=await send('unlockStart')
      const sealed=await sealPassword(password,{id:started.id,device:state().self,key:started.key})
      const reply=await send('unlock',{id:started.id,...sealed})
      if(!reply.unlocked) return reply.wait?'The Mac did not unlock. Try again in '+reply.wait+(reply.wait===1?' minute.':' minutes.'):
        'The Mac did not unlock. Check the password.'
    }catch(e){return e.message}
    void connectUnlocked(at).catch(e=>toast(e.message))
    return 'Unlocked. Connecting…'
  }
  async function connectUnlocked(at){
    for(let n=0;n<8 && target()?.blocked;n++){
      await refresh(true)
      if(target()?.blocked) await after(1500)
    }
    // The Mac app has to see the open, idle screen once before it takes a request.
    await after(2500)
    await refresh(true)
    if(destination()!==at || session() || document.hidden || target()?.blocked || target()?.trusted!==true) return
    await send('request',{trustedOnly:true})
    await refresh(true)
  }
  const reconnectable=ended=>!!ended && endedText.has(ended.reason) && ended.id!==dismissed &&
    !session() && !target()?.blocked && ended.target===destination() && selected() && !!target()?.canRequest &&
    (!owner || ended.target!==state().self) && canReconnect(ended)
  // The card of the locked computer, where one shows: in the open popup before the page behind it.
  function unlockCard(){
    const cards=[...document.querySelectorAll('.remote-desktops>li')]
      .filter(card=>card.dataset.id===destination() && card.getClientRects().length)
    return cards.find(card=>card.closest('dialog[open]'))??cards[0]
  }
  // The form opens in that card, and no row beside it offers Unlock a second time.
  function placeUnlock(){
    if(!unlockBox && !unlockRow && !unlockPress) return
    const card=unlockCard()
    if(unlockBox){
      const home=card??host,held=document.activeElement
      if(unlockBox.parentNode!==home){
        home.append(unlockBox)
        if(unlockBox.contains(held)) held.focus()
      }
    }
    if(unlockRow) card?unlockRow.remove():unlockRow.parentNode!==host && host.append(unlockRow)
    if(unlockPress) card?unlockPress.button.remove():unlockPress.button.parentNode!==unlockPress.row && unlockPress.row.append(unlockPress.button)
  }
  function dropUnlock(){
    unlockBox?.remove()
    unlockBox=unlockRow=unlockPress=undefined
  }
  function cancelUnlock(){
    const home=unlockBox?.parentNode
    unlockClosed=true
    status()
    home?.querySelector('[data-action=unlock]')?.focus()
  }
  // A view that is over must not stay in full screen: the browser takes no press on the page behind it.
  function leaveFull(){
    host.classList.remove('desk-full')
    if(document.fullscreenElement!==host) return
    navigator.keyboard?.unlock?.()
    void document.exitFullscreen().catch(()=>{})
  }
  function showInterruption(ended){
    host.classList.remove('expanded')
    if(!reconnect.running) leaveFull()
    host.replaceChildren()
    const unlockable=target()?.unlock===true
    if(unlockable && !unlockClosed){
      unlockBox=unlockForm(document,{submit:unlock,cancel:cancelUnlock})
      host.append(unlockBox)
      placeUnlock()
      return
    }
    const block=desktopBlocked(target()?.blocked)
    const shown=!!ended && dismissed!==ended.id && endedText.has(ended.reason)
    if(!shown && !block) return
    const row=document.createElement('div'),message=document.createElement('p'),done=document.createElement('button')
    row.className='share-ended'
    message.setAttribute('role','status')
    message.textContent=!shown?block:reconnect.running?'Reconnecting…':gaveUp===ended.id?'Lost the connection.':'Sharing stopped. '+endedText.get(ended.reason)+' Background browsers and independently authorized tmux can continue while the machine is awake.'
    done.textContent='Dismiss'
    done.type='button'
    done.onclick=()=>{dismissed=ended.id;reconnect.stop();lost=undefined;row.remove();leaveFull()}
    row.append(message)
    if(reconnectable(ended)){
      const retry=document.createElement('button')
      retry.type='button'
      retry.textContent=gaveUp===ended.id?'Try again':'Reconnect'
      retry.dataset.do='assist-reconnect'
      retry.dataset.id=ended.id
      row.append(retry)
    }
    if(block){
      // A genuine block: ask the host afresh. Nothing is requested by this press.
      const again=document.createElement('button')
      again.type='button'
      again.textContent='Check again'
      again.onclick=()=>void refresh(true)
      row.append(again)
    }
    if(unlockable){
      const open=document.createElement('button')
      open.type='button'
      open.textContent='Unlock'
      open.dataset.action='unlock'
      open.onclick=()=>showUnlock()
      row.append(open)
      if(shown) unlockPress={row,button:open}
      else unlockRow=row
    }
    if(shown) row.append(done)
    host.append(row)
    placeUnlock()
  }
  let work=null,workStamp='',workBusy=false,workVersion=0,hostActive=false,formChat='',formSource,taskContext,savedTask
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
  // A desktop task has its own conversation. Keep controls available from
  // the initiating view and its new receipt without touching the prior chat.
  const controlsWork=()=>!!work && (work.chatId===chatId() ||
    taskContext?.id===work.chatId && taskContext.source===chatId())
  const locked=()=>workBusy || session()?.control?.stage==='running' || work?.stage==='running' ||
    (work?.stage==='waiting' && !controlsWork())
  const send=(op,extra={},guard)=>{
    const s=session()
    if(owner && ['access','upstream','terminalAccess'].includes(op)) return api('assist',{op,...extra})
    if(op==='unlockStart' || op==='unlock'){
      if(s || !selected() || target()?.unlock!==true && op==='unlockStart') return Promise.reject(new Error(wrongMachine))
      return api('assist',{op,target:destination(),...extra})
    }
    if(op==='request'){
      if(target()?.blocked) return Promise.reject(Error(desktopBlocked(target().blocked)))
      if(s || !selected() || !target()?.canRequest || (owner && destination()===state().self) ||
        (extra.trustedOnly && target()?.trusted!==true))
        return Promise.reject(new Error(wrongMachine))
      return api('assist',{op,target:destination(),...(extra.trustedOnly?{trustedOnly:true}:{})})
    }
    if(!s || (op!=='stop' && (hosting(s)?!['approve','heartbeat'].includes(op):!viewer(s))))
      return Promise.reject(new Error('Screen access changed. Check your connection.'))
    if(relay) spent.push(performance.now())
    return api('assist',{op,id:s.id,...(!hosting(s)?{target:assigned(s)}:{}),...extra},relay?guard:undefined)
  }
  function identity(s){
    const {self,account,pool}=state()||{}
    return JSON.stringify([s.id,assigned(s),s.sender,s.account,self,account?.id,pool?.id,s.manual,s.agent,s.automation])
  }
  function connected(version){
    const s=session()
    return version===epoch && !document.hidden && !!active && active!==stopping &&
      s?.active && active===s.id && viewer(s) && scope===identity(s)
  }
  function watching(version){
    return connected(version) && !away && host.getClientRects().length>0
  }
  function expand(enabled){
    host.classList.toggle('expanded',enabled)
    const zoom=host.querySelector('[data-do="assist-zoom"]')
    if(zoom) zoom.textContent=enabled?'Shrink':'Expand'
    return zoom
  }
  // A different workspace page can hide the viewer without disconnecting
  // the originating tab. Drop its frame and any pending action immediately.
  function syncSurface(){
    const hidden=!!active && !hosting(session()) && !host.getClientRects().length
    if(hidden===away) return false
    away=hidden
    if(away){
      expand(false) // Release the keyboard focus trap on Back or Forward.
      leaveFull()
    }
    epoch++
    clearFrame()
    // Opening and closing the same desktop must not reset its frame limit.
    idle=idleUntil=nextPulse=0
    return true
  }
  function fresh(){
    return latest!==null && Date.now()>=latest && Date.now()-latest<5000
  }
  function clearFrame(){
    heldUntil=0
    if(line){
      dropLine()
      if(session()?.active) void send('directEnd').catch(()=>{})
    }
    screenSurface?.surface.classList?.remove('live')
    clearTimeout(stale)
    latest=null
    frameTag=''
    pictureVersion++
    $('#live-frame')?.removeAttribute('src')
    updateTaskButtons()
    clearPlan()
  }
  function clearPlan(discard=false){
    awaitingFrame?.()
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
    const marker=$('#live-marker'),image=line?.live?screenSurface.canvas:$('#live-frame'),point=plan?.point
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
    if($('dialog[open] #assist-consent') && (!local || s.active || s.connecting || s.resumesAfterPermissions || $('[data-do="assist-approve"]')?.dataset.id!==s.id && canReview())) close()
    if(s?.permissionRequired && $('dialog[open] #assist-setup')) $('#assist-setup').hidden=false
    if($('dialog[open] #live-goal') && (formChat!==chatId() || !s?.automation)) close()
    const current=id?identity(s):''
    if(scope!==current){
      scope=current
      active=id
      stopping=''
      idle=idleUntil=nextRead=budget=0
      minimum=170
      clearFrame()
      work=null
      taskContext=undefined
      savedTask=undefined
      workStamp=''
      workBusy=false
      workVersion++
      if($('dialog[open] #live-text, dialog[open] #live-goal')) close()
    }
    if(hostActive!==!!(active&&local)){
      hostActive=!!(active&&local)
      bridge?.postMessage({active:hostActive})
    }
    if(plan && !currentReview()) clearPlan(true)
    const ended=!s && access()?.ended
    if(id && !local) had={id,target:assigned(s)}
    // A share that was lost to a silence, to sleep or to a failed picture comes back by itself, under full control alone.
    const silent=['lost','asleep','uncertain','capture','display']
    const quietly=!!ended && silent.includes(ended.reason)
    const drop=()=>{reconnect.stop();lost=undefined}
    if(lost && (destination()!==lost.target || s && (local || assigned(s)!==lost.target))) drop()
    if(s){
      seen=s.id
      gaveUp=''
    }else{
      // A session that went in another way was stopped or refused: nothing asks for it again.
      if(seen && !(quietly && ended.id===seen) || lost && ended && ended.id!==lost.id && !quietly) drop()
      seen=''
      if(lost && quietly) lost.id=ended.id
    }
    if(quietly && had && ended.id===had.id){
      const at=had.target
      had=null
      if(quit===at) gaveUp=ended.id
      else{
        lost={id:ended.id,target:at,check:ended.reason==='uncertain'}
        // Where no picture came since the last loss, the same two minutes go on and the next try waits its turn.
        if(!reconnect.running){
          reconnect.start()
          comeBack()
        }
      }
    }
    if(!target()?.blocked) unlockClosed=false
    // The form stays as it is while the Mac is locked: a redraw would take the typed password with it.
    const signatureNext=JSON.stringify(!s && target()?.unlock===true && !unlockClosed?['unlock',destination()]:
      !s && (ended || target()?.blocked)?[ended?.id,ended?.target,ended?.reason,reconnectable(ended),reconnect.running,gaveUp,target()?.blocked,target()?.unlock]:s && [scope,s.id,s.target,s.active,s.agent,s.automation,s.name,s.account,local,!!visible,id,...(s.active?[]:[s.connecting,s.permissionRequired,s.resumesAfterPermissions])])
    if(signatureNext===signature){
      placeUnlock()
      syncWork(s)
      if(syncSurface()) schedule()
      return
    }
    clearTimeout(timer)
    epoch++
    if(latest!==null || plan) clearFrame()
    resize?.disconnect()
    keyboard=undefined
    signature=signatureNext
    dropUnlock()
    host.classList.remove('expanded')
    if(!s){
      showInterruption(ended)
      if($('dialog[open] #assist-consent')) close()
      return
    }
    const title=local?(s.active?'Sharing with '+s.name:s.permissionRequired?'Waiting for Mac permissions':s.connecting?'Connecting '+s.name:s.name+' requests screen control'):
      !visible?'Screen connection unavailable':s.active?machineName()+' · Live':
      s.permissionRequired?'Waiting for Mac permissions · '+machineName():
      s.connecting?'Connecting to '+machineName():
      (target()?.platform==='macos'?'Waiting for Mac approval · ':'Waiting for approval · ')+machineName()
    host.innerHTML=`<div class="live-bar">${icon('Monitor')}<span class="cut" title="${esc(title)}">${esc(title)}</span>
      <time id="live-time"></time>${!s.active&&local&&s.resumesAfterPermissions?button('mac-permissions','Mac permissions…','primary'):!s.active&&local&&!s.connecting?button('assist-review','Review','primary',s.id):''}${button('assist-stop',s.active?'Stop':local?'Decline':'Cancel','danger',s.id)}</div>`
    // A request that waits for a press says where, and how to need none.
    if(!local && visible && !s.active && !s.permissionRequired && !s.connecting && target()?.platform==='macos'){
      const tip=document.createElement('p')
      tip.setAttribute('role','status')
      tip.textContent=target().trusted===false?
        'Allow this on '+machineName()+'. To skip this, open Luma there and give this device full control.':
        'Allow this on '+machineName()+'.'
      host.append(tip)
    }
    if(s.permissionRequired && !s.active){
      const tip=document.createElement('p')
      tip.className='setup-notice live-setup-notice'
      tip.setAttribute('role','status')
      tip.textContent=s.resumesAfterPermissions?
        'Grant Screen Recording and Accessibility in Luma → Mac permissions on '+(local?'this Mac':machineName())+'. The connection resumes automatically.':local?'Review Screen Recording and Accessibility in Mac permissions. Then choose Review to approve this request.':
        'On '+machineName()+', open Luma → Mac permissions. Check Screen Recording and Accessibility, then review the request on that Mac.'
      host.append(tip)
    }
    if(!active || local) return schedule()
    host.insertAdjacentHTML('beforeend',`<div class="live-stage">
      <div class="live-picture">
        <img alt="Live desktop on ${esc(machineName())}. Click to control or focus to type. Use the onscreen keyboard for Tab and Escape." id="live-frame" tabindex="0" draggable="false">
        <span hidden id="live-marker" aria-hidden="true"></span>
      </div>
      <div id="live-work" hidden></div>
      <p id="live-keys" class="live-keys">Keys go to the computer. Ctrl+Option+Esc leaves the picture.</p><div class="live-tools">
        <button class="btn" data-do="assist-zoom">Expand</button>
        <button class="btn" data-do="assist-type">Type</button>
        <button class="btn" type="button" id="live-key" aria-controls="live-keyboard" aria-expanded="false" title="Keyboard">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18v14H3zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8"/></svg>Keyboard</button>
        <button class="btn" data-do="assist-up" aria-label="Scroll up">↑</button><button class="btn" data-do="assist-down" aria-label="Scroll down">↓</button>
      </div>
      <div id="live-keyboard" role="toolbar" aria-label="Remote desktop keyboard" hidden></div>
      <div id="live-terminal" class="row" hidden></div><div id="live-feedback" role="status">Connecting…</div>
      <div id="live-plan"></div>
    </div>`)
    const picture=$('#live-frame')
    const {surface:image,canvas}=desktopSurface(picture,document)
    const deck=$('#live-keyboard')
    keyboard=desktopKeyboard(image,$('#live-key'),deck,step=>input(step))
    resize=new ResizeObserver(()=>{positionMarker();keyboard?.resize()})
    resize.observe(image)
    resize.observe(image.parentElement)
    screenSurface={surface:image,canvas}
    resize.observe(deck)
    viewer3=canvas?desktopViewer({host,surface:image,name:machineName(),icon,why:stills,send:step=>input(step),
      ...(session()?.choose===true?{screens:()=>send('screens'),choose:view=>send('view',view)}:{}),hands:()=>hands,say:feedback,
      // Copy and Paste stand only where the computer offers them: the owner's own pairing with a Mac.
      mac:session()?.clipboard===true,lockable:target()?.platform==='macos',
      clipboard:deskClipboard({clipboard:navigator.clipboard,Item:globalThis.ClipboardItem,say:feedback,
        send:text=>send('clipboard',text===undefined?{}:{text})})}):undefined
    // The picture takes the page, unless this share's viewer was made small.
    if(canvas && shrunk!==active) expand(true)
    viewer3?.state(relay?'slower':'live')
    hands=desktopHands({image,layer:canvas?image:undefined,
      ...(viewer3?{zoom:viewer3.zoom,box:viewer3.box,room:viewer3.room,area:viewer3.stage,asPad:viewer3.asPad}:{}),
      moveGap:()=>line?.live?16:relay?relayGap(recentSends()):330,
      drags:()=>session()?.liveDrag===true,
      size:()=>line?.live?canvas.width+'×'+canvas.height:picture.naturalWidth+'×'+picture.naturalHeight,
      view:()=>[epoch,chatId(),session()?.terminalRef].join(),
      fresh:()=>fresh() && watching(epoch),
      locked,
      busyWith:ring=>{ring?.no();working()},
      mac:()=>target()?.platform==='macos',
      // Moves and drags go through the relay to this Mac too, paced by what else was sent. A Mac behind it has them
      // on a direct line alone: its link has a send limit of its own.
      hover:()=>(line?.live || assigned(session())==='mac' && (!relay || target()?.platform==='macos')) &&
        !plan && (!sending || delivering) && performance.now()>=pushedBack,
      shown:()=>line?.live?line.version:pictureVersion,
      deliver,
      say:feedback,
      idle:schedule
    })
    syncWork(s)
    schedule()
  }
  const feedback=(text,action)=>{
    const line=$('#live-feedback')
    // What macOS blocks stays long enough to be read: nothing replaces it meanwhile.
    if(!line || Date.now()<heldUntil) return
    const holds=text===notes.prompt
    if(holds) heldUntil=Date.now()+8000
    line.textContent=text
    if(text) viewer3?.problem(holds?8000:5000)
    if(!action) return
    const press=document.createElement('button')
    press.type='button'
    press.className='btn'
    press.textContent=action.label
    press.onclick=action.run
    line.append?.(press)
  }
  // Luma works on this screen: a press says so, with the way to take over.
  function working(){
    const mine=controlsWork() && work.stage==='running'
    feedback('Luma is working. Take over to click.',mine?{label:'Take over',run:()=>void taskControl('takeover',active)}:undefined)
  }
  const liveWork=()=>['running','waiting'].includes(work?.stage)
  // Only a confirmed task with an explicit save choice may write to a chat.
  // Repeated frames often carry the same status. Serialize changes to this
  // one message and never replay a screen command on a history write failure.
  function saveProgress(retry=false){
    const task=savedTask
    if(!task || work?.chatId!==task.thread || (task.done && !retry)) return
    const {stage,steps,application,result}=work
    const stamp=JSON.stringify([stage,steps,application,result])
    if(!retry && task.stamp===stamp) return
    task.stamp=stamp
    task.done=!liveWork()
    task.failed=false
    const {taskId,text,chatId,target,previousTurnId}=task
    task.chain=task.chain.then(async()=>{
      if(savedTask!==task || !session()?.active || scope!==identity(session()) || !viewer(session())) return
      try{
        if(!task.saved && !canSaveScreenChat()) throw Error()
        if(await screenChat({taskId,text,chatId,target,stage,steps,application,result,...(previousTurnId?{previousTurnId}:{})})===false) throw Error()
        task.saved=true
        if(task.done && stamp===task.stamp) task.text=''
      }catch{
        if(savedTask!==task || stamp!==task.stamp) return
        task.failed=true
        toast('Couldn’t save the screen task to chat. You can retry without running it again.')
      }
      if(savedTask===task) renderWork()
    })
  }
  function setWork(next){
    if(!next || typeof next.chatId!=='string' || !['running','waiting','complete','stopped','failed'].includes(next.stage)) return
    work=next
    if(liveWork()) clearPlan()
    saveProgress()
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
    if(!area) return
    const s=session()
    if(!s?.automation || !s.agent || s.manual || s.terminalRef){area.hidden=true;area.removeAttribute('data-vision');return}
    const same=controlsWork(),stage=same?work.stage:''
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
    const text=[label,same && work.vision && stage==='running'?'Sharing screenshots':'',detail].filter(Boolean).join(' · ')
    if(info.textContent!==text) info.textContent=text
    if(info.dataset.stage!==stage) info.dataset.stage=stage
    const vision=liveWork() && work.vision===true
    area.toggleAttribute('data-vision',vision && work.stage==='running')
    const key=[liveWork()?(same?stage:'other'):'idle',savedTask?.taskId,savedTask?.failed,savedTask?.saved].join(':')
    if(actions.dataset.stage!==key){
      const focused=actions.contains(document.activeElement) && document.activeElement.dataset.do
      const controls=liveWork()?same?
        (stage==='running'?button('assist-takeover','Take over','primary',active):button('assist-resumeGoal',vision?'Resume with screenshots':'Hand back to Luma','primary',active))+
          button('assist-stopGoal','End task','danger',active):'':
        button('assist-task','Hand to Luma','primary',active)
      actions.dataset.stage=key
      actions.innerHTML=controls+
        (savedTask?.failed?button('assist-save-chat','Retry save','',savedTask.taskId):'')+
        (savedTask?.saved && openScreenChat?button('assist-open-chat','Open chat','',savedTask.taskId):'')
      if(focused){
        info.tabIndex=-1
        const next=[...actions.children].find(el=>el.dataset.do===focused)
        ;(next||info).focus({preventScroll:true})
      }
    }
    updateTaskButtons()
    if(locked()) keyboard?.close()
    for(const el of host.querySelectorAll('.live-tools button:not([data-do=assist-zoom])')) el.disabled=locked()
    $('#live-frame')?.setAttribute('aria-disabled',String(locked()))
  }
  function updateTaskButtons(){
    for(const b of host.querySelectorAll('#live-work .work-actions button')){
      const needsFrame=b.dataset.do==='assist-task' || b.dataset.do==='assist-resumeGoal'
      b.disabled=workBusy || needsFrame && !fresh()
    }
  }
  async function taskControl(op,id,initialText){
    const s=session(),chat=chatId()
    if(!s?.active || !s.agent || !s.automation || s.manual || id!==active || !viewer(s) || workBusy || !chat || document.hidden) return
    if((op==='goal'||op==='resumeGoal'||op==='task') && !fresh())
      return toast('Wait for a fresh screen before starting an app task.')
    if(op==='task'){
      if(liveWork()) return
      formChat=chat
      formSource=taskChat()
      const busy=screenChat && (!canSaveScreenChat() || formSource===null)
      modal('Hand to Luma',`<p><strong>${esc(machineName())}</strong></p><label for="live-goal">What should Luma do in the current app?</label>
        <textarea id="live-goal" rows="2" maxlength="1000" autocomplete="off" spellcheck="false" placeholder="For example, switch to the week view"></textarea>
        <p>The AI provider receives your task, app name and visible control labels. Luma can press buttons in this window without asking again. It skips text fields.</p>
        <p class="meta">Keep private details out. Take over or stop at any time.</p>
        ${s.vision===true?`<label class="check"><input type="checkbox" id="live-vision" aria-describedby="live-vision-hint"><span>Share desktop screenshots with ${esc(s.visionName||'the AI provider')} for this task</span></label>
          <p class="meta" id="live-vision-hint">Requires image support. This sends your entire display, including notifications, even in the background. Take over or end the task to stop.</p>`:''}
        ${screenChat?`<label class="check"><input type="checkbox" id="live-save-chat" ${busy?'disabled aria-describedby="live-save-hint"':formSource?'checked':''}><span>Save task, app name and progress in ${formSource!==undefined?'this chat':'a new chat'}</span></label>
          <p class="meta" id="live-save-hint" role="status" ${busy?'':'hidden'}>Chat history is unavailable. Start without saving, or try again later.</p>`:''}
        <div class="row">${button('assist-goal','Start task','primary',id)}${button('close','Cancel')}</div>`)
      const field=$('dialog[open] #live-goal')
      if(field){
        if(initialText) field.value=initialText
        const choice=$('#live-vision')
        if(choice){
          const hint=$('#live-vision-hint'),original=hint.textContent
          const update=()=>{
            const exact=!!explicitButton(field.value.trim())
            choice.disabled=exact
            if(exact) choice.checked=false
            hint.textContent=exact?'Luma checks an exact button name directly. This step sends no screenshots.':original
          }
          field.addEventListener('input',update)
          update()
        }
        field.focus({preventScroll:true})
      }
      return
    }
    const text=op==='goal'?$('#live-goal')?.value.trim():undefined
    const save=text && screenChat && $('#live-save-chat')?.checked
    const vision=!!text && s.vision===true && $('#live-vision')?.checked===true
    if(op==='goal'){
      if(liveWork() || chat!==formChat || !$('dialog[open] #live-goal')) return
      if(!text || text.length>1000) return toast('Enter a task of up to 1,000 characters.')
      if(save && (!canSaveScreenChat() || formSource===null ||
        JSON.stringify(formSource)!==JSON.stringify(taskChat()))){
        const choice=$('#live-save-chat')
        choice.checked=false
        choice.disabled=true
        choice.setAttribute('aria-describedby','live-save-hint')
        $('#live-save-hint').hidden=false
        return
      }
      close()
    }else if(!liveWork() || !controlsWork() || (op==='takeover' && work.stage!=='running') ||
        (op==='resumeGoal' && work.stage!=='waiting')) return
    const version=++workVersion
    const thread=op==='goal'?crypto.randomUUID():work.chatId
    if(op==='goal') taskContext={id:thread,source:chat}
    const current=(requested=thread)=>requested===thread && version===workVersion && id===active && chat===chatId() && viewer(session()) &&
      (op==='goal'?taskContext?.id===thread:work?.chatId===thread && controlsWork())
    workBusy=true
    clearPlan(true)
    renderWork()
    try{
      const result=await send(op,{chatId:thread,...(text?{text}:{}),...(vision?{vision:true}:{})},current)
      if(!current()) return
      if(result?.ok!==true || result.work?.chatId!==thread) throw new Error()
      if(op==='goal') savedTask=save?{thread,taskId:crypto.randomUUID(),chatId:formSource?.chatId||thread,
        previousTurnId:formSource?.previousTurnId,target:assigned(s),text,chain:Promise.resolve()}:undefined
      setWork(result.work)
    }catch{
      if(version===workVersion && id===active) feedback('Task update unconfirmed. Check the screen before trying again.')
    }finally{
      if(workVersion===version){
        workBusy=false
        schedule()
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
    const busy=!!pending || sending || !fresh()
    run.setAttribute('aria-disabled',String(busy))
    run.style.cursor=busy?'progress':''
    if(busy) run.setAttribute('aria-describedby','live-feedback')
    else run.removeAttribute('aria-describedby')
  }
  // One wake-up for an approval countdown, host heartbeat, or viewer capture.
  // No interval when disconnected, and no frame queue under slow delivery.
  function schedule(){
    clearTimeout(timer)
    const s=session()
    if(!s || stopping===s.id || s.until<=Date.now()){
      if(active && active!==stopping) status()
      return
    }
    let delay=1000
    if(active && !hosting(s)){
      syncSurface()
      if(!connected(epoch)){
        if(latest!==null) clearFrame()
        return
      }
      if(pending || sending || workBusy) return
      delay=line?.live && !away?1000:Math.max(0,(away?nextPulse:Math.max(nextRead,idleUntil))-performance.now())
    }
    timer=setTimeout(tick,Math.ceil(Math.min(s.until-Date.now(),delay)))
  }
  async function tick(){
    const s=session()
    if(!s || stopping===s.id) return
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
    if(!active) return schedule()
    if(hosting(s)){
      if(canReview()) await send('heartbeat').catch(()=>{})
      return schedule()
    }
    if(syncSurface()) return schedule()
    if(!connected(epoch) || sending || pending || workBusy) return
    const now=performance.now()
    if(!away) startLine(s,epoch)
    if(!away && line?.live){
      // Over the direct line the sign-in is still checked here, every few seconds.
      if(now>=nextCheck){
        const version=epoch
        nextCheck=now+8000
        pending=send('heartbeat',{}).catch(()=>{if(connected(version)) dropLine()})
        await pending
        pending=null
      }
      return schedule()
    }
    if(away){
      if(now<nextPulse) return schedule()
      const version=epoch
      nextPulse=now+3500
      pending=send('heartbeat',{},()=>connected(version) && away)
      try{await pending}
      catch{if(connected(version)) void refresh(true)}
      finally{pending=null;schedule()}
      return
    }
    if(now<Math.max(nextRead,idleUntil)) return schedule()
    // Meter starts, not round trips. A short burst on motion, followed by
    // room for state polling, input and stop under the shared relay quotas.
    const period=relay || assigned(s)!=='mac'?900:580
    budget=Math.max(budget,now)+period
    nextRead=Math.max(now+minimum,budget-3*period)
    pending=readFrame(s,epoch)
    reviewState()
    try{await pending}finally{
      pending=null
      reviewState()
      schedule()
    }
  }
  // A picture of the screen, from a read of it or with the answer to an input. An older one than the shown is left.
  async function showPicture(s,version,picture,frame,seen,started){
    const same=seen && frame.unchanged===true && seen===frame.frameTag && !frame.image
    const unchanged=picture.complete && picture.naturalWidth && (same && seen===frameTag ||
      typeof frame.image==='string' && picture.getAttribute('src')===frame.image)
    if(latest!==null && started<latest) return
    if(!unchanged){
      if(typeof frame.image!=='string' || !frame.image.startsWith('data:image/jpeg;base64,'))
        throw new Error('The screen changed. Refreshing the view.')
      const next=new Image()
      next.src=frame.image
      await next.decode()
      if(!watching(version) || !picture.isConnected) return
      if(!latest) feedback(viewer3?viewer3.hint():window.matchMedia?.('(pointer: coarse)').matches?'Tap to control.':'Click to control.')
      pictureVersion++
      picture.src=frame.image
    }
    frameTag=typeof frame.frameTag==='string' && /^[a-f0-9-]{36}$/i.test(frame.frameTag)?frame.frameTag:''
    if(Date.now()-started>=5000) throw new Error('Screen delayed. Waiting for a fresh view.')
    alive(version,s,started)
    idle=unchanged?Math.min(5,idle+1):0
    idleUntil=performance.now()+[12,180,380,750,1250,1900][idle]
  }
  async function readFrame(s,version){
    const started=Date.now(),taskVersion=workVersion,picture=$('#live-frame')
    try {
      const seen=latest?frameTag:''
      const frame=await send('frame',{frameTag:seen})
      if(!watching(version) || !picture?.isConnected) return
      if(frame.work && !workBusy && taskVersion===workVersion) setWork(frame.work)
      if(frame.viewClosed===true){viewer3?.whole();feedback('That window closed.')}
      await showPicture(s,version,picture,frame,seen,started)
    }catch(e){
      if(!watching(version)) return
      // On reopen there is no picture to invalidate yet. A newly requested
      // review stays disabled until a fresh frame arrives after the throttle.
      // A throttle says nothing about the picture: it stays until the stale timer.
      // A relay that did not answer says nothing about the sign-in: the picture stays, dims and is not clicked on.
      if(e.status>=500){viewer3?.state('reconnecting');feedback('Reconnecting…')}
      else if(e.status!==429) clearFrame()
      else{
        minimum=450 // Compatible with older coordinators.
        throttled=Math.min(throttled+1,4)
      }
      idleUntil=performance.now()+(e.status===429?1000*throttled:1000)
      feedback(e.message)
    }
  }
  async function deliver(command,ready){
    const version=epoch,picture=$('#live-frame'),before=pictureVersion,terminal=session().terminalRef
    const seen=latest?frameTag:''
    const current=()=>watching(version) && !locked() && session().terminalRef===terminal && ready()
    if(!current()) throw new Error('The view changed. Click again.')
    if(command.op!=='move') clearPlan()
    // Over the direct line every input is checked by the computer as it is over the relay.
    if(line?.live) return line.input(command)
    sending=delivering=true
    clearTimeout(timer)
    reviewState()
    try{
      const reply=await send('input',{input:command,picture:true,frameTag:seen},current)
      if(reply?.frame && watching(version) && picture?.isConnected)
        await showPicture(session(),version,picture,reply.frame,seen,Date.now()).catch(()=>{})
      idle=0
      // The picture that came with a move stands for the next read: moves replace reads, they do not add to them.
      if(reply?.frame && (command.op==='move' || command.op==='dragMove')) nextRead=performance.now()+900
      return {note:reply?.note,same:pictureVersion===before}
    }catch(e){
      // The pictures slow down first, so that clicks keep their share of the sends.
      if(e.status===429){
        minimum=1800
        idleUntil=performance.now()+2000
        pushedBack=performance.now()+10000
      }
      throw e
    }finally{
      sending=delivering=false
      reviewState()
    }
  }
  // Inputs go through the hands. The steps of a reviewed plan run alone, on a fresh picture.
  async function input(command){
    if(!active) return
    if(command) return hands?.step(command)
    if(locked()) return working()
    if(!watching(epoch)) return feedback(wrongMachine)
    if(sending || hands?.busy) return feedback('Wait for the previous input to finish.')
    if(!currentReview()) return reviewState()
    if(pending) return feedback('Screen updating. Review the new frame before running these steps.')
    if(!fresh()) return feedback('Reconnecting…')
    const version=epoch,review=plan,chat=chatId(),frame=pictureVersion
    const terminal=session().terminalRef
    sending=true
    clearTimeout(timer)
    reviewState()
    try{
      clearPlan()
      const ready=revision
      const current=()=>watching(version) && !locked() && chat===chatId() && frame===pictureVersion &&
        ready===revision && fresh() && session().terminalRef===terminal && review.until>Date.now()
      feedback('Sending…')
      await send('run',{plan:review.id,chatId:review.chat},current)
      if(!watching(version)) return
      idle=0
      feedback('Steps sent. Check the screen.')
    }catch(e){if(watching(version)) feedback(e.message)}
    finally{sending=false;reviewState();schedule()}
  }
  async function command(action,id){
    const a=state()?.assistance, s=a?.session
    const local=hosting(s),mac=hostPlatform()==='macos'
    if(action==='assist-terminal-access' && owner && a?.upstream?.terminalAvailable && !a.upstream.own){
      const allowed=a.upstream.terminalDirect
      return modal('Linked tmux access',`<p>${esc(state().linkedMac?.accountName||'Linked Constellation')} · ${allowed?'Allowed':'Off'}</p>
        <p class="setup-notice">The Constellation owner can view terminals, type commands, create and end tmux sessions from the coordinator and its signed-in web workspace without asking each time. Commands run as your desktop user.</p>
        <p>No screen is shared. Turning this off detaches Luma and leaves tmux sessions running.</p>
        <div class="row">${button(allowed?'assist-terminal-off':'assist-terminal-on',allowed?'Turn off':'Allow tmux access',allowed?'danger':'primary')}${button('close','Cancel')}</div>`)
    }
    if(['assist-terminal-on','assist-terminal-off'].includes(action) && owner && a?.upstream?.terminalAvailable &&
       (action==='assist-terminal-off' || state().linkedMac?.online)) return notify('terminalAccess',{allow:action==='assist-terminal-on'})
    if(action==='assist-upstream' && owner && a?.upstream && !a.upstream.own && (a.upstream.enabled || state().linkedMac?.online)){
      const allowed=a.upstream.enabled
      return modal('Linked screen requests',`<p>Allow my linked account to request this screen.</p>
        <p class="setup-notice">Requests need approval here. A viewer can see the main display, type, scroll and click until either side stops or disconnects.</p>
        <div class="row">${button(allowed?'assist-disconnect':'assist-connect',allowed?'Turn off':'Allow requests',allowed?'danger':'primary')}${button('close','Cancel')}</div>`)
    }
    if(['assist-connect','assist-disconnect'].includes(action) && owner && a?.upstream && (action==='assist-disconnect' || state().linkedMac?.online))
      return notify('upstream',{allow:action==='assist-connect'})
    if(action==='assist-access' && owner && (a?.hostAvailable??a?.available)){
      const account=state().accounts.find(p=>p.id===id)
      if(!account) return
      const allowed=a?.accounts?.includes(id)
      return modal('Screen control · This '+(mac?'Mac':'computer'),`<p>${esc(account.name)} · ${allowed?'Ask each time':'Off'}</p>
        <p class="setup-notice">${allowed?'Turning off screen requests also ends an active session.':'Allow paired devices and signed-in browsers on this account to request screen control. This permission is separate from shared actions.'}</p>
        <p>Ask each time requires approval here. The viewer can see the main display, click, scroll and type until either side stops or disconnects.</p>
        ${desktopGuide(hostPlatform(),true)}
        <div class="row">${button(allowed?'assist-revoke':'assist-allow',allowed?'Turn off requests':'Allow requests',allowed?'danger':'primary',id)}${button('close','Cancel')}</div>`)
    }
    if(owner && (action==='assist-revoke'||action==='assist-allow')) return notify('access',{accountId:id,allow:action==='assist-allow'})
    if(action==='assist-stop' && s && (!id || id===s.id)){
      had=lost=undefined
      quit=''
      reconnect.stop()
      viewer3?.state('stopped')
      stopping=s.id
      epoch++
      clearTimeout(timer)
      clearFrame()
      return notify('stop')
    }
    if(action==='assist-reconnect'){
      if(document.hidden || !id || a?.ended?.id!==id || !reconnectable(a.ended)) return
      quit=''
      return notify('request',{trustedOnly:target()?.trusted===true})
    }
    if(action==='assist-request' || action==='assist-connect-trusted'){
      quit=''
      if(action==='assist-connect-trusted'){
        if(selected() && target()?.trusted===true && target()?.canRequest)
          return notify('request',{trustedOnly:true})
        return
      }
      if(!selected()) return modal('Screen control',wrongMachine)
      if(!target()?.canRequest) return modal('Screen control is off','Ask the owner to allow screen control requests for your account in Constellation on the selected computer.')
      return notify('request')
    }
    if(action==='assist-review' && local && id===s.id && !s.resumesAfterPermissions && !s.connecting && !s.active && s.until>Date.now()){
      const remember=mac && handlers?.lumaPermissions && s.canRemember
      return modal(mac?'Share the main display?':'Share a window or screen?',`<p id="assist-consent">${esc(s.name)} on ${esc(s.account)} wants to see and control this ${mac?'Mac':'computer'} until either side stops or disconnects.</p>
        ${mac && handlers?.lumaPermissions?`<div id="assist-setup" ${s.permissionRequired?'':'hidden'}><p class="setup-notice">Check Screen Recording and Accessibility for Luma and its helper on this Mac. Return here to approve again.</p>${button('mac-permissions','Mac permissions…')}</div>`:''}
        ${s.inventoryV1===true?'<p>The Constellation owner can check tmux counts and session names during this session.</p>':''}
        <p class="setup-notice">Close private windows first. This person can click, type and scroll. Stay nearby and use Stop${mac?' Sharing in the menu bar':''} at any time.</p>
        ${canReview()?`${remember?`<p>Connect without asking again for this pairing. Choose Luma access separately when you confirm on this Mac.</p>
          ${button('mac-full-control','Connect and remember…','primary')}<hr><p>For this session only</p>`:''}
          ${s.manual?'<p>Manual control only. Agent stays paused during this handoff.</p>':`<label class="check"><input type="checkbox" id="allow-agent">Also allow reviewed agent steps</label>
          <p class="meta">The viewer must confirm each plan before Luma sends input.</p>`}
          ${a.automation===true?`<label class="check"><input type="checkbox" id="allow-automation">Allow app tasks</label>
            <p class="meta">Includes reviewed steps. Luma can press buttons in one window without asking at each step. The AI provider receives app and control names. The owner can also share screenshots for each task.</p>`:''}
          ${s.terminalOffer && !s.manual?`<label class="check"><input type="checkbox" id="allow-terminal">Allow tmux attachment</label>
            <p class="meta">The owner can view and type in an existing tmux session inside Luma, including content outside your shared window. Agent screen actions pause while attached. Stopping sharing disconnects this client.</p>`:''}
          ${mac?'':'<p class="meta">Choose what to share in the system picker after approval. The session starts only when you confirm there.</p>'}
          <div class="row">${button('assist-approve',remember?'Share once':'Share screen',remember?'soft':'primary',s.id)}${button('assist-stop','Decline','danger',s.id)}</div>`:
          '<p>Review this request in the Luma Mac app. macOS Screen Recording and Accessibility permission are required.</p>'}`)
    }
    if(action==='assist-approve' && local && canReview() && !s.connecting && !s.active && s.id===id && s.until>Date.now() && $('dialog[open] #assist-consent')){
      const automation=a.automation===true && !!$('#allow-automation')?.checked
      return notify('approve',{agent:automation || !!$('#allow-agent')?.checked,...(a.automation===true?{automation}:{}),...(s.terminalOffer && $('#allow-terminal')?.checked?{terminal:true}:{})})
    }
    if(!s?.active || !viewer(s)) return
    if((action==='assist-open-chat'||action==='assist-save-chat') && savedTask && id===savedTask.taskId &&
      !workBusy && !document.hidden && !s.manual && s.automation && s.agent && !s.terminalRef){
      if(action==='assist-save-chat'){
        if(savedTask.failed){saveProgress(true);renderWork()}
      }else if(savedTask.saved && openScreenChat){
        if(host.classList.contains('expanded')) await command('assist-zoom')
        await openScreenChat(savedTask.chatId)
      }
      return
    }
    if(action==='assist-terminal'||action==='assist-detach'){
      if(!terminal || !s.terminalV1 || s.manual || s.id!==active || id!==active || workBusy || liveWork() || document.hidden) return
      if(action==='assist-terminal') return terminal.open(s)
      if(s.terminalRef) return terminal.detach(s)
      return
    }
    if(s.terminalRef && ['assist-task','assist-goal','assist-resumeGoal','assist-run'].includes(action)) return feedback('Detach tmux first.')
    if(['assist-task','assist-goal','assist-takeover','assist-resumeGoal','assist-stopGoal'].includes(action)) return taskControl(action.slice(7),id)
    if(action==='assist-view' && id===active){
      const zoom=expand(true)
      schedule()
      zoom?.focus({preventScroll:true})
      return
    }
    if(locked() && action!=='assist-zoom') return feedback('Take over the app task before sending input.')
    if(action==='assist-zoom'){
      shrunk=host.classList.contains('expanded')?active:''
      expand(!host.classList.contains('expanded'))
      schedule()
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
    if(session()?.active && viewer(session()) && (session().manual || !session().agent) &&
      /:\s*(?:please\s+)?(?:click|tap)\b/i.test(text))
      return 'You have control. Use the shared desktop here to click the button yourself.'
    if(!session()?.active || !viewer(session()) || !session()?.agent) return 'Start a screen session with agent steps enabled on the selected computer first.'
    if(session()?.terminalRef) return 'Detach tmux before starting Agent screen actions.'
    if(locked()) return 'Take over the app task before sending other input.'
    if(sending) return 'Wait for the current input to finish.'
    clearPlan()
    const id=active,chat=chatId(),request=revision
    const instruction=text.slice(text.indexOf(':')+1).trim()
    if(/^(?:please\s+)?(?:click|tap)\b/i.test(instruction) && !target()?.namedButtons)
      return 'Update Luma on this computer for reviewed buttons. You can still click in the live preview.'
    // Named button lookup needs the current frame. A viewer reopened
    // from chat may still be waiting for it. Never defer actual input.
    if(!fresh() && watching(epoch)){
      await new Promise(resolve=>{
        const timer=setTimeout(()=>awaitingFrame?.(),4500)
        awaitingFrame=()=>{
          clearTimeout(timer)
          awaitingFrame=undefined
          resolve()
        }
      })
    }
    if(request!==revision || chat!==chatId() || !watching(epoch) || locked()) return 'Screen review cancelled.'
    if(!fresh()) return 'Wait for a fresh screen and ask again.'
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
  function pause(){
    if(!active || hosting(session())) return
    epoch++
    clearTimeout(timer)
    clearFrame()
    idle=idleUntil=0
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){
      pause()
      hide()
    }else{
      awake()
      schedule()
    }
  })
  window.addEventListener('pagehide',event=>{
    pause()
    awake()
    // A page that will not come back ends its share, from a hidden tab too.
    if(event?.persisted || !had) return
    const {id,target:at}=had
    had=null
    void Promise.resolve(api('assist',{op:'stop',id,target:at,leaving:true})).catch(()=>{})
  })
  window.addEventListener('pageshow',schedule)
  // Resolve the destination again at the moment a task opens. The existing
  // screen consent and Start flow are the only route to input on this desktop.
  function appTask(){
    const s=session()
    if(!s) return
    const chat=chatId()
    if(!s?.active || !s.agent || !s.automation || s.manual || s.terminalRef || !viewer(s) ||
      s.id!==active || !chat || liveWork() || workBusy || !$('#live-frame')?.getClientRects().length) return
    const key=JSON.stringify([s.id,chat,assigned(s)])
    return {key,name:machineName(),review(text){
      if(!text || text.length>1000 || key!==appTask()?.key || document.hidden) throw Error('Reopen the active shared screen first.')
      return taskControl('task',s.id,text)
    }}
  }
  function showUnlock(){
    unlockClosed=false
    status()
    unlockBox?.querySelector('input')?.focus()
  }
  function sessionFor(id){
    const s=session()
    if(s?.id && assigned(s)===id && s.until>Date.now() && (hosting(s) || viewer(s))) return s
  }
  return {status,command,chat,appTask,sessionFor,showUnlock,placeUnlock,get reviewing(){return !!currentReview()},
    get taskActive(){return workBusy || liveWork() && controlsWork()},
    get chatDesktopActive(){return viewer(session()) && (controlsWork() && liveWork() ||
      session()?.control?.chatId===chatId() || session()?.queue?.some(task=>task.chatId===chatId()))},
    canOpenTask:id=>!workBusy && savedTask?.saved && savedTask.chatId===id && work?.chatId===savedTask.thread,
    changeChat:()=>{clearPlan(true);clearFrame();epoch++}}
}
