// Contract 5.21, WHAT A DROP MEANS: createMapLines over the real client and a storage in memory. Every change of a
// line or a membership is one write with its effect said first, and one that means nothing is refused in words.
import assert from 'node:assert/strict'
import test from 'node:test'
import {newUniverse, universeClient} from '../../web/universe-client.js'
import {openUniverseGraph, sealUniverseGraph, universeKey} from '../../web/universe-crypto.js'
import {createMapLines} from '../../web/universe-lines.js'

const recovery = 'A'.repeat(43)
const scope = 'luma-local:10000000-0000-4000-8000-000000000001'
const ids = {
  a: '20000000-0000-4000-8000-00000000000a',
  b: '20000000-0000-4000-8000-00000000000b',
  c: '20000000-0000-4000-8000-00000000000c',
  wide: '30000000-0000-4000-8000-000000000001',
  narrow: '30000000-0000-4000-8000-000000000002',
  third: '30000000-0000-4000-8000-000000000003',
  arrow: '50000000-0000-4000-8000-000000000001',
  line: '50000000-0000-4000-8000-000000000002'
}
const words = /\p{L}{3,} \p{L}+/u

const entry = (id, title, themes = []) => ({
  id,
  kind: 'Note',
  title,
  text: 'Text of ' + title,
  source: '',
  tags: [],
  machine: '',
  themes,
  related: [],
  use: 'reference',
  apply: '',
  scope: '',
  design: 'amber',
  createdAt: '2026-11-01T00:00:00.000Z'
})
const scoped = (number, from, to) => ({
  id: '51000000-0000-4000-8000-00000000000' + number,
  from,
  to,
  kind: 'line',
  scope: true
})

// Shared is in two themes: wide is held to desk and laptop, narrow to laptop alone. Third is held to nothing.
const graphOf = () => ({
  ...newUniverse(),
  entries: [entry(ids.a, 'Shared', [ids.wide, ids.narrow]), entry(ids.b, 'Other'), entry(ids.c, 'Third one')],
  themes: [
    {id: ids.wide, title: 'Wide'},
    {id: ids.narrow, title: 'Narrow'},
    {id: ids.third, title: 'Third'}
  ],
  edges: [
    scoped(1, 'theme:' + ids.wide, 'machine:desk'),
    scoped(2, 'theme:' + ids.wide, 'machine:laptop'),
    scoped(3, 'machine:laptop', 'theme:' + ids.narrow),
    {id: ids.arrow, from: ids.b, to: ids.c, kind: 'arrow', label: 'feeds'},
    {id: ids.line, from: ids.b, to: ids.c, kind: 'line'}
  ]
})

// The lines over the real client. The storage is one sealed document in memory, and events holds, in their order,
// what was said, what was asked and each write.
async function world(graph = graphOf(), {answer = true, name} = {}) {
  const events = []
  const store = {
    versions: ['70000000-0000-4000-8000-000000000001'],
    row: null,
    fail: null,
    read: async () => ({scope, row: store.row}),
    async write({version, expected, ciphertext}) {
      if (store.fail) throw store.fail
      if (store.row.version !== expected) throw Object.assign(Error('stale'), {status: 409})
      store.row = {version, ciphertext}
      store.versions.push(version)
      events.push('write')
    }
  }
  const key = await universeKey(recovery, scope)
  store.row = {version: store.versions[0], ciphertext: await sealUniverseGraph(key, store.versions[0], graph)}
  const client = universeClient(store)
  await client.unlock(recovery)
  const lines = createMapLines({
    client,
    say: text => events.push('say: ' + text),
    ask: async text => {
      events.push('ask: ' + text)
      return answer
    },
    changed: () => events.push('changed'),
    name
  })
  const said = () => events.filter(event => event.startsWith('say: ')).map(event => event.slice(5))
  return {lines, store, events, said, document: () => openUniverseGraph(key, store.row)}
}

test('over the real client and a storage in memory: an entry in two themes drops one and moves to a third, each with one call and one version more', async () => {
  const graph = graphOf()
  graph.edges = graph.edges.filter(edge => !edge.scope)
  const {lines, store, events, document} = await world(graph)

  assert.equal(await lines.join({entry: ids.a, from: 'theme:' + ids.wide, to: null}), true)
  assert.equal(store.versions.length, 2)
  assert.deepEqual((await document()).entries[0].themes, [ids.narrow])

  assert.equal(await lines.join({entry: ids.a, from: 'theme:' + ids.narrow, to: 'theme:' + ids.third}), true)
  assert.equal(store.versions.length, 3)
  assert.deepEqual((await document()).entries[0].themes, [ids.third])
  assert.equal(events.filter(event => event === 'write').length, 2)
  assert.equal(events.filter(event => event === 'changed').length, 2)
  assert.equal(events.filter(event => event.startsWith('ask: ')).length, 0)
})

