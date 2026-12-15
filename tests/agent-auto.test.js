import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {start} from '../hub/server.js'

const call=(tool,input={})=>({tool,input:JSON.stringify(input),answer:''})
const calculate=n=>call('math.calculate',{expression:String(n)+' * 7'})
const done=(answer='All done.')=>({tool:'finish',answer,input:'{}'})
const ask=(text,extra={})=>({chatId:randomUUID(),turnId:randomUUID(),agent:true,target:'mac',text,...extra})
const resume=task=>ask('Continue',{chatId:task.chatId,resumeTurnId:task.turnId})
const until=async fn=>{
  for(let i=0;i<240;i++){
    if(fn()) return
    await delay(10)
  }
  assert.fail('Expected the task to change state')
}

// Exercise the real session worker, ephemeral storage and normal grants.
// Model choices, discovery, model servers and device actions are all fixtures.
async function fixture(t,decide,settings={}){
  const dir=mkdtempSync(join(tmpdir(),'luma-auto-')),prompts=[],executions=[]
  const think=async(input,args,signal)=>{
    if(args[0]==='--check') return {available:true}
    assert.equal(args[0],'--agent')
    const prompt=JSON.parse(input.text)
    prompts.push(prompt)
    assert(prompts.length<120,'Fixture did not stop')
    return decide(prompts.length,prompt,signal)
  }
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],hostPlatform:'macos',think,sample:()=>({cores:4}),
    catalog:{apps:['Calendar'],browsers:[]},providerKey:null,providerFetch:async()=>Response.json({models:[]}),
    execute:async input=>{executions.push(input);return {ok:true,result:'Opened the fixture app'}},
    agentOptions:{receiptTimeout:1800,scanCLI:async()=>[],scanApps:async()=>[],scanWorkers:async()=>[]}})
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  const {hub}=app,{agent,sessions}=hub
  const config={op:'set',enabled:true,provider:'current',maxSteps:2,autoSteps:true,consent:true,
    tools:['math.calculate','files.write','files.read','files.edit','files.list','machines.act','notes.search'],...settings}
  await agent.handle('mac',config)
  const pair=(account='owner')=>{
    const invite=hub.createInvite(account)
    return hub.pair({code:invite.code,name:'Test phone',platform:'android',capabilities:['note','timer']}).deviceId
  }
  const run=task=>sessions.ask('mac',task)
  const status=task=>sessions.handle('mac',{op:'status',chatId:task.chatId,turnId:task.turnId})
  return {run,pair,status,agent,hub,sessions,prompts,executions,config}
}

test('Auto passes 20 rounds, verifies an early deliverable after log compaction and bounds prompts',async t=>{
  const {hub,run,prompts}=await fixture(t,n=>n===1?call('files.write',{name:'total.md',text:'Result'}):
    n<=48?calculate(n):done('Checked the calculations.'))
  const result=await run(ask('Use the calculator and create total.md'))
  const {agent}=result.session
  assert.equal(result.session.state,'complete')
  assert.equal(agent.autoSteps,true)
  assert.equal(agent.rounds,49)
  assert.equal(agent.stepCount,48)
  assert.equal(agent.steps.length,32)
  assert.equal(agent.resume,false)
  assert.ok(!agent.steps.some(step=>step.title==='Save text'))
  assert.match(result.reply,/total\.md/)
  assert.equal(prompts.length,49)
  assert.ok(prompts.every(p=>p.mode==='auto' && !('remaining' in p) &&
    p.completed.length<=6 && p.observations.length<=3000 && p.availableTools.length))
  assert.ok(prompts.at(-1).verified.includes('total.md'))
  assert.deepEqual(prompts.at(-1).outstanding,[])
  assert.equal(hub.data.usage.owner.total.calls,49)
})

