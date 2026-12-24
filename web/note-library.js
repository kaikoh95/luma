import {notePreview,longNotePreview} from '/note-rich.js'
import {noteLines,noteTags,noteTagSpans} from '/note-lines.js'

const icons={
  search:'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0Zm-2 6 6 6',
  clear:'m6 6 12 12M6 18 18 6',
  pin:'m15 3 6 6-4 1-4 5v4L5 11h4l5-4 1-4Zm-6 12-6 6',
  view:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  clip:'m20 11-8.8 8.8a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 1 1-2.8-2.8l8.5-8.5',
  edit:'m16 4 4 4M4 20l5-1L21 7a1.5 1.5 0 0 0 0-2l-2-2a1.5 1.5 0 0 0-2 0L5 15l-1 5Z',
  share:'M12 15V3m-4 4 4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7',
  copy:'M8 10a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2Zm-5 5V5a2 2 0 0 1 2-2h10',
  remove:'M4 6h16M9 6V3h6v3M6 6l1 14a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7',
  tasks:'m3 6 2 2 4-5m3 3h9M3 16l2 2 4-5m3 3h9',
  back:'m15 5-7 7 7 7',next:'m9 5 7 7-7 7'
}
const dates=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'})
const counts=new Intl.NumberFormat()
const mounted=new WeakMap()
let planNumber=0
function make(tag,style,...children){
  const node=document.createElement(tag)
  if(style) node.className='nl-'+style
  node.append(...children)
  return node
}
function icon(name){
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg')
  const path=document.createElementNS(ns,'path')
  path.setAttribute('d',icons[name])
  svg.setAttribute('aria-hidden','true')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.append(path)
  return svg
}
function button(label,style,action,symbol){
  const node=make('button',style,symbol?icon(symbol):label)
  node.type='button'
  node.title=label
  node.setAttribute('aria-label',label)
  node.onclick=event=>{
    event.stopPropagation()
    if(node.isConnected && node.getAttribute('aria-disabled')!=='true') action(event)
  }
  return node
}

function noteDate(note){
  const date=make('time','date'),when=new Date(note.updatedAt||note.createdAt)
  if(Number.isFinite(+when)){
    date.dateTime=when.toISOString()
    date.title=when.toLocaleString()
    date.textContent=(note.updatedAt?'Edited ':'')+dates.format(when)
  }
  return date
}
function noteMeta(note,publishV1){
  const meta=make('div','meta')
  if(publishV1){
    const draft=note.draft===true
    const state=make('span','state',draft?'Draft':'Published')
    state.classList.toggle('nl-draft',draft)
    state.title=draft?'Private draft':'Published in your private notebook'
    meta.append(state)
  }
  meta.append(noteDate(note))
  return meta
}

// The body of a preview that loads, where skeleton is asked for: bars with one status and no words in view.
// The shared class stands still where reduced motion is asked.
function noteLoading(){
  const bars=make('div')
  bars.className='luma-skeleton'
  bars.setAttribute('role','status')
  bars.setAttribute('aria-label','Loading note')
  return bars
}

