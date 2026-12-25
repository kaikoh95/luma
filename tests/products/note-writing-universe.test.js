// A note that is not saved yet names its Universe, and what goes along is asked of that one.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {baseId} from '../../hub/coordinator.js'
import {previewNote} from '../../hub/note-writing.js'

test('the named Universe of an unsaved note reaches what goes along, and one that is not there is refused', async () => {
  const asked = []
  const route = {id: 'r1', provider: 'claude', model: 'm', revision: 'v1', type: 'cli', host: 'this'}
  const hub = {
    clipOwner: () => 'sender',
    identity: () => ({id: 'owner'}),
    helperRoutes: () => ({own: 'this', now: route, routes: [{route, machine: 'Mac'}]}),
    helper: async () => ({ok: true, value: 'Done.'}),
    withModel: run => run(),
    adapters: {notes: {universeNamed: id => (id === 'work' ? {id: 'work', origin: 'local'} : null)}},
    universe: {retrieve: async (self, text, inherited, options) => (asked.push(options.universe), [])}
  }
  const data = {op: 'insights', mode: 'tidy', text: 'Draft', revision: 'v1', consent: true}
  await previewNote(hub, baseId, {...data, universe: 'work'})
  assert.deepEqual(asked, [{id: 'work', origin: 'local'}])
  await assert.rejects(previewNote(hub, baseId, {...data, universe: 'gone'}), error => error.status === 400)
})
