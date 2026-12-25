// Contract 5.21, THE PAGE: what s5h-client adds to universeClient. Lines, scope and the removal of a whole Universe
// are single writes that never widen who may read an entry without being asked.
import assert from 'node:assert/strict'
import test from 'node:test'
import {Temporal} from '@js-temporal/polyfill'
import {chosenFrom} from '../../hub/universe.js'
import {newUniverse, suggestedName, universeClient} from '../../web/universe-client.js'
import {openUniverseGraph, sealUniverseGraph, universeKey} from '../../web/universe-crypto.js'
import {changeMembers} from '../../web/universe-settings.js'
import {clock as scripted} from '../support/clock.js'

const recovery = 'A'.repeat(43)
const day = 86_400_000
const iso = ms => Temporal.Instant.fromEpochMilliseconds(ms).toString({smallestUnit: 'millisecond'})
const start = 1_796_083_200_000
const local = '10000000-0000-4000-8000-000000000001'
const ids = {
  a: '20000000-0000-4000-8000-00000000000a',
  b: '20000000-0000-4000-8000-00000000000b',
  c: '20000000-0000-4000-8000-00000000000c',
  wide: '30000000-0000-4000-8000-000000000001',
  narrow: '30000000-0000-4000-8000-000000000002',
  space: '40000000-0000-4000-8000-000000000001',
  arrow: '50000000-0000-4000-8000-000000000001',
  line: '50000000-0000-4000-8000-000000000002',
  upstream: '50000000-0000-4000-8000-000000000003',
  file: '60000000-0000-4000-8000-000000000001'
}

const entry = (id, title, more = {}) => ({
  id,
  kind: 'Note',
  title,
  text: 'Text of ' + title,
  source: '',
  tags: [],
  machine: '',
  themes: [],
  related: [],
  use: 'reference',
  apply: '',
  scope: '',
  design: 'amber',
  createdAt: '2026-11-01T00:00:00.000Z',
  ...more
})

// The store of a graph in memory: one sealed document under a version, and each original in a box of its own.
function memory(scope = 'luma-local:' + local) {
  const store = {
    scope,
    row: null,
    writes: 0,
    originals: new Map(),
    read: async () => ({scope, row: store.row}),
    async write({version, expected, ciphertext}) {
      if ((store.row?.version ?? null) !== expected) throw Object.assign(Error('stale'), {status: 409})
      store.row = {version, ciphertext}
      store.writes++
    },
    async original(method, id, body) {
      if (method === 'PUT') store.originals.set(id, body)
      else if (method === 'DELETE') store.originals.delete(id)
      else return store.originals.get(id)
    }
  }
  return store
}

// A client over a document that holds graph, as it was sealed before this test began.
async function opened(graph, options) {
  const store = memory()
  const key = await universeKey(recovery, store.scope)
  if (graph) {
    const version = '70000000-0000-4000-8000-000000000001'
    store.row = {version, ciphertext: await sealUniverseGraph(key, version, graph)}
  }
  const client = universeClient(store, options)
  await client.unlock(recovery, !graph)
  const document = () => openUniverseGraph(key, store.row)
  return {client, store, document}
}

// Two themes with lines that hold them to machines: wide to desk and laptop, narrow to laptop alone.
const restricted = () => ({
  ...newUniverse(),
  entries: [entry(ids.a, 'Shared', {themes: [ids.wide, ids.narrow]}), entry(ids.b, 'Other')],
  themes: [
    {id: ids.wide, title: 'Wide'},
    {id: ids.narrow, title: 'Narrow'}
  ],
  edges: [
    {
      id: '51000000-0000-4000-8000-000000000001',
      from: 'theme:' + ids.wide,
      to: 'machine:desk',
      kind: 'line',
      scope: true
    },
    {
      id: '51000000-0000-4000-8000-000000000002',
      from: 'theme:' + ids.wide,
      to: 'machine:laptop',
      kind: 'line',
      scope: true
    },
    {
      id: '51000000-0000-4000-8000-000000000003',
      from: 'machine:laptop',
      to: 'theme:' + ids.narrow,
      kind: 'line',
      scope: true
    }
  ]
})

