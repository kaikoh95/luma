import { Temporal } from '@js-temporal/polyfill'
import {plan,validate} from './planner.js'
import {directSite} from './navigation.js'

// Unattended routines use a narrower action set than a single explicit request.
// In particular, no scheduled clipboard writes or arbitrary Apple Shortcuts.
export const unattended=new Set(['note','timer','launch','volume','window','maps','open_url','browse'])

export function eligible(device,proposal,direct=false){
  if(!device || device.shared!==false || device.platform==='web' || !proposal) return false
  const {action,value}=proposal
  if(!unattended.has(action) && !(direct && ['clipboard','reminder','ask_ai'].includes(action))) return false
  const checked=validate(action,value,device)
  return checked.action===action && checked.value===value
}

export function matchesIntent(message,proposal,device,devices){
  const typed=plan(message,device,devices)
  if(typed?.action) return typed.action===proposal.action && typed.value===proposal.value
  return ['open_url','browse'].includes(proposal.action) && directSite(message,proposal,device)
}

export function canAutomate(hub,owner,goal){
  return goal.mode==='routine' && goal.steps.every(step=>{
    if(step.kind==='wait') return true
    if(step.kind!=='action') return false
    const device=hub.device(step.target||goal.target,owner)
    return eligible(device,step) && matchesIntent(step.text,step,device,hub.devices(owner))
  })
}

// Recognize explicit calendar phrases at the edges of a request. The user's
// time zone, exact action list and choice of automation are confirmed in the UI.
const days=['monday','tuesday','wednesday','thursday','friday','saturday','sunday']
const clock=String.raw`(?:[01]?\d|2[0-3])(?::[0-5]\d)?(?:\s*(?:am|pm))?`
const week='(?:'+days.join('|')+')'
const repeat=`(?:every (?:day|weekday|week|${week})|daily|weekdays|weekly|today|tomorrow)`
const phrase=String.raw`(?:${repeat}\s+at\s+${clock}|at\s+${clock}(?:\s+${repeat})?|(?:every|in)\s+(?:\d+\s+)?(?:minutes?|hours?)|${repeat})`
const leading=new RegExp(String.raw`^(${phrase})(?:\s*[,:]\s*|\s+)(.+)$`,'i')
const trailing=new RegExp(String.raw`^(.+?)\s*,?\s+(${phrase})[.!]?$`,'i')
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone
export function readTiming(text,now=Date.now(),timeZone=zone){
  const clean=text.trim().replace(/^(?:please\s+)?(?:schedule\s*:?\s*)?(?:please\s+)?/i,'')
  const a=leading.exec(clean)
  const b=a?null:trailing.exec(clean)
  if(!a && !b) return
  const expression=(a?.[1]||b[2]).toLowerCase()
  const message=(a?.[2]||b[1]).trim().replace(/,\s*$/,'')
  if(!message) return
  const base=Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone)
  const interval=/^(every|in)\s+(?:(\d+)\s+)?(minute|hour)/.exec(expression)
  const preset={message,cadence:'once',minutes:0,timeZone}
  if(interval) {
    const minutes=Number(interval[2]||1)*(interval[3]==='hour'?60:1)
    if(interval[1]==='every') preset.cadence='interval'
    if(minutes<(preset.cadence==='interval'?5:1)||minutes>10080)
      return {error:'Choose a delay of 1 to 10,080 minutes. Repeating intervals start at five minutes.'}
    return {...preset,minutes,firstAt:new Date(Math.ceil(now/60000)*60000+minutes*60000).toISOString()}
  }
  const weekday=days.findIndex(d=>expression.includes(d))+1
  if(weekday || /\bweek(?:ly)?\b/.test(expression)) preset.cadence='weekly'
  else if(expression.includes('weekday')) preset.cadence='weekdays'
  else if(/daily|every day/.test(expression)) preset.cadence='daily'
  const match=/at\s+(\d+)(?::(\d+))?\s*(am|pm)?/.exec(expression)
  let hour=Number(match?.[1]||0)
  const minute=Number(match?.[2]||0)
  if(match?.[3]){
    if(hour<1||hour>12) return {error:'Please use a 12-hour time with AM or PM.'}
    hour=hour%12+(match[3]==='pm'?12:0)
  }
  let date=base.toPlainDate()
  if(expression.includes('tomorrow')) date=date.add({days:1})
  if(!match) return {...preset,needsTime:true,day:weekday||undefined,date:date.toString()}
  const at=day=>day.toZonedDateTime({timeZone,plainTime:{hour,minute}})
  if(expression.includes('today') && at(date).epochMilliseconds<=now) return {error:'That time has passed. Please choose a future time.'}
  for(let n=0;n<=7;n++,date=date.add({days:1})){
    if(weekday && date.dayOfWeek!==weekday || preset.cadence==='weekdays' && date.dayOfWeek>5) continue
    const z=at(date)
    if(z.epochMilliseconds>now){
      if(z.hour!==hour || z.minute!==minute) return {error:'That time does not exist on this date in your time zone.'}
      return {...preset,firstAt:new Date(z.epochMilliseconds).toISOString()}
    }
  }
  return {error:'Choose another starting day.'}
}

export function separateSteps(message) {
  // Preserve free-form note and clipboard payloads. A browser and its
  // destination are also a single operation, even with a connecting "and".
  if(/^(?:note|copy|clipboard|remind me to|save a note|write a note)\b/i.test(message)) return [message]
  return message.split(/(?:,\s*|\s+)(?:(?:and\s+)?then\s+|and\s+)(?=(?:on (?:my |the )?[^,\n]{1,60},\s*|(?:open|launch|set|start|note|save|tile|move|mute|copy|map|wait|pause|run shortcut|remind)\b))/i)
}

export function replayCommand({action,value}) {
  if(action==='browse') {
    const {browser,url}=JSON.parse(value)
    return 'Open '+browser+' and go to '+url
  }
  const formats={open_url:'Open ',launch:'Open ',note:'Note ',timer:'Timer ',clipboard:'Copy ',maps:'Map ',volume:'Set volume to ',
    shortcut:'Run shortcut ',window:'Tile window ',reminder:'Remind me to ',ask_ai:'Ask device AI '}
  if(!Object.hasOwn(formats,action)) return ''
  return formats[action]+value+(action==='volume'?'%':action==='timer'?' seconds':'')
}
