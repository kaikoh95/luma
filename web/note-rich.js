import {noteRows} from '/note-lines.js'

// The textarea is the document. The editable surface is a view of its literal
// Markdown, never a source of HTML for storage, generation or copy/paste.
const mark={bold:'**',italic:'*',code:'\x60'}
const controls=[
  ['heading','Heading','H'],['bold','Bold','B'],['italic','Italic','I'],
  ['code','Inline code','</>'],['bullet','Bulleted list','•'],['checklist','Insert checklist','☑'],['quote','Quote','❞'],
  ['undo','Undo','↶'],['redo','Redo','↷'],['source','Markdown','Markdown'],['workflow','Workflow','Workflow']
]
const node=(tag,cls)=>{
  const el=document.createElement(tag)
  if(cls) el.className=cls
  return el
}
const snapshot=field=>({text:field.value,start:field.selectionStart,end:field.selectionEnd,dir:field.selectionDirection})
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'})
let diagramModule
const diagramHeader='\x60\x60\x60luma-diagram'
const visibleText=line=>line.diagram?'\uFFFC':line.line.textContent
const spanSize=part=>part.diagram?1:part.end-part.start

function diagramEnd(rows,i){
  if(!rows[i].opensFence || rows[i].raw!==diagramHeader) return -1
  let stop=i+1
  while(stop<rows.length && !rows[stop].closesFence) stop++
  return rows[stop]?.raw==='\x60\x60\x60'?stop:-1
}
// Fit the visible drawing once without altering its canvas coordinates.
function fitDiagram(svg){
  requestAnimationFrame(()=>{
    if(!svg.isConnected || !svg.getClientRects().length) return
    const {x,y,width,height}=svg.getBBox()
    if(!width && !height) return
    const w=Math.max(310,width+48),h=Math.max(140,height+48)
    svg.setAttribute('viewBox',[x+(width-w)/2,y+(height-h)/2,w,h].join(' '))
  })
}