const pairs = [
  ['entry and theme', ids.a, 'theme:' + ids.wide, true],
  ['entry and machine', ids.b, 'machine:desk', true],
  ['theme and machine', 'theme:' + ids.narrow, 'machine:desk', true],
  ['entry and intelligence', ids.b, 'intelligence', true],
  ['theme and intelligence', 'intelligence', 'theme:' + ids.wide, true],
  ['entry and entry', ids.a, ids.b, true],
  ['entry and itself', ids.a, ids.a, false],
  ['theme and theme', 'theme:' + ids.wide, 'theme:' + ids.narrow, false],
  ['machine and machine', 'machine:desk', 'machine:laptop', false],
  ['machine and intelligence', 'machine:desk', 'intelligence', false],
  ['intelligence and system', 'intelligence', 'system', false],
  ['entry and system', ids.a, 'system', false],
  ['theme and system', 'theme:' + ids.wide, 'system', false],
  ['machine and system', 'system', 'machine:desk', false],
  ['something unknown', ids.a, 'planet:9', false]
]

test('each pair of ends of the table is allowed or refused in words, and a refused one writes nothing', async () => {
  const graph = restricted()
  graph.entries[0].themes = [ids.narrow]
  const {client, store, document} = await opened(graph)
  for (const [name, from, to, ok] of pairs) {
    const answer = client.check({from, to})
    assert.equal(answer.ok, ok, name)
    assert.match(answer.says, /\p{L}{3,} \p{L}+/u, name)
    assert.deepEqual(client.check({from: to, to: from}), answer, name + ', the other way round')
    const before = store.writes
    if (ok) {
      await client.line({from, to})
      assert.equal(store.writes, before + 1, name + ' is one write')
    } else {
      await assert.rejects(client.line({from, to}), {message: answer.says}, name)
      assert.equal(store.writes, before, name + ' writes nothing')
    }
  }
  const after = await document()
  assert.deepEqual(after.entries[0].themes, [ids.narrow, ids.wide], 'entry and theme is membership')
  assert.deepEqual(
    after.edges.slice(3).map(({from, to, kind}) => [from, to, kind]),
    [
      [ids.b, 'machine:desk', 'line'],
      ['theme:' + ids.narrow, 'machine:desk', 'line'],
      [ids.b, 'intelligence', 'line'],
      ['intelligence', 'theme:' + ids.wide, 'line'],
      [ids.a, ids.b, 'line']
    ]
  )
  assert.ok(after.edges.slice(3).every(edge => edge.scope === undefined && edge.label === undefined))

  // An end that is not in the graph, a line that is there already and a scope without a machine are refused too.
  const before = store.writes
  await assert.rejects(client.line({from: ids.c, to: 'intelligence'}), /\p{L}+ \p{L}+/u)
  await assert.rejects(client.line({from: 'machine:desk', to: ids.b}), /\p{L}+ \p{L}+/u)
  await assert.rejects(client.line({from: ids.a, to: 'theme:' + ids.wide}), /\p{L}+ \p{L}+/u)
  await assert.rejects(client.line({from: ids.b, to: 'intelligence', scope: true}), /\p{L}+ \p{L}+/u)
  await assert.rejects(client.moveLine(after.edges[7].id, 'to', 'theme:' + ids.wide), /\p{L}+ \p{L}+/u)
  await assert.rejects(client.removeLine(ids.c), /\p{L}+ \p{L}+/u)
  assert.equal(store.writes, before)
})

test('check gives the meaning in words', async () => {
  const {client} = await opened(restricted())
  const says = (from, to) => client.check({from, to}).says
  assert.match(says(ids.a, 'theme:' + ids.wide), /^Membership/)
  assert.match(says(ids.a, 'machine:desk'), /^Applicability.*does not enrol, replicate or authorise/)
  assert.match(says('machine:desk', 'theme:' + ids.wide), /^Applicability.*does not enrol, replicate or authorise/)
  assert.match(says(ids.a, 'intelligence'), /^Discovery/)
  assert.match(says('theme:' + ids.wide, 'intelligence'), /^Discovery/)
  assert.match(says(ids.a, ids.b), /^Related evidence.*[Nn]either an instruction nor permission/)
  assert.match(says('theme:' + ids.wide, 'theme:' + ids.narrow), /Only an entry becomes a member of a theme/)
})

