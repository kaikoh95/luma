// Presentation only. Read the caller's visible device list and explicit grants,
// never the coordinator's administrative list, browser sessions or auth data.
const platforms={macos:'Mac',windows:'Windows',linux:'Linux',ios:'iPhone',ipados:'iPad',android:'Android'}
const text=(v,otherwise)=>typeof v==='string' && v.trim()?v.trim():otherwise
export function connections(state){
  const self=state.account
  if(!self?.id) return {people:[],devices:[],edges:[]}
  const accounts=new Map((state.accounts||[]).map(a=>[a.id,a.name]))
  const invited=new Set((state.accounts||[]).filter(a=>a.invited).map(a=>a.id))
  const people=new Map(),devices=new Map(),edges=[]
  function person(id,name){
    if(!people.has(id)) people.set(id,{key:'p:'+id,kind:'person',you:id===self.id,
      name:text(name,text(accounts.get(id),'Member')),invited:invited.has(id)})
    return people.get(id).key
  }
  const me=person(self.id,self.name)
  const link=(from,to,shared=false)=>{
    if(!edges.some(e=>e.from===from && e.to===to)) edges.push({from,to,shared})
  }
  for(const d of state.devices||[]){
    if(!d?.id || !Object.hasOwn(platforms,d.platform) || devices.has(d.id)) continue
    const owner=d.accountId || (d.shared===false?self.id:null)
    if(!owner || (owner!==self.id && d.shared!==true)) continue
    const item={key:'d:'+d.id,kind:d.platform,name:text(d.name,platforms[d.platform]),
      owner:person(owner,d.accountName),online:d.online===true,main:d.id===state.pool?.coordinatorId}
    devices.set(d.id,item)
    link(item.owner,item.key)
    if(d.shared && item.owner!==me) link(me,item.key,true)
  }
  for(const s of state.shares||[]){
    const d=devices.get(s.deviceId)
    if(d?.owner===me && s.accountId!==self.id && accounts.has(s.accountId) && s.capabilities?.length)
      link(person(s.accountId),d.key,true)
  }
  return {people:[...people.values()],devices:[...devices.values()],edges}
}

// The host reports display availability independently of CPU and memory.
// Missing reports are unknown, never a claim that a display is off.
export function displayInventory(state,native=false){
  if(state.account?.id!=='owner' || !state.pool?.machines) return []
  const machines=new Map(state.pool.machines.map(m=>[m.id,m]))
  const rows=[]
  for(const d of state.devices||[]){
    if(!d?.id || d.platform!=='macos' || d.shared || d.accountId!==state.account.id || !machines.has(d.id)) continue
    const machine=machines.get(d.id)
    machines.delete(d.id)
    const offline=d.online===false || machine.status==='offline'
    const report=machine.virtualDisplay
    const known=!offline && d.online===true && [0,1].includes(report?.count) && typeof report.automatic==='boolean'
    const local=native && d.id===state.self && d.id===state.pool.coordinatorId
    rows.push({name:text(d.name,'Mac'),offline,local,
      ...(known?{count:report.count,automatic:report.automatic}:{})})
  }
  return rows
}

function showDisplays(chart,rows){
  const key=JSON.stringify(rows)
  if(chart.displayKey===key && chart.displays?.isConnected) return
  chart.displays?.remove()
  chart.displayKey=key
  // The card stands only while a virtual display is on.
  if(!rows.some(row=>row.count)) return
  const section=chart.displays=el('section','displays')
  section.setAttribute('aria-label','Virtual displays')
  const head=el('div','display-head'),list=el('ul','display-list')
  const known=rows.filter(row=>row.count!==undefined)
  const total=known.reduce((sum,row)=>sum+row.count,0)
  head.append(el('h2','','Virtual displays'),el('span','display-total',known.length?total+' active':'Status unknown'))
  let remote=false
  for(const row of rows){
    const item=el('li','display-row')
    const status=row.offline?'Offline':row.count===undefined?'Status unknown':
      row.count+' active · Automatic '+(row.automatic?'on':'off')
    item.append(el('bdi','display-name',row.name),el('span','display-state',status))
    if(row.count && row.local){
      const manage=el('button','display-remove','Remove display…')
      manage.type='button'
      manage.dataset.do='mac-display'
      manage.dataset.id='virtualDisplay'
      manage.setAttribute('aria-haspopup','dialog')
      item.append(manage)
    }else if(row.count) remote=true
    list.append(item)
  }
  const hint=el('p','display-hint','Luma supports one virtual display per Mac.')
  if(known.length!==rows.length) hint.append(' The count excludes offline Macs and unknown displays.')
  if(remote) hint.append(' To remove a display, open ',el('strong','','Advanced → Screen sharing → Virtual display'),' in Luma on that Mac.')
  section.append(head,list,hint)
  chart.map.after(section)
}

