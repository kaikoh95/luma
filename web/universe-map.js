import icons from './icons.js'
import {sheets} from './loading-shell.js'
import {createGestures} from './canvas-gestures.js'
import {createMapLines} from './universe-lines.js'
import {createFlock} from './view-window.js'
import {createRelations} from './universe-relations.js'
import {BUILTINS,FRAMES,builtinTitles,createBuiltin} from './universe-builtin.js'

// WebKit dashes the whole of a path again for every tile of the map it paints, so long dashed ways make panning and
// zooming stutter. They are drawn as short pieces instead: each a path of its own, a shared stretch only once, and a
// straight run cut after whole periods of its dashes, so that the dashes stand where they stood.
export function pieces(paths,period){
  const made=new Set()
  for(const d of paths){
    let x=0,y=0,left=0,top=0
    for(const [,command,rest] of d.matchAll(/([MLHVCQZ])([^MLHVCQZ]*)/g)){
      const n=(rest.match(/-?\d+(\.\d+)?(e-?\d+)?/g)||[]).map(Number)
      const [nx,ny]=command==='H'?[n[0],y]:command==='V'?[x,n[0]]:command==='Z'?[left,top]:[n.at(-2),n.at(-1)]
      if(command==='M') [left,top]=[nx,ny]
      else if(command==='C' || command==='Q') made.add('M '+x+' '+y+' '+command+' '+n.join(' '))
      else{
        const length=Math.hypot(nx-x,ny-y),step=period*Math.ceil(240/period)
        for(let at=0;at<length;at+=step){
          const from=at/length,to=Math.min(1,(at+step)/length)
          made.add('M '+(x+(nx-x)*from)+' '+(y+(ny-y)*from)+' L '+(x+(nx-x)*to)+' '+(y+(ny-y)*to))
        }
      }
      x=nx
      y=ny
    }
  }
  return [...made]
}

// The map uses real controls for labels and an SVG layer for connections.
// Their geometry follows the same grid at wide and narrow workspace widths.
const namespace='http://www.w3.org/2000/svg'
const framed=id=>id.startsWith('theme:') || FRAMES.includes(id)
const builtinIcons={workflows:'Layers3',notes:'StickyNote',goals:'ListChecks',schedules:'CalendarClock'}
// An entry that goes along only where it is mentioned: the person said so, or it is a lesson of Luma whose source is
// gone. The same rule as the rows of the entries (hub/universe-rows.js).
const quiet=entry=>entry.apply==='asked' || entry.apply==='mention' && !!entry.learning && !entry.learning.edited
// Above this many loose entries one arrow leads to all of them. Above this many themes their ways run together.
const MANY=12
const THEMES=4
// Above MANY in one place, entries stand in a grid of which only what is in view is in the page. Below this zoom the
// rest are dots, and the whole is never shown smaller than the least one.
const CELL={width:112,height:96}
const DOTS=.5
const LEAST=.1
// How long a finger rests on an entry before it takes it along.
const HOLD=350
// Where the stars stand on the lower half of the layer, in degrees from the right. The lowest point stays free.
function starAngles(count){
  const left=Math.ceil(count/2)
  return Array.from({length:count},(_,index)=>{
    const side=index<left?0:1,at=side?index-left:index,of=side?count-left:left
    const degrees=14+(of>1?(side?of-1-at:at)*62/(of-1):31)
    return side?degrees:180-degrees
  })
}
// An angle of the lower half near the wanted one at which an arrow touches no star.
function clear(stars,wanted){
  if(stars.every(star=>Math.abs(star-wanted)>8)) return wanted
  const marks=[...stars,0,180].sort((a,b)=>a-b)
  return marks.slice(1).map((mark,i)=>(mark+marks[i])/2).sort((a,b)=>Math.abs(a-wanted)-Math.abs(b-wanted))[0]
}
function svg(tag,attributes){
  const node=document.createElementNS(namespace,tag)
  for(const [name,value] of Object.entries(attributes)) node.setAttribute(name,value)
  return node
}
function element(tag,className,text=''){
  const node=document.createElement(tag)
  node.className=className
  node.textContent=text
  return node
}

