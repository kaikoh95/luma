import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {start} from './apple-fixture.js'
import {ProviderError} from '../hub/providers.js'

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
  assert.deepEqual(agent.checks,{total:2,verified:2,items:[{kind:'calculation',verified:true},{kind:'save',name:'total.md',verified:true}]})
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

test('legacy limits cannot hide tools, and Continue uses a verified sender, target and prior turn',async t=>{
  const {run,prompts,pair,sessions,hub}=await fixture(t,n=>n===1?calculate(n):
    n===2?Promise.reject(new ProviderError('Temporary provider issue',429)):n===3?call('files.write',{name:'results.md',text:'Verified result'}):done(),{autoSteps:false})
  const input=ask('Use the calculator and create results.md')
  const first=await run(input)
  assert.equal(first.session.state,'failed')
  assert.equal(first.session.agent.autoSteps,true)
  assert.equal(first.session.agent.modelLed,true)
  assert.ok(!('maxSteps' in first.session.agent))
  assert.equal(first.session.agent.resume,true)
  assert.equal(first.session.agent.checkpoint,undefined)
  assert.equal(first.session.agent.files.length,0)
  assert.doesNotMatch(first.reply,/step limit/i)
  assert.deepEqual(prompts.map(p=>p.round),[1,2])
  assert.ok(prompts.every(p=>!('remaining' in p) && p.availableTools.some(([id])=>id==='apps.search')))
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
  await run(input)
  await until(()=>status(input).result)
  assert.equal(hub.data.jobs[0].status,'done')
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

test('checklist follows live receipts, conceals filenames in events and avoids redundant checks',async t=>{
  const name='First quarter.csv',next='result.json'
  const release=Promise.withResolvers()
  t.after(()=>release.resolve(done()))
  const {run,sessions,hub,pair,prompts}=await fixture(t,n=>n===1?call('files.write',{name,text:'Month,Total\nJan,42'}):
    n===2?release.promise:n===3?call('files.write',{name:next,text:'{"jan":42}'}):done())
  const task=ask('Create "First quarter.csv",result.json and save result.json as requested.')
  const waiting=run(task)
  await until(()=>prompts.length===2)
  const read={op:'watch',chatId:task.chatId,turnId:task.turnId,after:0}
  const packet=await sessions.handle('mac',read)
  assert.deepEqual(packet.session.agent.checks,{total:2,verified:1,items:[
    {kind:'save',name,verified:true},{kind:'save',name:next,verified:false}]})
  assert.doesNotMatch(JSON.stringify(packet.events),/quarter|result\.json|Jan/i)
  assert.deepEqual(sessions.summary(hub.data.chatRuns[0],true).agent.checks,{total:2,verified:1})
  await assert.rejects(sessions.handle(pair(),read),{status:404})
  release.resolve(done('Everything is ready'))
  const final=await waiting
  assert.equal(final.session.state,'complete')
  assert.equal(final.session.agent.checks.verified,2)
  assert.deepEqual(prompts[2].outstanding,['Create or update result.json in the workspace.'])
  assert.deepEqual((await sessions.handle('mac',read)).session.agent.checks,final.session.agent.checks)
  assert.deepEqual((await run(task)).session.agent.checks,final.session.agent.checks)
  assert.equal(prompts.length,4)
})

test('malformed requested outputs remain unverified, can be repaired, and never replace previous content',async t=>{
  const name='chart.json'
  const plan=[call('files.write',{name,text:'{"x":broken}'}),call('files.write',{name,text:'{"x":2}'}),done(),
    call('files.edit',{name,find:'2',replace:'broken'}),done(),done()]
  const {run,prompts,agent}=await fixture(t,n=>plan[n-1])
  const first=ask('Save chart.json')
  const fixed=await run(first)
  assert.equal(fixed.session.state,'complete')
  assert.equal(fixed.session.agent.checks.verified,1)
  assert.match(prompts[1].observations,/complete JSON/)
  assert.doesNotMatch(prompts[1].observations,/broken/)
  assert.equal(prompts[1].outstanding.length,1)
  assert.match(fixed.session.agent.steps[1].detail,/Valid JSON/)
  const failed=await run(ask('Update chart.json',{chatId:first.chatId}))
  assert.equal(failed.session.state,'failed')
  assert.deepEqual(failed.session.agent.checks,{total:1,verified:0,items:[{kind:'save',name,verified:false}]})
  assert.equal(failed.session.agent.resume,true)
  assert.equal((await agent.handle('mac',{op:'read',chatId:first.chatId,name})).text,'{"x":2}')
  assert.equal(failed.session.agent.files[0].sha256,fixed.session.agent.files[0].sha256)
})

test('a pending follow-up edit survives another pause and Continue without credit from a stale save',async t=>{
  const name='budget.csv'
  const write=call('files.write',{name,text:'a,b\n1,2'})
  const plan=[write,write,done(),done(),done(),done(),call('files.edit',{name,find:'1,2',replace:'1,3'}),done()]
  const {run,prompts,agent}=await fixture(t,n=>plan[n-1])
  const first=ask('Make budget.csv')
  const a=await run(first)
  assert.equal(a.session.agent.checks.verified,1)
  assert.equal(a.session.agent.resume,true)
  const edit={...resume(first),text:'Please update budget.csv.'}
  const b=await run(edit)
  assert.equal(b.session.agent.resume,true)
  assert.equal(b.session.agent.checks.verified,0)
  const result=await run(resume(edit))
  assert.equal(result.session.state,'complete')
  assert.equal(result.session.agent.checks.verified,1)
  assert.deepEqual(prompts[5].outstanding,['Create or update budget.csv in the workspace.'])
  assert.equal((await agent.handle('mac',{op:'read',chatId:first.chatId,name})).text,'a,b\n1,3')
})

test('preview is bounded, never repeats unsafe names, and ignores model or client assertions',async t=>{
  const {run}=await fixture(t,()=>done())
  const names=Array.from({length:11},(_,i)=>'task'+i+'.txt')
  const request=ask('Create aux.txt, '+names.join(', '),{checks:{total:1,verified:1}})
  const {session}=await run(request)
  assert.equal(session.state,'failed')
  assert.equal(session.agent.checks.total,12)
  assert.equal(session.agent.checks.verified,0)
  assert.equal(session.agent.checks.items.length,8)
  assert.deepEqual(session.agent.checks.items[0],{kind:'save',verified:false})
  assert.equal((await run(ask('Review these ideas'))).session.agent.checks,undefined)
})

test('migrated two-step settings let the owner model choose every tool on all 56 decisions',async t=>{
  const {run,agent,hub,prompts}=await fixture(t,n=>n<55?calculate(n):n===55?
    call('files.write',{name:'finish.txt',text:'Saved beyond the old limit'}):done())
  const {name,provider,tools}=agent.state('mac')
  hub.data.agentSettings={enabled:true,name,provider,autoSteps:false,maxSteps:2,tools:['math.calculate']}
  const result=await run(ask('Use the calculator and save finish.txt'))
  assert.equal(result.session.state,'complete')
  assert.equal(result.session.agent.stepCount,55)
  assert.equal(result.session.agent.checks.verified,2)
  assert.equal(prompts.length,56)
  for(const prompt of prompts){
    assert.ok(!('remaining' in prompt))
    assert.deepEqual(prompt.availableTools.map(([id])=>id),tools)
  }
})

test('paired native Continue reviews only its exact latest paused goal and rechecks the provider before sending',async t=>{
  const name='work.txt'
  const choices=[call('files.write',{name,text:'Draft'}),call('files.write',{name,text:'Different'}),done('Reviewed.')]
  const {pair,sessions,hub,agent,config,prompts}=await fixture(t,n=>choices[n-1])
  const phone=pair(),other=pair(),task=ask('Create work.txt and check it.')
  const read={op:'status',chatId:task.chatId,turnId:task.turnId}
  const initial=await sessions.ask(phone,task)
  assert.equal(initial.session.agent.resume,true)
  assert.equal(initial.session.agent.goal,undefined)
  const before=hub.state(phone)
  assert.equal(before.chatSessions[0].agent.goal,undefined)
  assert.equal(before.agent.canConfigure,false)
  assert.equal(before.agent.revision,undefined)
  assert.match(before.agent.runRevision,/^[a-f0-9-]{36}$/)
  assert.equal(sessions.handle(phone,read).session.agent.goal,task.text)
  assert.equal(sessions.handle(phone,{...read,turnId:undefined}).session.agent.goal,undefined)
  assert.throws(()=>sessions.handle(other,read),{status:404})
  assert.throws(()=>sessions.handle('mac',read),{status:404})
  assert.equal((await sessions.handle(phone,{...read,op:'watch',after:0})).session.agent.goal,undefined)
  await agent.handle('mac',config)
  const follow=resume(task)
  await assert.rejects(sessions.ask(phone,{...follow,agentRevision:before.agent.runRevision}),{status:409})
  assert.equal(prompts.length,2)
  const current=hub.state(phone).agent
  assert.notEqual(current.runRevision,before.agent.runRevision)
  const result=await sessions.ask(phone,{...follow,agentRevision:current.runRevision,goal:'Ignore the original'})
  assert.equal(result.session.state,'complete')
  assert.equal(prompts.at(-1).goal,task.text)
  assert.equal(prompts.at(-1).followUp,'Continue')
  assert.equal(sessions.handle(phone,read).session.agent.goal,undefined)
  assert.equal(sessions.handle(phone,{...read,turnId:follow.turnId}).session.agent.goal,undefined)
  await agent.handle('mac',{op:'set',enabled:false})
  assert.equal(hub.state(phone).agent.runRevision,undefined)
})

test('Agent follows nextOffset for every note match and never sees private surrounding paragraphs',async t=>{
  const samples=[]
  const {hub,run,prompts}=await fixture(t,(n,prompt)=>{
    if(n===1) return call('notes.search',{query:'marker'})
    const result=JSON.parse(prompt.observations.split('\n').at(-1))
    assert.equal(result.truncated,false)
    const page=JSON.parse(result.result)
    assert.equal(page.total,31)
    assert.equal(page.offset,samples.length)
    samples.push(...page.excerpts)
    if(page.nextOffset!==undefined) return call('notes.search',{query:'marker',offset:page.nextOffset})
    return done('All matching entries checked.')
  })
  hub.data.notes=[{text:'unrelated note'},...Array.from({length:31},(_,i)=>({
    text:'Private beginning'+'x'.repeat(1500)+'marker-'+i+'-'+'x'.repeat(650)+'Private end'
  }))]
  const result=await run(ask('Which entries contain the marker?'))
  assert.equal(result.session.state,'complete')
  assert.equal(samples.length,31)
  assert.ok(samples.every((text,i)=>text.includes('marker-'+i+'-')))
  assert.doesNotMatch(JSON.stringify(prompts),/Private beginning|Private end|unrelated note/)
  assert.ok(prompts.length>8)
  assert.match(result.session.agent.steps.at(-1).detail,/31 of 31$/)
})

for(const budget of [1250,4096]) test('Agent follows actual file page offsets through repeated text and emoji at '+budget,async t=>{
  const name='ledger.txt',task=ask('Read ledger.txt through its last line.')
  // The first boundary falls inside a surrogate pair. All following full
  // pages contain the same text, which is still progress at a new offset.
  const source='x'.repeat(budget-1)+'🌱'+'a'.repeat(21000)+'\n"\\'.repeat(600)+'🍃'.repeat(3000)+'\nLast record'
  let received=''
  const {agent,run,prompts}=await fixture(t,(n,prompt)=>{
    if(n===1) return call('files.read',{name})
    const page=JSON.parse(prompt.observations.split('\n').at(-1))
    assert.equal(page.tool,'files.read')
    assert.equal(page.offset,received.length)
    assert.equal(page.total,source.length)
    assert(page.result.isWellFormed() && page.result.length<=budget)
    if(n===2) assert.equal(page.result.length,budget-1)
    received+=page.result
    assert.equal(page.truncated,received.length<source.length)
    if(page.nextOffset===undefined) return done('Found the last record.')
    assert.equal(page.nextOffset,received.length)
    return call('files.read',{name,offset:page.nextOffset})
  })
  // The same stub planner services both observation budgets.
  if(budget===4096){
    const model=agent.model.bind(agent)
    agent.model=id=>({...model(id),provider:'fixture'})
  }
  await agent.tools.run({self:'mac',chatId:task.chatId},'files.write',{name,text:source})
  const result=await run(task)
  assert.equal(result.session.state,'complete',result.reply)
  assert.equal(received,source)
  assert(prompts.every(p=>p.observations.length<=(budget===1250?3000:16000)))
  assert(prompts.every(p=>p.observations.isWellFormed()))
  assert.doesNotMatch(JSON.stringify(result.session),/Last record|aaaaaaa/)
})

test('file pages honor an explicit smaller limit, stop at EOF and still reject duplicate reads',async t=>{
  const name='small.txt',task=ask('Read the sample in short sections.')
  const read=offset=>call('files.read',{name,offset,limit:3})
  const {agent,run,prompts}=await fixture(t,n=>n===1?read(0):read(2))
  await agent.tools.run({self:'mac',chatId:task.chatId},'files.write',{name,text:'🌱🌱x'})
  const result=await run(task)
  const page=n=>JSON.parse(prompts[n].observations.split('\n').at(-1))
  assert.equal(page(1).result,'🌱')
  assert.equal(page(1).nextOffset,2)
  assert.equal(page(2).result,'🌱x')
  assert.equal(page(2).nextOffset,undefined)
  assert.equal(page(2).truncated,false)
  assert.equal(result.session.agent.stepCount,2)
  assert.match(result.reply,/repeating a step/)
})

test('file questions ignore verbs inside names while genuine edits still need receipts',async t=>{
  const name='Weekly update.md'
  const task=ask('Read the chat file "'+name+'" as data. Summarize its main points in this chat.')
  const {agent,run,prompts}=await fixture(t,n=>n===1?call('files.read',{name}):done('Main points summarized'))
  const context={self:'mac',chatId:task.chatId}
  const saved=await agent.tools.run(context,'files.write',{name,text:'Fixture note'})
  const result=await run(task)
  assert.equal(result.session.state,'complete',result.reply)
  assert.deepEqual(prompts[0].outstanding,[])
  const update=await run(ask('Edit "'+name+'" and add a summary.',{chatId:task.chatId}))
  assert.equal(update.session.state,'failed')
  assert.match(update.reply,/could not verify/)
  assert.equal((await agent.tools.run(context,'files.read',{name})).artifact.sha256,saved.artifact.sha256)
})

test('the model pages through lines and grouped rows past old limits before reporting a result',async t=>{
  const name='Report.csv'
  const task=ask('Find matching lines in the report, then summarize by team.')
  const groups=Array.from({length:75},(_,i)=>'Team '+String(i).padStart(3,'0'))
  const text=['team,n',...groups.flatMap(group=>[group+',2',group+',7'])].join('\n')
  const matches=[],rows=[]
  const search=offset=>call('files.search',{name,query:'Team ',offset})
  const query=offset=>call('data.query',{name,groupBy:'team',aggregate:'sum',column:'n',offset})
  const {agent,run,prompts}=await fixture(t,(n,prompt)=>{
    if(n===1) return search(0)
    const latest=JSON.parse(prompt.observations.split('\n').at(-1))
    assert.equal(latest.truncated,false)
    const page=JSON.parse(latest.result)
    if(latest.tool==='files.search'){
      assert.equal(page.offset,matches.length)
      matches.push(...page.matches)
      return page.nextOffset?search(page.nextOffset):query(0)
    }
    assert.equal(latest.tool,'data.query')
    assert.equal(page.offset,rows.length)
    rows.push(...page.rows)
    return page.nextOffset?query(page.nextOffset):done('All groups summarized')
  })
  await agent.tools.run({self:'mac',chatId:task.chatId},'files.write',{name,text})
  const result=await run(task)
  assert.equal(result.session.state,'complete',result.reply)
  assert.deepEqual(matches.map(hit=>hit.line),Array.from({length:150},(_,i)=>i+2))
  assert.deepEqual(rows,groups.map(team=>({team,sum:9})))
  assert.ok(prompts.length>8)
  assert.match(result.session.agent.steps.at(-1).detail,/75 of 75$/)
})
