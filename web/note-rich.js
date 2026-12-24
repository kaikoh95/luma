import {inspectReference,referenceMarker,referenceLabel,universeReference,universeReferenceHref} from '/workflows.js'
import {positionOf,anchorAt,units,indexBlocks,reindex} from './note-blocks.js'
import {fromClipboard,toClipboard} from './note-clipboard.js'
import {fitsNoteDocument,longNoteSource,noteDocumentBytes,noteDocumentMessage,noteRows,noteWireBytes} from '/note-lines.js'

// The draft is the document. The editable surface is a view of its literal
// Markdown, never a source of HTML for storage, generation or copy/paste.
const mark={bold:'**',italic:'*',underline:'<u>',code:'\x60'}
const controls=[
  ['bold','Bold','B'],['italic','Italic','I'],['underline','Underline','U'],['link','Link',''],['attach','Attach files',''],
  ['code','Inline code','</>'],['fence','Code block',''],['bullet','Bulleted list','•'],['checklist','Insert checklist','☑'],['quote','Quote','❞'],
  ['undo','Undo','↶'],['redo','Redo','↷'],['source','Markdown','Markdown'],['workflow','Workflow','Workflow']
]
const node=(tag,cls)=>{
  const el=document.createElement(tag)
  if(cls) el.className=cls
  return el
}
const snapshot=field=>({text:field.value,start:field.selectionStart,end:field.selectionEnd,dir:field.selectionDirection})
// Browsers build an internal line tree even for a hidden textarea. Keep the
// draft API used by autosave, commands and attachments while rich editing a
// large document. Restore the native field before it receives focus or input.
export function bufferDraft(field){
  if(Object.hasOwn(field,'value')) return
  const initial=snapshot(field)
  const range=(start,end,dir='none')=>{
    field.selectionEnd=Math.max(0,Math.min(field.value.length,end))
    field.selectionStart=Math.max(0,Math.min(start,field.selectionEnd))
    field.selectionDirection=dir
  }
  const properties={value:initial.text,selectionStart:initial.start,selectionEnd:initial.end,
    selectionDirection:initial.dir,setSelectionRange:range,
    setRangeText(text,start,end,mode){
      field.value=field.value.slice(0,start)+text+field.value.slice(end)
      const at=start+text.length
      range(mode==='end'?at:start,at)
    }}
  for(const [name,value] of Object.entries(properties))
    Object.defineProperty(field,name,{configurable:true,writable:true,value})
  return (restore=true)=>{
    const state=snapshot(field)
    for(const name of Object.keys(properties)) delete field[name]
    if(restore){
      field.value=state.text
      field.setSelectionRange(state.start,state.end,state.dir)
    }
  }
}
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'})
let diagramModule
const diagramHeader='\x60\x60\x60luma-diagram'
function visibleText({diagram,line}){
  if(diagram) return '\uFFFC'
  if(!line.querySelector('[data-note-reference]')) return line.textContent
  function text(node){
    if(node.nodeType===3) return node.data
    if(node.hasAttribute('data-note-reference')) return '\uFFFC'
    return Array.from(node.childNodes,text).join('')
  }
  return text(line)
}
const spanSize=part=>part.atomic || part.diagram?1:part.end-part.start
const sameRow=(a,b)=>a.raw===b.raw && a.fenced===b.fenced && a.opensFence===b.opensFence && a.closesFence===b.closesFence

function lowerBound(items,value,key){
  let first=0,last=items.length
  while(first<last){
    const middle=(first+last)>>>1
    if(key(items[middle])<value) first=middle+1
    else last=middle
  }
  return items[first]
}

function diagramEnd(rows,i){
  if(!rows[i].opensFence || rows[i].raw!==diagramHeader) return -1
  let stop=i+1
  while(stop<rows.length && !rows[stop].closesFence) stop++
  return rows[stop]?.raw==='\x60\x60\x60'?stop:-1
}
const lineBreak=/\r\n?|\n/g
function commonEnds(a,b){
  const most=Math.min(a.length,b.length)
  let head=0,tail=0
  while(head+4096<=most && a.slice(head,head+4096)===b.slice(head,head+4096)) head+=4096
  while(head<most && a[head]===b[head]) head++
  while(tail+4096<=most-head && a.slice(a.length-tail-4096,a.length-tail)===b.slice(b.length-tail-4096,b.length-tail)) tail+=4096
  while(tail<most-head && a[a.length-1-tail]===b[b.length-1-tail]) tail++
  // A surrogate pair is counted whole, so it never stands half in the changed span.
  while(head && /[\ud800-\udbff]/.test(a[head-1])) head--
  while(tail && /[\udc00-\udfff]/.test(a[a.length-tail])) tail--
  return [head,tail]
}

