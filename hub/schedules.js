import {baseId} from './coordinator.js'
import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { requireThat } from './core.js'
import {checkPlan} from './destinations.js'

const iso=t=>new Date(t).toISOString()
const cadenceTypes=['once','interval','daily','weekdays','weekly']
const fromMs=(ms,zone)=>Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone)
export const unattended=new Set(['note','timer','launch','volume','window','maps','open_url','browse'])
const inFlight=g=>g && ['active','blocked'].includes(g.state)

// Calculate from the original calendar date and wall clock, never by adding a fixed
// number of milliseconds to yesterday's run. A missed interval gets a single catch-up.
export function nextTime(s,after) {
  const first=Date.parse(s.firstAt)
  if(after<first && s.cadence!=='weekdays') return s.firstAt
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
function cleanStep(s) {
  const {kind,title,text,action,value,target}=s
  return {kind,title,text,action,value,target,state:'queued',detail:''}
}
function runDescription(g) {
  if(g.state==='active') return 'Running · '+g.index+' of '+g.steps.length
  if(g.state==='blocked') return g.steps[g.index]?.detail||'Needs help'
  if(g.state==='cancelled') return 'Stopped'
  if(g.state==='review') return 'Ready for review'
  return 'Complete'
}
export class Schedules {
  constructor(hub){this.hub=hub}
  handle(input,owner=baseId,now=Date.now()){
    const {op,id,goalId,firstAt,cadence,timeZone,minutes}=input
    const {goals,schedules}=this.hub.data
    this.hub.identity(owner)
    const s=op==='create'?null:schedules.find(s=>s.id===id && s.owner===owner)
    if(op!=='create') requireThat(s,404,'No such schedule.')
    if(op==='create' || op==='edit'){
      if(s) requireThat(owner===baseId,403,'Edit schedules on the Mac.')
      // A schedule keeps a snapshot even if its original goal was later removed.
      const goal=s?s.template:goals.find(g=>g.id===goalId && (g.owner||baseId)===owner)
      requireThat(goal,404,'Goal not found.')
      if(!s) requireThat(['planned','review','complete'].includes(goal.state),409,'Finish or preview the goal first.')
      checkPlan(this.hub,owner,goal)
      const autoRun=input.autoRun===undefined ? s?.autoRun===true && s.status!=='finished' : input.autoRun
      requireThat(typeof input.name==='string' && input.name.trim() && input.name.length<=60 && !/[\p{C}]/u.test(input.name),400,'Give your schedule a name of up to 60 characters.')
      requireThat(cadenceTypes.includes(cadence),400,'Choose a repeat frequency.')
      requireThat(typeof firstAt==='string' && /Z$/.test(firstAt) && Date.parse(firstAt)>now,400,'Choose a future date and time.')
      requireThat(cadence!=='interval'||(Number.isInteger(minutes) && minutes>=5 && minutes<=10080),400,'Repeat every 5 to 10,080 minutes.')
      requireThat(typeof timeZone==='string' && timeZone.length<=80 && /^[A-Za-z0-9_+/\-]+$/.test(timeZone),400,'Choose a valid time zone.')
      try {fromMs(Date.parse(firstAt),timeZone)} catch {requireThat(false,400,'Choose a valid time zone.')}
      requireThat(!autoRun || (owner===baseId && goal.mode==='routine' && goal.steps.every(s=>
        s.kind==='wait' || (s.target||goal.target)===baseId && unattended.has(s.action))),403,'Automatic execution is available only for eligible actions on this Mac.')
      const settings={name:input.name.trim(),firstAt:iso(Date.parse(firstAt)),cadence,timeZone,
        minutes:cadence==='interval'?minutes:0,autoRun:autoRun===true,status:s?.status==='paused'?'paused':'active'}
      settings.nextAt=nextTime(settings,now)
      if(s){
        // Keep the original wall-clock anchor on a rename, including across DST shifts.
        if(s.nextAt===settings.firstAt && s.cadence===cadence && s.minutes===settings.minutes && s.timeZone===timeZone)
          settings.firstAt=s.firstAt
        Object.assign(s,settings)
      } else {
        requireThat(schedules.filter(s=>s.owner===owner).length<50,409,'Remove an old schedule first.')
        const template={...(goal.chatId?{chatId:goal.chatId}:{}),brief:goal.brief,mode:goal.mode,target:goal.target,steps:goal.steps.map(cleanStep)}
        schedules.unshift({id:randomUUID(),owner,goalId,template,...settings,lastAt:'',lastResult:'',lastGoalId:'',history:[]})
      }
    } else {
      if(op==='remove') schedules.splice(schedules.indexOf(s),1)
      else if(op==='pause' && s.status==='active') s.status='paused'
      else if(op==='resume' && s.status==='paused') {
        checkPlan(this.hub,owner,s.template)
        const next=nextTime(s,now)
        requireThat(next,409,owner===baseId?'This date has passed. Edit the start time or run it now.':'This one-time date has passed. Run it now or create a new schedule.')
        s.status='active'
        s.nextAt=next
      } else if(op==='run') {
        checkPlan(this.hub,owner,s.template)
        this.startRun(s,now,false)
      }
      else requireThat(false,409,'The schedule changed. Check its current state.')
    }
    this.hub.save()
    return {ok:true}
  }
  startRun(s,now,due){
    const {goals}=this.hub.data
    const previous=goals.find(g=>g.id===s.lastGoalId)
    requireThat(!inFlight(previous),409,'Finish or stop the current run first.')
    const instance={...s.template,steps:s.template.steps.map(cleanStep),owner:s.owner,id:randomUUID(),
      state:'active',index:0,createdAt:iso(now),scheduleId:s.id,scheduleName:s.name,autoRun:s.autoRun}
    const next=due || s.cadence==='once'?nextTime(s,Math.max(now,Date.parse(s.firstAt))):s.nextAt
    s.nextAt=next
    if(!next) s.status='finished'
    s.lastGoalId=instance.id
    s.lastAt=instance.createdAt
    s.lastResult=runDescription(instance)
    s.history.unshift({id:instance.id,at:s.lastAt,result:s.lastResult})
    s.history=s.history.slice(0,12)
    goals.unshift(instance)
    const retained=new Set(s.history.map(h=>h.id))
    this.hub.data.goals=goals.filter(g=>g.scheduleId!==s.id || retained.has(g.id) || inFlight(g))
  }
  tick(now=Date.now()){
    let changed=false
    for(const s of this.hub.data.schedules){
      const run=this.hub.data.goals.find(g=>g.id===s.lastGoalId)
      if(run && runDescription(run)!==s.lastResult) {
        s.lastResult=runDescription(run)
        s.history[0].result=s.lastResult
        changed=true
      }
      if(s.status!=='active' || Date.parse(s.nextAt)>now) continue
      if(inFlight(run)) {
        // A one-time manual run already consumed its original slot.
        if(s.cadence!=='once') s.nextAt=nextTime(s,now)
        changed=true
        continue
      }
      this.startRun(s,now,true)
      changed=true
    }
    // The new run and following due time become durable together.
    if(changed) this.hub.save()
  }
}
