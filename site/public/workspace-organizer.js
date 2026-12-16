// On-demand, owner-only organizer. Never place note text in chat or browser storage.
import {libraryHeader,libraryBlank} from '/sidebar.js'

const el=(tag,cls,...items)=>{
  const node=document.createElement(tag)
  if(cls) node.className=cls
  node.append(...items)
  return node
}
const row=(...items)=>el('div','org-row',...items)
const small=value=>el('small','',value)
const button=(label,onClick,cls='minor')=>{
  const node=el('button',cls,label)
  node.type='button'
  node.onclick=onClick
  return node
}
const when=value=>new Date(value).toLocaleString(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'})
const duration=seconds=>[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
const clock=seconds=>duration(seconds).map(n=>String(n).padStart(2,'0')).join(':')
const label=seconds=>duration(seconds).map((n,i)=>n?n+' '+['hr','min','sec'][i]:'').filter(Boolean).join(' ')

export function organizer({references,recordingKey,task,run,status,canPlan,openPlan,canSchedule}){
  const host=document.getElementById('organizer')
  const dialog=el('dialog','org-dialog')
  dialog.setAttribute('aria-labelledby','org-title')
  dialog.addEventListener('keydown',event=>event.stopPropagation())
  document.body.append(dialog)
  let current,owner=false,version=0,loadedAt,items,busy=false,pending=false,kind='notes',interval
  const now=()=>items.now+performance.now()-loadedAt

  let editor,library,notesTab,timersTab,visit=0
  const filters=()=>library?{notePage:library.page,noteQuery:library.query,noteFilter:library.filter}:{}
  function dropLibrary(){
    library?.dispose()
    library=undefined
  }
  function syncTabs(data){
    if(notesTab) notesTab.textContent='Notes · '+(data.noteCount??data.totalNotes)
    if(timersTab) timersTab.textContent='Timers · '+data.totalTimers
  }
  function displayChanges(){
    if(library && items?.libraryV1){
      syncTabs(items)
      library.update(items)
    }else paint()
  }

  async function mountLibrary(body){
    const scope=version
    const active=()=>scope===version && owner && kind==='notes' && body.isConnected
    const load=async data=>{
      let value,error
      await run(async()=>{
        if(!active() || host.hidden) return
        try{value=await task('organizer',{timerPage:items?.timerPage||0,...data})}
        catch(e){error=e;throw e}
      },false)
      if(error) throw error
      if(!active() || host.hidden || !value) throw new Error('Reopen Notes when the workspace is ready.')
      items=value
      loadedAt=performance.now()
      syncTabs(items)
      return value
    }
    try{
      const [{noteLibrary},{noteLines}]=await Promise.all([import('/note-library.js'),import('/note-lines.js')])
      if(!active()) return
      const plan=async({note,line,text,kind},signal)=>{
        const origin=visit
        const available=()=>active() && origin===visit && !signal?.aborted && !document.hidden &&
          !host.hidden && !dialog.open && !busy && canPlan()
        const displayed=()=>items?.notes.find(n=>n.id===note.id && n.version===note.version)
        const source=displayed()
        const stale='This task changed or is no longer open. Refresh Notes and choose it again.'
        if(!available()) throw new Error('Reconnect to the owner workspace and try again.')
        if(!source?.version || !noteLines(source.text).some(t=>t.line===line && !t.checked)) throw new Error(stale)
        let proof,error
        // Never include the draft, other lines or the current search in this read.
        await run(async()=>{
          if(!available()) return
          try{
            proof=await task('organizer',{op:'draft',id:source.id,version:source.version,checkLine:line},undefined,signal)
          }catch(e){error=e}
        },false)
        if(signal?.aborted) return false
        if(!available()) throw new Error('Reopen Notes in the owner workspace and choose this task again.')
        if(error?.status) throw error
        if(!proof) throw new Error('Couldn’t verify this task. Refresh Notes and try again.')
        // Earlier coordinators return the whole immutable note for a draft read.
        if(displayed()!==source || proof.note?.id!==source.id || proof.note.version!==source.version ||
          (proof.openLine===undefined?proof.note.text!==source.text:proof.openLine!==line))
          throw new Error(stale)
        // The inline task picker is removed on success. Give the native
        // dialog a persistent focus target to restore when it closes.
        body.querySelector('.nl-card[data-note="'+CSS.escape(source.id)+'"] .nl-plan')?.focus({preventScroll:true})
        return openPlan(kind,text)
      }
      library=noteLibrary(body,{load,status,blank:libraryBlank('notes',createNote),
        plan:openPlan?plan:undefined,canSchedule,
        edit:(item,event)=>note(item,event?.detail>0),
        remove:item=>remove(item,'notes'),
        copy:item=>copyNote(item,active)
      })
      library.update(items)
      openLinked()
    }catch{
      if(active()){
        dropLibrary()
        const retry=button('Try loading notes again',()=>{retry.disabled=true;void mountLibrary(body)})
        body.replaceChildren(retry)
      }
    }
  }
  function close(){
    opening=undefined
    editor?.dispose()
    editor=undefined
    dialog.removeAttribute('aria-label')
    dialog.setAttribute('aria-labelledby','org-title')
    if(dialog.open) dialog.close()
    dialog.replaceChildren()
  }
  dialog.addEventListener('close',()=>{if(!dialog.open) close()})
  dialog.addEventListener('cancel',event=>{
    if(editor){event.preventDefault();editor.requestClose()}
  })
  window.addEventListener('pagehide',close)
  new MutationObserver(()=>{if(host.hidden && (dialog.open||editor||opening)) close()}).observe(host,{attributes:true,attributeFilter:['hidden']})
  function form(title,description,children,caption,build,{danger=false}={}){
    const h=el('h2','',title)
    h.id='org-title'
    const cancel=button('Cancel',close,'minor')
    cancel.autofocus=danger
    const save=el('button',danger?'org-danger':'',caption)
    save.type='submit'
    const error=el('p','org-error')
    error.setAttribute('role','alert')
    const node=el('form','',h,el('p','',description),...children,error,row(cancel,save))
    node.onsubmit=event=>{
      event.preventDefault()
      error.textContent=''
      try{void request(build())}
      catch(e){error.textContent=e.message}
    }
    dialog.replaceChildren(node)
    dialog.showModal()
  }
  function adapter(item){
    return item?{op:'edit',id:item.id,version:item.version}:{op:'create'}
  }
  const noteId=()=>/^#organizer\/note\/(new|[a-f0-9-]{36})$/i.exec(location.hash)?.[1]
  let opening
  async function note(item,pointer,linked){
    if(editor || opening || !owner || host.hidden || busy || dialog.open) return
    const scope=version,ticket=opening={}
    const current=()=>scope===version && owner && !host.hidden && (opening===ticket || editor===ticket.editor && !!editor)
    let queue=Promise.resolve()
    const request=(data,endpoint='organizer')=>{
      // Keep the portal’s session and pairing checks for every read and
      // write. Coalesce saves in the editor, serialize them with previews.
      const next=queue.then(async()=>{
        let value,error
        if(!current()) throw new Error('Reopen Notes in this workspace.')
        await run(async()=>{
          if(!current()) return
          try{value=await task(endpoint,data)}
          catch(e){error=e;throw e}
        },false)
        if(error) throw error
        if(!current() || !value) throw new Error('Reconnect to this workspace and try again.')
        return value
      })
      queue=next.catch(()=>{})
      return next
    }
    try{
      const {notePage}=await import('/note-editor.js')
      if(!current() || dialog.open) return
      const id=item?.id || (linked!=='new'?linked:undefined)
      const data=items?.autosave || linked?await request({op:'draft',id}):{note:item,writing:items?.writing}
      const recovery=await recordingKey?.()
      if(!current() || (linked && noteId()!==linked)) return
      if(id && (data.note?.id!==id || !data.note.version)) throw Error('Refresh Notes to open this note.')
      editor=ticket.editor=notePage(host,{...data,references,recordingKey:recovery,pointer,portal:true,request,
        filters:()=>({notePage:items?.notePage||0,timerPage:items?.timerPage||0,...filters()}),
        refresh:result=>{
          items=result
          loadedAt=performance.now()
          pending=false
        },
        closed:(id,saved)=>{
          if(editor!==ticket.editor) return
          editor=undefined
          if(saved && data.autosave){
            if(library) void library.reload()
            else void requestList()
          }else if(saved) displayChanges()
          if(saved) status('Note saved.')
        }
      })
    }catch(e){
      if(current()){
        if(linked && noteId()===linked) history.replaceState(null,'',location.pathname+location.search+'#organizer')
        status(e.message||'Could not open the note editor. Reload and try again.',true)
      }
    }finally{if(opening===ticket) opening=undefined}
  }
  const requestList=()=>request({op:'list'})
  function openLinked(){
    const target=noteId()
    if(target && !host.hidden && items && owner && !editor && !busy) void note(undefined,false,target)
  }
  window.addEventListener('luma-leave-note',event=>{
    if(!editor || host.hidden) return
    if(editor.dirty){
      event.preventDefault()
      editor.restore()
      editor.requestClose()
    }else close()
  })
  function timer(item){
    const controls=['Hours','Minutes','Seconds'].map((name,index)=>{
      const control=el('input')
      Object.assign(control,{type:'number',inputMode:'numeric',min:'0',max:index?'59':'24',required:true,step:'1'})
      return el('label','',name,control)
    })
    const fields=controls.map(node=>node.querySelector('input'))
    const set=seconds=>duration(seconds).forEach((n,i)=>fields[i].value=n)
    set(item?.seconds||1500)
    const quick=row(...[300,900,1500,3600].map(n=>button(label(n),()=>set(n),'org-pick')))
    form(item?'Restart timer':'New timer',item?'This replaces the current timer and starts counting down again.':
      'The timer runs on the coordinator for up to 24 hours.',[quick,el('div','org-clock-fields',...controls)],
      item?'Restart timer':'Start timer',()=>{
        const [hours,minutes,seconds]=fields.map(field=>field.valueAsNumber)
        const value=hours*3600+minutes*60+seconds
        if(!Number.isInteger(value)||value<1||value>86400) throw new Error('Choose between one second and 24 hours.')
        return {...adapter(item),kind:'timers',seconds:value}
      })
  }
  function remove(item,type){
    const isNote=type==='notes'
    const prompt=isNote?'Delete note':item.endsAt>now()?'Stop timer':'Dismiss timer'
    form(prompt+'?',isNote?'This removes the coordinator’s copy. A request receipt or goal may still include the original text.':
      'This removes the timer from the coordinator.',[],prompt,()=>({op:'remove',kind:type,id:item.id,version:item.version}),{danger:true})
  }
  async function request(data){
    if(!owner || busy) return
    const token=version
    let started=false
    busy=true
    host.setAttribute('aria-busy','true')
    const active=dialog.open?dialog:host
    const controls=[...active.querySelectorAll('button:enabled,textarea:enabled,input:enabled')]
    controls.forEach(node=>node.disabled=true)
    const wait=event=>event.preventDefault()
    if(dialog.open) dialog.addEventListener('cancel',wait)
    try{
      await run(async()=>{
        if(token!==version || !owner) return
        started=true
        try{
          const result=await task('organizer',{notePage:items?.notePage||0,timerPage:items?.timerPage||0,...filters(),...data})
          if(token!==version || !owner) return
          items=result
          loadedAt=performance.now()
          pending=false
          close()
          displayChanges()
          if(data.op!=='list') status(data.op==='remove'?'Removed from the coordinator.':data.kind==='notes'?'Note saved.':'Timer started.')
        }catch(e){
          if(token===version && dialog.open) dialog.querySelector('.org-error').textContent=e.message
          throw e
        }
      },false)
    }finally{
      controls.forEach(node=>node.disabled=false)
      dialog.removeEventListener('cancel',wait)
      if(token===version){
        busy=false
        host.removeAttribute('aria-busy')
        if(!started && !items) pending=true
        if(!items) paint()
        else openLinked()
      }
    }
  }

  async function copyNote(item,active){
    const scope=version
    const current=()=>scope===version && owner && !host.hidden && active() && !dialog.open
    if(!current()) return
    try{
      await navigator.clipboard.writeText(item.text)
      if(current()) status('Note copied.')
    }catch{
      if(!current()) return
      // A rendered checkbox, folded paragraph or tag chip loses source text
      // when selected. Always offer the complete original for manual copy.
      const title=el('h2','','Copy note')
      title.id='org-title'
      const source=el('textarea')
      source.readOnly=true
      source.rows=8
      source.value=item.text
      source.setAttribute('aria-label','Original note')
      dialog.replaceChildren(title,el('p','','Use your keyboard or the selection menu to copy the full note.'),
        source,row(button('Done',close,'')))
      dialog.showModal()
      source.focus()
      source.select()
    }
  }

  function noteCard(item){
    const body=el('p','org-note',item.text)
    const copy=button('Copy',()=>copyNote(item,()=>body.isConnected))
    return el('article','org-card',small((item.updatedAt?'Edited ':'')+when(item.updatedAt||item.createdAt)),
      body,row(button('Edit',event=>note(item,event.detail>0)),copy,button('Delete',()=>remove(item,'notes'),'org-danger')))
  }
  function timerCard(item){
    const value=el('time')
    value.dateTime=new Date(item.endsAt).toISOString()
    const bar=el('progress')
    bar.max=item.seconds
    bar.setAttribute('aria-label','Time remaining')
    const stop=button('Stop',()=>remove(item,'timers'),'org-danger')
    const card=el('article','org-card org-timer',
      row(value,el('span','',label(item.seconds))),bar,small(''),row(button('Restart',()=>timer(item)),stop))
    card.update=timestamp=>{
      const left=Math.max(0,Math.ceil((item.endsAt-timestamp)/1000))
      value.textContent=left?clock(left):'Finished'
      bar.value=left
      bar.setAttribute('aria-valuetext',left?label(left):'Finished')
      card.querySelector('small').textContent=(left?'Ends ':'Ended ')+when(item.endsAt)
      stop.textContent=left?'Stop':'Dismiss'
      card.classList.toggle('elapsed',left===0)
    }
    return card
  }
  function tick(){
    clearTimeout(interval)
    if(!items || kind!=='timers' || host.hidden || document.hidden) return
    const timestamp=now()
    for(const card of host.querySelectorAll('.org-timer')) card.update(timestamp)
    if(items.timers.some(timer=>timer.endsAt>timestamp)) interval=setTimeout(tick,1000)
  }
  document.addEventListener('visibilitychange',tick)
  new MutationObserver(tick).observe(host,{attributes:true,attributeFilter:['hidden']})
  function tabs(type,name,total){
    const b=button(name+(items?' · '+total:''),()=>{
      kind=type
      paint()
      host.querySelector('[aria-pressed=true]')?.focus()
    },'org-tab')
    b.setAttribute('aria-pressed',String(type===kind))
    return b
  }
  const createNote=event=>note(undefined,event.detail>0)
  function paint(){
    dropLibrary()
    clearTimeout(interval)
    const notes=kind==='notes',create=notes?createNote:()=>timer()
    const intro=libraryHeader(kind,owner?create:null)
    if(!owner){
      host.replaceChildren(intro,el('p','',current?'Only the Constellation owner can access the coordinator’s notes and timers.':'Checking your Constellation access…'))
      return
    }
    notesTab=tabs('notes','Notes',items?.noteCount??items?.totalNotes)
    timersTab=tabs('timers','Timers',items?.totalTimers)
    const header=row(notesTab,timersTab)
    const refresh=button('Refresh',()=>library?library.reload():request({op:'list'}),'quiet')
    refresh.id='refresh-organizer'
    header.append(small('On this coordinator · Owner only'),refresh)
    intro.lastElementChild.id=notes?'new-note':'new-timer'
    host.replaceChildren(intro,header)
    if(!items){
      if(busy || pending){
        const placeholder=el('div','luma-skeleton')
        placeholder.setAttribute('role','status')
        placeholder.setAttribute('aria-label','Loading notes and timers')
        host.append(placeholder)
      }else host.append(el('p','org-empty','Refresh to load your notes and timers.'))
      return
    }
    if(notes && items.libraryV1){
      const body=el('div','org-library',el('div','luma-skeleton'))
      host.append(body)
      void mountLibrary(body)
      return
    }
    const cards=items[kind].map(notes?noteCard:timerCard)
    if(!cards.length) host.append(libraryBlank(kind,create))
    else host.append(el('div','org-list '+kind,...cards))
    const total=notes?items.totalNotes:items.totalTimers
    if(total>items.pageSize){
      const key=notes?'notePage':'timerPage'
      const page=items[key],pages=Math.ceil(total/items.pageSize)
      const select=async n=>{
        await request({op:'list',[key]:n})
        host.querySelector('[aria-pressed=true]')?.focus()
      }
      const prev=button('Previous',()=>select(page-1)),next=button('Next',()=>select(page+1))
      prev.disabled=page===0
      next.disabled=page>=pages-1
      host.append(row(prev,small('Page '+(page+1)+' of '+pages),next))
    }
    tick()
  }
  function reset(){
    dropLibrary()
    notesTab=timersTab=undefined
    version++
    current=items=undefined
    busy=owner=pending=false
    kind='notes'
    clearTimeout(interval)
    close()
    host.removeAttribute('aria-busy')
    host.replaceChildren()
  }
  function render(state){
    const allowed=state.account?.id==='owner' && state.account.role!=='member'
    if(current===state.self && owner===allowed){
      library?.syncPlan?.()
      if(pending && owner && !host.hidden && !busy) void open()
      return
    }
    const requested=pending || !host.hidden
    reset()
    current=state.self
    owner=allowed
    paint()
    if(requested && owner) void open()
  }
  function open(){
    visit++
    if(!current) pending=true
    if(!current || !owner) return paint()
    if(busy || editor) return
    pending=false
    if(noteId() && items) return openLinked()
    if(library) return library.reload()
    const load=request({op:'list'})
    if(!items) paint()
    return load
  }
  return {render,open,reset}
}
