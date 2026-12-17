import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {fixture} from './cloud-fixture.js'
import {baseId} from '../hub/coordinator.js'
import {plan,phoneAI,routeCommand,validate} from '../hub/planner.js'
import {eligible} from '../hub/requests.js'

const offered=['timer','launch','maps','note','open_url','clipboard','reminder','window','ask_ai','shortcut']
async function open(t){
  const f=await fixture()
  t.after(f.close)
  const portal=await f.pair('owner','web','Workspace')
  const pair=(platform,mobileAI,account='owner')=>
    f.pair(account,platform,platform==='ios'?'Studio':'On the go',{capabilities:offered,mobileAI})
  return {...f,portal,pair}
}

test('cloud phones advertise a bounded live action set, without acquiring desktop or general chat capabilities',async t=>{
  const {portal,pair,hub}=await open(t)
  const ios=await pair('ios',{apple:true,gemini:true,extra:'ignored'})
  const android=await pair('android',{gemini:true})
  const state=await portal.call('state')
  const phone=state.devices.find(d=>d.id===ios.id)
  assert.deepEqual(phone.capabilities,['note','timer','open_url','maps','clipboard','reminder','ask_ai'])
  assert.deepEqual(phone.mobileAI,{apple:true})
  assert.equal(phoneAI(phone),'Apple Intelligence')
  const other=state.devices.find(d=>d.id===android.id)
  assert.deepEqual(other.capabilities,['note','timer','open_url','maps','clipboard','ask_ai'])
  assert.deepEqual(other.mobileAI,{gemini:true})
  assert.equal(phoneAI(other),'Gemini Nano')
  assert.equal(routeCommand('On my iPhone, map Osaka',state.devices,baseId).selected,ios.id)
  assert.match(routeCommand('On my phone, map Osaka',state.devices,baseId).error,/More than one/)
  assert.equal(routeCommand('Open https://example.com on Android',state.devices,baseId).selected,android.id)
  for(const [text,action] of [['Note bring coffee','note'],['Map Osaka','maps'],['Timer 5 minutes','timer'],
    ['Open https://example.org','open_url'],['Copy hello','clipboard']]){
    const {job}=await portal.call('ask',{text,target:android.id})
    assert.equal(job?.target,android.id)
    assert.equal(job.action,action)
    assert.equal(job.accountRun,true)
    const path='jobs/'+job.id+'/resolve'
    await android.call(path,{status:'running',approval:job.approvedUntil})
    await android.call(path,{status:'done',result:'Done'})
  }
  assert.equal((await portal.call('ask',{text:'Remind me to go',target:android.id})).job,null)
  const {job}=await portal.call('ask',{text:'On Studio, remind me to get tea'})
  assert.equal(job?.action,'reminder')
  await ios.call('state',{report:{cpuPercent:24,capabilities:['maps','note','ask_ai'],mobileAI:{apple:false}}})
  assert.deepEqual(hub.device(ios.id).capabilities,['note','maps'])
  assert.deepEqual(hub.device(ios.id).mobileAI,{apple:false})
  assert.equal(hub.data.jobs[0].status,'cancelled')
  assert.equal(hub.data.jobs[0].approvedUntil,undefined)
  await assert.rejects(ios.call('jobs/'+job.id+'/resolve',{status:'running'}),{status:409})
  await ios.call('resources',{mobileAI:{apple:true}})
  assert.equal(phoneAI(hub.device(ios.id)),undefined)
  await ios.call('state',{report:{capabilities:offered,mobileAI:{apple:true}}})
  const updated=await portal.call('state')
  assert.equal(phoneAI(updated.devices.find(d=>d.id===ios.id)),'Apple Intelligence')
  assert.deepEqual(updated.pool.machines.find(m=>m.id===ios.id).mobileAI,{apple:true})
})