export function universeMap({graph,node,editTheme,editEdge,editMachine,change,create,history,duplicate,rule,builtin=createBuiltin()}){
  const board=element('div','universe-graph')
  board.setAttribute('role','group')
  board.setAttribute('aria-label','Universe map')
  const canvas=element('div','universe-canvas')
  const lines=svg('svg',{class:'universe-connections',focusable:'false'})
  const root=element('div','universe-core')
  const sun=node('Luma Intelligence','intelligence','sun',true)
  const hole=node('System','system','hole',true)
  const heart=element('div','universe-heart')
  const ring=element('div','universe-ring')
  ring.setAttribute('role','group')
  ring.setAttribute('aria-label','Workflows layer')
  const layer=svg('svg',{viewBox:'0 0 400 200',preserveAspectRatio:'none',focusable:'false','aria-hidden':'true'})
  layer.append(svg('path',{class:'universe-ring-dome',d:'M2 100 A198 98 0 0 0 398 100 Z'}),
    svg('ellipse',{class:'universe-ring-line',cx:200,cy:100,rx:198,ry:98}))
  const orbits=element('div','universe-ring-stars')
  const name=element('button','universe-ring-name')
  name.type='button'
  const retry=press('retry:workflows','Try again','btn universe-ring-retry')
  ring.append(layer,orbits,name,retry)
  heart.append(ring,sun)
  root.append(hole,heart)
  const builtins=element('div','universe-builtins')
  const frames=new Map()
  for(const key of FRAMES){
    const frame=element('section','universe-cluster universe-builtin')
    frame.dataset.point=key
    const summary=element('button','universe-cluster-title')
    summary.type='button'
    const stars=element('div','universe-stars')
    const foot=element('div','universe-builtin-foot')
    frame.append(summary,stars,foot)
    builtins.append(frame)
    frames.set(key,{frame,summary,stars,foot})
  }
  const constellation=element('div','universe-constellations')
  canvas.append(lines,root,builtins,constellation)
  canvas.classList.add('cs-sky')
  const viewport=element('div','universe-viewport')
  viewport.tabIndex=0
  viewport.setAttribute('aria-label','Universe canvas. Arrow keys pan.')
  const controls=element('div','universe-map-controls cs-controls')
  const zoomOut=element('button','cs-control','−'),zoomIn=element('button','cs-control','+')
  const reset=element('button','cs-control','100%')
  zoomOut.setAttribute('aria-label','Zoom out')
  zoomIn.setAttribute('aria-label','Zoom in')
  reset.setAttribute('aria-label','Reset view')
  for(const button of [zoomOut,reset,zoomIn]) button.type='button'
  controls.append(zoomOut,reset,zoomIn)
  viewport.append(canvas)
  const said=element('p','universe-said','Through Workflows, Luma reaches Notes, Goals, Schedules and your themes and entries.')
  board.append(said,viewport)

  const positions=new Map([['intelligence',sun],['system',hole],['workflows',ring]])
  for(const [key,{summary}] of frames) positions.set(key,summary)
  // Connect context sources toward whoever consumes that context.
  const edges=[['system','intelligence','guidance']]
  const {entries,themes}=graph
  const clusters=new Map()
  const counts=new Map()
  for(const entry of entries) for(const id of entry.themes) counts.set(id,(counts.get(id)||0)+1)
  function resize(cluster,[width,height]){
    cluster.style.width=width+'px'
    cluster.style.minHeight=height+'px'
  }
  for(const theme of themes){
    const cluster=element('section','universe-cluster')
    cluster.dataset.point='theme:'+theme.id
    const summary=element('button','universe-cluster-title')
    summary.type='button'
    summary.onclick=()=>editTheme(theme)
    summary.setAttribute('aria-label','Manage theme '+theme.title)
    summary.append(element('span','universe-cluster-orbit'),element('span','universe-cluster-name',theme.title),
      element('span','universe-cluster-count',String(counts.get(theme.id)||0)))
    const leaves=element('div','universe-planets')
    const key=cluster.dataset.point
    const grip=element('button','universe-grip')
    grip.type='button'
    grip.setAttribute('aria-label','Resize theme '+theme.title)
    grip.title='Drag or use arrow keys to resize'
    if(graph.sizes?.[key]) resize(cluster,graph.sizes[key])
    grip.onkeydown=event=>{
      if(!event.key.startsWith('Arrow')) return
      event.preventDefault()
      const w=cluster.offsetWidth+({ArrowLeft:-20,ArrowRight:20}[event.key]||0)
      const h=cluster.offsetHeight+({ArrowUp:-20,ArrowDown:20}[event.key]||0)
      const host=board.closest('.universe-surface')
      change(data=>{data.sizes[key]=[Math.max(144,w),Math.max(72,h)]})
      host?.querySelector('[data-point="'+CSS.escape(key)+'"] .universe-grip')?.focus()

    }
    cluster.append(summary,grip,leaves)
    clusters.set(theme.id,cluster)
    positions.set('theme:'+theme.id,summary)
    constellation.append(cluster)
  }
  const shared=element('div','universe-shared')
  const devices=new Map(graph.machines.map(m=>[m.id,m]))
  for(const entry of entries){
    const membership=entry.themes.filter(id=>clusters.has(id))
    const cluster=membership.length===1 && clusters.get(membership[0])
    const planet=node(entry.title,entry.id,entry.design,false,entry.learning?entry.learning.action+' by Luma':entry.kind)
    if(entry.learning) planet.classList.add('learned')
    positions.set(entry.id,planet)
    for(const other of entry.related) edges.push([other,entry.id,'related'])
    if(cluster) cluster.lastElementChild.append(planet)
    else if(membership.length>1){
      shared.append(planet)
      planet.setAttribute('aria-description','Shared across '+membership.length+' themes')
      for(const id of membership) edges.push([entry.id,'theme:'+id,'membership'])
    }else constellation.append(planet)
    if(entry.machine) edges.push([entry.id,'machine:'+entry.machine,'scope'])
  }
  const machineIds=new Set(entries.map(e=>e.machine).filter(Boolean))
  for(const key of Object.keys(graph.layout||{})) if(key.startsWith('machine:')) machineIds.add(key.slice(8))
  for(const machine of machineIds){
    const id='machine:'+machine
    const device=element('button','universe-node')
    device.type='button'
    device.dataset.design='machine'
    const glyph=element('span','universe-glyph')
    glyph.innerHTML='<svg viewBox="0 0 24 24" width="24" height="24" stroke="currentColor" stroke-width="1.7" fill="none">'+icons.Laptop+'</svg>'
    device.append(glyph,element('span','universe-label',devices.get(machine)?.name||'Unavailable machine'))
    device.onclick=()=>editMachine(machine)
    positions.set(id,device)
    constellation.append(device)
  }
  if(shared.childElementCount) canvas.insertBefore(shared,constellation)
  // What the person joined to Luma or System by an own line or arrow has its way already.
  const own=new Set()
  for(const {from,to} of graph.edges||[]) for(const [one,other] of [[from,to],[to,from]])
    if(one==='intelligence' || one==='system') own.add(other)
  const joined=themes.filter(theme=>!own.has('theme:'+theme.id) && entries.some(e=>e.themes.includes(theme.id) && !quiet(e)))
    .map(theme=>'theme:'+theme.id)
  const loose=entries.filter(e=>!e.themes.some(id=>clusters.has(id)))
  const free=loose.filter(e=>!quiet(e) && !own.has(e.id)).map(e=>e.id)
  const grouped=free.length>MANY
  // With that many, their names give way far off.
  board.classList.toggle('crowded',grouped || joined.length>THEMES)
  const flocks=[],flockOf=new Map()
  function gather(ids,label,more){
    const made=createFlock({document,items:ids.map(id=>({id,node:positions.get(id)})),cell:CELL,label,...more})
    flocks.push(made)
    for(const id of ids) flockOf.set(id,made)
    return made
  }
  const entries_=count=>count+(count===1?' entry':' entries')
  for(const theme of themes){
    const members=entries.filter(e=>e.themes.length===1 && e.themes[0]===theme.id).map(e=>e.id)
    if(members.length>MANY) clusters.get(theme.id).lastElementChild.append(
      gather(members,theme.title+', '+entries_(members.length),{columns:Math.min(6,Math.ceil(Math.sqrt(members.length)))}).element)
  }
  const rest=loose.filter(e=>!e.themes.length && !free.includes(e.id)).map(e=>e.id)
  let gatheredFlock=null
  if(grouped || rest.length>MANY){
    // They stand together, in rows of their own, so that what is around them is theirs.
    for(const group of [free,rest]) if(group.length){
      constellation.append(element('div','universe-break'))
      if(group.length>MANY){
        const made=gather(group,entries_(group.length),{head:28})
        if(group===free) gatheredFlock=made
        constellation.append(made.element)
      }else constellation.append(...group.map(id=>positions.get(id)))
    }
  }
  // Taken out until the first drawing, which puts what is in view in.
  for(const id of flockOf.keys()) positions.get(id).remove()
  for(const edge of graph.edges||[]) edges.push([edge.from,edge.to,edge.kind,edge])
  let mode,start
  const selected=new Set()
  function tool(name,run){
    const control=element('button','cs-control',name)
    control.type='button'
    control.onclick=run
    control.setAttribute('aria-label',name)
    controls.append(control)
    return control
  }
  function icon(control,shape,text=''){
    const graphic=svg('svg',{viewBox:'0 0 24 24',width:17,height:17,stroke:'currentColor','stroke-width':1.8,fill:'none','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})
    graphic.innerHTML=shape
    control.replaceChildren(graphic,text)
  }
  const arrowTool=tool('Arrow',()=>choose('arrow')),lineTool=tool('Line',()=>choose('line'))
  icon(arrowTool,icons.ArrowRight,'Arrow')
  icon(lineTool,'<path d="M4 20 20 4"/>','Line')
  const tools=element('div','universe-draw')
  tools.append(arrowTool,lineTool)
  const prompt=element('div','universe-connect-hint')
  prompt.setAttribute('role','status')
  board.append(prompt)
  const undo=tool('↶',()=>history.go(-1)),redo=tool('↷',()=>history.go(1))
  icon(undo,'<path d="M4 12h11a5 5 0 1 1 0 10M10 6l-6 6 6 6"/>')
  icon(redo,'<path d="M20 12H9a5 5 0 1 0 0 10M14 6l6 6-6 6"/>')
  undo.disabled=!history.back.length
  redo.disabled=!history.forward.length
  undo.setAttribute('aria-label','Undo')
  redo.setAttribute('aria-label','Redo')
  tool('Fit',()=>{auto=true;whole();schedule()})
  const expand=tool('⛶',()=>board.closest('.universe-surface').classList.toggle('expanded'))
  icon(expand,icons.Maximize2)
  expand.setAttribute('aria-label','Toggle full screen')
  function choose(next){
    mode=mode===next?null:next
    start=null
    for(const target of positions.values()) target.classList.remove('connecting')
    arrowTool.setAttribute('aria-pressed',String(mode==='arrow'))
    lineTool.setAttribute('aria-pressed',String(mode==='line'))
    prompt.textContent=mode==='arrow'?'Choose a source, then a destination. Arrows pass relevant knowledge.':
      mode==='line'?'Choose two nodes. Lines show a relationship only.':''
  }
  for(const [id,target] of positions){
    target.dataset.point=id
    target.addEventListener('click',event=>{
      if(!mode && !event.shiftKey) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if(event.shiftKey){
        if(selected.has(id)) selected.delete(id)
        else selected.add(id)
        target.classList.toggle('connecting',selected.has(id))
        return
      }
      if(id.startsWith('machine:') && mode==='arrow' && !start){
        prompt.textContent='Choose an entry or theme first, then a machine.'
        return
      }
      if(id==='system' && mode==='arrow'){prompt.textContent='System guidance already flows to Luma Intelligence.';return}
      if(!start){start=id;target.classList.add('connecting');prompt.textContent='Choose the destination or press Escape to cancel.';return}
      const from=start,kind=mode
      choose(null)
      if(from===id) return
      const existing=graph.edges?.find(e=>e.kind===kind && (e.from===from && e.to===id || kind==='line' && e.from===id && e.to===from))
      if(existing){editEdge(existing);return}
      change(data=>data.edges.push({id:crypto.randomUUID(),from,to:id,kind}))
    },true)
    if(!id.startsWith('machine:') && !['intelligence','system',...BUILTINS].includes(id)) target.oncontextmenu=event=>{
      event.preventDefault()
      if(id.startsWith('theme:')) editTheme(themes.find(t=>t.id===id.slice(6)))
      else duplicate(entries.find(e=>e.id===id))
    }
  }
  viewport.ondblclick=event=>{if(!event.target.closest('button,a,path,.universe-cluster')) create()}
  const locate=event=>{
    if(document.querySelector('dialog[open]')) return
    if(event.key==='Escape'){choose(null);board.closest('.universe-surface')?.classList.remove('expanded')}
    if((event.ctrlKey || event.metaKey) && event.key==='f' && board.isConnected && !document.querySelector('dialog[open]')){
      event.preventDefault()
      finder.hidden=false
      finder.focus()
    }
  }
  const finder=element('input','universe-find')
  finder.placeholder='Find a node'
  finder.type='search'
  finder.hidden=true
  finder.onkeydown=e=>{if(e.key==='Escape'){finder.hidden=true;viewport.focus()}}
  finder.oninput=()=>{
    const match=[...positions.values()].find(el=>el.textContent.toLowerCase().includes(finder.value.toLowerCase()))
    if(!match) return
    const rect=rectOf(match.dataset.point),view=viewport.getBoundingClientRect()
    bring(match.dataset.point)
    const [x,y]=offsets.get(canvas)||[0,0]
    auto=false
    move(canvas,x+view.left+view.width/2-rect.left-rect.width/2,y+view.top+view.height/2-rect.top-rect.height/2)
    for(const target of positions.values()) target.classList.toggle('connecting',target===match && !!finder.value)
  }
  controls.append(finder)
  document.addEventListener('keydown',locate)
  const marker='universe-arrow-'+crypto.randomUUID()
  const def=svg('defs',{})
  const arrow=svg('marker',{id:marker,viewBox:'0 0 8 8',refX:7,refY:4,markerWidth:6,markerHeight:6,orient:'auto'})
  arrow.append(svg('path',{d:'M1 1 L7 4 L1 7',class:'universe-arrow-head'}))
  def.append(arrow)
  // auto: the view follows the whole, until a person zooms or moves it. A narrow screen opens so.
  let frame=0,drag,ignoreClick=false,zoom=1,auto=null,far=.7
  const offsets=new Map()
  const shiftOf=el=>offsets.get(el)||[0,0]
  const mounted=id=>!flockOf.has(id) || positions.get(id).parentNode===flockOf.get(id).element
  // The box of a node on the screen. One that is not in the page stands where its grid says.
  function rectOf(id,held){
    const el=positions.get(id)
    if(mounted(id)){
      const r=el.getBoundingClientRect()
      // Far off a theme is one mark: what stands in it is found where its frame is.
      const frame=r.width?null:el.parentNode?.parentNode
      return frame?.classList?.contains('universe-cluster')?frame.getBoundingClientRect():r
    }
    const flock=flockOf.get(id),from=held?.get(flock)??flock.element.getBoundingClientRect(),at=flock.box(id),[x,y]=shiftOf(el)
    held?.set(flock,from)
    const left=from.left+(at.left+x)*zoom,top=from.top+(at.top+y)*zoom,width=at.width*zoom,height=at.height*zoom
    return {left,top,width,height,right:left+width,bottom:top+height}
  }
  // Brings the node of an id into the page and gives it.
  function bring(id){
    return flockOf.has(id)?flockOf.get(id).bring(id):positions.get(id)
  }
  function body(id){
    if(id==='intelligence' || id==='workflows') return heart
    const el=positions.get(id)
    return framed(id)?el?.parentElement:el
  }
  for(const [id,xy] of Object.entries(graph.layout||{})){
    const target=body(id)
    if(!target) continue
    offsets.set(target,xy)
    target.style.translate=xy[0]+'px '+xy[1]+'px'
  }
  function move(target,x,y){
    const width=viewport.clientWidth,height=viewport.clientHeight
    const pan=target===canvas
    // The canvas may stand in the middle of what is left beside it, or a little over an edge.
    const spareX=width-canvas.offsetWidth*zoom,spareY=height-canvas.offsetHeight*zoom
    const minX=pan?Math.min(-width*.35,spareX-width*.2):-width*.68
    const minY=pan?Math.min(-height*.35,spareY-height*.2):-height*.68
    const maxX=pan?Math.max(width*.35,spareX/2+width*.2):width*.68
    const maxY=pan?Math.max(height*.35,spareY/2+height*.2):height*.68
    const next=[Math.max(minX,Math.min(maxX,x)),Math.max(minY,Math.min(maxY,y))]
    offsets.set(target,next)
    target.style.translate=next[0]+'px '+next[1]+'px'
    schedule()
  }
  // Everything on the map, in points of the canvas at 100%.
  function content(){
    const from=canvas.getBoundingClientRect()
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
    for(const el of [...flocks.map(flock=>flock.element),...canvas.querySelectorAll('.universe-node,.universe-cluster,.universe-ring,.universe-ring-name')]){
      const r=el.getBoundingClientRect()
      if(!r.width) continue
      left=Math.min(left,r.left-from.left)
      top=Math.min(top,r.top-from.top)
      right=Math.max(right,r.left-from.left+r.width)
      bottom=Math.max(bottom,r.top-from.top+r.height)
    }
    return right>left?{x:left/zoom,y:top/zoom,width:(right-left)/zoom,height:(bottom-top)/zoom}:null
  }
  const fitting=box=>Math.min(1,(viewport.clientWidth-16)/box.width,(viewport.clientHeight-16)/box.height)
  // Far off, the names keep a size that can be read and the small ones give way (universe.css).
  function detail(value){
    board.classList.toggle('far',value<.8)
    board.classList.toggle('dots',value<DOTS)
    board.style.setProperty?.('--far',String(far))
  }
  function place(value){
    zoom=value
    canvas.style.scale=String(zoom)
    reset.textContent=Math.round(zoom*100)+'%'
    detail(zoom)
  }
  // The whole in the middle of the view. Far off the map is laid out anew, so which of the two layouts it is gets
  // decided first, at 100%, and then holds while the zoom is measured.
  function whole(){
    if(viewport.clientWidth<40 || viewport.clientHeight<40) return false
    place(1)
    let box=content()
    if(!box) return false
    if(fitting(box)>=.8) place(fitting(box))
    else{
      for(let turn=0;turn<5;turn++){
        far=Math.max(.3,Math.min(.79,fitting(box)))
        place(far)
        box=content()||box
      }
      place(Math.max(flocks.length?LEAST:0,Math.min(.79,fitting(box))))
    }
    // A whole that is higher than the view even so begins at its top.
    const pan=[(viewport.clientWidth-box.width*zoom)/2-box.x*zoom,
      Math.max(8,(viewport.clientHeight-box.height*zoom)/2)-box.y*zoom]
    offsets.set(canvas,pan)
    canvas.style.translate=pan[0]+'px '+pan[1]+'px'
    zoomOut.disabled=true
    zoomIn.disabled=false
    return true
  }
  // The lowest zoom is the one at which the whole is in view, and never above a half.
  function least(){
    const box=content()
    return box?Math.min(.5,Math.max(.1,fitting(box))):.5
  }
  function zoomTo(value){
    auto=false
    const low=least()
    place(Math.min(1.75,Math.max(low,Math.round(value*1000)/1000)))
    zoomOut.disabled=zoom<=low
    zoomIn.disabled=zoom>=1.75
    schedule()
  }
  // Zooms so that the point of the view at x and y stays where it is.
  function zoomAt(value,x=viewport.clientWidth/2,y=viewport.clientHeight/2){
    const [px,py]=offsets.get(canvas)||[0,0],before=zoom
    zoomTo(value)
    move(canvas,x-(x-px)*zoom/before,y-(y-py)*zoom/before)
  }
  zoomOut.onclick=()=>zoomAt(zoom-.1)
  zoomIn.onclick=()=>zoomAt(zoom+.1)
  reset.onclick=()=>{
    canvas.style.removeProperty('translate')
    offsets.delete(canvas)
    zoomTo(1)
  }
  // The pinch of a trackpad: a wheel with Control in most browsers, gesture events in WebKit. The page stays as it is.
  const inView=event=>{const r=viewport.getBoundingClientRect();return [event.clientX-r.left,event.clientY-r.top]}
  viewport.addEventListener('wheel',event=>{
    if(!event.ctrlKey) return
    event.preventDefault()
    zoomAt(zoom*Math.exp(-event.deltaY/100),...inView(event))
  },{passive:false})
  let pinched=1
  for(const type of ['gesturestart','gesturechange']) viewport.addEventListener(type,event=>{
    event.preventDefault()
    // On a touch screen two fingers are followed as pointers (web/canvas-gestures.js).
    if(globalThis.navigator?.maxTouchPoints) return
    if(type==='gesturestart') pinched=zoom
    else zoomAt(pinched*event.scale,...inView(event))
  },{passive:false})
  viewport.ondragstart=event=>event.preventDefault()
  if(!rule)
  viewport.onpointerdown=event=>{
    if(!event.isPrimary || event.button!==0) return
    const id=event.target.closest('[data-point]')?.dataset.point
    const edge=event.target.dataset.connection
    const target=id?body(id):canvas
    const others=selected.has(id)?[...selected].filter(k=>k!==id).map(k=>[k,offsets.get(body(k))||[0,0]]):[]
    const size=event.target.closest('.universe-grip')?[target.offsetWidth,target.offsetHeight]:null
    const item={key:id,edge,others,size}
    drag={...item,id:event.pointerId,target,x:event.clientX,y:event.clientY,origin:offsets.get(target)||[0,0],moved:false}
    ignoreClick=false
  }
  // Process the latest pointer position once per frame. Flush the final
  // position on release so a quick flick never loses the last movement.
  let motion=0,pointer
  if(!rule)
  viewport.onpointermove=event=>{
    if(drag?.id!==event.pointerId) return
    pointer=event
    if(!motion) motion=requestAnimationFrame(flush)
  }
  function flush(){
    motion=0
    if(!pointer) return
    const event=pointer
    pointer=null
    advance(event)
    if(frame){cancelAnimationFrame(frame);draw()}
  }
  function advance(event){
    if(drag?.id!==event.pointerId) return
    const dx=event.clientX-drag.x,dy=event.clientY-drag.y
    if(!drag.moved){
      if(Math.hypot(dx,dy)<5) return
      drag.moved=true
      if(event.buttons) viewport.setPointerCapture(event.pointerId)
      viewport.classList.add('cs-dragging')
    }
    const scale=drag.target===canvas?1:zoom
    if(drag.edge){
      const edge=edges.find(e=>e[3]?.id===drag.edge)?.[3]
      if(edge){
        drag.bend=[(edge.bend?.[0]||0)+dx/zoom,(edge.bend?.[1]||0)+dy/zoom]
        schedule()
      }
      return
    }
    if(drag.size){
      drag.resized=[Math.max(144,Math.min(viewport.clientWidth,drag.size[0]+dx/zoom)),Math.max(72,drag.size[1]+dy/zoom)]
      resize(drag.target,drag.resized)
      schedule()
      return
    }
    for(const [k,xy] of drag.others) move(body(k),xy[0]+dx/scale,xy[1]+dy/scale)
    move(drag.target,drag.origin[0]+dx/scale,drag.origin[1]+dy/scale)
    if(drag.key && !drag.key.startsWith('theme:')){
      drag.group=''
      for(const [id,cluster] of clusters){
        const r=cluster.getBoundingClientRect()
        const over=event.clientX>=r.left && event.clientX<=r.right && event.clientY>=r.top && event.clientY<=r.bottom
        if(over) drag.group=id
        cluster.classList.toggle('over',over)
      }
    }
  }
  if(!rule)
  viewport.onpointerup=viewport.onpointercancel=viewport.onlostpointercapture=event=>{
    if(drag?.id!==event.pointerId) return
    if(motion){cancelAnimationFrame(motion);flush()}
    ignoreClick=drag.moved
    const {key,group,others,edge,bend,resized}=drag
    for(const cluster of clusters.values()) cluster.classList.remove('over')
    if(drag.moved && (key || bend)) change(data=>{
      if(resized){data.sizes[key]=resized;return}
      if(bend){data.edges.find(e=>e.id===edge).bend=bend;return}
      for(const id of [key,...others.map(([id])=>id)]){
        const item=data.entries.find(e=>e.id===id)
        if(item && item.themes.length>1){
          // Moving a shared planet must never silently discard its other memberships.
          data.layout[id]=offsets.get(body(id))
        }else if(item && group!==undefined && (item.themes[0]||'')!==group){
          item.themes=group?[group]:[]
          delete data.layout[id]
        }else if(item && group){
          const planet=body(id),bounds=clusters.get(group).getBoundingClientRect()
          const box=planet.getBoundingClientRect(),[x,y]=offsets.get(planet)
          // Keep the complete label within the cluster after the drop.
          data.layout[id]=[x+Math.max(bounds.left-box.left,Math.min(0,bounds.right-box.right))/zoom,
            y+Math.max(bounds.top-box.top,Math.min(0,bounds.bottom-box.bottom))/zoom]
        }else data.layout[id]=offsets.get(body(id))
      }
    })
    drag=undefined
    viewport.classList.remove('cs-dragging')
  }
  viewport.addEventListener('click',event=>{
    if(!ignoreClick) return
    ignoreClick=false
    event.preventDefault()
    event.stopPropagation()
  },true)
  viewport.onkeydown=event=>{
    if(event.target!==viewport || !event.key.startsWith('Arrow')) return
    event.preventDefault()
    const [x,y]=offsets.get(canvas)||[0,0],step=24
    const nextX=x+({ArrowLeft:step,ArrowRight:-step}[event.key]||0)
    const nextY=y+({ArrowUp:step,ArrowDown:-step}[event.key]||0)
    auto=false
    move(canvas,nextX,nextY)
  }
  const paths=edges.map(([from,to,kind,edge])=>{
    const line=svg('path',{'data-edge':kind,...(kind==='line'?{}:{'marker-end':'url(#'+marker+')'})})
    lines.append(line)
    let hit,label
    if(edge){
      hit=svg('path',{class:'universe-edge-hit','data-connection':edge.id,role:'button',tabindex:0,
        'aria-label':'Edit '+kind+(edge.label?' '+edge.label:'')})
      hit.onclick=()=>editEdge(edge)
      hit.onkeydown=event=>{
        if(event.key==='Enter' || event.key===' '){event.preventDefault();editEdge(edge)}
      }
      lines.append(hit)
      if(edge.label){
        label=svg('text',{'text-anchor':'middle','dominant-baseline':'middle',class:'universe-edge-label'})
        label.textContent=edge.label
        lines.append(label)
      }
    }
    return {from,to,kind,edge,line,hit,label}
  })
  lines.prepend(def)
  // The path: what leaves Luma goes through the layer to Notes, Goals and Schedules, and on to the themes and the
  // loose entries. It is part of the map and no line of a person, so it is not in the graph and nothing on it can be
  // chosen. Each strength is drawn as one group, so that what shares a trunk stays as light as one line.
  const strong=svg('g',{class:'universe-path','aria-hidden':'true'}),faint=svg('g',{class:'universe-path universe-faint','aria-hidden':'true'})
  def.after(strong,faint)
  function leading(group,key){
    const line=svg('path',{'data-edge':'guidance','data-built':key,'marker-end':'url(#'+marker+')'})
    group.append(line)
    return {key,line}
  }
  const built=FRAMES.map(key=>leading(strong,key))
  const themed=joined.map(key=>leading(strong,key))
  // Of the entries that stand in one grid, only one moved out of it has a way of its own.
  const single=free.filter(key=>!gatheredFlock || graph.layout?.[key]).map(key=>leading(faint,key))
  const outline=grouped?svg('path',{class:'universe-group'}):null
  const gathered=grouped?leading(faint,'loose'):null
  if(outline) faint.append(outline)
  // What is seen of the path. The lines themselves are not stroked: they hold the way and its arrowhead.
  const dashes=[strong,faint].map(group=>{
    const holder=svg('g',{class:'universe-dashes'})
    group.append(holder)
    return {group,holder,drawn:''}
  })
  function dash(){
    for(const one of dashes){
      const ways=[...one.group.children].filter(line=>line!==one.holder && line!==outline).map(line=>line.getAttribute('d')||'')
      const around=one.group===faint && outline?.getAttribute('d')||''
      const signature=ways.join('|')+'|'+around
      if(signature===one.drawn) continue
      one.drawn=signature
      const made=(d,name)=>svg('path',name?{class:name,d}:{d})
      one.holder.replaceChildren(...pieces(ways,6).map(d=>made(d)),...pieces([around],11).map(d=>made(d,'universe-group')))
    }
  }
  const set=(line,path)=>{if(line.getAttribute('d')!==path) line.setAttribute('d',path)}
  // Each of Notes, Goals and Schedules has an arrow of its own: side by side from three points of the layer, one below
  // another each in a lane of its own. No line runs around the outside of what stands side by side.
  function lead(bounds){
    const box=el=>{
      const r=el.getBoundingClientRect()
      return {left:r.left-bounds.left,top:r.top-bounds.top,width:r.width,height:r.height}
    }
    const layer=box(ring)
    if(!layer.width) return
    const rx=layer.width/2,ry=layer.height/2,cx=layer.left+rx,cy=layer.top+ry
    // at: where it is now. home: where it stands of its own accord.
    const stand=el=>{
      const at=box(el),[x,y]=offsets.get(el)||[0,0]
      return {at,moved:!!(x || y),home:{left:at.left-x*zoom,top:at.top-y*zoom,width:at.width,height:at.height}}
    }
    const ends=built.map(({key,line})=>({line,...stand(frames.get(key).frame)}))
    const below=new Map([...constellation.children].map(el=>[el,stand(el)]))
    const [first,second]=ends
    const stacked=second.home.top>=first.home.top+first.home.height-1
    const homes=[...ends,...below.values()].map(one=>one.home).filter(one=>one.width)
    const leftmost=Math.min(...homes.map(one=>one.left)),rightmost=Math.max(...homes.map(one=>one.left+one.width))
    // A lane beside everything, the first one nearest. Far off the lanes keep apart.
    const unit=Math.max(zoom,.8)
    const lane=(side,n)=>side<0?leftmost-(8+n*6)*unit:rightmost+(8+n*6)*unit
    const onLayer=(side,y)=>cx+side*rx*Math.sqrt(Math.max(0,1-((y-cy)/ry)**2))
    // Straight from the edge of the layer to the edge of what was moved out of its place.
    const straight=at=>{
      const dx=at.left+at.width/2-cx,dy=at.top+(at.height||0)/2-cy,d=Math.hypot(dx,dy)||1,u=dx/d,v=dy/d
      const from=1/Math.hypot(u/rx,v/ry)+3,to=Math.min(at.width/2/Math.abs(u),(at.height||1)/2/Math.abs(v))+3
      return d>from+to?'M '+(cx+u*from)+' '+(cy+v*from)+' L '+(cx+u*(d-to))+' '+(cy+v*(d-to)):''
    }
    // The lowest point of the layer, or of what stands on it.
    let bottom=cy+ry
    for(const el of [name,retry]){
      const r=box(el)
      if(r.width && r.left<cx && r.left+r.width>cx && r.top+r.height>cy) bottom=Math.max(bottom,r.top+r.height)
    }
    const stars=starAngles(builtin.node('workflows').items.length)
    ends.forEach(({line,at},index)=>{
      const tx=at.left+at.width/2
      if(!stacked){
        const angle=clear(stars,[132,90,48][index])*Math.PI/180
        const x=cx+rx*Math.cos(angle),y=angle===Math.PI/2?bottom+2:cy+ry*Math.sin(angle)+3
        const end=at.top-3,mid=(y+end)/2
        set(line,end>y+4?'M '+x+' '+y+' C '+x+' '+mid+' '+tx+' '+mid+' '+tx+' '+end:straight(at))
      }else if(!index){
        set(line,at.top>bottom+4?'M '+cx+' '+(bottom+2)+' V '+(at.top-3):straight(at))
      }else{
        const side=index===1?-1:1,x=lane(side,0),y=cy+6*unit,ty=at.top+Math.min(30*zoom,at.height/2)
        const edge=side<0?at.left-3:at.left+at.width+3
        set(line,(edge-x)*side<0 && ty>y?'M '+onLayer(side,y)+' '+y+' H '+x+' V '+ty+' H '+edge:straight(at))
      }
    })
    // The rows of what stands below, each with its top.
    const rows=new Map()
    let row=null
    for(const [el,{home}] of [...below].filter(([,one])=>one.home.width && one.home.height).sort((a,b)=>a[1].home.top-b[1].home.top)){
      if(!row || home.top>=row.bottom) row={top:home.top,bottom:home.top+home.height}
      else row.bottom=Math.max(row.bottom,home.top+home.height)
      rows.set(el,row)
    }
    const topOf=el=>{
      const one=below.get(el)
      return one.moved || !rows.get(el)?one.at.top:rows.get(el).top
    }
    const above=n=>Math.max(4+n*3,(6+n*5)*zoom)
    // The rows of what stands below, from the top, each with the places its items take.
    const bands=[...new Set(rows.values())].sort((a,b)=>a.top-b.top).map(one=>({...one,spans:[]}))
    for(const [el,row] of rows){
      const {home}=below.get(el)
      bands.find(band=>band.top===row.top).spans.push([home.left,home.left+home.width])
    }
    for(const band of bands) band.spans.sort((a,b)=>a[0]-b[0])
    // Where a way down passes a row: where it is, if nothing stands there, or else the nearest gap.
    const passage=({spans},x)=>{
      if(spans.every(([left,right])=>x<left-3 || x>right+3)) return x
      const free=[spans[0][0]-8*unit,Math.max(...spans.map(span=>span[1]))+8*unit]
      for(let i=1;i<spans.length;i++) if(spans[i][0]-spans[i-1][1]>6) free.push((spans[i-1][1]+spans[i][0])/2)
      return free.sort((a,b)=>Math.abs(a-x)-Math.abs(b-x))[0]
    }
    // On from a point to another, gently curved, leaving and arriving downwards.
    const bend=(x,y,tx,ty)=>Math.abs(tx-x)<1?' L '+tx+' '+ty:' C '+x+' '+(y+ty)/2+' '+tx+' '+(y+ty)/2+' '+tx+' '+ty
    const frameTop=Math.min(...ends.map(end=>end.home.top)),frameEnd=Math.max(...ends.map(end=>end.home.top+end.home.height))
    // To what stands below, whose row begins at top. Side by side the way goes through a gap between the frames and on
    // through the gaps of the rows above; one below another it runs in the one lane on that side.
    const reach=(line,at,top,index,shift=0)=>{
      const tx=at.left+at.width/2,side=tx<cx-1?0:tx>cx+1?1:index%2
      if(stacked){
        const way=side?1:-1,x=lane(way,0),y=cy+6*unit,turn=top-above(0)
        set(line,turn>y+4?'M '+onLayer(way,y)+' '+y+' H '+x+' V '+turn+' H '+tx+' V '+(at.top-1):straight(at))
        return
      }
      const [first,second]=[ends[side].home,ends[side+1].home]
      let x=(first.left+first.width+second.left)/2+shift*zoom,y=frameEnd
      // Its start lies between the arrows to the two frames beside the gap, clear of the stars.
      const [low,high]=side?[clear(stars,48)+4,86]:[94,clear(stars,132)-4]
      const open=[.5,.3,.7,.1,.9].map(part=>low+(high-low)*part).find(a=>stars.every(star=>Math.abs(star-a)>5))
      const angle=((open??(low+high)/2)-shift)*Math.PI/180
      const from=cx+rx*Math.cos(angle),leave=cy+ry*Math.sin(angle)+3
      let path='M '+from+' '+leave+bend(from,leave,x,frameTop)+' L '+x+' '+y
      for(const band of bands){
        if(band.bottom>=top) break
        const next=passage(band,x)
        path+=bend(x,y,next,band.top-above(0))+' L '+next+' '+band.bottom
        x=next
        y=band.bottom
      }
      const turn=Math.max(y+4,top-above(0))
      set(line,frameTop>leave && at.top>y+4?path+bend(x,y,tx,turn)+' L '+tx+' '+Math.max(turn,at.top-1):straight(at))
    }
    // A shared entry stands above the others and has no arrow of its own.
    const branch=(el,line,index,shift)=>{
      const one=below.get(el)
      if(!one) return
      if(one.moved) set(line,straight(one.at))
      else reach(line,one.at,topOf(el),index,shift)
    }
    // Each theme has a way of its own, side by side while they are few.
    themed.forEach(({key,line},index)=>branch(clusters.get(key.slice(6)),line,index,
      themed.length>THEMES?0:(index%2?4:-4)))
    const together=[]
    for(const {key,line} of single){
      const el=positions.get(key),one=below.get(el)
      if(gatheredFlock){
        // One moved out of the grid has a way of its own.
        const [x,y]=shiftOf(el)
        if(!x && !y) set(line,'')
        else{
          const r=rectOf(key)
          set(line,straight({left:r.left-bounds.left,top:r.top-bounds.top,width:r.width,height:r.height}))
        }
      }else if(grouped && !one.moved){
        together.push(one.home)
        set(line,'')
      }else branch(el,line,together.length)
    }
    if(gatheredFlock) together.push(below.get(gatheredFlock.element).home)
    if(!grouped) return
    if(!together.length){
      set(outline,'')
      set(gathered.line,'')
      return
    }
    const pad=6*zoom
    const left=Math.min(...together.map(r=>r.left))-pad,top=Math.min(...together.map(r=>r.top))-pad
    const right=Math.max(...together.map(r=>r.left+r.width))+pad,end=Math.max(...together.map(r=>r.top+r.height))+pad
    set(outline,'M '+left+' '+top+' H '+right+' V '+end+' H '+left+' Z')
    reach(gathered.line,{left,top,width:right-left},top,0)
  }
  // Which of the many are in the page: those in view, and whatever a person holds.
  function fill(){
    if(!flocks.length) return
    const v=viewport.getBoundingClientRect(),focused=document.activeElement?.dataset?.point
    const held=new Set([focused,touched,...(rule?.held?.()??[]),...selected])
    const kept=id=>held.has(id) || positions.get(id).classList.contains('connecting')
    for(const flock of flocks){
      const from=flock.element.getBoundingClientRect()
      const view=v.width?{left:(v.left-from.left)/zoom,top:(v.top-from.top)/zoom,
        right:(v.left+v.width-from.left)/zoom,bottom:(v.top+v.height-from.top)/zoom}:null
      flock.show({view,far:zoom<DOTS,kept,shift:shiftOf})
    }
  }
  // A press on a dot brings its node, which the press then finds (web/canvas-gestures.js).
  let touched
  canvas.addEventListener('pointerdown',event=>{
    for(const flock of flocks){
      const from=flock.element.getBoundingClientRect()
      const id=flock.at((event.clientX-from.left)/zoom,(event.clientY-from.top)/zoom)
      if(!id) continue
      touched=id
      flock.bring(id)
    }
  },true)
  canvas.addEventListener('focusin',()=>{if(flocks.length) schedule()})
  viewport.addEventListener('scroll',()=>{if(flocks.length) schedule()},{passive:true})
  function draw(){
    frame=0
    if(!canvas.isConnected) return
    for(const flock of flocks) flock.size()
    if(auto===null && viewport.clientWidth) auto=!!globalThis.matchMedia?.('(max-width: 600px)').matches
    if(auto) whole()
    fill()
    const bounds=canvas.getBoundingClientRect()
    if(!bounds.width || !bounds.height) return
    lines.setAttribute('viewBox','0 0 '+bounds.width+' '+bounds.height)
    const points=new Map()
    const grids=new Map()
    for(const [id,node] of positions){
      const label=rectOf(id,grids)
      // The glyph of one that is not in the page stands in the upper middle of its place.
      const object=framed(id)?label:mounted(id)?(node.getBoundingClientRect().width?node.firstElementChild.getBoundingClientRect():label):
        {left:label.left+label.width/2-17*zoom,top:label.top+7*zoom,width:34*zoom,height:34*zoom}
      points.set(id,{x:object.left-bounds.left+object.width/2,y:object.top-bounds.top+object.height/2,r:Math.min(object.width,object.height)/2,
        left:label.left-bounds.left,right:label.right-bounds.left,top:label.top-bounds.top,bottom:label.bottom-bounds.top})
    }
    const out=rule?.cull(points,bounds)
    lead(bounds)
    const narrow=bounds.width<480
    for(const {from,to,kind,edge,line,hit,label} of paths){
      const a=points.get(from),b=points.get(to)
      if(!a || !b || !a.r || !b.r || from===to) continue
      if(out?.(from,to,a,b,edge)){line.removeAttribute('d');hit?.removeAttribute('d');if(label) label.style.display='none';continue}
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)
      if(d<a.r+b.r+8){
        line.removeAttribute('d')
        hit?.removeAttribute('d')
        if(label) label.style.display='none'
        continue
      }
      const u=dx/d,v=dy/d
      const radius=(p,id)=>id.startsWith('theme:')?Math.min((p.right-p.left)/2/Math.abs(u),(p.bottom-p.top)/2/Math.abs(v)):p.r
      const r=radius(a,from)+4,s=radius(b,to)+6
      let x=a.x+u*r,y=a.y+v*r,ex=b.x-u*s,ey=b.y-v*s
      if(kind==='membership'){
        const box=clusters.get(to.slice(6)).getBoundingClientRect()
        ex=Math.max(box.left-bounds.left+16,Math.min(ex,box.right-bounds.left-16))
        ey=box.top-bounds.top-4
      }
      let path,mx=(x+ex)/2,my=(y+ey)/2
      if(edge){
        // Route stacked nodes around their captions. Keep user bends relative to that route.
        if(narrow && Math.abs(u)<.45){
          x=a.right+2
          y=a.y
          ex=b.right+2
          ey=b.y
          mx=(x+ex)/2
          my=(y+ey)/2
        }
        const [offsetX,offsetY]=(drag?.edge===edge.id?drag.bend:null)||edge.bend||[0,0]
        const rail=narrow && Math.abs(u)<.45?Math.max(0,Math.min(42,bounds.width-36-mx)):0
        mx+=rail+offsetX*zoom
        my+=offsetY*zoom
        path='M '+x+' '+y+' Q '+(2*mx-(x+ex)/2)+' '+(2*my-(y+ey)/2)+' '+ex+' '+ey
      }else if(kind==='guidance' || kind==='membership'){
        path='M '+x+' '+y+' L '+ex+' '+ey
      }else if(narrow){
        const rail=bounds.width-11,side=b.x+b.r+5
        path=`M ${a.right+2} ${a.y} H ${rail-7} Q ${rail} ${a.y} ${rail} ${a.y+(dy>0?7:-7)} V ${b.y+(dy>0?-7:7)} Q ${rail} ${b.y} ${rail-7} ${b.y} H ${side}`
      }else{
        path=`M ${x} ${y} C ${x} ${my}, ${ex} ${my}, ${ex} ${ey}`
      }
      if(line.getAttribute('d')!==path){
        line.setAttribute('d',path)
        hit?.setAttribute('d',path)
        if(label){
          label.style.display=''
          label.setAttribute('x',mx)
          label.setAttribute('y',my)
        }
      }
    }
    dash()
    rule?.drawn()
  }
  const schedule=()=>{if(!frame && canvas.isConnected) frame=requestAnimationFrame(draw)}
  const observer=new ResizeObserver(schedule)
  observer.observe(canvas)
  observer.observe(viewport)
  function press(act,text,className){
    const made=element('button',className,text)
    made.type='button'
    made.dataset.act=act
    return made
  }
  function star(key,item,className){
    const title=item.title||'Untitled'
    const made=press('star:'+key+':'+item.id,'',className)
    made.title=title
    made.setAttribute('aria-label',builtinTitles[key].replace(/s$/,'')+': '+title)
    const glyph=element('span','universe-spark')
    glyph.setAttribute('aria-hidden','true')
    made.append(glyph,element('span','universe-star-name',title))
    return made
  }
  function paint(key){
    const {items,total,loaded,failed}=builtin.node(key),title=builtinTitles[key]
    const held=document.activeElement?.dataset?.act
    const count=failed?'Not reachable':loaded?String(total):''
    const spoken=title+(failed?', not reachable':loaded?', '+total:', loading')
    if(key==='workflows'){
      name.replaceChildren(glyphOf(key),element('span','',title+(count?' · '+count:'')))
      name.setAttribute('aria-label','Open '+spoken)
      retry.hidden=!failed
      // The stars stand on the lower half, from left to right, with room between them for the arrows of the path.
      const angles=starAngles(items.length)
      orbits.replaceChildren(...items.map((item,index)=>{
        const angle=angles[index]*Math.PI/180
        const made=star(key,item,'universe-star universe-orbiting')
        made.style.left=(50+49.5*Math.cos(angle))+'%'
        made.style.top=(50+49*Math.sin(angle))+'%'
        return made
      }))
    }else{
      const {frame,summary,stars,foot}=frames.get(key)
      summary.replaceChildren(glyphOf(key),element('span','universe-cluster-name',title),
        element('span','universe-cluster-count',count))
      summary.setAttribute('aria-label','Open '+spoken)
      frame.setAttribute('aria-label',spoken)
      frame.setAttribute('aria-busy',String(!loaded))
      stars.replaceChildren(...failed?[press('retry:'+key,'Try again','btn')]:
        loaded && !items.length?[element('p','universe-builtin-none','Nothing here yet')]:
        items.map(item=>star(key,item,'universe-star')))
      const rest=total-items.length
      foot.replaceChildren(...failed || rest<=0?[]:builtin.more(key)?[press('more:'+key,rest+' more','btn')]:
        [press('open:'+key,'Open '+title,'btn')])
    }
    if(held) (board.querySelector('[data-act="'+held+'"]') ?? (held.startsWith('more:')?frames.get(key)?.summary:null))?.focus()
    schedule()
  }
  function glyphOf(key){
    const made=element('span','universe-builtin-icon')
    made.setAttribute('aria-hidden','true')
    made.innerHTML='<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+icons[builtinIcons[key]]+'</svg>'
    return made
  }
  for(const key of BUILTINS) paint(key)
  const unwatch=builtin.watch(paint)
  builtin.start()
  function view(){
    return {zoom,pan:offsets.get(canvas),auto}
  }
  function restore({zoom,pan,auto:whole}){
    if(whole) auto=true
    else{
      zoomTo(zoom)
      if(pan) move(canvas,...pan)
    }
    schedule()
  }
  return {board,controls,tools,view,restore,parts:{viewport,canvas,lines,positions,clusters,paths,offsets,body,rectOf,bring,move,zoomTo,manual(){auto=false},schedule,prompt,arrowEnd:'url(#'+marker+')',hold(value){drag=value;schedule()}},dispose(){document.removeEventListener('keydown',locate);unwatch();observer.disconnect();cancelAnimationFrame(motion);cancelAnimationFrame(frame)}}
}

export const styles=['/universe-map.css']

// A press, a drag and a tap come through createGestures alone, and what a drop refuses goes back to where it was.
export function createUniverseMap({host,client,mode,devices=()=>[],open,say,ask,changed,stand,builtin,SHELL}){
  const relations=SHELL?.engine?createRelations({SHELL,say}):null
  const edit=mode!=='view'
  void sheets(document,styles)
  const bar=element('div','universe-tools universe-map-bar')
  const tools=element('div','universe-draw')
  const arrowTool=element('button','cs-control','Arrow'),lineTool=element('button','cs-control','Line')
  for(const [control,shape] of [[arrowTool,'M5 12h14m-7-7 7 7-7 7'],[lineTool,'M4 20 20 4']]){
    control.type='button'
    const graphic=svg('svg',{viewBox:'0 0 24 24',width:17,height:17,stroke:'currentColor','stroke-width':1.8,fill:'none','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})
    graphic.append(svg('path',{d:shape}))
    control.setAttribute('aria-label',control.textContent)
    control.setAttribute('aria-pressed','false')
    control.prepend(graphic)
  }
  tools.append(arrowTool,lineTool)

  let graph,inner,parts,gestures,rows=[],ends=[],preview
  // held: a graph that came while a drag or a write ran. stale: something was written and the page reads again.
  let held=null,stale=false,pending=0,disposed=false,queue=Promise.resolve(),finger=false
  // picking: the Arrow or the Line tool ({from,arrow}) or an end that the keyboard moves ({row,end}). chosen: the key of one line.
  let picking=null,chosen=null,active=null,under=null,hint=''
  const selected=new Set()
  const back=[],forward=[]
  const history={back,forward,go:step=>step<0?undo():redo()}

  function tell(text){
    hint=text
    say(text)
    if(parts) parts.prompt.textContent=text
  }
  const name=id=>devices().find(device=>device.id===id)?.name||graph?.machines?.find(machine=>machine.id===id)?.name||''
  const lines=createMapLines({client,say:tell,ask,changed:()=>{stale=true},name})

  // The part of a graph that the map writes, for one undo step.
  const capture=data=>({edges:structuredClone(data.edges||[]),sizes:{...data.sizes},layout:{...data.layout},
    groups:data.entries.map(entry=>[entry.id,[...entry.themes]])})
  function restore(data,state){
    data.edges=structuredClone(state.edges)
    data.sizes={...state.sizes}
    data.layout={...state.layout}
    const groups=new Map(state.groups)
    for(const entry of data.entries) if(groups.has(entry.id)) entry.themes=[...groups.get(entry.id)]
  }
  function failed(error){
    back.length=forward.length=0
    stale=true
    tell('Could not save the map. '+String(error?.message||'').split('\n')[0])
  }
  // After a drag and after the last write: the page reads the graph again, or the graph that waited is drawn.
  function settle(){
    if(disposed || pending || gestures?.active()==='item') return
    if(stale){
      stale=false
      held=null
      changed()
    }else if(held){
      const next=held
      held=null
      render(next)
    }
  }
  // One edit of a person, after the one before it. run(mark) answers whether it was written, and mark takes the
  // graph as it stood before, so that everything it wrote is one undo step.
  function step(run){
    pending++
    const result=queue.then(async()=>{
      let before,done=false
      try{done=await run(data=>{before=capture(data)})}catch(error){failed(error)}
      if(done && before){
        back.push(before)
        forward.length=0
      }
      pending--
      settle()
      return done
    })
    queue=result
    return result
  }
  const write=update=>step(async mark=>{
    await client.change(data=>{
      mark(data)
      update(data)
    })
    stale=true
    return true
  })
  const asked=run=>step(async mark=>{
    mark(await client.snapshot())
    return run()
  })
  function travel(from,to){
    if(!edit || !from.length) return Promise.resolve(false)
    const state=from.pop()
    pending++
    const result=queue.then(async()=>{
      let done=false
      try{
        await client.change(data=>{
          to.push(capture(data))
          restore(data,state)
        })
        stale=done=true
      }catch(error){failed(error)}
      pending--
      settle()
      return done
    })
    queue=result
    return result
  }
  const undo=()=>travel(back,forward),redo=()=>travel(forward,back)

  function node(title,id,design,special=false,kind){
    const target=element('button','universe-node')
    target.type='button'
    target.dataset.design=design
    const glyph=element('span','universe-glyph')
    glyph.setAttribute('aria-hidden','true')
    if(design==='sun'){
      const image=element('img','')
      image.src='/orb.png'
      image.alt=''
      glyph.append(image)
    }
    target.append(glyph,element('span','universe-label',title))
    if(kind){
      const small=element('small','universe-kind',kind)
      small.setAttribute('aria-hidden','true')
      target.append(small)
    }
    return target
  }

  const lineOf=key=>key?rows.find(row=>row.key===key):undefined
  function targetOf(el){
    if(!el?.closest || !inner.board.contains(el)) return null
    const act=el.closest('[data-act]')
    if(act) return {kind:'press',id:act.dataset.act,end:null}
    const end=el.closest('.universe-end')
    if(end) return {kind:'handle',id:end.dataset.line,end:end.dataset.end}
    const grip=el.closest('.universe-grip')
    if(grip) return {kind:'handle',id:grip.closest('[data-point]').dataset.point,end:null}
    const point=el.closest('[data-point]')
    if(point) return {kind:'node',id:point.dataset.point,end:null}
    const line=el.dataset.connection||el.dataset.member
    return line?{kind:'edge',id:line,end:null}:null
  }
  // A finger reaches 44 pixels at least: by nearness, without a larger drawing.
  function near(list,x,y){
    let found=null,least=Infinity
    for(const el of list){
      if(el.style.display==='none' || el.isConnected===false) continue
      const r=el.getBoundingClientRect()
      const dx=Math.abs(x-r.left-r.width/2),dy=Math.abs(y-r.top-r.height/2),d=Math.hypot(dx,dy)
      if(dx<=Math.max(r.width,44)/2 && dy<=Math.max(r.height,44)/2 && d<least){
        found=el
        least=d
      }
    }
    return found
  }
  function hit(x,y,type){
    const el=document.elementFromPoint(x,y)
    if(!el || !parts.viewport.contains(el)) return null
    under=el
    let target=targetOf(el)
    finger=type==='touch'
    if(type==='touch' && target?.kind!=='handle'){
      const handle=edit && near([...ends,...parts.viewport.querySelectorAll('.universe-grip')],x,y)
      // The layer around Luma is wide: it is hit where it is drawn, and not by nearness.
      const item=!handle && target?.kind!=='node' && target?.kind!=='press' &&
        near([...parts.positions].filter(([id])=>id!=='workflows').map(([,el])=>el),x,y)
      if(handle || item){
        under=handle||item
        target=targetOf(under)
      }
    }
    return target
  }
  function view(){
    const c=parts.canvas.getBoundingClientRect(),v=parts.viewport.getBoundingClientRect()
    return {scale:inner.view().zoom,x:c.left-v.left-(parts.viewport.clientLeft||0),y:c.top-v.top-(parts.viewport.clientTop||0)}
  }
  // A point of the canvas as one of the page.
  function paged(point){
    const c=parts.canvas.getBoundingClientRect(),zoom=inner.view().zoom
    return {x:c.left+point.x*zoom,y:c.top+point.y*zoom}
  }
  function themeAt(point,except){
    const {x,y}=paged(point)
    let found=null
    for(const [id,cluster] of parts.clusters){
      if(cluster===except) continue
      const r=cluster.getBoundingClientRect()
      if(x>=r.left && x<=r.left+r.width && y>=r.top && y<=r.top+r.height) found=id
    }
    return found
  }
  function nodeAt(point){
    const {x,y}=paged(point)
    const el=document.elementFromPoint(x,y)
    return el && inner.board.contains(el)?el.closest('[data-point]')?.dataset.point||null:null
  }
  function place(el,xy){
    if(xy){
      parts.offsets.set(el,xy)
      el.style.translate=xy[0]+'px '+xy[1]+'px'
    }else{
      parts.offsets.delete(el)
      el.style.translate=''
    }
    parts.schedule()
  }
  function light(theme){
    for(const [id,cluster] of parts.clusters) cluster.classList.toggle('over',id===theme)
  }
  function mark(id,other){
    for(const [key,target] of parts.positions) target.classList.toggle('connecting',key===id || key===other || selected.has(key))
  }
  // Where a line leaves or meets an item, in the pixels of the canvas, on the side that faces {x,y}.
  function rim(id,x,y,gap){
    const c=parts.canvas.getBoundingClientRect(),theme=id.startsWith('theme:')
    const glyph=theme?null:parts.positions.get(id)?.firstElementChild?.getBoundingClientRect()
    const r=glyph?.width?glyph:parts.rectOf(id)
    const cx=r.left-c.left+r.width/2,cy=r.top-c.top+r.height/2,dx=x-cx,dy=y-cy,d=Math.hypot(dx,dy)||1
    const reach=(theme?Math.min(r.width/2/Math.abs(dx/d),r.height/2/Math.abs(dy/d)):Math.min(r.width,r.height)/2)+gap
    return {x:cx+dx/d*reach,y:cy+dy/d*reach,cx,cy,inside:d<=reach}
  }
  // The new line from its start to the pointer, or to the item under it that it may join.
  function aim(from,arrow,point){
    const zoom=inner.view().zoom,over=nodeAt(point),to=over && over!==from && lines.allowed(from,over,arrow)?over:null
    let x=point.x*zoom,y=point.y*zoom
    if(to) ({cx:x,cy:y}=rim(to,x,y,0))
    const start=rim(from,x,y,4),end=to?rim(to,start.cx,start.cy,6):{x,y}
    mark(from,to)
    if(arrow) preview.setAttribute('marker-end',parts.arrowEnd)
    else preview.removeAttribute('marker-end')
    if(start.inside) preview.removeAttribute('d')
    else preview.setAttribute('d','M '+start.x+' '+start.y+' L '+end.x+' '+end.y)
  }

  // Called at the press: it changes nothing that a person sees.
  function begin({kind,id,end},from){
    if(edit && picking && !picking.row && kind==='node' && !lineless(id,picking.arrow)) return {type:'draw',key:id,arrow:picking.arrow}
    // A finger on a built-in part, or on what opens something, moves the map.
    if(finger && (kind==='press' || kind==='node' && ['intelligence','system',...BUILTINS].includes(id))) return {type:'pan',from}
    if(!edit || kind==='press') return null
    // The layer goes where Luma goes: a drag of it is a drag of Luma.
    if(id==='workflows') id='intelligence'
    if(kind==='edge'){
      const row=lineOf(id)
      return row?.edge?{type:'bend',row,from,bend:row.edge.bend||[0,0]}:null
    }
    if(kind==='handle' && end){
      const row=lineOf(id)
      return row?{type:'end',row,end}:null
    }
    const target=parts.body(id)
    if(!target) return null
    if(kind==='handle') return {type:'size',key:id,target,from,size:[target.offsetWidth,target.offsetHeight],
      was:[target.style.width,target.style.minHeight]}
    const others=selected.has(id)?[...selected].filter(key=>key!==id && parts.body(key))
      .map(key=>({key,target:parts.body(key),origin:parts.offsets.get(parts.body(key))})):[]
    const entry=graph.entries.find(row=>row.id===id)
    const themes=entry?entry.themes.filter(theme=>parts.clusters.has(theme)):[]
    // Only an entry in one theme at most changes its membership by where it is dropped.
    return {type:'node',key:id,target,from,origin:parts.offsets.get(target),others,entry,
      current:themes[0]||null,joins:!!entry && themes.length<2 && !others.length}
  }
  function move(session,point){
    active=session
    session.moved=true
    parts.viewport.classList.add('cs-dragging')
    if(session.type==='pan'){
      const zoom=inner.view().zoom
      return pan({dx:(point.x-session.from.x)*zoom,dy:(point.y-session.from.y)*zoom})
    }
    if(session.type==='end') return moveEnd(session,point)
    if(session.type==='draw'){
      if(!session.told) tell(ending(session.arrow))
      session.told=true
      return aim(session.key,session.arrow,point)
    }
    const dx=point.x-session.from.x,dy=point.y-session.from.y
    if(session.type==='bend'){
      session.value=[session.bend[0]+dx,session.bend[1]+dy]
      parts.hold({edge:session.row.edge.id,bend:session.value})
    }else if(session.type==='size'){
      session.value=[Math.max(144,Math.min(parts.viewport.clientWidth,session.size[0]+dx)),Math.max(72,session.size[1]+dy)]
      session.target.style.width=session.value[0]+'px'
      session.target.style.minHeight=session.value[1]+'px'
      parts.schedule()
    }else{
      for(const other of session.others) parts.move(other.target,(other.origin?.[0]||0)+dx,(other.origin?.[1]||0)+dy)
      parts.move(session.target,(session.origin?.[0]||0)+dx,(session.origin?.[1]||0)+dy)
      // The frame of a theme lights up for an entry alone: nothing else becomes a member.
      light(session.joins?themeAt(point):null)
    }
  }
  function moveEnd(session,point){
    const {row,end}=session
    const handle=ends[end==='from'?0:1]
    const c=parts.canvas.getBoundingClientRect(),r=parts.rectOf(end==='from'?row.to:row.from),zoom=inner.view().zoom
    const x=point.x*zoom,y=point.y*zoom
    handle.classList.add('moving')
    row.line.classList.add('moving')
    handle.setAttribute('cx',x)
    handle.setAttribute('cy',y)
    preview.setAttribute('d','M '+(r.left-c.left+r.width/2)+' '+(r.top-c.top+r.height/2)+' L '+x+' '+y)
    const to=nodeAt(point)
    const fits=!!to && (row.edge?lines.allowed(end==='from'?to:row.from,end==='to'?to:row.to):to.startsWith('theme:') && to!==row.to)
    mark(fits?to:null)
    light(fits && !row.edge?to.slice(6):null)
  }
  // The end of every drag, a good one and a cancelled one: nothing stays in the middle.
  function still(session){
    active=null
    parts.viewport.classList.remove('cs-dragging')
    parts.hold(undefined)
    light(null)
    mark(null)
    if(session.type==='draw') preview.removeAttribute('d')
    if(session.type==='end'){
      preview.removeAttribute('marker-end')
      preview.removeAttribute('d')
      session.row.line.classList.remove('moving')
      for(const handle of ends) handle.classList.remove('moving')
      drawn()
    }
  }
  function putBack(session){
    if(session.type==='size'){
      session.target.style.width=session.was[0]
      session.target.style.minHeight=session.was[1]
      parts.schedule()
    }else if(session.type==='node'){
      place(session.target,session.origin)
      for(const other of session.others) place(other.target,other.origin)
    }
  }
  function cancel(session){
    if(session.moved){
      still(session)
      putBack(session)
    }
    settle()
  }
  function commit(session,point){
    move(session,point)
    const to=session.type==='end' || session.type==='draw'?nodeAt(point):null
    const over=session.type==='node' && !BUILTINS.includes(session.key)?themeAt(point,session.entry?null:session.target):null
    still(session)
    if(session.type==='pan') settle()
    else if(session.type==='draw'){
      picking={from:null,arrow:session.arrow}
      pick(session.key)
      if(to && to!==session.key) pick(to)
      settle()
    }
    else if(session.type==='bend'){
      const id=session.row.edge.id,bend=session.value
      write(data=>{
        const edge=data.edges?.find(row=>row.id===id)
        if(!edge) throw Error('That line is no longer on the map.')
        edge.bend=bend
      })
    }else if(session.type==='size'){
      write(data=>{(data.sizes??={})[session.key]=session.value})
    }else if(session.type==='end') dropEnd(session.row,session.end,to)
    else dropNode(session,over)
  }
  // Where a line may end. A line that ends on nothing, or a membership that ends on no theme, goes back.
  function dropEnd(row,end,to){
    if(!to){
      tell('A line ends at an entry, a theme, a machine or Luma Intelligence. It went back to where it was.')
      settle()
      return Promise.resolve(false)
    }
    if(row.edge) return asked(()=>lines.move({edge:row.edge.id,end,to}))
    if(!to.startsWith('theme:')){
      tell('A membership ends at a theme. It went back to where it was.')
      settle()
      return Promise.resolve(false)
    }
    return asked(()=>lines.join({entry:row.from,from:row.to,to}))
  }
  async function dropNode(session,over){
    const {key,target,others,entry}=session
    if(over && !entry){
      // A theme, a machine, Intelligence and System are no members: the lines refuse it in words.
      await step(()=>lines.join({entry:key,to:over}))
      putBack(session)
      return
    }
    if(session.joins && over!==session.current){
      const joined=await asked(async()=>{
        if(!(await lines.join({entry:key,from:session.current,to:over}))) return false
        // Its place was one inside the frame it left.
        if(graph.layout?.[key]) await client.change(data=>{if(data.layout) delete data.layout[key]}).catch(()=>{})
        return true
      })
      if(!joined) putBack(session)
      return
    }
    if(session.joins && over){
      // Keep the whole label within its frame after the drop.
      const bounds=parts.clusters.get(over).getBoundingClientRect(),box=target.getBoundingClientRect()
      const [x,y]=parts.offsets.get(target),zoom=inner.view().zoom
      place(target,[x+Math.max(bounds.left-box.left,Math.min(0,bounds.left+bounds.width-box.left-box.width))/zoom,
        y+Math.max(bounds.top-box.top,Math.min(0,bounds.top+bounds.height-box.top-box.height))/zoom])
    }
    const places=[[key,target],...others.map(other=>[other.key,other.target])].map(([id,el])=>[id,parts.offsets.get(el)])
    write(data=>{
      data.layout??={}
      for(const [id,xy] of places) data.layout[id]=xy
    })
  }

  function choose(key){
    const row=lineOf(key)
    chosen=row?key:null
    for(const one of rows) one.line.classList.toggle('selected',one===row)
    if(row){
      for(const handle of ends) handle.dataset.line=key
      row.hit.after(...ends)
    }
    drawn()
  }
  function pickEnd(row,end){
    picking={row,end}
    tell('Choose where the line ends now. Escape leaves it where it is.')
  }
  function stopPicking(){
    picking=null
    for(const tool of [arrowTool,lineTool]) tool.setAttribute('aria-pressed','false')
    preview?.removeAttribute('d')
    parts?.viewport.classList.remove('universe-drawing')
    mark(null)
  }
  // What no line can start at.
  const lineless=(id,arrow)=>id==='system' || BUILTINS.includes(id) || arrow && id.startsWith('machine:')
  const ending=arrow=>'Choose where the '+(arrow?'arrow':'line')+' ends.'
  function pick(id){
    const {row,end,from,arrow}=picking
    if(row){
      stopPicking()
      dropEnd(row,end,id)
    }else if(!from){
      if(lineless(id,arrow)){
        tell(client.check({from:id,to:'intelligence',arrow}).says)
        return
      }
      picking.from=id
      mark(id)
      tell(ending(arrow))
    }else{
      const shape=preview.getAttribute('d')
      stopPicking()
      const there=arrow && rows.find(one=>one.edge?.kind==='arrow' && one.edge.from===from && one.edge.to===id)
      // As today, an arrow that is there already is opened and not drawn twice.
      if(there) open('line',there.edge.id)
      else if(from!==id){
        // It stays until the map is drawn with the real one.
        const drawing=preview
        if(shape) drawing.setAttribute('d',shape)
        asked(()=>lines.add({from,to:id,arrow})).then(done=>{if(!done && !picking) drawing.removeAttribute('d')})
      }
    }
  }
  function removeChosen(){
    const row=lineOf(chosen)
    if(!edit || !row) return
    choose(null)
    asked(()=>row.edge?lines.remove(row.edge.id):lines.join({entry:row.from,from:row.to,to:null}))
  }
  // Every node answers a press with the same card beside it, and the map stays as it is (web/universe-dialog.js).
  function card(point,act){
    const found=()=>act?inner.board.querySelector('[data-act="'+act+'"]'):
      point==='workflows'?parts.positions.get(point)?.querySelector('.universe-ring-name'):parts.positions.get(point)
    open('about',point,found())
  }
  // A tap and a key on an item both end here.
  function act(target,event){
    if(!target){
      if(picking) stopPicking()
      choose(null)
      return
    }
    const {kind,id,end}=target
    if(kind==='press'){
      const [what,key]=id.split(':')
      if(what==='star') card(id,id)
      else if(what==='open') card(key,id)
      else builtin?.press(id)
    }else if(kind==='handle'){
      if(end && edit && lineOf(id)) pickEnd(lineOf(id),end)
    }else if(kind==='edge'){
      const row=lineOf(id)
      if(!row) return
      if(edit) choose(id)
      // As today, a line opens at once. Its two ends stand on it for a drag after that.
      if(edit) tell(row.edge?'Drag an end to another item or the line to bend it.':'Drag the end to another theme, or drag the entry out of this one.')
      if(row.edge) open('line',id)
    }else if(picking) pick(id)
    else if(event?.shiftKey && edit){
      if(selected.has(id)) selected.delete(id)
      else selected.add(id)
      mark(null)
    }else if(BUILTINS.includes(id)){
      // The layer opens wherever it is pressed, a frame at its name.
      if(id==='workflows' || under?.closest?.('.universe-cluster-title')) card(id)
    }else if(id.startsWith('theme:')){
      if(under?.closest?.('.universe-cluster-title')) card(id)
    }else card(id)
  }
  for(const tool of [arrowTool,lineTool]) tool.onclick=()=>{
    const arrow=tool===arrowTool
    const on=!picking || !!picking.arrow!==arrow
    stopPicking()
    if(on){
      picking={from:null,arrow}
      parts.viewport.classList.add('universe-drawing')
    }
    tool.setAttribute('aria-pressed',String(on))
    tell(!on?'':arrow?'Choose where the arrow starts.':'Choose where the line starts, then where it ends.')
  }

  // Only what is in view is drawn. What is being dragged or has the focus stays.
  function cull(points,bounds){
    const v=parts.viewport.getBoundingClientRect()
    const left=v.left-bounds.left,top=v.top-bounds.top,right=left+v.width,bottom=top+v.height
    const seen=new Set(),focus=document.activeElement
    const moving=active?.type==='node'?[active.target,...active.others.map(other=>other.target)]:[]
    for(const [id,el] of parts.positions){
      const p=points.get(id)
      const inside=p.right>=left && p.left<=right && p.bottom>=top && p.top<=bottom
      if(inside) seen.add(id)
      if(!framed(id) && id!=='workflows') el.classList.toggle('universe-culled',!(inside || el===focus || moving.includes(el)))
    }
    return (from,to,a,b,edge)=>{
      if(seen.has(from) || seen.has(to) || edge && (edge.id===chosen || edge===active?.row?.edge)) return false
      return Math.max(a.x,b.x)<left-64 || Math.min(a.x,b.x)>right+64 || Math.max(a.y,b.y)<top-64 || Math.min(a.y,b.y)>bottom+64
    }
  }
  // After each drawing of the lines: the two ends of the chosen line stand where it ends.
  function drawn(){
    relations?.draw()
    if(active?.type==='end') return
    const row=lineOf(chosen)
    const at=row?.line.getAttribute('d')?.match(/-?\d+(\.\d+)?(e-?\d+)?/g)?.map(Number)
    ends.forEach((handle,index)=>{
      const show=edit && !!at && (index===1 || !!row.edge)
      handle.style.display=show?'':'none'
      if(!show) return
      handle.setAttribute('cx',index?at.at(-2):at[0])
      handle.setAttribute('cy',index?at.at(-1):at[1])
    })
  }
  const keyed=run=>event=>{
    if(event.key!=='Enter' && event.key!==' ') return
    event.preventDefault()
    run(event)
  }
  // Where the focus is, in words that hold after the board was drawn anew.
  function focusKey(){
    const target=inner && targetOf(document.activeElement)
    return target && {...target,grip:target.kind==='handle' && !target.end}
  }
  function refocus(key){
    if(!key) return
    const el=key.kind==='press'?inner.board.querySelector('[data-act="'+key.id+'"]'):
      key.grip?parts.body(key.id)?.querySelector('.universe-grip'):
      key.kind==='node' && key.id==='workflows'?parts.positions.get(key.id)?.querySelector('.universe-ring-name'):
      key.kind==='node'?parts.bring(key.id):
      key.kind==='edge'?lineOf(key.id)?.hit:chosen===key.id?ends[key.end==='from'?0:1]:null
    el?.focus()
  }

  function pan({dx,dy}){
    parts.manual()
    const [x,y]=parts.offsets.get(parts.canvas)||[0,0]
    parts.move(parts.canvas,x+dx,y+dy)
  }
  function render(next){
    const was=inner?.view(),focused=focusKey()
    gestures?.dispose()
    inner?.dispose()
    graph=next
    active=picking=null
    selected.clear()
    for(const tool of [arrowTool,lineTool]) tool.setAttribute('aria-pressed','false')
    const held=()=>active?.type==='node'?[active.key,...active.others.map(other=>other.key)]:[]
    inner=universeMap({graph,node,history,builtin,rule:{cull,drawn,held},
      editTheme:theme=>open('theme',theme.id),editEdge:edge=>act({kind:'edge',id:edge.id}),editMachine(){},
      create:()=>{if(edit) open('new-entry')},duplicate:entry=>{if(edit) open('duplicate',entry.id)},change:update=>{if(edit) write(update)}})
    parts=inner.parts
    relations?.attach(parts,inner.board)
    const titles=new Map([...graph.entries.map(entry=>[entry.id,entry.title]),...graph.themes.map(theme=>['theme:'+theme.id,theme.title])])
    rows=parts.paths
    for(const row of rows){
      row.key=row.edge?row.edge.id:row.kind==='membership'?row.from+'|'+row.to:null
      if(row.kind!=='membership') continue
      // A membership of an entry in several themes is a line of the map: it can be chosen, moved and removed.
      row.hit=svg('path',{class:'universe-edge-hit','data-member':row.key,role:'button',tabindex:0,
        'aria-label':'Membership of '+titles.get(row.from)+' in '+titles.get(row.to)})
      row.hit.onkeydown=keyed(()=>act({kind:'edge',id:row.key}))
      parts.lines.append(row.hit)
    }
    preview=svg('path',{class:'universe-end-preview'})
    ends=['from','to'].map(end=>{
      const handle=svg('circle',{class:'universe-end','data-end':end,r:7,role:'button',tabindex:0,
        'aria-label':end==='from'?'Move the start of the line':'Move the end of the line'})
      handle.style.display='none'
      handle.onkeydown=keyed(()=>act({kind:'handle',id:handle.dataset.line,end}))
      return handle
    })
    parts.lines.append(preview,...ends)
    if(!edit){
      for(const grip of inner.board.querySelectorAll('.universe-grip')) grip.remove()
      for(const label of ['Undo','Redo']) inner.controls.querySelector('[aria-label="'+label+'"]')?.remove()
    }
    // A pointer's tap comes through the gestures. A click that no pointer made is a key on a button.
    inner.board.addEventListener('click',event=>{
      event.stopPropagation()
      event.preventDefault()
      if(event.detail) return
      under=event.target
      const target=targetOf(event.target)
      if(target) act(target,event)
    },true)
    parts.viewport.addEventListener('pointermove',event=>{
      if(!picking?.from || event.pointerType==='touch' || gestures.active()!=='none') return
      const c=parts.canvas.getBoundingClientRect(),zoom=inner.view().zoom
      aim(picking.from,picking.arrow,{x:(event.clientX-c.left)/zoom,y:(event.clientY-c.top)/zoom})
    })
    inner.board.addEventListener('keydown',event=>{
      if(event.key==='Escape' && picking){
        stopPicking()
        tell('')
      }
      const line=event.target?.dataset?.connection||event.target?.dataset?.member
      if(line && (event.key==='Delete' || event.key==='Backspace')){
        event.preventDefault()
        choose(line)
        removeChosen()
      }
    })
    if(stand){
      stand(inner.controls,edit?tools:null)
      host.replaceChildren(inner.board)
    }else{
      bar.replaceChildren(inner.controls,...(edit?[tools]:[]))
      host.replaceChildren(bar,inner.board)
    }
    inner.board.setAttribute('aria-busy','false')
    gestures=createGestures({element:parts.viewport,hit,view,begin,move,commit,cancel,pan,pinch:true,
      // The point under the two fingers stays where it stands on the screen.
      // A finger moves the map at once. An entry or a theme goes with it only after it has rested there; on a map
      // that cannot be edited, never.
      wait:(session,type)=>type!=='touch'?0:!session?Infinity:session.type==='node'?HOLD:0,
      zoom({scale,at}){
        const before=paged(at)
        parts.zoomTo(scale)
        const after=paged(at),[x,y]=parts.offsets.get(parts.canvas)||[0,0]
        parts.move(parts.canvas,x+before.x-after.x,y+before.y-after.y)
      },
      tap:act})
    if(was) inner.restore(was)
    parts.prompt.textContent=hint
    choose(chosen)
    refocus(focused)
    parts.schedule()
  }

  return {
    // A graph that comes while a drag or a write runs is not drawn below it: it waits, or the page reads again.
    draw(next){
      if(disposed) return
      if(pending || gestures?.active()==='item') held=next
      else render(next)
    },
    focus(kind,id){
      const point=kind==='theme'?'theme:'+id:id
      if(kind!=='line' && !parts?.positions.has(point)) return
      const r=kind==='line'?lineOf(id)?.hit.getBoundingClientRect():parts.rectOf(point)
      const el=kind==='line'?lineOf(id)?.hit:parts.bring(point)
      if(!el) return
      const v=parts.viewport.getBoundingClientRect()
      const [x,y]=parts.offsets.get(parts.canvas)||[0,0]
      parts.move(parts.canvas,x+v.left+v.width/2-r.left-r.width/2,y+v.top+v.height/2-r.top-r.height/2)
      el.focus()
    },
    undo,redo,
    dispose(){
      if(disposed) return
      disposed=true
      relations?.dispose()
      gestures?.dispose()
      inner?.dispose()
      host.replaceChildren()
    }
  }
}
