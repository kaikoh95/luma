import {Temporal} from '@js-temporal/polyfill'
import {readTiming} from './requests.js'

// Recognize one complete timing clause at an edge. A match is only a proposal
// for review. Keep the actual task out of the timing parser (including notes
// with a second date in their payload).
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone
const days=['monday','tuesday','wednesday','thursday','friday','saturday','sunday']
const day='(?:'+days.join('|')+')'
const month='(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const ordinal=String.raw`\d{1,2}(?:st|nd|rd|th)?`
const calendar=String.raw`(?:\d{4}-\d{2}-\d{2}|(?:${month}\s+${ordinal}|${ordinal}\s+${month})(?:,?\s+\d{4})?)`
const repeat=String.raw`(?:(?:every|each)\s+(?:day|weekday|week|${day}|morning|afternoon|evening|night)|daily|weekdays|weekly(?:\s+on\s+${day})?|${day}s)`
const ones='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const tens='twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const quantity=String.raw`(?:\d+|${ones.join('|')}|(?:${tens.join('|')})(?:[- ](?:${ones.slice(1,10).join('|')}))?)`
function amount(n){
  if(!n || n==='a' || n==='an') return 1
  if(/^\d+$/.test(n)) return Number(n)
  const [a,b]=n.split(/[- ]/)
  if(ones.includes(a)) return ones.indexOf(a)
  return 10*(2+tens.indexOf(a))+(b?ones.indexOf(b):0)
}
const date=String.raw`(?:(?:on\s+)?(?:${repeat}|(?:today|tomorrow)(?:\s+(?:morning|afternoon|evening|night))?|(?:next\s+)?${day}|${calendar})|in\s+(?:${quantity}|a)\s+days?)`
const time=String.raw`(?:(?:at\s+)?(?:noon|midnight|\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?|\d{1,2}:\d{2})|at\s+\d{1,2})(?!:\d)`
const duration=String.raw`(?:hourly|(?:every|each|in)\s+(?:half an hour|(?:(?:${quantity}|an?)\s*)?(?:min(?:ute)?s?|h(?:ou)?rs?|[mh])))`
const space=String.raw`(?:\s+|,\s*)`
const clause=String.raw`(?:${date}(?:${space}${time})?|${time}(?:${space}${date})?|${duration})`
const tz=String.raw`(?:UTC|[A-Z]+(?:\/[A-Z_+0-9-]+)+)`
const edge=String.raw`(${clause})(?:\s+(?:in\s+)?(${tz}))?`
const leading=new RegExp(String.raw`^${edge}(?=$|[\s,:;.!]|[–—])`,'i')
const trailing=new RegExp(String.raw`(?:^|,\s*|\s+)(?:for\s+)?${edge}[.!]?$`,'i')
const firstClock=new RegExp('^('+time+')(?=$| )','i')
const lastClock=new RegExp('(?:^| )('+time+')$','i')
const interval=new RegExp('^'+duration+'$','i')
const weekday=new RegExp('^'+day+'$')
const frequency=new RegExp('^'+repeat+'$')
const literal=/^(?:on (?:my |the )?[^,\n]{1,60},\s*)?(?:(?:(?:take|make|save|add|write|create) (?:a )?(?:quick )?)?note|copy|clipboard|(?:set |start |create )?(?:an? )?(?:\d+[- ](?:second|minute|hour)s? )?timer)\b/i
const quoted=/"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'[^']*'(?!\w)/g
const question=/^(?:who|what|whose|which|when|why|where|how|is|are|did|do|does|should|could|can|would|will|am|i|my|we|you|they|he|she|it|explain|describe|translate|define|tell me (?:how|why|what)|show me how|(?:write|draft|create) .{0,60}\b(?:about|explaining|set in|showing how))\b/i
// Fallbacks describe timing, never a generic number or the word "every".
// "Read every 4th line" and "summarize monthly expenses" remain ordinary chat.
const unit=String.raw`(?:seconds?|minutes?|hours?|days?|weeks?|weekdays?|weekends?|months?|quarters?|years?|${day}s?)`
const repeatCue=new RegExp(String.raw`\b(?:every|each)\s+(?:(?:\d+(?:\.\d+|st|nd|rd|th)?|[a-z-]+)\s+)?${unit}\b`,'i')
// Guard malformed durations independently from supported numeric forms.
// A compound delay must never degrade into an immediate device request.
const delayCue=new RegExp(String.raw`\b(?:in|every|each|after)\s+(?:${quantity}|an?|half|several|few|some|couple|quarter|\d+[./]\d+)(?:[ -]+(?:and|a|an|half|hundred|thousand|quarter|few|couple|of|dozen|or|to|${quantity})){0,6}\s*(?:${unit}|mins?|hrs?|secs?|[smhd])\b`,'i')
const lateCommand=/^(?:open|launch|play|send|run|start|set|turn|check|remind|visit|close|mute|notify|call|email|wake|log|post|change|move)\b[^\n]*\b(?:later(?: today)?|tonight|(?:in|after) an? (?:moment|bit|while)|(?:in|after) [a-z-]+ (?:minutes?|hours?|seconds?))[.!]?$/i
const wordClock=new RegExp(String.raw`\bat\s+(?:(?:a )?(?:half|quarter) (?:past|to)\b|(?:${ones.slice(1,13).join('|')})(?:$|[,;:]|\s+(?:am|pm|o['’]?clock)\b))`,'i')
const unsupported=/^(?:monthly|yearly|annually|biweekly|fortnightly|weekends)\b|\b(?:monthly|yearly|annually|biweekly|fortnightly|weekends)(?:$| at\b)|\b(?:in \d+(?:\.\d+)? (?:seconds?|weeks?|months?|years?)|(?:next|this) (?:month|week|weekend)|(?:first|last) \w+ of (?:the|each|every) month)\b/i
const strayClock=/\b(?:at\s+(?:\d{1,2}(?:[ap]\.?m)?\b(?!%)|noon|midnight|sunrise|sunset)|(?:today|tomorrow) at\b|in \d+ (?:minutes?|hours?|days?)\b)|\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?\s+[A-Z]{2,4}$/i
const extraDate=/\b(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{4}-\d{1,2}-\d{1,2})\b|\b(?:tomorrow|today|someday|later|hourly|weekly|daily|weekdays|at|on|every(?: (?:other|\d+(?:st|nd|rd|th)))?|each|and|or|until|except|starting|from)$/i
const badStart=new RegExp(String.raw`^(?:${day}|at|every|each|tomorrow|today|on (?:weekdays?|weekends?|${day})|and|or|until|except|starting|from|to|pst|pdt|est|edt|cst|cdt|mst|mdt|gmt|utc|ist|cet|sgt)\b`,'i')
const invalid=()=>({error:'Choose one start date and time. Repeat daily, on weekdays, weekly or at a regular interval.'})
const missing=()=>({error:'What should Agent do at that time?'})
const past=()=>({error:'That time has passed. Please choose a future time.'})

