// Contract 6.3: notes, clips and Universes have one store, and no old one is written when it cannot be reached.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Beams} from '../../hub/beam.js'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {handleOrganizer} from '../../hub/organizer.js'
import {tempFolder} from '../support/temp.js'

const offline = {status: 503, code: 'coordinator_offline'}

function sharingHub(t) {
  const folder = tempFolder(t)
  const hub = new Hub(folder)
  hub.data.profile.clipSync = true
  hub.save()
  return {hub, folder, written: () => readFileSync(hub.file, 'utf8')}
}

test('after notes, clips and Universes were used once, luma.json has none of them', async t => {
  const {hub, written} = sharingHub(t)
  const asked = []
  hub.adapters = {
    notes: {handle: async (_, __, data) => asked.push(data.op), notebook: () => [], localWork: async () => {}},
    clipboard: {send: async () => asked.push('clip'), state: () => ({clips: [], revision: 0, days: 90})}
  }
  await handleOrganizer(hub, baseId, {kind: 'notes', op: 'create', text: 'A note'}, {})
  await handleOrganizer(hub, baseId, {kind: 'timers', op: 'create', seconds: 60}, {})
  await hub.clipboard(baseId, {text: 'Copied'})
  hub.state(baseId)
  hub.save()

  assert.deepEqual(asked, ['create', 'list', 'clip'])
  const keys = Object.keys(JSON.parse(written()))
  const gone = ['notes', 'memberNotes', 'notePreviews', 'clips', 'clipRevisions', 'universes']
  assert.deepEqual(
    keys.filter(key => gone.includes(key)),
    []
  )
})

test('with the engine shut each such request is refused with coordinator_offline and nothing is written', t => {
  const {hub, written} = sharingHub(t)
  const before = written()
  const requests = [
    () => handleOrganizer(hub, baseId, {kind: 'notes', op: 'create', text: 'A note'}, {}),
    () => hub.clipboard(baseId, {text: 'Copied'}),
    () => hub.clipboard(baseId, {clear: true}),
    () => hub.clipPage('owner')
  ]
  for (const request of requests) assert.throws(request, offline)
  assert.equal(written(), before)
})

test('with the engine in fault Beams refuses and writes nothing to luma.json', async t => {
  const {hub, folder, written} = sharingHub(t)
  const before = written()
  const beams = new Beams(hub, folder, {platform: 'linux'})
  const save = {op: 'saveWorkflow', name: 'Check', url: 'https://example.com/', steps: [{op: 'check', label: 'Done'}]}
  await assert.rejects(beams.handle(baseId, save), offline)
  await assert.rejects(beams.handle(baseId, {op: 'delete', id: 'x', revision: 1}), offline)
  assert.equal(written(), before)
})
