import {instructionMentions} from './workflows.js'
import {exportControls} from './diagram-export.js'
import {createGestures} from './canvas-gestures.js'
import {project} from './diagram-model.js'
import {nextId as idAfter,renumber} from './diagram-patch.js'
import {choiceCard} from './note-choice.js'

// The Markdown block is also the model input. Positions are top-left pixels,
// and connected endpoints follow node IDs. There is no executable SVG in storage.
const W=960,H=600,header='```luma-diagram',end=header.slice(0,3)
const edge=o=>o.kind==='line'||o.kind==='arrow'
const entities=['human','luma','machine','phase','result']
const nodeKinds=['box','text','oval','circle','diamond',...entities]
const platforms=['macos','windows','linux','ios','ipados','android']
const round=o=>o.kind==='oval'||o.kind==='circle'
const idPattern=/^[A-Z][0-9]{0,2}$/
const coord=p=>typeof p==='string'?p:p.join(',')
const validLabel=value=>typeof value==='string' && value.length<=140 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
const validInstructions=value=>typeof value==='string' && value.length<=400 &&
  !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value.replaceAll('\n',''))
// Match whole quoted tokens before decoding so escaped quotes and the word
// "instructions" inside either string cannot change the structure of a row.
const objectText=/^("(?:[^"\\]|\\.)*")(?: instructions ("(?:[^"\\]|\\.)*"))?[ \t]*$/
function rowText(o){
  const row=[o.id,o.kind]
  if(edge(o)){
    row.push(coord(o.a),o.kind==='line'?'--':'->',coord(o.b))
    if(o.via) row.push('via',coord(o.via))
  }else{
    row.push(o.x,o.y,o.w,o.h)
    if(o.kind==='machine' && o.platform) row.push(o.platform)
  }
  row.push(JSON.stringify(o.label))
  if(o.instructions!==undefined) row.push('instructions',JSON.stringify(o.instructions))
  return row.join(' ')
}
export function encodeDiagram(shapes){
  return [header,'canvas 960 600',...shapes.map(rowText),end].join('\n')
}
export function parseDiagram(block){
  if(typeof block!=='string'||block.length>8000) return null
  const rows=block.trim().split(/\r?\n/)
  if(rows.shift()!==header||rows.shift()!=='canvas 960 600'||rows.pop()!==end||!rows.length||rows.length>80) return null
  const ids=new Map(),shapes=[]
  for(const line of rows){
    const start=line.indexOf('"')
    if(start<1||line[start-1]!==' ') return null
    const [id,kind,...parts]=line.slice(0,start-1).split(' ')
    if(!idPattern.test(id)||ids.has(id)) return null
    const text=objectText.exec(line.slice(start))
    if(!text) return null
    const o={id,kind}
    try{
      o.label=JSON.parse(text[1])
      if(!validLabel(o.label)) return null
      if(text[2]!==undefined){
        o.instructions=JSON.parse(text[2])
        if(!validInstructions(o.instructions)) return null
      }
    }catch{return null}
    if(edge(o)){
      const point=p=>{
        if(idPattern.test(p)) return p
        if(!/^\d{1,3},\d{1,3}$/.test(p)) return
        const [x,y]=p.split(',').map(Number)
        if(x<=W&&y<=H) return [x,y]
      }
      if(parts.length===5 && parts[3]==='via'){
        o.via=point(parts[4])
        if(!Array.isArray(o.via)) return null
      }else if(parts.length!==3) return null
      if(parts[1]!== (kind==='arrow'?'->':'--')) return null
      o.a=point(parts[0]);o.b=point(parts[2])
      if(!o.a||!o.b||coord(o.a)===coord(o.b)) return null
    }else{
      if(kind==='machine' && parts.length===5 && platforms.includes(parts[4])) o.platform=parts.pop()
      if(!nodeKinds.includes(kind)||parts.length!==4||!parts.every(p=>/^\d{1,3}$/.test(p))) return null
      const [x,y,w,h]=parts.map(Number)
      if(w<30||h<24||x+w>W||y+h>H||(kind==='circle'&&w!==h)) return null
      Object.assign(o,{x,y,w,h})
    }
    shapes.push(o);ids.set(id,o)
  }
  for(const o of shapes) if(edge(o)) for(const p of [o.a,o.b])
    if(typeof p==='string'&&(!ids.has(p)||edge(ids.get(p)))) return null
  return shapes
}