test('moving an end of an arrow keeps kind, label and direction', async () => {
  const graph = restricted()
  graph.edges.push({id: ids.arrow, from: ids.a, to: ids.b, kind: 'arrow', label: 'feeds', bend: [4, 9]})
  graph.entries.push(entry(ids.c, 'Third'))
  const {client, store, document} = await opened(graph)

  await client.moveLine(ids.arrow, 'to', ids.c)
  assert.equal(store.writes, 1)
  let edge = (await document()).edges.find(one => one.id === ids.arrow)
  assert.deepEqual(edge, {id: ids.arrow, from: ids.a, to: ids.c, kind: 'arrow', label: 'feeds', bend: [4, 9]})

  await client.moveLine(ids.arrow, 'from', 'theme:' + ids.wide)
  edge = (await document()).edges.find(one => one.id === ids.arrow)
  assert.deepEqual(edge, {
    id: ids.arrow,
    from: 'theme:' + ids.wide,
    to: ids.c,
    kind: 'arrow',
    label: 'feeds',
    bend: [4, 9]
  })

  await assert.rejects(client.moveLine(ids.arrow, 'to', 'system'), {
    message: client.check({from: ids.a, to: 'system'}).says
  })
  await assert.rejects(client.moveLine(ids.arrow, 'to', 'theme:' + ids.narrow), /Only an entry becomes a member/)
  assert.equal(store.writes, 2)

  await client.removeLine(ids.arrow)
  assert.equal(store.writes, 3)
  assert.equal(
    (await document()).edges.some(one => one.id === ids.arrow),
    false
  )
})

test('taking an entry out of a restrictive theme leaves its former set in kept until confirmWider, in the same write', async () => {
  const {client, store, document} = await opened(restricted())
  const leave = graph => {
    const shared = graph.entries.find(one => one.id === ids.a)
    shared.themes = shared.themes.filter(theme => theme !== ids.narrow)
  }

  assert.deepEqual(await client.effect(leave), {[ids.a]: {before: ['laptop'], after: ['desk', 'laptop']}})
  assert.equal(store.writes, 0, 'effect writes nothing')

  await client.change(leave)
  assert.equal(store.writes, 1, 'the change and kept are one write')
  let shared = (await document()).entries[0]
  assert.deepEqual(shared.themes, [ids.wide])
  assert.deepEqual(shared.kept, ['laptop'])
  assert.deepEqual(await client.effect(() => {}), {})

  // A line that would widen it does the same, and a narrower one writes no kept.
  await client.confirmWider([ids.a])
  assert.equal(store.writes, 2)
  shared = (await document()).entries[0]
  assert.equal('kept' in shared, false)

  const line = {from: 'machine:desk', to: ids.b, scope: true, label: 'Desk only'}
  assert.deepEqual(await client.effect({line}), {[ids.b]: {before: 'none', after: ['desk']}})
  const made = await client.line(line)
  assert.equal(made.scope, true)
  assert.equal(made.label, 'Desk only')
  assert.equal('kept' in (await document()).entries[1], false)

  assert.deepEqual(await client.effect({moveLine: [made.id, 'from', 'machine:laptop']}), {
    [ids.b]: {before: ['desk'], after: ['laptop']}
  })
  await client.moveLine(made.id, 'from', 'machine:laptop')
  assert.deepEqual(
    (await document()).entries[1].kept,
    ['desk'],
    'another machine is wider, and nobody reads it meanwhile'
  )
  assert.deepEqual(await client.effect({removeLine: made.id}), {[ids.b]: {before: [], after: ['desk']}})
  await client.removeLine(made.id)
  assert.deepEqual((await document()).entries[1].kept, [], 'what nobody read stays unread')

  const writes = store.writes
  await client.confirmWider([ids.b])
  assert.equal(store.writes, writes + 1)
  assert.equal('kept' in (await document()).entries[1], false)
})

