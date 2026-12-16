// Loopback HTTP and real browser task envelopes over the in-memory relay.
// The model and receiving PC are fixtures. No native action is executed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {fixture} from './cloud-fixture.js'

globalThis.location={origin:'https://example.invalid'}
const {exchange}=await import('../site/public/workspace-pools.js')
delete globalThis.location

const name='Private morning digest',prompt='Prepare the private bluebird brief'
const answer='Private bluebird answer',file='bluebird.md',contents='Private bluebird draft'
const model={provider:'ollama',name:'Fixture',enabled:true,local:true}
const finish={tool:'finish',input:{},answer}
const status=turn=>({op:'status',...turn})
const watch=(turn,after=0)=>({op:'watch',...turn,after})
const missing={status:404}

async function setup(t,respond=()=>finish){
  const f=await fixture(),calls=[]
  t.after(f.close)
  f.hub.ai.agentModel=()=>model
  f.hub.ai.agentCompletion=async(_,input,signal,self)=>{
    calls.push({self,goal:JSON.parse(input.user).goal})
    return {text:JSON.stringify(await respond(calls.length,signal)),usage:{input:17,output:4,cached:3}}
  }
  const local=async(op,data)=>{
    const result=await fetch(f.origin+'/v1/'+op,{method:data?'POST':'GET',
      headers:{authorization:'Bearer '+f.token,'content-type':'application/json'},body:JSON.stringify(data)})
    const body=await result.json()
    if(!result.ok) throw Object.assign(new Error(body.error),{status:result.status})
    return body
  }
  async function browser(account='owner'){
    const {peer,id}=await f.pair(account,'web','Browser fixture')
    const target={...peer,id,pool:randomUUID().replaceAll('-','')}
    const call=async(op,data={},job)=>(await exchange(target,op,data,job,f.send)).data
    return {id,call}
  }
  return {...f,calls,local,browser}
}

async function create(call,text=prompt,target='mac'){
  const {self,agent}=await call('state')
  assert(agent.enabled && agent.canConfigure && agent.canSchedule && agent.revision)
  assert.equal(agent.modelLed,true)
  assert.equal(agent.autoSteps,true)
  assert(!('maxSteps' in agent))
  const task={op:'createAgent',name,prompt:text,target,revision:agent.revision,consent:true,
    cadence:'once',minutes:0,firstAt:new Date(Date.now()+60000).toISOString(),timeZone:'UTC'}
  assert((await call('schedules',task)).ok)
  const {schedules,goals,chatSessions}=await call('state')
  assert.equal(schedules.length,1)
  assert.deepEqual(goals,[])
  assert.deepEqual(chatSessions,[])
  const [s]=schedules
  assert.equal(s.owner,self)
  assert.equal(s.autoRun,false)
  assert.equal(s.needsConsent,false)
  assert.deepEqual(s.history,[])
  assert.equal(s.template.mode,'agent')
  assert.equal(s.template.brief,text)
  assert.equal(s.template.target,target)
  assert.deepEqual(s.template.steps,[])
  const {external,tools}=agent
  assert.deepEqual(s.template.agent,{name:agent.name,external,autoSteps:true,modelLed:true,tools})
  return s
}

async function trigger(call,s,clock){
  if(clock) await clock.tick(Date.parse(s.nextAt))
  else assert((await call('schedules',{op:'run',id:s.id})).ok)
  const {schedules:[run],goals,chatSessions}=await call('state')
  assert.equal(run.history.length,1)
  const [entry]=run.history
  assert.equal(run.lastGoalId,entry.id)
  if(clock) assert.equal(entry.scheduledAt,s.nextAt)
  else assert.equal(entry.manual,true)
  assert.deepEqual(goals,[])
  assert.equal(chatSessions.length,1)
  const [summary]=chatSessions
  assert.equal(summary.scheduleId,s.id)
  assert.equal(summary.scheduleName,s.name)
  assert.equal(summary.chatId,entry.chatId)
  assert.equal(summary.turnId,entry.id)
  assert.equal(summary.scheduledPrompt,undefined)
  assert.ok(entry.chatId && entry.id && entry.chatId!==entry.id)
  return {chatId:entry.chatId,turnId:entry.id}
}

async function until(check){
  for(let i=0;i<100;i++){
    const value=await check()
    if(value) return value
    await delay(20)
  }
  assert.fail('Scheduled Agent did not reach the expected state')
}
async function completed(call,turn){
  const opened=await until(async()=>{
    const result=await call('sessions',status(turn))
    return result.result && result
  })
  assert.equal(opened.session.state,'complete')
  assert.equal(opened.session.chatId,turn.chatId)
  assert.equal(opened.session.turnId,turn.turnId)
  return opened
}

test('local owner schedules a new chat, then opens its exact prompt and metered reply without rerunning it',async t=>{
  const {local,cloud,calls}=await setup(t)
  const s=await create(local)
  const turn=await trigger(local,s,cloud.services.schedules)
  const opened=await completed(local,turn)
  assert.equal(opened.scheduledPrompt,prompt)
  assert.equal(opened.result.reply,answer)
  assert.deepEqual(await local('sessions',status(turn)),opened)
  await assert.rejects(local('sessions',{...status(turn),turnId:randomUUID()}),missing)
  await assert.rejects(local('sessions',{...status(turn),chatId:randomUUID()}),missing)
  const {metrics}=await local('state')
  assert.equal(metrics.sessions.length,1)
  const [row]=metrics.sessions
  assert.equal(row.category,'Chat')
  assert.equal(row.here,true)
  assert.equal(row.id,turn.chatId)
  for(const totals of [row,metrics.total,opened.session.agent.usage]){
    assert.equal(totals.requests,1)
    assert.equal(totals.calls,1)
    assert.equal(totals.measured,1)
    assert.equal(totals.input,17)
    assert.equal(totals.output,4)
  }
  assert.deepEqual(calls,[{self:'mac',goal:prompt}])
})

