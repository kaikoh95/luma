import {workflowPlan} from './workflow-plan.js'
import {markerTools,byRevision,token,activeTokens,referenceDestination,referenceMarker,universeReference,universeReferences,noteRevisions,referenceLabel,universeReferenceHref,referencePrompt,requestText,promptLimit,bindReferenceNavigation,referenceSource,referenceReceipt,expandReferences,markReferences,inspectReference} from './references.js'

// Copy instructions into the brief, so each run or schedule owns the exact
// text the user saw. Editing a workflow later never changes an existing task.
export function workflowPicker(items,field){
  items=items?.filter(w=>!w.graph)
  const holder=document.createElement('div')
  holder.className='wf-picker'
  if(!items?.length){
    holder.hidden=true
    return holder
  }
  const label=document.createElement('label'),picker=document.createElement('select')
  label.textContent='Add workflow'
  picker.setAttribute('aria-label','Add workflow')
  picker.add(new Option('Choose a workflow (optional)',''))
  items.forEach((row,i)=>picker.add(new Option(row.name,String(i))))
  const hint=document.createElement('small')
  hint.setAttribute('role','status')
  picker.onchange=()=>{
    const row=items[picker.value]
    picker.value=''
    if(!row) return
    const content=row.prompt+(field.value.trim()?'\n\n'+field.value:'')
    if(field.maxLength>0 && content.length>field.maxLength){
      hint.textContent='Shorten your brief by '+(content.length-field.maxLength)+' characters to add this workflow.'
      return
    }
    field.value=content
    field.dispatchEvent(new Event('input',{bubbles:true}))
    hint.textContent='Instructions added. You can edit this copy.'
    field.focus()
    field.setSelectionRange(content.length,content.length)
  }
  holder.append(label,picker,hint)
  label.htmlFor=picker.id='wf-add-'+crypto.randomUUID()
  return holder
}

function element(tag,text,cls){
  const node=document.createElement(tag)
  if(text) node.textContent=text
  if(cls) node.className=cls
  return node
}
function action(label,handler,cls){
  const button=element('button',label,cls)
  button.type='button'
  button.onclick=handler
  return button
}

const blockPattern=/^```luma-diagram\r?\n[\s\S]*?^```[ \t]*\r?$/gm
async function showDrawings(node){
  const value=node.textContent
  if(!value.includes('```luma-diagram')) return
  try{
    const {diagramPreview,diagramReader}=await import('/diagram.js')
    if(node.textContent!==value) return
    let at=0
    const parts=[]
    for(const match of value.matchAll(blockPattern)){
      const preview=diagramPreview(match[0])
      if(!preview) continue
      parts.push(value.slice(at,match.index),diagramReader(preview))
      at=match.index+match[0].length
      if(parts.length>=16) break
    }
    if(parts.length) node.replaceChildren(...parts,value.slice(at))
  }catch{ /* Source text is usable offline. */ }
}
// The marker code of mentions lives in references.js. It is handed what it took from around it here, and its names
// stay exported from this file.
markerTools({workflowPlan,showDrawings})
export {referenceMarker,universeReference,universeReferences,noteRevisions,referenceLabel,universeReferenceHref,referencePrompt,requestText,promptLimit,bindReferenceNavigation,referenceSource,referenceReceipt,expandReferences,markReferences,inspectReference}