test('explicit device AI goes only to the selected phone, stays literal and records one private native call',async t=>{
  const {portal,pair,hub,wire}=await open(t)
  const android=await pair('android',{gemini:true})
  const prompt='Rewrite this, then open Maps tomorrow'
  const request={text:'Ask device AI '+prompt,modelFirst:true,agent:true,luma:true,target:android.id,chatId:randomUUID(),turnId:randomUUID()}
  let calls=0
  hub.agent.run=hub.think=async()=>{calls++;throw Error('Unexpected external provider')}
  const {job}=await portal.call('ask',request)
  assert.equal(job?.action,'ask_ai')
  assert.equal(job.value,prompt)
  assert.equal(job.fromAccountId,'owner')
  assert.equal(job.accountRun,true)
  assert.equal(job.target,android.id)
  assert.equal((await portal.call('ask',request)).job.id,job.id)
  assert.equal(hub.data.jobs.length,1)
  const path='jobs/'+job.id+'/resolve'
  const claim=await android.call(path,{status:'running',approval:job.approvedUntil})
  assert.equal(claim.job.fromAccountId,'owner')
  assert.equal(claim.job.accountRun,true)
  const answer='Native reply '.repeat(302).trim()
  await android.call(path,{status:'done',result:answer,usage:{input:12,output:56,reportedCost:900}})
  await assert.rejects(android.call(path,{status:'done',result:'Duplicate'}),{status:409})
  const {session,result}=await portal.call('sessions',{op:'status',turnId:request.turnId,chatId:request.chatId})
  assert.equal(session.state,'complete')
  assert.equal(session.usage.calls,1)
  assert.equal(result.reply,answer)
  const {metrics}=await portal.call('state')
  const row=metrics.sessions.find(row=>row.id===request.chatId)
  assert.equal(row.calls,1)
  assert.equal(row.output,56)
  assert.equal(row.input,12)
  assert.equal(row.external,0)
  assert.equal(row.cost,0)
  assert.equal(row.measured,1)
  assert.equal(row.work.length,1)
  const work=row.work.find(w=>w.calls)
  assert.equal(work.requests,1)
  assert.equal(work.actor,'machine')
  assert.equal(work.host,'On the go')
  assert.equal(work.provider,'Gemini Nano')
  assert.equal(metrics.total.calls,1)
  assert.equal(JSON.stringify(metrics).includes('Native reply'),false)
  assert.equal(JSON.stringify(wire).includes(prompt),false)
  assert.equal(calls,0)
})

test('device AI rejects unavailable, wrong, unapproved or malformed requests without invoking a provider',async t=>{
  const {pair,portal,hub}=await open(t)
  const ios=await pair('ios',{gemini:true})
  assert.equal(phoneAI(hub.device(ios.id)),undefined)
  const request={text:'Ask device AI summarize this',agent:true,luma:true,modelFirst:true,target:ios.id}
  let calls=0
  hub.agent.run=hub.think=async()=>{calls++;throw Error('Unexpected provider')}
  const ask=body=>portal.call('ask',{...request,chatId:randomUUID(),...body})
  assert.equal((await ask({})).job,null)
  await ios.call('resources',{mobileAI:{apple:true},capabilities:offered})
  const device=hub.device(ios.id)
  for(const text of ['Ask device AI','Ask device AI first\nsecond','Ask device AI '+'a'.repeat(1801),'On unknown, ask device AI classify this'])
    assert.equal((await ask({text})).job,null)
  assert.equal(validate('ask_ai','a'.repeat(1800),device).action,'ask_ai')
  assert.equal(validate('ask_ai','bad\ud800',device).job,null)
  const proposal=plan('Ask device AI Reply',device)
  assert.equal(eligible(device,proposal),false)
  assert.equal(eligible(device,proposal,true),true)
  const {job}=hub.enqueue(portal.id,device,'generated',proposal)
  const path='jobs/'+job.id+'/resolve'
  await assert.rejects(ios.call(path,{status:'running'}),{status:403})
  await hub.approveOwn(portal.id,job.id)
  await ios.call(path,{status:'running',approval:job.approvedUntil})
  await ios.call(path,{status:'done',result:'a'.repeat(3998)+'🙂🙂',usage:{input:-2,output:1e20}})
  assert.equal(job.result,'a'.repeat(3998)+'…')
  const {metrics}=await portal.call('state')
  assert.equal(metrics.total.calls,1)
  assert.equal(metrics.total.measured,0)
  assert.equal(metrics.total.model,'Apple Intelligence')
  assert.equal(metrics.total.cost,0)
  assert.equal(calls,0)
})

