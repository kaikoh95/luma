// Presentation only. The workspace controller owns account, pool and chat state.
import {chartView,workspaceHome,mountSidebar,sidebarMachine,selectSidebarPage,titles,workspaceRoutes,bindAccountMenu} from '/sidebar.js'
import {currentWorkspace,workspacePath} from '/workspace-routes.js'
import glyphs from '/icons.js'
import {usageChart} from '/usage-chart.js'
import {sheets} from '/loading-shell.js'
const $=id=>document.getElementById(id)
const root=document.querySelector('.workspace')
mountSidebar()
const compact=matchMedia('(max-width: 800px)')
// Text editors match :focus-visible even on touch. Quiet only a directly
// chosen field until blur or keyboard navigation. Other focus stays native.
function quietField(field){
  if(field?.matches('[contenteditable=plaintext-only],textarea,select,input:not([type]),input:is([type=text],[type=email],[type=password],[type=url],[type=search],[type=tel],[type=number])'))
    field.toggleAttribute('data-quiet-focus',true)
}
document.addEventListener('pointerdown',({target})=>{
  const field=target.closest('[contenteditable=plaintext-only]')||target.closest('label')?.control||target
  quietField(field)
  // Scrolling or a cancelled press may never give this field focus.
  if(field.hasAttribute('data-quiet-focus')) requestAnimationFrame(()=>{
    if(document.activeElement!==field) field.removeAttribute('data-quiet-focus')
  })
},true)
window.addEventListener('click',({detail,target})=>{
  // A control can move focus to a composer. Keep dialog prompts prominent.
  const field=document.activeElement
  if(detail && (target===field || !field?.closest('dialog'))) quietField(field)
})
document.addEventListener('focusout',({target})=>target.removeAttribute('data-quiet-focus'),true)

const icons={
  goals:'M22 12A10 10 0 1 1 12 2M17 12a5 5 0 1 1-5-5M12 12l9-9m-1 1v4m0-4h-4',
  calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M8 3v4m8-4v4M3 10h18m-13 5h2m4 0h2',
  clipboard:'M8 5H6q-2 0-2 2v12q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-2M8 3h8v4H8zM8 12h8m-8 4h5',
  panel:'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M9 3v18',
  layers:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  down:'M6 9l6 6 6-6',up:'M5 11l7-7 7 7M12 5v15',arrow:'M5 12h14m-6-6 6 6-6 6',back:'M19 12H5m6 6-6-6 6-6',
  refresh:'M20 10A8 8 0 1 0 18 18M20 4v6h-6',
  edit:'M11 4H6q-3 0-3 3v11q0 3 3 3h11q3 0 3-3v-5M18 3q1.5-1.5 3 0t0 3l-9 9-4 1 1-4z',
  user:'M5 20a7 6 0 0 1 14 0M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  settings:'M9 4l3-2 3 2 4 .5.5 4L22 12l-2.5 3.5-.5 4-4 .5-3 2-3-2-4-.5-.5-4L2 12l2.5-3.5.5-4zM15.3 12a3.3 3.3 0 1 0-6.6 0 3.3 3.3 0 0 0 6.6 0',
  home:'M3 11l9-8 9 8v10h-6v-7H9v7H3z',
  logout:'M10 3H5q-2 0-2 2v14q0 2 2 2h5M9 12h12m-5-5 5 5-5 5',
  monitor:'M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M12 17v4M8 21h8',
  phone:'M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2M11 18h2',
  copy:'M10 9h9q2 0 2 2v8q0 2-2 2h-9q-2 0-2-2v-8q0-2 2-2M4 15Q2 15 2 13V5q0-2 2-2h9q2 0 2 2',
  shield:'M12 2l9 4v5q0 7-9 11-9-4-9-11V6zM8 12l3 3 5-6',close:'M6 6l12 12M6 18 18 6',
  chat:'M21 11.5A9 9 0 0 1 8 20l-5 1 1-5a9 9 0 1 1 17-4.5M8 10h8M8 14h5',
  history:'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2',
  terminal:'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 5 3 3-3 3m6 0h5',
  chart:'M4 20V10m5 10V4m6 16v-7m5 7V7',
  search:'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0',
  sparkles:'M10 3Q10 12 2 12q8 0 8 9 0-9 8-9-8 0-8-9M19 2v6m-3-3h6M19 16v5m-2.5-2.5h5',
  plus:'M5 12h14M12 5v14',unlink:'M9 5l1.5-1.5A7 7 0 0 1 21 13l-2 2M5 9l-2 2a7 7 0 0 0 10 10l2-2M3 3l18 18',
  timer:'M20 14a8 8 0 1 1-16 0 8 8 0 1 1 16 0M10 2h4M12 10v4M18 7l2-2',
  note:'M4 4h16v10l-6 6H4zM14 20v-6h6M8 9h7',
  maps:'M19 10q0 5-7 12-7-7-7-12a7 7 0 1 1 14 0M14 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  link:'M9 15l6-6M6 11l-2 2a5 5 0 0 0 7 7l3-3M18 13l2-2a5 5 0 0 0-7-7l-3 3'
}
function icon(key){
  const ns='http://www.w3.org/2000/svg'
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  if(Object.hasOwn(glyphs,key)) svg.innerHTML=glyphs[key]
  else{
    path.setAttribute('d',icons[key])
    svg.append(path)
  }
  return svg
}
for(const item of root.querySelectorAll('[data-icon]')) item.replaceWith(icon(item.dataset.icon))
function el(tag,content,cls){
  const element=document.createElement(tag)
  if(cls) element.className=cls
  if(content!=null) element.textContent=content
  return element
}

