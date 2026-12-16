// Presentation only. The workspace controller owns account, pool and chat state.
import {referenceReceipt} from '/workflows.js'
import {chartView,workspaceHome,chatLibrary,mountSidebar,sidebarMachine,chatMachine,selectSidebarPage,titles,workspaceRoutes,bindAccountMenu} from '/sidebar.js'
import {aliases} from '/workspace-routes.js'
import glyphs from '/icons.js'
import {usageChart} from '/usage-chart.js'
import {renderRich} from '/chat-rich.js'
import {sessionSearch} from '/usage-search.js'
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
const clearQuietFocus=()=>document.activeElement?.removeAttribute('data-quiet-focus')
document.addEventListener('focusout',({target})=>target.removeAttribute('data-quiet-focus'),true)
document.addEventListener('keydown',e=>{
  if(e.key==='Tab' || e.key==='Escape' ||
      (!e.target?.closest?.('textarea,input,[contenteditable=plaintext-only]') && /^(Enter|Arrow|Home|End|Page)/.test(e.key))) clearQuietFocus()
},true)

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
const nativeLink=$('open-desktop')
const windows=/Windows NT/i.test(navigator.userAgent)
const mac=/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints<2
function appLink(page){
  const supported=(mac || windows && !['overview','advanced','workflows','activity','install'].includes(page)) &&
    !navigator.userAgentData?.mobile && !/\bMobile\b/i.test(navigator.userAgent)
  nativeLink.hidden=!supported
  if(supported) nativeLink.href='luma://open/'+nativePages[page]
  else nativeLink.removeAttribute('href')
}
const panels=[...root.querySelectorAll('[data-page]')]
let active='chat',selectedChat,usageKey='',deviceKey='',chatKey='',recentKey=''
let library,libraryRows,openThread,overview,overviewState,overviewName
function displayOverview(){
  if(active!=='overview' || !overviewState || !$('overview')) return
  overview??=workspaceHome($('overview'),{
    go:page=>go(({notes:'organizer',pool:'machines'})[page]||page),
    create:()=>$('new-chat').click(),
    openChat:id=>openThread?.(id)
  })
  overview({state:overviewState,name:overviewName,chats:libraryRows,
    devices:overviewState.devices.filter(d=>d.platform!=='web')})
}
$('workspace-home')?.addEventListener('click',event=>{
  if(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  event.preventDefault()
  go('overview')
})
function displayLibrary(){
  if(active!=='chats' || !$('chat-library')) return
  library??=chatLibrary($('chat-library'),{open:id=>openThread?.(id),create:()=>$('new-chat').click()})
  if(libraryRows) library(libraryRows)
}
function recent(threads,turns,chatId,showChat,paused,waiting=new Map(),review){
  libraryRows=threads.map(({id,title,time})=>{
    const turn=turns.get(id)
    return {id,title,time:turn?.updatedAt||time,mode:turn?.agent?'Agent':turn?'Chat':'',input:waiting.get(id)?.label,
      phase:paused.has(id)?'paused':turn?.state||(!time?'draft':'')}
  })
  openThread=id=>{
    if(!libraryRows.some(row=>row.id===id)) return
    const input=waiting.get(id)
    if(input) return review(input)
    showChat(id)
  }
  displayLibrary()
  displayOverview()
  const list=$('recent-chats')
  const items=threads.map(({id,title})=>[id,title||'Untitled chat',['running','waiting','queued'].includes(turns.get(id)?.state),paused.has(id),waiting.get(id)])
  if(waiting.size) items.sort((a,b)=>Number(!!b[4])-Number(!!a[4]))
  const key=JSON.stringify([chatId,items])
  if(key===recentKey) return
  recentKey=key
  const existing=new Map(Array.from(list.children,node=>[node.dataset.chat,node]))
  const focused=list.contains(document.activeElement)?document.activeElement:null
  items.forEach(([id,title,busy,onHold,input],index)=>{
    const item=existing.get(id)||el('button')
    existing.delete(id)
    if(!item.dataset.chat){
      item.dir='auto'
      item.dataset.chat=id
    }
    item.onclick=input?event=>{event.stopPropagation();review(input)}:()=>{if(id!==chatId || active!=='chat') showChat(id)}
    if(item.title!==title || item.hasAttribute('data-paused')!==onHold || item.dataset.input!==input?.label){
      item.title=title
      item.toggleAttribute('data-paused',onHold)
      if(input) item.dataset.input=input.label
      else delete item.dataset.input
      if(input || onHold) item.replaceChildren(el('span',title,'cut'),el('span',input?.label||'Paused','badge'))
      else item.textContent=title
    }
    item.toggleAttribute('data-running',busy && !input)
    if(input) item.setAttribute('aria-label',title+' · '+input.label+' · Needs your input')
    else if(busy || onHold) item.setAttribute('aria-label',title+(onHold?' · Paused':' · Working'))
    else item.removeAttribute('aria-label')
    if(chatId===id) item.setAttribute('aria-current','page')
    else item.removeAttribute('aria-current')
    if(list.children[index]!==item) list.insertBefore(item,list.children[index]||null)
  })
  for(const stale of existing.values()) stale.remove()
  if(focused && document.activeElement!==focused)
    (focused.isConnected?focused:list.firstElementChild||$('new-chat')).focus({preventScroll:true})
}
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
  root.querySelector('.stage').inert=drawer
  if(drawer) $('sidebar-close').focus()
}
function dismiss(){
  account(false)
  if(compact.matches) sidebar(false)
}
function route(){
  const hash=location.hash.slice(1)
  if(/^organizer\/note\/(new|[a-f0-9-]{36})$/i.test(hash)) return 'organizer'
  return aliases.get(hash)||(Object.hasOwn(pages,hash)?hash:'overview')
}
window.addEventListener('popstate',()=>{if(!$('desk').hidden) go(route(),false)})
function go(page,update=true,noteId){
  if(!Object.hasOwn(pages,page)) return
  if(active==='organizer' && (page!=='organizer' || !update || location.hash.startsWith('#organizer/note/'))){
    if(!window.dispatchEvent(new Event('luma-leave-note',{cancelable:true}))) return false
    if(update && page==='organizer') history.replaceState(null,'',location.pathname+location.search+'#organizer')
  }
  if(active==='chat' && page!=='chat') root.dispatchEvent(new Event('workspaceleavechat'))
  dismiss()
  if(page!==active) root.querySelector('.stage').scrollTop=0
  const note=page==='organizer' && typeof noteId==='string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(noteId)
  if(update && !$('desk').hidden && (note || route()!==page))
    history.pushState(null,'',location.pathname+location.search+(note?'#organizer/note/'+noteId:page==='overview'?'':'#'+page))
  active=page
  appLink(page)
  if(page==='install'){
    const host=$('install-page')
    if(!host.querySelector('.install-grid')){
      host.innerHTML='<div class="luma-skeleton page-load" role="status" aria-label="Loading downloads"></div>'
      import('/install-page.js').then(({installPage})=>installPage(host,{pool:()=>go('machines')}))
        .catch(()=>{host.textContent='Could not load the installer. Reload Luma to try again.'})
    }
  }
  if(page==='chats') displayLibrary()
  else if(library){$('chat-library').replaceChildren();library=null}
  $('page').textContent=pages[page]
  document.title=page==='chat'?'Luma':'Luma · '+pages[page]
  for(const panel of panels) panel.hidden=panel.dataset.page!==page
  if(page==='overview') displayOverview()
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
$('chat-usage').onclick=()=>{
  const current=$('conversation-usage')
  if(active!=='usage' || current.hidden) return
  current.open=true
  current.querySelector('summary').focus({preventScroll:true})
}
$('link-pool').onclick=()=>link()
$('back-desk').onclick=()=>link(false)
$('new-chat').addEventListener('click',()=>go('chat'))
$('recent-chats').addEventListener('click',event=>{if(event.target.closest('button')) go('chat')})
document.addEventListener('keydown',event=>{
  if(document.querySelector('dialog[open]')) return
  const expanded=$('live-assist')?.classList.contains('expanded')
  if(expanded){
    if(event.key==='Tab'){
      const controls=$('live-assist').querySelectorAll('button:enabled,select:enabled')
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
$('text').addEventListener('keydown',event=>{
  if(event.key==='Enter' && !event.shiftKey && !event.isComposing && !compact.matches){
    event.preventDefault()
    if(!event.repeat && !$('send').disabled) $('ask').requestSubmit()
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
  $('machine-count').textContent=online || ''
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
    button.onclick=()=>{
      const target=$('target')
      if(!chatMachine(device) || ![...target.options].some(o=>o.value===device.id && !o.disabled)) return go('machines')
      const prior=selectedChat
      const row=libraryRows?.find(chat=>chat.id===prior)
      const start=row && row.phase!=='draft' && (active!=='chat' ||
        (target.value!==device.id && ['queued','running','waiting'].includes(row.phase)))
      if(go('chat')===false) return
      // Leave a live turn and its steering text on the original machine.
      // Reuse a blank or unsent draft when returning from another page.
      if(start){
        $('new-chat').click()
        if(selectedChat===prior) return
      }
      target.value=device.id
      target.dispatchEvent(new Event('change'))
      $('text').focus({preventScroll:true})
    }
    list.push(button)
  })
  if(deviceKey!==key){
    deviceKey=key
    $('device-list').replaceChildren(...list)
  }
}

const number=value=>(Number(value)||0).toLocaleString()
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:6})
const preciseUSD=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:12})
const dollars=n=>n>0 && n<1e-12?'$'+n.toExponential():preciseUSD.format(n)
const estimatedPrices=row=>Math.max(0,(row?.external||0)-(row?.unpriced||0)-(row?.reportedCosts||0))
function money(row,exact=false){
  if(!Number.isFinite(row?.cost) || (row.unpriced && row.unpriced>=(row.external||0))) return 'Unknown'
  const value=row.cost
  const amount=(estimatedPrices(row)?'~':'')+(exact?dollars(value):value>0 && value<0.000001?'<$0.000001':usd.format(value))
  return amount+(row?.unpriced?' + unknown':'')
}
const estimated=row=>Math.max(0,(row?.calls||0)+(row?.unavailable||0)-(row?.missingUsage||0)-(row?.measured||0))
function tokens(row){
  const n=(row?.input||0)+(row?.output||0)
  if(row?.missingUsage && !n) return 'Unknown'
  return (estimated(row)?'~':'')+number(n)+(row?.missingUsage?' + unknown':'')
}
const count=(value,name)=>number(value)+' '+name+(value===1?'':'s')
const date=(value,full=false)=>{
  const d=new Date(value)
  return Number.isFinite(d.getTime())?d.toLocaleString([],{...(full?{month:'short',day:'numeric'}:{}),hour:'numeric',minute:'2-digit'}):''
}
const part=(row,n)=>row.missingUsage && !n?'Unknown':(estimated(row)?'~':'')+number(n)+(row.missingUsage?' + unknown':'')
const split=row=>[
  part(row,row.input)+' input',part(row,row.output)+' output',
  row.cached && number(row.cached)+' cached input',row.cacheWrite && count(row.cacheWrite,'cache-write token')
].filter(Boolean).join(' · ')
const counts=row=>[
  row.measured && count(row.measured,'call')+' with provider-reported tokens',
  estimated(row) && count(estimated(row),'call')+' with estimated tokens',
  row.missingUsage && count(row.missingUsage,'attempt')+' without full token counts'
].filter(Boolean).join(' · ')||'No model calls'
const costs=row=>[
  row.reportedCosts && Number.isFinite(row.reportedUSD) &&
    'Includes '+dollars(row.reportedUSD)+' reported by the provider for '+count(row.reportedCosts,'call')+'.',
  estimatedPrices(row) && count(estimatedPrices(row),'call')+' priced at your saved rates.',
  row.unpriced && 'Cost unknown for '+count(row.unpriced,'external attempt')+'.'
].filter(Boolean).join(' ')
function usageRow(row,key,title,meta,expanded){
  const item=el('details'),summary=el('summary')
  item.dataset.key=key
  item.open=!!expanded
  const name=el('span',title)
  name.append(el('small',meta))
  const cost=el('span',tokens(row)+' tokens')
  cost.append(el('small',money(row)))
  summary.append(name,cost,icon('down'))
  const detail=[row.models?.length>1?'':row.model,split(row),count(row.calls,'AI call'),number(row.failed)+' failed',
    ((row.ms||0)/1000).toFixed(1)+'s in model calls',counts(row),costs(row)].filter(Boolean)
  item.append(summary,el('p',detail.join(' · ')))
  if(row.models?.length>1) for(const model of row.models){
    const breakdown=el('p')
    breakdown.append(el('strong',model.model),' · '+tokens(model)+' tokens · '+money(model,true),el('small',[split(model),counts(model),costs(model)].filter(Boolean).join(' · ')))
    item.append(breakdown)
  }
  return item
}

let meterChat,meterKey
function receipt(row){
  const facts=el('dl')
  for(const [name,value] of [
    ['Input tokens',part(row,row.input)],['Output tokens',part(row,row.output)],
    ['Model calls',number(row.calls)],['API cost · USD',money(row,true)]
  ]){
    const cell=el('div')
    cell.append(el('dt',name),el('dd',value))
    facts.append(cell)
  }
  const cache=[row.cached && number(row.cached)+' cached',row.cacheWrite && count(row.cacheWrite,'cache-write token')].filter(Boolean)
  const detail=[row.models?.length>1?'':row.model,counts(row),row.failed && count(row.failed,'failed attempt'),
    row.unavailable && number(row.unavailable)+' unavailable',cache.length && 'Included in input · '+cache.join(' · ')].filter(Boolean)
  const children=[facts,el('p',detail.join(' · '))]
  if(costs(row)) children.push(el('p',costs(row)))
  return children
}
// The turn is a separate receipt. Its counters may already be included
// in the conversation, and account totals may include other senders.
function conversation(rows,threads,id,turn,retained){
  const card=$('conversation-usage'),button=$('chat-usage'),body=$('conversation-receipt')
  if(meterChat!==id || !retained) card.open=false
  meterChat=id
  card.hidden=!retained
  if(!retained){
    meterKey=''
    $('chat-meter').textContent=$('usage-title').textContent=$('usage-sum').textContent=''
    button.removeAttribute('title')
    button.removeAttribute('aria-label')
    body.replaceChildren()
    return
  }
  const own=rows.filter(r=>r.id===id && r.here===true && r.category==='Chat')
  const row=own.length===1 && Number.isSafeInteger(own[0].calls)?own[0]:null
  const title=row?sessionSearch([row],threads)[0].title:''
  const latest=turn?.agent?turn.agent.usage:turn?.usage
  const running=['queued','running'].includes(turn?.state)
  const key=JSON.stringify([id,row,title,latest,turn?.state,!!turn?.agent])
  if(key===meterKey) return
  meterKey=key
  const interrupted=['stopped','failed'].includes(turn?.state)
  const waiting=!row?.calls && !row?.failed && (running || (row && latest?.calls))
  const empty=interrupted?'No completed calls recorded':'No model calls'
  const summary=waiting?'Waiting for usage…':!row?'Usage unavailable':
    !row.calls && !row.failed?empty:tokens(row)+' tokens · '+money(row)
  const meter='Chat · '+summary
  $('chat-meter').textContent=meter
  button.title=['View usage for this conversation',row && count(row.requests,'request'),
    row && count(row.calls,'model call'),row && counts(row),summary].filter(Boolean).join(' · ')
  button.setAttribute('aria-label',meter+' · View conversation usage')
  $('usage-title').textContent=title
  $('usage-sum').textContent=summary
  body.replaceChildren()
  if(row && !waiting && (row.calls || row.failed)){
    body.append(...receipt(row))
    if(row.models?.length>1){
      for(const model of row.models){
        const line=el('p',null,'usage-model')
        line.append(el('strong',model.model),' · '+tokens(model)+' tokens · '+money(model,true),
          el('small',[split(model),counts(model),costs(model)].filter(Boolean).join(' · ')))
        body.append(line)
      }
    }
  }else body.append(el('p',waiting?'Totals refresh as calls finish.':row?
    'No completed model calls were recorded for this conversation.':'No conversation total is available in recent usage.'))
  if(Number.isSafeInteger(latest?.calls) && latest.calls>=0){
    body.append(el('strong',turn.agent?'Latest Agent run':'Latest Chat turn'))
    if(latest.calls || latest.failed || latest.missingUsage) body.append(...receipt(latest))
    else body.append(el('p',running?'Waiting for model usage…':empty))
  }
  if(estimated(row) || estimatedPrices(row) || estimated(latest) || estimatedPrices(latest))
    body.append(el('p','~ marks estimates. Provider bills may differ.'))
}

let sessionPanel
function recentSessions(){
  const panel=el('section',null,'usage-sessions'),header=el('div',null,'row')
  const matches=el('small'),field=el('div',null,'usage-search'),input=el('input')
  const clear=el('button','Clear','quiet'),log=el('div',null,'usage-log'),empty=el('p')
  matches.setAttribute('role','status')
  matches.setAttribute('aria-atomic','true')
  header.append(el('h2','Recent sessions'),matches)
  input.type='search'
  input.maxLength=180
  input.spellcheck=false
  input.autocomplete='off'
  input.placeholder='Search titles or models'
  input.setAttribute('aria-label','Search sessions')
  clear.type='button'
  field.append(icon('search'),input,clear)
  panel.append(header,field,log,empty)
  $('usage').append(panel)
  let signature,entries=[]
  function filter(){
    let shown=0
    for(const {match,item} of entries){
      const visible=match(input.value)
      if(item.hidden===visible) item.hidden=!visible
      if(visible) shown++
    }
    const status=number(shown)+' of '+count(entries.length,'session')
    if(matches.textContent!==status) matches.textContent=status
    clear.disabled=!input.value
    log.hidden=!shown
    empty.hidden=!!shown
    empty.textContent=entries.length?'No sessions match this search.':'Send a message to see your first session here.'
  }
  input.oninput=filter
  clear.onclick=()=>{input.value='';filter();input.focus()}
  return (rows,threads,chatId,open)=>{
    const key=JSON.stringify([rows,chatId,threads.map(t=>[t.id,t.title])])
    if(key===signature) return
    signature=key
    const old=new Map(entries.map(entry=>[entry.key,entry]))
    const focus=log.contains(document.activeElement)?document.activeElement:null
    const current=focus?.closest('details')?.dataset.key
    entries=sessionSearch(rows,threads).map(({row,key,title,match},index)=>{
      const prior=old.get(key)
      old.delete(key)
      const active=title && row.id===chatId
      const stamp=JSON.stringify([row,title,active])
      let item=prior?.item
      if(prior?.stamp!==stamp){
        const category=row.category||'Session'
        const meta=[active?'Current chat':row.here===true?'Here':'Another device',title && !active && category,
          row.model,date(row.updatedAt,true),count(row.requests,'request')].filter(Boolean).join(' · ')
        item=usageRow(row,key,title||category,meta,item?.open)
        if(title){
          const button=el('button','Open chat','minor')
          button.type='button'
          button.onclick=()=>{if(item.isConnected && !item.hidden && item.open) open(row.id)}
          item.append(button)
        }
        prior?.item.replaceWith(item)
      }
      if(log.children[index]!==item) log.insertBefore(item,log.children[index]||null)
      return {key,stamp,item,match}
    })
    for(const entry of old.values()) entry.item.remove()
    filter()
    if(focus && focus!==document.activeElement){
      const row=entries.find(entry=>entry.key===current)?.item
      const same=row && !row.hidden && (row.querySelector(focus.localName)||row.querySelector('summary'))
      ;(same||input).focus({preventScroll:true})
    }
  }
}
function sessions(rows=[],threads,chatId,open,turn,retained=threads.some(t=>t.id===chatId)){
  conversation(rows,threads,chatId,turn,retained)
  sessionPanel??=recentSessions()
  sessionPanel(rows,threads,chatId,open)
}
function usage(metrics={}){
  const signature=JSON.stringify(metrics)
  if(signature===usageKey) return
  usageKey=signature
  const {total}=metrics||{}
  const area=$('usage')
  if(!total){
    area.querySelector('.stats')?.remove()
    area.querySelector('.usage-chart')?.nextElementSibling?.remove()
    area.querySelector('.usage-chart')?.remove()
    if(!area.querySelector('.usage-empty')) area.prepend(el('p','Account usage is unavailable.','usage-empty'))
    return
  }
  area.querySelector('.usage-empty')?.remove()
  const stats=el('div',null,'stats')
  for(const [value,label] of [[tokens(total),'AI tokens'],[number(total.calls),'Model calls'],[money(total),'API cost · USD']]){
    const stat=el('div',null,'stat')
    stat.append(el('strong',value),label)
    stats.append(stat)
  }
  const info=el('div',null,'usage-info')
  info.append(el('strong',count(total.requests,'request')+' · '+split(total)),el('p',counts(total)))
  if(costs(total)) info.append(el('p',costs(total)))
  info.append(el('p','~ marks estimates. Missing token counts are estimated from message size when a reply is available. Local commands and on-device models have no API charge.'))
  if(total.external) info.append(el('p','Cache rates default to the input price. Provider bills may differ.'))
  // Keep the interactive chart mounted, including its focused day or
  // selector, while chat and all-time totals refresh around it.
  let chart=area.querySelector('.usage-chart')
  if(!chart){
    chart=el('div',null,'usage-chart')
    area.prepend(stats,chart,el('div'))
  }else area.firstElementChild.replaceWith(stats)
  usageChart(chart,metrics?.timeline)
  const history=chart.nextElementSibling
  const expanded=new Set([...history.querySelectorAll('details[open]')].map(row=>row.dataset.key))
  history.replaceChildren(info)
  if(total.models?.length){
    const models=el('div',null,'usage-log')
    for(const model of total.models){
      const key='model-'+model.provider+'-'+model.model
      models.append(usageRow(model,key,model.model,count(model.calls,'AI call')+' · '+split(model),expanded.has(key)))
    }
    history.append(el('h2','By model · All time'),models)
  }
}

function caption({target,time}){
  return [target,time && date(time)].filter(Boolean).join(' · ')
}
function chat(messages=[]){
  // Compare the source and caption, never rendered text with code controls.
  const key=JSON.stringify(messages.map(m=>[m.role,m.text,!!m.jobId,m.target,m.time]))
  if(key===chatKey) return
  chatKey=key
  const thread=$('chat'),log=$('transcript')
  const nearBottom=thread.scrollHeight-thread.scrollTop-thread.clientHeight<90 || !log.childElementCount
  $('welcome').hidden=messages.length>0
  log.replaceChildren(...messages.map(({role,text,time,target,jobId})=>{
    const user=role==='user'
    const block=el('div',null,'message '+(user?'user':'assistant'))
    const content=el('div')
    if(!user){
      const image=el('img')
      image.src='/orb.webp'
      image.alt=''
      block.append(image)
    }
    const body=el('div',null,'body')
    if(role==='assistant' && !jobId) renderRich(body,text)
    else body.textContent=text
    if(user) referenceReceipt(body)
    content.append(el('span',user?'You':'Luma','sr-only'),body)
    const meta=caption({target,time})
    if(meta) content.append(el('small',meta))
    block.append(content)
    return block
  }))
  if(!messages.length) thread.scrollTop=0
  else if(nearBottom) thread.scrollTop=thread.scrollHeight
}

function render(state,{name,chatId}={}){
  const first=String(name||'').trim().split(/\s/)[0]
  const hour=new Date().getHours()
  const greeting=hour<12?'Good morning':hour<18?'Good afternoon':'Good evening'
  $('greeting').textContent=greeting+(first && !first.includes('@')?', '+first:'')
  overviewState=state
  overviewName=name
  displayOverview()
  resources(state)
  usage(state.metrics)
  if(selectedChat!==chatId){
    selectedChat=chatId
    $('chat').scrollTop=$('transcript').childElementCount ? $('chat').scrollHeight : 0
  }
}
function reset(){
  chartView(null)
  dismiss()
  $('back-desk').hidden=true
  $('greeting').textContent='Hello'
  usageKey=deviceKey=chatKey=recentKey=''
  overview=overviewState=overviewName=undefined
  $('overview')?.replaceChildren()
  libraryRows=undefined
  openThread=library=null
  $('chat-library')?.replaceChildren()
  sessionPanel=null
  conversation([],[],null,null,false)
  $('usage-sync').hidden=true
  selectedChat=undefined
  for(const key of ['device-list','usage','chat-meter','machine-summary','machine-count','pending-count']) $(key).replaceChildren()
  chat([])
  go('chat',false)
}
export const view={go,link,chat,recent,sessions,render,reset,route,showMap}
