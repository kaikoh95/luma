import {noteRows} from '/note-lines.js'

// The textarea is the document. The editable surface is a view of its literal
// Markdown, never a source of HTML for storage, generation or copy/paste.
const mark={bold:'**',italic:'*',code:'\x60'}
const controls=[
  ['heading','Heading','H'],['bold','Bold','B'],['italic','Italic','I'],
  ['code','Inline code','</>'],['bullet','Bulleted list','•'],['quote','Quote','❞'],
  ['undo','Undo','↶'],['redo','Redo','↷'],['source','Markdown','Markdown']
]
const node=(tag,cls)=>{
  const el=document.createElement(tag)
  if(cls) el.className=cls
  return el
}
const snapshot=field=>({text:field.value,start:field.selectionStart,end:field.selectionEnd,dir:field.selectionDirection})
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'})

// The offsets in parts deliberately leave gaps for the original delimiters.
// Never simplify list markers, fenced code, spacing or pasted transcript lines.
function lineView({raw,offset,fenced},parts,marks){
  const line=node('div','ne-line')
  line.dir='auto'
  let type='',lead=''
  if(!fenced){
    const prefix=/^([ \t]*)(?:((?:[-*][ \t]+)?\[[ xX]\])|(#{1,6})|([-*+]|\d{1,5}[.)])|(>))[ \t]+/.exec(raw)
    if(prefix){
      lead=prefix[0]
      const [,indent,task,heading,bullet]=prefix
      if(task){
        type='task'
        line.dataset.checked=String(/\[[xX]\]/.test(task))
      }else if(heading){
        type='heading'
        line.dataset.level=heading.length
      }else if(bullet){
        type='bullet'
        line.dataset.marker=bullet.length>1?bullet:'•'
      }else type='quote'
      if(indent) line.dataset.indent=''
    }
  }
  if(fenced) type='fence'
  if(type) line.dataset.block=type
  function plain(parent,value,start){
    if(!value) return
    const text=document.createTextNode(value)
    parts.push({node:text,start,end:start+value.length})
    parent.append(text)
  }
  function inline(parent,value,at,depth=0){
    if(fenced || depth>=3) return plain(parent,value,at)
    const syntax=/(?<!\\)(\x60|\*\*|~~|(?<!\*)\*(?!\*)|(?<![\p{L}\p{N}])_)(?!\s)(.+?)(?<!\s)\1(?!\*)/gu
    let last=0
    for(const match of value.matchAll(syntax)){
      const [full,token,body]=match,start=match.index
      if(token==='_' && /[\p{L}\p{N}]/u.test(value[start+full.length]||'')) continue
      plain(parent,value.slice(last,start),at+last)
      const kind=token==='**'?'bold':token==='~~'?'strike':token===mark.code?'code':'italic'
      const span=node(({bold:'strong',italic:'em',strike:'s',code:'code'})[kind])
      const left=at+start+token.length,right=left+body.length
      marks.push({kind,left,right,size:token.length})
      if(kind==='code') plain(span,body,left)
      else inline(span,body,left,depth+1)
      parent.append(span)
      last=start+full.length
    }
    plain(parent,value.slice(last),at+last)
  }
  const start=offset+lead.length,end=offset+raw.length
  inline(line,raw.slice(lead.length),start)
  if(!line.childNodes.length){
    line.append(node('br'))
    parts.push({node:line,start,end})
  }
  return {line,offset,start,end,type,lead}
}

export function noteRich(draft,{announce,blocked}){
  const bar=node('div','ne-tools'),surface=node('div','ne-rich')
  const buttons={},past=[],future=[],events=new AbortController()
  const on=(el,type,fn)=>el.addEventListener(type,fn,{signal:events.signal})
  bar.setAttribute('role','group')
  bar.setAttribute('aria-label','Note formatting')
  for(const [key,label,symbol] of controls){
    const button=buttons[key]=node('button')
    button.type='button'
    button.dataset.format=key
    button.textContent=symbol
    button.title=label
    button.setAttribute('aria-label',label)
    if(key==='bold' || key==='italic') button.setAttribute('aria-keyshortcuts','Control+'+symbol+' Meta+'+symbol)
    on(button,'mousedown',event=>event.preventDefault())
    on(button,'click',()=>command(key))
    bar.append(button)
  }
  surface.setAttribute('role','textbox')
  surface.setAttribute('contenteditable','plaintext-only')
  surface.setAttribute('aria-label','Note')
  surface.setAttribute('aria-multiline','true')
  surface.setAttribute('aria-placeholder',draft.placeholder)
  draft.before(bar,surface)
  draft.hidden=true
  let lines=[],marks=[],parts=[],rendered='',composition,pending='',lastEdit='',lastAt=0
  let current=snapshot(draft),placed
  const unavailable=()=>events.signal.aborted || blocked()
  const active=()=>!surface.hidden && document.activeElement===surface
  const enclosing=(kind,{start,end}=current)=>marks.find(m=>m.kind===kind && m.left<=start && m.right>=end)
  function tools(){
    const line=lines.find(l=>l.end>=current.start)
    for(const [key,button] of Object.entries(buttons)){
      if(key==='undo' || key==='redo') button.disabled=!(key==='undo'?past:future).length
      else{
        button.disabled=surface.hidden && key!=='source'
        const pressed=key==='source'?surface.hidden:!surface.hidden &&
          (pending===key || !!enclosing(key) || line?.type===key)
        button.setAttribute('aria-pressed',String(pressed))
      }
    }
  }
  function paint(){
    parts=[];marks=[]
    lines=Array.from(noteRows(current.text),row=>lineView(row,parts,marks))
    surface.replaceChildren(...lines.map(l=>l.line))
    surface.toggleAttribute('data-empty',!current.text)
    rendered=lines.map(l=>l.line.textContent).join('\n')
    // Capture both coordinate systems before a native edit can detach the
    // affected nodes. Line breaks remain one UTF-16 unit in both views.
    let line,visible=-1
    for(const part of parts){
      const row=part.node.nodeType===3?part.node.parentNode.closest('.ne-line'):part.node
      if(line!==row){visible++;line=row}
      part.visible=visible
      visible+=part.end-part.start
    }
    placed=null
    tools()
  }
  function endpoint(pos){
    const part=parts.find(p=>p.end>=pos)||parts.at(-1)
    return [part.node,Math.max(0,Math.min(pos,part.end)-part.start)]
  }
  function offset(el,pos){
    if(el===surface) return lines[pos]?.offset??current.text.length
    const part=parts.find(p=>p.node===el)
    if(part) return Math.min(part.end,part.start+pos)
    const inside=parts.filter(p=>el.contains(p.node))
    const next=el.childNodes[pos]
    return (next && inside.find(p=>next.contains(p.node))?.start)??inside.at(-1)?.end??0
  }
  function positions(){
    const s=getSelection()
    if(surface.contains(s.anchorNode) && surface.contains(s.focusNode))
      return [s.anchorNode,s.anchorOffset,s.focusNode,s.focusOffset]
  }
  function remember(){
    if(composition || surface.hidden || unavailable()) return
    const here=positions()
    if(!here || here.every((v,i)=>v===placed?.[i])) return
    const [a,x,b,y]=here,start=offset(a,x),end=offset(b,y)
    placed=here
    pending=lastEdit=''
    draft.setSelectionRange(Math.min(start,end),Math.max(start,end),start>end?'backward':'forward')
    current=snapshot(draft)
    tools()
  }
  function restore(scroll=true){
    if(!active()) return
    const {start,end,dir}=current,back=dir==='backward'
    getSelection().setBaseAndExtent(...endpoint(back?end:start),...endpoint(back?start:end))
    placed=positions()
    if(scroll){
      const r=getSelection().getRangeAt(0).cloneRange()
      r.collapse(back)
      const box=r.getBoundingClientRect(),view=surface.getBoundingClientRect()
      if(!box.height) lines.find(l=>l.end>=(back?start:end))?.line.scrollIntoView({block:'nearest'})
      else if(box.bottom>view.bottom-10) surface.scrollTop+=box.bottom-view.bottom+14
      else if(box.top<view.top+10) surface.scrollTop+=box.top-view.top-14
    }
  }
  function focus(options){
    if(surface.hidden) return draft.focus(options)
    surface.focus(options)
    restore()
  }
  function record(group=''){
    const now=Date.now()
    if(!group || group!==lastEdit || now-lastAt>850){
      past.push(current)
      if(past.length>80) past.shift()
    }
    future.length=0
    lastEdit=group
    lastAt=now
  }
  function sync(){
    if(events.signal.aborted || composition) return
    const next=snapshot(draft)
    if(next.text===current.text) return
    record()
    current=next
    pending=''
    if(!surface.hidden){paint();restore()}
    else tools()
  }
  function apply(text,start,end=start,dir='forward',group=''){
    if(text.length>draft.maxLength){
      announce('Open Review a transcript below to paste longer text. Notes hold up to 5,000 characters.',true)
      return
    }
    if(text!==current.text && group!=='history') record(group)
    pending=''
    draft.value=text
    draft.setSelectionRange(start,end,dir)
    current=snapshot(draft)
    if(!surface.hidden) paint()
    else tools()
    draft.dispatchEvent(new Event('input',{bubbles:true}))
    focus()
  }
  function history(redo){
    const move=(redo?future:past).pop()
    if(!move) return
    ;(redo?past:future).push(current)
    lastEdit=''
    apply(move.text,move.start,move.end,move.dir,'history')
  }
  function replace(value,group='',{text,start,end}=current){
    const token=mark[pending]||''
    if(start===end && !value) return
    if(!value){
      for(const m of marks.toReversed()){
        if(start<=m.left && end>=m.right){
          start=Math.min(start,m.left-m.size)
          end=Math.max(end,m.right+m.size)
        }
      }
    }
    value=value.replace(/\r\n?/g,'\n')
    const wrapped=token && value.trim() && !value.includes('\n')?token:''
    apply(text.slice(0,start)+wrapped+value+wrapped+text.slice(end),start+wrapped.length+value.length,undefined,'forward',group)
  }
  function erase(back){
    let {start,end,text}=current
    if(start!==end) return replace('')
    const line=lines.find(l=>l.end>=start)
    if(back && line.lead && start<=line.start)
      return apply(text.slice(0,line.offset)+text.slice(line.start),line.offset)
    for(const m of marks){
      if(back && start===m.right+m.size) start=end=m.right
      if(!back && start===m.left-m.size) start=end=m.left
    }
    const segment=graphemes.segment(text).containing(back?start-1:end)
    if(segment) replace('',back?'back':'delete',{text,start:segment.index,end:segment.index+segment.segment.length})
  }
  function enter(){
    const {text,start,end}=current,line=lines.find(l=>l.end>=start)
    let lead=''
    if(start===end && ['task','bullet','quote'].includes(line.type)){
      if(line.end===line.start)
        return apply(text.slice(0,line.offset)+text.slice(line.start),line.offset)
      lead=line.lead.replace(/\[[xX]\]/,'[ ]').replace(/^([ \t]*)(\d{1,5})([.)])/,(_,pad,n,dot)=>pad+(Number(n)+1)+dot)
    }
    replace('\n'+lead)
  }
  function command(key){
    if(unavailable() || composition || buttons[key]?.disabled) return
    if(surface.hidden) current=snapshot(draft)
    else remember()
    if(key==='source'){
      surface.hidden=!surface.hidden
      draft.hidden=!surface.hidden
      pending=lastEdit=''
      if(surface.hidden) tools()
      else paint()
      focus()
      return
    }
    if(key==='undo'||key==='redo') return history(key==='redo')
    const {text,start,end,dir}=current
    const rows=lines.filter(l=>start===end?l.offset<=start && l.end>=start:l.offset<end && l.end>=start)
    if(rows.some(l=>l.type==='fence')) return announce('Code blocks stay unchanged.')
    if(mark[key]){
      if(rows.length!==1) return announce('Select text within one line to format it.')
      const token=mark[key],existing=enclosing(key)
      if(existing){
        const {left,right,size}=existing
        return apply(text.slice(0,left-size)+text.slice(left,right)+text.slice(right+size),start-size,end-size,dir)
      }
      if(start===end){
        pending=pending===key?'':key
        tools()
        focus()
        return
      }
      const raw=text.slice(start,end),word=raw.trim()
      if(!word || start<rows[0].start) return announce('Select the text of a line to format it.')
      const from=start+raw.indexOf(word),to=from+word.length
      return apply(text.slice(0,from)+token+word+token+text.slice(to),from+token.length,to+token.length,dir)
    }
    if(rows.some(l=>l.type==='task')) return announce('Use Markdown to edit the checklist markers.')
    const prefix=rows.every(l=>l.type===key)?'':({heading:'## ',bullet:'- ',quote:'> '})[key]
    let next=text,first=start,last=end
    for(const l of rows.toReversed()){
      next=next.slice(0,l.offset)+prefix+next.slice(l.start)
      first=first<l.offset?first:Math.max(first,l.start)-l.lead.length+prefix.length
      last=last<l.offset?last:Math.max(last,l.start)-l.lead.length+prefix.length
    }
    apply(next,first,last,dir)
  }

  // IME, spell corrections and native word deletions can mutate DOM before
  // an input event. Apply only the changed slice to the held Markdown.
  function reconcile(){
    const value=surface.innerText.replace(/\r\n?/g,'\n')
    if(value===rendered){paint();restore();return}
    let first=0,tail=0
    while(first<value.length && value[first]===rendered[first]) first++
    while(tail<Math.min(value.length,rendered.length)-first && value.at(-tail-1)===rendered.at(-tail-1)) tail++
    const old=current
    const sourceOffset=index=>{
      const part=parts.find(p=>p.visible+p.end-p.start>=index)
      return part?part.start+index-part.visible:old.text.length
    }
    const whole=first===0 && !tail
    replace(value.slice(first,value.length-tail),'',{text:old.text,start:whole?0:sourceOffset(first),end:whole?old.text.length:sourceOffset(rendered.length-tail)})
    if(current===old){paint();restore()}
  }
  on(document,'selectionchange',()=>{if(active()) remember()})
  for(const type of ['blur','pointerup','keyup']) on(surface,type,remember)
  on(draft,'select',()=>{if(surface.hidden) current=snapshot(draft)})
  on(surface,'paste',event=>{
    event.preventDefault()
    if(unavailable()||composition) return
    const plain=event.clipboardData?.getData('text/plain')
    if(!plain) return announce('Paste plain text into the note.')
    remember()
    replace(plain)
  })
  on(surface,'drop',event=>event.preventDefault())
  on(surface,'dragstart',event=>event.preventDefault())
  on(surface,'compositionstart',()=>{
    remember()
    composition=current
  })
  on(surface,'compositionend',event=>{
    if(!composition || unavailable()) return
    composition=null
    if(event.data){
      const old=current
      replace(event.data)
      if(current===old){paint();restore()}
    }else reconcile()
  })
  function before(event){
    if(unavailable()) return event.preventDefault()
    if(composition || event.isComposing) return
    if(!surface.hidden) remember()
    const {inputType:type,data}=event
    if(type==='historyUndo' || type==='historyRedo'){
      event.preventDefault()
      return history(type==='historyRedo')
    }
    if(surface.hidden || !event.cancelable) return
    if(type==='insertText' && data!=null){event.preventDefault();replace(data,'text')}
    else if(type==='insertParagraph' || type==='insertLineBreak'){event.preventDefault();enter()}
    else if(type==='deleteContentBackward' || type==='deleteContentForward'){event.preventDefault();erase(type.endsWith('Backward'))}
    else if(type==='deleteByCut'){event.preventDefault();replace('')}
    else if(type.startsWith('format') || type==='insertFromPaste' || type==='insertFromDrop') event.preventDefault()
  }
  on(surface,'input',event=>{
    event.stopPropagation()
    if(!composition && !event.isComposing && !unavailable()) reconcile()
  })
  for(const field of [surface,draft]){
    on(field,'beforeinput',before)
    on(field,'keydown',event=>{
      if(composition || event.isComposing || !(event.metaKey||event.ctrlKey) || event.altKey) return
      const key=event.key.toLowerCase()
      if(key==='a' && field===surface){
        event.preventDefault()
        draft.select()
        current=snapshot(draft)
        restore(false)
        return
      }
      const action=key==='z'?event.shiftKey?'redo':'undo':key==='y'?'redo':
        field===surface && (key==='b'?'bold':key==='i'?'italic':'')
      if(action){event.preventDefault();command(action)}
    })
  }
  paint()
  return {sync,focus,dispose(){
    events.abort()
    surface.replaceChildren()
    surface.remove()
    bar.remove()
    draft.hidden=false
    past.length=future.length=lines.length=marks.length=parts.length=0
    current=composition=placed=null
    rendered=''
  }}
}
