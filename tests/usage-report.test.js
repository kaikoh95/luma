import assert from 'node:assert/strict'
import test from 'node:test'
import {workSummary,delegatedUsage,executionFields,executionSummary,lastCallSummary,usageReport} from '../web/usage-report.js'

test('run receipts separate reported and configured options and never infer settings from current defaults',()=>{
  const execution={model:'lab/team-v1',effort:'high',permission:'workspace-write',reported:{model:true,permission:true}}
  assert.deepEqual(executionFields(execution),[['Model','lab/team-v1'],['Effort','high (configured)'],['Permissions','workspace-write']])
  assert.equal(lastCallSummary({execution,model:'Studio · lab/team-v1'}),
    'Last model · Studio · lab/team-v1 · Effort high (configured) · Permissions workspace-write')
  assert.equal(lastCallSummary({execution,model:'Stale · other-model'}),
    'Last model · lab/team-v1 · Effort high (configured) · Permissions workspace-write')
  assert.equal(lastCallSummary({model:'Studio',execution:{effort:'low'}}),
    'Last model · Studio · Model not reported · Effort low (configured) · Permissions Not reported')
  assert.equal(executionSummary(undefined,true),'Model, effort and permissions not reported')
  assert.equal(executionSummary(undefined),'')
  assert.equal(lastCallSummary({model:'Legacy',calls:1}),'Last model · Legacy · Run settings not reported')
  assert.equal(lastCallSummary({calls:0}),'')
  assert.deepEqual(executionFields({defaults:'cli'}),[['Run settings','CLI defaults for model, effort and permissions']])
  const cli={model:'lab-model',effort:'medium',permission:'automatic',cliDefault:{model:true,effort:true}}
  assert.equal(lastCallSummary({model:'Codex CLI · lab-model',execution:cli}),
    'Last model · Codex CLI · lab-model (CLI default) · Effort medium (CLI default) · Permissions automatic (configured)')
  assert.equal(executionSummary({...cli,reported:{model:true}}),
    'Model lab-model · Effort medium (CLI default) · Permissions automatic (configured)')
  assert.deepEqual(executionFields({defaults:'cli',permission:'automatic'}),
    [['Model','CLI default'],['Effort','CLI default'],['Permissions','automatic (configured)']])
  assert.equal(lastCallSummary({model:'Codex CLI',execution:{defaults:'cli',permission:'read-only'}}),
    'Last model · Codex CLI · CLI default · Effort CLI default · Permissions read-only (configured)')
  assert.equal(executionSummary({defaults:'/private/config'},true),'Model, effort and permissions not reported')
})

const header='date_utc,coverage,requests,model_calls,failed_attempts,unavailable_attempts,external_attempts,'+
  'input_tokens,output_tokens,cached_input_tokens,cache_write_tokens,token_status,measured_calls,missing_usage,'+
  'known_usd,cost_status,unpriced_attempts,model_ms'
const columns=header.split(',')
const today='2024-03-01'
const day=(date,values={})=>({date,requests:0,calls:0,failed:0,unavailable:0,external:0,input:0,output:0,
  cached:0,cacheWrite:0,measured:0,missingUsage:0,cost:0,unpriced:0,ms:0,...values})

function rows(timeline,period,start){
  const before=structuredClone(timeline)
  const {name,text}=usageReport(timeline,period)
  assert.deepEqual(timeline,before)
  assert.equal(name,'Luma-usage-'+start+'-to-'+timeline.today+'.csv')
  assert.match(text,/^(?:[\x20-\x7e]+\r\n)+$/)
  assert.doesNotMatch(text,/PRIVATE|SUM|\t/)
  const lines=text.split('\r\n')
  assert.equal(lines.shift(),header)
  assert.equal(lines.pop(),'')
  assert.equal(lines.length,period)
  return lines.map((line,index)=>{
    const values=line.split(',')
    assert.equal(values.length,columns.length)
    assert.equal(values[0],new Date(Date.parse(start)+index*86400000).toISOString().slice(0,10))
    return Object.fromEntries(columns.map((key,i)=>[key,values[i]]))
  })
}

