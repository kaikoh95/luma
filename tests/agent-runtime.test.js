import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {start} from '../hub/server.js'
const decide=(tool,input={})=>({tool,input:JSON.stringify(input),answer:''})
const done=answer=>({tool:'finish',input:'{}',answer})
const ask=(text,extra={})=>({text,agent:true,chatId:randomUUID(),turnId:randomUUID(),target:'mac',...extra})
const until=async condition=>{
  for(let i=0;i<150;i++){if(condition()) return;await delay(15)}
  assert.fail('Expected task transition')
}
async function setup(t,choices=[],options={}){
  const dir=mkdtempSync(join(tmpdir(),'luma-agent-')),calls=[],executions=[]
  const think=async(input,args,signal)=>{
    if(args[0]==='--check') return {available:true}
    if(args[0]==='--navigate'){
      calls.push({navigation:input.text})
      return choices.shift()
    }
    if(args[0]!=='--agent') return {action:'chat',reply:'Standard mode'}
    const prompt=JSON.parse(input.text)
    calls.push(prompt)
    const item=choices.shift()
    return typeof item==='function'?item(prompt,signal):item||done('Done')
  }
  const clients=[{id:'claude',name:'Claude Code',available:true,detail:'test'},{id:'codex',name:'Codex',available:false,detail:'test'}]
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],think,hostPlatform:'macos',
    sample:()=>({cores:4}),catalog:{apps:['Calendar','Notes'],browsers:['Safari']},
    providerFetch:async()=>Response.json({models:[]}),providerKey:null,
    execute:async input=>{executions.push(input);return {ok:true,result:'Verified opening'}},
    agentOptions:{receiptTimeout:2500,scanCLI:async()=>clients,cli:async()=>{throw Error('unexpected external call')},...options}})
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  const {hub}=app
  const pair=(accountId='owner',platform='web')=>{
    const invitation=hub.createInvite(accountId)
    const browser=platform==='web'
    invitation.browser=browser
    return hub.pair({code:invitation.code,name:'Test',platform,capabilities:browser?[]:['note','timer']},browser).deviceId
  }
  const activity=(self,input,op='status')=>hub.sessions.handle(self,{op,chatId:input.chatId,turnId:input.turnId})
  return {app,hub,calls,executions,pair,activity,sessions:hub.sessions,agent:hub.agent}
}

test('iterates on tool observations, reports per-chat usage, verifies edited output and forgets the exact workspace',async t=>{
  const {agent,hub,sessions,calls,pair,activity}=await setup(t,[
    decide('math.calculate',{expression:'87 * 43'}),
    prompt=>{
      assert.match(prompt.observations,/3741/)
      return decide('files.write',{name:'totals.txt',text:'Total 3741'})
    },
    decide('files.edit',{name:'totals.txt',find:'Total',replace:'Result'}),
    done('Result 3741')
  ])
  const sender=pair(),other=pair(),input=ask('Calculate and record the result.')
  const result=await sessions.ask(sender,input)
  assert.match(result.reply,/^Result 3741/)
  assert.equal(result.session.state,'complete')
  assert.equal(result.session.agent.steps.length,3)
  assert.equal(calls.length,4)
  const [file]=result.session.agent.files
  const read={op:'read',chatId:input.chatId,name:file.name}
  assert.deepEqual(await agent.handle(sender,read),{name:file.name,sha256:file.sha256,text:'Result 3741'})
  await assert.rejects(agent.handle(other,read),{status:404})
  assert.equal((await sessions.ask(sender,input)).reply,result.reply)
  assert.equal(calls.length,4)
  const row=hub.data.usage.owner.sessions[0]
  assert.equal(row.calls,4)
  assert.equal(row.requests,1)
  assert.equal(row.id,input.chatId)
  await activity(sender,input,'forget')
  assert.deepEqual(await agent.tools.files({self:sender,chatId:input.chatId}),[])
  await assert.rejects(agent.handle(sender,read),{status:404})
})

