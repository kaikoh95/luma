import {constellationArt} from '/constellation.js'
import {workflowTarget,workflowAnnotation as note,workflowStep as step,workflowShapeSize as shapeSize,workflowSize} from '/workflow-plan.js'
import icons from '/icons.js'
import {createGestures} from '/canvas-gestures.js'

const kinds={human:'Human',luma:'Luma intelligence',machine:'Machine',phase:'Phase',result:'Result',
  text:'Text box',rectangle:'Rectangle',diamond:'Diamond',circle:'Circle',ellipse:'Ellipse'}
const labels={human:'UsersRound',luma:'Sparkles',machine:'Laptop',phase:'Layers3',result:'CheckCircle2',
  text:'MessageSquareText',rectangle:'M3 5h18v14H3z',diamond:'M12 2l10 10-10 10L2 12z',
  circle:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0',ellipse:'M3 12a9 7 0 1 0 18 0 9 7 0 1 0-18 0'}
const edgeName=e=>e?.kind==='line'?'Line':'Arrow'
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
  const {nodes}=graph,edges=graph.edges.filter(e=>e.kind!=='line')
  const remaining=new Map(nodes.filter(step).map(n=>[n.id,n]))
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
  graph.nodes.filter(n=>!step(n)).forEach((n,i)=>position(n,i,Math.ceil(path.length/cols)))
}

// Reflow saved automatic layouts across phone and desktop. Even a small
// manual position change keeps the entire saved arrangement intact.
function arranged(graph){
  if(graph.nodes.some(n=>n.w) || graph.edges.some(e=>e.bend)) return false
  const cols=1+Math.max(...graph.nodes.map(n=>n.x))/176
  if(!Number.isInteger(cols) || cols<2 || cols>nodeLimit) return false
  const copy=structuredClone(graph)
  layout(copy,cols*176)
  return graph.nodes.every(({x,y},i)=>x===copy.nodes[i].x && y===copy.nodes[i].y)
}

// Keep both ends attached to the actual node boundary, including after a
// resize. A floating end in a connection preview has no node kind.
function boundary(node,towards,compact){
  if(!node.kind) return node
  const dx=towards.x-node.x,dy=towards.y-node.y,d=Math.hypot(dx,dy)||1
  const x=dx/d,y=dy/d
  let radius=y>.66?(compact?68:83):41
  if(note(node)){
    const [w,h]=shapeSize(node),a=Math.abs(x)*2/w,b=Math.abs(y)*2/h
    const distance=['circle','ellipse'].includes(node.kind)?Math.hypot(a,b):node.kind==='diamond'?a+b:Math.max(a,b)
    radius=1/(distance||1)+4
  }
  return {x:node.x+x*radius,y:node.y+y*radius}
}
// The user drags a point on the curve, not its off-path control point.
function line(from,to,edge,compact){
  const {bend,label,kind}=edge
  const control=(a,b)=>bend && {x:2*bend.x-(a.x+b.x)/2,y:2*bend.y-(a.y+b.y)/2}
  const direction=control(from,to)
  const start=boundary(from,direction||to,compact),end=boundary(to,direction||from,compact)
  const curve=control(start,end)
  const dx=end.x-(curve||start).x,dy=end.y-(curve||start).y,distance=Math.hypot(dx,dy)||1
  const x=dx/distance,y=dy/distance
  const left=bend?.x??(start.x+end.x)/2,top=bend?.y??(start.y+end.y)/2
  const shift=(label || edge.instructions?.trim()) && Math.abs(x)>.75?(compact?22:16):0
  let d='M'+start.x+' '+start.y+(curve?'Q'+curve.x+' '+curve.y+' ':'L')+end.x+' '+end.y
  if(kind!=='line') d+='m'+(-9*x-5*y)+' '+(-9*y+5*x)+'L'+end.x+' '+end.y+'l'+(-9*x+5*y)+' '+(-9*y-5*x)
  return {d,start,end,left,top:top-shift}
}