test('UTC leap week distinguishes untracked days, quiet days and local activity without exporting identifying text',()=>{
  const marker='PRIVATE,=SUM(1,2)\r\n🛰️ 会話'
  const timeline={today,since:'2024-02-26',account:marker,chats:[marker],days:[
    day('2024-02-26',{requests:1,sender:marker}),
    day('2024-02-29',{calls:1,measured:1,input:2450,output:30,cached:40,cacheWrite:5,ms:143,
      model:marker,endpoint:marker,models:[{name:marker}],text:marker})
  ]}
  const week=rows(timeline,7,'2024-02-24')
  for(const r of week.slice(0,2)){
    assert.equal(r.coverage,'untracked')
    for(const key of columns.slice(2)) assert.equal(r[key],'',key)
  }
  for(const r of week.slice(2)) assert.equal(r.coverage,'tracked')
  assert.equal(week[2].requests,'1')
  assert.equal(week[2].token_status,'none')
  for(const key of columns.slice(2)) assert.equal(week[3][key],key.endsWith('_status')?'none':'0',key)
  assert.deepEqual(Object.values(week[5]),['2024-02-29','tracked','0','1','0','0','0',
    '2450','30','40','5','measured','1','0','0','none','0','143'])
})

test('both date ranges end at the coordinator’s day and ignore older tracked entries outside the selection',()=>{
  const timeline={today,since:'2021-12-11',days:[day('2024-02-01',{requests:14}),day(today,{requests:7})]}
  const month=rows(timeline,30,'2024-02-01')
  assert.equal(month[0].requests,'14')
  assert.equal(month.at(-1).requests,'7')
  assert.deepEqual(rows(timeline,7,'2024-02-24'),month.slice(-7))
  assert.equal(rows({today:'2026-01-01',since:'2020-01-01',days:[]},7,'2025-12-26')[0].coverage,'tracked')
})

test('estimated amounts, partial subtotals, missing reports and unavailable attempts stay distinct',()=>{
  const [estimated,partial,unknown,unpriced,zero]=rows({today,since:'2024-02-24',days:[
    day('2024-02-24',{calls:2,external:1,measured:1,input:100,output:19,cost:0.00000009}),
    day('2024-02-25',{calls:2,external:2,failed:1,missingUsage:1,measured:1,input:90,output:11,
      cached:7,cacheWrite:2,cost:0.00452,unpriced:1,ms:999}),
    day('2024-02-26',{calls:0,external:1,failed:1,unavailable:1,missingUsage:1,unpriced:1,ms:8}),
    day('2024-02-27',{calls:1,external:1,measured:1,input:5,output:3,unpriced:1}),
    day('2024-02-28',{calls:2,external:2,measured:2,input:42,unpriced:1})
  ]},7,'2024-02-24')
  assert.equal(estimated.token_status,'estimated')
  assert.equal(estimated.cost_status,'estimated')
  assert.equal(Number(estimated.known_usd),0.00000009)
  assert.deepEqual(Object.values(partial),['2024-02-25','tracked','0','2','1','0','2',
    '90','11','7','2','partial','1','1','0.00452','partial','1','999'])
  assert.deepEqual(Object.values(unknown),['2024-02-26','tracked','0','0','1','1','1',
    '','','','','unknown','0','1','','unknown','1','8'])
  assert.equal(unpriced.token_status,'measured')
  assert.equal(unpriced.cost_status,'unknown')
  assert.equal(unpriced.known_usd,'')
  assert.equal(zero.cost_status,'partial')
  assert.equal(zero.known_usd,'0')
})

