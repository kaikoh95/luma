// Contracts 5.4, 6.1 and 6.3: the importers read and write nothing old. All data is made up.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import {Temporal} from '@js-temporal/polyfill'
import * as automations from '../../hub/import-automations.js'
import * as notes from '../../hub/import-notes.js'
import * as universes from '../../hub/import-universes.js'
import {importers} from '../../hub/workspace-import.js'
import * as references from '../../web/references.js'
import {random} from '../support/clock.js'
import {importProof, to} from '../support/import-proof.js'
import {tempFolder} from '../support/temp.js'

const ms = time => Temporal.Instant.from(time).epochMilliseconds
const AT = ms('2026-12-24T12:00:00.000Z')
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const bytesOf = random('importers')
const root = join(import.meta.dirname, '..', '..')

const sound = bytesOf(900),
  heard = 'Made-up words of a recording.'
const fileOf = (id, bytes, more) => ({
  id: uid(id),
  name: 'take-' + id + '.m4a',
  kind: 'audio',
  mime: 'audio/mp4',
  size: bytes.length,
  fingerprint: sha(bytes),
  ...more
})
const recorded = {
  id: 'note-recorded',
  text: 'A note with a recording',
  createdAt: '2026-12-01T10:00:00.000Z',
  attachments: [fileOf(41, sound, {transcript: {id: uid(42), size: Buffer.byteLength(heard)}})]
}

const schedule = (id, more) => ({
  id: uid(id),
  owner: 'mac',
  name: 'Schedule ' + id,
  firstAt: '2026-12-01T09:00:00.000Z',
  cadence: 'daily',
  timeZone: 'UTC',
  minutes: 0,
  autoRun: false,
  status: 'active',
  nextAt: '2026-12-25T09:00:00.000Z',
  lastAt: '2026-12-24T09:00:00.000Z',
  history: [
    {id: uid(id + 500), at: '2026-12-24T09:00:00.000Z', result: 'Completed', scheduledAt: '2026-12-24T09:00:00.000Z'}
  ],
  template: {
    mode: 'agent',
    brief: 'List the made-up files',
    target: 'mac',
    steps: [],
    agent: {name: 'Agent X', external: true, autoSteps: true, modelLed: true, tools: ['files.list']}
  },
  needsConsent: false,
  ...more
})
const plans = () => ({
  profile: {aiProvider: 'openai'},
  agentSettings: {enabled: true, provider: 'current', name: 'Agent X', tools: ['files.list'], connectors: {}},
  schedules: [
    schedule(10),
    schedule(11, {status: 'paused', skippedSlot: '2026-12-25T09:00:00.000Z', nextAt: '2026-12-26T09:00:00.000Z'})
  ],
  goals: [
    {id: uid(30), owner: 'mac', brief: 'A goal that was at work', mode: 'agent', state: 'active', steps: []},
    {id: uid(31), owner: 'mac', brief: 'A goal that waited for a look', mode: 'write', state: 'review', steps: []}
  ]
})

async function profile(t, data, files = {}) {
  const dir = tempFolder(t)
  await writeFile(join(dir, 'luma.json'), JSON.stringify(data))
  for (const [path, bytes] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), {recursive: true})
    await writeFile(join(dir, path), bytes)
  }
  return dir
}
// The rows that stand in the store after the import, by table and ID.
async function stored(t, data, files) {
  // The automations take the time of the import from the clock, and the proof reads the folder a second time.
  t.mock.timers.enable({apis: ['Date'], now: AT})
  const got = await importProof(t, {from: await profile(t, data, files)})
  assert.deepEqual(got.places, [])
  const rows = new Map(got.source.rows.map(row => [row.table + ' ' + row.id, JSON.parse(row.text)]))
  return {...got, row: (table, id) => rows.get(table + ' ' + id), all: [...rows.values()]}
}
const marksOf = (got, id) => JSON.parse(got.row('texts', 'timing_' + uid(id)).text)

