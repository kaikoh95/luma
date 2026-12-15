import {noteRich} from '/note-rich.js'
import {noteSource} from '/note-source.js'
import {noteRecorder} from '/note-recorder.js'
import {noteRows} from '/note-lines.js'

const editors=new WeakMap()
let sequence=0
const max=5000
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
function noteSaver({read,write,valid,current,updated,notice}){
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
      paint(read().value?'Saved':'Autosave on')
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
  const prefix=portal?'#organizer/note/':'#note/'
  const path=()=>location.pathname+location.search
  const read=()=>{
    const id=location.hash.startsWith(prefix)?location.hash.slice(prefix.length):''
    return /^(?:new|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(id)?id:''
  }
  const show=(id,replace=false)=>{
    const hash=prefix+(id||'new')
    if(location.hash!==hash) history[replace?'replaceState':'pushState'](null,'',path()+hash)
  }
  const list=()=>{if(read()) history.replaceState(null,'',path()+(portal?'#organizer':''))}
  return {read,show,list}
}

export function notePage(host,{note,autosave,writing,portal=false,pointer,request,filters,refresh,closed}){
  const page=document.createElement('section')
  page.className='note-page'
  page.setAttribute('aria-label',note?'Edit note':'New note')
  const route=noteRoute(portal)
  const prev=document.activeElement
  const scroll=portal?host.closest('.stage'):host
  const top=scroll?.scrollTop||0
  let row=note,editor,didSave=false,closedPage=false,copyId
  const active=()=>!closedPage && page.isConnected
  const back=()=>{
    if(!active()) return
    editor?.requestClose()
  }
  const close=(leaving=false)=>{
    if(closedPage) return
    closedPage=true
    editor?.dispose()
    page.remove()
    window.removeEventListener('beforeunload',guard)
    if(leaving) return
    route.list()
    closed(row?.id,didSave)
    if(prev?.isConnected) prev.focus({preventScroll:true})
    if(scroll) scroll.scrollTop=top
  }
  function guard(e){
    if(active() && editor?.dirty){e.preventDefault();e.returnValue=''}
  }
  async function save(text,asCopy=false){
    if(!active()) throw Error('Reopen Notes before saving.')
    if(!row || asCopy) copyId??=crypto.randomUUID()
    const action=row && !asCopy?{op:'edit',id:row.id,version:row.version}:{op:'create'}
    const checkpoint=autosave?{checkpoint:true,...(action.op==='create'?{draftId:copyId}:{})}:{}
    let result
    try{
      result=await request({...filters(),...action,...checkpoint,kind:'notes',text})
    }catch(e){
      if([404,409].includes(e?.status) || /another device|no longer exists|no longer available/i.test(e?.message||'')){
        throw Object.assign(Error(e.message+' Your draft is still here. Save a copy to keep both versions.'),{status:e?.status||409})
      }
      throw e
    }
    if(!active()) return
    if(autosave){
      const next=result?.saved
      if(!next?.version || next.id!==(action.id||copyId) || next.text!==text)
        throw Error('Could not verify this save. Keep the editor open and check your connection.')
      row=next
      copyId=undefined
      if(route.read()) route.show(row.id,true)
    }else refresh(result)
    didSave=true
  }
  host.append(page)
  const body=document.createElement('div')
  page.append(body)
  try{
    editor=noteEditor(body,{text:note?.text||'',writing,autosave:!!autosave,save,close,
      configure:async options=>{
        if(options.op==='scan'){
          await request({op:'scan'},'agent')
          return (await request({op:'draft'})).writing
        }
        return (await request(options)).writing
      },
      generate:options=>request({...options,op:'insights'})})
    if(pointer) body.querySelector(':is(.ne-draft,.ne-rich):focus')?.toggleAttribute('data-quiet-focus',true)
    page.addEventListener('keydown',e=>e.stopPropagation())
    route.show(row?.id,!!route.read())
    if(scroll) scroll.scrollTop=0
    window.addEventListener('beforeunload',guard)
  }catch(e){close(true);throw e}
  return {requestClose:back,dispose:()=>close(true),get dirty(){return editor.dirty},
    get id(){return row?.id||'new'},get busy(){return editor.busy},restore:()=>route.show(row?.id,true)}
}

export function noteEditor(host,{text='',writing,save,close,generate,configure,autosave=false}){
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
        <button type="button" class="ne-btn ne-highlight" hidden>Ask AI about selection</button>
        <button type="button" class="ne-btn ne-undo" hidden>Undo insertion</button>
        <p>Only note text is saved on the coordinator. Keep a local copy of any recordings you need.</p>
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
          <fieldset class="ne-providers" hidden>
            <legend>Run on <bdi class="ne-host"></bdi></legend>
            <div class="ne-buttons">
              <select class="ne-provider" aria-label="Notes model"></select>
              <button class="ne-btn ne-scan" type="button">Scan for models</button>
            </div>
            <p class="ne-model-state"></p>
            <div class="ne-buttons">
              <button class="ne-btn ne-pin" type="button">Make default for Notes</button>
              <button class="ne-btn ne-follow" type="button">Follow Agent</button>
            </div>
          </fieldset>
          <fieldset class="ne-modes"><legend>Choose a preview</legend><div class="ne-choices"></div></fieldset>
          <p class="ne-description"></p>
          <label class="ne-instruct" hidden><span>Additional instructions (optional)</span><textarea class="ne-instructions" maxlength="1000" rows="2" dir="auto" placeholder="For example, turn these ideas into a project update"></textarea></label>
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
            <button class="ne-btn ne-replace" type="button" hidden>Replace selection</button>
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
  const {enabled,canCustomize:custom}=writing||{}
  let {name,external,revision}=writing||{},provider,native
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
    const ready=!!name && !!revision && !scanning && !generating
    create.disabled=!ready || (!passage && !valid()) || !consent.checked || (mode==='custom' && !instructions.value.trim())
    find('replace').hidden=!passage?.original
    find('replace').disabled=passage?.original!==draft.value
    highlight()
    transcript?.setBusy(generating || !find('result').hidden)
    find('unset').hidden=generating || !find('result').hidden
    consent.disabled=!ready
    find('providers').disabled=generating || scanning
    find('modes').disabled=generating
    instructions.disabled=generating
    create.textContent=generating?'Generating…':'Generate preview'
    find('changed').textContent=fromPassage?
      'The transcript changed after this preview. Check the source before adding text.':
      'The note has changed since this request. Review before adding text.'
    find('changed').hidden=passage?.original?passage.original===draft.value:fromPassage?!!passage:draft.value===source
    if(passage?.original) find('changed').textContent='The selected note changed. Replacement is unavailable. Select the passage again for a new preview.'
  }
  function changed(){
    rich.sync()
    saver?.changed()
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
    rich.focus()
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
    rich.focus()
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
    rich.focus()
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
    const content=value?.original?'only this note selection':value?'only the transcript excerpt shown here':'the full note text'
    const label=content+(custom?' and any instructions':'')
    find('passage textarea').setAttribute('aria-label',value?.original?'Selected note text':'Selected transcript passage')
    find('consent span').textContent=!name?'Choose a model to review where your text will go.':native?
      'I agree to send '+label+' to '+name+' through its signed-in CLI. This external agent runs in an isolated temporary workspace for this preview. Charges may apply.':external?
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
  function eligible(){
    return draft.selectionStart<draft.selectionEnd && draft.value.slice(draft.selectionStart,draft.selectionEnd).trim()
  }
  function highlight(){
    const field=find('highlight')
    field.hidden=!custom || tools.hidden
    field.disabled=generating || !find('result').hidden || !eligible()
  }
  function useSelection(event){
    if(blocked() || !eligible() || generating || !find('result').hidden) return
    const {selectionStart:start,selectionEnd:end}=draft
    const value=draft.value.slice(start,end)
    if(value.length>4500) return announce('Choose up to 4,500 characters for one preview.',true)
    choosePassage({label:'Selected note text',text:value,start,end,original:draft.value})
    tools.open=true
    const field=find('passage textarea')
    field.toggleAttribute('data-quiet-focus',event?.detail>0)
    field.focus()
    announce('Review this selection, then choose a writing tool.')
  }
  find('highlight').onclick=useSelection
  const picker=find('provider'),instructions=find('instructions')
  let scanning=false,mode='brief'
  function writer(){
    const choice=custom?writing.providers?.find(item=>item.id===picker.value):writing
    ;({name,revision,external}=choice||{})
    provider=choice?.id
    native=choice?.kind==='worker'
    const label=name?name+(external?' · External':' · Local'):'Choose a model'
    find('model').textContent=label
    find('pin').disabled=!provider || writing?.preferred===provider
    find('follow').hidden=!writing?.preferred || writing.preferred==='auto'
    find('model-state').textContent=writing?.unavailable?
      'Saved model unavailable. Choose a model to continue.':
      !writing?.providers?.length?'Scan this computer to find compatible models.':
      writing.preferred && writing.preferred!=='auto'?'Default for Notes · '+(writing.preferredName||'Saved model'):
      'Following Agent when compatible. Each preview still needs your approval.'
    choosePassage(passage)
  }
  function options(next,keep){
    writing=next
    find('host').textContent=next.coordinator||'This coordinator'
    picker.replaceChildren(new Option('Choose a model',''))
    for(const option of next.providers||[]) picker.add(new Option(option.name+(option.external?' · External':' · Local'),option.id))
    picker.value=next.providers?.some(c=>c.id===keep)?keep:next.provider||''
    writer()
  }
  async function preference(action){
    if(!custom || scanning || generating || blocked() || !find('result').hidden || !configure) return
    scanning=true
    consent.checked=false
    find('providers').disabled=true
    paint()
    announce(action==='scan'?'Checking this coordinator…':'Saving your preference…')
    try{
      const next=await configure(action==='scan'?{op:'scan'}:{op:'selectWriter',provider:action==='auto'?'auto':provider,revision})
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
  picker.onchange=writer
  instructions.oninput=()=>{consent.checked=false;paint()}
  if((custom || enabled===true && name && revision && typeof external==='boolean') && typeof generate==='function'){
    tools.hidden=false
    find('providers').hidden=!custom
    find('instruct').hidden=!custom
    if(custom) options(writing)
    else writer()
    find('description').textContent=modes[mode][1]
    for(const [value,[label,hint]] of Object.entries(modes)){
      if(value==='custom' && !custom) continue
      const choice=document.createElement('label'),input=document.createElement('input')
      Object.assign(input,{type:'radio',name:radioGroup,checked:value===mode,value})
      input.onchange=()=>{
        mode=value
        consent.checked=false
        find('description').textContent=hint
        find('instruct span').textContent=mode==='custom'?'Your instructions':'Additional instructions (optional)'
        paint()
      }
      choice.append(input,label)
      find('choices').append(choice)
    }
  }
  consent.onchange=paint
  create.onclick=async()=>{
    if(blocked() || tools.hidden || generating || !consent.checked || (!passage && !valid()) || !find('result').hidden) return
    if(create.disabled || !revision) return
    const selectionAtRequest=passage
    fromPassage=!!selectionAtRequest
    source=selectionAtRequest?.text??draft.value
    generating=true
    consent.checked=false
    paint()
    announce('Generating a preview. You can keep editing the note.')
    try{
      const result=await generate({mode,text:source,revision,consent:true,
        ...(custom?{provider,instructions:instructions.value.trim(),...(native?{workerConsent:true}:{})}:{})})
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
  find('replace').onclick=()=>{
    if(blocked() || find('result').hidden || !passage?.original || draft.value!==passage.original) return
    const {start,end,original:before}=passage,value=excerpt()
    if(!value.trim() || before.slice(start,end)!==passage.text) return
    const after=before.slice(0,start)+value+before.slice(end)
    if(after.length>max) return announce('Choose a shorter preview to stay within 5,000 characters.',true)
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
  const keyTarget=dialog||root
  const shortcut=event=>{
    if((event.metaKey||event.ctrlKey) && event.key.toLowerCase()==='s' && !event.isComposing){
      event.preventDefault()
      if(!event.repeat && !blocked() && valid()){
        if(saver) void saver.flush().catch(()=>{})
        else submit.click()
      }
    }
  }
  const escape=event=>{
    if(event.key==='Escape' && !event.isComposing && !event.defaultPrevented){
      event.preventDefault()
      if(!event.repeat) requestClose()
    }
  }
  const closed=()=>{if(!dialog.open) dispose()}
  keyTarget.addEventListener('keydown',escape)
  keyTarget.addEventListener('keydown',shortcut)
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
    saver?.dispose()
    keyTarget.removeEventListener('keydown',escape)
    keyTarget.removeEventListener('keydown',shortcut)
    document.removeEventListener('selectionchange',highlight)
    draft.removeEventListener('select',highlight)
    dialog?.removeEventListener('close',closed)
    recorder.dispose()
    transcript.dispose()
    rich.dispose()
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
    saver?.changed()
    rich.focus()
  }
  function ask(action){
    const saveOnly=action==='save',audio=recorder.busy
    saver?.idle()
    confirming=action
    const title=saveOnly?'Save only the note text?':'Discard unsaved work?'
    review.setAttribute('aria-label',title)
    find('confirm .ne-title').textContent=title
    find('confirm p').textContent=[
      !saveOnly && draft.value!==original?'Your edits won’t be saved.':'',
      transcript.dirty?'The pasted transcript will be cleared. Only text added to the note can be saved.':'',
      audio?'Stop and save the recording first to keep it. Closing discards unsaved audio, video and transcript text.':'',
      hasPreview()?'Preview text you haven’t added will be lost.':'',
      generating?'The preview request may still finish. Its result won’t be kept.':''
    ].filter(Boolean).join(' ')
    find('accept').textContent=saveOnly?(audio?'Save and discard recording':'Save note only'):'Discard and close'
    body.inert=true
    review.hidden=false
    find('keep').focus()
  }
  function requestClose(){
    if(!current() || saving) return
    if(confirming) return keep()
    if(saver?.pending) return announce('Finishing your save. Try again in a moment.')
    if(transcript.dirty || draft.value!==original || recorder.busy || generating || hasPreview()) return ask('close')
    finish()
  }
  async function commit(asCopy=false){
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
      if(!saver || asCopy) await save(draft.value,asCopy)
      else await saver.flush()
    }catch(e){
      if(!current()) return
      body.inert=false
      saving=false
      paint()
      announce(e?.message||'Couldn’t save. Your draft is still here.',true)
      rich.focus({preventScroll:true})
      return
    }
    if(current()) finish()
  }
  find('copy-note').onclick=()=>{
    if(!blocked() && valid() && !saver?.pending && !recorder.busy && !transcript.dirty && !generating && !hasPreview())
      void commit(true)
    else announce('Finish the current recording or preview before saving a copy.')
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
  if(root.closest('.note-page')){
    find('back').hidden=false
    find('back').onclick=requestClose
    find('icon').hidden=true
  }
  find('cancel').onclick=requestClose
  find('title').textContent=text?'Edit note':'New note'
  draft.value=text
  original=draft.value
  draft.setSelectionRange(original.length,original.length)
  const saver=autosave?noteSaver({
    read:()=>({value:draft.value,dirty:draft.value!==original}),valid,current,
    updated:value=>{
      original=value
      find('copy-note').hidden=true
      find('title').textContent='Edit note'
    },
    write:async value=>{
      try{await save(value)}
      catch(error){
        if(current() && [404,409].includes(error.status)){
          find('copy-note').hidden=false
          announce(error.message,true)
        }
        throw error
      }
    },
    notice:find('sync')
  }):undefined
  const rich=noteRich(draft,{announce,blocked})
  document.addEventListener('selectionchange',highlight)
  draft.addEventListener('select',highlight)
  changed()
  rich.focus({preventScroll:true})
  const editor={dispose,requestClose,
    get dirty(){return !disposed && (draft.value!==original || generating || recorder.busy || hasPreview() || transcript.dirty || !!saver?.pending)},
    get busy(){return !disposed && (saving || generating || recorder.busy || !!saver?.pending)}}
  editors.set(host,editor)
  return editor
}
