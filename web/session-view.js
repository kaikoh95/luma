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
  ArrowLeft:'Left',ArrowRight:'Right',Home:'Home',End:'End',Delete:'Delete',Insert:'Insert',PageUp:'PageUp',PageDown:'PageDown'}
const glyph={Backspace:'⌫',ArrowUp:'↑',ArrowDown:'↓',ArrowLeft:'←',ArrowRight:'→'}
const limit='Paste printable text without line breaks, up to 512 UTF-8 bytes.'

function frameOK(f){
  return typeof f?.pane==='string' && /^%(?:0|[1-9]\d{0,9})$/.test(f.pane) &&
    integer(f.cols,1,512) && integer(f.rows,1,256) && typeof f.clipped==='boolean' &&
    ((f.x===-1 && f.y===-1) || (integer(f.x,0,f.cols-1) && integer(f.y,0,f.rows-1))) &&
    Array.isArray(f.lines) && f.lines.length<=f.rows &&
    f.lines.every(s=>printable(s) && s.length<=2048) && bytes(JSON.stringify(f))<=12288
}

export function sessionView({host,load,active,machine,platform,close,terminal,manage}){
  const root=document.createElement('section')
  root.className='session-view'
  root.setAttribute('aria-label','tmux sessions')
  root.innerHTML=`
    <div class="sv-top">
      <div class="sv-totals" aria-label="Session totals" role="group"><strong></strong><span></span></div>
      <button type="button" class="sv-new" hidden>New session</button>
      <button type="button" class="sv-refresh">${icon('M20 10a8 8 0 1 0-2 7m2-13v6h-6')}Refresh</button>
    </div>
    <form class="sv-edit" hidden>
      <label><strong></strong><input type="text" maxlength="60" placeholder="Optional name" autocomplete="off" spellcheck="false"></label>
      <span></span><button type="submit"></button><button type="button">Cancel</button>
    </form>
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
        <div class="sv-tools">
          <button type="button" class="sv-keyboard-toggle">${icon('M3 5h18v14H3zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8')}<span>Keyboard</span></button>
          <button type="button" class="sv-native" aria-pressed="false">Device keyboard</button>
          <textarea class="sv-type" aria-label="Type directly in terminal" tabindex="-1" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="enter" rows="1"></textarea>
        </div>
        <fieldset class="sv-controls" aria-label="Terminal controls">
          <div class="sv-keys" role="group" aria-label="Terminal keys"></div>
          <div class="sv-keyboard" hidden>
            <div class="sv-choice">
              <div class="sv-modes" role="group" aria-label="Key group"></div>
              <select class="sv-layout" aria-label="Keyboard layout">
                <option value="">Auto</option><option value="macos">Mac</option><option value="windows">Windows</option><option value="linux">Linux</option>
              </select>
            </div>
            <div class="sv-mods" role="group" aria-label="Modifiers for next key"></div>
            <div class="sv-letters"></div>
          </div>
        </fieldset>
        <div class="sv-help">Type directly. Enter can run commands. Avoid secrets.</div>
        <div class="sv-feedback" role="status" aria-atomic="true"></div>
      </div>
    </div>`
  const get=q=>root.querySelector(q)
  const total=get('.sv-totals strong'),counts=get('.sv-totals span'),refresh=get('.sv-refresh'),request=get('.sv-request')
  const search=get('.sv-find input'),filters=[...root.querySelectorAll('.sv-find [aria-pressed]')],list=get('ul'),status=get('.sv-bottom span'),time=get('time')
  const panel=get('.sv-terminal'),output=get('pre')
  const grid=get('.sv-grid'),feedback=get('.sv-feedback'),detach=get('.sv-detach'),label=get('.sv-bar bdi')
  const events=new AbortController(),{signal}=events
  const interactive=['attached','attach','detach','frame','input'].every(k=>typeof terminal?.[k]==='function')
  const interval=terminal?.remote===true?900:400
  let filter=0,rows=[],notice='',loading=true,ref,pane,timer,busy=false,action,blocked=false
  let revision=0,frameDue=false,focusNext,lastFrame,paused=false,listedAt=0,afterRead=''
  const queue=[]
  const input=keyboard({panel,output,feedback,platform,enqueue,signal})
  const view={dispose:()=>finish(false),sync}
  const add=get('.sv-new'),form=get('.sv-edit'),field=get('.sv-edit input')
  const cancel=get('.sv-edit button[type=button]'),confirm=get('.sv-edit button[type=submit]')
  let ending,previous
  function edit(row,trigger){
    if(!manage || !syncRef() || action || loading || ref) return
    ending=row
    previous=trigger
    form.hidden=false
    field.hidden=!!row
    field.value=''
    get('.sv-edit strong').textContent=row?'End “'+row.name+'” on '+machine+'?':'New session on '+machine
    get('.sv-edit span').textContent=row?'This closes its windows and can stop running work for every attached client.':
      'Use letters, digits, hyphens or underscores. Leave blank for an automatic name.'
    confirm.textContent=row?'End session':'Create'
    confirm.classList.toggle('sv-danger',!!row)
    controls()
    ;(row?cancel:field).focus()
  }
  function dismiss(){
    form.hidden=true
    field.value=''
    ending=undefined
    controls()
    ;(previous?.isConnected?previous:add).focus()
  }
  add.onclick=()=>edit(null,add)
  cancel.onclick=dismiss
  form.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();dismiss()}}
  form.onsubmit=async e=>{
    e.preventDefault()
    if(!manage || form.hidden || !syncRef() || action || loading || ref) return
    const row=ending,name=field.value.trim()
    if(row && (!rows.includes(row) || Date.now()-listedAt>=120000)){
      dismiss()
      status.textContent='Refresh the list and check the session before ending it.'
      return
    }
    if(!row && name && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(name)){
      get('.sv-edit span').textContent='Start with a letter or digit. Use only letters, digits, hyphens and underscores.'
      return field.focus()
    }
    dismiss()
    action={kind:'manage'}
    controls()
    status.textContent=row?'Ending session…':'Creating session…'
    try{
      const result=await (row?manage.kill(row.ref):manage.create(name))
      if(!valid()) return
      if(!result?.ok) throw Error()
      afterRead=row?'Session ended.':'Created '+result.name+'.'
      if(!row){
        search.value=''
        filter=0
        for(const [i,b] of [...root.querySelectorAll('.sv-find [aria-pressed]')].entries()) b.setAttribute('aria-pressed',String(i===0))
      }
    }catch{
      afterRead='Change not confirmed. Check the refreshed list before trying again.'
    }finally{
      if(valid()){
        action=null
        loading=true
        refresh.focus()
        void pump()
      }
    }
  }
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
    input.reset()
    output.textContent=grid.textContent=feedback.textContent=label.textContent=''
    frameDue=false
    paused=false
  }
  function controls(){
    add.hidden=!manage || !!ref
    add.disabled=!!action || loading || !form.hidden
    refresh.disabled=!form.hidden || action?.kind==='manage'
    for(const button of root.querySelectorAll('.sv-end,.sv-attach')) button.disabled=!!action || loading || !form.hidden
    refresh.setAttribute('aria-disabled',String(!!action || loading))
    request.setAttribute('aria-disabled',String(loading || !!action || blocked))
    for(const button of root.querySelectorAll('.sv-attach,.sv-detach'))
      button.setAttribute('aria-disabled',String(loading || !!action || blocked))
    const locked=!pane || !!action || loading || blocked || paused
    input.lock(locked)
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
        if(manage && !ref){
          const end=document.createElement('button')
          end.type='button'
          end.textContent='End'
          end.className='sv-end'
          end.setAttribute('aria-label','End session '+row.name)
          end.onclick=()=>edit(row,end)
          item.append(end)
        }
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
      input.reset()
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
    if(busy || action?.kind==='manage' || !syncRef()) return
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
  root.onkeydown=e=>e.stopPropagation()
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

// A terminal receives characters and terminal keys. macOS Command, Windows
// and Super belong to the desktop. The viewer OS never selects the layout.
function keyboard({panel,output,feedback,platform,enqueue,signal}){
  const get=q=>panel.querySelector(q)
  const toggle=get('.sv-keyboard-toggle'),deck=get('.sv-keyboard'),strip=get('.sv-keys')
  const field=get('.sv-type'),native=get('.sv-native'),layout=get('.sv-layout')
  const mode=get('.sv-modes'),letters=get('.sv-letters'),mods=get('.sv-mods')
  const names={macos:'Mac',linux:'Linux',windows:'Windows'}
  const automatic=Object.hasOwn(names,platform)?platform:''
  layout.options[0].textContent=automatic?names[automatic]+' · Auto':'Auto'
  const armed=new Set()
  let page='abc',locked=true,composing=false
  const mac=()=>(layout.value||automatic)==='macos'
  const action=(parent,name,handler)=>{
    const button=document.createElement('button')
    button.type='button'
    button.textContent=name
    button.onclick=()=>{
      if(locked || signal.aborted || !button.isConnected || button.closest('[hidden]')) return
      handler()
    }
    parent.append(button)
    return button
  }
  const chars=(row,values)=>{
    for(const value of values){
      const button=action(row,value,()=>send(value))
      button.dataset.char=value
    }
  }
  function key(parent,name,label=glyph[name]||name){
    const button=action(parent,label,()=>send(name))
    button.setAttribute('aria-label',name)
    button.title=name
    if(name==='PageUp' || name==='PageDown'){
      button.textContent=name==='PageUp'?'PgUp':'PgDn'
      button.setAttribute('aria-label',button.textContent+(name==='PageUp'?' · Page up':' · Page down'))
    }
    button.dataset.key=name
    return button
  }
  function setExpanded(show){
    toggle.setAttribute('aria-expanded',String(show))
    toggle.setAttribute('aria-label',show?'Hide keyboard':'Show keyboard')
    toggle.title=toggle.getAttribute('aria-label')
    toggle.querySelector('span').textContent=show?'Hide':'Keyboard'
    deck.hidden=!show
    armed.clear()
    if(show && !letters.children.length) draw()
    else update()
  }
  function update(){
    for(const el of mods.children){
      el.setAttribute('aria-pressed',String(armed.has(el.dataset.mod)))
    }
    const upper=armed.has('Shift')
    for(const el of letters.querySelectorAll('[data-char]')){
      const value=upper?el.dataset.char.toUpperCase():el.dataset.char
      if(el.textContent!==value) el.textContent=value
    }
    for(const el of mode.children) el.setAttribute('aria-pressed',String(el.dataset.page===page))
    const enter=strip.querySelector('[data-key=Enter]')
    enter.textContent=mac()?'Return':'Enter'
    enter.setAttribute('aria-label',enter.textContent)
    const alt=mods.querySelector('[data-mod=Alt]')
    alt.textContent=mac()?'Option':'Alt'
    alt.title=mac()?'Option sends terminal Meta':'Alt sends terminal Meta'
  }
  function draw(){
    letters.replaceChildren()
    const row=()=>{
      const el=document.createElement('div')
      letters.append(el)
      return el
    }
    if(page==='abc'){
      for(const values of ['qwertyuiop','asdfghjkl','zxcvbnm']) chars(row(),values)
      const bottom=row()
      chars(bottom,'-/')
      key(bottom,' ','Space').setAttribute('aria-label','Space')
      chars(bottom,'.,')
    }else if(page==='symbols'){
      for(const values of ['1234567890','!@#$%^&*()','-_+=[]{}<>',"/\\|~\x60:;\"'",'.,?']) chars(row(),values)
    }else{
      const travel=row()
      for(const name of ['Home','End','PageUp','PageDown']) key(travel,name)
      const edit=row()
      for(const name of ['Insert','Delete','Shift+Tab']) key(edit,name)
      for(const offset of [0,6]){
        const bank=row()
        for(let n=1;n<=6;n++) key(bank,'F'+(n+offset))
      }
    }
    update()
  }
  for(const name of ['Escape','Tab','Backspace','Enter','ArrowLeft','ArrowDown','ArrowUp','ArrowRight'])
    key(strip,name)
  for(const name of ['Ctrl','Alt','Shift']){
    const button=action(mods,name,()=>{
      if(armed.has(name)) armed.delete(name)
      else armed.add(name)
      update()
    })
    button.dataset.mod=name
  }
  for(const [id,label] of [['abc','ABC'],['symbols','123 / #'],['fn','Fn']]){
    action(mode,label,()=>{if(page!==id){page=id;draw()}}).dataset.page=id
  }

  function send(value,event){
    if(locked || signal.aborted) return
    const ctrl=armed.has('Ctrl') || event?.ctrlKey,alt=armed.has('Alt') || event?.altKey
    const shift=armed.has('Shift') || event?.shiftKey
    const prefix=(ctrl?'C-':'')+(alt?'M-':'')
    let packet
    if(/^Arrow(Left|Right|Up|Down)$/.test(value)){
      packet={key:prefix+(shift?'S-':'')+special[value]}
    }else if(/^[A-Za-z]$/.test(value) && prefix){
      packet={key:prefix+(shift && !ctrl?value.toUpperCase():value.toLowerCase())}
    }else if(/^[0-9]$/.test(value) && prefix==='M-') packet={key:prefix+value}
    else if(!prefix){
      if(value==='Shift+Tab' || (value==='Tab' && shift)) packet={key:'BTab'}
      else if(Object.hasOwn(special,value) && !shift) packet={key:special[value]}
      else if(/^F([1-9]|1[0-2])$/.test(value) && !shift) packet={key:value}
      else if([...value].length===1 && line(value))
        packet={text:armed.has('Shift') && /[a-z]/.test(value)?value.toUpperCase():value}
    }
    if(armed.size){armed.clear();update()}
    if(packet) enqueue(packet)
    else feedback.textContent='That combination is unavailable in this terminal.'
  }
  function literal(text){
    if(!line(text)){feedback.textContent=limit;return}
    if(armed.size && [...text].length===1) send(text)
    else if(armed.size){armed.clear();update();feedback.textContent='Modifiers cleared. Paste again.'}
    else enqueue({text})
  }
  toggle.onclick=()=>{
    if(locked) return
    const show=deck.hidden
    setExpanded(show)
    if(show) deck.scrollIntoView({block:'nearest'})
  }
  layout.onchange=()=>{armed.clear();update()}
  // Use the user's installed keyboard for IME and dictation. The textarea
  // never holds a draft. Keep a sentinel so Backspace works on touch devices.
  const marker='\u200b'
  function prime(){
    field.value=marker
    field.setSelectionRange(1,1)
  }
  native.onpointerdown=e=>{if(document.activeElement===field) e.preventDefault()}
  native.onclick=()=>{
    if(locked) return
    if(document.activeElement===field){output.focus();return}
    setExpanded(false)
    prime()
    field.focus({preventScroll:true})
    output.scrollIntoView({block:'nearest'})
  }
  field.onfocus=()=>native.setAttribute('aria-pressed','true')
  field.onblur=()=>{
    native.setAttribute('aria-pressed','false')
    field.value=''
    composing=false
  }
  field.addEventListener('compositionstart',()=>{composing=true},{signal})
  field.addEventListener('compositionend',e=>{
    if(!composing) return
    composing=false
    if(e.data && document.activeElement===field) literal(e.data)
    prime()
  },{signal})
  field.onbeforeinput=e=>{
    if(e.isComposing || composing) return
    const name={deleteContentBackward:'Backspace',deleteContentForward:'Delete',insertLineBreak:'Enter',insertParagraph:'Enter'}[e.inputType]
    if(name && e.cancelable){e.preventDefault();send(name)}
  }
  field.oninput=e=>{
    if(e.isComposing || composing) return
    const text=field.value.replace(/^\u200b/,'')
    prime()
    if(locked || document.activeElement!==field || e.inputType==='insertCompositionText') return
    if(e.inputType==='deleteContentBackward') send('Backspace')
    else if(e.inputType==='insertLineBreak' || e.inputType==='insertParagraph') send('Enter')
    else if(text) literal(text)
  }
  panel.onkeydown=e=>{
    e.stopPropagation()
    if(e.isComposing || e.keyCode===229 || composing || e.metaKey || e.getModifierState('AltGraph')) return
    if(e.target!==output && e.target!==field) return
    if(e.key==='Tab') return // Keep keyboard navigation possible.
    // Browser reload follows the viewer's keyboard, independent of the
    // selected terminal layout. On-screen Ctrl + R still targets the pane.
    if(e.ctrlKey && !e.altKey && e.key.toLowerCase()==='r' && !/Mac|iPhone|iPad/.test(navigator.platform)) return
    if(e.ctrlKey && !e.altKey && (e.key.toLowerCase()==='v' ||
        e.key.toLowerCase()==='c' && !window.getSelection().isCollapsed)) return
    const named=Object.hasOwn(special,e.key) || /^F([1-9]|1[0-2])$/.test(e.key)
    if(!named && ([...e.key].length!==1 || !line(e.key))) return
    if(!named && e.target===field && !e.altKey && !e.ctrlKey) return
    e.preventDefault()
    if(!e.repeat || /^(Arrow|Backspace|Delete)/.test(e.key)) send(e.key,e)
  }
  field.onpaste=output.onpaste=e=>{
    e.preventDefault()
    if(!locked && !composing) literal(e.clipboardData?.getData('text/plain'))
  }
  field.ondrop=output.ondrop=e=>e.preventDefault()
  setExpanded(false)
  return {
    lock(value){
      if(value===locked && toggle.disabled===value) return
      locked=value
      if(value) this.reset()
      toggle.disabled=field.disabled=native.disabled=get('.sv-controls').disabled=value
    },
    reset(){
      field.blur()
      field.value=''
      armed.clear()
      layout.value=''
      page='abc'
      letters.replaceChildren()
      setExpanded(false)
    }
  }
}
