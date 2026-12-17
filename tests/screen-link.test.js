import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {test} from 'node:test'
import {fixture} from './cloud-fixture.js'
import {Assistance} from '../hub/assist.js'
import {DesktopTask} from '../hub/desktop-task.js'
import {Hub} from '../hub/core.js'
import {LinkedMac} from '../hub/linked.js'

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

async function linkedMac(t){
  const f=await fixture()
  t.after(f.close)
  const peer=await f.pair('owner','macos','Linked Mac'),web=await f.pair('owner','web')
  const unbound=await f.pair('owner','web')
  const target=peer.id,coordinator=f.hub.assistance
  f.hub.data.cloud.machineId=randomUUID().replaceAll('-','')
  assert.equal(f.cloud.workspace.run(f.hub.clipOwner(web.id),{op:'bind',pool:randomUUID().replaceAll('-',''),
    access:Buffer.alloc(64,12).toString('base64url')}).status,200)
  const dir=join(f.dir,'receiver'),hub=new Hub(dir,{hostPlatform:'macos'})
  const linked=new LinkedMac(dir,hub)
  linked.link={info:{id:target},call:(path,data)=>path==='assist'?coordinator.handle(target,data):peer.call(path,data)}
  await linked.snapshot()
  assert.equal(linked.ownerLink,target)
  const starts=[]
  const adapter=Object.assign(async()=>assert.fail('Unexpected screen capture'),{
    automation:true,checkAccess:async()=>true,begin:async grant=>{starts.push(grant);return {ok:true}}
  })
  const host=new Assistance(hub,adapter)
  host.trustEligible=()=>true
  host.attach(linked.link)
  host.link.isOwnerLink=id=>linked.ownerLink===id
  t.after(()=>host.close())
  // Drive each real relay exchange explicitly, without timer races.
  const poll=host.link.poll.bind(host.link)
  host.link.poll=()=>{}
  const upstream=allow=>host.handle('mac',{op:'upstream',allow})
  await upstream(true)
  await poll()
  const trust=(enabled,agent=false,requestId)=>host.setTrust({deviceId:'linked:'+target,enabled,agent,requestId})
  const request=async (viewer,options)=>{
    const {session}=await coordinator.handle(viewer,{op:'request',target,...options})
    await poll()
    assert.equal(host.status('mac').session.id,session.id)
    return session
  }
  return {f,coordinator,target,web,unbound,starts,host,trust,poll,request,upstream}
}

test('a locked Mac stays paired and reports why its desktop cannot connect', async t=>{
  const {coordinator,web,target,host,poll,request,starts}=await linkedMac(t)
  const info=()=>coordinator.status(web.id).targets.find(d=>d.id===target)
  host.observeDesktop('locked')
  await poll()
  assert.equal(info().blocked,'locked')
  assert.equal(info().canRequest,true)
  await assert.rejects(coordinator.handle(web.id,{op:'request',target}),/Unlock the sharing computer/)
  assert.equal(starts.length,0)
  assert.equal(coordinator.session,null)
  host.observeDesktop('ready')
  await poll()
  assert.equal(info().blocked,undefined)
  assert((await request(web.id)).id)
})

test('a linked share observes manual takeover in place and keeps heartbeat pixels on the receiving desktop',async t=>{
  const {coordinator,web,unbound,host,trust,poll,request,target}=await linkedMac(t)
  let captures=0
  host.adapter=Object.assign(async cmd=>{
    assert.deepEqual(cmd,{op:'frame'})
    captures++
    return {ok:true,image:'data:image/jpeg;base64,TEST'}
  },host.adapter)
  trust(true,true)
  const {id}=await request(web.id)
  await host.confirmIndicator(id)
  const sharing=poll()
  assert.equal(coordinator.status(web.id).session.agent,true)
  const pulse={op:'heartbeat',target,id}
  await assert.rejects(unbound.call('assist',pulse),{status:403})
  assert.equal(captures,0)
  coordinator.hub.sessions.handoffs.screenMode=(self,machine)=>self===web.id && machine===target?'manual':undefined
  const result=web.call('assist',pulse)
  await sharing
  assert.equal(host.status('mac').session.manual,true)
  assert.equal(host.status('mac').session.agent,false)
  assert.equal(host.session.frameAt,undefined)
  assert.deepEqual(host.session.reply.result,{ok:true})
  assert.equal(captures,1)
  const next=poll()
  assert.deepEqual(await result,{ok:true})
  assert.equal(coordinator.session.frameAt,undefined)
  await assert.rejects(web.call('assist',{op:'input',target,id,input:{op:'key',key:'tab'}}),{status:409})
  await web.call('assist',{op:'stop',id})
  await next
  assert.equal(host.session,null)
})

