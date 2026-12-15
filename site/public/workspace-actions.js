// Quick actions fill the normal composer. Only the user can send the request.
const $=id=>document.getElementById(id)
const el=(tag,cls,...items)=>{
  const node=document.createElement(tag)
  if(cls) node.className=cls
  node.append(...items)
  return node
}
const paths={
  conversation:'M4 17a9 9 0 1 1 6 4l-7 1zM8 10h8m-8 4h5',
  goal:'M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M12 12 21 3h-4m4 0v4',
  calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M8 3v4m8-4v4M3 11h18',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  close:'M6 6l12 12M6 18 18 6',
  arrow:'M6 18 18 6H7m11 0v11',
  machine:'M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M12 17v4M8 21h8',
  timer:'M20 14a8 8 0 1 1-16 0 8 8 0 1 1 16 0M10 2h4M12 10v4M18 7l2-2',
  note:'M4 4h16v10l-6 6H4zM14 20v-6h6M8 9h7',
  app:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M3 9h18M7 6.5h.1m3 0h.1',
  globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2Q3 12 12 22 21 12 12 2',
  clipboard:'M8 5H6q-2 0-2 2v12q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-2M8 3h8v4H8zM8 12h8m-8 4h5',
  maps:'M19 10q0 5-7 12-7-7-7-12a7 7 0 1 1 14 0M14 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  window:'M3 4h18v16H3zM12 4v16',
  volume:'M3 9h4l6-5v16l-6-5H3zM16 9q3 3 0 6M19 6q6 6 0 12',
  shortcut:'M12 2 2 8l10 6 10-6zM2 12l10 6 10-6M2 16l10 6 10-6',
  reminder:'M5 5h14v16H5zM9 2v5m6-5v5m-6 7 2 2 4-5',
  resources:'M4 20V10m5 10V4m6 16v-7m5 7V7',
  tmux:'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  page:'M3 4h18v16H3zM9 4v16M3 9h6'
}
function icon(name){
  const ns='http://www.w3.org/2000/svg'
  const node=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
  node.setAttribute('viewBox','0 0 24 24')
  node.setAttribute('aria-hidden','true')
  path.setAttribute('d',paths[name])
  node.append(path)
  return node
}
function button(title,handler,cls='minor'){
  const item=el('button',cls,title)
  item.type='button'
  item.onclick=handler
  return item
}
const commands=[
  ['timer','Set a timer','25 minute countdown','Set a 25 minute timer','timer','violet'],
  ['note','Save a note','Write a quick thought','Note: ','note','amber'],
  ['launch','Open an app','Add an installed app name','Open ','app','mint'],
  ['open_url','Open a link','Add an HTTPS address','Open https://','globe','blue'],
  ['maps','Search Maps','Find a place or address','Map ','maps','amber'],
  ['clipboard','Copy text','Write to the clipboard','Copy to clipboard: ','clipboard','blue'],
  ['volume','Set volume','Change the output level','Set volume to 35%','volume','violet'],
  ['window','Tile a window','Left, right, center or maximize','Tile window left','window','blue'],
  ['browse','Choose a browser','Add a browser name and website','Open ','globe','mint'],
  ['shortcut','Run a Shortcut','Use an Apple Shortcut by name','Run shortcut ','shortcut','blue'],
  ['reminder','Add a reminder','Create an undated reminder','Remind me to ','reminder','violet']
]
const pages=[
  ['chat','Companion','Go to your conversation'],
  ['machines','Machine pool','Machines, capacity and resources'],
  ['goals','Goals','Create a plan or review results'],
  ['schedules','Schedules','Set up recurring tasks'],
  ['activity','Activity','Requests, approvals and recent results'],
  ['clips','Clipboard history','Shared files, images and text'],
  ['organizer','Notes & timers','Saved on the coordinator'],
  ['usage','Usage','Model calls, tokens and costs'],
  ['advanced','Advanced','Session checks and supervised terminal access'],
  ['settings','Settings','Account, permissions and saved destinations']
]
const normalize=value=>value.toLocaleLowerCase().normalize('NFKD').replace(/\p{M}/gu,'').trim()
const nameOf=d=>(d.shared?d.accountName+' · ':'')+d.name
const names=list=>Array.isArray(list)?[...new Set(list.filter(name=>typeof name==='string' && name.trim() && name.length<=180 &&
  !/[\\/\p{C}]/u.test(name) && !/\s+(?:then|and (?:open|launch|start|set|move|note|wait|copy))\s+/i.test(name)))].slice(0,300):[]