test('manual final round cannot run a tool, and Continue uses a verified sender, target and prior turn',async t=>{
  const {run,prompts,pair,sessions,hub}=await fixture(t,n=>n===1?calculate(n):
    n<=3?call('files.write',{name:'results.md',text:'Verified result'}):done(),{autoSteps:false})
  const input=ask('Use the calculator and create results.md')
  const first=await run(input)
  assert.equal(first.session.state,'failed')
  assert.equal(first.session.agent.autoSteps,false)
  assert.equal(first.session.agent.resume,true)
  assert.equal(first.session.agent.checkpoint,undefined)
  assert.equal(first.session.agent.files.length,0)
  assert.match(first.reply,/step limit/)
  assert.deepEqual(prompts.map(p=>p.remaining),[2,1])
  assert.deepEqual(prompts[1].availableTools,[])
  const continuation=resume(input),phone=pair(),member=pair(hub.manage({op:'create',name:'Member'}).account.id)
  for(const extra of [{chatId:randomUUID()},{resumeTurnId:randomUUID()},{target:phone}])
    await assert.rejects(run({...continuation,...extra}),{status:409})
  for(const extra of [{agent:false},{steer:true},{resumeTurnId:123}])
    await assert.rejects(run({...continuation,...extra}),{status:400})
  await assert.rejects(sessions.ask(phone,continuation),{status:409})
  await assert.rejects(sessions.ask(member,continuation),{status:403})
  const second=await run(continuation)
  assert.equal(second.session.state,'complete')
  assert.equal(second.session.agent.resume,false)
  assert.equal(prompts[2].goal,input.text)
  assert.equal(prompts[2].continued,true)
  assert.deepEqual(prompts[2].outstanding,['Create or update results.md in the workspace.'])
  assert.match(prompts[2].previousWork.join('\n'),/7/)
  assert.deepEqual(prompts[3].outstanding,[])
  assert.match(second.reply,/results.md/)
  assert.equal((await run(continuation)).reply,second.reply)
  await assert.rejects(run({...continuation,resumeTurnId:randomUUID()}),{status:409})
  await assert.rejects(run(resume(input)),{status:409})
  await assert.rejects(run(resume(continuation)),{status:409})
  assert.equal(prompts.length,4)
})

test('Auto stops equivalent results and repeated lookups, and checks missing deliverables on early finish',async t=>{
  const {run,prompts}=await fixture(t,n=>n<=4?call('notes.search',{query:'no such note '+n}):
    n<=7?call('files.list'):done('I already saved missing.md'))
  const absent=await run(ask('Find the phrase in my notes'))
  assert.equal(absent.session.state,'failed')
  assert.equal(absent.session.agent.resume,true)
  assert.match(absent.reply,/no new information/)
  assert.equal(prompts.length,4)
  const cycle=await run(ask('Review my files'))
  assert.match(cycle.reply,/repeating a step/)
  assert.equal(cycle.session.agent.steps.length,1)
  assert.equal(prompts.length,7)
  const impossible=await run(ask('Create missing.md'))
  assert.equal(impossible.session.state,'failed')
  assert.match(impossible.reply,/could not verify.*missing\.md/)
  assert.equal(impossible.session.agent.resume,true)
  assert.equal(prompts.length,10)
})

test('an editable follow-up reaches the planner separately and requires new proof of a requested edit',async t=>{
  const name='plan.md',followUp='Please update plan.md with my revised travel dates.'
  const sequence=[call('files.write',{name,text:'Monday'}),call('files.write',{name,text:'Monday'}),
    done('The revision is saved.'),call('files.edit',{name,find:'Monday',replace:'Tuesday'}),done()]
  const {run,prompts,agent}=await fixture(t,n=>sequence[n-1])
  const input=ask('Create plan.md for a trip')
  const first=await run(input)
  assert.equal(first.session.agent.resume,true)
  const updated=await run({...resume(input),text:followUp})
  assert.equal(updated.session.state,'complete')
  assert.equal(prompts[2].goal,input.text)
  assert.equal(prompts[2].followUp,followUp)
  assert.deepEqual(prompts[3].outstanding,['Create or update plan.md in the workspace.'])
  assert.deepEqual(prompts[4].outstanding,[])
  assert.equal((await agent.handle('mac',{op:'read',chatId:input.chatId,name})).text,'Tuesday')
})