test('a damaged note, workflow, clip or file is listed and stops nothing else', async t => {
  const broken = bytesOf(700)
  const got = await stored(
    t,
    {
      notes: [
        {id: 'note-good', text: 'A whole note', createdAt: '2026-12-01T10:00:00.000Z'},
        {id: 'note-damaged', text: 5, createdAt: '2026-12-01T10:00:00.000Z'},
        {...recorded, attachments: [fileOf(43, sound)]}
      ],
      workflows: [
        {id: uid(1), name: 'Whole', prompt: 'Do the made-up thing'},
        {id: uid(2), prompt: 'A workflow without a name'}
      ],
      clipRetention: {owner: 0},
      clips: [
        {id: uid(5), from: 'mac', kind: 'text', text: 'made-up words', createdAt: '2026-12-01T10:00:00.000Z'},
        {id: uid(6), from: 'mac', kind: 'text', createdAt: '2026-12-01T10:00:00.000Z'}
      ]
    },
    // The file of the third note has other bytes than its note says.
    {['attachments/notes/' + uid(43)]: broken}
  )
  assert.deepEqual(got.unnamed, [])
  assert.deepEqual(
    got.left.map(({class: of, id, place, code}) => [of, id, place, code]),
    [
      ['notes', 'note-damaged', 'luma.json/notes/1', 'invalid_input'],
      ['notes', uid(43), 'luma.json/notes/2', 'invalid_input'],
      ['automations', uid(2), 'luma.json/workflows/1', 'invalid_input'],
      ['clips', uid(6), 'luma.json/clips/1', 'invalid_input']
    ]
  )
  assert.equal(got.row('notes', 'note-good').body.text, 'A whole note')
  // The note of the damaged file comes in, and its row of media names no piece.
  assert.equal(got.row('notes', 'note-recorded').body.text, recorded.text)
  assert.equal(got.row('media', uid(43)).body.pieces, 0)
  assert.equal(got.row('automations', uid(1)).title, 'Whole')
  assert.equal(got.row('clips', uid(5)).text, 'made-up words')
  for (const id of ['note-damaged', uid(2), uid(6)]) assert.ok(!got.all.some(row => row.id === id), id)
})

test('a run that was open comes in as ended with an unknown outcome and is never started again', async t => {
  const got = await stored(t, plans())
  const states = row => [row.status, row.state, row.body?.status, row.body?.state]
  for (const row of got.all) assert.ok(!states(row).some(state => ['running', 'waiting'].includes(state)), row.id)
  for (const id of [10, 11]) {
    const marks = marksOf(got, id),
      was = plans().schedules.find(row => row.id === uid(id))
    // What ran before the import names no operation of the engine, so nothing takes it up again.
    assert.deepEqual(
      marks.history.map(entry => [entry.operation, entry.what, entry.code]),
      [[null, 'ran', null]]
    )
    // Just before the next slot of today: no slot that passed runs again.
    assert.equal(ms(marks.last), ms(was.nextAt) - 1)
  }
})

test('a paused schedule stays paused, consent and used slots come with the row, and an imported Agent schedule keeps only the tools it had', async t => {
  const got = await stored(t, plans())
  const active = got.row('schedules', uid(10)).body,
    paused = got.row('schedules', uid(11)).body
  assert.deepEqual([active.status, active.reason], ['active', null])
  assert.deepEqual([paused.status, paused.reason], ['paused', null])
  for (const body of [active, paused]) {
    assert.deepEqual(body.consent.today, plans().schedules[0].template.agent)
    assert.equal(body.consent.grant, null)
    assert.deepEqual(body.ceiling, {actions: ['files.list'], device: null, task: null, left: []})
  }
  const marks = marksOf(got, 11)
  assert.deepEqual(marks.cancelled, ['2026-12-25T09:00:00.000Z'])
  assert.deepEqual(
    marks.history.map(entry => entry.slot),
    ['2026-12-24T09:00:00.000Z']
  )
  // The row that the phone and Windows apps read has the stored tools as they stood.
  const today = automations.todayOfSchedule(got.row('schedules', uid(11)), marks)
  assert.deepEqual(today.template.agent.tools, ['files.list'])
  assert.equal(today.status, 'paused')
})

