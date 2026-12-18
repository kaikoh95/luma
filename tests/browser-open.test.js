import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fixture} from './cloud-fixture.js'

test('only the owner can send a public site to an eligible machine, with no model or viewer',async t=>{
  const calls=[]
  const {hub,pair,close}=await fixture({execute:async action=>{calls.push(action);return {ok:true}}})
  t.after(close)
  const member=hub.manage({op:'create',name:'Member'}).account
  const other=await pair(member.id,'web')
  const desktop=await pair('owner','windows','Desk',{capabilities:['open_url']})
  const url='https://example.org/'
  const request={op:'openSite',target:'mac',url}
  await assert.rejects(hub.sessions.handle(other.id,request),{status:403})
  await assert.rejects(hub.sessions.handle('mac',{...request,url:'http://localhost/'}),{status:400})
  assert.deepEqual(calls,[])
  assert.deepEqual(await hub.sessions.handle('mac',request),{status:'done'})
  assert.deepEqual(calls,[{action:'open_url',value:url}])
  assert.deepEqual(await hub.sessions.handle('mac',{...request,target:desktop.id}),{status:'pending'})
  assert.equal(hub.data.jobs[0].target,desktop.id)
  assert.equal(hub.data.jobs[0].accountRun,true)
  assert.equal(calls.length,1)
})
