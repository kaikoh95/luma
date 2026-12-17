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
  const board=element('div','universe-graph cs-map')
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
  board.append(canvas)

  const positions=new Map([['intelligence',sun],['system',hole]])
  const edges=[['system','intelligence','guidance']]
  const groups=new Map()
  function addGroup(key,name,theme){
    groups.set(key,{name,theme,entries:[],count:0})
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
    for(const [index,key] of memberships.entries()){
      groups.get(key).count++
      edges.push([key,entry.id,index?'membership':'entry'])
    }
    for(const other of entry.related) edges.push([entry.id,other,'related'])
  }
  for(const [key,group] of groups){
    if(!group.count && !group.theme) continue
    const cluster=element('section','universe-cluster')
    const summary=element(group.theme?'button':'div','universe-cluster-title')
    if(group.theme){
      summary.type='button'
      summary.onclick=()=>editTheme(group.theme)
      summary.setAttribute('aria-label','Manage theme '+group.name)
    }
    summary.append(element('span','universe-cluster-orbit'),element('span','universe-cluster-name',group.name),
      element('span','universe-cluster-count',String(group.count)))
    positions.set(key,summary)
    edges.push(['intelligence',key,'cluster'])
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
  let frame=0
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
        const start=(a.left+a.right)/2,stop=(b.left+b.right)/2,top=a.bottom+2,end=b.top-5
        if(narrow){
          const rail=11
          path=`M ${a.left} ${top-8} Q ${rail} ${top-8} ${rail} ${top+9} V ${b.y-9} Q ${rail} ${b.y} ${rail+9} ${b.y} H ${b.left-5}`
        }else{
          const middle=(top+end)/2
          path=`M ${start} ${top} C ${start} ${middle}, ${stop} ${middle}, ${stop} ${end}`
        }
      }else if(kind==='entry'){
        const start=(a.left+a.right)/2,top=a.bottom+1,end=b.y-b.r-4,mid=(top+end)/2
        path=`M ${start} ${top} C ${start} ${mid}, ${b.x} ${mid}, ${b.x} ${end}`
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
  return {board,dispose(){observer.disconnect();cancelAnimationFrame(frame)}}
}
