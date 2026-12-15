// The coordinator uses temporary data and a synthetic planner. Time advances
// only for the scheduler. No device control is performed.
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {cpSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Hub} from '../hub/core.js'
import {AgentRuntime} from '../hub/agent.js'
import {ChatSessions} from '../hub/sessions.js'
import {Metrics} from '../hub/metrics.js'
import {Schedules,nextTime} from '../hub/schedules.js'

const model={name:'Fixture',provider:'ollama',local:true,enabled:true}
const finish={tool:'finish',input:{},answer:'Checked'}
const now=Date.parse('2029-04-16T14:00:00Z'),step=300000,due=now+step
const firstAt=new Date(due).toISOString()
const timing={firstAt,timeZone:'UTC',minutes:5,cadence:'interval',name:'Morning report'}
const wait=async fn=>{
  for(let n=0;n<200;n++){
    if(fn()) return
    await delay(10)
  }
  assert.fail('Timed out waiting for the fixture')
}
function setup(t,plan=()=>finish){
  const dir=mkdtempSync(join(tmpdir(),'luma-agent-schedule-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  function start(folder){
    const hub=new Hub(folder,{hostPlatform:'macos'}),metrics=new Metrics(hub),calls=[]
    hub.ai={agentModel:()=>model,info:()=>model,settings:async()=>({configs:{}}),ready:()=>true,enabled:()=>true,
      agentCompletion:async(_,request,signal)=>{
        calls.push(JSON.parse(request.user))
        return {text:JSON.stringify(await plan(calls.length,signal))}
      }}
    hub.agent=new AgentRuntime(hub,metrics,{scanCLI:async()=>[]})
    const sessions=hub.sessions=new ChatSessions(hub,metrics)
    t.after(()=>sessions.close())
    const schedules=new Schedules(hub)
    const make=(options={},actor='mac')=>{
      schedules.handle({op:'createAgent',...timing,target:'mac',prompt:'Write a report',consent:true,
        revision:hub.agent.revision,...options},actor,now)
      return hub.data.schedules[0]
    }
    return {hub,metrics,make,sessions,schedules,calls,tick:ms=>schedules.tick(ms),drain:()=>wait(()=>sessions.active.size===0),
      action:(s,op,extra={})=>schedules.handle({id:s.id,op,...extra},'mac',now),
      restart:()=>{cpSync(folder,join(dir,'copy'),{recursive:true});return start(join(dir,'copy'))}}
  }
  return start(join(dir,'live'))
}

test('only an explicit owner grant schedules a task on one machine',t=>{
  const {hub,make}=setup(t)
  for(const options of [{consent:false},{consent:1},{revision:'changed'},{autoRun:true},{prompt:' '},
    {prompt:'AGENT: open Music'},{prompt:'x'.repeat(2001)},{firstAt:'bad'},{target:'unpaired'}])
    assert.throws(()=>make(options))
  const add=(account,name)=>hub.pair({code:hub.createInvite(account).code,platform:'android',
    capabilities:['note','timer'],name}).deviceId
  const own=add('owner','Office')
  const third=add(hub.manage({op:'create',name:'Friend'}).account.id,'Shared')
  hub.share(third,{deviceId:third,accountId:'owner',capabilities:['note']})
  assert.throws(()=>make({},own),{status:403})
  assert.throws(()=>make({},third),{status:403})
  assert.throws(()=>make({target:third}),{status:403})
  assert.throws(()=>make({prompt:'On Office, set a 4 minute timer'}),{status:400})
  assert.throws(()=>make({prompt:'Set a 2 minute timer then on Office, set a 3 minute timer'}),{status:400})
  assert.equal(hub.data.schedules.length,0)
  assert.equal(make({target:own}).template.target,own)
})

test('a late tick coalesces missed slots, creates independent chats and keeps twelve receipts',async t=>{
  const {hub,make,tick,calls,drain}=setup(t)
  const s=make()
  tick(due+step*100)
  await drain()
  assert.equal(s.history.length,1)
  assert.equal(s.history[0].scheduledAt,firstAt)
  assert.equal(Date.parse(s.nextAt),due+step*101)
  for(let n=101;n<=113;n++){
    tick(due+n*step)
    await drain()
    assert.equal(s.lastResult,'Complete')
  }
  assert.equal(calls.length,14)
  assert.equal(new Set(s.history.map(h=>h.chatId)).size,12)
  assert.equal(s.history.length,12)
  assert.equal(new Set(hub.data.chatRuns.map(r=>r.chatId)).size,14)
  assert(calls.every(p=>!p.previousMessages))
  assert.equal(hub.data.goals.length,0)
})

test('a pending job prevents overlap and interruption on restart never replays a due request',async t=>{
  const gate=Promise.withResolvers()
  const {hub,make,action,tick,drain,calls,restart}=setup(t,()=>gate.promise)
  const s=make()
  tick(due)
  await wait(()=>calls.length===1)
  tick(due+step*3)
  assert.equal(s.history.length,1)
  assert.equal(Date.parse(s.history[0].skippedAt),due+step)
  assert.throws(()=>action(s,'run'),{status:409})
  const copy=restart(),second=copy.hub.data.schedules[0]
  assert.equal(second.history[0].result,'Needs attention')
  assert.equal(copy.sessions.rows[0].state,'failed')
  copy.tick(due+step*3)
  assert.equal(copy.calls.length,0)
  gate.resolve(finish)
  await drain()
  assert.equal(hub.sessions.rows[0].state,'complete')
  assert.equal(s.lastResult,'Complete')
  copy.tick(due+step*4)
  await copy.drain()
  assert.equal(copy.calls.length,1)
  assert.equal(second.history.length,2)
  assert.notEqual(second.history[1].chatId,second.history[0].chatId)
})

test('changes to Agent permissions pause future work and require a fresh review',async t=>{
  const {make,hub,tick,action,calls,drain}=setup(t)
  const s=make(),revision=hub.agent.revision
  hub.agent.invalidate()
  assert.equal(s.needsConsent,true)
  assert.equal(s.status,'paused')
  tick(due)
  assert.deepEqual(calls,[])
  for(const op of ['run','resume']) assert.throws(()=>action(s,op),{status:409})
  const edit={...timing,revision,consent:true,name:'Renamed'}
  assert.throws(()=>action(s,'edit',edit),{status:409})
  edit.revision=hub.agent.revision
  assert.throws(()=>action(s,'edit',{...edit,prompt:'Change the task'}),{status:409})
  action(s,'edit',edit)
  assert.equal(s.needsConsent,false)
  assert.equal(s.status,'paused')
  action(s,'resume')
  tick(due)
  await drain()
  assert.equal(calls.length,1)
})

test('a removed destination pauses before sending any model input or machine request',t=>{
  const {make,hub,tick,calls}=setup(t)
  const target=hub.pair({code:hub.createInvite('owner').code,name:'Phone',platform:'android',capabilities:['note']}).deviceId
  const s=make({target})
  hub.unpair(target)
  tick(due)
  assert.equal(s.status,'paused')
  assert.equal(s.needsConsent,true)
  assert.equal(calls.length,0)
  assert.deepEqual(hub.data.jobs,[])
})

test('skip, run now, pause and delete preserve the original chat without scheduling a replay',async t=>{
  const {make,hub,tick,action,calls,drain}=setup(t)
  const s=make(),following=nextTime(s,due)
  action(s,'skip',{expectedNextAt:firstAt,expectedFollowingAt:following})
  tick(due)
  assert.equal(s.history.length,0)
  action(s,'run')
  await drain()
  assert.equal(s.nextAt,following)
  const run=s.history[0]
  assert.equal(run.manual,true)
  action(s,'pause')
  tick(due+step)
  action(s,'remove')
  assert.equal(hub.data.schedules.length,0)
  assert.equal(calls.length,1)
  const status=hub.sessions.handle('mac',{op:'status',chatId:run.chatId,turnId:run.id})
  assert.equal(status.scheduledPrompt,'Write a report')
  assert.equal(status.session.scheduleName,timing.name)
  assert.equal(status.result.reply,finish.answer)
})

test('a note containing a second device name stays literal and waits for human review',async t=>{
  const {make,hub,action,drain,calls,sessions}=setup(t)
  hub.pair({code:hub.createInvite('owner').code,name:'Office',platform:'android',capabilities:['timer']})
  const value='oranges then on Office, set a 3 minute timer'
  const s=make({prompt:'Note '+value})
  action(s,'run')
  await wait(()=>hub.data.jobs.length)
  const [job]=hub.data.jobs
  assert.equal(job.target,'mac')
  assert.equal(job.action,'note')
  assert.equal(job.status,'pending')
  assert.equal(job.value,value)
  assert.equal(job.approvedUntil,undefined)
  const item=s.history[0]
  sessions.handle('mac',{op:'stop',chatId:item.chatId,turnId:item.id})
  await drain()
  assert.equal(job.status,'cancelled')
  assert.equal(s.lastResult,'Stopped')
  assert.equal(hub.data.jobs.length,1)
  assert.equal(hub.data.notes.length,0)
  assert.equal(calls.length,0)
})

test('a due task waits for capacity without a phantom run or a second submission',async t=>{
  const gate=Promise.withResolvers()
  const {make,hub,tick,action,drain,calls}=setup(t,()=>gate.promise)
  const all=Array.from({length:7},(_,i)=>make({name:'Run '+i}))
  tick(due)
  const waiting=all.find(s=>s.waitingForChat)
  assert(waiting)
  assert.equal(waiting.history.length,0)
  assert.equal(waiting.nextAt,firstAt)
  assert.throws(()=>action(waiting,'run'),{status:429})
  tick(due)
  assert.equal(waiting.history.length,0)
  assert.equal(hub.sessions.active.size,6)
  gate.resolve(finish)
  await drain()
  assert.equal(calls.length,6)
  tick(due)
  await drain()
  assert.equal(waiting.waitingForChat,undefined)
  assert.equal(waiting.history.length,1)
  assert.equal(calls.length,7)
  tick(due)
  await drain()
  assert.equal(calls.length,7)
})

test('frequent scheduled runs cannot push personal chats out of history',async t=>{
  const {make,sessions,action,drain}=setup(t)
  const task={text:'Summarize this',chatId:randomUUID(),turnId:randomUUID(),target:'mac',agent:true}
  await sessions.ask('mac',task)
  const s=make()
  for(let n=0;n<81;n++){
    action(s,'run')
    await drain()
  }
  assert.equal(sessions.rows.length,33)
  assert.equal(sessions.handle('mac',{op:'status',...task}).result.reply,finish.answer)
  for(const item of s.history)
    assert.equal(sessions.handle('mac',{op:'status',chatId:item.chatId,turnId:item.id}).session.scheduleId,s.id)
})

test('a receipt counts only the scheduled turn and survives follow-ups and restart',async t=>{
  const {sessions,action,make,drain,restart}=setup(t)
  const s=make()
  action(s,'run')
  await drain()
  const [item]=s.history
  assert.equal(item.usage.calls,1)
  assert.equal(item.stepCount,0)
  assert(item.elapsedMs>=0)
  const frozen=structuredClone(item)
  await sessions.ask('mac',{agent:true,text:'Make a follow-up',chatId:item.chatId,turnId:randomUUID()})
  assert.deepEqual(item,frozen)
  assert.deepEqual(restart().hub.data.schedules[0].history,[frozen])
})