// Keep the article selectable. Its named button is the keyboard equivalent
// of clicking empty space or text, separate from pin, tag and task controls.
export function viewNoteButton(row,note,{edit,copy,status,blocked,load,publishV1,skeleton}){
  const view=button('View note','view',open,'view')
  view.append(make('span','','View note'))
  view.setAttribute('aria-haspopup','dialog')
  row.onclick=event=>{
    if(event.defaultPrevented || event.target.closest('button,dialog,label,input,textarea,select,a,.nl-planner')) return
    const selection=window.getSelection()
    if(selection && !selection.isCollapsed && row.contains(selection.anchorNode)) return
    open()
  }
  function open(){
    if(!row.isConnected || blocked() || row.querySelector('dialog[open]')) return
    const dialog=make('dialog','preview')
    dialog.setAttribute('aria-label','View note')
    dialog.onkeydown=event=>event.stopPropagation()
    const close=()=>{
      dialog.close()
      dialog.remove()
    }
    const action=(label,name,handler)=>button(label,name,async event=>{
      if(blocked() || !row.isConnected) return
      close()
      try{await handler(note,event)}
      catch(error){if(row.isConnected) status?.(error?.message||'Couldn’t complete this action.',true)}
    },name)
    let shown=note,attachments,fullDraft=note.excerpt?undefined:note,published=false
    const versions=publishV1 && note.draft===true && note.hasPublished && load
    const editNote=action(versions?'Edit draft':'Edit note','edit',edit)
    editNote.append(make('span','',versions?'Edit draft':'Edit'))
    const dismiss=button('Close preview','dismiss',close,'clear')
    dismiss.autofocus=true
    const copyNote=action('Copy','copy',(_,event)=>copy(shown,event))
    const {head,name:title}=window.LumaModal.header(dialog,'Note preview',{actions:[copyNote,editNote],dismiss})
    head.classList.add('nl-bar')
    title.classList.add('nl-title')
    if(versions){
      const message=make('span','revision-status','Private to your notebook')
      message.setAttribute('role','status')
      const toggle=button('View published','revision',async()=>{
        if(!published){
          toggle.setAttribute('aria-disabled','true')
          message.textContent='Loading published version…'
          try{
            const result=await load({op:'published',kind:'notes',id:note.id})
            if(!dialog.open || !dialog.isConnected) return
            const prior=result?.note
            if(prior?.id!==note.id || typeof prior.text!=='string' || prior.draft)
              throw Error('Published version unavailable. Reopen the note to try again.')
            display(prior,true)
          }catch(error){
            message.textContent=error?.message||'Couldn’t load the published version.'
            return
          }finally{toggle.removeAttribute('aria-disabled')}
        }else await displayDraft()
        const label=!published?'View published':'View draft'
        toggle.textContent=toggle.title=label
        toggle.setAttribute('aria-label',label)
        message.textContent=!published?'Private to your notebook':'Last published version'
      })
      toggle.classList.add('luma-modal-action')
      dialog.append(make('div','revisions',message,toggle))
    }
    row.append(dialog)
    // Restore focus on Escape and backdrop dismissal even after a row click.
    view.focus({preventScroll:true})
    dialog.onclose=()=>{attachments?.dispose();dialog.remove()}
    dialog.showModal()
    void displayDraft()
    async function displayDraft(){
      if(fullDraft || !load) return display(fullDraft || note)
      copyNote.disabled=true
      const loading=make('div','read',skeleton?noteLoading():'Loading note…')
      if(!skeleton) loading.setAttribute('role','status')
      dialog.querySelector('.nl-read')?.remove()
      dialog.append(loading)
      try{
        const result=await load({op:'draft',kind:'notes',id:note.id})
        if(!dialog.open || !loading.isConnected) return
        if(result?.note?.id!==note.id || typeof result.note.text!=='string') throw Error()
        fullDraft=result.note
        await display(fullDraft)
      }catch{
        if(skeleton && dialog.open && loading.isConnected) loading.setAttribute('role','alert')
        if(dialog.open && loading.isConnected) loading.textContent='Couldn’t load this note. Reopen it to try again.'
      }
    }
    async function display(revision,showPublished=false){
      published=showPublished
      copyNote.disabled=!!revision.excerpt
      attachments?.dispose()
      attachments=undefined
      shown=revision
      title.querySelector('.nl-meta')?.remove()
      title.append(noteMeta(revision,publishV1))
      const body=make('div','read')
      body.tabIndex=0
      body.setAttribute('role','region')
      body.setAttribute('aria-label','Note text')
      body.setAttribute('aria-busy','true')
      // A slow diagram or file read must never paint onto another revision.
      dialog.querySelector('.nl-read')?.remove()
      dialog.append(body)
      const live=()=>dialog.open && body.isConnected
      const anchors=[]
      try{await notePreview(body,revision.text.trim()?revision.text:'Untitled',{anchors})}
      catch{body.textContent='Open the editor to view this note.'}
      body.removeAttribute('aria-busy')
      if(load && revision.attachments?.length && live()){
        const blocks=[...body.children]
        const slot=document.createElement('div')
        slot.className='ne-files'
        body.append(slot)
        try{
          const {noteAttachments}=await import('/note-attachments.js')
          if(live()) attachments=noteAttachments(slot,{list:()=>revision.attachments,
            place:entries=>{
              // Insert in reverse to retain upload order for a shared line.
              for(const {row,file} of entries.reverse()){
                const index=anchors.findLastIndex(offset=>offset<=(file.anchor??Infinity))
                const block=blocks[index]
                if(!block) continue
                const group=make('div','attachment',row)
                group.classList.add('ne-files')
                block.after(group)
              }
            },
            request:data=>load({op:'attachment',id:note.id,...data,...(showPublished?{published:true}:{})})})
        }catch{slot.textContent='Reopen the note to load its files.'}
      }
    }
  }
  return view
}

