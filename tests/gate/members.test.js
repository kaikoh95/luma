import assert from 'node:assert/strict'
import {test} from 'node:test'
import {openEngine} from '../../hub/cutover.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {clock, random} from '../support/clock.js'
import {account, channel, gateWorld, machine, other, route} from '../support/gate.js'
import {tempFolder} from '../support/temp.js'

const MEMBER = 'a11ce000-0000-4000-8000-0000000000b1'
const WEB = 'web_member'

test('every door entry outside the closed list is refused to a member with not_owner, a new one too', async t => {
  const dir = tempFolder(t)
  const says = name => ({
    read: true,
    through: null,
    long: false,
    lane: () => null,
    run: async ({requester}) => ({name, account: requester.account})
  })
  // The hub names this computer 'mac' in a share, and the gate knows it by the engine's own ID.
  const shares = [{deviceId: 'mac', accountId: MEMBER, capabilities: ['timer']}]
  const accounts = /** @type {any[]} */ ([])
  const opened = await openEngine({
    dir,
    made: {hub: {data: {accounts, devices: [], shares}}},
    engine: {
      classes: {},
      account,
      workspace: 'ws_1',
      program: 'test',
      doors: {'chats.list': says('list'), 'made.up': says('new'), 'notes.heads': says('heads')},
      ports: {products: {}, clock: clock({at: 1_800_000_000_000}), random: random('members')},
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)})
    }
  })
  t.after(() => opened.close())
  assert.equal(opened.fault, null)
  const as =
    peer =>
    (entry, input = {}, more = {}) =>
      opened.door.handle({surface: 'portal', peer, body: {entry, input, ...more}})
  const member = as({id: WEB, account: MEMBER}),
    owner = as({id: 'web_owner'})

  // With of:'owner' a member who was given the owner's notes runs on the owner's channel, in a notebook of their own.
  const record = /** @type {any} */ ({id: MEMBER, role: 'member'})
  const borrows = () => member('notes.heads', {}, {of: 'owner'})
  await assert.rejects(borrows(), {code: 'not_owner'})
  accounts.push(record)
  await assert.rejects(borrows(), {code: 'not_owner'})
  record.access = {on: true, level: 'view'}
  assert.deepEqual((await borrows()).value.account, {id: account, standing: 'owner'})
  await assert.rejects(owner('notes.heads', {}, {of: 'owner'}), {code: 'not_owner'})
  await assert.rejects(member('chats.list', {}, {of: 'owner'}), {code: 'not_owner'})
  await assert.rejects(member('notes.heads', {}, {of: 'kim'}), {code: 'invalid_input'})
  record.access.level = 'off'
  await assert.rejects(borrows(), {code: 'not_owner'})
  delete record.access

  // The door names the member from its pairing, and an entry of the list runs under that account.
  assert.deepEqual((await member('chats.list')).value.account, {id: MEMBER, standing: 'member'})
  assert.equal((await owner('made.up')).value.account.standing, 'owner')
  assert.equal('result' in (await member('describe')), true)

  const no = {code: 'not_owner', status: 403}
  await assert.rejects(member('made.up'), no)
  await assert.rejects(member('reconcile', {operation: 'op_1'}), no)
  await assert.rejects(member('start', {action: 'files.write', input: {}}), no)
  await assert.rejects(member('start', {action: 'universe.read', input: {}}), no)
  // A body that names an account, a machine or a surface is refused.
  for (const name of ['account', 'machine', 'surface'])
    await assert.rejects(member('describe', {}, {[name]: account}), {code: 'invalid_input'})
  // The account of a peer is never the owner's.
  await assert.rejects(as({id: WEB, account})('describe'), {code: 'invalid_input'})

  // The People grants of today's hub reach the rights, read anew at each call.
  const rights = () =>
    opened.host.parts.access.rights(opened.host.view, {
      kind: 'web',
      account: {id: MEMBER, standing: 'member'},
      origin: 'none'
    })
  assert.deepEqual([...rights().devices.get(opened.host.machine)], ['devices.run.timer'])
  shares.length = 0
  assert.equal(rights().devices.size, 0)
})

