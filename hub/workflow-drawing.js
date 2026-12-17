import {workflowPlan} from '../web/workflow-plan.js'
import {encodeDiagram,parseDiagram} from '../web/diagram.js'
import {requireThat} from './core.js'
import {sensitive} from './agent-handoffs.js'

export const workflowDrawingInstructions=' For an editable visual workflow diagram use {name,steps,prompt?}. Luma supplies Human → Luma intelligence before steps and Result after them. Each step is {kind:"machine",machineId} (exact accountMachines ID), {kind:"phase",text} (the task), {kind:"human",text} (a question), or {kind:"luma",text} (return to coordinator). Optional label describes incoming arrow. Include at least one phase. Use up to 29 steps. Use machine defaults. The person can edit AI settings before running.'

// Build the structure and geometry here. The provider can describe steps,
// never submit UI markup, override access, update a workflow or start a run.
export function workflowDrawing(steps,machines){
  requireThat(Array.isArray(steps) && steps.length && steps.length<=29,400,'Describe one to 29 workflow steps.')
  const nodes=[],edges=[]
  function add(kind,text='',label='',machineId){
    const i=nodes.length,id='N'+i,row=Math.floor(i/5),x=(row%2?4-i%5:i%5)*176
    nodes.push({id,kind,x,y:row*160,text,...(machineId?{machineId}:{})})
    if(i) edges.push({id:'E'+i,from:'N'+(i-1),to:id,label})
  }
  add('human')
  add('luma')
  for(const step of steps){
    const isMachine=step?.kind==='machine'
    const keys=['kind','label',isMachine?'machineId':'text']
    requireThat((isMachine || ['human','phase','luma'].includes(step?.kind)) &&
      Object.keys(step).every(k=>keys.includes(k)) && (!step.label || typeof step.label==='string' && !sensitive(step.label)),
      400,'Describe a Machine, Phase, Human question or Luma step.')
    if(isMachine){
      const device=machines.find(m=>m.id===step.machineId && !m.shared)
      requireThat(device,400,'Choose an available machine on this account.')
      add('machine',device.name,step.label,device.id)
    }else{
      requireThat(typeof step.text==='string' && step.text.trim() && !sensitive(step.text),400,'Write the step without sensitive information.')
      add(step.kind,step.text.trim(),step.label)
    }
  }
  add('result')
  try{return workflowPlan({nodes,edges}).graph}
  catch(error){requireThat(false,400,error.message)}
}

// Keep the transcript preview self contained. Opening the receipt shows the
// full editable workflow, even when the preview shortens a long instruction.
export function workflowPreview({nodes,edges},machines=[]){
  const cols=Math.min(5,Math.ceil(Math.sqrt(nodes.length*1.6)))
  const width=Math.floor(960/cols),height=Math.floor(600/Math.ceil(nodes.length/cols))
  const label=s=>Array.from(s.replace(/[\p{C}\s]+/gu,' ')).slice(0,40).join('')
  const names={human:'Human',luma:'Luma intelligence',result:'Result'}
  const shapes=nodes.map(({kind,text,id,machineId},i)=>{
    const row=Math.floor(i/cols),col=row%2?cols-1-i%cols:i%cols
    const h=Math.min(72,height-24)
    const platform=kind==='machine'?machines.find(d=>d.id===machineId)?.platform:undefined
    return {id,kind,platform,label:label(text||names[kind]||kind),
      x:col*width+22,y:row*height+Math.floor((height-h)/2),w:width-44,h}
  })
  const block=encodeDiagram([...shapes,...edges.map(e=>({kind:'arrow',id:e.id,a:e.from,b:e.to,label:label(e.label)}))])
  return parseDiagram(block)?block:undefined
}
