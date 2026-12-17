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

export function universeMap({entries,machines,themes,node,editTheme}){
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
  const groups=new Map()
  function addGroup(key,name,theme){
    groups.set(key,{name,theme,entries:[]})
  }
  addGroup('personal','Personal knowledge')
  for(const machine of machines)
    addGroup('machine:'+machine.id,machine.name+(machine.former?' · Formerly paired':''))
  for(const theme of themes)
    addGroup('theme:'+theme.id,theme.title,theme)

  for(const entry of entries){
    const memberships=entry.themes.map(id=>'theme:'+id).filter(id=>groups.has(id))
    const machine='machine:'+entry.machine
    if(groups.has(machine)) memberships.push(machine)
    if(!memberships.length) memberships.push('personal')
    groups.get(memberships[0]).entries.push(entry)
    for(const other of entry.related) edges.push([other,entry.id,'related'])
  }
  for(const [key,group] of groups){
    if(!group.entries.length && !group.theme) continue
    const cluster=element('section','universe-cluster')
    const summary=element(group.theme?'button':'div','universe-cluster-title')
    if(group.theme){
      summary.type='button'
      summary.onclick=()=>editTheme(group.theme)
      summary.setAttribute('aria-label','Manage theme '+group.name)
    }
    summary.append(element('span','universe-cluster-orbit'),element('span','universe-cluster-name',group.name),
      element('span','universe-cluster-count',String(group.entries.length)))
    positions.set(key,summary)
    edges.push([key,'intelligence','cluster'])
    cluster.append(summary)
    if(group.entries.length){
      const leaves=element('div','universe-planets')
      for(const entry of group.entries){
        const planet=node(entry.title,entry.id,entry.design,false,entry.kind)
        positions.set(entry.id,planet)
        leaves.append(planet)
      }
      cluster.append(leaves)
    }
    constellation.append(cluster)
  }

  const marker='universe-arrow-'+crypto.randomUUID()
  const def=svg('defs',{})
  const arrow=svg('marker',{id:marker,viewBox:'0 0 8 8',refX:7,refY:4,markerWidth:6,markerHeight:6,orient:'auto'})
  arrow.append(svg('path',{d:'M1 1 L7 4 L1 7',class:'universe-arrow-head'}))
  def.append(arrow)
  let frame=0,drag,ignoreClick=false,zoom=1
  const offsets=new Map()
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
    for(const target of offsets.keys()) target.style.removeProperty('translate')
    offsets.clear()
    zoomTo(1)
  }
  viewport.ondragstart=event=>event.preventDefault()
  viewport.onpointerdown=event=>{
    if(!event.isPrimary || event.button!==0) return
    if(event.target.closest('button,a') && !event.target.closest('.universe-node')) return
    const target=event.target.closest('.universe-node') || canvas
    drag={id:event.pointerId,target,x:event.clientX,y:event.clientY,origin:offsets.get(target)||[0,0],moved:false}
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
    move(drag.target,drag.origin[0]+dx/scale,drag.origin[1]+dy/scale)
  }
  viewport.onpointerup=viewport.onpointercancel=viewport.onlostpointercapture=event=>{
    if(drag?.id!==event.pointerId) return
    ignoreClick=drag.moved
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
    for(const [from,to,kind] of edges){
      const a=points.get(from),b=points.get(to)
      if(!a || !b || from===to) continue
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
      paths.append(svg('path',{d:path,'data-edge':kind,'marker-end':'url(#'+marker+')'}))
    }
    lines.replaceChildren(def,paths)
  }
  const schedule=()=>{if(!frame && canvas.isConnected) frame=requestAnimationFrame(draw)}
  const observer=new ResizeObserver(schedule)
  observer.observe(canvas)
  observer.observe(viewport)
  return {board,controls,dispose(){observer.disconnect();cancelAnimationFrame(frame)}}
}