function oneDay(when,hour,base,now,timeZone){
  const today=base.toPlainDate()
  let date
  if(weekday.test(when.replace(/^next /,''))){
    const n=days.indexOf(when.replace(/^next /,''))+1
    const ahead=(n-today.dayOfWeek+7)%7
    const next=when.startsWith('next ') || (hour && Temporal.PlainTime.compare(hour,base.toPlainTime())<=0)
    date=today.add({days:ahead || (next?7:0)})
  }else if(when.startsWith('in ')){
    const count=amount(when.slice(3,when.lastIndexOf(' ')))
    if(count<1) return invalid()
    date=today.add({days:count})
  }else if(/^\d{4}-/.test(when)) date=Temporal.PlainDate.from(when)
  else {
    const [a,b,y]=when.split(' ')
    const name=/^\d/.test(a)?b:a
    const m='jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(name.slice(0,3))+1
    const d=parseInt(name===a?b:a,10)
    let year=y?Number(y):today.year
    if(!y && (m<today.month || (m===today.month && d<today.day))) year++
    date=Temporal.PlainDate.from({year,month:m,day:d},{overflow:'reject'})
  }
  if(Temporal.PlainDate.compare(date,today)<0) return past()
  const once={cadence:'once',minutes:0,timeZone}
  if(!hour) return {...once,needsTime:true,date:date.toString()}
  const instant=date.toZonedDateTime({timeZone,plainTime:hour})
  if(!instant.toPlainDate().equals(date) || !instant.toPlainTime().equals(hour))
    return {error:'That time does not exist on this date in your time zone.'}
  if(instant.epochMilliseconds<=now) return past()
  return {...once,firstAt:new Date(instant.epochMilliseconds).toISOString()}
}

