import icons from './icons.js'
import {sheets} from './loading-shell.js'

// Invoke the same controls as a pointer, so draft, dialog, and handoff
// protections apply equally to native menu shortcuts and browser shortcuts.
const rail=globalThis.document?.querySelector('#rail, #app > aside')
// The coordinator dashboard and the linked workspace use the same layout,
// order and shortcuts. Legacy portal routes keep existing bookmarks usable.
const pages=[
  ['chats','Chats','MessageSquareText'],
  ['browsers','Remotes','Monitor'],
  ['notes','Notes','StickyNote','organizer'],
  ['goals','Goals','ListChecks'],
  ['schedules','Schedules','CalendarClock'],
  ['workflows','Workflows','Layers3'],
  ['clipboard','Clipboard','Clipboard','clips']
]
const machineViews=[['universes','Universes','Globe'],['pool','Constellation','Sparkles','machines']]
const screens=[...pages,...machineViews,['usage','Usage'],['storage','Storage'],['settings','Settings'],['advanced','Advanced'],
  ['desktops','Remotes'],['beams','Beams'],['overview','Workspace'],['account','Account'],['activity','History'],['install','Install Luma']]
export const titles=Object.fromEntries(screens.map(([key,label])=>[key,label]))
export const workspaceRoutes=Object.fromEntries(screens.map(([key,,,alias=key])=>[alias,key]))
// The portal knows some of these pages by another name.
const portalNames=Object.fromEntries(screens.map(([key,,,alias=key])=>[key,alias]))
const shortcutPages=['chats','browsers','notes','goals','schedules','workflows','clipboard','universes','pool']

// Keep the profile highlighted on its destinations and Settings subpages.
export function selectSidebarPage(screen){
  const target=['desktops','beams'].includes(screen)?'browsers':screen==='activity'||screen==='install'?'settings':screen
  document.getElementById('account-button').classList.toggle('selected',['settings','account','usage','advanced'].includes(target))
  for(const button of document.querySelectorAll('aside :is(nav,.machine-links) button,#account-panel>button:is([data-nav],[data-do])')){
    const page=button.dataset.do==='account-page'?'account':button.dataset.do||workspaceRoutes[button.dataset.nav]
    const current=page===target
    button.classList.toggle('selected',current)
    if(current) button.setAttribute('aria-current','page')
    else button.removeAttribute('aria-current')
  }
}

// Both shells use the same titles, illustrations and creation controls.
// Desktop actions use its delegated click handler. Portal callbacks receive
// the original event so a pointer and a keyboard open editors appropriately.
const libraryCopy={
  chats:['chat','Start a chat','Ask a question or give your agent a task.'],
  browsers:['browser','Open a browser','Browse a site yourself, then hand the tab to Luma with a task.'],
  notes:['note','Write a note','Capture an idea, make a checklist or record a meeting.'],
  goals:['goal','Set a goal','Describe the outcome and follow progress in chat.'],
  schedules:['schedule','Schedule a task','Run a task once or on a recurring schedule.'],
  workflows:['workflow','Create a workflow','Connect people, Luma and machines to run a task in steps.'],
  timers:['timer','Start a timer','Start a countdown on the coordinator.']
}
const icon=name=>`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round">${icons[name]}</svg>`
export const manualStep=['Finish on your device','I’ve done this · Continue','continue']
export const connectionStep=['Review device connection','Continue setup']
export const nativeHints={
  manual:'Luma will check again when you continue. This grants no new access.',
  approval:'Approve only this action on the machine shown. Handle any system prompts on the device.',
  question:'Your answer goes to the selected agent. Keep passwords, keys and verification codes out of chat.'
}
// The worker cannot specify a screen or grant control. Only the verified
// host and existing pairing can supply those independently.
export function validNativeStep(h){
  return h.nativeStep===true && Object.hasOwn(nativeHints,h.kind) &&
    typeof h.machineId==='string' && !!h.machineId && !!h.machine?.trim() &&
    (h.kind==='approval'?!!h.action?.trim():h.action===undefined) &&
    Object.keys(h).every(key=>['id','kind','message','machine','machineId','nativeStep','action'].includes(key))
}
// A single action opens directly. With several requests the live list only
// holds titles and routing keys. The destination reads and verifies details.
const requestKinds={
  question:['MessageSquareText','Agent has a question'],
  approval:['ShieldCheck','Agent needs approval'],
  manual:['Monitor',manualStep[0]],
  browser:['Globe','Your turn in the browser'],
  computer:['Monitor','Your turn on a device'],
  device:['Laptop','A device needs approval'],
  linked:['Link2','Open linked requests']
}

