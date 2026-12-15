// Invoke the same controls as a pointer, so draft, dialog, and handoff
// protections apply equally to native menu shortcuts and browser shortcuts.
const rail=document.querySelector('#rail, #app > aside')
if(rail){
  const apple=/Mac|iPhone|iPad/.test(navigator.platform)
  const portal=rail.id==='rail'
  const items=[...rail.querySelectorAll('nav button:is([data-do],[data-nav]):not([data-do=new])')]
  const shortcuts=new Map(items.map((el,i)=>[String(i+1),el]))
  const find=key=>rail.querySelector(`[data-nav="${key}"],[data-do="${key}"]`)
  shortcuts.set('0',find('usage'))
  shortcuts.set(',',find('settings'))
  const fresh=rail.querySelector('#new-chat,[data-do=new]')
  if(fresh) fresh.setAttribute('aria-keyshortcuts','Meta+K Control+K')
  for(const [key,el] of shortcuts){
    if(!el) continue
    if(key==='10'){
      el.setAttribute('aria-keyshortcuts','Meta+Shift+9 Control+Shift+9')
      el.dataset.hotkey=apple?'⇧⌘9':'Ctrl Shift 9'
      el.title=el.textContent.trim()+' · '+el.dataset.hotkey
      continue
    }
    el.setAttribute('aria-keyshortcuts','Meta+'+key+' Control+'+key+' Alt+Shift+'+key)
    el.dataset.hotkey=(apple?'⌘':'Ctrl ')+key
    el.title=el.textContent.trim()+' · '+el.dataset.hotkey+' · '+(apple?'⌥⇧':'Alt + Shift + ')+key
  }
  function jump(key){
    const button=shortcuts.get(key)
    if(!button || button.disabled || button.hidden || document.querySelector('dialog[open]') ||
       (portal?document.querySelector('#desk')?.hidden || !document.querySelector('#connect')?.hidden:
        rail.closest('[hidden]'))) return false
    button.click()
    return true
  }
  document.addEventListener('keydown',e=>{
    if(e.target.closest?.('.session-view') || e.isComposing || e.defaultPrevented || e.getModifierState('AltGraph')) return
    if(e.shiftKey && !e.altKey && e.metaKey!==e.ctrlKey && e.code==='Digit9' && shortcuts.has('10')){
      if(e.repeat || jump('10')){e.preventDefault();e.stopPropagation()}
      return
    }
    const backup=e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey
    if(!backup && (e.shiftKey || e.altKey || e.metaKey===e.ctrlKey)) return
    const digit=/^(?:Digit|Numpad)([0-9])$/.exec(e.code)?.[1]
    const key=digit || (e.code==='Comma'?',':e.key)
    if(!shortcuts.has(key)) return
    if(e.repeat || jump(key)){
      e.preventDefault()
      e.stopPropagation()
    }
  },true)
  // The Mac menu can receive Command + number before the WebKit page.
  window.addEventListener('lumaSidebar',event=>jump(String(event.detail)))
}

const clock=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
const fold=text=>text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
const categories=[['all','All'],['busy','Running'],['attention','Needs you'],['paused','Paused']]
function state(row){
  if(row.input || row.phase==='review') return ['attention',row.input || 'Needs you']
  if(row.phase==='paused') return ['paused','Paused']
  if(['running','queued','checking','sending','waiting'].includes(row.phase))
    return ['busy',row.phase==='queued'?'Queued':row.phase==='waiting'?'Waiting':'Running']
  return ['idle',({failed:'Failed',stopped:'Stopped',draft:'Draft',complete:'Complete',done:'Complete'})[row.phase]||'']
}

// Only retained chats from the current client are indexed. Titles, status
// and dates come from the normal dashboard sync. No transcript requests.
export function chatLibrary(host,{open,create}){
  host.innerHTML=`<div class="cl-top"><h2>Chats</h2><button type="button" class="cl-new"><span aria-hidden="true">＋</span> New chat</button></div>
    <input type="search" class="cl-search" aria-label="Search chats" placeholder="Search chat titles" autocomplete="off" maxlength="180">
    <div class="cl-bar"><div role="group" aria-label="Filter chats"></div><span class="cl-result" role="status"></span></div>
    <ul class="cl-list" aria-label="Conversations"></ul><p class="cl-empty"></p>`
  host.classList.add('chat-library')
  const find=q=>host.querySelector(q)
  const search=find('input'),group=find('[role=group]'),result=find('[role=status]'),list=find('ul'),empty=find('.cl-empty')
  let entries=[],selected='all',stamp='',nodes=new Map()
  find('.cl-new').onclick=create
  function filter(){
    const terms=fold(search.value.trim()).split(/\s+/)
    let matched=0
    for(const {node,category,index} of entries){
      const show=(selected==='all'||selected===category) && terms.every(word=>index.includes(word))
      if(node.hidden===show) node.hidden=!show
      if(show) matched++
    }
    const summary=matched+' of '+entries.length
    if(result.textContent!==summary) result.textContent=summary
    list.hidden=!matched
    empty.hidden=!!matched
    if(!matched) empty.textContent=entries.length?'No chats match. Try another filter or search.':'Start a chat to see it here.'
  }
  for(const [key,label] of categories){
    const tab=document.createElement('button')
    tab.type='button'
    tab.textContent=label
    tab.setAttribute('aria-pressed',String(key===selected))
    tab.onclick=()=>{
      selected=key
      for(const b of group.children) b.setAttribute('aria-pressed',String(tab===b))
      filter()
    }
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
  return rows=>{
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
        node.innerHTML='<button type="button"><span class="cl-info"><bdi></bdi><small></small></span><span class="cl-state"></span><span aria-hidden="true">›</span></button>'
      }
      const action=node.firstElementChild
      const [category,label]=state(row)
      const title=row.title||'Untitled chat'
      const when=new Date(row.time||NaN)
      const detail=[row.mode,Number.isFinite(+when)?clock.format(when):''].filter(Boolean).join(' · ')
      const info=action.firstElementChild
      action.onclick=()=>open(row.id)
      action.dataset.state=category
      if(info.firstChild.textContent!==title) info.firstChild.textContent=title
      if(info.lastChild.textContent!==detail) info.lastChild.textContent=detail
      if(action.children[1].textContent!==label) action.children[1].textContent=label
      const before=list.children[entries.length]||null
      if(before!==node) list.insertBefore(node,before)
      next.set(row.id,node)
      entries.push({node,category,index:fold(title)})
    }
    for(const [id,node] of nodes) if(!next.has(id)) node.remove()
    nodes=next
    filter()
    if(focused && keep!==document.activeElement)
      (keep.isConnected && !keep.closest('[hidden]')?keep:search).focus({preventScroll:true})
  }
}