function resolve(expression,now,timeZone){
  const value=expression.toLowerCase().replace(/,\s*|\s+/g,' ').replaceAll('.','')
  // Use an inert sentinel so readTiming has exactly one unambiguous clause.
  const read=phrase=>readTiming(phrase+' task',now,timeZone)
  if(interval.test(value)){
    if(value==='hourly') return read('every 1 hour')
    if(value.endsWith('half an hour')) return read(value.startsWith('in ')?'in 30 minutes':'every 30 minutes')
    const [,prefix,n,unit]=/^(every|each|in) (.*?)(min(?:ute)?s?|h(?:ou)?rs?|[mh])$/.exec(value)
    return read((prefix==='in'?'in':'every')+' '+amount(n.trim())+' '+(unit.startsWith('h')?'hours':'minutes'))
  }
  const match=firstClock.exec(value)||lastClock.exec(value)
  let at=match?.[1]||''
  let when=(match?value.replace(match[0],'').trim():value).replace(/^on /,'').replace(/^each /,'every ')
  let hour
  if(at){
    at=at.replace(/^at /,'').replace('noon','12:00').replace('midnight','00:00')
    const [,h,m,ampm]=/^(\d+)(?::(\d+))? *(am|pm)?$/.exec(at)
    if(+h>23 || Number(m||0)>59 || (ampm && (+h<1 || +h>12))) return {error:'Choose a valid time, such as 9:30 AM or 17:00.'}
    hour=Temporal.PlainTime.from({hour:ampm?+h%12+(ampm==='pm'?12:0):+h,minute:Number(m||0)})
  }
  if(/\b(?:morning|afternoon|evening|night)$/.test(when)){
    if(hour && (when.endsWith('morning')?hour.hour>=12:hour.hour<12)) return invalid()
    when=when.replace(/ (?:morning|afternoon|evening|night)$/,'').replace(/^every$/,'daily')
  }
  if(when && !frequency.test(when) && !['today','tomorrow'].includes(when))
    return oneDay(when,hour,Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone),now,timeZone)
  if(when.startsWith('weekly on ')) when=when.replace('weekly on ','every ')
  if(when.endsWith('s') && weekday.test(when.slice(0,-1))) when='every '+when.slice(0,-1)
  return read([when,hour && 'at '+hour.toString({smallestUnit:'minute'})].filter(Boolean).join(' '))
}

function proposal(match,message,now,timeZone){
  if(match?.[2]) timeZone=match[2]
  if(typeof timeZone!=='string' || !/^[A-Za-z0-9_+/-]{1,80}$/.test(timeZone)) return {error:'Choose a valid time zone.'}
  try{
    const preset=resolve(match?.[1]||'today',now,timeZone)
    if(!preset || preset.error) return preset||invalid()
    return {...preset,message}
  }catch{return {error:'Choose a valid calendar date, time and time zone.'}}
}

