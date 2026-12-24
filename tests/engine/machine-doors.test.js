import assert from 'node:assert/strict'
import test from 'node:test'
import {machineDoors} from '../../hub/machine-doors.js'
import {createSessions} from '../../hub/run-session.js'
import {clock} from '../support/clock.js'

const owner = {requester: {account: {id: 'owner'}}, channel: {via: 'app'}, input: {}}

test("browser.tabs says working for a tab whose session works, is held or is the person's, and not for one whose session has ended, that has none, or that shares its origin with a working one", async () => {
  let made = 0
  const sessions = createSessions({clock: clock({at: 1000}), newId: prefix => prefix + ++made})
  const names = ['works', 'held', 'yours', 'ended', 'none', 'twin']
  const open = names.map(tab => ({tab, revision: 1, origin: 'https://example.org', live: true}))
  const tabs = {list: () => open, held: () => ({actor: {account: 'owner'}})}
  const begin = tab =>
    sessions.begin({
      operation: 'op_' + tab,
      run: 'run_1',
      step: 0,
      account: 'owner',
      workspace: 'w',
      kind: 'tab',
      target: {machine: 'mac', title: 'Luma browser', place: 'https://example.org', profile: null, tab},
      count: 1,
      asks: true,
      hooks: {takeover: async () => ({ok: true}), handback: async () => ({ok: true})}
    })
  begin('works')
  begin('held').hold('control_changed')
  const yours = begin('yours')
  const taken = await sessions.control(yours.id, {revision: 1, op: 'take_over'}, {account: 'owner', viewer: 'app'})
  assert.equal(taken.view.state, 'yours')
  begin('ended').end('done')

  const door = machineDoors({sessions, tabs: () => tabs})['browser.tabs']
  const answer = await door.run(owner)
  assert.deepEqual(
    answer.tabs.map(({tab, working}) => [tab, working]),
    names.map(tab => [tab, ['works', 'held', 'yours'].includes(tab)])
  )
  assert.deepEqual(Object.keys(answer.tabs[0]), ['tab', 'revision', 'origin', 'working'])
})
