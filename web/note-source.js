import {passages,importTranscript,transcriptLimit as limit} from '/note-passages.js'

const excerptLimit=4500
const editors=new WeakMap()
const count=n=>n.toLocaleString()
let sequence=0

// Only the current excerpt leaves this pane, and only on an explicit click.
// All ranges refer to the editable textarea's original UTF-16 offsets.
export function noteSource(host,{insert,review,canReview,canAsk,blocked,invalidate,dismiss,onActivity}){
  editors.get(host)?.dispose()
  const root=document.createElement('details'),id='transcript-'+(++sequence)
  root.className='note-source'
  root.innerHTML=`
    <summary aria-label="Review a transcript">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4Zm0 0v16m4-11h4m-4 4h3"/></svg>
      <span>Review a transcript</span><span class="ns-local" aria-hidden="true">Local only</span>
    </summary>
    <div class="ns-main">
      <p class="ns-privacy" id="${id}-privacy">Import or paste text to review it in this tab. Only text you insert goes into the note. Speaker labels come from the transcript.</p>
      <div class="ns-import">
        <input type="file" hidden accept=".txt,.vtt,.srt,.json" autocomplete="off">
        <button type="button" class="ns-pick" aria-describedby="${id}-formats">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3M12 4v11m-5-5 5 5 5-5"/></svg>
          <span>Import transcript</span>
        </button>
        <p id="${id}-formats">TXT, VTT, SRT or JSON <span>UTF-8 · Up to 2 MiB</span></p>
      </div>
      <textarea aria-label="Transcript" aria-describedby="${id}-privacy ${id}-help" rows="5" dir="auto"
        autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" writingsuggestions="false"
        placeholder="Paste a plain text transcript here…"></textarea>
      <div class="ns-line">
        <span class="ns-count" title="Length in UTF-16 units"></span>
        <button type="button" class="ns-undo" hidden>Undo paste</button>
        <button type="button" class="ns-clear" disabled>Clear transcript</button>
      </div>
      <p class="ns-hint" id="${id}-help">Choose a passage or select up to 4,500 characters. Some symbols count as two.</p>
      <div class="ns-choice" hidden>
        <div class="ns-nav">
          <button type="button" class="ns-prev" aria-label="Previous passage" title="Previous passage"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg></button>
          <select aria-label="Choose a passage"></select>
          <button type="button" class="ns-next" aria-label="Next passage" title="Next passage"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></button>
        </div>
        <div class="ns-range" aria-live="polite" aria-atomic="true"></div>
        <pre dir="auto" tabindex="0" role="region" aria-label="Excerpt preview"></pre>
        <div class="ns-actions">
          <button type="button" class="ns-add">Insert into note</button>
          <button type="button" class="ns-ask" aria-describedby="${id}-consent">Ask AI about excerpt</button>
          <button type="button" class="ns-review" aria-describedby="${id}-consent">Review in Writing tools</button>
        </div>
        <p class="ns-consent" id="${id}-consent"></p>
      </div>
    </div>
    <div role="status" aria-atomic="true"></div>
    <div class="ns-confirm" role="group" aria-label="Clear this transcript?" hidden>
      <strong>Clear this transcript?</strong>
      <p id="${id}-loss">This removes the temporary text. Anything you already inserted stays in the note.</p>
      <div class="ns-actions">
        <button type="button" class="ns-keep" aria-describedby="${id}-loss">Keep transcript</button>
        <button type="button" class="ns-delete">Clear permanently</button>
      </div>
    </div>`
  const get=name=>root.querySelector('.ns-'+name)
  const field=root.querySelector('textarea'),select=root.querySelector('select'),preview=root.querySelector('pre')
  const status=root.querySelector('[role=status]'),main=get('main'),confirm=get('confirm')
  const add=get('add'),stage=get('review'),clear=get('clear'),undo=get('undo'),prev=get('prev'),next=get('next')
  const pick=get('pick'),fileInput=root.querySelector('input[type=file]')
  const writing=canReview===true && typeof review==='function'
  stage.hidden=get('consent').hidden=!writing
  const ask=get('ask')
  ask.hidden=!writing || !canAsk
  let text='',parts=[],index=0,disposed=false,busy,choice,before,batch,reading
  const current=()=>!disposed && root.parentNode===host && root.isConnected
  const locked=()=>!current() || !root.open || !!blocked?.()
  function tell(message='',error=false){
    status.textContent=message
    status.classList.toggle('ns-error',error)
    if(error) status.scrollIntoView({block:'nearest'})
  }
  function actions(){
    add.disabled=!choice?.valid
    ask.disabled=stage.disabled=busy || !writing || add.disabled
  }
  function show(){
    const start=field.selectionStart,end=field.selectionEnd,manual=start!==end
    const range=manual?{start,end}:parts[index]
    if(range && choice?.start===range.start && choice.end===range.end && choice.manual===manual) return
    get('choice').hidden=!range
    choice=undefined
    preview.textContent=''
    tell()
    if(range){
      const size=range.end-range.start
      const label=manual?'Selection':'Passage '+(index+1)+' of '+parts.length
      const title=(manual?'Selection · ':'')+count(range.start+1)+'–'+count(range.end)+' · '+count(size)+(size===1?' character':' characters')
      const value=size<=excerptLimit?text.slice(range.start,range.end):''
      const problem=size>excerptLimit?'Select 4,500 characters or fewer.':
        !value.trim()?'Choose a passage with text.':
        /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(value)?'Include the entire symbol in your selection.':''
      choice={...range,manual,label,valid:!problem}
      get('range').textContent=title
      preview.hidden=!!problem
      // Keep the editor still while a pointer or selection handle moves.
      if(problem){
        status.textContent=problem
        status.classList.add('ns-error')
      }
      else{
        preview.textContent=value
        preview.scrollTop=0
      }
      select.value=manual?'selection':String(index)
      prev.setAttribute('aria-disabled',String(!index))
      next.setAttribute('aria-disabled',String(index===parts.length-1))
    }
    actions()
  }
  function choose(i){
    if(locked() || main.inert || i<0 || i>=parts.length) return
    index=i
    const at=parts[i].start
    field.setSelectionRange(at,at)
    show()
  }
  prev.onclick=()=>choose(index-1)
  next.onclick=()=>choose(index+1)
  select.onchange=()=>choose(Number(select.value))
  // Some browsers edit one line at a time and can freeze for seconds
  // before the first input event. Only batch large multiline insertions.
  // setRangeText skips native history, so retain one reversible paste.
  function snapshot(){
    return {value:field.value,selection:[field.selectionStart,field.selectionEnd,field.selectionDirection],
      scroll:field.scrollTop,index}
  }
  function restore(redo){
    if(locked() || main.inert || !batch || undo.hidden || batch.undone!==redo || text!==field.value) return false
    const saved=redo?batch.after:batch.before
    batch.undone=!redo
    field.value=saved.value
    index=saved.index
    field.setSelectionRange(...saved.selection)
    change()
    field.focus()
    field.scrollTop=saved.scroll
    return true
  }
  undo.onclick=()=>restore(batch?.undone)
  function resetImport(){
    if(reading){reading=undefined;pick.disabled=false;onActivity?.()}
    if(fileInput.value) fileInput.value=''
    const label=pick.querySelector('span'),value=text?'Append file':'Import transcript'
    if(label.textContent!==value) label.textContent=value
  }
  pick.onclick=event=>{
    if(!event.isTrusted || reading || locked() || main.inert || field.value!==text) return
    fileInput.click()
  }
  fileInput.onchange=async()=>{
    const file=fileInput.files[0]
    fileInput.value=''
    if(!file || reading || locked() || main.inert || field.value!==text) return
    const request=reading={}
    pick.disabled=true
    pick.querySelector('span').textContent='Reading file…'
    try{
      const imported=await importTranscript(file)
      if(reading!==request || locked() || main.inert || text!==field.value) return
      // Keep the original transcript intact, including any selection. The
      // current import is one reversible edit, just like a large paste.
      const prior=snapshot(),join=text && !text.endsWith('\n')?'\n':''
      const offset=text.length+join.length
      if(offset+imported.length>limit) return tooLong()
      field.value=text+join+imported
      field.setSelectionRange(offset,offset)
      batch={before:prior,after:snapshot(),undone:false,imported:true}
      change(offset)
      batch.after.index=index
      field.focus()
      tell((offset?'Appended':'Imported')+' '+count(imported.length)+' characters. Review the text before inserting it.')
    }catch(error){
      if(reading===request && !locked() && !main.inert)
        tell(error.name==='Error'?error.message:'Couldn’t import the transcript. Try pasting plain text.',true)
    }finally{
      if(reading===request) resetImport()
    }
  }
  field.onkeydown=event=>{
    if(!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return
    const key=event.key.toLowerCase()
    if((key==='z' || key==='y' && !event.shiftKey) && restore(event.shiftKey || key==='y')){
      event.preventDefault()
      event.stopPropagation()
    }
  }
  // A native maxlength could silently clip a paste. Reject it as a whole.
  const tooLong=()=>tell('The transcript limit is 160,000 characters. Nothing was added.',true)
  function incoming(event,raw){
    const value=raw.replace(/\r\n?/g,'\n')
    const start=field.selectionStart,end=field.selectionEnd
    if(text.length-(end-start)+value.length>limit){
      event.preventDefault()
      tooLong()
      return
    }
    if(!event.cancelable || event.isComposing || text!==field.value) return
    let at=0
    for(let line=0;line<256;line++){
      at=value.indexOf('\n',at)+1
      if(!at) return
    }
    event.preventDefault()
    const prior=snapshot()
    field.setRangeText(value,start,end,'end')
    if(prior.value!==field.value) batch={before:prior,after:snapshot(),undone:false}
    change()
  }
  field.onpaste=event=>{
    if(locked() || main.inert) return event.preventDefault()
    const value=event.clipboardData?.getData('text/plain')
    if(value) return incoming(event,value)
    event.preventDefault()
    tell('Paste plain text into the transcript.',true)
  }
  field.ondrop=event=>event.preventDefault()
  field.onbeforeinput=event=>{
    if(locked() || main.inert) return event.preventDefault()
    const kind=event.inputType
    if(event.cancelable && (kind==='historyUndo' || kind==='historyRedo') && restore(kind==='historyRedo'))
      return event.preventDefault()
    before=[field.selectionStart,field.selectionEnd,field.selectionDirection]
    if(event.data && (kind==='insertText' || kind==='insertFromPaste')) incoming(event,event.data)
  }
  function change(at){
    if(!current()) return
    if(locked() || main.inert || field.value.length>limit){
      field.value=text
      if(before) field.setSelectionRange(...before)
      before=null
      if(!locked() && !main.inert) tooLong()
      return
    }
    before=null
    if(text===field.value) return
    text=field.value
    resetImport()
    undo.hidden=!batch || text!==(batch.undone?batch.before:batch.after).value
    undo.textContent=(batch?.undone?'Redo ':'Undo ')+(batch?.imported?'import':'paste')
    choice=undefined
    const prior=parts.length
    parts=passages(text)
    index=Number.isInteger(at)?parts.findIndex(part=>at<part.end):Math.max(0,Math.min(index,parts.length-1))
    if(prior!==parts.length){
      const manual=new Option('Selected text','selection')
      manual.disabled=manual.hidden=true
      select.replaceChildren(manual,...parts.map((_,i)=>new Option('Passage '+(i+1)+' of '+parts.length,String(i))))
    }
    clear.disabled=!text.length
    get('count').textContent=count(text.length)+' / 160,000'
    show()
    invalidate?.()
  }
  field.oninput=change
  function selected(){
    if(!locked() && !main.inert && field.value===text) show()
  }
  field.onselectionchange=field.onselect=field.onkeyup=field.onpointerup=field.onblur=selected
  function use(writingTool,pointer=false,question=false){
    if(locked() || main.inert || !choice?.valid || (writingTool && (busy || !writing))) return
    if(field.value!==text) return
    const prior=choice
    show()
    if(choice!==prior) return
    const {label,start,end}=choice,value=text.slice(start,end)
    if(value!==preview.textContent) return
    tell()
    const accepted=writingTool?review({text:value,label},pointer,question):insert(value)
    if(current() && !accepted){
      status.textContent=writingTool?'This excerpt is still here. Finish any open preview first.':
        'The note is unchanged. Try a shorter selection.'
    }
  }
  add.onclick=()=>use(false)
  stage.onclick=event=>use(true,event.detail>0)
  ask.onclick=event=>use(true,event.detail>0,true)
  function keep(){
    main.inert=false
    confirm.hidden=true
    clear.focus()
  }
  clear.onclick=()=>{
    if(locked() || !text || main.inert) return
    resetImport()
    main.inert=true
    confirm.hidden=false
    get('keep').focus()
  }
  get('keep').onclick=keep
  get('delete').onclick=()=>{
    if(locked() || confirm.hidden) return
    confirm.hidden=true
    main.inert=false
    batch=undefined
    field.value=''
    change()
    field.focus()
    tell('Transcript cleared.')
  }
  root.onkeydown=event=>{
    if(event.key==='Escape' && !confirm.hidden && !event.isComposing){
      event.preventDefault()
      event.stopPropagation()
      keep()
    }
  }
  root.ontoggle=()=>{
    if(!root.open) resetImport()
    if(!root.open && !confirm.hidden){
      main.inert=false
      confirm.hidden=true
    }
    if(!root.open && !disposed) dismiss?.()
  }
  function dispose(){
    if(disposed) return
    disposed=true
    resetImport()
    field.value=text=preview.textContent=''
    choice=before=batch=undefined
    parts=[]
    root.remove()
    root.replaceChildren()
    editors.delete(host)
  }
  get('count').textContent='0 / 160,000'
  host.append(root)
  function setBusy(value){
    if(disposed || !writing || busy===!!value) return
    busy=!!value
    get('consent').textContent=busy?'Finish the current writing preview before reviewing another excerpt.':
      'Writing tools asks for your consent before sending this excerpt.'
    actions()
  }
  setBusy(false)
  function open(){
    if(disposed) return
    root.open=true
    ;(text?field:pick).focus({preventScroll:true})
  }
  const editor={dispose,open,get dirty(){return !!text},get reading(){return !!reading},setBusy}
  editors.set(host,editor)
  return editor
}