// The offsets in parts deliberately leave gaps for the original delimiters.
// Never simplify list markers, fenced code, spacing or pasted transcript lines.
function lineView({raw,offset,fenced},parts,marks,cell){
  const line=node(cell||'div','ne-line')
  line.dir='auto'
  let type='',lead=''
  if(!fenced && !cell){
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
  const start=offset+lead.length,end=offset+raw.length,first=parts.length
  inline(line,raw.slice(lead.length),start)
  if(!line.childNodes.length){
    line.append(node('br'))
    parts.push({node:line,start,end})
  }
  return {line,offset,start,end,type,lead,first:parts[first],last:parts.at(-1)}
}

// Only a rectangular pipe table with an explicit Markdown divider is a
// table. Leave code, escaped separators and ambiguous rows visible as text.
function tableView(rows,at,parts,marks){
  function split(row){
    if(!row || row.fenced || !/^[ \t]*\|.*\|[ \t]*$/.test(row.raw) || row.raw.includes('\\|')) return
    const edges=[]
    for(let i=0;i<row.raw.length;i++) if(row.raw[i]==='|') edges.push(i)
    return edges.slice(0,-1).map((edge,index)=>{
      const raw=row.raw.slice(edge+1,edges[index+1])
      const pad=raw.length>=2 && raw.startsWith(' ') && raw.endsWith(' ')?1:0
      return {raw:raw.slice(pad,raw.length-pad),offset:row.offset+edge+1+pad,until:row.offset+edges[index+1]}
    })
  }
  const head=split(rows[at])
  if(!head?.length) return
  const divider=split(rows[at+1])
  if(divider?.length!==head.length || divider.some(c=>!/^:?-{3,}:?$/.test(c.raw.trim()))) return
  const records=[head]
  let next=at+2
  for(;next<rows.length;next++){
    const cols=split(rows[next])
    if(cols?.length!==head.length) break
    records.push(cols)
  }
  const wrap=node('div','ne-table-wrap'),table=node('table','ne-table')
  const header=table.createTHead(),body=table.createTBody()
  const last=rows[next-1]
  const block={wrap,at:rows[at].offset,end:last.offset+last.raw.length,next,width:head.length,cells:[]}
  wrap.append(table)
  table.setAttribute('aria-label','Note table')
  table.setAttribute('aria-description','Tab moves between cells and adds a row at the end. Escape continues below the table.')
  records.forEach((record,y)=>{
    const tr=(y?body:header).insertRow(),source=rows[at+(y?y+1:0)]
    record.forEach((field,x)=>{
      const cell=lineView(field,parts,marks,y?'td':'th')
      if(!y){
        cell.line.scope='col'
        if(!field.raw.trim()) cell.line.setAttribute('aria-label','Column '+(x+1))
      }
      const align=divider[x].raw.trim()
      if(align.endsWith(':')) cell.line.dataset.align=align.startsWith(':')?'center':'right'
      tr.append(cell.line)
      block.cells.push({...cell,block,index:block.cells.length,
        until:x===head.length-1?source.offset+source.raw.length:field.until})
    })
  })
  return block
}

// Use the same Markdown views as the editor, without mounting a draft,
// autosaving, or giving checklist and diagram items edit handlers.
export async function notePreview(surface,text){
  if(!diagramModule && text.includes(diagramHeader)){
    try{diagramModule=await import('/diagram.js')}catch{} // Show the original block offline.
  }
  if(!surface.isConnected) return
  const rows=Array.from(noteRows(text)),content=document.createDocumentFragment()
  for(let i=0;i<rows.length;){
    const stop=diagramModule?diagramEnd(rows,i):-1
    if(stop>=0){
      const svg=diagramModule.diagramPreview(text.slice(rows[i].offset,rows[stop].offset+3))
      if(svg){
        const drawing=node('div','ne-diagram')
        drawing.append(svg)
        content.append(drawing)
        fitDiagram(svg)
        i=stop+1
        continue
      }
    }
    const block=tableView(rows,i,[],[])
    if(block){
      block.wrap.firstElementChild.removeAttribute('aria-description')
      block.wrap.tabIndex=0
      content.append(block.wrap)
      i=block.next
      continue
    }
    const {line,type}=lineView(rows[i++],[],[])
    if(type==='task'){
      line.setAttribute('role','checkbox')
      line.setAttribute('aria-checked',line.dataset.checked)
      line.setAttribute('aria-disabled','true')
    }else if(type==='heading'){
      line.setAttribute('role','heading')
      line.setAttribute('aria-level',line.dataset.level)
    }
    content.append(line)
  }
  surface.replaceChildren(content)
}

export function noteRich(draft,{announce,blocked,insertChecklist,workflow}){
  const bar=node('div','ne-tools'),surface=node('div','ne-rich')
  const buttons={},past=[],future=[],events=new AbortController()
  const on=(el,type,fn)=>el.addEventListener(type,fn,{signal:events.signal})
  bar.setAttribute('role','group')
  bar.setAttribute('aria-label','Note formatting')
  for(const [key,label,symbol] of controls){
    if(key==='checklist' && typeof insertChecklist!=='function') continue
    if(key==='workflow' && !workflow) continue
    const button=buttons[key]=node('button')
    button.type='button'
    button.dataset.format=key
    button.textContent=symbol
    button.title=label
    if(key==='workflow') button.title='Choose a workflow for this selection or the full note'
    button.setAttribute('aria-label',label)
    const shortcut=({bold:'B',italic:'I',undo:'Z',redo:'Shift+Z'})[key]
    if(shortcut){
      button.setAttribute('aria-keyshortcuts','Control+'+shortcut+' Meta+'+shortcut)
      button.dataset.shortcut=shortcut.replace('Shift+','⇧')
    }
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
  let lines=[],marks=[],parts=[],tables=[],rendered='',composition,pending='',lastEdit='',lastAt=0
  let current=snapshot(draft),placed,loading,editing=false
  let diagrams=[]
  const unavailable=()=>events.signal.aborted || blocked()
  const active=()=>!surface.hidden && document.activeElement===surface
  const enclosing=(kind,{start,end}=current)=>marks.find(m=>m.kind===kind && m.left<=start && m.right>=end)
  function tools(){
    const line=rowAt(current.start)
    if(tables.length){
      surface.querySelector('.ne-cell-active')?.classList.remove('ne-cell-active')
      if(line?.block && line===rowAt(current.end)) line.line.classList.add('ne-cell-active')
    }
    for(const [key,button] of Object.entries(buttons)){
      if(key==='undo' || key==='redo') button.disabled=!(key==='undo'?past:future).length
      else if(key==='checklist' || key==='workflow') continue
      else{
        button.disabled=surface.hidden && key!=='source'
        const pressed=key==='source'?surface.hidden:!surface.hidden &&
          (pending===key || !!enclosing(key) || line?.type===key)
        button.setAttribute('aria-pressed',String(pressed))
      }
    }
  }
  // The SVG is presentation only. In the visual text model the entire
  // fenced source occupies one object replacement character. Browser text
  // reconciliation, selection and undo never read SVG labels as note text.
  function diagramView(rows,i,previous){
    const first=rows[i],stop=diagramEnd(rows,i)
    if(stop<0) return
    if(!diagramModule){
      if(!loading) loading=import('/diagram.js').then(module=>{
        diagramModule=module
        if(!unavailable() && !surface.hidden && !composition && !editing){paint();restore(false)}
      },()=>{if(!unavailable()) announce('Diagram preview unavailable. The Markdown is unchanged.',true)})
      return
    }
    const start=first.offset,end=rows[stop].offset+3
    const block=current.text.slice(start,end)
    // Typing near a drawing should not parse or rebuild its SVG on every key.
    const line=previous?.source===block?previous.line:node('div','ne-line')
    let button=line.firstElementChild
    if(!button){
      let svg
      try{svg=diagramModule.diagramPreview(block)}catch{return}
      if(!svg) return
      button=node('button','ne-diagram')
      line.dataset.block='diagram'
      button.type='button'
      button.contentEditable='false'
      button.setAttribute('aria-label','Edit diagram')
      button.setAttribute('aria-description',svg.getAttribute('aria-label')+' Enter to edit. Delete removes the diagram.')
      const caption=node('span')
      caption.textContent='Edit diagram'
      button.append(svg,caption)
      line.append(button)
      fitDiagram(svg)
    }
    const part={node:line,start,end,diagram:true}
    parts.push(part)
    const row={line,source:block,offset:start,start,end,first:part,last:part,type:'diagram',diagram:true,next:stop+1}
    button.onclick=()=>diagram({text:current.text,start,end},block)
    button.onkeydown=event=>{
      if(!['Backspace','Delete'].includes(event.key) || event.metaKey || event.ctrlKey || event.isComposing) return
      event.preventDefault()
      if(!unavailable() && !editing) removeDiagram(row)
    }
    return row
  }
  async function diagram({text,start,end},block=''){
    if(unavailable() || editing || composition || draft.value!==text) return
    if(!block && !surface.hidden && rowAt(start)?.block)
      return announce('Move outside the table to insert a diagram.',true)
    const before=!block && start && text[start-1]!=='\n'?'\n':''
    const after=!block && text[end]!=='\n'?'\n':''
    const maxLength=draft.maxLength-(text.length-end+start)-before.length-after.length
    if(maxLength<1) return announce('Shorten the note to make room for a diagram.',true)
    editing=true
    const signal=events.signal
    try{
      diagramModule??=await import('/diagram.js')
      if(unavailable() || draft.value!==text) return
      const next=await diagramModule.editDiagram({block,maxLength,signal})
      if(unavailable() || signal.aborted) return
      if(draft.value!==text) return announce('The note changed. Reopen the diagram to edit the latest version.',true)
      if(next===null || next===block) return
      if(typeof next!=='string' || next.length>maxLength || !diagramModule.diagramPreview(next))
        return announce('Couldn’t insert this diagram. The note is unchanged.',true)
      const caret=start+before.length+next.length+(text[end]==='\n'||after?1:0)
      if(replaceRange(start,end,before+next+after,caret)) announce(block?'Diagram updated.':'Diagram inserted.')
    }catch{
      if(!unavailable()) announce('Couldn’t open the diagram editor. Your note is unchanged.',true)
    }finally{
      editing=false
      if(!unavailable() && draft.value===text) focus({preventScroll:true})
    }
  }
  function removeDiagram(line){
    const {text}=current
    const next=text[line.end]==='\n'
    const start=!next && line.start>0?line.start-1:line.start
    apply(text.slice(0,start)+text.slice(line.end+(next?1:0)),start)
  }
  function paint(){
    const previous=diagrams
    parts=[];marks=[];lines=[];tables=[];diagrams=[]
    const rows=Array.from(noteRows(current.text)),nodes=[]
    for(let i=0;i<rows.length;){
      const diagram=diagramView(rows,i,previous[diagrams.length])
      if(diagram){
        lines.push(diagram)
        diagrams.push(diagram)
        nodes.push(diagram.line)
        i=diagram.next
        continue
      }
      const block=tableView(rows,i,parts,marks)
      if(block){
        lines.push(...block.cells)
        tables.push(block)
        nodes.push(block.wrap)
        i=block.next
      }else{
        const entry=lineView(rows[i++],parts,marks)
        lines.push(entry)
        nodes.push(entry.line)
      }
    }
    surface.replaceChildren(...nodes)
    surface.toggleAttribute('data-empty',!current.text)
    rendered=lines.map(visibleText).join('\n')
    // Switching back from Markdown can leave a caret inside the source
    // of an atomic block. Snap it to an edge before accepting edits.
    if(diagrams.length){
      const boundary=(at,end)=>{
        const item=diagrams.find(d=>d.start<at && at<d.end)
        return item?(end?item.end:item.start):at
      }
      const start=boundary(current.start,current.start===current.end),end=boundary(current.end,true)
      if(start!==current.start || end!==current.end){
        draft.setSelectionRange(start,end,current.dir)
        current=snapshot(draft)
      }
    }
    // Capture both coordinate systems before a native edit can detach the
    // affected nodes. Line breaks remain one UTF-16 unit in both views.
    let line,visible=-1
    for(const part of parts){
      const row=part.node.nodeType===3?part.node.parentNode.closest('.ne-line'):part.node
      if(line!==row){visible++;line=row}
      part.visible=visible
      visible+=spanSize(part)
    }
    placed=null
    tools()
  }
  function sourcePart(pos){
    const row=rowAt(pos)
    if(pos>=row.end) return row.last
    return parts.find(p=>p.end>=pos)||parts.at(-1)
  }
  function endpoint(pos){
    const part=sourcePart(pos)
    return [part.node,part.diagram?Number(pos>part.start):Math.max(0,Math.min(pos,part.end)-part.start)]
  }
  function offset(el,pos){
    if(el===surface){
      const child=surface.childNodes[pos]
      if(!child) return current.text.length
      const entry=lines.find(l=>child.contains(l.line))
      if(!entry) return current.start
      return getSelection().isCollapsed?entry.first.start:entry.block?.at??entry.offset
    }
    if(el.nodeName==='BR') return offset(el.parentNode,0)
    const part=parts.find(p=>p.node===el)
    if(part) return part.diagram?(pos?part.end:part.start):Math.min(part.end,part.start+pos)
    const diagram=diagrams.find(d=>d.line.contains(el))
    if(diagram) return pos?diagram.end:diagram.start
    const inside=parts.filter(p=>el.contains(p.node))
    const next=el.childNodes[pos]
    return (next && inside.find(p=>next.contains(p.node))?.start)??inside.at(-1)?.end??0
  }
  // A single visual boundary may represent a closing marker, an opening
  // marker or both. Delete only visible graphemes, never the hidden syntax.
  function visibleOffset(pos){
    const part=sourcePart(pos)
    return part.visible+(part.diagram?Number(pos>part.start):Math.max(0,Math.min(pos,part.end)-part.start))
  }
  function sourceOffset(index,right=false){
    const part=parts.find(p=>p.visible+spanSize(p)>=index+(right?1:0))
    if(part?.diagram) return index>part.visible?part.end:part.start
    return part?part.start+Math.max(0,index-part.visible):current.text.length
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
      const row=rowAt(back?start:end)
      if(row.block || !box.height) row.line.scrollIntoView({block:'nearest',inline:'nearest'})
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
      return false
    }
    if(text!==current.text && group!=='history') record(group==='paste'?'':group)
    pending=''
    draft.value=text
    draft.setSelectionRange(start,end,dir)
    current=snapshot(draft)
    if(!surface.hidden) paint()
    else tools()
    restore(false)
    draft.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:group==='paste'?'insertFromPaste':''}))
    focus()
    return true
  }
  // Editor commands operate on UTF-16 Markdown ranges. A replacement and
  // its final selection form a single undo step in either editing mode.
  function selection(){
    if(unavailable() || composition) return
    if(surface.hidden) current=snapshot(draft)
    else if(active() && placed) remember()
    return {...current}
  }
  function replaceRange(start,end,value,anchor,head){
    const state=selection()
    if(!state || typeof value!=='string' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start<0 || end<start || end>state.text.length) return false
    value=value.replace(/\r\n?/g,'\n')
    if(!surface.hidden && tables.some(t=>t.at<start && start<t.end && end<=t.end) && /[|\n]/.test(value)){
      announce('Switch to Markdown before changing the table structure.',true)
      return false
    }
    const text=state.text.slice(0,start)+value+state.text.slice(end)
    anchor??=start+value.length
    head??=anchor
    if(![anchor,head].every(n=>Number.isSafeInteger(n) && n>=0 && n<=text.length)) return false
    return apply(text,Math.min(anchor,head),Math.max(anchor,head),anchor>head?'backward':'forward')
  }
  function history(redo){
    const move=(redo?future:past).pop()
    if(!move) return
    ;(redo?past:future).push(current)
    lastEdit=''
    apply(move.text,move.start,move.end,move.dir,'history')
  }
  function rowAt(pos){
    return lines.find(l=>(l.until??l.end)>=pos)||lines.at(-1)
  }
  const inCell=(pos,cell)=>Math.max(cell.start,Math.min(cell.end,pos))
  function moveTo(pos,edge=pos){
    pending=lastEdit=''
    draft.setSelectionRange(pos,edge)
    current=snapshot(draft)
    tools()
    restore()
  }
  function nextCell(cell,back=false,vertical=false){
    const {block,index}=cell
    const next=block.cells[index+(back?-1:vertical?block.width:1)]
    if(next) return moveTo(next.start,next.end)
    if(back) return
    if(vertical && emptyLastRow(block)) return exitTable(block)
    const row='\n|'+'  |'.repeat(block.width)
    const at=block.end+3+(vertical?index%block.width*3:0)
    replaceRange(block.end,block.end,row,at)
  }
  function emptyLastRow(block){
    return block.cells.length>block.width && block.cells.slice(-block.width).every(c=>c.start===c.end)
  }
  function exitTable(block){
    if(block.end===current.text.length) return replaceRange(block.end,block.end,'\n')
    moveTo(rowAt(block.end+1).start)
  }
  function tableBoundary(cell,back){
    const {block,index}=cell,before=block.cells[index-1]
    if(back && index===block.cells.length-block.width && emptyLastRow(block))
      return replaceRange(current.text.lastIndexOf('\n',cell.offset),block.end,'',before.end)
    const neighbor=lines[lines.indexOf(cell)+(back?-1:1)]
    if(neighbor) moveTo(back?neighbor.end:neighbor.start)
  }
  function replace(value,group='',{text,start,end}=current){
    const cell=rowAt(start)
    if(cell.diagram && start===end && value){
      value=value.replace(/\r\n?/g,'\n')
      const first=start===cell.start
      const addition=first?value+(value.endsWith('\n')?'':'\n'):(value.startsWith('\n')?'':'\n')+value
      return apply(text.slice(0,start)+addition+text.slice(end),start+(first?value.length:addition.length))
    }
    if(tables.length && !(start===0 && end===text.length) &&
        (cell.block || rowAt(end).block || tables.some(t=>t.at>start && t.end<end))){
      if(!cell.block || cell!==rowAt(end) || /[|\n\r]/.test(value)){
        announce('Edit one cell at a time. Switch to Markdown to change the table structure.',true)
        return
      }
      start=inCell(start,cell)
      end=inCell(end,cell)
    }
    const token=mark[pending]||''
    if(start===end && !value) return
    value=value.replace(/\r\n?/g,'\n')
    const split=value.includes('\n')
    // Keep marks balanced when a selection crosses a span, or when a line
    // break splits it. Empty wrappers disappear with their last character.
    let close='',open=''
    for(const m of marks.toReversed()){
      const left=start>=m.left && start<=m.right,right=end>=m.left && end<=m.right
      if(left && right && !split){
        // A space next to a closing or opening delimiter belongs outside
        // the mark. Otherwise the next paint would expose the delimiters.
        const edgeSpace=value?!value.trim() && (start===m.left || end===m.right):
          (start===m.left && /[ \t]/.test(text[end])) || (end===m.right && /[ \t]/.test(text[start-1]))
        if(!edgeSpace && (value || start>m.left || end<m.right)) continue
      }
      if(!left && !right) continue
      const delimiter=text.slice(m.left-m.size,m.left)
      if(left){
        if(start===m.left) start-=m.size
        else close+=delimiter
      }
      if(right){
        if(end===m.right) end+=m.size
        else open=delimiter+open
      }
    }
    let before=text.slice(0,start),after=text.slice(end)
    if(close) before=before.replace(/[ \t]*$/,space=>close+space)
    if(open) after=after.replace(/^[ \t]*/,space=>space+open)
    const wrapped=token && value.trim() && !split?token:''
    apply(before+wrapped+value+wrapped+after,before.length+wrapped.length+value.length,undefined,'forward',group)
  }
  function unwrap(line){
    const {text}=current
    apply(text.slice(0,line.offset)+text.slice(line.start),line.offset)
  }
  function erase(back){
    const {start,end,text}=current
    if(start!==end) return replace('')
    const line=rowAt(start),index=lines.indexOf(line)
    if(line.diagram && start===(back?line.end:line.start)) return removeDiagram(line)
    if(line.block && (back?start<=line.first.start:start>=line.last.end)) return tableBoundary(line,back)
    if(line.lead && (line.start===line.end || (back && start<=line.first.start))) return unwrap(line)
    const at=visibleOffset(start)-(back?1:0)
    const segment=graphemes.segment(rendered).containing(at)
    if(!segment) return
    if(segment.segment==='\n'){
      // The separator and any prefix of the joined line are invisible.
      // Leave the first visible character, including its marks, untouched.
      const neighbor=lines[index+(back?-1:1)]
      if(neighbor?.diagram) return removeDiagram(neighbor)
      if(line.diagram || neighbor?.block) return moveTo(back?neighbor.end:neighbor.start)
      const next=lines[back?index:index+1]
      if(next?.offset) apply(text.slice(0,next.offset-1)+text.slice(next.start),next.offset-1)
      return
    }
    replace('',back?'back':'delete',{text,start:sourceOffset(segment.index,true),
      end:sourceOffset(segment.index+segment.segment.length)})
  }
  function enter(){
    const {start,end}=current,line=rowAt(start)
    if(line.block && line===rowAt(end)) return nextCell(line,false,true)
    let lead=''
    if(start===end && line.lead){
      if(line.end===line.start) return unwrap(line)
      if(['task','bullet','quote'].includes(line.type))
        lead=line.lead.replace(/\[[xX]\]/,'[ ]').replace(/^([ \t]*)(\d{1,5})([.)])/,(_,pad,n,dot)=>pad+(Number(n)+1)+dot)
    }
    replace('\n'+lead)
  }
  function command(key){
    if(unavailable() || composition || buttons[key]?.disabled) return
    if(surface.hidden) current=snapshot(draft)
    else remember()
    if(!surface.hidden && ['heading','bullet','quote','checklist'].includes(key) &&
        tables.some(t=>current.start<=t.end && current.end>=t.at)) return announce('Use Markdown to change table rows.')
    if(key==='checklist') return insertChecklist()
    if(key==='workflow') return workflow()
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
    if(rows.some(l=>l.diagram)) return announce('Open the diagram to edit it.')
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
    if(diagrams.length && !lines.every(l=>l.line.isConnected)){paint();restore();return}
    const value=(diagrams.length || tables.length) && lines.every(l=>l.line.isConnected)?
      lines.map(visibleText).join('\n'):surface.innerText.replace(/\r\n?/g,'\n')
    if(value===rendered){paint();restore();return}
    let first=0,tail=0
    while(first<value.length && value[first]===rendered[first]) first++
    while(tail<Math.min(value.length,rendered.length)-first && value.at(-tail-1)===rendered.at(-tail-1)) tail++
    const old=current
    const whole=first===0 && !tail
    replace(value.slice(first,value.length-tail),'',{text:old.text,start:whole?0:sourceOffset(first),end:whole?old.text.length:sourceOffset(rendered.length-tail)})
    if(current===old){paint();restore()}
  }
  on(document,'selectionchange',()=>{if(active()) remember()})
  for(const type of ['blur','pointerup','keyup']) on(surface,type,remember)
  on(draft,'select',()=>{if(surface.hidden) current=snapshot(draft)})
  for(const type of ['copy','cut']) on(surface,type,event=>{
    if(!diagrams.length || !event.clipboardData || unavailable() || composition) return
    remember()
    const {text,start,end}=current
    if(!diagrams.some(d=>d.start<end && d.end>start)) return
    event.preventDefault()
    event.clipboardData.setData('text/plain',text.slice(start,end))
    if(type==='cut') replace('')
  })
  on(surface,'paste',event=>{
    event.preventDefault()
    if(unavailable()||composition) return
    const plain=event.clipboardData?.getData('text/plain')
    if(!plain) return announce('Paste plain text into the note.')
    remember()
    replace(plain,'paste')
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
    if(event.defaultPrevented) return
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
    // A click can land on any nested editor span. Keep focus on the
    // contenteditable host for typing and restore keyboard indication on blur.
    on(field,'pointerdown',()=>field.toggleAttribute('data-quiet-focus',true))
    on(field,'blur',()=>field.removeAttribute('data-quiet-focus'))
    on(field,'beforeinput',before)
    on(field,'keydown',event=>{
      if(event.defaultPrevented || composition || event.isComposing || event.keyCode===229 || event.altKey) return
      if(!(event.metaKey||event.ctrlKey)){
        if(field===surface && (event.key==='Tab'||event.key==='Escape') && !unavailable()){
          remember()
          const cell=rowAt(current.start)
          if(cell.block && cell===rowAt(current.end) && !(event.key==='Tab' && event.shiftKey && cell.index===0)){
            event.preventDefault()
            event.stopPropagation()
            if(event.key==='Escape') exitTable(cell.block)
            else nextCell(cell,event.shiftKey)
            return
          }
        }
        // A visually empty block has only a BR. At the start of a document
        // some engines skip beforeinput entirely because no text precedes it.
        if(field===surface && !event.shiftKey && (event.key==='Backspace' || event.key==='Delete')){
          event.preventDefault()
          if(unavailable()) return
          remember()
          erase(event.key==='Backspace')
        }
        return
      }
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
  return {sync,focus,selection,replaceRange,diagram,surface,dispose(){
    events.abort()
    surface.replaceChildren()
    surface.remove()
    bar.remove()
    draft.hidden=false
    past.length=future.length=lines.length=marks.length=parts.length=tables.length=diagrams.length=0
    current=composition=placed=null
    rendered=''
  }}
}