test('Auto may reread changed files, blocks oscillating edits before writing and retains proof on resume',async t=>{
  const name='draft.md',read=call('files.read',{name})
  const sequence=[call('files.write',{name,text:'First'}),read,
    call('files.edit',{name,find:'First',replace:'Second'}),read,
    call('files.edit',{name,find:'Second',replace:'First'}),
    call('files.write',{name,text:'First'}),done()]
  const {run,prompts,agent}=await fixture(t,n=>sequence[n-1])
  const input=ask('Create draft.md and check the changes')
  const first=await run(input)
  assert.equal(first.session.agent.steps.length,4)
  assert.match(prompts[4].observations,/Second/)
  assert.match(first.reply,/previous file version/)
  assert.equal(first.session.agent.resume,true)
  const next=resume(input)
  const again=await run(next)
  assert.equal(again.session.state,'failed')
  assert.equal(again.session.agent.steps.length,0)
  const finish=await run(resume(next))
  assert.equal(finish.session.state,'complete')
  assert.equal(prompts.at(-1).goal,input.text)
  assert.match(finish.reply,/draft.md/)
  assert.equal((await agent.handle('mac',{op:'read',chatId:input.chatId,name})).text,'Second')
})

test('a paraphrased machine action cannot run again after log eviction or on a new continuation',async t=>{
  const {run,status,hub,executions}=await fixture(t,n=>n===1?call('machines.act',{command:'Open Calendar'}):
    n<=36?calculate(n):call('machines.act',{machine:'mac',command:'Launch Calendar'}))
  const input=ask('Help me plan my day',{background:true})
  const first=await run(input)
  assert.ok(first.background)
  const job=hub.data.jobs[0]
  assert.equal(job.status,'pending')
  assert.equal(first.session.agent.resume,false)
  assert.equal(executions.length,0)
  await hub.approveOwn('mac',job.id)
  await until(()=>status(input).result)
  const paused=status(input)
  assert.equal(paused.session.state,'failed')
  assert.equal(paused.session.agent.resume,true)
  assert.ok(!paused.session.agent.steps.some(s=>s.jobId))
  assert.match(paused.result.reply,/repeating a step/)
  const continued=await run(resume(input))
  assert.match(continued.reply,/repeating a step/)
  assert.equal(continued.session.agent.steps.length,0)
  assert.equal(executions.length,1)
  assert.equal(hub.data.jobs.length,1)
})

test('Auto continues after 30 minutes and hours of useful progress, then verifies the final result',async t=>{
  const started=Date.now()
  let now=started
  t.mock.method(Date,'now',()=>now)
  const {run}=await fixture(t,n=>{
    now+=31*60_000
    if(n<5) return calculate(n)
    if(n===5) return call('files.write',{name:'report.md',text:'Verified result'})
    return done('Saved report.md')
  })
  const result=await run(ask('Use the calculator then create report.md'))
  assert(now-started>3*60*60_000)
  assert.equal(result.session.state,'complete')
  assert.equal(result.session.agent.stepCount,5)
  assert.equal(result.session.agent.elapsedMs,now-started)
  assert.equal(result.session.agent.files[0].name,'report.md')
  assert.equal(result.session.agent.steps.length,5)
  assert(Number.isFinite(Date.parse(result.session.agent.startedAt)))
})

for(const stop of ['Stop','Revocation'])
  test(stop+' cancels Auto beyond the manual maximum before a late write',async t=>{
    const pending=Promise.withResolvers()
    let abort
    const {run,agent,sessions,status}=await fixture(t,(n,prompt,signal)=>{
      if(n<=22) return calculate(n)
      abort=signal
      return pending.promise
    })
    const input=ask('Use the calculator and create canceled.md',{background:true})
    assert.ok((await run(input)).background)
    await until(()=>abort)
    if(stop==='Stop') sessions.handle('mac',{op:'stop',chatId:input.chatId,turnId:input.turnId})
    else await agent.handle('mac',{op:'set',enabled:false})
    assert.equal(abort.aborted,true)
    pending.resolve(call('files.write',{name:'canceled.md',text:'stale'}))
    await until(()=>!sessions.active.size)
    assert.equal(status(input).session.state,'stopped')
    assert.equal(status(input).session.agent.resume,false)
    assert.deepEqual(await agent.tools.files({self:'mac',chatId:input.chatId}),[])
  })
