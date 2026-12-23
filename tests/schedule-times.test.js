import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {nextTime} from '../hub/schedules.js'
import {slotAfter,slots,occurrenceOf,due} from '../hub/schedule-times.js'

const ms=Date.parse
const iso=at=>new Date(at).toISOString()
const DAY=86400000
const timing=(firstAt,cadence,timeZone='UTC',minutes=null)=>({firstAt,cadence,timeZone,minutes})
const marks=(last=null,cancelled=[])=>({last,pending:null,cancelled,history:[],grant:null})

test('slotAfter equals nextTime of today over a year for each cadence in four zones',()=>{
  for(const zone of ['America/New_York','Australia/Lord_Howe','Africa/Cairo','Asia/Kathmandu']){
    for(const cadence of ['once','interval','daily','weekdays','weekly']){
      const of=timing('2027-01-02T07:30:00.000Z',cadence,zone,cadence==='interval'?10080:null)
      // Before the first slot, then on every slot of a year and between each two.
      for(let after=ms(of.firstAt)-DAY;after<ms(of.firstAt)+366*DAY;){
        const next=nextTime(of,after)||null
        assert.equal(slotAfter(of,after),next,[zone,cadence,iso(after)].join(' '))
        if(!next) break
        assert.equal(slotAfter(of,ms(next)-1),nextTime(of,ms(next)-1)||null)
        after=ms(next)
      }
    }
  }
})

test('the ID of an occurrence is the schedule and the slot in UTC alone',()=>{
  const id=occurrenceOf('s1','2027-05-01T09:00:00.000Z')
  // sha256 base64url of the JSON ["s1","2027-05-01T09:00:00.000Z"]
  assert.equal(id,'occ_'+createHash('sha256').update('["s1","2027-05-01T09:00:00.000Z"]').digest('base64url'))
  assert.equal(occurrenceOf('s1','2027-05-01T17:00:00+08:00'),id)
  assert.notEqual(occurrenceOf('s2','2027-05-01T09:00:00.000Z'),id)
})

test('both clock changes in two zones: the wall time that is missing runs once after the gap, the one that comes twice runs once',()=>{
  const cases=[
    // 02:30 is left out in New York and 02:15 on Lord Howe, where the gap is half an hour.
    ['America/New_York','2027-03-13T07:30:00.000Z',['2027-03-14T07:30:00.000Z','2027-03-15T06:30:00.000Z']],
    ['Australia/Lord_Howe','2027-10-01T15:45:00.000Z',['2027-10-02T15:45:00.000Z','2027-10-03T15:15:00.000Z']],
    // 01:30 and 01:45 come twice: the first one alone is a slot.
    ['America/New_York','2027-11-06T05:30:00.000Z',['2027-11-07T05:30:00.000Z','2027-11-08T06:30:00.000Z']],
    ['Australia/Lord_Howe','2027-04-02T14:45:00.000Z',['2027-04-03T14:45:00.000Z','2027-04-04T15:15:00.000Z']]
  ]
  for(const [zone,firstAt,expected] of cases){
    const of=timing(firstAt,'daily',zone)
    assert.deepEqual(slots(of,firstAt,2),expected,zone+' '+firstAt)
    // Once the slot of the changed day has run, nothing more is due until the next day.
    assert.equal(due(of,marks(expected[0]),ms(expected[1])-1,'latest','s1'),null,zone+' '+firstAt)
  }
  // An interval counts real minutes across both changes.
  for(const from of ['2027-03-14T06:00:00.000Z','2027-11-07T05:00:00.000Z']){
    const of=timing(from,'interval','America/New_York',60)
    assert.deepEqual(slots(of,from,3),[1,2,3].map(n=>iso(ms(from)+n*3600000)))
  }
})

test('slots are later than from, at most fifty, and end with a once',()=>{
  const daily=timing('2027-05-01T09:00:00.000Z','daily')
  assert.deepEqual(slots(daily,'2027-05-02T09:00:00.000Z',2),
    ['2027-05-03T09:00:00.000Z','2027-05-04T09:00:00.000Z'])
  assert.equal(slots(daily,0,80).length,50)
  assert.deepEqual(slots(timing('2027-05-01T09:00:00.000Z','once'),0,3),['2027-05-01T09:00:00.000Z'])
})

test('five missed slots: one is due and four are missed. With skip none is due',()=>{
  const of=timing('2027-05-01T09:00:00.000Z','daily')
  const passed=[2,3,4,5,6].map(day=>`2027-05-0${day}T09:00:00.000Z`)
  const now=ms('2027-05-06T12:00:00.000Z')
  const before=marks('2027-05-01T09:00:00.000Z')
  assert.deepEqual(due(of,before,now,'latest','s1'),{occurrence:occurrenceOf('s1',passed[4]),slot:passed[4],
    missed:passed.slice(0,4),next:'2027-05-07T09:00:00.000Z'})
  assert.equal(due(of,before,now,'skip','s1'),null)
  // With skip, a slot that is 60 s late still runs and one that is later does not.
  assert.equal(due(of,before,ms(passed[4])+60000,'skip','s1').slot,passed[4])
  assert.equal(due(of,before,ms(passed[4])+60001,'skip','s1'),null)
})

test('a clock set back two hours: nothing is due until the last slot has passed, and the ID of a slot is the same',()=>{
  const of=timing('2027-05-01T09:00:00.000Z','interval','UTC',30)
  const ran=due(of,marks(),ms('2027-05-01T12:00:00.000Z'),'latest','s1')
  const after=marks(ran.slot)
  for(const now of ['2027-05-01T10:00:00.000Z','2027-05-01T11:00:00.000Z','2027-05-01T12:00:00.000Z',
                    '2027-05-01T12:29:59.999Z'])
    assert.equal(due(of,after,ms(now),'latest','s1'),null,now)
  assert.equal(due(of,after,ms('2027-05-01T12:30:00.000Z'),'latest','s1').slot,'2027-05-01T12:30:00.000Z')
  assert.equal(due(of,null,ms('2027-05-01T12:00:00.000Z'),'latest','s1').occurrence,ran.occurrence)
})

test('an edit from daily to weekly and back does not bring back a slot that was cancelled or ran',()=>{
  const daily=timing('2027-05-01T09:00:00.000Z','daily')
  const weekly={...daily,cadence:'weekly'}
  const ran='2027-05-01T09:00:00.000Z',cancelled='2027-05-08T09:00:00.000Z'
  const kept=marks(ran,[cancelled])
  for(const of of [daily,weekly,daily]){
    assert.equal(due(of,kept,ms(ran)+1000,'latest','s1'),null)
    const at=due(of,kept,ms(cancelled)+1000,'latest','s1')
    assert.ok(!at || (at.slot!==cancelled && at.slot!==ran))
    assert.ok(!at?.missed.includes(cancelled) && !at?.missed.includes(ran))
  }
  // A week on, both slots of the weekly schedule are spoken for.
  assert.equal(due(weekly,kept,ms(cancelled)+1000,'latest','s1'),null)
  // The next slot passes over a cancelled one.
  assert.equal(due(daily,marks(null,['2027-05-02T09:00:00.000Z']),ms(ran),'latest','s1').next,
    '2027-05-03T09:00:00.000Z')
})