// Contract 5.16, 4: the drawings of the index by pages, and one of them opened by its identity. A row holds the
// title and the place of a drawing, so no note is read for the list. What open gives is the source as it stands,
// and the note that takes it gets a new diagram, whose origin the coordinator finds by that source.
export function drawingRows(engine){
  let query='',cursor=null
  const rows=page=>{
    cursor=page.cursor
    return page.items.map(row=>({kind:'Diagram',name:row.title,detail:row.place,row}))
  }
  return {
    more:()=>cursor!==null,
    async first(text,signal){
      query=text
      return rows(await engine.call('diagrams.list',{query,limit:50},{signal}))
    },
    async next(signal){return rows(await engine.call('diagrams.list',{query,cursor,limit:50},{signal}))},
    async open(item,signal){
      const {kind,owner,diagram,place}=item.row
      const found=await engine.call('diagrams.open',{kind,owner,diagram},{signal})
      return found && {kind:'Diagram',id:diagram,name:item.name,detail:place,text:found.source,revision:found.revision}
    }
  }
}
export function instructionMentions(field,references){
  return mentionField(field,{references,chooseReference(from,to,value,item){
    const addition=item?.text && !byRevision(item) && item.kind!=='Beam'?value+'\n'+item.text+'\n':value
    const size=field.value.length-(to-from)+addition.length
    if(field.maxLength>0 && size>field.maxLength){
      field.setCustomValidity('The selected reference does not fit in this instruction.')
      field.reportValidity()
      field.setCustomValidity('')
      return
    }
    field.setRangeText(addition,from,to,'end')
    field.dispatchEvent(new InputEvent('input',{bubbles:true}))
  }})
}
export function mentionField(field,{references,machine,buttonHost,enabled=()=>true,checkLength=true,inlineSearch=false,anchor,chooseReference,searchKind='',engine}={}){
  const root=element('div',null,'lm-refs')
  const chips=element('div',null,'lm-chips'),feedback=element('div',null,'lm-status')
  const preview=element('div',null,'lm-preview'),menu=element('div',null,'lm-menu')
  const target=()=>anchor?.()||(chips.hasAttribute('contenteditable')?chips:field)
  let drawing,drawController
  if(buttonHost){
    drawing=action('',()=>draw(),'lm-trigger lm-draw')
    drawing.title='Draw a diagram'
    drawing.setAttribute('aria-label',drawing.title)
    drawing.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" stroke-linejoin="round"><rect x="3" y="3" width="9" height="7" rx="2"/><path d="M7 10v6q0 2 2 2h4m-3-3 3 3-3 3"/><rect x="14" y="14" width="7" height="7" rx="2"/></svg>'
    buttonHost.append(drawing)
  }
  const trigger=action(buttonHost?'@':'@ Reference',()=>open(),'lm-trigger')
  trigger.setAttribute('aria-label','Add reference')
  trigger.title='Add a reference'
  feedback.setAttribute('role','status')
  preview.hidden=menu.hidden=true
  menu.id='lm-'+crypto.randomUUID()
  menu.setAttribute('role','listbox')
  menu.setAttribute('aria-label','Luma references')
  if(inlineSearch) menu.classList.add('lm-inline-menu')
  else if(typeof menu.showPopover==='function') menu.popover='manual'
  ;(buttonHost||root).append(trigger)
  root.append(chips,preview,feedback,menu)
  const events=new AbortController(),on=(node,type,fn,capture=false)=>node.addEventListener(type,fn,{signal:events.signal,capture})
  let snapshots=new Map(),shown,previousKeys,range,items=[],index=0,search,delay,frame,watch,composing=false,drawings,turning=false
  const available=()=>!!references && (!references.allowed || references.allowed()) && enabled()
  const option=id=>machine && (machine.options?[...machine.options].some(o=>!o.disabled && o.value===id):machine.allows(id))
  const currentMachine=()=>machine?.options?machine.value:machine?.current()
  function read(){
    const prompt=expandReferences(field.value,snapshots,checkLength)
    if(prompt!==field.value){
      if(!available()) throw Error('Reconnect to the owner workspace to use references.')
      for(const key of activeTokens(field.value)){
        const item=snapshots.get(key)
        if(!item) continue
        if(item.kind==='Machine' || item.kind==='Tool'){
          if(!references().some(r=>r.kind===item.kind && r.id===item.id && r.name===item.name))
            throw Error('This '+item.kind.toLowerCase()+' is unavailable. Remove it or choose another.')
          if(item.kind==='Machine' && (!option(item.id) || currentMachine()!==item.id))
            throw Error('Run on must match the mentioned machine. Choose it again or remove the reference.')
        }
      }
    }
    return prompt
  }
  function close(){
    if(!range && !watch) return
    search?.abort()
    clearTimeout(delay)
    cancelAnimationFrame(frame)
    watch?.abort()
    watch=range=undefined
    if(menu.popover && menu.matches(':popover-open')) menu.hidePopover()
    menu.hidden=true
    menu.replaceChildren()
    items=[]
    drawings=undefined
    for(const attr of ['aria-activedescendant','aria-controls','aria-autocomplete']) target().removeAttribute(attr)
    trigger.setAttribute('aria-expanded','false')
  }
  function addDiagram(block){
    if(!block || !available() || field.disabled || field.readOnly) return
    let n=1
    while(snapshots.has('@Diagram[Drawing '+n+']')) n++
    const start=field.selectionStart
    range={from:start,to:field.selectionEnd,raw:field.value}
    insert({id:crypto.randomUUID(),name:'Drawing '+n,kind:'Diagram',text:block})
  }
  async function draw(key){
    if(drawController || !available() || field.disabled || field.readOnly) return
    close()
    const before=field.value,row=snapshots.get(key)
    const controller=drawController=new AbortController()
    try{
      const {editDiagram}=await import('/diagram.js')
      const block=await editDiagram({block:row?.text,devices:references?.devices?.(),maxLength:5000,signal:controller.signal,references})
      if(!block || controller.signal.aborted || !field.isConnected || field.value!==before || !available()) return
      if(!row) return addDiagram(block)
      const next=new Map(snapshots).set(key,{...row,text:block})
      expandReferences(before,next,checkLength)
      snapshots=next
      show(key)
    }catch(e){feedback.textContent=e.message||'Could not open the drawing.'}
    finally{if(drawController===controller) drawController=null}
  }
  function show(key){
    preview.replaceChildren()
    shown=key
    preview.hidden=!key
    if(!key) return
    const row=snapshots.get(key)
    const bar=element('div',null,'lm-preview-head')
    bar.append(element('strong',row.kind+' · '+row.name),action('Remove',()=>{
      const value=field.value
      show()
      field.value=value.split(key).join('')
      changed(value.indexOf(key))
    },'lm-remove'))
    const hint=row.kind==='Universe'?'The runtime opens this entry when the task runs.':row.kind==='Machine'?'Selected as the task destination.':
      row.kind==='Workflow'?'These instructions will be included.':
      row.kind==='Tool'?'This requests the tool within its existing permissions.':
      'This copy will be included in the prompt.'
    const body=element('p',row.kind==='Universe'?row.detail:row.text)
    body.tabIndex=0
    const href=referenceDestination(row)
    if(href){
      const open=element('a','Open')
      open.href=href
      bar.append(open)
    }
    if(row.kind==='Diagram') bar.append(action('Edit',()=>draw(key)))
    preview.append(bar,body,element('small',hint))
    void showDrawings(body)
  }
  // Keep the native form field as the serialized value. The editing surface
  // uses atomic buttons, with the caret measured in serialized offsets.
  function serialize(node){
    if(node.nodeType===3) return node.data
    if(node.dataset?.marker) return node.dataset.marker
    if(node.nodeName==='BR') return '\n'
    return Array.from(node.childNodes,serialize).join('')
  }
  function caret(){
    const selection=getSelection()
    if(!selection.rangeCount || !chips.contains(selection.anchorNode)) return
    const range=selection.getRangeAt(0)
    const offset=(node,index)=>{
      const prefix=document.createRange()
      prefix.selectNodeContents(chips)
      prefix.setEnd(node,index)
      return serialize(prefix.cloneContents()).length
    }
    return [offset(range.startContainer,range.startOffset),offset(range.endContainer,range.endOffset)]
  }
  function place(at){
    chips.focus({preventScroll:true})
    let i=0
    for(const child of chips.childNodes){
      const length=serialize(child).length
      if(at<=length){
        if(child.nodeType===3) getSelection().collapse(child,at)
        else getSelection().collapse(chips,i+(at?1:0))
        return
      }
      at-=length
      i++
    }
    getSelection().collapse(chips,i)
  }
  function paint(){
    if(anchor || inlineSearch) return
    const raw=field.value,focused=document.activeElement===field || document.activeElement===chips
    const keys=activeTokens(raw)
    if(shown && !keys.includes(shown)) show()
    const signature=JSON.stringify([raw,keys.map(k=>snapshots.has(k))])
    if(previousKeys===signature) return
    previousKeys=signature
    if(!keys.length){
      const was=chips.isContentEditable
      chips.removeAttribute('contenteditable')
      chips.removeAttribute('role')
      chips.removeAttribute('aria-label')
      chips.replaceChildren()
      field.classList.remove('lm-storage')
      if(was && focused) field.focus({preventScroll:true})
      return
    }
    field.classList.add('lm-storage')
    chips.setAttribute('contenteditable','plaintext-only')
    chips.setAttribute('role','textbox')
    chips.setAttribute('aria-label',field.getAttribute('aria-label')||field.placeholder||'Message')
    if(serialize(chips)===raw && [...chips.querySelectorAll('.lm-chip')].length===[...raw.matchAll(referenceMarker),...raw.matchAll(universeReference)].length) return
    const parts=[]
    let cursor=0
    for(const match of [...raw.matchAll(referenceMarker),...raw.matchAll(universeReference)].sort((a,b)=>a.index-b.index)){
      if(match.index<cursor) continue
      const key=match[0],row=snapshots.get(key)
      parts.push(raw.slice(cursor,match.index))
      const chip=action('',()=>{
        close()
        if(row) show(shown===key?undefined:key)
        else inspectReference(match,references)
      },'lm-chip')
      chip.contentEditable='false'
      chip.dataset.marker=key
      const universe=key.startsWith('@Universe[')
      chip.append(element('span',universe?'Universe':match[1]),element('strong',referenceLabel(match).slice(1)))
      chip.title='Review '+referenceLabel(match)
      parts.push(chip)
      cursor=match.index+key.length
    }
    chips.replaceChildren(...parts,raw.slice(cursor))
    if(focused) place(field.selectionStart)
  }
  on(chips,'input',event=>{
    event.stopPropagation()
    const at=caret()
    field.value=serialize(chips)
    if(at) field.setSelectionRange(...at)
    field.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:event.isComposing}))
  })
  on(chips,'keydown',event=>{
    const at=caret()
    if(!at) return
    field.setSelectionRange(...at)
    keydown(event)
    if(event.defaultPrevented || event.isComposing) return
    if(event.key==='Enter'){
      const send=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,shiftKey:event.shiftKey,
        ctrlKey:event.ctrlKey,metaKey:event.metaKey})
      if(!field.dispatchEvent(send)) event.preventDefault()
      else{
        event.preventDefault()
        document.execCommand('insertText',false,'\n')
      }
    }
  })
  function refresh(){
    const ok=available()
    trigger.hidden=inlineSearch || !!anchor || !ok || field.readOnly || field.disabled || referencePrompt(field.value)
    if(drawing) drawing.hidden=trigger.hidden
    root.hidden=!ok && !snapshots.size
    if(range && (!ok || field.readOnly || field.disabled || !field.isConnected)) close()
    paint()
  }
  function restore(saved){
    drawController?.abort()
    close()
    show()
    feedback.textContent=''
    snapshots=new Map(saved)
    refresh()
  }
  function changed(at){
    target().focus({preventScroll:true})
    field.setSelectionRange(at,at)
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }
  async function insert(item){
    if(item.row){
      const at=range
      try{
        item=await drawings?.open(item,events.signal)
        if(range!==at || events.signal.aborted) return
      }catch{item=null}
      if(!item){feedback.textContent='This drawing is not available.';return}
    }
    if(item.kind==='Note' && !item.search && references.resolve){
      const at=range
      try{
        item=await references.resolve(item,events.signal)
        if(range!==at || events.signal.aborted) return
      }catch(err){feedback.textContent=err.message;return}
    }

    if(!range || range.raw!==field.value || !available() || field.readOnly || field.disabled) return close()
    if(item.search){
      const {from,to}=range
      close()
      if(!chooseReference || inlineSearch) field.setRangeText('@note ',from,to,'end')
      if(chooseReference && !inlineSearch) chooseReference(from,to,'@note ')
      else changed(from+6)
      return
    }
    const {from,to}=range,raw=field.value
    close()
    if(chooseReference){
      const marker=token(item)
      if(!anchor && !inlineSearch) snapshots.set(marker,item)
      return chooseReference(from,to,marker+' ',item)
    }
    let key=token(item)
    const old=snapshots.get(key)
    if(old && (old.id!==item.id || old.text!==item.text)){
      let n=2,next
      do{next={...item,name:item.name+' · '+n++}}while(snapshots.has(token(next)))
      item=next
      key=token(item)
    }
    const left=raw.slice(0,from),right=raw.slice(to)
    const part=(/\S$/.test(left)?' ':'')+key+(/^[\s.,?!]/.test(right)?'':' ')
    const next=left+part+right
    const nextMap=new Map(snapshots).set(key,item)
    try{
      if(referencePrompt(raw)) throw Error('Start a fresh prompt to add more references to this saved copy.')
      if(field.maxLength>0 && next.length>field.maxLength) throw Error('Shorten your message before adding this reference.')
      const used=activeTokens(next)
      if(used.filter(k=>nextMap.get(k)?.kind==='Machine').length>1)
        throw Error('Choose one destination per task. Remove the first machine to switch.')
      if(used.every(k=>k.startsWith('@Universe[')||nextMap.has(k))) expandReferences(next,nextMap,checkLength)
      if(item.kind==='Machine' && !option(item.id)) throw Error('This machine is no longer available.')
    }catch(e){feedback.textContent=e.message;return}
    snapshots=nextMap
    field.value=next
    if(item.kind==='Machine'){
      if(machine.options){
        machine.value=item.id
        machine.dispatchEvent(new Event('change',{bubbles:true}))
      }else machine.select(item.id)
    }
    changed(left.length+part.length)
    feedback.textContent=item.kind==='Machine'?'Run on · '+item.name:
      item.kind==='Note'?item.attachments?.some(f=>['audio','video'].includes(f.kind))?'Includes the note, recordings, saved transcripts and other attachments.':item.attachments?.length?'Includes the note and its attachments.':'Note text will be included in the prompt.':''
  }
  function position(){
    if(inlineSearch || !range || menu.hidden) return
    if(!field.isConnected || !target().getClientRects().length) return close()
    const selection=anchor && target()!==field && getSelection()
    const caret=selection?.rangeCount && target().contains(selection.anchorNode) && selection.getRangeAt(0).getBoundingClientRect()
    const box=caret?.height?caret:target().getBoundingClientRect(),viewport=window.visualViewport
    const x=viewport?.offsetLeft||0,y=viewport?.offsetTop||0
    const w=viewport?.width||innerWidth,h=viewport?.height||innerHeight
    const width=Math.min(w-24,Math.max(Math.min(300,w-24),Math.min(424,box.width)))
    const above=box.top-y-18,below=y+h-box.bottom-18,up=above>below
    menu.style.width=width+'px'
    menu.style.maxHeight=Math.max(72,Math.min(320,up?above:below))+'px'
    menu.style.left=Math.max(x+12,Math.min(box.left,x+w-width-12))+'px'
    menu.style.top=Math.max(y+8,Math.min(y+h-menu.offsetHeight-8,up?box.top-menu.offsetHeight-8:box.bottom+8))+'px'
  }
  function highlight(next){
    index=next
    const option=menu.children[index]
    if(!option || !items.length) return
    for(const node of menu.children) node.setAttribute('aria-selected',String(node===option))
    target().setAttribute('aria-activedescendant',option.id)
    option.scrollIntoView({block:'nearest'})
    if(index>=items.length-1) void turn()
  }
  // Contract 5.16, 4: the next page of the index, asked for when the last row that is held comes into reach.
  async function turn(){
    const held=drawings
    if(!held?.more() || turning) return
    turning=true
    try{
      const rows=await held.next(search.signal)
      if(drawings===held && range) present([...items,...rows],undefined,index)
    }catch{}
    finally{turning=false}
  }
  function present(rows,message,at=0){
    if(!range) return
    items=rows
    menu.replaceChildren()
    target().removeAttribute('aria-activedescendant')
    for(const [i,row] of rows.entries()){
      const entry=element('div',null,'lm-option')
      entry.setAttribute('role','option')
      entry.id=menu.id+'-'+i
      entry.append(element('span',row.kind),element('strong',row.name))
      if(row.detail||row.text) entry.append(element('small',row.detail||row.text))
      entry.onmousedown=e=>e.preventDefault()
      entry.onclick=()=>insert(row)
      menu.append(entry)
    }
    if(!items.length) menu.append(element('p',message||'No matches. Try @note or another name.'))
    menu.hidden=false
    if(menu.popover && !menu.matches(':popover-open')) menu.showPopover()
    target().setAttribute('aria-controls',menu.id)
    target().setAttribute('aria-autocomplete','list')
    trigger.setAttribute('aria-expanded','true')
    position()
    highlight(at)
    frame=requestAnimationFrame(position)
  }
  function suggest(from,to,query){
    close()
    if(!available() || !field.isConnected || !root.isConnected || field.readOnly || field.disabled || referencePrompt(field.value)) return
    show()
    range={from,to,raw:field.value}
    watch=new AbortController()
    const listen=(host,name,fn)=>host?.addEventListener(name,fn,{signal:watch.signal,capture:true})
    if(!inlineSearch){
      listen(document,'pointerdown',e=>{if(!menu.contains(e.target) && e.target!==trigger) close()})
      listen(document,'focusin',e=>{if(e.target!==target() && !menu.contains(e.target)) close()})
      listen(window,'resize',position)
      listen(window.visualViewport,'resize',position)
      listen(document,'scroll',e=>{if(e.target!==menu) position()})
    }
    const filter=query.trimStart().toLowerCase()
    const diagram=/^diagrams?(?:\s+(.*))?$/u.exec(filter)
    const note=diagram || /^notes?(?:\s+(.*))?$/u.exec(filter)
    if(engine && diagram){
      present([],'Searching drawings…')
      const controller=search=new AbortController()
      const held=drawings=drawingRows(engine)
      delay=setTimeout(async()=>{
        try{
          const rows=await held.first(diagram[1]||'',controller.signal)
          if(!controller.signal.aborted && field.isConnected) present(rows,'No drawing matches.')
        }catch{if(!controller.signal.aborted && field.isConnected) present([],'Drawings could not be listed.')}
      },220)
      return
    }
    if(references.notes && note){
      present([],'Searching Notes…')
      const controller=search=new AbortController()
      delay=setTimeout(async()=>{
        try{
          const rows=await references.notes(note[1]||'',controller.signal,!!diagram)
          if(!controller.signal.aborted && field.isConnected) present(rows,'No matching notes. Try a word from the note.')
        }catch{if(!controller.signal.aborted && field.isConnected) present([],'Reconnect and try searching Notes again.')}
      },220)
      return
    }
    const candidates=references().filter(r=>r.kind!=='Machine'||!!chooseReference||option(r.id))
    if(references.notes) candidates.splice(Math.min(2,candidates.filter(r=>r.kind==='Workflow').length),0,
      {kind:'Note',name:'Search Notes',detail:'Type @note and a word from your note',search:true})
    const terms=filter.split(/\s+/)
    const category=['workflow','machine','goal','schedule','tool','chat','beam'].find(k=>terms[0]===k || terms[0]===k+'s')
    if(category) terms.shift()
    const matches=candidates.filter(r=>(!category || r.kind.toLowerCase()===category) &&
      terms.every(term=>(r.kind+' '+r.name+(r.kind==='Tool'?' '+r.id:'')).toLowerCase().includes(term)))
    const universe=/^universes?(?:\s+(.*))?$/u.exec(filter)
    if(references.universe && (!category || universe)){
      const controller=search=new AbortController()
      if(universe) present([],'Searching Universe…')
      else present(matches)
      delay=setTimeout(async()=>{
        try{
          const rows=await references.universe(universe?.[1]??(universe?'':filter),controller.signal)
          if(!controller.signal.aborted && field.isConnected)
            present(universe?rows:[...matches,...rows],universe?'No matching entries in available universes.':undefined)
        }catch{if(!controller.signal.aborted && universe) present([],'Could not search Universes. Try again.')}
      },220)
    }else present(matches)
  }
  function open(kind=''){
    target().focus()
    suggest(field.selectionStart,field.selectionEnd,kind)
  }
  function change(event){
    feedback.textContent=''
    if(shown){
      show()
      for(const b of chips.children) b.setAttribute('aria-expanded','false')
    }
    paint()
    if(composing || event.isComposing || document.activeElement!==target()) return close()
    if(inlineSearch){
      if(field.value.startsWith('@Universe[')) return close()
      return suggest(0,field.value.length,[searchKind,field.value].filter(Boolean).join(' '))
    }
    if(!field.value.includes('@') || field.value.slice(0,field.selectionStart).endsWith('@Beam ')) return close()
    const {selectionStart:from,selectionEnd:to}=field
    const match=from===to && /(?:^|[\s(])@([^@\r\n[\]]{0,112})$/u.exec(field.value.slice(0,to))
    if(match) suggest(to-match[1].length-1,to,match[1])
    else close()
  }
  on(menu,'scroll',()=>{if(menu.scrollTop+menu.clientHeight>=menu.scrollHeight-40) void turn()})
  on(field,'input',change)
  on(field,'compositionstart',()=>{composing=true;close()})
  on(field,'compositionend',e=>{composing=false;change(e)})
  const keydown=e=>{
    if(e.isComposing || composing) return
    if(!chooseReference && !range && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !field.readOnly &&
       e.key==='Backspace' && field.selectionStart===field.selectionEnd){
      const end=field.selectionStart,before=field.value.slice(0,end)
      for(const key of snapshots.keys()){
        const length=before.endsWith(key)?key.length:before.endsWith(key+' ')?key.length+1:0
        if(!length) continue
        e.preventDefault()
        field.setRangeText('',end-length,end,'end')
        changed(end-length)
        return
      }
    }
    if(!range || inlineSearch && e.key==='Escape') return
    if(!inlineSearch && ['Tab','ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return close()
    if(!['ArrowDown','ArrowUp','Enter','Escape'].includes(e.key) || e.shiftKey) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if(e.key==='Escape') return close()
    if(e.key==='Enter'){
      if(items[index]) insert(items[index])
      else close()
    }else if(items.length) highlight((index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length)
  }
  on(field,'keydown',keydown,true)
  if(anchor) on(anchor(true),'keydown',keydown,true)
  refresh()
  return {element:root,open,close,read,refresh,restore,addDiagram,snapshot:()=>new Map(snapshots),
    dispose(){field.classList.remove('lm-storage');drawController?.abort();drawing?.remove();events.abort();close();snapshots.clear();trigger.remove();root.remove()}}
}
