import assert from 'node:assert/strict'
import {test} from 'node:test'
import {agentTiming} from '../hub/agent-timing.js'
import {readTiming} from '../hub/requests.js'

const now=Date.parse('2026-12-11T08:30:00Z') // Friday, 16:30 in Singapore.
const zone='Asia/Singapore'
const parse=(text,timeZone=zone)=>agentTiming(text,now,timeZone)
function error(text){
  const result=parse(text)
  assert.ok(result?.error,text)
  assert.deepEqual(Object.keys(result),['error'])
}

test('supported timing keeps the established cadence, wall clock and delay rules',()=>{
  for(const text of [
    'Every weekday at 9am, open Calendar','Schedule Open Calendar every Friday at 9:30 pm',
    'At 9 pm every day launch Calendar','Tomorrow at 12 am open Calendar',
    'Schedule every 45 minutes note break','In 2 hours open Calendar','Every Tuesday open Calendar',
    'Open Calendar tomorrow','Run a check every weekday','Schedule daily at 19:00, check resources'
  ]) assert.deepEqual(parse(text),readTiming(text,now,zone),text)
})

test('prefixes, clock-first, polite requests and suffixes keep the task text',()=>{
  const weekly={message:'Check News',cadence:'weekly',minutes:0,timeZone:zone,firstAt:'2026-12-18T01:15:00.000Z'}
  for(const text of [
    'Schedule Check News every Friday at 9:15am','9:15 a.m. every Friday, Check News',
    'Weekly on Friday at 09:15: Check News','At 09:15 on Fridays, Check News',
    'Could you please schedule an Agent task to Check News each Friday at 9:15 AM?',
    'Please schedule this every Friday at 9:15am: Check News',
    'Set up a schedule for every Friday at 9:15 AM — Check News'
  ]) assert.deepEqual(parse(text),weekly,text)
  assert.equal(parse('Every weekday at 9am, Write a report\nand summarize it').message,'Write a report\nand summarize it')
  assert.equal(parse('Every morning at 8am, prepare a briefing').cadence,'daily')
  assert.equal(parse('At 9 AM, check events for tomorrow').message,'check events for tomorrow')
})

test('a review draft with no clock asks for a time and never starts a task',()=>{
  const once={message:'a summary',cadence:'once',minutes:0,timeZone:zone,needsTime:true,date:'2026-12-11'}
  assert.deepEqual(parse('Schedule a summary'),{...once,day:undefined})
  assert.deepEqual(parse('Schedule a summary for tomorrow'),{...once,date:'2026-12-12',day:undefined})
  assert.deepEqual(parse('Schedule a summary on December 31, 2026'),{...once,date:'2026-12-31'})
  const reminder=parse('Remind me every day to stretch')
  assert.deepEqual(reminder,{...once,day:undefined,message:'Remind me to stretch',cadence:'daily'})
  assert.equal(parse('Remind me tomorrow at 9 am to call Mom').message,'Remind me to call Mom')
  assert.equal(parse('Remind me to call Mom every Monday').day,1)
  assert.equal(parse('Remind me every night to lock up').cadence,'daily')
  assert.equal(parse('Schedule a daily briefing').cadence,'daily')
  assert.equal(parse('Schedule a daily briefing').firstAt,undefined)
})

test('intervals use elapsed time, including rounding and configured limits',()=>{
  for(const [phrase,minutes] of [['every 5m',5],['each 10 mins',10],['hourly',60],['every hour',60],
      ['every 2 hrs',120],['every 168 hours',10080]]){
    const parsed=parse(phrase+', run a report')
    assert.equal(parsed?.cadence,'interval',phrase)
    assert.equal(parsed.minutes,minutes)
    assert.equal(Date.parse(parsed.firstAt),now+minutes*60000)
  }
  const later=agentTiming('Remind me in an hour to call Sam',now+14500,zone)
  assert.equal(later.cadence,'once')
  assert.equal(later.firstAt,'2026-12-11T09:31:00.000Z')
  assert.equal(later.message,'Remind me to call Sam')
  assert.equal(parse('Remind me in half an hour to call Sam').minutes,30)
  for(const text of ['In 0 minutes, open Calendar','Open Calendar every 4 minutes',
      'Schedule every 169 hours, check alerts','Open Calendar in 10081 minutes']) error(text)
})

