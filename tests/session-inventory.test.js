import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './cloud-fixture.js'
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
