import {noteSource} from '/note-source.js'
import {noteRecorder} from '/note-recorder.js'
import {noteRows} from '/note-lines.js'

const editors=new WeakMap()
let sequence=0
const max=5000
const modes={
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
        <button type="button" class="ne-btn ne-checklist">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 6 2 2 4-5m3 3h9M3 14h6v6H3zM12 17h9"/></svg>
          Insert checklist
        </button>
        <span class="ne-check-help" hidden>Add a checkbox to this line or each selected line. Existing tasks and code blocks stay unchanged.</span>
        <button type="button" class="ne-btn ne-undo" hidden>Undo insertion</button>
        <p>Only note text is saved on the coordinator. Audio stays in this tab.</p>
      </div>
      <div class="note-audio"></div>
      <div class="ne-source"></div>
      <details class="ne-write" hidden>
        <summary>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 4 2.5 7.5L20 14l-7.5 2.5L10 23l-2.5-6.5L1 14l6.5-2.5L10 4ZM19 1v6m-3-3h6"/></svg>
          <span>Writing tools</span><bdi class="ne-model"></bdi>
        </summary>
        <div class="ne-passage" hidden>
          <p class="ne-passage-title"></p>
          <textarea dir="auto" aria-label="Selected transcript passage" rows="4" readonly></textarea>
          <button type="button" class="ne-btn ne-unset">Use note instead</button>
        </div>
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
          <p class="ne-placement"></p>
          <div class="ne-format" hidden>
            <button class="ne-btn" type="button"></button>
            <p>Convert only tasks you’ve confirmed. Select lines to leave the rest unchanged.</p>
          </div>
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
  find('check-help').id=radioGroup+'-check-help'
  find('checklist').setAttribute('aria-describedby',find('check-help').id)
  find('checklist').title=find('check-help').textContent
  find('confirm p').id=radioGroup+'-warning'
  find('keep').setAttribute('aria-describedby',find('confirm p').id)
  let disposed=false,saving=false,generating=false,original,addition,source,added,confirming,formatted
  let passage,fromPassage=false,transcript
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
    create.disabled=generating || (!passage && !valid()) || !consent.checked
    transcript?.setBusy(generating || !find('result').hidden)
    find('unset').hidden=generating || !find('result').hidden
    consent.disabled=generating
    find('plan fieldset').disabled=generating
    create.textContent=generating?'Generating…':'Generate preview'
    find('changed').textContent=fromPassage?
      'The transcript changed after this preview. Check the source before adding text.':
      'The note has changed since this request. Review before adding text.'
    find('changed').hidden=fromPassage?!!passage:draft.value===source
  }
  function changed(){
    consent.checked=false
    added=undefined
    paint()
    if(draft.value.length>max) announce('Shorten the note to 5,000 characters before saving.',true)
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
    const extra=gap+value+suffix
    if(before.length+extra.length>max){
      announce('That won’t fit. Select less text or shorten the note to stay within 5,000 characters.',true)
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
    draft.focus()
    return true
  }
  find('checklist').onclick=()=>{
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
    draft.focus()
    if(!count) return announce(code?'Code blocks stay unchanged.':'Choose a line without a checkbox.')
    after+=before.slice(from)
    if(after.length>max) return announce('That won’t fit. Select fewer lines or shorten the note to stay within 5,000 characters.',true)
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
    draft.focus()
    announce('Insertion undone.')
  }
  draft.oninput=()=>{addition=null;changed()}
  // A native maxlength silently truncates a long paste. Leave the original intact.
  for(const field of [draft,preview]) field.onpaste=e=>{
    const input=e.clipboardData?.getData('text/plain')
    if(!input || field.value.length+input.length-(field.selectionEnd-field.selectionStart)<=max) return
    e.preventDefault()
    announce(field===draft?'Open Review a transcript below to paste longer text. Notes hold up to 5,000 characters.':
      'Paste a smaller portion to stay within 5,000 characters.',true)
  }

  // Consent belongs to one immutable passage or to this exact note.
  function choosePassage(value){
    passage=value
    consent.checked=false
    const label=value?'only the transcript excerpt shown here':'the full note text'
    find('consent span').textContent=external?
      'I agree to send '+label+' to '+name+', an external provider. Charges may apply.':
      'I agree to send '+label+' to '+name+' for local processing.'
    find('passage-title').textContent=value?value.label+' · '+value.text.length.toLocaleString()+' characters':''
    find('passage textarea').value=value?.text||''
    find('passage').hidden=!value
    paint()
  }
  find('unset').onclick=()=>{
    if(blocked() || generating || !find('result').hidden) return
    choosePassage()
    find('choices input:checked').focus()
    announce('Writing tools will use the note text.')
  }
  let mode='brief'
  if(enabled===true && name && revision && typeof external==='boolean' && typeof generate==='function'){
    tools.hidden=false
    find('model').textContent=name+(external?' · External':' · Local')
    choosePassage()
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
    if(blocked() || tools.hidden || generating || !consent.checked || (!passage && !valid()) || !find('result').hidden) return
    const selectionAtRequest=passage
    fromPassage=!!selectionAtRequest
    source=selectionAtRequest?.text??draft.value
    generating=true
    consent.checked=false
    paint()
    announce('Generating a preview. You can keep editing the note.')
    try{
      const result=await generate({mode,text:source,revision,consent:true})
      if(!current()) return
      if(selectionAtRequest && passage!==selectionAtRequest){
        announce('The transcript changed. Select a passage again for a fresh preview.')
        return
      }
      if(typeof result?.text!=='string' || !result.text.trim() || result.text.length>max)
        throw Error('No usable preview returned. Your note is unchanged.')
      find('caption').textContent=[modes[mode][0],selectionAtRequest?.label,result.model||name].filter(Boolean).join(' · ')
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
  const hasTasks=value=>[...noteRows(value)].some(row=>row.task)
  const format=find('format button')
  function selection(){
    const part=selected()
    find('placement').textContent=hasTasks(excerpt())?
      'Review each task. Insert keeps the checklist on separate lines at the cursor or after the current line.':
      'Edit or select part of the preview. Insert adds text after the note’s cursor or selection.'
    find('format').hidden=mode!=='actions' || !formatted && !listPreview(preview)
    format.textContent=formatted?'Undo formatting':part?'Convert selected lines':'Convert list to checklist'
    find('append').textContent=part?'Append selection':'Append to note'
    find('insert').textContent=part?'Insert selection':'Insert at cursor'
    find('copy').textContent=part?'Copy selection':'Copy preview'
    for(const action of ['append','insert','copy']) find(action).disabled=!excerpt().trim()
  }
  preview.oninput=()=>{formatted=undefined;selection()}
  preview.onselect=preview.onselectionchange=selection
  format.onclick=()=>{
    if(blocked() || find('result').hidden || mode!=='actions') return
    const undoing=!!formatted,edit=formatted||listPreview(preview)
    if(!edit) return
    if(!undoing && edit.after.length>max) return announce('Select fewer list items to fit the 5,000-character preview.',true)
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
    source=added=formatted=undefined
    fromPassage=false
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
  transcript=noteSource(find('source'),{
    blocked,canReview:!tools.hidden,
    insert:value=>insert(value,true),
    invalidate(){
      if(!passage) return
      source=undefined
      choosePassage()
      if(!generating && find('result').hidden) announce('The selection was cleared. Choose a passage again to review it.')
    },
    review(value,pointer){
      if(blocked() || tools.hidden || generating || !find('result').hidden ||
         !value?.text?.trim() || value.text.length>4500) return false
      choosePassage({text:value.text,label:value.label})
      tools.open=true
      const field=find('passage textarea')
      field.toggleAttribute('data-quiet-focus',!!pointer)
      field.focus()
      field.scrollTop=0
      announce('Check this excerpt and choose a writing tool. Your note stays separate.')
      return true
    }
  })
  function dispose(){
    if(disposed) return
    disposed=true
    dialog?.removeEventListener('keydown',escape)
    dialog?.removeEventListener('close',closed)
    recorder.dispose()
    transcript.dispose()
    passage=undefined
    find('passage textarea').value=''
    draft.value=preview.value=''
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
      transcript.dirty?'The pasted transcript will be cleared. Only text added to the note can be saved.':'',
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
    if(transcript.dirty || draft.value!==original || recorder.busy || generating || hasPreview()) return ask('close')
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
    if(transcript.dirty || recorder.busy || generating || hasPreview()) return ask('save')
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