test('worded delays and intervals cannot silently turn into an immediate action',()=>{
  const names='one two three four five six seven eight nine ten eleven twelve'.split(' ')
  for(const [index,name] of names.entries()){
    const count=index+1
    const once=parse('Open Calendar in '+name+(count===1?' minute':' minutes'))
    assert.deepEqual(once,{message:'Open Calendar',timeZone:zone,cadence:'once',minutes:count,
      firstAt:new Date(now+count*60000).toISOString()})
    const repeat=parse('Every '+name+(count===1?' hour':' hours')+', check services')
    assert.equal(repeat.cadence,'interval')
    assert.equal(repeat.minutes,60*count)
  }
  assert.equal(parse('Play music in two hours').firstAt,'2026-12-11T10:30:00.000Z')
  assert.equal(parse('Schedule a report every two hours').minutes,120)
  assert.equal(parse('Remind me in TWENTY minutes to call Mom').minutes,20)
  assert.equal(parse('In twenty five minutes, write an update').minutes,25)
  assert.equal(parse('Run a check every ninety-nine minutes').minutes,99)
  assert.equal(parse('In two days at noon, send an update').firstAt,'2026-12-13T04:00:00.000Z')
  for(const text of ['Open Calendar in zero minutes','Open Calendar every four minutes','Play music in thirty seconds',
    'Play music in a few minutes','Open Calendar in one week','In three and a half hours, play music',
    'Play music after an hour','Run a report in one hundred minutes','Open Calendar in one hour and ten minutes',
    'Open Calendar at half past nine','Open Calendar at six pm','Play music later','Play music in a moment']) error(text)
  for(const text of ['Copy Open Calendar in one minute','Note Play music in two hours','Set a timer for ten minutes',
    'Explain how to do this in ten minutes','Can I finish this in one hour?','Summarize this in one sentence',
    'Check the logs from the past twenty minutes']) assert.equal(parse(text),undefined,text)
})

test('explicit dates and named weekdays stay once, preserving requested zones and DST gaps',()=>{
  const once={message:'Run report',minutes:0,cadence:'once',timeZone:zone,firstAt:'2027-01-05T04:00:00.000Z'}
  for(const text of ['On 2027-01-05 at noon, Run report','Run report on 5 January 2027 at 12 PM',
    'Schedule Run report for January 5th at 12:00','At noon on Jan 5, 2027, Run report'])
    assert.deepEqual(parse(text),once,text)
  assert.equal(parse('Run report on Monday at 9am').firstAt,'2026-12-14T01:00:00.000Z')
  assert.equal(parse('On Friday at 9am, Run report').firstAt,'2026-12-18T01:00:00.000Z')
  assert.equal(parse('Next Friday at 9pm, Run report').firstAt,'2026-12-18T13:00:00.000Z')
  assert.equal(parse('Run report tomorrow at midnight UTC').firstAt,'2026-12-12T00:00:00.000Z')
  const dst='America/New_York'
  assert.equal(parse('Run report on 2027-03-14 at 3:15am '+dst).firstAt,'2027-03-14T07:15:00.000Z')
  assert.equal(parse('On November 7, 2027 at 1:30am, Run report',dst).firstAt,'2027-11-07T05:30:00.000Z')
  assert.match(parse('On March 14, 2027 at 2:30am, Run report',dst).error,/does not exist/)
  assert.ok(agentTiming('Tomorrow at 02:30, check alerts',Date.parse('2027-03-13T18:00:00Z'),dst).error)
  assert.equal(agentTiming('In 2 hours, check alerts',Date.parse('2027-03-14T06:00:00Z'),dst).firstAt,'2027-03-14T08:00:00.000Z')
  for(const text of ['On 2027-02-29 at noon, open Calendar','Open Calendar on 2025-12-15',
    'Open Calendar on February 30 at noon','Today at 8 am open Calendar','At noon Unknown/Location, open Calendar']) error(text)
  assert.ok(parse('Tomorrow at 09:00 run report','Invalid/Zone').error)
})

