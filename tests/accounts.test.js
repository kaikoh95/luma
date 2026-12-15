import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hub } from '../hub/core.js'
import { Goals } from '../hub/goals.js'

function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-accounts-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const reopen = () => new Hub(dir, {name:'Home', ...options})
  const hub = reopen()
  const goals = new Goals(hub)
  const create = name => hub.manage({op:'create',name}).account.id
  const enroll = (accountId, name) => hub.pair({
    code:hub.createInvite(accountId).code, name, platform:'windows', capabilities:['note','timer','clipboard']
  })
  const share = (deviceId, accountId, capabilities, sender=deviceId) =>
    hub.share(sender, {deviceId,accountId,capabilities})
  const alice = create('Alice')
  const bob = create('Bob')
  const a = enroll(alice, 'Phone A').deviceId
  const b = enroll(bob, 'Phone B').deviceId
  return {hub, goals, create, enroll, share, alice, bob, a, b, reopen}
}

test('accounts bind to invitations, reject duplicate names and expire unused codes', t => {
  const {hub,create,alice,a,b} = setup(t)
  assert.equal(hub.state(a).account.id, alice)
  assert.equal(hub.state(a).account.role, 'member')
  assert.equal(hub.state('mac').account.role, 'owner')
  assert.throws(() => create('  ALICE '), {status:409})
  assert.throws(() => hub.manage({op:'remove',accountId:'owner'}), {status:403})
  hub.manage({op:'rename', accountId:alice, name:'Alice Chen'})
  assert.equal(hub.state(a).account.name, 'Alice Chen')
  const invite = hub.createInvite(alice)
  invite.expires = Date.now() - 1
  const client = {platform:'windows',name:'New phone',capabilities:['timer']}
  assert.throws(() => hub.pair({...client,code:invite.code}), {status:403})
  const next = hub.pair({...client,code:hub.createInvite(alice).code})
  assert.equal(hub.identity(next.deviceId).id, alice)
  assert.deepEqual(hub.state(a).devices.map(d => d.id), [a,next.deviceId])
  assert.deepEqual(hub.state(b).devices.map(d => d.id), [b])
  assert.deepEqual(hub.state('mac').devices.map(d => d.id), ['mac'])
})

test('one-way sharing exposes only the granted actions and attributes the sender', async t => {
  const {hub,share,enroll,alice,bob,a,b,reopen} = setup(t)
  const second = enroll(alice, 'Tablet').deviceId
  share(b,alice,['timer'])
  const shared = hub.device(b, second)
  assert.equal(shared.shared, true)
  assert.equal(shared.accountName, 'Bob')
  assert.deepEqual(shared.capabilities, ['timer'])
  assert.deepEqual(hub.state(b).devices.map(d => d.id), [b])
  assert.equal((await hub.ask(a,{target:b,text:'Note green tea'})).job, null)
  const {job} = await hub.ask(a,{target:b,text:'Timer 30s'})
  assert.equal(job.status, 'pending')
  assert.equal(job.fromAccountName, 'Alice')
  assert.equal(job.fromDeviceName, 'Phone A')
  assert.equal(hub.state(b).jobs[0].id, job.id)
  assert.equal(hub.state(b).account.id,bob)
  assert.deepEqual(hub.state(second).jobs, [])
  assert.deepEqual(hub.state('mac').jobs, [])
  assert.deepEqual(reopen().device(b,a).capabilities,['timer'])
})

test('only a device itself or its own Mac account can grant access', t => {
  const {hub,share,enroll,alice,bob,a,b} = setup(t)
  const ownerPhone = enroll('owner','Owner phone').deviceId
  const sibling = enroll(alice,'Second phone').deviceId
  assert.throws(() => share(a,bob,['note'],sibling), {status:403})
  assert.throws(() => share(a,bob,['launch']), {status:400})
  assert.throws(() => share(a,alice,['note']), {status:400})
  share(a,'owner',['note'])
  assert.throws(() => share(a,bob,['note'],'mac'), {status:403})
  share(a,bob,['note'])
  assert.throws(() => share(a,'owner',['note'],b), {status:403})
  share(ownerPhone,bob,['timer'],'mac')
  assert.deepEqual(hub.device(ownerPhone,b).capabilities,['timer'])
  assert.equal(hub.state(b).shares.some(s => s.deviceId === ownerPhone),false)
})

test('replacing a grant cancels withdrawn pending actions and keeps allowed work', async t => {
  const {hub,share,alice,a,b} = setup(t)
  share(b,alice,['timer','note'])
  const timer = (await hub.ask(a,{target:b,text:'Timer 30s'})).job
  const note = (await hub.ask(a,{target:b,text:'Note tea'})).job
  share(b,alice,['note'])
  assert.equal(timer.status,'cancelled')
  assert.equal(note.status,'pending')
  share(b,alice,['note','timer'])
  await assert.rejects(hub.resolve(b,timer.id,{status:'running'}), {status:409})
  await hub.resolve(b,note.id,{status:'running'})
  await hub.resolve(b,note.id,{status:'done',result:'Saved'})
  share(b,alice,[])
  assert.equal(hub.state(a).devices.some(d => d.id === b), false)
  assert.equal(hub.state(a).jobs.find(j => j.id === note.id).status,'done')
})

