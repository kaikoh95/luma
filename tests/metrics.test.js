import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {Metrics} from '../hub/metrics.js'

test('per-chat usage persists, isolates accounts and never stores model text or charges for local work',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-usage-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,{think:async()=>({action:'chat',reply:'sample response'})})
  const meter=new Metrics(hub)
  const account=hub.manage({op:'create',name:'Another member'}).account.id
  const self=hub.pair({code:hub.createInvite(account).code,platform:'android',capabilities:['note'],name:'Test'}).deviceId
  const chat=randomUUID()
  const ask=(self,id,text)=>meter.track(self,id,'Chat',()=>hub.ask(self,{text}))
  await ask('mac',chat,'Note stored locally')
  assert.equal(meter.view('mac').total.input,0)
  await ask('mac',chat.toUpperCase(),'sample question')
  await ask('mac',randomUUID(),'sample question')
  await ask(self,chat,'sample question')
  await hub.think({text:'a draft'},['--write'],{owner:'mac',chatId:chat})
  const {sessions,total}=meter.view('mac')
  assert.equal(total.requests,3)
  assert.equal(total.calls,3)
  assert.equal(total.cost,0)
  assert.equal(sessions.length,2)
  assert.equal(sessions[0].calls,2)
  assert.equal(sessions[0].id,chat)
  assert.ok(total.input>0 && total.output>0)
  assert.equal(meter.view(self).total.requests,1)
  assert.doesNotMatch(JSON.stringify(hub.data.usage),/sample|draft|stored locally/)
  assert.deepEqual(new Metrics(new Hub(dir)).view('mac').total,total)
})
test('recent usage is bounded while all-time counts are retained',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-usage-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir)
  const meter=new Metrics(hub)
  for(let i=0;i<255;i++) await meter.track('mac',randomUUID(),'Chat',async()=>({}))
  const data=meter.view('mac')
  assert.equal(data.total.requests,255)
  assert.equal(data.sessions.length,250)
})
