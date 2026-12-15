// A one-shot owner view. Refresh is explicit and closing drops the snapshot.
const number=new Intl.NumberFormat()
const stamp=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'medium'})
const folded=text=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const count=value=>Number.isSafeInteger(value) && value>=0
const icon=path=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+path+'"/></svg>'

export function sessionView({host=document.body,load,active,machine,close}){
  const dialog=document.createElement('dialog')
  dialog.className='session-view'
  dialog.setAttribute('aria-label','tmux sessions')
  dialog.innerHTML=`
    <div class="sv-top">
      <span class="sv-icon">${icon('m5 6 6 6-6 6m8 0h6')}</span>
      <div class="sv-head"><h2>tmux sessions</h2><div><bdi></bdi> · Default server</div></div>
      <button type="button" class="sv-close" aria-label="Close" title="Close" autofocus>${icon('m6 6 12 12m0-12L6 18')}</button>
    </div>
    <dl aria-label="Session totals">
      <div><dt>Total</dt><dd>—</dd></div>
      <div><dt>Attached</dt><dd>—</dd></div>
      <div><dt>Detached</dt><dd>—</dd></div>
    </dl>
    <div class="sv-controls">
      <div role="status" aria-atomic="true"></div>
      <button type="button" class="sv-reveal" aria-expanded="false" hidden>Show names</button>
    </div>
    <div class="sv-details" hidden>
      <div class="sv-find">
        <div class="sv-field">${icon('M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0Zm-2 6 6 6')}
          <input type="search" aria-label="Search sessions" placeholder="Search sessions" maxlength="110"
            autocomplete="off" autocapitalize="off" spellcheck="false">
        </div>
        <div role="group" aria-label="Filter sessions">
          <button type="button" aria-pressed="true">All</button>
          <button type="button" aria-pressed="false">Attached</button>
          <button type="button" aria-pressed="false">Detached</button>
        </div>
      </div>
      <ul aria-label="Sessions" tabindex="0"></ul>
    </div>
    <div class="sv-bottom">
      <div class="sv-stamp">Read only<time hidden></time></div>
      <button type="button" class="sv-refresh">${icon('M20 10a8 8 0 1 0-2 7m2-13v6h-6')}Refresh</button>
    </div>`
  const get=selector=>dialog.querySelector(selector)
  const status=get('[role=status]'),time=get('time'),refresh=get('.sv-refresh'),reveal=get('.sv-reveal')
  const search=get('input'),details=get('.sv-details'),list=get('ul')
  const filters=[...dialog.querySelectorAll('[aria-pressed]')],values=[...dialog.querySelectorAll('dd')]
  const events=new AbortController(),{signal}=events
  const view={dispose:()=>finish(false)}
  let generation=0,busy=false,show=false,filter=0,rows=[],total=0,partial=false

  function finish(notify=true){
    if(signal.aborted) return
    events.abort()
    rows=[]
    search.value=''
    list.replaceChildren()
    dialog.close()
    dialog.replaceChildren()
    dialog.remove()
    if(notify) close()
  }
  function eligible(){
    try{return !document.hidden && active()}
    catch{return false}
  }
  function valid(){
    if(signal.aborted) return false
    if(dialog.open && dialog.isConnected && eligible()) return true
    finish()
    return false
  }
  function hideReveal(){
    if(document.activeElement===reveal || details.contains(document.activeElement)) refresh.focus()
    reveal.hidden=true
  }
  function toggle(open){
    show=open
    reveal.textContent=open?'Hide names':'Show names'
    reveal.setAttribute('aria-expanded',String(open))
    if(!open){
      rows=[]
      details.hidden=true
      list.replaceChildren()
      search.value=''
      filter=0
      filters.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===0)))
      status.textContent=total?'View up to 48 names here, outside chat.':'No sessions on this server.'
    }
  }
  function display(){
    if(!valid() || !show || busy) return
    const query=folded(search.value.trim())
    const found=rows.filter(s=>(!filter || s.attached===(filter===1)) && folded(s.name).includes(query))
    const note=partial?' Some names could not be verified.':''
    const limit=total>48?' Limited to the first 48 sessions.':''
    status.textContent=(found.length?found.length+' of '+rows.length+' names shown.':
      rows.length?'No matching names.':'No names available.')+limit+note
    list.replaceChildren(...found.map(session=>{
      const item=document.createElement('li'),label=document.createElement('bdi')
      const windows=document.createElement('span'),badge=document.createElement('span')
      label.textContent=session.name
      windows.textContent=number.format(session.windows)+(session.windows===1?' window':' windows')
      badge.className=session.attached?'sv-attached':'sv-detached'
      badge.textContent=session.attached?'Attached':'Detached'
      item.append(label,windows,badge)
      return item
    }))
    list.hidden=!found.length
    list.scrollTop=0
    details.hidden=!rows.length
  }
  function working(value){
    busy=value
    refresh.setAttribute('aria-disabled',String(value))
  }
  async function read(names){
    if(!valid() || busy) return
    const current=++generation
    working(true)
    if(names) toggle(true)
    status.textContent=names?'Checking session names…':'Checking session totals…'
    try{
      const result=await load({countOnly:!names})
      if(!valid() || current!==generation) return
      const {checkedAt,attached}=result
      const when=new Date(checkedAt)
      if(typeof checkedAt!=='string' || !Number.isFinite(+when) || !count(result.total) ||
        !count(attached) || attached>result.total) throw Error()
      total=result.total
      if(names && total){
        rows=(result.sessions??[]).slice(0,Math.min(total,48))
        if(!Array.isArray(rows) || rows.some(r=>!r || typeof r.name!=='string' || !r.name ||
          !count(r.windows) || typeof r.attached!=='boolean')) throw Error()
        partial=result.partial || rows.length<Math.min(total,48)
      }
      values.forEach((el,i)=>el.textContent=number.format([total,attached,total-attached][i]))
      time.dateTime=checkedAt
      time.textContent='Checked '+stamp.format(when)
      time.hidden=false
      working(false)
      if(!total) hideReveal()
      else reveal.hidden=false
      if(names && total) display()
      else toggle(false)
    }catch{
      if(!valid() || current!==generation) return
      working(false)
      hideReveal()
      toggle(false)
      for(const value of values) value.textContent='—'
      time.hidden=true
      status.textContent='Couldn’t verify sessions. Check access and whether tmux is available on this computer, then refresh.'
    }
  }
  function visibility(){if(document.hidden) finish()}
  dialog.oncancel=event=>{event.preventDefault();finish()}
  dialog.onclose=()=>finish()
  dialog.onkeydown=event=>{
    event.stopPropagation()
    if(event.key==='Escape' && event.target===search && search.value){
      event.preventDefault()
      search.value=''
      display()
    }
  }
  get('.sv-close').onclick=()=>finish()
  refresh.onclick=()=>read(show)
  reveal.onclick=()=>{
    if(!valid()) return
    if(!show) return read(true)
    ++generation
    working(false)
    toggle(false)
  }
  search.oninput=display
  filters.forEach((button,i)=>button.onclick=()=>{
    if(!valid() || !show) return
    filter=i
    filters.forEach((el,j)=>el.setAttribute('aria-pressed',String(i===j)))
    display()
  })
  if(!eligible()){
    // Let the caller receive its disposable handle before notifying it.
    queueMicrotask(()=>finish())
    return view
  }
  get('.sv-head bdi').textContent=machine || 'Coordinator'
  host.append(dialog)
  dialog.showModal()
  document.addEventListener('visibilitychange',visibility,{signal})
  window.addEventListener('pagehide',()=>finish(),{signal})
  void read(false)
  return view
}
