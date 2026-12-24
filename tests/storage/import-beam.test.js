// Contract 5.4 for the saved recordings of Beam. The folder is made up and holds nothing of a person.
import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import {Beams} from '../../hub/beam.js'
import {flowsOf} from '../../hub/beam-flows.js'
import * as beam from '../../hub/import-beam.js'
import {proveMigration} from '../../hub/migration-proof.js'
import {readToday} from '../../hub/workspace-import.js'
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
  const got = await proveMigration({
    importers: [beam],
    from: dir,
    scratch: join(tempFolder(t), 'scratch'),
    // Recordings never go back, so no code of another version loads the folders of the proof.
    today: async () => ({prune: async () => {}})
  })
  const proof = name => got.proofs.find(each => each.name === name)
  assert.deepEqual(proof('read-back'), {name: 'read-back', ok: true, places: []})
  assert.deepEqual(proof('unresolved'), {name: 'unresolved', ok: true, places: []})
  assert.deepEqual(got.counts, {texts: 2})
  const none = {class: 'beam', table: null, id: null, what: 'no_way_back'}
  for (const name of ['way-back', 'after-writes']) assert.deepEqual(proof(name).places, [none])
})

test('profiles, the default, screen grants, tmux access and destinations are byte for byte what they were', async t => {
  const dir = await folder(t)
  const before = await readFile(join(dir, 'luma.json'))
  const got = await read(dir)
  assert.deepEqual(await readFile(join(dir, 'luma.json')), before)
  assert.equal(beam.write, null)
  assert.equal(beam.change, null)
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

// A page that answers every look alike and keeps what was clicked.
async function replay(saved, id) {
  const clicks = []
  const tab = {key: 'tab_1', chat: 'chat_1', controller: 'agent'}
  const page = {
    url: start,
    title: 'Paper',
    headings: ['Paper'],
    revision: idOf(7),
    controls: [
      {ref: 'r1', op: 'click', role: 'button', label: 'Add'},
      {ref: 'r2', op: 'click', role: 'link', label: 'Basket'},
      {ref: 'r3', op: 'click', role: 'button', label: 'Basket'}
    ]
  }
  // The rules of replay are those of Beams. Only the browser behind it is made up.
  const beams = Object.create(Beams.prototype)
  Object.assign(beams, {
    hub: {
      data: {beamWorkflows: saved},
      beamFlows: {get: key => saved[key] ?? null, list: () => Object.values(saved)}
    },
    tabs: new Map(),
    running: new Map(),
    open: async () => tab,
    publicTab: () => ({key: tab.key}),
    action: async (_tab, _owner, data) => {
      if (data.op !== 'click') return page
      data.before?.()
      clicks.push(data.ref)
    }
  })
  const answer = await beams.replay({id, chat: 'chat_1'})
  const goOn = async () => {
    // The person did the step and handed the tab back.
    tab.controller = 'agent'
    return (await beams.replay({id, chat: 'chat_1', key: tab.key, verified: true})).done === true
  }
  beams.tabs.set(tab.key, tab)
  return {done: answer.done === true, index: answer.index, clicks, goOn}
}

test('a workflow that went through the import replays on a synthetic page to the same clicks', async t => {
  const got = await read(await folder(t))
  const imported = Object.fromEntries(flowsOf(rowsView(got.rows)).map(flow => [flow.id, flow]))
  const today = await replay(flows, idOf(1))
  const after = await replay(imported, idOf(1))
  assert.deepEqual([today.done, today.clicks], [true, ['r1', 'r2']])
  assert.deepEqual([after.done, after.clicks], [today.done, today.clicks])
})

test('a recording with a step that is not allowed any more pauses at that place, and no later click runs before the person goes on', async t => {
  const steps = flows[idOf(1)].steps
  const old = {op: 'click', label: 'Menu', role: 'menuitem'}
  const got = await read(await folder(t, {[idOf(1)]: {...flows[idOf(1)], steps: [steps[2], old, steps[3]]}}))
  const run = await replay(Object.fromEntries(flowsOf(rowsView(got.rows)).map(flow => [flow.id, flow])), idOf(1))
  assert.deepEqual([run.done, run.index, run.clicks], [false, 1, ['r1']])
  assert.equal(await run.goOn(), true)
  assert.deepEqual(run.clicks, ['r1', 'r2'])
})
