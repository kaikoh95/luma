import icons from '/icons.js'
import {previewHistory} from '/note-previews.js'
import {bufferDraft,keptNote,noteRich,notePreview} from '/note-rich.js'
import {noteSource} from '/note-source.js'
import {noteRecorder} from '/note-recorder.js'
import {fitsNoteDocument,noteDocumentBytes,noteDocumentMessage,noteLines,noteRows,longNoteSource,moveNoteAnchor} from '/note-lines.js'
import {mentionField,promptLimit} from '/workflows.js'

const editors=new WeakMap()
let sequence=0
const modes={
  custom:['Custom','Describe the change or analysis you want. Review the result before using it.'],
  brief:['Meeting brief','Summarize the discussion, decisions, actions and open questions.'],
  actions:['Action items','Make a checklist of confirmed open tasks, with owners and dates where stated.'],
  decisions:['Decisions','Pull out what was decided and any reasons given.'],
  tidy:['Tidy up','Improve the wording and structure while keeping the meaning.']
}

// Offer formatting only for an explicit list in the Action items preview.
// Never infer commitments from prose, mutate the model reply automatically
// or let formatting reach the original note without a separate insertion.
function listPreview(field){
  const {value:before,selectionStart:start,selectionEnd:end,selectionDirection:direction}=field
  const part=start!==end
  let count=0,after='',from=0,first=start,last=end
  for(const {raw,offset,fenced,task} of noteRows(before)){
    if(fenced || task || part && (end<=offset || start>=offset+raw.length)) continue
    const item=/^([ \t]*)([-*+•]|\d{1,3}[.)])([ \t]+)(\S.*)$/.exec(raw)
    if(!item || /^(?:\[[ xX]\]|[☐☑✅])/.test(item[4]) || /[?？:：]\s*$/.test(item[4])) continue
    const [,indent,bullet,gap,label]=item
    const marker=bullet==='*'?'*':'-'
    // Keep numbering when it might also be a reference within the note.
    const line=indent+marker+gap+'[ ] '+(bullet.length>1?bullet+gap:'')+label
    after+=before.slice(from,offset)+line
    from=offset+raw.length
    count++
    if(count===1) first=Math.min(start,offset)
    last=Math.max(end,from)+after.length-from
  }
  if(!part) first=last=after.length
  if(count) return {before,start,end,direction,after:after+before.slice(from),first,last}
}

// Nothing is written to chat or browser storage. The caller owns the dialog
// and binds its requests to one coordinator, note version and account.
// Serialize writes and commit the exact snapshot that was sent. A later
// edit may already be visible by the time the coordinator acknowledges it.
function noteSaver({read,write,valid,current,updated,notice,savedLabel}){
  let timer,flight,failed,dead=false,dirtySince=0
  const paint=(text,error=false)=>{
    if(dead || !current()) return
    notice.textContent=text
    notice.classList.toggle('ne-error',error)
  }
  const idle=()=>{clearTimeout(timer);timer=undefined}
  const changed=()=>{
    if(dead || !current()) return
    idle()
    if(flight || failed) return
    if(!read().dirty){
      dirtySince=0
      paint(read().existing?savedLabel():'Autosave on')
      return
    }
    if(!valid()) return paint('Unsaved')
    dirtySince||=Date.now()
    paint(navigator.onLine===false?'Offline · Unsaved':'Unsaved')
    // Coalesce bursts, but keep a long writing session moving to disk.
    timer=setTimeout(()=>{void flush().catch(()=>{})},Math.max(0,Math.min(1350,7000-(Date.now()-dirtySince))))
  }
  async function flush(){
    idle()
    if(dead || !current()) return
    while(flight) await flight
    if(dead || !current() || !read().dirty || !valid()) return
    const {value}=read()
    dirtySince=0
    failed=undefined
    paint('Saving…')
    flight=Promise.resolve().then(()=>write(value)).then(()=>{
      if(!dead && current()) updated(value)
    }).catch(error=>{
      failed=error
      paint([404,409].includes(error?.status)?'Conflict · Unsaved':
        navigator.onLine===false?'Offline · Unsaved':'Unsaved · Try saving again',true)
      throw error
    }).finally(()=>{
      flight=undefined
      if(!failed) changed()
    })
    return flight
  }
  const retry=()=>{if(failed && ![403,404,409].includes(failed.status)) void flush().catch(()=>{})}
  const hide=()=>{if(document.hidden && !failed) void flush().catch(()=>{})}
  window.addEventListener('online',retry)
  document.addEventListener('visibilitychange',hide)
  return {changed,flush,idle,get pending(){return !!flight},dispose(){
    dead=true
    idle()
    window.removeEventListener('online',retry)
    document.removeEventListener('visibilitychange',hide)
  }}
}

