import {constellationArt} from '/constellation.js'
import {workflowTarget} from '/workflow-plan.js'
import icons from '/icons.js'

const kinds={human:'Human',luma:'Luma intelligence',machine:'Machine',phase:'Phase',result:'Result',
  text:'Text box',rectangle:'Rectangle',diamond:'Diamond',ellipse:'Ellipse'}
const labels={human:'UsersRound',luma:'Sparkles',machine:'Laptop',phase:'Layers3',result:'CheckCircle2',
  text:'MessageSquareText',rectangle:'M3 5h18v14H3z',diamond:'M12 2l10 10-10 10L2 12z',
  ellipse:'M3 12a9 7 0 1 0 18 0 9 7 0 1 0-18 0'}
const note=node=>['text','rectangle','diamond','ellipse'].includes(node.kind)
const clamp=(n,min,max)=>Math.min(max,Math.max(n,min))
const point=n=>Math.round(clamp(n,-8000,8000))
const arrow=(from,to,label='')=>({id:'e'+crypto.randomUUID(),from,to,label})
const edgeLimit=48,nodeLimit=32
const svgNS='http://www.w3.org/2000/svg'
function el(tag,cls,text){
  const node=document.createElement(tag)
  if(cls) node.className='wc-'+cls
  if(text) node.textContent=text
  return node
}
function symbol(name){
  const svg=document.createElementNS(svgNS,'svg')
  svg.setAttribute('aria-hidden','true')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.classList.add('wc-icon')
  // Only trusted icon constants enter SVG markup.
  svg.innerHTML=icons[name] || '<path d="'+name+'"/>'
  return svg
}
function button(title,icon,handler,visible=false){
  const b=el('button','control')
  b.type='button'
  b.title=title
  b.setAttribute('aria-label',title)
  if(icon) b.append(symbol(icon))
  if(visible) b.append(el('span',null,title))
  b.onclick=handler
  return b
}

// Follow arrows when arranging. Disconnected items remain available for repair.
function sequence(graph){
  const {nodes,edges}=graph,remaining=new Map(nodes.filter(n=>!note(n)).map(n=>[n.id,n]))
  const ordered=[]
  while(remaining.size){
    let n=[...remaining.values()].find(n=>!edges.some(e=>e.to===n.id && remaining.has(e.from))) || remaining.values().next().value
    while(n){
      remaining.delete(n.id)
      ordered.push(n)
      n=remaining.get(edges.find(e=>e.from===n.id && remaining.has(e.to))?.to)
    }
  }
  return ordered
}
function layout(graph,width){
  const path=sequence(graph),cols=Math.max(2,Math.floor((width+24)/176))
  const position=(node,i,rowOffset=0)=>{
    const row=Math.floor(i/cols),column=i%cols
    node.x=(row%2?cols-1-column:column)*176
    node.y=(rowOffset+row)*160+(cols>=path.length && !rowOffset?Math.round(-34*Math.sin(i*Math.PI/Math.max(1,path.length-1))):0)
  }
  path.forEach((n,i)=>position(n,i))
  graph.nodes.filter(note).forEach((n,i)=>position(n,i,Math.ceil(path.length/cols)))
}

// Reflow saved automatic layouts across phone and desktop. Even a small
// manual position change keeps the entire saved arrangement intact.
function arranged(graph){
  const cols=1+Math.max(...graph.nodes.map(n=>n.x))/176
  if(!Number.isInteger(cols) || cols<2 || cols>nodeLimit) return false
  const copy=structuredClone(graph)
  layout(copy,cols*176)
  return graph.nodes.every(({x,y},i)=>x===copy.nodes[i].x && y===copy.nodes[i].y)
}

// Arrows connect to the rendered orbit or shape perimeter. The middle label
// is an ordinary button so arrows can also be edited without a pointer.
function line(from,to,caption,compact){
  const dx=to.x-from.x,dy=to.y-from.y,distance=Math.hypot(dx,dy)||1
  const x=dx/distance,y=dy/distance
  const radius=(node,sign)=>{
    if(!note(node)) return sign*y>.66?(compact?68:83):41
    if(node.kind==='ellipse') return 1/Math.hypot(x/69,y/40)
    if(node.kind==='diamond') return 1/(Math.abs(x)/74+Math.abs(y)/49)
    return 1/Math.max(Math.abs(x)/70,Math.abs(y)/37)
  }
  const a=radius(from,1),b=radius(to,-1),len=Math.max(1,distance-a-b)
  const start=from.x+a*x,top=from.y+a*y
  const end=start+len*x,bottom=top+len*y
  const d='M'+start+' '+top+'L'+end+' '+bottom+'m'+(-9*x-5*y)+' '+(-9*y+5*x)+'L'+end+' '+bottom+'l'+(-9*x+5*y)+' '+(-9*y-5*x)
  const shift=caption && Math.abs(x)>.75?(compact?22:16):0
  return {d,left:start+len*x/2,top:top+len*y/2-shift}
}

