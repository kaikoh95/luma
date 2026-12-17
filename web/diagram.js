// The Markdown block is also the model input. Positions are top-left pixels,
// and connected endpoints follow node IDs. There is no executable SVG in storage.
const W=960,H=600,header='```luma-diagram',end=header.slice(0,3)
const edge=o=>o.kind==='line'||o.kind==='arrow'
const idPattern=/^[A-Z][0-9]{0,2}$/
const coord=p=>typeof p==='string'?p:p.join(',')
const validLabel=value=>typeof value==='string' && value.length<=140 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
export function encodeDiagram(shapes){
  const rows=shapes.map(o=>[o.id,o.kind,...(edge(o)?[coord(o.a),o.kind==='line'?'--':'->',coord(o.b)]:[o.x,o.y,o.w,o.h]),
    JSON.stringify(o.label)].join(' '))
  return [header,'canvas 960 600',...rows,end].join('\n')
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
    let label
    try{label=JSON.parse(line.slice(start))}catch{return null}
    if(!validLabel(label)) return null
    const o={id,kind,label}
    if(edge(o)){
      const point=p=>{
        if(idPattern.test(p)) return p
        if(!/^\d{1,3},\d{1,3}$/.test(p)) return
        const [x,y]=p.split(',').map(Number)
        if(x<=W&&y<=H) return [x,y]
      }
      if(parts.length!==3||parts[1]!== (kind==='arrow'?'->':'--')) return null
      o.a=point(parts[0]);o.b=point(parts[2])
      if(!o.a||!o.b||coord(o.a)===coord(o.b)) return null
    }else{
      if(!['box','text','oval','diamond'].includes(kind)||parts.length!==4||!parts.every(p=>/^\d{1,3}$/.test(p))) return null
      const [x,y,w,h]=parts.map(Number)
      if(w<30||h<24||x+w>W||y+h>H) return null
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
function endpoints(shapes,o){
  const lookup=p=>typeof p==='string'?shapes.find(n=>n.id===p):null
  const at=p=>lookup(p)?center(lookup(p)):p
  function border(p,q){
    const n=lookup(p)
    if(!n) return p
    const [x,y]=center(n),[tx,ty]=at(q)
    const a=Math.abs((tx-x)*2/n.w),b=Math.abs((ty-y)*2/n.h)
    const scale=(n.kind==='oval'?Math.hypot(a,b):n.kind==='diamond'?a+b:Math.max(a,b))||1
    return [x+(tx-x)/scale,y+(ty-y)/scale]
  }
  return [border(o.a,o.b),border(o.b,o.a)]
}
function drawLabel(g,o,cx,cy,width,height){
  if(!o.label) return
  const content=Array.from(o.label.trim()),cap=Math.max(4,Math.floor(width/10))
  const lines=[]
  while(content.length){
    let n=cap
    if(content.length>n){
      const space=content.slice(0,n+1).lastIndexOf(' ')
      if(space>cap*.45) n=space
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
function paint(surface,shapes,selected,editable=false){
  const children=[]
  for(const o of [...shapes.filter(edge),...shapes.filter(n=>!edge(n))]){
    const focus=o.id===selected
    const g=svg('g',{'data-shape':o.id,class:'dg-shape'+(focus?' dg-active':'')})
    g.append(svg('title',{},o.id+' · '+o.kind+(o.label?' · '+o.label:'')))
    if(edge(o)){
      const [[x1,y1],[x2,y2]]=endpoints(shapes,o)
      const line={x1,y1,x2,y2}
      g.append(svg('line',{...line,class:'dg-edge'}))
      if(o.kind==='arrow') g.append(svg('path',{d:'M-14 -6L0 0L-14 6',class:'dg-edge',
        transform:'translate('+x2+' '+y2+') rotate('+Math.atan2(y2-y1,x2-x1)*180/Math.PI+')'}))
      drawLabel(g,o,(x1+x2)/2,(y1+y2)/2,215,48)
      if(editable) g.append(svg('line',{...line,class:'dg-hit'}))
      if(focus) for(const [handle,cx,cy] of [['a',x1,y1],['b',x2,y2]])
        children.push(svg('circle',{cx,cy,r:10,class:'dg-handle','data-handle':handle,'data-shape':o.id}))
    }else{
      const {x,y,w,h}=o,[cx,cy]=center(o)
      const shape=o.kind==='diamond'?svg('polygon',{points:[[cx,y],[x+w,cy],[cx,y+h],[x,cy]].join(' ')}):
        o.kind==='oval'?svg('ellipse',{cx,cy,rx:w/2,ry:h/2}):svg('rect',{x,y,width:w,height:h,rx:10})
      shape.setAttribute('class',o.kind==='text'?'dg-text':'dg-node')
      g.append(shape)
      const scale=o.kind==='diamond'?.58:o.kind==='oval'?.76:.92
      drawLabel(g,o,cx,cy,w*scale,h*scale)
      if(focus) children.push(svg('rect',{x:x+w-10,y:y+h-10,width:20,height:20,rx:5,class:'dg-handle','data-handle':'size','data-shape':o.id}))
    }
    children.push(g)
  }
  surface.replaceChildren(...children.filter(n=>!n.hasAttribute('data-handle')),...children.filter(n=>n.hasAttribute('data-handle')))
}
function surface(){
  return svg('svg',{viewBox:'0 0 960 600',class:'dg-surface',xmlns:'http://www.w3.org/2000/svg'})
}
export function diagramPreview(block){
  const shapes=parseDiagram(block)
  if(!shapes) return null
  const image=surface()
  image.setAttribute('role','img')
  image.setAttribute('aria-label','Diagram. '+shapes.map(o=>o.id+' '+o.kind+' '+(edge(o)?coord(o.a)+' to '+coord(o.b)+' ':'')+o.label).join('. '))
  paint(image,shapes)
  return image
}

const labels={select:'Select',box:'Rectangle',oval:'Ellipse',diamond:'Decision',text:'Text',arrow:'Arrow',line:'Line'}
const icons={
  select:'M5 3l14 10-7 1-3 7z',box:'M3 5h18v14H3z',oval:'M21 12a9 7 0 1 1-18 0 9 7 0 1 1 18 0',
  diamond:'M12 2l10 10-10 10L2 12z',text:'M5 7V4h14v3m-7-3v16m-4 0h8',arrow:'M4 20L20 4M7 4h13v13',
  line:'M4 20L20 4',undo:'M3 11h11a6 6 0 0 1 0 12M9 5l-6 6 6 6',redo:'M21 11H10a6 6 0 0 0 0 12M15 5l6 6-6 6',
  remove:'M4 7h16M9 7V4h6v3m3 0-1 14H7L6 7m4 4v6m4-6v6'
}
export function editDiagram({block='',maxLength=5000,signal,allowDelete=false}={}){
  if(signal?.aborted) return Promise.resolve(null)
  let shapes=block?parseDiagram(block):[]
  if(!shapes) throw Error('This drawing has unsupported shapes. Edit its source first.')
  const d=document.createElement('dialog')
  d.className='dg-editor'
  d.setAttribute('aria-label','Diagram editor')
  d.innerHTML='<header><h2>Diagram</h2><div><button type="button" data-dg="cancel">Cancel</button><button type="button" data-dg="apply">Insert diagram</button></div></header>'+
    '<div class="dg-tools" role="group" aria-label="Drawing tools"></div>'+
    '<div class="dg-area"><div class="dg-frame"></div></div>'+
    '<div class="dg-inspector"><select aria-label="Selected object"></select><input aria-label="Label" maxlength="140" placeholder="Label the selected shape or connector" autocomplete="off"></div>'+
    '<div class="dg-footer"><span role="status"></span><span class="dg-count"></span><div class="dg-zoom">'+
    '<button type="button" data-dg="out" aria-label="Zoom out">−</button><button type="button" data-dg="fit" title="Fit canvas" aria-label="Fit canvas">100%</button>'+
    '<button type="button" data-dg="in" aria-label="Zoom in">+</button></div></div>'+
    '<div class="dg-discard" hidden><strong>Discard your changes?</strong><button type="button" data-dg="keep">Keep editing</button><button type="button" data-dg="discard">Discard</button></div>'
  const find=q=>d.querySelector(q),tools=find('.dg-tools'),canvas=surface(),field=find('input'),select=find('select')
  const btn=k=>find('[data-dg="'+k+'"]'),hint=find('[role=status]'),confirm=find('.dg-discard')
  let zoom=1,origin=[0,0]
  function frame(level,x,y){
    zoom=clamp(level,1,4)
    const w=W/zoom,h=H/zoom
    origin=[clamp(x,0,W-w),clamp(y,0,H-h)]
    canvas.setAttribute('viewBox',[...origin,w,h].join(' '))
    btn('fit').textContent=Math.round(zoom*100)+'%'
    btn('out').disabled=zoom===1
    btn('in').disabled=zoom===4
  }
  function magnify(level){
    const n=item(),[x,y]=n&&!edge(n)?center(n):[origin[0]+W/(2*zoom),origin[1]+H/(2*zoom)]
    frame(level,x-W/(2*level),y-H/(2*level))
    update()
  }
  btn('in').onclick=()=>magnify(zoom*2)
  btn('fit').onclick=()=>magnify(1)
  btn('out').onclick=()=>magnify(zoom/2)
  frame(1,0,0)
  const undo=[],redo=[],initial=encodeDiagram(shapes)
  let selected=shapes[0]?.id,tool='select',pending,drag,saved=null,lastInput,focusBefore
  const item=()=>shapes.find(o=>o.id===selected)
  const limit=Math.min(maxLength,8000)
  const snap=()=>({value:structuredClone(shapes),selected})
  const nextId=()=>{
    for(let i=0;;i++){
      const key=String.fromCharCode(65+i%26)+(i>=26?Math.floor(i/26):'')
      if(!shapes.some(o=>o.id===key)) return key
    }
  }
  const drawing=()=>encodeDiagram(shapes)
  function update(){
    paint(canvas,shapes,selected,true)
    const value=drawing()
    const over=value.length>limit
    const target=item()
    select.replaceChildren(new Option('Select object',''),...shapes.map(o=>new Option(o.id+' · '+(o.label||labels[o.kind]),o.id)))
    select.value=selected??''
    field.disabled=!target
    if(field.value!==(target?.label||'')) field.value=target?.label||''
    btn('undo').disabled=!undo.length
    btn('redo').disabled=!redo.length
    btn('remove').disabled=!target
    btn('apply').disabled=!shapes.length || over || !!pending
    find('.dg-count').textContent=shapes.length+' / 80'
    hint.textContent=over?'Shorten by '+(value.length-limit)+' characters to fit.':pending?'Choose the other end. Escape cancels.':
      edge({kind:tool})?'Connect two shapes or points.':tool!=='select'?'Tap to place or drag to size.':
      zoom>1?'Drag empty space to pan. Tap the percentage to fit.':!shapes.length?'Choose a shape to start.':'Drag to move. Use the label field or double-click to write.'
    for(const b of tools.querySelectorAll('[aria-pressed]')) b.setAttribute('aria-pressed',String(b.dataset.dg===tool))
    canvas.classList.toggle('dg-draw',tool!=='select')
  }
  function choose(next){
    drag=pending=lastInput=null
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
    const before=snap()
    selected=nextId()
    shapes.push({...o,id:selected,label:o.label||''})
    record(before)
    choose('select')
    if(o.kind==='text') field.focus()
  }
  const historyActions={undo:()=>restore(undo,redo),redo:()=>restore(redo,undo),remove}
  for(const [key,path] of Object.entries(icons)){
    const b=document.createElement('button'),icon=svg('svg',{viewBox:'0 0 24 24','aria-hidden':'true'})
    b.type='button';b.dataset.dg=key
    const name=labels[key]||({undo:'Undo',redo:'Redo',remove:'Delete'})[key]
    b.title=name
    b.setAttribute('aria-label',name)
    icon.append(svg('path',{d:path}))
    b.append(icon)
    if(labels[key]) b.setAttribute('aria-pressed','false')
    b.onclick=()=>{
      if(drag) return
      if(labels[key]){choose(key);canvas.focus({preventScroll:true})}
      else historyActions[key]()
    }
    tools.append(b)
  }
  function bounded(o,x,y){
    o.x=clamp(Math.round(x),0,W-o.w)
    o.y=clamp(Math.round(y),0,H-o.h)
    return o
  }
  function move(o,src,dx,dy){
    if(!edge(o)) return bounded(o,src.x+dx,src.y+dy)
    for(const key of ['a','b']) if(Array.isArray(src[key])){
      const [x,y]=src[key]
      o[key]=[clamp(x+dx,0,W),clamp(y+dy,0,H)]
    }
  }
  function location(e){
    const point=new DOMPoint(e.clientX,e.clientY).matrixTransform(canvas.getScreenCTM().inverse())
    return [clamp(Math.round(point.x),0,W),clamp(Math.round(point.y),0,H)]
  }
  function endpoint(p){
    const [x,y]=p
    return shapes.findLast(o=>!edge(o)&&x>=o.x-6&&x<=o.x+o.w+6&&y>=o.y-6&&y<=o.y+o.h+6)?.id||p
  }
  function create(start,finish,dragged){
    const [x,y]=start,[u,v]=finish
    if(edge({kind:tool})){
      const a=pending??endpoint(start),b=endpoint(finish)
      if(coord(a)===coord(b)){pending=a;selected=typeof a==='string'?a:undefined;update();return}
      return add({kind:tool,a,b})
    }
    const w=dragged?clamp(Math.abs(u-x),48,W):166,h=dragged?clamp(Math.abs(v-y),36,H):tool==='text'?44:86
    add(bounded({kind:tool,w,h},dragged?Math.min(x,u):x-w/2,dragged?Math.min(y,v):y-h/2))
  }
  canvas.setAttribute('tabindex','0')
  canvas.setAttribute('role','group')
  canvas.setAttribute('aria-label','Drawing canvas. Enter places a shape, Tab reaches object selection. Arrow keys move. Delete removes.')
  find('.dg-frame').append(canvas)
  canvas.onpointerdown=e=>{
    if(drag || !e.isPrimary || e.button!==0) return
    lastInput=null
    const start=location(e),hit=e.target.closest('[data-shape]')
    if(tool==='select') selected=hit?.dataset.shape
    drag={id:e.pointerId,start,before:snap(),src:structuredClone(item()),handle:hit?.dataset.handle}
    if(!hit && tool==='select' && zoom>1) drag.pan={origin,x:e.clientX,y:e.clientY}
    canvas.setPointerCapture(e.pointerId)
    canvas.focus({preventScroll:true})
    update()
  }
  canvas.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId) return
    if(drag.pan){
      const {origin:[x,y],x:left,y:top}=drag.pan,scale=canvas.getScreenCTM().a
      return frame(zoom,x+(left-e.clientX)/scale,y+(top-e.clientY)/scale)
    }
    const {start,src,handle}=drag,p=location(e),dx=p[0]-start[0],dy=p[1]-start[1]
    if(!drag.moved && Math.hypot(dx,dy)<5) return
    drag.moved=true
    const o=item()
    if(tool!=='select'){
      const draft={kind:tool,id:'draft',label:'',x:Math.min(start[0],p[0]),y:Math.min(start[1],p[1]),
        w:Math.abs(dx),h:Math.abs(dy),a:pending??endpoint(start),b:p}
      paint(canvas,[...shapes,draft],'draft')
    }else if(o){
      if(handle==='size'){o.w=clamp(src.w+dx,48,W-o.x);o.h=clamp(src.h+dy,30,H-o.y)}
      else if(handle) o[handle]=endpoint(p)
      else move(o,src,dx,dy)
      paint(canvas,shapes,selected)
    }
  }
  canvas.onpointerup=e=>{
    if(drag?.id!==e.pointerId) return
    const {before,start,moved}=drag,p=location(e)
    drag=null
    if(tool!=='select') return create(start,p,moved)
    if(shapes.length && !parseDiagram(drawing())) shapes=before.value
    record(before)
    update()
  }
  canvas.onpointercancel=canvas.onlostpointercapture=e=>{
    if(!drag || drag.id!==e.pointerId) return
    shapes=drag.before.value;drag=null;update()
  }
  canvas.ondblclick=()=>{if(item()){field.focus();field.select()}}
  field.oninput=()=>{
    if(!item()) return
    const before=snap()
    const value=field.value
    if(!validLabel(value)){field.value=item().label;return}
    item().label=value
    if(lastInput!==selected) record(before)
    lastInput=selected
    update()
  }
  field.onblur=()=>{lastInput=null}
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
    }else{selected=id;choose('select')}
  }
  canvas.onkeydown=e=>{
    const key=e.key,o=item()
    if(key==='Enter' && tool!=='select'){
      e.preventDefault()
      const p=[180+(shapes.length%4)*200,100+(Math.floor(shapes.length/4)%4)*128]
      return create(p,p,false)
    }
    if(!o) return
    if(key==='Enter'){e.preventDefault();field.focus();field.select()}
    if(['Delete','Backspace'].includes(key)){e.preventDefault();remove()}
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
    if(!shapes.length||!parseDiagram(drawing())||drawing().length>limit) return
    saved=drawing()
    d.close()
  }
  d.oncancel=e=>{
    e.preventDefault()
    if(!confirm.hidden) btn('keep').click()
    else if(pending||tool!=='select') choose('select')
    else confirmClose()
  }
  d.onkeydown=e=>{
    e.stopPropagation()
    if(!confirm.hidden || e.isComposing || drag) return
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
  return new Promise(resolve=>{
    const abort=()=>{saved=null;d.close()}
    signal?.addEventListener('abort',abort,{once:true})
    d.onclose=()=>{signal?.removeEventListener('abort',abort);d.remove();resolve(saved)}
    document.body.append(d)
    update()
    d.showModal()
    btn('box').focus()
  })
}
