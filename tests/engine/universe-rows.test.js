import {test} from 'node:test'
import assert from 'node:assert/strict'
import {projectGraph} from '../../hub/universe-rows.js'

const universe = '11111111-1111-4111-8111-111111111111'
const owner = {kind: 'owner', id: 'account_1', label: 'none'}

const authorOf = fields => {
  const {rows} = projectGraph({
    graph: {id: universe, entries: [{id: 'entry_1', title: 'Tea', text: 'Green tea', ...fields}]},
    version: 1,
    origin: 'local',
    scope: `luma-local:${universe}`,
    account: 'account_1',
    workspace: 'workspace_1',
    machine: 'machine_1',
    was: () => null,
    credential: () => false,
    digest: () => 'digest'
  })
  return rows.find(row => row.id === 'entry_1').author
}

const learning = {event: 'event_1', action: 'add', date: 1}

test('the author of a learned entry that no person edited is Luma learning', () => {
  assert.deepEqual(authorOf({learning}), {kind: 'luma', id: 'learning', label: 'Luma'})
})

test('the author of an entry that a person edited or wrote is the owner', () => {
  assert.deepEqual(authorOf({learning: {...learning, edited: true}}), owner)
  assert.deepEqual(authorOf({}), owner)
})