test('encrypted browser schedule history and files are private to the initiating pairing',async t=>{
  const {browser,pair,local,hub,calls,wire}=await setup(t,n=>n===1?{tool:'files.write',input:{name:file,text:contents}}:finish)
  const owner=await browser(),second=await browser(),native=await pair()
  const guest=await browser(hub.manage({op:'create',name:'Guest'}).account.id)
  const s=await create(owner.call)
  const turn=await trigger(owner.call,s)
  const opened=await completed(owner.call,turn)
  assert.equal(opened.scheduledPrompt,prompt)
  assert.ok(opened.result.reply.includes(answer))
  const read={op:'read',chatId:turn.chatId,name:file}
  assert.equal((await owner.call('agent',read)).text,contents)
  assert.equal((await owner.call('state')).metrics.sessions[0].calls,2)
  for(const call of [local,second.call,native.call,guest.call]){
    const state=await call('state')
    assert.deepEqual(state.schedules,[])
    assert.deepEqual(state.chatSessions,[])
    const counters=state.metrics.sessions.find(row=>row.id===turn.chatId)
    if(call===guest.call) assert.equal(counters,undefined)
    else assert.equal(counters?.here,false)
    for(const text of [turn.turnId,s.id,name,prompt,answer,file,contents]) assert(!JSON.stringify(state).includes(text))
    await assert.rejects(call('sessions',status(turn)),missing)
    await assert.rejects(call('sessions',watch(turn)),missing)
    await assert.rejects(call('agent',read),{status:call===guest.call?403:404})
  }
  assert.deepEqual(calls,[{self:owner.id,goal:prompt},{self:owner.id,goal:prompt}])
  for(const value of [prompt,name,contents,turn.chatId]) assert(!JSON.stringify(wire).includes(value))
  const later=randomUUID()
  await owner.call('ask',{...turn,turnId:later,target:'mac',text:'What can you do?'})
  assert.equal((await owner.call('state')).chatSessions[0].turnId,later)
  assert.equal((await owner.call('sessions',{...status(turn),turnId:later})).scheduledPrompt,undefined)
  assert.equal((await owner.call('sessions',status(turn))).scheduledPrompt,prompt)
})

test('an encrypted live watch yields to Stop on the scheduled turn',{timeout:6000},async t=>{
  const {browser,hub,calls}=await setup(t,async(_,signal)=>{
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    return finish
  })
  const {call}=await browser(),s=await create(call)
  const turn=await trigger(call,s)
  await until(()=>calls.length)
  const first=await call('sessions',watch(turn))
  assert.equal(first.ended,false)
  assert.equal(first.session.turnId,turn.turnId)
  assert(first.events.some(event=>event.text==='Planning step 1'))
  assert(!JSON.stringify(first.events).includes(prompt))
  const waiting=call('sessions',watch(turn,first.cursor))
  await until(()=>hub.sessions.events.readers.size===1)
  const stopped=await call('sessions',{op:'stop',...turn})
  assert.equal(stopped.session.state,'stopped')
  const last=await waiting
  assert(last.ended && last.cursor>first.cursor)
  assert.equal(last.events.at(-1).text,'Agent stopped')
  const opened=await call('sessions',status(turn))
  assert.equal(opened.scheduledPrompt,prompt)
  assert.equal(opened.session.state,'stopped')
  assert.notEqual(opened.result.reply,answer)
  assert.equal(calls.length,1)
})

test('an explicit scheduled note needs human review even on an opted-in PC and produces one receipt',{timeout:6000},async t=>{
  const note='Private weekly checklist'
  const {browser,pair,cloud}=await setup(t,i=>i===1?{tool:'machines.act',input:{command:'Note '+note}}:finish)
  const owner=await browser(),desk=await pair()
  await desk.call('state',{report:{cpuPercent:12,autoRun:true}})
  const s=await create(owner.call,'Note '+note,desk.id)
  const turn=await trigger(owner.call,s,cloud.services.schedules)
  const job=await until(async()=>(await owner.call('state')).jobs[0])
  assert.equal(job.from,owner.id)
  assert.equal(job.target,desk.id)
  assert.equal(job.action,'note')
  assert.equal(job.value,note)
  assert.equal(job.status,'pending')
  assert.equal(job.approvedUntil,undefined)
  assert.equal(job.canReview,true)
  const first=await owner.call('sessions',watch(turn))
  assert.equal(first.session.agent.pending,job.id)
  assert(first.events.some(e=>e.text==='Waiting for approval' && e.target===desk.id))
  assert(!(await desk.call('state')).jobs[0].approvedUntil)
  const approved=await owner.call('approve',{},job.id)
  assert(approved.job.approvedUntil>Date.now())
  const path='jobs/'+job.id+'/resolve'
  await desk.call(path,{status:'running'})
  const receipt='Saved on fixture PC'
  await desk.call(path,{status:'done',result:receipt})
  const {session}=await completed(owner.call,turn)
  const matches=session.agent.steps.filter(step=>step.jobId===job.id)
  assert.equal(matches.length,1)
  assert.equal(matches[0].state,'done')
  assert.equal(matches[0].detail,receipt)
  const final=await owner.call('sessions',watch(turn,first.cursor))
  assert.equal(final.events.filter(e=>e.text==='Receipt received').length,1)
  assert(final.ended)
  const {jobs}=await owner.call('state')
  assert.deepEqual(jobs.map(j=>[j.id,j.result]),[[job.id,receipt]])
})
