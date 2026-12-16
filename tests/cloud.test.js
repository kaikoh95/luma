import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fixture,sha} from './cloud-fixture.js'
import {seal,unseal} from '../hub/cloud.js'
import {baseId} from '../hub/coordinator.js'
import {randomUUID} from 'node:crypto'

test('encrypted application messages require a unique request, pairing, live grant and device receipt',async t=>{
  const f=await fixture()
  t.after(f.close)
  const {pair,hub,send,wire,cloud}=f
  const browser=await pair('owner','web','Cloud dashboard')
  const pc=await pair()
  const state=await browser.call('state')
  assert.equal(state.self,browser.id)
  assert.equal(state.assistance.available,false)
  assert.equal(state.clipSync,false)
  assert.deepEqual(state.clips,[])
  assert(!JSON.stringify(state).includes(pc.peer.pin))
  assert.throws(()=>hub.authenticate(pc.peer.token),{status:401})
  const active={cpuPercent:16}
  await pc.call('state',{report:active})
  const {offerId}=await browser.call('ask',{text:'Note weekly review',target:baseId,advise:true})
  const choices=(await browser.call('state')).pool.offers
  assert.equal(choices[0].alternative,pc.id)
  assert.equal(choices[0].autoRun,true)
  assert.equal(hub.data.jobs.length,0)
  const {job}=await browser.call('placement',{id:offerId,target:pc.id,approve:true})
  assert.equal(job.status,'pending')
  assert.equal(job.accountRun,true)
  assert.equal(job.capacityRun,true)
  const tokenHash=sha(browser.peer.token)
  const copy=wire.at(-1)
  const reply=await send(copy)
  assert.equal(unseal(reply.box,tokenHash,copy.pin,'response').status,409)
  assert.equal(hub.data.jobs.length,1)
  const path='jobs/'+job.id+'/resolve'
  await assert.rejects(browser.call(path,{status:'running'}),{status:403})
  await pc.call(path,{status:'running'})
  await pc.call(path,{status:'done',result:'Note saved'})
  assert.equal((await browser.call('state')).jobs[0].status,'done')
  assert(!JSON.stringify(wire).includes('weekly review'))
  assert(!JSON.stringify(wire).includes(pc.peer.token))
  assert(!readFileSync(join(f.dir,'luma.json'),'utf8').includes(browser.peer.token))
  await assert.rejects(browser.call('assist',{}),{status:403})
  await assert.rejects(pc.call('clipboard',{}),{status:403})
  await assert.rejects(browser.call('resources',{cpuPercent:3}),{status:403})
  const request=randomUUID(),pin=copy.pin
  const input={request,token:browser.peer.token,op:'ask',data:{text:'note stale',target:baseId},at:Date.now()-90000}
  const box=seal(input,tokenHash,pin,'request')
  const response=await send({op:'send',pin,box})
  assert.equal(unseal(response.box,tokenHash,pin,'response').status,409)
  assert.equal(hub.data.jobs.length,1)
  assert.throws(()=>unseal(box,tokenHash,pin,'response'))
  assert.throws(()=>unseal(box,tokenHash,pc.peer.pin,'request'))
  await assert.rejects(send({op:'send',pin,box:box.slice(0,12)+'Af'+box.slice(12)}))
  await pc.call('unpair',{})
  await assert.rejects(pc.call('state'))
  await cloud.setup({disable:true})
  assert.equal(hub.data.devices.length,0)
  assert.equal(cloud.status.enabled,false)
})
test('a different owner needs a device grant, can never approve on behalf of the owner and loses pending access on withdrawal',async t=>{
  const f=await fixture()
  t.after(f.close)
  const {account}=f.hub.manage({op:'create',name:'Sam'})
  const member=await f.pair(account.id)
  const browser=await f.pair('owner','web')
  assert(!(await browser.call('state')).devices.some(d=>d.id===member.id))
  await member.call('shares',{deviceId:member.id,accountId:'owner',capabilities:['note']})
  await member.call('resources',{cpuPercent:10,autoRun:true})
  const {offerId}=await browser.call('ask',{text:'Note test',target:baseId,advise:true})
  const state=await browser.call('state')
  assert.equal(state.pool.offers[0].autoRun,false)
  assert.equal(state.pool.machines.find(m=>m.id===member.id).metrics,undefined)
  await assert.rejects(browser.call('placement',{id:offerId,target:member.id,approve:true}),{status:403})
  const {job}=await browser.call('placement',{id:offerId,target:member.id})
  await member.call('shares',{deviceId:member.id,accountId:'owner',capabilities:[]})
  assert.equal(f.hub.data.jobs[0].status,'cancelled')
  await assert.rejects(member.call('jobs/'+job.id+'/resolve',{status:'running'}))
})

test('archive changes cross the desktop and linked workspace routes without changing history or the chat snapshot',async t=>{
  const f=await fixture()
  t.after(f.close)
  const {hub,cloud,pair}=f
  const web=await pair('owner','web')
  hub.data.cloud.machineId=randomUUID().replaceAll('-','')
  assert.equal(cloud.workspace.run(hub.clipOwner(web.id),{op:'bind',pool:randomUUID().replaceAll('-',''),
    access:Buffer.alloc(64,12).toString('base64url')}).status,200)
  const desktop=async(path,data)=>{
    const response=await fetch(f.origin+'/v1/'+path,{headers:{authorization:'Bearer '+f.token,'content-type':'application/json'},
      ...(data?{method:'POST',body:JSON.stringify(data)}:{})})
    assert.equal(response.status,200)
    return response.json()
  }
  const chatId=randomUUID()
  hub.sessions.remember({self:baseId,account:'owner',chatId,turnId:randomUUID(),target:baseId,
    updatedAt:new Date().toISOString(),state:'complete',text:'Hello',reply:'Hi'})
  const before=await web.call('state',{snapshotV1:{}})
  assert.deepEqual(before.archivedChatIds,[])
  assert(before.linkedChatRevision)
  assert.deepEqual(await web.call('sessions',{op:'archive',chatId,archived:true}),{ok:true,archivedChatIds:[chatId]})
  assert.deepEqual((await desktop('state')).archivedChatIds,[chatId])
  assert.deepEqual(await desktop('sessions',{op:'archive',chatId,archived:false}),{ok:true,archivedChatIds:[]})
  const after=await web.call('state',{snapshotV1:before.snapshotV1||{}})
  assert.deepEqual(after.archivedChatIds,[])
  assert.equal(after.linkedChatRevision,before.linkedChatRevision)
})
