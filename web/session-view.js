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
export const oldTmux='This computer needs tmux 3.4 or later to attach.'
// The only answers accessOf gives. Each has a control or a reason.
export const accessStates={
  ready:{control:'attach',reason:''},
  detached:{control:'reattach',reason:''},
  attached:{control:'none',reason:'Attached here.'},
  reconnecting:{control:'none',reason:'Connection lost. Reconnecting…'},
  lost:{control:'reattach',reason:'The connection did not come back.'},
  stale:{control:'none',reason:'This list is out of date. Refresh before attaching.'},
  offline:{control:'none',reason:'This computer is offline. It reconnects when it is back.'},
  ended:{control:'none',reason:'This session has ended.'},
  viewOnly:{control:'ask',reason:'You can see this list but not open a terminal.'},
  noGrant:{control:'ask',reason:'Ask for access on the selected computer to attach.'},
  revoked:{control:'ask',reason:'Terminal access was taken away. Ask again to attach.'},
  expired:{control:'ask',reason:'Access ended with the screen session. Ask again to attach.'},
  unsupported:{control:'none',reason:oldTmux}
}
// grant: control|view|none|revoked|expired. attached: true|false|'before'.
// link: up|reconnecting|lost|revoked. Secure Input is deliberately no input.
export function accessOf(row,{online,grant,attached,link,supported,ended,stale}){
  const state=ended?'ended':grant==='revoked'||grant==='expired'?grant:!online?'offline':
    !supported?'unsupported':grant==='view'?'viewOnly':grant!=='control'?'noGrant':
    attached===true?(link==='up'?(stale?'stale':'attached'):link):
    stale||!row?.ref?'stale':attached==='before'?'detached':'ready'
  return {state,...accessStates[state]}
}

