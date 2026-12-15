// A recurrence can commission a new chat. It never grants a device action.
// The fixed owner, destination and reviewed provider follow the schedule.
// The coordinator creates the chat and turn IDs, never the browser.
import {randomUUID} from 'node:crypto'
import {requireThat} from './core.js'
import {deviceSequence} from './agent-actions.js'
import {routeCommand} from './planner.js'

const review='Agent settings changed. Edit this schedule and confirm the current settings.'
const targetChanged='Select an installed machine on your own account.'
const destination='Use only the selected machine in this task.'
const receipt={queued:'Queued',running:'Running',failed:'Needs attention',complete:'Complete',stopped:'Stopped'}

export function invalidateSchedules(hub){
  for(const s of hub.data.schedules) if(s.template?.mode==='agent'){
    if(s.status==='active') s.status='paused'
    delete s.waitingForChat
    s.needsConsent=true
  }
}

function configuration(hub,owner){
  const current=hub.agent?.state(owner)
  requireThat(current?.canSchedule && current.canConfigure && hub.sessions && !hub.sessions.closed,
    403,'Only the owner can schedule Agent tasks from this coordinator or a linked workspace.')
  requireThat(current.enabled,409,'Enable Agent in settings first.')
  const {name,external,autoSteps,maxSteps,tools}=current
  return {revision:current.revision,agent:{name,external,autoSteps,maxSteps,tools:[...tools]}}
}

function checkDestination(hub,owner,template){
  const {target,brief}=template
  const device=hub.device(target,owner)
  requireThat(!device.shared && device.platform!=='web' && device.accountId==='owner',403,targetChanged)
  const list=deviceSequence(hub,owner,brief,target)
  const intent=list?.steps?null:routeCommand(brief,hub.devices(owner),target)
  requireThat(!list?.error && !intent?.error &&
    (list?.steps?list.steps.every(step=>step.machine===target):intent.selected===target),400,destination)
  return device
}

export function agentTemplate(hub,owner,input,existing){
  const {revision,agent}=configuration(hub,owner)
  requireThat(input.revision===revision && revision && input.consent===true && !input.autoRun,409,review)
  requireThat(!existing || ((input.target===undefined || input.target===existing.target) &&
    (input.prompt===undefined || input.prompt===existing.brief)),409,'Create a new schedule to change the task or machine.')
  const brief=existing?.brief??input.prompt,target=existing?.target??input.target
  requireThat(typeof brief==='string' && brief.trim() && brief.length<=2000 &&
    !/^agent:/i.test(brief.trim()) && !brief.includes('\0'),400,'Enter up to 2,000 characters without the Agent prefix.')
  const template={mode:'agent',brief:brief.trim(),target,steps:[],agent}
  checkDestination(hub,owner,template)
  return template
}

export function checkAgentSchedule(hub,schedule){
  const {owner,template,needsConsent}=schedule
  const {agent}=configuration(hub,owner)
  requireThat(!needsConsent && !schedule.autoRun && JSON.stringify(template.agent)===JSON.stringify(agent),409,review)
  return checkDestination(hub,owner,template)
}

export function agentInFlight(hub,schedule){
  return hub.data.chatRuns?.find(row=>row.self===schedule.owner && row.scheduleId===schedule.id &&
    (row.state==='running'||row.state==='queued'))
}

export function recordAgentRun(hub,row){
  const schedule=hub.data.schedules.find(s=>s.id===row.scheduleId && s.owner===row.self)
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
}

export function scheduleTurn(hub,s,item){
  const {owner,template:{brief:text,target}}=s
  item.chatId=randomUUID()
  // ask stores the row before starting any work. The same save commits the
  // occurrence ID and the following due date. A restart won't replay it.
  hub.sessions.ask(owner,{agent:true,text,target,chatId:item.chatId,turnId:item.id},
    {id:s.id,name:s.name}).catch(()=>{
      // Validation or saturation before the chat was admitted. Fail closed
      // without an automatic replay, or a link to a nonexistent chat.
      if(!hub.data.schedules.includes(s) || !s.history.includes(item) ||
        hub.data.chatRuns.some(row=>row.self===owner && row.turnId===item.id)) return
      delete item.chatId
      item.result='Could not start. Check Agent and active chats.'
      if(s.lastGoalId===item.id) s.lastResult=item.result
      hub.save()
    }).catch(()=>console.error('Could not record a scheduled Agent turn.'))
}