test('a paired task refresh permits only fresh scoped controls and never advances the viewer frame',async t=>{
  const {coordinator,web,host,trust,poll,request}=await linkedMac(t)
  const scope='a'.repeat(64),signature='b'.repeat(64),image='data:image/jpeg;base64,/9j/Af/Z'
  const calls=[]
  host.adapter=Object.assign(async cmd=>{
    calls.push(cmd.op)
    if(cmd.op==='frame') return {ok:true,image}
    if(cmd.op==='inspect') return {ok:true,application:'Studio',scope,controls:[{label:'Next',role:'button',signature}]}
    assert.deepEqual(cmd,{op:'activate',scope,signature})
    return {ok:true}
  },host.adapter)
  coordinator.hub.agent.state=()=>({runRevision:'fixture'})
  trust(true,true)
  const {id}=await request(web.id)
  await host.confirmIndicator(id)
  const active=poll()
  const s=host.session
  const receive=raw=>host.receive(s,raw)
  const check={op:'frame',checkOnly:true}
  assert.deepEqual(await receive(check),{ok:true})
  await assert.rejects(receive({op:'inspect'}),{status:409})
  assert.deepEqual(await receive({...check,taskOnly:true}),{ok:true,taskOnly:true})
  await assert.rejects(receive({op:'key',key:'return'}),{status:409})
  await assert.rejects(receive({op:'activate',scope,signature}),{status:403})
  await receive({op:'inspect'})
  assert.deepEqual(await receive({...check,taskOnly:true,vision:true}),{ok:true,taskOnly:true,image})
  await assert.rejects(receive({op:'activate',scope,signature}),{status:403})
  await receive({op:'inspect'})
  await receive({op:'activate',scope,signature})
  assert.deepEqual(calls,['frame','frame','inspect','frame','inspect','activate'])
  assert.equal(s.frameAt,undefined)
  assert.equal(s.sentTag,undefined)
  assert.equal(s.sentDigest,undefined)
  await web.call('assist',{op:'stop',id})
  await active
})

