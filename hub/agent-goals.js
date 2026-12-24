// A goal is a durable reference to a real, steerable chat. Its agent has
// exactly the provider and authorization rules of an interactive turn.
import {workflowPlan} from '../web/workflow-plan.js'
import {promptLimit} from '../web/workflows.js'
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {markLocalWorkflow,visibleWorkflows} from './local-work.js'
import {table,classicOffline} from './automations-classic.js'

const uuid=value=>typeof value==='string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)

export function workflowsFor(hub,self){
  if(hub.identity(self)?.id!=='owner' || !hub.agent?.canConfigure?.(self)) return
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

export async function createAgentGoal(hub,self,{requestId,brief,target=baseId,revision,provider,providerRevision}){
  const agent=hub.agent?.state(self)
  requireThat(hub.identity(self)?.id==='owner' && agent?.canConfigure && agent.enabled && hub.sessions && !hub.sessions.closed,
    403,'Choose a provider on the coordinator or in its owner workspace.')
  requireThat(revision && agent.revision===revision,409,'Luma intelligence settings changed. Review the provider and try again.')
  requireThat(uuid(requestId) && typeof brief==='string' && brief.trim() && brief.length<=promptLimit(brief) && !brief.includes('\0'),
    400,'Give your goal up to 2,000 characters.')
  const device=hub.device(target,self)
  requireThat(device.platform!=='web' && device.online,409,'Choose an online machine.')
  const goals=()=>table(hub,'goals',self).rows
  const replay=()=>{
    const existing=goals().find(g=>g.owner===self && g.requestId===requestId)
    if(existing) requireThat(existing.target===target && existing.brief===brief.trim() && existing.provider===provider,
      409,'This request already started another goal.')
    return existing
  }
  let existing=replay(),selection
  if(existing) return {goal:existing}
  if(provider!==undefined || providerRevision!==undefined){
    const view=await hub.agent.goalProviders(self,target)
    const choice=view.providers.find(p=>p.id===(provider===undefined?view.defaultProvider:provider))
    requireThat(choice && view.revision===providerRevision && revision===hub.agent.state(self)?.revision &&
      hub.device(target,self).online,409,'The provider changed. Check the available providers and try again.')
    selection=view.host?hub.agent.chatSelection(self,target,{id:choice.id,revision:providerRevision}):
      {id:choice.id,name:choice.name,external:choice.external,revision,target,providerRevision}
    existing=replay()
    if(existing) return {goal:existing}
  }
  requireThat(goals().filter(g=>!g.scheduleId && g.owner===self).length<100,409,'Remove a finished goal first.')
  const goal={id:randomUUID(),mode:'agent',requestId,owner:self,target,brief:brief.trim(),createdAt:new Date().toISOString(),
    ...(provider!==undefined?{provider}:{}),chatId:randomUUID(),turnId:requestId,index:0,state:'active',
    steps:[{kind:'agent',title:selection?.name||'Agent',state:'running',detail:'Starting…'}]}
  // Admission saves the row and the goal in one snapshot before execution.
  // A repeated request must never start a second chat.
  try{
    await hub.sessions.ask(self,{target,text:goal.brief,agent:true,background:true,modelFirst:true,chatId:goal.chatId,turnId:goal.turnId},
      undefined,goal,undefined,selection)
  }catch(error){
    if(!hub.sessions.rows.some(r=>r.self===self && r.agentGoalId===goal.id)){
      const t=table(hub,'goals',self),index=t.rows.findIndex(g=>g.id===goal.id)
      if(index!==-1){
        t.rows.splice(index,1)
        if(t.way) await t.keep()
      }
    }
    throw error
  }
  return {goal}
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

// Only the owner surfaces that have switched to agent prompts are migrated.
// Do not delete another pool member's work or turn an older plan into a
// live prompt. Keep saved output, history, receipts and all Agent schedules.
export function retireOwnerPlans(hub){
  const data=hub.data
  const senders=new Set([baseId,...data.devices.filter(d=>d.accountId==='owner' && d.platform==='web' && d.cloudPin).map(d=>d.id)])
  const old=data.goals.filter(g=>senders.has(g.owner||baseId) && ['write','routine'].includes(g.mode))
  const schedules=data.schedules.filter(s=>senders.has(s.owner||baseId) && ['write','routine'].includes(s.template?.mode))
  if(!old.length && !schedules.length) return
  const pending=new Set(old.flatMap(g=>g.steps.map(s=>s.jobId).filter(Boolean)))
  for(const job of data.jobs) if(pending.has(job.id) && job.status==='pending')
    Object.assign(job,{status:'cancelled',result:'Fixed plan retired.'})
  const retired=new Set(old),removed=new Set(schedules)
  data.goals=data.goals.filter(g=>!retired.has(g))
  data.schedules=data.schedules.filter(s=>!removed.has(s))
  hub.save()
}
