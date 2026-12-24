// A goal is a durable reference to a real, steerable chat. Its agent has
// exactly the provider and authorization rules of an interactive turn.
import {workflowPlan} from '../web/workflow-plan.js'
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {markLocalWorkflow,visibleWorkflows} from './local-work.js'
import {table,classicOffline} from './automations-classic.js'


export function workflowsFor(hub,self){
  if(hub.identity(self)?.id!=='owner' || !hub.canConfigure?.(self)) return
  return visibleWorkflows(hub,self)
}
export function changeWorkflow(hub,self,{id,version,name,prompt,op,graph}){
  const visible=workflowsFor(hub,self)
  requireThat(visible,403,'Open Workflows on the coordinator or in its owner workspace.')
  // Apply changes to the complete library so editing one shared workflow
  // cannot remove private workflows or reveal their diagrams.
  const t=table(hub,'workflows',self),rows=t.rows
  const existing=id===undefined?-1:rows.findIndex(w=>w.id===id)
  if(id!==undefined || op==='removeWorkflow')
    requireThat(existing!==-1 && visible.some(w=>w.id===rows[existing].id) && version===rows[existing].version,409,'This workflow changed. Reopen it before editing.')
  if(op==='removeWorkflow') rows.splice(existing,1)
  else{
    requireThat(existing<0 || !rows[existing].graph || graph!==undefined,409,
      'Open this workflow in the visual editor to keep its steps.')
    if(graph!==undefined){
      try{graph=workflowPlan(graph).graph}
      catch(error){requireThat(false,400,error.message)}
      const machines=new Map(hub.devices(self).filter(d=>!d.shared && d.platform!=='web' && d.accountId==='owner').map(d=>[d.id,d]))
      for(const n of graph.nodes) if(n.kind==='machine'){
        const device=machines.get(n.machineId)
        requireThat(device,409,'Choose a linked machine on your account.')
        n.text=device.name
      }
    }
    requireThat(typeof prompt==='string' && (graph || prompt.trim()) && prompt.length<=(graph?600:2000) && !prompt.includes('\0'),400,
      graph?'Use up to 600 characters of shared instructions.':'Write up to 2,000 characters of instructions.')
    requireThat(name===undefined || typeof name==='string' && name.length<=60 && !/[\p{C}]/u.test(name),400,
      'Choose a short name on one line.')
    const title=name?.trim() || Array.from(prompt.trim().replace(/[\p{C}\s]+/gu,' ')).slice(0,48).join('').trim()
    requireThat(title && !rows.some((w,i)=>i!==existing && w.name.toLowerCase()===title.toLowerCase()),409,
      'Give this workflow a different name.')
    const entry={id:id??randomUUID(),name:title,prompt:prompt.trim(),version:randomUUID(),...(graph?{graph}:{})}
    if(existing!==-1) rows.splice(existing,1,entry)
    else{
      requireThat(rows.length<100,409,'Remove an unused workflow before adding another.')
      rows.unshift(entry)
    }
    markLocalWorkflow(hub,self,entry.id)
  }
  return t.keep(()=>({workflows:visibleWorkflows(hub,self)}))
}

export function updateAgentGoal(hub,row){
  if(!row.agentGoalId || classicOffline(hub)) return
  const pick=g=>g.id===row.agentGoalId && g.owner===row.self && g.chatId===row.chatId
  const t=table(hub,'goals',null,pick),goal=t.rows.find(pick)
  if(!goal || goal.turnId!==row.turnId) return
  goal.state=({complete:'complete',stopped:'cancelled',failed:'blocked'})[row.state]||'active'
  goal.index=goal.state==='complete'?1:0
  goal.steps[0].state=({active:'running',complete:'done'})[goal.state]||goal.state
  goal.steps[0].detail=String(row.detail||'').slice(0,180)
  // Nobody waits for this answer, so a refusal is told here.
  if(t.way) return t.puts().catch(error=>console.error('Goals: '+(error.code||'put_failed')))
}
export function manageAgentGoal(hub,goal,op,t=table(hub,'goals',goal.owner)){
  if(op==='cancel' && goal.state==='active'){
    const row=hub.sessions.rows.find(r=>r.self===goal.owner && r.chatId===goal.chatId && r.turnId===goal.turnId && r.agentGoalId===goal.id)
    requireThat(row,409,'This chat changed. Check its status before stopping it.')
    hub.sessions.stop(row)
  }else if(op==='remove' && goal.state!=='active'){
    t.rows.splice(t.rows.findIndex(g=>g.id===goal.id),1)
    return t.keep(()=>({goal}))
  }else requireThat(false,409,'Check the latest goal status before changing it.')
  return {goal}
}

// Nothing of a start changes a goal or a schedule (Contract 6.3). hub/server.js still calls this, until s6-switch
// takes the call out.
export function retireOwnerPlans(){}