// Search only work already available to the selected browser pairing. Search
// text and snippets stay in this dialog and never become relay requests.
const categories=[
  ['chat','Chats','conversation','mint'],
  ['goal','Goals','goal','violet'],
  ['schedule','Schedules','calendar','blue']
]
const excerpt=(text,length=78)=>{
  const line=String(text??'').replace(/\s+/g,' ').trim()
  return line.length>length?line.slice(0,length-1).toWellFormed().trimEnd()+'…':line
}
function workResults(state,history,scope,query){
  if(!state?.self || !query && !scope) return []
  const rows=[]
  const words=query.split(/\s+/).filter(Boolean)
  const rank=body=>{
    if(!query) return 1
    const value=normalize(body)
    if(value===query) return 4
    if(value.startsWith(query)) return 3
    return words.every(w=>value.includes(w))?2:0
  }
  for(const [kind,group,symbol,tone] of categories){
    if(scope && scope!==kind) continue
    const results=[]
    const found=(id,title,detail,score)=>results.push({
      id,kind,group,symbol,tone,title:excerpt(title),detail:excerpt(detail,106),score
    })
    if(kind==='chat'){
      if(!history) continue
      for(const {id,title} of history.list()){
        const score=rank(title)
        if(score){found(id,title||'Untitled chat','Open conversation',score);continue}
        const matches=history.messages(id)
        const hit=matches.findLast(m=>rank(m.text))
        if(hit) found(id,title||'Untitled chat',(hit.role==='assistant'?'Luma':'You')+' · '+hit.text,1)
      }
    }else if(kind==='goal'){
      for(const g of state.goals||[]){
        if(g.owner!==state.self || g.scheduleId && ['complete','cancelled'].includes(g.state)) continue
        const name=g.scheduleName||g.brief
        const score=rank(name)||rank([g.brief,...(g.steps||[]).map(s=>s.title)].join(' ')) && 1
        if(!score) continue
        const label=({active:'In progress',planned:'Plan',blocked:'Needs attention',review:'Ready for review',complete:'Complete',cancelled:'Stopped'})[g.state]
        found(g.id,name,[label,g.steps?.[g.index]?.title||g.brief].filter(Boolean).join(' · '),score)
      }
    }else{
      for(const s of state.schedules||[]){
        if(s.owner!==state.self) continue
        const score=rank(s.name)||rank((s.template?.steps||[]).map(t=>t.title).join(' ')) && 1
        if(!score) continue
        const label=({active:'Active',paused:'Paused',finished:'No future runs'})[s.status]
        const cadence=s.cadence==='interval'?'Every '+s.minutes+' min':s.cadence
        found(s.id,s.name,[label,cadence,s.timeZone].filter(Boolean).join(' · '),score)
      }
    }
    results.sort((a,b)=>b.score-a.score)
    rows.push(...results.slice(0,scope?40:5))
  }
  return rows
}

