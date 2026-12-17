import {workflowPlan} from '../web/workflow-plan.js'
import {encodeDiagram,parseDiagram} from '../web/diagram.js'
import {requireThat} from './core.js'
import {sensitive} from './agent-handoffs.js'

export const workflowDrawingInstructions=[
  ' For an editable visual workflow use {name,steps,prompt?,humanInstructions?,lumaInstructions?,resultInstructions?,lumaLabel?,lumaHandoff?,resultLabel?,resultHandoff?}.',
  'Luma adds Human → Luma before steps and Result after. Use lumaLabel and lumaHandoff for Human → Luma, resultLabel and resultHandoff for the arrow into Result. Follow the arrows in order.',
  'Each step is {kind:"machine",machineId} (exact accountMachines ID), {kind:"phase",text} (task), {kind:"human",text} (question), {kind:"luma",text} (return to coordinator) or {kind,text,instructions} for rectangle, circle, ellipse, diamond or text shapes.',
  'Any step can include instructions (400 characters, scoped to this node, or all its phases for a machine), label (80 characters) and handoff (400 characters of incoming arrow instructions).',
  'Include a phase or instructed shape. Up to 29 steps. Use machine defaults. The person can edit AI settings before running.'
].join(' ')

// Build the structure and geometry here. The provider can describe steps,
// never submit UI markup, override access, update a workflow or start a run.
export function workflowDrawing(steps,machines,options={}){
  requireThat(Array.isArray(steps) && steps.length && steps.length<=29,400,'Describe one to 29 workflow steps.')
  const nodes=[],edges=[]
  function add(kind,text='',{label='',instructions,handoff}={},machineId){
    for(const value of [label,instructions,handoff]) if(value!==undefined)
      requireThat(typeof value==='string' && !sensitive(value),400,'Write instructions without sensitive information.')
    const i=nodes.length,id='N'+i,row=Math.floor(i/5),x=(row%2?4-i%5:i%5)*176
    nodes.push({id,kind,x,y:row*160,text,instructions,...(machineId?{machineId}:{})})
    if(i) edges.push({id:'E'+i,from:'N'+(i-1),to:id,label,instructions:handoff})
  }
  add('human','',{instructions:options.humanInstructions})
  add('luma','',{instructions:options.lumaInstructions,label:options.lumaLabel,handoff:options.lumaHandoff})
  for(const step of steps){
    const isMachine=step?.kind==='machine'
    const shape=['rectangle','ellipse','circle','diamond','text'].includes(step?.kind)
    const keys=['kind','label','instructions','handoff',isMachine?'machineId':'text']
    requireThat((isMachine || shape || ['human','phase','luma'].includes(step?.kind)) &&
      Object.keys(step).every(k=>keys.includes(k)),
      400,'Describe a Machine, Phase, Human question, shape or Luma step.')
    if(isMachine){
      const device=machines.find(m=>m.id===step.machineId && !m.shared)
      requireThat(device,400,'Choose an available machine on this account.')
      add('machine',device.name,step,device.id)
    }else{
      const {text=''}=step
      requireThat(typeof text==='string' && !sensitive(text) && ((!shape && text.trim()) ||
        typeof step.instructions==='string' && step.instructions.trim()),400,'Write the step without sensitive information.')
      add(step.kind,text.trim(),step)
    }
  }
  add('result','',{instructions:options.resultInstructions,label:options.resultLabel,handoff:options.resultHandoff})
  try{return workflowPlan({nodes,edges}).graph}
  catch(error){requireThat(false,400,error.message)}
}

// Keep the transcript preview self contained. Opening the receipt shows the
// full editable workflow, even when the preview shortens a long instruction.
export function workflowPreview({nodes,edges},machines=[]){
  const cols=Math.min(5,Math.ceil(Math.sqrt(nodes.length*1.6)))
  const width=Math.floor(960/cols),height=Math.floor(600/Math.ceil(nodes.length/cols))
  const label=s=>s.replace(/[\p{C}\s]+/gu,' ')
  const clean=s=>s?.replace(/\r\n?/g,'\n').replace(/(?!\n)[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu,' ')
  const names={human:'Human',luma:'Luma intelligence',result:'Result'}
  const shapes=nodes.map(({kind,text,id,machineId,instructions},i)=>{
    const row=Math.floor(i/cols),col=row%2?cols-1-i%cols:i%cols
    const h=Math.min(72,height-24)
    const platform=kind==='machine'?machines.find(d=>d.id===machineId)?.platform:undefined
    const w=kind==='circle'?h:width-44
    return {id,kind:kind==='rectangle'?'box':kind==='ellipse'?'oval':kind,platform,instructions:clean(instructions),label:label(text||names[kind]||kind),
      x:col*width+Math.floor((width-w)/2),y:row*height+Math.floor((height-h)/2),w,h}
  })
  const objects=[...shapes,...edges.map(e=>({kind:'arrow',id:e.id,a:e.from,b:e.to,label:label(e.label),instructions:clean(e.instructions)}))]
  // JSON escaping and emoji affect the encoded size. Check the actual
  // preview after shortening each field, keeping every node and arrow.
  function shorten(text,limit){
    if(!text || text.length<=limit) return text
    const chars=Array.from(text)
    return chars.length<=limit?text:chars.slice(0,limit-1).join('')+'…'
  }
  for(const limit of [400,200,100,50,25,12]){
    const block=encodeDiagram(objects.map(o=>({...o,label:shorten(o.label,Math.min(40,limit)),
      instructions:shorten(o.instructions,limit)})))
    if(parseDiagram(block)) return block
  }
}