function svg(tag,attrs={},text){
  const el=document.createElementNS('http://www.w3.org/2000/svg',tag)
  for(const [key,value] of Object.entries(attrs)) el.setAttribute(key,value)
  if(text!==undefined) el.textContent=text
  return el
}
const center=o=>[o.x+o.w/2,o.y+o.h/2]
const clamp=(v,lo,hi)=>Math.min(Math.max(v,lo),hi)
function orbit(o){
  const space=o.h-Math.min(o.h*.4,44)
  return {cx:o.x+o.w/2,cy:o.y+space/2,r:Math.min(space,o.w)*.47,space}
}
function anchor(o){
  if(!entities.includes(o.kind)) return center(o)
  const {cx,cy}=orbit(o)
  return [cx,cy]
}
function endpoints(shapes,o){
  const lookup=p=>typeof p==='string'?shapes.find(n=>n.id===p):null
  const at=p=>lookup(p)?anchor(lookup(p)):p
  function border(p,q){
    const n=lookup(p)
    if(!n) return p
    const [x,y]=anchor(n),[tx,ty]=at(q)
    if(entities.includes(n.kind)){
      const dx=tx-x,dy=ty-y
      const scale=dy>0 && Math.abs(dx/dy)*(n.y+n.h-y)<n.w/2
        ? (n.y+n.h-y)/dy : (orbit(n).r+4)/(Math.hypot(dx,dy)||1)
      return [x+dx*scale,y+dy*scale]
    }
    const a=Math.abs((tx-x)*2/n.w),b=Math.abs((ty-y)*2/n.h)
    const scale=(round(n)?Math.hypot(a,b):n.kind==='diamond'?a+b:Math.max(a,b))||1
    return [x+(tx-x)/scale,y+(ty-y)/scale]
  }
  return [border(o.a,o.via||o.b),border(o.b,o.via||o.a)]
}
function midpoint(shapes,o){
  if(o.via) return o.via
  const [[x,y],[u,v]]=endpoints(shapes,o)
  return [(x+u)/2,(y+v)/2]
}
function drawLabel(g,o,cx,cy,width,height){
  if(!o.label) return
  const content=Array.from(o.label.trim()),cap=Math.max(4,Math.floor(width/9.5))
  const lines=[]
  while(content.length){
    let n=cap
    if(content.length>n){
      const space=content.slice(0,n+1).lastIndexOf(' ')
      if(space>cap*.25) n=space
    }
    lines.push(content.splice(0,n).join('').trim())
    if(content[0]===' ') content.shift()
  }
  const size=clamp(height/(lines.length||1)*.8,10,18)
  const count=Math.min(lines.length,Math.max(1,Math.floor(height/(size*1.2))))
  for(let i=0;i<count;i++){
    const line=lines[i]+(i===count-1&&count<lines.length?'…':'')
    const text=svg('text',{x:cx,y:cy+(i-(count-1)*.5)*size*1.2,'font-size':size,
      'dominant-baseline':'central','text-anchor':'middle','class':'dg-label'},line)
    if(edge(o)) text.setAttribute('class','dg-label dg-over')
    g.append(text)
  }
}
// Only static constellation art is inserted as markup. The shared model-side
// parser must not depend on a browser module or a particular device inventory.
let art,artReady
function drawEntity(g,o){
  const {cx,cy,r,space}=orbit(o)
  g.append(svg('rect',{x:o.x,y:o.y,width:o.w,height:o.h,fill:'transparent'}),
    svg('circle',{cx,cy,r,class:'dg-node dg-orbit'}))
  const icon=svg('g',{transform:'translate('+cx+' '+cy+') scale('+r/14+') translate(-12 -12)',class:'dg-icon'})
  if(o.kind==='human'||o.kind==='machine'){
    const display=()=>{
      icon.innerHTML=art(o.kind==='human'?'person':o.platform)
      // A nested SVG uses its own viewport in the diagram's coordinate space.
      icon.firstElementChild.setAttribute('width',24)
      icon.firstElementChild.setAttribute('height',24)
    }
    if(art) display()
    else{
      icon.append(svg('path',{d:icons[o.kind]}))
      artReady??=import('/constellation.js').then(module=>{art=module.constellationArt}).catch(()=>{})
      artReady.then(()=>{if(art && icon.isConnected) display()})
    }
  }else if(o.kind==='luma'){
    icon.append(svg('image',{href:'/orb.png',width:24,height:24}),
      svg('path',{d:'M8 10v1m8-1v1m-6 2q2 3 4 0',stroke:'#143934'}))
  }else icon.append(svg('path',{d:icons[o.kind]}))
  g.append(icon)
  drawLabel(g,o,cx,o.y+(o.h+space)/2,o.w,o.h-space)
}
const shapeTitle=o=>o.id+' · '+labels[o.kind]+
  (o.kind==='arrow'?' '+coord(o.a)+' → '+coord(o.b):'')+(o.label?' · '+o.label:'')
function paint(surface,shapes,selected,editable=false,preview){
  const children=[]
  const objects=preview?[preview]:[...shapes.filter(edge),...shapes.filter(n=>!edge(n))]
  for(const o of objects){
    const draft=o.id==='draft',focus=o.id===selected && !draft
    const g=svg('g',{'data-shape':o.id,'data-kind':o.kind,class:'dg-shape'+(focus?' dg-active':'')+(draft?' dg-draft':'')})
    g.append(svg('title',{},shapeTitle(o)))
    if(o.instructions) g.append(svg('desc',{},o.instructions))
    if(edge(o)){
      const [[x1,y1],[x2,y2]]=endpoints(shapes,o)
      const [mx,my]=midpoint(shapes,o),[tx,ty]=o.via||[x1,y1]
      const d='M'+x1+' '+y1+(o.via?'L'+mx+' '+my:'')+'L'+x2+' '+y2
      g.append(svg('path',{d,class:'dg-edge'}))
      if(o.kind==='arrow') g.append(svg('path',{d:'M-14 -6L0 0L-14 6',class:'dg-edge',
        transform:'translate('+x2+' '+y2+') rotate('+Math.atan2(y2-ty,x2-tx)*180/Math.PI+')'}))
      drawLabel(g,o,mx,my<40?my+26:my-26,215,48)
      if(editable) g.append(svg('path',{d,class:'dg-hit'}))
      if(focus) for(const [handle,cx,cy] of [['via',mx,my],['a',x1,y1],['b',x2,y2]]){
        const grip=svg('circle',{cx,cy,r:10,class:'dg-handle','data-handle':handle,'data-shape':o.id})
        // An end is reached by Tab, and Enter on it moves it to another shape.
        if(editable && handle!=='via'){
          grip.setAttribute('tabindex','0')
          grip.setAttribute('role','button')
          grip.setAttribute('aria-label',(handle==='a'?'Start':'End')+' of '+o.id+', at '+coord(o[handle])+'. Press Enter to move it.')
        }
        children.push(grip)
      }
    }else if(entities.includes(o.kind)){
      drawEntity(g,o)
    }else{
      const {x,y,w,h}=o,[cx,cy]=center(o)
      const shape=o.kind==='diamond'?svg('polygon',{points:[[cx,y],[x+w,cy],[cx,y+h],[x,cy]].join(' ')}):
        round(o)?svg('ellipse',{cx,cy,rx:w/2,ry:h/2}):svg('rect',{x,y,width:w,height:h,rx:10})
      shape.setAttribute('class',o.kind==='text'?'dg-text':'dg-node')
      g.append(shape)
      const scale=o.kind==='diamond'?.58:round(o)?.76:.92
      drawLabel(g,o,cx,cy,w*scale,h*scale)
    }
    if(focus&&!edge(o)) children.push(svg('rect',{x:o.x+o.w-10,y:o.y+o.h-10,width:20,height:20,rx:5,class:'dg-handle','data-handle':'size','data-shape':o.id}))
    children.push(g)
  }
  if(preview) surface.append(...children)
  else surface.replaceChildren(...children.filter(n=>!n.hasAttribute('data-handle')),...children.filter(n=>n.hasAttribute('data-handle')))
}
function surface(){
  return svg('svg',{viewBox:'0 0 960 600',class:'dg-surface',xmlns:'http://www.w3.org/2000/svg'})
}
// Preserve source order and geometry even when the preview is cropped or zoomed.
const previewShapes=new WeakMap()
export function diagramPreview(block){
  const shapes=parseDiagram(block)
  if(!shapes) return null
  const image=surface()
  previewShapes.set(image,shapes)
  image.setAttribute('role','img')
  image.setAttribute('aria-label','Diagram. '+shapes.map(o=>o.id+' '+o.kind+' '+(edge(o)?coord(o.a)+' to '+coord(o.b)+' ':'')+
    o.label+(o.instructions?' — '+o.instructions:'')).join('. '))
  paint(image,shapes)
  return image
}