const svgNS='http://www.w3.org/2000/svg'
function el(tag,className,value){
  const node=document.createElement(tag)
  if(className) node.className='cs-'+className
  if(value!==undefined) node.textContent=value
  return node
}
function svg(tag,attrs={}){
  const node=document.createElementNS(svgNS,tag)
  for(const [k,v] of Object.entries(attrs)) node.setAttribute(k,v)
  return node
}
// All SVG artwork is static. Names and status text are inserted with textContent.
let sequence=0
export function constellationArt(type){
  const id='cs'+ ++sequence
  const person=type==='person',phone=['ios','ipados','android'].includes(type)
  const colors=type==='windows'?['#dcf8ff','#72b7fc','#5751bb']:type==='linux'?['#fff4bd','#fbbb7e','#be5888']:
    type==='android'?['#eeffad','#81e9b7','#168283']:['#eefff7','#6fe0cf','#147797']
  const wall=phone?'<rect x="28" y="8" width="40" height="78" rx="10"/>':
    '<rect x="11" y="14" width="74" height="52" rx="5"/>'
  const badge=type==='windows'?'<path fill="white" opacity=".96" d="M37 31l9-1.3V39h-9zm11-1.7 11-1.5V39H48zM37 41h9v9.3L37 49zm11 0h11v11.2l-11-1.6z"/>':
    type==='linux'?'<path d="m36 33 7 7-7 7m11 0h11" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>':''
  const monitor=type==='windows'||type==='linux'
  return `<svg class="cs-art" viewBox="0 0 96 96" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="${id}metal" x2=".23" y2="1"><stop stop-color="#fbffff"/><stop offset=".42" stop-color="#c3dbe8"/><stop offset="1" stop-color="#678697"/></linearGradient>
      <linearGradient id="${id}sky" x2=".6" y2="1"><stop stop-color="${colors[0]}"/><stop offset=".48" stop-color="${colors[1]}"/><stop offset="1" stop-color="${colors[2]}"/></linearGradient>
      <linearGradient id="${id}wave" x2="1" y2=".5"><stop stop-color="#137da0"/><stop offset=".5" stop-color="${colors[1]}"/><stop offset="1" stop-color="${colors[0]}"/></linearGradient>
      <radialGradient id="${id}glass" cx=".3" cy=".12" r=".92"><stop stop-color="#ffffff"/><stop offset=".36" stop-color="#96fff1"/><stop offset=".71" stop-color="#43bfba"/><stop offset=".88" stop-color="#158595"/><stop offset="1" stop-color="#9ff3d7"/></radialGradient>
      <clipPath id="${id}cut">${wall}</clipPath>
    </defs>
    ${person?`<circle cx="48" cy="48" r="42" fill="url(#${id}glass)" stroke="#dbfffa" stroke-width="1.6"/>
      <path d="M18 37Q35 2 64 16" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".47"/>
      <path d="M19 77Q22 56 48 56T77 77Q48 99 19 77" fill="url(#${id}metal)" stroke="#eaffff" stroke-width="1.5"/>
      <path d="M26 81Q32 60 47 62L58 87Q41 91 26 81" fill="white" opacity=".55"/>
      <circle cx="48" cy="40" r="17.7" fill="#f6fffb" stroke="#e6fffc" stroke-width="2"/>
      <path d="M33 48Q54 58 62 31Q70 55 48 58Q38 57 33 48" fill="#b7e2e3" opacity=".75"/>
      <path d="M41 39v3m14-3v3m-10 4q3 4 6 0" fill="none" stroke="#163f46" stroke-width="3" stroke-linecap="round"/>
      <path d="M77 9Q78 18 87 19Q78 20 77 29Q76 20 67 19Q76 18 77 9" fill="#fff2a6" stroke="#fffbe5"/>`:
      `<g fill="url(#${id}metal)" stroke="#edffff" stroke-width="1">
      ${phone?'<rect x="24" y="4" width="48" height="86" rx="14"/>':monitor?
      '<path d="M42 62h12l4 17H38Z"/><rect x="29" y="78" width="38" height="4" rx="2"/><rect x="7" y="10" width="82" height="61" rx="8"/>':
      '<rect x="7" y="10" width="82" height="63" rx="8"/><path d="M8 69h80l6 6q-1 5-8 5H10q-7 0-8-5z"/>'}</g>
      <g fill="#112c3c" stroke="#122f3b" stroke-width="4">${wall}</g>
      <g clip-path="url(#${id}cut)">
        <path fill="url(#${id}sky)" d="M0 0h96v96H0z"/>
        <path fill="url(#${id}wave)" stroke="white" stroke-opacity=".69" d="M-4 59Q16 77 43 47T99 42V96H0Z"/>
        <path fill="#fff" fill-opacity=".17" d="M-2 35Q21 39 45 16T115 20V0H0Z"/>
        <path fill="none" stroke="white" stroke-opacity=".6" d="M0 52Q27 26 49 56T97 53"/>
        ${badge}
      </g>
      ${phone?'<rect x="40" y="10" width="16" height="4" rx="2" fill="#183745"/><path d="M40 82h16" stroke="white" stroke-width="2"/>':
        monitor?'':'<path d="M36 70h24l-2 3H38Z" fill="#627e88"/><path d="M4 75h88" stroke="white" opacity=".7"/>'}`}
    </svg>`
}

