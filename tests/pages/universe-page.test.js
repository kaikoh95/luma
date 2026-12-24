// Contract 5.21, THE PAGE: the Universe page in parts. The page, its dialogs and its settings are the real files.
// The map, the dialogs, the editor of a note, the client of a graph and the document are doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {fakeDocument, flush} from './dom.js'

const double = source => 'data:text/javascript,' + encodeURIComponent(source)
const served = {
  'icons.js': double('export default new Proxy({}, {get: () => ""})'),
  'note-rich.js': double('export const notePreview = async (host, text) => { host.textContent = text }'),
  // A text field that holds the text it was given.
  'note-editor.js': double(`export function noteEditor(host, options) {
    const field = document.createElement('textarea')
    field.value = options.text
    host.append(field)
    return {busy: false, get value() { return field.value }, dispose() {}}
  }`),
  'universe-client.js': double(`export const newUniverse = () => ({schema: 1, entries: [], themes: [], machines: [],
    proposals: [], reviewed: [], garbage: [], settings: {learning: true, provider: '', model: '', effort: ''}})
  export const planetDesigns = ['amber']
  export const universeName = (text, limit = 120) => String(text || '').trim().slice(0, limit)
  export const universeReferences = () => []
  export const universeClient = () => {}, universeHttp = () => {}, universeRelay = () => {}`)
}
registerHooks({
  resolve: (specifier, context, next) => next(served[specifier.split('/').at(-1)] ?? specifier, context)
})

let windowListeners
globalThis.maps = []
globalThis.Option = class {
  constructor(label, value) {
    const option = document.createElement('option')
    option.textContent = label
    option.value = value
    return option
  }
}
globalThis.location = {search: '', href: 'https://luma.test/universes'}
globalThis.window = {
  addEventListener: (type, run) => (windowListeners[type] ??= new Set()).add(run),
  removeEventListener: (type, run) => windowListeners[type]?.delete(run),
  history: {state: null, replaceState() {}},
  LumaModal: {header: (element, title) => element.append(Object.assign(document.createElement('h2'), {own: title}))}
}

const {mountUniverse} = await import('../../web/universe-page.js')

const E1 = '11111111-1111-4111-8111-111111111111'
const E2 = '22222222-2222-4222-8222-222222222222'
const T1 = '33333333-3333-4333-8333-333333333333'
const U2 = '44444444-4444-4444-8444-444444444444'
const entry = (id, title, more = {}) => ({
  id,
  title,
  kind: 'Note',
  text: 'Text of ' + title,
  source: '',
  tags: [],
  machine: '',
  themes: [],
  related: [],
  use: 'reference',
  apply: 'mention',
  scope: '',
  ...more
})
const graphOf = (more = {}) => ({
  schema: 1,
  name: 'Garden',
  entries: [entry(E1, 'Roses', {themes: [T1]}), entry(E2, 'Tulips')],
  themes: [{id: T1, title: 'Flowers'}],
  edges: [{id: 'edge_1', from: E1, to: E2, kind: 'line'}],
  layout: {},
  sizes: {},
  machines: [],
  proposals: [],
  reviewed: [],
  garbage: [],
  settings: {learning: true, provider: '', model: '', effort: ''},
  ...more
})

// The client of a graph: it answers from one object in memory and names each write it was asked for.
function clientOf(graph, {unlocked = true, status = async () => ({exists: true})} = {}) {
  const held = {graph, writes: [], scoped: []}
  const over = pick => ({
    unlocked: () => unlocked,
    status,
    unlockWithDataKey: async () => {},
    snapshot: async () => structuredClone(pick(held.graph)),
    async change(update) {
      held.writes.push('change')
      const next = structuredClone(held.graph)
      await update(pick(next))
      held.graph = next
    },
    add: async () => void held.writes.push('add'),
    edit: async () => void held.writes.push('edit'),
    clean: async () => void held.writes.push('clean'),
    original: async () => ({blob: new Blob([]), name: 'original', type: ''}),
    scoped(id) {
      held.scoped.push(id)
      return over(root => root.universes.find(space => space.id === id))
    }
  })
  return Object.assign(
    over(root => root),
    {held}
  )
}