export function noteExcerpt(body,text,options){
  body.classList.add('nl-read')
  notePreview(body,text.trim()?text:'Untitled',{card:true,...options})
    .catch(()=>{body.textContent='Open the note to view its contents.'})
}

export function openNoteShare(host,{request,trigger,onClose}){
  const panel=document.createElement('dialog')
  panel.className='nl-share-dialog'
  panel.setAttribute('aria-label','Share note')
  panel.innerHTML='<p>Anyone with the link can read this snapshot. Your files and future edits stay private.</p>'+
    '<label hidden>Public link<input readonly></label><p role="status"></p><div class="nl-share-actions">'+
    '<button type="button" data-retry hidden>Retry</button><button type="button" data-copy hidden>Copy link</button>'+
    '<button type="button" data-revoke hidden>Stop sharing</button><button type="button" data-share class="nl-share-primary">Create public link</button>'+
    '<button type="button" data-close>Close</button></div>'
  host.append(panel)
  const input=panel.querySelector('input'),feedback=panel.querySelector('[role=status]')
  const get=name=>panel.querySelector('[data-'+name+']')
  const create=get('share'),revoke=get('revoke'),copy=get('copy'),retry=get('retry')
  let slug,busy=false,lastError
  function show(){
    const live=typeof slug==='string' && /^[\w-]{24}$/.test(slug)
    input.parentElement.hidden=copy.hidden=revoke.hidden=!live
    input.value=live?'https://luma.kaikoh.io/workspace/public/notes/'+slug:''
    create.textContent=live?'Update shared note':'Create public link'
    retry.hidden=!lastError || live
    create.disabled=busy || !!lastError && !live
    copy.disabled=revoke.disabled=retry.disabled=busy
  }
  async function run(op){
    if(busy) return
    busy=true
    feedback.textContent=op==='publicNoteStatus'?'Checking link…':'Updating link…'
    show()
    try{
      ;({slug}=await request(op))
      if(!panel.open) return
      lastError=undefined
      feedback.textContent=op==='revokePublicNote'?'Sharing stopped.':''
    }catch(error){
      if(!panel.open) return
      if(op==='publicNoteStatus') lastError=error
      feedback.textContent=error.message||'Couldn’t update the public link.'
    }finally{busy=false;if(panel.open) show()}
  }
  get('close').onclick=()=>panel.close()
  window.LumaModal.header(panel,'Share note',{dismiss:get('close')})
  panel.addEventListener('keydown',event=>event.stopPropagation())
  panel.onclose=()=>{
    panel.remove()
    onClose?.()
    if(trigger?.isConnected)
      trigger.focus({preventScroll:true})
  }
  create.onclick=()=>run('sharePublicNote')
  revoke.onclick=()=>run('revokePublicNote')
  retry.onclick=()=>run('publicNoteStatus')
  copy.onclick=async()=>{
    try{await navigator.clipboard.writeText(input.value);feedback.textContent='Link copied.'}
    catch{input.select();feedback.textContent='Copy the selected link.'}
  }
  panel.showModal()
  void run('publicNoteStatus')
  return panel
}