// Only a destination after a nonempty payload separates copied content
// from timing. Preserve source offsets even when the payload is quoted.
function clipboardTiming(task,prefix,now,timeZone){
  const body=task.slice(prefix.length).replace(quoted,s=>'_'.repeat(s.length))
  const destination=[...body.matchAll(/\s+to\s+(?:the\s+)?clipboard\b/gi)].at(-1)
  if(!destination || !body.slice(0,destination.index).replace(/^[\s:]+/,'')) return
  const cut=destination.index+destination[0].length
  const rest=body.slice(cut).replace(/^[\s,:;–—]+/,'')
  if(!rest) return
  const match=trailing.exec(rest)
  if(match?.index===0) return proposal(match,task.slice(0,prefix.length+cut),now,timeZone)
  if(match || /^(?:at|in|every|each|after|on|later|tonight|tomorrow|daily|weekly|monthly|hourly|weekends?)\b/i.test(rest) ||
     repeatCue.test(rest) || delayCue.test(rest) || unsupported.test(rest)) return invalid()
}

export function agentTiming(text,now=Date.now(),timeZone=zone){
  if(typeof text!=='string') return
  const original=text.trim().replace(/^(?:(?:hey |hi )?luma[,!]?\s+)?(?:please\s+)?/i,'')
  const request=original.replace(/^(?:can|could|would|will) you (?:please )?/i,'')
    .replace(/^(?:create|set up) (?:an? )?schedule\b/i,'Schedule')
  const explicit=/^schedule\b/i.test(request)
  const reminder=/^remind me\b/i.test(request)
  const payload=literal.exec(request)?.[0]
  if(!explicit && (question.test(request) ||
     (request===original && !reminder && !payload && request.endsWith('?')))) return
  let task=request.replace(/[?]$/,'').replace(/^(?:schedule\b\s*:?\s*(?:(?:an? |the )?(?:agent )?task to |please )?|remind me\b\s*(?:to )?)/i,'')
  if(explicit) task=task.replace(/^(?:this\s*:\s*|for\s+)/i,'')
    .replace(/^this (?=every |each |daily |weekly |tomorrow |at |in \d)/i,'')
    .replace(/^an? (?=daily |weekly |hourly )/i,'')
  if(payload && /\bnote$/i.test(payload)) return
  if(payload && /\b(?:copy|clipboard)$/i.test(payload)) return clipboardTiming(task,payload,now,timeZone)
  const start=leading.exec(task)
  const end=start?null:trailing.exec(task)
  const match=start||end
  let message=start?task.slice(start[0].length).replace(/^[\s,:;–—]+/,'').replace(/^(?:please|to)\s+/i,''):
    end?task.slice(0,end.index).replace(/[\s,]+$/,''):task
  if(!explicit && !reminder && end && (
      /\b(?:from|since|through|before|after|of|due|by|called|about)$/i.test(message) ||
      /^(?:show|list|find|check|get|plan|make|write|draft|create)\b.*\b(?:events|schedule|calendar|meetings|appointments|plans?|itinerary|forecast|weather|tasks|reminders)\b/i.test(message) &&
      !repeatCue.test(end[1]) && !/\b(?:daily|weekly|weekdays|hourly)\b/i.test(end[1]))) return
  // A timer's own countdown stays a direct request. A separate timing
  // clause such as “timer for 25 minutes every weekday” is a schedule.
  if(payload && end && /^(?:(?:set|start|create) )?(?:an? )?timer$/i.test(message))
    return /^in /i.test(end[1])?undefined:invalid()
  const outside=message.replace(quoted,'')
  const extra=repeatCue.test(outside)||delayCue.test(outside)||unsupported.test(outside)||
    strayClock.test(outside)||wordClock.test(outside)||lateCommand.test(outside)
  if(!explicit && !match) return extra?invalid():undefined
  if(!message || /^[.!]+$/.test(message)) return missing()
  if(explicit && !match && /\b(?:tonight|later|monthly|yearly|quarterly|annually|biweekly|fortnightly|every|each|at|cron|weekends?)\b/i.test(message))
    return invalid()
  if(start && /^\d+(?:\s*(?:h|m|minutes?|hours?)\b|:)/i.test(message)) return invalid()
  if(!(start && literal.test(message)) && (extra || badStart.test(message) ||
      (extraDate.test(outside) && !(start && /\b(?:for|weather) (?:tomorrow|today)$/i.test(message))))) return invalid()
  if(reminder) message='Remind me to '+message
  return proposal(match,message,now,timeZone)
}