test('removing a theme keeps its entries, and leaves its former set in kept', async () => {
  const {client, store, document} = await opened(restricted())
  // What the page writes when a theme is deleted.
  await client.change(graph => {
    const key = 'theme:' + ids.narrow
    graph.themes = graph.themes.filter(theme => theme.id !== ids.narrow)
    for (const one of graph.entries) one.themes = one.themes.filter(theme => theme !== ids.narrow)
    graph.edges = graph.edges.filter(edge => edge.from !== key && edge.to !== key)
  })
  assert.equal(store.writes, 1)
  const after = await document()
  assert.deepEqual(
    after.entries.map(one => one.id),
    [ids.a, ids.b]
  )
  assert.deepEqual(after.entries[0].themes, [ids.wide])
  assert.deepEqual(after.entries[0].kept, ['laptop'], 'laptop alone stays the restriction until it is confirmed')
  assert.equal('kept' in after.entries[1], false)
})

test('removeUniverse and restoreUniverse: entries, originals, layout and ID are as before. After 31 days it is still there with its originals. With removedDays 30 the next write drops it and clean removes its originals', async () => {
  const clock = scripted({at: start})
  const {client, store, document} = await opened(null, {now: clock.now})
  await client.change(root => {
    root.universes = [{...newUniverse(), id: ids.space, name: 'Demo', members: ['desk']}]
  })
  const space = client.scoped(ids.space)
  const file = new File(['original bytes'], 'demo.txt', {type: 'text/plain'})
  const added = await space.add(entry(undefined, 'Checklist', {themes: []}), file)
  await space.change(graph => {
    graph.layout = {[added.id]: [120, 40]}
    graph.edges = [{id: ids.line, from: added.id, to: 'intelligence', kind: 'arrow', label: 'found'}]
  })
  const before = (await document()).universes[0]
  assert.equal(store.originals.size, 1)

  let writes = store.writes
  await client.removeUniverse(ids.space)
  assert.equal(store.writes, writes + 1)
  let root = await document()
  assert.deepEqual(root.universes, [])
  assert.deepEqual(root.removed, [{at: iso(start), id: ids.space, name: 'Demo', graph: before}])
  assert.deepEqual(await client.removed(), [{id: ids.space, name: 'Demo', at: iso(start), entries: 1, until: null}])
  await assert.rejects(space.snapshot(), /\p{L}+ \p{L}+/u)

  // null, which every caller has: nothing that was removed goes by time.
  await clock.advance(31 * day)
  await client.change(() => {})
  await client.clean()
  assert.equal((await document()).removed.length, 1)
  assert.equal(store.originals.size, 1)

  writes = store.writes
  assert.deepEqual(await client.restoreUniverse(ids.space, iso(start)), {
    id: ids.space,
    further: false
  })
  assert.equal(store.writes, writes + 1)
  root = await document()
  assert.deepEqual(root.universes, [before])
  assert.equal('removed' in root, false)
  assert.equal((await space.original(added.id)).name, 'demo.txt')
  await assert.rejects(client.restoreUniverse(ids.space, iso(start)), /\p{L}+ \p{L}+/u)
  await assert.rejects(client.removeUniverse(ids.c), /\p{L}+ \p{L}+/u)

  // Only a test hands in 30.
  const timed = universeClient(store, {removedDays: 30, now: clock.now})
  await timed.unlock(recovery)
  await timed.removeUniverse(ids.space)
  const at = iso(clock.now())
  assert.deepEqual(await timed.removed(), [
    {id: ids.space, name: 'Demo', at, entries: 1, until: iso(clock.now() + 30 * day)}
  ])
  await clock.advance(30 * day)
  await timed.change(() => {})
  assert.equal((await document()).removed.length, 1, 'at 30 days it is still there')
  await clock.advance(day)
  writes = store.writes
  await timed.change(() => {})
  assert.equal(store.writes, writes + 1)
  root = await document()
  assert.equal('removed' in root, false)
  assert.deepEqual(root.garbage, [before.entries[0].original.id])
  assert.equal(store.originals.size, 1)
  await timed.clean()
  assert.equal(store.originals.size, 0)
  assert.deepEqual((await document()).garbage, [])
})