test('invalid periods, dates, duplicate buckets and malformed counters reject the export',()=>{
  const valid={today,since:'2024-02-01',days:[day(today)]}
  const tooMany=Array.from({length:31},(_,i)=>day(new Date(Date.UTC(2024,0,31+i)).toISOString().slice(0,10)))
  assert.throws(()=>usageReport({...valid,since:'2024-01-31',days:tooMany},30))
  for(const period of [0,1,7.5,29,31,'7',null]) assert.throws(()=>usageReport(valid,period))
  for(const change of [
    {today:'2024-02-30'},{since:'2024-03-02'},{since:'invalid'},{days:null},
    {days:[day('2024-02-30')]},{days:[day('2024-03-02')]},{days:[day('2024-01-31')]},
    {days:[day(today),day(today)]},{days:[day('2024-02-01'),day('2024-02-01')]}
  ]) assert.throws(()=>usageReport({...valid,...change},7))
  for(const [key,value] of Object.entries({requests:'=SUM(1)',calls:-1,input:1.2,output:2**53,cached:'7',
    cacheWrite:NaN,failed:null,external:true,unavailable:-1,measured:Infinity,missingUsage:-2,unpriced:0.3,ms:-5,cost:-1}))
    assert.throws(()=>usageReport({...valid,days:[day(today,{[key]:value})]},7),key)
  for(const cost of [NaN,Infinity,'1.25']) assert.throws(()=>usageReport({...valid,days:[day(today,{cost})]},7))
})

test('an external reading without a cost field stays unknown in the report',()=>{
  const records=rows({today,since:'2024-02-24',days:[
    {date:today,external:2,calls:2,unpriced:0}
  ]},7,'2024-02-24')
  const last=records.at(-1)
  assert.equal(last.known_usd,'')
  assert.equal(last.cost_status,'unknown')
  assert.equal(last.unpriced_attempts,'2')
})

test('report distinguishes reported, mixed and incompletely priced totals without charging twice',()=>{
  const recorded={calls:2,external:2,measured:2,input:45,reportedCosts:2,cost:0.02,reportedUSD:0.02}
  const [exact,mixed,partial]=rows({today,since:'2024-02-24',days:[
    day('2024-02-24',recorded),day('2024-02-25',{...recorded,reportedCosts:1,reportedUSD:0.01}),
    day('2024-02-26',{...recorded,reportedCosts:1,unpriced:1})]},7,'2024-02-24')
  assert.deepEqual([exact,mixed,partial].map(r=>[r.cost_status,r.known_usd]),
    [['reported','0.02'],['mixed','0.02'],['partial','0.02']])
  assert.throws(()=>usageReport({today,since:today,days:[day(today,{...recorded,reportedCosts:3})]},7))
})

test('a conversation distinguishes its own usage from recent child calls and ignores unrelated work',()=>{
  const row={id:'parent',category:'Chat',here:true,input:550,work:[{actor:'luma',target:'Studio',provider:'Claude Code'}]}
  const item={actor:'delegated',parentChatId:row.id,target:'Office PC',host:'Studio',provider:'Codex agent',
    calls:1,measured:1,input:100,output:10,external:1,unpriced:1}
  const child={id:'child',here:true,category:'Chat',work:[item,{...item,provider:'Gemini CLI'}]}
  const missing={...child,id:'second',work:[{...item,input:0,output:0,measured:0,missingUsage:1}]}
  const unrelated=[{...child,id:'other',here:false},{...child,id:'check',category:'Provider check'},
    {...child,id:'plain',work:[{...item,actor:'machine'}]},{...child,id:'unknown',work:[{...item,parentChatId:'other'}]}]
  assert.equal(workSummary(row),'Luma · Studio · Claude Code')
  assert.equal(workSummary(child),'Latest · Delegated task · Office PC · Codex agent via Studio')
  assert.equal(delegatedUsage(row,[row,...unrelated]),'')
  assert.equal(delegatedUsage({...row,here:false},[child]),'')
  assert.equal(delegatedUsage(row,[row,child,child,missing,...unrelated]),'2 recent delegated tasks · 220 + unknown tokens · Cost unknown · Counted separately')
  assert.equal(row.input,550)
})
