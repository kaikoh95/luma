import assert from 'node:assert/strict'
import test from 'node:test'
import {Schedules,nextTime} from '../hub/schedules.js'
import {calendar,occurrences,schedulePreview,wallTime} from '../web/schedule-time.js'

const ny='America/New_York',lordHowe='Australia/Lord_Howe'
const utc=value=>new Date(value+'Z').toISOString()
const form=(time,cadence,timeZone=ny,minutes=0)=>({firstAt:utc(time),cadence,timeZone,minutes})

// Use the real create/edit and recurrence paths, with the clock just before
// the selected instant. This needs no device, disk, or running scheduler.
function coordinator(input,original){
  const goal={id:'draft',state:'planned',mode:'write',steps:[{kind:'draft'}]}
  const schedules=original?[{...original,owner:'mac',id:'saved',template:goal}]:[]
  const runner=new Schedules({data:{goals:[goal],schedules},identity(){},save(){}})
  runner.handle({...input,op:original?'edit':'create',id:'saved',goalId:goal.id,name:'New name'},
    'mac',Date.parse(input.firstAt)-1)
  const [saved]=schedules,expected=[]
  let at=saved.nextAt
  while(at && expected.length<3){
    expected.push(at)
    at=nextTime(saved,Date.parse(at))
  }
  return expected
}

function check(input,times,original=null){
  const expected=times.map(utc)
  assert.deepEqual(coordinator(input,original),expected,'coordinator '+input.cadence+' in '+input.timeZone)
  assert.deepEqual(schedulePreview(input,original),expected,'preview '+input.cadence+' in '+input.timeZone)
}

test('wall-time conversion uses the selected zone and returns both folds in time order',()=>{
  for(const [zone,wall,times] of [
    ['Asia/Kathmandu','2027-01-01T00:00',['2026-12-31T18:15']],
    [ny,'2026-11-01T01:30',['2026-11-01T05:30','2026-11-01T06:30']],
    [lordHowe,'2026-04-05T01:45',['2026-04-04T14:45','2026-04-04T15:15']],
    [ny,'2026-03-08T02:30',[]],[lordHowe,'2026-10-04T02:15',[]],
    ['UTC','2026-02-30T10:00',[]],['UTC','invalid',[]]
  ]){
    const local=calendar(zone)
    assert.deepEqual(occurrences(wall,local),times.map(t=>Date.parse(utc(t))))
    for(const time of times){
      assert.equal(local(Date.parse(utc(time))),wall)
      assert.equal(wallTime(utc(time),zone),wall)
    }
  }
})

test('an explicit later fold survives the first run, including a weekday transition in Cairo',()=>{
  check(form('2026-11-01T06:30','once'),['2026-11-01T06:30'])
  check(form('2026-11-01T06:30','daily'),['2026-11-01T06:30','2026-11-02T06:30','2026-11-03T06:30'])
  const cairo='Africa/Cairo'
  assert.deepEqual(occurrences('2026-10-29T23:30',calendar(cairo)),
    [Date.parse('2026-10-29T20:30Z'),Date.parse('2026-10-29T21:30Z')])
  check(form('2026-10-29T21:30','weekdays',cairo),['2026-10-29T21:30','2026-10-30T21:30','2026-11-02T21:30'])
})

test('weekdays skip a local weekend and intervals use elapsed minutes across clock changes',()=>{
  check(form('2026-03-06T20:00','weekdays','Pacific/Kiritimati'),['2026-03-08T20:00','2026-03-09T20:00','2026-03-10T20:00'])
  check(form('2026-03-06T14:00','weekdays'),['2026-03-06T14:00','2026-03-09T13:00','2026-03-10T13:00'])
  check(form('2026-03-08T06:58','interval',ny,5),['2026-03-08T06:58','2026-03-08T07:03','2026-03-08T07:08'])
  check(form('2026-10-25T06:30','interval',ny,10080),['2026-10-25T06:30','2026-11-01T06:30','2026-11-08T06:30'])
})

test('calendar runs shift through gaps once and use only the earlier repeat on future dates',()=>{
  check(form('2026-03-01T07:30','weekly'),['2026-03-01T07:30','2026-03-08T07:30','2026-03-15T06:30'])
  check(form('2026-10-25T05:30','weekly'),['2026-10-25T05:30','2026-11-01T05:30','2026-11-08T06:30'])
  check(form('2026-10-31T05:30:18.125','daily'),
    ['2026-10-31T05:30:18.125','2026-11-01T05:30:18.125','2026-11-02T06:30:18.125'])
  check(form('2026-10-02T15:45','daily',lordHowe),['2026-10-02T15:45','2026-10-03T15:45','2026-10-04T15:15'])
  check(form('2026-03-28T14:45','weekly',lordHowe),['2026-03-28T14:45','2026-04-04T14:45','2026-04-11T15:15'])
})

test('rename keeps the pre-gap clock anchor but timing edits establish a new one',()=>{
  const input=form('2026-03-08T07:30','daily')
  const saved={...form('2026-03-07T07:30','daily'),nextAt:input.firstAt}
  const anchored=['2026-03-08T07:30','2026-03-09T06:30','2026-03-10T06:30']
  check(input,anchored,saved)
  check({...input,firstAt:'2026-03-08T07:30Z'},anchored,saved)
  check({...input,minutes:30},anchored,saved) // A hidden interval field never changes a daily schedule.
  check({...input,timeZone:'America/Toronto'},['2026-03-08T07:30','2026-03-09T07:30','2026-03-10T07:30'],saved)
  check({...input,cadence:'weekly'},['2026-03-08T07:30','2026-03-15T07:30','2026-03-22T07:30'],saved)
  check(form('2026-03-08T08:30','daily'),['2026-03-08T08:30','2026-03-09T08:30','2026-03-10T08:30'],saved)
  check(form('2026-03-08T00:05','interval',ny,7),['2026-03-08T00:05','2026-03-08T00:12','2026-03-08T00:19'],
    {...form('2026-03-08T00:00','interval',ny,5),nextAt:utc('2026-03-08T00:05')})
})

test('invalid timing never silently becomes a different schedule',()=>{
  const valid=form('2026-01-01T05:00','once')
  for(const change of [{cadence:'other'},{firstAt:'invalid'},{firstAt:'2026-02-30T14:00Z'},{timeZone:'Mars/Olympus'},
    ...[0,4,5.5,10081,'60',undefined].map(minutes=>({cadence:'interval',minutes}))]){
    assert.throws(()=>schedulePreview({...valid,...change},null))
  }
})

test('the next three slots match the scheduler in every zone provided by this runtime',()=>{
  // Cover the weeks around northern and southern clock changes. The exact
  // zone list belongs to the runtime, so this tracks its time-zone updates.
  for(const zone of Intl.supportedValuesOf('timeZone')){
    for(const start of ['2027-03-07T07:30','2027-03-21T01:00','2027-04-02T13:00',
      '2027-10-01T13:45','2027-10-23T22:33:03','2027-10-31T03:30']){
      for(const cadence of ['weekdays','daily','weekly','interval']){
        const input=form(start,cadence,zone,cadence==='interval'?15:0)
        const preview=schedulePreview(input)
        assert.equal(preview.length,3)
        let after=Date.parse(input.firstAt)-1
        for(const slot of preview){
          assert.equal(slot,nextTime(input,after),[zone,cadence,start].join(' · '))
          after=Date.parse(slot)
        }
      }
    }
  }
})
