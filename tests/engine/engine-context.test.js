// Contract E, CONTEXT, THE TRANSCRIPTS OF A NOTE. No assertion here reads a part other than references and history:
// the others hold text that is written for a model.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createProducts} from '../../hub/engine-products.js'
import {notesKind} from '../../hub/products-notes.js'
import {createContext, instructions} from '../../hub/engine-context.js'
import {createIsolation} from '../../hub/engine-isolation.js'
import {createAccess} from '../../hub/connections.js'
import {registry} from '../../hub/action-registry.js'
import {requester} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {clock} from '../support/clock.js'

// The room that references and history share in these tests, and a model that leaves exactly that room.
const contextBytes = 65536
const sized = text => (contextBytes + Buffer.byteLength(text) + Buffer.byteLength(instructions['reasoning-1'])) / 3
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const account = uuid(1),
  workspace = uuid(2),
  constellation = uuid(3),
  A = uuid(10),
  B = uuid(11)
const owner = {kind: 'owner', id: account, label: 'none'}
const agentAuthor = {kind: 'connection', id: 'agent', label: 'none'}

const rowOf = (kind, id, body, more = {}) => ({
  kind,
  id,
  revision: 1,
  title: id,
  account,
  workspace,
  author: owner,
  draftedBy: null,
  withheld: false,
  restrictedTo: 'none',
  draftOf: 'none',
  ownerOfChat: 'none',
  universe: 'none',
  status: 'known',
  body,
  ...more
})
const note = (id, files = [], more = {}) =>
  rowOf('note', id, {text: `text of ${id}`, diagrams: [], published: null, files}, more)
const take = (id, transcript, more = {}, body = {}) =>
  rowOf('media', id, {type: 'audio/webm', name: `${id}.webm`, transcript, ...body}, more)

const person = requester({
  kind: 'coordinator',
  id: A,
  account: {id: account, standing: 'owner'},
  constellation,
  workspace,
  machine: A,
  grant: 'none',
  origin: 'none',
  author: owner
})
const agent = requester({
  kind: 'connection',
  id: 'agent',
  account: {id: account, standing: 'owner'},
  constellation,
  workspace,
  machine: A,
  grant: 1,
  origin: {connection: 'agent', grant: 1},
  author: agentAuthor
})

const connection = (scopes, targets) => ({
  id: 'agent',
  account,
  door: 'local',
  device: A,
  label: 'agent',
  base: 'active',
  holds: [],
  switches: {
    version: 1,
    reasoning_start: 'press',
    task_and_workflow_start: 'press',
    device_action: 'press',
    own_note_save: 'press',
    web_address: 'press'
  },
  scopes: scopes.map(([scope, action]) => ({
    scope,
    actions: [action],
    targets,
    providers: 'none',
    universes: 'none',
    automations: 'none'
  })),
  grantRevision: 1
})

// One earlier run in the chat 'c', which asked and was answered.
function world(rows, {scopes = [], earlier = null, asker = person} = {}) {
  const tables = {notes: new Map(), media: new Map(), universes: new Map()}
  const tableOf = {note: 'notes', universe: 'universes'}
  for (const row of rows) tables[tableOf[row.kind] ?? 'media'].set(row.id, row)
  const texts = new Map()
  const said = (id, text) => texts.set(id, {id, author: owner, text, sha: sha(Buffer.from(text))})
  if (earlier) {
    said('asked', JSON.stringify({text: 'what was said', references: earlier.references}))
    said('answer', 'the earlier answer')
  }
  const records = scopes.length
    ? [
        connection(
          scopes,
          rows.map(row => row.id)
        )
      ]
    : []
  const view = {
    row: (table, id) => tables[table]?.get(id) ?? null,
    rows: table => [...(tables[table]?.values() ?? [])],
    heads: table => [...(tables[table]?.values() ?? [])],
    text: id => texts.get(id) ?? null,
    connection: id => records.find(record => record.id === id) ?? null,
    connections: () => records,
    setting: () => null,
    chat: id => (id === 'c' && earlier ? {runs: ['r1']} : null),
    run: () => ({id: 'r1', requester: asker, account, operation: 'o1', restrictedTo: 'none', learn: true}),
    operation: () => ({action: 'luma.ask', input: 'asked'}),
    receipts: () => [{action: 'luma.ask', evidence: {kind: 'reply', ref: 'answer'}}],
    steps: () => []
  }
  const time = clock({at: 1000})
  const access = createAccess({clock: time, registry, authority: {revocations: () => []}, bridge: null, machineId: A})
  const isolation = createIsolation({access})
  const products = createProducts({kinds: [notesKind({clock: time})]})
  const context = createContext({isolation, access, registry, products, clock: time})
  const build = ({references = [], by = person, host = A, continues = null} = {}) => {
    const built = context.build(view, {
      run: 'r2',
      requester: by,
      route: {id: 'route', revision: 1, host, context: sized('sum it up')},
      purpose: 'turn',
      text: 'sum it up',
      references,
      continues,
      localOnly: false
    })
    const of = name => built.parts.filter(part => part.name === name)
    return {
      ...built,
      given: of('references').map(part => JSON.parse(part.text)),
      trusted: of('references').map(part => part.trusted),
      // The turns alone. The part of what is open is no text (tests/engine/engine-continue.test.js).
      history: of('history')
        .map(part => JSON.parse(part.text).value)
        .filter(value => typeof value === 'string'),
      bytes: of('references')
        .concat(of('history'), of('guidance'))
        .reduce((sum, part) => sum + Buffer.byteLength(part.text), 0)
    }
  }
  return {build}
}