test('literal formulas bind the exact calculator receipt to the saved bytes without a model transcription',async t=>{
  const {sessions,agent,calls,pair}=await setup(t,[decide('files.write',{name:'wrong.txt',text:'3742'})])
  const self=pair()
  for(const [question,name,expected] of [
    ['Calculate 87 * 43 using the calculator tool and then save the result to totals.txt.','totals.txt','3741'],
    ['Please compute (6 + 4) × 8 ÷ 2, then write only the numeric answer as value.json','value.json','40'],
    ['Evaluate −2^3 + 5.125 and save the answer in my_notes.md','my_notes.md','-2.875'],
    ['Use the calculator to compute 1.25e2 / 4, store the total into 结果.txt','结果.txt','31.25']
  ]){
    const input=ask(question),result=await sessions.ask(self,input)
    assert.equal(result.session.state,'complete')
    assert.equal(result.engine.name,'Calculator')
    assert.equal(result.session.agent.usage.calls,0)
    assert.equal(result.session.agent.steps[0].detail,expected)
    assert.equal(result.reply,expected+'\n\nSaved and verified · '+name)
    const read={op:'read',chatId:input.chatId,name}
    assert.equal((await agent.handle(self,read)).text,expected)
    assert.equal((await sessions.ask(self,input)).reply,result.reply)
    const duplicate=await sessions.ask(self,ask('Compute 1 + 2 then save the result as '+name,{chatId:input.chatId}))
    assert.equal(duplicate.session.state,'failed')
    assert.equal((await agent.handle(self,read)).text,expected)
  }
  assert.equal((await sessions.ask(self,ask('Calculate 1 + 2 * 4'))).reply,'9')
  assert.equal(calls.length,0)
})

test('calculator file handoff respects permissions, invalid formulas and the manual limit',async t=>{
  const {sessions,agent,calls,pair}=await setup(t)
  const self=pair()
  const input=()=>ask('Compute (42 + 3) / 9 then save the answer to output.txt')
  const invalid=await sessions.ask(self,ask('Calculate 1 / 0 and save the result to a.txt'))
  assert.equal(invalid.session.state,'failed')
  assert.deepEqual(invalid.session.agent.files,[])
  for(const tools of [['math.calculate'],['files.write'],['math.calculate','files.write']]){
    await agent.handle('mac',{op:'set',enabled:true,provider:'current',consent:true,tools,maxSteps:2})
    const answer=await sessions.ask(self,input())
    assert.equal(answer.session.state,'failed')
    assert.equal(answer.session.agent.steps.length,tools.length-1)
    assert.deepEqual(answer.session.agent.files,[])
  }
  assert.equal(calls.length,0)
})

test('formatting, other goals and edits remain open-ended model requests',async t=>{
  const {sessions,calls}=await setup(t)
  for(const request of [
    'Compute 33 / 8 and round to two places then save the result in rounded.txt',
    'Calculate 7 * 8 then save the result to a.txt and explain it',
    'Calculate 7 * 8 then save the result to a.txt unless the file exists',
    'Compute 4 then edit the total in a.txt'
  ]){
    await sessions.ask('mac',ask(request))
    assert.equal(calls.at(-1).goal,request)
  }
})

test('descriptions, credentials, discovery and tool grants stay local and owner-scoped',async t=>{
  const {hub,agent,sessions,pair,calls}=await setup(t)
  const sender=pair(),member=hub.manage({op:'create',name:'Friend'}).account,guest=pair(member.id)
  const first=await agent.handle('mac',{op:'describe'})
  assert(first.providers.some(p=>p.id==='claude' && p.available))
  for(const op of ['set','add','remove','describe','scan']) await assert.rejects(agent.handle(sender,{op}),{status:403})
  assert.equal(hub.state(guest).agent,undefined)
  await assert.rejects(sessions.ask(guest,ask('Use Agent')),{status:403})
  await assert.rejects(sessions.ask(guest,ask('Agent: do it',{agent:false})),{status:403})
  const request={op:'set',enabled:true,tools:['files.list'],maxSteps:3,provider:'current',consent:true}
  for(const extra of [{consent:false},{tools:[]},{maxSteps:22},{tools:['arbitrary']},{provider:'codex'},{provider:'unknown'}])
    await assert.rejects(agent.handle('mac',{...request,...extra}),{status:400})
  await agent.handle('mac',{...request,enabled:false})
  await assert.rejects(sessions.ask(sender,ask('go')),{status:403})
  assert.equal(calls.length,0)
  assert.equal((await sessions.ask(sender,ask('What causes rainfall?',{agent:false}))).reply,'Standard mode')
})

