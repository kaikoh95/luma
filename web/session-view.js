// One owner's current Advanced view. A session name is for display only.
// Every operation uses the live grant's opaque reference; input also binds
// to the exact pane last shown here. Nothing is kept on disk or in chat.
const stamp=new Intl.DateTimeFormat(undefined,{timeStyle:'medium'})
const fold=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const integer=(n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max
const validRef=ref=>typeof ref==='string' && /^[0-9a-f]{32}$/.test(ref)
const bytes=text=>new TextEncoder().encode(text).length
const printable=s=>typeof s==='string' && !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(s)
const line=s=>typeof s==='string' && s.length>0 && s.length<=512 && printable(s) && bytes(s)<=512
const icon=d=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+d+'"/></svg>'
const special={Enter:'Enter',Tab:'Tab',Backspace:'BSpace',Escape:'Escape',ArrowUp:'Up',ArrowDown:'Down',
  ArrowLeft:'Left',ArrowRight:'Right',Home:'Home',End:'End',Delete:'Delete','Ctrl C':'C-c','Ctrl D':'C-d','Ctrl L':'C-l'}
const glyph={Backspace:'⌫',ArrowUp:'↑',ArrowDown:'↓',ArrowLeft:'←',ArrowRight:'→'}
const limit='Use one line of plain text, up to 512 UTF-8 bytes.'

function frameOK(f){
  return typeof f?.pane==='string' && /^%(?:0|[1-9]\d{0,9})$/.test(f.pane) &&
    integer(f.cols,1,512) && integer(f.rows,1,256) && typeof f.clipped==='boolean' &&
    ((f.x===-1 && f.y===-1) || (integer(f.x,0,f.cols-1) && integer(f.y,0,f.rows-1))) &&
    Array.isArray(f.lines) && f.lines.length<=f.rows &&
    f.lines.every(s=>printable(s) && s.length<=2048) && bytes(JSON.stringify(f))<=12288
}

export function sessionView({host,load,active,machine,close,terminal}){
  const root=document.createElement('section')
  root.className='session-view'
  root.setAttribute('aria-label','tmux sessions')
  root.innerHTML=`
    <div class="sv-top">
      <div class="sv-totals" aria-label="Session totals" role="group"><strong></strong><span></span></div>
      <button type="button" class="sv-refresh">${icon('M20 10a8 8 0 1 0-2 7m2-13v6h-6')}Refresh</button>
    </div>
    <div class="sv-access" hidden><span></span><button class="sv-request" type="button" hidden></button></div>
    <div class="sv-panes">
      <div class="sv-inventory">
        <div class="sv-find" hidden>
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
        <ul aria-label="Sessions" tabindex="0" hidden></ul>
        <div class="sv-bottom"><span role="status" aria-atomic="true"></span><time hidden></time></div>
      </div>
      <div class="sv-terminal" hidden>
        <div class="sv-bar"><bdi></bdi><span class="sv-grid"></span><button type="button" class="sv-detach" hidden>Detach</button></div>
        <pre tabindex="0" role="region" aria-label="Terminal output and keyboard" aria-live="off" dir="ltr"></pre>
        <div class="sv-keys" role="group" aria-label="Terminal keys"></div>
        <div class="sv-compose">
          <input class="sv-input" type="text" placeholder="Type one line…" aria-label="Terminal text"
            autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="send">
          <button type="button" class="sv-send">Send text</button>
        </div>
        <div class="sv-help">Focus the output to type directly. Tab moves focus. In the field, Enter sends the line and presses Enter. Avoid secrets.</div>
        <div class="sv-feedback" role="status" aria-atomic="true"></div>
      </div>
    </div>`
  const get=q=>root.querySelector(q)
  const total=get('.sv-totals strong'),counts=get('.sv-totals span'),refresh=get('.sv-refresh'),request=get('.sv-request')
  const search=get('input'),filters=[...root.querySelectorAll('[aria-pressed]')],list=get('ul'),status=get('.sv-bottom span'),time=get('time')
  const panel=get('.sv-terminal'),output=get('pre'),keys=get('.sv-keys'),field=get('.sv-input'),send=get('.sv-send')
  const grid=get('.sv-grid'),feedback=get('.sv-feedback'),detach=get('.sv-detach'),label=get('.sv-bar bdi')
  const events=new AbortController(),{signal}=events
  const interactive=['attached','attach','detach','frame','input'].every(k=>typeof terminal?.[k]==='function')
  const interval=terminal?.remote===true?900:400
  let filter=0,rows=[],notice='',loading=true,ref,pane,timer,busy=false,action,blocked=false
  let revision=0,frameDue=false,focusNext,lastFrame,paused=false,listedAt=0,afterRead=''
  const queue=[]
  const view={dispose:()=>finish(false),sync}
  function finish(notify=true){
    if(signal.aborted) return
    events.abort()
    clearTerminal()
    rows=[]
    search.value=''
    list.replaceChildren()
    root.replaceChildren()
    root.remove()
    if(notify) close?.()
  }
  function valid(){
    if(signal.aborted) return false
    try{
      if(!document.hidden && root.isConnected && !root.closest('[hidden],[inert]') && active()) return true
    }catch{}
    finish()
    return false
  }
  function clearTerminal(){
    clearTimeout(timer)
    queue.length=0
    pane=lastFrame=undefined
    output.textContent=field.value=grid.textContent=feedback.textContent=label.textContent=''
    frameDue=false
    paused=false
  }
  function controls(){
    refresh.setAttribute('aria-disabled',String(!!action || loading))
    request.setAttribute('aria-disabled',String(loading || !!action || blocked))
    for(const button of root.querySelectorAll('.sv-attach,.sv-detach'))
      button.setAttribute('aria-disabled',String(loading || !!action || blocked))
    const locked=!pane || !!action || loading || blocked || paused
    field.disabled=locked
    send.disabled=locked || !field.value
    for(const button of keys.children) button.disabled=locked
  }
  function display(){
    const query=fold(search.value.trim())
    const found=rows.filter(r=>(!filter || r.attached===(filter===1)) && fold(r.name).includes(query))
    const match=ref && rows.find(r=>r.ref===ref)
    label.textContent=ref?(match?.name || machine || 'tmux'):''
    detach.hidden=!ref || found.includes(match)
    get('.sv-find').hidden=!filter && !search.value && rows.length<=4
    list.replaceChildren(...found.map((row,i)=>{
      const item=document.createElement('li'),name=document.createElement('bdi')
      const windows=document.createElement('span'),badge=document.createElement('span')
      name.textContent=row.name
      windows.textContent=row.windows+(row.windows===1?' window':' windows')
      badge.className=row.attached?'sv-attached':'sv-detached'
      badge.textContent=row.attached?'Attached':'Detached'
      item.append(name,windows,badge)
      if(interactive && row.ref && (!ref || row===match)){
        const button=document.createElement('button'),attached=row===match
        button.type='button'
        button.textContent=attached?'Detach':'Attach'
        button.className=attached?'sv-detach':'sv-attach'
        name.id='sv-name-'+i
        button.setAttribute('aria-describedby',name.id)
        if(attached) item.className='sv-current'
        button.onclick=()=>{
          if(button.isConnected && list.contains(button) && rows.includes(row))
            change(attached?'detach':'attach',row.ref)
        }
        item.append(button)
      }
      return item
    }))
    list.hidden=!found.length
    const info=rows.length&&!found.length?'No matching sessions.':rows.length>found.length?found.length+' of '+rows.length+' shown.':''
    status.textContent=[info,notice].filter(Boolean).join(' ')
    controls()
  }
  function syncRef(){
    if(!valid()) return false
    let next
    try{next=interactive?terminal.attached():undefined}
    catch{finish();return false}
    if(next!=null && !validRef(next)){finish();return false}
    next??=undefined
    if(next===ref) return true
    revision++
    clearTerminal()
    ref=next
    if(focusNext!==next) focusNext=undefined
    blocked=false
    panel.hidden=!ref
    frameDue=!!ref
    if(ref) grid.textContent='Connecting…'
    display()
    return true
  }
  function sync(){
    if(syncRef()) pump()
  }
  async function read(){
    const started=Date.now()
    status.textContent='Checking sessions…'
    controls()
    try{
      const result=await load({countOnly:false})
      if(!syncRef()) return
      const {checkedAt,attached,sessions=[]}=result
      const when=new Date(checkedAt)
      if(typeof checkedAt!=='string' || !Number.isFinite(+when) || !integer(result.total,0,65536) ||
        !integer(attached,0,result.total) || !Array.isArray(sessions)) throw Error()
      const names=sessions.slice(0,Math.min(result.total,48))
      if(names.some(row=>!printable(row?.name) || !row.name.trim() || row.name.length>110 ||
          !integer(row.windows,1,999999999) || typeof row.attached!=='boolean')) throw Error()
      rows=names.map(row=>({...row,ref:validRef(row.ref) && names.filter(r=>r.ref===row.ref).length===1?row.ref:undefined}))
      total.textContent=result.total+(result.total===1?' session':' sessions')
      counts.textContent=attached+' attached · '+(result.total-attached)+' detached'
      listedAt=started
      notice=[afterRead,!result.total?'No sessions on this machine.':result.total>48?'Showing the first 48 sessions.':'',
        result.partial || rows.length<Math.min(result.total,48)?'Some names could not be verified.':''
      ].filter(Boolean).join(' ')
      time.dateTime=checkedAt
      time.textContent='Checked '+stamp.format(when)
      time.hidden=false
      blocked=false
      if(ref){
        paused=false
        frameDue=true
      }
    }catch{
      if(!valid()) return
      rows=[]
      total.textContent='Sessions unavailable'
      counts.textContent=''
      time.hidden=true
      notice='Couldn’t verify sessions. Check access and whether tmux is available, then refresh.'
    }finally{
      afterRead=''
      loading=false
      if(!signal.aborted) display()
    }
  }
  function change(kind,id){
    if(!syncRef() || loading || action || blocked || (kind==='attach'?ref || !rows.some(r=>r.ref===id):id!==ref)) return
    const age=Date.now()-listedAt
    if(kind==='attach' && (age<0 || age>=120000)){
      afterRead='The list expired. Check the refreshed sessions, then choose Attach again.'
      refresh.focus({preventScroll:true})
      refresh.click()
      return
    }
    if(kind==='detach') clearTerminal()
    action={kind,id}
    status.textContent=kind==='attach'?'Attaching…':kind==='detach'?'Detaching…':'Requesting access…'
    controls()
    pump()
  }
  async function changeAccess(){
    const {kind,id}=action
    if(kind==='attach' && !ref && rows.some(r=>r.ref===id)) focusNext=id
    else if(kind!=='request' && (kind!=='detach' || ref!==id)){action=null;controls();return}
    try{
      if(kind==='request') await terminal.request()
      else await terminal[kind](id)
      if(!syncRef()) return
      if(kind==='request') status.textContent='Check the access request on the selected machine.'
      else if(kind==='attach'?ref===id:!ref){
        afterRead=kind==='attach'?'Terminal attached.':'Luma detached. Other clients are unchanged.'
        loading=true
        if(!ref) refresh.focus({preventScroll:true})
      }else{
        blocked=true
        status.textContent='Waiting for the machine. Refresh if the change doesn’t appear.'
      }
    }catch{
      if(!syncRef()) return
      focusNext=undefined
      blocked=true
      clearTerminal()
      status.textContent='Change not confirmed. This list may have expired. Refresh before trying again.'
      refresh.focus({preventScroll:true})
    }finally{
      action=null
      if(!signal.aborted) controls()
    }
  }
  function pauseTerminal(message){
    revision++
    clearTerminal()
    paused=true
    grid.textContent='Paused'
    feedback.textContent=message
    controls()
  }
  function paint(frame){
    if(!frameOK(frame)) throw Error()
    const {x,y,lines,cols,rows,pane:next}=frame
    if(pane && pane!==next){
      queue.length=0
      field.value=''
      feedback.textContent='The active pane changed. Check it before typing.'
    }
    pane=next
    grid.textContent=cols+' × '+rows+(frame.clipped?' · Clipped':'')
    const text=lines.join('\n'),key=JSON.stringify([text,x,y])
    if(lastFrame!==key){
      const follow=lastFrame===undefined || output.scrollHeight-output.clientHeight-output.scrollTop<24
      lastFrame=key
      if(y>=0 && y<lines.length && x<=lines[y].length && !/[\uDC00-\uDFFF]/.test(lines[y][x]||'')){
        const i=lines.slice(0,y).reduce((n,s)=>n+s.length+1,0)+x
        const cursor=document.createElement('span')
        cursor.className='sv-cursor'
        cursor.setAttribute('aria-hidden','true')
        output.replaceChildren(text.slice(0,i),cursor,text.slice(i))
      }else output.textContent=text
      if(follow) output.scrollTop=output.scrollHeight
    }
    controls()
    if(focusNext===ref){
      focusNext=undefined
      output.focus()
    }
  }
  // One request at a time. A loss of confirmation discards the remaining
  // keystrokes. Refresh only reads and can never replay a write.
  async function pump(){
    if(busy || !syncRef()) return
    if(!action && !loading && !queue.length && !(ref && frameDue && !paused && !blocked)) return
    clearTimeout(timer)
    busy=true
    const id=ref,version=revision
    try{
      if(action) await changeAccess()
      else if(loading) await read()
      else if(queue.length){
        const packet=queue.shift()
        if(packet.pane===pane) await terminal.input(id,packet)
        frameDue=true
      }else{
        frameDue=false
        const frame=await terminal.frame(id)
        if(syncRef() && version===revision && !action && !loading) paint(frame)
      }
    }catch{
      if(syncRef() && version===revision && !action)
        pauseTerminal('Connection interrupted. Input wasn’t repeated. Check the machine and refresh.')
    }finally{
      busy=false
      if(syncRef()){
        if(action || loading || queue.length || (frameDue && !paused && !blocked)) void pump()
        else if(ref && !paused && !blocked) timer=setTimeout(()=>{frameDue=true;sync()},interval)
      }
    }
  }
  function enqueue(...items){
    const current=pane
    if(!current || !syncRef() || pane!==current || action || paused || blocked || loading) return
    if(queue.length+items.length>32){
      pauseTerminal('Input was too fast. Queued keys were cleared. Refresh and check the output.')
      return
    }
    feedback.textContent=''
    for(const item of items){
      const prior=queue.at(-1)
      if(item.text && prior?.text && line(prior.text+item.text)) prior.text+=item.text
      else queue.push({pane,...item})
    }
    void pump()
    return true
  }
  function compose(enter){
    const text=field.value
    if(text && !line(text)){feedback.textContent=limit;return}
    if(enqueue(...(text?[{text}]:[]),...(enter?[{key:'Enter'}]:[]))) field.value=''
    controls()
  }
  for(const [name,key] of Object.entries(special)){
    const button=document.createElement('button')
    button.type='button'
    button.textContent=glyph[name]||name
    button.setAttribute('aria-label',name)
    button.title=name
    button.onclick=()=>enqueue({key})
    keys.append(button)
  }
  root.onkeydown=e=>e.stopPropagation()
  panel.onkeydown=e=>{
    e.stopPropagation()
    if(e.isComposing || e.keyCode===229) return
    if(e.target===field){
      if(e.key==='Enter'){e.preventDefault();if(!e.repeat) compose(true)}
      return
    }
    if(e.target!==output || e.key==='Tab' || e.altKey || e.metaKey) return
    const ctrl=e.ctrlKey?'Ctrl '+e.key.toUpperCase():null
    if(ctrl==='Ctrl C' && !window.getSelection().isCollapsed) return
    const key=Object.hasOwn(special,ctrl||e.key)?special[ctrl||e.key]:null
    if(!key && (ctrl || [...e.key].length!==1 || !line(e.key))) return
    e.preventDefault()
    if(!e.repeat) enqueue(key?{key}:{text:e.key})
  }
  output.onpaste=e=>{
    e.preventDefault()
    feedback.textContent='Paste one line into the text field first.'
    field.focus()
  }
  field.onpaste=e=>{
    const text=e.clipboardData?.getData('text/plain')
    if(!line(text) || !line(field.value.slice(0,field.selectionStart)+text+field.value.slice(field.selectionEnd))){
      e.preventDefault()
      feedback.textContent=limit
    }
  }
  field.ondrop=e=>e.preventDefault()
  field.oninput=()=>{
    feedback.textContent=field.value && !line(field.value)?limit:''
    controls()
  }
  send.onclick=()=>compose(false)
  detach.onclick=()=>change('detach',ref)
  refresh.onclick=()=>{
    if(!syncRef() || action || loading) return
    if(queue.length){
      queue.length=0
      feedback.textContent='Unsent keys cleared. Check the output before typing more.'
    }
    loading=true
    controls()
    void pump()
  }
  request.hidden=interactive || typeof terminal?.request!=='function'
  request.textContent=terminal?.requestLabel || 'Request access'
  request.onclick=()=>change('request')
  const hint=terminal?.hint || (interactive?'Attach to a trusted session. Detach leaves the session and other clients running.':'')
  get('.sv-access span').textContent=hint
  get('.sv-access').hidden=!hint && request.hidden
  search.oninput=display
  search.onkeydown=e=>{
    if(e.key==='Escape' && search.value){e.preventDefault();search.value='';display()}
  }
  filters.forEach((button,i)=>button.onclick=()=>{
    if(!valid()) return
    filter=i
    filters.forEach((el,j)=>el.setAttribute('aria-pressed',String(i===j)))
    display()
  })
  host.append(root)
  document.addEventListener('visibilitychange',()=>{if(document.hidden) finish()},{signal})
  window.addEventListener('pagehide',()=>finish(),{signal})
  window.addEventListener('offline',()=>finish(),{signal})
  queueMicrotask(sync)
  return view
}