test('clipboard history, duplicate suppression, deletion and clearing are per account', t => {
  const {hub,share,alice,a,b,enroll} = setup(t)
  const second = enroll(alice,'Second phone').deviceId
  share(b,alice,['clipboard'])
  for (const id of ['mac',a,b,second]) hub.clipboard(id,{enabled:true})
  for (const id of ['mac',a,b]) hub.clipboard(id,{text:'Same phrase'})
  const [first, other, local] = [a,b,'mac'].map(id => hub.state(id).clips[0])
  assert.equal(new Set([first.id,other.id,local.id]).size, 3)
  assert.deepEqual(hub.state(second).clips.map(c => c.id), [first.id])
  hub.clipboard(a,{delete:other.id})
  hub.clipboard('mac',{delete:first.id})
  assert.deepEqual(hub.state(a).clips.map(c => c.id), [first.id])
  assert.deepEqual(hub.state(b).clips.map(c => c.id), [other.id])
  hub.clipboard('mac',{clear:true})
  assert.deepEqual(hub.state('mac').clips, [])
  assert.deepEqual(hub.state(a).clips.map(c => c.id), [first.id])
  hub.clipboard(second,{delete:first.id})
  assert.deepEqual(hub.state(a).clips, [])
  assert.deepEqual(hub.state(b).clips.map(c => c.id), [other.id])
})

test('a full clipboard and expired entries do not evict another account’s history', t => {
  const {hub,a,b} = setup(t)
  for (const id of [a,b]) hub.clipboard(id,{enabled:true})
  hub.clipboard(b,{text:'Keep me'})
  for (let i=0; i<51; i++) hub.clipboard(a,{text:'Clip ' + i})
  assert.equal(hub.state(a).clips.length,50)
  assert.equal(hub.state(a).clips.at(-1).text,'Clip 1')
  hub.state(a).clips[0].createdAt = new Date(Date.now() - 91*86400000).toISOString()
  assert.equal(hub.state(a).clips[0].text,'Clip 49')
  assert.deepEqual(hub.state(b).clips.map(c => c.text),['Keep me'])
})

test('member removal withdraws invitations, devices, goals, grants, requests and private clips', async t => {
  const {hub,goals,share,alice,bob,a,b,enroll,reopen} = setup(t)
  const second = enroll(alice, 'Tablet')
  share(b,alice,['note'])
  share(a,bob,['timer'])
  share('mac',alice,['note'])
  const incoming = (await hub.ask(b,{target:a,text:'Timer 20s'})).job
  const outgoing = (await hub.ask(a,{target:b,text:'Note tea'})).job
  const {goal} = goals.handle({op:'create',brief:'Note welcome',target:b},a)
  hub.clipboard(a,{enabled:true})
  hub.clipboard(a,{text:'Private text'})
  const {code} = hub.createInvite(alice)
  hub.manage({op:'remove',accountId:alice})
  assert.throws(() => hub.pair({code,name:'Lost phone',platform:'windows',capabilities:['timer']}), {status:403})
  assert.throws(() => hub.authenticate(second.token), {status:401})
  assert.throws(() => hub.identity(a), {status:401})
  assert.equal(incoming.status,'cancelled')
  assert.equal(outgoing.status,'cancelled')
  const restored = reopen()
  assert.equal(restored.data.goals.some(g => g.id === goal.id),false)
  assert.deepEqual(restored.data.shares,[])
  assert.deepEqual(restored.data.clips,[])
  assert.deepEqual(restored.state(b).devices.map(d => d.id),[b])
  assert.equal(restored.state(b).account.name,'Bob')
})

test('revocation blocks planned and pending shared goals, including after restart', async t => {
  const {hub,goals,share,alice,a,b,reopen} = setup(t)
  share(b,alice,['timer','note'])
  const make = () => {
    const {goal} = goals.handle({op:'create',target:b,brief:'Note tea\nTimer 30s'},a)
    goals.handle({op:'start',id:goal.id},a)
    return goal
  }
  const pending = make()
  await goals.tick()
  const id = pending.steps[0].jobId
  const queued = make()
  share(b,alice,[])
  await goals.tick()
  await goals.tick()
  assert.equal(queued.state,'blocked')
  assert.equal(pending.state,'blocked')
  assert.equal(hub.data.jobs.length,1)
  assert.equal(hub.data.jobs[0].id,id)
  assert.equal(hub.data.jobs[0].status,'cancelled')
  const restored = reopen()
  const worker = new Goals(restored)
  await worker.tick()
  assert.ok(restored.state(a).goals.every(g => g.state === 'blocked' && g.index === 0))
  assert.deepEqual(restored.state(b).goals,[])
})

test('when the model returns, a narrowed grant is checked again before queuing', async t => {
  const planning = Promise.withResolvers()
  const {hub,share,alice,a,b} = setup(t,{think:() => planning.promise})
  share(b,alice,['note','timer'])
  const answer = hub.ask(a,{target:b,text:'Could you jot this thought down for later?'})
  assert.equal(hub.thinking,true)
  share(b,alice,['timer'])
  planning.resolve({action:'note',value:'A thought'})
  await assert.rejects(answer, {status:403})
  assert.deepEqual(hub.data.jobs,[])
  assert.equal(hub.thinking,false)
})

test('if a device disappears from the account during model planning, nothing is queued', async t => {
  const planning = Promise.withResolvers()
  const {hub,share,alice,a,b} = setup(t,{think:() => planning.promise})
  share(b,alice,['note'])
  const answer = hub.ask(a,{target:b,text:'I want to remember an idea'})
  assert.equal(hub.thinking,true)
  share(b,alice,[])
  planning.resolve({action:'note',value:'An idea'})
  await assert.rejects(answer, {status:404})
  assert.deepEqual(hub.data.jobs,[])
})
