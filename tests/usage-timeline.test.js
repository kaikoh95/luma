import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Metrics} from '../hub/metrics.js'

const chat=randomUUID()
const day=(date,values={})=>({date,requests:0,calls:0,input:0,output:0,cost:0,failed:0,ms:0,measured:0,
  cached:0,cacheWrite:0,external:0,unpriced:0,missingUsage:0,unavailable:0,reportedCosts:0,reportedUSD:0,...values})
function fixture(usage={}){
  const hub={data:{usage,goals:[]},writes:0,save(){this.writes++},
    identity:self=>({id:self==='guest'?'member':'owner'}),
    ai:{info:()=>({provider:'openai',model:'private-model',local:false}),
      rates:()=>({input:2,output:10,cached:1,cacheWrite:4})},
    think:async()=>({reply:'private reply',usage:{input:10,output:3,cached:2,cacheWrite:1}})}
  const meter=new Metrics(hub)
  return {hub,meter,view:(self='mac')=>meter.view(self),request:()=>meter.track('mac',chat,'Chat',async()=>({}))}
}

test('UTC midnight separates the request from measured usage without changing all-time totals',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T23:59:59.999Z')})
  const {hub,meter,view}=fixture()
  assert.equal(view().timeline,undefined)
  const pending=Promise.withResolvers()
  meter.install(()=>pending.promise)
  const answer=meter.track('mac',chat,'Chat',()=>hub.think({text:'private question'}))
  const start=day('2026-12-31',{requests:1})
  assert.deepEqual(view().timeline,{today:start.date,since:start.date,days:[start]})
  t.mock.timers.tick(1)
  pending.resolve({reply:'private reply',usage:{input:10,output:3,cached:2,cacheWrite:1}})
  await answer
  const {timeline,total}=view()
  const finish=day('2027-01-01',{calls:1,input:10,output:3,cached:2,cacheWrite:1,measured:1,
    external:1,cost:50/1e6,ms:total.ms})
  assert.deepEqual(timeline,{today:finish.date,since:start.date,days:[start,finish]})
  for(const key of Object.keys(start).filter(key=>key!=='date')) assert.equal(total[key],start[key]+finish[key],key)
  assert.deepEqual(fixture(structuredClone(hub.data.usage)).view().timeline,timeline)
})

test('same-day account totals include agent failures and detached callers without exposing identifiers',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-06-01T01:00:00Z')})
  const {hub,meter,view,request}=fixture()
  await request()
  await meter.track('phone',chat,'Chat',async()=>{
    await hub.think({text:'private question'},[],null,'guest')
    await assert.rejects(meter.agent('phone',{provider:'claude',local:false},{user:'private prompt'},
      async()=>{throw Error('private error')}),/private error/)
  })
  const owner=day('2026-06-01',{requests:2,calls:1,external:1,unpriced:1,missingUsage:1,failed:1,ms:view().total.ms})
  const guest=day(owner.date,{calls:1,input:10,output:3,cached:2,cacheWrite:1,external:1,measured:1,
    cost:50/1e6,ms:view('guest').total.ms})
  assert.deepEqual(view().timeline,{since:owner.date,today:owner.date,days:[owner]})
  assert.deepEqual(view('phone').timeline,view().timeline)
  assert.deepEqual(view('guest').timeline,{since:guest.date,today:guest.date,days:[guest]})
  view().timeline.days[0].input=900
  assert.deepEqual(view().timeline.days,[owner])
})

test('legacy history stays undated and sparse days expire on read even without new writes',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2024-02-01T00:00:00Z')})
  const {hub,view,request}=fixture({owner:{total:{requests:7,calls:4,input:11,cost:2},
    sessions:[{id:chat,sender:'mac',updatedAt:'2024-01-31T00:00:00Z',requests:7,calls:4}]}})
  assert.equal(view().timeline,undefined)
  await request()
  const first=day('2024-02-01',{requests:1}),second=day('2024-02-02',{requests:2})
  const next=date=>t.mock.timers.setTime(Date.parse(date+'T00:00:00Z'))
  next(second.date)
  await request()
  await request()
  const writes=hub.writes
  next('2024-03-01')
  assert.deepEqual(view().timeline,{since:first.date,today:'2024-03-01',days:[first,second]})
  next('2024-03-02')
  assert.deepEqual(view().timeline.days,[second])
  next('2024-04-01')
  assert.deepEqual(view().timeline,{since:first.date,today:'2024-04-01',days:[]})
  assert.equal(hub.writes,writes)
  await request()
  assert.deepEqual(view().timeline,{since:first.date,today:'2024-04-01',days:[day('2024-04-01',{requests:1})]})
  const {requests,calls,input,cost}=view().total
  assert.deepEqual({requests,calls,input,cost},{requests:11,calls:4,input:11,cost:2})
})

test('daily activity keeps 30 ordered UTC buckets and retains the true first date',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-03-01T00:30:00Z')})
  const {request,view}=fixture()
  for(let i=0;i<32;i++){
    if(i) t.mock.timers.tick(86_400_000)
    await request()
  }
  const {timeline,total}=view()
  assert.equal(timeline.since,'2026-03-01')
  assert.equal(timeline.days.length,30)
  assert.deepEqual(timeline.days[0],day('2026-03-03',{requests:1}))
  assert.deepEqual(timeline.days.at(-1),day('2026-04-01',{requests:1}))
  assert.ok(timeline.days.every((d,i,rows)=>!i || d.date>rows[i-1].date))
  assert.equal(total.requests,32)
})
