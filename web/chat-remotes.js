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

// The tab Browsers of Remotes: what the dialog of Use browsers can do at v1, in the card of the old launcher.
export function browsersPage(host,{doors,header}){
  remoteStyles()
  const root=document.createElement('section')
  root.className='browser-library chat-library'
  const form=doors && openPageForm(doors,true)
  root.append(header)
  if(form) root.append(form.element)
  host.replaceChildren(root)
  void form?.show()
  return {dispose(){
    form?.reset()
    root.remove()
  }}
}

// The owner opens a tab of the browser that Luma runs, and closes one. The
// page says how. On a page of its own it takes the parts of the old launcher. The open pages are asked for, never polled.
function openPageForm({openPage,openPages,closePage},onPage){
  const element=document.createElement('section'),form=document.createElement('form')
  const heading=document.createElement(onPage?'h2':'h3'),field=document.createElement('input')
  const send=document.createElement('button'),status=document.createElement('p')
  const list=document.createElement('ul')
  element.className='cr-open-page'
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
  list.setAttribute('aria-label','Open pages')
  if(onPage){
    const fields=document.createElement('div'),label=document.createElement('label')
    element.className='library-blank bl-launcher'
    heading.textContent='Open a browser'
    form.className='bl-start'
    fields.className='bl-fields'
    label.append('Website',field)
    send.className='library-create'
    send.textContent='Open browser'
    status.className=''
    fields.append(label,send)
    form.append(fields,status)
    element.append(heading,form,list)
  }else{
    form.append(heading,field,send,status)
    element.append(form,list)
  }
  // Why a close was refused, by tab.
  const reasons=new Map()
  let visit=0,asked=0,busy=false
  async function load(){
    const mine=++asked
    let pages
    try{pages=await openPages()}
    catch(error){
      if(mine===asked) status.textContent=error?.message||'The open pages could not be read.'
      return
    }
    if(mine!==asked) return
    list.replaceChildren(...pages.map(({tab,origin,working})=>{
      const row=document.createElement('li'),where=document.createElement('span')
      const shut=document.createElement('button')
      where.textContent=origin
      shut.type='button'
      shut.className='btn'
      shut.textContent=working?'Close and stop this work':'Close'
      shut.onclick=()=>void close(tab,shut)
      row.append(where,shut)
      if(reasons.has(tab)){
        const why=document.createElement('p')
        why.className='meta'
        why.textContent=reasons.get(tab)
        row.append(why)
      }
      return row
    }))
  }
  // closed:false is a page that is gone already: the new list says so.
  async function close(tab,control){
    const mine=visit
    control.disabled=true
    reasons.delete(tab)
    try{await closePage(tab)}
    catch(error){reasons.set(tab,error?.message||'The page could not be closed.')}
    if(mine===visit) await load()
  }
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
    await load()
  }
  return {element,show:load,reset(){
    visit++
    asked++
    reasons.clear()
    list.replaceChildren()
    busy=send.disabled=element.hidden=false
    field.value=status.textContent=''
  }}
}

// The chat owns the remote entry points. A session outlives its viewer. Only
// the open viewer may fetch pixels, and only for its original chat scope.
export function chatRemotes({context,desktopCards,desktopTarget,screen,go,browserData,browserActions,openPage,openPages,closePage}){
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
  const page=openPage && openPageForm({openPage,openPages,closePage})
  if(page) browsers.prepend(page.element)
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
    }else if(browserData){
      // A page without the old library, as the portal, has the open pages alone.
      const data=browserData()
      data.rows=data.rows.filter(row=>row.tab && (!row.browserChatId || row.browserChatId===data.chatId))
      if(library) library.update(data)
      else library=mountBrowsers(tabs,data,{
        ...browserActions(()=>showing('browsers'),close),libraryHeader,libraryBlank,
        settings:()=>navigate('settings'),
        activeTab:active=>{
          current.hidden=active
          if(page) page.element.hidden=active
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
    if(name==='browsers') void page?.show()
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