async function memberWorld() {
  const w = await gateWorld({connect: false})
  const via = channel('portal', {
    account: {id: MEMBER, standing: 'member'},
    handle: WEB,
    machine: 'none',
    deviceClass: 'web'
  })
  const member = w.access.stamp(w.view, via).requester
  w.grants = []
  w.access.people(of => (of === MEMBER ? {on: true, level: 'off', legacy: true, grants: w.grants, hosts: []} : null))
  const check = over => w.check(w.call({requester: member, channel: via, ...over}))
  return {w, member, check}
}
const timer = on => ({action: 'devices.run.timer', input: {machine: on, action: 'timer', seconds: 60}})

test('a People grant allows exactly its actions on its device, and a revoked one refuses the action that waits', async () => {
  const {w, member, check} = await memberWorld()
  // A member without a grant starts with none.
  assert.equal((await check(timer(machine))).code, 'scope_needed')
  assert.equal(w.access.rights(w.view, member).devices.size, 0)

  w.grants = [{device: machine, actions: ['devices.run.timer']}]
  const answer = await check(timer(machine))
  assert.equal(answer.ok, true, answer.code)
  assert.equal(answer.needs, 'press')
  // Another action on that device, and that action on a device that was not lent.
  assert.equal(
    (await check({action: 'devices.run.note', input: {machine, action: 'note', text: 'Milk.'}})).code,
    'scope_needed'
  )
  assert.equal((await check(timer(other))).code, 'not_found')
  // Two grants do not lend each other's actions.
  w.grants = [
    {device: machine, actions: ['devices.run.timer']},
    {device: other, actions: ['devices.run.note']}
  ]
  assert.equal((await check(timer(other))).code, 'scope_needed')

  w.grants = []
  assert.equal((await check(timer(machine))).code, 'scope_needed')
  // Nothing of the owner: with no machine ticked no machine run, and never a Universe or a setting.
  const rights = w.access.rights(w.view, member)
  for (const action of ['tasks.run', 'universe.read', 'files.write', 'web.read'])
    assert.equal(rights.actions.has(action), false)
  // A run of the member has exactly what the member has.
  assert.deepEqual(w.access.rights(w.view, {...member, kind: 'run', id: 'run_1'}), rights)
  assert.equal(w.access.may(member, 'answer'), true)
  assert.equal(w.access.may(member, 'configure'), false)
})

test("a member's AI is what runs on a ticked machine, and no other", async () => {
  const {w, member} = await memberWorld()
  const held = {on: true, level: 'off', legacy: false, grants: [], hosts: [other]}
  w.access.people(of => (of === MEMBER ? held : null))
  const goes = (catalogue, requester = member) => {
    const chosen = w.routing.choose({
      purpose: 'reasoning-only',
      rights: w.access.rights(w.view, requester),
      dataClass: 'usual',
      size: {bytes: 10, images: 0, audio: 0},
      budget: {money: null},
      catalogue
    })
    return chosen.ok ? chosen.route.id : chosen.reason
  }
  for (const type of ['local', 'cli', 'api']) assert.equal(goes([route({type, host: other})]), 'route_1')
  assert.equal(goes([route({type: 'local'})]), 'member')
  assert.equal(w.access.rights(w.view, member).actions.has('tasks.run'), true)

  // Unticked at once, and the owner goes on using the machine.
  held.hosts = []
  assert.equal(goes([route({type: 'cli', host: other})]), 'member')
  assert.equal(w.access.rights(w.view, member).actions.has('tasks.run'), false)
  assert.equal(goes([route({type: 'cli', host: other})], w.owner), 'route_1')

  // A member from before invitations keeps a local model of this computer alone.
  held.legacy = true
  assert.equal(goes([route({type: 'local'})]), 'route_1')
  assert.equal(goes([route({type: 'cli'})]), 'member')
  assert.equal(goes([route({type: 'local', host: other})]), 'member')

  held.on = false
  assert.equal(goes([route({type: 'local'})]), 'member')
  assert.equal(w.access.rights(w.view, member).scopes.size, 0)
})
