import assert from 'node:assert/strict'
import {test} from 'node:test'
import {invitation, NOW, peopleWorld} from '../support/people.js'
import {tempFolder} from '../support/temp.js'

const SAM = 'sam@example.com',
  KIM = 'kim@example.com'
const world = (t, more) => peopleWorld(t, tempFolder(t), more)
const account = (w, email) => w.hub.data.accounts.find(one => one.email === email)

test('an invitation is joined only with the invited address, and only once', async t => {
  const w = world(t)
  const {id} = await w.people.handle(invitation(SAM, {level: 'view'}))
  const code = w.codeOf(SAM)
  assert.equal(JSON.stringify(w.hub.data).includes(code), false)

  for (const email of [KIM, undefined]) {
    const refused = await w.join(code, email)
    assert.deepEqual([refused.status, refused.data.code], [403, 'wrong_account'])
  }
  assert.ok(account(w, SAM).invite)

  const joined = await w.join(code, ' Sam@Example.com ', {name: 'Sam Lee'})
  assert.equal(joined.status, 200)
  assert.deepEqual(joined.data.account, {id, role: 'member', name: 'Sam Lee'})
  assert.equal(account(w, SAM).invite, undefined)
  assert.equal(w.hub.authenticate(joined.data.token, true, w.hub.data.devices[0].cloudPin), joined.data.deviceId)
  assert.equal(await w.join(code, SAM), null)
  assert.equal(w.hub.data.devices.length, 1)
})

test('an expired, a cancelled and a replaced link pair nothing', async t => {
  const w = world(t)
  const sam = await w.people.handle(invitation(SAM))
  const first = w.codeOf(SAM)
  t.mock.timers.setTime(NOW + 8 * 86_400_000)
  assert.equal(await w.join(first, SAM, {now: NOW + 8 * 86_400_000}), null)
  t.mock.timers.setTime(NOW)

  await w.people.handle({op: 'resend', id: sam.id})
  const second = w.codeOf(SAM)
  await w.people.handle({op: 'resend', id: sam.id})
  assert.equal(await w.join(second, SAM), null)

  const third = w.codeOf(SAM)
  await w.people.handle({op: 'remove', id: sam.id})
  assert.deepEqual(w.forgotten, [sam.id])
  assert.equal(await w.join(third, SAM), null)
  assert.equal(w.hub.data.devices.length, 0)
})

test('two waiting invitations are both kept over a restart', async t => {
  const dir = tempFolder(t)
  const first = peopleWorld(t, dir)
  await first.people.handle(invitation(SAM))
  await first.people.handle(invitation(KIM))
  const codes = [first.codeOf(SAM), first.codeOf(KIM)]

  const again = peopleWorld(t, dir)
  for (const [code, email] of [
    [codes[1], KIM],
    [codes[0], SAM]
  ])
    assert.equal((await again.join(code, email)).status, 200)
})

