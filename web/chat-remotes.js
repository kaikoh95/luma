import icons from '/icons.js'
import {remoteDesktops} from '/sidebar.js'

const glyph=name=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">'+icons[name]+'</svg>'

const shells=new WeakMap()
// The one Desktops dialog: its title row, close icon, scroll and focus. What
// opens in it says what to undo when it closes.
function remotesShell(dialog){
  if(shells.has(dialog)) return shells.get(dialog)
  const title=dialog.querySelector('#chat-remote-title')
  const body=dialog.querySelector('.cr-body')
  const back=dialog.querySelector('.cr-back')
  let leave
  function dismiss(){
    const run=leave
    leave=undefined
    run?.()
  }
  function close(){
    if(dialog.open) dialog.close()
    dismiss()
  }
  back.replaceChildren()
  back.insertAdjacentHTML('beforeend',glyph('X'))
  back.setAttribute('aria-label','Close')
  back.title='Close'
  back.onclick=close
  dialog.addEventListener('cancel',event=>{
    if(event.defaultPrevented) return
    event.preventDefault()
    close()
  })
  dialog.addEventListener('close',()=>{if(!dialog.open) dismiss()})
  const shell={dialog,body,close,open(name,label,onLeave){
    if(dialog.open || document.querySelector('dialog[open]')) return false
    leave=onLeave
    title.innerHTML=glyph(name)+label
    dialog.showModal()
    body.scrollTop=0
    return true
  }}
  shells.set(dialog,shell)
  return shell
}

// The chat owns the entry to a desktop. A session outlives its viewer. Only
// the open viewer may fetch pixels, and only for its original chat scope.
export function chatRemotes({context,desktopCards,desktopTarget,screen,go}){
  const dialog=document.getElementById('chat-remote-dialog')
  const tools=document.getElementById('chat-remote-tools')
  const buttons=tools.querySelectorAll('[data-chat-remote]')
  // Move the real toolbar with its live indicators. Only one chat at a time
  // can own the viewer and its approval controls.
  const anchor=document.createComment('Chat remotes')
  tools.before(anchor)
  function mount(host){
    if(host?tools.parentNode===host:tools.previousSibling===anchor) return
    if(kind) close()
    if(host) host.append(tools)
    else anchor.after(tools)
  }
  const find=selector=>dialog.querySelector(selector)
  const machines=find('.cr-machines')
  const slot=find('.cr-screen'),desktops=find('#chat-desktops')
  const shell=remotesShell(dialog)
  const icon=glyph('Monitor')
  let key,kind,updateMachines
  const showing=name=>dialog.open && kind===name && key===context()
  function dispose(){
    kind=key=undefined
    updateMachines=undefined
    machines.replaceChildren()
    desktops.hidden=true
    screen()?.status()
  }
  function close(){
    shell.close()
  }
  function navigate(page){
    close()
    go(page)
  }
  const refreshIndicators=()=>{
    const live=!!slot.querySelector('.live-stage')
    const active=!!screen()?.chatDesktopActive
    const vision=live && active && !!slot.querySelector('#live-work[data-vision]:not([hidden])')
    for(const button of buttons){
      const label=vision?'Screenshots on':'Desktop'
      const name=button.querySelector('span')
      if(name.textContent!==label) name.textContent=label
      const status=vision?'Sharing desktop screenshots with Luma Intelligence. Open to take over or end the task.':active?'Desktop active':''
      button.classList.toggle('active',!!status)
      button.title=status
      if(status) button.setAttribute('aria-description',status)
      else button.removeAttribute('aria-description')
    }
  }
  const observer=new MutationObserver(refreshIndicators)
  observer.observe(slot,{childList:true,subtree:true,attributes:true,attributeFilter:['data-vision','hidden']})
  function sync(){
    refreshIndicators()
    if(!kind) return
    if(!showing(kind)) return close()
    if(kind==='desktops'){
      const live=!!slot.querySelector('.live-stage')
      const devices=desktopCards()
      const busy=devices.filter(device=>device.session?.control || device.session?.queue?.length)
      machines.hidden=live && !busy.length
      updateMachines??=remoteDesktops(machines,navigate,true)
      updateMachines(live?busy:devices)
      screen()?.placeUnlock()
    }
  }
  function open(name){
    if(!context() || document.hidden || dialog.open || document.querySelector('dialog[open]')) return
    kind=name
    key=context()
    desktops.hidden=false
    if(!shell.open('Monitor','Desktops',dispose)) return
    sync()
    screen()?.status()
  }
  for(const button of buttons){
    const name=button.dataset.chatRemote
    const label=document.createElement('span')
    label.textContent=button.textContent
    button.replaceChildren(label)
    button.insertAdjacentHTML('afterbegin',icon)
    button.insertAdjacentHTML('beforeend',glyph('ChevronRight'))
    button.onclick=event=>{
      open(name)
      if(event.isTrusted && showing(name))
        void desktopCards().find(device=>device.id===desktopTarget())?.connect?.()
    }
  }
  // Leave incoming grants and reconnect notices accessible even when the
  // viewer is closed. Move the single viewer only when its location changes.
  function place(viewer,anchor){
    const inChat=context() && viewer.querySelector('.live-stage')
    if(inChat){
      if(viewer.parentNode!==slot) slot.append(viewer)
      else return
    }else if(viewer.previousSibling!==anchor) anchor.after(viewer)
    else return
    screen()?.status()
  }
  return {sync,open,close,showing,place,mount}
}