function arrange(graph,width){
  const {people,devices}=graph,points=new Map()
  const center=(node,x,y)=>points.set(node.key,{x:Math.round(x),y:Math.round(y)})
  const clusters=people.map(p=>({p,items:devices.filter(d=>d.owner===p.key)}))
  // An account with only a shared connection still gets a place on the map.
  const slots=clusters.reduce((n,c)=>n+Math.max(1,c.items.length),0)
  if(slots===1){
    const span=Math.min(420,width*.49)
    center(people[0],(width-span)/2,80)
    if(devices.length) center(devices[0],(width+span)/2,102)
    else center(people[0],width/2,84)
    return {points,height:200,labelWidth:span-6}
  }
  if(width>=slots*132 && devices.length){
    const pitch=Math.min(255,width/slots)
    let x=(width-pitch*slots)/2
    for(const {p,items} of clusters){
      const count=Math.max(1,items.length)
      center(p,x+pitch*count/2,59)
      items.forEach((d,i)=>center(d,x+pitch*(i+.5),195+(i%2)*12))
      x+=count*pitch
    }
    return {points,height:296,labelWidth:pitch-6,columns:true}
  }
  let y=6
  for(const {p,items} of clusters){
    const h=Math.max(1,items.length)*127
    center(p,width*.235,y+h/2-14)
    items.forEach((d,i)=>center(d,width*(i%2?.72:.76),y+49+i*127))
    y+=h+15
  }
  return {points,height:y+4,labelWidth:width*.45}
}

