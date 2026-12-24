import {notePreview} from '/note-rich.js'

const icons={
  clear:'m6 6 12 12M6 18 18 6',
  view:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  edit:'m16 4 4 4M4 20l5-1L21 7a1.5 1.5 0 0 0 0-2l-2-2a1.5 1.5 0 0 0-2 0L5 15l-1 5Z',
  copy:'M8 10a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2Zm-5 5V5a2 2 0 0 1 2-2h10'
}
const dates=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'})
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
export function viewNoteButton(row,note,{edit,copy,status,blocked,load}){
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
    const versions=note.draft===true && note.hasPublished && load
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
      const loading=make('div','read',noteLoading())
      dialog.querySelector('.nl-read')?.remove()
      dialog.append(loading)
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
      title.querySelector('.nl-meta')?.remove()
      title.append(noteMeta(revision))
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