// The byte count and the rows of a note, kept by each change and not made
// again from the whole text.
export function keptNote(first){
  let text=first,bytes=noteWireBytes(first),rows=Array.from(noteRows(first))
  // The rows of `next`: those before the change and behind it are the old ones.
  function reparse(next,head,tail){
    let low=0,high=rows.length
    while(low<high){
      const middle=(low+high)>>>1
      if(rows[middle].offset<=head) low=middle+1
      else high=middle
    }
    let from=Math.max(0,low-2)
    while(from && rows[from].fenced && !rows[from].opensFence) from--
    const start=rows[from].offset,changed=next.length-tail,delta=next.length-text.length
    let reach=changed+200
    for(;;){
      lineBreak.lastIndex=reach
      const found=reach<next.length?lineBreak.exec(next):null
      const to=found?found.index+found[0].length:next.length
      const fresh=Array.from(noteRows(next.slice(start,to)))
      if(to<next.length) fresh.pop()
      for(const row of fresh){
        row.line+=from
        row.offset+=start
        if(row.task) row.task.index+=start
      }
      let old=from
      for(let i=0;i<fresh.length;i++){
        const row=fresh[i]
        if(row.offset<changed+2 || row.fenced && !row.opensFence) continue
        while(old<rows.length && rows[old].offset<row.offset-delta) old++
        const same=rows[old]
        if(same?.offset!==row.offset-delta || same.fenced && !same.opensFence) continue
        const moved=from+i-old,rest=rows.slice(old)
        if(delta || moved) for(const kept of rest){
          kept.offset+=delta
          kept.line+=moved
          if(kept.task) kept.task.index+=delta
        }
        return rows.slice(0,from).concat(fresh.slice(0,i),rest)
      }
      if(to===next.length) return rows.slice(0,from).concat(fresh)
      reach=to+(to-start)
    }
  }
  return {
    get text(){return text},
    get bytes(){return bytes},
    get rows(){return rows},
    // False where the change would pass the limit. Nothing is then changed.
    change(next,limit){
      if(next===text) return true
      const [head,tail]=commonEnds(text,next)
      const size=value=>noteWireBytes(value.slice(head,value.length-tail))-2
      const count=bytes-size(text)+size(next)
      if(limit && count>limit) return false
      rows=reparse(next,head,tail)
      text=next
      bytes=count
      return true
    }
  }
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
function webLink(value){
  // Typed and imported Markdown follow the same rules. Only preview links
  // navigate, so selecting a label in the editor never leaves the note.
  if(!/^https?:\/\/[^/?#]/i.test(value) || /[\s\\<>"|\p{Cc}\p{Cf}]/u.test(value)) return
  try{
    const url=new URL(value)
    if(url.hostname && !url.username && !url.password) return value.replaceAll('(','%28').replaceAll(')','%29')
  }catch{}
}
function lineView({raw,offset,fenced,opensFence,closesFence},parts,marks,cell){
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
        line.setAttribute('role','heading')
        line.setAttribute('aria-level',line.dataset.level)
      }else if(bullet){
        type='bullet'
        line.dataset.marker=bullet.length>1?bullet:'•'
      }else type='quote'
      if(indent) line.dataset.indent=''
    }
  }
  if(fenced){
    type='fence'
    if(opensFence || closesFence) line.dataset.fence=opensFence?'open':'close'
  }
  if(type) line.dataset.block=type
  function plain(parent,value,start){
    if(!value) return
    function append(target,text,at){
      if(!text) return
      const fragment=document.createTextNode(text)
      parts.push({node:fragment,start:at,end:at+text.length})
      target.append(fragment)
    }
    let cursor=0
    if(!fenced && parent.tagName!=='A' && parent.tagName!=='CODE'){
      const references=[...value.matchAll(universeReference),...value.matchAll(referenceMarker)].sort((a,b)=>a.index-b.index)
      for(const match of references){
        if(match.index<cursor) continue
        const id=match[0].startsWith('@Universe[')?match[1]:undefined
        append(parent,value.slice(cursor,match.index),start+cursor)
        const reference=node(id && !marks?'a':'span','ne-reference')
        reference.textContent=referenceLabel(match)
        if(id && !marks) reference.href=universeReferenceHref(match)
        else{
          reference.tabIndex=0
          reference.setAttribute('role','button')
          reference.onclick=event=>{
            event.preventDefault()
            event.stopPropagation()
            inspectReference(match,reference.closest('.ne-rich')?.referenceSource)
          }
          reference.onkeydown=event=>{
            if(event.key==='Enter' || event.key===' '){event.preventDefault();event.stopPropagation();reference.click()}
          }
        }
        if(marks){
          reference.contentEditable='false'
          reference.dataset.noteReference=''
          parts.push({node:reference,start:start+match.index,end:start+match.index+match[0].length,atomic:true})
        }
        parent.append(reference)
        cursor=match.index+match[0].length
      }
    }
    append(parent,value.slice(cursor),start+cursor)
  }
  function inline(parent,value,at,depth=0){
    if(fenced || depth>=3) return plain(parent,value,at)
    const syntax=/(?<!\\)(?:\[([^\[\]]+)\]\((https?:\/\/[^()\s]+)\)|<u>(?!\s)(.+?)(?<!\s)<\/u>|(\x60{1,2}|\*\*|~~|(?<!\*)\*(?!\*)|(?<![\p{L}\p{N}])_)(?!\s)(.+?)(?<!\s)\4(?!\*))/giu
    let last=0
    for(const match of value.matchAll(syntax)){
      const [full,label,address,underlined,token,content]=match,start=match.index
      if(token==='_' && /[\p{L}\p{N}]/u.test(value[start+full.length]||'')) continue
      if(address && (!webLink(address) || !label.trim())) continue
      plain(parent,value.slice(last,start),at+last)
      const kind=address?'link':underlined?'underline':token==='**'?'bold':token==='~~'?'strike':
        token.startsWith(mark.code)?'code':'italic'
      const span=node(({bold:'strong',italic:'em',strike:'s',code:'code',underline:'u',link:marks?'span':'a'})[kind])
      const body=label||underlined||content
      const left=at+start+(token?.length??(address?1:3)),right=left+body.length
      const open=full.slice(0,left-at-start),close=full.slice(right-at-start)
      marks?.push({kind,left,right,open,close,address})
      if(address){
        span.className='ne-link'
        span.title=address
        if(!marks) Object.assign(span,{href:address,target:'_blank',rel:'noopener noreferrer'})
      }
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

// A drawing occupies one block in the list regardless of its source length.
export function longNotePreview(text){
  if(!text.includes(diagramHeader)) return text.length>520 || text.split(/\r\n?|\n/,9).length>8
  const rows=Array.from(noteRows(text))
  let size=0,count=0
  for(let i=0;i<rows.length;i++){
    const stop=diagramEnd(rows,i)
    if(stop>=0) i=stop
    else size+=rows[i].raw.length
    if(++count>8 || size>520) return true
  }
  return false
}

// Lay out text and task controls synchronously so focus can be restored by
// line on refresh. Only the diagram thumbnails need another module.
export async function notePreview(surface,text,{card=false,compact=false,task,anchors}={}){
  const rows=Array.from(noteRows(text)),content=document.createDocumentFragment(),drawings=[]
  let limit=compact?8:Infinity
  for(let i=0;i<rows.length && i<limit;){
    if(anchors) anchors.push(rows[i].offset)
    const stop=diagramEnd(rows,i)
    if(stop>=0){
      const drawing=node('div','ne-diagram')
      drawing.textContent='Diagram'
      drawings.push({drawing,block:text.slice(rows[i].offset,rows[stop].offset+3)})
      content.append(drawing)
      limit+=stop-i
      i=stop+1
      continue
    }
    if(rows[i].opensFence){
      let end=i+1
      while(end<rows.length && !rows[end].closesFence) end++
      if(end<rows.length){
        const pre=node('pre','ne-code-block'),code=node('code')
        code.textContent=rows.slice(i+1,Math.min(end,limit)).map(row=>row.raw).join('\n')
        pre.append(code)
        content.append(pre)
        i=end+1
        continue
      }
    }
    const block=tableView(rows,i,[],null)
    if(block){
      const table=block.wrap.firstElementChild
      table.removeAttribute('aria-description')
      if(compact && block.next>limit) while(table.rows.length>Math.max(1,limit-i-1)) table.deleteRow(-1)
      block.wrap.tabIndex=0
      content.append(block.wrap)
      i=block.next
      continue
    }
    const row=rows[i++]
    const {line,type}=lineView(row,[],null)
    if(type==='task'){
      if(task && row.task){
        content.append(task(row.line,row.task,line))
        continue
      }
      line.setAttribute('role','checkbox')
      line.setAttribute('aria-checked',line.dataset.checked)
      line.setAttribute('aria-disabled','true')
    }
    if(card && !type && row.line===0 && row.raw.length<=100 && rows.length>1) line.classList.add('nl-lead')
    content.append(line)
  }
  // Clicking a card (even on link text) should always open its reading
  // view, where links are active. Never nest a link in a checkbox label.
  if(card) for(const link of content.querySelectorAll('a')){
    const label=node('span','ne-link')
    label.append(...link.childNodes)
    link.replaceWith(label)
  }
  surface.replaceChildren(content)
  if(!drawings.length) return
  try{diagramModule??=await import('/diagram.js')}catch{return}
  for(const {drawing,block} of drawings){
    if(!surface.contains(drawing)) continue
    const svg=diagramModule.diagramPreview(block)
    if(svg){
      drawing.replaceChildren(card?svg:diagramModule.diagramReader(svg))
      if(svg) fitDiagram(svg)
    }else drawing.textContent='Diagram unavailable'
  }
}

// Calendar arithmetic stays at local noon. Moving across a clock change
// must never shift the day shown or insert the adjacent UTC date.
function dateDialog(){
  const dialog=node('dialog','ne-date-dialog'),nav=node('div','ne-date-nav')
  const heading=node('h3'),table=node('table'),week=table.createTHead().insertRow(),days=table.createTBody()
  const actions=node('div','ne-buttons')
  const format=options=>new Intl.DateTimeFormat(undefined,{calendar:'gregory',...options}).format
  const month=format({month:'long',year:'numeric'}),full=format({dateStyle:'full'}),medium=format({dateStyle:'medium'})
  const weekday=format({weekday:'short'}),longDay=format({weekday:'long'}),number=format({day:'numeric'})
  const locale=new Intl.Locale(new Intl.DateTimeFormat().resolvedOptions().locale)
  const first=(locale.getWeekInfo?.()||locale.weekInfo)?.firstDay%7||0
  const today=new Date()
  today.setHours(12,0,0,0)
  let cursor=today
  function button(label,action){
    const b=node('button','ne-btn')
    b.type='button'
    b.textContent=label
    b.onclick=action
    return b
  }
  const choose=value=>dialog.close(medium(value))
  const previous=button('',()=>shiftMonth(-1)),next=button('',()=>shiftMonth(1))
  previous.setAttribute('aria-label','Previous month')
  next.setAttribute('aria-label','Next month')
  heading.setAttribute('aria-live','polite')
  dialog.setAttribute('aria-label','Insert date')
  table.setAttribute('role','grid')
  table.setAttribute('aria-label','Calendar')
  table.setAttribute('aria-description','Arrow keys move by day or week. Page Up and Page Down change month. Enter inserts the date.')
  for(let i=0;i<7;i++){
    const date=new Date(2023,0,1+first+i),th=node('th')
    th.scope='col'
    th.textContent=weekday(date)
    th.setAttribute('aria-label',longDay(date))
    week.append(th)
  }
  nav.append(heading,previous,next)
  actions.append(button('Today',()=>choose(today)),button('Cancel',()=>dialog.close()))
  dialog.append(nav,table,actions)
  function draw(date,focus=false){
    cursor=date
    const y=date.getFullYear(),m=date.getMonth()
    const start=(new Date(y,m,1).getDay()-first+7)%7
    if(heading.textContent!==month(date)) heading.textContent=month(date)
    days.replaceChildren()
    for(let r=0;r<6;r++){
      const row=days.insertRow()
      for(let c=0;c<7;c++){
        const item=new Date(y,m,1+r*7+c-start,12)
        const day=button(number(item),()=>choose(item))
        day.setAttribute('aria-label',full(item))
        day.tabIndex=+item===+date?0:-1
        if(+item===+today) day.setAttribute('aria-current','date')
        if(item.getMonth()!==m) day.classList.add('ne-adjacent')
        row.insertCell().append(day)
      }
    }
    if(focus) days.querySelector('[tabindex="0"]').focus()
  }
  function shiftMonth(amount,focus=false){
    const year=cursor.getFullYear(),m=cursor.getMonth()+amount
    const last=new Date(year,m+1,0).getDate()
    draw(new Date(year,m,Math.min(cursor.getDate(),last),12),focus)
  }
  days.onkeydown=e=>{
    if(e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
    const index=(cursor.getDay()-first+7)%7
    const delta=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-index,End:6-index})[e.key]
    if(Number.isInteger(delta)){
      e.preventDefault()
      draw(new Date(cursor.getFullYear(),cursor.getMonth(),cursor.getDate()+delta,12),true)
    }else if(e.key==='PageUp' || e.key==='PageDown'){
      e.preventDefault()
      shiftMonth((e.key==='PageUp'?-1:1)*(e.shiftKey?12:1),true)
    }
  }
  draw(today)
  return dialog
}

export function noteRich(draft,{releaseDraft,announce,blocked,insertChecklist,workflow,devices,references,attach,askDiagram,blocks=false,workspace=null,files=()=>[],index=null,drawing}){
  const bar=node('div','ne-tools'),surface=node('div','ne-rich')
  surface.referenceSource=references
  const buttons={},past=[],future=[],events=new AbortController()
  const on=(el,type,fn)=>el.addEventListener(type,fn,{signal:events.signal})
  bar.setAttribute('role','group')
  bar.setAttribute('aria-label','Note formatting')
  const style=node('select')
  style.dataset.format='heading'
  style.setAttribute('aria-label','Heading')
  style.title='Paragraph or heading level'
  for(let level=0;level<=6;level++){
    const option=new Option(level?'Heading '+level:'Paragraph',String(level))
    option.setAttribute('aria-keyshortcuts','Control+Alt+'+level+' Meta+Alt+'+level)
    style.add(option)
  }
  bar.append(style)
  on(style,'change',()=>command('heading',Number(style.value)))
  for(const [key,label,symbol] of controls){
    if(key==='checklist' && typeof insertChecklist!=='function') continue
    if(key==='workflow' && !workflow || key==='attach' && !attach) continue
    const button=buttons[key]=node('button')
    button.type='button'
    button.dataset.format=key
    button.textContent=symbol
    if(key==='attach') button.dataset.neAttach=''
    if(key==='link' || key==='fence' || key==='attach'){
      const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
      svg.setAttribute('viewBox','0 0 24 24')
      svg.setAttribute('aria-hidden','true')
      path.setAttribute('d',key==='attach'?'m20 11-8.8 8.8a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 1 1-2.8-2.8l8.5-8.5':key==='link'?'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 1 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2':
        'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M9 9l-3 3 3 3m6-6 3 3-3 3')
      svg.append(path)
      button.append(svg)
    }
    button.title=label
    if(key==='workflow') button.title='Choose a workflow for this selection or the full note'
    button.setAttribute('aria-label',label)
    const shortcut=({bold:'B',italic:'I',underline:'U',link:'K',undo:'Z',redo:'Shift+Z'})[key]
    if(shortcut){
      button.setAttribute('aria-keyshortcuts','Control+'+shortcut+' Meta+'+shortcut)
      button.dataset.shortcut=shortcut.replace('Shift+','⇧')
    }
    on(button,'mousedown',event=>event.preventDefault())
    on(button,'click',key==='attach'?attach:()=>command(key))
    bar.append(button)
  }
  surface.setAttribute('role','textbox')
  surface.setAttribute('contenteditable','plaintext-only')
  surface.setAttribute('aria-label','Note')
  surface.setAttribute('aria-multiline','true')
  surface.setAttribute('aria-placeholder',draft.placeholder)
  draft.before(bar,surface)
  draft.hidden=true
  let page=0,pageStarts=[0],documentRows=[],indexedText
  let windowStart=0,windowEnd=0
  let scrollFrame,windowPage=0,scrollPaint=false
  const rowHeight=32
  let watching
  let made=0,blockIndex=index,indexText=draft.value,numbered,numbers,chosenDrawing,notice
  const ids={newId:()=>'at-n'+made++,revision:0}
  function currentIndex(){
    const {value}=draft
    blockIndex=blockIndex?reindex(blockIndex,indexText,value,ids):indexBlocks(value,ids)
    indexText=value
    return blockIndex
  }
  // A drawing's number is its place among the drawings of the whole note.
  function numberOf(offset){
    if(numbered!==documentRows){
      numbered=documentRows
      numbers=new Map(documentRows.filter(r=>r.opensFence && r.raw===diagramHeader).map((r,i)=>[r.offset,i+1]))
    }
    return numbers.get(offset)
  }
  // With blocks true both ends of a selection stay mounted beside the rows in
  // view, so the mounted rows can stand in more than one part.
  let kept,spans=[],editingAt
  const savedRows=new WeakMap(),gaps=[]
  const margin=blocks?1100:180
  const mounted=pos=>blocks?spans.some(s=>pos>=s.start && pos<=s.end):pos>=windowStart && pos<=windowEnd
  const pageOf=pos=>{
    let low=0,high=pageStarts.length
    while(low<high){
      const middle=(low+high)>>>1
      if(documentRows[pageStarts[middle]].offset<=pos) low=middle+1
      else high=middle
    }
    return Math.max(0,low-1)
  }
  function virtualScroll(){
    if(scrollFrame || pageStarts.length<2 || surface.hidden) return
    scrollFrame=requestAnimationFrame(()=>{
      scrollFrame=0
      if(composition || unavailable() || !surface.isConnected || surface.hidden || pageStarts.length<2) return
      const top=surface.scrollTop,first=pageStarts[windowPage]
      const head=first*rowHeight
      const tail=(documentRows.length-(pageStarts[windowPage+3]??documentRows.length))*rowHeight
      if(top>=head+margin && top+surface.clientHeight<=surface.scrollHeight-tail-margin ||
        !first && top<head+margin || !tail && top+surface.clientHeight>surface.scrollHeight-margin) return
      const back=top<head+margin
      const approx=back?Math.floor(top/rowHeight):documentRows.length-Math.floor((surface.scrollHeight-top-surface.clientHeight)/rowHeight)
      const next=Math.max(0,pageStarts.findLastIndex(index=>index<=approx)-1)
      if(next===windowPage) return
      const anchor=lines.find(l=>l.line.offsetTop>=top)
      const gap=anchor && anchor.line.offsetTop-top
      scrollPaint=true
      paint(next)
      scrollPaint=false
      const after=anchor && lines.find(l=>l.offset===anchor.offset)
      if(after) surface.scrollTop=after.line.offsetTop-gap
    })
  }
  on(surface,'scroll',virtualScroll)
  let lines=[],marks=[],parts=[],tables=[],rendered='',composition,pending='',lastEdit='',lastAt=0
  let current=snapshot(draft),placed,loading,loadFailed=false,editing=false
  let diagrams=[],renderedRows=[],lineCache=[],surfaceDirty=false
  const unavailable=()=>events.signal.aborted || blocked()
  const active=()=>!surface.hidden && document.activeElement===surface
  const enclosing=(kind,{start,end}=current)=>marks.find(m=>m.kind===kind && m.left<=start && m.right>=end)
  function tools(){
    const line=rowAt(current.start)
    style.disabled=surface.hidden
    style.value=line?.line.dataset.level||'0'
    if(tables.length){
      surface.querySelector('.ne-cell-active')?.classList.remove('ne-cell-active')
      if(line?.block && line===rowAt(current.end)) line.line.classList.add('ne-cell-active')
      for(const table of tables)
        table.wrap.toggleAttribute('data-note-selected',current.start<current.end && current.start<=table.at && current.end>=table.end)
    }
    for(const item of diagrams){
      const selected=current.start<item.end && current.end>item.start
      item.line.toggleAttribute('data-note-selected',selected)
      item.line.querySelector(blocks?'.ne-diagram':'.ne-select-diagram').setAttribute('aria-pressed',String(selected))
    }
    if(blocks){
      const chosen=diagrams.find(d=>d.start===current.start && d.end===current.end)
      const number=chosen && numberOf(chosen.start)
      if(number && number!==chosenDrawing) announce('Diagram '+number+' selected. Press Enter to edit.')
      chosenDrawing=number
    }
    for(const [key,button] of Object.entries(buttons)){
      if(key==='undo' || key==='redo') button.disabled=!(key==='undo'?past:future).length
      else if(key==='checklist' || key==='workflow' || key==='attach') continue
      else{
        button.disabled=key!=='source' && surface.hidden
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
        if(!unavailable() && !surface.hidden && !composition && !editing){
          paint(windowPage)
          if(current.end>=windowStart && current.start<=windowEnd) restore(false)
        }
      },()=>{
        loadFailed=true
        if(!unavailable() && !surface.hidden && !composition && !editing){
          paint(windowPage)
          if(current.end>=windowStart && current.start<=windowEnd) restore(false)
        }
      })
    }
    const settled=!!diagramModule || loadFailed
    const start=first.offset,end=rows[stop].offset+3
    const block=current.text.slice(start,end)
    // Typing near a drawing should not parse or rebuild its SVG on every key.
    const line=previous?.source===block && previous.loaded===settled?previous.line:node('div','ne-line')
    let button=line.firstElementChild
    if(!button){
      let svg
      try{svg=diagramModule?.diagramPreview(block)}catch{}
      button=node('button','ne-diagram')
      line.dataset.block='diagram'
      button.type='button'
      button.contentEditable='false'
      button.setAttribute('aria-label',svg?'Edit diagram':settled?'View diagram source':'Loading diagram')
      if(svg && !blocks) button.setAttribute('aria-description',svg.getAttribute('aria-label')+' Enter to edit. Delete removes the diagram.')
      const caption=node('span')
      caption.textContent=svg?'Edit diagram':settled?'Diagram unavailable · View source':'Loading diagram…'
      if(svg) button.append(svg)
      line.append(button)
      if(blocks){
        const edit=node('button','ne-btn ne-edit-diagram')
        edit.type='button'
        edit.contentEditable='false'
        edit.textContent=caption.textContent
        line.append(edit)
      }else button.append(caption)
      const select=node('button','ne-select-diagram')
      select.type='button'
      select.contentEditable='false'
      select.textContent='Select'
      select.setAttribute('aria-label','Select diagram')
      select.setAttribute('aria-pressed','false')
      if(!blocks) line.append(select)
      if(askDiagram){
        const ask=node('button','ne-ask-diagram')
        ask.type='button'
        ask.contentEditable='false'
        ask.textContent='Ask AI'
        ask.setAttribute('aria-label','Ask AI about this diagram')
        line.append(ask)
      }
      if(svg) fitDiagram(svg)
    }
    const part={node:line,start,end,diagram:true}
    parts.push(part)
    const row={line,source:block,offset:start,start,end,first:part,last:part,type:'diagram',diagram:true,loaded:settled,next:stop+1}
    const open=()=>{
      if(blocks && unavailable()) return
      if(button.querySelector('svg')) void diagram({text:current.text,start,end},block)
      else if(settled){selectDiagram();command('source')}
    }
    button.onclick=blocks?()=>selectDiagram():open
    if(blocks){
      button.setAttribute('aria-label','Diagram '+numberOf(start))
      button.onmousedown=event=>event.preventDefault()
      button.ondblclick=open
      line.querySelector('.ne-edit-diagram').onclick=open
      row.open=open
    }
    function selectDiagram(toggle=false){
      // A note that is read only can still be selected and copied.
      if((blocks?events.signal.aborted:unavailable()) || editing || composition) return
      const clear=toggle && current.start===start && current.end===end
      draft.setSelectionRange(start,clear?start:end)
      current=snapshot(draft)
      tools()
      focus({preventScroll:true})
      draft.dispatchEvent(new Event('select'))
    }
    if(!blocks) line.querySelector('.ne-select-diagram').onclick=()=>selectDiagram(true)
    // Reused thumbnails can move when an earlier line is edited.
    if(askDiagram) line.querySelector('.ne-ask-diagram').onclick=event=>{
      if(!unavailable() && !editing && !composition && current.text===draft.value){
        selectDiagram()
        askDiagram({text:current.text,start,end},event)
      }
    }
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
    const maxLength=Math.min(8000,noteDocumentBytes-noteWireBytes(text.slice(0,start)+before+after+text.slice(end)))
    if(maxLength<1) return announce('Shorten the note to make room for a diagram.',true)
    editing=true
    editingAt=start
    let held,told=block,more={}
    const signal=events.signal
    try{
      diagramModule??=await import('/diagram.js')
      if(unavailable() || draft.value!==text) return
      if(blocks && block){
        // Contract 5.16, THE EDITOR: the mark of the diagram's row, each change of the drawing from elsewhere, and
        // a copy as a new diagram beside the old one. The block is followed by its ID in the index of this page.
        held=currentIndex().blocks.find(b=>b.start===start)?.id
        const found=()=>currentIndex().blocks.find(b=>b.id===held)
        const row=drawing?await drawing({start,end,source:block}).catch(()=>null):null
        if(unavailable() || draft.value!==text) return
        more={mark:row?.mark||0,
          watch(tell){
            watching=()=>{
              const b=found()
              const now=b?draft.value.slice(b.start,b.start+b.length).replace(/\r?\n$/,''):told
              if(now!==told) tell(told=now)
            }
            return ()=>{watching=undefined}
          },
          copy(made){
            const b=found()
            if(!b || typeof made!=='string' || !diagramModule.diagramPreview(made)) return
            const at=b.start+told.length
            replaceRange(at,at,'\n\n'+made,at+2+made.length)
          }}
      }
      const next=await diagramModule.editDiagram({block,devices:devices?.(),maxLength,signal,allowDelete:!!block,references,...more})
      if(held && draft.value!==text && !unavailable()){
        const b=currentIndex().blocks.find(b=>b.id===held)
        if(b && draft.value.slice(b.start,b.start+told.length)===told){text=draft.value;start=b.start;end=start+told.length}
      }
      if(unavailable() || signal.aborted) return
      if(draft.value!==text) return announce('The note changed. Reopen the diagram to edit the latest version.',true)
      if(next===null || next===block || next===told) return
      if(block && next===''){
        removeDiagram({start,end})
        return announce('Diagram deleted. Undo to restore it.')
      }
      if(typeof next!=='string' || next.length>maxLength || !diagramModule.diagramPreview(next))
        return announce('Couldn’t insert this diagram. The note is unchanged.',true)
      const caret=start+before.length+next.length+(text[end]==='\n'||after?1:0)
      if(replaceRange(start,end,before+next+after,caret)) announce(block?'Diagram updated.':'Diagram inserted.')
    }catch{
      if(!unavailable()) announce('Couldn’t open the diagram editor. Your note is unchanged.',true)
    }finally{
      editing=false
      editingAt=undefined
      watching=undefined
      if(!unavailable() && draft.value===text) focus({preventScroll:true})
    }
  }
  function removeDiagram(line){
    const {text}=current
    const next=text[line.end]==='\n'
    const start=!next && line.start>0?line.start-1:line.start
    apply(text.slice(0,start)+text.slice(line.end+(next?1:0)),start)
  }
  function paint(viewPage){
    if(indexedText!==current.text || blocks && kept && documentRows!==kept.rows){
      indexedText=current.text
      if(blocks){
        kept??=keptNote(indexedText)
        kept.change(indexedText)
        documentRows=kept.rows
      }else documentRows=Array.from(noteRows(indexedText))
      pageStarts=[0]
      if(blocks?indexedText.length>64_000 || documentRows.length>=600:longNoteSource(indexedText)){
        let first=0
        for(let i=1;i<documentRows.length;i++){
          const row=documentRows[i],previous=documentRows[i-1]
          if(i-first<60 && row.offset-documentRows[first].offset<10_000) continue
          if(row.fenced && !row.opensFence ||
             /^\s*\|/.test(previous.raw) && /^\s*\|/.test(row.raw)) continue
          pageStarts.push(i)
          first=i
        }
      }
    }
    const position=current.dir==='backward'?current.start:current.end
    const currentPage=lowerBound(pageStarts,position+1,index=>documentRows[index].offset)
    const selectedPage=viewPage??Math.max(0,(currentPage===undefined?pageStarts.length:pageStarts.indexOf(currentPage))-2)
    windowPage=selectedPage
    // Today one part of three pages. With blocks true also the pages that hold
    // the ends of the selection and the drawing that is open.
    const wanted=[windowPage,windowPage+1,windowPage+2]
    if(blocks) for(const pos of [current.start,current.end,editingAt]) if(pos!==undefined) wanted.push(pageOf(pos))
    const ranges=[]
    for(const at of wanted.filter(n=>n<pageStarts.length).sort((x,y)=>x-y)){
      const range=ranges.at(-1)
      if(range && at<=range[1]) range[1]=Math.max(range[1],at+1)
      else ranges.push([at,at+1])
    }
    const bounds=ranges.map(([x,y])=>[pageStarts[x],pageStarts[y]??documentRows.length])
    surface.style.setProperty('--ne-before',bounds[0][0]*rowHeight+'px')
    surface.style.setProperty('--ne-after',(documentRows.length-bounds.at(-1)[1])*rowHeight+'px')
    surface.style.overflowAnchor='none'
    const moved=!blocks && selectedPage!==page
    const previous=surfaceDirty || moved?[]:diagrams
    const oldRows=surfaceDirty || moved?[]:renderedRows,oldCache=lineCache
    page=selectedPage
    parts=[];marks=[];lines=[];tables=[];diagrams=[];spans=[]
    const rows=[],nodes=[]
    for(const [x,y] of bounds) for(let i=x;i<y;i++) rows.push(documentRows[i])
    const cache=[]
    let prefix=0,suffix=0
    const shared=Math.min(rows.length,oldRows.length)
    while(prefix<shared && sameRow(rows[prefix],oldRows[prefix])) prefix++
    while(prefix+suffix<shared && sameRow(rows[rows.length-1-suffix],oldRows[oldRows.length-1-suffix])) suffix++
    let base=0
    const taken=new Set()
    for(const [n,[x,y]] of bounds.entries()){
      const part=bounds.length>1?documentRows.slice(x,y):rows
      if(n){
        const gap=gaps[n-1]??=node('div','ne-gap')
        gap.contentEditable='false'
        gap.setAttribute('aria-hidden','true')
        gap.style.height=(x-bounds[n-1][1])*rowHeight+'px'
        nodes.push(gap)
      }
      const end=part.at(-1)
      spans.push({start:part[0].offset,end:end.offset+end.raw.length})
      const first=lines.length
      for(let i=0;i<part.length;){
        const diagram=diagramView(part,i,previous[diagrams.length])
        if(diagram){
          lines.push(diagram)
          diagrams.push(diagram)
          nodes.push(diagram.line)
          i=diagram.next
          continue
        }
        const block=tableView(part,i,parts,marks)
        if(block){
          lines.push(...block.cells)
          tables.push(block)
          nodes.push(block.wrap)
          i=block.next
        }else{
          const at=base+i
          const from=at<prefix?at:at>=rows.length-suffix?at+oldRows.length-rows.length:-1
          const row=part[i]
          let saved=oldCache[from]??(blocks && !surfaceDirty?savedRows.get(row):undefined)
          if(taken.has(saved)) saved=undefined
          if(saved){
            const delta=row.offset-saved.entry.offset
            if(delta){
              for(const part of saved.parts){part.start+=delta;part.end+=delta}
              for(const mark of saved.marks){mark.left+=delta;mark.right+=delta}
              saved.entry.offset+=delta
              saved.entry.start+=delta
              saved.entry.end+=delta
            }
          }else{
            const rowParts=[],rowMarks=[]
            const entry=lineView(row,rowParts,rowMarks)
            saved={entry,parts:rowParts,marks:rowMarks}
          }
          taken.add(saved)
          if(blocks) savedRows.set(row,saved)
          cache[at]=saved
          i++
          for(const part of saved.parts) parts.push(part)
          for(const mark of saved.marks) marks.push(mark)
          const {entry}=saved
          lines.push(entry)
          nodes.push(entry.line)
        }
      }
      for(let i=first;i<lines.length;i++) lines[i].span=n
      base+=part.length
    }
    const caret=spans.find(s=>position>=s.start && position<=s.end)??spans[0]
    windowStart=caret.start
    windowEnd=caret.end
    // Keep unchanged blocks attached, including the surrounding native
    // selection and cached layout. Rebuild any DOM the browser mutated.
    const attached=Array.from(surface.childNodes)
    let left=0,right=0
    const length=Math.min(nodes.length,attached.length)
    while(left<length && nodes[left]===attached[left]) left++
    while(left+right<length && nodes[nodes.length-1-right]===attached[attached.length-1-right]) right++
    const anchor=attached[attached.length-right]||null
    for(let i=left;i<attached.length-right;i++) attached[i].remove()
    for(let i=left;i<nodes.length-right;i++) surface.insertBefore(nodes[i],anchor)
    renderedRows=rows
    lineCache=cache
    surfaceDirty=false
    surface.toggleAttribute('data-long-note',nodes.length>=120)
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
      const row=part.node.nodeType===3?part.node.parentNode.closest('.ne-line'):part.node.closest('.ne-line')
      if(line!==row){visible++;line=row}
      part.visible=visible
      visible+=spanSize(part)
    }
    placed=null
    tools()
  }
  function sourcePart(pos){
    const row=rowAt(pos)
    if(pos<=row.start) return row.first
    if(pos>=row.end) return row.last
    return lowerBound(parts,pos,p=>p.end)||parts.at(-1)
  }
  function endpoint(pos){
    const part=sourcePart(pos)
    if(part.atomic) return [part.node.parentNode,Array.prototype.indexOf.call(part.node.parentNode.childNodes,part.node)+Number(pos>part.start)]
    return [part.node,part.diagram?Number(pos>part.start):Math.max(0,Math.min(pos,part.end)-part.start)]
  }
  function offset(el,pos){
    if(el===surface){
      const child=surface.childNodes[pos]
      if(!child) return windowEnd
      const entry=lines.find(l=>child.contains(l.line))
      if(!entry) return current.start
      return getSelection().isCollapsed?entry.first.start:entry.block?.at??entry.offset
    }
    if(el.nodeName==='BR') return offset(el.parentNode,0)
    const part=parts.find(p=>p.node===el)
    if(part) return part.diagram || part.atomic?(pos?part.end:part.start):Math.min(part.end,part.start+pos)
    const diagram=diagrams.find(d=>d.line.contains(el))
    if(diagram) return pos?diagram.end:diagram.start
    const inside=parts.filter(p=>el.contains(p.node))
    const next=el.childNodes[pos]
    return (next && inside.find(p=>next.contains(p.node))?.start)??inside.at(-1)?.end??0
  }
  function dropPosition({clientX,clientY}){
    if(surface.hidden) return
    const pos=document.caretPositionFromPoint?.(clientX,clientY)
    if(pos && surface.contains(pos.offsetNode)) return offset(pos.offsetNode,pos.offset)
    const range=document.caretRangeFromPoint?.(clientX,clientY)
    if(range && surface.contains(range.startContainer)) return offset(range.startContainer,range.startOffset)
  }
  // A single visual boundary may represent a closing marker, an opening
  // marker or both. Delete only visible graphemes, never the hidden syntax.
  function visibleOffset(pos){
    const part=sourcePart(pos)
    return part.visible+(part.diagram || part.atomic?Number(pos>part.start):Math.max(0,Math.min(pos,part.end)-part.start))
  }
  function sourceOffset(index,right=false){
    const part=parts.find(p=>p.visible+spanSize(p)>=index+(right?1:0))
    if(part?.diagram || part?.atomic) return index>part.visible?part.end:part.start
    return part?part.start+Math.max(0,index-part.visible):windowEnd
  }
  function positions(){
    const s=getSelection()
    if(surface.contains(s.anchorNode) && surface.contains(s.focusNode))
      return [s.anchorNode,s.anchorOffset,s.focusNode,s.focusOffset]
  }
  function remember(){
    if(composition || scrollPaint || surface.hidden || unavailable()) return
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
    if(blocks?!mounted(current.start) || !mounted(current.end):current.end<windowStart || current.start>windowEnd) paint()
    tools()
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
    const field=surface.hidden?draft:surface
    if(document.activeElement!==field) field.setAttribute('data-quiet-focus','')
    field.focus(options)
    if(field===surface) restore()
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
  function dismiss(){
    notice?.remove()
    notice=undefined
  }
  function sync(brought){
    if(events.signal.aborted || composition) return
    const next=snapshot(draft)
    if(brought){blockIndex=brought;indexText=next.text}
    if(next.text===current.text) return
    dismiss()
    record()
    current=next
    pending=''
    watching?.()
    if(!surface.hidden){
      paint()
      restore()
    }else tools()
  }
  function apply(text,start,end=start,dir='forward',group=''){
    if(blocks?!(kept??=keptNote(current.text)).change(text,noteDocumentBytes):!fitsNoteDocument(text)){
      announce(noteDocumentMessage,true)
      return false
    }
    // Plain typing within a line leaves block boundaries and fence state intact.
    if(!blocks && group==='text' && indexedText===current.text && current.start===current.end && start>current.start){
      const at=lowerBound(documentRows,current.start,row=>row.offset+row.raw.length)
      const inserted=text.slice(current.start,start)
      if(at && !at.task && !at.fenced && current.start>at.offset && !/[\n\r`~|]/.test(inserted) &&
          text.length-current.text.length===inserted.length && !/^\s*[|~`]/.test(at.raw)){
        const line=at.line
        documentRows[line]={...at,raw:text.slice(at.offset,at.offset+at.raw.length+inserted.length)}
        for(let i=line+1;i<documentRows.length;i++) documentRows[i].offset+=inserted.length
        indexedText=text
      }
    }
    if(text!==current.text) dismiss()
    if(text!==current.text && group!=='history') record(group==='paste'?'':group)
    pending=''
    if(!surface.hidden && !releaseDraft && longNoteSource(text)) releaseDraft=bufferDraft(draft)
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
    return lowerBound(lines,pos,l=>l.until??l.end)||lines.at(-1)
  }
  // The next mounted row, and none across rows that are not mounted.
  function beside(line,step){
    const other=lines[lines.indexOf(line)+step]
    return other?.span===line.span?other:undefined
  }
  const inCell=(pos,cell)=>Math.max(cell.start,Math.min(cell.end,pos))
  function moveTo(pos,edge=pos){
    pending=lastEdit=''
    draft.setSelectionRange(pos,edge)
    current=snapshot(draft)
    if(!mounted(pos) || blocks && !mounted(edge)) paint()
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
    const neighbor=beside(cell,back?-1:1)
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
      if(left){
        if(start===m.left) start-=m.open.length
        else close+=m.close
      }
      if(right){
        if(end===m.right) end+=m.close.length
        else open=m.open+open
      }
    }
    let before=text.slice(0,start),after=text.slice(end)
    if(close) before=before.replace(/[ \t]*$/,space=>close+space)
    if(open) after=after.replace(/^[ \t]*/,space=>space+open)
    const wrapped=token && value.trim() && !split?token:''
    apply(before+wrapped+value+(wrapped===mark.underline?'</u>':wrapped)+after,before.length+wrapped.length+value.length,undefined,'forward',group)
  }
  function unwrap(line){
    const {text}=current
    apply(text.slice(0,line.offset)+text.slice(line.start),line.offset)
  }
  function erase(back){
    const {start,end,text}=current
    if(blocks && exact()) return removeDiagram(exact())
    if(start!==end) return replace('')
    const line=rowAt(start),index=lines.indexOf(line)
    if(line.diagram && start===(back?line.end:line.start)) return removeDiagram(line)
    if(line.block && (back?start<=line.first.start:start>=line.last.end)) return tableBoundary(line,back)
    if(line.lead && (line.start===line.end || (back && start<=line.first.start))) return unwrap(line)
    if(blocks && !line.diagram && !line.block){
      const span=spans[line.span]
      if(back?start===span.start && start>0:start===span.end && end<text.length){
        const at=documentRows.indexOf(lowerBound(documentRows,start,row=>row.offset+row.raw.length))
        const other=documentRows[at+(back?-1:1)]
        if(!other || other.fenced || /^\s*\|/.test(other.raw)) return
        return back?apply(text.slice(0,start-1)+text.slice(start),start-1):apply(text.slice(0,start)+text.slice(other.offset),start)
      }
    }
    // A section boundary does not introduce an extra character in the document.
    if(back && start===windowStart && windowStart>0 && !line.diagram && !line.block){
      const previous=documentRows[pageStarts[page]-1]
      if(!previous.fenced && !/^\s*\|/.test(previous.raw))
        return apply(text.slice(0,start-1)+text.slice(start),start-1)
    }
    if(!back && start===windowEnd && windowEnd<text.length && !line.diagram && !line.block){
      const next=documentRows[pageStarts[page+3]]
      if(next && !next.fenced && !/^\s*\|/.test(next.raw)) return apply(text.slice(0,start)+text.slice(next.offset),start)
    }
    const at=visibleOffset(start)-(back?1:0)
    const segment=graphemes.segment(rendered).containing(at)
    if(!segment) return
    if(segment.segment==='\n'){
      // The separator and any prefix of the joined line are invisible.
      // Leave the first visible character, including its marks, untouched.
      const neighbor=beside(line,back?-1:1)
      if(blocks && !neighbor) return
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
  async function openPicker(dialog,field){
    const {signal}=events,close=()=>dialog.close()
    signal.addEventListener('abort',close,{once:true})
    dialog.addEventListener('keydown',event=>event.stopPropagation())
    editing=true
    try{
      bar.after(dialog)
      dialog.showModal()
      field.focus()
      await new Promise(resolve=>{dialog.onclose=resolve})
    }finally{
      signal.removeEventListener('abort',close)
      dialog.remove()
      editing=false
    }
  }
  async function date({text,start,end}){
    if(unavailable() || editing || composition || draft.value!==text) return
    const dialog=dateDialog()
    await openPicker(dialog,dialog.querySelector('[aria-current=date]'))
    if(unavailable()) return
    if(draft.value!==text) return announce('The note changed. Choose the date again.',true)
    if(dialog.returnValue && replaceRange(start,end,dialog.returnValue)) announce('Date inserted.')
    else focus({preventScroll:true})
  }
  // A slash request reserves exactly its query, just as the diagram picker
  // does. Nothing changes until the user submits a valid link.
  async function link(state,slash=true){
    if(unavailable() || editing || composition || state.text!==draft.value) return
    const {text}=state
    let {start,end}=state
    const row=rowAt(start)
    if(!surface.hidden && (row!==rowAt(end) || row.diagram || row.type==='fence' || enclosing('code',state)))
      return announce('Choose text within one line outside code or diagrams.',true)
    const existing=!slash && enclosing('link',state)
    const selected=existing?text.slice(existing.left,existing.right):slash?'':text.slice(start,end).trim()
    if(existing){
      start=existing.left-existing.open.length
      end=existing.right+existing.close.length
    }else if(selected){
      start+=text.slice(start,end).indexOf(selected)
      end=start+selected.length
    }
    const dialog=node('dialog','ne-link-dialog'),title=node('h3'),status=node('div','ne-link-error')
    title.textContent=existing?'Edit link':'Insert link'
    dialog.setAttribute('aria-label',title.textContent)
    dialog.append(title)
    function field(name,value,placeholder){
      const label=node('label'),input=node('input')
      label.textContent=name
      Object.assign(input,{value,placeholder,autocomplete:'off',maxLength:noteDocumentBytes})
      label.append(input)
      dialog.append(label)
      return input
    }
    const label=field('Link text',selected,'Text to display')
    const url=field('Web address',existing?.address||webLink(selected)||'','https://example.com')
    url.inputMode='url'
    url.spellcheck=false
    const actions=node('div','ne-buttons')
    status.setAttribute('role','alert')
    dialog.append(status,actions)
    function action(name,handler,primary=false){
      const button=node('button','ne-btn'+(primary?' ne-primary':''))
      button.type='button'
      button.textContent=name
      button.onclick=handler
      actions.append(button)
    }
    let replacement
    function submit(remove=false){
      const address=webLink(url.value.trim()),name=remove?selected:label.value.trim()||address
      if(!remove && !address){
        status.textContent='Enter a full HTTP or HTTPS address without a username or password.'
        return url.focus()
      }
      if(!remove && (/[\[\]]/.test(name) || (row?.block && name.includes('|')))){
        status.textContent='Use plain link text without square brackets or table separators.'
        return label.focus()
      }
      const value=remove?name:'['+name+']('+address+')',at=start+(remove?0:1)
      if(!fitsNoteDocument(text.slice(0,start)+value+text.slice(end))){
        status.textContent=noteDocumentMessage
        return
      }
      replacement=[value,at,at+name.length]
      dialog.close()
    }
    if(existing) action('Remove link',()=>submit(true))
    action('Cancel',()=>dialog.close())
    action(existing?'Update link':'Insert link',()=>submit(),true)
    dialog.onkeydown=event=>{
      if(event.key==='Enter' && !event.isComposing && event.target.tagName==='INPUT'){
        event.preventDefault()
        submit()
      }
    }
    await openPicker(dialog,selected?url:label)
    if(unavailable()) return
    if(text!==draft.value) return announce('The note changed. Select the text again.',true)
    if(replacement) replaceRange(start,end,...replacement)
    else focus({preventScroll:true})
  }
  function codeBlock(rows){
    const {text,start,end,dir}=current
    const first=rows[0],last=rows.at(-1)
    if(rows.some(row=>row.type==='fence')){
      const opening=lines.slice(0,lines.indexOf(first)+1).findLast(row=>row.line.dataset.fence==='open')
      const closing=opening && lines.slice(lines.indexOf(opening)).find(row=>row.line.dataset.fence==='close')
      if(!closing || closing.end<last.end || first.type!=='fence')
        return announce('Choose one complete code block or text outside code.')
      const body=text.slice(opening.end+1,closing.offset-1)
      const caret=at=>opening.offset+Math.min(body.length,Math.max(0,at-opening.end-1))
      return apply(text.slice(0,opening.offset)+body+text.slice(closing.end),caret(start),caret(end),dir)
    }
    const body=text.slice(first.offset,last.end)
    const fence=mark.code.repeat(Math.max(3,...Array.from(body.matchAll(/\x60+/g),m=>m[0].length+1)))
    const shift=fence.length+1
    apply(text.slice(0,first.offset)+fence+'\n'+body+'\n'+fence+text.slice(last.end),start+shift,end+shift,dir)
  }
  function command(key,level){
    if(unavailable() || composition || buttons[key]?.disabled) return
    if(surface.hidden) current=snapshot(draft)
    else remember()
    if(!surface.hidden && ['heading','bullet','quote','checklist','fence'].includes(key) &&
        tables.some(t=>current.start<=t.end && current.end>=t.at)) return announce('Use Markdown to change table rows.')
    if(key==='checklist') return insertChecklist()
    if(key==='workflow') return workflow()
    if(key==='source'){
      if(!surface.hidden){
        releaseDraft?.()
        releaseDraft=undefined
      }else if(longNoteSource(draft.value)) releaseDraft=bufferDraft(draft)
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
    if(!rows.length || rows.some(l=>l.diagram)) return announce('Open the diagram to edit it.')
    if(key==='fence') return codeBlock(rows)
    if(rows.some(l=>l.type==='fence')) return announce('Code blocks stay unchanged.')
    if(key==='link') return link(current,false)
    if(mark[key]){
      if(rows.length!==1) return announce('Select text within one line to format it.')
      const existing=enclosing(key)
      if(existing){
        const {left,right,open,close}=existing
        return apply(text.slice(0,left-open.length)+text.slice(left,right)+text.slice(right+close.length),start-open.length,end-open.length,dir)
      }
      if(enclosing('code')) return announce('Inline code stays literal.')
      if(start===end){
        pending=pending===key?'':key
        tools()
        focus()
        return
      }
      const raw=text.slice(start,end),word=raw.trim()
      if(!word || start<rows[0].start) return announce('Select the text of a line to format it.')
      const from=start+raw.indexOf(word),to=from+word.length
      if(key==='code' && /^\x60|\x60$|\x60\x60/.test(word)) return announce('Use a code block for this text.')
      const token=key==='code' && word.includes(mark.code)?mark.code.repeat(2):mark[key]
      const close=key==='underline'?'</u>':token
      return apply(text.slice(0,from)+token+word+close+text.slice(to),from+token.length,to+token.length,dir)
    }
    if(rows.some(l=>l.type==='task')) return announce('Use Markdown to edit the checklist markers.')
    const prefix=key==='heading'?(level?'#'.repeat(level)+' ':''):
      rows.every(l=>l.type===key)?'':({bullet:'- ',quote:'> '})[key]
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
    surfaceDirty=true
    if((diagrams.length || parts.some(p=>p.atomic)) && !lines.every(l=>l.line.isConnected)){paint();restore();return}
    const value=(spans.length>1 || diagrams.length || tables.length || surface.querySelector('[data-note-reference]')) && lines.every(l=>l.line.isConnected)?
      lines.map(visibleText).join('\n'):surface.innerText.replace(/\r\n?/g,'\n')
    if(value===rendered){paint();restore();return}
    let first=0,tail=0
    while(first<value.length && value[first]===rendered[first]) first++
    while(tail<Math.min(value.length,rendered.length)-first && value.at(-tail-1)===rendered.at(-tail-1)) tail++
    const old=current
    const whole=first===0 && !tail
    replace(value.slice(first,value.length-tail),'',{text:old.text,start:whole?windowStart:sourceOffset(first),end:whole?windowEnd:sourceOffset(rendered.length-tail)})
    if(current===old){paint();restore()}
  }
  on(document,'selectionchange',()=>{if(active()) remember()})
  for(const type of ['blur','pointerup','keyup']) on(surface,type,remember)
  on(draft,'select',()=>{if(surface.hidden) current=snapshot(draft)})
  for(const type of ['copy','cut']) on(surface,type,event=>{
    const reading=blocks && type==='copy'
    if(!event.clipboardData || (reading?events.signal.aborted:unavailable()) || composition) return
    remember()
    const {text,start,end}=current
    if(start===end) return
    event.preventDefault()
    const source=text.slice(start,end)
    event.clipboardData.setData('text/plain',source)
    event.clipboardData.setData('text/markdown',source)
    if(blocks){
      const own=toClipboard({text,INDEX:currentIndex(),from:start,to:end,workspace,files:files()})
      event.clipboardData.setData('text/html',own.html)
      event.clipboardData.setData('web application/x-luma-note',own.luma)
    }
    if(type==='cut') replace('')
  })
  on(surface,'paste',event=>{
    event.preventDefault()
    if(unavailable()||composition) return
    let plain=event.clipboardData?.getData('text/markdown')||event.clipboardData?.getData('text/plain')
    let missing=[]
    const data=event.clipboardData
    remember()
    // Inside a code block only the plain text is taken.
    if(blocks && data && rowAt(current.start).type!=='fence'){
      const html=data.getData('text/html')
      ;({text:plain,missing}=fromClipboard({plain,html:html.length>2_000_000?'':html,
        luma:data.getData('web application/x-luma-note'),workspace,fits:file=>files().some(own=>own.id===file.id)}))
    }
    if(!plain && !missing.length) return announce('Paste plain text into the note.')
    remember()
    const {start,end,text}=current
    const block=/^(```luma-diagram|\|.+\|)/m.test(plain)
    const prefix=block && start>0 && text[start-1]!=='\n' && !plain.startsWith('\n')?'\n':''
    const suffix=block && end<text.length && text[end]!=='\n' && !plain.endsWith('\n')?'\n':''
    const before=current
    replace(prefix+plain+suffix,'paste')
    if(!blocks || !missing.length || plain && current===before) return
    dismiss()
    notice=node('div','ne-link-error ne-paste-missing')
    const line=node('span')
    line.setAttribute('role','status')
    line.textContent='Not pasted: '+missing.map(m=>m.name?m.kind+' '+m.name:m.kind).join(', ')+'.'
    notice.append(line)
    if(current!==before){
      const undo=node('button','ne-btn')
      undo.type='button'
      undo.textContent='Undo'
      undo.onclick=()=>command('undo')
      notice.append(undo)
    }
    bar.after(notice)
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
    surfaceDirty=true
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
    // Many press Space to open a drawing, so it replaces none.
    if(blocks && type==='insertText' && data===' ' && exact()) return event.preventDefault()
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
  // With blocks true a drawing is selected with the keys, as text is.
  let crossing
  const exact=()=>diagrams.find(d=>d.start===current.start && d.end===current.end)
  // The drawing that the next step from `pos` reaches.
  const reached=(pos,back)=>diagrams.find(d=>back?d.end===pos || pos===d.end+1 && current.text[d.end]==='\n':
    d.start===pos || d.start===pos+1 && current.text[pos]==='\n')
  function drawingKey(event){
    const vertical=event.key==='ArrowUp' || event.key==='ArrowDown'
    const back=event.key==='ArrowUp' || event.key==='ArrowLeft'
    if(!vertical && !back && !['ArrowRight','Enter',' '].includes(event.key)) return
    remember()
    const chosen=exact()
    if(event.key===' '){
      if(chosen) event.preventDefault()
      return
    }
    if(event.key==='Enter'){
      if(chosen && !event.shiftKey){event.preventDefault();chosen.open()}
      return
    }
    const {start,end,text,dir}=current
    // Native movement would jump over rows that are not mounted.
    if(spans.length>1){paint();restore(false)}
    if(event.shiftKey){
      const backward=dir==='backward',focused=backward?start:end,held=backward?end:start
      const next=!vertical && reached(focused,back)
      if(!next) return
      event.preventDefault()
      const to=back?next.start:next.end
      draft.setSelectionRange(Math.min(held,to),Math.max(held,to),to<held?'backward':'forward')
      current=snapshot(draft)
      tools()
      return restore()
    }
    if(chosen){
      event.preventDefault()
      return moveTo(back?Math.max(0,chosen.start-1):Math.min(text.length,chosen.end+1))
    }
    if(start!==end) return
    if(vertical) return void(crossing=start)
    const next=reached(start,back)
    if(next){event.preventDefault();moveTo(next.start,next.end)}
  }
  if(blocks) on(surface,'keyup',()=>{
    const from=crossing,pos=current?.start
    crossing=undefined
    if(from===undefined || pos===from) return
    const passed=diagrams.find(d=>from<d.start?pos>=d.start:from>d.end && pos<=d.end)
    if(passed) moveTo(passed.start,passed.end)
  })
  for(const field of [surface,draft]){
    // A click can land on any nested editor span. Keep focus on the
    // contenteditable host for typing and restore keyboard indication on blur.
    on(field,'pointerdown',()=>field.toggleAttribute('data-quiet-focus',true))
    on(field,'blur',()=>field.removeAttribute('data-quiet-focus'))
    on(field,'beforeinput',before)
    on(field,'keydown',event=>{
      if(event.defaultPrevented || composition || event.isComposing || event.keyCode===229) return
      if(event.altKey){
        if(field===surface && (event.metaKey || event.ctrlKey) && !event.shiftKey && /^Digit[0-6]$/.test(event.code)){
          event.preventDefault()
          command('heading',Number(event.code.at(-1)))
        }
        return
      }
      if(!(event.metaKey||event.ctrlKey)){
        if(blocks && field===surface && !unavailable()){
          drawingKey(event)
          if(event.defaultPrevented) return
        }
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
        draft.setSelectionRange(0,draft.value.length)
        current=snapshot(draft)
        restore(false)
        return
      }
      const action=key==='z'?event.shiftKey?'redo':'undo':key==='y'?'redo':
        field===surface && !event.shiftKey && ({b:'bold',i:'italic',u:'underline',k:'link'})[key]
      if(action){event.preventDefault();command(action)}
    })
  }
  // Where the selection stands by block and offset, so that it stays with its
  // words when the note changes elsewhere.
  function place(){
    const state=selection()
    if(!state) return null
    const held=currentIndex(),{start,end,dir}=state
    return {start:anchorAt(held,start,'after'),end:anchorAt(held,end,start===end?'after':'before'),dir}
  }
  function goTo(where){
    if(unavailable() || !where) return false
    const held=currentIndex()
    const [start,end]=[where.start,where.end].map(at=>positionOf(held,at))
    if(start===null || end===null) return false
    draft.setSelectionRange(...[start,end].map(at=>units(draft.value,at,'utf16','utf16')),where.dir)
    current=snapshot(draft)
    if(!mounted(current.start) || !mounted(current.end)) paint()
    tools()
    restore()
    return true
  }
  paint()
  return {index:currentIndex,place,goTo,sync,focus,selection,replaceRange,diagram,date,link,surface,toolbar:bar,dropPosition,lineAt:pos=>rowAt(pos)?.line,dispose(){
    events.abort()
    dismiss()
    surface.replaceChildren()
    surface.remove()
    bar.remove()
    cancelAnimationFrame(scrollFrame)
    releaseDraft?.(false)
    draft.hidden=false
    past.length=future.length=lines.length=marks.length=parts.length=tables.length=diagrams.length=0
    current=composition=placed=null
    rendered=''
  }}
}