const clamp=(value,low,high)=>Math.min(high,Math.max(low,value))
function interactiveMap({viewport,sky,head,wires,graph,nodes,paths,prior}){
  const frame=el('div','frame'),controls=el('div','controls')
  viewport.append(frame)
  frame.append(sky)
  head.append(controls)
  const offsets=new Map(prior?.offsets)
  const keys=new Map([...nodes].map(([key,b])=>[b,key]))
  let scale=prior?.scale??1,custom=prior?.custom||0
  let layout,sceneWidth,sceneHeight,nodeWidth,width=0,drag,pinch,blockClick=false
  function control(label,title,handler){
    const b=el('button','control',label)
    b.type='button'
    b.title=title
    b.setAttribute('aria-label',title)
    b.onclick=handler
    controls.append(b)
    return b
  }
  const minus=control('−','Zoom out',()=>zoom(scale/1.25))
  const fit=control('100%','Fit to view',()=>zoom(Math.min(1,viewport.clientWidth/sceneWidth,viewport.clientHeight/sceneHeight)))
  const plus=control('+','Zoom in',()=>zoom(scale*1.25))
  control('Reset','Reset map',()=>{
    offsets.clear()
    scale=1
    custom=0
    resize(true)
    viewport.scrollTo(0,0)
  })
  const handle=el('div','grip')
  handle.tabIndex=0
  handle.setAttribute('role','separator')
  handle.setAttribute('aria-label','Map height')
  handle.setAttribute('aria-orientation','horizontal')
  handle.setAttribute('aria-valuemin','160')
  handle.title='Drag or use the arrow keys to resize'
  viewport.after(handle)
  function drawEdge({from,to},path){
    const a=layout.points.get(from),b=layout.points.get(to)
    const x=(a.x+b.x)/2,y=(a.y+b.y)/2
    const vertical=layout.columns && Math.abs(a.y-b.y)>65
    const curve=vertical?`C${a.x} ${y} ${b.x} ${y}`:`C${x} ${a.y} ${x} ${b.y}`
    path.setAttribute('d',`M${a.x} ${a.y} ${curve} ${b.x} ${b.y}`)
  }
  function place(key,x,y){
    const b=nodes.get(key),point=layout.points.get(key)
    point.x=clamp(x,nodeWidth/2+3,sceneWidth-nodeWidth/2-3)
    point.y=clamp(y,42,sceneHeight-81)
    b.style.left=point.x+'px'
    b.style.top=point.y+'px'
  }
  function move(key,x,y){
    place(key,x,y)
    const p=layout.points.get(key)
    offsets.set(key,[p.x/sceneWidth,p.y/sceneHeight])
    for(const [e,path] of paths) if(e.from===key || e.to===key) drawEdge(e,path)
  }
  function transform(){
    frame.style.width=Math.ceil(sceneWidth*scale)+'px'
    frame.style.height=Math.ceil(sceneHeight*scale)+'px'
    sky.style.transform='scale('+scale+')'
    minus.disabled=scale<=.25
    plus.disabled=scale>=3
    fit.textContent=Math.round(scale*100)+'%'
    fit.setAttribute('aria-label',fit.textContent+' · Fit to view')
  }
  function zoom(next,x=viewport.clientWidth/2,y=viewport.clientHeight/2){
    if(!layout) return
    const ratio=clamp(next,.1,3)/scale
    // Anchor to the pointer or the center of the visible map.
    const left=(viewport.scrollLeft+x-frame.offsetLeft)*ratio
    const top=(viewport.scrollTop+y-frame.offsetTop)*ratio
    scale=clamp(next,.1,3)
    transform()
    viewport.scrollTo(left-x+frame.offsetLeft,top-y+frame.offsetTop)
  }
  const maxHeight=()=>Math.max(230,Math.floor(innerHeight*.82))
  function resize(force=false){
    const w=viewport.clientWidth
    if(!w || (!force && width===w)) return
    width=w
    const owners=new Set(graph.devices.map(n=>n.owner))
    const slots=graph.devices.length+graph.people.filter(p=>!owners.has(p.key)).length
    // Very large groups scroll horizontally instead of stacking into a tall list.
    sceneWidth=slots>5?Math.max(w,slots*148):w
    layout=arrange(graph,sceneWidth)
    nodeWidth=Math.floor(Math.min(168,layout.labelWidth))
    const height=clamp(custom||Math.min(layout.height,510,innerHeight*.62),160,maxHeight())
    viewport.style.height=height+'px'
    handle.setAttribute('aria-valuemax',maxHeight())
    handle.setAttribute('aria-valuenow',Math.round(height))
    sceneHeight=Math.max(layout.height,height)
    sky.style.width=sceneWidth+'px'
    sky.style.height=sceneHeight+'px'
    wires.setAttribute('viewBox','0 0 '+sceneWidth+' '+sceneHeight)
    for(const [key,b] of nodes){
      const p=layout.points.get(key),at=offsets.get(key)
      b.style.width=nodeWidth+'px'
      if(at) place(key,at[0]*sceneWidth,at[1]*sceneHeight)
      else place(key,p.x,p.y+(sceneHeight-layout.height)/2)
    }
    for(const [edge,path] of paths) drawEdge(edge,path)
    transform()
    if(prior){
      viewport.scrollTo(prior.left,prior.top)
      prior=null
    }
  }
  function setHeight(value){
    custom=clamp(value,160,maxHeight())
    resize(true)
  }
  handle.onkeydown=e=>{
    const next={ArrowDown:viewport.clientHeight+32,ArrowUp:viewport.clientHeight-32,Home:160,End:maxHeight()}[e.key]
    if(next!==undefined){e.preventDefault();setHeight(next)}
  }
  let sizing
  handle.onpointerdown=e=>{
    if(e.button!==0 || !e.isPrimary) return
    sizing=viewport.clientHeight-e.clientY
    handle.setPointerCapture(e.pointerId)
  }
  handle.onpointermove=e=>{
    if(e.isPrimary && handle.hasPointerCapture(e.pointerId)) setHeight(sizing+e.clientY)
  }
  for(const [key,b] of nodes){
    b.title='Select to see connections. Drag or use arrow keys to move.'
    b.onkeydown=e=>{
      if(!layout || e.metaKey || e.ctrlKey || e.altKey) return
      const d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key]
      if(!d) return
      e.preventDefault()
      const p=layout.points.get(key),step=(e.shiftKey?32:8)/scale
      move(key,p.x+d[0]*step,p.y+d[1]*step)
      b.scrollIntoView({block:'nearest',inline:'nearest'})
    }
  }
  const touches=new Map()
  function span(){
    const [a,b]=touches.values(),rect=viewport.getBoundingClientRect()
    return {distance:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY),
      x:(a.clientX+b.clientX)/2-rect.left,y:(a.clientY+b.clientY)/2-rect.top}
  }
  sky.onpointerdown=e=>{
    if(!layout || e.button!==0 || touches.size>1) return
    const b=e.target.closest('.cs-node'),key=keys.get(b),capture=b||sky
    // Capture on the original button to preserve native click activation.
    capture.setPointerCapture(e.pointerId)
    touches.set(e.pointerId,e)
    if(touches.size===2){
      pinch={...span(),scale}
      drag=null
      blockClick=true
      return
    }
    blockClick=false
    drag={key,x:e.clientX,y:e.clientY,start:key?{...layout.points.get(key)}:{x:viewport.scrollLeft,y:viewport.scrollTop}}
  }
  sky.onpointermove=e=>{
    if(!touches.has(e.pointerId)) return
    touches.set(e.pointerId,e)
    if(pinch && touches.size===2){
      const {distance,x,y}=span()
      zoom(pinch.scale*distance/Math.max(1,pinch.distance),x,y)
      return
    }
    if(!drag) return
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y
    if(!blockClick && Math.hypot(dx,dy)<5) return
    blockClick=true
    sky.classList.add('cs-dragging')
    if(drag.key) move(drag.key,drag.start.x+dx/scale,drag.start.y+dy/scale)
    else viewport.scrollTo(drag.start.x-dx,drag.start.y-dy)
  }
  function end(e){
    if(!touches.delete(e.pointerId)) return
    drag=pinch=null
    sky.classList.remove('cs-dragging')
  }
  sky.onpointerup=sky.onpointercancel=sky.onlostpointercapture=end
  sky.addEventListener('click',e=>{
    if(blockClick && e.detail){e.stopPropagation();e.preventDefault()}
  },true)
  viewport.addEventListener('wheel',e=>{
    if(!(e.ctrlKey || e.metaKey) || !e.cancelable) return
    e.preventDefault()
    const box=viewport.getBoundingClientRect()
    zoom(scale*Math.exp(-e.deltaY*.005),e.clientX-box.left,e.clientY-box.top)
  },{passive:false})
  const update=()=>resize(true)
  const observer=new ResizeObserver(()=>resize())
  observer.observe(viewport)
  window.addEventListener('resize',update)
  resize()
  return {snapshot:()=>({offsets,custom,scale,left:viewport.scrollLeft,top:viewport.scrollTop}),
    disconnect(){observer.disconnect();window.removeEventListener('resize',update)}}
}