const ref = (kind, id) => ({kind, id, revision: null})
const ids = built => built.given.map(one => one.source.id)

test('a run that names a note gets its text and then each transcript, as quoted data that the manifest names', () => {
  const first = take('m1', 'first words')
  const {build} = world([note('n1', ['m1', 'm2']), first, take('m2', 'second words')])
  const built = build({references: [ref('note', 'n1')]})
  assert.deepEqual(ids(built), ['n1', 'm1', 'm2'])
  assert.deepEqual(built.trusted, [false, false, false])
  assert.deepEqual(built.given[1], {
    kind: 'media',
    author: owner,
    source: {kind: 'media', id: 'm1', revision: 1, sha: sha(first.body)},
    value: {type: 'audio/webm', name: 'm1.webm', text: 'first words', from: 0, to: 11, length: 11}
  })
  assert.deepEqual(built.manifest[1], {
    kind: 'media',
    id: 'm1',
    revision: 1,
    sha: sha(first.body),
    author: owner,
    restrictedTo: 'none'
  })
  assert.deepEqual(built.left, [])
  assert.equal(built.learn, true)
})

test('a transcript that is longer than what is left is cut at a whole character, and to and length say so', () => {
  for (const lead of ['', 'x']) {
    const transcript = lead + '🎙'.repeat(40_000)
    const {build} = world([note('n1', ['m1', 'm2']), take('m1', transcript), take('m2', 'no room for this')])
    const built = build({references: [ref('note', 'n1')]})
    const {value} = built.given[1]
    assert.equal(value.length, transcript.length)
    assert.equal(value.to, value.text.length)
    assert.ok(value.to > 1000 && value.to < value.length)
    assert.equal(value.text, transcript.slice(0, value.to))
    assert.equal(value.text.isWellFormed(), true)
    assert.ok(built.bytes <= contextBytes && built.bytes > contextBytes - 8)
    assert.deepEqual(built.left, [{kind: 'media', reason: 'budget'}])
    assert.deepEqual(
      built.manifest.map(entry => entry.id),
      ['n1', 'm1']
    )
  }
})

test('a long transcript pushes no reference out, and leaves half of what is left to the history of a chat', () => {
  const rows = [note('n1', ['m1']), take('m1', 'a'.repeat(100_000)), note('n2')]
  const references = [ref('note', 'n1'), ref('note', 'n2')]
  assert.deepEqual(ids(world(rows).build({references})), ['n1', 'n2', 'm1'])
  const built = world(rows, {earlier: {references: []}}).build({references, continues: 'c'})
  assert.deepEqual(ids(built), ['n1', 'n2', 'm1'])
  assert.equal(built.history.at(-1), 'the earlier answer')
  assert.ok(built.given[2].value.to < contextBytes / 2)
  assert.ok(built.bytes <= contextBytes)
})