export function workflowCanvas(host,{graph,devices=[],configure,onChange=()=>{}}={}){
  const root=el('div','editor'),bar=el('div','bar'),palette=el('div','palette')
  const board=el('div','board'),world=el('div','world')
  const wires=document.createElementNS(svgNS,'svg')
  wires.classList.add('wc-wires')
  wires.setAttribute('aria-hidden','true')
  const inspector=el('div','inspector'),status=el('div','status')
  status.setAttribute('role','status')
  palette.hidden=true
  board.setAttribute('role','group')
  board.setAttribute('aria-label','Workflow map')
  world.append(wires)
  board.append(world)
  root.append(bar,palette,status,board,inspector)
  host.replaceChildren(root)

  function node(kind,machine=devices.length===1?devices[0]:null){
    const next={id:'n'+crypto.randomUUID(),kind,text:'',x:0,y:0}
    if(kind==='machine'){
      next.machineId=machine?.id||''
      next.text=machine?.name||''
    }
    return next
  }
  function starter(){
    const nodes=['human','luma','machine','phase','result'].map(kind=>node(kind))
    return {nodes,edges:nodes.slice(1).map((n,i)=>arrow(nodes[i].id,n.id))}
  }
  let data=graph?structuredClone(graph):starter()
  const find=id=>data.nodes.find(n=>n.id===id)
  const edge=id=>data.edges.find(e=>e.id===id)
  const device=n=>devices.find(d=>d.id===n.machineId)
  const phases=()=>sequence(data).filter(n=>n.kind==='phase')
  let selected=(data.nodes.find(n=>n.kind==='machine' && !n.machineId)||phases()[0]||data.nodes[0])?.id
  let connecting=false,source,automatic=!graph || arranged(graph),drag
  let scale=1,offsetX=0,offsetY=0,compact=false
  const items=new Map(),paths=new Map(),history=[],future=[]
  const read=()=>structuredClone(data)
  const undo=button('Undo','M9 4 3 10l6 6M3 10h12a6 6 0 0 1 0 12h-3',()=>restore(history,future))
  const redo=button('Redo','M15 4l6 6-6 6m6-6H9a6 6 0 0 0 0 12h3',()=>restore(future,history))
  const zoomIn=button('Zoom in','Plus',()=>zoom(scale*1.2))
  const zoomOut=button('Zoom out','M4 12h16',()=>zoom(scale/1.2))
  const fitButton=button('Fit workflow','Maximize2',fit)
  const percent=el('span','percent')
  const arrange=button('Arrange nodes','Grid2x2',()=>{
    remember()
    automatic=true
    layout(data,board.clientWidth)
    redraw(selected)
    fit()
    changed()
  })
  const choose=button('Add node','Plus',e=>{
    cancelArrow()
    showPalette(palette.hidden)
    if(!e.detail && !palette.hidden) palette.querySelector('button')?.focus()
  },true)
  const connect=button('Arrow','ArrowRight',()=>{
    showPalette(false)
    if(connecting) return cancelArrow()
    connecting=true
    source=find(selected)?.id
    connect.setAttribute('aria-pressed','true')
    status.textContent=source?'Choose where the arrow from '+title(find(source))+' should go.':'Choose the start of the arrow.'
    board.classList.add('wc-linking')
  },true)
  connect.setAttribute('aria-pressed','false')
  const controls=el('div','controls'),view=el('div','controls')
  controls.append(choose,connect,arrange)
  view.append(undo,redo,zoomOut,percent,zoomIn,fitButton)
  bar.append(controls,view)
  function showPalette(open){
    palette.hidden=!open
    choose.setAttribute('aria-expanded',String(open))
    if(open){
      const n=find(selected)
      palette.firstChild.textContent=edge(selected)?'Insert on arrow':
        !n || note(n)?'Workflow':n.kind==='result'?'Insert before Result':'Insert after '+title(n)
    }
  }
  showPalette(false)
  for(const [kind,name] of Object.entries(kinds)){
    if(kind==='text' && devices.length){
      const list=el('div','machines')
      for(const d of devices){
        const b=button(d.name+(d.online?'':' · Offline'),d.platform==='macos'?'Laptop':'Monitor',()=>add('machine',d),true)
        list.append(b)
      }
      palette.append(el('strong',null,'Linked machines'),list)
    }
    if(kind==='human'||kind==='text') palette.append(el('strong',null,kind==='human'?'Workflow':'Annotations'))
    palette.append(button(name,labels[kind],()=>add(kind),true))
  }
  function cancelArrow(){
    connecting=false
    source=undefined
    status.textContent=''
    connect.setAttribute('aria-pressed','false')
    board.classList.remove('wc-linking')
  }
  root.addEventListener('keydown',e=>{
    if(e.key==='Escape' && (connecting || !palette.hidden)){
      e.preventDefault()
      const target=connecting?connect:choose
      cancelArrow()
      showPalette(false)
      target.focus()
    }
    if(e.key==='Enter' && e.target.tagName==='INPUT') e.preventDefault()
  })

  function snapshot(){return {data:read(),selected,automatic}}
  function remember(){
    if(history.length>=40) history.shift()
    history.push(snapshot())
    future.length=0
  }
  function changed(){
    undo.disabled=!history.length
    redo.disabled=!future.length
    onChange(read())
  }
  function restore(from,to){
    if(!from.length) return
    to.push(snapshot())
    ;({data,selected,automatic}=from.pop())
    redraw(selected)
    fit()
    changed()
  }
  function add(kind,machine){
    if(data.nodes.length>=nodeLimit){status.textContent='Remove a node before adding another.';return}
    const next=node(kind,machine),picked=edge(selected)
    const path=sequence(data)
    let prior=find(selected)
    if(!prior || note(prior)) prior=path.at(-1)
    // Insert into the selected arrow or after the selected step. Adding to a
    // finished path places the new phase immediately before its result.
    const link=picked || data.edges.find(e=>!note(find(e.from)) && !note(find(e.to)) &&
      (prior?.kind==='result'?e.to===prior.id:e.from===prior?.id))
    const before=link?find(link.from):prior
    const join=!note(next) && before && !note(before) && (!link || !note(find(link.to)))
    if(join && data.edges.length>=edgeLimit){status.textContent='Remove an arrow before inserting a node.';return}
    remember()
    data.nodes.push(next)
    if(join){
      if(link){
        data.edges.push(arrow(next.id,link.to))
        link.to=next.id
      }else data.edges.push(arrow(before.id,next.id))
    }
    if(automatic) layout(data,board.clientWidth)
    else{
      next.x=before?.x||0
      next.y=before?.y||0
      const step=next.y>0?-150:150
      while(data.nodes.some(n=>n!==next && Math.abs(n.x-next.x)<148 && Math.abs(n.y-next.y)<134))
        next.y+=step
    }
    redraw(next.id)
    fit()
    changed()
    inspector.scrollIntoView({block:'nearest'})
    inspector.querySelector('textarea,select')?.focus({preventScroll:true})
  }
  function remove(){
    const prior=find(selected)
    const inEdges=data.edges.filter(e=>e.to===selected && !note(find(e.from)))
    const out=data.edges.filter(e=>e.from===selected && !note(find(e.to)))
    remember()
    data.nodes=data.nodes.filter(n=>n.id!==selected)
    data.edges=data.edges.filter(e=>e.id!==selected && e.from!==selected && e.to!==selected)
    const from=inEdges[0]?.from,to=out[0]?.to
    if(inEdges.length===1 && out.length===1 && from!==to && !note(prior) && !data.edges.some(e=>e.from===from && e.to===to))
      data.edges.push(arrow(from,to,inEdges[0].label||out[0].label))
    if(automatic) layout(data,board.clientWidth)
    redraw(to||from)
    fit()
    changed()
    choose.focus({preventScroll:true})
  }
  function select(id){
    showPalette(false)
    if(connecting){
      if(!find(id)){status.textContent='Choose a node for the arrow.';return}
      if(source){
        if(source===id || data.edges.some(e=>e.from===source && e.to===id)){
          status.textContent='Choose a different destination.'
          return
        }
        if(data.edges.length>=edgeLimit){status.textContent='Remove an arrow before adding another.';return}
        remember()
        const link=arrow(source,id)
        data.edges.push(link)
        redraw(link.id)
        changed()
        inspector.scrollIntoView({block:'nearest'})
        inspector.querySelector('input').focus({preventScroll:true})
        return
      }
      source=id
      status.textContent='Choose a destination on the map.'
    }else status.textContent=''
    selected=id
    for(const [key,b] of items) b.setAttribute('aria-pressed',String(key===id))
    for(const [key,path] of paths) path.classList.toggle('wc-active',key===id)
    inspect()
  }

  function title(n){
    if(n.kind==='machine') return device(n)?.name||n.text||'Choose machine'
    if(n.kind==='phase') return 'Phase '+(phases().indexOf(n)+1)
    return kinds[n.kind]
  }
  function describe(row){
    const button=items.get(row.id)
    const annotation=note(row)
    if(row.from){
      const start=title(find(row.from)),end=title(find(row.to))
      button.setAttribute('aria-label','Arrow from '+start+' to '+end+(row.label?' · '+row.label:''))
      button.replaceChildren()
      if(row.label) button.append(el('span',null,row.label))
      button.title=row.label||'Label arrow'
      return
    }
    const name=title(row)
    button.classList.toggle('wc-configured',!!row.choice)
    button.setAttribute('aria-label',name+(row.text && row.kind!=='machine'?' · '+row.text:''))
    button.title=button.getAttribute('aria-label')
    if(row.choice) button.title+=' · '+summary(row.choice)
    button.querySelector('.wc-title').textContent=annotation?row.text||name:name
    const detail=button.querySelector('.wc-sub')
    if(detail){
      detail.textContent=row.kind==='machine'?(device(row)?.online?'Online':device(row)?'Offline':row.machineId?'Unavailable':'Select below'):
        row.text || (row.kind==='phase'?'Add instructions':'')
    }
  }
  function summary(choice){
    const name=choice.id==='current'?'Current provider':choice.id
    return [name,choice.model,choice.effort,choice.permission].filter(Boolean).join(' · ')
  }
  function settings(n){
    const target=workflowTarget(data,n.id)
    const inherited=target?.kind==='luma'?'From Luma':target?'From '+title(target):'Connect this phase'
    const description=n.choice?summary(n.choice):n.kind==='phase'?
      inherited+(target?.choice?' · '+summary(target.choice):''):'Machine default'
    const ai=button('AI settings','SlidersHorizontal',async()=>{
      if(ai.disabled) return
      status.textContent=''
      const before=read()
      ai.disabled=true
      try{
        const applied=await configure(structuredClone(before),n.id)
        if(!applied || !ai.isConnected || find(n.id)!==n || JSON.stringify(before)!==JSON.stringify(data)) return
        remember()
        if(applied.choice) n.choice=structuredClone(applied.choice)
        else delete n.choice
        describe(n)
        inspect()
        changed()
        inspector.querySelector('.wc-ai')?.focus({preventScroll:true})
      }catch(error){
        if(ai.isConnected) status.textContent=error.message||'Could not open AI settings.'
      }finally{
        ai.disabled=false
        if(ai.isConnected) ai.focus({preventScroll:true})
      }
    },true)
    ai.classList.add('wc-ai')
    ai.title='AI settings · '+description
    ai.lastChild.append(el('span','summary',description))
    return ai
  }
  function inspect(){
    inspector.replaceChildren()
    const n=find(selected),link=edge(selected)
    if(!n && !link){
      inspector.append(el('span','hint','Select a node or arrow to edit. Drag to move the map.'))
      return
    }
    const label=el('label','field'),removeButton=button(link?'Remove arrow':'Remove node','Trash2',remove)
    removeButton.classList.add('wc-remove')
    if(n?.kind==='human' && !data.edges.some(e=>e.to===n.id && !note(find(e.from)))){
      inspector.append(el('span','hint','Start the workflow with your input when you run it.'),removeButton)
      return
    }
    const captions={human:'Human prompt',phase:n?.kind==='phase'?title(n):'',luma:'Luma instructions',result:'Result instructions'}
    const caption=link?'Arrow label':n.kind==='machine'?'Machine':captions[n.kind]||'Annotation'
    const field=el(link?'input':n.kind==='machine'?'select':'textarea')
    field.setAttribute('aria-label',caption)
    label.append(el('span',null,caption),field)
    if(n?.kind==='machine'){
      if(!device(n)){
        const blank=new Option(n.machineId?'Unavailable · '+n.text:'Choose a machine','')
        blank.disabled=true
        field.add(blank)
      }
      for(const d of devices) field.add(new Option(d.name+(d.online?'':' · Offline'),d.id))
      field.value=device(n)?.id||''
      field.onchange=()=>{
        const d=devices.find(d=>d.id===field.value)
        if(!d) return
        remember()
        delete n.choice
        n.machineId=d.id
        n.text=d.name
        redraw(n.id)
        changed()
      }
    }else{
      field.dir='auto'
      field.maxLength=link?80:400
      field.value=(link?link.label:n.text)||''
      field.placeholder=link?'Describe this handoff':note(n)?'For readers only':n.kind==='phase'?'What should happen on this machine?':
        n.kind==='result'?'How should Luma present the result?':n.kind==='human'?'What should the person provide?':'Leave blank to route only, or give Luma a task.'
      if(!link) field.rows=2
      let editing=false
      field.onblur=()=>{editing=false}
      field.oninput=()=>{
        if(!editing) remember()
        editing=true
        if(link) link.label=field.value
        else n.text=field.value
        describe(link||n)
        if(link) positionEdge(link)
        changed()
      }
    }
    inspector.append(label)
    if(configure && ['machine','luma','phase'].includes(n?.kind)) inspector.append(settings(n))
    inspector.append(removeButton)
  }

  function positionNode(n){
    const b=items.get(n.id)
    b.style.left=n.x+'px'
    b.style.top=n.y+'px'
  }
  function positionEdge(e){
    const from=find(e.from),to=find(e.to)
    const b=items.get(e.id),{d,left,top}=line(from,to,e.label,compact)
    b.classList.toggle('wc-vertical',Math.abs(from.y-to.y)>Math.abs(from.x-to.x))
    b.style.left=left+'px'
    b.style.top=top+'px'
    for(const path of paths.get(e.id).children) path.setAttribute('d',d)
  }
  function move(n,x,y){
    n.x=point(x)
    n.y=point(y)
    positionNode(n)
    for(const e of data.edges) if(e.from===n.id || e.to===n.id) positionEdge(e)
  }
  function target(row){
    const b=el('button',row.from?'label':'node')
    b.type='button'
    b.dataset.id=row.id
    b.onclick=e=>{
      if(!e.detail) select(row.id)
      if(!connecting) inspector.scrollIntoView({block:'nearest'})
    }
    b.onfocus=()=>{if(b.matches(':focus-visible')) reveal(b)}
    b.onkeydown=e=>{
      if(e.key==='Delete' || e.key==='Backspace'){
        e.preventDefault()
        if(row.id===selected) remove()
      }
      if(row.from || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) return
      e.preventDefault()
      if(!e.repeat) remember()
      automatic=false
      const amount=e.shiftKey?30:8
      move(row,row.x+(e.key==='ArrowLeft'?-amount:e.key==='ArrowRight'?amount:0),
        row.y+(e.key==='ArrowUp'?-amount:e.key==='ArrowDown'?amount:0))
      reveal(b)
      changed()
    }
    items.set(row.id,b)
    world.append(b)
    return b
  }
  function redraw(id){
    cancelArrow()
    showPalette(false)
    items.clear()
    paths.clear()
    wires.replaceChildren()
    world.replaceChildren(wires)
    for(const n of data.nodes){
      const b=target(n)
      b.dataset.kind=n.kind
      if(note(n)) b.classList.add('wc-annotation')
      else{
        const orbit=el('span','orbit')
        if(n.kind==='machine'||n.kind==='human'){
          orbit.innerHTML=constellationArt(n.kind==='human'?'person':device(n)?.platform)
          if(n.kind==='machine') orbit.dataset.online=String(!!device(n)?.online)
        }else if(n.kind==='luma'){
          orbit.dataset.mood='ready'
          orbit.innerHTML='<span class="run-luma" aria-hidden="true"><i></i><b></b><em></em></span>'
        }else orbit.append(symbol(labels[n.kind]))
        b.append(orbit)
      }
      b.append(el('span','title'))
      if(!note(n)) b.append(el('span','sub'))
      positionNode(n)
      describe(n)
    }
    for(const e of data.edges){
      const g=document.createElementNS(svgNS,'g')
      g.classList.toggle('wc-dashed',note(find(e.from))||note(find(e.to)))
      const hit=document.createElementNS(svgNS,'path')
      g.append(hit,hit.cloneNode())
      g.dataset.id=e.id
      wires.append(g)
      paths.set(e.id,g)
      target(e)
      describe(e)
      positionEdge(e)
    }
    select(id)
  }
  function reveal(b){
    const left=b.offsetLeft*scale+offsetX,top=b.offsetTop*scale+offsetY
    if(left<70*scale || left>board.clientWidth-70*scale || top<50*scale || top>board.clientHeight-90*scale){
      offsetX+=board.clientWidth/2-left
      offsetY+=board.clientHeight/2-top
      paintView()
    }
  }
  function paintView(){
    // A transform scales the pointer targets too. Keep the arrow controls
    // tappable in overview and prioritize node names over truncated previews.
    world.style.setProperty('--wc-hit',Math.ceil(25/scale)+'px')
    world.style.setProperty('--wc-size',clamp(11/scale,14,20)+'px')
    world.style.setProperty('--wc-detail',clamp(10/scale,12,20)+'px')
    if(compact!==(scale<.68)){
      compact=scale<.68
      world.classList.toggle('wc-compact',compact)
      data.edges.forEach(positionEdge)
    }
    world.style.transform='translate('+offsetX+'px,'+offsetY+'px) scale('+scale+')'
    zoomOut.disabled=scale<=.08
    zoomIn.disabled=scale>=2
    percent.textContent=Math.round(scale*100)+'%'
  }
  function zoom(value,x=board.clientWidth/2,y=board.clientHeight/2){
    const next=clamp(value,.08,2)
    offsetX=x+(offsetX-x)*next/scale
    offsetY=y+(offsetY-y)*next/scale
    scale=next
    paintView()
  }
  function fit(){
    if(!board.clientWidth || !board.clientHeight) return
    const xs=data.nodes.map(n=>n.x),ys=data.nodes.map(n=>n.y)
    if(!xs.length){xs.push(0);ys.push(0)}
    const left=Math.min(...xs)-82,top=Math.min(...ys)-56
    const width=Math.max(...xs)+82-left,height=Math.max(...ys)+96-top
    scale=Math.min(1.12,(board.clientWidth-12)/width,(board.clientHeight-12)/height)
    offsetX=(board.clientWidth-width*scale)/2-left*scale
    offsetY=(board.clientHeight-height*scale)/2-top*scale
    paintView()
  }

  const pointers=new Map()
  const span=()=>{
    const [a,b]=pointers.values()
    return Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)||1
  }
  board.onpointerdown=e=>{
    if(e.button!==0 || pointers.size>=2) return
    pointers.set(e.pointerId,e)
    if(pointers.size===2){drag={span:span()};return}
    const id=e.target.closest('[data-id]')?.dataset.id,n=find(id)
    drag={id,n,left:e.clientX,top:e.clientY,x:n?n.x:offsetX,y:n?n.y:offsetY}
  }
  board.onpointermove=e=>{
    if(!pointers.has(e.pointerId)||!drag) return
    pointers.set(e.pointerId,e)
    if(drag.span){
      const d=span()
      zoom(scale*d/drag.span)
      drag.span=d
      return
    }
    const dx=e.clientX-drag.left,dy=e.clientY-drag.top
    if(!drag.moved){
      if(Math.hypot(dx,dy)<5) return
      board.setPointerCapture(e.pointerId)
      board.classList.add('wc-grab')
      drag.moved=true
      if(drag.n){
        remember()
        automatic=false
      }
    }
    if(drag.n) move(drag.n,drag.x+dx/scale,drag.y+dy/scale)
    else{
      offsetX=drag.x+dx
      offsetY=drag.y+dy
      paintView()
    }
  }
  function finish(e){
    if(!pointers.delete(e.pointerId)) return
    board.classList.remove('wc-grab')
    if(drag?.moved && drag.n) changed()
    if(drag && !drag.span && !drag.moved && e.type==='pointerup') select(drag.id)
    drag=null
  }
  board.onpointerup=board.onpointercancel=board.onpointerleave=finish
  board.onwheel=e=>{
    if(!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const rect=board.getBoundingClientRect()
    zoom(scale*Math.exp(-e.deltaY*.01),e.clientX-rect.left,e.clientY-rect.top)
  }

  undo.disabled=redo.disabled=true
  if(automatic) layout(data,board.clientWidth||880)
  redraw(selected)
  const resize=new ResizeObserver(()=>{
    if(!board.clientWidth) return
    if(automatic){
      layout(data,board.clientWidth)
      data.nodes.forEach(positionNode)
      data.edges.forEach(positionEdge)
    }
    fit()
  })
  resize.observe(board)
  fit()
  return {read,dispose(){resize.disconnect();root.remove()}}
}
