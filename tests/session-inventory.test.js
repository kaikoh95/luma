import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {fixture} from './cloud-fixture.js'
import {Hub} from '../hub/core.js'
import {Assistance} from '../hub/assist.js'
import {sessionInventory} from '../hub/session-inventory.js'
import {tmuxSnapshot} from '../hub/observations.js'

globalThis.location={origin:'https://test.invalid'}
const {exchange}=await import('../site/public/workspace-pools.js')
delete globalThis.location
const counts={target:'mac',countOnly:true}
const names={...counts,countOnly:false}
const line=n=>'$'+n+'\t3\t'+(n%2===1?2:0)+'\t1700100100'

async function setup(t){
  const f=await fixture()
  t.after(f.close)
  const {hub}=f
  const calls=[]
  const run=async(_file,args)=>{
    calls.push(args[0])
    if(args[0]==='list-sessions') return {stdout:line(1)+'\n'+line(2)+'\n'}
    const n=Number(args[3].slice(1,-1))
    return {stdout:line(n)+'\tprivate-label-'+n+'\n'}
  }
  hub.readTmux=opts=>tmuxSnapshot({...opts,run,installed:()=>true})
  const owner=await f.pair('owner','web','Owner')
  const send=async(data,target=owner)=>(await exchange(target.peer,'inventory',data,undefined,f.send)).data
  return {...f,owner,send,calls}
}

test('on-demand session counts and names use distinct fresh reads without touching chat',async t=>{
  const f=await setup(t),{calls,hub,send,wire}=f
  const totals=await send(counts)
  assert.deepEqual(totals,{total:2,attached:1,checkedAt:totals.checkedAt})
  assert(Number.isFinite(Date.parse(totals.checkedAt)))
  assert.deepEqual(calls,['list-sessions'])
  const list=await send(names)
  assert.deepEqual(list.sessions,[{name:'private-label-1',windows:3,attached:true},{name:'private-label-2',windows:3,attached:false}])
  const res=await fetch(f.origin+'/v1/inventory',{method:'POST',headers:{'Content-Type':'application/json',
    Authorization:'Bearer '+f.token},body:JSON.stringify(names)})
  assert.equal(res.status,200)
  assert.deepEqual((await res.json()).sessions,list.sessions)
  assert.equal(calls.filter(k=>k==='list-sessions').length,3)
  assert.equal(hub.data.jobs.length,0)
  assert(!JSON.stringify([wire,hub.data]).includes('private-label-'))
})

test('pool membership never grants session inspection, and no arguments or other targets are accepted',async t=>{
  const {pair,hub,send,calls}=await setup(t)
  const member=await pair(hub.manage({op:'create',name:'Member'}).account.id,'web')
  const desktop=await pair()
  for(const peer of [member,desktop]) await assert.rejects(send(names,peer),{status:403})
  for(const bad of [{},{...counts,target:desktop.id},{...names,countOnly:1},{...names,query:'unexpected'}]){
    await assert.rejects(send(bad),{status:400})
  }
  assert.deepEqual(calls,[])
})

test('cancel, revocation, replacement and concurrent reads never return the pending inventory',async t=>{
  const {hub,owner}=await setup(t)
  const original=hub.readTmux
  for(const event of ['cancel','replace','expire','revoke']){
    const entered=Promise.withResolvers(),release=Promise.withResolvers()
    const index=hub.data.devices.findIndex(d=>d.id===owner.id)
    const sender=hub.data.devices[index],expires=sender.expiresAt
    const controller=new AbortController()
    hub.readTmux=async opts=>{
      const value=await original(opts)
      entered.resolve()
      await release.promise
      return value
    }
    const read=()=>sessionInventory(hub,owner.id,names,controller.signal)
    const check=read()
    await entered.promise
    await assert.rejects(read(),{status:429})
    if(event==='cancel') controller.abort()
    if(event==='replace') hub.data.devices[index]={...sender}
    if(event==='expire') sender.expiresAt='2000-01-01T00:00:00Z'
    if(event==='revoke') hub.data.devices.splice(index,1)
    release.resolve()
    await assert.rejects(check,{status:403})
    sender.expiresAt=expires
    hub.data.devices[index]=sender
  }
  hub.readTmux=async()=>{throw Error('private-label')}
  await assert.rejects(sessionInventory(hub,owner.id,names),e=>e.status===503 && !e.message.includes('private-label'))
})