test('the first Universe is removed, gets an entry, and the removed one is restored: both graphs are there, and nothing was replaced', async () => {
  const clock = scripted({at: start})
  const first = {...restricted(), name: 'Home', layout: {[ids.a]: [10, 20]}}
  const {client, store, document} = await opened(
    {...first, universes: [{...newUniverse(), id: ids.space, name: 'Demo'}]},
    {
      now: clock.now
    }
  )
  const at = iso(start)

  await client.removeUniverse(local)
  let root = await document()
  assert.deepEqual(
    {...root, universes: undefined, removed: undefined},
    {...newUniverse(), universes: undefined, removed: undefined}
  )
  assert.deepEqual(root.universes, [{...newUniverse(), id: ids.space, name: 'Demo'}])
  assert.deepEqual(root.removed, [{at, id: null, name: 'Home', graph: first}])
  assert.deepEqual(await client.removed(), [{id: local, name: 'Home', at, entries: 2, until: null}])

  const added = await client.add(entry(undefined, 'Newer'))
  const writes = store.writes
  const answer = await client.restoreUniverse(local, at)
  assert.equal(store.writes, writes + 1)
  assert.equal(answer.further, true)
  assert.notEqual(answer.id, local)
  assert.notEqual(answer.id, ids.space)
  root = await document()
  assert.deepEqual(
    root.entries.map(one => one.id),
    [added.id],
    'the first Universe keeps what it got'
  )
  assert.equal(root.universes.length, 2)
  assert.deepEqual(root.universes[1], {...first, id: answer.id})
  assert.equal('removed' in root, false)
})

test('the first Universe is removed and restored while it is empty: it is back under its ID', async () => {
  const first = {...restricted(), name: 'Home', garbage: [ids.file]}
  const {client, document} = await opened(first, {now: scripted({at: start}).now})
  await client.removeUniverse()
  await client.change(root => root.garbage.push(ids.upstream))
  assert.deepEqual(await client.restoreUniverse(null, iso(start)), {id: local, further: false})
  assert.deepEqual(await document(), {...first, garbage: [ids.file, ids.upstream]})
})

// Main, 24 December 2026: one written example of a graph from before v1 takes the place of the client of main.
test('a written example of a graph from before v1 is read, edited and written by the new client: every field, kind, label and direction is there, also for hub/universe.js', async () => {
  const older = {
    schema: 1,
    name: 'Home',
    members: ['mac', 'desk'],
    entries: [
      entry(ids.a, 'Release checklist', {
        tags: ['release'],
        themes: [ids.wide],
        original: {id: ids.file, name: 'list.txt', type: 'text/plain'},
        files: []
      }),
      entry(ids.b, 'Upstream facts', {
        machine: 'mac',
        related: [ids.c],
        learning: {action: 'Learned', date: '2026-11-02'}
      }),
      entry(ids.c, 'Related note', {use: 'reference', apply: 'relevant', scope: 'release'})
    ],
    themes: [{id: ids.wide, title: 'Demos', design: 'azure'}],
    machines: [{id: 'desk', name: 'Desk', platform: 'mac', former: false, scope: 'luma-local:' + local}],
    proposals: [{id: ids.narrow, title: 'Proposed'}],
    reviewed: [ids.upstream],
    garbage: [],
    settings: {learning: true, provider: 'p', model: 'm', effort: 'low'},
    edges: [
      {id: ids.arrow, from: 'theme:' + ids.wide, to: 'intelligence', kind: 'arrow', label: 'standing'},
      {id: ids.upstream, from: ids.b, to: ids.a, kind: 'arrow', bend: [3, 4]},
      {id: ids.line, from: ids.a, to: 'machine:desk', kind: 'line', label: 'old line'}
    ],
    sizes: {['theme:' + ids.wide]: [300, 200]},
    layout: {[ids.a]: [1, 2], 'machine:desk': [0, 0]},
    universes: [
      {...newUniverse(), id: ids.space, name: 'Demo', members: ['desk'], entries: [entry(ids.narrow, 'Elsewhere')]}
    ]
  }
  const chosen = graph => {
    const {explicit, always, relevant, system} = chosenFrom(graph, 'the release checklist', 'mac')
    return {explicit, always, relevant: relevant.map(one => one.id), system}
  }
  assert.deepEqual(chosen(older).relevant, [ids.a, ids.b, ids.c], 'the arrow into the entry is read upstream')

  const {client, document} = await opened(structuredClone(older))
  assert.deepEqual(await client.snapshot(), older)

  // A line of today means nothing, so nothing of the old graph is narrowed by it, and it moves as it is.
  assert.deepEqual(await client.effect({moveLine: [ids.line, 'to', 'machine:mac']}), {})
  await client.moveLine(ids.line, 'to', 'machine:mac')
  await client.moveLine(ids.upstream, 'from', ids.c)
  await client.moveLine(ids.upstream, 'from', ids.b)
  const written = await document()
  const expected = structuredClone(older)
  expected.edges[2].to = 'machine:mac'
  assert.deepEqual(written, expected)
  assert.deepEqual(chosen(written), chosen(older))
})