function diagram(root,graph,prior){
  const {people,devices,edges}=graph
  const all=[...people,...devices],index=new Map(all.map(n=>[n.key,n]))
  const nodes=new Map(),paths=new Map()
  const map=el('section','map'),head=el('div','summary'),viewport=el('div','viewport'),sky=el('div','sky')
  map.setAttribute('aria-label','Constellation connections')
  const wires=svg('svg',{'aria-hidden':'true',class:'cs-wires'})
  // The open details, and a way to shut them without taking the selection away.
  let sheet
  const shut=()=>{
    const open=sheet
    sheet=undefined
    window.removeEventListener('popstate',leave)
    open?.close()
  }
  // The way back goes to another page: the details do not stay over it.
  const leave=()=>highlight()
  head.append(el('span','total',people.length+(people.length===1?' person':' people')+' · '+devices.length+(devices.length===1?' device':' devices')))
  const legend=el('div','legend')
  legend.append(el('span','linked','Linked'))
  if(edges.some(e=>e.shared)) legend.append(el('span','shared','Shared'))
  head.append(legend)
  sky.append(wires)
  viewport.append(sky)
  map.append(head,viewport)
  root.replaceChildren(map)
  let selected
  function highlight(key){
    selected=key
    const near=new Set([key])
    for(const [edge,path] of paths){
      const match=edge.from===key || edge.to===key
      if(match) near.add(edge.from).add(edge.to)
      path.classList.toggle('cs-muted',!!key && !match)
      path.classList.toggle('cs-lit',match)
    }
    for(const [id,button] of nodes){
      button.setAttribute('aria-pressed',String(key===id))
      button.classList.toggle('cs-muted',!!key && !near.has(id))
    }
    shut()
    if(!key) return
    const current=index.get(key)
    const linked=edges.filter(e=>e.from===key||e.to===key)
    const description=linked.map(e=>{
      const other=index.get(e.from===key?e.to:e.from)
      const prefix=e.shared?(other.you?'Shared with you':other.kind==='person'?'Shared with ':'Shared · '):other.kind==='person'?'Linked to ':''
      return prefix+(e.shared && other.you?'':other.name)
    })
    const icon=nodes.get(key).querySelector('.cs-icon').cloneNode(true)
    icon.setAttribute('aria-hidden','true')
    const subtitle=el('span','',nodes.get(key).querySelector('.cs-sub').textContent)
    const opened=window.LumaModal.open({title:current.name,size:'small',icon,subtitle,
      closed:()=>{if(sheet===opened) highlight()}})
    sheet=opened
    opened.dialog.classList.add('cs-node-sheet')
    opened.body.append(el('strong','',current.kind==='person'?'Connected devices':'Connections'))
    for(const text of description.length?description:['No devices linked yet']) opened.body.append(el('p','',text))
    window.addEventListener('popstate',leave)
  }
  for(const edge of edges){
    const path=svg('path',{class:edge.shared?'cs-share':'cs-line'})
    wires.append(path)
    paths.set(edge,path)
  }
  for(const n of all){
    const p=n.kind==='person',b=el('button','node')
    b.type='button'
    b.classList.toggle('cs-offline',!p && !n.online)
    b.classList.toggle('cs-person',p)
    b.classList.toggle('cs-member',p && !n.you)
    const symbol=el('span','icon')
    symbol.innerHTML=constellationArt(n.kind)
    if(!p) symbol.append(el('span','presence'))
    const sub=p?(n.you?'You':n.invited?'Invited':'Member'):platforms[n.kind]+(n.main?' · Coordinator':'')+(!n.online?' · Offline':'')
    b.append(symbol,el('bdi','label',n.name),el('span','sub',sub))
    const desc=edges.filter(e=>e.from===n.key||e.to===n.key)
      .map(e=>(e.shared?'Shared · ':'Linked · ')+index.get(e.from===n.key?e.to:e.from).name)
    const about=[...(!p&&n.online?['Online']:[]),...desc].join(', ')
    if(about) b.setAttribute('aria-description',about)
    b.setAttribute('aria-haspopup','dialog')
    b.onclick=()=>highlight(selected===n.key?undefined:n.key)
    b.setAttribute('aria-pressed','false')
    sky.append(b)
    nodes.set(n.key,b)
  }
  map.onkeydown=e=>{if(e.key==='Escape' && selected){e.stopPropagation();highlight()}}
  sky.addEventListener('click',e=>{if(e.target===sky) highlight()})
  const controls=interactiveMap({viewport,sky,head,wires,graph,nodes,paths,prior})
  return {map,...controls,disconnect(){shut();controls.disconnect()},focus:()=>[...nodes].find(([,b])=>b===document.activeElement)?.[0],
    select:()=>selected,restore(key,focus){
      if(nodes.has(key)) highlight(key)
      nodes.get(focus)?.focus({preventScroll:true})
    }}
}

// CPU and memory updates never rebuild the diagram. One mounted chart per
// workspace, reset immediately on sign-out, coordinator or account changes.
let last
export function drawConstellation(root,graph,scope,displays=[]){
  if(!graph.people.length){
    clearConstellation()
    root.replaceChildren()
    return
  }
  const signature=JSON.stringify(graph)
  const previous=last
  if(previous?.scope===scope && previous.signature===signature){
    if(root.firstChild!==previous.map) root.replaceChildren(previous.map)
    showDisplays(previous,displays)
    return
  }
  const keep=previous?.scope===scope
  const key=keep && previous.select(),focused=keep && previous.focus()
  const prior=keep?previous.snapshot():null
  clearConstellation()
  last={...diagram(root,graph,prior),scope,signature}
  last.restore(key,focused)
  showDisplays(last,displays)
}
export function clearConstellation(){
  last?.disconnect()
  last?.map.remove()
  last?.displays?.remove()
  last=undefined
}