test('questions, explanations, timers, literal text and ordinary requests stay in chat',()=>{
  for(const text of [
    'Note call Jamie every day at 9','Copy to clipboard: every Friday at 8am',
    'Write a note about the team tomorrow','On my Mac, Copy Call me at 10:00',
    'Set a timer for 5 minutes','Please start a 10-minute timer','Timer 3 hours',
    'Explain how to schedule tasks every weekday at 9am','What happens tomorrow at noon?',
    'Can you explain what every Friday at 9 means?','Should I do this every morning?',
    'Write a poem about every day','Read the report from 2026-12-01','Show my schedule tomorrow',
    'Write the text “every day at 9am” to a file','Draft an email explaining how to run a task every morning',
    'List meetings on Monday','Make a plan for tomorrow','Compare monthly expenses','Summarize the monthly report',
    'List every 4th number','Review all files at 90% confidence','Read every other file','Check the machine',
    'Remind me to drink water','Show my schedules','Open Calendar',''
  ]) assert.equal(parse(text),undefined,text)
  assert.equal(parse('Every day at 8, Note call Jamie tomorrow at 9').message,'Note call Jamie tomorrow at 9')
})

test('a clipboard destination closes the literal payload before a separate timing clause',()=>{
  const copy='Copy hello to clipboard'
  assert.deepEqual(parse(copy+' every Friday at 5pm'),{
    message:copy,cadence:'weekly',timeZone:zone,minutes:0,firstAt:'2026-12-11T09:00:00.000Z'
  })
  for(const task of [copy,'Copy “📋 every day at noon” to the clipboard','Copy call at 1pm to clipboard',
    'Copy "hello to clipboard every Friday at 5pm" to the clipboard',"Copy 'say it in an hour' to clipboard"]){
    assert.deepEqual(parse(task+', in twenty minutes'),{
      message:task,cadence:'once',timeZone:zone,minutes:20,firstAt:'2026-12-11T08:50:00.000Z'
    })
    assert.equal(parse(task),undefined)
  }
  assert.equal(parse(copy+' every week at 9am?').cadence,'weekly')
  for(const text of ['Copy hello every Friday at 5pm','Copy hello every Friday at 5pm to clipboard',
    'Copy to the clipboard every day at 9am','Copy “hello to clipboard” every day at noon',
    'Copy hello to clipboard “every Friday at 5pm”','Copy "hello to clipboard every Friday at 5pm"',
    "Copy 'hello to clipboard every Friday at 5pm'",'Note copy hello to clipboard every Friday at noon'])
    assert.equal(parse(text),undefined,text)
  for(const suffix of [' every Monday and Friday at 5pm',' in thirty seconds',' monthly',' every 2 minutes'])
    error(copy+suffix)
})

test('a recurring timer has a duration as well as a separate start or repeat time',()=>{
  assert.deepEqual(parse('Set a timer for 25 minutes every weekday at 9am'),{
    message:'Set a timer for 25 minutes',cadence:'weekdays',timeZone:zone,minutes:0,firstAt:'2026-12-14T01:00:00.000Z'
  })
  assert.equal(parse('Start a 5-minute timer every two hours').minutes,120)
  assert.equal(parse('Set a timer for 25 minutes in one hour').minutes,60)
  assert.equal(parse('Could you set a timer for 25 minutes every day?').cadence,'daily')
  assert.equal(parse('Set a timer for 25 minutes every weekday at 9am?').cadence,'weekdays')
  for(const text of ['Set a timer in ten minutes','Timer 10 minutes','Set a timer for 25 minutes',
    'Set a 25 minute timer','Timer 25 minutes "every weekday at 9am"','How can I set a timer every day?'])
    assert.equal(parse(text),undefined,text)
  error('Set a timer for 25 minutes every other Monday')
  error('Start a timer for 5 minutes every 20 seconds')
})

test('unsupported or ambiguous schedule requests never become immediate tasks',()=>{
  for(const text of [
    'Schedule','Every Tuesday at 9:00','Remind me tomorrow at 11am','Schedule every Friday at 9am',
    'Schedule an update every other Friday at 9 am','Every Monday and Friday at noon, open Calendar',
    'Every Monday, Wednesday and Friday at 9am, open Calendar','Check services every 2 days',
    'Schedule a monthly digest','Run a digest monthly','Schedule a report every two months',
    'Every 3rd Friday, open Calendar','Schedule a report every 3rd Friday','At sunrise, check messages',
    'Schedule a report for 12/10/2027 at noon','At 9am call Bob and at 10am call Jess',
    'Open Calendar every Friday at 09:00 EST','Schedule tomorrow at 9am PST, write a report',
    'Every weekday at 9:70, open Calendar','Open Calendar at 13 pm','At 00:30 am, run report',
    'Open Calendar at 9:7','Open Calendar at 25:00','Every 2 hours 30 minutes, check alerts',
    'Every 5 minutes from 9 to 6 check alerts','Every 15 seconds open Calendar','Check alerts every weekend'
  ]) error(text)
})