test('an end on nothing, a theme on a theme, a machine, System or Intelligence into a theme: allowed is false, the reason is said in words, and the document has the same version', async () => {
  const {lines, store, events, said} = await world()
  const theme = 'theme:' + ids.third
  assert.equal(lines.allowed(ids.a, null), false)
  assert.equal(lines.allowed('theme:' + ids.wide, theme), false)
  assert.equal(lines.allowed(ids.a, theme), true)
  const refused = [
    ['a line that ends on nothing', () => lines.add({from: ids.a, to: null})],
    ['a line of a theme and a theme', () => lines.add({from: 'theme:' + ids.wide, to: theme})],
    ['an end moved onto nothing', () => lines.move({edge: ids.line, end: 'to', to: null})],
    ['an end of a theme moved onto a theme', () => lines.move({edge: scoped(1).id, end: 'to', to: theme})],
    ['a machine into a theme', () => lines.join({entry: 'machine:desk', from: null, to: theme})],
    ['System into a theme', () => lines.join({entry: 'system', from: null, to: theme})],
    ['Intelligence into a theme', () => lines.join({entry: 'intelligence', from: null, to: theme})]
  ]
  for (const [name, drop] of refused) {
    const before = said().length
    assert.equal(await drop(), false, name)
    assert.equal(said().length, before + 1, name + ' is said once')
    assert.match(said().at(-1), words, name)
  }
  assert.deepEqual(store.versions, ['70000000-0000-4000-8000-000000000001'])
  assert.equal(events.includes('changed'), false)
})

test('an arrow whose end is moved keeps kind, label and direction', async () => {
  const {lines, store, document} = await world()
  assert.equal(await lines.move({edge: ids.arrow, end: 'to', to: ids.a}), true)
  assert.equal(store.versions.length, 2)
  const arrow = (await document()).edges.find(edge => edge.id === ids.arrow)
  assert.deepEqual(arrow, {id: ids.arrow, from: ids.b, to: ids.a, kind: 'arrow', label: 'feeds'})
})

test('the new effect is said before the write', async () => {
  const {lines, events, document} = await world()
  assert.equal(await lines.add({from: ids.b, to: 'machine:desk'}), true)
  assert.equal(events.length, 3)
  assert.match(events[0], /^say: .*Other.* desk\b/)
  assert.deepEqual(events.slice(1), ['write', 'changed'])
  const line = (await document()).edges.at(-1)
  assert.deepEqual([line.from, line.to, line.kind, line.scope], [ids.b, 'machine:desk', 'line', true])
})

test('a wider one names the machines and asks before anything is written: no leaves the document as it was, yes leaves no kept behind', async () => {
  const drop = {entry: ids.a, from: 'theme:' + ids.narrow, to: null}
  const no = await world(graphOf(), {answer: false})
  assert.equal(await no.lines.join(drop), false)
  assert.equal(no.events.length, 2)
  assert.match(no.events[0], /^say: .*Shared.* desk and laptop\b/)
  assert.match(no.events[1], /^ask: .*Shared.* desk\b/)
  assert.doesNotMatch(no.events[1], /laptop/)
  assert.deepEqual(no.store.versions, ['70000000-0000-4000-8000-000000000001'])
  assert.deepEqual(await no.document(), graphOf())

  const yes = await world()
  assert.equal(await yes.lines.join(drop), true)
  assert.match(yes.events[1], /^ask: /)
  assert.deepEqual(yes.events.slice(2), ['write', 'write', 'changed'])
  const shared = (await yes.document()).entries[0]
  assert.deepEqual(shared.themes, [ids.wide])
  assert.equal('kept' in shared, false)
})

test('a write that fails gives false and one line of words', async () => {
  const {lines, store, events, said, document} = await world()
  store.fail = Error('Universe could not be saved.\n    at write (store.js:1:1)')
  assert.equal(await lines.remove(ids.line), false)
  assert.equal(said().length, 2)
  assert.equal(said()[1], 'Universe could not be saved.')
  assert.equal(events.includes('changed'), false)
  assert.equal((await document()).edges.length, 5)
})

test('a machine is named in say and ask by name(id), and by its ID where no name is handed in', async () => {
  const drop = {entry: ids.a, from: 'theme:' + ids.narrow, to: null}
  const named = await world(graphOf(), {answer: false, name: id => ({desk: 'Studio Mac', laptop: 'Air'})[id]})
  assert.equal(await named.lines.join(drop), false)
  assert.match(named.events[0], /^say: .*Shared.* on Studio Mac and Air\./)
  assert.match(named.events[1], /^ask: .*Shared.* also on Studio Mac\./)
  assert.doesNotMatch(named.events.join(' '), /desk|laptop/)

  const plain = await world(graphOf(), {answer: false})
  assert.equal(await plain.lines.join(drop), false)
  assert.match(plain.events[0], /^say: .* on desk and laptop\./)
  assert.match(plain.events[1], /^ask: .* also on desk\./)
})