function start() {
  globalThis.document = fakeDocument({markup: true})
  windowListeners = {}
  globalThis.maps.length = 0
  const host = document.createElement('div')
  document.body.append(host)
  return host
}
const opened = (client, more = {}) => ({
  client,
  runtime: undefined,
  identity: 'abcd1234',
  recordingKey: null,
  devices: () => [],
  deviceScope: () => '',
  references: () => [],
  mentionReferences: undefined,
  discover: null,
  classify: null,
  destination: null,
  ...more
})
const SHELL = {surface: 'app'}
// A map and dialogs that keep what the page handed them.
const tools = (seen = []) => ({
  map: options => {
    globalThis.maps.push({options})
    return {draw: graph => (options.graph = graph), dispose() {}}
  },
  dialogs: () => ({
    open: (kind, id) => seen.push([kind, id]),
    close: async () => true,
    dirty: () => false,
    dispose() {}
  })
})
const named = (host, name) => host.querySelectorAll('button').find(button => button.textContent.trim() === name)
const sheet = host => host.querySelector('dialog')

test('mode view: no action that writes, and a learning proposal can only be read', async () => {
  const host = start()
  const client = clientOf(
    graphOf({garbage: ['old-file'], proposals: [{id: 'p1', title: 'A lesson', text: 'Water in the morning'}]})
  )
  mountUniverse(host, {
    opened: opened(client, {
      devices: () => [{id: 'mac', name: 'Mac', platform: 'mac'}],
      deviceScope: () => 'scope'
    }),
    universe: null,
    mode: 'view',
    entry: null,
    SHELL,
    tools: tools()
  })
  await flush()
  assert.equal(globalThis.maps[0].options.mode, 'view')
  assert.equal(named(host, 'Add node'), undefined)
  assert.equal(named(host, 'Settings'), undefined)
  named(host.querySelector('.universe-proposals'), 'A lesson').click()
  assert.equal(sheet(host).getAttribute('aria-label'), 'A lesson')
  assert.equal(named(host, 'Review and edit'), undefined)
  assert.equal(named(host, 'Dismiss'), undefined)
  assert.deepEqual(client.held.writes, [])
})

test('the settings show until when a linked graph is open, Pause sync and Resume sync. Pause ends only linked access', async () => {
  const host = start()
  // 5 January 2027, 12:00 UTC. The page writes it in the words of the person's place, so no test compares them.
  const until = 1799150400000
  const asked = []
  let state = {expires: until}
  const runtime = {
    link: 'https://luma.test/workspace',
    status: async () => state,
    pause: async () => {
      asked.push('pause')
      state = {paused: true}
    },
    resume: async () => {
      asked.push('resume')
      state = {expires: until}
    }
  }
  const client = clientOf(graphOf())
  const local = clientOf(graphOf())
  mountUniverse(host, {
    opened: opened(client, {runtime, destination: async () => local}),
    universe: null,
    mode: 'edit',
    entry: null,
    SHELL,
    tools: tools()
  })
  await flush()
  named(host, 'Settings').click()
  await flush()
  const sync = () => host.querySelector('.universe-sync')
  assert.match(sync().textContent, /Linked access until \S/)
  assert.ok(named(sync(), 'Pause sync'))
  assert.equal(named(sync(), 'Resume sync'), undefined)

  named(sync(), 'Pause sync').click()
  await flush()
  assert.deepEqual(asked, ['pause'])
  assert.deepEqual(client.held.writes, [])
  assert.deepEqual(local.held.writes, [])
  assert.ok(sync().textContent.includes('Sync is paused.'))
  assert.equal(named(sync(), 'Pause sync'), undefined)

  named(sync(), 'Resume sync').click()
  await flush()
  assert.deepEqual(asked, ['pause', 'resume'])
  assert.match(sync().textContent, /Linked access until \S/)
})

test('the settings of a local graph show no sync', async () => {
  const runtime = {local: true, status: async () => ({expires: 1}), pause: async () => {}}
  const local = start()
  mountUniverse(local, {
    opened: opened(clientOf(graphOf()), {runtime}),
    universe: null,
    mode: 'edit',
    entry: null,
    tools: tools()
  })
  await flush()
  named(local, 'Settings').click()
  await flush()
  assert.equal(sheet(local).getAttribute('aria-label'), 'Universe settings')
  assert.equal(local.querySelector('.universe-sync'), null)
})

