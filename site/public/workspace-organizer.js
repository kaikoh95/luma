// On-demand, account-scoped organizer. Never place note text in chat or browser storage.
import {currentWorkspace,workspacePath} from '/workspace-routes.js'
import {libraryHeader,libraryBlank,openingNotePage} from '/sidebar.js'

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

// The host resolves each request from the established pairing. Never send
// the account ID as a selector. It only scopes the local UI between updates.
function accountFor(state){
  if(typeof state.self!=='string' || !state.self.trim()) return
  const {id,role}=state.account||{}
  if(id==='owner' && (role==='owner' || role===undefined)) return id
  if(role==='member' && typeof id==='string' &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return id
}

export function organizer({references,recordingKey,task,run,read=run,editorRun=run,reopen,status,canPlan,openPlan,canSchedule}){
  const host=document.getElementById('organizer')
  const dialog=el('dialog','org-dialog')
  dialog.setAttribute('aria-labelledby','org-title')
  dialog.addEventListener('keydown',event=>event.stopPropagation())
  document.body.append(dialog)
  let current,accountId,version=0,items,busy=false,pending=false,unsupported=false
  let editor,library,visit=0
  // A pending navigation may defer a read. Never queue a write for later.
  const reads=new Set(['list','draft','published','previewHistory','previewRead'])
  const dispatch=(data,fn)=>data.op==='attachment'?fn():(reads.has(data.op)?read:run)(fn,false)
  const filters=()=>library?{notePage:library.page,noteQuery:library.query,noteFilter:library.filter}:
    {notePage:items?.notePage||0}
  function dropLibrary(){
    library?.dispose()
    library=undefined
  }
  function unavailableForMember(data,error){
    if(accountId==='owner' || data.op!=='list' || ![400,403,404].includes(error?.status)) return false
    unsupported=true
    pending=false
    items=undefined
    return true
  }
  function displayChanges(){
    if(library && items?.libraryV1) library.update(items)
    else paint()
  }

  async function mountLibrary(body){
    const scope=version
    const active=()=>scope===version && accountId && body.isConnected
    const load=async data=>{
      let value,error
      await dispatch(data,async()=>{
        if(!active() || host.hidden) return
        try{value=await task('organizer',data)}
        catch(e){
          if(active() && unavailableForMember(data,e)) return paint()
          error=e
          throw e
        }
      })
      if(error) throw error
      if(!active() || host.hidden || !value) throw new Error('Reopen Notes when the workspace is ready.')
      if(value.libraryV1) items=value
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
        ...(accountId==='owner' && openPlan?{plan,canSchedule}:{}),
        edit:(item,event)=>note(item,event?.detail>0),
        remove,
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
    host.querySelector('.nl-preview[open]')?.close()
    opening?.done()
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
  new MutationObserver(()=>{if(host.hidden && !editor?.parked) close()}).observe(host,{attributes:true,attributeFilter:['hidden']})
  function remove(item){
    if(!accountId || host.hidden || busy || dialog.open || editor) return
    const title=el('h2','','Delete note?')
    title.id='org-title'
    const cancel=button('Cancel',close)
    cancel.autofocus=true
    const save=el('button','org-danger','Delete note')
    save.type='submit'
    const error=el('p','org-error')
    error.setAttribute('role','alert')
    const message=el('p','',accountId==='owner'?
      'This removes the coordinator’s copy. A request receipt or goal may still include the original text.':
      'This removes your note from the host computer.')
    const form=el('form','',title,message,error,row(cancel,save))
    form.onsubmit=event=>{
      event.preventDefault()
      error.textContent=''
      void request({op:'remove',kind:'notes',id:item.id,version:item.version})
    }
    dialog.replaceChildren(form)
    dialog.showModal()
  }
  const noteId=()=>currentWorkspace().id
  let opening
  async function note(item,pointer,linked){
    if(editor || opening || !accountId || (accountId!=='owner' && !items) || host.hidden || busy || dialog.open) return
    const scope=version,ticket=opening={done:openingNotePage(host)}
    const current=()=>scope===version && accountId && (!host.hidden || editor?.parked) && (opening===ticket || editor===ticket.editor && !!editor)
    let queue=Promise.resolve()
    const request=(data,endpoint='organizer')=>{
      // Keep the portal’s session and pairing checks for every read and
      // write. Coalesce saves in the editor, serialize them with previews.
      const next=queue.then(async()=>{
        let value,error
        if(!current()) throw new Error('Reopen Notes in this workspace.')
        if(accountId!=='owner' && (endpoint!=='organizer' || !['draft','create','edit','publish','published'].includes(data.op)))
          throw new Error('This tool is unavailable for this account.')
        const send=async()=>{
          if(!current()) return
          try{value=await task(endpoint,data)}
          catch(e){error=e;throw e}
        }
        if(editor===ticket.editor && editor && data.op!=='attachment') await editorRun(send,false)
        else await dispatch(data,send)
        if(error) throw error
        if(!current() || !value) throw new Error('Reconnect to this workspace and try again.')
        return value
      })
      queue=next.catch(()=>{})
      return next
    }
    try{
      const id=item?.id || (linked!=='new'?linked:undefined)
      const [{notePage},data]=await Promise.all([
        import('/note-editor.js'),
        items?.autosave || linked?request({op:'draft',id}):{note:item,writing:items?.writing}
      ])
      if(!current() || dialog.open) return
      const owner=accountId==='owner'
      const recovery=owner?await recordingKey?.():undefined
      if(!current() || (linked && noteId()!==linked)) return
      if(id && (data.note?.id!==id || !data.note.version)) throw Error('Refresh Notes to open this note.')
      ticket.done()
      editor=ticket.editor=notePage(host,{...data,reopen,writing:owner?data.writing:undefined,
        previewHistoryV1:owner && data.previewHistoryV1,attachmentsV1:owner && data.attachmentsV1,
        references:owner?references:undefined,recordingKey:recovery,pointer,portal:true,request,
        filters,
        refresh:result=>{
          items=result
          pending=false
        },
        closed:(id,saved,published)=>{
          if(editor!==ticket.editor) return
          editor=undefined
          if(saved && data.autosave){
            if(library) void library.reload()
            else void requestList()
          }else if(saved) displayChanges()
          if(saved) status(published?'Published in your notebook.':published===false?'Draft saved.':'Note saved.')
        }
      })
    }catch(e){
      if(current()){
        if(linked && noteId()===linked) history.replaceState(null,'',workspacePath('organizer'))
        status(e.message||'Could not open the note editor. Reload and try again.',true)
      }
    }finally{
      ticket.done()
      if(opening===ticket) opening=undefined
    }
  }
  const requestList=()=>request({op:'list'})
  function openLinked(){
    const target=noteId()
    if(target && !host.hidden && items && accountId && !editor && !busy) void note(undefined,false,target)
  }
  window.addEventListener('luma-leave-note',event=>{
    if(!editor || host.hidden) return
    if(editor.park?.()) return
    if(editor.dirty || editor.busy){
      event.preventDefault()
      editor.restore()
      editor.requestClose(event.detail?.resume)
    }else close()
  })
  async function request(data){
    if(!accountId || busy) return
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
      await dispatch(data,async()=>{
        if(token!==version || !accountId) return
        started=true
        try{
          const result=await task('organizer',{...filters(),...data})
          if(token!==version || !accountId) return
          items=result
          unsupported=false
          pending=false
          close()
          displayChanges()
          if(data.op==='remove') status('Note deleted.')
        }catch(e){
          if(token!==version) return
          if(unavailableForMember(data,e)) return
          if(dialog.open) dialog.querySelector('.org-error').textContent=e.message
          throw e
        }
      })
    }finally{
      controls.forEach(node=>node.disabled=false)
      dialog.removeEventListener('cancel',wait)
      if(token===version){
        busy=false
        host.removeAttribute('aria-busy')
        if(!started && !items) pending=true
        if(!items || host.querySelector(':scope > .luma-skeleton')) paint()
        else openLinked()
      }
    }
  }

  async function copyNote(item,active){
    const scope=version
    const current=()=>scope===version && accountId && !host.hidden && active() && !dialog.open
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
    const body=el('div','org-note')
    const edit=(item,event)=>note(item,event.detail>0)
    const actions=row(button('Edit',event=>edit(item,event)),button('Delete',()=>remove(item),'org-danger'))
    const card=el('article','org-card',small((item.updatedAt?'Edited ':'')+when(item.updatedAt||item.createdAt)),body,actions)
    import('/note-library.js').then(({viewNoteButton,noteExcerpt})=>{
      if(!card.isConnected) return
      noteExcerpt(body,item.text)
      actions.prepend(viewNoteButton(card,item,{edit,status,
        copy:item=>copyNote(item,()=>body.isConnected),blocked:()=>host.hidden || busy || dialog.open || !!editor}))
    }).catch(()=>{if(card.isConnected) status('Couldn’t load note previews. Reopen Notes to try again.',true)})
    return card
  }
  const createNote=event=>note(undefined,event.detail>0)
  function paint(loading=false){
    dropLibrary()
    const create=accountId==='owner' || !!(accountId && items)
    const intro=libraryHeader('notes',create?createNote:null)
    if(!accountId){
      host.replaceChildren(intro,el('p','',current?'Notes are unavailable for this account.':'Checking your Constellation access…'))
      return
    }
    if(create) intro.lastElementChild.id='new-note'
    host.replaceChildren(intro)
    if(accountId!=='owner')
      host.append(el('p','library-info','Your notes are saved on this Constellation’s host computer.'))
    if(!items || loading){
      if(busy){
        const placeholder=el('div','luma-skeleton')
        placeholder.setAttribute('role','status')
        placeholder.setAttribute('aria-label','Loading notes')
        host.append(placeholder)
      }else{
        const retry=el('div','org-empty')
        if(unsupported) retry.append(el('p','','Personal notes are unavailable. Ask the host to update Luma, then try again.'))
        retry.append(button('Try loading notes again',requestList))
        host.append(retry)
      }
      return
    }
    if(items.libraryV1){
      const body=el('div','org-library',el('div','luma-skeleton'))
      host.append(body)
      void mountLibrary(body)
      return
    }
    // Earlier coordinators return a simple paginated list without filters.
    const cards=items.notes.map(noteCard)
    if(!cards.length) host.append(libraryBlank('notes',createNote))
    else host.append(el('div','org-list note-library',...cards))
    if(items.totalNotes>items.pageSize){
      const page=items.notePage,pages=Math.ceil(items.totalNotes/items.pageSize)
      const select=async notePage=>{
        const scope=version
        await request({op:'list',notePage})
        if(scope===version && !host.hidden)
          host.querySelector('.org-pages button:enabled')?.focus()
      }
      const prev=button('Previous',()=>select(page-1)),next=button('Next',()=>select(page+1))
      prev.disabled=page===0
      next.disabled=page>=pages-1
      host.append(el('div','org-row org-pages',prev,small('Page '+(page+1)+' of '+pages),next))
    }
  }
  function reset(){
    dropLibrary()
    version++
    current=accountId=items=undefined
    busy=unsupported=pending=false
    close()
    host.removeAttribute('aria-busy')
    host.replaceChildren()
  }
  function render(state){
    const allowed=accountFor(state)
    if(current===state.self && accountId===allowed){
      library?.syncPlan?.()
      if(pending && accountId && !host.hidden && !busy) void open()
      return
    }
    const requested=pending || !host.hidden
    if(current && !host.hidden && noteId()) history.replaceState(null,'',workspacePath('organizer'))
    reset()
    current=state.self
    accountId=allowed
    paint()
    if(requested && accountId) void open()
  }
  function open(){
    visit++
    if(!current) pending=true
    if(!current || !accountId) return paint()
    if(editor?.parked) return editor.resume()
    if(busy || editor) return
    pending=false
    if(noteId() && items) return openLinked()
    if(library) return library.reload()
    const load=request({op:'list'})
    if(!items?.notes.length) paint(true)
    return load
  }
  return {render,open,reset}
}
