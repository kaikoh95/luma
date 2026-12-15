import {noteRecorder} from '/note-recorder.js'

const editors=new WeakMap()
let sequence=0
const max=5000
const modes={
  brief:['Meeting brief','Summarize the discussion, decisions, actions and open questions.'],
  actions:['Action items','Extract next steps, with owners and dates where stated.'],
  decisions:['Decisions','Pull out what was decided and any reasons given.'],
  tidy:['Tidy up','Improve the wording and structure while keeping the meaning.']
}

// Nothing is written to chat or browser storage. The caller owns the dialog
// and binds its requests to one coordinator, note version and account.
export function noteEditor(host,{text='',writing,save,close,generate}){
  editors.get(host)?.dispose()
  const root=document.createElement('div')
  root.className='note-editor'
  root.innerHTML=`
    <div class="ne-body">
      <div class="ne-head">
        <span class="ne-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M13 21H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v7l-8 8Zm0 0v-5a3 3 0 0 1 3-3h5M8 8h8M8 12h2"/></svg>
        </span>
        <h2 class="ne-title"></h2>
        <span class="ne-count" aria-live="off"></span>
      </div>
      <textarea class="ne-draft" aria-label="Note" dir="auto" rows="6" maxlength="5000" autocomplete="off"
        placeholder="Write a thought, paste meeting notes or add a transcript…"></textarea>
      <div class="ne-boundary">
        <p>Only note text is saved on the coordinator. Audio stays in this tab.</p>
        <button type="button" class="ne-btn ne-undo" hidden>Undo insertion</button>
      </div>
      <div class="note-audio"></div>
      <details class="ne-write" hidden>
        <summary>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 4 2.5 7.5L20 14l-7.5 2.5L10 23l-2.5-6.5L1 14l6.5-2.5L10 4ZM19 1v6m-3-3h6"/></svg>
          <span>Writing tools</span><bdi class="ne-model"></bdi>
        </summary>
        <div class="ne-plan">
          <fieldset><legend>Choose a preview</legend><div class="ne-choices"></div></fieldset>
          <p class="ne-description"></p>
          <label class="ne-consent"><input type="checkbox" autocomplete="off"><span></span></label>
          <button class="ne-btn ne-generate" type="button">Generate preview</button>
        </div>
        <div class="ne-result" hidden>
          <div class="ne-caption"></div>
          <p class="ne-changed" hidden>The note has changed since this request. Review before adding text.</p>
          <textarea aria-label="Writing preview" dir="auto" rows="5" maxlength="5000" autocomplete="off"></textarea>
          <p>Edit or select part of the preview. Insert adds text after the note’s cursor or selection.</p>
          <div class="ne-buttons">
            <button class="ne-btn ne-append" type="button">Append to note</button>
            <button class="ne-btn ne-insert" type="button">Insert at cursor</button>
            <button class="ne-btn ne-copy" type="button">Copy preview</button>
            <button class="ne-btn ne-reset" type="button">Discard preview</button>
          </div>
        </div>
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
  const tools=find('write'),consent=find('consent input'),create=find('generate')
  const body=find('body'),review=find('confirm'),status=find('status'),submit=find('save')
  const {enabled,name,external,revision}=writing||{}
  const radioGroup='note-writing-'+(++sequence)
  find('confirm p').id=radioGroup+'-warning'
  find('keep').setAttribute('aria-describedby',find('confirm p').id)
  let disposed=false,saving=false,generating=false,original,addition,source,added,confirming
  const current=()=>!disposed && root.isConnected && root.parentNode===host
  const valid=()=>draft.value.length<=max && !!draft.value.trim()
  const hasPreview=()=>!find('result').hidden && !!preview.value.trim() && added!==preview.value
  const blocked=()=>!current() || saving || !!confirming
  const announce=(message='',error=false)=>{
    if(!current()) return
    status.classList.toggle('ne-error',error)
    status.textContent=message
    if(error && !confirming) status.scrollIntoView({block:'nearest'})
  }
  function paint(){
    find('count').textContent=draft.value.length.toLocaleString()+' / 5,000'
    undo.hidden=!addition
    submit.disabled=saving || !valid()
    submit.textContent=saving?'Saving…':'Save note'
    create.disabled=generating || !valid() || !consent.checked
    consent.disabled=generating
    find('plan fieldset').disabled=generating
    create.textContent=generating?'Generating…':'Generate preview'
    find('changed').hidden=draft.value===source
  }
  function changed(){
    consent.checked=false
    added=undefined
    paint()
    if(draft.value.length>max) announce('Shorten the note to 5,000 characters before saving.',true)
    else if(!generating) announce()
  }
  // Never replace a selection, even if it changed while a request was in flight.
  function insert(value,append=false){
    if(blocked() || typeof value!=='string' || !value.trim()) return false
    const {value:before,selectionStart:start,selectionEnd:end,selectionDirection:direction}=draft
    const at=append?before.length:end
    let gap=''
    if(append && before && !before.endsWith('\n\n')) gap=before.endsWith('\n')?'\n':'\n\n'
    else if(!append && start!==end && /[\p{L}\p{N}]$/u.test(before.slice(0,end)) && /^[\p{L}\p{N}]/u.test(value)) gap=' '
    const extra=gap+value
    if(before.length+extra.length>max){
      announce('That won’t fit. Select less text or shorten the note to stay within 5,000 characters.',true)
      return false
    }
    draft.setRangeText(extra,at,at,'end')
    addition={before,start,end,direction,after:draft.value}
    changed()
    draft.focus()
    return true
  }
  undo.onclick=()=>{
    if(blocked() || !addition || draft.value!==addition.after) return
    draft.value=addition.before
    draft.setSelectionRange(addition.start,addition.end,addition.direction)
    addition=null
    changed()
    draft.focus()
    announce('Insertion undone.')
  }
  draft.oninput=()=>{addition=null;changed()}
  // A native maxlength silently truncates a long paste. Leave the original intact.
  for(const field of [draft,preview]) field.onpaste=e=>{
    const input=e.clipboardData?.getData('text/plain')
    if(!input || field.value.length+input.length-(field.selectionEnd-field.selectionStart)<=max) return
    e.preventDefault()
    announce('Paste a smaller portion to stay within 5,000 characters.',true)
  }

  let mode='brief'
  if(enabled===true && name && revision && typeof external==='boolean' && typeof generate==='function'){
    tools.hidden=false
    find('model').textContent=name+(external?' · External':' · Local')
    find('consent span').textContent=external?
      'I agree to send the full note text to '+name+', an external provider. Charges may apply.':
      'I agree to send the full note text to '+name+' for local processing.'
    find('description').textContent=modes[mode][1]
    for(const [value,[label,hint]] of Object.entries(modes)){
      const choice=document.createElement('label'),input=document.createElement('input')
      Object.assign(input,{type:'radio',name:radioGroup,checked:value===mode,value})
      input.onchange=()=>{
        mode=value
        consent.checked=false
        find('description').textContent=hint
        paint()
      }
      choice.append(input,label)
      find('choices').append(choice)
    }
  }
  consent.onchange=paint
  create.onclick=async()=>{
    if(blocked() || tools.hidden || generating || !consent.checked || !valid() || !find('result').hidden) return
    source=draft.value
    generating=true
    consent.checked=false
    paint()
    announce('Generating a preview. You can keep editing the note.')
    try{
      const result=await generate({mode,text:source,revision,consent:true})
      if(!current()) return
      if(typeof result?.text!=='string' || !result.text.trim() || result.text.length>max)
        throw Error('No usable preview returned. Your note is unchanged.')
      find('caption').textContent=modes[mode][0]+' · '+(result.model||name)
      preview.value=result.text
      added=undefined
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
      if(current()) paint()
    }
  }
  const selected=()=>preview.selectionStart!==preview.selectionEnd
  const excerpt=()=>selected()?preview.value.slice(preview.selectionStart,preview.selectionEnd):preview.value
  function selection(){
    const part=selected()
    find('append').textContent=part?'Append selection':'Append to note'
    find('insert').textContent=part?'Insert selection':'Insert at cursor'
    find('copy').textContent=part?'Copy selection':'Copy preview'
    for(const action of ['append','insert','copy']) find(action).disabled=!excerpt().trim()
  }
  preview.oninput=preview.onselect=preview.onselectionchange=selection
  function include(append){
    if(find('result').hidden || !insert(excerpt(),append)) return
    if(!selected()) added=preview.value
    announce('Text added to the note. You can undo this insertion.')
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
    if(blocked()) return
    preview.value=''
    source=added=undefined
    find('caption').textContent=''
    find('result').hidden=true
    find('plan').hidden=false
    consent.checked=false
    paint()
    announce('Preview discarded.')
    find('choices input:checked').focus()
  }

  host.append(root)
  // Repeated native dialog cancel events can be non-cancelable. Handle the
  // key before that default action, including while a save is in flight.
  const dialog=root.closest('dialog')
  const escape=event=>{
    if(event.key==='Escape' && !event.isComposing && !event.defaultPrevented){
      event.preventDefault()
      if(!event.repeat) requestClose()
    }
  }
  const closed=()=>{if(!dialog.open) dispose()}
  dialog?.addEventListener('keydown',escape)
  dialog?.addEventListener('close',closed)
  const recorder=noteRecorder(root.querySelector('.note-audio'),{insert(value){
    const at=draft.selectionEnd,stamp=/^\[\d+:\d+\]$/.test(value)
    const prefix=at && !/\s/.test(draft.value[at-1])?(stamp?' ':'\n'):''
    return insert(prefix+value+(stamp?' ':''))
  },announce:()=>{
    // The recorder already announces each audio event in its own live region.
    if(!generating && !saving && !status.classList.contains('ne-error')) announce()
  }})
  function dispose(){
    if(disposed) return
    disposed=true
    dialog?.removeEventListener('keydown',escape)
    dialog?.removeEventListener('close',closed)
    recorder.dispose()
    draft.value=preview.value=''
    text=original=addition=source=added=confirming=undefined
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
    draft.focus()
  }
  function ask(action){
    const saveOnly=action==='save',audio=recorder.busy
    confirming=action
    const title=saveOnly?'Save only the note text?':'Discard unsaved work?'
    review.setAttribute('aria-label',title)
    find('confirm .ne-title').textContent=title
    find('confirm p').textContent=[
      !saveOnly && draft.value!==original?'Your edits won’t be saved.':'',
      audio?'Closing stops recording and discards local audio and its draft transcript. Download the audio first to keep it.':'',
      hasPreview()?'Preview text you haven’t added will be lost.':'',
      generating?'The preview request may still finish. Its result won’t be kept.':''
    ].filter(Boolean).join(' ')
    find('accept').textContent=saveOnly?(audio?'Save and discard audio':'Save note only'):'Discard and close'
    body.inert=true
    review.hidden=false
    find('keep').focus()
  }
  function requestClose(){
    if(!current() || saving) return
    if(confirming) return keep()
    if(draft.value!==original || recorder.busy || generating || hasPreview()) return ask('close')
    finish()
  }
  async function commit(){
    if(!current() || saving || !valid()) return
    saving=true
    // Stop only after confirmation. Keep the take available if saving fails.
    if(recorder.busy) recorder.stop?.()
    confirming=null
    review.hidden=true
    body.inert=true
    paint()
    announce('Saving note…')
    try{
      await save(draft.value)
    }catch(e){
      if(!current()) return
      body.inert=false
      saving=false
      paint()
      announce(e?.message||'Couldn’t save. Your draft is still here.',true)
      draft.focus({preventScroll:true})
      return
    }
    if(current()) finish()
  }
  find('keep').onclick=keep
  find('accept').onclick=()=>{
    if(!current() || saving) return
    if(confirming==='save') void commit()
    else if(confirming==='close') finish()
  }
  submit.onclick=()=>{
    if(blocked() || !valid()) return
    if(recorder.busy || generating || hasPreview()) return ask('save')
    void commit()
  }
  find('cancel').onclick=requestClose
  find('title').textContent=text?'Edit note':'New note'
  draft.value=text
  original=draft.value
  changed()
  draft.setSelectionRange(original.length,original.length)
  draft.focus({preventScroll:true})
  const editor={dispose,requestClose,get busy(){return !disposed && (saving || generating || recorder.busy)}}
  editors.set(host,editor)
  return editor
}
