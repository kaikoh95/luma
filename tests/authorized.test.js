// Local fixtures only. The executor records typed arguments in memory.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {LinkedMac} from '../hub/linked.js'
import {Goals} from '../hub/goals.js'
import {Schedules} from '../hub/schedules.js'
import {eligible,matchesIntent} from '../hub/requests.js'
import {desktop,mobile} from '../hub/planner.js'

const catalog={apps:['Terminal','Safari'],browsers:['Safari']}
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-authorized-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const calls=[]
  const reopen=()=>new Hub(dir,{catalog,hostPlatform:'macos',execute:async command=>{
    calls.push(command)
    return {ok:true,result:'Fixture receipt'}
  }})
  const hub=reopen()
  function pair(platform,accountId='owner'){
    const invite=hub.createInvite(accountId)
    const browser=platform==='web'
    if(browser) invite.browser=true
    const capabilities=browser?[]:platform==='macos'?desktop:mobile
    return hub.pair({platform,code:invite.code,name:'Fixture '+platform,capabilities,catalog},browser).deviceId
  }
  return {dir,hub,pair,calls,reopen}
}

test('a paired owner browser runs a typed app launch and gets the receipt without a second claim',async t=>{
  const {hub,calls,pair}=fixture(t)
  const browser=pair('web')
  const {job,reply}=await hub.ask(browser,{target:'mac',text:'Open Terminal'})
  assert.equal(job.status,'done')
  assert.equal(reply,'Fixture receipt')
  assert.deepEqual(calls,[{action:'launch',value:'Terminal'}])
  await assert.rejects(hub.resolve('mac',job.id,{status:'running'}),{status:409})
  for(const [sender,text] of [[browser,'Run shortcut Studio'],['mac','Open Terminal']]){
    const {job}=await hub.ask(sender,{target:'mac',text})
    assert.equal(job.status,'pending')
    assert.equal(job.accountRun,undefined)
    assert.equal(job.approvedUntil,undefined)
  }
  assert.equal(calls.length,1)
})

test('a proposal needs a matching explicit action or a single verified named homepage',t=>{
  const {hub}=fixture(t)
  const device=hub.device('mac')
  const browse=url=>({action:'browse',value:JSON.stringify({browser:'Safari',url})})
  assert.ok(matchesIntent('Open Safari go to reddit',browse('https://www.reddit.com/'),device,[]))
  for(const url of ['https://example.com/','https://reddit.com/path','https://reddit.com/?q=hello'])
    assert.equal(matchesIntent('Open Safari go to reddit',browse(url),device,[]),false)
  assert.equal(matchesIntent('Check my tmux sessions',{action:'window',value:'left'},device,[]),false)
  assert.equal(matchesIntent('Open Safari',{action:'launch',value:'Terminal'},device,[]),false)
  assert.equal(eligible(device,{action:'shortcut',value:'Studio'},true),false)
  assert.equal(eligible(device,{action:'launch',value:'Terminal arguments'},true),false)
})

test('members can send fresh typed same-account requests while shared access stays manual',async t=>{
  const {hub,pair,reopen}=fixture(t)
  const account=hub.manage({op:'create',name:'Gallery'}).account.id
  const browser=pair('web',account),phone=pair('ios',account)
  for(const text of ['Copy green tea','Remind me to collect prints','Open https://example.org','Map Kyoto']){
    const {job}=await hub.ask(browser,{text,target:phone})
    assert.equal(job.accountRun,true)
    assert.equal(job.fromAccountId,account)
    assert.ok(job.approvedUntil>Date.now())
  }
  assert.ok(!hub.state(phone).devices.some(d=>d.id===browser))
  hub.share(phone,{deviceId:phone,accountId:'owner',capabilities:['note']})
  const shared=(await hub.ask('mac',{text:'Note shared',target:phone})).job
  assert.equal(shared.status,'pending')
  assert.equal(shared.accountRun,undefined)
  assert.equal(shared.approvedUntil,undefined)
  const expired=(await hub.ask(browser,{text:'Note stale',target:phone})).job
  expired.approvedUntil=Date.now()-1
  await assert.rejects(hub.resolve(phone,expired.id,{status:'running'}),{status:409})
  assert.equal(expired.accountRun,undefined)
  const restored=reopen()
  for(const job of restored.state(phone).jobs){
    assert.equal(job.status,'pending')
    assert.equal(job.approvedUntil,undefined)
    assert.equal(job.accountRun,undefined)
  }
})

