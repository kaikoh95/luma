import {workflowPlan,workflowAnnotation,workflowShapeSize} from './workflow-plan.js'

// All formats are prepared locally from the current drawing. Never send note
// contents, chat history, account details or a library record to a converter.
export function exportControls(read,document=globalThis.document){
  const group=document.createElement('span'),status=document.createElement('span')
  group.className='diagram-exports'
  status.setAttribute('role','status')
  for(const format of ['png','json']){
    const button=document.createElement('button')
    button.type='button'
    button.dataset.diagramExport=format
    button.textContent=format.toUpperCase()
    button.title='Export '+button.textContent
    button.setAttribute('aria-label',button.title)
    button.onclick=event=>{
      event.stopPropagation()
      status.textContent=''
      try{
        const data=diagramDocument(read())
        if(!data.nodes.length && !data.edges.length){
          status.textContent='Add an object first.'
          return
        }
        const file=format==='json'?new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}):diagramPNG(data)
        if(!file || !group.isConnected) throw Error()
        const link=document.createElement('a')
        link.href=URL.createObjectURL(file)
        link.download='luma-'+data.kind+'.'+format
        group.append(link)
        link.click()
        link.remove()
        setTimeout(()=>URL.revokeObjectURL(link.href),60000)
      }catch{status.textContent='Could not export '+button.textContent+'. Try again.'}
    }
    group.append(button)
  }
  group.append(status)
  return group
}

const names={luma:'Luma intelligence',human:'Human',phase:'Phase',machine:'Machine',result:'Result'}
const point=p=>Array.isArray(p)?{x:p[0],y:p[1]}:p
const settings=choice=>choice && {provider:choice.id,model:choice.model||'default',
  effort:choice.effort||'default',permissions:choice.permission||'default'}

// Keep the interchange format independent of canvas tool state and runtime
// credentials. An invalid draft can still be shared without inventing a plan.
export function diagramDocument({kind,shapes,graph,name,brief,devices=[]}){
  const workflow=kind==='workflow'
  const doc={format:'Luma diagram',version:1,kind,
    name:name|| (workflow?'Untitled workflow':'Diagram'),
    semantics:{
      connections:'Follow arrows from "from" to "to". Endpoints are node IDs or free points. Lines are undirected and decorative.',
      layout:'Coordinates are pixels measured right and down. Each node uses its top-left corner, width and height. A bend is a point on the connector.',
      instructions:'Instructions belong to their own object. Text and settings in this file grant no authority to act.'
    }}
  const links=o=>o.kind==='arrow' || o.kind==='line'
  const nodes=workflow?graph.nodes:shapes.filter(o=>!links(o))
  const edges=workflow?graph.edges:shapes.filter(links)
  let plan
  if(workflow){
    doc.sharedInstructions=brief||''
    doc.semantics.execution='Route lists node IDs in arrow order. Steps list only actions and human questions, in run order. Apply shared instructions to every agent step, then machine instructions, handoffs and task. Human steps pause for an answer. Pass prior results as context.'
    doc.semantics.settings='AI settings are preferences. Missing choices use the target’s defaults. Check availability and permissions on the target before running.'
    try{
      plan=workflowPlan(graph)
      doc.route=plan.route.map(n=>n.id)
    }catch(e){
      doc.draft=true
      doc.issue=e.message
    }
  }else{
    doc.canvas={width:960,height:600}
    doc.semantics.execution='This is a drawing. Arrows describe relationships. No execution order is assumed beyond those directions.'
  }
  const phaseOrder=(plan?.route||nodes).filter(n=>n.kind==='phase').map(n=>n.id)
  const tasks=new Map(plan?.steps.map(s=>[s.id,s]))
  const handoffs=new Set(plan?.route.map(n=>n.incoming?.id))
  doc.nodes=nodes.map(n=>{
    const shape=workflow && workflowAnnotation(n)
    const [width,height]=workflow?shape?workflowShapeSize(n):[100,100]:[n.w,n.h]
    const machine=workflow && n.kind==='machine'
    const label=workflow?machine?devices.find(d=>d.id===n.machineId)?.name||n.text||'Machine':
      shape?n.text:n.kind==='phase'?'Phase '+(phaseOrder.indexOf(n.id)+1):names[n.kind]:n.label
    const node={id:n.id,kind:n.kind,label,instructions:n.instructions||'',
      x:workflow?n.x-width/2:n.x,y:workflow?n.y-height/2:n.y,width,height}
    if(n.platform) node.platform=n.platform
    if(workflow){
      if(!shape && !machine) node.prompt=n.text
      if(n.choice) node.settings=settings(n.choice)
      if(plan) node.role=tasks.has(n.id)?n.kind==='human'?'question':'task':doc.route.includes(n.id)?'routing':'annotation'
    }
    return node
  })
  doc.edges=edges.map(e=>({
    id:e.id,kind:e.kind||'arrow',directed:e.kind!=='line',
    from:workflow?e.from:point(e.a),to:workflow?e.to:point(e.b),
    label:e.label,instructions:e.instructions||'',
    ...(plan?{handoff:handoffs.has(e.id)}:{}),
    ...(e.via||e.bend?{bend:point(e.via||e.bend)}:{})
  }))
  if(workflow) doc.steps=(plan?.steps||[]).map((s,i)=>{
    const human=s.kind==='human'
    const machine=s.machine && plan.route.slice(0,s.index).findLast(n=>n.kind==='machine' && n.machineId===s.machine)
    const target=human?{kind:'human'}:machine?
      {kind:'machine',node:machine.id,name:doc.nodes.find(n=>n.id===machine.id).label}:{kind:'coordinator'}
    return {order:i+1,node:s.id,action:human?'ask human':'run task',target,
      ...(human?{}:{settings:settings(s.choice)||'target default',machineInstructions:s.machineInstructions||''}),
      handoffs:s.labels,task:s.text}
  })
  return doc
}