// The keys waiting for one terminal and the state of its link. A failure drops
// every waiting key: one that was sent and not confirmed is never sent again.
export function terminalLink(){
  const queue=[]
  let state='up',tries=0
  return {
    get state(){return state},
    get waiting(){return queue.length},
    push(pane,items){
      if(state!=='up') return false
      if(queue.length+items.length>32) return 'full'
      for(const item of items){
        const prior=queue.at(-1)
        if(item.text && prior?.text && line(prior.text+item.text)) prior.text+=item.text
        else queue.push({pane,...item})
      }
      return true
    },
    take:()=>queue.shift(),
    drop(){queue.length=0},
    // The wait before the next read, or null when no read may follow by itself.
    fail(error){
      queue.length=0
      if(state==='revoked' || error?.status===403){state='revoked';return null}
      if(++tries>5){state='lost';return null}
      state='reconnecting'
      return 1000*2**(tries-1)
    },
    ok(){state='up';tries=0},
    retry(){state='reconnecting';tries=0},
    reset(){queue.length=0;state='up';tries=0}
  }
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
        <div class="sv-results" aria-busy="true">
          <ul aria-label="Sessions" tabindex="0" hidden></ul>
          <div class="luma-skeleton sv-loading" aria-hidden="true"></div>
        </div>
        <div class="sv-bottom"><span role="status" aria-atomic="true"></span><time hidden></time></div>
      </div>
      <div class="sv-stack" hidden>
        <div class="sv-folds" role="group" aria-label="Attached terminals"></div>
        <div class="sv-terminal" hidden>
        <pre tabindex="0" role="region" aria-label="Terminal output and keyboard" aria-live="off" dir="ltr"></pre>
        <div class="sv-tools">
          <button type="button" class="sv-keyboard-toggle">${icon('M3 5h18v14H3zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8')}<span>Keyboard</span></button>
          <button type="button" class="sv-native" aria-pressed="false">Device keyboard</button>
          <button type="button" class="sv-paste" title="Paste from this device">Paste</button>
          <textarea class="sv-type" aria-label="Type directly in terminal" tabindex="-1" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="enter" rows="1"></textarea>
        </div>
        <div class="sv-paste-review" hidden>
          <label>Paste from this device<textarea class="sv-paste-text" rows="3" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" dir="auto"></textarea></label>
          <p>Line breaks and tabs become spaces. Press Enter separately to submit.</p>
          <span role="status"></span>
          <button class="sv-paste-send" type="button">Insert text</button>
          <button class="sv-paste-cancel" type="button">Cancel</button>
        </div>
        <fieldset class="sv-controls" aria-label="Terminal controls">
          <div class="sv-keys" role="group" aria-label="Terminal keys"></div>
          <div class="sv-mods" role="group" aria-label="Modifiers for next key" hidden></div>
          <div class="sv-keyboard" hidden>
            <div class="sv-choice">
              <div class="sv-modes" role="group" aria-label="Key group"></div>
              <select class="sv-layout" aria-label="Keyboard layout">
                <option value="">Auto</option><option value="macos">Mac</option><option value="windows">Windows</option><option value="linux">Linux</option>
              </select>
            </div>
            <div class="sv-letters"></div>
            <div class="sv-legend"></div>
          </div>
        </fieldset>
        <div class="sv-help">Tab completes. Press Esc then Tab to leave. Enter can run commands. Avoid secrets.</div>
        <div class="sv-feedback" role="status" aria-atomic="true"></div>
        </div>
      </div>
    </div>`
  const get=q=>root.querySelector(q)
  const total=get('.sv-totals strong'),counts=get('.sv-totals span'),refresh=get('.sv-refresh'),request=get('.sv-request')
  const search=get('.sv-find input'),filters=[...root.querySelectorAll('.sv-find [aria-pressed]')],list=get('ul'),status=get('.sv-bottom span'),time=get('time')
  const results=get('.sv-results'),skeleton=get('.sv-loading')
  const panel=get('.sv-terminal'),output=get('pre')
  const stack=get('.sv-stack'),folds=get('.sv-folds')
  const grid=document.createElement('span'),feedback=get('.sv-feedback')
  grid.className='sv-grid'
  const events=new AbortController(),{signal}=events
  const interactive=['attached','attach','detach','frame','input'].every(k=>typeof terminal?.[k]==='function')
  const interval=terminal?.remote===true?900:400
  let filter=0,rows=[],notice='',loading=true,ref,pane,timer,busy=false,action,blocked=false
  let revision=0,frameDue=false,focusNext,lastFrame,paused=false,listedAt=0,afterRead=''
  // Only the expanded session has output, a keyboard and a frame timer.
  // Collapsed sessions keep their server client and scroll position only.
  let attachedRefs=[],multiple=false,folded=false,serial=0
  const positions=new Map(),sections=new Map()
  const canAttach=()=>!attachedRefs.length || multiple && attachedRefs.length<8
  const link=terminalLink(),before=new Set()
  let failedRead=false,unsupported=false,wait=0,seen='true/'
  const online=()=>{try{return terminal?.online?.()!==false}catch{return false}}
  const grant=()=>{
    try{return terminal?.grant?.() ?? (interactive?'control':typeof terminal?.request==='function'?'none':'view')}
    catch{return 'none'}
  }
  const access=row=>accessOf(row,{online:online(),grant:row.ref===ref && link.state==='revoked'?'revoked':grant(),
    attached:attachedRefs.includes(row.ref)?true:before.has(row.name)?'before':false,
    link:row.ref===ref?link.state:'up',supported:!unsupported,ended:!!row.ended,stale:failedRead})
  // Collapsing a keyboard or paste review at the end of Advanced can
  // shorten the page past its current scroll offset. Reserve only the
  // visible portion, then let that space go as the reader scrolls back.
  const stage=host.closest('#content,.stage')
  const below=()=>Math.floor(stage.scrollHeight-stage.clientHeight-stage.scrollTop)
  function holdViewport(){
    if(!pane || !stage || signal.aborted || stage.scrollTop<=0) return
    const height=Math.ceil(root.getBoundingClientRect().height)-Math.max(0,below())
    if(height>0) root.style.minHeight=height+'px'
  }
  stage?.addEventListener('scroll',()=>{
    if(!root.style.minHeight) return
    const gap=below(),height=parseFloat(root.style.minHeight)-gap
    if(gap>0) root.style.minHeight=stage.scrollTop>0 && height>0?height+'px':''
  },{signal,passive:true})
  const input=keyboard({panel,output,feedback,platform,enqueue,signal,holdViewport})
  const view={dispose:()=>finish(false),sync}
  const add=get('.sv-new'),form=get('.sv-edit'),field=get('.sv-edit input')
  const cancel=get('.sv-edit button[type=button]'),confirm=get('.sv-edit button[type=submit]')
  let ending,previous
  function edit(row,trigger){
    if(!manage || !syncRef() || action || loading || attachedRefs.length) return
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
    if(!manage || form.hidden || !syncRef() || action || loading || attachedRefs.length) return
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
        refresh.focus({preventScroll:true})
        void pump()
      }
    }
  }
  function finish(notify=true){
    if(signal.aborted) return
    events.abort()
    clearTerminal()
    positions.clear()
    sections.clear()
    attachedRefs=[]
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
    root.style.minHeight=''
    link.drop()
    pane=lastFrame=undefined
    output.removeAttribute('aria-busy')
    input.reset()
    output.textContent=grid.textContent=feedback.textContent=''
    frameDue=false
    paused=false
  }
  function controls(){
    add.hidden=!manage || !!attachedRefs.length
    add.disabled=!!action || loading || !form.hidden
    refresh.disabled=!form.hidden || action?.kind==='manage'
    for(const button of root.querySelectorAll('.sv-end,.sv-attach,.sv-expand')) button.disabled=!!action || loading || !form.hidden
    refresh.setAttribute('aria-disabled',String(!!action || loading))
    request.setAttribute('aria-disabled',String(loading || !!action || blocked))
    for(const button of root.querySelectorAll('.sv-attach,.sv-detach,.sv-expand'))
      button.setAttribute('aria-disabled',String(loading || !!action || blocked))
    const locked=!pane || !!action || loading || blocked || paused || link.state!=='up'
    input.lock(locked)
  }
  function attachment(id){
    const item=document.createElement('div')
    item.innerHTML=`<div class="sv-bar">
      <button type="button" class="sv-expand">${icon('M9 6l6 6-6 6')}<bdi></bdi></button>
      <button type="button" class="sv-detach">Detach</button>
    </div><div hidden></div>`
    const open=item.querySelector('.sv-expand'),detach=item.querySelector('.sv-detach')
    const body=item.lastElementChild,name=open.querySelector('bdi')
    body.id='sv-body-'+(++serial)
    open.setAttribute('aria-controls',body.id)
    open.onclick=()=>{
      if(!folds.contains(open) || loading || blocked || action || !syncRef() || !attachedRefs.includes(id)) return
      folded=ref===id
      focusNext=folded?undefined:id
      if(syncRef(focusNext)) void pump()
    }
    detach.onclick=()=>{if(folds.contains(detach)) change('detach',id)}
    return {item,open,detach,body,name}
  }
  function attachments(){
    stack.hidden=!attachedRefs.length
    panel.hidden=!ref
    if(!ref && panel.parentNode!==stack) stack.append(panel)
    for(const [id,section] of sections) if(!attachedRefs.includes(id)){
      section.item.remove()
      sections.delete(id)
    }
    attachedRefs.forEach((id,index)=>{
      if(!sections.has(id)) sections.set(id,attachment(id))
      const {item,open,detach,body,name}=sections.get(id)
      if(item!==folds.children[index]) folds.insertBefore(item,folds.children[index]||null)
      const expanded=id===ref
      const title=rows.find(row=>row.ref===id)?.name||'Terminal '+(index+1)
      name.textContent=title
      open.setAttribute('aria-label',(expanded?'Collapse terminal ':'Show terminal ')+title)
      open.setAttribute('aria-expanded',String(expanded))
      detach.setAttribute('aria-label','Detach '+title)
      body.hidden=!expanded
      if(expanded && panel.parentNode!==body){
        open.after(grid)
        body.append(panel)
      }
    })
  }
  function display(){
    const query=fold(search.value.trim())
    const found=rows.filter(r=>(!filter || r.attached===(filter===1)) && fold(r.name).includes(query))
    const match=ref && rows.find(r=>r.ref===ref)
    attachments()
    get('.sv-find').hidden=!filter && !search.value && rows.length<=4
    list.replaceChildren(...found.map((row,i)=>{
      const item=document.createElement('li'),name=document.createElement('bdi')
      const windows=document.createElement('span'),badge=document.createElement('span')
      name.textContent=row.name
      windows.textContent=row.windows+(row.windows===1?' window':' windows')
      badge.className=row.attached?'sv-attached':'sv-detached'
      badge.textContent=row.attached?'Attached':'Detached'
      item.append(name,windows,badge)
      const attached=attachedRefs.includes(row.ref),a=access(row)
      const open=a.control==='attach' || a.control==='reattach'
      const why=text=>{
        const span=document.createElement('span')
        span.className='sv-reason'
        span.textContent=text
        item.append(span)
      }
      if(row.ended) windows.textContent=badge.textContent=''
      if(interactive && row.ref && (attached || open && canAttach())){
        if(attached && a.state!=='attached') why(a.reason)
        const button=document.createElement('button')
        button.type='button'
        button.textContent=attached?'Detach':a.control==='reattach'?'Reattach':'Attach'
        button.className=attached?'sv-detach':'sv-attach'
        name.id='sv-name-'+i
        button.setAttribute('aria-describedby',name.id)
        if(row===match) item.className='sv-current'
        button.onclick=()=>{
          if(button.isConnected && list.contains(button) && rows.includes(row))
            change(attached?'detach':'attach',row.ref)
        }
        item.append(button)
      }else{
        why(open && interactive?'Detach a terminal before attaching another.':a.reason||accessStates.noGrant.reason)
        if(a.control==='ask' && typeof terminal?.request==='function'){
          const ask=document.createElement('button')
          ask.type='button'
          ask.textContent='Ask for access'
          ask.className='sv-attach'
          ask.onclick=()=>{if(ask.isConnected && list.contains(ask)) change('request')}
          item.append(ask)
        }
      }
      if(interactive && row.ref && manage && !attachedRefs.length){
        const end=document.createElement('button')
        end.type='button'
        end.textContent='End'
        end.className='sv-end'
        end.setAttribute('aria-label','End session '+row.name)
        end.onclick=()=>edit(row,end)
        item.append(end)
      }
      return item
    }))
    list.hidden=!found.length
    const info=rows.length&&!found.length?'No matching sessions.':rows.length>found.length?found.length+' of '+rows.length+' shown.':''
    const full=multiple && attachedRefs.length>=8?'Detach one of the eight open terminals to attach another.':''
    status.textContent=[info,notice,full].filter(Boolean).join(' ')
    controls()
  }
  function syncRef(expand){
    if(!valid()) return false
    let preferred,refs
    try{
      preferred=interactive?terminal.attached():undefined
      refs=interactive?terminal.refs?.():undefined
    }
    catch{finish();return false}
    const multi=refs!==undefined
    if(!multi) refs=preferred==null?[]:[preferred]
    if(!Array.isArray(refs) || refs.length>8 || !refs.every(validRef) || new Set(refs).size!==refs.length ||
       preferred!=null && !refs.includes(preferred)){finish();return false}
    const requested=expand || (action?.kind==='attach'?action.id:undefined)
    // A preferred client identifies a live attachment. It must not reopen
    // a terminal that the user folded on the last render.
    if(!refs.length || refs.includes(requested)) folded=false
    const next=folded?undefined:refs.includes(requested)?requested:refs.includes(ref)?ref:preferred??refs.at(-1)
    for(const id of attachedRefs) if(!refs.includes(id)){
      const gone=rows.find(row=>row.ref===id)
      if(gone) before.add(gone.name)
    }
    if(multi!==multiple || refs.length!==attachedRefs.length || refs.some((id,i)=>attachedRefs[i]!==id)){
      multiple=multi
      attachedRefs=[...refs]
      for(const id of positions.keys()) if(!refs.includes(id)) positions.delete(id)
      if(next===ref) display()
    }
    if(next===ref) return true
    if(pane && refs.includes(ref)) positions.set(ref,{pane,left:output.scrollLeft,top:output.scrollTop,
      follow:following(output.clientHeight,output.scrollTop)})
    revision++
    clearTerminal()
    link.reset()
    ref=next
    if(focusNext!==next) focusNext=undefined
    blocked=false
    frameDue=!!ref
    if(ref){
      grid.textContent='Connecting…'
      output.setAttribute('aria-busy','true')
    }
    display()
    return true
  }
  function sync(){
    if(!syncRef()) return
    const now=online()+'/'+grant()
    if(now!==seen){
      if(seen.startsWith('false/') && online() && ref && link.state!=='up'){link.retry();frameDue=true}
      seen=now
      display()
    }
    pump()
  }
  async function read(){
    const started=Date.now()
    results.setAttribute('aria-busy','true')
    list.inert=true
    skeleton.hidden=false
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
      failedRead=false
      if(!result.partial && result.total<=48) for(const name of before)
        if(!names.some(row=>row.name===name)) rows.push({name,windows:0,attached:false,ended:true})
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
        if(link.state==='lost') link.retry()
        frameDue=true
      }
    }catch{
      if(!valid()) return
      failedRead=true
      total.textContent='Sessions unavailable'
      counts.textContent=''
      time.hidden=true
      notice='Couldn’t verify sessions. Check access and whether tmux is available, then refresh.'
    }finally{
      afterRead=''
      loading=false
      if(!signal.aborted){
        display()
        skeleton.hidden=true
        list.inert=false
        results.setAttribute('aria-busy','false')
      }
    }
  }
  function change(kind,id){
    if(!syncRef() || loading || action || blocked) return
    if(kind==='attach' && (attachedRefs.includes(id) || !canAttach() || !rows.some(r=>r.ref===id))) return
    if(kind==='attach' && !['attach','reattach'].includes(access(rows.find(r=>r.ref===id)).control)) return
    if(kind==='detach' && !attachedRefs.includes(id)) return
    const age=Date.now()-listedAt
    if(kind==='attach' && (age<0 || age>=120000)){
      afterRead='The list expired. Check the refreshed sessions, then choose Attach again.'
      refresh.focus({preventScroll:true})
      refresh.click()
      return
    }
    link.drop()
    if(kind==='detach' && ref===id) clearTerminal()
    action={kind,id}
    status.textContent=kind==='attach'?'Attaching…':kind==='detach'?'Detaching…':'Requesting access…'
    controls()
    pump()
  }
  async function changeAccess(){
    const {kind,id}=action
    if(kind==='attach' && canAttach() && !attachedRefs.includes(id) && rows.some(r=>r.ref===id)) focusNext=id
    else if(kind!=='request' && (kind!=='detach' || !attachedRefs.includes(id))){action=null;controls();return}
    try{
      if(kind==='request') await terminal.request()
      else await terminal[kind](id)
      if(!syncRef()) return
      if(kind==='request') status.textContent='Check the access request on the selected machine.'
      else if(kind==='attach'?ref===id:!attachedRefs.includes(id)){
        afterRead=kind==='attach'?'Terminal attached.':'Luma detached. Other clients are unchanged.'
        loading=true
        if(!ref) refresh.focus({preventScroll:true})
      }else{
        blocked=true
        status.textContent='Waiting for the machine. Refresh if the change doesn’t appear.'
      }
    }catch(error){
      if(error?.message===oldTmux) unsupported=true
      if(!syncRef()) return
      focusNext=undefined
      blocked=true
      clearTerminal()
      status.textContent='Change not confirmed. This list may have expired. Refresh before trying again.'
      if(unsupported) display()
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
  function lose(error){
    revision++
    const next=link.fail(error)
    if(link.state==='revoked') return pauseTerminal(accessStates.revoked.reason),display()
    wait=next??0
    const state=accessStates[link.state]
    grid.textContent=next===null?'Disconnected':'Reconnecting…'
    feedback.textContent=state.reason
    if(next===null){
      const again=document.createElement('button')
      again.type='button'
      again.textContent='Reattach'
      again.onclick=()=>{
        if(!again.isConnected || !syncRef()) return
        link.retry()
        feedback.textContent=accessStates.reconnecting.reason
        frameDue=true
        display()
        void pump()
      }
      feedback.append(again)
    }
    display()
  }
  // Keep the prompt visible if the keyboard reduces the available height.
  // A user reading previous lines stays at the same offset instead.
  const following=(height,top)=>output.scrollHeight-height-top<=1
  let previousHeight=0
  const resize=new ResizeObserver(()=>{
    const height=output.clientHeight
    if(pane && height && height<previousHeight && following(previousHeight,output.scrollTop))
      output.scrollTop=output.scrollHeight
    previousHeight=height
  })
  resize.observe(output)
  signal.addEventListener('abort',()=>resize.disconnect(),{once:true})
  function paint(frame){
    if(!frameOK(frame)) throw Error()
    output.removeAttribute('aria-busy')
    const {x,y,lines,cols,rows,pane:next}=frame
    if(pane && pane!==next){
      link.drop()
      input.reset()
      lastFrame=undefined
      feedback.textContent='The active pane changed. Check it before typing.'
    }
    pane=next
    const size=cols+' × '+rows+(frame.clipped?' · Clipped':'')
    if(grid.textContent!==size) grid.textContent=size
    const text=lines.join('\n'),key=JSON.stringify([text,x,y])
    if(lastFrame!==key){
      // A replaced cursor or text node can invalidate a browser scroll
      // anchor. Only follow new output if the reader was already at the end.
      const saved=lastFrame===undefined && positions.get(ref)?.pane===pane?positions.get(ref):undefined
      positions.delete(ref)
      const top=saved?.top??output.scrollTop,left=saved?.left??(lastFrame===undefined?0:output.scrollLeft)
      const follow=saved?.follow??(lastFrame===undefined || following(output.clientHeight,top))
      lastFrame=key
      if(y>=0 && y<lines.length && x<=lines[y].length && !/[\uDC00-\uDFFF]/.test(lines[y][x]||'')){
        const i=lines.slice(0,y).reduce((n,s)=>n+s.length+1,0)+x
        const cursor=document.createElement('span')
        cursor.className='sv-cursor'
        cursor.setAttribute('aria-hidden','true')
        output.replaceChildren(text.slice(0,i),cursor,text.slice(i))
      }else output.textContent=text
      const nextTop=follow?Math.max(0,output.scrollHeight-output.clientHeight):top
      if(output.scrollTop!==nextTop) output.scrollTop=nextTop
      if(output.scrollLeft!==left) output.scrollLeft=left
    }
    controls()
    if(focusNext===ref){
      focusNext=undefined
      output.focus({preventScroll:true})
    }
  }
  // One request at a time. A loss of confirmation discards the remaining
  // keystrokes. Refresh only reads and can never replay a write.
  async function pump(){
    if(busy || action?.kind==='manage' || !syncRef()) return
    if(!action && !loading && !link.waiting && !(ref && frameDue && !paused && !blocked)) return
    clearTimeout(timer)
    busy=true
    const id=ref,version=revision
    try{
      if(action) await changeAccess()
      else if(loading) await read()
      else if(link.waiting){
        const packet=link.take()
        if(packet.pane===pane) await terminal.input(id,packet)
        frameDue=true
      }else{
        frameDue=false
        const frame=await terminal.frame(id)
        if(syncRef() && version===revision && !action && !loading){
          if(link.state!=='up') feedback.textContent=''
          link.ok()
          paint(frame)
        }
      }
    }catch(error){
      if(syncRef() && version===revision && !action) lose(error)
    }finally{
      busy=false
      if(syncRef()){
        if(action || loading || link.waiting || (frameDue && !paused && !blocked)) void pump()
        else if(ref && !paused && !blocked && link.state!=='lost') timer=setTimeout(()=>{frameDue=true;sync()},link.state==='up'?interval:wait)
      }
    }
  }
  function enqueue(...items){
    const current=pane
    if(!current || !syncRef() || pane!==current || action || paused || blocked || loading) return
    const pushed=link.push(current,items)
    if(pushed==='full'){
      pauseTerminal('Input was too fast. Queued keys were cleared. Refresh and check the output.')
      return
    }
    if(!pushed) return
    feedback.textContent=''
    void pump()
    return true
  }
  root.onkeydown=e=>e.stopPropagation()
  refresh.onclick=()=>{
    if(!syncRef() || action || loading) return
    if(link.waiting){
      link.drop()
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
  window.addEventListener('offline',()=>{
    if(!pane || !valid()) return
    clearTimeout(timer)
    lose(new Error('offline'))
    if(!busy) timer=setTimeout(()=>{frameDue=true;sync()},wait)
  },{signal})
  window.addEventListener('online',()=>{
    if(!ref || link.state==='up' || !valid()) return
    link.retry()
    frameDue=true
    void pump()
  },{signal})
  queueMicrotask(sync)
  return view
}

// Map Mac editing gestures to terminal equivalents. Desktop shortcuts stay
// with the viewer. Only terminal key names or printable text leave this view.
function keyboard({panel,output,feedback,platform,enqueue,signal,holdViewport}){
  const get=q=>panel.querySelector(q)
  const toggle=get('.sv-keyboard-toggle'),deck=get('.sv-keyboard'),strip=get('.sv-keys')
  const field=get('.sv-type'),native=get('.sv-native'),layout=get('.sv-layout')
  const paste=get('.sv-paste'),review=get('.sv-paste-review'),draft=get('.sv-paste-text'),issue=get('.sv-paste-review span')
  const mode=get('.sv-modes'),letters=get('.sv-letters'),mods=get('.sv-mods')
  const names={macos:'Mac',linux:'Linux',windows:'Windows'}
  const automatic=Object.hasOwn(names,platform)?platform:''
  layout.options[0].textContent=automatic?names[automatic]+' · Auto':'Auto'
  const armed=new Set(),legend=get('.sv-legend')
  const symbols={Ctrl:'⌃',Alt:'⌥',Shift:'⇧',Command:'⌘'}
  const shifted=Object.fromEntries([..."1234567890-=[]\\;',./`"].map((c,i)=>[c,'!@#$%^&*()_+{}|:"<>?~'[i]]))
  let page='abc',locked=true,composing=false,caps=false,exitTab=false,revision=0
  const displayChar=value=>armed.has('Shift') && shifted[value] || (caps!==armed.has('Shift')?value.toUpperCase():value)
  // Keep pointer input in place. Moving focus back to the terminal on each
  // click can pan the page to its caret, especially on a phone. Tab and
  // keyboard activation retain their normal focus behavior.
  for(const type of ['pointerdown','mousedown']) panel.addEventListener(type,e=>{
    const active=document.activeElement
    if(active!==output && active!==field) return
    if(e.target.closest('.sv-controls button,.sv-tools>.sv-paste') ||
      (active===output && e.target.closest('.sv-keyboard-toggle'))) e.preventDefault()
  },{signal})
  const mac=()=>(layout.value||automatic)==='macos'
  const action=(parent,name,handler)=>{
    const button=document.createElement('button')
    button.type='button'
    button.textContent=name
    button.onclick=event=>{
      if(locked || signal.aborted || !button.isConnected || button.closest('[hidden]')) return
      handler(event)
    }
    parent.append(button)
    return button
  }
  const chars=(row,values)=>{
    for(const value of values){
      const button=action(row,value,event=>send(displayChar(value),undefined,event))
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
    if(!show && !deck.hidden) holdViewport()
    toggle.setAttribute('aria-expanded',String(show))
    toggle.setAttribute('aria-label',show?'Hide keyboard':'Show keyboard')
    toggle.title=toggle.getAttribute('aria-label')
    toggle.querySelector('span').textContent=show?'Hide':'Keyboard'
    deck.hidden=!show
    armed.clear()
    caps=false
    if(show && !letters.children.length) draw()
    else update()
  }
  function update(){
    mods.hidden=deck.hidden && document.activeElement!==field
    for(const el of mods.children){
      const name=el.dataset.mod
      el.hidden=name==='Command' && !mac()
      if(mac()) el.dataset.symbol=symbols[name]
      else delete el.dataset.symbol
      el.setAttribute('aria-pressed',String(armed.has(name)))
      el.setAttribute('aria-label',name==='Alt' && mac()?'Option':name)
    }
    get('[data-caps]')?.setAttribute('aria-pressed',String(caps))
    legend.textContent=mac()?'⌘ ← → line edges · ⌘ ↑ ↓ page · ⌘ ⌫ erase to start · ⌥ ← → words · ⌘ A C V select, copy, paste':
      'Ctrl and Alt apply to the next key. Press Esc then Tab to leave the terminal.'
    for(const el of letters.querySelectorAll('[data-char]')){
      const value=displayChar(el.dataset.char)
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
      const lock=action(bottom,'Caps',()=>{caps=!caps;update()})
      lock.dataset.caps=''
      lock.title='Caps Lock'
      chars(bottom,'-/')
      key(bottom,' ','Space').setAttribute('aria-label','Space')
      chars(bottom,'.,')
    }else if(page==='symbols'){
      // Four rows in every layout. Switching back from symbols at the
      // bottom of the page must not clamp the outer scroll position.
      for(const values of ['1234567890','!@#$%^&*()','-_+=[]{}<>?',"/\\|~\x60:;\"'.,"]) chars(row(),values)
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
  for(const name of ['Ctrl','Alt','Shift','Command']){
    const button=action(mods,name,()=>{
      if(!mac() && name==='Command') return
      if(armed.has(name)) armed.delete(name)
      else armed.add(name)
      update()
    })
    button.dataset.mod=name
  }
  for(const [id,label] of [['abc','ABC'],['symbols','123 / #'],['fn','Fn']]){
    action(mode,label,()=>{if(page!==id){page=id;draw()}}).dataset.page=id
  }

  // Mac shortcuts that have a terminal equivalent. Do not invent a tmux
  // "Command" prefix or forward unrelated system shortcuts to the host.
  const commandKeys={ArrowLeft:'C-a',ArrowRight:'C-e',ArrowUp:'PageUp',ArrowDown:'PageDown',
    Home:'Home',End:'End',Backspace:'C-u',Delete:'C-k',z:'C-_',k:'C-l'}
  const optionKeys={ArrowLeft:'M-b',ArrowRight:'M-f',Backspace:'M-BSpace',Delete:'M-d'}
  function commandName(key){
    return key.length===1?key.toLowerCase():key
  }
  function selected(){
    const sel=window.getSelection()
    return sel && !sel.isCollapsed && output.contains(sel.anchorNode) && output.contains(sel.focusNode)?sel.toString():''
  }
  function closePaste(){
    if(!review.hidden) holdViewport()
    review.hidden=true
    draft.value=issue.textContent=''
  }
  // Validate the entire controller paste before queuing any literal packets.
  // No terminal control codes, implicit Enter, or writes to a system clipboard.
  function insertPaste(text,reviewed=false){
    if(locked || composing || signal.aborted) return
    revision++
    exitTab=false
    armed.clear()
    update()
    feedback.textContent=issue.textContent=''
    const error=message=>{(review.hidden?feedback:issue).textContent=message}
    if(typeof text!=='string' || !text) return error('Copy some text on this device first.')
    if(text.length>16000 || bytes(text)>16000) return error('Paste up to 16,000 UTF-8 bytes at a time.')
    const clean=text.replace(/\r\n|[\n\r\t\u2028\u2029]/g,' ')
    if(!printable(clean)) return error('Paste plain text without terminal control characters.')
    if(!reviewed && clean!==text) return showPaste(clean)
    // A four-byte character must reach the same 512-byte packet intact.
    const packets=[]
    let part='',size=0
    for(const char of clean){
      const n=char.codePointAt(0),width=n<128?1:n<2048?2:n<65536?3:4
      if(size+width>512){packets.push({text:part});part='';size=0}
      part+=char
      size+=width
    }
    packets.push({text:part})
    if(enqueue(...packets)){
      closePaste()
      if(reviewed) output.focus({preventScroll:true})
    }
  }
  function showPaste(value){
    draft.value=value
    feedback.textContent=issue.textContent=''
    review.hidden=false
    if(!matchMedia('(pointer:coarse)').matches) draft.focus({preventScroll:true})
  }
  paste.onclick=event=>{
    if(locked || composing || !event.isTrusted) return
    if(!review.hidden){draft.focus({preventScroll:true});return}
    revision++
    void clipboardKey('v',event)
  }
  get('.sv-paste-send').onclick=()=>{if(!review.hidden) insertPaste(draft.value,true)}
  function cancelPaste(){
    revision++
    closePaste()
    paste.focus({preventScroll:true})
  }
  get('.sv-paste-cancel').onclick=cancelPaste
  review.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();cancelPaste()}}
  draft.oninput=()=>{issue.textContent=''}
  async function clipboardKey(key,gesture){
    const version=revision
    const live=()=>version===revision && !locked && panel.isConnected && !signal.aborted && !document.hidden
    if(!gesture?.isTrusted || !live()) return
    if(key==='a'){
      const range=document.createRange(),sel=window.getSelection()
      range.selectNodeContents(output)
      sel.removeAllRanges()
      sel.addRange(range)
      return
    }
    try{
      if(key==='c'){
        const text=selected()
        if(!text){feedback.textContent='Select terminal output to copy. Use Ctrl + C to interrupt.';return}
        await navigator.clipboard.writeText(text)
        if(live()) feedback.textContent='Selection copied.'
      }else{
        const text=await navigator.clipboard.readText()
        if(live()) insertPaste(text)
      }
    }catch{
      if(live()){
        if(key==='c') feedback.textContent='Use Copy on the selected output.'
        else showPaste('')
      }
    }
  }
  function send(value,event,gesture){
    if(locked || signal.aborted) return
    const command=mac() && (armed.has('Command') || event?.metaKey)
    const ctrl=armed.has('Ctrl') || event?.ctrlKey,alt=armed.has('Alt') || event?.altKey
    const shift=armed.has('Shift') || event?.shiftKey
    const prefix=(ctrl?'C-':'')+(alt?'M-':'')
    revision++
    exitTab=false
    if(armed.size){armed.clear();update()}
    let packet
    if(command){
      const key=commandName(value)
      if(!prefix && !shift && Object.hasOwn(commandKeys,key)) packet={key:commandKeys[key]}
      else if(!prefix && !shift && ['a','c','v'].includes(key)) return void clipboardKey(key,gesture)
    }else if(mac() && alt && !ctrl && !shift && Object.hasOwn(optionKeys,value)){
      packet={key:optionKeys[value]}
    }else if(value==='Shift+Tab' || (value==='Tab' && shift && !prefix)){
      packet={key:'BTab'}
    }else if(Object.hasOwn(special,value) || /^F([1-9]|1[0-2])$/.test(value)){
      packet={key:prefix+(shift?'S-':'')+(special[value]||value)}
    }else if(value===' ' && prefix){
      packet={key:prefix+'Space'}
    }else if(/^[A-Za-z]$/.test(value) && prefix){
      packet={key:prefix+(shift && !ctrl?value.toUpperCase():value.toLowerCase())}
    }else if((ctrl && value.length===1 && '2345678@[\\]^_/?'.includes(value)) ||
             (!ctrl && alt && /^[!-~]$/.test(value))){
      packet={key:prefix+value}
    }else if(!prefix && [...value].length===1 && line(value)) packet={text:value}
    if(packet) enqueue(packet)
    else feedback.textContent=command?'Use ⌘ with arrows, delete, A, C, V, K or Z.':'That combination is unavailable in this terminal.'
  }
  function literal(text){
    revision++
    exitTab=false
    if(!line(text)){feedback.textContent=limit;return}
    if(armed.size && [...text].length===1) send(displayChar(text))
    else if(armed.size){armed.clear();update();feedback.textContent='Modifiers cleared. Paste again.'}
    else enqueue({text})
  }
  toggle.onclick=()=>{
    if(locked) return
    revision++
    setExpanded(deck.hidden)
  }
  layout.onchange=()=>{revision++;armed.clear();caps=false;update()}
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
    if(document.activeElement===field){output.focus({preventScroll:true});return}
    setExpanded(false)
    prime()
    field.focus({preventScroll:true})
  }
  field.onfocus=()=>{
    native.setAttribute('aria-pressed','true')
    mods.hidden=false
  }
  field.onblur=()=>{
    native.setAttribute('aria-pressed','false')
    exitTab=false
    field.value=''
    composing=false
    if(deck.hidden){holdViewport();armed.clear();mods.hidden=true}
  }
  field.addEventListener('compositionstart',()=>{composing=true},{signal})
  field.addEventListener('compositionend',e=>{
    if(!composing) return
    composing=false
    if(e.data && document.activeElement===field) literal(e.data)
    prime()
  },{signal})
  const editingKey=type=>type==='deleteContentBackward'?'Backspace':type==='deleteContentForward'?'Delete':
    type==='insertLineBreak' || type==='insertParagraph'?'Enter':null
  field.onbeforeinput=e=>{
    if(e.isComposing || composing) return
    const name=editingKey(e.inputType)
    if(name && e.cancelable){e.preventDefault();send(name)}
  }
  field.oninput=e=>{
    if(e.isComposing || composing) return
    const text=field.value.replace(/^\u200b/,'')
    prime()
    if(locked || document.activeElement!==field || e.inputType==='insertCompositionText') return
    const name=editingKey(e.inputType)
    if(name) send(name)
    else if(e.inputType==='insertFromPaste') insertPaste(text)
    else if(text) literal(text)
  }
  output.onblur=()=>{exitTab=false}
  panel.addEventListener('focusout',e=>{if(!panel.contains(e.relatedTarget)) revision++},{signal})
  panel.onkeydown=e=>{
    e.stopPropagation()
    if(e.target!==output && e.target!==field) return
    if(e.isComposing || e.keyCode===229 || composing) return
    const key=e.key,lower=key.toLowerCase()
    if(['Control','Alt','Meta','Shift','CapsLock','Fn','AltGraph'].includes(key)) return
    if(exitTab && key==='Tab'){exitTab=false;return}
    exitTab=false
    // Browser/system shortcuts remain local. Let real copy and paste invoke
    // the browser's trusted clipboard events, including on the device field.
    if(e.metaKey){
      if(!mac() || e.ctrlKey || e.altKey || e.shiftKey) return
      if(lower==='a'){
        e.preventDefault()
        if(!e.repeat) void clipboardKey('a',e)
        return
      }
      if(!Object.hasOwn(commandKeys,commandName(key))) return
    }
    if(e.ctrlKey && !e.altKey && lower==='r' && !/Mac|iPhone|iPad/.test(navigator.platform)) return
    if(e.ctrlKey && !e.altKey && (lower==='v' || lower==='c' && selected())) return
    const named=Object.hasOwn(special,key) || /^F([1-9]|1[0-2])$/.test(key)
    const printableKey=[...key].length===1 && line(key)
    const international=e.getModifierState('AltGraph') || (e.altKey && !e.ctrlKey && printableKey && key.codePointAt(0)>127)
    if(!named && !printableKey) return
    if(!named && e.target===field && (international || !e.altKey && !e.ctrlKey && !e.metaKey && !armed.size)) return
    e.preventDefault()
    if(e.repeat && (key==='Enter' || key==='Escape' || e.metaKey || e.ctrlKey && !named)) return
    const leave=key==='Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !armed.size
    send(armed.has('Shift') && printableKey?displayChar(key):key,international?undefined:e)
    exitTab=leave
  }
  panel.onpaste=e=>{
    if(review.contains(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    insertPaste(e.clipboardData?.getData('text/plain'))
  }
  field.ondrop=output.ondrop=e=>e.preventDefault()
  setExpanded(false)
  return {
    lock(value){
      if(value===locked && toggle.disabled===value) return
      locked=value
      if(value) this.reset()
      toggle.disabled=field.disabled=native.disabled=paste.disabled=get('.sv-controls').disabled=value
    },
    reset(){
      revision++
      closePaste()
      exitTab=false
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
