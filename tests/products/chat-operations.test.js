// The chat operations of the phone and Windows apps over the engine, and what became of the old turns.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {baseId} from '../../hub/coordinator.js'
import {createPairedHost, createPairedMachine} from '../../hub/model-paired.js'
import {textRow, todayWorld, uuid} from '../support/today-chats.js'

const says = text => ({text})

test('every chat operation of the phone and Windows apps goes to the engine and gives its fields; the same turn ID twice is one run', async t => {
  const world = await todayWorld(t, {lines: [says('One')]})
  const {sessions, hub, turn, op, runsOf, asked, pair} = world
  const phone = pair('ios')
  const input = turn(uuid(1))
  const first = await asked(phone, input)
  assert.equal(first.session.turnId, input.turnId)
  await asked(phone, input)
  assert.equal(runsOf(uuid(1)).length, 1)
  assert.equal((await op(phone, 'status', input)).result.reply, 'One')
  assert.deepEqual(
    sessions.list(phone).map(session => session.chatId),
    [uuid(1)]
  )
  assert.equal(hub.data.chatRuns, undefined)
  // A browser of an old turn is gone, and a paired device never hears 401 or 403 for it.
  await assert.rejects(op(phone, 'browserPreview', input, {handoffId: uuid(9)}), {status: 409, code: 'update_needed'})
  await assert.rejects(sessions.ask(phone, {...turn(uuid(2)), browserStart: 'https://example.com/'}), {status: 409})
  await assert.rejects(sessions.ask(baseId, turn(uuid(3)), {id: 'schedule'}), {status: 409})
})

test('a turn ID retired before v1 is refused', async t => {
  const world = await todayWorld(t)
  const {sessions, turn, host, pair} = world
  const phone = pair('ios')
  const input = turn(uuid(1))
  const {createHash} = await import('node:crypto')
  const proof = createHash('sha256')
    .update('luma.turn.v1:' + phone + ':' + input.turnId.toLowerCase())
    .digest('base64url')
  const row = textRow('chatretired', JSON.stringify({v: 1, pairs: [[proof, 4_070_908_800_000]]}))
  await host.parts.journal.transact(() => ({entries: [], changes: [row], value: {ok: true}}), {
    flush: true,
    lane: 'owner'
  })
  await assert.rejects(sessions.ask(phone, input), {status: 409})
})

test('a paired computer takes a reasoning call once, and only while its owner lets the coordinator use it', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']})
  const device = {accountId: 'owner', platform: 'macos'}
  const asked = []
  const coordinator = {clipOwner: () => device, providerLink: {seen() {}, advert() {}}}
  const host = createPairedHost(coordinator)
  const link = {
    info: {id: 'machine', hostGoals: true},
    call: (_path, data) => Promise.resolve(data.op === 'machineWatch' ? {ready: false} : host.poll('machine', data))
  }
  const provider = {
    state: () => ({on: true}),
    rows: () => ({revision: 'a'.repeat(24), routes: []}),
    think: async input => {
      asked.push(input.call)
      return {v: 1, call: input.call, events: [{type: 'reply', text: 'Yes', use: []}]}
    }
  }
  const state = {self: 'machine', account: {id: 'owner', role: 'owner'}, devices: [{id: 'machine', ...device}]}
  const machine = createPairedMachine({providerLink: provider}, () => {})
  t.after(() => {
    machine.disconnect()
    host.close()
  })
  await machine.poll(link, state)
  const thought = host.think('machine', {v: 1, call: 'call_1'})
  for (let i = 0; i < 3; i++) {
    await machine.poll(link, state)
    await new Promise(setImmediate)
  }
  assert.equal((await thought).events[0].text, 'Yes')
  assert.deepEqual(asked, ['call_1'])

  // The owner of the computer takes the leave back: the queue is told, and a call is unavailable.
  link.info = {id: 'machine', hostGoals: false}
  await machine.poll(link, state)
  await assert.rejects(host.think('machine', {v: 1, call: 'call_2'}), {code: 'unavailable'})
  assert.deepEqual(asked, ['call_1'])
})