test('targeted device request waits for the actual receipt before finishing, no duplicate execution',async t=>{
  const {hub,executions,calls,sessions,pair}=await setup(t)
  const sender=pair()
  const input=ask('Agent: Open Calendar',{agent:false})
  const activityReply=await sessions.ask(sender,input)
  assert.equal(activityReply.session.state,'complete')
  assert.equal(calls.length,0)
  assert.equal(activityReply.reply,'Verified opening')
  assert.equal(executions.length,1)
  assert.equal(hub.data.jobs[0].status,'done')
  assert.equal((await sessions.ask(sender,input)).session.agent.steps[0].jobId,hub.data.jobs[0].id)
  assert.equal(executions.length,1)
})

test('a generated machine action can only advance after authorization and the receiving phone receipt',async t=>{
  const choices=[]
  const {hub,calls,sessions,pair,activity}=await setup(t,choices)
  const sender=pair(),phone=pair('owner','android')
  choices.push(decide('machines.inspect'),decide('machines.act',{machine:phone,command:'Set a 2 minute timer'}),done('Timer started'))
  const input=ask('Plan a short focus break',{background:true})
  const first=await sessions.ask(sender,input)
  const pending=hub.data.jobs[0]
  assert(first.background)
  assert.equal(pending.target,phone)
  assert.equal(pending.status,'pending')
  assert.equal(pending.approvedUntil,undefined)
  assert.equal(first.session.agent.pending,pending.id)
  assert.equal(calls.length,2)
  await hub.approveOwn(sender,pending.id)
  assert(pending.approvedUntil)
  await hub.resolve(phone,pending.id,{status:'running'})
  await hub.resolve(phone,pending.id,{status:'done',result:'Two-minute timer started'})
  await until(()=>activity(sender,input).result)
  assert.match(calls[2].observations,/Two-minute timer started/)
  assert.equal(activity(sender,input).result.reply,'Timer started')
  assert.equal(activity(sender,input).session.agent.pending,undefined)
})

test('disabling the agent while it waits withdraws the proposal and prevents a late action',async t=>{
  const {hub,sessions,agent,executions,activity}=await setup(t,[decide('machines.act',{command:'Open Calendar'})])
  const input=ask('Please help me plan my day',{background:true})
  const turn=await sessions.ask('mac',input)
  assert.equal(turn.session.state,'running')
  assert.equal(hub.data.jobs[0].status,'pending')
  await agent.handle('mac',{op:'set',enabled:false})
  assert.equal(activity('mac',input).session.state,'stopped')
  assert.equal(hub.data.jobs[0].status,'cancelled')
  assert.equal(executions.length,0)
  await until(()=>!sessions.active.size)
})

test('provider calls are opt-in, accounted individually and rejected when the tool is not granted',async t=>{
  const calls=[]
  const {agent,hub,sessions}=await setup(t,[],{cli:async(id,prompt)=>{
    calls.push(id)
    return {text:JSON.stringify(calls.length===1?decide('notes.search',{query:'anything'}):done('No access')),usage:{input:8,output:2}}
  }})
  await agent.handle('mac',{op:'set',enabled:true,provider:'claude',tools:['math.calculate'],maxSteps:3,consent:true})
  const reply=await sessions.ask('mac',ask('Check my notes'))
  assert.equal(reply.session.state,'failed')
  assert.deepEqual(calls,['claude','claude'])
  const row=hub.data.usage.owner.total
  assert.equal(row.external,2)
  assert.equal(row.unpriced,2)
  assert.equal(row.input,16)
})