const zoomControls='<div class="dg-zoom">'+
    '<button type="button" data-dg="out" aria-label="Zoom out">−</button><button type="button" data-dg="fit" title="Fit canvas" aria-label="Fit canvas">100%</button>'+
    '<button type="button" data-dg="in" aria-label="Zoom in">+</button></div>'
// Read-only drawings share the editor's controls. Keep the dialog under its
// source so leaving a conversation or closing a note removes the view too.
export function diagramReader(image){
  const wrap=document.createElement('span'),open=document.createElement('button')
  wrap.className='dg-reader'
  open.type='button'
  open.className='dg-expand'
  open.title='Expand diagram'
  open.setAttribute('aria-label',open.title)
  open.setAttribute('aria-haspopup','dialog')
  open.append(svg('svg',{viewBox:'0 0 24 24','aria-hidden':true}))
  open.firstChild.append(svg('path',{d:'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6'}))
  wrap.append(image,open)
  open.onclick=()=>{
    const dialog=document.createElement('dialog')
    dialog.className='dg-editor dg-viewer'
    dialog.setAttribute('aria-label','Diagram preview')
    dialog.innerHTML='<header>'+zoomControls+'<button type="button" data-dg="close">Close</button></header>'+
      '<div class="dg-viewport" role="region" aria-label="Drawing" tabindex="0"></div>'
    const view=dialog.querySelector('.dg-viewport')
    const shapes=previewShapes.get(image)
    dialog.querySelector('[data-dg=close]').before(exportControls(()=>({kind:'diagram',shapes})))
    const notes=shapes.filter(o=>o.instructions)
    if(notes.length){
      const details=document.createElement('details'),summary=document.createElement('summary'),list=document.createElement('dl')
      details.className='dg-instructions'
      details.open=true
      summary.textContent='Instructions ('+notes.length+')'
      list.tabIndex=0
      for(const note of notes){
        const title=document.createElement('dt'),body=document.createElement('dd')
        title.textContent=shapeTitle(note)
        body.textContent=note.instructions
        list.append(title,body)
      }
      details.append(summary,list)
      view.after(details)
    }
    const button=key=>dialog.querySelector('[data-dg="'+key+'"]')
    let scale=1
    function zoom(next){
      const x=(view.scrollLeft+view.clientWidth/2)/scale
      const y=(view.scrollTop+view.clientHeight/2)/scale
      scale=clamp(next,1,8)
      view.style.setProperty('--magnification',scale)
      view.scrollLeft=x*scale-view.clientWidth/2
      view.scrollTop=y*scale-view.clientHeight/2
      button('out').disabled=scale===1
      button('in').disabled=scale===8
      button('fit').textContent='Fit · '+scale*100+'%'
    }
    button('in').onclick=()=>zoom(scale*2)
    button('out').onclick=()=>zoom(scale/2)
    button('fit').onclick=()=>zoom(1)
    button('close').onclick=()=>dialog.close()
    dialog.onkeydown=e=>e.stopPropagation()
    dialog.onclose=()=>{open.before(image);dialog.remove()}
    wrap.append(dialog)
    view.append(image)
    dialog.showModal()
    zoom(1)
    view.focus({preventScroll:true})
  }
  return wrap
}

const labels={select:'Select',box:'Rectangle',oval:'Ellipse',circle:'Circle',diamond:'Decision',text:'Text',arrow:'Arrow',line:'Line',
  human:'Human',luma:'Luma intelligence',machine:'Machine',phase:'Phase',result:'Result'}
