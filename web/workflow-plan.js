// Shared by the editor and coordinator. Coordinates, notes and shape labels
// never decide what runs. Only the arrows between task nodes define the route.
const annotations=new Set(['text','rectangle','diamond','ellipse','circle'])
const kinds=new Set(['human','luma','machine','phase','result',...annotations])
export const workflowAnnotation=n=>annotations.has(n.kind)
export const workflowSize={min:56,max:640}
const id=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,48}$/.test(value)
const point=value=>Number.isFinite(value) && Math.abs(value)<=8000
const plain=(value,max)=>typeof value==='string' && value.length<=max &&
  value.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
function check(ok,message){
  if(!ok) throw Error(message)
}
export function workflowPlan(input){
  check(Array.isArray(input?.nodes) && input.nodes.length<=32 && Array.isArray(input.edges) && input.edges.length<=48,
    'Use up to 32 nodes and 48 arrows.')
  const items=new Map(),ids=new Set()
  const nodes=input.nodes.map(n=>{
    check(id(n?.id) && !ids.has(n.id) && kinds.has(n.kind) && point(n.x) && point(n.y) && plain(n.text,400),
      'Check each node and use up to 400 characters per node.')
    const {kind,x,y,text}=n
    const node={id:n.id,kind,x,y,text}
    if(n.w!==undefined || n.h!==undefined){
      check(workflowAnnotation(n) && [n.w,n.h].every(d=>Number.isFinite(d) && d>=workflowSize.min && d<=workflowSize.max) &&
        (kind!=='circle' || n.w===n.h),'Resize the shape within the workflow canvas limits.')
      node.w=n.w
      node.h=n.h
    }
    if(n.choice!==undefined){
      const choice=n.choice
      check(['machine','luma','phase'].includes(kind) && plain(choice?.id,200) && choice.id.trim() &&
        Object.entries(choice).every(([k,v])=>['id','model','effort','permission'].includes(k) &&
          plain(v,200) && !/[\r\n]/.test(v)), 'Check the AI settings on each step.')
      node.choice={...choice}
    }
    if(kind==='machine'){
      check(plain(n.machineId,128) && n.machineId.trim() && text.trim(),'Choose a linked computer for each Machine.')
      node.machineId=n.machineId
    }
    if(kind==='phase') check(text.trim(),'Select a Phase and describe what it should do.')
    ids.add(n.id)
    items.set(n.id,node)
    return node
  })
  const next=new Map(),previous=new Set()
  const edges=input.edges.map(e=>{
    check(id(e?.id) && !ids.has(e.id) && items.has(e.from) && items.has(e.to) && e.from!==e.to && plain(e.label,80),
      'Connect two different nodes and use up to 80 characters per arrow.')
    ids.add(e.id)
    const {id:edgeId,from,to,label}=e
    const edge={id:edgeId,from,to,label}
    if(e.bend!==undefined){
      check(point(e.bend?.x) && point(e.bend?.y),'Move the arrow bend back onto the canvas.')
      edge.bend={x:e.bend.x,y:e.bend.y}
    }
    // A line is a drawing, never a handoff. Both its endpoints may be steps.
    if(e.kind!==undefined){
      check(e.kind==='line','Use an arrow or a line.')
      edge.kind='line'
    }else if(!workflowAnnotation(items.get(from)) && !workflowAnnotation(items.get(to))){
      check(!next.has(from) && !previous.has(to),'Give each step one path forward. Branches cannot run yet.')
      next.set(from,edge)
      previous.add(to)
    }
    return edge
  })
  const flow=nodes.filter(n=>!annotations.has(n.kind))
  const starts=flow.filter(n=>!previous.has(n.id))
  check(starts.length===1 && starts[0].kind==='human','Connect the steps in one path starting with Human.')
  const route=[]
  let current=starts[0],arrow
  while(current){
    route.push({...current,label:arrow?.label.trim()||''})
    arrow=next.get(current.id)
    current=arrow && items.get(arrow.to)
  }
  check(route.length===flow.length,'Connect every step to the same path. Remove any loops.')
  check(route[1]?.kind==='luma','Connect the first Human to Luma intelligence.')
  check(route.at(-1).kind==='result' && route.filter(n=>n.kind==='result').length===1,
    'End the path with one Result.')
  const steps=[],machines=new Set()
  let machine,defaults,needsPhase=false,labels=[]
  for(const [index,n] of route.entries()){
    const text=n.text.trim()
    if(n.label) labels.push(n.label)
    if(!index && !text) continue
    if(n.kind==='machine' || n.kind==='luma' || n.kind==='result'){
      check(!needsPhase,'Add a Phase after each Machine to tell it what to do.')
      machine=n.machineId
      defaults=n.kind==='result'?undefined:n.choice
      if(machine){
        machines.add(machine)
        needsPhase=true
      }
    }
    if(n.kind==='machine' || (n.kind==='luma' || n.kind==='result') && !text) continue
    if(n.kind==='human') check(text,'Give the Human a question and connect a step after it.')
    if(n.kind==='phase') needsPhase=false
    steps.push({kind:n.kind,machine,text,labels,choice:n.choice||defaults})
    labels=[]
  }
  check(steps.some(s=>s.kind==='phase'),'Add at least one Phase to run.')
  check(steps.at(-1)?.kind!=='human','Add a step to use the last human answer.')
  // A label on the final arrow describes what the last phase should return.
  steps.at(-1).labels.push(...labels)
  return {graph:{nodes,edges},route,steps,machines:[...machines]}
}

export function workflowMessage(name,input=''){
  return ['Run workflow · '+name,input.trim()].filter(Boolean).join('\n\n')
}

// A phase can be configured while its instructions are still blank. Follow
// the incoming arrows back to its machine, never guess from screen position.
export function workflowTarget(graph,id){
  const seen=new Set()
  let node=graph.nodes.find(n=>n.id===id)
  while(node && !seen.has(node.id)){
    if(node.kind==='machine' || node.kind==='luma') return node
    seen.add(node.id)
    const links=graph.edges.filter(e=>e.kind!=='line' && e.to===node.id && graph.nodes.some(n=>n.id===e.from && !workflowAnnotation(n)))
    if(links.length!==1) return
    node=graph.nodes.find(n=>n.id===links[0].from)
  }
}
