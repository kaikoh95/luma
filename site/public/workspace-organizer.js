// On-demand, owner-only organizer. Never place note text in chat or browser storage.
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

export function organizer({task,run,status}){
  const host=document.getElementById('organizer')
  const dialog=el('dialog','org-dialog')
  dialog.setAttribute('aria-labelledby','org-title')
  dialog.addEventListener('keydown',event=>event.stopPropagation())
  document.body.append(dialog)
  let current,owner=false,version=0,loadedAt,items,busy=false,pending=false,kind='notes',interval
  const now=()=>items.now+performance.now()-loadedAt

  let editor
  function close(){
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
  dialog.addEventListener('click',event=>{
    if(editor && event.target===dialog) editor.requestClose()
  })
  window.addEventListener('pagehide',close)
  new MutationObserver(()=>{if(host.hidden && editor) close()}).observe(host,{attributes:true,attributeFilter:['hidden']})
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
  async function note(item,pointer){
    const scope=version
    let noteEditor
    try{({noteEditor}=await import('/note-editor.js'))}
    catch{if(scope===version) status('Could not open the note editor. Reload and try again.',true);return}
    if(!owner || scope!==version || host.hidden || busy || dialog.open) return
    const body=el('div')
    const current=()=>scope===version && owner && dialog.open && body.isConnected && !host.hidden
    const requestDraft=async data=>{
      let value,error
      await run(async()=>{
        if(!current()) return
        try{value=await task('organizer',data)}
        catch(e){error=e;throw e}
      },false)
      if(error) throw error
      if(!current() || !value) throw new Error('Reconnect to this workspace and try again.')
      return value
    }
    dialog.removeAttribute('aria-labelledby')
    dialog.setAttribute('aria-label',item?'Edit note':'New note')
    dialog.replaceChildren(body)
    dialog.showModal()
    editor=noteEditor(body,{text:item?.text||'',writing:items?.writing,close,
      generate:options=>requestDraft({...options,op:'insights'}),
      save:async text=>{
        const result=await requestDraft({notePage:items?.notePage||0,timerPage:items?.timerPage||0,
          ...adapter(item),kind:'notes',text})
        if(!current()) return
        items=result
        loadedAt=performance.now()
        pending=false
        paint()
        status('Note saved.')
      }
    })
    if(pointer) body.querySelector('.ne-draft:focus')?.toggleAttribute('data-quiet-focus',true)
  }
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
          const result=await task('organizer',{notePage:items?.notePage||0,timerPage:items?.timerPage||0,...data})
          if(token!==version || !owner) return
          items=result
          loadedAt=performance.now()
          pending=false
          close()
          paint()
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
      }
    }
  }

  function noteCard(item){
    const body=el('p','org-note',item.text)
    const copy=button('Copy',async()=>{
      try{await navigator.clipboard.writeText(item.text);status('Note copied.')}
      catch{
        if(body.isConnected){
          const selection=window.getSelection()
          selection?.selectAllChildren(body)
          status('Use your keyboard to copy the selected note.',true)
        }
      }
    })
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
  function paint(){
    clearTimeout(interval)
    const title=el('h1','','Notes & timers')
    const intro=el('div','page-title',title)
    if(!owner){
      host.replaceChildren(intro,el('p','',current?'Only the pool owner can access the coordinator’s notes and timers.':'Checking your pool access…'))
      return
    }
    const notes=kind==='notes'
    const header=row(tabs('notes','Notes',items?.totalNotes),tabs('timers','Timers',items?.totalTimers))
    const refresh=button('Refresh',()=>request({op:'list'}),'quiet')
    refresh.id='refresh-organizer'
    header.append(refresh)
    const create=button(notes?'New note':'New timer',event=>notes?note(undefined,event.detail>0):timer(),'')
    create.id=notes?'new-note':'new-timer'
    intro.append(create)
    host.replaceChildren(intro,el('p','','Luma’s notes and timers on this coordinator. Only the pool owner has access.'),header)
    if(!items){
      host.append(el('p','org-empty',busy||pending?'Loading from the coordinator…':'Refresh to load your notes and timers.'))
      return
    }
    const cards=items[kind].map(notes?noteCard:timerCard)
    if(!cards.length) host.append(el('p','org-empty',notes?'Save your first note here.':'Start a countdown on the coordinator.'))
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
    const allowed=state.account?.id==='owner'
    if(current===state.self && owner===allowed){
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
    if(!current) pending=true
    if(!current || !owner) return paint()
    if(busy || editor) return
    pending=false
    const load=request({op:'list'})
    if(!items) paint()
    return load
  }
  return {render,open,reset}
}