test('remembering an owner request authorizes the coordinator and its linked workspace, with separate agent consent',async t=>{
  const {coordinator,web,starts,host,trust,poll,request,target}=await linkedMac(t)
  await assert.rejects(coordinator.handle(web.id,{op:'request',target,trustedOnly:true}),{status:403})
  assert.equal(coordinator.session,null)
  const first=await request('mac')
  assert.equal(first.connecting,undefined)
  assert.equal(host.status('mac').session.canRemember,true)
  assert.equal(host.trustList().requests,true)
  assert.equal(host.trustList().devices[0].requests,true)
  assert.equal(host.trustList().devices[0].requestId,first.id)
  await assert.rejects(host.confirmIndicator(first.id),{status:403})
  assert.throws(()=>trust(true,false,randomUUID()),{status:409})
  trust(true,false,first.id)
  assert.deepEqual(host.hub.data.screenLinkTrust,{id:target,agent:false})
  assert.equal(host.status('mac').session.connecting,true)
  await host.displayReady(first.id)
  assert.equal(starts.length,0)
  await host.confirmIndicator(first.id)
  const sharing=poll()
  assert.equal(coordinator.status('mac').session.active,true)
  await assert.rejects(coordinator.handle('mac',{op:'plan',id:first.id,text:'Press tab'}),{status:403})
  await coordinator.handle('mac',{op:'stop',id:first.id})
  await sharing
  assert.equal(host.session,null)
  assert.equal(coordinator.status(web.id).targets.find(d=>d.id===target).trusted,true)
  const again=await request(web.id,{trustedOnly:true})
  assert.equal(again.connecting,true)
  assert.equal(host.status('mac').session.canRemember,undefined)
  await assert.rejects(host.handle('mac',{op:'approve',id:again.id,agent:true}),{status:403})
  await host.confirmIndicator(again.id)
  const resumed=poll()
  assert.equal(coordinator.status(web.id).session.agent,false)
  await host.handle('mac',{op:'stop',id:again.id})
  await resumed
  assert.equal(coordinator.session,null)
  // A configured provider and an explicit grant are both required for app tasks.
  coordinator.hub.agent.state=()=>({runRevision:'test'})
  trust(true,true)
  const agent=await request(web.id)
  await host.confirmIndicator(agent.id)
  const active=poll()
  assert.equal(coordinator.status(web.id).session.automation,true)
  assert.deepEqual((await web.call('assist',{op:'plan',id:agent.id,text:'Press tab'})).steps,['Press tab'])
  assert.deepEqual(starts.map(g=>g.agent),[false,false,true])
  trust(false)
  await active
  assert.equal(host.session,null)
  assert.equal(coordinator.session,null)
  await assert.rejects(host.confirmIndicator(agent.id),{status:403})
  assert.equal((await request(web.id)).connecting,undefined)
  assert.equal(host.status('mac').session.canRemember,true)
})

test('a linked owner grant excludes other desktops, unbound browsers and guests',async t=>{
  const {f,coordinator,target,host,trust,starts,poll,request,unbound}=await linkedMac(t)
  const desktop=await f.pair()
  const guest=await f.pair(f.hub.manage({op:'create',name:'Guest'}).account.id,'web')
  trust(true,true)
  await poll()
  await assert.rejects(guest.call('assist',{op:'request',target}),{status:403})
  for(const viewer of [desktop.id,unbound.id]){
    assert.equal(coordinator.status(viewer).targets.find(d=>d.id===target).trusted,undefined)
    const session=await request(viewer)
    assert.equal(session.connecting,undefined)
    assert.equal(host.status('mac').session.canRemember,undefined)
    await assert.rejects(host.confirmIndicator(session.id),{status:403})
    assert.throws(()=>trust(true,true,session.id),{status:409})
    await coordinator.handle(viewer,{op:'stop',id:session.id})
    await poll()
  }
  assert.equal(starts.length,0)
})

test('trusted sharing resumes after Mac permissions return and removing the link clears its grant',async t=>{
  const {coordinator,host,trust,poll,request,upstream,web}=await linkedMac(t)
  trust(true,true)
  await poll()
  host.adapter.checkAccess=async()=>false
  const {id}=await request(web.id)
  await poll()
  assert.equal(coordinator.status(web.id).session.permissionRequired,true)
  assert.equal(coordinator.status(web.id).session.connecting,undefined)
  await assert.rejects(host.confirmIndicator(id),{status:403})
  assert.equal(host.status('mac').session.resumesAfterPermissions,true)
  assert.equal(coordinator.status(web.id).session.resumesAfterPermissions,true)
  assert.equal(host.status('mac').session.canRemember,undefined)
  host.adapter.checkAccess=async()=>true
  host.session.permissionCheckedAt=host.now()-2000
  await host.refreshPendingPermissions()
  assert.equal(host.status('mac').session.connecting,true)
  await host.confirmIndicator(id)
  await poll()
  assert.equal(coordinator.status(web.id).session.active,true)
  await upstream(false)
  assert.equal(host.session,null)
  assert.equal(coordinator.session,null)
  assert.equal(host.hub.data.screenLinkTrust,undefined)
  assert.equal(host.trustList().requests,false)
  await upstream(true)
  await poll()
  assert.equal((await request(web.id)).connecting,undefined)
  host.stop()
  trust(true,true)
  host.link.disconnect()
  assert.equal(host.hub.data.screenLinkTrust,undefined)
  assert.equal(host.link.enabled,false)
})