export function quickActions({task,run,go,status,history,visit,catalogRead}){
  const desk=$('desk'),target=$('target'),draft=$('text')
  const dialog=el('dialog','qa-dialog')
  dialog.id='quick-actions'
  const heading=el('h2','','Quick actions')
  heading.id='qa-title'
  dialog.setAttribute('aria-labelledby',heading.id)
  const close=button(icon('close'),dismiss,'icon')
  close.setAttribute('aria-label','Close quick actions')
  const picker=el('select')
  picker.id='action-machine'
  picker.setAttribute('aria-label','Choose a machine')
  const machine=el('label','qa-machine',icon('machine'),picker)
  const input=el('input')
  input.id='action-search'
  input.type='text'
  input.autocomplete='off'
  input.spellcheck=false
  input.maxLength=160
  input.placeholder=visit?'Search actions, apps and your work…':'Search actions, apps and pages…'
  input.setAttribute('role','combobox')
  input.setAttribute('aria-label','Search quick actions')
  input.setAttribute('aria-autocomplete','list')
  input.setAttribute('aria-expanded','true')
  input.setAttribute('aria-controls','action-list')
  const list=el('div','qa-list')
  list.id='action-list'
  list.setAttribute('role','listbox')
  list.setAttribute('aria-label','Matching actions')
  const info=el('div','qa-info')
  info.setAttribute('role','status')
  const empty=el('p','qa-empty','No matches. Try a shorter search or choose a different machine.')
  const search=el('div','qa-search',icon('search'),input)
  const keys=el('span','qa-keys',el('kbd','','↑ ↓'),' Move ',el('kbd','','↵'),' Choose')
  keys.setAttribute('aria-hidden','true')
  const footer=el('div','qa-footer',el('small','','Review in chat before sending.'),keys)
  let scope='',shown=''
  const filters=el('div','qa-filters')
  filters.setAttribute('role','group')
  filters.setAttribute('aria-label','Filter results')
  filters.hidden=!visit
  const setScope=value=>{
    scope=value
    for(const chip of filters.children) chip.setAttribute('aria-pressed',String(chip.dataset.scope===scope))
    machine.hidden=!!scope
    footer.firstChild.textContent=scope?'Searches this pool on this device.':'Review in chat before sending.'
    empty.textContent=scope?'No matches here. Try another search.':'No matches. Try a shorter search or choose a different machine.'
    if(scope) clearTimeout(loadTimer)
    else if(dialog.open && canList(device()) && !catalog && !catalogState) loadTimer=setTimeout(load,100)
  }
  if(visit) for(const [value,title] of [['','All'],...categories]){
    const chip=button(title,()=>{setScope(value);paint();input.focus()},'qa-filter')
    chip.dataset.scope=value
    filters.append(chip)
  }
  const panel=el('div','qa-panel',el('div','qa-top',heading,machine,close),search,filters,info,list,empty,footer)
  const conflict=el('div','qa-conflict')
  conflict.hidden=true
  dialog.append(panel,conflict)
  desk.append(dialog)
  $('command-palette')?.setAttribute('aria-keyshortcuts','Meta+/ Control+/')

  let state,machines=[],items=[],selected=0,generation=0,loadTimer,catalog,catalogState='',signature=''
  const device=()=>machines.find(d=>d.id===picker.value)
  const own=d=>d?.shared===false && !!state?.account?.id && d.accountId===state.account.id
  const allowed=(d,key)=>d?.capabilities.includes(key) &&
    !state.destinations?.some(pin=>pin.action===key && pin.target!==d.id)
  const canList=d=>own(d) && (allowed(d,'launch')||allowed(d,'browse'))
  const available=id=>[...target.options].some(o=>o.value===id && !o.disabled)
  function clearCatalog(){
    clearTimeout(loadTimer)
    generation++
    catalog=null
    catalogState=''
  }
  function purge(){
    clearCatalog()
    shown=''
    setScope('')
    input.value=''
    picker.replaceChildren()
    info.replaceChildren()
    list.replaceChildren()
    conflict.replaceChildren()
    conflict.hidden=true
    panel.hidden=false
    input.removeAttribute('aria-activedescendant')
    items=[]
    selected=0
  }
  function dismiss(){
    if(dialog.open) dialog.close()
    purge()
  }
  dialog.addEventListener('close',()=>{if(!dialog.open) purge()})

  function switchTarget(id){
    if(!available(id) || !machines.some(d=>d.id===id)) return false
    if(target.value!==id){
      target.value=id
      target.dispatchEvent(new Event('change',{bubbles:true}))
    }
    return target.value===id
  }
  function focusChat(){
    dismiss()
    go('chat')
    draft.focus()
  }
  function fill(command,id){
    if(!switchTarget(id)) return unavailable()
    const next=draft.value+(draft.value && !draft.value.endsWith('\n')?'\n':'')+command
    if(draft.maxLength>=0 && next.length>draft.maxLength){
      info.textContent='Shorten your current draft before adding this action.'
      return
    }
    draft.value=next
    draft.dispatchEvent(new Event('input',{bubbles:true}))
    focusChat()
    draft.setSelectionRange(next.length,next.length)
    status('Ready to review in chat.')
  }
  function back(){
    conflict.hidden=true
    conflict.replaceChildren()
    panel.hidden=false
    input.focus()
  }
  function prefill(command){
    const id=picker.value
    if(!draft.value) return fill(command,id)
    const old=draft.value
    const same=target.value===id
    const fits=draft.maxLength<0 || old.length+command.length+1<=draft.maxLength
    const message=!same?'Finish your current draft before switching machines.':
      !fits?'Your draft is too long to add this action.':
      'Your draft will stay in chat. Add this action on a new line to review both together.'
    const primary=same && fits?button('Add to draft',()=>{
      if(draft.value!==old || target.value!==id || picker.value!==id) return unavailable()
      fill(command,id)
    },''):button('Return to draft',focusChat,'')
    const cancel=button('Back',back)
    conflict.replaceChildren(el('h3','','You have a draft'),el('p','',message),el('div','qa-example',command),el('div','qa-buttons',cancel,primary))
    panel.hidden=true
    conflict.hidden=false
    cancel.focus()
  }
  function unavailable(){
    dismiss()
    status('The selected machine or draft changed. Check chat before trying again.',true)
  }
  function choose(index){
    const item=items[index]
    if(!item) return
    if(item.kind){
      dismiss()
      visit(item.kind,item.id)
      return
    }
    if(item.page){
      dismiss()
      go(item.page)
      if(item.page==='chat') draft.focus()
      return
    }
    if(item.machine){
      if(draft.value && target.value!==item.machine){
        focusChat()
        status('Finish the draft before changing machines.',true)
      }else if(switchTarget(item.machine)) focusChat()
      else unavailable()
      return
    }
    if(!device() || !available(picker.value)) return unavailable()
    prefill(item.command)
  }

  function choices(query){
    const work=visit?workResults(state,history?.(),scope,query):[]
    if(scope) return work
    const d=device(),entries=[]
    const add=(group,title,detail,symbol,tone,command)=>entries.push({group,title,detail,symbol,tone,command})
    if(d){
      for(const [cap,title,detail,command,symbol,tone] of commands){
        if(allowed(d,cap)) add('Actions',title,detail,symbol,tone,command)
      }
      const row=state.pool?.machines?.find(row=>row.id===d.id)
      if(own(d) && row?.usage && Object.keys(row.usage).length)
        add('Live checks','Check resources','CPU, memory and storage usage','resources','mint','Show machine resources')
      if(own(d) && state.account.id==='owner' && (row?.coordinator || state.pool?.coordinatorId===d.id) && ['macos','linux'].includes(d.platform))
        add('Live checks','List tmux sessions','Session names and attachment status','tmux','blue','List tmux sessions')
      add('Live checks','Check AI model','See which model powers chat','resources','violet','Which model?')
      if(allowed(d,'timer')){
        const custom=/^(?:timer\s+)?(\d{1,4})(?:\s*(?:m|min|mins|minutes?))?(?:\s+timer)?$/.exec(query)
        const minutes=Number(custom?.[1])
        if(minutes>=1 && minutes<=1440){
          const command='Set a '+minutes+' minute timer'
          entries.unshift({group:'Timers',title:command,detail:'Custom countdown',symbol:'timer',tone:'violet',command,match:true})
        }
        for(const [n,label] of [[5,'Short break'],[25,'Focus session'],[45,'Deep work']]){
          add('Timers',label,n+' minute timer','timer','violet','Set a '+n+' minute timer')
        }
      }
      if(catalog && canList(d)){
        if(allowed(d,'browse')) for(const browser of catalog.browsers)
          add('Browsers','Browse with '+browser,'Add a website address','globe','blue','Open '+browser+' and go to https://')
        if(allowed(d,'launch')) for(const name of catalog.apps)
          add('Installed apps','Open '+name,d.name,'app','mint','Open '+name)
      }
    }
    const navigation=[]
    for(const [page,title,detail] of pages){
      if(page==='organizer' && state.account?.id!=='owner') continue
      navigation.push({group:'Workspace',title,detail,symbol:'page',tone:'gray',page})
    }
    for(const m of machines){
      navigation.push({group:'Machines',title:'Use '+nameOf(m),detail:m.shared?'Shared · Owner approval required':'Online',symbol:'machine',tone:'mint',machine:m.id})
    }
    // Keep navigation reachable even with hundreds of installed applications.
    const beforeApps=entries.findIndex(item=>item.group==='Installed apps')
    entries.splice(beforeApps<0?entries.length:beforeApps,0,...navigation)
    if(!query) return entries
    const terms=query.split(/\s+/)
    const matched=entries.filter(item=>{
      const haystack=normalize([item.title,item.detail,item.group,item.command||''].join(' '))
      return item.match || terms.every(term=>haystack.includes(term))
    })
    const at=matched.findIndex(item=>item.group==='Installed apps')
    matched.splice(at<0?matched.length:at,0,...work)
    return matched
  }

  function highlight(index,scroll=true){
    if(!items.length) return
    const old=$('qa-result-'+selected)
    old?.setAttribute('aria-selected','false')
    selected=(index+items.length)%items.length
    const active=$('qa-result-'+selected)
    active.setAttribute('aria-selected','true')
    input.setAttribute('aria-activedescendant',active.id)
    if(scroll) active.scrollIntoView({block:'nearest'})
  }
  function paint(retain=false){
    const current=retain?items[selected]:null
    const prior=list.scrollTop
    const query=normalize(input.value)
    items=choices(query)
    const signature=JSON.stringify([query,scope,picker.value,items,catalogState])
    if(retain && signature===shown) return
    shown=signature
    const rows=document.createDocumentFragment()
    let last,group
    items.forEach((item,index)=>{
      if(item.group!==last){
        group=el('div','qa-group',el('div','qa-group-name',item.group))
        group.setAttribute('role','group')
        group.setAttribute('aria-label',item.group)
        group.firstChild.setAttribute('aria-hidden','true')
        rows.append(group)
        last=item.group
      }
      const tile=el('span','qa-tile '+item.tone,icon(item.symbol))
      const label=el('div','qa-name',el('span','',item.title),el('small','',item.detail))
      label.firstChild.dir='auto'
      label.lastChild.dir='auto'
      const option=el('div','qa-option',tile,label,icon('arrow'))
      option.id='qa-result-'+index
      option.dataset.index=index
      option.setAttribute('role','option')
      option.setAttribute('aria-selected','false')
      group.append(option)
    })
    list.replaceChildren(rows)
    list.scrollTop=retain?prior:0
    input.removeAttribute('aria-activedescendant')
    const index=current?items.findIndex(item=>item.group===current.group && (current.kind?item.id===current.id:item.title===current.title)):-1
    selected=Math.max(0,index)
    highlight(selected,false)
    empty.hidden=!!items.length || !scope && catalogState==='loading'
    info.replaceChildren()
    if(scope){
      info.textContent=items.length===40?'Showing 40 matches. Refine your search.':items.length===1?'1 result':items.length+' results'
      return
    }
    if(catalogState==='loading') info.textContent='Looking up installed apps…'
    else if(catalogState==='failed') info.append('App list unavailable.',button('Try again',load,'quiet'))
    else if(device()?.shared) info.textContent='Shared machine · The owner reviews each request.'
    else if(device() && state.destinations?.some(pin=>pin.target!==picker.value))
      info.textContent='Actions assigned to other machines are available on those machines.'
    else if(!device()) info.textContent=machines.length?'Choose an online machine for more actions.':'No machines online. You can still browse your workspace.'
  }

  async function load(){
    const d=device()
    if(!dialog.open || scope || !canList(d) || catalog || catalogState==='loading') return
    const token=++generation
    catalogState='loading'
    paint(true)
    try{
      await (catalogRead||run)(async()=>{
        if(token!==generation) return
        const data=await task('catalog',{target:d.id})
        if(token!==generation || !dialog.open || device()?.id!==d.id || !canList(device())) return
        catalog={apps:names(data.apps),browsers:names(data.browsers)}
      },false)
    }catch{ /* A failed lookup never blocks ordinary commands. */ }
    if(token!==generation) return
    catalogState=catalog?'loaded':'failed'
    paint(true)
  }
  function update(id){
    clearCatalog()
    picker.replaceChildren(...machines.map(d=>new Option(nameOf(d),d.id)))
    if(!machines.some(d=>d.id===id)){
      const placeholder=new Option(machines.length?'Choose a machine':'No machines','')
      placeholder.disabled=true
      picker.prepend(placeholder)
      id=''
    }
    picker.value=id
    picker.disabled=!machines.length
    paint()
    if(canList(device())) loadTimer=setTimeout(load,100)
  }
  picker.onchange=()=>{
    const id=picker.value
    if(!draft.value && !switchTarget(id)) return unavailable()
    update(id)
    input.focus()
  }
  input.oninput=()=>paint()
  list.addEventListener('mousedown',event=>{if(event.target.closest('[role=option]')) event.preventDefault()})
  list.onclick=event=>{
    const option=event.target.closest('[role=option]')
    if(option) choose(Number(option.dataset.index))
  }
  dialog.addEventListener('keydown',event=>{
    event.stopPropagation()
    if(event.isComposing) return
    if(event.key==='Escape' && !conflict.hidden){
      event.preventDefault()
      back()
      return
    }
    if(event.target!==input) return
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault()
      highlight(selected+(event.key==='ArrowDown'?1:-1))
    }else if(event.key==='Enter'){
      event.preventDefault()
      if(!event.repeat) choose(selected)
    }
  })
  function canOpen(){
    return state && !desk.hidden && (!$('connect') || $('connect').hidden) && !document.querySelector('dialog[open],#live-assist.expanded')
  }
  function open(){
    if(!canOpen()) return
    const drawer=$('sidebar-close')
    if(drawer?.getClientRects().length) drawer.click()
    if($('account-button')?.getAttribute('aria-expanded')==='true') $('account-button').click()
    purge()
    dialog.showModal()
    update(target.value)
    input.focus()
  }
  document.addEventListener('keydown',event=>{
    if((event.ctrlKey || event.metaKey) && event.key==='/' && !event.altKey && !event.shiftKey &&
        !event.defaultPrevented && !event.isComposing && !event.repeat && canOpen()){
      event.preventDefault()
      open()
    }
  })
  function reset(){
    dismiss()
    machines=[]
    signature=''
    state=null
  }
  function render(next){
    if(state && (state.self!==next.self || state.account?.id!==next.account?.id)) reset()
    state=next
    machines=next.devices.filter(d=>d.online && d.platform!=='web' && d.capabilities.length)
    const changed=JSON.stringify([machines.map(d=>[d.id,d.name,d.accountId,d.shared,d.capabilities,d.platform]),state.destinations])
    if(dialog.open && signature!==changed){
      if(!conflict.hidden) back()
      update(picker.value)
    }
    signature=changed
  }
  return {render,reset,open,sync(){if(dialog.open && !panel.hidden && (scope||input.value)) paint(true)}}
}
