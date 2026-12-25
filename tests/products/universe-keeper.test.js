// Contract 5.21, THE KEEPER and THE DOOR: the rows follow the document, and are empty when access ends. A journal
// over the simulated store, the scripted clock and two made-up sources. Two tests use today's own routes over a
// folder of their own.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {openJournal} from '../../hub/engine-journal.js'
import {universesKind} from '../../hub/products-universes.js'
import {universeRuntime, universeSources} from '../../hub/universe.js'
import {keeperOf, knowledgeToday, universeDoors, universeRows, universesAttach} from '../../hub/universe-doors.js'
import {createUniverseKeeper} from '../../hub/universe-keeper.js'
import {importUniverseKey, sealUniverseGraph} from '../../web/universe-crypto.js'
import {clock as scripted} from '../support/clock.js'
import {createStore} from '../support/store.js'
import {tempFolder} from '../support/temp.js'

const T0 = 1_800_000_000_000
const minute = 60_000
const account = 'account-ada',
  workspace = 'workspace-1',
  machine = '99999999-9999-4999-8999-999999999999'
const home = '00000000-0000-4000-8000-000000000001'
const localScope = 'luma-local:' + home
const linkedScope = 'https://lumatest.example/auth/v1/made-up'
const uuid = (n, head = '00000000') => `${head}-0000-4000-8000-${String(n).padStart(12, '0')}`
const entry = (n, more = {}) => ({
  id: uuid(n, 'eeeeeeee'),
  title: 'Entry ' + n,
  text: 'Text of entry ' + n,
  kind: 'Note',
  tags: [],
  themes: [],
  use: 'reference',
  apply: 'relevant',
  scope: '',
  related: [],
  ...more
})
const graphOf = (name, entries, universes = []) => ({schema: 1, name, entries, themes: [], edges: [], universes})

// A SOURCE whose state, version and document a test sets, and which counts what is asked of it.
function source(scope) {
  const s = {
    state: 'none',
    until: null,
    version: null,
    graph: null,
    down: false,
    asked: {version: 0, read: 0, write: 0}
  }
  const locked = () => Object.assign(Error('universe_locked'), {status: 503, code: 'universe_locked'})
  const state = () => (typeof s.state === 'function' ? s.state() : s.state)
  s.port = {
    state,
    until: () => s.until,
    async version() {
      s.asked.version++
      if (s.down) throw Error('down')
      return ['open', 'offline'].includes(state()) ? s.version : null
    },
    async read() {
      s.asked.read++
      if (s.down) throw Error('down')
      if (state() !== 'open') throw locked()
      return {scope, version: s.version, graph: structuredClone(s.graph)}
    },
    words: async () => '',
    async write() {
      s.asked.write++
    }
  }
  s.put = (version, graph) => Object.assign(s, {version, graph})
  return s
}

// One host: a store, its journal and the keeper. open() again is a start of the host.
function world({store, time = scripted({at: T0})} = {}) {
  store ??= createStore({clock: time})
  const w = {store, time, local: source(localScope), linked: source(linkedScope), written: [], view: null}
  w.open = async () => {
    const journal = openJournal({store, clock: time, moves: {}, versions: [1]})
    w.journal = journal
    w.view = journal.view
    // What each transact of the keeper changed.
    const seen = {
      view: journal.view,
      transact: (fn, options) =>
        journal.transact(view => {
          const made = fn(view)
          if (made.changes.length) w.written.push(made.changes.map(change => change.table + ' ' + change.id))
          return made
        }, options)
    }
    w.keeper = createUniverseKeeper({
      journal: seen,
      clock: time,
      account,
      workspace,
      machine,
      sources: {local: w.local.port, linked: w.linked.port}
    })
    await w.keeper.start()
    await w.keeper.settled()
    return w
  }
  w.close = async () => {
    w.keeper.close()
    await w.journal.close()
  }
  w.restart = async () => {
    await w.close()
    return w.open()
  }
  w.tell = async origin => {
    w.keeper.changed(origin)
    await w.keeper.settled()
  }
  w.advance = async ms => {
    await time.advance(ms)
    for (let i = 0; i < 5; i++) {
      await time.advance(0)
      await w.keeper.settled()
    }
  }
  w.rows = () => w.view.rows('universes').toSorted((a, b) => (a.id < b.id ? -1 : 1))
  w.row = id => w.view.row('universes', id)
  w.of = origin => {
    const spaces = w.rows().filter(row => row.kind === 'universe' && row.body.origin === origin)
    const ids = new Set(spaces.map(row => row.id))
    return w.rows().filter(row => ids.has(row.id) || ids.has(row.universe))
  }
  w.revisions = () => Object.fromEntries(w.rows().map(row => [row.id, row.revision]))
  return w
}