test('a mail that did not go out keeps the invitation and gives its link', async t => {
  const w = world(t, {mail: () => ({sent: false, reason: 'off'})})
  const answer = await w.people.handle(invitation(SAM))
  assert.equal(answer.sent, false)
  assert.match(answer.link, /\/workspace#join=[0-9A-Z]{24}$/)
  assert.equal((await w.join(answer.link.split('=')[1], SAM)).status, 200)
})

test('the refusals of an invitation', async t => {
  const w = world(t)
  const no = (data, code) => assert.rejects(async () => w.people.handle(data), {code})
  await no(invitation('nobody'), 'not_email')
  await no(invitation('OWNER@example.com'), 'own_address')
  await no(invitation(SAM, {machines: ['elsewhere']}), 'invalid_input')
  await w.people.handle(invitation(SAM))
  await no(invitation(SAM), 'already_invited')
  await w.join(w.codeOf(SAM), SAM)
  await no(invitation(SAM), 'already_access')
  for (let n = 0; n < 10; n++) await w.people.handle(invitation('p' + n + '@example.com'))
  await no(invitation('late@example.com'), 'too_many_waiting')
  delete w.hub.data.cloud.machineId
  await no(invitation('late@example.com'), 'not_signed_in')
})

test('nobody is told a pin or a key, and a member nothing of the others', async t => {
  const w = world(t)
  await w.people.handle(invitation(SAM, {level: 'edit'}))
  const joined = await w.join(w.codeOf(SAM), SAM)
  await w.people.handle(invitation(KIM))
  const owner = w.hub.state('mac').accounts
  assert.deepEqual(
    owner.map(one => one.screen),
    [undefined, false, false]
  )
  assert.deepEqual(
    owner.map(one => [one.email, one.access?.level, !!one.invited, 'invite' in one]),
    [
      [undefined, undefined, false, false],
      [SAM, 'edit', false, false],
      [KIM, 'off', true, false]
    ]
  )
  const member = w.hub.state(joined.data.deviceId)
  assert.deepEqual(
    member.accounts.map(one => Object.keys(one)),
    [
      ['id', 'role', 'name'],
      ['id', 'role', 'name']
    ]
  )
  assert.deepEqual(member.account, {
    id: member.account.id,
    role: 'member',
    name: SAM,
    access: {level: 'edit'},
    owner: w.hub.data.accounts[0].name
  })
})

test('access off refuses the next call, keeps the choices and on again needs no new invitation', async t => {
  const w = world(t)
  const {id} = await w.people.handle(invitation(SAM, {level: 'view', screen: true}))
  const {data} = await w.join(w.codeOf(SAM), SAM)
  const pin = w.hub.data.devices[0].cloudPin
  w.hub.data.jobs.push({id: 'j', from: data.deviceId, fromAccountId: id, target: 'mac', status: 'pending'})
  await w.people.handle({op: 'access', id, on: false})
  assert.throws(() => w.hub.authenticate(data.token, true, pin), {status: 403, code: 'access_off'})
  assert.equal(w.hub.data.jobs[0].status, 'cancelled')
  assert.deepEqual(account(w, SAM).access, {on: false, level: 'view'})
  assert.equal(w.hub.data.shares.length, 1)
  assert.deepEqual(w.hub.data.assistAccounts, [id])
  await w.people.handle({op: 'access', id, on: true})
  assert.equal(w.hub.authenticate(data.token, true, pin), data.deviceId)
})

test('a tick gives the everyday actions, and an earlier member changes only when the page is saved', async t => {
  const w = world(t)
  const old = w.hub.manage({op: 'create', name: 'Ada'}).account.id
  w.hub.data.shares.push({deviceId: 'mac', accountId: old, capabilities: ['note']})
  await w.people.handle({op: 'access', id: old, on: false})
  await w.people.handle({op: 'access', id: old, on: true})
  assert.deepEqual(w.hub.data.accounts.find(one => one.id === old).access, {on: true, level: 'off', legacy: true})

  await w.people.handle({op: 'access', id: old, machines: ['mac'], level: 'off', screen: false})
  assert.deepEqual(w.hub.data.shares, [{deviceId: 'mac', accountId: old, capabilities: ['note']}])
  await w.people.handle({op: 'access', id: old, machines: []})
  await w.people.handle({op: 'access', id: old, machines: ['mac']})
  const [{capabilities}] = w.hub.data.shares
  assert.ok(capabilities.includes('timer'))
  for (const kept of ['note', 'clipboard', 'shortcut', 'ask_ai']) assert.ok(!capabilities.includes(kept))
})

test('only the verified browser of the owner asks for people over the relay', async t => {
  const w = world(t)
  await w.people.handle(invitation(SAM))
  const {data} = await w.join(w.codeOf(SAM), SAM)
  assert.throws(() => w.cloud.handle(data.deviceId, {op: 'people', data: invitation(KIM)}), {status: 403})
})

test('the owner’s browser invites over the relay, and a repeat of the same message runs nothing', async t => {
  const w = world(t)
  const owner = await w.ownerBrowser()
  const first = await owner.ask('people', invitation(SAM))
  assert.deepEqual([first.status, first.data.sent], [200, true])
  assert.equal((await owner.ask('people', invitation(KIM), {again: true})).status, 409)
  assert.deepEqual(
    w.sent.filter(one => one.op === 'sendInvite').map(one => one.to),
    [SAM]
  )
})