const icons={
  human:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2',
  luma:'M12 3Q12 12 3 12Q12 12 12 21Q12 12 21 12Q12 12 12 3M19 2v5m-2.5-2.5h5',
  machine:'M3 4h18v13H3ZM8 21h8m-4-4v4',phase:'M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4',
  result:'M4 12l5 5L20 6',
  select:'M5 3l14 10-7 1-3 7z',box:'M3 5h18v14H3z',oval:'M21 12a9 7 0 1 1-18 0 9 7 0 1 1 18 0',
  circle:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  diamond:'M12 2l10 10-10 10L2 12z',text:'M5 7V4h14v3m-7-3v16m-4 0h8',arrow:'M4 20L20 4M7 4h13v13',
  line:'M4 20L20 4',undo:'M3 11h11a6 6 0 0 1 0 12M9 5l-6 6 6 6',redo:'M21 11H10a6 6 0 0 0 0 12M15 5l6 6-6 6',
  remove:'M4 7h16M9 7V4h6v3m3 0-1 14H7L6 7m4 4v6m4-6v6'
}
export function editDiagram({block='',maxLength=5000,signal,allowDelete=false,devices=[],references,mark:given=0,watch,copy}={}){
  if(signal?.aborted) return Promise.resolve(null)
  let shapes=block?parseDiagram(block):[]
  if(!shapes) throw Error('This drawing has unsupported shapes. Edit its source first.')
  const d=document.createElement('dialog')
  d.className='dg-editor'
  d.setAttribute('aria-label','Diagram editor')
  d.innerHTML='<header><h2>Diagram</h2><div><button type="button" data-dg="cancel">Cancel</button><button type="button" data-dg="apply">Insert diagram</button></div></header>'+
    '<div class="dg-palette" role="group" aria-label="Entities"></div>'+
    '<div class="dg-tools" role="group" aria-label="Drawing tools"></div>'+
    '<div class="dg-area"><div class="dg-frame"></div></div>'+
    '<div class="dg-inspector"><select aria-label="Selected object"></select><input aria-label="Label" maxlength="140" placeholder="Label" autocomplete="off">'+
    '<textarea aria-label="Instructions" maxlength="400" rows="2" placeholder="Instructions for this object (optional)"></textarea></div>'+
    '<div class="dg-footer"><span role="status"></span><span class="dg-count"></span>'+zoomControls+'</div>'+
    '<div class="dg-discard" hidden><strong>Discard your changes?</strong><button type="button" data-dg="keep">Keep editing</button><button type="button" data-dg="discard">Discard</button></div>'
  const find=q=>d.querySelector(q),tools=find('.dg-tools'),palette=find('.dg-palette'),canvas=surface(),field=find('input'),select=find('select')
  const instructions=find('textarea')
  const mentions=references && instructionMentions(instructions,references)
  if(mentions) instructions.after(mentions.element)
  const btn=k=>find('[data-dg="'+k+'"]'),hint=find('[role=status]'),confirm=find('.dg-discard')
  const downloads=exportControls(()=>({kind:'diagram',shapes}))
  find('.dg-zoom').before(downloads)
  const machines=document.createElement('select')
  machines.setAttribute('aria-label','Machine')
  const options=((typeof devices==='function'?devices():devices)||[]).map(({name,platform})=>({
    label:String(name||'Machine').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,140),
    platform:platforms.includes(platform)?platform:undefined
  }))
  machines.add(new Option(options.length?'Machine':'No machines',''))
  if(!options.length) machines.title='Pair a machine to add it to your diagram.'
  options.forEach((o,index)=>machines.add(new Option(o.label,String(index))))
  machines.disabled=!options.length
  machines.onchange=()=>{choose(machines.value?'machine':'select');canvas.focus({preventScroll:true})}
  let zoom=1,origin=[0,0]
  function frame(level,x,y){
    zoom=clamp(level,1,4)
    const w=W/zoom,h=H/zoom
    origin=[clamp(x,0,W-w),clamp(y,0,H-h)]
    canvas.setAttribute('viewBox',[...origin,w,h].join(' '))
    btn('fit').textContent='Fit · '+Math.round(zoom*100)+'%'
    btn('out').disabled=zoom===1
    btn('in').disabled=zoom===4
  }
  function magnify(level){
    const n=item(),[x,y]=n&&!edge(n)?center(n):[origin[0]+W/(2*zoom),origin[1]+H/(2*zoom)]
    frame(level,x-W/(2*level),y-H/(2*level))
    update()
  }
  btn('in').onclick=()=>magnify(zoom*2)
  btn('fit').onclick=()=>{
    if(!shapes.length) return magnify(1)
    // Bounds include bends, arrows and labels. Keep a small margin for handles.
    const {x,y,width,height}=canvas.getBBox()
    const level=clamp(Math.min(W/(width+56),H/(height+56)),1,4)
    frame(level,x+width/2-W/(2*level),y+height/2-H/(2*level))
    update()
  }
  btn('out').onclick=()=>magnify(zoom/2)
  frame(1,0,0)
  const undo=[],redo=[]
  let initial=encodeDiagram(shapes)
  let selected=shapes[0]?.id,tool='select',pending,saved=null,lastInput,focusBefore
  let gestures,moving=null,full=false,copied=false,base=null,current=block,card=null,mark=0
  const item=()=>shapes.find(o=>o.id===selected)
  const limit=Math.min(maxLength,8000)
  const snap=()=>({value:structuredClone(shapes),selected})
  // An ID is given once: above the mark of the drawing and above every row that stands there (Contract 5.16, 2).
  const rank=id=>26*(id.length>1?Number(id.slice(1))+1:0)+id.charCodeAt(0)-64
  const top=()=>shapes.reduce((most,o)=>Math.max(most,rank(o.id)),mark)
  mark=Math.max(Number(given)||0,top())
  const drawing=()=>encodeDiagram(shapes)
  // The block as it was opened, row by row. A save writes the rows that changed, and every other byte stays.
  function setBase(text){
    base=null
    const read=text?project(text,{id:'d',revision:0}):null
    if(!read?.ok) return
    const listed=[...read.nodes,...read.edges].sort((a,b)=>a.span.start-b.span.start)
    const held=new Map((parseDiagram(text)||[]).map(o=>[o.id,rowText(o)]))
    const rows=listed.map(({own,span})=>({id:own,text:text.slice(span.start,span.end),same:held.get(own),
      sep:/^\r?\n/.exec(text.slice(span.end))[0]}))
    base={head:text.slice(0,listed[0].span.start),rows,tail:text.slice(listed.at(-1).span.end+rows.at(-1).sep.length)}
  }
  function output(){
    if(!base) return drawing()
    const now=new Map(shapes.map(o=>[o.id,o]))
    let made=base.head
    for(const row of base.rows){
      const o=now.get(row.id)
      if(!o) continue
      now.delete(row.id)
      const text=rowText(o)
      made+=(text===row.same?row.text:text)+row.sep
    }
    for(const o of now.values()) made+=rowText(o)+base.rows.at(-1).sep
    return made+base.tail
  }
  setBase(block)
  // After Z99 no ID is left. The copy is a new diagram whose shapes are named from A on.
  const again=document.createElement('button')
  again.type='button'
  again.dataset.dg='copy'
  again.textContent='Make a copy'
  again.hidden=true
  hint.after(again)
  again.onclick=()=>{
    const text=renumber(output()),made=parseDiagram(text)
    if(!made) return
    shapes=made
    setBase(text)
    mark=0
    mark=top()
    undo.length=redo.length=0
    full=false
    copied=true
    btn('apply').textContent='Save as a copy'
    selected=undefined
    choose('select')
  }
  function update(){
    paint(canvas,shapes,selected,true)
    const value=output()
    const over=value.length>limit
    const target=item()
    select.replaceChildren(new Option('Select object',''),...shapes.map(o=>new Option(o.id+' · '+(o.label||labels[o.kind]),o.id)))
    select.value=selected??''
    field.disabled=!target
    if(field.value!==(target?.label||'')) field.value=target?.label||''
    instructions.disabled=!target
    if(instructions.value!==(target?.instructions||'')) instructions.value=target?.instructions||''
    mentions?.refresh()
    btn('undo').disabled=!undo.length
    btn('redo').disabled=!redo.length
    btn('remove').disabled=!target
    btn('apply').disabled=!shapes.length || over || !!pending
    downloads.inert=!shapes.length || !!pending
    find('.dg-count').textContent=shapes.length+' / 80'
    hint.textContent=over?'Shorten by '+(value.length-limit)+' characters to fit.':pending?'Choose the other end. Escape cancels.':
      edge({kind:tool})?'Connect two shapes or points.':tool!=='select'?'Tap to place or drag to size.':
      target&&edge(target)?'Drag the middle to bend or an end to reconnect.':
      zoom>1?'Drag empty space to pan.':!shapes.length?'Choose a shape to start.':'Drag to move. Double-click to edit a label.'
    if(full) hint.textContent='Every ID up to Z99 has been used in this drawing. Make a copy to go on.'
    again.hidden=!full
    if(moving){
      const n=others(shapes.find(o=>o.id===moving.id),moving.end)[moving.to]
      canvas.querySelector('g[data-shape="'+n.id+'"]')?.classList.add('dg-target')
      hint.textContent='Move the '+(moving.end==='a'?'start':'end')+' of '+moving.id+' to '+n.id+(n.label?' · '+n.label:'')+
        '. Enter connects, Escape cancels.'
    }
    for(const b of d.querySelectorAll('button[aria-pressed]')) b.setAttribute('aria-pressed',String(b.dataset.dg===tool))
    if(tool!=='machine') machines.value=''
    canvas.classList.toggle('dg-draw',tool!=='select')
  }
  function choose(next){
    pending=lastInput=moving=null
    tool=next
    if(tool!=='select') selected=undefined
    update()
  }
  function record(before){
    if(encodeDiagram(before.value)===drawing()) return
    undo.push(before)
    if(undo.length>100) undo.shift()
    redo.length=0
  }
  function restore(source,dest){
    if(!source.length) return
    dest.push(snap())
    const entry=source.pop()
    shapes=entry.value
    selected=entry.selected
    choose('select')
  }
  function remove(){
    if(!item()) return
    const before=snap()
    shapes=shapes.filter(o=>o.id!==selected && o.a!==selected && o.b!==selected)
    selected=undefined
    record(before)
    choose('select')
    canvas.focus()
  }
  function add(o){
    if(shapes.length>=80){choose('select');hint.textContent='Remove an object to add another.';return}
    const next=idAfter(top())
    if(!next){full=true;choose('select');return}
    const before=snap()
    mark=next.mark
    selected=next.own
    shapes.push({...o,id:selected,label:o.label||''})
    record(before)
    choose('select')
    if(o.kind==='text') field.focus()
  }
  const historyActions={undo:()=>restore(undo,redo),redo:()=>restore(redo,undo),remove}
  for(const [key,path] of Object.entries(icons)){
    if(key==='machine'){palette.append(machines);continue}
    const b=document.createElement('button'),icon=svg('svg',{viewBox:'0 0 24 24','aria-hidden':'true'})
    b.type='button';b.dataset.dg=key
    const name=labels[key]||({undo:'Undo',redo:'Redo',remove:'Delete'})[key]
    b.title=name
    b.setAttribute('aria-label',name)
    icon.append(svg('path',{d:path}))
    b.append(icon)
    if(labels[key]) b.setAttribute('aria-pressed','false')
    b.onclick=()=>{
      if(gestures.active()==='item') return
      if(labels[key]){choose(key);canvas.focus({preventScroll:true})}
      else historyActions[key]()
    }
    if(entities.includes(key)){
      b.append(name)
      palette.append(b)
    }else tools.append(b)
  }
  function bounded(o,x,y){
    o.x=clamp(Math.round(x),0,W-o.w)
    o.y=clamp(Math.round(y),0,H-o.h)
    return o
  }
  function move(o,src,dx,dy){
    if(!edge(o)) return bounded(o,src.x+dx,src.y+dy)
    if(typeof src.a==='string' && typeof src.b==='string'){
      const [x,y]=midpoint(shapes,src)
      return bend(o,[clamp(Math.round(x+dx),0,W),clamp(Math.round(y+dy),0,H)])
    }
    for(const key of ['a','b','via']) if(Array.isArray(src[key])){
      const [x,y]=src[key]
      o[key]=[clamp(x+dx,0,W),clamp(y+dy,0,H)]
    }
  }
  function bend(o,p){
    delete o.via
    const [x,y]=midpoint(shapes,o)
    if(Math.hypot(p[0]-x,p[1]-y)>6) o.via=p
  }
  const spot=({x,y})=>[clamp(Math.round(x),0,W),clamp(Math.round(y),0,H)]
  const location=e=>spot(gestures.to(e.clientX,e.clientY))
  function endpoint(p){
    const [x,y]=p
    return shapes.findLast(o=>!edge(o)&&x>=o.x-6&&x<=o.x+o.w+6&&y>=o.y-6&&y<=o.y+o.h+6)?.id||p
  }
  function node(start,finish,dragged){
    const [x,y]=start,[u,v]=finish,entity=entities.includes(tool)
    let w=dragged?clamp(Math.abs(u-x),48,W):166
    let h=dragged?clamp(Math.abs(v-y),36,H):entity?122:tool==='text'?44:86
    if(tool==='circle') w=h=dragged?Math.min(Math.max(w,h),H):112
    const info=tool==='machine'?options[machines.value]:{label:entity?labels[tool]:''}
    return bounded({kind:tool,w,h,...info},dragged?(u<x?x-w:x):x-w/2,dragged?(v<y?y-h:y):y-h/2)
  }
  function preview(start,p){
    // Keep the original target under the pointer and update only the draft.
    canvas.querySelector('.dg-draft')?.remove()
    canvas.querySelector('.dg-target')?.classList.remove('dg-target')
    if(!edge({kind:tool})) return paint(canvas,shapes,null,false,{id:'draft',...node(start,p,true)})
    const a=pending??endpoint(start),b=endpoint(p)
    if(coord(a)===coord(b)) return
    if(typeof b==='string') canvas.querySelector('g[data-shape="'+b+'"]').classList.add('dg-target')
    paint(canvas,shapes,null,false,{kind:tool,id:'draft',label:'',a,b})
  }
  function create(start,finish,dragged){
    if(edge({kind:tool})){
      const a=pending??endpoint(start),b=endpoint(finish)
      if(coord(a)===coord(b)){pending=a;selected=typeof a==='string'?a:undefined;update();return}
      return add({kind:tool,a,b})
    }
    add(node(start,finish,dragged))
  }
  canvas.setAttribute('tabindex','0')
  canvas.setAttribute('role','group')
  canvas.setAttribute('aria-label','Drawing canvas. Enter places a shape, Tab reaches object selection. Arrow keys move. Delete removes.')
  find('.dg-frame').append(canvas)
  // The rule for a drag is web/canvas-gestures.js: nothing is written before the release, and a drag is one edit.
  function view(){
    const m=canvas.getScreenCTM(),r=canvas.getBoundingClientRect()
    return {scale:m.a,x:m.e-r.left-(canvas.clientLeft||0),y:m.f-r.top-(canvas.clientTop||0)}
  }
  const grips=o=>{
    if(!edge(o)) return [['size',o.x+o.w,o.y+o.h]]
    const [a,b]=endpoints(shapes,o)
    return [['via',...midpoint(shapes,o)],['a',...a],['b',...b]]
  }
  // How far a point is from the line of an edge, its bend included.
  function off(o,[x,y]){
    const [a,b]=endpoints(shapes,o),points=o.via?[a,o.via,b]:[a,b]
    let least=Infinity
    for(let i=1;i<points.length;i++){
      const [x1,y1]=points[i-1],[x2,y2]=points[i],dx=x2-x1,dy=y2-y1
      const t=clamp(((x-x1)*dx+(y-y1)*dy)/(dx*dx+dy*dy||1),0,1)
      least=Math.min(least,Math.hypot(x-x1-t*dx,y-y1-t*dy))
    }
    return least
  }
  function hit(x,y,type){
    // A tool draws wherever the press is, on a shape too.
    if(tool!=='select') return {kind:'node',id:'draft',end:null}
    const under=document.elementFromPoint(x,y),found=canvas.contains(under)?under.closest('[data-shape]'):null
    let id=found?.dataset.shape,end=found?.dataset.handle||null
    const direct=shapes.find(o=>o.id===id)
    // A finger reaches 44 pixels at least: by nearness, without a larger drawing. A handle or a node in reach goes
    // before the line under the finger.
    if(type==='touch' && !end && (!direct||edge(direct))){
      const at=gestures.to(x,y),p=[at.x,at.y],span=22/view().scale,o=item()
      let grip,least=span
      if(o) for(const [name,gx,gy] of grips(o)){
        const far=Math.hypot(p[0]-gx,p[1]-gy)
        if(far<=least){grip=name;least=far}
      }
      let nearest,close=Infinity
      for(const n of shapes) if(!edge(n)){
        const [cx,cy]=center(n),dx=Math.abs(p[0]-cx),dy=Math.abs(p[1]-cy)
        if(dx>Math.max(n.w/2,span)||dy>Math.max(n.h/2,span)) continue
        const far=Math.hypot(Math.max(dx-n.w/2,0),Math.max(dy-n.h/2,0))
        if(far<=close){nearest=n;close=far}
      }
      if(grip && least<=close) return {kind:'handle',id:o.id,end:grip}
      if(nearest) id=nearest.id
      else if(!id){
        let wire
        least=span
        for(const n of shapes) if(edge(n)){
          const far=off(n,p)
          if(far<=least){wire=n;least=far}
        }
        id=wire?.id
      }
    }
    return id?{kind:end?'handle':edge(shapes.find(o=>o.id===id))?'edge':'node',id,end}:null
  }
  // The press: nothing a person sees changes here, and no edit is made.
  function press({id,end},at){
    const start=spot(at)
    if(id==='draft') return {start}
    const o=shapes.find(n=>n.id===id)
    if(!o) return null
    // The offset between the finger and a handle at the press is kept.
    const grip=end && end!=='size' && grips(o).find(([name])=>name===end)
    return {id,end,start,before:snap(),src:structuredClone(o),lead:grip?[start[0]-grip[1],start[1]-grip[2]]:[0,0]}
  }
  function shift({id,end,start,src,lead},at){
    const p=spot(at),dx=p[0]-start[0],dy=p[1]-start[1],o=shapes.find(n=>n.id===id)
    const q=[clamp(Math.round(p[0]-lead[0]),0,W),clamp(Math.round(p[1]-lead[1]),0,H)]
    selected=id
    if(end==='size'){
      if(o.kind==='circle') o.w=o.h=clamp(src.w+(Math.abs(dx)>Math.abs(dy)?dx:dy),48,Math.min(W-o.x,H-o.y))
      else{o.w=clamp(src.w+dx,48,W-o.x);o.h=clamp(src.h+dy,30,H-o.y)}
    }
    else if(end==='via') bend(o,q)
    else if(end) o[end]=endpoint(q)
    else move(o,src,dx,dy)
  }
  function slide(session,at){
    session.moved=true
    if(!session.id) return preview(session.start,spot(at))
    shift(session,at)
    paint(canvas,shapes,selected)
  }
  function land(session,at){
    if(!session.id) return create(session.start,spot(at),true)
    shift(session,at)
    if(shapes.length && !parseDiagram(drawing())) shapes=session.before.value
    record(session.before)
    canvas.focus({preventScroll:true})
    update()
  }
  function back(session){
    if(!session.moved) return
    if(session.id){shapes=session.before.value;selected=session.before.selected}
    update()
  }
  function touch(target,e){
    lastInput=moving=null
    canvas.focus({preventScroll:true})
    if(target?.id==='draft'){
      const p=location(e)
      return create(p,p,false)
    }
    selected=target?.id
    update()
  }
  gestures=createGestures({element:canvas,hit,view,begin:press,move:slide,commit:land,cancel:back,tap:touch,
    pan({dx,dy}){
      if(zoom===1) return
      const {scale}=view()
      frame(zoom,origin[0]-dx/scale,origin[1]-dy/scale)
    },
    // The point under the fingers stays where it is on the screen, within the limits of the zoom.
    zoom({scale,at}){
      const level=clamp(zoom*scale/view().scale,1,4),keep=zoom/level
      if(level===zoom) return
      frame(level,at.x-(at.x-origin[0])*keep,at.y-(at.y-origin[1])*keep)
      update()
    }})
  // A line whose first end is chosen follows the mouse until the second press.
  canvas.onpointermove=e=>{if(gestures.active()==='none' && pending && e.isPrimary) preview(null,location(e))}
  canvas.onpointerleave=()=>{if(gestures.active()!=='item' && pending) paint(canvas,shapes,selected,true)}
  canvas.ondblclick=()=>{if(item()){field.focus();field.select()}}
  for(const [input,key,valid] of [[field,'label',validLabel],[instructions,'instructions',validInstructions]]){
    input.oninput=()=>{
      const target=item(),value=input.value
      if(!target) return
      if(!valid(value)){input.value=target[key]||'';return}
      if(value===(target[key]||'')) return
      const before=snap()
      if(key==='instructions' && !value) delete target.instructions
      else target[key]=value
      if(lastInput!==input) record(before)
      lastInput=input
      update()
    }
    input.onblur=()=>{lastInput=null}
  }
  select.onchange=()=>{
    const id=select.value
    const obj=shapes.find(n=>n.id===id)
    if(zoom>1 && obj&&!edge(obj)){
      const [x,y]=center(obj)
      frame(zoom,x-W/(2*zoom),y-H/(2*zoom))
    }
    if(edge({kind:tool})&&id&&!edge(shapes.find(o=>o.id===id))){
      if(pending && pending!==id) return add({kind:tool,a:pending,b:id})
      selected=pending=id
      update()
    }else{
      selected=id
      choose('select')
      if(obj) canvas.focus({preventScroll:true})
    }
  }
  // An end of a line goes to another shape by key, and the row keeps its ID, label and instructions.
  const others=(o,end)=>shapes.filter(n=>!edge(n) && n.id!==o[end==='a'?'b':'a'])
  function aim(o,end){
    const list=others(o,end)
    if(!list.length){hint.textContent='There is no other shape to connect to.';return}
    moving={id:o.id,end,to:Math.max(0,list.findIndex(n=>n.id===o[end]))}
    canvas.focus({preventScroll:true})
    update()
  }
  function steer(e){
    const o=shapes.find(n=>n.id===moving.id),list=others(o,moving.end),key=e.key
    const step=key==='Tab'?(e.shiftKey?-1:1):({ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1})[key]
    if(step){
      e.preventDefault()
      moving.to=(moving.to+step+list.length)%list.length
      return update()
    }
    if(key!=='Enter') return
    e.preventDefault()
    const before=snap()
    o[moving.end]=list[moving.to].id
    record(before)
    moving=null
    update()
  }
  canvas.onkeydown=e=>{
    const key=e.key,o=item()
    if(moving) return steer(e)
    const grip=e.target?.dataset?.handle
    if(key==='Enter' && o && (grip==='a'||grip==='b')){e.preventDefault();return aim(o,grip)}
    if(key==='Enter' && tool!=='select'){
      e.preventDefault()
      const p=[180+(shapes.length%4)*200,100+(Math.floor(shapes.length/4)%4)*128]
      return create(p,p,false)
    }
    if(!o) return
    if(key==='Enter'){e.preventDefault();field.focus();field.select()}
    const dir=({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowDown:[0,1],ArrowUp:[0,-1]})[key]
    if(!Array.isArray(dir)) return
    e.preventDefault()
    const before=snap(),step=e.shiftKey?10:1
    move(o,structuredClone(o),dir[0]*step,dir[1]*step)
    if(parseDiagram(drawing())) record(before)
    else shapes=before.value
    update()
  }
  let deleting=false
  function confirmClose(remove=false){
    if(!remove && drawing()===initial) return d.close()
    deleting=remove
    const question=remove?'Delete this diagram from the note?':'Discard your changes?'
    confirm.querySelector('strong').textContent=question
    confirm.setAttribute('role','alertdialog')
    confirm.setAttribute('aria-modal','true')
    confirm.setAttribute('aria-label',question)
    btn('discard').textContent=remove?'Delete diagram':'Discard'
    focusBefore=document.activeElement
    confirm.hidden=false
    for(const node of d.children) if(node!==confirm) node.inert=true
    btn('keep').focus()
  }
  btn('keep').onclick=()=>{
    confirm.hidden=true
    for(const node of d.children) node.inert=false
    focusBefore?.focus()
  }
  btn('discard').onclick=()=>{
    if(deleting) saved=''
    d.close()
  }
  btn('cancel').onclick=()=>confirmClose()
  if(block) btn('apply').textContent='Update diagram'
  if(block && allowDelete){
    const remove=document.createElement('button')
    remove.type='button'
    remove.dataset.dg='delete-diagram'
    remove.append(btn('remove').firstElementChild.cloneNode(true),'Delete diagram')
    remove.onclick=()=>confirmClose(true)
    find('h2').after(remove)
  }
  btn('apply').onclick=()=>{
    if(!shapes.length||!parseDiagram(drawing())||output().length>limit) return
    // A copy is a new diagram: it goes to the caller that takes copies, and the block stays as it is.
    if(copied && copy) copy(output())
    else saved=output()
    d.close()
  }
  d.oncancel=e=>{
    e.preventDefault()
    if(!confirm.hidden) btn('keep').click()
    else if(moving){moving=null;update()}
    else if(pending||tool!=='select') choose('select')
    else confirmClose()
  }
  d.onkeydown=e=>{
    e.stopPropagation()
    if(!confirm.hidden || e.isComposing || gestures.active()==='item') return
    if(['Delete','Backspace'].includes(e.key) && !e.target.closest('input,select,textarea,[contenteditable]')){
      e.preventDefault()
      if(item() && tool==='select') remove()
      return
    }
    if((e.metaKey||e.ctrlKey)&&!e.altKey){
      const key=e.key.toLowerCase()
      if(key==='enter'){e.preventDefault();btn('apply').click()}
      if(key==='z'||key==='y'){
        e.preventDefault()
        if(e.shiftKey||key==='y') restore(redo,undo)
        else restore(undo,redo)
      }
    }
  }
  // A caller that watches tells the editor each time the drawing changed elsewhere. A drag ends before anything is
  // drawn. Work of the person stays until the card is answered.
  function adopt(next,theirs){
    shapes=theirs
    setBase(next)
    current=next
    initial=drawing()
    mark=Math.max(mark,top())
    selected=shapes[0]?.id
  }
  function ask(next,theirs){
    card?.()
    if(!confirm.hidden) btn('keep').click()
    const host=document.createElement('div')
    host.className='dg-changed'
    for(const node of d.children) node.inert=true
    d.append(host)
    const done=()=>{
      card=null
      host.remove()
      for(const node of d.children) node.inert=false
      canvas.focus({preventScroll:true})
    }
    choiceCard(host,{kind:'conflict',mine:output(),theirs:theirs?next:null,base:current},{
      both(){done();copied=true;btn('apply').textContent='Save as a copy';update()},
      keep(){done();current=next;update()},
      discard(){
        done()
        if(!theirs) return d.close()
        const before=snap()
        adopt(next,theirs)
        record(before)
        choose('select')
      }
    })
    card=()=>host.remove()
  }
  function changed(next){
    gestures.drop()
    if(copied || next===current) return
    const theirs=typeof next==='string'?parseDiagram(next):null
    if(card || !theirs || drawing()!==initial || pending) return ask(next,theirs)
    adopt(next,theirs)
    undo.length=redo.length=0
    choose('select')
    hint.textContent='This drawing changed elsewhere. It shows the new one now.'
  }
  const stop=watch?.(changed)
  return new Promise(resolve=>{
    const abort=()=>{saved=null;d.close()}
    signal?.addEventListener('abort',abort,{once:true})
    d.onclose=()=>{gestures.dispose();stop?.();card?.();mentions?.dispose();signal?.removeEventListener('abort',abort);d.remove();resolve(saved)}
    document.body.append(d)
    update()
    d.showModal()
    canvas.focus({preventScroll:true})
  })
}
