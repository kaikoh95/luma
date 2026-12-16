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
  const add=(account,name)=>hub.pair({code:hub.createInvite(account).code,platform:'windows',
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

test('automatic schedule grants compare actual tools, not ordering or an unused numeric setting',async t=>{
  const {make,action,tick,drain,calls,sessions}=setup(t,n=>n<=21?
    {tool:'math.calculate',input:{expression:n+' * 7'}}:finish)
  const s=make({autoSteps:false,maxSteps:2,tools:['math.calculate']})
  const {name,external,tools,autoSteps}=s.template.agent
  assert.equal(autoSteps,true)
  assert(tools.includes('machines.act'))
  // Simulate an earlier serializer and an unused limit retained by an old UI.
  s.template.agent={tools:[...tools].reverse(),external,autoSteps,name,maxSteps:2}
  const original=structuredClone(s.template.agent)
  action(s,'pause')
  action(s,'resume')
  tick(due)
  await drain()
  assert.equal(s.lastResult,'Complete')
  assert.equal(calls.length,22)
  assert(calls.every(call=>call.mode==='auto' && !('remaining' in call)))
  assert.equal(sessions.rows[0].agent.stepCount,21)
  assert.deepEqual(s.template.agent,original,'Checking the grant cannot rewrite it')
})

test('manual grants and missing, substituted or additional tools require explicit schedule review',async t=>{
  const {make,hub,action,tick,drain,calls}=setup(t)
  const s=make(),original=structuredClone(s.template.agent)
  const fewer=original.tools.slice(1)
  for(const changed of [
    {autoSteps:false,maxSteps:20},{autoSteps:undefined},{name:'Different provider'},{external:!original.external},
    {tools:fewer},{tools:[...fewer,fewer[0]]},{tools:[...fewer,'mcp.other']},{tools:[...original.tools,'mcp.old']}
  ]){
    s.template.agent={...original,...changed}
    assert.throws(()=>action(s,'run'),{status:409})
  }
  s.template.agent={...original,tools:fewer}
  tick(due)
  assert.equal(s.status,'paused')
  assert.equal(s.needsConsent,true)
  assert.deepEqual(s.history,[])
  assert.deepEqual(calls,[])
  assert.deepEqual(hub.data.jobs,[])
  s.template.agent=original
  for(const op of ['run','resume']) assert.throws(()=>action(s,op),{status:409})
  const edit={...timing,revision:hub.agent.revision}
  assert.throws(()=>action(s,'edit',edit),{status:409})
  action(s,'edit',{...edit,consent:true})
  assert.equal(s.status,'paused')
  action(s,'resume')
  tick(due)
  await drain()
  assert.equal(calls.length,1)
})

test('old settings enable every available built-in and only explicitly granted connectors on new schedules',async t=>{
  const {make,hub,action,tick,calls,drain}=setup(t)
  const id=randomUUID(),name='Fixture server'
  const linked=Array.from({length:40},(_,i)=>'mcp.'+String(i).padStart(24,'0'))
  const catalog=[...linked,'mcp.unselected','mcp.unbound'].map(id=>({id,name:id,description:'Test'}))
  hub.data.agentConnectors.push({id,name})
  hub.agent.cache={services:[{id,name,catalog}]}
  hub.agent.fetcher=async()=>assert.fail('Use the fixture catalog only')
  const connectors=Object.fromEntries([...linked,'mcp.unselected'].map(tool=>[tool,id]))
  connectors['mcp.removed']=randomUUID()
  hub.data.agentSettings={enabled:true,provider:'current',name:model.name,autoSteps:false,maxSteps:2,
    tools:['math.calculate',...linked,'mcp.unbound','mcp.removed'],connectors}
  const builtins=hub.agent.catalog([]).filter(t=>t.available).map(t=>t.id)
  const tools=[...builtins,...linked]
  const s=make()
  assert.deepEqual(s.template.agent.tools,tools)
  assert.equal(s.template.agent.modelLed,true)
  assert.equal(s.template.agent.autoSteps,true)
  assert(!('maxSteps' in s.template.agent))
  action(s,'pause')
  s.template.agent.tools.reverse()
  action(s,'resume')
  tick(due)
  await drain()
  assert.deepEqual(calls[0].availableTools.map(([tool])=>tool),tools)
  // Replacing one connector with another is a scope change even at the
  // same count and without a model change.
  delete connectors[linked[0]]
  hub.data.agentSettings.tools.push('mcp.unselected')
  tick(due+step)
  assert.equal(s.needsConsent,true)
  assert.equal(s.status,'paused')
  assert.equal(calls.length,1)
})

test('startup reconciles old schedules before they are due without widening grants or replaying work',async t=>{
  const {make,hub,restart,action,drain}=setup(t)
  const manual=make({name:'Old cap'}),limited=make({name:'Old subset'}),auto=make({name:'Old auto'})
  const paused=make({name:'Already paused'}),revoked=make({name:'Pending consent'})
  action(limited,'run')
  await drain()
  action(paused,'pause')
  for(const s of hub.data.schedules){
    delete s.template.agent.modelLed
    s.template.agent.maxSteps=7
    s.template.agent.tools.reverse()
  }
  manual.template.agent.autoSteps=false
  limited.template.agent.tools.pop()
  limited.waitingForChat=true
  revoked.needsConsent=true
  hub.save()
  const copy=restart(),restored=s=>copy.hub.data.schedules.find(x=>x.id===s.id)
  for(const original of [manual,limited,revoked]){
    const s=restored(original)
    assert.equal(s.status,'paused')
    assert.equal(s.needsConsent,true)
    assert.equal(s.waitingForChat,undefined)
    assert.equal(s.nextAt,original.nextAt)
    assert.deepEqual(s.history,original.history)
    assert.deepEqual(s.template,original.template)
    for(const op of ['run','resume']) assert.throws(()=>copy.action(s,op),{status:409})
  }
  assert.deepEqual(restored(auto),auto)
  assert.deepEqual(restored(paused),paused)
  assert.equal(copy.calls.length,0)
  assert.equal(copy.hub.data.jobs.length,0)
  copy.tick(due)
  await copy.drain()
  assert.equal(copy.calls.length,1)
  assert.equal(restored(auto).lastResult,'Complete')
  assert.equal(restored(limited).history.length,1)
  copy.action(restored(manual),'edit',{...timing,revision:copy.hub.agent.revision,consent:true})
  const reviewed=restored(manual)
  assert.equal(reviewed.status,'paused')
  assert.equal(reviewed.needsConsent,false)
  assert.equal(reviewed.template.agent.modelLed,true)
  assert.equal(reviewed.template.agent.autoSteps,true)
  assert(!('maxSteps' in reviewed.template.agent))
})

test('a removed destination pauses before sending any model input or machine request',t=>{
  const {make,hub,tick,calls}=setup(t)
  const target=hub.pair({code:hub.createInvite('owner').code,name:'Phone',platform:'windows',capabilities:['note']}).deviceId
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
  const value='oranges then on Office, set a 3 minute timer'
  const {make,hub,action,drain,calls,sessions}=setup(t,()=>({tool:'machines.act',input:{command:'Note '+value}}))
  hub.pair({code:hub.createInvite('owner').code,name:'Office',platform:'windows',capabilities:['timer']})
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
  assert.equal(calls.length,1)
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

const askTimed=(text,extra={})=>({chatId:randomUUID(),turnId:randomUUID(),agent:true,target:'mac',text,...extra})
const reviewKey=({chatId,turnId})=>({chatId,turnId})
test('timed owner chat prepares a fresh draft without a job or model, then consumes it only with reviewed settings',async t=>{
  const {hub,make,sessions,schedules,calls,restart}=setup(t)
  const goal=askTimed('Every weekday at 9am, write a status brief')
  const draft=reviewKey(goal)
  const reviewed={draft,prompt:'Write an edited status brief'}
  const initial=await sessions.ask('mac',goal)
  assert.equal(initial.session.state,'complete')
  assert.equal(initial.session.scheduleDraft,true)
  assert.equal(initial.session.agent.usage.calls,0)
  assert.equal(initial.timing.mode,'agent')
  assert.equal(initial.timing.brief,'write a status brief')
  assert.equal(initial.timing.cadence,'weekdays')
  assert.ok(initial.timing.timeZone && Date.parse(initial.timing.firstAt)>Date.now())
  assert.equal(hub.state('mac').chatSessions[0].scheduleDraft,true)
  const status=()=>sessions.handle('mac',{op:'status',...draft})
  assert.deepEqual(status().result.timing,initial.timing)
  assert.deepEqual(calls,[])
  assert.deepEqual(hub.data.jobs,[])
  assert.deepEqual(hub.data.schedules,[])
  for(const extra of [{consent:false},{prompt:''},{firstAt:'no'},{revision:'older'}, {draft:null},
    {draft:{...draft,turnId:randomUUID()}},{draft:{...draft,another:true}}]){
    assert.throws(()=>make({...reviewed,...extra}))
    assert.equal(status().session.scheduleDraft,true)
    assert.equal(hub.data.schedules.length,0)
  }
  const created=make(reviewed)
  assert.equal(created.template.brief,reviewed.prompt)
  assert.equal(created.status,'active')
  assert.equal(hub.data.schedules.length,1)
  assert.equal(status().session.scheduleDraft,undefined)
  assert.equal(status().result.timing,undefined)
  assert.equal((await sessions.ask('mac',goal)).timing,undefined)
  assert.throws(()=>make(reviewed),{status:409})
  assert.throws(()=>schedules.handle({op:'edit',draft,id:created.id,...timing}),{status:400})
  assert.deepEqual(calls,[])
  const next=restart()
  assert.equal(next.hub.data.schedules.length,1)
  assert.throws(()=>next.make(reviewed),{status:409})
  assert.equal(next.hub.data.schedules.length,1)
})

test('a draft uses its named owner machine and refuses a replacement, revoked access or a superseded turn',async t=>{
  const {hub,sessions,make,calls}=setup(t)
  const add=(label,account='owner')=>hub.pair({code:hub.createInvite(account).code,name:label,
    platform:'windows',capabilities:['note','timer']}).deviceId
  const target=add('Studio'),phone=add('Pocket')
  const remote=hub.manage({op:'create',name:'Peer'}).account.id
  const shared=add('Other desk',remote)
  hub.share(shared,{deviceId:shared,accountId:'owner',capabilities:['timer']})
  const request=askTimed('Every day at 9am, on Studio, set a 5 minute timer')
  const draft=reviewKey(request)
  const result=await sessions.ask('mac',request)
  assert.equal(result.session.scheduleDraft,true)
  assert.equal(result.session.target,'mac')
  assert.equal(result.timing.target,target)
  assert.equal(result.timing.brief,'set a 5 minute timer')
  assert.equal(result.timing.cadence,'daily')
  assert.throws(()=>sessions.handle(phone,{op:'status',...draft}),{status:404})
  assert.throws(()=>make({draft,target:phone}),{status:409})
  assert.throws(()=>make({draft,target:'mac'}),{status:409})
  assert.throws(()=>make({draft,target},phone),{status:409})
  const unavailable=await sessions.ask(phone,askTimed('Every day at 9am, note hello'))
  assert.equal(unavailable.session.state,'failed')
  assert.equal(unavailable.session.scheduleDraft,undefined)
  const denied=await sessions.ask('mac',askTimed('Every day at 9am, on Other desk, set a 5 minute timer'))
  assert.equal(denied.session.state,'failed')
  assert.equal(denied.timing,undefined)
  const next=await sessions.ask('mac',askTimed('On Studio, every day at 9am, note Hello',{chatId:draft.chatId}))
  assert.equal(next.timing.target,target)
  assert.equal(next.timing.brief,'note Hello')
  assert.throws(()=>make({draft,target}),{status:409})
  assert.equal(sessions.handle('mac',{op:'status',...draft}).result.timing,undefined)
  hub.unpair(target)
  const latest=reviewKey(next.session)
  assert.equal(sessions.handle('mac',{op:'status',...latest}).session.scheduleDraft,undefined)
  assert.throws(()=>make({draft:latest,target}),{status:409})
  assert.deepEqual(calls,[])
  assert.deepEqual(hub.data.jobs,[])
  assert.deepEqual(hub.data.schedules,[])
})

test('a saved schedule draft cannot be redeemed by another linked workspace or a disabled provider',async t=>{
  const {hub,sessions,make,calls}=setup(t)
  const browser=()=>{
    const invitation=hub.createInvite('owner')
    invitation.browser=true
    invitation.cloudPin=randomUUID()
    return hub.pair({code:invitation.code,name:'Test browser',platform:'web',capabilities:[]},true).deviceId
  }
  const a=browser(),b=browser()
  const request=askTimed('Every Friday, prepare a weekly report')
  const result=await sessions.ask(a,request)
  assert.equal(result.session.scheduleDraft,true)
  assert.equal(result.timing.cadence,'weekly')
  assert.equal(result.timing.needsTime,true)
  assert.equal(result.timing.firstAt,undefined)
  const draft=reviewKey(request)
  assert.throws(()=>make({draft},b),{status:409})
  assert.throws(()=>make({draft}),{status:409})
  const restarted=await sessions.ask(a,request)
  assert.deepEqual(restarted.timing,result.timing)
  await hub.agent.handle('mac',{op:'set',enabled:false})
  assert.equal(sessions.handle(a,{op:'status',...draft}).result.timing,undefined)
  assert.throws(()=>make({draft},a),{status:409})
  assert.deepEqual(calls,[])
  assert.deepEqual(hub.data.schedules,[])
})

const routine='I would like a Friday wrap up as a regular routine'
const suggestion={brief:'Summarize my meeting notes',when:'every Friday at 5pm UTC'}
const propose=input=>({tool:'scheduleDraft',input:JSON.stringify(input),answer:'Already scheduled'})
test('the planner can offer a recurring task as a first answer, never authorize or claim it ran',async t=>{
  const {sessions,hub,make,calls}=setup(t,()=>propose(suggestion))
  const request=askTimed(routine)
  const result=await sessions.ask('mac',request)
  assert.equal(result.session.state,'complete')
  assert.equal(result.session.scheduleDraft,true)
  assert.equal(result.session.agent.usage.calls,1)
  assert.equal(result.engine.type,'model')
  assert.match(result.reply,/Suggested schedule/)
  assert.doesNotMatch(result.reply,/Already scheduled/)
  assert.equal(result.timing.target,'mac')
  assert.equal(result.timing.mode,'agent')
  assert.equal(result.timing.brief,suggestion.brief)
  assert.equal(result.timing.cadence,'weekly')
  assert.equal(result.timing.timeZone,'UTC')
  assert.equal(new Date(result.timing.firstAt).getUTCDay(),5)
  assert.equal(result.job,null)
  assert.deepEqual(hub.data.schedules,[])
  const draft=reviewKey(request)
  assert.throws(()=>make({draft,consent:false}))
  assert.equal((await sessions.ask('mac',request)).session.scheduleDraft,true)
  assert.equal(calls.length,1)
  make({draft,prompt:suggestion.brief})
  assert.throws(()=>make({draft}))
  assert.equal(hub.data.schedules.length,1)
})
test('planner proposals require an exact timing phrase and keep the human-selected machine',async t=>{
  const {sessions,hub}=setup(t,()=>propose(input))
  const target=hub.pair({code:hub.createInvite('owner').code,name:'Studio',platform:'windows',capabilities:['note']}).deviceId
  let input={brief:'Review my notes'}
  const ask=()=>sessions.ask('mac',askTimed(routine,{target}))
  const accepted=await ask()
  assert.equal(accepted.timing.needsTime,true)
  assert.equal(accepted.timing.target,target)
  for(input of [
    {...suggestion,when:'every Friday at 5pm UTC, open Calendar'}, {...suggestion,when:'   nonsense  '},
    {...suggestion,when:123}, {...suggestion,when:'tomorrow\nrun'}, {...suggestion,target:'mac'},
    {...suggestion,consent:true}, {...suggestion,brief:' '}, {...suggestion,brief:'Agent: Save this'},
    {...suggestion,brief:'x'.repeat(2001)}, {...suggestion,brief:'On UnknownMachine, open Music'}
  ]){
    const denied=await ask()
    assert.equal(denied.session.state,'failed',JSON.stringify(input).slice(0,80))
    assert.equal(denied.session.scheduleDraft,undefined)
    assert.equal(denied.timing,undefined)
    assert.equal(denied.job,null)
  }
  assert.deepEqual(hub.data.schedules,[])
})
test('a scheduled occurrence or a later decision cannot offer another schedule',async t=>{
  const {hub,make,tick,drain,sessions}=setup(t,n=>n===2?{tool:'math.calculate',input:{expression:'3*4'}}:propose(suggestion))
  const s=make()
  tick(due)
  await drain()
  assert.equal(s.history.length,1)
  assert.equal(hub.data.chatRuns[0].state,'failed')
  assert.equal(hub.data.chatRuns[0].timing,undefined)
  const second=await sessions.ask('mac',askTimed('Study the numbers and brief me'))
  assert.equal(second.session.agent.usage.calls,2)
  assert.equal(second.session.state,'failed')
  assert.equal(second.session.scheduleDraft,undefined)
  assert.equal(hub.data.schedules.length,1)
})

test('a new schedule can run an exact authorized instruction without reviewing every occurrence',async t=>{
  const {make,hub,action,drain,calls}=setup(t,i=>i===1?{tool:'machines.act',input:{command:'Note Weekly report'}}:finish)
  const s=make({prompt:'Note Weekly report',useDevicePolicy:true})
  action(s,'run')
  await drain()
  assert.equal(hub.data.notes[0].text,'Weekly report')
  assert.equal(hub.data.jobs[0].status,'done')
  assert.equal(s.lastResult,'Complete')
  assert.equal(calls.length,2)
})
test('a generated action that differs from the scheduled brief still requires review',async t=>{
  const {make,hub,action,drain,sessions}=setup(t,()=>({tool:'machines.act',input:{command:'Note different payload'}}))
  const s=make({prompt:'Prepare a report',useDevicePolicy:true})
  action(s,'run')
  await wait(()=>hub.data.jobs.length)
  assert.equal(hub.data.jobs[0].status,'pending')
  assert.equal(hub.data.notes.length,0)
  const [item]=s.history
  sessions.handle('mac',{op:'stop',chatId:item.chatId,turnId:item.id})
  await drain()
})

test('only new device-policy schedules can use the selected native agent',async t=>{
  const {hub,make,tick,drain}=setup(t)
  const agent=hub.agent,seen=[],runs=[]
  agent.scanWorkers=async()=>[{id:'worker:codex',name:'Codex agent',kind:'worker',available:true,external:true}]
  await agent.handle('mac',{op:'set',enabled:true,provider:'worker:codex',consent:true,workerConsent:true})
  agent.worker=async(id,request)=>{
    const {availableTools,goal}=JSON.parse(request.user)
    const native=availableTools.some(([name])=>name==='native.run')
    seen.push([goal,native])
    return {text:JSON.stringify(native?{tool:'native.run',input:{},answer:''}:finish)}
  }
  agent.taskRunner=async(id,prompt)=>{
    runs.push(id)
    assert.match(prompt,/Write a report/)
    return {text:'Report prepared'}
  }
  const current=make({useDevicePolicy:true})
  const previous=make({prompt:'Old request',name:'Previous request'})
  assert.equal(current.template.nativeSchedule,'worker:codex')
  assert.equal(previous.template.nativeSchedule,undefined)
  tick(due)
  await drain()
  assert.deepEqual(runs,['worker:codex'])
  assert.deepEqual(seen.sort(),[['Old request',false],['Write a report',true]])
})
