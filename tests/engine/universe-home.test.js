// Where each thing belongs (hub/universe-home.js): the first Universe of this computer holds everything from before.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {contractVersion, moves} from '../../hub/engine-contract.js'
import {openJournal} from '../../hub/engine-journal.js'
import {homeOf, homeOfRun, openingHome, within} from '../../hub/universe-home.js'
import {inReach} from '../../hub/universe-reach.js'
import {clock} from '../support/clock.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'

const space = (id, more = {}) => ({
  id,
  kind: 'universe',
  account: 'owner',
  status: 'known',
  universe: 'none',
  restrictedTo: 'none',
  body: {origin: 'local', first: id === 'home'},
  ...more
})
const note = (id, universe = 'none', more = {}) => ({id, kind: 'note', account: 'owner', universe, body: {}, ...more})

function world(spaces = [space('home'), space('work')]) {
  const tables = {universes: spaces, notes: [note('old'), note('job', 'work')], automations: [note('flow', 'work')]}
  const texts = new Map()
  const runs = new Map()
  const view = {
    rows: table => tables[table] ?? [],
    row: (table, id) => (tables[table] ?? []).find(row => row.id === id) ?? null,
    text: id => (texts.has(id) ? {text: texts.get(id)} : null),
    run: id => runs.get(id) ?? null,
    chat: id => {
      const of = [...runs.values()].filter(run => run.chat === id).map(run => run.id)
      return of.length ? {runs: of} : null
    },
    operation: id => (texts.has('in_' + id) ? {input: 'in_' + id} : null)
  }
  const run = (id, more = {}) => {
    runs.set(id, {id, account: 'owner', parent: null, operation: id, requester: {origin: 'none'}, ...more})
    return id
  }
  const asked = (id, references) => texts.set('in_' + id, JSON.stringify({references}))
  return {view, texts, run, asked}
}

test('rows of before are in the first Universe, a member’s row is in none, and a file follows its note', () => {
  const {view} = world()
  assert.equal(homeOf(view, note('old')), 'home')
  assert.equal(homeOf(view, note('theirs', 'none', {account: 'member'})), 'none')
  assert.equal(homeOf(view, note('photo', 'none', {kind: 'media', body: {note: 'job'}})), 'work')
  assert.equal(homeOf(world([]).view, note('old')), 'none', 'with no first Universe known nothing is moved')
})

test('a run takes its Universe from the workflow, the row of about, the chat, the run above and the page', () => {
  const {view, texts, run} = world()
  run('r1', {chat: 'c1', universe: 'work'})
  const page = {page: 'work'}
  assert.equal(openingHome(view, {automation: 'flow', about: {kind: 'note', id: 'old'}, page: 'home'}), 'work')
  assert.equal(openingHome(view, {about: {kind: 'note', id: 'old'}, chat: 'c1', ...page}), 'none', 'the first is none')
  assert.equal(openingHome(view, {chat: 'c1', page: 'home'}), 'work')
  texts.set('chatmark_c1', JSON.stringify({universe: 'none'}))
  assert.equal(openingHome(view, {chat: 'c1', ...page}), 'none', 'a chat that was moved is where it went')
  assert.equal(openingHome(view, {parent: 'r1', page: 'home'}), 'work', 'a child keeps the home')
  assert.equal(openingHome(view, {chat: 'new', ...page}), 'work')
  assert.equal(openingHome(view, {}), 'none')
})

test('a run reaches its own Universe, entries used everywhere and what the person named, and no more', () => {
  const entry = (id, universe, body = {}) => ({id, kind: 'universe-entry', account: 'owner', universe, body})
  const {view, run, asked} = world()
  const home = run('home-run')
  const work = run('work-run', {universe: 'work'})
  const gone = run('gone-run', {universe: 'gone'})
  assert.equal(homeOfRun(view, home), 'home')
  assert.deepEqual(
    [home, work, gone].map(id => [within(view, id, note('old')), within(view, id, note('job', 'work'))]),
    [
      [true, false],
      [false, true],
      [false, false]
    ]
  )
  assert.equal(within(view, work, entry('e1', 'home')), false)
  assert.equal(within(view, work, entry('e1', 'home', {everywhere: true})), true)
  asked(work, [{kind: 'note', id: 'old'}])
  assert.equal(within(view, work, note('old')), true)
  assert.equal(within(view, work, note('other')), false)
  const child = run('child', {parent: work, universe: 'work'})
  asked(child, [{kind: 'note', id: 'other'}])
  assert.equal(within(view, child, note('old')), true)
  assert.equal(within(view, child, note('other')), false, 'what a model wrote into a step names nothing')
  const program = run('program', {universe: 'work', requester: {origin: {connection: 'conn'}}})
  asked(program, [{kind: 'note', id: 'old'}])
  assert.equal(within(view, program, note('old')), false)
})

test('the journal keeps the Universe of a run', async () => {
  const journal = openJournal({
    store: createStore({clock: clock({at: 1})}),
    clock: clock({at: 1}),
    moves,
    versions: [contractVersion]
  })
  await journal.transact(() => ({entries: [make.runOpened({universe: 'work'})]}))
  assert.equal(journal.view.run('run_1').universe, 'work')
})

test('with no first Universe known, what names none is of the run’s own Universe', () => {
  const {view, run} = world([space('linked', {body: {origin: 'linked'}})])
  run('r1', {universe: 'linked'})
  const person = {origin: 'none'}
  assert.equal(inReach(view, person, 'r1', note('old')), true)
  assert.equal(inReach(view, person, 'r1', note('job', 'work')), false)
  assert.equal(inReach(view, person, 'no-such-run', note('old')), false)
})
