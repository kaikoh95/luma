import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {seal,unseal} from '../hub/cloud.js'
import {workspaceSnapshot} from '../hub/state-sync.js'
globalThis.location={origin:'https://example.invalid'}
const {exchange}=await import('../site/public/workspace-pools.js')
function fixture(){
  const peer={token:randomBytes(32).toString('base64url'),id:crypto.randomUUID(),pin:randomBytes(32).toString('hex'),pool:crypto.randomUUID()}
  const key=createHash('sha256').update(peer.token).digest('hex')
  const state={
    self:peer.id,browserSession:{expiresAt:Date.now()+5000},account:{id:'owner'},
    devices:[{online:true}],goals:[],pool:{usage:{cpu:43}},
    jobs:Array.from({length:18},(_,id)=>({id,summary:'x'.repeat(280),status:'done'})),
    metrics:{sessions:Array.from({length:70},(_,id)=>({id,title:'y'.repeat(250),cost:0}))},
    chatSessions:Array.from({length:50},(_,id)=>({id,reply:'z'.repeat(120)}))
  }
  const bytes=[],calls=[]
  async function respond(p,modify=x=>x){
    const msg=unseal(p.box,key,p.pin,'request')
    calls.push(msg.data)
    const data=modify(await workspaceSnapshot(state,msg.data))
    const box=seal({request:msg.request,status:200,data},key,p.pin,'response')
    bytes.push(box.length)
    return {box}
  }
  const fetchState=(target=peer,send=respond)=>exchange(target,'state',{},undefined,send).then(r=>r.data)
  return {state,fetchState,respond,bytes,calls,peer}
}

test('encrypted state skips identical sections, preserving current grants, jobs and freshness',async t=>{
  const {state,fetchState,bytes}=fixture()
  const initial=await fetchState()
  assert.deepEqual(initial,state)
  initial.jobs[0].summary='client changed this'
  state.devices[0].online=false
  state.pool.usage.cpu=81
  assert.deepEqual(await fetchState(),state)
  assert.ok(bytes[1]<bytes[0]/10)
  t.diagnostic('Encrypted state response '+bytes[0]+' → '+bytes[1]+' bytes when only presence and CPU change')
  state.jobs[2].status='pending'
  assert.deepEqual(await fetchState(),state)
  assert.ok(bytes[2]>bytes[1] && bytes[2]<bytes[0])
  state.jobs=[]
  state.metrics=null
  assert.deepEqual(await fetchState(),state)
  delete state.chatSessions
  assert.deepEqual(await fetchState(),state)
})

test('old clients and unlinked targets get complete snapshots, different peers never inherit history',async()=>{
  const {state,fetchState,calls,peer}=fixture()
  assert.equal(workspaceSnapshot(state,{}),state)
  await fetchState()
  await fetchState({...peer})
  assert.deepEqual(calls[1].snapshotV1,{})
  const unlinked={...peer}
  delete unlinked.pool
  assert.deepEqual(await fetchState(unlinked),state)
  assert.deepEqual(calls[2],{})
  const native={...state,browserSession:undefined}
  assert.equal(workspaceSnapshot(native,{snapshotV1:{}}),native)
})

test('missing base, changed account, malformed references and rejected grants discard cached data',async()=>{
  const {state,fetchState,respond,peer,calls}=fixture()
  const modify=fn=>fetchState(peer,packet=>respond(packet,fn))
  await fetchState()
  await assert.rejects(modify(x=>({...x,account:{id:'different'}})),/verify/)
  await fetchState()
  assert.deepEqual(calls.at(-1).snapshotV1,{})
  await assert.rejects(modify(x=>({...x,snapshotV1:{devices:'a'.repeat(43)}})),/verify/)
  await fetchState()
  await assert.rejects(fetchState(peer,async()=>{throw Object.assign(Error('expired'),{status:403})}),/expired/)
  assert.deepEqual(await fetchState(),state)
  assert.deepEqual(calls.at(-1).snapshotV1,{})
})

test('overlapping replies use the correct base, an older read cannot evict a newer snapshot',async()=>{
  const {state,fetchState,respond,peer,calls}=fixture()
  await fetchState()
  const old=structuredClone(state)
  const held=Promise.withResolvers(),arrived=Promise.withResolvers()
  const pending=fetchState(peer,async packet=>{
    const response=await respond(packet)
    arrived.resolve()
    await held.promise
    return response
  })
  await arrived.promise
  state.jobs[0].status='updated'
  assert.deepEqual(await fetchState(),state)
  held.resolve()
  assert.deepEqual(await pending,old)
  await fetchState()
  assert.notEqual(calls.at(-1).snapshotV1.jobs,calls[1].snapshotV1.jobs)
})

test('large first sync compresses complete Unicode goal history, then returns to small deltas',async t=>{
  const {state,fetchState,respond,peer,calls,bytes}=fixture()
  state.goals=Array.from({length:128},(_,id)=>({id,owner:peer.id,steps:[{detail:'Weekly summary 🌱 週間報告 '.repeat(190)}]}))
  const original=Buffer.byteLength(JSON.stringify(state))
  assert.ok(original>760000)
  assert.deepEqual(await fetchState(),state)
  assert.equal(calls[0].gzipV1,true)
  assert.ok(bytes[0]<760000)
  assert.deepEqual(await fetchState(),state)
  assert.ok(bytes[1]<1024)
  t.diagnostic('Large initial state '+original+' UTF-8 bytes, encrypted compressed response '+bytes[0]+' bytes, next refresh '+bytes[1])
  state.goals[32].steps[0].detail='Changed'
  await assert.rejects(fetchState(peer,p=>respond(p,d=>({...d,size:d.size-1}))),/read the workspace/)
  assert.deepEqual(await fetchState(),state)
  assert.deepEqual(calls.at(-1).snapshotV1,{})
  assert.deepEqual(workspaceSnapshot(state,{snapshotV1:{}}).goals,state.goals)
})