test('a browser owner can retarget one step and schedule it, with shared and personal actions excluded',async t=>{
  const {hub,pair}=fixture(t)
  const goals=new Goals(hub),schedules=new Schedules(hub)
  const browser=pair('web'),phone=pair('ios')
  const other=hub.manage({op:'create',name:'Guest'}).account.id
  const guest=pair('ios',other)
  hub.share(guest,{deviceId:guest,accountId:'owner',capabilities:['note']})
  const plan=(target,brief)=>goals.handle({op:'create',mode:'routine',target,brief},browser).goal
  const goal=plan('mac','Note first\nTimer 5 minutes')
  const retarget={op:'retarget',id:goal.id,index:0,target:phone}
  assert.throws(()=>goals.handle(retarget,phone),{status:404})
  goals.handle(retarget,browser)
  const schedule={op:'create',goalId:goal.id,name:'Plan',firstAt:new Date(Date.now()+360000).toISOString(),cadence:'daily',timeZone:'UTC'}
  for(const excluded of [plan(guest,'Note shared'),plan(phone,'Copy test'),plan(phone,'Remind me to call')]){
    assert.throws(()=>goals.handle({op:'start',id:excluded.id,autoRun:true},browser),{status:403})
    assert.throws(()=>schedules.handle({...schedule,goalId:excluded.id,autoRun:true},browser),{status:403})
  }
  schedules.handle(schedule,browser)
  const {id,autoRun}=hub.data.schedules[0]
  assert.equal(autoRun,true)
  schedules.handle({...schedule,op:'edit',id,name:'Updated'},browser)
  assert.equal(hub.data.schedules[0].name,'Updated')
  schedules.handle({op:'run',id},browser)
  await goals.tick()
  const [job]=hub.data.jobs
  assert.equal(job.accountRun,true)
  assert.equal(job.target,phone)
  await goals.tick()
  assert.equal(hub.data.jobs.length,1)
  assert.equal(hub.data.timers.length,0)
  await hub.resolve(phone,job.id,{status:'running'})
  await hub.resolve(phone,job.id,{status:'done',result:'Received'})
  await goals.tick()
  await goals.tick()
  assert.equal(hub.data.timers.length,1)
})

test('linked Mac verifies the claim and never repeats a delivery after a lost response or restart',async t=>{
  const {hub,pair}=fixture(t)
  const peer=pair('macos'),browser=pair('web')
  const target=fixture(t)
  let attempts=0
  let failure
  const adapter={connected:true,info:{id:peer},async call(path,data){
    if(path==='state') return structuredClone(hub.state(peer))
    if(data.status==='running'){
      attempts++
      if(failure==='lost') throw new Error('Offline')
    }
    const result=structuredClone(await hub.resolve(peer,path.split('/')[1],data))
    if(failure==='changed') result.job.fromAccountId='unexpected'
    return result
  }}
  const client=()=>{
    const linked=new LinkedMac(target.dir,target.reopen())
    linked.link=adapter
    return linked
  }
  const linked=client()
  const ask=async text=>(await hub.ask(browser,{text,target:peer})).job
  const first=await ask('Open Terminal')
  await Promise.all([linked.poll(),linked.poll()])
  assert.equal(first.status,'done')
  assert.equal(attempts,1)
  assert.deepEqual(target.calls,[{action:'launch',value:'Terminal'}])
  const manual=await ask('Run shortcut Work')
  await linked.poll()
  assert.equal(manual.status,'pending')
  failure='changed'
  await ask('Open Terminal')
  await linked.poll()
  assert.equal(attempts,2)
  failure='lost'
  const pending=await ask('Open Safari')
  await linked.poll()
  assert.equal(attempts,3)
  assert.equal(pending.status,'pending')
  failure=undefined
  await client().poll()
  assert.equal(attempts,3)
  assert.equal(target.calls.length,1)
})
