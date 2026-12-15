import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {Goals} from '../hub/goals.js'
import {Schedules} from '../hub/schedules.js'

function fixture(t,think=null) {
  const dir=mkdtempSync(join(tmpdir(),'luma-destinations-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const calls=[]
  const reopen=()=>new Hub(dir,{think,catalog:{apps:['Safari','Notes'],browsers:['Safari']},
    execute:async action=>{calls.push(action);return {ok:true,result:'Fixture receipt'}}})
  const hub=reopen()
  const goals=hub.goalRunner=new Goals(hub)
  const schedules=new Schedules(hub)
  function add(name,accountId='owner',platform='android',capabilities=['timer','note','clipboard','reminder'],catalog) {
    const ticket=hub.createInvite(accountId)
    if(platform==='web') ticket.browser=true
    return hub.pair({name,platform,capabilities,catalog,code:ticket.code},platform==='web').deviceId
  }
  const pin=(action,target,sender='mac')=>hub.destination(sender,{action,target})
  const ask=(text,target='mac',sender='mac')=>hub.ask(sender,{text,target})
  const plan=(brief,target='mac',owner='mac')=>goals.handle({op:'create',mode:'routine',brief,target},owner).goal
  const start=goal=>goals.handle({op:'start',id:goal.id},goal.owner)
  const share=(deviceId,accountId,capabilities)=>hub.share(deviceId,{deviceId,accountId,capabilities})
  return {hub,calls,goals,schedules,add,pin,ask,plan,start,share,reopen}
}

function stopped(answer,reason){
  assert.equal(answer.job,null)
  assert.match(answer.reply,reason)
  assert.ok(!answer.goal)
}

test('a sender stores its own action choices, persists them and can restore ordinary selection',async t=>{
  const {hub,add,pin,ask,reopen}=fixture(t)
  const phone=add('Blue phone'), tablet=add('Tablet')
  hub.destination('mac',{sender:phone,action:'note',target:tablet})
  pin('note',phone)
  pin('timer','mac',phone)
  assert.deepEqual(hub.state('mac').destinations,[{action:'note',target:phone}])
  assert.deepEqual(hub.state(phone).destinations,[{action:'timer',target:'mac'}])
  assert.deepEqual(hub.state(tablet).destinations,[])
  assert.equal((await ask('Note keep this')).job.target,phone)
  assert.equal((await ask('Note local','mac',phone)).job.target,'mac')
  assert.equal((await ask('Set a 10 minute timer',phone,phone)).job.target,'mac')
  assert.equal((await ask('Set a 10 minute timer',tablet)).job.target,tablet)
  const restored=reopen()
  assert.deepEqual(restored.state('mac').destinations,[{action:'note',target:phone}])
  stopped(await restored.ask('mac',{text:'Note offline'}),/offline/i)
  restored.destination('mac',{action:'note',target:''})
  assert.equal((await restored.ask('mac',{text:'Note local'})).job.target,'mac')
  assert.deepEqual(reopen().state('mac').destinations,[])
})

test('broken pins survive unpair and cannot implicitly fall back to a replacement with the same name',async t=>{
  const {hub,add,pin,ask,reopen}=fixture(t)
  const first=add('Desk')
  pin('note',first)
  pin('timer','mac',first)
  hub.unpair(first)
  const other=add('Desk')
  assert.notEqual(other,first)
  stopped(await ask('Note keep private',other),/unpaired|unavailable/i)
  assert.deepEqual(hub.state('mac').destinations,[{action:'note',target:first}])
  assert.deepEqual(reopen().data.destinations,[{sender:'mac',action:'note',target:first}])
  assert.equal(hub.data.jobs.length,0)
  pin('note',other)
  assert.equal((await ask('Note send again')).job.target,other)
})

test('invalid or unsupported choices cannot replace a valid rule or target a browser',async t=>{
  const {hub,add,pin,ask}=fixture(t)
  const phone=add('Phone')
  const browser=add('Web','owner','web',['clipboard','open_url'])
  assert.deepEqual(hub.device(browser).capabilities,[])
  assert.equal(hub.state(phone).devices.some(d=>d.id===browser),false)
  assert.equal(hub.state('mac').managedDevices.some(d=>d.id===browser),true)
  assert.equal(hub.state(browser).devices.some(d=>d.id===browser),true)
  pin('note',phone)
  for(const [action,target,status] of [['unknown',phone,400],['launch',phone,403],['note',browser,400],
    ['clipboard',browser,400],['note','missing',404],['timer',null,400],['note',undefined,400]])
    assert.throws(()=>pin(action,target),{status})
  assert.deepEqual(hub.state('mac').destinations,[{action:'note',target:phone}])
  stopped(await ask('Copy tea',browser),/can’t|browser/i)
  stopped(await ask('Open https://example.org',browser),/can’t|browser/i)
  assert.throws(()=>hub.enqueue('mac',hub.device(browser),'Copy tea',{action:'clipboard',value:'tea'}),{status:409})
  assert.equal(hub.data.jobs.length,0)
  pin('timer',phone,browser)
  assert.equal((await ask('Timer 30s',browser,browser)).job.target,phone)
})

test('explicit device names win a clarification, deterministic commands use the actual catalog before AI',async t=>{
  const queries=[]
  const {add,pin,ask,hub}=fixture(t,async input=>{queries.push(input);return {reply:'Unexpected'}})
  const phone=add('Blue')
  const studio=add('Studio','owner','macos',['launch','browse'],{apps:['Gallery','Chromium'],browsers:['Chromium']})
  pin('launch',studio)
  pin('browse',studio)
  pin('reminder',phone)
  stopped(await ask('On my Mac, open Gallery'),/assigned|saved destination|more than one/i)
  stopped(await ask('On Blue, open Gallery',phone),/assigned|saved destination/i)
  assert.equal((await ask('On Studio, open Gallery',phone)).job.target,studio)
  const open=(await ask('Open Chromium and go to https://example.org/gallery',phone)).job
  assert.equal(open.target,studio)
  assert.deepEqual(JSON.parse(open.value),{browser:'Chromium',url:'https://example.org/gallery'})
  assert.equal((await ask('Remind me to bring frames')).job.target,phone)
  assert.equal(hub.data.jobs.length,3)
  assert.deepEqual(queries,[])
})

test('a model action uses the pinned receiver and pauses if preferences change while planning',async t=>{
  const pending=Promise.withResolvers()
  const answers=[{action:'reminder',value:'Collect posters'},pending.promise]
  const {hub,add,pin,ask}=fixture(t,async()=>answers.shift())
  const phone=add('Phone')
  pin('reminder',phone)
  const job=(await ask('Please make sure I collect the posters')).job
  assert.equal(job.target,phone)
  assert.equal(job.status,'pending')
  const future=ask('Can you jot down this thought?')
  assert.equal(hub.thinking,true)
  pin('note',phone)
  pending.resolve({action:'note',value:'New thought'})
  stopped(await future,/changed/i)
  assert.equal(hub.data.jobs.length,1)
})

test('an approved share allows a specific pin, with revocation checked during model planning and execution',async t=>{
  const pending=Promise.withResolvers()
  const {hub,add,pin,ask,share,goals,plan,start}=fixture(t,()=>pending.promise)
  const account=hub.manage({op:'create',name:'Guest'}).account.id
  const phone=add('Guest phone',account)
  assert.throws(()=>pin('note',phone),{status:404})
  share(phone,'owner',['note'])
  assert.throws(()=>pin('timer',phone),{status:403})
  pin('note',phone)
  const goal=plan('Note New idea')
  assert.equal(goal.target,phone)
  assert.throws(()=>goals.handle({op:'start',id:goal.id,autoRun:true}),{status:403})
  start(goal)
  await goals.tick()
  const job=hub.data.jobs[0]
  assert.equal(job.target,phone)
  assert.equal(job.status,'pending')
  const future=ask('Remember a few ideas')
  share(phone,'owner',[])
  pending.resolve({action:'note',value:'Secret'})
  stopped(await future,/no longer shared/i)
  assert.equal(job.status,'cancelled')
  await assert.rejects(hub.resolve(phone,job.id,{status:'running'}),{status:409})
  await goals.tick()
  assert.equal(goal.state,'blocked')
  stopped(await ask('Note Still private'),/no longer shared/i)
  assert.equal(hub.data.jobs.length,1)
  assert.deepEqual(hub.state('mac').destinations,[{action:'note',target:phone}])
})

test('pin changes cancel conflicting pending approvals and never redirect existing jobs or plans',async t=>{
  const {hub,add,pin,ask,plan,start,goals,calls}=fixture(t)
  const phone=add('Phone')
  const goal=plan('Note start\nTimer 1m')
  const first=(await ask('Timer 5m')).job
  pin('timer',phone)
  assert.equal(first.status,'cancelled')
  await assert.rejects(hub.resolve('mac',first.id,{status:'running'}),{status:409})
  assert.throws(()=>start(goal),{status:409})
  assert.throws(()=>goals.handle({op:'retarget',id:goal.id,index:1,target:'mac'}),{status:409})
  assert.throws(()=>hub.enqueue('mac',hub.device('mac'),'Timer 30s',{action:'timer',value:'30'}),{status:409})
  const second=(await ask('Timer 30s')).job
  hub.device(phone)
  hub.seen.delete(phone)
  await assert.rejects(hub.resolve(phone,second.id,{status:'running'}),/offline/i)
  assert.equal(second.status,'pending')
  assert.deepEqual(hub.data.notes,[])
  assert.deepEqual(calls,[])
})

test('new compound and timed requests preview actual pinned devices without executing',async t=>{
  const {add,pin,ask,hub}=fixture(t)
  const phone=add('Phone')
  pin('timer',phone)
  const {goal}=await ask('Set volume to 30% then set a 5 minute timer')
  assert.deepEqual(goal.steps.map(s=>s.target||goal.target),['mac',phone])
  assert.equal(goal.state,'planned')
  const timed=await ask('Every day at 9 am, set a 5 minute timer')
  assert.ok(timed.timing)
  assert.equal(timed.goal.target,phone)
  stopped(await ask('On my Mac, set volume to 20% then set a 5 minute timer'),/assigned|destination/i)
  assert.equal(hub.data.goals.length,2)
  assert.equal(hub.data.jobs.length,0)
})

test('old schedules block before executing any step when a later destination changes',async t=>{
  const {hub,goals,schedules,add,pin,plan}=fixture(t)
  const first=Date.now()+60000
  const goal=plan('Note first\nTimer 1m')
  const create={op:'create',goalId:goal.id,name:'Studio',firstAt:new Date(first).toISOString(),cadence:'daily',timeZone:'UTC'}
  schedules.handle(create)
  const schedule=hub.data.schedules[0]
  pin('timer',add('Phone'))
  assert.throws(()=>schedules.handle(create),{status:409})
  assert.throws(()=>schedules.handle({op:'run',id:schedule.id}),{status:409})
  assert.throws(()=>schedules.handle({...create,op:'edit',id:schedule.id}),{status:409})
  schedules.tick(first)
  await goals.tick()
  const run=hub.data.goals[0]
  assert.equal(run.state,'blocked')
  assert.match(run.steps[0].detail,/assigned|saved destination/i)
  assert.throws(()=>goals.handle({op:'retry',id:run.id}),{status:409})
  assert.deepEqual(hub.data.jobs,[])
  assert.deepEqual(hub.data.notes,[])
  pin('timer','')
  goals.handle({op:'retry',id:run.id})
  await goals.tick()
  assert.equal(hub.data.notes.length,1)
})
