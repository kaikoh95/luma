import icons from './icons.js'

// The map uses real controls for labels and an SVG layer for connections.
// Their geometry follows the same grid at wide and narrow workspace widths.
const namespace='http://www.w3.org/2000/svg'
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

export function universeMap({graph,node,editTheme,change,create,history,duplicate}){
  const board=element('div','universe-graph')
  board.setAttribute('role','group')
  board.setAttribute('aria-label','Universe map')
  const canvas=element('div','universe-canvas')
  const lines=svg('svg',{class:'universe-connections','aria-hidden':'true',focusable:'false'})
  const root=element('div','universe-core')
  const sun=node('Luma Intelligence','intelligence','sun',true)
  const hole=node('System','system','hole',true)
  root.append(hole,sun)
  const constellation=element('div','universe-constellations')
  canvas.append(lines,root,constellation)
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
  board.append(viewport)

  const positions=new Map([['intelligence',sun],['system',hole]])
  // Connect context sources toward whoever consumes that context.
  const edges=[['system','intelligence','guidance']]
  const {entries,themes}=graph
  const clusters=new Map()
  for(const theme of themes){
    const cluster=element('section','universe-cluster')
    cluster.dataset.point='theme:'+theme.id
    const summary=element('button','universe-cluster-title')
    summary.type='button'
    summary.onclick=()=>editTheme(theme)
    summary.setAttribute('aria-label','Manage theme '+theme.title)
    summary.append(element('span','universe-cluster-orbit'),element('span','universe-cluster-name',theme.title),
      element('span','universe-cluster-count',String(entries.filter(e=>e.themes.includes(theme.id)).length)))
    const leaves=element('div','universe-planets')
    leaves.hidden=!!theme.collapsed
    cluster.append(summary,leaves)
    clusters.set(theme.id,cluster)
    positions.set('theme:'+theme.id,summary)
    constellation.append(cluster)
  }
  for(const entry of entries){
    const cluster=clusters.get(entry.themes.find(id=>clusters.has(id)))
    const planet=node(entry.title,entry.id,entry.design,false,entry.learning?entry.learning.action+' by Luma':entry.kind)
    if(entry.learning) planet.classList.add('learned')
    positions.set(entry.id,planet)
    for(const other of entry.related) edges.push([other,entry.id,'related'])
    if(cluster) cluster.lastElementChild.append(planet)
    else constellation.append(planet)
  }
  for(const edge of graph.edges||[]) edges.push([edge.from,edge.to,edge.kind,edge])
  let mode,start,selectedEdge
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
  controls.prepend(arrowTool,lineTool)
  const undo=tool('↶',()=>history.go(-1)),redo=tool('↷',()=>history.go(1))
  icon(undo,'<path d="M4 12h11a5 5 0 1 1 0 10M10 6l-6 6 6 6"/>')
  icon(redo,'<path d="M20 12H9a5 5 0 1 0 0 10M14 6l6 6-6 6"/>')
  undo.disabled=!history.back.length
  redo.disabled=!history.forward.length
  undo.setAttribute('aria-label','Undo')
  redo.setAttribute('aria-label','Redo')
  tool('Fit',()=>{reset.click();zoomTo(Math.min(1,viewport.clientWidth/canvas.scrollWidth,viewport.clientHeight/canvas.scrollHeight))})
  const expand=tool('⛶',()=>board.closest('.universe-surface').classList.toggle('expanded'))
  icon(expand,icons.Maximize2)
  expand.setAttribute('aria-label','Toggle full screen')
  const remove=tool('Remove connection',()=>change(data=>{
    data.edges=data.edges.filter(edge=>edge.id!==selectedEdge.id)
  }))
  remove.hidden=true
  function choose(next){
    mode=mode===next?null:next
    start=null
    for(const target of positions.values()) target.classList.remove('connecting')
    arrowTool.setAttribute('aria-pressed',String(mode==='arrow'))
    lineTool.setAttribute('aria-pressed',String(mode==='line'))
    remove.hidden=true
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
      if(id==='system') return
      if(!start){start=id;target.classList.add('connecting');return}
      const from=start,kind=mode
      choose(null)
      if(from!==id) change(data=>{
        if(!data.edges.some(e=>e.from===from && e.to===id && e.kind===kind))
          data.edges.push({id:crypto.randomUUID(),from,to:id,kind})
      })
    },true)
    if(!['intelligence','system'].includes(id)) target.oncontextmenu=event=>{
      event.preventDefault()
      if(id.startsWith('theme:')) editTheme(themes.find(t=>t.id===id.slice(6)))
      else duplicate(entries.find(e=>e.id===id))
    }
  }
  viewport.ondblclick=event=>{if(!event.target.closest('button,a,path,.universe-cluster')) create()}
  const locate=event=>{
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
    const rect=match.getBoundingClientRect(),view=viewport.getBoundingClientRect()
    const [x,y]=offsets.get(canvas)||[0,0]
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
  let frame=0,drag,ignoreClick=false,zoom=1
  const offsets=new Map()
  function body(id){
    const el=positions.get(id)
    return id.startsWith('theme:')?el?.parentElement:el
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
    const minX=pan?Math.min(-width*.35,width-canvas.offsetWidth*zoom-width*.2):-width*.68
    const minY=pan?Math.min(-height*.35,height-canvas.offsetHeight*zoom-height*.2):-height*.68
    const maxX=width*(pan ? .35 : .68),maxY=height*(pan ? .35 : .68)
    const next=[Math.max(minX,Math.min(maxX,x)),Math.max(minY,Math.min(maxY,y))]
    offsets.set(target,next)
    target.style.translate=next[0]+'px '+next[1]+'px'
    schedule()
  }
  function zoomTo(value){
    zoom=Math.min(1.75,Math.max(.5,Math.round(value*100)/100))
    canvas.style.scale=String(zoom)
    reset.textContent=Math.round(zoom*100)+'%'
    zoomOut.disabled=zoom<=.5
    zoomIn.disabled=zoom>=1.75
    schedule()
  }
  zoomOut.onclick=()=>zoomTo(zoom-.1)
  zoomIn.onclick=()=>zoomTo(zoom+.1)
  reset.onclick=()=>{
    canvas.style.removeProperty('translate')
    offsets.delete(canvas)
    zoomTo(1)
  }
  viewport.ondragstart=event=>event.preventDefault()
  viewport.onpointerdown=event=>{
    if(!event.isPrimary || event.button!==0) return
    const id=event.target.closest('[data-point]')?.dataset.point
    const edge=event.target.dataset.connection
    const target=id?body(id):canvas
    const others=selected.has(id)?[...selected].filter(k=>k!==id).map(k=>[k,offsets.get(body(k))||[0,0]]):[]
    const item={key:id,edge,others}
    drag={...item,id:event.pointerId,target,x:event.clientX,y:event.clientY,origin:offsets.get(target)||[0,0],moved:false}
    ignoreClick=false
  }
  viewport.onpointermove=event=>{
    if(drag?.id!==event.pointerId) return
    const dx=event.clientX-drag.x,dy=event.clientY-drag.y
    if(!drag.moved){
      if(Math.hypot(dx,dy)<5) return
      drag.moved=true
      viewport.setPointerCapture(event.pointerId)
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
    const snap=n=>Math.round(n/4)*4
    for(const [k,xy] of drag.others) move(body(k),snap(xy[0]+dx/scale),snap(xy[1]+dy/scale))
    move(drag.target,snap(drag.origin[0]+dx/scale),snap(drag.origin[1]+dy/scale))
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
  viewport.onpointerup=viewport.onpointercancel=viewport.onlostpointercapture=event=>{
    if(drag?.id!==event.pointerId) return
    ignoreClick=drag.moved
    const {key,group,others,edge,bend}=drag
    for(const cluster of clusters.values()) cluster.classList.remove('over')
    if(drag.moved && (key || bend)) change(data=>{
      if(bend){data.edges.find(e=>e.id===edge).bend=bend;return}
      for(const id of [key,...others.map(([id])=>id)]){
        const item=data.entries.find(e=>e.id===id)
        if(item && group!==undefined && (item.themes[0]||'')!==group){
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
    move(canvas,nextX,nextY)
  }
  function draw(){
    frame=0
    if(!canvas.isConnected) return
    const bounds=canvas.getBoundingClientRect()
    if(!bounds.width || !bounds.height) return
    lines.setAttribute('viewBox','0 0 '+bounds.width+' '+bounds.height)
    const points=new Map()
    for(const [id,node] of positions){
      const object=node.firstElementChild.getBoundingClientRect(),label=node.getBoundingClientRect()
      points.set(id,{x:object.left-bounds.left+object.width/2,y:object.top-bounds.top+object.height/2,r:object.width/2,
        left:label.left-bounds.left,right:label.right-bounds.left,top:label.top-bounds.top,bottom:label.bottom-bounds.top})
    }
    const paths=document.createDocumentFragment(),narrow=bounds.width<480
    for(const [from,to,kind,edge] of edges){
      const a=points.get(from),b=points.get(to)
      if(!a || !b || !a.r || !b.r || from===to) continue
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)
      if(d<a.r+b.r+8) continue
      const u=dx/d,v=dy/d
      const x=a.x+u*(a.r+4),y=a.y+v*(a.r+4),ex=b.x-u*(b.r+5),ey=b.y-v*(b.r+5)
      let path
      if(kind==='guidance'){
        path=`M ${x} ${y} L ${ex} ${ey}`
      }else if(kind==='cluster'){
        const start=(a.left+a.right)/2,stop=(b.left+b.right)/2,top=a.top-4,end=b.bottom+5
        const middle=(top+end)/2
        path=`M ${start} ${top} C ${start} ${middle}, ${stop} ${middle}, ${stop} ${end}`
      }else if(narrow){
        const rail=bounds.width-11,side=b.x+b.r+5
        path=`M ${a.right+2} ${a.y} H ${rail-7} Q ${rail} ${a.y} ${rail} ${a.y+(dy>0?7:-7)} V ${b.y+(dy>0?-7:7)} Q ${rail} ${b.y} ${rail-7} ${b.y} H ${side}`
      }else{
        const middle=(y+ey)/2
        path=`M ${x} ${y} C ${x} ${middle}, ${ex} ${middle}, ${ex} ${ey}`
      }
      if(edge){
        const [dx,dy]=(drag?.edge===edge.id?drag.bend:null)||edge.bend||[0,0]
        path='M '+x+' '+y+' Q '+((x+ex)/2+dx*2*zoom)+' '+((y+ey)/2+dy*2*zoom)+' '+ex+' '+ey
      }
      const line=svg('path',{d:path,'data-edge':kind,...(kind==='line'?{}:{'marker-end':'url(#'+marker+')'})})
      if(edge){
        line.dataset.connection=edge.id
        line.onclick=()=>{
          selectedEdge=edge
          remove.hidden=false
          for(const path of lines.querySelectorAll('[data-connection]')) path.classList.toggle('selected',path===line)
        }
      }
      paths.append(line)
    }
    lines.replaceChildren(def,paths)
  }
  const schedule=()=>{if(!frame && canvas.isConnected) frame=requestAnimationFrame(draw)}
  const observer=new ResizeObserver(schedule)
  observer.observe(canvas)
  observer.observe(viewport)
  function view(){
    return {zoom,pan:offsets.get(canvas)}
  }
  function restore({zoom,pan}){
    zoomTo(zoom)
    if(pan) move(canvas,...pan)
  }
  return {board,controls,view,restore,dispose(){document.removeEventListener('keydown',locate);observer.disconnect();cancelAnimationFrame(frame)}}
}
