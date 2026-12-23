// What today's runtime does when a reply is lost. Each title says today where it pins behaviour that the engine
// replaces: a lost reply is reconciled by operation ID and a launch is withdrawn or looked up, never left to hang
// (Luma-v1/03-Execution.md#failure-semantics).
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {cloudExchange} from '../hub/cloud.js'
import {universeClient,universeRelay} from '../web/universe-client.js'
import {bootCoordinator} from './baseline/coordinator.js'
import {createTodayHost} from './simulator/today-host.js'

// A script of this file's own, in the form of Contract P.
const script=[{for:{case:'lost-packet',nth:1},keeps:true,outcome:'reported',events:[
  {type:'progress',afterMs:0,text:'Working'},
  {type:'tool',afterMs:0,tool:'made-up',input:{}},
  {type:'report',afterMs:0,text:'Made-up report.',outcome:'reported',files:[]}
]}]
// Waits at once, so no test waits on a real clock.
const clock={now:()=>0,sleep:async()=>{}}

async function boot(t){
  const c=await bootCoordinator({dir:mkdtempSync(join(tmpdir(),'luma-today-lost-'))})
  t.after(()=>c.close())
  return c
}
async function paired(t,c){
  const host=createTodayHost({script,clock})
  const link=await host.pair(c)
  t.after(()=>link.close())
  return {host,link}
}
const until=async(done,turns=200)=>{
  for(let i=0;i<turns;i++){
    if(await done()) return
    await new Promise(resolve=>setTimeout(resolve,10))
  }
  assert.fail('It did not happen.')
}

test('a lost claim reply leaves the job running until the sweep',async t=>{
  const c=await boot(t),{hub}=c.app
  const {link}=await paired(t,c)
  const {job}=await hub.ask('mac',{target:link.id,text:'Note collect the made-up parcel'})
  assert.equal(job.status,'pending')

  assert.deepEqual(await link.claim({drop:'reply'}),{claimed:job.id,lost:true})
  assert.equal(job.status,'running')
  assert.equal(link.hostHub.data.notes.length,0,'the desktop never learned of its claim, so it ran nothing')
  assert.deepEqual(await link.claim(),{claimed:null,lost:false},'nothing claims a running job again')
  await assert.rejects(hub.resolve(link.id,job.id,{status:'running'}),{status:409})

  t.mock.timers.enable({apis:['Date'],now:Date.parse(job.startedAt)})
  t.mock.timers.setTime(Date.parse(job.startedAt)+300000)
  hub.maintain()
  assert.equal(job.status,'running','300 seconds is not yet over the limit')
  t.mock.timers.setTime(Date.parse(job.startedAt)+300001)
  hub.maintain()
  assert.equal(job.status,'failed')
})

test('a lost paired task packet never ends by itself',async t=>{
  const c=await boot(t),{hub}=c.app
  const {host,link}=await paired(t,c)
  await link.poll()
  const view=await hub.agent.handle('mac',{op:'chatProviders',target:link.id})
  assert.equal(view.host,link.id)
  const turn={chatId:randomUUID(),turnId:randomUUID()}
  const asked=await hub.sessions.ask('mac',{...turn,target:link.id,text:'Tidy the made-up folder',agent:true,luma:true,
    modelFirst:true,background:true,agentChoice:{id:view.defaultProvider,revision:view.revision}})
  assert.equal(asked.background,true)
  const [device]=hub.agent.machines.hosts.values()
  await until(()=>device.jobs.size===1)

  assert.deepEqual(await link.poll({drop:'packet'}),{lost:'packet'})
  const [task]=device.jobs.keys()
  // The desktop goes on polling, so its lease holds. The task is never sent again and never ends.
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  for(let i=0;i<30;i++){
    t.mock.timers.tick(30000)
    const reply=await link.poll()
    assert.equal(reply.response.task,undefined)
    assert.deepEqual(reply.response.active,[task])
  }
  hub.maintain()
  const {session}=await hub.sessions.handle('mac',{op:'status',...turn})
  assert.equal(session.state,'running','fifteen minutes later the turn still shows as running')
  assert.deepEqual(host.counts(),{launches:0,prompts:0,effects:0})
})

