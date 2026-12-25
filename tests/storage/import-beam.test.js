// Contract 5.4 for the saved recordings of Beam. The folder is made up and holds nothing of a person.
import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import {flowsOf} from '../../hub/beam-flows.js'
import * as beam from '../../hub/import-beam.js'
import {readToday} from '../../hub/workspace-import.js'
import {importProof} from '../support/import-proof.js'
import {tempFolder} from '../support/temp.js'

const idOf = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const start = 'https://made-up.example/start'
const flows = {
  [idOf(1)]: {
    id: idOf(1),
    name: 'Order made-up paper',
    url: start,
    steps: [
      {op: 'visit', url: start},
      {op: 'check', label: 'Paper'},
      {op: 'click', label: 'Add', role: 'button'},
      {op: 'click', label: 'Basket', role: 'link'}
    ],
    revision: 3
  },
  [idOf(2)]: {
    id: idOf(2),
    name: 'Sign in by hand',
    url: start,
    steps: [{op: 'manual', label: 'Private step'}],
    revision: 1
  }
}
// What stays in luma.json: the profiles, the default and the grants.
const stays = {
  beams: {[idOf(9)]: {name: 'Made-up browser', key: 'made-up'}},
  beamDefault: idOf(9),
  devices: [{id: 'device_1', tmux: true}],
  assistAccounts: [{id: 'account_1', screen: true}],
  shares: [{id: 'share_1'}],
  destinations: [{id: 'destination_1'}]
}

async function folder(t, beamWorkflows = flows) {
  const dir = tempFolder(t)
  await writeFile(join(dir, 'luma.json'), JSON.stringify({...stays, beamWorkflows}))
  return dir
}
const rowsView = rows => {
  const texts = rows.filter(row => row.table === 'texts').map(row => JSON.parse(row.text))
  return {
    rows: name => (name === 'texts' ? texts : []),
    row: (name, id) => (name === 'texts' ? (texts.find(row => row.id === id) ?? null) : null)
  }
}
const read = async dir => readToday({dir, importers: [beam]})

test('every workflow keeps ID, name, address, revision and steps. A step or an address that is not allowed any more is named in unresolved and the rest moves', async t => {
  const whole = await read(await folder(t))
  assert.deepEqual(flowsOf(rowsView(whole.rows)), Object.values(flows))
  assert.deepEqual(whole.unresolved, [])

  const old = {op: 'click', label: 'Menu', role: 'menuitem'}
  const got = await read(
    await folder(t, {
      ...flows,
      [idOf(2)]: {...flows[idOf(2)], url: 'http://made-up.example/'},
      [idOf(3)]: {
        ...flows[idOf(1)],
        id: idOf(3),
        steps: [old, ...flows[idOf(1)].steps, {op: 'visit', url: 'https://made-up.example/?token=x'}]
      },
      [idOf(4)]: {
        ...flows[idOf(2)],
        id: idOf(4),
        steps: [{...old, label: 'Menu '.repeat(30)}, {op: 'hover'}, {...old, label: 'https://made-up.example/a'}]
      },
      [idOf(5)]: {...flows[idOf(2)], id: idOf(5), steps: []}
    })
  )
  const byHand = {op: 'manual', label: 'Do this step yourself.'}
  const menu = {op: 'manual', label: 'Do this step yourself: Menu'}
  assert.deepEqual(flowsOf(rowsView(got.rows)), [
    flows[idOf(1)],
    {...flows[idOf(1)], id: idOf(3), steps: [menu, ...flows[idOf(1)].steps, byHand]},
    {
      ...flows[idOf(2)],
      id: idOf(4),
      steps: [{op: 'manual', label: ('Do this step yourself: ' + 'Menu '.repeat(30)).slice(0, 90)}, byHand, byHand]
    }
  ])
  const at = id => 'luma.json/beamWorkflows/' + id
  assert.deepEqual(
    got.unresolved.map(({id, place, code}) => [id, place, code]),
    [
      [idOf(2), at(idOf(2)), 'invalid_input'],
      [idOf(3), at(idOf(3)) + '/steps/0', 'invalid_input'],
      [idOf(3), at(idOf(3)) + '/steps/5', 'invalid_input'],
      [idOf(4), at(idOf(4)) + '/steps/0', 'invalid_input'],
      [idOf(4), at(idOf(4)) + '/steps/1', 'invalid_input'],
      [idOf(4), at(idOf(4)) + '/steps/2', 'invalid_input'],
      [idOf(5), at(idOf(5)), 'invalid_input']
    ]
  )
  // The step or the recording as it was is carried beside the rows.
  assert.equal(got.files.length, got.unresolved.length)
})

test('proofs 1 and 4 of 5.4 hold for the Beam workflows, and there is no way back', async t => {
  const dir = await folder(t)
  const got = await importProof(t, {from: dir})
  assert.deepEqual(got.places, [])
  assert.deepEqual(got.unnamed, [])
  assert.equal(got.classes.beam, 2)
})

test('profiles, the default, screen grants, tmux access and destinations are byte for byte what they were', async t => {
  const dir = await folder(t)
  const before = await readFile(join(dir, 'luma.json'))
  const got = await read(dir)
  assert.deepEqual(await readFile(join(dir, 'luma.json')), before)
  assert.deepEqual(beam.keys, ['beamWorkflows'])
  assert.deepEqual(
    got.rows.map(row => row.id),
    [idOf(1), idOf(2)].map(id => 'text_flow_' + id)
  )
  assert.deepEqual(got.unresolved, [])
})

test('readToday of hub/workspace-import.js over a profile with Beam workflows gives their rows, and beamWorkflows is not in unresolved', async t => {
  const got = await readToday({dir: await folder(t), account: 'account_1'})
  assert.deepEqual(flowsOf(rowsView(got.rows)), Object.values(flows))
  assert.equal(
    got.unresolved.some(entry => entry.place.includes('beamWorkflows')),
    false
  )
  const row = JSON.parse(got.rows.find(each => each.id === 'text_flow_' + idOf(1)).text)
  assert.deepEqual(row.author, {kind: 'owner', id: 'account_1', label: 'none'})
})