test('device AI is never a sharing grant or a member capability',async t=>{
  const {portal,pair,hub}=await open(t)
  const {account}=hub.manage({op:'create',name:'Guest'})
  const ios=await pair('ios',{apple:true})
  const member=await pair('android',{gemini:true},account.id)
  assert.equal(phoneAI(hub.device(member.id,member.id)),undefined)
  await member.call('resources',{capabilities:offered,mobileAI:{gemini:true}})
  assert.equal(hub.device(member.id,member.id).capabilities.includes('ask_ai'),false)
  const grant={deviceId:ios.id,accountId:account.id,capabilities:['ask_ai']}
  await assert.rejects(ios.call('shares',grant),{status:403})
  await ios.call('shares',{...grant,capabilities:['note']})
  const guest=await member.call('state')
  const shared=guest.devices.find(d=>d.id===ios.id)
  assert.deepEqual(shared.capabilities,['note'])
  assert.equal(shared.mobileAI,undefined)
  assert.equal(guest.pool.machines.find(m=>m.id===ios.id).mobileAI,undefined)
  assert.equal((await member.call('ask',{text:'Ask device AI hello',target:ios.id})).job,null)
  const {job}=await portal.call('ask',{text:'Ask device AI hello',target:ios.id})
  assert.equal(job.action,'ask_ai')
  assert.equal((await member.call('state')).jobs.length,0)
  await ios.call('state',{report:{mobileAI:{apple:false}}})
  assert.equal(hub.data.jobs[0].status,'cancelled')
})

test('a selected phone model can answer without enabling coordinator AI and never silently falls back',async t=>{
  const {pair,portal,hub}=await open(t)
  hub.data.agentSettings={provider:'current',enabled:false,name:'Disabled'}
  const phone=await pair('ios',{apple:true})
  const {agent}=await portal.call('state')
  assert.equal(agent.enabled,false)
  assert.equal(agent.canImport,false)
  assert.equal(agent.lumaAgent,undefined)
  assert.throws(()=>hub.agent.authorize(portal.id),{status:403})
  const [native]=agent.phoneProviders
  assert.equal(native.target,phone.id)
  assert.equal(native.name,'Apple Intelligence')
  const choice={id:native.id,revision:native.revision}
  const request=()=>({chatId:randomUUID(),turnId:randomUUID(),agent:true,luma:true,modelFirst:true,
    agentChoice:choice,text:'A one line greeting',target:phone.id,background:true})
  await assert.rejects(portal.call('ask',{...request(),target:baseId}))
  await assert.rejects(portal.call('ask',{...request(),agentChoice:undefined}),{status:403})
  const query=request()
  await portal.call('ask',query)
  const [job]=hub.data.jobs
  assert.equal(job.action,'ask_ai')
  const path='jobs/'+job.id+'/resolve'
  await phone.call(path,{status:'running',approval:job.approvedUntil})
  await phone.call(path,{status:'done',result:'Welcome home!'})
  assert.equal(hub.agent.state(portal.id).enabled,false)
  await phone.call('state',{report:{mobileAI:{apple:false},capabilities:offered}})
  await assert.rejects(portal.call('ask',request()),{status:409})
  assert.equal(hub.data.jobs.length,1)
  assert.equal(hub.agent.state(portal.id).phoneProviders,undefined)
})
