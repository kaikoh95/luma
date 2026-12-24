import {baseId} from './coordinator.js'
import {markLocalSchedule} from './local-work.js'
import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { requireThat } from './core.js'
import {checkPlan} from './destinations.js'
import {inFlight,activeRun,runDescription} from './run-history.js'
import {canAutomate} from './requests.js'
import {reviewedDraft} from './agent-drafts.js'
import {agentTemplate,checkAgentSchedule,agentInFlight,scheduleTurn,pauseForReview,reconcileAgentSchedules} from './agent-schedules.js'
import {table,keepAll,classicRun,cleanStep} from './automations-classic.js'
export {unattended} from './requests.js'

const iso=t=>new Date(t).toISOString()
const cadenceTypes=['once','interval','daily','weekdays','weekly']
const fromMs=(ms,zone)=>Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone)

// Calculate from the original calendar date and wall clock, never by adding a fixed
// number of milliseconds to yesterday's run. A missed interval gets a single catch-up.
export function nextTime(s,after) {
  const first=Date.parse(s.firstAt)
  // Keep a selected second occurrence on a weekday. Resolving that wall
  // clock again would choose the first occurrence and skip the entire day.
  if(after<first && (s.cadence!=='weekdays' || fromMs(first,s.timeZone).dayOfWeek<=5)) return s.firstAt
  if(s.cadence==='once') return ''
  if(s.cadence==='interval') {
    const period=s.minutes*60000
    return iso(first+(Math.floor((after-first)/period)+1)*period)
  }
  const base=fromMs(first,s.timeZone)
  const at=base.toPlainTime()
  let date=fromMs(Math.max(first,after),s.timeZone).toPlainDate()
  for(let n=0;n<=7;n++,date=date.add({days:1})) {
    if(s.cadence==='weekdays' && date.dayOfWeek>5) continue
    if(s.cadence==='weekly' && date.dayOfWeek!==base.dayOfWeek) continue
    const ms=date.toZonedDateTime({timeZone:s.timeZone,plainTime:at}).epochMilliseconds
    if(ms>=first && ms>after) return iso(ms)
  }
  throw new Error('No next date')
}
export class Schedules {
  constructor(hub,start=true){
    this.hub=hub
    // At v1 nothing of today's start runs (Contract 5.18, 8).
    if(start) reconcileAgentSchedules(hub)
  }
  handle(input,owner=baseId,now=Date.now()){
    const {op,id,goalId,firstAt,cadence,timeZone,minutes}=input
    this.hub.identity(owner)
    // The lists of luma.json, or copies of the new rows that are handed back whole at the end.
    const tg=table(this.hub,'goals',owner),ts=table(this.hub,'schedules',owner),goals=tg.rows,schedules=ts.rows
    const draft=reviewedDraft(this.hub,owner,input)
    const creating=op==='create' || op==='createAgent'
    const s=creating?null:schedules.find(s=>s.id===id && s.owner===owner)
    if(!creating) requireThat(s,404,'No such schedule.')
    const agent=op==='createAgent'||s?.template.mode==='agent'
    if(!agent) requireThat(!this.hub.agent?.canConfigure?.(owner),409,'Create an Agent schedule instead.')
    if(creating || op==='edit'){
      // A schedule keeps a snapshot even if its original goal was later removed.
      const goal=agent?agentTemplate(this.hub,owner,input,s?.template):
        s?s.template:goals.find(g=>g.id===goalId && (g.owner||baseId)===owner)
      requireThat(goal,404,'Goal not found.')
      if(!agent){
        requireThat(goal.mode!=='agent',400,'Schedule the Agent prompt directly.')
        if(!s) requireThat(['planned','review','complete'].includes(goal.state),409,'Finish or preview the goal first.')
        checkPlan(this.hub,owner,goal)
      }
      const eligible=!agent && canAutomate(this.hub,owner,goal)
      const autoRun=input.autoRun===undefined ? (s?s.autoRun===true:eligible) : input.autoRun
      requireThat(typeof autoRun==='boolean',400,'Choose whether actions should run automatically.')
      requireThat(typeof input.name==='string' && input.name.trim() && input.name.length<=60 && !/[\p{C}]/u.test(input.name),400,'Give your schedule a name of up to 60 characters.')
      requireThat(cadenceTypes.includes(cadence),400,'Choose a repeat frequency.')
      requireThat(typeof firstAt==='string' && /Z$/.test(firstAt) && Date.parse(firstAt)>now,400,'Choose a future date and time.')
      requireThat(cadence!=='interval'||(Number.isInteger(minutes) && minutes>=5 && minutes<=10080),400,'Repeat every 5 to 10,080 minutes.')
      requireThat(typeof timeZone==='string' && timeZone.length<=80 && /^[A-Za-z0-9_+/\-]+$/.test(timeZone),400,'Choose a valid time zone.')
      try {fromMs(Date.parse(firstAt),timeZone)} catch {requireThat(false,400,'Choose a valid time zone.')}
      requireThat(!autoRun || eligible,403,'Automatic execution requires eligible actions on your own devices.')
      const settings={name:input.name.trim(),firstAt:iso(Date.parse(firstAt)),cadence,timeZone,
        minutes:cadence==='interval'?minutes:0,autoRun:autoRun===true,status:s?.status==='paused'?'paused':'active'}
      settings.nextAt=nextTime(settings,now)
      if(agent) Object.assign(settings,{template:goal,needsConsent:false})
      if(s){
        // A rename keeps the original wall clock and any skipped slot. An
        // explicit timing change can put a skipped date back on the calendar.
        if(s.nextAt===settings.firstAt && s.cadence===cadence && s.minutes===settings.minutes && s.timeZone===timeZone)
          settings.firstAt=s.firstAt
        else delete s.skippedSlot
        Object.assign(s,settings)
        delete s.waitingForChat
      } else {
        requireThat(schedules.filter(s=>s.owner===owner).length<50,409,'Remove an old schedule first.')
        const origin=agent?{}:{goalId,template:{...(goal.chatId?{chatId:goal.chatId}:{}),brief:goal.brief,
          mode:goal.mode,target:goal.target,steps:goal.steps.map(cleanStep)}}
        schedules.unshift({id:randomUUID(),owner,...origin,...settings,lastAt:'',lastResult:'',lastGoalId:'',history:[]})
        // The draft and the new schedule commit together in the same save.
        if(draft) delete draft.timing
      }
      markLocalSchedule(this.hub,owner,s?.id??schedules[0].id)
    } else {
      if(op==='remove') schedules.splice(schedules.indexOf(s),1)
      else if(op==='skip'){
        // Compare both instants before mutating. An edit can keep the next
        // slot while changing the one that would replace it.
        const due=Date.parse(s.nextAt)
        const changed='The schedule changed. Review the next run before skipping.'
        requireThat(s.status==='active' && s.cadence!=='once' && cadenceTypes.includes(s.cadence) &&
          due>now && s.nextAt===input.expectedNextAt,409,changed)
        const following=nextTime(s,due)
        requireThat(following===input.expectedFollowingAt && Date.parse(following)>due,409,changed)
        s.skippedSlot=s.nextAt
        s.nextAt=following
      } else if(op==='pause' && s.status==='active') s.status='paused'
      else if(op==='resume' && s.status==='paused') {
        if(agent) checkAgentSchedule(this.hub,s)
        else checkPlan(this.hub,owner,s.template)
        // Consecutive skips need only one lower bound, even after restart.
        const next=nextTime(s,s.skippedSlot?Math.max(now,Date.parse(s.skippedSlot)):now)
        requireThat(next,409,owner===baseId?'This date has passed. Edit the start time or run it now.':'This one-time date has passed. Run it now or create a new schedule.')
        s.status='active'
        s.nextAt=next
      } else if(op==='run') {
        if(agent) checkAgentSchedule(this.hub,s)
        else checkPlan(this.hub,owner,s.template)
        this.startRun(s,now,false,tg)
      }
      else requireThat(false,409,'The schedule changed. Check its current state.')
    }
    if(s && s.status!=='active') delete s.waitingForChat
    return keepAll(this.hub,[tg,ts],()=>({ok:true}))
  }
  startRun(s,now,due,tg){
    const goals=tg.rows
    const trigger=due?{scheduledAt:s.nextAt}:{manual:true}
    const agent=s.template.mode==='agent'
    requireThat(!(agent?agentInFlight(this.hub,s):activeRun(goals,s.id)),409,'Finish or stop the current run first.')
    if(agent){
      requireThat(this.hub.sessions.hasCapacity(s.owner),429,'Wait for an active chat to finish and try again.')
      delete s.waitingForChat
    }
    const instance=classicRun(s,s.template,randomUUID(),iso(now))
    const next=due || s.cadence==='once'?nextTime(s,Math.max(now,Date.parse(s.firstAt))):s.nextAt
    s.nextAt=next
    if(!next) s.status='finished'
    s.lastGoalId=instance.id
    s.lastAt=instance.createdAt
    s.lastResult=agent?'Starting':runDescription(instance)
    s.history.unshift({id:instance.id,at:s.lastAt,result:s.lastResult,...trigger})
    s.history=s.history.slice(0,12)
    if(agent) return scheduleTurn(this.hub,s,s.history[0])
    goals.unshift(instance)
    const retained=new Set(s.history.map(h=>h.id))
    tg.rows=goals.filter(g=>g.scheduleId!==s.id || retained.has(g.id) || inFlight(g))
  }
  tick(now=Date.now()){
    // With the new rows the keeper is the only clock.
    if(this.hub.adapters?.workflows!==undefined) return
    let changed=false
    const {schedules,goals}=this.hub.data
    if(!schedules.length) return
    // Build one index for all retained results, including databases that
    // predate immediate receipt updates. Avoid rescanning goals per timer.
    const instances=new Map(),busy=new Map()
    for(const g of goals) if(g.scheduleId){
      instances.set(g.id,g)
      if(inFlight(g)) busy.set(g.scheduleId,g.id)
    }
    // Give the longest-waiting occurrence priority once a slot opens.
    // No sorting on the normal idle path.
    const byDue=(a,b)=>(Date.parse(a.nextAt)||Infinity)-(Date.parse(b.nextAt)||Infinity)
    const rows=schedules.some(s=>s.waitingForChat)?schedules.slice().sort(byDue):schedules
    for(const s of rows){
      for(const h of s.history){
        const run=instances.get(h.id)
        if(!run || run.owner!==s.owner || run.scheduleId!==s.id) continue
        const result=runDescription(run)
        if(h.result!==result){h.result=result;changed=true}
        if(h.id===s.lastGoalId && s.lastResult!==result){s.lastResult=result;changed=true}
      }
      if(s.status!=='active' || Date.parse(s.nextAt)>now) continue
      if(s.template.mode==='agent'){
        try{checkAgentSchedule(this.hub,s)}catch{
          pauseForReview(s)
          changed=true
          continue
        }
        const running=agentInFlight(this.hub,s)
        if(running) busy.set(s.id,running.turnId)
        else if(!this.hub.sessions.hasCapacity(s.owner)){
          if(!s.waitingForChat){s.waitingForChat=true;changed=true}
          continue
        }
      }
      if(busy.has(s.id)){
        // Record the first missed time in this batch without replaying it
        // or adding synthetic runs to the twelve-entry receipt history.
        const entry=s.history.find(h=>h.id===busy.get(s.id))
        if(entry) entry.skippedAt=s.nextAt
        s.nextAt=nextTime(s,now)
        if(!s.nextAt) s.status='finished'
        changed=true
        continue
      }
      this.startRun(s,now,true,table(this.hub,'goals'))
      changed=true
    }
    // The new run and following due time become durable together.
    if(changed) this.hub.save()
  }
}