// A note link contains one opaque ID. Keep the title, body and previews
// out of URLs, application storage and browser history.
export function noteRoute(portal=false){
  const base=portal?'/workspace/notes':'/notes'
  const legacy=portal?'#organizer/note/':'#note/'
  const valid=id=>/^(?:new|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(id)
  const read=()=>{
    const id=location.hash.startsWith(legacy)?location.hash.slice(legacy.length):
      location.pathname.startsWith(base+'/')?location.pathname.slice(base.length+1):''
    return valid(id)?id:''
  }
  const show=(id,replace=false)=>{
    if(id && !valid(id)) return
    const path=base+'/'+(id||'new')
    if(location.pathname!==path || location.hash) history[replace?'replaceState':'pushState'](null,'',path)
  }
  const list=()=>{if(read()) history.replaceState(null,'',base)}
  return {read,show,list}
}

export function notePage(host,{recordingKey,note,autosave,publishV1,previewHistoryV1,attachmentsV1,publicShareV1,writing,references,portal=false,pointer,request,filters,refresh,closed,reopen,store,blocks,take,player,workspace,speech,engine,plan}){
  const page=document.createElement('section')
  page.className='note-page'
  page.setAttribute('aria-label',note?'Edit note':'New note')
  const route=noteRoute(portal)
  const prev=document.activeElement
  const scroll=portal?host.closest('.stage'):host
  const top=scroll?.scrollTop||0
  let row=note,editor,didSave=false,removed=false,closedPage=false,copyId
  const active=()=>!closedPage && page.isConnected
  // Contract 5.11, 6: with the option store every request of a note is answered from the copy of this device.
  const ask=store?(data,...more)=>more.length?request(data,...more):store.request(data):request
  let unhear,release,claiming=false,taking=false,where
  const placed=at=>{
    if(row?.text.includes('\r\n')) for(let i=0;i<at;i++) if(row.text[i]==='\r' && row.text[i+1]==='\n') at++
    return at
  }
  // What is typed goes to the copy before the page or the editor goes. Nothing is awaited.
  function leave(){
    if(!store || closedPage || !editor?.unsaved) return
    if(!row) copyId??=crypto.randomUUID()
    void store.request({...(row?{op:'edit',id:row.id,version:row.version}:{op:'create',draftId:copyId}),
      checkpoint:true,...(publishV1?{draft:true}:{}),kind:'notes',text:editor.value}).catch(()=>{})
  }
  // A change from elsewhere comes in only while nothing of this device waits. No key lands between the read
  // and the new text, because the editor takes none meanwhile.
  async function arrive(force=false){
    if(taking || !row || !active() || editor.waiting || !editor.steady) return
    const id=row.id
    if(!force && store.state(id)!=='Saved') return
    taking=true
    editor.hold(true)
    let next
    try{next=await store.open(id)}catch{}
    taking=false
    if(closedPage) return
    editor.hold(false)
    if(!next || !active() || row?.id!==id) return
    row={...next,author:row.author,draftedBy:row.draftedBy}
    editor.arrive(next.text)
  }
  function heard(event){
    if(!active() || event?.id!==undefined && event.id!==row?.id) return
    if(event?.lost){
      release=undefined
      editor.read(true)
      return
    }
    editor.stored()
    void arrive()
  }
  // One editor for one note: another tab that holds it leaves this one reading, with Edit here.
  async function claim(takeOver=false){
    if(!row || release || claiming) return
    const id=row.id
    claiming=true
    let got
    try{got=await store.claim(id,{take:takeOver,flush:()=>editor.flush()})}catch{return}finally{claiming=false}
    if(!active() || row?.id!==id) return void got?.()
    release=got||undefined
    editor.read(!got)
    if(got && takeOver) void arrive(true)
  }
  // Media and local drafts belong to this editor, even while another page
  // owns the workspace. Never copy their contents to a global store.
  let parked=false,position=0
  const bar=document.createElement('div')
  bar.className='alert ne-background'
  bar.setAttribute('role','group')
  bar.setAttribute('aria-label','Notes')
  bar.innerHTML='<span><strong role="status"></strong><span role="timer"></span></span><button type="button" hidden>Stop recording</button><button type="button">Return to note</button>'
  const [info,stop,show]=bar.children
  const [label,timer]=info.children
  show.onclick=()=>{if(parked && active()) reopen()}
  function onActivity(){
    if(!parked || !active()) return
    const work=editor.activity
    const message=work?.label||'Note ready'
    if(label.textContent!==message){
      label.textContent=message
      bar.dataset.bannerKey='note-'+crypto.randomUUID()
    }
    timer.textContent=work?.duration||''
    if(!work?.stop && document.activeElement===stop) show.focus({preventScroll:true})
    stop.hidden=!work?.stop
    const action=work?.cancel?'Cancel recording':'Stop recording'
    if(stop.textContent!==action) stop.textContent=action
    stop.onclick=work?.stop||null
  }
  function park(){
    const alerts=document.getElementById('alerts')
    if(!active() || !alerts || !reopen || !editor.activity) return false
    if(parked) return true
    if(store){
      where=editor.place()
      void Promise.resolve(editor.flush()).catch(()=>{})
    }
    editor.suspend()
    position=scroll?.scrollTop||0
    parked=page.inert=page.hidden=true
    document.body.append(page)
    alerts.prepend(bar)
    onActivity()
    return true
  }
  function resume(){
    if(!parked || !active()) return
    parked=page.inert=page.hidden=false
    bar.remove()
    host.append(page)
    route.show(row?.id,true)
    // The shell resets scrolling at the end of its synchronous page render.
    queueMicrotask(()=>{if(scroll && active() && !parked) scroll.scrollTop=position})
    const heading=page.querySelector('.ne-title')
    heading.tabIndex=-1
    heading.focus({preventScroll:true})
    if(store && where) editor.goTo(where)
  }
  const back=resume=>{
    if(!active()) return
    editor?.requestClose(resume)
  }
  const close=(leaving=false)=>{
    if(closedPage) return
    if(store){
      leave()
      unhear?.()
      window.removeEventListener('pagehide',leave)
      const free=release
      release=undefined
      if(free) void store.flush(row.id).catch(()=>{}).then(free)
    }
    closedPage=true
    bar.remove()
    editor?.dispose()
    page.remove()
    window.removeEventListener('beforeunload',guard)
    if(leaving) return
    route.list()
    closed(row?.id,didSave,publishV1?!!row && !row.draft:undefined,removed)
    if(prev?.isConnected) prev.focus({preventScroll:true})
    if(scroll) scroll.scrollTop=top
  }
  function guard(e){
    if(active() && editor?.dirty){e.preventDefault();e.returnValue=''}
  }
  function accept(next){
    row=store && row?{...next,author:row.author,draftedBy:row.draftedBy}:next
    copyId=undefined
    didSave=true
    if(!parked && route.read()) route.show(row.id,true)
    if(store){
      void claim()
      editor?.stored()
    }
  }
  async function save(text,asCopy=false){
    if(!active()) throw Error('Reopen Notes before saving.')
    if(!row || asCopy) copyId??=crypto.randomUUID()
    const action=row && !asCopy?{op:'edit',id:row.id,version:row.version}:{op:'create'}
    const checkpoint=autosave?{checkpoint:true,...(publishV1?{draft:true}:{}),...(action.op==='create'?{draftId:copyId}:{})}:{}
    let result
    try{
      result=await ask({...(store?filters?.():filters()),...action,...checkpoint,kind:'notes',text})
    }catch(e){
      if([404,409].includes(e?.status) || /another device|no longer exists|no longer available/i.test(e?.message||'')){
        const guidance=text.trim()?'Your draft is still here. Save a copy to keep both versions.':'Reopen the note to review the saved version.'
        throw Object.assign(Error(e.message+' '+guidance),{status:e?.status||409})
      }
      throw e
    }
    if(!active()) return
    if(autosave){
      const next=result?.saved
      if(!next?.version || next.id!==(action.id||copyId) || next.text!==text)
        throw Error('Could not verify this save. Keep the editor open and check your connection.')
      accept(next)
    }else{
      refresh(result)
      didSave=true
    }
  }
  const publish=publishV1?async()=>{
    if(!row || !active()) throw Error('Save a draft before publishing.')
    if(!row.draft) return
    const {saved}=await ask({op:'publish',kind:'notes',id:row.id,version:row.version})
    if(!active()) return
    if(!saved?.version || saved.id!==row.id || saved.draft || saved.text!==row.text)
      throw Error('Could not verify publication. Reopen Notes to check the latest version.')
    accept(saved)
  }:undefined
  const runs=previewHistoryV1?{
    row:()=>row,
    request:data=>ask({...data,id:row.id}),
    async start(data){
      if(!row) await save('')
      if(!active() || !row) throw Error('Reopen your draft to generate a preview.')
      return ask({...data,op:'previewStart',id:row.id,version:row.version})
    }
  }:undefined
  const remove=store?async()=>{
    if(!active() || !row) throw Error('Reopen Notes before deleting.')
    await ask({op:'remove',kind:'notes',id:row.id,version:row.version})
    removed=true
  }:undefined
  host.append(page)
  const body=document.createElement('div')
  page.append(body)
  try{
    const publicShare=publicShareV1?async op=>{
      if(!active()) throw Error('Reopen the note to manage its link.')
      if(!row && op==='publicNoteStatus') return {slug:null}
      if(!row) throw Error('Save the note before sharing.')
      const result=await ask({op,kind:'notes',id:row.id,version:row.version})
      if(!active()) throw Error('Reopen the note to check its link.')
      return result
    }:undefined
    editor=noteEditor(body,{recordingKey,onActivity,publicShare,existing:!!note,text:note?.text||'',writing,references,autosave:!!autosave,save,close,publish,runs,isDraft:()=>row?.draft,
      store,blocks,take,player,workspace,speech,engine,remove,plan,link:store || take?{arrive:()=>arrive(true),id:()=>row?.id,note:()=>row?.id||(copyId??=crypto.randomUUID()),placed,
        byline:()=>[row?.author?.label,row?.draftedBy?.label],editHere:()=>claim(true)}:undefined,
      files:autosave && attachmentsV1?{
        limits:attachmentsV1,list:()=>row?.attachments||[],
        source:()=>row?.text||'',
        request:async data=>{
          if(!active()) throw Error('Reopen Notes to check this file.')
          const before=row
          // The textarea uses LF even if the last checkpoint still has CRLF.
          if(data.anchor!==undefined && row?.text.includes('\r\n')){
            let anchor=data.anchor
            for(let i=0;i<anchor;i++) if(row.text[i]==='\r' && row.text[i+1]==='\n') anchor++
            data={...data,anchor}
          }
          if(!row && ['write','uploadStatus'].includes(data.action)) copyId??=crypto.randomUUID()
          const target=row?{id:row.id,...(['write','remove','saveTranscript','uploadStatus'].includes(data.action)?{version:row.version}:{})}:{draftId:copyId}
          const result=await ask({op:'attachment',...data,...target,...(publishV1 && ['write','remove','saveTranscript','uploadStatus'].includes(data.action)?{draft:true}:{})})
          if(!active()) throw Error('Reopen Notes to check this file.')
          if(result.saved){
            const next=result.saved
            if(before!==row || !next.version || next.id!==(before?.id||copyId) || next.text!==(before?.text??''))
              throw Error('Reopen this note to verify the attachment.')
            accept(next)
          }
          return result
        }
      }:undefined,
      configure:async options=>{
        if(options.op==='scan'){
          // The coordinator looks again for its own providers. The scan goes on after its answer.
          try{
            const {own}=await engine.call('providers.list',{})
            await engine.call('providers.refresh',{machine:own})
          }catch(error){
            if(error.code==='not_owner') throw Error('Only the owner can scan for models.')
            throw error
          }
          await new Promise(done=>setTimeout(done,2000))
          return (await ask({op:'draft'})).writing
        }
        // Make default and Follow write what Models by feature holds for Notes.
        await engine.call('providers.choose',{name:'route.feature.notes.draft',value:options.value})
        return (await ask({op:'draft'})).writing
      },
      generate:options=>ask({...options,op:'insights'})})
    if(pointer) body.querySelector(':is(.ne-draft,.ne-rich):focus')?.toggleAttribute('data-quiet-focus',true)
    page.addEventListener('keydown',e=>e.stopPropagation())
    route.show(row?.id,!!route.read())
    if(scroll) scroll.scrollTop=0
    window.addEventListener('beforeunload',guard)
    if(store){
      unhear=store.on(heard)
      window.addEventListener('pagehide',leave)
      editor.stored()
      void claim()
    }
  }catch(e){close(true);throw e}
  return {requestClose:back,park,resume,get parked(){return parked},dispose:()=>close(true),get dirty(){return editor.dirty},
    get id(){return row?.id||'new'},get text(){return row?.text||''},get busy(){return editor.busy},restore:()=>route.show(row?.id,true),
    // For the page of v1: the save that a switch waits for, the note and the place of a take, and a time link.
    flush:()=>editor.flush(),note:async()=>{if(!row) await editor.make();return row?.id},anchor:()=>placed(editor.caret),
    open:reference=>editor.open(reference)}
}

export function noteEditor(host,{attachFiles,addFiles,recordingKey,onActivity,text='',existing=!!text,writing,references,save,close,generate,configure,files,publish,runs,isDraft,publicShare,autosave=false,store,blocks,take,player,workspace,speech,link,engine,remove,plan}){
  editors.get(host)?.dispose()
  const root=document.createElement('div')
  root.className='note-editor'
  root.innerHTML=`
    <div class="ne-body">
      <div class="ne-head">
        <button type="button" class="ne-btn ne-back" aria-label="Back to notes" title="Back to notes" hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6l-6 6 6 6"/></svg>
        </button>
        <span class="ne-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M13 21H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v7l-8 8Zm0 0v-5a3 3 0 0 1 3-3h5M8 8h8M8 12h2"/></svg>
        </span>
        <h2 class="ne-title"></h2>
        <span class="ne-sync" role="status" aria-atomic="true"></span>
        <button type="button" class="ne-btn ne-copy-note" hidden>Save a copy</button>
        <button type="button" class="ne-btn ne-share-note" hidden>Share note</button>
        <span class="ne-count" aria-live="off"></span>
      </div>
      <textarea class="ne-draft" aria-label="Note" dir="auto" rows="6" autocomplete="off"
        placeholder="Write a note, or type / for commands…"></textarea>
      <div class="ne-media" hidden>
        <div class="note-audio" hidden></div>
        <div class="ne-source" hidden></div>
      </div>
      <input class="ne-attach" type="file" multiple hidden disabled>
      <div class="ne-files" hidden></div>
      <div class="ne-boundary">
        <button type="button" class="ne-btn ne-highlight" hidden>Ask AI about selection</button>
        <button type="button" class="ne-btn ne-undo" hidden>Undo insertion</button>
        <button type="button" class="ne-btn ne-return-audio" hidden>Show recorder</button>
        <button type="button" class="ne-btn ne-return-source" hidden>Show transcript</button>
        <p>Use <kbd>/</kbd> or <kbd>@</kbd> for special insertions.</p>
      </div>
      <details class="ne-write" hidden>
        <summary>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 4 2.5 7.5L20 14l-7.5 2.5L10 23l-2.5-6.5L1 14l6.5-2.5L10 4ZM19 1v6m-3-3h6"/></svg>
          <span>Writing tools</span><bdi class="ne-model"></bdi>
        </summary>
        <div class="ne-plan">
          <fieldset class="ne-providers" hidden>
            <legend>Preview settings</legend>
            <div class="ne-writer-grid">
              <label hidden>Machine<select class="ne-machine"></select></label>
              <label>Provider<select class="ne-provider"></select></label>
            </div>
            <div class="ne-writer-grid ne-options"></div>
            <p class="ne-writer-error" role="status"></p>
            <p class="ne-model-state"></p>
            <div class="ne-buttons">
              <button class="ne-btn ne-scan" type="button">Scan for models</button>
              <button class="ne-btn ne-pin" type="button">Make default for Notes</button>
              <button class="ne-btn ne-follow" type="button">Follow Agent</button>
            </div>
          </fieldset>
          <fieldset class="ne-modes"><legend>Choose a preview</legend><div class="ne-choices"></div></fieldset>
          <p class="ne-description"></p>
          <div class="ne-passage" hidden>
            <p class="ne-passage-title"></p>
            <div class="ne-drawing-preview" hidden></div>
            <button type="button" class="ne-btn ne-drawing-text" hidden>Show diagram text</button>
            <textarea dir="auto" aria-label="Selected transcript passage" rows="4" readonly></textarea>
            <div class="ne-excerpt-controls" hidden>
              <p>Edit the excerpt or highlight the part you want to send. The original stays unchanged.</p>
              <button type="button" class="ne-btn ne-trim" disabled>Use highlighted text</button>
            </div>
            <p class="ne-excerpt-error" role="status" hidden></p>
            <fieldset class="ne-includes" hidden><legend>Include in selection</legend></fieldset>
            <button type="button" class="ne-btn ne-unset">Use note instead</button>
          </div>
          <label class="ne-instruct" hidden><span>Additional instructions (optional)</span><textarea class="ne-instructions" maxlength="2000" rows="2" dir="auto" placeholder="For example, turn these ideas into a project update"></textarea></label>
          <p class="ne-scope"></p>
          <button class="ne-btn ne-generate" type="button">Generate preview</button>
        </div>
        <div class="ne-result" hidden>
          <div class="ne-caption"></div>
          <p class="ne-changed" hidden>The note has changed since this request. Review before adding text.</p>
          <textarea aria-label="Writing preview" dir="auto" rows="5" autocomplete="off"></textarea>
          <p class="ne-placement"></p>
          <div class="ne-format" hidden>
            <button class="ne-btn" type="button"></button>
            <p>Convert only tasks you’ve confirmed. Select lines to leave the rest unchanged.</p>
          </div>
          <div class="ne-buttons">
            <button class="ne-btn ne-replace" type="button" hidden>Replace selection</button>
            <button class="ne-btn ne-append" type="button">Append to note</button>
            <button class="ne-btn ne-insert" type="button">Insert at cursor</button>
            <button class="ne-btn ne-copy" type="button">Copy preview</button>
            <button class="ne-btn ne-reset" type="button">Discard preview</button>
          </div>
        </div>
      </details>
      <details class="ne-history" hidden>
        <summary>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l4 2"/></svg>
          <span>AI previews</span><span class="ne-history-count" role="status"></span>
        </summary>
        <div class="ne-history-list"></div>
        <div class="ne-history-status" role="status"></div>
      </details>
      <div class="ne-foot">
        <button class="ne-btn ne-cancel" type="button">Cancel</button>
        <button class="ne-btn ne-primary ne-save" type="button">Save note</button>
      </div>
    </div>
    <div class="ne-status" role="status" aria-atomic="true"></div>
    <div class="ne-confirm" role="group" hidden>
      <div class="ne-title"></div><p></p>
      <div class="ne-buttons">
        <button class="ne-btn ne-keep" type="button">Keep editing</button>
        <button class="ne-btn ne-accept" type="button"></button>
      </div>
    </div>`
  const find=name=>root.querySelector('.ne-'+name)
  const draft=find('draft'),preview=find('result textarea'),undo=find('undo')
  const sample=find('passage textarea'),includes=find('includes'),drawingText=find('drawing-text')
  const tools=find('write'),create=find('generate')
  const body=find('body'),review=find('confirm'),status=find('status'),submit=find('save')
  const {enabled,canCustomize:custom}=writing||{}
  let {name,external,revision}=writing||{},provider,machine,overrides
  const radioGroup='note-writing-'+(++sequence)
  sample.id=radioGroup+'-excerpt'
  drawingText.setAttribute('aria-controls',sample.id)
  find('confirm p').id=radioGroup+'-warning'
  find('keep').setAttribute('aria-describedby',find('confirm p').id)
  let disposed=false,saving=false,generating=false,original,addition,source,added,confirming,formatted,proposal,pressing=false
  let passage,fromPassage=false,transcript,mentions,reading,historyView,reviewed,media
  const current=()=>!disposed && root.isConnected && root.parentNode===host
  let checkedText,withinBudget,kept
  const fits=()=>{
    if(checkedText!==draft.value){
      checkedText=draft.value
      // With blocks the byte count is kept by the change and not made from the whole text.
      withinBudget=blocks?(kept??=keptNote('')).change(checkedText)&&kept.bytes<=noteDocumentBytes:fitsNoteDocument(checkedText)
    }
    return withinBudget
  }
  const valid=()=>fits() && !!draft.value.trim()
  // A saved note keeps its identity and files even when all text is cleared.
  // Generation and saving a new copy still require nonempty text.
  const canSave=()=>existing?fits():valid()
  const hasPreview=()=>!find('result').hidden && (!reviewed || preview.value!==reviewed.text) && !!preview.value.trim() && added!==preview.value
  let transferring=false,attachments,publishing=false,pendingFiles=0
  // away: a change from elsewhere is being read. reader: another tab edits this note.
  let away=0,reader=false,aiming=false
  const blocked=store?()=>!!away || reader || !current() || saving || transferring || !!confirming:
    ()=>!current() || saving || transferring || !!confirming
  const announce=(message='',error=false)=>{
    if(!current()) return
    status.classList.toggle('ne-error',error)
    status.textContent=message
    if(error && !confirming) status.scrollIntoView({block:'nearest'})
  }
  // Delete and Plan a task stand beside Share note. Each shows only where it can be done.
  const tool=(label,run)=>{
    const button=document.createElement('button')
    button.type='button'
    button.className='ne-btn'
    button.textContent=label
    button.hidden=true
    button.onclick=run
    return button
  }
  const deleteButton=tool('Delete',()=>{
    if(blocked()) return
    if(fileBusy() || recorder.busy || generating || transcript.reading) return announce('Finish what is running first.')
    closePlan()
    ask('delete')
  })
  const planButton=tool('Plan a task',()=>openPlan())
  // The note is saved first, so that Restore brings back what was typed.
  async function erase(){
    if(!current() || saving) return
    saving=true
    confirming=null
    review.hidden=true
    body.inert=true
    paint()
    announce('Deleting…')
    try{
      await saver?.flush()
      if(draft.value!==original) throw Error('The note was not saved, so it was not deleted.')
      await remove()
    }catch(error){
      if(!current()) return
      body.inert=false
      saving=false
      paint()
      return announce(error?.message||'The note was not deleted.',true)
    }
    if(current()) finish()
  }
  let planBox
  function closePlan(){
    planBox?.remove()
    planBox=undefined
  }
  // The task text is the person's to change. Nothing of it is saved until the form that opens is saved.
  function openPlan(){
    if(planBox) return closePlan()
    if(blocked()) return
    const open=noteLines(draft.value).filter(line=>!line.checked)
    if(!open.length) return announce('This note has no unchecked line.')
    const element=(tag,name,text='')=>{
      const node=document.createElement(tag)
      node.className=name
      node.textContent=text
      return node
    }
    const box=planBox=element('div','ne-plan')
    box.setAttribute('role','group')
    box.setAttribute('aria-label','Plan a task')
    const pick=element('select','ne-plan-line'),text=element('textarea','ne-plan-text')
    pick.setAttribute('aria-label','Open task')
    text.setAttribute('aria-label','Task text')
    for(const task of open) pick.append(new Option('Line '+(task.line+1)+' · '+task.text,String(task.line)))
    pick.hidden=open.length<2
    Object.assign(text,{rows:3,maxLength:1500,dir:'auto',value:open[0].text.slice(0,1500)})
    pick.onchange=()=>{
      text.value=open.find(task=>String(task.line)===pick.value)?.text.slice(0,1500)??text.value
    }
    const send=page=>async()=>{
      const value=text.value.trim()
      if(blocked() || !value) return
      try{
        await make()
        if(!current() || planBox!==box) return
        if(draft.value!==original) throw Error('Save the note before planning a task.')
        closePlan()
        plan(page,value)
      }catch(error){if(current()) announce(error?.message||'The task was not planned.',true)}
    }
    const row=element('div','ne-buttons')
    row.append(tool('Review goal',send('goals')),tool('Schedule Agent task',send('schedules')),tool('Cancel',closePlan))
    for(const button of row.children) button.hidden=false
    box.append(pick,text,row)
    box.onkeydown=event=>{
      event.stopPropagation()
      if(event.key==='Escape' && !event.isComposing){
        event.preventDefault()
        closePlan()
        planButton.focus()
      }
    }
    body.append(box)
    text.focus()
  }
  const stalePreview=()=>!!reviewed && runs.row()?.version!==reviewed.version
  function paint(){
    deleteButton.hidden=!remove || !existing
    planButton.hidden=!plan || !/\[ \]/.test(draft.value)
    find('count').textContent=draft.value.length.toLocaleString()+' characters'
    undo.hidden=!addition
    find('copy-note').disabled=!valid()
    submit.disabled=saving || transferring || !!(runs && generating) || !canSave()
    submit.textContent=publish?(publishing?'Publishing…':'Publish'):saving?'Saving…':'Save note'
    const limit=passage && (passage.original && passage.original!==draft.value?'The note changed. Select the passage again before sending.':
      !passage.text.trim()?'Enter some text to send.':'')
    find('excerpt-error').hidden=!limit
    find('excerpt-error').textContent=limit||''
    const ready=!!name && !!revision && !historyView?.running() && !scanning && !generating && !reading && !limit
    includes.disabled=!!reading || generating || !find('result').hidden
    sample.readOnly=!passage?.editable || includes.disabled
    find('excerpt-controls').hidden=sample.readOnly
    create.disabled=!find('result').hidden || !ready || (!passage && !valid()) || (mode==='custom' && !instructions.value.trim())
    const selected=reviewed?reviewed.range:passage
    find('replace').hidden=!proposal && (!selected?.original || !!selected.drawing)
    find('replace').disabled=proposal?!proposal.ready || pressing:stalePreview() || selected?.original!==draft.value
    highlight()
    transcript?.setBusy(generating || !find('result').hidden)
    find('unset').hidden=generating || !find('result').hidden
    find('providers').disabled=generating || scanning
    find('modes').disabled=generating
    instructions.disabled=generating
    if(mentions && mentions.element.inert!==generating){
      mentions.element.inert=generating
      mentions.refresh()
    }
    create.textContent=generating || historyView?.running()?'Generating…':'Generate preview'
    find('changed').textContent=fromPassage?
      'The transcript changed after this preview. Check the source before adding text.':
      'The note has changed since this request. Review before adding text.'
    find('changed').hidden=passage?.original?passage.original===draft.value:fromPassage?!!passage:draft.value===source
    if(reviewed){
      find('changed').hidden=runs.row()?.version===reviewed.version && original===draft.value
      find('changed').textContent='The note has changed since this preview. Review before adding text.'
    }else if(passage?.original) find('changed').textContent='The selected note changed. Replacement is unavailable. Select the passage again for a new preview.'
  }
  function changed(){
    rich.sync()
    saver?.changed()
    added=undefined
    paint()
    if(!fits()) announce(noteDocumentMessage,true)
    else if(!generating) announce()
  }
  // Never replace a selection, even if it changed while a request was in flight.
  function insert(value,append=false,list=false){
    if(blocked() || typeof value!=='string' || !value.trim()) return false
    const {value:before,selectionStart:start,selectionEnd:end,selectionDirection:direction}=draft
    let at=append?before.length:end,gap='',suffix=''
    if(append && before && !before.endsWith('\n\n')) gap=before.endsWith('\n')?'\n':'\n\n'
    else if(list){
      // Keep a whole checklist separate from both halves of an existing line.
      if(at && before[at-1]!=='\n'){
        const edge=before.indexOf('\n',at)
        at=edge<0?before.length:edge
        if(!value.startsWith('\n')) gap='\n'
      }
      if(before[at] && before[at]!=='\n' && !value.endsWith('\n')) suffix='\n'
    }
    else if(!append && start!==end && /[\p{L}\p{N}]$/u.test(before.slice(0,end)) && /^[\p{L}\p{N}]/u.test(value)) gap=' '
    // No text lands between the rows of a drawing: it goes behind the drawing.
    const inside=!append && engine && store?wholeDrawing(before,at,at):null
    if(inside){at=inside.end;gap='\n\n';suffix=before[at] && before[at]!=='\n'?'\n':''}
    const extra=gap+value+suffix
    if(!fitsNoteDocument(before.slice(0,at)+extra+before.slice(at))){
      announce(noteDocumentMessage,true)
      return false
    }
    if(list && ![...noteRows(before.slice(0,at)+extra+before.slice(at))].some(row=>
      row.task && row.offset>=at && row.offset<at+extra.length)){
      announce('Move the cursor outside the code block before inserting a checklist.',true)
      return false
    }
    draft.setRangeText(extra,at,at,'end')
    addition={before,start,end,direction,after:draft.value}
    changed()
    rich.focus()
    return true
  }
  function insertChecklist(){
    if(blocked()) return
    const {value:before,selectionStart:start,selectionEnd:end,selectionDirection:direction}=draft
    const caret=start===end
    let after='',from=0,count=0,first=start,last=end,code=false
    // Only insert prefixes. Keep the original spacing, bullets, line breaks
    // and selection, including a selection ending at the next line's start.
    for(const {raw,offset,fenced,task} of noteRows(before)){
      const edge=offset+raw.length
      if(caret?start<offset || start>edge:end<=offset || start>=edge || !raw.trim()) continue
      if(fenced){code=true;continue}
      const [lead,bullet]=raw.match(/^[ \t]*([-*](?:[ \t]+|$))?/)
      if(task || /^\[[ xX]\](?:[ \t]|$)/.test(raw.slice(lead.length))) continue
      const at=offset+lead.length
      const prefix=bullet?(bullet.length===1?' [ ] ':'[ ] '):'- [ ] '
      after+=before.slice(from,at)+prefix
      from=at
      count++
      if(caret) first=last=Math.max(start,at)+prefix.length
      else{
        if(at<start) first+=prefix.length
        last+=prefix.length
      }
    }
    rich.focus()
    if(!count) return announce(code?'Code blocks stay unchanged.':'Choose a line without a checkbox.')
    after+=before.slice(from)
    if(!fitsNoteDocument(after)) return announce(noteDocumentMessage,true)
    draft.value=after
    draft.setSelectionRange(first,last,direction)
    addition={before,start,end,direction,after}
    changed()
    announce((count===1?'Checkbox added.':count+' checkboxes added.')+(code?' Code blocks stayed unchanged.':''))
  }
  undo.onclick=()=>{
    if(blocked() || !addition || draft.value!==addition.after) return
    draft.value=addition.before
    draft.setSelectionRange(addition.start,addition.end,addition.direction)
    addition=null
    changed()
    rich.focus()
    announce('Insertion undone.')
  }
  draft.oninput=()=>{addition=null;changed()}
  draft.onpaste=event=>{
    const input=event.clipboardData?.getData('text/plain')
    const {value,selectionStart:start,selectionEnd:end}=draft
    if(!input || fitsNoteDocument(value.slice(0,start)+input+value.slice(end))) return
    event.preventDefault()
    announce(noteDocumentMessage,true)
  }

  function showDiagramText(show){
    sample.hidden=!show
    drawingText.setAttribute('aria-expanded',String(show))
    drawingText.textContent=show?'Hide diagram text':'Show diagram text'
  }
  drawingText.onclick=()=>showDiagramText(sample.hidden)
  function choosePassage(value){
    const prior=passage
    passage=value
    const content=value?.original?'Selection':value?.transcript?'Transcript excerpt':value?'Selected content':'Full note text'
    const destination=(machine?name+' on '+machine.name:name)+(overrides?.effort?' · '+overrides.effort+' effort':'')
    sample.setAttribute('aria-label',!value || value.transcript?'Selected transcript passage':
      value.original?'Selected note text':value.label)
    find('scope').textContent=name?content+' → '+destination+(external?'. Your provider’s rates and limits apply.':' · Local'):'Choose a provider.'
    find('passage-title').textContent=value?value.label+' · '+value.text.length.toLocaleString()+' characters':''
    if(sample.value!==(value?.text||'')){
      sample.value=value?.text||''
      sample.setSelectionRange(0,0)
      sample.scrollTop=0
    }
    const drawings=find('drawing-preview')
    drawingText.hidden=!value?.drawing || !!value.editable
    if(prior!==value) showDiagramText(drawingText.hidden)
    if(value?.drawing && prior?.drawing!==value.drawing) void notePreview(drawings,value.drawing,{card:true})
    drawings.hidden=!value?.drawing
    if(drawings.hidden) drawings.replaceChildren()
    if(!value?.includes){
      includes.hidden=true
      includes.replaceChildren(includes.firstElementChild)
    }
    updateTrim()
    find('passage').hidden=!value
    paint()
  }
  function updateTrim(){
    find('trim').disabled=!sample.value.slice(sample.selectionStart,sample.selectionEnd).trim()
  }
  sample.onselectionchange=sample.onselect=updateTrim
  sample.oninput=()=>{
    if(!sample.readOnly) choosePassage({...passage,text:sample.value,includes:false,drawing:undefined})
  }
  find('trim').onclick=()=>{
    if(sample.readOnly) return
    const text=sample.value.slice(sample.selectionStart,sample.selectionEnd)
    if(!text.trim()) return
    sample.value=text
    sample.oninput()
    sample.focus()
  }
  find('unset').onclick=()=>{
    if(blocked() || generating || !find('result').hidden) return
    choosePassage()
    find('choices input:checked').focus()
    announce('Writing tools will use the note text.')
  }
  function eligible(){
    return draft.selectionStart<draft.selectionEnd && draft.value.slice(draft.selectionStart,draft.selectionEnd).trim()
  }
  function highlight(){
    const field=find('highlight')
    media?.highlight()
    if(aiming) aim()
    field.hidden=tools.hidden || (!eligible() && !media?.selected())
    field.disabled=reading || generating || !find('result').hidden || field.hidden
  }
  function reviewSelection(value,event,workflow=false){
    if(blocked() || tools.hidden || !value?.text?.trim()) return false
    if(reading || generating || !find('result').hidden){
      announce('Finish the current preview before choosing another selection.',true)
      return false
    }
    choosePassage(value)
    tools.open=true
    if(workflow) return true
    if(custom) find('choices input[value=custom]').click()
    const field=custom?instructions:sample.hidden?drawingText:sample
    field.toggleAttribute('data-quiet-focus',event?.detail>0)
    field.focus()
    if(field===instructions) field.scrollIntoView({block:'end'})
    announce(custom?'Ask about the selected content. Review it before sending.':'Review the selection and choose a writing tool.')
    return true
  }
  // An end of a selection inside a drawing goes to the border of that drawing, in Markdown mode too, so that a
  // drawing is asked about and changed as a whole. one says that exactly one drawing is selected.
  function wholeDrawing(text,start,end){
    let one=false,moved=false
    for(const b of rich.index().blocks){
      if(b.kind!=='diagram') continue
      const last=b.start+text.slice(b.start,b.start+b.length).replace(/\r?\n$/,'').length
      if(start>b.start && start<last){start=b.start;moved=true}
      if(end>b.start && end<last){end=last;moved=true}
      one=one || start===b.start && end===last
    }
    return moved || one?{start,end,one}:null
  }
  // Contract 5.16: the ID and the mark of a drawing are the coordinator's. The page asks for that one block of the
  // saved note, and gets none while the note on the coordinator is not the text of this page.
  async function drawingOf({start,end,source}){
    const note=link?.id()
    if(!note) return null
    const got=await engine.call('notes.open',{note,revision:null,from:start,to:end})
    const block=got.blocks.find(b=>b.kind==='diagram' && b.start===start)
    if(!block || got.text.slice(start-got.from,start-got.from+source.length)!==source) return null
    return {id:block.id,note,revision:got.head.revision,mark:got.body.diagrams?.find(d=>d.id===block.id)?.mark??0}
  }
  const cardOf=async handoff=>(await engine.call('inspect',{handoff})).data?.find(item=>item.kind==='card')?.value
  const unfit='The note changed, so this change no longer fits. Nothing was saved. Discard it and ask again.'
  // Ask AI on a drawing asks in words with a review, as a chat does, and the change comes back as the card of a
  // draft: split-edge and set-label alone. Nothing is written before Replace.
  async function propose(part,directions){
    generating=true
    paint()
    announce('Asking for the change…')
    try{
      await saver?.flush()
      const at=current() && draft.value===part.original?await drawingOf({start:part.start,end:part.end,source:part.text}):null
      if(!current()) return
      if(!at) throw Error('Save this note first, then ask again.')
      const {format}=await import('./references.js')
      const reference={v:1,kind:'diagram',workspace:null,id:at.id,universe:null,revision:at.revision,sub:null,label:'Diagram'}
      let result=await engine.ask({action:'luma.ask',review:true,
        input:{text:directions+'\n'+format(reference),references:[{kind:'note',id:at.note,revision:at.revision}]}}).result
      if(result.state==='running') result=await engine.follow(result.ids.operation)
      const card=result.waiting?await cardOf(result.waiting.handoff):null
      if(!current()) return
      if(!card?.card?.patch) throw Error('No change to this drawing was drafted.')
      if(draft.value!==part.original) announce('The note changed while Luma worked.')
      proposal={card,id:at.id,mark:at.mark,block:rich.index().blocks.find(b=>b.kind==='diagram' && draft.value.startsWith(part.text,b.start))?.id,word:find('reset').textContent}
      await showProposal()
    }catch(e){
      if(current()) announce(e?.message||'The change could not be drafted.',true)
    }finally{
      generating=false
      if(current()) paint()
    }
  }
  // The changed area: the drawing as the ops of the card leave it on the note as it stands now. Where they no
  // longer fit, the sentence stands there and Replace is off.
  async function showProposal(){
    const held=proposal
    const [{patchText},{patchDiagram}]=await Promise.all([import('./note-blocks.js'),import('./diagram-patch.js')])
    if(!current() || proposal!==held) return
    const text=draft.value,index=rich.index(),at=index.blocks.find(b=>b.id===held.block)
    const made=at && patchText(text,{...index,blocks:index.blocks.map(b=>b===at?{...b,id:held.id}:b)},held.card.card.patch.changes,
      {diagram:patchDiagram,diagrams:[{id:held.id,mark:held.mark}]})
    held.ready=!!made?.ok
    let area=root.querySelector('.ne-change')
    if(!area){
      area=document.createElement('div')
      area.className='ne-change'
      preview.before(area)
    }
    area.replaceChildren()
    if(held.ready) void notePreview(area,made.text.slice(at.start,made.text.length-(text.length-at.start-at.length)).replace(/\r?\n$/,''),{card:true})
    else area.textContent=unfit
    for(const part of [preview,find('append'),find('insert'),find('copy'),find('format'),find('placement')]) part.hidden=true
    find('reset').textContent='Discard'
    find('caption').textContent='Change to the selected diagram'
    find('plan').hidden=true
    find('result').hidden=false
    paint()
    announce(held.ready?'The change is ready. Replace saves it, Discard drops it.':unfit,!held.ready)
  }
  function endProposal(){
    if(!proposal) return
    find('reset').textContent=proposal.word
    proposal=undefined
    pressing=false
    root.querySelector('.ne-change')?.remove()
    for(const part of [preview,find('append'),find('insert'),find('copy'),find('placement')]) part.hidden=false
    find('caption').textContent=''
    find('result').hidden=true
    find('plan').hidden=false
    selection()
    paint()
  }
  // One press is one answer to the card. The coordinator judges the note as it stands: a note that moved gives a
  // new card, which is shown anew, or the sentence, and what was shown before is never saved.
  async function press(decision){
    const held=proposal
    if(pressing || blocked() && decision==='save') return
    pressing=true
    paint()
    try{
      if(decision==='save') await saver?.flush()
      const result=await engine.answer(held.card,decision,{shown:[]})
      if(!current() || proposal!==held) return
      if(result.problem==='card_changed'){
        const card=await cardOf(held.card.handoff)
        if(!current() || proposal!==held) return
        if(!card?.card?.patch){
          endProposal()
          return announce(unfit,true)
        }
        held.card=card
        pressing=false
        await showProposal()
        if(held.ready) announce('The note changed. This is the change on the note as it is now.')
      }else if(result.problem){
        held.ready=false
        root.querySelector('.ne-change').textContent=unfit
        announce(result.problem==='stale_revision'?unfit:'This change was not saved.',true)
      }else if(decision==='discard'){
        endProposal()
        announce('Change discarded.')
      }else{
        endProposal()
        void link.arrive?.()
        announce(result.state==='done'?'Diagram replaced.':'Answered. The note shows the change once it is saved.')
      }
    }catch{
      if(current() && proposal===held) announce('Luma could not be reached. Try again.',true)
    }finally{
      if(proposal===held) pressing=false
      if(current()) paint()
    }
  }
  function selectNote({text,start,end},event,workflow=false,direct=false){
    if(text!==draft.value) return false
    const whole=engine && store?wholeDrawing(text,start,end):null
    if(whole) ({start,end}=whole)
    const selected=text.slice(start,end)
    const drawing=selected.includes('\x60\x60\x60luma-diagram\n')?selected:undefined
    const label=direct?'Selected diagram':'Selected note text'
    const value={label,text:selected,start,end,original:text,drawing,whole:!!whole?.one}
    if(!reviewSelection(value,event,workflow)) return false
    offerMedia(value)
    if(!workflow && document.activeElement===instructions && !includes.hidden) instructions.scrollIntoView({block:'end'})
    return true
  }
  function useSelection(event,workflow=false){
    if(!eligible()){
      const item=media?.selected()
      if(!item || workflow || reading || blocked()) return false
      void (async()=>{
        reading=true
        paint()
        try{
          const value=await item.read()
          reading=false
          if(!current() || item.key!==media.selected()?.key) return
          if(!value?.text?.trim() || value.valid?.()===false) return announce('This recording has no transcript to send.',true)
          askMedia?.(value,event)
        }catch(error){if(current()) announce(error.message||'Could not read this selection.',true)}
        finally{reading=false;if(current()) paint()}
      })()
      return true
    }
    return selectNote({text:draft.value,start:draft.selectionStart,end:draft.selectionEnd},event,workflow)
  }
  find('highlight').onclick=useSelection
  // Attachments are separate from the Markdown. A range may cross their
  // anchors, but reading an excerpt always requires a separate choice.
  function offerMedia(note){
    const rows=media.within(note.start,note.end)
    if(!rows.length) return
    includes.hidden=false
    note.includes=true
    for(const row of rows){
      const label=document.createElement('label'),input=document.createElement('input')
      input.type='checkbox'
      label.append(input,row.label)
      includes.append(label)
      input.onchange=async()=>{
        if(includes.disabled || blocked()) return
        const previous=passage
        reading=true
        paint()
        try{
          const item=input.checked?await row.read():undefined
          if(!current() || previous!==passage) return
          if(input.checked && (!item?.text?.trim() || item.valid?.()===false))
            throw Error('No text available. Check the file or recording transcript.')
          row.item=item
          const items=rows.map(x=>x.item).filter(Boolean)
          choosePassage(!items.length?note:{
            text:[note.text,...items.map(i=>i.label+'\n'+i.text)].join('\n\n'),
            label:'Selected content',editable:true,includes:true,drawing:note.drawing,
            valid:()=>items.every(i=>i.valid?.()!==false)
          })
        }catch(error){
          input.checked=false
          if(current()) announce(error.message||'Could not read this selection.',true)
        }finally{
          reading=false
          if(current()) paint()
        }
      }
    }
  }
  const picker=find('provider'),target=find('machine'),instructions=find('instructions')
  const remote=()=>!!machine && machine.id!=='mac'
  let scanning=false,mode='brief'
  const providers=()=>machine?machine.providers||[]:writing.providers||[]
  const routeName=choice=>choice?.model?choice.name+' · '+choice.model:choice?.name
  // Make default has nothing to do when the saved choice already is this route at this effort.
  const pinned=choice=>{
    find('pin').disabled=!provider || writing?.preferred===provider && (overrides?.effort??'')===(choice?.effort??'')
  }
  function writer(keep){
    const choice=custom?providers().find(item=>item.id===picker.value):writing
    ;({revision,external}=choice||{})
    name=routeName(choice)
    provider=choice?.id
    const label=name?name+(machine?' · '+machine.name:external?' · External':' · Local'):'Choose a provider'
    find('model').textContent=label
    find('scan').hidden=remote()
    find('follow').hidden=!writing?.preferred || writing.preferred==='auto'
    effortChoice(choice,keep)
    pinned(choice)
    find('model-state').textContent=
      writing?.unavailable?
      'Saved model unavailable. Choose a model to continue.':
      !writing?.providers?.length?'Scan this computer to find compatible models.':
      writing.preferred && writing.preferred!=='auto'?'Default for Notes · '+(writing.preferredName||'Saved model'):
      'Following Agent when compatible.'
    choosePassage(passage)
  }
  // The efforts that this route offers. With none picked the provider takes its own.
  function effortChoice(choice,keep){
    const fields=find('options')
    fields.replaceChildren()
    overrides={}
    if(!choice?.efforts?.length) return
    const caption=document.createElement('label'),select=document.createElement('select')
    caption.textContent='Reasoning effort'
    select.add(new Option('Provider default',''))
    for(const id of choice.efforts) select.add(new Option(id,id))
    const value=keep?keep.effort??'':choice.effort
    select.value=choice.efforts.includes(value)?value:''
    const read=()=>{overrides=select.value?{effort:select.value}:{}}
    read()
    select.onchange=()=>{
      read()
      pinned(choice)
      choosePassage(passage)
    }
    caption.append(select)
    fields.append(caption)
  }
  function loadMachine(keep){
    machine=writing.machines?.find(item=>item.id===target.value)
    const catalog=providers()
    picker.replaceChildren(new Option('Choose a provider',''))
    for(const option of catalog) picker.add(new Option(routeName(option)+(option.external?' · External':' · Local'),option.id))
    const selected=keep || (machine?machine.provider:writing.provider)
    picker.value=catalog.some(item=>item.id===selected)?selected:''
    writer(keep && picker.value===keep?overrides:undefined)
  }
  function options(next,keep){
    writing=next
    target.parentElement.hidden=!next.machines?.length
    target.replaceChildren()
    for(const item of next.machines||[]){
      const offline=item.id!=='mac' && !item.providers?.length
      const option=new Option(item.name+(offline?' · Unavailable':item.id==='mac'?' · Coordinator':''),item.id)
      option.disabled=offline
      target.add(option)
    }
    target.value=next.machine??'mac'
    loadMachine(keep)
  }
  async function preference(action){
    if(!custom || action==='scan' && remote() || scanning || generating || blocked() || !find('result').hidden || !configure) return
    scanning=true
    find('providers').disabled=true
    paint()
    announce(action==='scan'?'Checking this coordinator…':'Saving your preference…')
    try{
      const value=action==='pin'?{...providers().find(item=>item.id===provider).pin,effort:overrides.effort??null}:null
      const next=await configure(action==='scan'?{op:'scan'}:{op:'choose',value})
      if(!current()) return
      options(next,action==='scan'?provider:null)
      announce(action==='scan'?'Scan complete. Review the model before sending.':'Notes preference saved on this coordinator.')
    }catch(e){
      announce(e.message||'Couldn’t update the model. Scan again.',true)
    }finally{
      scanning=false
      if(current()){find('providers').disabled=false;paint()}
    }
  }
  find('scan').onclick=()=>preference('scan')
  find('pin').onclick=()=>preference('pin')
  find('follow').onclick=()=>preference('auto')
  target.onchange=()=>loadMachine()
  picker.onchange=()=>writer()
  instructions.oninput=paint
  if((custom || enabled===true && name && revision && typeof external==='boolean') && typeof generate==='function'){
    tools.hidden=false
    find('providers').hidden=!custom
    find('instruct').hidden=!custom
    if(custom && typeof references==='function'){
      instructions.placeholder='Describe the change or type @ to add a reference'
      // A writing preview has no tool or machine authority.
      const source=()=>references().filter(row=>row.kind!=='Machine' && row.kind!=='Tool')
      source.allowed=references.allowed
      source.notes=references.notes
      source.resolve=references.resolve
      source.universe=references.universe
      mentions=mentionField(instructions,{references:source})
      find('instruct').after(mentions.element)
      tools.ontoggle=()=>{if(current()) mentions.refresh()}
    }
    if(custom) options(writing)
    else writer()
    find('description').textContent=modes[mode][1]
    for(const [value,[label,hint]] of Object.entries(modes)){
      if(value==='custom' && !custom) continue
      const choice=document.createElement('label'),input=document.createElement('input')
      Object.assign(input,{type:'radio',name:radioGroup,checked:value===mode,value})
      input.onchange=()=>{
        mode=value
        find('description').textContent=hint
        find('instruct span').textContent=mode==='custom'?'Your instructions':'Additional instructions (optional)'
        paint()
      }
      choice.append(input,label)
      find('choices').append(choice)
    }
  }
  function readInstructions(){
    if(passage && (passage.original && passage.original!==draft.value || passage.valid?.()===false || passage.text!==sample.value))
      throw Error('The selection changed. Select it again before sending.')
    if(!custom || find('instruct').hidden) return ''
    if(!tools.open || tools.hidden || find('plan').hidden) throw Error('Open Writing tools to review your instructions.')
    if(instructions.value.length>instructions.maxLength) throw Error('Shorten the instructions to 2,000 characters.')
    const value=(mentions?mentions.read():instructions.value).trim()
    if(value.length>promptLimit(value)) throw Error('Use up to 2,000 characters of instructions and 10,000 in total with references.')
    return value
  }
  create.onclick=async()=>{
    if(blocked() || tools.hidden || !tools.open || generating || (!passage && !valid()) || !find('result').hidden) return
    if(create.disabled || !revision) return
    let directions
    try{
      directions=readInstructions()
    }catch(error){return announce(error.message,true)}
    const selectionAtRequest=passage
    if(engine && store && directions && selectionAtRequest?.whole) return void propose(selectionAtRequest,directions)
    fromPassage=!!selectionAtRequest
    source=selectionAtRequest?.text??draft.value
    generating=true
    paint()
    announce('Generating a preview. You can keep editing the note.')
    let started=false
    try{
      // Generate is the explicit one-time send action for the visible scope.
      const options={mode,text:source,revision,consent:true,
        ...(custom?{provider,instructions:directions,...overrides,...(remote()?{target:machine.id}:{})}:{})}
      if(historyView){
        const captured=draft.value
        await saver.flush()
        if(!current()) return
        if(captured!==draft.value || original!==captured || passage!==selectionAtRequest || directions!==readInstructions())
          throw Error('The note or selection changed. Review it and generate again.')
        const part=selectionAtRequest
        if(part) options.selection=part.original?
          {kind:part.drawing?'diagram':'text',start:part.start,end:part.end}:
          {kind:part.transcript?'transcript':part.media||part.includes?'media':'excerpt'}
        started=await historyView.start(options)
        return
      }
      const result=await generate(options)
      if(!current()) return
      if(selectionAtRequest && (passage!==selectionAtRequest || selectionAtRequest.valid?.()===false)){
        announce(selectionAtRequest.transcript?'The transcript changed. Select a passage again for a fresh preview.':
          'The selection changed. Select it again for a fresh preview.')
        return
      }
      if(typeof result?.text!=='string' || !result.text.trim())
        throw Error('No usable preview returned. Your note is unchanged.')
      find('caption').textContent=[modes[mode][0],selectionAtRequest?.label,result.model||name].filter(Boolean).join(' · ')
      preview.value=result.text
      added=undefined
      find('result').before(find('passage'))
      find('plan').hidden=true
      find('result').hidden=false
      selection()
      announce('Preview ready. Review it before adding text.')
      if(!confirming && tools.open && (document.activeElement===document.body || find('plan').contains(document.activeElement)))
        preview.focus()
    }catch(e){
      if(current()) announce(e?.message||'Couldn’t generate a preview. Your note is unchanged.',true)
    }finally{
      generating=false
      if(current()){
        if(runs?.row() && !existing){saved('');saver.changed()}
        paint()
        if(closeAfterStart){
          const resume=closeAfterStart.resume
          closeAfterStart=undefined
          if(started) requestClose(resume)
        }
      }
    }
  }
  const selected=()=>preview.selectionStart!==preview.selectionEnd
  const excerpt=()=>selected()?preview.value.slice(preview.selectionStart,preview.selectionEnd):preview.value
  const hasTasks=value=>[...noteRows(value)].some(row=>row.task)
  const format=find('format button')
  function selection(){
    const part=selected()
    find('placement').textContent=hasTasks(excerpt())?
      'Review each task. Insert keeps the checklist on separate lines at the cursor or after the current line.':
      'Edit or select part of the preview. Insert adds text after the note’s cursor or selection.'
    find('format').hidden=(reviewed?.mode??mode)!=='actions' || !formatted && !listPreview(preview)
    format.textContent=formatted?'Undo formatting':part?'Convert selected lines':'Convert list to checklist'
    find('append').textContent=part?'Append selection':'Append to note'
    find('insert').textContent=part?'Insert selection':'Insert at cursor'
    find('copy').textContent=part?'Copy selection':'Copy preview'
    for(const action of ['append','insert','copy']) find(action).disabled=!excerpt().trim()
  }
  preview.oninput=()=>{formatted=undefined;selection()}
  preview.onselect=preview.onselectionchange=selection
  format.onclick=()=>{
    if(blocked() || find('result').hidden || (reviewed?.mode??mode)!=='actions') return
    const undoing=!!formatted,edit=formatted||listPreview(preview)
    if(!edit) return
    formatted=undoing?undefined:edit
    preview.value=undoing?edit.before:edit.after
    preview.setSelectionRange(undoing?edit.start:edit.first,undoing?edit.end:edit.last,edit.direction)
    selection()
    preview.focus()
    announce(undoing?'Preview formatting undone.':'Checklist preview ready. Review before adding it to your note.')
  }
  function include(append){
    if(find('result').hidden || !insert(excerpt(),append,hasTasks(excerpt()))) return
    if(!selected()) added=preview.value
    announce('Text added to the note. You can undo this insertion.')
  }
  find('replace').onclick=()=>{
    if(proposal) return void press('save')
    const range=reviewed?reviewed.range:passage
    if(blocked() || stalePreview() || find('result').hidden || !range?.original || draft.value!==range.original) return
    const {start,end,original:before}=range,value=excerpt()
    if(!value.trim() || before.slice(start,end)!==range.text) return
    const after=before.slice(0,start)+value+before.slice(end)
    if(!fitsNoteDocument(after)) return announce(noteDocumentMessage,true)
    draft.value=after
    draft.setSelectionRange(start,start+value.length)
    addition={before,start,end,after,direction:'forward'}
    changed()
    if(!selected()) added=preview.value
    rich.focus()
    announce('Selection replaced. Undo insertion restores your original text.')
  }
  find('append').onclick=()=>include(true)
  find('insert').onclick=()=>include(false)
  find('copy').onclick=async()=>{
    if(blocked() || find('result').hidden || !excerpt().trim()) return
    try{
      await navigator.clipboard.writeText(excerpt())
      if(current()) announce('Copied to the clipboard.')
    }catch{
      if(!current() || find('result').hidden) return
      preview.focus()
      if(!selected()) preview.select()
      announce('Use your device’s Copy command on the selected text.')
    }
  }
  find('reset').onclick=()=>{
    if(proposal) return void press('discard')
    if(blocked()) return
    preview.value=''
    if(reviewed){
      reviewed=undefined
      historyView.deselect()
      find('result').hidden=true
      find('caption').textContent=''
      added=formatted=undefined
      paint()
      announce()
      return
    }
    source=added=formatted=undefined
    fromPassage=false
    find('caption').textContent=''
    find('instruct').before(find('passage'))
    find('result').hidden=true
    find('plan').hidden=false
    paint()
    announce('Preview discarded.')
    find('choices input:checked').focus()
  }

  host.append(root)
  // Repeated native dialog cancel events can be non-cancelable. Handle the
  // key before that default action, including while a save is in flight.
  const dialog=root.closest('dialog')
  const keyTarget=dialog||root
  const shortcut=event=>{
    if(root.closest('[inert]')) return
    if((event.metaKey||event.ctrlKey) && event.key.toLowerCase()==='s' && !event.isComposing){
      event.preventDefault()
      if(!event.repeat && !blocked() && canSave()){
        if(saver) void saver.flush().catch(()=>{})
        else submit.click()
      }
    }
  }
  const escape=event=>{
    if(root.closest('[inert]')) return
    if(event.key==='Escape' && !event.isComposing && !event.defaultPrevented){
      event.preventDefault()
      if(!event.repeat) requestClose()
    }
  }
  const closed=()=>{if(!dialog.open) dispose()}
  keyTarget.addEventListener('keydown',escape)
  keyTarget.addEventListener('keydown',shortcut)
  dialog?.addEventListener('close',closed)
  const askMedia=tools.hidden?undefined:(value,event)=>reviewSelection({...value,media:true,editable:true},event)
  let addAttachment=addFiles
  const recorder=noteRecorder(root.querySelector('.note-audio'),{...(take?{take}:{}),recordingKey,ask:askMedia,onActivity,
    attachRecording:addFiles?async file=>{await addFiles([file]);return true}:
      files && autosave?(file,recording)=>addAttachment([file],media.recordingPosition(),recording):undefined,
    recordingLimit:files?.limits.maxFile,saveSpeech:files?.limits.recordings,
    dismiss:()=>media.hide('audio'),insert(value){
    const at=draft.selectionEnd,stamp=/^\[\d+:\d+\]$/.test(value)
    const prefix=at && !/\s/.test(draft.value[at-1])?(stamp?' ':'\n'):''
    return insert(prefix+value+(stamp?' ':''))
  },announce:()=>{
    // The recorder already announces each audio event in its own live region.
    media?.highlight()
    if(!generating && !saving && !status.classList.contains('ne-error')) announce()
  }})
  transcript=noteSource(find('source'),{
    blocked,onActivity,canReview:!tools.hidden,canAsk:custom,dismiss:()=>media.hide('source'),
    insert:value=>{
      const at=draft.selectionEnd
      return insert((at && !/\s/.test(draft.value[at-1])?'\n':'')+value+(/\S/.test(draft.value[at]||'')?'\n':''))
    },
    invalidate(){
      if(!passage?.transcript) return
      source=undefined
      choosePassage()
      if(!generating && find('result').hidden) announce('The selection was cleared. Choose a passage again to review it.')
    },
    review(value,pointer,ask){
      if(blocked() || tools.hidden || generating || !find('result').hidden ||
         !value?.text?.trim()) return false
      if(ask) return reviewSelection({...value,transcript:true,editable:true},{detail:pointer?1:0})
      choosePassage({text:value.text,label:value.label,transcript:true})
      tools.open=true
      const field=find('passage textarea')
      field.toggleAttribute('data-quiet-focus',!!pointer)
      field.focus()
      field.scrollTop=0
      announce('Check this excerpt and choose a writing tool. Your note stays separate.')
      return true
    }
  })
  let sharing
  function dispose(){
    if(disposed) return
    disposed=true
    sharing?.close()
    historyView?.dispose()
    saver?.dispose()
    closeCard?.()
    attachments?.dispose()
    keyTarget.removeEventListener('keydown',escape)
    keyTarget.removeEventListener('keydown',shortcut)
    document.removeEventListener('selectionchange',highlight)
    draft.removeEventListener('select',highlight)
    dialog?.removeEventListener('close',closed)
    commands.dispose()
    media.dispose()
    mentions?.dispose()
    noteMention?.close()
    noteReferences?.dispose()
    recorder.dispose()
    transcript.dispose()
    rich.dispose()
    passage=undefined
    sample.value=''
    endProposal()
    find('drawing-preview').replaceChildren()
    includes.replaceChildren()
    draft.value=preview.value=instructions.value=''
    text=original=addition=source=added=confirming=formatted=undefined
    status.textContent=find('caption').textContent=''
    root.remove()
    editors.delete(host)
  }
  function finish(){
    dispose()
    close()
  }
  function keep(){
    confirming=null
    review.hidden=true
    body.inert=false
    saver?.changed()
    rich.focus()
  }
  function ask(action){
    const saveOnly=action==='save',audio=recorder.busy
    saver?.idle()
    confirming=action
    const title=action==='discard'?'Discard unsaved edits?':saveOnly?(publish?'Publish the note and close?':'Save the note and close?'):publish?'Close the editor?':'Discard unsaved work?'
    review.setAttribute('aria-label',title)
    find('confirm .ne-title').textContent=title
    find('confirm p').textContent=[
      !saveOnly && draft.value!==original?(publish && action!=='discard'?'Your note will be saved as a draft.':'Your edits won’t be saved.'):'',
      attachments?.dirty?'Closing loses unsaved recording transcript changes. Save each transcript first.':'',
      transcript.dirty?'Closing clears the transcript. Only excerpts you inserted stay in the note.':'',
      audio?'Stop recording and check the local audio or video file before leaving. Closing can lose the last part. Encrypted recovery chunks may remain on this device.':'',
      hasPreview()?'Preview text you haven’t added will be lost.':'',
      generating?'The preview request may still finish. Its result won’t be kept.':''
    ].filter(Boolean).join(' ')
    find('accept').textContent=action==='delete'?'Delete note':action==='discard'?'Discard and close':publish?(saveOnly?'Publish and close':'Close editor'):saveOnly?(audio?'Save note and close':'Save note only'):'Discard and close'
    if(action==='delete'){
      review.setAttribute('aria-label','Delete this note?')
      find('confirm .ne-title').textContent='Delete this note?'
      find('confirm p').textContent='You can restore it from the list under Deleted.'
    }
    body.inert=true
    review.hidden=false
    find('keep').focus()
  }
  let closeAfterStart,afterConfirm,failedSave=false
  function requestClose(resume){
    if(fileBusy() || transcript.reading) return announce('Finish or cancel the file transfer first.')
    if(!current() || saving) return
    if(confirming) return keep()
    if(runs && generating){
      closeAfterStart={resume}
      return announce('Starting preview…')
    }
    if(failedSave && draft.value!==original){afterConfirm=resume;return ask('discard')}
    if(!publish && !flushes && saver?.pending) return announce('Finishing your save. Try again in a moment.')
    if(transcript.dirty || attachments?.dirty || recorder.busy || generating || hasPreview() || !publish && !(flushes && canSave()) && draft.value!==original){
      afterConfirm=resume
      return ask('close')
    }
    if((publish || flushes) && (saver?.pending || draft.value!==original)) return void commit(false,true,resume)
    finish()
    resume?.()
  }
  async function commit(asCopy=false,draftOnly=false,resume){
    if(!current() || saving || transferring || !canSave() || (asCopy && !valid())) return
    publishing=!!publish && !draftOnly && !asCopy
    saving=true
    // Stop only after confirmation. Keep the take available if saving fails.
    if(recorder.busy) recorder.stop?.()
    confirming=null
    review.hidden=true
    body.inert=true
    paint()
    announce(publishing?'Publishing…':'Saving note…')
    try{
      if(!saver || asCopy) await save(draft.value,asCopy)
      else{
        await saver.flush()
        if(draft.value!==original) throw Error('Finish editing before leaving this note.')
      }
      if(publishing) await publish()
    }catch(e){
      publishing=false
      if(!current()) return
      body.inert=false
      saving=false
      paint()
      announce(e?.message||'Couldn’t save. Your draft is still here.',true)
      rich.focus({preventScroll:true})
      return
    }
    if(current()){
      finish()
      resume?.()
    }
  }
  find('copy-note').onclick=()=>{
    if(!blocked() && valid() && !saver?.pending && !recorder.busy && !(transcript.dirty || attachments?.dirty) && !generating && !hasPreview())
      void commit(true)
    else announce('Finish the current recording or preview before saving a copy.')
  }
  find('keep').onclick=keep
  find('accept').onclick=()=>{
    if(!current() || saving) return
    if(confirming==='discard'){finish();afterConfirm?.()}
    else if(confirming==='save') void commit()
    else if(confirming==='delete') void erase()
    else if(confirming==='close'){
      if((publish || flushes && canSave()) && (saver?.pending || draft.value!==original)) void commit(false,true,afterConfirm)
      else{finish();afterConfirm?.()}
    }
  }
  submit.onclick=()=>{
    if(blocked() || !canSave()) return
    if(transcript.dirty || attachments?.dirty || recorder.busy || generating || hasPreview()) return ask('save')
    void commit()
  }
  if(root.closest('.note-page')){
    find('back').hidden=false
    find('back').onclick=()=>requestClose()
    find('icon').hidden=true
  }
  if(publish) find('cancel').textContent='Close'
  find('cancel').onclick=()=>requestClose()
  find('title').textContent=existing?'Edit note':'New note'
  const releaseDraft=longNoteSource(text)?bufferDraft(draft):undefined
  draft.value=text.replace(/\r\n?/g,'\n')
  original=draft.value
  const caret=longNoteSource(original)?0:original.length
  draft.setSelectionRange(caret,caret)
  function saved(value){
    original=value
    failedSave=false
    existing=true
    find('copy-note').hidden=true
    find('title').textContent='Edit note'
    paint()
  }
  const shareButton=find('share-note')
  shareButton.hidden=!publicShare
  shareButton.after(planButton,deleteButton)
  shareButton.onclick=async()=>{
    if(blocked() || sharing) return
    const {openNoteShare}=await import('/note-library.js')
    if(blocked() || sharing || !shareButton.isConnected) return
    sharing=openNoteShare(root,{trigger:shareButton,onClose:()=>{sharing=undefined},
      request:async op=>{
        if(op==='sharePublicNote'){
          if(!draft.value.trim()) throw Error('Write something before sharing.')
          if(saver) await saver.flush()
          else if(draft.value!==original) throw Error('Save the note before sharing.')
        }
        if(disposed) throw Error('Reopen the note to share.')
        return publicShare(op)
      }})
  }
  let selectingCommand=false
  // Contract 5.11, 6, with the option store: the label is the store's, and it says Saved only after the
  // coordinator's receipt. While something typed is not yet in the copy it says Saving.
  const told={text:'',error:false}
  let cardKey='',closeCard,choiceHost,readBar,byLine
  if(store){
    choiceHost=document.createElement('div')
    choiceHost.className='ne-choice'
    readBar=document.createElement('div')
    readBar.className='ne-reading'
    readBar.setAttribute('role','status')
    readBar.hidden=true
    const here=document.createElement('button')
    here.type='button'
    here.className='ne-btn'
    here.textContent='Edit here'
    here.onclick=()=>link.editHere()
    readBar.append('This note is open for editing in another tab.',here)
    byLine=document.createElement('span')
    byLine.className='ne-byline'
    byLine.hidden=true
    find('sync').after(byLine)
    body.before(readBar,choiceHost)
  }
  function label(){
    if(!current() || !saver) return
    const id=link.id(),state=id?store.state(id):null
    const typed=draft.value!==original || saver.pending
    const notice=find('sync')
    notice.textContent=told.error?told.text:typed?(canSave()?'Saving':'Unsaved'):state||told.text
    notice.classList.toggle('ne-error',told.error || !typed && state==='Not accepted')
  }
  function stored(){
    if(!current()) return
    label()
    const [author,drafted]=link.byline().map(name=>name && name!=='none'?name:'')
    byLine.textContent=[author,drafted && 'Drafted by '+drafted].filter(Boolean).join(' · ')
    byLine.hidden=!byLine.textContent
    const id=link.id(),found=id?store.choice(id):null
    const key=found?found.kind+' '+found.id:''
    if(key===cardKey) return
    cardKey=key
    closeCard?.()
    closeCard=undefined
    if(!found) return
    const settle=choice=>async()=>{
      try{
        const answer=await store.resolve(id,choice)
        if(current() && answer?.id) announce('Saved as a new note.')
      }catch(error){if(current()) announce(error?.message||'Your choice was not saved.',true)}
    }
    const copy=async()=>{
      try{
        await navigator.clipboard.writeText(found.mine)
        if(current()) announce('Copied to the clipboard.')
      }catch{if(current()) announce('The text was not copied.',true)}
    }
    void import('/note-choice.js').then(({choiceCard})=>{
      if(!current() || cardKey!==key || closeCard) return
      closeCard=choiceCard(choiceHost,found,{both:settle('new'),keep:found.kind==='refused'?copy:settle('restore'),discard:settle('discard')})
    }).catch(()=>{if(current()) announce('Your choice could not be shown.',true)})
  }
  // A new note gets its row before a take or the Mac's recorder names it.
  async function make(){
    if(existing || saver && draft.value!==original && canSave()) return saver?.flush()
    if(!fits()) throw Error(noteDocumentMessage)
    const value=draft.value
    await save(value)
    if(current() && !existing){
      saved(value)
      saver?.changed()
    }
  }
  // Contract 5.12, THE MAC'S RECORDER: what the next take from the screen is bound to.
  const mac=!!take && !!link && document.documentElement.dataset.lumaMeeting==='available'
  let takeBlock
  function aim(){
    const node=root.querySelector('.note-recorder')
    if(node) node.dataset.take=JSON.stringify({note:link.note(),block:takeBlock??=crypto.randomUUID(),
      anchor:link.placed(rich.selection()?.end??draft.selectionEnd)})
  }
  const saver=autosave?noteSaver({
    read:()=>({value:draft.value,dirty:draft.value!==original,existing}),valid:()=>!selectingCommand && canSave(),current,
    updated:saved,
    write:async value=>{
      try{await save(value)}
      catch(error){
        failedSave=true
        if(current() && [404,409].includes(error.status)){
          find('copy-note').hidden=false
          announce(error.message,true)
        }
        throw error
      }
    },
    notice:store?{set textContent(text){told.text=text;label()},
      classList:{toggle(_name,error){told.error=!!error;label()}}}:find('sync'),savedLabel:()=>publish?isDraft()?'Draft saved':'Published':'Saved'
  }):undefined
  const flushes=!!store && !!saver
  const hasWorkflow=()=>mentions && references.allowed?.()!==false && references().some(item=>item.kind==='Workflow')
  const workflow=hasWorkflow()?()=>{
    if(blocked()) return
    if(generating || !find('result').hidden) return announce('Finish reviewing the current preview before choosing a workflow.')
    if(!hasWorkflow()) return announce('No saved workflows are available. Refresh Notes to check again.',true)
    if(eligible()){
      if(!useSelection(null,true)) return
    }else choosePassage()
    tools.open=true
    find('choices input[value=custom]').click()
    mentions.open('Workflow')
    announce(passage?'Choose a workflow for the selected text.':'Choose a workflow for the full note.')
  }:null
  const filePicker=find('attach')
  // Hold the insertion point while the native picker temporarily takes focus.
  let uploadAt
  const attach=attachFiles || (files && saver?()=>{
    if(blocked()) return
    uploadAt=rich.selection()?.end??draft.selectionEnd
    filePicker.click()
  }:undefined)
  const rich=noteRich(draft,{...(blocks?{blocks:true,files:()=>files?.list()||[]}:{}),...(workspace?{workspace}:{}),releaseDraft,announce,blocked,insertChecklist,workflow,devices:references?.devices,attach,references,drawing:engine && store?drawingOf:undefined,
    askDiagram:tools.hidden?undefined:(range,event)=>selectNote(range,event,false,true)})
  aiming=mac
  const noteReferences=references && mentionField(draft,{references,enabled:()=>!blocked(),
    anchor:always=>always || !rich.surface.hidden?rich.surface:draft,
    chooseReference:(from,to,value)=>rich.replaceRange(from,to,value)})
  if(noteReferences) rich.surface.after(noteReferences.element)
  let noteMention
  async function insertUniverse({text,start,end},kind='Universe'){
    if(blocked() || noteMention || draft.value!==text) return
    const panel=document.createElement('dialog'),heading=document.createElement('h3'),search=document.createElement('input')
    const actions=document.createElement('div'),cancel=document.createElement('button')
    panel.className='ne-link-dialog ne-universe-dialog'
    panel.setAttribute('aria-label','Insert '+kind+' reference')
    heading.textContent='Insert '+kind+' reference'
    search.type='search'
    search.placeholder='Search '+kind
    search.setAttribute('aria-label',search.placeholder)
    actions.className='ne-buttons'
    cancel.type='button'
    cancel.className='ne-btn'
    cancel.textContent='Cancel'
    cancel.onclick=()=>panel.close()
    panel.addEventListener('keydown',event=>{
      if(event.key==='Escape' && !event.isComposing){
        event.preventDefault()
        if(!event.repeat) panel.close()
      }
    })
    let reference
    const picker=mentionField(search,{references,inlineSearch:true,searchKind:kind,engine:store?engine:undefined,
      chooseReference:(_from,_to,value,item)=>{
        reference=kind==='Diagram'?'\n'+item.text+'\n':value
        panel.close()
      }})
    noteMention=panel
    actions.append(cancel)
    panel.append(heading,search,picker.element,actions)
    root.append(panel)
    const closed=new Promise(resolve=>{panel.onclose=resolve})
    try{
      panel.showModal()
      picker.open(kind)
      await closed
    }finally{
      picker.dispose()
      panel.remove()
      if(noteMention===panel) noteMention=undefined
    }
    if(!current() || blocked()) return
    if(draft.value!==text) return announce('The note changed. Choose the reference again.',true)
    if(reference) rich.replaceRange(start,end,reference)
    else rich.focus({preventScroll:true})
  }
  media=noteMedia(root,draft,rich,recorder,transcript,blocked,highlight,id=>{
    let anchor=files.list().find(file=>file.id===id)?.anchor
    // Contract 4G, choose: a file without an anchor stands with the note at no place in its text.
    if(store && anchor==null) return
    const source=files.source?.()??original
    if(anchor!==undefined && source.includes('\r\n')) anchor=source.slice(0,anchor).replaceAll('\r\n','\n').length
    return moveNoteAnchor(anchor,original,draft.value)??draft.value.length
  },file=>attachments.excerpt(file),blocks?id=>attachments?.select(id):undefined)
  if(attach && files && saver){
    const fileButton=root.querySelector('[data-ne-attach]')
    const lock=value=>{
      transferring=value
      if(!value && !existing && files.list().length){
        saved('')
        saver.changed()
      }
      filePicker.disabled=fileButton.disabled=value
      rich.surface.inert=value
      draft.readOnly=value
      paint()
    }
    const ready=import('/note-attachments.js').then(({noteAttachments})=>{
      if(!current()) return
      attachments=noteAttachments(find('files'),{...files,blocked,lock,onActivity,place:media.files,ask:askMedia,
        ...(blocks?{blocks:true,onSelect:id=>media.pick(id??undefined)}:{}),...(player?{player}:{}),...(workspace?{workspace}:{}),...(speech?{speech}:{}),checkpoint:async()=>{
        if(!existing && draft.value && !draft.value.trim()) rich.replaceRange(0,draft.value.length,'')
        if(!fits()) throw Error(noteDocumentMessage)
        lock(true)
        await saver.flush()
        if(!current() || draft.value!==original) throw Error('Save the note before changing files.')
      }})
      return attachments
    }).catch(()=>{if(current()) announce('Reopen Notes to load attachments.',true)})
    const add=(items,at=rich.selection()?.end??draft.selectionEnd,recording)=>{
      const selected=Array.from(items)
      const anchor=!existing && !draft.value.trim()?0:Math.min(at,draft.value.length)
      pendingFiles++
      return ready.then(api=>{if(current()) return api?.add(selected,anchor,recording)})
        .finally(()=>{pendingFiles--;onActivity?.()})
    }
    addAttachment=add
    filePicker.disabled=false
    filePicker.onchange=()=>{add(filePicker.files,uploadAt);filePicker.value=''}
    for(const type of ['dragover','drop','paste']) body.addEventListener(type,event=>{
      const data=event.clipboardData||event.dataTransfer
      if(!data?.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      if(type!=='dragover' && !blocked()) add(data.files,type==='drop'?rich.dropPosition(event):undefined)
    },true)
  }
  const commands=noteCommands(root,rich,draft,{id:radioGroup+'-commands',announce,blocked,workflow,media,attach,onActivity,
    press:mac?()=>{
      void make().catch(()=>{})
      takeBlock=undefined
      aim()
    }:undefined,
    universe:references?.universe?insertUniverse:undefined,lookup:references?insertUniverse:undefined,
    pause:()=>{selectingCommand=true;saver?.idle()},
    resume:()=>{selectingCommand=false;saver?.changed()},
    write:tools.hidden?null:()=>{
      tools.open=true
      if(!find('result').hidden) return preview.focus()
      if(generating) return tools.querySelector('summary').focus()
      choosePassage()
      if(custom){
        find('choices input[value=custom]').click()
        instructions.focus()
      }else find('choices input:checked').focus()
    }
  })
  if(runs && saver){
    find('history-list').before(find('result'))
    find('reset').textContent='Close preview'
    historyView=previewHistory({runs,find,current,paint,announce,modes,
      canSwitch:()=>!blocked() && !hasPreview(),
      show(row){
        const {kind,start,end}=row.selection||{}
        const replace=kind==='text' && runs.row()?.version===row.version && draft.value===original &&
          Number.isInteger(start) && Number.isInteger(end) && start>=0 && start<end && end<=original.length
        reviewed={...row,range:replace?{original,start,end,text:original.slice(start,end)}:undefined}
        preview.value=row.text
        added=formatted=undefined
        find('caption').textContent=[modes[row.mode]?.[0],row.name,row.machine,row.model,row.effort].filter(Boolean).join(' · ')
        find('result').hidden=false
        selection()
        paint()
      }
    })
  }
  document.addEventListener('selectionchange',highlight)
  draft.addEventListener('select',highlight)
  changed()
  rich.focus({preventScroll:true})
  const fileBusy=()=>!!(transferring || pendingFiles || attachments?.busy || commands.reading)
  const editor={dispose,requestClose,get value(){return draft.value},
    // For the page with the option store.
    stored,make,flush:()=>saver?.flush(),hold(on){away+=on?1:-1},
    get unsaved(){return !disposed && draft.value!==original && canSave()},
    get waiting(){return disposed || draft.value!==original || !!saver?.pending},
    get caret(){return rich.selection()?.end??draft.selectionEnd},
    // False while a composition runs: a new text would then not reach the surface.
    get steady(){return blocked() || !!rich.selection()},
    place:()=>rich.place(),goTo:place=>rich.goTo(place),
    open:async reference=>!!await attachments?.open(reference),
    read(on){
      reader=!!on
      readBar.hidden=!reader
      paint()
    },
    // A change from elsewhere: the text of the row, with the caret at its words.
    arrive(value){
      const next=value.replace(/\r\n?/g,'\n'),reading=reader
      attachments?.render()
      reader=false
      try{
        if(next===draft.value || draft.value!==original) return
        // An end of the selection outside what changed moves with its words. Inside it the ANCHOR places it.
        const old=draft.value,most=Math.min(old.length,next.length)
        let head=0,tail=0
        while(head<most && old[head]===next[head]) head++
        while(tail<most-head && old[old.length-1-tail]===next[next.length-1-tail]) tail++
        const moved=at=>at<=head?at:at>=old.length-tail?at+next.length-old.length:undefined
        const start=moved(draft.selectionStart),end=moved(draft.selectionEnd)
        const here=start===undefined || end===undefined?rich.place():undefined
        const direction=draft.selectionDirection
        draft.value=next
        draft.setSelectionRange(start??head,end??start??head,direction)
        original=next
        addition=null
        rich.sync()
        if(here) rich.goTo(here)
        changed()
      }finally{reader=reading}
    },
    suspend(){
      closeAfterStart=undefined
      commands.hide()
      for(const player of root.querySelectorAll('audio,video')) if(!player.srcObject) player.pause()
    },
    get activity(){
      if(disposed || saving || confirming) return
      if(recorder.busy){
        const state=recorder.state||root.querySelector('.note-recorder')?.dataset.state
        if(state==='recording' || state==='paused'){
          const action=state==='paused'?'Recording paused':'Recording'
          return {label:[action,recorder.sources].filter(Boolean).join(' · '),duration:recorder.duration,stop:recorder.stop}
        }
        if(state==='asking') return {label:'Waiting for access',stop:recorder.stop,cancel:true}
        if(state!=='ready') return {label:'Finishing recording'}
      }
      if(fileBusy()) return {label:transferring || pendingFiles?'Saving files…':'Loading file…'}
      if(transcript.reading) return {label:'Reading transcript…'}
      if(attachments?.failed && root.closest('.note-page[hidden]')) return {label:'Check file transfer'}
      if(recorder.busy) return {label:'Recording ready'}
      if(transcript.dirty || attachments?.dirty) return {label:'Transcript in progress'}
    },
    get dirty(){return !disposed && (this.busy || draft.value!==original || hasPreview() || (transcript.dirty || attachments?.dirty))},
    get busy(){return !disposed && (fileBusy() || saving || generating || recorder.busy || !!transcript.reading || !!saver?.pending)}}
  editors.set(host,editor)
  return editor
}

// Keep interactive controls outside contenteditable. Reserve the space after
// the chosen row so neither copying nor an editor repaint touches live media.
function noteMedia(root,draft,rich,recorder,transcript,blocked,changed,filePosition,readFile,pickFile){
  const slot=root.querySelector('.ne-media'),body=slot.parentNode,{surface}=rich
  const panes={audio:slot.querySelector('.note-audio'),source:slot.querySelector('.ne-source')}
  const resume={audio:root.querySelector('.ne-return-audio'),source:root.querySelector('.ne-return-source')}
  let recordingAt=0,recordingSource='',anchor=0,entries=[],reserved=new Set(),selectedKey
  // With blocks (pickFile) there is no Select button: the pane is selected by a press or a key, and nothing starts.
  const recordingSelect=pickFile?undefined:control('Select recording','recording')
  if(pickFile){
    const pane=panes.audio
    pane.tabIndex=0
    pane.setAttribute('role','group')
    pane.setAttribute('aria-label','Recording')
    pane.addEventListener('click',event=>{
      if(!event.target.closest?.('button,input,select,textarea,a,audio,video,label,[role=slider]')) pick(selectedKey==='recording'?undefined:'recording')
    })
    pane.addEventListener('keydown',event=>{
      if(event.target!==pane) return
      if(event.key==='Enter' || event.key===' '){event.preventDefault();pick(selectedKey==='recording'?undefined:'recording')}
      else if(event.key==='Escape' && selectedKey==='recording'){event.preventDefault();pick()}
    })
  }else{
    recordingSelect.hidden=true
    panes.audio.prepend(recordingSelect)
  }
  function pick(key){
    if(blocked()) return void pickFile(null)
    if(key!==undefined){
      const at=draft.selectionEnd
      draft.setSelectionRange(at,at)
      const selection=getSelection()
      if(surface.contains(selection?.anchorNode)) selection.removeAllRanges()
    }
    selectedKey=key
    if(key===undefined || key==='recording') pickFile(null)
    changed()
  }
  function control(label,key){
    const button=document.createElement('button')
    button.type='button'
    button.className='ne-btn ne-select-media'
    button.textContent='Select'
    button.setAttribute('aria-label',label)
    button.setAttribute('aria-pressed','false')
    button.onclick=()=>{
      if(blocked()) return
      const at=draft.selectionEnd
      draft.setSelectionRange(at,at)
      const selection=getSelection()
      if(surface.contains(selection?.anchorNode)) selection.removeAllRanges()
      selectedKey=selectedKey===key?undefined:key
      changed()
    }
    return button
  }
  function selected(){
    if(selectedKey==='recording' && !panes.audio.hidden && recorder.hasDraft)
      return {key:selectedKey,read:()=>recorder.excerpt()}
    const entry=entries.find(({file})=>file.id===selectedKey)
    if(entry) return {key:selectedKey,read:()=>readFile(entry.file)}
  }
  function highlight(){
    const {selectionStart:start,selectionEnd:end}=draft
    if(start!==end){
      if(pickFile && selectedKey) pickFile(null)
      selectedKey=undefined
    }
    function paint(row,button,at,key){
      const mark=key===selectedKey || start!==end && start<=at && at<=end
      row.toggleAttribute('data-note-selected',mark)
      if(pickFile) return void (mark?row.setAttribute('aria-current','true'):row.removeAttribute('aria-current'))
      button.setAttribute('aria-pressed',String(mark))
    }
    for(const {row,file,toggle} of entries) paint(row,toggle,filePosition(file.id),file.id)
    if(!pickFile) recordingSelect.hidden=panes.audio.hidden || !recorder.hasDraft
    paint(panes.audio,recordingSelect,anchor,'recording')
  }
  surface.addEventListener('pointerdown',()=>{if(selectedKey){selectedKey=undefined;pickFile?.(null);changed()}})
  draft.addEventListener('pointerdown',()=>{if(selectedKey){selectedKey=undefined;pickFile?.(null);changed()}})
  function place(){
    const groups=new Map()
    function add(node,at){
      if(node.hasAttribute?.('data-ne-loose')) node.removeAttribute('data-ne-loose')
      if(at===undefined) return void node.setAttribute('data-ne-loose','')
      const line=surface.hidden?null:rich.lineAt(at)
      const row=line?.closest('.ne-table-wrap')||line
      if(!row) return
      if(!groups.has(row)) groups.set(row,[])
      groups.get(row).push(node)
    }
    if(!slot.hidden) add(slot,anchor)
    for(const {row,file} of entries) add(row,filePosition(file.id))
    body.classList.toggle('ne-inline-media',!!groups.size)
    for(const row of reserved) if(!groups.has(row)) row.style.removeProperty('--ne-media-height')
    reserved=new Set(groups.keys())
    // Measure after applying the inline widths, then reserve all space
    // before reading row positions. Multiple files can share one line.
    for(const [row,items] of groups){
      let height=0
      for(const item of items){
        item.style.setProperty('--ne-stack',height+'px')
        height+=item.offsetHeight+(item===slot?0:8)
      }
      row.style.setProperty('--ne-media-height',height+'px')
    }
    const top=body.getBoundingClientRect().top
    for(const [row,items] of groups){
      const y=row.getBoundingClientRect().bottom-top
      for(const item of items) item.style.top='calc('+y+'px + var(--ne-stack))'
    }
  }
  const sizes=new ResizeObserver(place),changes=new MutationObserver(place)
  function watch(){
    sizes.disconnect()
    changes.disconnect()
    if(!slot.hidden || entries.length){
      for(const node of [slot,surface,root.querySelector('.ne-tools'),root.querySelector('.ne-head')]) sizes.observe(node)
      for(const {row} of entries) sizes.observe(row)
      changes.observe(surface,{childList:true,attributeFilter:['hidden']})
    }
    place()
  }
  function files(items){
    entries=pickFile?items:items.map(entry=>{
      const {row,file}=entry
      const toggle=row.querySelector('.ne-select-media') || control('Select '+file.name,file.id)
      if(!toggle.parentNode) row.append(toggle)
      return {...entry,toggle}
    })
    if(!selected()) selectedKey=undefined
    watch()
    changed()
  }
  function reset(){
    sizes.disconnect()
    changes.disconnect()
    body.classList.remove('ne-inline-media')
    for(const row of reserved) row.style.removeProperty('--ne-media-height')
    entries=[]
    reserved.clear()
  }
  function show(kind,mode){
    if(blocked()) return
    if(kind==='audio' && !recorder.hasDraft){
      recordingAt=draft.selectionEnd
      recordingSource=draft.value
    }
    anchor=kind==='audio'?recordingPosition():draft.selectionEnd
    slot.hidden=false
    const pane=panes[kind]
    pane.hidden=false
    resume[kind].hidden=true
    if(kind==='audio') recorder.open(mode)
    else transcript.open()
    watch()
    pane.scrollIntoView({block:'nearest',inline:'nearest'})
  }
  function hide(kind){
    if(blocked()) return
    panes[kind].hidden=true
    if(kind==='audio' && selectedKey==='recording') selectedKey=undefined
    changed()
    resume[kind].hidden=kind==='audio'?!recorder.hasDraft:!transcript.dirty
    if(panes.audio.hidden && panes.source.hidden){
      slot.hidden=true
      watch()
    }
    rich.focus()
  }
  for(const kind of Object.keys(resume)) resume[kind].onclick=()=>show(kind)
  function within(start,end){
    const selected=at=>at>=start && at<=end
    const items=entries.filter(({file})=>selected(filePosition(file.id))).map(({file})=>({
      label:file.name,read:()=>readFile(file)
    }))
    if(!panes.audio.hidden && selected(anchor) && recorder.excerpt())
      items.push({label:'Recording transcript',read:()=>recorder.excerpt()})
    return items
  }
  const recordingPosition=()=>moveNoteAnchor(recordingAt,recordingSource,draft.value)??draft.selectionEnd
  return {show,hide,recordingPosition,files,within,selected,highlight,pick,dispose:reset}
}

// The query lives at the caret so keyboard, dictation and touch input all
// edit the same string. Only a completed choice replaces its exact range.
function noteCommands(root,rich,draft,{id,announce,blocked,pause,resume,write,workflow,media,attach,onActivity,universe,lookup,press}){
  const events=new AbortController(),{signal}=events
  const menu=document.createElement('div')
  menu.id=id
  menu.className='ne-commands'
  menu.tabIndex=0
  menu.hidden=true
  if(menu.showPopover) menu.popover='manual'
  menu.setAttribute('role','listbox')
  menu.setAttribute('aria-label','Note commands')
  const picker=document.createElement('input')
  Object.assign(picker,{className:'ne-file',type:'file',hidden:true,accept:'.txt,.md,.markdown,.csv'})
  root.querySelector('.ne-body').append(menu,picker)
  const {surface}=rich
  let query,field,frame,selected=0,matches=[],request,reading,choosing=false
  const record=mode=>{
    if(mode==='screen' && document.documentElement.dataset.lumaMeeting==='available'){
      press?.()
      const state=root.querySelector('.note-recorder')?.dataset.state
      if(!['idle','unavailable'].includes(state)) announce('Finish the current recording first.',true)
      else announce('Record the entire display, then use /Add saved recording to choose the file from Movies → Luma Recordings.')
      return
    }
    media.show('audio',mode)
  }
  const block=prefix=>({block:true,value:prefix})
  const choices=[
    ['☑','Checklist','todo task checkbox',block('- [ ] ')],
    ['▦','Table','grid columns rows',{block:true,value:'| Heading 1 | Heading 2 |\n| --- | --- |\n|  |  |\n',select:[2,11]}],
    ['◇','Diagram','flowchart chart draw boxes arrows canvas',rich.diagram],
    [null,'Universe reference','mention knowledge base link',universe],
    ['✧','Ask AI','write summarize custom task prompt model',write],
    ['↳','Workflow','apply saved instructions',workflow],
    ...(lookup?['Diagram','Chat','Note','Goal','Schedule','Workflow'].map(kind=>['↗','Existing '+kind.toLowerCase(),'add insert '+kind.toLowerCase(),{lookup:kind}]):[]),
    ...(navigator.mediaDevices?.getUserMedia && window.MediaRecorder?[['◉','Record audio','microphone meeting start recording',()=>record('record')]]:[]),
    ...(document.documentElement.dataset.lumaMeeting==='available' || navigator.mediaDevices?.getDisplayMedia && window.MediaRecorder?
      [['▣','Record screen','video tab share start screen recording',()=>record('screen')]]:[]),
    ...(attach?[['▷','Add saved recording','import screen recording phone video audio',attach]]:[]),
    ['↺','Recover recording','local recordings restore download',()=>record('recover')],
    ...(attach?[['↑','Attach files','upload attachment image audio video media pdf',attach]]:[]),
    ['↑','Insert text file','upload import markdown txt md csv',()=>pickFile()],
    ['≡','Review transcript','import subtitles srt vtt json',()=>media.show('source')],
    ['◷','Date','today calendar insert date',rich.date],
    ['◴','Time','now clock insert time',{get value(){return new Intl.DateTimeFormat(undefined,{timeStyle:'short'}).format(new Date())}}],
    ...[1,2,3,4,5,6].map(n=>['H'+n,'Heading '+n,'h'+n+' heading'+n+' title section',block('#'.repeat(n)+' ')]),
    ['¶','Paragraph','normal text body',block('')],
    ['<>','Inline code','monospace',{value:'`code`',select:[1,5]}],
    ['{}','Code block','block code fenced snippet',{block:true,value:'```\n\n```\n',select:[4,4]}],
    ['U','Underline','mark text',{value:'<u>text</u>',select:[3,7]}],
    ['↗','Link','hyperlink text url website',rich.link],
    ['•','Bulleted list','unordered bullet points',block('- ')],
    ['1.','Numbered list','ordered numbers',block('1. ')],
    ['❝','Quote','blockquote citation',block('> ')]
  ].filter(item=>item[3])
  function pickFile(){
    request=rich.selection()
    picker.value=''
    picker.click()
  }
  picker.onchange=async()=>{
    const snap=request,file=picker.files[0]
    picker.value=''
    if(!file || !snap || blocked()) return
    if(!/\.(txt|md|markdown|csv)$/i.test(file.name) || file.size>noteDocumentBytes)
      return announce('Choose a text, Markdown or CSV file that fits in this note.',true)
    try{
      reading=snap
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).replace(/\r\n?/g,'\n')
      if(signal.aborted || snap!==request || blocked()) return
      if(!text.trim() || /[\u0000-\u0008\u000b-\u001f]/.test(text)) throw Error()
      if(snap.text!==draft.value) return announce('The note changed. Choose the file again to insert it.',true)
      if(rich.replaceRange(snap.start,snap.end,text)) announce('Text inserted. Undo to remove it.')
    }catch{
      if(!signal.aborted && request===snap) announce('Couldn’t read that file. Choose a UTF-8 text file.',true)
    }finally{
      if(request===snap) request=undefined
      if(reading===snap){reading=undefined;onActivity?.()}
    }
  }
  function hide(){
    if(!query) return
    query=null
    cancelAnimationFrame(frame)
    frame=0
    if(menu.showPopover && menu.matches(':popover-open')) menu.hidePopover()
    menu.hidden=true
    field.removeAttribute('aria-controls')
    field.removeAttribute('aria-activedescendant')
    field=null
    resume()
  }
  function locate(){
    frame=0
    if(!query) return
    const vp=window.visualViewport
    const left=vp?.offsetLeft||0,top=vp?.offsetTop||0
    const width=vp?.width||innerWidth,height=vp?.height||innerHeight
    const area=field.getBoundingClientRect()
    const sel=document.getSelection()
    const caret=field===surface && sel?.rangeCount && surface.contains(sel.anchorNode) && sel.getRangeAt(0).getBoundingClientRect()
    const rect=caret?.height?caret:area
    const low=Math.min(top+height,rect.bottom),high=Math.max(top,rect.top)
    const footer=root.querySelector('.ne-foot').getBoundingClientRect().top
    const bottom=footer>low+152?Math.min(footer,top+height):top+height
    const below=bottom-low-14,above=high-top-14
    const up=above>below && below<230
    const w=Math.min(288,width-20)
    Object.assign(menu.style,{width:w+'px',left:Math.max(left+10,Math.min(rect.left,left+width-w-10))+'px',
      maxHeight:Math.min(310,Math.max(92,up?above:below))+'px'})
    const y=up?high-menu.offsetHeight-6:low+6
    menu.style.top=Math.max(top+6,Math.min(y,top+height-menu.offsetHeight-6))+'px'
    reveal()
  }
  function schedule(event){
    if(query && !frame && event?.target!==menu) frame=requestAnimationFrame(locate)
  }
  function reveal(){
    const item=menu.children[selected]
    if(!item) return
    if(item.offsetTop<menu.scrollTop) menu.scrollTop=item.offsetTop
    else if(item.offsetTop+item.offsetHeight>menu.scrollTop+menu.clientHeight)
      menu.scrollTop=item.offsetTop+item.offsetHeight-menu.clientHeight
  }
  function mark(index){
    selected=(index+matches.length)%matches.length
    for(const [i,option] of [...menu.children].entries()) option.setAttribute('aria-selected',String(i===selected))
    field.setAttribute('aria-activedescendant',menu.children[selected].id)
    reveal()
  }
  function update(event){
    if(choosing || blocked() || event.isComposing || event.inputType==='insertFromPaste') return hide()
    const state=rich.selection()
    if(!state || state.start!==state.end) return hide()
    const {text,start:end}=state
    const match=/(?:^|\s)(\/[a-z0-9 ]{0,32})$/i.exec(text.slice(Math.max(0,end-35),end))
    if(!match) return hide()
    const start=end-match[1].length,term=match[1].slice(1).toLowerCase().trim()
    if([...noteRows(text)].some(row=>row.fenced && row.offset<=start && start<=row.offset+row.raw.length)) return hide()
    matches=choices.filter(([,title,keywords])=>(title.toLowerCase()+' '+keywords).includes(term))
    if(!matches.length) return hide()
    query={text,start,end}
    field=surface.hidden?draft:surface
    pause()
    menu.replaceChildren(...matches.map(([icon,title],i)=>{
      const item=document.createElement('div'),symbol=document.createElement('span')
      item.id=id+'-'+i
      if(title==='Attach files' || title==='Add saved recording') item.dataset.command='attach'
      if(title==='Insert text file') item.dataset.command='file'
      if(title==='Record screen') item.dataset.command='screen'
      item.setAttribute('role','option')
      symbol.setAttribute('aria-hidden','true')
      if(icon===null) symbol.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">'+icons.Globe+'</svg>'
      else symbol.textContent=icon
      item.append(symbol,title)
      item.onpointermove=e=>{if(e.pointerType==='mouse' && selected!==i) mark(i)}
      item.onclick=()=>choose(i)
      return item
    }))
    field.setAttribute('aria-controls',id)
    const opening=menu.hidden
    menu.hidden=false
    if(menu.showPopover && !menu.matches(':popover-open')) menu.showPopover()
    mark(0)
    // Position the first frame before it can cover the formatting controls.
    if(opening) locate()
    else schedule()
  }
  function same(){
    const now=rich.selection()
    return now && query && now.text===query.text && now.start===query.end && now.end===query.end
  }
  function choose(index){
    if(!query || blocked() || !same()) return hide()
    const {start,end,text}=query
    const [,title,,action]=matches[index]
    hide()
    if(action.lookup || action===rich.diagram || action===rich.link || action===rich.date || action===universe){
      // Keep the slash query in the draft until Apply. A cancellation,
      // module load failure or stale result must never erase existing text.
      pause()
      void (action.lookup?lookup({text,start,end},action.lookup):action({text,start,end})).finally(()=>{if(!signal.aborted) resume()})
      return
    }
    const insert=typeof action==='object'?action:{}
    const line=text.lastIndexOf('\n',start-1)+1
    const from=insert.block && /^(?:#{1,6}|>|[-*+]|\d+[.)])\s+$/.test(text.slice(line,start))?line:start
    const prefix=insert.block && from && text[from-1]!=='\n'?'\n':''
    const value=prefix+(insert.value||'')
    const range=insert.select?.map(n=>from+prefix.length+n)||[]
    choosing=true
    try{
      if(!rich.replaceRange(from,end,value,...range)) return
      if(typeof action==='function') action()
      else announce(title+' inserted.')
    }finally{choosing=false}
  }
  function key(event){
    if(!query || event.target!==field || event.isComposing || event.keyCode===229) return
    if(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return hide()
    const enter=event.key==='Enter' || ['insertParagraph','insertLineBreak'].includes(event.inputType)
    if(!enter && !['ArrowDown','ArrowUp','Escape'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    if(enter) choose(selected)
    else if(event.key==='Escape') hide()
    else mark(selected+(event.key==='ArrowDown'?1:-1))
  }
  menu.onmousedown=e=>e.preventDefault()
  const capture={capture:true,signal}
  root.addEventListener('keydown',key,capture)
  root.addEventListener('beforeinput',key,capture)
  draft.addEventListener('input',update,{signal})
  root.addEventListener('focusout',e=>{if(query && e.target===field) hide()},{signal})
  document.addEventListener('selectionchange',()=>{if(query && !same()) hide()},{signal})
  document.addEventListener('pointerdown',e=>{if(query && !menu.contains(e.target)) hide()},capture)
  document.addEventListener('scroll',schedule,capture)
  window.addEventListener('resize',schedule,{signal})
  window.visualViewport?.addEventListener('resize',schedule,{signal})
  window.visualViewport?.addEventListener('scroll',schedule,{signal})
  return {hide,get reading(){return !!reading},dispose(){events.abort();hide();request=picker.onchange=null;menu.remove();picker.remove()}}
}