test('steering cancels the original worker before accepting its late tool call',async t=>{
  const held=Promise.withResolvers()
  let abort
  const {sessions,activity,hub}=await setup(t,[(_,signal)=>{abort=signal;return held.promise},done('New plan')])
  const task=ask('Write an itinerary',{background:true})
  const first=await sessions.ask('mac',task)
  assert(first.background)
  const pending=sessions.ask('mac',ask('Only summarize',{chatId:task.chatId,steer:true,previousTurnId:task.turnId}))
  assert.equal(abort.aborted,true)
  held.resolve(decide('files.write',{name:'stale.txt',text:'Do not create me.'}))
  const updated=await pending
  assert.equal(updated.reply,'New plan')
  assert.equal(activity('mac',task).session.state,'stopped')
  assert.deepEqual(await hub.agent.tools.files({self:'mac',chatId:task.chatId}),[])
})

test('an early completion claim is checked against the requested file and repaired before success',async t=>{
  let scans=0
  const {sessions,calls,agent}=await setup(t,[
    done('I saved it.'),
    decide('files.write',{name:'result.md',text:'Verified'}),
    done('Done')
  ],{scanCLI:async()=>{scans++;return []}})
  const input=ask('Create result.md')
  const response=await sessions.ask('mac',input)
  assert.equal(response.session.state,'complete')
  assert.deepEqual(calls[1].outstanding,['Create or update result.md in the workspace.'])
  assert.match(response.reply,/result\.md/)
  assert.equal((await agent.handle('mac',{op:'read',chatId:input.chatId,name:'result.md'})).text,'Verified')
  assert.equal(scans,0)
})

test('an unverified file claim remains failed even if the model repeats itself',async t=>{
  const {sessions,agent,calls}=await setup(t,Array(4).fill(done('Saved result.md')))
  await agent.handle('mac',{op:'set',enabled:true,provider:'current',tools:['math.calculate'],maxSteps:3,consent:true})
  const task=ask('Create result.md')
  const response=await sessions.ask('mac',task)
  assert.equal(response.session.state,'failed')
  assert.match(response.reply,/could not verify/)
  assert.equal(calls.length,3)
  assert.deepEqual((await agent.handle('mac',{op:'files',chatId:task.chatId})).files,[])
})

test('regular messages keep chat files accessible after the original Agent turn is evicted',async t=>{
  const {hub,sessions,agent,activity}=await setup(t,[decide('files.write',{name:'test.txt',text:'saved'}),done('Done')])
  const task=ask('Create test.txt')
  await sessions.ask('mac',task)
  const followup=ask('Hi',{chatId:task.chatId,agent:false})
  await sessions.ask('mac',followup)
  for(let i=0;i<79;i++) await sessions.ask('mac',ask('Hi',{agent:false}))
  assert(!hub.data.chatRuns.some(r=>r.turnId===task.turnId))
  assert.equal((await agent.handle('mac',{op:'read',chatId:task.chatId,name:'test.txt'})).text,'saved')
  await activity('mac',followup,'forget')
  assert.deepEqual(await agent.tools.files({self:'mac',chatId:task.chatId}),[])
})

test('named browser navigation resolves a real destination and returns the action receipt',async t=>{
  const {hub,calls,sessions,executions}=await setup(t,[{url:'https://www.reddit.com',question:''}])
  const task=ask('Open Safari and go to Reddit')
  const result=await sessions.ask('mac',task)
  assert.equal(result.session.state,'complete')
  assert.equal(result.reply,'Verified opening')
  assert.deepEqual(calls,[{navigation:task.text}])
  assert.equal(executions.length,1)
  assert.equal(executions[0].action,'browse')
  assert.deepEqual(JSON.parse(executions[0].value),{browser:'Safari',url:'https://www.reddit.com/'})
  assert.equal(hub.data.jobs[0].status,'done')
  assert.equal(hub.data.usage.owner.total.calls,1)
})