// Keep the original alert nodes and their actions in place. A dismissal only
// hides the current occurrence, never its underlying timer, request or work.
export function bannerStack(container){
  const slot=container.isConnected?document.querySelector('[data-notification-control]'):null
  const header=slot?.closest('.la-header-actions')
  const pane=container.parentElement
  const dismissed=new Set(),buttons=new Map()
  let scope,expanded=false
  const syncAttr=(node,name,value)=>{
    if(node.getAttribute(name)!==value) node.setAttribute(name,value)
  }
  container.setAttribute('role','region')
  container.setAttribute('aria-label','Notifications')
  function control(name,content,run){
    const button=document.createElement('button')
    button.type='button'
    button.className='banner-'+name
    button.innerHTML=content
    button.onclick=event=>{
      event.stopPropagation()
      if(button.parentElement===container || button.parentElement===slot) run(button)
    }
    return button
  }
  const toggle=control('toggle',icon('Bell')+'<span></span>',()=>{
    expanded=!expanded
    render()
    container.scrollTop=0
    if(expanded && slot) container.querySelector('.alert:not([data-banner-folded]) button,.banner-dismiss')?.focus({preventScroll:true})
  })
  function place(){
    if(!expanded || !header || !pane) return
    const edge=header.getBoundingClientRect(),trigger=toggle.getBoundingClientRect()
    const bounds=pane.getBoundingClientRect()
    const rightEdge=Math.min(innerWidth-8,edge.right,bounds.right-8)
    const width=Math.max(0,Math.min(460,rightEdge-Math.max(8,bounds.left+12)))
    const mascot=document.querySelector('#luma-agent .la-launch')?.getBoundingClientRect()
    const besideMascot=mascot?.width && mascot.right>rightEdge-width && mascot.left<rightEdge
    const top=Math.max(trigger.bottom,besideMascot?mascot.bottom:0)+8
    for(const [name,value] of [['top',top],['right',innerWidth-rightEdge],['width',width]]){
      const property='--notification-'+name,pixels=Math.floor(value)+'px'
      if(container.style.getPropertyValue(property)!==pixels) container.style.setProperty(property,pixels)
    }
  }
  if(slot){
    slot.append(toggle)
    container.setAttribute('data-banner-floating','')
    const observer=new ResizeObserver(place)
    observer.observe(header)
    if(pane) observer.observe(pane)
    window.addEventListener('resize',place)
    function close(focus){
      if(!expanded) return
      expanded=false
      render()
      if(focus) toggle.focus({preventScroll:true})
    }
    document.addEventListener('pointerdown',event=>{
      if(!container.contains(event.target) && !slot.contains(event.target)) close(false)
    },true)
    document.addEventListener('keydown',event=>{
      if(!expanded || event.key!=='Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
      event.preventDefault()
      close(container.contains(document.activeElement))
    },true)
  }
  if(container.id) toggle.setAttribute('aria-controls',container.id)
  function dismiss(keys,source){
    const move=document.activeElement===source
    const index=[...container.querySelectorAll('.banner-dismiss')].indexOf(source)
    for(const key of keys) dismissed.add(key)
    render()
    if(move){
      const next=container.querySelectorAll('.banner-dismiss')
      const target=next[index]||next[next.length-1]||(slot && !slot.hidden?toggle:
        document.querySelector('.la-launch,header button:not([hidden]):not([disabled])'))
      target?.focus({preventScroll:true})
    }
  }
  function render(){
    const focused=document.activeElement
    const rows=[...container.querySelectorAll(':scope > .alert')]
    const key=row=>row.dataset.bannerKey||row
    const active=rows.filter(row=>!row.hidden)
    const keys=new Set(active.map(key))
    for(const id of dismissed) if(!keys.has(id)) dismissed.delete(id)
    const visible=active.filter(row=>!dismissed.has(key(row)))
    const count=visible.length
    if(count<2 && (!slot || !count)) expanded=false
    const grouped=slot?count>0:count>1 || expanded
    const stack=expanded?'expanded':grouped?'collapsed':count?'single':'empty'
    syncAttr(container,'data-banner-stack',stack)
    if(slot && slot.hidden===grouped) slot.hidden=!grouped
    if(grouped){
      const label=expanded?'Collapse notifications':count===1?'Show 1 notification':'Show all '+count+' notifications'
      syncAttr(toggle,'aria-label',label)
      syncAttr(toggle,'aria-expanded',String(expanded))
      syncAttr(toggle,'title',label)
      const text=count+(count===1?' notification':' notifications')
      syncAttr(toggle.lastChild,'data-count',String(count))
      if(toggle.lastChild.textContent!==text) toggle.lastChild.textContent=text
      if(!slot && container.firstElementChild!==toggle) container.prepend(toggle)
      if(!expanded && (rows.some(row=>row.contains(focused)) ||
        focused?.parentElement===container && focused.matches('.banner-dismiss')))
        toggle.focus({preventScroll:true})
    }else if(!slot) toggle.remove()
    if(expanded && slot) place()
    for(const [id,button] of buttons) if(!keys.has(id) || dismissed.has(id)){
      button.remove()
      buttons.delete(id)
    }
    let line=grouped && !slot?2:1
    for(const row of rows){
      const id=key(row),show=!row.hidden && !dismissed.has(id) && (expanded || !slot && count===1)
      row.toggleAttribute('data-banner-folded',!show)
      if(!show){
        buttons.get(id)?.remove()
        continue
      }
      let button=buttons.get(id)
      if(!button){
        button=control('dismiss',icon('X'),source=>dismiss([id],source))
        button.title='Dismiss notification'
        buttons.set(id,button)
      }
      const heading=row.querySelector('.flex strong,.flex .cut')||row.querySelector('[role=status],span:not(:empty)')
      const title=heading?.textContent.trim() ||
        row.getAttribute('aria-label') || (row.querySelector('time')?'Timer':'')
      syncAttr(button,'aria-label','Dismiss notification'+(title?' · '+title.slice(0,80):''))
      const position=String(line++)
      if(button.style.gridRow!==position) button.style.gridRow=position
      if(row.style.gridRow!==position) row.style.gridRow=position
      if(row.nextElementSibling!==button) row.after(button)
    }
    // A machine reading may replace a row while its close button has focus.
    if(focused?.parentElement===container && document.activeElement===document.body)
      focused.focus({preventScroll:true})
  }
  // Notes can park a recording independently of either shell's render loop.
  const observer=new MutationObserver(changes=>{
    if(changes.some(m=>m.type==='attributes'?m.target.parentElement===container && m.target.matches('.alert'):
      m.target===container && [...m.addedNodes,...m.removedNodes].some(n=>n.matches?.('.alert')))) render()
  })
  observer.observe(container,{childList:true,subtree:true,attributeFilter:['hidden','data-banner-key']})
  return {sync(next){
    if(scope!==next){
      scope=next
      dismissed.clear()
      expanded=false
    }
    render()
  }}
}

export function inputQueue(button){
  let entries=[],version='',serial=0,sheet=null
  const list=document.createElement('section')
  list.className='input-queue'
  const close=()=>sheet?.close()
  const mark=button.querySelector('span'),action=button.querySelector('strong')
  function paint(){
    const focus=[...list.children].indexOf(document.activeElement)
    const nodes=entries.map(({key,kind,title})=>{
      const [image,label]=requestKinds[kind]
      const row=document.createElement('button')
      row.type='button'
      row.innerHTML=`${icon(image)}<span><strong dir="auto"></strong><small>${label}</small></span>${icon('ChevronRight')}`
      row.querySelector('strong').textContent=title||'Chat'
      row.onclick=()=>{
        if(!sheet || !row.isConnected) return
        const entry=entries.find(item=>item.key===key)
        close()
        entry?.open()
      }
      return row
    })
    list.replaceChildren(...nodes)
    if(focus>=0) (nodes[focus]||sheet.heading).focus()
  }
  return function update(next=[]){
    const previous=entries
    entries=next
    const revision=JSON.stringify(next.map(({key,kind,title,count})=>[key,kind,title,count]))
    if(version===revision) return
    version=revision
    // A new request deserves attention even after the queue was dismissed.
    // Reordering, changing a title or resolving a request does not.
    const known=new Map(previous.map(item=>[item.key,item]))
    if(next.some(({key,kind,count})=>{
      const old=known.get(key)
      return !old || old.kind!==kind || (old.count||1)<(count||1)
    })) button.dataset.bannerKey='input-'+(++serial)
    button.hidden=!next.length
    if(!next.length){
      button.onclick=null
      mark.textContent=''
      close()
      list.replaceChildren()
      return
    }
    const multiple=next.length>1
    const total=next.reduce((sum,entry)=>sum+(entry.count||1),0)
    const linked=next[0].kind==='linked'
    const label=multiple?total+' requests need your input':linked?next[0].title:requestKinds[next[0].kind][1]
    if(mark.textContent!==label) mark.textContent=label
    action.textContent=multiple?'Review all':linked || next[0].kind==='device'?'Review':'Open chat'
    if(multiple) button.setAttribute('aria-haspopup','dialog')
    else button.removeAttribute('aria-haspopup')
    button.onclick=()=>{
      if(version!==revision || !button.isConnected || document.querySelector('dialog[open]')) return
      if(!multiple) return entries[0].open()
      sheet=window.LumaModal.open({title:'Needs your input',size:'small',closed:()=>{sheet=null;list.replaceChildren()}})
      sheet.body.append(list)
      paint()
    }
    if(sheet) paint()
  }
}

export function createButton(key,create,first=false,doc=document){
  const button=doc.createElement('button')
  button.type='button'
  button.className='btn primary library-create'
  button.innerHTML=icon('Plus')
  button.append(first?libraryCopy[key][1]:'New '+libraryCopy[key][0])
  if(key!=='chats' && key!=='notes') button.setAttribute('aria-haspopup','dialog')
  if(typeof create==='function') button.onclick=create
  else if(create) button.dataset.do=create
  return button
}
export function libraryHeader(key,create,doc=document){
  const header=doc.createElement('div'),heading=doc.createElement('h1')
  header.className='library-head'
  heading.textContent=key==='timers'?'Notes':titles[key]
  header.append(heading)
  if(create) header.append(createButton(key,create,false,doc))
  return header
}
// These are ordinary destinations, so copy link, history and opening in
// another tab work. Following a URL never initiates a control request.
const remoteDescriptions={
  browsers:'Open a page, then ask Luma in the chat to use it.',
  desktops:'Control a paired desktop or hand an app task to Luma. Either person can stop sharing.',
  beams:'Connect the Beam browser extension on the machine you choose. Use its tabs yourself or hand them to Luma.'
}
export function remoteHeader(key,create,go){
  const header=libraryHeader(key,create)
  if(key==='beams') header.querySelector('h1').textContent='Remotes'
  const links=document.createElement('nav')
  links.className='remote-tabs'
  links.setAttribute('aria-label','Remotes')
  for(const [id,label,glyph] of [['browsers','Browsers','Globe'],['desktops','Desktops','Monitor'],['beams','Beams','Layers3']]){
    const link=document.createElement('a')
    link.href=(rail?.id==='rail'?'/workspace':'')+'/remotes/'+id
    link.innerHTML=icon(glyph)+label
    if(id===key) link.setAttribute('aria-current','page')
    link.onclick=event=>{
      if(event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      if(id!==key) go(id)
    }
    links.append(link)
  }
  header.querySelector('h1').after(links)
  const description=document.createElement('p')
  description.className='remote-intro'
  description.textContent=remoteDescriptions[key]
  header.append(description)
  return header
}

export function desktopControl(device,{session,ready,available,occupied,pending,trusted,request,view,stop,reconnect,blocked,unlock,queueSession,queueAction,chatTitle,full,change,getControl,locked,unpair}){
  const actions=[], menu=[]
  let message
  if(session){
    const {active,id,permissionRequired}=session
    message=active?'You’re viewing this screen.':permissionRequired?'Waiting for Mac permissions.':
      session.connecting?'Connecting to the desktop…':'Waiting for approval on this computer.'
    if(active) actions.push({key:'view-'+id,text:'View screen',run:()=>view(id)})
    actions.push({key:'stop-'+id,text:active?'Stop sharing':'Cancel request',kind:'danger',run:()=>stop(id)})
  }else if(!device.online) message='Reconnect this computer to request control.'
  else if(unlock){
    message='This Mac is locked.'
    actions.push({key:'unlock',text:'Unlock',run:unlock})
  }else if(blocked) message=blocked
  else if(reconnect){
    message='An earlier connection is still open for this workspace. Reconnect to open a fresh viewer.'
    actions.push({key:'reconnect',text:pending?'Reconnecting…':'Reconnect',disabled:!ready||pending,run:reconnect})
  }else if(occupied) message='Finish the current screen session before starting another.'
  else if(trusted===false) message='Control is stopped.'
  else if(!available) message='Check screen access in Constellation on this computer.'
  else{
    message=trusted?'':'Approve the request on this computer.'
    actions.push({key:'request',text:pending?'Connecting…':trusted?'Connect':'Request control',disabled:!ready||pending,run:()=>request(trusted===true)})
  }
  // A stop of this device is undone by one press here with the Mac's password, or at the Mac.
  const mine=full?.find(grant=>grant.self)
  const stopped=trusted===false || !!mine?.stopped
  if(stopped && device.online){
    if(locked && getControl && message===blocked) message='This Mac is locked.'
    if(getControl) actions.push({key:'grant',text:'Turn on control',run:getControl})
    else if(message==='Control is stopped.') message='Control is stopped. Turn it on at the Mac.'
  }
  if(mine && !mine.stopped) menu.push({key:'untrust',text:'Stop control',run:()=>change(mine.id)})
  if(unpair) menu.push({key:'unpair',text:'Unpair…',run:unpair})
  const connect=trusted && ready && !pending && actions.some(action=>action.key==='request')?()=>request(true):undefined
  return {...device,message,actions,menu,connect,session:queueSession||session,queueAction,chatTitle}
}

// Keep controls in place while state polls update individual machines.
export function remoteDesktops(host,go,embedded=false){
  const description=document.createElement('p'),list=document.createElement('ul')
  description.className='library-info'
  description.textContent=remoteDescriptions.desktops
  list.className='remote-desktops'
  list.setAttribute('aria-label','Desktop computers')
  const empty=document.createElement('p')
  empty.className='luma-empty'
  empty.textContent='No paired computers available.'
  const pair=document.createElement('button')
  pair.type='button'
  pair.className='btn'
  pair.textContent='Open Constellation'
  pair.onclick=()=>go('pool')
  empty.append(pair)
  host.replaceChildren(embedded?description:remoteHeader('desktops',null,go),list,empty)
  const cards=new Map()
  const queueState=new WeakMap()
  function showQueue(card,session,queueAction,chatTitle){
    const panel=card.querySelector('.desktop-queue')
    const active=session?.control
    const tasks=session?.queue||[]
    const rows=[...(active?[active]:[]),...tasks].map(task=>({...task,title:chatTitle?.(task.chatId)||'Desktop task'}))
    const before=queueState.get(card)
    const stamp=JSON.stringify([session?.id,rows,!!queueAction])
    const state={stamp,queueAction,session}
    queueState.set(card,state)
    if(before?.stamp===stamp) return
    panel.hidden=!rows.length
    panel.replaceChildren()
    if(!rows.length) return
    const title=document.createElement('h3'),queue=document.createElement('ol')
    title.textContent='Desktop queue'
    for(const [i,row] of rows.entries()){
      const item=document.createElement('li'),detail=document.createElement('span')
      detail.textContent=(row.stage==='waiting'?'You have control':row.stage==='running'?'Luma has control':'Queued')+
        ' · '+row.title+' · '+row.detail
      item.append(detail)
      const action=(op,label,previous)=>{
        const button=document.createElement('button')
        button.type='button'
        button.textContent=label
        button.onclick=async()=>{
          const latest=queueState.get(card)
          if(!button.isConnected || latest?.stamp!==stamp || button.disabled) return
          button.disabled=true
          try{await latest.queueAction(latest.session,op,row.chatId,previous)}
          finally{button.disabled=false}
        }
        item.append(button)
      }
      if(queueAction){
        if(row.stage==='running') action('takeover','Take over')
        if(row.stage==='waiting') action('resumeGoal','Hand back')
        if(row.stage==='queued' && rows[i-1]?.stage==='queued') action('moveGoal','Move up',rows[i-1].chatId)
        action('stopGoal',row.stage==='queued'?'Cancel':'End task')
      }
      queue.append(item)
    }
    panel.append(title,queue)
  }
  return machines=>{
    const ids=new Set(machines.map(machine=>machine.id))
    for(const [id,card] of cards) if(!ids.has(id)){
      card.remove()
      cards.delete(id)
    }
    empty.hidden=!!machines.length
    for(const {id,name,platform,online,local,message,actions,menu=[],session,queueAction,chatTitle,guide=''} of machines){
      let card=cards.get(id)
      if(!card){
        card=document.createElement('li')
        card.innerHTML='<span class="remote-icon">'+icon('Monitor')+'</span><div><h2><bdi></bdi></h2><small></small><p role="status"></p></div><div class="remote-actions"></div><section class="desktop-queue" hidden></section>'
        list.append(card)
        cards.set(id,card)
      }
      const label=({macos:'Mac',linux:'Linux',windows:'Windows'})[platform]||'Computer'
      const status=[local?'This computer':label,online?'Online':'Offline'].join(' · ')
      card.classList.toggle('online',!!online)
      for(const [selector,copy] of [['bdi',name||label],['small',status],['p',message]]){
        const node=card.querySelector(selector)
        if(node.textContent!==copy) node.textContent=copy
      }
      showQueue(card,session,queueAction,chatTitle)
      // What is rarely wanted stands behind one button of the card.
      const stamp=menu.map(item=>item.key).join()
      if((card.more||'')!==stamp){
        card.more=stamp
        card.querySelector('.desktop-more')?.remove()
        if(stamp){
          const more=document.createElement('details'),summary=document.createElement('summary')
          more.className='desktop-more'
          summary.textContent='⋯'
          summary.setAttribute('aria-label','More for '+(name||label))
          more.append(summary,...menu.map(item=>{
            const button=document.createElement('button')
            button.type='button'
            button.className='btn soft'
            button.textContent=item.text
            button.dataset.more=item.key
            return button
          }))
          card.append(more)
        }
      }
      for(const item of menu) card.querySelector('[data-more="'+item.key+'"]').onclick=()=>item.run()
      // Redrawn only when it changes, so that a guide that was opened stays open.
      if((card.guide||'')!==guide){
        card.guide=guide
        card.querySelector('.desktop-guide-slot')?.remove()
        if(guide){
          const slot=document.createElement('div')
          slot.className='desktop-guide-slot'
          slot.innerHTML=guide
          card.append(slot)
        }
      }
      const controls=card.querySelector('.remote-actions')
      // Replace a button when its session changes so a stale press cannot
      // carry over to another request. Updates to copy preserve focus.
      for(const [i,{key,text,kind='primary',run,disabled=false}] of actions.entries()){
        let button=controls.children[i]
        if(button?.dataset.action!==key){
          const next=document.createElement('button')
          next.type='button'
          next.dataset.action=key
          if(button) button.replaceWith(next)
          else controls.append(next)
          button=next
        }
        button.className='btn '+kind
        if(button.textContent!==text) button.textContent=text
        button.disabled=disabled
        button.onclick=()=>{if(button.isConnected && !host.hidden && !button.disabled) run()}
      }
      while(controls.children.length>actions.length) controls.lastElementChild.remove()
    }
  }
}
// Linked work is a view into the original automation. It never creates a
// second schedule or attaches the current viewer's controls to another job.
export function linkedAutomation(kind,items,source){
  if(!items?.length) return
  const section=document.createElement('section')
  section.className='linked-automation'
  const goal=kind==='goals'
  const title=document.createElement('h2'),help=document.createElement('p')
  title.textContent='From the '+source
  help.textContent='Manage these '+kind+' in the '+source+' where you created them.'
  const list=document.createElement('ul')
  const labels=goal?{active:'In progress',blocked:'Needs help',planned:'Planned',review:'Ready for review',complete:'Complete',cancelled:'Stopped'}:
    {active:'Active',paused:'Paused',finished:'Finished'}
  for(const item of items){
    const row=document.createElement('li'),name=document.createElement('bdi'),status=document.createElement('span')
    const key=goal?item.state:item.status
    name.textContent=item.title
    status.textContent=labels[key]||'Saved'
    if(!goal && key==='active' && Number.isFinite(Date.parse(item.nextAt)))
      status.textContent+=' · Next '+new Date(item.nextAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})
    row.append(name,status)
    list.append(row)
  }
  section.append(title,help,list)
  return section
}
// Keep the list in place for fast reads and let it return on failure.
// A ticket only ever removes its own placeholder, even after navigation.
export function openingNotePage(host){
  const loader=document.createElement('div')
  loader.className='luma-skeleton note-opening'
  loader.setAttribute('role','status')
  loader.setAttribute('aria-label','Opening note')
  const stage=host.closest('.stage')||host
  const top=stage.scrollTop,focus=host.contains(document.activeElement)?document.activeElement:null
  host.append(loader)
  return ()=>{
    if(!loader.isConnected) return
    loader.remove()
    if(host.hidden) return
    stage.scrollTop=top
    if(document.activeElement===document.body && focus?.isConnected) focus.focus({preventScroll:true})
  }
}
// The one empty page: a picture, a heading, one sentence and at most one button.
/** @param {{icon:string,title:string,text:string,action?:any}} page */
export function blankPage({icon:symbol,title,text,action},doc=document){
  const root=doc.createElement('div'),heading=doc.createElement('h2'),detail=doc.createElement('p')
  root.className='library-blank'
  root.innerHTML=icon(symbol)
  heading.textContent=title
  detail.textContent=text
  root.append(heading,detail)
  if(action) root.append(action)
  return root
}
// The same for a page that is written as HTML. The text may hold markup; the caller escapes the title.
export const blankMarkup=(symbol,title,text)=>'<div class="library-blank">'+icon(symbol)+'<h2>'+title+'</h2><p>'+text+'</p></div>'
export function libraryBlank(key,create,doc=document){
  const symbol=key==='timers'?'Clock3':pages.find(([id])=>id===key)[2]
  const action=create?createButton(key,create,true,doc):undefined
  return blankPage({icon:symbol,title:'No '+key+' yet',text:libraryCopy[key][2],action},doc)
}

// The one "…" of a row. One is open at a time; a press outside and Escape shut it.
let openMenu=null
const menuDocuments=new WeakSet()
// name is the row's title. items are finished buttons, so a page keeps its own keys and presses.
// toggle(open) tells a page that draws itself again.
/** @param {{name:string,items:any[],open?:boolean,toggle?:(open:boolean)=>void}} row */
export function rowMenu({name,items,open=false,toggle},doc=document){
  if(!menuDocuments.has(doc)){
    menuDocuments.add(doc)
    doc.addEventListener('pointerdown',event=>{
      if(openMenu && !openMenu.details.contains(event.target)) openMenu.shut()
    })
  }
  const details=doc.createElement('details'),summary=doc.createElement('summary'),list=doc.createElement('div')
  details.className='row-menu'
  summary.innerHTML=icon('Ellipsis')
  summary.title='More'
  summary.setAttribute('aria-label','More · '+name)
  list.append(...items)
  details.append(summary,list)
  const menu={details,summary,shut(focus=false){
    details.open=false
    if(openMenu===menu) openMenu=null
    toggle?.(false)
    if(focus) summary.focus()
  }}
  details.addEventListener('toggle',()=>{
    if(details.open){
      if(openMenu && openMenu!==menu) openMenu.shut()
      openMenu=menu
      toggle?.(true)
    }else if(openMenu===menu){
      openMenu=null
      toggle?.(false)
    }
  })
  details.addEventListener('keydown',event=>{
    if(event.key!=='Escape' || !details.open) return
    event.preventDefault()
    event.stopPropagation()
    menu.shut(true)
  })
  // A page that drew itself again shows its open menu as it was.
  if(open){
    details.open=true
    openMenu=menu
  }
  return menu
}
export function phoneSummary(device){
  if(!['ios','android'].includes(device.platform)) return ''
  const names={note:'Notes',maps:'Maps',clipboard:'Clipboard',timer:'Timers',reminder:'Reminders',open_url:'Links'}
  const model=device.online && !device.shared && device.capabilities.includes('ask_ai') &&
    (device.mobileAI?.apple?'Apple Intelligence':device.mobileAI?.gemini?'Gemini Nano':'')
  const hint=!device.online?'Open Luma on this device to reconnect.':
    model?model+' available in Chat settings.':device.shared?'Shared actions only.':'Luma uses the coordinator for reasoning.'
  return [device.capabilities.map(action=>names[action]).filter(Boolean).join(' · '),hint].filter(Boolean).join(' — ')
}
export const chatMachine=device=>!!(device?.online && device.capabilities?.length)
export function sidebarMachine(device){
  const button=document.createElement('button')
  const name=(device.shared?device.accountName+' · ':'')+device.name
  const status=device.online?'Online':'Offline'
  const action=chatMachine(device)?'Use in chat':'View in Constellation'
  button.type='button'
  button.className='machine-choice'
  button.dataset.id=device.id
  button.title=name+' · '+status+' · '+action
  button.setAttribute('aria-label',button.title)
  button.innerHTML=icon(['ios','android'].includes(device.platform)?'Smartphone':device.platform==='macos'?'Laptop':'Monitor')
  const label=document.createElement('bdi'),dot=document.createElement('span')
  label.className='cut'
  label.textContent=name
  dot.className=device.online?'dot online':'dot'
  button.append(label,dot)
  return button
}

// Called only after the current surface has had a chance to dismiss its
// menus and drawers. Use the live button so Stop keeps its exact turn ID.
export function stopChatOnEscape(event){
  if(event.key!=='Escape' || event.defaultPrevented || event.repeat || event.isComposing ||
    event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || document.hidden ||
    document.querySelector('dialog[open],#la-panel:not([hidden]),#live-assist.expanded') ||
    event.target.closest?.('dialog,[role="dialog"],[role="menu"],.session-view,#live-assist,#chat-remotes,select') ||
    event.target.matches?.(':read-write:not(#input,#text)')) return
  const stop=document.getElementById('session-stop')
  if(!stop || stop.disabled || stop.closest('[hidden],[inert]') || !stop.getClientRects().length) return
  event.preventDefault()
  stop.click()
}

// Storage stands in the menu after Clipboard, only where its class is at v1. Answers the row, null where none is made.
let storageRow=null
export function sidebarStorage(on){
  if(!storageRow || on===storageRow.isConnected) return storageRow
  if(on) rail.querySelector('[data-do=clipboard],[data-nav=clips]')?.after(storageRow)
  else storageRow.remove()
  return storageRow
}
export function mountSidebar(){
  const host=rail?.querySelector('[data-sidebar]')
  if(!host) return
  const portal=rail.id==='rail'
  const item=([key,label,symbol,alias=key],compact=false)=>`<button type="button" ${portal?'data-nav="'+alias+'"':'data-do="'+key+'"'}>${icon(symbol)}${compact?`<bdi class="cut">${label}</bdi>`:label}</button>`
  // Only static screen names and bundled Lucide paths enter this template.
  // Account data, machine names and drafts are rendered by their own controllers.
  const layout=document.createElement('template')
  layout.innerHTML=`
    <div class="side-scroll rail-scroll">
      <nav aria-label="Main">
        <button type="button" class="new" ${portal?'id="new-chat"':'data-do="new"'}>${icon('SquarePen')}New chat</button>
        ${pages.map(entry=>item(entry)).join('')}
      </nav>
      <div class="connected devices">
        <div class="machine-links" role="group" aria-label="Machine views">${machineViews.map(entry=>item(entry,true)).join('')}</div>
        <div class="side-heading rail-title">
          <span class="machine-heading"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m5 12 4-6m2 0 4 6M6 14h8"/><circle cx="10" cy="4" r="2.25"/><circle cx="4" cy="14" r="2.25"/><circle cx="16" cy="14" r="2.25"/></svg>Machines</span>
          <button type="button" class="icon" ${portal?'id="pair-device-add"':'data-do="pair"'} aria-label="Add a computer" title="Add a computer">${icon('Plus')}</button>
        </div>
        <div id="${portal?'device-list':'devices'}"></div>
      </div>
    </div>
    <div class="rail-bottom"></div>`
  host.replaceWith(layout.content)
  // The row of Storage is kept beside the menu, with no numbered shortcut (sidebarStorage).
  layout.innerHTML=item(['storage','Storage','Archive'])
  storageRow=layout.content.firstElementChild
  bindShortcuts()
  bindComposerViewport(portal)
}

// Mobile keyboards can cover the layout viewport without resizing 100dvh.
// Only follow the visible edge while composing. Leave pinch zoom and other
// inputs (especially the attached terminal) to the browser.
function bindComposerViewport(portal){
  const viewport=window.visualViewport
  const field=document.querySelector(portal?'#ask #text':'#composer #input')
  const shell=field?.closest(portal?'.workspace':'#app')
  if(!viewport || !shell) return
  let frame
  function update(){
    frame=0
    if(document.activeElement===field && Math.abs(viewport.scale-1)<.01 &&
       innerHeight-viewport.height>80){
      const bottom=Math.min(innerHeight,viewport.height+Math.max(0,viewport.offsetTop))
      shell.style.setProperty('--composer-height',bottom+'px')
      shell.dataset.typing=''
    }else if(shell.hasAttribute('data-typing')){
      shell.style.removeProperty('--composer-height')
      delete shell.dataset.typing
    }
  }
  function schedule(){
    if(!frame) frame=requestAnimationFrame(update)
  }
  function follow(){
    viewport.addEventListener('resize',schedule)
    viewport.addEventListener('scroll',schedule)
    schedule()
  }
  field.addEventListener('focus',follow)
  field.addEventListener('blur',()=>{
    viewport.removeEventListener('resize',schedule)
    viewport.removeEventListener('scroll',schedule)
    schedule()
  })
  if(document.activeElement===field) follow()
}

// A direct device link has a smaller, independently authorized set of pages.
if(rail && !rail.querySelector('[data-sidebar]')) bindShortcuts()
function bindShortcuts(){
  const apple=/Mac|iPhone|iPad/.test(navigator.platform)
  const portal=rail.id==='rail'
  const find=key=>{
    const selector=`[data-nav="${key}"],[data-do="${key}"]`
    return rail.querySelector(selector)||document.getElementById('account-panel')?.querySelector(selector)
  }
  // A number belongs to its page, whether or not this surface shows the page.
  const shortcuts=new Map(shortcutPages.map((page,i)=>[String(i+1),find(portal?portalNames[page]:page)]))
  shortcuts.set('C',find(portal?'machines':'pool'))
  shortcuts.set('H',portal?document.getElementById('workspace-home'):find('overview'))
  shortcuts.set(',',find('settings'))
  const fresh=rail.querySelector('#new-chat,[data-do=new]')
  const toggle=document.querySelector(portal?'#sidebar-toggle':'header [data-do=sidebar]')
  if(toggle) toggle.setAttribute('aria-keyshortcuts','Meta+B Control+B')
  // Match the held modifier on both surfaces. Holding Option/Alt reveals
  // the alternate bindings when a browser reserves numbered shortcuts.
  const main=apple?'⌘':'Ctrl ',alternate=apple?'⌥⇧':'Alt ⇧ '
  if(toggle) toggle.dataset.sidebarKey=main+'B'
  const bound=new Map()
  for(const [key,el] of [...shortcuts,['K',fresh]]) if(el) bound.set(el,[...(bound.get(el)||[]),key])
  for(const [el,keys] of bound){
    const combos=key=>{
      const primary=key==='H' || key==='C'?'Shift+'+key:key
      return 'Meta+'+primary+' Control+'+primary+(el===fresh?'':' Alt+Shift+'+key)
    }
    el.setAttribute('aria-keyshortcuts',keys.map(combos).join(' '))
    const [key]=keys
    const hint=document.createElement('kbd')
    hint.setAttribute('aria-hidden','true')
    hint.dataset.hotkey=main+(key==='H' || key==='C'?(apple?'⇧':'⇧ ')+key:key)
    if(el!==fresh) hint.dataset.alternate=alternate+key
    const display=key===',' && el.closest('#account-panel')?document.getElementById('account-button'):el
    display.append(hint)
  }
  const root=document.documentElement
  function hide(){if(root.hasAttribute('data-shortcuts')) root.removeAttribute('data-shortcuts')}
  function show(e){
    if(e.repeat || e.isComposing || e.defaultPrevented || e.getModifierState('AltGraph') ||
       e.target.closest?.('.session-view') || document.querySelector('dialog[open]') || rail.closest('[hidden]')) return
    if(e.key===(apple?'Meta':'Control') && !e.altKey) root.dataset.shortcuts=apple?'mac':'pc'
    else if(e.key==='Alt' && !e.metaKey && !e.ctrlKey) root.dataset.shortcuts='alt'
    else if(e.key==='Escape') hide()
  }
  document.addEventListener('keydown',show,true)
  document.addEventListener('keyup',e=>{
    if(e.key==='Meta' || e.key==='Control' || e.key==='Alt') hide()
  },true)
  window.addEventListener('blur',hide)
  window.addEventListener('pagehide',hide)
  document.addEventListener('visibilitychange',hide)
  document.addEventListener('focusin',e=>{if(e.target.closest?.('dialog,.session-view')) hide()})
  function jump(key){
    // The Mac menu names the two pages that have no key.
    const button=shortcuts.get(key) || (['advanced','usage'].includes(key)?find(key):null)
    if(!button || button.disabled || button.hidden || document.querySelector('dialog[open]') ||
       (portal?document.querySelector('#desk')?.hidden || !document.querySelector('#connect')?.hidden:
        rail.closest('[hidden]'))) return false
    button.click()
    return true
  }
  document.addEventListener('keydown',e=>{
    if(e.target.closest?.('.session-view') || e.isComposing || e.defaultPrevented || e.getModifierState('AltGraph')) return
    const backup=e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey
    // Leave Command-H (Hide) and Control-H (browser history) alone.
    const shifted=e.shiftKey && /^Key[CH]$/.test(e.code)
    if(!backup && (e.shiftKey && !shifted || e.altKey || e.metaKey===e.ctrlKey)) return
    if(!backup && e.key.toLowerCase()==='b' && toggle){
      if(e.target.isContentEditable || e.target.closest?.('.note-editor,[role=textbox]') ||
         document.querySelector('dialog[open]') || rail.closest('[hidden]') ||
         portal && (document.querySelector('#desk')?.hidden || !document.querySelector('#connect')?.hidden)) return
      e.preventDefault()
      e.stopPropagation()
      if(e.repeat) return
      const hadFocus=rail.contains(document.activeElement)
      if(portal && toggle.closest('[inert]')) rail.querySelector('#sidebar-close')?.click()
      else toggle.click()
      if(hadFocus) toggle.focus({preventScroll:true})
      return
    }
    const digit=/^(?:Digit|Numpad)([0-9])$/.exec(e.code)?.[1]
    const key=shifted?e.code.slice(3):digit || (e.code==='Comma'?',':e.key.toLowerCase())
    if(!shortcuts.has(key)) return
    if(e.repeat || jump(key)){
      e.preventDefault()
      e.stopPropagation()
    }
  },true)
  // The Mac menu can receive Command + number before the WebKit page.
  window.addEventListener('lumaSidebar',event=>jump(String(event.detail)))
}

// The guest and setup screens have no sidebar. Move the one disclosure,
// including all account-specific controls, when the workspace opens.
export function profileName(name,email='',status=''){
  const label=document.getElementById('profile-name')
  if(!label) return
  const text=name?.trim()||'Account'
  if(label.textContent!==text) label.textContent=text
  const parts=text.split('@')[0].split(/[\s._-]+/u).filter(Boolean)
  const initials=[parts[0],parts.length>1?parts.at(-1):''].filter(Boolean).map(part=>Array.from(part)[0]).join('')
  const avatar=initials.toLocaleUpperCase()||'L'
  document.getElementById('profile-avatar').dataset.initials=avatar
  const card=document.querySelector('#workspace-account .workspace-profile')
  if(!card) return
  card.querySelector('.account-avatar').textContent=avatar
  card.querySelector('strong').textContent=text
  card.querySelector('small').textContent=[email!==text && email,status].filter(Boolean).join(' · ')
}
export function bindAccountMenu(){
  const root=document.getElementById('account')
  const button=document.getElementById('account-button')
  const panel=document.getElementById('account-panel')
  panel.querySelector('.appearance').insertAdjacentHTML('beforebegin',`
    <a id="account-support" href="https://buymeacoffee.com/kaikoh" target="_blank"
       rel="noopener noreferrer" referrerpolicy="no-referrer" aria-description="Opens in your browser">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8h11v6a4 4 0 0 1-4 4h-3a4 4 0 0 1-4-4V8Zm11 1h2a2 2 0 0 1 0 4h-2M3 22h18M8 2v2m4-2v2m4-2v2"/></svg>Buy me a coffee
    </a>`)
  const original=root.parentNode,footer=rail.querySelector('.rail-bottom'),desk=document.getElementById('desk')
  const connect=document.getElementById('connect')
  // Before pairing the portal has no Account page. Keep sign-in methods,
  // computer management and Luma home available in its setup menu.
  const actions=desk && document.getElementById('account-actions')
  const setup=actions?[...actions.querySelectorAll(':scope > :not(#save-pool-key)')]:[]
  const profile=document.createElement('span')
  profile.className='profile-info'
  profile.innerHTML='<span id="profile-avatar" aria-hidden="true"></span><bdi id="profile-name"></bdi><span id="profile-action" hidden>Account menu</span>'+icon('ChevronRight')
  button.prepend(profile)
  button.classList.add('settings')
  function place(){
    const linked=footer && (!desk || !desk.hidden && connect.hidden)
    const host=linked?footer:original
    if(setup.length && setup[0].parentNode!==(linked?actions:panel)){
      if(linked) actions.prepend(...setup)
      else panel.querySelector('.appearance').before(...setup)
    }
    if(linked) button.setAttribute('aria-labelledby','profile-name profile-action')
    else button.removeAttribute('aria-labelledby')
    if(root.parentNode===host) return
    show(false)
    host.append(root)
    // Keep the menu inside the drawer's focus order and event delegation,
    // but paint it above the scrollable rail, including in WKWebView.
    if(linked && panel.showPopover) panel.setAttribute('popover','manual')
    else panel.removeAttribute('popover')
  }
  if(desk){
    const observer=new MutationObserver(place)
    for(const el of [desk,connect]) observer.observe(el,{attributeFilter:['hidden']})
  }
  place()
  function position(){
    if(panel.hidden || root.parentNode!==footer) return
    const rect=button.getBoundingClientRect()
    if(!rect.width) return show(false)
    panel.style.setProperty('--account-left',rect.left+'px')
    panel.style.setProperty('--account-bottom',Math.max(12,window.innerHeight-rect.top+6)+'px')
  }
  window.addEventListener('resize',position)
  rail.addEventListener('scroll',position,{passive:true})
  function show(open){
    if(open===!panel.hidden) return
    const popover=panel.hasAttribute('popover')
    if(!open && popover) panel.hidePopover()
    panel.hidden=!open
    button.setAttribute('aria-expanded',String(open))
    if(open){
      position()
      if(popover && !panel.hidden) panel.showPopover()
      panel.scrollTop=0
    }
  }
  button.onclick=()=>show(panel.hidden)
  button.addEventListener('keydown',event=>{
    if(!['ArrowDown','ArrowUp'].includes(event.key)) return
    event.preventDefault()
    show(true)
    for(const target of panel.querySelectorAll('select:enabled,button:enabled,a[href]')){
      if(target.getClientRects().length){target.focus();break}
    }
  })
  root.addEventListener('focusout',event=>{
    if(event.relatedTarget && !root.contains(event.relatedTarget)) show(false)
  })
  document.addEventListener('pointerdown',event=>{
    if(!panel.hidden && !root.contains(event.target)) show(false)
  },true)
  document.addEventListener('click',event=>{
    // The Mac app rechecks that the source link is visible before opening it.
    if(!desk && event.target.closest('#account-support')) return
    if(!panel.hidden && (!root.contains(event.target) ||
        event.target.closest('#account-panel > button,#account-panel a'))) show(false)
  })
  return show
}

const clock=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
const fold=text=>text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
const categories=[['all','All'],['busy','Running'],['attention','Needs you'],['paused','Paused'],['archived','Archived']]
// An agent waiting for a device approval can still report "running". Use
// only the current sender's actionable jobs, never an old chat receipt.
export function pendingReview(workspace){
  const ids=new Set()
  if(workspace?.self) for(const job of workspace.jobs||[]){
    if(job.id && job.from===workspace.self && job.status==='pending' && !job.approvedUntil &&
      (job.target===workspace.self || job.canReview===true)) ids.add(job.id)
  }
  return turn=>!!turn && !turn.linked && (turn.state==='running' || turn.state==='waiting') &&
    ids.has(turn.agent?.pending || turn.jobId)
}
function state(row){
  if(row.input || row.review || row.phase==='review') return ['attention',row.input || 'Needs you']
  if(row.phase==='paused') return ['paused','Paused']
  if(['running','queued','checking','sending','waiting'].includes(row.phase))
    return ['busy',row.phase==='queued'?'Queued':row.phase==='waiting'?'Waiting':'Running']
  return ['idle',({failed:'Failed',stopped:'Stopped',draft:'Draft',complete:'Complete',done:'Complete'})[row.phase]||'']
}

// Only retained chats from the current client are indexed. Titles, status
// and dates come from the normal dashboard sync. No transcript requests.
export function chatLibrary(host,{open,create,archive}){
  const header=libraryHeader('chats',create),blank=libraryBlank('chats',create)
  header.lastElementChild.classList.add('cl-new')
  blank.hidden=true
  host.innerHTML=`<div class="cl-controls" hidden>
    <label class="cl-field">${icon('Search')}<input type="search" class="cl-search" aria-label="Search chats" placeholder="Search chat titles" autocomplete="off" maxlength="180"></label>
    <div class="cl-bar"><div role="group" aria-label="Filter chats"></div><span class="cl-result" role="status"></span></div></div>
    <p class="cl-error" role="alert" hidden></p>
    <ul class="cl-list" aria-label="Conversations" hidden></ul><p class="cl-empty" hidden></p>`
  host.prepend(header)
  host.append(blank)
  host.classList.add('chat-library')
  const find=q=>host.querySelector(q)
  const search=find('input'),group=find('[role=group]'),result=find('[role=status]'),list=find('ul'),empty=find('.cl-empty')
  let entries=[],selected='all',stamp='',nodes=new Map()
  const controls=find('.cl-controls'),error=find('.cl-error')
  function filter(){
    const terms=fold(search.value.trim()).split(/\s+/)
    const counts={all:0,busy:0,attention:0,paused:0,archived:0}
    let matched=0,total=0
    for(const {node,category,index,archived} of entries){
      const inGroup=archived===(selected==='archived')
      if(inGroup) total++
      const hit=terms.every(word=>index.includes(word))
      if(hit){
        if(archived) counts.archived++
        else{
          counts.all++
          if(category!=='idle') counts[category]++
        }
      }
      const show=hit && inGroup && (archived || selected==='all'||selected===category)
      if(node.hidden===show) node.hidden=!show
      if(show) matched++
    }
    for(const tab of group.children){
      const count=counts[tab.dataset.filter]
      if(tab.lastElementChild.textContent===String(count)) continue
      tab.lastElementChild.textContent=String(count)
      tab.setAttribute('aria-description',count+(count===1?' chat':' chats'))
    }
    const summary=matched+' of '+total
    if(result.textContent!==summary) result.textContent=summary
    list.hidden=!matched
    const first=!entries.length && selected==='all' && !search.value.trim()
    controls.hidden=first
    blank.hidden=!first
    empty.hidden=first || !!matched
    if(!empty.hidden) empty.textContent=selected==='attention' && !search.value.trim()?'No chats need your review.':
      total?'No chats match. Try another filter or search.':
      selected==='archived'?'No archived chats yet.':'All your chats are in Archived.'
  }
  function select(key){
    selected=key
    error.hidden=true
    for(const tab of group.children) tab.setAttribute('aria-pressed',String(tab.dataset.filter===key))
    filter()
  }
  for(const [key,label] of categories){
    const tab=document.createElement('button')
    tab.type='button'
    tab.textContent=label
    tab.dataset.filter=key
    const count=document.createElement('span')
    count.className='cl-count'
    count.setAttribute('aria-hidden','true')
    tab.append(count)
    tab.setAttribute('aria-pressed',String(key===selected))
    tab.onclick=()=>select(key)
    group.append(tab)
  }
  search.oninput=filter
  search.onkeydown=e=>{
    if(e.key==='Escape' && search.value && !e.isComposing){
      e.preventDefault()
      e.stopPropagation()
      search.value=''
      filter()
    }
  }
  function update(rows){
    const signature=JSON.stringify(rows)
    if(stamp===signature) return
    stamp=signature
    const keep=document.activeElement,focused=list.contains(keep)
    const next=new Map()
    entries=[]
    for(const row of rows){
      if(!row.id || next.has(row.id)) continue
      let node=nodes.get(row.id)
      if(!node){
        node=document.createElement('li')
        node.innerHTML='<button type="button"><span class="cl-info"><bdi></bdi><small></small></span><span class="cl-state"></span><span aria-hidden="true">›</span></button><button type="button" class="cl-archive" hidden></button>'
      }
      const action=node.firstElementChild
      const [category,label]=state(row)
      const title=row.title||'Untitled chat'
      const when=new Date(row.time||NaN)
      const detail=[row.mode,Number.isFinite(+when)?clock.format(when):''].filter(Boolean).join(' · ')
      const info=action.firstElementChild
      action.onclick=()=>open(row.id)
      action.dataset.chat=row.id
      action.dataset.state=category
      if(info.firstChild.textContent!==title) info.firstChild.textContent=title
      if(info.lastChild.textContent!==detail) info.lastChild.textContent=detail
      if(action.children[1].textContent!==label) action.children[1].textContent=label
      const archived=row.archived===true,toggle=node.lastElementChild
      toggle.hidden=!archive || row.archived===undefined
      if(!toggle.hidden){
        const command=archived?'Restore chat':'Archive chat'
        if(toggle.title!==command){
          toggle.title=command
          toggle.innerHTML=icon(archived?'ArchiveRestore':'Archive')
        }
        toggle.setAttribute('aria-label',command+' · '+title)
        toggle.onclick=async()=>{
          if(toggle.disabled) return
          error.hidden=true
          toggle.disabled=true
          const focused=toggle===document.activeElement
          try{
            await archive(row.id,!archived)
            if(focused && node.hidden && document.activeElement===document.body)
              group.querySelector('[aria-pressed=true]').focus({preventScroll:true})
          }catch(reason){
            error.textContent=reason?.status===409?'Restore an archived chat before archiving another.':
              'Couldn’t confirm the change. Check your connection and try again.'
            error.hidden=false
          }finally{toggle.disabled=false}
        }
      }
      const before=list.children[entries.length]||null
      if(before!==node) list.insertBefore(node,before)
      next.set(row.id,node)
      entries.push({node,category,archived,index:fold(title)})
    }
    for(const [id,node] of nodes) if(!next.has(id)) node.remove()
    nodes=next
    filter()
    if(focused && keep!==document.activeElement)
      (keep.isConnected && !keep.closest('[hidden]')?keep:search).focus({preventScroll:true})
  }
  return {update,showReviews(){
    search.value=''
    select('attention')
    group.querySelector('[aria-pressed=true]').focus({preventScroll:true})
  }}
}

// Load artwork only for a visible map. Keep a presentation snapshot
// while loading, discarding it if the user signs out or switches accounts.
let chartModule,chartLoad,chartRequest
export function chartView(host,state){
  if(!host || !state?.account){
    chartRequest=null
    chartModule?.clearConstellation()
    return
  }
  function paint(){
    if(!host.isConnected || host.closest('[hidden]')) return
    const mode=host.dataset.constellation
    const local=mode==='local' && !!window.webkit?.messageHandlers?.lumaDisplaySetup
    chartModule.drawConstellation(host,chartModule.connections(state),JSON.stringify([state.self,state.account.id]),
      mode?chartModule.displayInventory(state,local):[])
  }
  if(chartModule) return paint()
  chartRequest=paint
  if(chartLoad) return
  chartLoad=Promise.all([import('/constellation.js'),sheets(document,['/constellation.css'])]).then(([module])=>{
    chartModule=module
    chartRequest?.()
  }).catch(()=>{
    if(host.isConnected && chartRequest) host.textContent=host.closest('.workspace-home')?
      'Map unavailable. Open Constellation to see your machines.':'Map unavailable. Your computers are listed below.'
  }).finally(()=>{
    chartLoad=chartRequest=null
  })
}

// The opening view uses only the workspace snapshot and the same chat metadata
// as Chats. Keep the chart and keyed chat buttons mounted across refreshes.
export function workspaceHome(root,{go,create,openChat,openReviews,usageChart}){
  const home=document.createElement('div')
  home.className='workspace-home'
  const summary=[
    ['reviews','Reviews needed','Inbox'],
    ['goals','Active goals','ListChecks'],
    ['schedules','Enabled schedules','CalendarClock'],
    ['pool','Machines online','Monitor']
  ]
  home.innerHTML=`
    <div class="library-head">
      <div class="wh-greeting"><h1></h1><p class="wh-date"></p></div>
    </div>
    <div class="wh-summary" role="group" aria-label="Workspace overview">
      ${summary.map(([id,label,symbol])=>`<button type="button" data-home="${id}">
        ${icon(symbol)}<strong></strong><span>${label}</span>
      </button>`).join('')}
    </div>
    <div class="wh-columns">
      <section>
        <div class="wh-title"><h2>Constellation</h2>
          <button type="button" data-home="pool" aria-label="Open Constellation">Open ${icon('ArrowUpRight')}</button></div>
        <div data-constellation></div>
      </section>
      <section>
        <div class="wh-title"><h2>Recent chats</h2>
          <button type="button" data-home="chats" aria-label="View all chats">View all ${icon('ArrowRight')}</button></div>
        <ul></ul>
        <div class="luma-empty" hidden>${icon('MessageSquareText')}No recent chats</div>
      </section>
    </div>
    <section class="wh-usage">
      <div class="wh-title"><h2>Usage</h2>
        <button type="button" data-home="usage">Full usage ${icon('ArrowUpRight')}</button></div>
      <div class="wh-totals"></div>
      <div class="wh-chart" hidden></div>
      <div class="luma-empty" hidden></div>
    </section>`
  const find=q=>home.querySelector(q)
  find('.library-head').append(createButton('chats',create))
  for(const button of home.querySelectorAll('[data-home]'))
    button.onclick=button.dataset.home==='reviews'?openReviews:()=>go(button.dataset.home)
  root.replaceChildren(home)
  const list=find('ul'),map=find('[data-constellation]')
  const chart=find('.wh-chart'),totals=find('.wh-totals'),empty=find('.wh-usage .luma-empty')
  const date=new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric'})
  const text=(node,value)=>{if(node.textContent!==value) node.textContent=value}
  const count=(n,label)=>n.toLocaleString()+' '+label+(n===1?'':'s')
  let buttons=new Map()
  return ({state:workspace,chats=[],devices=[],name})=>{
    const now=new Date(),hour=now.getHours()
    const day=hour<12?'morning':hour<18?'afternoon':'evening'
    const first=name?.trim().split(/\s+/)[0]
    text(find('.wh-date'),date.format(now))
    text(find('h1'),'Good '+day+(first && !first.includes('@')?', '+first:''))
    const counts=[
      chats.filter(row=>!row.archived && state(row)[0]==='attention').length,
      (workspace.goals||[]).filter(g=>g.state==='active' && !g.scheduleId).length+
        (workspace.linkedWork?.goals||[]).filter(g=>g.state==='active').length,
      (workspace.schedules||[]).filter(s=>s.status==='active').length+
        (workspace.linkedWork?.schedules||[]).filter(s=>s.status==='active').length,
      devices.filter(d=>d.online).length+' of '+devices.length
    ]
    home.querySelectorAll('.wh-summary strong').forEach((el,i)=>text(el,String(counts[i])))
    if(!map.closest('[hidden]')) chartView(map,workspace)
    const {total,timeline}=workspace.metrics||{}
    const {requests=0,calls=0}=total||{}
    usageChart(chart,total && timeline)
    totals.hidden=!total || (chart.hidden && !requests && !calls)
    text(totals,totals.hidden?'':'All time · '+count(requests,'request')+' · '+count(calls,'model call'))
    empty.hidden=!chart.hidden
    text(empty,!chart.hidden?'':!total?'Account usage unavailable.':
      requests || calls?'Daily activity unavailable.':'No activity yet.')
    const next=new Map(),focus=document.activeElement
    for(const row of chats.filter(row=>!row.archived).slice(0,4)){
      let item=buttons.get(row.id)
      if(!item){
        item=document.createElement('li')
        item.innerHTML=`<button type="button">${icon('MessageCircle')}<bdi></bdi><small></small>${icon('ChevronRight')}</button>`
        item.firstChild.onclick=()=>openChat(row.id)
      }
      const [category,label]=state(row)
      const when=new Date(row.time||NaN)
      const detail=category!=='idle' || row.phase==='draft'?label:Number.isFinite(+when)?clock.format(when):''
      const button=item.firstChild
      if(button.dataset.state!==category) button.dataset.state=category
      text(button.querySelector('bdi'),row.title||'Untitled chat')
      text(button.querySelector('small'),detail)
      const before=list.children[next.size]||null
      if(item!==before) list.insertBefore(item,before)
      next.set(row.id,item)
    }
    for(const [id,item] of buttons) if(!next.has(id)) item.remove()
    buttons=next
    if(list.contains(focus) && focus!==document.activeElement) focus.focus({preventScroll:true})
    find('.wh-columns .luma-empty').hidden=!!buttons.size
    list.hidden=!buttons.size
  }
}
