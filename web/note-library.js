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
function noteMeta(note){
  const meta=make('div','meta')
  const draft=note.draft===true
  const state=make('span','state',draft?'Draft':'Published')
  state.classList.toggle('nl-draft',draft)
  state.title=draft?'Private draft':'Published in your private notebook'
  meta.append(state)
  meta.append(noteDate(note))
  return meta
}

// The body of a preview that loads: bars with one status and no words in view.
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
// previews holds the sheets that are open, so that a list can wait for them and shut them. closed follows each one.
export function viewNoteButton(row,note,{edit,copy,status,blocked,load,previews,closed}){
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
    if(!row.isConnected || blocked() || row.dataset.preview!==undefined) return
    let sheet
    const close=()=>sheet.close()
    const action=(label,name,handler)=>button(label,name,async event=>{
      if(blocked() || !row.isConnected) return
      close()
      try{await handler(note,event)}
      catch(error){if(row.isConnected) status?.(error?.message||'Couldn’t complete this action.',true)}
    },name)
    let shown=note,attachments,fullDraft=note.excerpt?undefined:note,published=false
    const versions=note.draft===true && note.hasPublished && load
    const editNote=action(versions?'Edit draft':'Edit note','edit',edit)
    editNote.textContent=versions?'Edit draft':'Edit'
    editNote.className='luma-modal-action primary'
    const copyNote=action('Copy','copy',(_,event)=>copy(shown,event))
    copyNote.textContent='Copy'
    copyNote.className='luma-modal-action'
    // Its own block: the colours of the notebook, outside the flex boxes of the frame.
    const line=make('div'),stage=make('div')
    line.className=stage.className='note-library'
    row.dataset.preview=''
    view.focus({preventScroll:true})
    sheet=window.LumaModal.open({title:'Note preview',size:'large',from:view,subtitle:line,closed:()=>{
      delete row.dataset.preview
      previews?.delete(sheet)
      attachments?.dispose()
      closed?.()
    }})
    previews?.add(sheet)
    const {dialog}=sheet
    dialog.classList.add('nl-preview')
    dialog.addEventListener('keydown',event=>event.stopPropagation())
    const cross=dialog.querySelector('.luma-dismiss')
    cross.setAttribute('aria-label','Close preview')
    cross.title='Close preview'
    sheet.body.append(stage)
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
      toggle.dataset.side=''
      stage.append(make('div','revisions',message))
      sheet.footer.append(toggle)
    }
    sheet.footer.append(copyNote,editNote)
    void displayDraft()
    async function displayDraft(){
      if(fullDraft || !load) return display(fullDraft || note)
      copyNote.disabled=true
      const loading=make('div','read',noteLoading())
      stage.querySelector('.nl-read')?.remove()
      stage.append(loading)
      try{
        const result=await load({op:'draft',kind:'notes',id:note.id})
        if(!dialog.open || !loading.isConnected) return
        if(result?.note?.id!==note.id || typeof result.note.text!=='string') throw Error()
        fullDraft=result.note
        await display(fullDraft)
      }catch{
        if(dialog.open && loading.isConnected) loading.setAttribute('role','alert')
        if(dialog.open && loading.isConnected) loading.textContent='Couldn’t load this note. Reopen it to try again.'
      }
    }
    async function display(revision,showPublished=false){
      published=showPublished
      copyNote.disabled=!!revision.excerpt
      attachments?.dispose()
      attachments=undefined
      shown=revision
      line.replaceChildren(noteMeta(revision))
      const body=make('div','read')
      body.tabIndex=0
      body.setAttribute('role','region')
      body.setAttribute('aria-label','Note text')
      body.setAttribute('aria-busy','true')
      // A slow diagram or file read must never paint onto another revision.
      stage.querySelector('.nl-read')?.remove()
      stage.append(body)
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

export function openNoteShare({request,trigger,onClose}){
  const sheet=window.LumaModal.open({title:'Share note',size:'small',from:trigger,closed:()=>onClose?.()})
  const panel=sheet.dialog
  panel.classList.add('nl-share-dialog')
  sheet.body.innerHTML='<p>Anyone with the link can read this snapshot. Your files and future edits stay private.</p>'+
    '<label hidden>Public link<input readonly></label><p role="status"></p><div class="nl-share-actions">'+
    '<button type="button" data-retry hidden>Retry</button><button type="button" data-copy hidden>Copy link</button>'+
    '<button type="button" data-revoke hidden>Stop sharing</button><button type="button" data-share class="nl-share-primary">Create public link</button>'+
    '<button type="button" data-close>Close</button></div>'
  sheet.body.querySelector('[data-close]').remove()
  sheet.body.querySelector('.nl-share-actions').setAttribute('data-actions','')
  const input=panel.querySelector('input'),feedback=panel.querySelector('[role=status]')
  const get=name=>panel.querySelector('[data-'+name+']')
  const create=get('share'),revoke=get('revoke'),copy=get('copy'),retry=get('retry')
  input.parentElement.classList.add('field')
  create.classList.add('primary')
  sheet.actions()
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
  panel.addEventListener('keydown',event=>event.stopPropagation())
  create.onclick=()=>run('sharePublicNote')
  revoke.onclick=()=>run('revokePublicNote')
  retry.onclick=()=>run('publicNoteStatus')
  copy.onclick=async()=>{
    try{await navigator.clipboard.writeText(input.value);feedback.textContent='Link copied.'}
    catch{input.select();feedback.textContent='Copy the selected link.'}
  }
  void run('publicNoteStatus')
  return panel
}

export function noteExcerpt(body,text,options){
  body.classList.add('nl-read')
  notePreview(body,text.trim()?text:'Untitled',{card:true,...options})
    .catch(()=>{body.textContent='Open the note to view its contents.'})
}

// A card of the list, as the notebook draws it: pin, dates, the text of the note, its files and its open tasks.
// The list owns the data: mutate changes a note, remove asks before it deletes, findTag searches a tag.
export function noteCards({root,load,edit,copy,remove,status,plan,canSchedule,mutate,findTag:searchFor,blocked,active,previews,closed}){
  let planner,sharing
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
    const view=viewNoteButton(node,note,{edit,copy,status,blocked,load,publishV1,previews,closed})
    const head=make('div','head',pin,noteMeta(note,publishV1),view,pencil)
    if(publicShareV1){
      const share=button('Share note','share',()=>{
        if(blocked() || sharing || document.querySelector('dialog[open]')) return
        sharing=openNoteShare({trigger:share,onClose:()=>{sharing=undefined},request:op=>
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
  return {card,close:()=>{planner?.close();sharing?.close()}}
}

// The words of an empty filter or search, with the way back to all notes.
export function noteEmpty(empty,filter,query,showAll){
  const [title,detail]=query?['No matching notes','Try a different phrase or #tag.']:
        filter==='drafts'?['No drafts','Notes you’re still working on will appear here.']:
        filter==='pinned'?['No pinned notes','Pin a note to keep it at the top.']:
        filter==='tasks'?['No open tasks','Start a line with [ ] and a space to add a task.']:
        ['No notes yet','Capture an idea or make a checklist.']
  empty.replaceChildren(make('strong','',title),make('span','',detail))
  if(filter!=='all' || query){
    const back=button('Show all notes','retry',showAll)
    back.className='btn quiet'
    empty.append(back)
  }
}

export const noteIcon=icon
