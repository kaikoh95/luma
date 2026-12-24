import assert from 'node:assert/strict'
import test from 'node:test'
import {oldTmux} from '../../hub/tmux-client.js'
import {accessOf, accessStates, oldTmux as shown, terminalLink} from '../../web/session-view.js'

const row = {name: 'work', ref: 'a'.repeat(32)}
const up = {online: true, grant: 'control', attached: false, link: 'up', supported: true, ended: false, stale: false}
const of = (change, of = row) => accessOf(of, {...up, ...change})

test('accessOf(row, {online, grant, attached, link, supported, ended, stale}) -> {state, control:attach|reattach|ask|none, reason}: every one of the states of 03 has a control or a reason, never neither, over the whole product of the inputs. secure input is no input of it', () => {
  // accessOf only ever answers with a line of this table.
  for (const [state, {control, reason}] of Object.entries(accessStates)) {
    assert.ok(['attach', 'reattach', 'ask', 'none'].includes(control), state)
    assert.ok(control !== 'none' || reason, state)
  }
  const cases = [
    [{}, 'ready', 'attach'],
    [{attached: 'before'}, 'detached', 'reattach'],
    [{attached: true}, 'attached', 'none'],
    [{attached: true, link: 'reconnecting'}, 'reconnecting', 'none'],
    [{attached: true, link: 'lost'}, 'lost', 'reattach'],
    [{stale: true}, 'stale', 'none'],
    [{online: false}, 'offline', 'none'],
    [{ended: true}, 'ended', 'none'],
    [{grant: 'view'}, 'viewOnly', 'ask'],
    [{grant: 'none'}, 'noGrant', 'ask'],
    [{grant: 'revoked'}, 'revoked', 'ask'],
    [{grant: 'expired'}, 'expired', 'ask'],
    [{supported: false}, 'unsupported', 'none']
  ]
  for (const [change, state] of cases) assert.deepEqual(of(change), {state, ...accessStates[state]}, state)
  assert.equal(cases.length, Object.keys(accessStates).length)
  for (const [, state, control] of cases) assert.equal(accessStates[state].control, control, state)
  assert.equal(of({secureInput: true}).control, 'attach')
  assert.equal(of({}, {name: 'work'}).state, 'stale')
})

test('a lost link while attached: reconnecting, then the same host and pane, or Reattach. Keys typed meanwhile and one that was sent and not confirmed never arrive', () => {
  const link = terminalLink()
  assert.equal(link.push('%1', [{text: 'a'}, {key: 'Enter'}]), true)
  const sent = link.take()
  assert.deepEqual(sent, {pane: '%1', text: 'a'})
  // The send of "a" is not confirmed: what waits behind it is dropped and nothing is queued again.
  assert.equal(link.fail(new Error('gone')), 1000)
  assert.equal(link.state, 'reconnecting')
  assert.equal(link.push('%1', [{text: 'b'}]), false)
  assert.equal(link.take(), undefined)
  link.ok()
  assert.equal(link.state, 'up')
  assert.equal(link.take(), undefined)
  assert.deepEqual(
    [1, 2, 3, 4, 5].map(() => link.fail(new Error('gone'))),
    [1000, 2000, 4000, 8000, 16000]
  )
  assert.equal(link.fail(new Error('gone')), null)
  assert.equal(link.state, 'lost')
  assert.equal(of({attached: true, link: link.state}).control, 'reattach')
  link.retry()
  assert.equal(link.state, 'reconnecting')
})

test('a grant that was taken away during the loss: nothing attaches, and the reason stands. One bound to a screen session ends with it and offers to ask again', () => {
  const link = terminalLink()
  link.fail(new Error('gone'))
  assert.equal(link.fail(Object.assign(new Error('no'), {status: 403})), null)
  assert.equal(link.state, 'revoked')
  for (const change of [{grant: 'revoked'}, {grant: 'expired'}]) {
    const access = of({...change, attached: true, link: 'reconnecting'})
    assert.equal(access.control, 'ask')
    assert.ok(access.reason)
  }
  assert.match(of({grant: 'expired'}).reason, /screen session/)
})

test('an ended session, a stale list, an offline machine, a grant to view and an old tmux each show their own sentence', () => {
  const changes = [{ended: true}, {stale: true}, {online: false}, {grant: 'view'}, {supported: false}]
  const sentences = changes.map(change => of(change).reason)
  assert.equal(new Set(sentences.filter(Boolean)).size, 5)
  assert.equal(shown, oldTmux)
})

test('text joins the text before it, and long text goes in packets of at most 512 bytes', () => {
  const link = terminalLink()
  link.push('%1', [{text: 'ab'}])
  link.push('%1', [{text: 'c'}])
  assert.deepEqual(link.take(), {pane: '%1', text: 'abc'})
  const long = 'é'.repeat(20_000)
  assert.equal(link.push('%1', [{text: long}, {key: 'Up'}]), true)
  const sent = []
  while (link.waiting) sent.push(link.take())
  assert.deepEqual(sent.pop(), {pane: '%1', key: 'Up'})
  assert.ok(sent.every(packet => Buffer.byteLength(packet.text) <= 512))
  assert.equal(sent.map(packet => packet.text).join(''), long)
})