test('a connection without media:read gets the note, no transcript and no mark', () => {
  const rows = [note('n1', ['m1']), take('m1', 'words')]
  const without = world(rows, {scopes: [['notes:read', 'notes.read']]}).build({
    references: [ref('note', 'n1')],
    by: agent
  })
  assert.deepEqual(ids(without), ['n1'])
  assert.deepEqual(without.left, [])
  const with_ = world(rows, {
    scopes: [
      ['notes:read', 'notes.read'],
      ['media:read', 'media.read']
    ]
  }).build({references: [ref('note', 'n1')], by: agent})
  assert.deepEqual(ids(with_), ['n1', 'm1'])
})

test('a media row that is withheld or restricted is not given to a run that may not have it, and the note is', () => {
  const restricted = world([note('n1', ['m1']), take('m1', 'words', {restrictedTo: [B]})])
  const refused = restricted.build({references: [ref('note', 'n1')]})
  assert.deepEqual(ids(refused), ['n1'])
  assert.deepEqual(refused.left, [{kind: 'media', reason: 'not_found'}])
  assert.equal(refused.restrictedTo, 'none')
  const allowed = restricted.build({references: [ref('note', 'n1')], host: B})
  assert.deepEqual(ids(allowed), ['n1', 'm1'])
  assert.deepEqual(allowed.restrictedTo, [B])
  const withheld = world([note('n1', ['m1']), take('m1', 'words', {withheld: true})], {
    scopes: [
      ['notes:read', 'notes.read'],
      ['media:read', 'media.read']
    ]
  }).build({references: [ref('note', 'n1')], by: agent})
  assert.deepEqual(ids(withheld), ['n1'])
  assert.deepEqual(withheld.left, [])
})

test('a later run on another machine does not get the answer of a run whose note had a restricted transcript', () => {
  const {build} = world([note('n1', ['m1']), take('m1', 'words', {restrictedTo: [A]})], {
    earlier: {references: [ref('note', 'n1')]}
  })
  assert.equal(build({continues: 'c'}).history.length, 2)
  const other = build({continues: 'c', host: B})
  assert.deepEqual(other.history, [])
  assert.deepEqual(other.left, [{kind: 'history', reason: 'restricted'}])
})

test('a transcript that a connection wrote makes learn false', () => {
  const {build} = world([note('n1', ['m1']), take('m1', 'words', {draftedBy: agentAuthor})])
  assert.equal(build({references: [ref('note', 'n1')]}).learn, false)
})

test('a recording without a transcript or deleted leaves nothing, and one in two notes is given once', () => {
  const {build} = world([
    note('n1', ['none', 'gone', 'missing', 'm1']),
    note('n2', ['m1']),
    take('none', null),
    take('gone', 'words', {status: 'deleted'}),
    take('m1', 'words')
  ])
  const built = build({references: [ref('note', 'n1'), ref('media', 'm1'), ref('note', 'n2'), ref('media', 'none')]})
  assert.deepEqual(ids(built), ['n1', 'n2', 'm1'])
  // The recording that the person named has no transcript and the route takes no audio, so they are told.
  assert.deepEqual(built.left, [{kind: 'media', reason: 'unsupported'}])
})

test('a media row that the request names is given as its transcript, without speech, segments and proposal', () => {
  const speech = {state: 'done', segments: [{from: 0, to: 1, text: 'w'}], proposal: {text: 'p', key: 'k'}}
  const {build} = world([take('m1', 'words', {}, {speech})])
  const built = build({references: [ref('media', 'm1')]})
  assert.deepEqual(built.given[0].value, {
    type: 'audio/webm',
    name: 'm1.webm',
    text: 'words',
    from: 0,
    to: 5,
    length: 5
  })
})

test('a Universe’s computers do not withhold a connected program’s earlier turns that name an item of it', () => {
  const work = rowOf('universe', 'work', {origin: 'local', first: false}, {restrictedTo: [A]})
  const rows = [work, note('n1', [], {universe: 'work'})]
  const options = {earlier: {references: [ref('note', 'n1')]}, scopes: [['notes:read', 'notes.read']]}
  const program = world(rows, {...options, asker: agent}).build({by: agent, host: B, continues: 'c'})
  assert.equal(program.history.length, 2)
  const own = world(rows, options).build({host: B, continues: 'c'})
  assert.deepEqual(own.left, [{kind: 'history', reason: 'restricted'}])
})