const linkedHome = uuid(7, 'aaaaaaaa')
const other = uuid(8, 'aaaaaaaa')
// A local graph with two entries and a linked one with two Universes, both open.
async function both(t, options) {
  const w = world(options)
  w.local.state = 'open'
  w.local.put('v1', graphOf('Harbour', [entry(1), entry(2)]))
  w.linked.state = 'open'
  w.linked.until = T0 + 30 * minute
  w.linked.put('L1', {
    ...graphOf('Shared', [entry(11), entry(12)], [{id: other, name: 'Second', entries: [entry(13)]}]),
    id: linkedHome
  })
  await w.open()
  t.after(() => w.close())
  return w
}

const isEmpty = row => {
  assert.equal(row.status, 'locked')
  // Which one is the first or the default, and its colour, stay: where a thing belongs still needs them.
  const {form, origin, version, learning, first, colour, shape, default: chosen, ...rest} = row.body
  assert.equal(typeof form, 'string')
  for (const value of Object.values(rest))
    assert.ok(value === null || value === '' || value === 'named' || value.length === 0)
  if (row.kind === 'universe-entry') assert.equal(row.title, '')
}
const editLinked = (w, version, text) =>
  w.linked.put(version, {...w.linked.graph, entries: [entry(11, {text}), entry(12)]})
