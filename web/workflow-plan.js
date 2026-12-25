import {isReference} from './references.js'

// Shared by the editor and coordinator. A shape becomes a step only when
// given explicit instructions. Layout and plain lines never determine order.
const annotations=new Set(['text','rectangle','diamond','ellipse','circle'])
const kinds=new Set(['human','luma','machine','phase','result',...annotations])
export const workflowAnnotation=n=>annotations.has(n.kind)
export const workflowStep=n=>!workflowAnnotation(n) || !!n.instructions?.trim()
export const workflowShapeSize=n=>n.w!==undefined?[n.w,n.h]:n.kind==='circle'?[96,96]:n.kind==='diamond'?[146,96]:[134,70]
export const workflowSize={min:56,max:640}

// A step of before may name Beam or a browser of Luma. Both are gone, so such a step is named and never skipped.
export function removedUse(text){
  const what=/@Beam\[|\bbeam\.(?:read|act|replay|manage|record)\b/.test(text)?'Beam':
    /\bbrowser\.(?:read|act|list)\b/.test(text)?'a Luma browser':null
  return what?'This step used '+what+', which Luma no longer has. Change or remove it.':null
}
const id=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,48}$/.test(value)
const point=value=>Number.isFinite(value) && Math.abs(value)<=8000
const plain=(value,max)=>typeof value==='string' && value.length<=max &&
  value.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
function check(ok,message){
  if(!ok) throw Error(message)
}
function copyInstructions(source,item){
  if(source.instructions===undefined) return
  check(plain(source.instructions,400),'Use up to 400 characters of instructions per node or connector.')
  if(source.instructions.trim()) item.instructions=source.instructions
}
// A step names what it reads and holds none of its text. The kinds are those that a task takes.
const referable=new Set(['note','media','universe-entry','automation','chat','file'])
function copyReferences(source,node){
  if(source.references===undefined) return
  const list=source.references
  check((['luma','phase','result'].includes(node.kind) || workflowAnnotation(node) && workflowStep(node)) &&
    Array.isArray(list) && list.length<=16 && list.every(r=>isReference(r) && referable.has(r.kind) && r.id),
    'A reference of this drawing cannot be saved.')
  if(list.length) node.references=list.map(r=>({...r,revision:null}))
}
export function workflowPlan(input){
  check(Array.isArray(input?.nodes) && Array.isArray(input.edges),
    'Use up to 32 nodes and 48 arrows.')
  const items=new Map(),ids=new Set()
  const nodes=input.nodes.map(n=>{
    check(id(n?.id) && !ids.has(n.id) && kinds.has(n.kind) && point(n.x) && point(n.y) && plain(n.text,400),
      'Check each node and use up to 400 characters per node.')
    const {kind,x,y,text}=n
    const node={id:n.id,kind,x,y,text}
    copyInstructions(n,node)
    copyReferences(n,node)
    if(n.w!==undefined || n.h!==undefined){
      check(workflowAnnotation(n) && [n.w,n.h].every(d=>Number.isFinite(d) && d>=workflowSize.min && d<=workflowSize.max) &&
        (kind!=='circle' || n.w===n.h),'Resize the shape within the workflow canvas limits.')
      node.w=n.w
      node.h=n.h
    }
    if(n.choice!==undefined){
      const choice=n.choice
      check((['machine','luma','phase','result'].includes(kind) || workflowAnnotation(node) && workflowStep(node)) &&
        plain(choice?.id,200) && choice.id.trim() &&
        Object.entries(choice).every(([k,v])=>['id','model','effort','permission'].includes(k) &&
          plain(v,200) && !/[\r\n]/.test(v)), 'Check the AI settings on each step.')
      node.choice={...choice}
    }
    if(kind==='machine'){
      check(plain(n.machineId,128) && n.machineId.trim() && text.trim(),'Choose a linked computer for each Machine.')
      node.machineId=n.machineId
    }
    if(kind==='phase') check(text.trim() || node.instructions,'Select a Phase and describe what it should do.')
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
    copyInstructions(e,edge)
    if(e.bend!==undefined){
      check(point(e.bend?.x) && point(e.bend?.y),'Move the arrow bend back onto the canvas.')
      edge.bend={x:e.bend.x,y:e.bend.y}
    }
    // A line is a drawing, never a handoff. Both its endpoints may be steps.
    if(e.kind!==undefined){
      check(e.kind==='line','Use an arrow or a line.')
      edge.kind='line'
    }else if(workflowStep(items.get(from)) && workflowStep(items.get(to))){
      check(!next.has(from) && !previous.has(to),'Give each step one path forward. Branches cannot run yet.')
      next.set(from,edge)
      previous.add(to)
    }
    return edge
  })
  const flow=nodes.filter(workflowStep)
  for(const n of flow) if(workflowAnnotation(n))
    check(previous.has(n.id) && next.has(n.id),'Connect each shape with instructions between two steps using arrows.')
  const starts=flow.filter(n=>!previous.has(n.id))
  check(starts.length===1 && starts[0].kind==='human','Connect the steps in one path starting with Human.')
  const route=[]
  let current=starts[0],arrow
  while(current){
    route.push({...current,label:arrow?.label.trim()||'',incoming:arrow})
    arrow=next.get(current.id)
    current=arrow && items.get(arrow.to)
  }
  check(route.length===flow.length,'Connect every step to the same path. Remove any loops.')
  check(route[1]?.kind==='luma','Connect the first Human to Luma intelligence.')
  check(route.at(-1).kind==='result' && route.filter(n=>n.kind==='result').length===1,
    'End the path with one Result.')
  const steps=[],machines=new Set()
  let machine,defaults,machineInstructions,needsPhase=false,labels=[]
  for(const [index,n] of route.entries()){
    const text=[workflowAnnotation(n)?'':n.text.trim(),n.instructions?.trim()].filter(Boolean).join('\n')
    if(n.label) labels.push(n.label)
    if(n.incoming?.instructions) labels.push(n.incoming.instructions.trim())
    if(!index && !text) continue
    if(n.kind==='machine' || n.kind==='luma' || n.kind==='result'){
      check(!needsPhase,'Add a Phase or a shape with instructions after each Machine.')
      machine=n.machineId
      machineInstructions=machine?n.instructions?.trim():undefined
      defaults=n.kind==='result'?undefined:n.choice
      if(machine){
        machines.add(machine)
        needsPhase=true
      }
    }
    check(text || !n.references,'Add instructions to the step that has references.')
    if(n.kind==='machine' || (n.kind==='luma' || n.kind==='result') && !text) continue
    if(n.kind==='human') check(text,'Give the Human a question and connect a step after it.')
    if(n.kind==='phase' || workflowAnnotation(n)) needsPhase=false
    steps.push({kind:n.kind,id:n.id,index,machine,text,labels,choice:n.choice||defaults,
      machineInstructions:n.kind==='human'?undefined:machineInstructions})
    labels=[]
  }
  check(steps.some(s=>s.kind==='phase' || workflowAnnotation(s)),'Add at least one Phase or shape with instructions to run.')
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
    if(node.kind==='machine' || node.kind==='luma' || node.kind==='result') return node
    seen.add(node.id)
    const links=graph.edges.filter(e=>e.kind!=='line' && e.to===node.id && graph.nodes.some(n=>n.id===e.from && workflowStep(n)))
    if(links.length!==1) return
    node=graph.nodes.find(n=>n.id===links[0].from)
  }
}