export function workflowCanvas(host,{graph,devices=[],configure,references,onChange=()=>{}}={}){
  const root=el('div','editor'),bar=el('div','bar'),palette=el('div','palette')
  const board=el('div','board'),world=el('div','world')
  const wires=document.createElementNS(svgNS,'svg')
  wires.classList.add('wc-wires')
  wires.setAttribute('aria-hidden','true')
  const preview=document.createElementNS(svgNS,'path')
  preview.classList.add('wc-preview')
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
  let connecting,hovered,autoFocused
  let automatic=!graph || arranged(graph),gestures
  let scale=1,offsetX=0,offsetY=0,compact=false
  const items=new Map(),paths=new Map(),history=[],future=[]
  const read=()=>structuredClone(data)
  const undo=button('Undo','M9 4 3 10l6 6M3 10h12a6 6 0 0 1 0 12h-3',()=>restore(history,future))
  const redo=button('Redo','M15 4l6 6-6 6m6-6H9a6 6 0 0 0 0 12h3',()=>restore(future,history))
  const zoomIn=button('Zoom in','Plus',()=>zoom(scale*1.2))
  const zoomOut=button('Zoom out','M4 12h16',()=>zoom(scale/1.2))
  const fitButton=button('Fit workflow','Maximize2',fit)
  const percent=el('span','percent')
  const choose=button('Add node','Plus',e=>{
    cancelArrow()
    showPalette(palette.hidden)
    if(!e.detail && !palette.hidden) palette.querySelector('button')?.focus()
  },true)
  const connect=button('Arrow','ArrowRight',()=>startLink(false),true)
  const drawLine=button('Line','M4 20L20 4',()=>startLink(true),true)
  for(const b of [connect,drawLine]) b.setAttribute('aria-pressed','false')
  const controls=el('div','controls'),view=el('div','controls')
  controls.append(choose,connect,drawLine)
  view.append(undo,redo,zoomOut,percent,zoomIn,fitButton)
  bar.append(controls,view)
  function showPalette(open){
    palette.hidden=!open
    choose.setAttribute('aria-expanded',String(open))
    if(open){
      const n=find(selected)
      palette.firstChild.textContent=taskEdge(edge(selected))?'Insert on arrow':
        !n || !step(n)?'Workflow':n.kind==='result'?'Insert before Result':'Insert after '+title(n)
    }
  }
  showPalette(false)
  for(const [kind,name] of Object.entries(kinds)){
    if(kind==='text' && devices.length){
      const list=el('div','machines')
      for(const d of devices){
        const b=button(d.name+(d.online?'':' · Offline'),['ios','android'].includes(d.platform)?'Smartphone':d.platform==='macos'?'Laptop':'Monitor',()=>add('machine',d),true)
        list.append(b)
      }
      palette.append(el('strong',null,'Linked machines'),list)
    }
    if(kind==='human'||kind==='text') palette.append(el('strong',null,kind==='human'?'Workflow':'Text and shapes'))
    palette.append(button(name,labels[kind],()=>add(kind),true))
  }
  function taskEdge(e){
    return e && e.kind!=='line' && step(find(e.from)) && step(find(e.to))
  }
  function canInsert(e){
    return taskEdge(e) && find(e.from).kind!=='result' && workflowTarget(data,e.from)
  }
  function startInsert(n){
    const stop=connecting?.insert===n
    cancelArrow()
    if(stop) return
    showPalette(false)
    connecting={insert:n}
    status.textContent='Choose an arrow after Luma intelligence to insert this step.'
    const candidates=data.edges.filter(canInsert)
    for(const e of candidates) paths.get(e.id).classList.add('wc-insert')
    status.scrollIntoView({block:'nearest'})
    items.get(candidates[0]?.id)?.focus({preventScroll:true})
  }
  function clearPreview(){
    hovered?.classList.remove('wc-destination')
    hovered=null
    preview.removeAttribute('d')
  }
  function cancelArrow(){
    if(connecting?.link) paths.get(connecting.link.id)?.classList.remove('wc-rewiring')
    if(connecting?.insert) for(const path of paths.values()) path.classList.remove('wc-insert')
    connecting=null
    clearPreview()
    status.textContent=''
    connect.setAttribute('aria-pressed','false')
    drawLine.setAttribute('aria-pressed','false')
    board.classList.remove('wc-linking')
  }
  function startLink(lineOnly,link,side='to'){
    const stop=connecting?.lineOnly===lineOnly && !link
    cancelArrow()
    showPalette(false)
    if(stop) return
    const source=link?link[side==='to'?'from':'to']:find(selected)?.id
    connecting={lineOnly,link,side,source}
    const tool=lineOnly?drawLine:connect
    tool.setAttribute('aria-pressed','true')
    if(link) paths.get(link.id).classList.add('wc-rewiring')
    status.textContent=link?'Choose the new '+(side==='from'?'start.':'end.'):
      source?'Choose the destination from '+title(find(source))+'.':'Choose a starting node.'
    board.classList.add('wc-linking')
  }
  root.addEventListener('pointerdown',()=>{autoFocused=null})
  root.addEventListener('focusout',()=>{autoFocused=null})
  root.addEventListener('input',()=>{autoFocused=null})
  root.addEventListener('keydown',e=>{
    tapped=undefined
    if(e.isComposing) return
    if(['Delete','Backspace'].includes(e.key) && !connecting && palette.hidden &&
      !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey){
      // The first keystroke after selecting an object can delete it. A
      // click, caret movement or edit gives the inspector normal text keys.
      const fresh=e.target===autoFocused
      if(board.contains(e.target) || e.target.matches('.wc-remove') || fresh){
        e.preventDefault()
        if(e.repeat) return
        const id=e.target.closest('[data-id]')?.dataset.id
        if(id && id!==selected) select(id)
        if(selected) remove()
        return
      }
    }
    autoFocused=null
    if(e.key==='Escape' && (connecting || !palette.hidden)){
      e.preventDefault()
      const target=connecting?.insert?inspector.querySelector('.wc-insert-step'):connecting?(connecting.lineOnly?drawLine:connect):choose
      cancelArrow()
      showPalette(false)
      target?.focus()
    }
    if(e.key==='Enter' && e.target.tagName==='INPUT') e.preventDefault()
  })

  function snapshot(){return {data:read(),selected,automatic}}
  function keep(state){
    if(history.length>=40) history.shift()
    history.push(state)
    future.length=0
  }
  // A change from elsewhere first puts a running drag back.
  function remember(){
    gestures?.drop()
    keep(snapshot())
  }
  function changed(){
    undo.disabled=!history.length
    redo.disabled=!future.length
    onChange(read())
  }
  function restore(from,to){
    gestures?.drop()
    if(!from.length) return
    to.push(snapshot())
    ;({data,selected,automatic}=from.pop())
    redraw(selected)
    fit()
    changed()
  }
  function focusField(){
    inspector.scrollIntoView({block:'nearest'})
    const field=inspector.querySelector('input,textarea,select')
    field?.focus({preventScroll:true})
    field?.select?.()
    autoFocused=field
  }
  function add(kind,machine){
    if(data.nodes.length>=nodeLimit){status.textContent='Remove a node before adding another.';return}
    const next=node(kind,machine),picked=taskEdge(edge(selected)) && edge(selected)
    const path=sequence(data)
    let prior=find(selected)
    if(!prior || !step(prior)) prior=path.at(-1)
    // Insert into the selected arrow or after the selected step. Adding to a
    // finished path places the new phase immediately before its result.
    const link=picked || data.edges.find(e=>taskEdge(e) &&
      (prior?.kind==='result'?e.to===prior.id:e.from===prior?.id))
    const before=link?find(link.from):prior
    const join=step(next) && before && step(before)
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
      const increment=next.y>0?-150:150
      while(data.nodes.some(n=>n!==next && Math.abs(n.x-next.x)<(n.w||134)/2+81 && Math.abs(n.y-next.y)<(n.h||134)/2+67))
        next.y+=increment
    }
    redraw(next.id)
    fit()
    changed()
    focusField()
  }
  function remove(){
    const prior=find(selected)
    const inEdges=data.edges.filter(e=>e.to===selected && taskEdge(e))
    const out=data.edges.filter(e=>e.from===selected && taskEdge(e))
    remember()
    data.nodes=data.nodes.filter(n=>n.id!==selected)
    data.edges=data.edges.filter(e=>e.id!==selected && e.from!==selected && e.to!==selected)
    const from=inEdges[0]?.from,to=out[0]?.to
    if(inEdges.length===1 && out.length===1 && from!==to && step(prior) && !data.edges.some(e=>e.kind!=='line' && e.from===from && e.to===to)){
      const replacement=arrow(from,to,inEdges[0].label||out[0].label)
      const instructions=inEdges[0].instructions||out[0].instructions
      if(instructions) replacement.instructions=instructions
      data.edges.push(replacement)
    }
    if(automatic) layout(data,board.clientWidth)
    redraw(to||from)
    fit()
    changed()
    choose.focus({preventScroll:true})
  }
  function select(id){
    showPalette(false)
    if(connecting){
      if(connecting.insert){
        const link=edge(id),n=connecting.insert
        if(!canInsert(link)) return
        if(data.edges.length>=edgeLimit){status.textContent='Remove a connection before inserting a step.';return}
        remember()
        data.edges.push(arrow(n.id,link.to))
        link.to=n.id
        if(automatic) layout(data,board.clientWidth)
        redraw(n.id)
        fit()
        changed()
        return
      }
      if(!find(id)){status.textContent='Choose a node.';return}
      const {source,lineOnly,side,link}=connecting
      if(!source){
        connecting.source=id
        status.textContent='Choose a destination on the map.'
      }else{
        const [from,to]=side==='from'?[id,source]:[source,id]
        if(from===to || data.edges.some(e=>e!==link && (e.kind==='line')===lineOnly && e.from===from && e.to===to)){
          status.textContent='Choose a different destination.'
          return
        }
        if(!link && data.edges.length>=edgeLimit){status.textContent='Remove a connection before adding another.';return}
        if(link?.[side]===id){cancelArrow();return}
        remember()
        const next=link||arrow(from,to)
        if(link) link[side]=id
        else{
          if(lineOnly) next.kind='line'
          data.edges.push(next)
        }
        redraw(next.id)
        changed()
        return
      }
    }else status.textContent=''
    selected=id
    for(const [key,b] of items) b.setAttribute('aria-pressed',String(key===id))
    for(const [key,path] of paths) path.classList.toggle('wc-active',key===id)
    showHandles()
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
    const instructions=row.instructions?.trim()
    if(instructions) button.setAttribute('aria-description',instructions)
    else button.removeAttribute('aria-description')
    if(row.from){
      const start=title(find(row.from)),end=title(find(row.to))
      button.setAttribute('aria-label',edgeName(row)+' from '+start+' to '+end+(row.label?' · '+row.label:''))
      button.replaceChildren()
      if(row.label || instructions) button.append(el('span',null,row.label||instructions))
      button.title=(row.label||edgeName(row))+' · Drag to bend'+(instructions?'\n'+instructions:'')
      return
    }
    const name=title(row)
    button.classList.toggle('wc-configured',!!row.choice)
    button.classList.toggle('wc-step',annotation && step(row))
    button.setAttribute('aria-label',name+(row.text && row.kind!=='machine'?' · '+row.text:''))
    button.title=button.getAttribute('aria-label')
    if(row.choice) button.title+=' · '+summary(row.choice)
    if(instructions) button.title+='\n'+instructions
    button.querySelector('.wc-title').textContent=annotation?row.text||instructions||name:name
    const detail=button.querySelector('.wc-sub')
    if(detail){
      detail.textContent=row.kind==='machine'?(device(row)?.online?'Online':device(row)?'Offline':row.machineId?'Unavailable':'Select below'):
        row.text || instructions || (row.kind==='phase'?'Add instructions':'')
    }
  }
  function summary(choice){
    const name=choice.id==='current'?'Current provider':choice.id
    return [name,choice.model,choice.effort,choice.permission].filter(Boolean).join(' · ')
  }
  function settings(n){
    const target=workflowTarget(data,n.id)
    const inherited=target?.kind==='luma'?'From Luma':target?'From '+title(target):'Connect this step'
    const description=n.choice?summary(n.choice):n.kind==='result'?'Luma default':n.kind==='phase' || note(n)?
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
  function refer(n,list){
    remember()
    if(list.length) n.references=list
    else delete n.references
    inspect()
    changed()
  }
  function editText(field,row,key,refresh){
    field.dir='auto'
    field.maxLength=key==='label'?80:400
    field.value=row[key]||''
    let editing=false
    field.onblur=()=>{editing=false}
    field.oninput=()=>{
      if(connecting) cancelArrow()
      if(!editing) remember()
      editing=true
      const wasStep=note(row) && step(row)
      if(key==='instructions' && !field.value.trim()) delete row.instructions
      else row[key]=field.value
      if(note(row) && wasStep!==step(row)){
        if(!step(row)){
          delete row.choice
          delete row.references
        }
        for(const e of data.edges) if(e.to===row.id || e.from===row.id)
          paths.get(e.id).classList.toggle('wc-dashed',!taskEdge(e))
        refresh?.()
      }
      describe(row)
      if(row.from) positionEdge(row)
      changed()
    }
  }
  function inspect(){
    inspector.replaceChildren()
    const n=find(selected),link=edge(selected)
    if(!n && !link){
      inspector.append(el('span','hint','Select a node or arrow to edit. Drag to move the map.'))
      return
    }
    const label=el('label','field'),removeButton=button(link?'Remove '+edgeName(link).toLowerCase():'Remove node','Trash2',remove)
    removeButton.classList.add('wc-remove')
    const startingHuman=n?.kind==='human' && !data.edges.some(e=>e.to===n.id && taskEdge(e))
    const captions={human:'Human prompt',phase:n?.kind==='phase'?title(n):'',luma:'Luma prompt',result:'Result prompt'}
    const caption=link?edgeName(link)+' label':n.kind==='machine'?'Machine':captions[n.kind]||'Annotation'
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
        focusField()
      }
    }else{
      field.placeholder=link?(taskEdge(link)?'Describe this handoff':'Label this connection'):note(n)?'Label this shape':n.kind==='phase'?'What should happen in this phase?':
        n.kind==='result'?'How should Luma present the result?':startingHuman?'Ask an opening question or leave blank to start right away.':
        n.kind==='human'?'What should the person provide?':'Leave blank to route only, or give Luma a task.'
      if(!link) field.rows=2
      editText(field,link||n,link?'label':'text')
    }
    const fields=el('div','fields'),extra=el('label','field'),instructions=el('textarea','instructions')
    const context=el('small','context'),actions=el('div','step-actions')
    instructions.rows=2
    instructions.setAttribute('aria-label','Instructions')
    instructions.placeholder='Add instructions (optional)'
    extra.append(el('span',null,'Instructions'),instructions,context)
    // The references of one step stand on its node. What they name is read only at a run.
    const refs=references && n && el('div','step-actions')
    fields.append(label,extra)
    if(refs) fields.append(refs)
    inspector.append(fields,actions)
    const guidance={
      human:'Include these details in the question for the person.',
      machine:'Applies to phases and shapes until the next Machine, Luma or Result.',
      luma:'Give Luma a task or add details to its prompt.',
      phase:'Use the prompt, instructions or both for this phase.',
      result:'Tell Luma how to present the result.'
    }
    function refreshActions(){
      actions.replaceChildren()
      const shape=n && note(n)
      const incoming=shape && data.edges.some(e=>e.to===n.id && taskEdge(e))
      const outgoing=shape && data.edges.some(e=>e.from===n.id && taskEdge(e))
      const detached=shape && !incoming && !outgoing
      context.textContent=link?(taskEdge(link)?'Pass the label and instructions to the next step once.':'For readers only.'):
        !shape?guidance[n.kind]:!step(n)?'Add instructions to turn this shape into a step.':
        detached?'Insert on an arrow or connect this step with arrows.':
        !incoming?'Add an incoming arrow to this step.':!outgoing?'Add an arrow to the next step.':
        'This step runs the instructions. Its label is for readers.'
      instructions.setAttribute('aria-description',context.textContent)
      if(detached && step(n) && data.edges.some(canInsert)){
        const insert=button('Insert on arrow','ArrowRight',()=>startInsert(n),true)
        insert.classList.add('wc-insert-step')
        actions.append(insert)
      }
      if(configure && (['machine','luma','phase','result'].includes(n?.kind) || shape && step(n) && workflowTarget(data,n.id)))
        actions.append(settings(n))
      refreshReferences()
    }
    function refreshReferences(){
      if(!refs) return
      refs.replaceChildren()
      refs.hidden=!(step(n) && (note(n) || ['luma','phase','result'].includes(n.kind)))
      if(refs.hidden) return
      for(const held of n.references||[])
        refs.append(button('Remove '+(held.label||held.kind),'Trash2',()=>refer(n,n.references.filter(r=>r!==held)),true))
      const add=button('Add reference','M12 5v14M5 12h14',()=>references.pick(add,picked=>{
        const had=n.references||[]
        if(find(n.id)!==n || had.length>=16 || had.some(r=>r.kind===picked.kind && r.id===picked.id)) return
        refer(n,[...had,{...picked,revision:null}])
      }),true)
      refs.append(add)
    }
    editText(instructions,link||n,'instructions',refreshActions)
    refreshActions()
    if(link?.bend) inspector.append(button('Straighten '+edgeName(link).toLowerCase(),'M4 20L20 4',()=>{
      remember()
      delete link.bend
      positionEdge(link)
      inspect()
      changed()
      focusField()
    }))
    inspector.append(removeButton)
  }

  function handle(kind,title){
    const grip=button(title,null,e=>{
      // A pointer's tap comes through the gestures.
      if(kind==='size' || e?.detail) return
      const link=edge(selected)
      if(link) startLink(link.kind==='line',link,kind)
    })
    grip.className='wc-grip'
    grip.dataset.grip=kind
    return grip
  }
  const sizeGrip=handle('size','Resize shape with drag or arrow keys')
  const fromGrip=handle('from','Move start'),toGrip=handle('to','Move end')
  function place(b,x,y){
    b.style.left=x+'px'
    b.style.top=y+'px'
  }
  function showHandles(){
    const n=find(selected),link=edge(selected)
    sizeGrip.hidden=!(n && note(n))
    fromGrip.hidden=toGrip.hidden=!link
    if(n && note(n)) positionNode(n)
    if(link) positionEdge(link)
  }
  function positionNode(n){
    const b=items.get(n.id)
    place(b,n.x,n.y)
    if(note(n)){
      const [w,h]=shapeSize(n)
      b.style.width=w+'px'
      b.style.height=h+'px'
      if(selected===n.id) place(sizeGrip,n.x+w/2,n.y+h/2)
    }
  }
  function positionEdge(e){
    const from=find(e.from),to=find(e.to)
    const b=items.get(e.id),{d,left,top,start,end}=line(from,to,e,compact)
    b.classList.toggle('wc-vertical',Math.abs(from.y-to.y)>Math.abs(from.x-to.x))
    place(b,left,top)
    for(const path of paths.get(e.id).children) path.setAttribute('d',d)
    if(selected===e.id){
      // Keep the label tappable on short links even in a phone overview.
      function pin(grip,end){
        const dx=end.x-left,dy=end.y-top
        const factor=Math.max(1,18/(scale*Math.hypot(dx,dy)||18))
        place(grip,left+dx*factor,top+dy*factor)
      }
      pin(fromGrip,start)
      pin(toGrip,end)
    }
  }
  function bendEdge(link,x,y){
    link.bend={x:point(x),y:point(y)}
    positionEdge(link)
  }
  function resizeShape(n,start,dx,dy){
    const size=v=>Math.round(clamp(v,workflowSize.min,workflowSize.max))
    if(n.kind==='circle') dx=dy=Math.abs(dx)>Math.abs(dy)?dx:dy
    n.w=size(start.w+dx)
    n.h=size(start.h+dy)
    move(n,start.x+(n.w-start.w)/2,start.y+(n.h-start.h)/2)
  }
  function nudge(e,row,resize=false){
    if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) return
    e.preventDefault()
    cancelArrow()
    if(row.id!==selected) select(row.id)
    if(!e.repeat) remember()
    automatic=false
    const amount=e.shiftKey?30:8
    const dx=e.key==='ArrowLeft'?-amount:e.key==='ArrowRight'?amount:0
    const dy=e.key==='ArrowUp'?-amount:e.key==='ArrowDown'?amount:0
    const b=items.get(row.id)
    if(resize){
      const [w,h]=shapeSize(row)
      resizeShape(row,{...row,w,h},dx,dy)
    }else if(row.from){
      const adding=!row.bend
      bendEdge(row,(row.bend?.x??b.offsetLeft)+dx,(row.bend?.y??b.offsetTop)+dy)
      if(adding) inspect()
    }else move(row,row.x+dx,row.y+dy)
    reveal(resize?sizeGrip:b)
    changed()
  }
  sizeGrip.onkeydown=e=>nudge(e,find(selected),true)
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
    b.onfocus=()=>{if(!holding && b.matches(':focus-visible')) reveal(b)}
    b.onkeydown=e=>nudge(e,row)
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
      g.classList.toggle('wc-dashed',!taskEdge(e))
      const hit=document.createElementNS(svgNS,'path')
      g.append(hit,hit.cloneNode())
      g.dataset.id=e.id
      wires.append(g)
      paths.set(e.id,g)
      target(e)
      describe(e)
      positionEdge(e)
    }
    wires.append(preview)
    world.append(sizeGrip,fromGrip,toGrip)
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
    if(compact!==(scale<.76)){
      compact=scale<.76
      world.classList.toggle('wc-compact',compact)
      data.edges.forEach(positionEdge)
    }else if(edge(selected)) positionEdge(edge(selected))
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
    const xs=[],ys=[]
    for(const n of data.nodes){
      const [w,h]=note(n)?shapeSize(n):[144,92]
      xs.push(n.x-w/2-10,n.x+w/2+10)
      ys.push(n.y-h/2-10,n.y+(note(n)?h/2+10:96))
    }
    for(const e of data.edges){
      if(!e.bend) continue
      const box=paths.get(e.id).getBBox()
      xs.push(box.x,box.x+box.width,e.bend.x-64,e.bend.x+64)
      ys.push(box.y,box.y+box.height,e.bend.y-42,e.bend.y+24)
    }
    if(!xs.length){xs.push(-82,82);ys.push(-56,96)}
    const left=Math.min(...xs),top=Math.min(...ys)
    const width=Math.max(...xs)-left,height=Math.max(...ys)-top
    scale=Math.min(1.12,(board.clientWidth-12)/width,(board.clientHeight-12)/height)
    offsetX=(board.clientWidth-width*scale)/2-left*scale
    offsetY=(board.clientHeight-height*scale)/2-top*scale
    paintView()
  }

  // The rule for a drag is web/canvas-gestures.js. Nothing is written before the release.
  let tapped,holding=false
  // A finger reaches 44 pixels at least: by nearness, without a larger drawing.
  const off=(b,x,y)=>{
    const r=b.getBoundingClientRect()
    const dx=Math.abs(x-r.left-r.width/2),dy=Math.abs(y-r.top-r.height/2)
    return {d:Math.hypot(dx,dy),inside:dx<=Math.max(r.width,44)/2 && dy<=Math.max(r.height,44)/2}
  }
  function near(list,x,y){
    let found,least=Infinity
    for(const b of list){
      if(b.hidden) continue
      const {d,inside}=off(b,x,y)
      if(inside && d<least){found=b;least=d}
    }
    return found
  }
  function hit(x,y,type){
    const under=document.elementFromPoint(x,y)
    if(!under || !board.contains(under)) return null
    let grip=under.closest('[data-grip]'),item=under.closest('[data-id]')
    if(!grip && type==='touch'){
      if(!board.classList.contains('wc-linking')) grip=near([sizeGrip,fromGrip,toGrip],x,y)
      // A node in reach goes before the wire under the finger.
      if(!item || !find(item.dataset.id)) item=near(data.nodes.map(n=>items.get(n.id)),x,y)||item
      if(grip && item && find(item.dataset.id) && off(item,x,y).d<off(grip,x,y).d) grip=null
    }
    if(grip) return {kind:'handle',id:selected,end:grip.dataset.grip}
    const id=item?.dataset.id
    return id?{kind:find(id)?'node':'edge',id,end:null}:null
  }
  const toClient=({x,y})=>{
    const rect=board.getBoundingClientRect()
    return {clientX:rect.left+board.clientLeft+offsetX+x*scale,clientY:rect.top+board.clientTop+offsetY+y*scale}
  }
  function destination(e){
    // During pointer capture e.target is the board even over another node.
    for(const element of document.elementsFromPoint(e.clientX,e.clientY)){
      const b=element.closest('.wc-node')
      if(b && board.contains(b)) return b
    }
  }
  function updatePreview(e){
    if(!connecting?.source) return
    clearPreview()
    const {source,link,side,lineOnly}=connecting
    const origin=find(source),target=destination(e)
    if(target && target.dataset.id!==source){
      hovered=target
      hovered.classList.add('wc-destination')
    }
    const end=hovered?find(hovered.dataset.id):gestures.to(e.clientX,e.clientY)
    const [a,b]=side==='from'?[end,origin]:[origin,end]
    preview.setAttribute('d',line(a,b,link||{kind:lineOnly?'line':undefined},compact).d)
  }
  const endpoint=grip=>grip==='from'||grip==='to'
  const moved=['x','y','w','h','bend']
  // Called at the press: it changes nothing that a person sees.
  function begin({kind,id,end},from){
    const row=find(id)||edge(id)
    return row?{id,row,from,grip:kind==='handle'?end:null,started:false}:null
  }
  function start(session){
    const {id,row,grip}=session
    session.started=true
    session.selected=selected
    board.classList.add('wc-grab')
    if(endpoint(grip)){
      startLink(row.kind==='line',row,grip)
      return
    }
    cancelArrow()
    if(selected!==id) select(id)
    holding=true
    items.get(id).focus({preventScroll:true})
    holding=false
    session.before=snapshot()
    session.was=Object.fromEntries(moved.map(key=>[key,row[key]]))
    automatic=false
    if(grip==='size'){
      const [w,h]=shapeSize(row)
      session.origin={x:row.x,y:row.y,w,h}
    }else if(row.from){
      const on=line(find(row.from),find(row.to),row,compact)
      session.origin={x:on.left,y:row.bend?.y??(on.start.y+on.end.y)/2}
    }else session.origin={x:row.x,y:row.y}
  }
  // The offset between the finger and the item at the press is kept.
  function drag(session,at){
    if(!session.started) start(session)
    const {row,grip,from,origin}=session
    if(endpoint(grip)){
      if(!connecting) return
      updatePreview(toClient(at))
      place(grip==='from'?fromGrip:toGrip,at.x,at.y)
      return
    }
    const dx=at.x-from.x,dy=at.y-from.y
    if(grip==='size') resizeShape(row,origin,dx,dy)
    else if(row.from) bendEdge(row,origin.x+dx,origin.y+dy)
    else move(row,origin.x+dx,origin.y+dy)
  }
  function commit(session,at){
    drag(session,at)
    board.classList.remove('wc-grab')
    const {row,grip,was,before}=session
    if(endpoint(grip)){
      // Something else may have ended the link mode: the grip still goes back.
      if(!connecting) return positionEdge(row)
      const target=destination(toClient(at))
      if(target) select(target.dataset.id)
      cancelArrow()
      positionEdge(row)
      items.get(selected)?.focus({preventScroll:true})
      return
    }
    if(moved.every(key=>JSON.stringify(row[key])===JSON.stringify(was[key]))){
      automatic=before.automatic
      return
    }
    keep(before)
    if(row.from) inspect()
    changed()
  }
  function cancel(session){
    if(!session.started) return
    board.classList.remove('wc-grab')
    const {row,grip,was,before}=session
    if(endpoint(grip)) cancelArrow()
    else{
      for(const key of moved){
        if(was[key]===undefined) delete row[key]
        else row[key]=was[key]
      }
      automatic=before.automatic
    }
    if(row.from) positionEdge(row)
    else{
      positionNode(row)
      for(const e of data.edges) if(e.from===row.id || e.to===row.id) positionEdge(e)
    }
    if(session.selected!==selected) select(session.selected)
    items.get(selected)?.focus({preventScroll:true})
  }
  function pick(id){
    select(id)
    if(id && !connecting) focusField()
  }
  board.onpointerdown=()=>{tapped=undefined}
  board.onpointermove=e=>{if(gestures.active()==='none') updatePreview(e)}
  board.onpointerup=board.onpointercancel=()=>{if(gestures.active()==='none') board.classList.remove('wc-grab')}
  board.onpointerleave=()=>{if(gestures.active()!=='item') clearPreview()}
  // Wait for click so a touch-generated button activation cannot steal the
  // caret back after pointerup. Keyboard clicks have no pointer gesture.
  board.onclick=e=>{
    const tap=tapped
    tapped=undefined
    if(tap){
      const {kind,id,end}=tap.target||{}
      if(kind!=='handle') pick(id)
      else if(endpoint(end) && edge(id)) startLink(edge(id).kind==='line',edge(id),end)
    }else if(!e.detail && !e.target.closest('[data-grip]')) pick(e.target.closest('[data-id]')?.dataset.id)
  }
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
  gestures=createGestures({element:board,hit,view:()=>({scale,x:offsetX,y:offsetY}),
    begin,move:drag,commit,cancel,
    pan({dx,dy}){
      board.classList.add('wc-grab')
      offsetX+=dx
      offsetY+=dy
      paintView()
    },
    zoom:({scale:next,at})=>zoom(next,at.x*scale+offsetX,at.y*scale+offsetY),
    tap:target=>{tapped={target}}})
  return {read,dispose(){gestures.dispose();resize.disconnect();root.remove()}}
}
