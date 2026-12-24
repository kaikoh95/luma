// Contract 5.4, the list of importers. The folder is made up and holds nothing of a person.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import * as automations from '../../hub/import-automations.js'
import * as chats from '../../hub/import-chats.js'
import * as notes from '../../hub/import-notes.js'
import * as universes from '../../hub/import-universes.js'
import {readToday} from '../../hub/workspace-import.js'
import {tempFolder} from '../support/temp.js'

const data = {
  notes: [],
  profile: {aiProvider: 'openai', aiModel: 'm-1', intelligence: true},
  agentSettings: {enabled: true, provider: 'current'},
  chatRoute: null,
  workerPreferences: {},
  noteWriterPreference: null,
  featureRoutes: {custom: [], enabled: []},
  usage: {owner: {total: {calls: 2}, sessions: []}},
  laterKey: {of: 'a later version'}
}
const hashOf = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const NEW = ['text_choices', 'text_usage']

test('the four classes of 5a import to the same hash as before the two new ones, and the five keys and usage no longer read no_class', async t => {
  const dir = tempFolder(t)
  await writeFile(join(dir, 'luma.json'), JSON.stringify(data))
  const before = await readToday({dir, importers: [notes, chats, automations, universes]})
  const now = await readToday({dir})

  const old = got => [got.rows.filter(row => !NEW.includes(row.id)), got.files]
  assert.equal(hashOf(old(now)), hashOf(old(before)))
  assert.deepEqual(
    now.rows.filter(row => NEW.includes(row.id)).map(row => row.id),
    ['text_usage', 'text_choices']
  )
  const unclassed = got => got.unresolved.filter(row => row.code === 'no_class').map(row => row.place)
  assert.deepEqual(unclassed(before), [
    'agentSettings',
    'chatRoute',
    'workerPreferences',
    'noteWriterPreference',
    'featureRoutes',
    'usage',
    'laterKey'
  ])
  assert.deepEqual(unclassed(now), ['laterKey'])
})