// Drive each poll ourselves, keeping both sides of the encrypted relay and
// the real receiving approval path. Every reader and frame is synthetic.
async function linked(t,{platform='linux',desktop=false}={}){
  const f=await setup(t)
  const host=await f.pair('owner',platform,'Other desktop')
  const path=join(f.dir,'receiver')
  mkdirSync(path)
  const hub=new Hub(path,{hostPlatform:platform})
  hub.readTmux=f.hub.readTmux
  f.hub.readTmux=async()=>{f.calls.push('unexpected coordinator read')}
  const frames=[]
  const service=new Assistance(hub,async command=>{
    frames.push(command)
    return {ok:true,image:'data:image/jpeg;base64,TEST'}
  })
  const peer={info:{id:host.id},call:host.call}
  service.attach(peer)
  const {link}=service,poll=link.poll.bind(link)
  link.poll=()=>{}
  t.after(()=>{peer.info=null;service.close()})
  await service.handle('mac',{op:'upstream',allow:true})
  await poll()
  const viewer=desktop?'mac':f.owner.id,coordinator=f.hub.assistance
  const {session:{id}}=await coordinator.handle(viewer,{op:'request',target:host.id})
  const args={target:host.id,sessionId:id,countOnly:true}
  await poll()
  const send=data=>desktop?sessionInventory(f.hub,viewer,data):f.send(data)
  let pending
  const approve=async()=>{
    await service.handle('mac',{op:'approve',id})
    pending=poll()
    for(let i=0;!coordinator.session?.active && i<100;i++) await tick()
    assert.equal(coordinator.session?.active,true)
  }
  const progress=async()=>{await pending;pending=poll()}
  const read=async(data=args)=>{
    const response=send(data)
    await progress()
    return response
  }
  return {f,hub,service,peer,frames,coordinator,viewer,args,approve,read,progress,send}
}

test('attended owner requests run only the linked Linux reader, alongside frames, over encrypted messages',async t=>{
  const {f,hub,service,frames,coordinator,viewer,args,approve,read,send,progress}=await linked(t)
  const state=()=>coordinator.status(viewer)
  assert.equal(state().targets.find(d=>d.id===args.target).inventoryV1,true)
  assert.equal(service.status('mac').session.inventoryV1,true)
  assert.equal(state().session.inventoryV1,undefined)
  await assert.rejects(send(args),{status:403})
  await approve()
  assert.equal((await f.owner.call('state')).assistance.session.inventoryV1,true)
  const other=await f.pair('owner','web')
  await assert.rejects(f.send(args,other),{status:403})
  await assert.rejects(sessionInventory(f.hub,'mac',args),{status:403})
  await assert.rejects(send({...args,sessionId:'old'}),{status:403})
  await assert.rejects(send({...args,target:other.id}),{status:403})
  await assert.rejects(send({...args,selector:'invalid'}),{status:400})
  assert.deepEqual(f.calls,[])
  const frame=coordinator.handle(viewer,{op:'frame',id:args.sessionId})
  const summary=send(args)
  await progress()
  assert.match((await frame).image,/TEST$/)
  await progress()
  assert.equal((await summary).total,2)
  assert.equal((await summary).sessions,undefined)
  assert.deepEqual(f.calls,['list-sessions'])
  assert.equal((await read({...args,countOnly:false})).sessions[0].name,'private-label-1')
  assert.deepEqual(f.calls,['list-sessions','list-sessions','display-message','display-message'])
  assert.deepEqual(frames,[{op:'frame'}])
  assert(!JSON.stringify([f.wire,hub.data,f.hub.data,state()]).includes('private-label'))
  await service.handle('mac',{op:'stop'})
  await tick()
  await assert.rejects(send(args),{status:403})
})

