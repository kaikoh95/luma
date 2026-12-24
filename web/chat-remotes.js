import icons from '/icons.js'
import {libraryHeader,libraryBlank,remoteDesktops} from '/sidebar.js'
import {mountBrowsers,publicStart} from '/browser-review.js'

const glyph=name=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">'+icons[name]+'</svg>'
// The one style sheet of what these dialogs add, linked once.
export function remoteStyles(){
  if(document.getElementById('beam-style')) return
  const sheet=document.createElement('link')
  sheet.id='beam-style'
  sheet.rel='stylesheet'
  sheet.href='/beam.css'
  document.head.append(sheet)
}

const shells=new WeakMap()
// The one Remotes dialog: its title row, close icon, scroll and focus. What
// opens in it says what to undo when it closes.
export function remotesShell(dialog=document.getElementById('chat-remote-dialog')){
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
    remoteStyles()
    dialog.showModal()
    body.scrollTop=0
    return true
  }}
  shells.set(dialog,shell)
  return shell
}

// The owner opens a tab of the browser that Luma runs. The page says how.
function openPageForm(openPage){
  const form=document.createElement('form'),heading=document.createElement('h3')
  const field=document.createElement('input'),send=document.createElement('button')
  const status=document.createElement('p')
  form.className='cr-open-page'
  heading.textContent='Open a page for Luma'
  field.type='url'
  field.required=true
  field.placeholder='https://example.com'
  field.setAttribute('aria-label','Address of the page')
  send.type='submit'
  send.className='btn'
  send.textContent='Open'
  status.className='meta'
  status.setAttribute('role','status')
  form.append(heading,field,send,status)
  let visit=0,busy=false
  form.onsubmit=async event=>{
    event.preventDefault()
    if(busy) return
    const mine=visit
    busy=send.disabled=true
    status.textContent='Opening the page…'
    let said='Open. Ask Luma in the chat to use it.'
    try{await openPage(field.value.trim())}
    catch(error){said=error?.message||'The page could not be opened.'}
    if(mine!==visit) return
    busy=send.disabled=false
    status.textContent=said
  }
  return {form,reset(){
    visit++
    busy=send.disabled=form.hidden=false
    field.value=status.textContent=''
  }}
}

// The chat owns the remote entry points. A session outlives its viewer. Only
// the open viewer may fetch pixels, and only for its original chat scope.
export function chatRemotes({context,desktopCards,desktopTarget,screen,go,browserData,browserActions,openPage}){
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
  const machines=find('.cr-machines'),tabs=find('.cr-tabs'),current=find('.cr-current')
  const slot=find('.cr-screen'),desktops=find('#chat-desktops'),browsers=find('#chat-browsers')
  const shell=remotesShell(dialog)
  const link=document.createElement('label'),address=document.createElement('input')
  link.className='cr-desktop-link'
  link.hidden=true
  address.readOnly=true
  address.setAttribute('aria-label','Page to open on this desktop')
  address.addEventListener('focus',()=>address.select())
  link.append('Open this address in the machine’s browser, then return to chat.',address)
  desktops.prepend(link)
  const icon={desktops:glyph('Monitor'),browsers:glyph('Globe')}
  let key,kind,library,updateMachines
  const page=openPage && openPageForm(openPage)
  if(page) browsers.prepend(page.form)
  const showing=name=>dialog.open && kind===name && key===context()
  function dispose(){
    kind=key=undefined
    library?.dispose()
    library=updateMachines=undefined
    tabs.replaceChildren()
    machines.replaceChildren()
    address.value=''
    link.hidden=true
    current.hidden=false
    desktops.hidden=browsers.hidden=true
    page?.reset()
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
    const review=!!find('#chat-browser-review .br-panel')
    const browser=review || !!find('#chat-browser-live .br-panel')
    for(const button of buttons){
      const desktop=button.dataset.chatRemote==='desktops'
      if(desktop){
        const label=vision?'Screenshots on':'Use desktops'
        const name=button.querySelector('span')
        if(name.textContent!==label) name.textContent=label
      }
      const status=desktop?(vision?'Sharing desktop screenshots with Luma Intelligence. Open to take over or end the task.':active?'Desktop active':''):review?'Review needed':browser?'Browser active':''
      button.classList.toggle('active',!!status)
      button.classList.toggle('review',!desktop && review)
      button.title=status
      if(status) button.setAttribute('aria-description',status)
      else button.removeAttribute('aria-description')
    }
  }
  const observer=new MutationObserver(refreshIndicators)
  observer.observe(slot,{childList:true,subtree:true,attributes:true,attributeFilter:['data-vision','hidden']})
  for(const el of current.children) observer.observe(el,{childList:true})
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
    }else{
      const data=browserData()
      data.rows=data.rows.filter(row=>row.tab && (!row.browserChatId || row.browserChatId===data.chatId))
      if(library) library.update(data)
      else library=mountBrowsers(tabs,data,{
        ...browserActions(()=>showing('browsers'),close),libraryHeader,libraryBlank,
        settings:()=>navigate('settings'),
        activeTab:active=>{
          current.hidden=active
          if(page) page.form.hidden=active
          find('.cr-body').scrollTop=0
        }
      })
    }
  }
  function open(name,{website}={}){
    if(!context() || document.hidden || dialog.open || document.querySelector('dialog[open]')) return
    kind=name
    key=context()
    desktops.hidden=name!=='desktops'
    browsers.hidden=!desktops.hidden
    if(name==='desktops' && publicStart(website)){
      address.value=website
      link.hidden=false
    }
    if(!shell.open(name==='desktops'?'Monitor':'Globe',name==='desktops'?'Desktops':'Browsers',dispose)) return
    sync()
    if(name==='desktops') screen()?.status()
  }
  for(const button of buttons){
    const name=button.dataset.chatRemote
    const label=document.createElement('span')
    label.textContent=button.textContent
    button.replaceChildren(label)
    button.insertAdjacentHTML('afterbegin',icon[name])
    button.insertAdjacentHTML('beforeend',glyph('ChevronRight'))
    button.onclick=event=>{
      open(name)
      if(event.isTrusted && name==='desktops' && showing(name))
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

export function chatBeams(options){
  const trigger=document.getElementById('use-beams')
  if(!trigger) return {sync(){}}
  const glyph=name=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">'+icons[name]+'</svg>'
  const label=document.createElement('span')
  label.textContent=trigger.textContent
  trigger.replaceChildren(label)
  trigger.insertAdjacentHTML('afterbegin',glyph('Layers3'))
  trigger.insertAdjacentHTML('beforeend',glyph('ChevronRight'))
  let dialog
  trigger.setAttribute('aria-controls','chat-remote-dialog')
  trigger.onclick=async()=>{
    if(!options.context()?.enabled || document.querySelector('dialog[open]')) return
    if(!dialog){
      try{
        const {beamDialog}=await import('/beam-view.js')
        dialog??=beamDialog(options)
      }catch{
        trigger.title='Could not load Beams. Try opening it again.'
        return
      }
    }
    dialog.open()
  }
  return {sync(){
    const state=options.context()
    trigger.disabled=!state?.enabled
    trigger.classList.toggle('active',!!state?.active)
    dialog?.sync()
  }}
}
