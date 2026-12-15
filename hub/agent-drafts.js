// A draft is only an offer to review a schedule. Neither a human's chat
// message nor a model reply is consent to run the task.
import {Problem,requireThat} from './core.js'
import {agentTiming} from './agent-timing.js'
import {routeCommand} from './planner.js'
import {checkDestination} from './agent-schedules.js'

export function scheduleDraft(hub,self,text,requestedTarget,settings){
  const devices=hub.devices(self)
  const route=routeCommand(text,devices,requestedTarget)
  // An explicit machine can surround a timing clause or sit inside it.
  // Preserve a leading date like “On Saturday” unless a real device matched.
  const outer=!route.error && route.message!==text?route:null
  const request=agentTiming(outer?.message||text)
  if(!request) return
  const engine={type:'command',name:'Schedule draft'}
  const reject=reply=>({reply,failed:true,job:null,engine})
  if(request.error) return reject(request.error)
  const {message,...timing}=request
  const task=routeCommand(message,devices,outer?.selected||requestedTarget)
  if(task.error) return reject(task.error)
  if(outer && task.selected!==outer.selected) return reject('Choose one machine to run this schedule.')
  if(!settings.canSchedule)
    return reject('No task ran. To schedule this, open Schedules on the coordinator or in your linked owner workspace.')
  return makeDraft(hub,self,task.message.trim(),task.selected,timing,engine,reject)
}

// Scheduling is a possible first reply to the owner, not a capability to
// create a schedule. Parse only a timing phrase, never a model-supplied
// machine, recurrence object, consent flag or executable action.
export const draftReply='If the user asks for a task to run later or repeatedly, do not run it now. Instead of finish you may return the final reply "scheduleDraft" in the tool field with input {brief,when}. Give the task and a timing phrase such as "every Monday at 9am UTC", or "" if unspecified. This only offers a draft for review.'

export function proposedDraft(hub,self,input,target,engine){
  const reject=reply=>({reply,failed:true,job:null,engine})
  const {brief,when=''}=input
  if(Object.keys(input).some(k=>k!=='brief' && k!=='when') ||
     typeof brief!=='string' || typeof when!=='string' || when.length>120 || /[\p{C}]/u.test(when))
    return reject('No schedule was created. Describe the task and when to run it.')
  const marker='review the task'
  const phrase=when.trim()
  const preset=agentTiming('Schedule '+(phrase?phrase+', ':'')+marker)
  if(preset?.message!==marker)
    return reject('I could not verify the proposed time. Include a time and repeat pattern in your request.')
  const {message,...timing}=preset
  return makeDraft(hub,self,brief.trim(),target,timing,engine,reject)
}

function makeDraft(hub,self,brief,target,timing,engine,reject){
  if(!brief || brief.length>2000 || /^agent:/i.test(brief) || brief.includes('\0'))
    return reject('Describe one task in up to 2,000 characters without the Agent prefix.')
  let device
  try{device=checkDestination(hub,self,{target,brief})}
  catch(error){if(error instanceof Problem) return reject(error.message);throw error}
  const when=timing.needsTime?'Choose a start time and review the schedule':'Review the time and repeat settings'
  const intro=engine.type==='model'?'Suggested schedule for ':'Schedule draft for '
  return {reply:intro+device.name+'. '+when+' before saving. Nothing has run or been scheduled.',
    timing:{...timing,mode:'agent',brief,target},job:null,engine}
}

// Only the latest completed turn of the exact sender may be used. The
// existing createAgent operation still validates the edited task, target,
// cadence, consent, and current provider before consuming a draft.
export function currentDraft(hub,row){
  if(!row?.agent || row.state!=='complete' || row.timing?.mode!=='agent' || row.scheduleId) return false
  if(hub.data.chatRuns.find(r=>r.self===row.self && r.account===row.account && r.chatId===row.chatId)!==row) return false
  try{
    const agent=hub.agent.state(row.self)
    if(!agent?.enabled || !agent.canSchedule) return false
    const target=hub.device(row.timing.target,row.self)
    return !target.shared && target.platform!=='web' && target.accountId===row.account
  }catch{return false}
}

export function reviewedDraft(hub,self,input){
  const {draft}=input
  if(draft===undefined) return
  requireThat(input.op==='createAgent' && draft && typeof draft.chatId==='string' && typeof draft.turnId==='string' &&
    Object.keys(draft).length===2,400,'Choose a schedule draft from this chat.')
  const row=hub.data.chatRuns.find(r=>r.self===self && r.account===hub.identity(self).id &&
    r.chatId===draft.chatId && r.turnId===draft.turnId)
  requireThat(currentDraft(hub,row) && row.timing.target===input.target,409,
    'This draft is no longer available for that machine. Check Schedules before trying again.')
  return row
}