// Match only named screens across the web and desktop. No identifiers or grants.
const nativePages={chat:'home',...workspaceRoutes}
const pages=Object.fromEntries(Object.entries(nativePages).map(([key,screen])=>[key,titles[screen]||'Chat']))
const panels=[...root.querySelectorAll('[data-page]')]
let active='chat',deviceKey=''
let overview,overviewState,overviewName
// Home's goals and schedules of the chosen Universe, once the shell can say which those are.
let numbers
function displayOverview(){
  if(active!=='overview' || !overviewState || !$('overview')) return
  overview??=workspaceHome($('overview'),{
    usageChart,
    go:page=>go(page==='pool'?'machines':page),
    create:()=>$('new-chat').click(),
    openReviews:()=>go('chats'),
    openChat:()=>go('chats')
  })
  overview({state:numbers?numbers.narrow(overviewState):overviewState,name:overviewName,
    devices:overviewState.devices.filter(d=>d.platform!=='web')})
}
$('workspace-home')?.addEventListener('click',event=>{
  if(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  event.preventDefault()
  go('overview')
})
const account=bindAccountMenu()
$('pool-picker').addEventListener('change',()=>{
  account(false)
  $('account-button').focus({preventScroll:true})
})
function sidebar(open){
  if(!open) account(false)
  root.classList.toggle('compact',!open)
  $('sidebar-toggle').setAttribute('aria-expanded',String(open))
  const drawer=open && compact.matches
  root.querySelector('.topbar').inert=drawer
  $('alerts').inert=drawer
  root.querySelector('.stage').inert=drawer
  if(drawer) $('sidebar-close').focus()
}
function dismiss(){
  account(false)
  if(compact.matches) sidebar(false)
}
const route=()=>currentWorkspace().page
window.addEventListener('popstate',()=>{if(!$('desk').hidden) go(route(),false)})
function go(page,update=true,noteId){
  if(!Object.hasOwn(pages,page)) return
  if(active==='organizer' && (page!=='organizer' || !update || currentWorkspace().id)){
    // The editor restores its own URL while saving a draft. On Back or
    // Forward, resume the requested history entry only after a confirmed save.
    const url=location.href,entry=history.state
    const resume=()=>{
      if(active!=='organizer' || $('desk').hidden) return
      if(!update) history.replaceState(entry,'',url)
      go(page,update,noteId)
    }
    if(!window.dispatchEvent(new CustomEvent('luma-leave-note',{cancelable:true,detail:{resume}}))) return false
  }
  dismiss()
  if(page!==active) root.querySelector('.stage').scrollTop=0
  const path=workspacePath(page,noteId)
  if(update && !$('desk').hidden && location.pathname!==path)
    history.pushState(null,'',path)
  active=page
  if(page==='install'){
    const host=$('install-page')
    if(!host.querySelector('.install-grid')){
      host.innerHTML='<div class="luma-skeleton page-load cards-load" role="status" aria-label="Loading downloads"></div>'
      import('/install-page.js')
        .then(async({installPage,styles})=>{
          await sheets(document,styles)
          installPage(host,{pool:()=>go('machines')})
        })
        .catch(()=>{host.textContent='Could not load the installer. Reload Luma to try again.'})
    }
  }
  $('page').textContent=pages[page]
  document.title=page==='chat'?'Luma':'Luma · '+pages[page]
  for(const panel of panels) panel.hidden=panel.dataset.page!==page
  if(page==='overview'){
    numbers?.renew()
    displayOverview()
  }
  selectSidebarPage(nativePages[page])
  root.dispatchEvent(new CustomEvent('workspacepage',{detail:page}))
}
function link(open=true){
  if(open && $('live-assist')?.hasChildNodes()) return go('chat')
  dismiss()
  $('connect').hidden=!open
  $('back-desk').hidden=!open || $('desk').hidden
  if(open){
    $('connect').scrollTop=0
    $('connect-title').focus({preventScroll:true})
  }else if(active==='settings') $('link-pool').focus()
}
$('sidebar-toggle').onclick=()=>sidebar(root.classList.contains('compact'))
$('sidebar-close').onclick=root.querySelector('.veil').onclick=()=>{
  sidebar(false)
  $('sidebar-toggle').focus()
}
sidebar(!compact.matches)
compact.addEventListener('change',()=>sidebar(!compact.matches))
for(const item of root.querySelectorAll('[data-nav]')) item.addEventListener('click',()=>go(item.dataset.nav))
$('link-pool').onclick=()=>link()
$('back-desk').onclick=()=>link(false)
$('new-chat').addEventListener('click',()=>go('chat'))
document.addEventListener('keydown',event=>{
  if(document.querySelector('dialog[open]')) return
  const expanded=$('live-assist')?.classList.contains('expanded')
  if(expanded){
    if(event.key==='Tab'){
      const controls=[...$('live-assist').querySelectorAll('button:enabled:not([tabindex="-1"]),select:enabled,#live-frame[tabindex="0"]')]
        .filter(el=>el.getClientRects().length)
      const first=controls[0],last=controls[controls.length-1]
      if(!$('live-assist').contains(document.activeElement) || document.activeElement===(event.shiftKey?first:last)){
        event.preventDefault()
        const next=event.shiftKey?last:first
        next?.focus()
      }
    }
    return
  }
  if(event.key==='Escape'){
    if(!$('account-panel').hidden){
      account(false)
      $('account-button').focus()
    }else if(!$('back-desk').hidden) link(false)
    else if(compact.matches && !root.classList.contains('compact')) $('sidebar-close').click()
  }
  if($('desk').hidden || !$('connect').hidden || event.repeat || event.isComposing) return
  if((event.metaKey || event.ctrlKey) && event.key.toLowerCase()==='k'){
    event.preventDefault()
    $('new-chat').click()
  }
})

const mapHost=root.querySelector('[data-constellation]')
function showMap(state){
  if(active==='machines') chartView(mapHost,state)
}
function resources(state){
  showMap(state)
  const devices=(state.devices||[]).filter(d=>d.platform!=='web')
  const online=devices.filter(d=>d.online).length
  $('machine-summary').textContent=online+' of '+devices.length+' online'
  $('pending-count').textContent=state.jobs?.filter(job=>job.status==='pending').length || ''
  const cards=$('machines').querySelectorAll('article')
  const key=JSON.stringify(devices.map(d=>[d.id,d.name,d.shared,d.accountName,d.platform,d.online,d.capabilities]))
  const list=[]
  devices.forEach((device,index)=>{
    const row=state.pool?.machines?.find(m=>m.id===device.id)
    const summary=cards[index]?.querySelector('p')
    if(summary && row?.usage){
      const meters=el('div',null,'capacity')
      for(const [key,title] of Object.entries({cpu:'CPU',memory:'Memory',disk:'Storage'})){
        const value=row.usage[key]
        const label=el('label',title)
        if(!Number.isFinite(value)){
          label.append(el('strong','—'))
          label.setAttribute('aria-label',title+' unavailable')
          meters.append(label)
          continue
        }
        const bar=el('progress')
        bar.max=100
        bar.value=value
        bar.setAttribute('aria-label',title+' used')
        if(row.pressure?.includes(key)) bar.className='high'
        label.append(el('strong',Math.round(value)+'%'),bar)
        meters.append(label)
      }
      if(meters.childElementCount) summary.replaceWith(meters)
    }
    if(deviceKey===key) return
    const button=sidebarMachine(device)
    button.onclick=()=>go('machines')
    list.push(button)
  })
  if(deviceKey!==key){
    deviceKey=key
    $('device-list').replaceChildren(...list)
  }
}

function render(state,{name}={}){
  const first=String(name||'').trim().split(/\s/)[0]
  const hour=new Date().getHours()
  const greeting=hour<12?'Good morning':hour<18?'Good afternoon':'Good evening'
  $('greeting').textContent=greeting+(first && !first.includes('@')?', '+first:'')
  overviewState=state
  overviewName=name
  displayOverview()
  resources(state)
}
function reset(){
  chartView(null)
  dismiss()
  $('back-desk').hidden=true
  $('greeting').textContent='Hello'
  deviceKey=''
  overview=overviewState=overviewName=undefined
  $('overview')?.replaceChildren()
  for(const key of ['device-list','machine-summary','pending-count']) $(key).replaceChildren()
  go('chat',false)
}
function count(next){
  numbers=next
}
export const view={go,link,render,reset,route,showMap,count,recount:displayOverview,updates:call=>account.updates(call)}