test('the desktop viewer can check a linked Mac, and invalid host state or absent tmux never falls back to this machine',async t=>{
  const {f,hub,peer,coordinator,viewer,args,approve,read}=await linked(t,{platform:'macos',desktop:true})
  await approve()
  const call=peer.call
  // A check for a different scope cannot be substituted, even by the
  // receiving peer, and the host does not read until verification succeeds.
  peer.call=(path,data)=>call(path,data?.inventoryCheck?{...data,countOnly:!data.countOnly}:data)
  await assert.rejects(read(),{status:503})
  peer.call=call
  assert.deepEqual(f.calls,[])
  assert.equal((await read()).attached,1)
  hub.readTmux=async()=>({failed:true,text:'private-label'})
  await assert.rejects(read(),e=>e.status===503 && !e.message.includes('private-label'))
  assert.equal(coordinator.status(viewer).session.active,true)
  hub.readTmux=async()=>({inventory:{checkedAt:new Date().toISOString(),total:48,attached:0,
    sessions:Array.from({length:48},()=>({name:'電'.repeat(110),windows:1,attached:false}))}})
  const list=await read({...args,countOnly:false})
  assert.equal(list.partial,true)
  assert(list.sessions.length>0 && list.sessions.length<48)
  assert.deepEqual(f.calls,['list-sessions'])
})

test('a local sharing stop during a linked read discards results and ends the exact session',async t=>{
  const {hub,service,coordinator,args,approve,send}=await linked(t)
  await approve()
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  const original=hub.readTmux
  hub.readTmux=async opts=>{
    const result=await original(opts)
    entered.resolve(opts)
    await release.promise
    return result
  }
  const rejected=assert.rejects(send({...args,countOnly:false}),e=>[403,409].includes(e.status))
  const opts=await entered.promise
  assert(opts.authorized())
  await assert.rejects(send(args),{status:409})
  await service.handle('mac',{op:'upstream',allow:false})
  assert.equal(opts.signal.aborted,true)
  assert(!opts.authorized())
  release.resolve()
  await rejected
  assert.equal(coordinator.session,null)
})

test('the receiver never probes when the exact viewer leaves before the read confirmation',async t=>{
  const {f,peer,coordinator,viewer,args,approve,send}=await linked(t)
  const call=peer.call
  let checks=0
  peer.call=async(path,data)=>{
    if(data?.inventoryCheck){
      checks++
      await coordinator.handle(viewer,{op:'stop',id:args.sessionId})
    }
    return call(path,data)
  }
  await approve()
  await assert.rejects(send(args),{status:409})
  await tick()
  assert.equal(checks,1)
  assert.deepEqual(f.calls,[])
})

test('the coordinator projects only verified metadata and rejects malformed replies',async t=>{
  const {f,peer,args,approve,read}=await linked(t)
  const call=peer.call
  peer.call=(path,data)=>{
    const inventory=data?.reply?.result?.inventory
    if(inventory){
      inventory.unrelated='private-label'
      if(inventory.sessions) inventory.sessions[0].name='unexpected\nline'
      else inventory.sessions=[{name:'private-label'}]
    }
    return call(path,data)
  }
  await approve()
  assert.deepEqual(Object.keys(await read()).sort(),['attached','checkedAt','total'])
  await assert.rejects(read({...args,countOnly:false}),{status:503})
  assert(!JSON.stringify(f.hub.data).includes('private-label'))
})

test('manual handoffs, unsupported platforms and subsequent changes in scope do not authorize linked checks',async t=>{
  const {f,coordinator,viewer,args,approve,send}=await linked(t,{platform:'windows'})
  assert.equal(coordinator.status(viewer).targets.find(d=>d.id===args.target).inventoryV1,undefined)
  await approve()
  await assert.rejects(send(args),{status:403})
  assert.deepEqual(f.calls,[])
  const mac=await linked(t,{platform:'macos'})
  await mac.approve()
  mac.coordinator.session.manual=true
  await assert.rejects(mac.send(mac.args),{status:403})
  assert.equal(mac.coordinator.status(mac.viewer).session.inventoryV1,undefined)
  assert.deepEqual(mac.f.calls,[])
})
