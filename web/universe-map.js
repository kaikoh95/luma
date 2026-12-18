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

export function universeMap({graph,node,editTheme,editEdge,editMachine,change,create,history,duplicate}){
  const board=element('div','universe-graph')
  board.setAttribute('role','group')
  board.setAttribute('aria-label','Universe map')
  const canvas=element('div','universe-canvas')
  const lines=svg('svg',{class:'universe-connections',focusable:'false'})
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
  tool('Fit',()=>{reset.click();zoomTo(Math.min(1,viewport.clientWidth/canvas.scrollWidth,viewport.clientHeight/canvas.scrollHeight))})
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
    if(!id.startsWith('machine:') && !['intelligence','system'].includes(id)) target.oncontextmenu=event=>{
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
    const size=event.target.closest('.universe-grip')?[target.offsetWidth,target.offsetHeight]:null
    const item={key:id,edge,others,size}
    drag={...item,id:event.pointerId,target,x:event.clientX,y:event.clientY,origin:offsets.get(target)||[0,0],moved:false}
    ignoreClick=false
  }
  // Process the latest pointer position once per frame. Flush the final
  // position on release so a quick flick never loses the last movement.
  let motion=0,pointer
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
  function draw(){
    frame=0
    if(!canvas.isConnected) return
    const bounds=canvas.getBoundingClientRect()
    if(!bounds.width || !bounds.height) return
    lines.setAttribute('viewBox','0 0 '+bounds.width+' '+bounds.height)
    const points=new Map()
    for(const [id,node] of positions){
      const label=node.getBoundingClientRect()
      const object=id.startsWith('theme:')?label:node.firstElementChild.getBoundingClientRect()
      points.set(id,{x:object.left-bounds.left+object.width/2,y:object.top-bounds.top+object.height/2,r:Math.min(object.width,object.height)/2,
        left:label.left-bounds.left,right:label.right-bounds.left,top:label.top-bounds.top,bottom:label.bottom-bounds.top})
    }
    const narrow=bounds.width<480
    for(const {from,to,kind,edge,line,hit,label} of paths){
      const a=points.get(from),b=points.get(to)
      if(!a || !b || !a.r || !b.r || from===to) continue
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
  return {board,controls,tools,view,restore,dispose(){document.removeEventListener('keydown',locate);observer.disconnect();cancelAnimationFrame(motion);cancelAnimationFrame(frame)}}
}