test('a missing grant or ambiguous destination cannot complete as a successful launch',async t=>{
  const {agent,calls,sessions,executions}=await setup(t,[{url:'',question:'Which site?'}])
  const ambiguous=await sessions.ask('mac',ask('Open Safari and go to that site'))
  assert.equal(ambiguous.session.state,'failed')
  assert.equal(calls.length,1)
  await agent.handle('mac',{op:'set',enabled:true,provider:'current',tools:['files.list'],maxSteps:3,consent:true})
  const blocked=await sessions.ask('mac',ask('Open Calendar'))
  assert.equal(blocked.session.state,'failed')
  assert.match(blocked.reply,/machine actions/)
  assert.equal(calls.length,1)
  assert.equal(executions.length,0)
})

test('machine inspection returns actual resource status even when the model omits it',async t=>{
  const {sessions,calls}=await setup(t,[done('Done.')])
  const reply=await sessions.ask('mac',ask('Show my connected machines'))
  assert.match(calls[0].observations,/machines.inspect/)
  assert.match(reply.reply,/Online/)
})

test('Agent offers one eligible handoff under pressure, then follows the receiving machine receipt',async t=>{
  const {hub,sessions,pair,activity,executions,calls}=await setup(t)
  const owner=pair(),phone=pair('owner','android')
  hub.pool.record('mac',{cpuPercent:96})
  hub.pool.record(phone,{cpuPercent:10,autoRun:true})
  const task=ask('Set a 3 minute timer',{advise:true})
  const preview=await sessions.ask(owner,task)
  assert.equal(preview.session.state,'review')
  assert.equal(preview.job,null)
  assert.equal(hub.data.jobs.length,0)
  assert.equal((await sessions.ask(owner,task)).offerId,preview.offerId)
  const [choice]=hub.pool.state(owner).offers
  assert.equal(choice.autoRun,true)
  assert.equal(sessions.list(owner)[0].offerId,choice.id)
  assert.equal(sessions.list(phone).length,0)
  assert.equal(choice.alternative,phone)
  assert.equal(hub.pool.state(phone).offers.length,0)
  const approve=()=>hub.pool.decide(owner,{id:preview.offerId,target:phone,approve:true})
  hub.pool.record(phone,{cpuPercent:95,autoRun:true})
  assert.throws(approve,{status:409})
  hub.pool.record(phone,{cpuPercent:11,autoRun:true})
  const {job}=await approve()
  assert(job.approvedUntil)
  assert.equal(job.target,phone)
  assert.equal(sessions.list(owner)[0].offerId,undefined)
  assert.throws(approve,{status:409})
  assert.equal(activity(owner,task).session.state,'waiting')
  await hub.resolve(phone,job.id,{status:'running'})
  await hub.resolve(phone,job.id,{status:'done',result:'Timer started on phone'})
  const received=activity(owner,task)
  assert.equal(received.session.state,'complete')
  assert.equal(received.session.target,phone)
  assert.equal(received.result.reply,'Timer started on phone')
  assert.equal(hub.data.jobs.length,1)
  assert.equal(executions.length+calls.length,0)
})

test('Agent handoff respects an explicitly named machine, cancellation and later revocation',async t=>{
  const {agent,hub,sessions,pair}=await setup(t)
  const owner=pair(),phone=pair('owner','android')
  hub.pool.record('mac',{cpuPercent:99})
  hub.pool.record(phone,{cpuPercent:8,autoRun:true})
  const direct=await sessions.ask(owner,ask('On my Mac, Note hello',{advise:true}))
  assert.equal(direct.session.state,'complete')
  assert.equal(direct.session.target,'mac')
  assert.equal(hub.pool.state(owner).offers.length,0)
  const command='Set a 3 minute timer'
  const first=await sessions.ask(owner,ask(command,{advise:true}))
  assert.equal(first.session.state,'review')
  hub.pool.decide(owner,{id:first.offerId,target:null})
  const second=await sessions.ask(owner,ask(command,{advise:true}))
  await agent.handle('mac',{op:'set',enabled:false})
  assert.equal(hub.pool.state(owner).offers.length,0)
  assert.throws(()=>hub.pool.decide(owner,{id:second.offerId,target:phone,approve:true}),{status:409})
  assert.equal(hub.data.jobs.length,1)
})