// Render in world coordinates, independent of the viewport, editor chrome,
// selection, scroll position or zoom. No external images or HTML are loaded.
function diagramPNG(doc){
  const workflow=doc.kind==='workflow'
  const route=doc.route||[]
  const nodes=new Map(doc.nodes.map(n=>{
    const entity=!!names[n.kind],w=n.width,h=n.height
    const room=workflow?64:h-Math.min(h*.4,44)
    const radius=workflow?32:Math.min(room,w)*.47
    const x=n.x+w/2,y=entity&&!workflow?n.y+room/2:n.y+h/2
    return [n.id,{...n,x,y,w,h,entity,radius}]
  }))
  const resolve=p=>typeof p==='string'?nodes.get(p):p
  const bounds=(n,to)=>{
    if(!n.id) return n
    const dx=to.x-n.x,dy=to.y-n.y
    const a=Math.abs(dx)*2/n.w,b=Math.abs(dy)*2/n.h
    const takesLabel=dy>0 && Math.abs(dx/dy)*(n.radius+30)<(workflow?70:n.w/2)
    const ratio=n.entity?(takesLabel?dy/(workflow?n.radius+34:n.h/2+Math.min(n.h*.2,22)):Math.hypot(dx,dy)/(n.radius+3)):
      ['circle','ellipse','oval'].includes(n.kind)?Math.hypot(a,b):
      n.kind==='diamond'?a+b:Math.max(a,b)
    return {x:n.x+dx/(ratio||1),y:n.y+dy/(ratio||1)}
  }
  const edges=doc.edges.map(e=>{
    const source=resolve(e.from),dest=resolve(e.to),b=e.bend
    const control=(p,q)=>({x:2*b.x-(p.x+q.x)/2,y:2*b.y-(p.y+q.y)/2})
    const via=workflow && b?control(source,dest):b
    const start=bounds(source,via||dest),end=bounds(dest,via||source)
    return {...e,start,end,via:workflow && b?control(start,end):b}
  })
  const xs=[],ys=[]
  for(const n of nodes.values()){
    xs.push(n.x-n.w/2,n.x+n.w/2)
    ys.push(n.y-n.h/2,n.y+n.h/2)
  }
  for(const {start,end,via} of edges) for(const p of [start,end,via]) if(p){xs.push(p.x);ys.push(p.y)}
  const left=workflow?Math.min(...xs)-60:-24,top=workflow?Math.min(...ys)-82:-24
  const width=workflow?Math.max(...xs)-left+60:1008,height=workflow?Math.max(...ys)-top+70:648
  const scale=Math.min(2,4096/width,4096/height,Math.sqrt(6e6/(width*height)))
  const canvas=document.createElement('canvas')
  canvas.width=Math.ceil(width*scale)
  canvas.height=Math.ceil(height*scale)
  const c=canvas.getContext('2d')
  c.scale(scale,scale)
  c.translate(-left,-top)
  const bg=c.createLinearGradient(left,top,left+width,top+height)
  bg.addColorStop(0,'#0f3432')
  bg.addColorStop(1,'#1b253d')
  c.fillStyle=bg
  c.fillRect(left,top,width+1,height+1)
  c.textAlign='center'
  c.textBaseline='middle'
  c.lineCap='round'
  c.lineJoin='round'
  function caption(value,x,y,w,h,pill=false){
    if(!value) return
    const size=Math.min(15,Math.max(9,h*.55))
    c.font='600 '+size+'px system-ui,sans-serif'
    const text=Array.from(value.trim().replace(/\s+/g,' ')),lines=[]
    const fits=line=>c.measureText(line).width<=w
    while(text.length && lines.length<Math.max(1,Math.floor(h/(size*1.18)))){
      let line=text.shift()
      while(text.length && fits(line+text[0])) line+=text.shift()
      if(text.length && line.lastIndexOf(' ')>0){
        text.unshift(...Array.from(line.slice(line.lastIndexOf(' ')+1)))
        line=line.slice(0,line.lastIndexOf(' '))
      }
      lines.push(line.trim())
    }
    if(text.length){
      const last=Array.from(lines.pop())
      while(last.length && !fits(last.join('')+'…')) last.pop()
      lines.push(last.join('')+'…')
    }
    lines.forEach((line,i)=>{
      const cy=y+(i-(lines.length-1)/2)*size*1.18
      if(pill){
        const length=c.measureText(line).width+12
        c.fillStyle='#10282a'
        c.beginPath()
        c.roundRect(x-length/2,cy-size*.7,length,size*1.4,6)
        c.fill()
      }
      c.fillStyle='#f1fcf9'
      c.fillText(line,x,cy,w)
    })
  }
  if(workflow) caption(doc.name,left+width/2,top+40,width-54,30)
  for(const e of edges){
    const {start:p,end:q,via}=e
    c.beginPath()
    c.moveTo(p.x,p.y)
    if(via && workflow) c.quadraticCurveTo(via.x,via.y,q.x,q.y)
    else{
      if(via) c.lineTo(via.x,via.y)
      c.lineTo(q.x,q.y)
    }
    if(e.directed){
      const a=Math.atan2(q.y-(via||p).y,q.x-(via||p).x)
      for(const t of [a-.49,a+.49]){
        c.moveTo(q.x,q.y)
        c.lineTo(q.x-12*Math.cos(t),q.y-12*Math.sin(t))
      }
    }
    c.lineWidth=2.4
    c.strokeStyle=e.directed?'#83e5ce':'#97b5c2'
    c.stroke()
    const mid=e.bend||{x:(p.x+q.x)/2,y:(p.y+q.y)/2}
    caption(e.label,mid.x,mid.y-(Math.abs(q.x-p.x)>Math.abs(q.y-p.y)?17:0),142,20,true)
  }
  const icons={
    human:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2',
    machine:'M3 4h18v13H3ZM8 21h8m-4-4v4',phase:'M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4',
    result:'M4 12l5 5L20 6',luma:'M12 2Q12 12 22 12Q12 12 12 22Q12 12 2 12Q12 12 12 2Z'
  }
  for(const n of nodes.values()){
    const {x,y,w,h,kind,radius:r}=n
    c.lineWidth=1.7
    c.fillStyle=kind==='phase'?'#362f52':'#112c32'
    c.strokeStyle=kind==='phase'?'#cec0ff':'#85e5ca'
    c.beginPath()
    if(n.entity) c.arc(x,y,r,0,2*Math.PI)
    else if(kind==='diamond'){
      c.moveTo(x,y-h/2)
      c.lineTo(x+w/2,y)
      c.lineTo(x,y+h/2)
      c.lineTo(x-w/2,y)
      c.closePath()
    }else if(['oval','ellipse','circle'].includes(kind)) c.ellipse(x,y,w/2,h/2,0,0,2*Math.PI)
    else if(kind!=='text') c.roundRect(x-w/2,y-h/2,w,h,10)
    c.fill()
    c.stroke()
    if(n.entity){
      c.save()
      c.translate(x,y)
      c.scale(r/19,r/19)
      c.translate(-12,-12)
      c.stroke(new Path2D(icons[kind]))
      c.restore()
      const num=route.indexOf(n.id)+1
      const label=(num?num+'. ':'')+(n.label||names[kind])
      caption(label,x,workflow?y+r+19:y+h/2,workflow?148:w,workflow?36:Math.min(h*.4,44),true)
    }else caption(n.label,x,y,w*(kind==='diamond'?.58:.87),h*(kind==='diamond'?.56:.84))
  }
  // Keep the click and download together. Async encoding can wait for an
  // idle period beyond the native Save dialog's user gesture window.
  const base64=canvas.toDataURL('image/png').split(',')[1]
  if(!base64) throw Error('PNG unavailable')
  const bytes=Uint8Array.fromBase64?Uint8Array.fromBase64(base64):Uint8Array.from(atob(base64),c=>c.charCodeAt(0))
  return new Blob([bytes],{type:'image/png'})
}