test('a delivered activation with a lost reply is never replayed and can be checked on the same grant',async t=>{
  const f=await fixture()
  t.after(f.close)
  const host=await f.pair(),viewer=await f.pair('owner','web')
  const service=f.hub.assistance
  const call=data=>host.call('assist',{op:'host',instance,enabled:true,automation:true,...data})
  const instance=randomUUID(),target=host.id
  await call()
  const {session:{id}}=await viewer.call('assist',{op:'request',target})
  const active={id,active:true,agent:true,automation:true,until:Date.now()+60000}
  const s=service.session
  const initial=call(active)
  const frame=viewer.call('assist',{op:'frame',id})
  const capture=(await initial).task
  const acknowledgement=call({...active,reply:{key:capture.key,result:{ok:true,image:'data:image/jpeg;base64,TEST'}}})
  await frame
  const input=service.dispatch(s,{op:'activate',scope:'a'.repeat(64),signature:'b'.repeat(64)})
  const sent=(await acknowledgement).task
  assert.equal(sent.command.op,'activate')
  const poll=await call(active)
  assert.equal(poll.task,undefined)
  assert.deepEqual(await input,{ok:false})
  assert.equal(service.session,s)
  const inspection=service.dispatch(s,{op:'inspect'})
  const {task}=await call({...active,reply:{key:sent.key,result:{ok:true}}})
  assert.equal(task.command.op,'inspect')
  const inspected={ok:true,application:'Studio',scope:'a'.repeat(64),controls:[]}
  const completed=call({...active,reply:{key:task.key,result:inspected}})
  assert.deepEqual(await inspection,inspected)
  assert.equal(service.session.id,id)
  service.stop()
  await completed
})

test('the paired receiving desktop can pause and hand back the exact active chat control',async t=>{
  const {coordinator,web,host,trust,poll,request}=await linkedMac(t)
  const scope='a'.repeat(64),signature='b'.repeat(64),image='data:image/jpeg;base64,/9j/Af/Z'
  const actions=[]
  host.adapter=Object.assign(async cmd=>{
    actions.push(cmd.op)
    if(cmd.op==='frame') return {ok:true,image}
    if(cmd.op==='inspect') return {ok:true,application:'Studio',scope,controls:[{label:'Next',role:'button',signature}]}
    return {ok:true}
  },host.adapter)
  coordinator.hub.agent.state=()=>({runRevision:'fixture'})
  trust(true,true)
  const {id}=await request(web.id)
  await host.confirmIndicator(id)
  const initial=poll()
  const frame=web.call('assist',{op:'frame',id})
  await initial
  const publishing=poll()
  await frame
  const s=coordinator.session,chatId=randomUUID()
  s.task=new DesktopTask(coordinator,s)
  const lease=await s.task.acquire(chatId,s.cancel.signal)
  await publishing
  const control=(op,chat=chatId)=>host.handle('mac',{op,id,chatId:chat})
  await control('takeover')
  assert.equal(lease.paused,true)
  await poll()
  assert.equal(host.status('mac').session.control.stage,'waiting')
  await assert.rejects(host.receive(host.session,{op:'inspect'}),{status:403})
  await assert.rejects(host.receive(host.session,{op:'frame',checkOnly:true,taskOnly:true,vision:true}),{status:403})
  assert.equal(host.status('mac').session.id,id)
  await assert.rejects(control('resumeGoal',randomUUID()),{status:409})
  await control('resumeGoal')
  assert.equal(lease.paused,false)
  const show=poll()
  const fresh=coordinator.dispatch(s,{op:'inspect'})
  await show
  const observed=poll()
  assert.equal((await fresh).application,'Studio')
  assert.deepEqual(actions,['frame','inspect'])
  await control('stopGoal')
  assert.equal(coordinator.status(web.id).session.control,undefined)
  await web.call('assist',{op:'stop',id})
  await observed
})