test('each Universe comes in with the machines that may read it today and no more', async t => {
  const dir = await profile(
    t,
    {},
    {
      'local-universe/graph.json': Buffer.from(JSON.stringify({version: uid(77), ciphertext: 'made-up'})),
      ['local-universe/' + uid(81) + '.box']: bytesOf(500),
      'secrets/local-universe-key': 'made-up',
      'secrets/universe-device': 'made-up'
    }
  )
  const asked = []
  const take = async path => (asked.push(path), readFile(join(dir, path)))
  const got = await universes.read({dir, take, account: to.account, workspace: to.workspace})
  assert.equal(got.rows.length, 1)
  const row = JSON.parse(got.rows[0].text)
  assert.deepEqual([row.restrictedTo, row.status, row.account], ['none', 'locked', to.account])
  // The sealed files alone: no machine is named, and no key is read.
  assert.deepEqual(Object.keys(row.body), ['entries', 'links', 'guidance', 'files'])
  assert.deepEqual(row.body.files.map(file => file.name).sort(), [uid(81) + '.box', 'graph.json'])
  assert.deepEqual(asked.sort(), [join('local-universe', uid(81) + '.box'), join('local-universe', 'graph.json')])
})

// Every script of the product and of its tests, without this file.
async function scripts(folder) {
  const found = []
  for (const entry of await readdir(join(root, folder), {withFileTypes: true})) {
    const path = folder + '/' + entry.name
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') found.push(...(await scripts(path)))
    } else if (/\.(js|mjs|json|html)$/.test(entry.name) && path !== 'tests/storage/importers.test.js') found.push(path)
  }
  return found
}

test('no caller of a removed name is left. todayNote and publishedCopy still give their answers', async t => {
  // The chats are the piece s6-member-data's: its file still names write and change, as null.
  for (const importer of importers.filter(importer => importer.name !== 'chats'))
    for (const name of ['write', 'change', 'today', 'back', 'asis'])
      assert.equal(name in importer, false, importer.name + ' ' + name)
  assert.equal('toToday' in references, false)
  assert.equal(existsSync(join(root, 'hub', 'migration-proof.js')), false)
  // proveMigration lives on in the title of a test of the clips, which keeps its words.
  const gone = ['migration-proof', 'writeFolder', 'toToday']
  for (const folder of ['hub', 'web', 'site', 'tests', 'scripts']) {
    if (!existsSync(join(root, folder))) continue
    for (const path of await scripts(folder)) {
      const text = await readFile(join(root, path), 'utf8')
      for (const name of gone) assert.equal(text.includes(name), false, path + ' names ' + name)
    }
  }

  const dir = await profile(t, {}, {['attachments/notes/' + uid(41)]: sound, ['attachments/notes/' + uid(42)]: heard})
  const take = async path => readFile(join(dir, path)).catch(() => null)
  const got = await notes.read({dir, data: {notes: [recorded]}, take, account: to.account, workspace: to.workspace})
  assert.deepEqual(got.unresolved, [])
  const parsed = table => got.rows.filter(row => row.table === table).map(row => JSON.parse(row.text))
  const [row] = parsed('notes')
  // The note as the phone and Windows apps read it is the one that stood there.
  assert.deepEqual(notes.todayNote(row, parsed('media'), parsed('texts')), recorded)
  assert.equal(notes.todayNote({...row, status: 'deleted'}, parsed('media'), parsed('texts')), null)
  // What goes out has each transcript with its text, and neither draft nor published.
  const [file] = recorded.attachments
  assert.deepEqual(JSON.parse(notes.publishedCopy(row, parsed('media'), parsed('texts'))), {
    id: recorded.id,
    text: recorded.text,
    createdAt: recorded.createdAt,
    attachments: [{...file, transcript: {...file.transcript, text: heard}}]
  })
})
