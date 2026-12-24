// The tab target of Contract U: the lease alone, over synthetic targets.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createTab} from '../../hub/engine-tab.js'

const owner = {kind: 'coordinator', id: 'surface_app', account: 'account_1'}
const agent = {kind: 'run', id: 'run_1', account: 'account_1'}
const tab = (actor = owner) =>
  createTab({workspace: 'ws_1', actor, device: 'machine_1', profile: 'profile_1', handle: 'tab_1'})
const send = (lease, target, seq) => lease.input({target, seq, value: 'synthetic'})
const stale = at => ({ok: false, code: 'stale_revision', at})
const applied = {ok: true, applied: true}
const unapplied = {ok: true, applied: false}

test('A tab target that lacks a field is refused with invalid_input', () => {
  const lease = tab()
  const whole = lease.target()
  for (const field of ['kind', 'workspace', 'actor', 'device', 'profile', 'handle', 'generation', 'control']) {
    const {[field]: _, ...rest} = whole
    assert.deepEqual(lease.check(rest), {ok: false, code: 'invalid_input', at: field})
  }
})

test('A target of another tab is refused although all else is the same', () => {
  const lease = tab()
  assert.deepEqual(lease.check(lease.target()), {ok: true})
  assert.deepEqual(lease.check({...lease.target(), handle: 'tab_2'}), stale('handle'))
})

test('Input that was on its way at a takeover is dropped', () => {
  const lease = tab()
  const before = lease.target()
  lease.takeover(agent)
  assert.deepEqual(send(lease, before, 0), stale('generation'))
  // Nothing was taken of it: the same number is still new to the tab.
  assert.deepEqual(send(lease, lease.target(), 0), applied)
})

test('Input that was on its way at a navigation is dropped', () => {
  const lease = tab()
  const before = lease.target()
  lease.navigate()
  assert.deepEqual(send(lease, before, 0), stale('generation'))
  assert.deepEqual(send(lease, lease.target(), 0), applied)
})

test('A repeated or older input is acknowledged and not applied', () => {
  const lease = tab()
  assert.deepEqual(send(lease, lease.target(), 2), applied)
  assert.deepEqual(send(lease, lease.target(), 2), unapplied)
  assert.deepEqual(send(lease, lease.target(), 1), unapplied)
  assert.deepEqual(send(lease, lease.target(), 3), applied)
})

test('After a takeover the new holder numbers its inputs from the start', () => {
  const lease = tab()
  assert.deepEqual(send(lease, lease.target(), 5), applied)
  lease.takeover(agent)
  assert.deepEqual(send(lease, lease.target(), 0), applied)
})

test('A takeover that names no holder is refused and changes nothing', () => {
  const lease = tab()
  const before = lease.target()
  const refused = {ok: false, code: 'invalid_input', at: 'control'}
  assert.deepEqual(lease.takeover(), refused)
  assert.deepEqual(lease.takeover(null), refused)
  assert.deepEqual(lease.target(), before)
})

test('A closed tab refuses every target', () => {
  const lease = tab()
  const before = lease.target()
  lease.close()
  assert.deepEqual(lease.check(before), stale('handle'))
  assert.deepEqual(lease.check(lease.target()), stale('handle'))
  assert.deepEqual(send(lease, lease.target(), 0), stale('handle'))
})

test('Changing an actor object that was handed in changes nothing in the tab', () => {
  const actor = {...owner}
  const holder = {...agent}
  const lease = tab(actor)
  actor.id = 'somebody-else'
  assert.deepEqual(lease.target().actor, owner)
  assert.deepEqual(lease.target().control, owner)
  lease.takeover(holder)
  holder.id = 'somebody-else'
  assert.deepEqual(lease.target().control, agent)
  assert.throws(() => {
    lease.target().control.id = 'somebody-else'
  }, TypeError)
})
