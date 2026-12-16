import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {test} from 'node:test'
import {fixture} from './cloud-fixture.js'
import {Assistance} from '../hub/assist.js'

test('an authenticated workspace controls a same-account host over sealed messages, without relaying the frame to other members',async t=>{
  const f=await fixture()
  t.after(f.close)
  const host=await f.pair(),viewer=await f.pair('owner','web')
  const other=await f.pair(f.hub.manage({op:'create',name:'Guest'}).account.id,'web')
  const announce={op:'host',instance:randomUUID(),enabled:true}
  const call=options=>host.call('assist',{...announce,...options})
  const target=host.id
  await assert.rejects(viewer.call('assist',announce),{status:403})
  await call()
  assert.equal((await viewer.call('state')).assistance.targets[0].id,target)
  assert.deepEqual((await other.call('state')).assistance.targets,[])
  await assert.rejects(other.call('assist',{op:'request',target}),{status:403})
  const {session:{id}}=await viewer.call('assist',{op:'request',target})
  assert.equal((await call()).session.id,id)
  await assert.rejects(viewer.call('assist',{op:'frame',id}),{status:403})
  const active={id,active:true,until:Date.now()+60000}
  const receive=call(active)
  const result=viewer.call('assist',{op:'frame',id})
  const {task}=await receive
  assert.deepEqual(task.command,{op:'frame'})
  const image='data:image/jpeg;base64,'+'x'.repeat(528000)
  const accepted=call({...active,reply:{key:task.key,result:{ok:true,image}}})
  assert.equal((await result).image.length,image.length)
  assert.ok(f.wire.some(r=>r.op==='screen' && r.box.length>700000))
  assert.doesNotMatch(JSON.stringify(f.wire),/data:image/)
  assert.doesNotMatch(JSON.stringify(f.hub.data),/data:image/)
  assert.equal((await other.call('state')).assistance.session,null)
  await viewer.call('assist',{op:'stop',id})
  assert.equal((await accepted).session,null)
})
test('a restarted receiver never inherits consent and a stale command cannot be redelivered',async t=>{
  const f=await fixture()
  t.after(f.close)
  const {id}=await f.pair(),service=new Assistance(f.hub,null)
  const host=(data={})=>service.handle(id,{op:'host',enabled:true,instance,...data})
  let instance=randomUUID()
  await host()
  const request=(op,data={})=>service.handle('mac',{op,target:id,id:service.session?.id,...data})
  const r=await request('request')
  const active={id:r.session.id,active:true,until:Date.now()+60000}
  const pending=host(active)
  const frame=request('frame')
  assert.equal((await pending).task.command.op,'frame')
  const repeated=await host(active)
  assert.equal(repeated.task,undefined)
  instance=randomUUID()
  const rejected=assert.rejects(frame,{status:409})
  assert.equal((await host(active)).session,null)
  await rejected
  assert.equal(service.session,null)
  await request('request')
  f.hub.data.devices=[]
  await delay(1)
  assert.equal(service.status('mac').session,null)
  assert.equal(service.relay.hosts.size,0)
})

test('screen stop reasons from a paired receiver are bound to that receiver instance, current session and original viewer',async t=>{
  const f=await fixture()
  t.after(f.close)
  const host=await f.pair(),viewer=await f.pair('owner','web'),other=await f.pair('owner','web')
  const announcement={op:'host',instance:randomUUID(),enabled:true}
  const call=data=>host.call('assist',{...announcement,...data})
  await call()
  const target=host.id
  const {session:{id}}=await viewer.call('assist',{op:'request',target})
  await call({id:randomUUID(),stop:true,screenReason:'locked'})
  assert.equal((await viewer.call('state')).assistance.session.id,id)
  await call({id,stop:true,screenReason:'display'})
  assert.deepEqual((await viewer.call('state')).assistance.ended,{id,target,reason:'display'})
  assert.equal((await other.call('state')).assistance.ended,undefined)
  await call({instance:randomUUID()})
  assert.equal((await viewer.call('state')).assistance.ended,undefined)
})