test('a copy of an entry that is there already is refused in words', async () => {
  const {client, store, document} = await opened(restricted())
  const {id, design, createdAt, ...copy} = restricted().entries[1]
  await assert.rejects(client.add(copy, undefined, {unique: true}), /\p{L}+ \p{L}+ \p{L}+/u)
  assert.equal(store.writes, 0)
  assert.equal((await document()).entries.length, 2)
  await client.add({...copy, text: 'Another text'}, undefined, {unique: true})
  assert.equal((await document()).entries.length, 3)
})

test('a new Universe is offered a name by how many there are', () => {
  assert.deepEqual([1, 2, 3, 4].map(suggestedName), [
    'My Second Workspace',
    'My Third Workspace',
    'Workspace 4',
    'Workspace 5'
  ])
})

test('a move keeps the ID, leaves themes behind and reaches no computer that the entry was kept from', async () => {
  const store = memory()
  const client = universeClient(store)
  await client.unlock(recovery, true)
  await client.change(root => {
    root.entries.push(entry(ids.a, 'Held', {themes: [ids.space]}))
    root.themes.push({id: ids.space, title: 'Group'})
    root.members = ['mac']
    root.universes = [{...newUniverse(), id: ids.b, name: 'Work'}]
  })
  await client.moveEntry(ids.a, ids.b)
  const [first, work] = await client.universes()
  assert.deepEqual(first.entries, [])
  assert.deepEqual([work.entries[0].id, work.entries[0].themes, work.entries[0].kept], [ids.a, [], ['mac']])
  await client.makeDefault(ids.b)
  assert.deepEqual(
    (await client.universes()).map(one => one.default),
    [false, true]
  )
  await client.removeUniverse(ids.b)
  assert.deepEqual(
    (await client.universes()).map(one => one.default),
    [true]
  )
})

test('a list of computers does not widen by being saved, and widening asks first', async () => {
  const client = universeClient(memory())
  await client.unlock(recovery, true)
  await client.change(root => {
    root.entries.push(entry(ids.a, 'Held'))
    root.members = ['mac']
  })
  const given = {client, name: id => id, members: ['mac', 'mini']}
  assert.equal(await changeMembers({...given, ask: async () => false}), false)
  assert.deepEqual((await client.snapshot()).members, ['mac'])
  const asked = []
  await changeMembers({...given, ask: async lines => (asked.push(...lines), true)})
  assert.equal(asked.length, 1)
  const after = await client.snapshot()
  assert.deepEqual([after.members, after.entries[0].kept], [['mac', 'mini'], undefined])
})