const uprevs = (w, id) => [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(revision => w.view.text(`uprev_${id}_${revision}`))

// ---------------------------------------------------------------- today's routes over a folder

async function today(t) {
  const dir = tempFolder(t)
  const time = scripted({at: T0})
  const store = createStore({clock: time})
  const journal = openJournal({store, clock: time, moves: {}, versions: [1]})
  const hub = {
    file: join(dir, 'luma.json'),
    data: {cloud: {machineId: 'a'.repeat(32), key: 'made-up'}, devices: []},
    save() {},
    adapters: null
  }
  const cloud = {signedIn: true, pairingOwner: () => true, send: async () => ({ok: true})}
  const sources = universeSources({dir, hub})
  const reads = {n: 0}
  const local = {...sources.local, read: () => (reads.n++, sources.local.read())}
  const keeper = createUniverseKeeper({journal, clock: time, account, workspace, machine, sources: {...sources, local}})
  hub.adapters = {knowledge: {changed: origin => keeper.changed(origin), lesson: async () => null}}
  const runtime = universeRuntime(hub, cloud)
  t.after(async () => {
    keeper.close()
    await journal.close()
  })
  // A whole graph, staged and committed as the page does it.
  async function commit(graph) {
    const {dataKey} = await runtime.transferLocal('mac', {op: 'key'})
    const expected = (await sources.local.read()).version
    const version = uuid(++commit.made, 'cccccccc')
    const ciphertext = await sealUniverseGraph(await importUniverseKey(dataKey), version, graph)
    const bytes = Buffer.from(JSON.stringify({expected, version, ciphertext}))
    const {transfer} = await runtime.transferLocal('mac', {op: 'begin', length: bytes.length})
    await runtime.transferLocal('mac', {op: 'chunk', transfer, offset: 0, chunk: bytes.toString('base64url')})
    await runtime.transferLocal('mac', {op: 'commit', transfer})
    await keeper.settled()
    return version
  }
  commit.made = 0
  return {dir, hub, store, journal, view: journal.view, sources, keeper, runtime, reads, commit}
}

test('a commit through hub/universe-transfer.js: only the changed rows get a new revision, and the same version opens nothing', async t => {
  const w = await today(t)
  await w.runtime.local.connection()
  await w.keeper.start()
  await w.keeper.settled()
  const {graph} = await w.sources.local.read()
  await w.commit({...graph, name: 'Harbour', entries: [entry(1), entry(2)]})
  const before = Object.fromEntries(w.view.rows('universes').map(row => [row.id, row.revision]))
  assert.equal(before[entry(1).id], 1)

  const version = await w.commit({...graph, name: 'Harbour', entries: [entry(1, {text: 'Changed'}), entry(2)]})
  const row = id => w.view.row('universes', id)
  assert.equal(row(entry(1).id).revision, 2)
  assert.equal(row(entry(1).id).body.text, 'Changed')
  assert.equal(row(entry(2).id).revision, before[entry(2).id])
  const space = row(entry(1).universe ?? row(entry(1).id).universe)
  assert.equal(space.revision, before[space.id])
  assert.equal(space.body.version, version)

  const opened = w.reads.n
  w.keeper.changed('local')
  await w.keeper.settled()
  assert.equal(w.reads.n, opened)
})

test('pairing a machine changes no row and enrols nothing', async t => {
  const w = await today(t)
  await w.runtime.local.connection()
  await w.keeper.start()
  await w.keeper.settled()
  const rows = structuredClone(w.view.rows('universes'))
  const appends = w.store.counts().appends
  w.hub.data.devices.push({id: 'laptop', name: 'Laptop', platform: 'macos', accountId: 'owner'})
  for (const origin of ['local', 'linked']) w.keeper.changed(origin)
  await w.keeper.settled()
  assert.deepEqual(w.view.rows('universes'), rows)
  assert.equal(w.store.counts().appends, appends)
  assert.equal(w.sources.linked.state(), 'none')
  assert.equal(
    rows.some(row => row.body.origin === 'linked'),
    false
  )
})

// ---------------------------------------------------------------- the keeper

test('pause, expiry at its minute without a request, removal and a start without unlock: every linked row and earlier text is empty and locked, and the local rows do not change', async t => {
  const w = await both(t)
  editLinked(w, 'L2', 'Second text')
  await w.tell('linked')
  const id = entry(11).id
  assert.deepEqual(uprevs(w, id), [1])
  const local = structuredClone(w.of('local'))
  const ended = () => {
    assert.equal(w.of('linked').length, 5)
    w.of('linked').forEach(isEmpty)
    assert.deepEqual(uprevs(w, id), [])
    assert.deepEqual(w.of('local'), local)
  }
  const back = async () => {
    w.linked.state = 'open'
    editLinked(w, 'L' + w.time.now(), 'Text at ' + w.time.now())
    await w.tell('linked')
    editLinked(w, 'M' + w.time.now(), 'Later text at ' + w.time.now())
    await w.tell('linked')
    assert.equal(w.row(id).status, 'known')
    assert.equal(uprevs(w, id).length, 1)
  }

  w.linked.state = 'paused'
  await w.tell('linked')
  ended()

  await back()
  w.linked.until = w.time.now() + 10 * minute
  w.linked.state = () => (w.time.now() >= w.linked.until ? 'expired' : 'open')
  await w.tell('linked')
  await w.advance(10 * minute - 1)
  assert.equal(w.row(id).status, 'known')
  await w.advance(1)
  ended()

  await back()
  w.linked.state = 'none'
  await w.tell('linked')
  ended()

  await back()
  w.linked.state = 'locked'
  await w.restart()
  ended()
})

test('offline changes nothing until the time is over', async t => {
  const w = await both(t)
  const rows = structuredClone(w.rows())
  w.linked.down = true
  w.linked.state = () => (w.time.now() >= w.linked.until ? 'expired' : 'offline')
  await w.tell('linked')
  await w.advance(29 * minute)
  assert.deepEqual(w.rows(), rows)
  await w.advance(minute)
  w.of('linked').forEach(isEmpty)
  assert.deepEqual(
    w.of('local'),
    rows.filter(row => w.of('local').some(one => one.id === row.id))
  )
})

test('ended after each step of a pass: the next start ends with the same rows', async t => {
  const edited = graphOf('Harbour', [entry(1, {text: 'Changed'}), entry(3)])
  const whole = await both(t)
  whole.local.put('v2', edited)
  await whole.tell('local')
  const wanted = whole.rows()

  const cut = async stop => {
    const w = await both(t)
    // What stood before the edit is on disk: any flushed append takes the earlier ones with it.
    const mark = {id: 'mark', author: {kind: 'owner', id: account, label: 'none'}, text: '', bytes: 0, sha: 'none'}
    await w.journal.transact(() => ({entries: [], changes: [{table: 'texts', id: 'mark', value: mark}]}), {flush: true})
    w.local.put('v2', edited)
    await stop(w)
    w.keeper.close()
    w.store.crash()
    w.local.down = false
    await w.open()
    assert.deepEqual(w.rows(), wanted)
  }
  // Before the version is known, after it and before the document is read, and after the rows went unflushed.
  await cut(async () => {})
  await cut(async w => {
    w.local.port.read = async () => {
      throw Error('cut')
    }
    await w.tell('local')
    w.local.port.read = async () => ({scope: localScope, version: 'v2', graph: structuredClone(edited)})
  })
  await cut(w => w.tell('local'))
})

test('two starts one after the other without an unlock, then an unlock: the revisions are still the old ones', async t => {
  const w = await both(t)
  editLinked(w, 'L2', 'Second text')
  await w.tell('linked')
  const revisions = w.revisions()
  assert.equal(revisions[entry(11).id], 2)
  w.linked.state = 'locked'
  await w.restart()
  await w.restart()
  w.of('linked').forEach(isEmpty)
  assert.deepEqual(w.revisions(), revisions)
  w.linked.state = 'open'
  await w.tell('linked')
  assert.deepEqual(w.revisions(), revisions)
  assert.equal(
    w.of('linked').every(row => row.status === 'known'),
    true
  )
})

test('start, unlock, pause and resume over a document that did not change: every row is back and known, with the revision it had, and a reference pinned before the start is read', async t => {
  const w = await both(t)
  editLinked(w, 'L2', 'Second text')
  await w.tell('linked')
  const rows = structuredClone(w.rows())
  const pinned = {universe: linkedHome, entry: entry(11).id, revision: 2}
  const read = () =>
    universesKind({clock: w.time}).read(w.view, {
      action: 'universe.read',
      input: pinned,
      allowed: row => row.status === 'known'
    })

  w.linked.state = 'locked'
  await w.restart()
  assert.equal(read().ok, false)
  w.linked.state = 'open'
  await w.tell('linked')
  assert.deepEqual(w.rows(), rows)
  w.linked.state = 'paused'
  await w.tell('linked')
  w.of('linked').forEach(isEmpty)
  w.linked.state = 'open'
  await w.tell('linked')
  assert.deepEqual(w.rows(), rows)
  const found = read()
  assert.equal(found.ok, true)
  assert.equal(found.data[0].value.text, 'Second text')
  // Its earlier revisions went with the access.
  pinned.revision = 1
  assert.equal(read().code, 'stale_revision')
})

test('an entry with a credential by the real credentialIn gets no row', async t => {
  const w = await both(t)
  const secret = 'Use ' + 'sk-' + 'Qm4Tz9Lw2Hx7Rd5Kp8Nc3Jv6' + ' here.'
  w.local.put('v2', graphOf('Harbour', [entry(1), entry(2, {text: secret})]))
  await w.tell('local')
  assert.equal(w.row(entry(2).id), null)
  assert.equal(w.row(entry(1).id).status, 'known')
  assert.deepEqual(w.keeper.state('local').problems, [{place: entry(2).id, code: 'credential', universe: home}])
  assert.equal(JSON.stringify(w.rows()).includes('Qm4Tz9'), false)
})

test('an entry that was deleted while access was ended has no row and no uprev text after the first good read, and the document row and the rows of the other origin stand', async t => {
  const w = await both(t)
  const document = {
    ...w.row(home),
    id: 'document',
    title: '',
    status: 'locked',
    body: {files: [], scope: localScope, version: 'v1'}
  }
  await w.journal.transact(() => ({entries: [], changes: [{table: 'universes', id: 'document', value: document}]}))
  editLinked(w, 'L2', 'Second text')
  await w.tell('linked')
  const local = structuredClone(w.of('local'))
  w.linked.state = 'paused'
  await w.tell('linked')
  w.linked.put('L3', {...w.linked.graph, entries: [entry(12)], universes: []})
  w.linked.state = 'open'
  await w.tell('linked')
  assert.deepEqual(
    w
      .of('linked')
      .map(row => row.id)
      .sort(),
    [linkedHome, entry(12).id].sort()
  )
  assert.equal(w.row(entry(11).id), null)
  assert.equal(w.row(other), null)
  assert.deepEqual(uprevs(w, entry(11).id), [])
  assert.deepEqual(w.row('document'), document)
  assert.deepEqual(w.of('local'), local)
})

test('a read that fails takes no row away', async t => {
  const w = await both(t)
  const rows = structuredClone(w.rows())
  w.linked.put('L2', {...w.linked.graph, entries: []})
  w.local.put('v2', graphOf('Harbour', []))
  w.linked.down = w.local.down = true
  await w.tell('linked')
  await w.tell('local')
  assert.deepEqual(w.rows(), rows)
})

test('an unchanged Universe and entry come back from an emptied row under their old revisions', async t => {
  const w = await both(t)
  editLinked(w, 'L2', 'Second text')
  await w.tell('linked')
  const revisions = w.revisions()
  w.linked.state = 'paused'
  await w.tell('linked')
  w.linked.put('L3', {...w.linked.graph, entries: [entry(11, {text: 'Second text'}), entry(12, {text: 'New'})]})
  w.linked.state = 'open'
  await w.tell('linked')
  assert.deepEqual(w.revisions(), {...revisions, [entry(12).id]: revisions[entry(12).id] + 1})
})

test('the newest five earlier texts', async t => {
  const w = await both(t)
  for (let n = 2; n <= 8; n++) {
    w.local.put('v' + n, graphOf('Harbour', [entry(1, {text: 'Text ' + n}), entry(2)]))
    await w.tell('local')
  }
  assert.equal(w.row(entry(1).id).revision, 8)
  assert.deepEqual(uprevs(w, entry(1).id), [3, 4, 5, 6, 7])
  assert.equal(JSON.parse(w.view.text(`uprev_${entry(1).id}_7`).text).text, 'Text 7')
})

test('only changed rows are written, and lock empties them', async t => {
  const w = await both(t)
  w.written.length = 0
  w.local.put('v2', graphOf('Harbour', [entry(1, {text: 'Changed'}), entry(2)]))
  await w.tell('local')
  // The entry, its earlier text, and its Universe for the version.
  assert.deepEqual(
    w.written.map(changes => changes.toSorted()),
    [['texts uprev_' + entry(1).id + '_1', 'universes ' + home, 'universes ' + entry(1).id].toSorted()]
  )
  w.written.length = 0
  w.local.state = 'locked'
  await w.tell('local')
  w.of('local').forEach(isEmpty)
  assert.equal(w.written.flat().filter(change => change.startsWith('universes ')).length, 3)
})

test('rows lie in the sealed store of the host, none are hosted', async t => {
  const w = await both(t)
  editLinked(w, 'L2', 'Second text')
  await w.tell('linked')
  assert.deepEqual([...new Set(w.written.flat().map(change => change.split(' ')[0]))].sort(), ['texts', 'universes'])
  assert.equal(w.local.asked.write + w.linked.asked.write, 0)
})

// ---------------------------------------------------------------- the door and the index

const owner = {kind: 'coordinator', account: {id: account, standing: 'owner'}}
// The keeper beside a host that is made up of what the door reads.
async function attached(t, fill) {
  const time = scripted({at: T0})
  const journal = openJournal({store: createStore({clock: time}), clock: time, moves: {}, versions: [1]})
  const local = source(localScope),
    linked = source(linkedScope)
  fill({local, linked})
  const host = {parts: {journal}, view: journal.view, machine}
  const opened = await universesAttach({
    host,
    made: {dir: null, hub: {device: () => ({name: 'Studio Mac'})}},
    channelOf: () => ({account: {id: account}, workspace}),
    clock: time,
    sources: {local: local.port, linked: linked.port}
  })
  t.after(async () => {
    opened.close()
    await journal.close()
  })
  const keeper = keeperOf(host)
  await keeper.settled()
  const list = (input = {}, requester = owner, via = 'app') =>
    universeDoors()['knowledge.list'].run({view: journal.view, host, channel: {via}, requester, input})
  const tell = async origin => {
    keeper.changed(origin)
    await keeper.settled()
  }
  return {host, keeper, view: journal.view, local, linked, list, tell}
}

const twins = ({local, linked}) => {
  local.state = 'open'
  // Two of one name, whose IDs begin with the same nine characters.
  local.put(
    'v1',
    graphOf(
      'Harbour',
      [entry(1)],
      [
        {id: 'abcdef12-3000-4000-8000-000000000001', name: 'Twin', entries: []},
        {id: 'abcdef12-3900-4000-8000-000000000002', name: 'Twin', entries: [entry(2), entry(3)]}
      ]
    )
  )
  linked.state = 'open'
  linked.until = T0 + 30 * minute
  linked.put('L1', {...graphOf('Shared', [entry(11)], [{id: other, name: 'Second', entries: []}]), id: linkedHome})
}

test('two Universes with one name have short IDs that tell them apart, also where eight characters are the same', async t => {
  const w = await attached(t, twins)
  const {items} = await w.list({query: 'twin'})
  assert.deepEqual(
    items.map(item => [item.name, item.short]),
    [
      ['Twin', 'abcdef12-30'],
      ['Twin', 'abcdef12-39']
    ]
  )
  const all = (await w.list()).items
  assert.equal(new Set(all.map(item => item.short)).size, all.length)
  assert.equal(all.find(item => item.id === home).short, home.slice(0, 8))
})

test('the catalogue row: ID, origin, state and place apart from rights', async t => {
  const w = await attached(t, twins)
  const {items, total, cursor, linked} = await w.list()
  assert.equal(total, 5)
  assert.equal(cursor, null)
  assert.deepEqual(linked, {state: 'open', until: T0 + 30 * minute})
  assert.deepEqual(
    items.map(item => item.origin),
    ['local', 'local', 'local', 'linked', 'linked']
  )
  assert.deepEqual(items[0], {
    id: home,
    short: '00000000',
    name: 'Harbour',
    colour: 'sea',
    first: true,
    default: true,
    holds: {notes: 0, chats: 0, goals: 0, schedules: 0, workflows: 0},
    now: {running: 0, waiting: 0, unseen: 0, chat: null},
    origin: 'local',
    place: 'Local on Studio Mac',
    state: 'open',
    entries: 1,
    version: 'v1',
    problems: 0,
    can: {view: true, edit: true, remove: true, disconnect: false}
  })
  assert.deepEqual(items[4].can, {view: true, edit: true, remove: true, disconnect: true})
})

test('state of the source, place and can are three fields', async t => {
  const w = await attached(t, twins)
  const portal = (await w.list({}, {kind: 'web', account: {id: account, standing: 'owner'}}, 'portal')).items
  assert.deepEqual(
    portal.map(item => item.place),
    ['Via Studio Mac', 'Via Studio Mac', 'Via Studio Mac', 'Synced', 'Synced']
  )
  w.linked.down = true
  w.linked.state = 'offline'
  await w.tell('linked')
  const offline = (await w.list()).items.filter(item => item.origin === 'linked')
  // An offline graph stays in the list with its names, and cannot be opened.
  assert.deepEqual(
    offline.map(item => [item.name, item.state, item.place, item.can.view, item.can.disconnect]),
    [
      ['Second', 'offline', 'Synced', false, true],
      ['Shared', 'offline', 'Synced', false, true]
    ]
  )
})

test('a source at none has no row', async t => {
  const w = await attached(t, twins)
  w.linked.state = 'none'
  await w.tell('linked')
  const {items, linked} = await w.list()
  assert.equal(
    items.some(item => item.origin === 'linked'),
    false
  )
  assert.deepEqual(linked, {state: 'none', until: T0 + 30 * minute})
  assert.equal(universeRows(w.view, {account, requester: owner}).length, 3)
})

test('a locked linked graph has one row, and its row in the index of diagrams says no more', async t => {
  const w = await attached(t, twins)
  w.linked.state = 'paused'
  await w.tell('linked')
  const locked = (await w.list()).items.filter(item => item.origin === 'linked')
  assert.deepEqual(locked, [
    {
      id: linkedHome,
      short: 'aaaaaaaa',
      name: null,
      colour: 'sea',
      first: false,
      default: false,
      holds: {notes: 0, chats: 0, goals: 0, schedules: 0, workflows: 0},
      now: {running: 0, waiting: 0, unseen: 0, chat: null},
      origin: 'linked',
      place: 'Synced',
      state: 'paused',
      entries: null,
      version: null,
      problems: 0,
      can: {view: false, edit: false, remove: false, disconnect: false}
    }
  ])
  const index = universeRows(w.view, {account, requester: owner})
  assert.deepEqual(index.at(-1), {
    kind: 'universe',
    workspace,
    owner: linkedHome,
    diagram: linkedHome,
    revision: 1,
    title: 'Linked Universe',
    place: 'Linked Universe',
    type: 'graph',
    from: null
  })
  assert.equal(index.length, 4)
  assert.deepEqual(
    universeRows(w.view, {account, requester: {kind: 'connection', account: {id: account, standing: 'owner'}}}),
    []
  )
})

test('a mention by name finds an open Universe while a locked one stands beside it, whose title is a string', async t => {
  const w = await attached(t, twins)
  w.linked.state = 'paused'
  await w.tell('linked')
  const spaces = w.view.rows('universes').filter(row => row.kind === 'universe')
  assert.equal(
    spaces.every(row => typeof row.title === 'string'),
    true
  )
  assert.equal(
    w.view.rows('universes').every(row => typeof row.title === 'string'),
    true
  )
  const named = spaces.filter(row => row.title.toLowerCase() === 'harbour')
  assert.deepEqual(
    named.map(row => [row.id, row.status]),
    [[home, 'known']]
  )
  assert.deepEqual(
    (await w.list({query: 'harbour'})).items.map(item => item.id),
    [home]
  )
})

test('the list of 500 Universes opens no document: counted. A member and a connection get not_found', async t => {
  const many = Array.from({length: 499}, (_, n) => ({
    id: uuid(n + 2, 'bbbbbbbb'),
    name: 'Space ' + String(n).padStart(3, '0'),
    entries: []
  }))
  const w = await attached(t, ({local}) => {
    local.state = 'open'
    local.put('v1', graphOf('Harbour', [entry(1)], many))
  })
  const asked = {...w.local.asked}
  assert.equal(asked.read, 1)
  const first = await w.list({limit: 50})
  assert.equal(first.total, 500)
  assert.equal(first.items.length, 50)
  assert.deepEqual(first.linked, {state: 'none', until: null})
  const second = await w.list({limit: 50, cursor: first.cursor})
  assert.equal(second.items[0].name, 'Space 049')
  assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 100)
  assert.equal(
    first.items.every(item => item.state === 'open' && item.place === 'Local on Studio Mac'),
    true
  )
  assert.deepEqual(w.local.asked, asked)
  assert.deepEqual(w.linked.asked, {version: 0, read: 0, write: 0})

  const notFound = error => error.code === 'not_found' && error.status === 404
  await assert.rejects(w.list({}, {kind: 'web', account: {id: account, standing: 'member'}}), notFound)
  await assert.rejects(w.list({}, {kind: 'connection', account: {id: account, standing: 'owner'}}), notFound)
})

test('the way of today tells the keeper, and a lesson without a learner is not found', async t => {
  const w = await attached(t, twins)
  const way = knowledgeToday({host: w.host})
  w.local.put('v2', graphOf('Harbour', [entry(1, {text: 'Changed'})]))
  way.changed('local')
  await w.keeper.settled()
  assert.equal(w.view.row('universes', entry(1).id).body.text, 'Changed')
  await assert.rejects(way.lesson('lesson-undo', {event: 'les_made_up'}), error => error.status === 404)
  const off = knowledgeToday({host: null})
  off.changed('local')
  await assert.rejects(
    off.lesson('lesson-undo', {}),
    error => error.status === 503 && error.code === 'coordinator_offline'
  )
})