export function noteLibrary(host,{load,edit,remove,copy,status,plan,canSchedule,blank}){
  mounted.get(host)?.dispose()
  const root=make('div'),search=make('input','query')
  root.className='note-library'
  Object.assign(search,{type:'search',placeholder:'Search notes or #tags',maxLength:120,autocomplete:'off',
    autocapitalize:'off',spellcheck:false})
  search.setAttribute('aria-label','Search notes')
  const clear=button('Clear search','clear',()=>searchFor(''),'clear')
  const filters=make('div','filters'),summary=make('span','summary')
  filters.setAttribute('role','group')
  filters.setAttribute('aria-label','Filter notes')
  summary.setAttribute('role','status')
  summary.setAttribute('aria-atomic','true')
  const cards=make('div','cards'),empty=make('div','empty'),warning=make('div','error')
  const retry=button('Refresh notes','retry',()=>reload())
  warning.setAttribute('role','alert')
  const previous=button('Previous','page',()=>move(-1),'back')
  const next=button('Next','page',()=>move(1),'next')
  const position=make('span','position'),pages=make('div','pages',previous,position,next)
  const results=make('div','results',cards,empty,pages)
  const pendingRows=document.createElement('div')
  pendingRows.className='luma-skeleton'
  pendingRows.setAttribute('role','status')
  pendingRows.setAttribute('aria-label','Loading notes')
  results.prepend(pendingRows)
  const field=make('div','search',icon('search'),search,clear),tools=make('div','tools',filters,summary)
  root.append(field,tools,warning,results)
  clear.hidden=empty.hidden=warning.hidden=pages.hidden=true
  host.replaceChildren(root)
  let filter='all',page=0,disposed=false,composing=false,version=0,timer,queued,running,loaded=false,planner,sharing
  const active=()=>!disposed && root.parentNode===host && root.isConnected
  const query=()=>search.value.trim()
  const blocked=()=>!active() || !!queued || !!running || !warning.hidden
  const choices=[['all','All','noteCount'],['drafts','Drafts','draftCount'],['pinned','Pinned','pinnedCount'],['tasks','Open tasks','openTaskCount']]
  const tabs=choices.map(([key,name])=>{
    const node=button(name,'filter',()=>{
      if(filter===key) return
      planner?.close()
      filter=key
      page=0
      request()
    })
    // The visible count belongs to the button's accessible name too.
    node.removeAttribute('aria-label')
    node.append(' ',make('span','count'))
    node.hidden=key==='drafts'
    filters.append(node)
    return node
  })
  function controls(){
    clear.hidden=!search.value
    tabs.forEach((tab,i)=>tab.setAttribute('aria-pressed',String(filter===choices[i][0])))
    const busy=!!queued || !!running
    // Keep real cards in place during background refreshes. An empty view
    // has no cards to keep, including when returning to an empty notebook.
    if(blank) blank.hidden=busy || !warning.hidden
    empty.hidden=busy || !warning.hidden || !empty.childElementCount || field.hidden || !!cards.childElementCount
    pendingRows.hidden=!!cards.childElementCount || !busy || !warning.hidden
    results.setAttribute('aria-busy',String(busy))
    results.classList.toggle('nl-locked',busy || !warning.hidden)
    syncPlan()
  }
  function searchFor(value){
    planner?.close()
    search.value=value
    search.focus()
    page=0
    request()
  }
  function changed(){
    planner?.close()
    page=0
    request(null,260)
  }
  search.oncompositionstart=()=>{
    planner?.close()
    composing=true
    version++
    clearTimeout(timer)
    queued=null
    controls()
  }
  search.oncompositionend=()=>{composing=false;changed()}
  search.oninput=()=>{if(!composing) changed()}
  search.onkeydown=event=>{
    if(event.isComposing || composing) return
    if(event.key==='Escape' && search.value){
      event.preventDefault()
      event.stopPropagation()
      searchFor('')
    }else if(event.key==='Enter'){
      event.preventDefault()
      if(!running || queued) reload()
    }
  }
  function move(step){
    if(blocked()) return
    planner?.close()
    page+=step
    request(null,0,true)
  }
  function problem(message){
    warning.replaceChildren(make('span','',message||'Couldn’t load notes. Check the connection.'),retry)
    warning.hidden=false
    controls()
  }
  // Portal requests run one at a time. Typing replaces only the next read.
  // A mutation is sent once, using the version the user actually reviewed.
  function request(change,delay=0,paging=false){
    if(!active()) return
    clearTimeout(timer)
    queued={ticket:++version,paging,data:{op:'list',notePage:page,noteQuery:query(),noteFilter:filter,...change}}
    warning.hidden=true
    controls()
    if(!delay) return drain()
    timer=setTimeout(drain,delay)
  }
  function drain(){
    timer=null
    if(!queued || running || !active()) return running
    const {ticket,data,paging}=queued
    queued=null
    running=(async()=>{
      try{
        const result=await load(data)
        if(!active() || version!==ticket) return
        if(!apply(result)) throw Error('The notes changed. Refresh to see the latest list.')
        if(paging && [next,previous,document.body].includes(document.activeElement)){
          const first=cards.firstElementChild||search
          first.focus()
          first.scrollIntoView({block:'start'})
        }
        if(data.op==='pin') status?.(data.pinned?'Note pinned.':'Note unpinned.')
        if(data.op==='toggle') status?.(data.checked?'Task completed.':'Task reopened.')
      }catch(error){
        if(active() && ticket===version) problem(error?.message)
      }
    })().finally(()=>{
      running=null
      if(!active()) return
      controls()
      if(queued && !timer) return drain()
    })
    return running
  }
  function reload(){
    // A change observed mid-read needs a fresh snapshot after that read.
    if(composing) return running
    return request()
  }
  function update(snapshot){
    if(!active() || queued || composing) return
    if(apply(snapshot,!loaded && !running)) version++
    controls()
  }
  function mutate(note,change){
    if(!blocked()) request({kind:'notes',id:note.id,version:note.version,...change})
  }

  function syncPlan(){planner?.sync()}
  // A local draft for one version of one note. The caller checks that
  // version and the signal again before displaying the next review form.
  function openPlan(row,trigger,note,tasks){
    if(planner?.row===row) return planner.close(true)
    if(blocked()) return
    planner?.close()
    const group=make('div','planner'),pick=make('select','pick'),draft=make('textarea','proposal')
    const size=make('span','length'),hint=make('div','next'),message=make('div','feedback')
    const goal=button('Review goal','goal',()=>send('goal'))
    const schedule=button('Schedule Agent task','schedule',()=>send('schedule'))
    const cancel=button('Cancel','cancel',()=>close(true))
    const drafts=new Map()
    let pending,allowed,line=tasks[0].line
    const live=()=>active() && planner?.row===row && row.contains(group)
    const limit=1500
    group.id='note-plan-'+(++planNumber)
    group.setAttribute('role','group')
    group.setAttribute('aria-label','Plan a task')
    trigger.setAttribute('aria-controls',group.id)
    trigger.setAttribute('aria-expanded','true')
    for(const task of tasks){
      pick.append(new Option('Line '+(task.line+1)+' · '+task.text,String(task.line)))
    }
    pick.autocomplete='off'
    Object.assign(draft,{rows:3,maxLength:limit,autocomplete:'off',spellcheck:false,dir:'auto',value:tasks[0].text})
    const title=make('label','field','Task text')
    draft.id=title.htmlFor=group.id+'-text'
    size.id=group.id+'-length'
    hint.id=group.id+'-help'
    draft.setAttribute('aria-describedby',size.id+' '+hint.id)
    message.setAttribute('role','status')
    message.setAttribute('aria-atomic','true')
    group.append(make('label','field','Open task',pick),make('div','caption',title,size),draft,hint,
      make('div','decide',goal,schedule,cancel),message)
    function close(restore=false){
      if(planner?.row!==row || !row.contains(group)) return
      planner=undefined
      pending?.controller.abort()
      trigger.removeAttribute('aria-controls')
      trigger.setAttribute('aria-expanded','false')
      drafts.clear()
      draft.value=''
      group.remove()
      if(restore && active()) trigger.focus()
    }
    function feedback(text,error=false){
      message.classList.toggle('nl-problem',error)
      message.textContent=text
    }
    function sync(){
      if(!live()) return
      const permitted=canSchedule?.()===true
      if(!permitted && allowed){
        if(document.activeElement===schedule) draft.focus()
        if(pending?.kind==='schedule'){
          pending.controller.abort()
          pending=undefined
          feedback('Scheduling is no longer available.',true)
        }
      }
      if(allowed!==permitted){
        allowed=permitted
        schedule.hidden=!permitted
        hint.textContent='Review the goal'+(permitted?' or schedule':'')+
          ' on the next screen. This step leaves your checklist unchanged and sends nothing to AI.'
      }
      const invalid=!draft.value.trim() || draft.value.length>limit
      pick.disabled=draft.readOnly=!!pending
      size.textContent=counts.format(draft.value.length)+' / 1,500'
      draft.setAttribute('aria-invalid',String(invalid))
      for(const submit of [goal,schedule]) submit.setAttribute('aria-disabled',String(!!pending || blocked() || invalid))
    }
    function edited(){
      feedback(draft.value.length>limit?'Shorten the text to 1,500 characters to continue.':'',true)
      sync()
    }
    pick.onchange=()=>{
      if(!live() || pending) return
      const task=tasks.find(item=>String(item.line)===pick.value)
      if(!task) return
      drafts.set(line,draft.value)
      line=task.line
      draft.value=drafts.get(line)??task.text
      edited()
    }
    draft.oninput=edited
    function limitEdit(event,value){
      if(value && draft.value.length-draft.selectionEnd+draft.selectionStart+value.replace(/\r\n?/g,'\n').length>limit){
        event.preventDefault()
        feedback('That text won’t fit. Keep the task within 1,500 characters.',true)
      }
    }
    draft.onpaste=event=>limitEdit(event,event.clipboardData?.getData('text/plain'))
    draft.onbeforeinput=event=>limitEdit(event,event.data)
    group.onkeydown=event=>{
      event.stopPropagation()
      if(event.key==='Escape' && !event.isComposing){
        event.preventDefault()
        close(true)
      }
    }
    async function send(kind){
      if(!live() || blocked() || pending) return
      sync()
      if(kind==='schedule' && schedule.hidden) return feedback('Scheduling is no longer available.',true)
      const text=draft.value.trim()
      if(!text || draft.value.length>limit || String(line)!==pick.value) return
      const controller=new AbortController()
      pending={kind,controller}
      sync()
      if(controller.signal.aborted) return
      feedback('Checking the note…')
      try{
        const opened=await plan({note,line,text,kind},controller.signal)
        if(!live() || controller.signal.aborted) return
        if(opened===true){
          pending=undefined
          close(group.contains(document.activeElement))
          return
        }
        feedback('The review didn’t open. Check the task and try again.',true)
      }catch(error){
        if(live() && !controller.signal.aborted) feedback(error?.message||'Couldn’t review this task.',true)
      }finally{
        if(live() && pending?.controller===controller){
          pending=undefined
          sync()
        }
      }
    }
    row.append(group)
    planner={row,close,sync}
    edited()
    ;(tasks.length>1?pick:draft).focus()
  }

  function card(note,expanded,publishV1,publicShareV1){
    const pinned=!!note.pinned
    const pin=button(pinned?'Unpin note':'Pin note','pin',()=>mutate(note,{op:'pin',pinned:!pinned}),'pin')
    pin.setAttribute('aria-pressed',String(pinned))
    const action=(title,name,handler)=>button(title,name,async event=>{
      if(blocked()) return
      try{await handler(note,event)}
      catch(error){if(active()) status?.(error?.message||'Couldn’t complete this action.',true)}
    },name)
    const pencil=action('Edit','edit',edit)
    pencil.dataset.do='edit-note'
    pencil.dataset.id=note.id
    pencil.append(make('span','','Edit'))
    const node=make('article','card')
    const view=viewNoteButton(node,note,{edit,copy,status,blocked,load,publishV1})
    const head=make('div','head',pin,noteMeta(note,publishV1),view,pencil)
    if(publicShareV1){
      const share=button('Share note','share',()=>{
        if(blocked() || sharing || document.querySelector('dialog[open]')) return
        sharing=openNoteShare(root,{trigger:share,onClose:()=>{sharing=undefined},request:op=>
          load({op,kind:'notes',id:note.id,version:note.version})})
      },'share')
      share.setAttribute('aria-haspopup','dialog')
      head.append(share)
    }
    head.append(action('Delete','remove',remove))
    const tasks=noteLines(note.text),tags=new Set(noteTags(note.text).slice(0,3))
    node.append(head)
    node.classList.add('note')
    node.classList.toggle('nl-pinned',pinned)
    node.tabIndex=-1
    node.dataset.note=note.id
    node.dataset.version=note.version
    if(publishV1) node.dataset.state=note.draft===true?'draft':'published'
    const body=make('div','body')
    body.classList.add('org-note')
    node.append(body)
    const long=longNotePreview(note.text)
    const more=button('Show full note','more',()=>{
      if(note.excerpt) return view.click()
      expanded=!expanded
      drawBody()
    })
    function tagButton(tag){
      const find=button(tag,'tag',()=>searchFor(tag))
      find.title='Find '+tag
      return find
    }
    function checkbox(line,task,formatted){
      const input=make('input','check')
      input.type='checkbox'
      input.checked=task.checked
      input.dataset.line=line
      input.autocomplete='off'
      // A checkbox changes only when the coordinator confirms this line.
      input.onclick=event=>{
        event.preventDefault()
        event.stopPropagation()
        if(input.isConnected) mutate(note,{op:'toggle',line,checked:!task.checked})
      }
      return make('label','task',input,make('bdi','',...formatted.childNodes))
    }
    function drawBody(){
      const label=expanded?'Show less':'Show full note'
      more.textContent=more.title=label
      more.setAttribute('aria-label',label)
      if(!note.excerpt) more.setAttribute('aria-expanded',String(expanded))
      node.classList.toggle('nl-compact',long && !expanded)
      noteExcerpt(body,note.text,{compact:long && !expanded,task:checkbox})
    }
    drawBody()
    // Keep buttons out of code, checklist labels, links and clipped text.
    // Tags not represented inline remain available in the footer.
    if(!long && tags.size){
      const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT)
      const matches=[]
      for(let text=walker.nextNode();text;text=walker.nextNode()){
        if(text.parentElement.closest('code,label,.ne-link,.ne-diagram')) continue
        for(const {tag,offset} of noteTagSpans(text.data)){
          if(tags.delete(tag)) matches.push({text,offset,tag})
        }
      }
      for(const {text,offset,tag} of matches.reverse()){
        const rest=text.splitText(offset)
        rest.deleteData(0,tag.length)
        rest.before(tagButton(tag))
      }
    }
    if(note.attachments?.length){
      const files=make('div','attachments')
      for(const file of note.attachments.slice(0,3))
        files.append(make('span','file',icon('clip'),make('bdi','',file.name)))
      if(note.attachments.length>3) files.append(make('span','file','+'+(note.attachments.length-3)))
      node.append(files)
    }
    if(long) node.append(more)
    if(tags.size || tasks.length){
      const foot=make('div','foot')
      for(const tag of tags) foot.append(tagButton(tag))
      if(tasks.length){
        const open=tasks.filter(t=>!t.checked)
        foot.append(make('span','tasks',icon('tasks'),open.length?open.length+' open':'All done'))
        if(open.length && typeof plan==='function'){
          const prepare=button('Plan a task','plan',()=>openPlan(node,prepare,note,open))
          prepare.setAttribute('aria-expanded','false')
          foot.append(prepare)
        }
      }
      node.append(foot)
    }
    return node
  }

  function apply(snapshot,initial=false){
    if(!snapshot?.libraryV1 || !Array.isArray(snapshot.notes)) return false
    const {notes,notePage,noteQuery,noteFilter,pageSize,noteCount,totalNotes}=snapshot
    if(initial){search.value=noteQuery;filter=noteFilter}
    if(noteFilter!==filter || noteQuery!==query()) return false
    const focus=document.activeElement
    const old=[...cards.children],byId=new Map(old.map(row=>[row.dataset.note,row]))
    const focused=old.find(row=>row.contains(focus))
    const publishV1=snapshot.publishV1===true,publicShareV1=snapshot.publicShareV1===true
    const order=notes.map(note=>{
      const row=byId.get(note.id)
      const state=publishV1?(note.draft===true?'draft':'published'):undefined
      if(row && row.dataset.version===note.version && row.dataset.state===state && !!row.querySelector('.nl-share')===publicShareV1) return row
      return card(note,row?.querySelector('.nl-more')?.getAttribute('aria-expanded')==='true',publishV1,publicShareV1)
    })
    if(planner && !order.includes(planner.row)){
      planner.close()
      status?.('The note changed. Review its open tasks again.',true)
    }
    for(const row of old) if(!order.includes(row)){
      row.querySelector('.nl-preview[open]')?.close()
      row.remove()
    }
    for(const [i,row] of order.entries()) if(cards.children[i]!==row) cards.insertBefore(row,cards.children[i]||null)
    loaded=true
    page=notePage
    warning.hidden=true
    tabs.forEach((tab,i)=>{
      if(choices[i][0]==='drafts'){
        tab.hidden=!publishV1 || !Number.isInteger(snapshot.draftCount)
        if(tab.hidden) return
      }
      const count=counts.format(snapshot[choices[i][2]])
      if(tab.lastElementChild.textContent!==count) tab.lastElementChild.textContent=count
      tab.title=choices[i][1]+' · '+count
    })
    const total=Math.ceil(totalNotes/pageSize)
    const label=totalNotes===1?'1 note':counts.format(totalNotes)+' notes'
    const message=total>1?(page*pageSize+1)+'–'+(page*pageSize+notes.length)+' of '+label:label
    if(summary.textContent!==message) summary.textContent=message
    pages.hidden=total<2
    position.textContent='Page '+(page+1)+' of '+total
    previous.disabled=page===0
    next.disabled=page>=total-1
    const first=!notes.length && !noteCount && !totalNotes && filter==='all' && !query()
    field.hidden=tools.hidden=!!blank && first
    empty.hidden=!!notes.length || field.hidden
    if(field.hidden){
      if(!blank.isConnected) results.append(blank)
    }else blank?.remove()
    if(!empty.hidden){
      const [title,detail]=query()?['No matching notes','Try a different phrase or #tag.']:
        filter==='drafts'?['No drafts','Notes you’re still working on will appear here.']:
        filter==='pinned'?['No pinned notes','Pin a note to keep it at the top.']:
        filter==='tasks'?['No open tasks','Start a line with [ ] and a space to add a task.']:
        ['No notes yet','Capture an idea or make a checklist.']
      empty.replaceChildren(make('strong','',title),make('span','',detail))
      if(filter!=='all' || query()) empty.append(button('Show all notes','retry',()=>{filter='all';searchFor('')}))
    }
    if(focused && focus!==document.activeElement){
      const dest=order.find(row=>row.dataset.note===focused.dataset.note)
      const row=dest||order[Math.min(order.length-1,old.indexOf(focused))]
      const same=focus.isConnected?focus:dest && [...dest.querySelectorAll('button,input')].find(el=>
        el.className===focus.className && el.dataset.line===focus.dataset.line)
      ;(same||row||search).focus()
    }else if(focus===retry) search.focus()
    return true
  }
  function dispose(){
    if(disposed) return
    disposed=true
    planner?.close()
    sharing?.close()
    cards.querySelector('.nl-preview[open]')?.close()
    clearTimeout(timer)
    queued=null
    search.value=''
    root.remove()
    root.replaceChildren()
    mounted.delete(host)
  }
  controls()
  const library={dispose,update,reload,syncPlan,get query(){return query()},get filter(){return filter},get page(){return page}}
  mounted.set(host,library)
  return library
}