test('the offline page: a linked graph that cannot be reached names the linked workspace and loads again on focus', async () => {
  const host = start()
  let reach = false
  const client = clientOf(graphOf(), {
    unlocked: false,
    status: async () => {
      if (!reach) throw Error('offline')
      return {exists: false}
    }
  })
  mountUniverse(host, {
    opened: opened(client, {runtime: {link: 'https://luma.test/workspace'}}),
    universe: null,
    mode: 'edit',
    entry: null,
    SHELL,
    tools: tools()
  })
  await flush()
  const way = host.querySelector('[data-universe-portal]')
  assert.equal(way.getAttribute('href'), 'https://luma.test/workspace')
  assert.equal(host.querySelector('h2').textContent, 'Connect the linked Universe')
  assert.equal(globalThis.maps.length, 0)

  reach = true
  for (const run of windowListeners.focus) run()
  await flush()
  assert.equal(host.querySelector('[data-universe-portal]'), null)
  assert.deepEqual(client.held.writes, [])
})

test('the Universe that was named is the one that opens, and Back asks onClose', async () => {
  const host = start()
  const second = {...graphOf({name: 'Orchard', entries: [entry(E2, 'Pears')], themes: [], edges: []}), id: U2}
  const client = clientOf(graphOf({universes: [second]}))
  let closed = 0
  mountUniverse(host, {
    opened: opened(client, {runtime: {local: true}}),
    universe: U2,
    mode: 'edit',
    entry: null,
    SHELL,
    tools: tools(),
    onClose: () => closed++
  })
  await flush()
  assert.deepEqual(client.held.scoped, [U2])
  assert.deepEqual(
    globalThis.maps[0].options.graph.entries.map(row => row.title),
    ['Pears']
  )
  assert.equal(host.querySelector('.universe-name').textContent, 'Orchard · ' + U2.slice(0, 8))
  named(host, 'Back to Universes').click()
  assert.equal(closed, 1)
})

test('the page is drawn with the map and the dialogs that were handed in', async () => {
  const host = start()
  const client = clientOf(graphOf())
  const seen = {drawn: [], opened: [], closed: 0, disposed: []}
  const given = opened(client)
  const mount = mountUniverse(host, {
    opened: given,
    universe: null,
    mode: 'edit',
    entry: E1,
    SHELL,
    tools: {
      map: options => {
        seen.map = options
        return {draw: graph => seen.drawn.push(graph.name), dispose: () => seen.disposed.push('map')}
      },
      dialogs: options => {
        seen.dialogs = options
        return {
          open: (kind, id) => seen.opened.push([kind, id]),
          close: async () => !!++seen.closed,
          dispose: () => seen.disposed.push('dialogs')
        }
      }
    }
  })
  await flush()
  assert.deepEqual(seen.drawn, ['Garden'])
  assert.deepEqual(Object.keys(seen.map).sort(), [
    'ask',
    'changed',
    'client',
    'devices',
    'host',
    'mode',
    'open',
    'say',
    'universe'
  ])
  assert.ok(seen.map.host.isConnected)
  assert.deepEqual(Object.keys(seen.dialogs).sort(), [
    'SHELL',
    'changed',
    'closed',
    'mode',
    'opened',
    'say',
    'universe'
  ])
  assert.equal(seen.dialogs.opened, given)
  assert.deepEqual(seen.opened, [['entry', E1]])

  seen.map.open('theme', T1)
  seen.map.open('entry', E2)
  assert.deepEqual(seen.opened.slice(1), [
    ['theme', T1],
    ['entry', E2]
  ])
  assert.equal(sheet(host), null)
  seen.map.say('Roses now belongs to Flowers')
  assert.equal(host.querySelector('[role=status]').textContent, 'Roses now belongs to Flowers')

  mount.dispose()
  assert.deepEqual(seen.disposed, ['map', 'dialogs'])
})
