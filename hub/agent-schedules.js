// A recurrence commissions a fresh chat. Only an explicit submission can
// authorize exact device instructions under the existing unattended policy.
// The fixed owner, destination and reviewed provider follow the schedule.
// The coordinator creates the chat and turn IDs, never the browser.
import {promptLimit,referencePrompt} from '../web/workflows.js'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {requireThat} from './core.js'
import {deviceSequence} from './agent-actions.js'
import {routeCommand} from './planner.js'
import {baseId} from './coordinator.js'
import {table,classicOffline} from './automations-classic.js'

const review='Luma intelligence settings changed. Edit this schedule and confirm the current settings.'
const targetChanged='Select an installed machine on your own account.'
const destination='Use only the selected machine in this task.'
const receipt={queued:'Queued',running:'Running',failed:'Needs attention',complete:'Complete',stopped:'Stopped'}

export function pauseForReview(schedule){
  if(schedule.status==='active') schedule.status='paused'
  delete schedule.waitingForChat
  schedule.needsConsent=true
}

// Nobody waits for the answer of these writes, so a refusal is told here.
const told=error=>console.error('Schedules: '+(error.code||'put_failed'))

export function invalidateSchedules(hub){
  if(classicOffline(hub)) return
  const t=table(hub,'schedules')
  for(const s of t.rows) if(s.template?.mode==='agent') pauseForReview(s)
  if(t.way) return t.puts().catch(told)
}

export function checkDestination(hub,owner,template){
  const {target,brief}=template
  const device=hub.device(target,owner)
  requireThat(!device.shared && device.platform!=='web' && device.accountId==='owner',403,targetChanged)
  // A referenced prompt is a model task bound to this picker. Never parse
  // quoted source text as a command sequence or a different destination.
  if(referencePrompt(brief)) return device
  const list=deviceSequence(hub,owner,brief,target)
  const intent=list?.steps?null:routeCommand(brief,hub.devices(owner),target)
  requireThat(!list?.error && !intent?.error &&
    (list?.steps?list.steps.every(step=>step.machine===target):intent.selected===target),400,destination)
  return device
}

export function checkAgentSchedule(hub,schedule){
  const {owner,template,needsConsent}=schedule
  requireThat(hub.agentState?.(owner)?.enabled && hub.sessions && !hub.sessions.closed,409,review)
  requireThat(!needsConsent && !schedule.autoRun,409,review)
  return checkDestination(hub,owner,template)
}

export function agentInFlight(hub,schedule){
  return hub.data.chatRuns?.find(row=>row.self===schedule.owner && row.scheduleId===schedule.id &&
    (row.state==='running'||row.state==='queued'))
}

export function recordAgentRun(hub,row){
  if(classicOffline(hub)) return
  const pick=s=>s.id===row.scheduleId && s.owner===row.self
  const t=table(hub,'schedules',null,pick),schedule=t.rows.find(pick)
  const item=schedule?.history.find(h=>h.id===row.turnId && h.chatId===row.chatId)
  if(!item) return
  item.result=row.agent?.paused?'Paused':row.state==='running' && row.agent?.pending?'Waiting for device':
    receipt[row.state]||'Check chat'
  if(schedule.lastGoalId===item.id) schedule.lastResult=item.result
  // Keep only this turn's counters. A late provider receipt can still
  // update the same numbers after Stop. Follow-up turns get their own tally.
  if(row.state!=='running' && row.state!=='queued' && row.agent?.usage){
    item.usage=row.agent.usage
    if(Number.isSafeInteger(row.agent.elapsedMs)) item.elapsedMs=row.agent.elapsedMs
    if(Number.isSafeInteger(row.agent.stepCount)) item.stepCount=row.agent.stepCount
  }
  if(t.way) return t.puts().catch(told)
}

export function scheduleTurn(hub,s,item){
  const {owner,template:{brief:text,target}}=s
  item.chatId=randomUUID()
  // ask stores the row before starting any work. The same save commits the
  // occurrence ID and the following due date. A restart won't replay it.
  hub.sessions.ask(owner,{agent:true,text,target,modelFirst:true,chatId:item.chatId,turnId:item.id},
    {id:s.id,name:s.name,useDevicePolicy:s.template.useDevicePolicy===true,nativeSchedule:s.template.nativeSchedule}).catch(()=>{
      // Validation or saturation before the chat was admitted. Fail closed
      // without an automatic replay, or a link to a nonexistent chat.
      if(hub.adapters?.workflows!==undefined || !hub.data.schedules.includes(s) || !s.history.includes(item) ||
        hub.data.chatRuns.some(row=>row.self===owner && row.turnId===item.id)) return
      delete item.chatId
      item.result='Could not start. Check Agent and active chats.'
      if(s.lastGoalId===item.id) s.lastResult=item.result
      hub.save()
    }).catch(()=>console.error('Could not record a scheduled Agent turn.'))
}