// A coordinator with the owner's portal page linked and the Universe unlocked, so that learning runs after a Luma
// turn. The relay is a stand-in in memory, in the manner of tests/baseline/turn.js.
async function learning(t){
  const key=randomBytes(32).toString('base64url'),deliveries=new Map()
  let c
  const relay=async message=>{
    if(message.op==='register') return {key,expires:Date.now()+86400000}
    if(message.op==='send'){
      const id=randomUUID()
      await c.app.cloud.process({id,pinHash:createHash('sha256').update(message.pin).digest('hex'),box:message.box},key)
      return deliveries.get(id)
    }
    if(message.op==='result') deliveries.set(message.id,{box:message.box})
    return message.op==='receive'?{tasks:[]}:{ok:true}
  }
  c=await bootCoordinator({dir:mkdtempSync(join(tmpdir(),'luma-today-learn-')),relay})
  t.after(()=>c.close())
  const {hub,cloud}=c.app
  const link=new URL(await c.invite(randomBytes(32).toString('base64url'))).searchParams
  hub.data.cloud.machineId=randomUUID()
  const pin=link.get('pin')
  await cloudExchange({pin},'pair',Buffer.from(JSON.stringify({code:link.get('code'),name:'Made-up page',platform:'web',
    capabilities:['note','timer']})),relay)
  await cloud.process({id:randomBytes(16).toString('hex'),pinHash:createHash('sha256').update(pin).digest('hex'),
    storage:{op:'bind',pool:randomBytes(16).toString('hex'),access:randomBytes(48).toString('base64url')}},key)
  const local=data=>hub.universe.transferLocal('mac',data)
  await universeClient(universeRelay(local)).unlockWithDataKey(()=>local({op:'key'}))
  return c
}

// This pins a fault of today. The engine replaces it: a finished run keeps its final state, and work after it has
// its own record (Luma-v1/03-Execution.md#failure-semantics).
test('a turn that has finished keeps its state when learning starts after it, or the test shows that it does not',async t=>{
  const c=await learning(t),{hub}=c.app
  let release,other,learned
  const held=new Promise(resolve=>{release=resolve})
  t.after(()=>release())
  const review=hub.universe.review
  hub.universe.review=function(...args){
    // Another model use takes the one model slot just before learning asks for it (hub/core.js:53-68).
    other=hub.withModel(()=>held)
    return learned=review.apply(this,args)
  }
  const turn={chatId:randomUUID(),turnId:randomUUID()}
  const status=async()=>(await hub.sessions.handle('mac',{op:'status',...turn})).session.state
  const calls=(await c.counts()).modelCalls
  const {session}=await hub.sessions.ask('mac',{...turn,text:'Remember the made-up build steps',agent:true,luma:true,modelFirst:true})
  assert.equal(session.state,'complete','the answer to the ask says complete')

  await until(async()=>await status()!=='complete')
  assert.equal(await status(),'queued','learning waits for the slot and puts the finished turn back to queued')
  release()
  await other
  await learned
  assert.equal((await c.counts()).modelCalls,calls+2,'the turn and then learning called the model')
  assert.equal(await status(),'running','after learning the finished turn still shows as running')
})

test('a second ask with one turn ID is answered with the first turn, at the coordinator\'s own seam',async t=>{
  const c=await boot(t),{hub}=c.app
  const input={chatId:randomUUID(),turnId:randomUUID(),text:'Say hello',agent:true,luma:true,modelFirst:true}
  const first=await hub.sessions.ask('mac',{...input})
  const calls=(await c.counts()).modelCalls
  const again=await hub.sessions.ask('mac',{...input})
  assert.equal(again.reply,first.reply)
  assert.equal(again.session.turnId,input.turnId)
  assert.equal((await c.counts()).modelCalls,calls,'no model call for the repeat')
  assert.equal(hub.data.chatRuns.filter(row=>row.turnId===input.turnId).length,1)
  await assert.rejects(hub.sessions.ask('mac',{...input,text:'Say goodbye'}),{status:409})
})

test('the paired host runs its script once, and its report arrives after a dropped result and a dropped reply',async t=>{
  const c=await boot(t),{hub}=c.app
  const {host,link}=await paired(t,c)
  await link.poll()
  const view=await hub.agent.handle('mac',{op:'chatProviders',target:link.id})
  const turn={chatId:randomUUID(),turnId:randomUUID()}
  await hub.sessions.ask('mac',{...turn,target:link.id,text:'Tidy the made-up folder',agent:true,luma:true,
    modelFirst:true,background:true,agentChoice:{id:view.defaultProvider,revision:view.revision}})
  const [device]=hub.agent.machines.hosts.values()
  await until(()=>device.jobs.size===1)
  assert.ok((await link.poll()).response.task)
  await until(()=>host.counts().effects===1 && !link.hostHub.sessions.active.size)
  assert.deepEqual(await link.poll({drop:'result'}),{lost:'result'})
  assert.equal(device.jobs.size,1,'the coordinator has no result yet')
  // The next round carries the result again. Only the reply to it is lost.
  assert.deepEqual(await link.poll({drop:'reply'}),{lost:'reply'})
  await until(()=>!hub.sessions.active.size)
  await link.poll()
  const {session,result}=await hub.sessions.handle('mac',{op:'status',...turn})
  assert.equal(session.state,'complete')
  assert.equal(result.reply,'Made-up report.')
  assert.deepEqual(host.counts(),{launches:1,prompts:0,effects:1})
  assert.match(host.sha,/^sha256:[0-9a-f]{64}$/)
})
