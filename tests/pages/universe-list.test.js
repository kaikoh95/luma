// Contract 5.21, THE PAGE: Universes opens on the map. The dialogs and the loading state are the real files. The
// door, the shell, the graphs and the page of one graph are doubles that record what they are asked.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'

const double = source => 'data:text/javascript,' + encodeURIComponent(source)
const served = {
  'universe-page.js': double(
    'export const mountUniverse = (host, given) => globalThis.universePage(host, given); export const styles = []'
  ),
  'universe-map.js': double('export function createUniverseMap() {}; export const styles = []'),
  'universe-dialog.js': double('export function createUniverseDialogs() {}')
}
registerHooks({
  resolve: (specifier, context, next) => next(served[specifier.split('/').at(-1)] ?? specifier, context)
})
const {mount} = await import('../../web/universe-list.js')
// Loaded once here, so that a later import of the list ends within a flush.
for (const name of Object.keys(served)) await import('../../web/' + name)

const idOf = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000'
const ALL = {view: true, edit: true, remove: true, disconnect: false}
const universe = (n, more = {}) => ({
  id: idOf(n),
  short: String(n).padStart(8, '0'),
  name: 'Universe ' + n,
  origin: 'local',
  place: 'Local on Studio Mac',
  state: 'open',
  entries: 3,
  first: false,
  version: 'v1',
  problems: 0,
  can: ALL,
  ...more
})
const many = count => Array.from({length: count}, (_, n) => universe(n))
const linkedOne = (n, more = {}) =>
  universe(n, {origin: 'linked', place: 'Synced', can: {...ALL, disconnect: true}, ...more})

// The page in a document, over a door that answers knowledge.list as Contract 5.21 says.
async function mounted({
  universes = many(3),
  linked = {state: 'none', until: null},
  lessons = null,
  found = null,
  go = null,
  chosen = null,
  opened = {},
  hold = false
} = {}) {
  const document = fakeDocument(),
    clock = scripted({at: 0}),
    calls = [],
    did = [],
    opens = [],
    pages = [],
    writes = [],
    toasts = [],
    entered = [],
    state = {dirty: false, release: null}
  globalThis.window = {}
  loadModal(document, globalThis.window)
  const engine = {
    async call(entry, input) {
      calls.push([entry, input])
      if (entry === 'knowledge.list') {
        const word = (input.query ?? '').toLowerCase()
        const fits = universes.filter(one => !word || one.name.toLowerCase().includes(word) || one.id.startsWith(word))
        const from = input.cursor ? Number(input.cursor.slice(3)) : 0,
          to = from + input.limit
        return structuredClone({
          items: fits.slice(from, to),
          cursor: to < fits.length ? 'p1.' + to : null,
          total: fits.length,
          linked
        })
      }
      if (entry === 'knowledge.lessons' && lessons) return structuredClone({items: lessons, cursor: null})
      if (entry === 'references.resolve' && found) return structuredClone(found)
      throw Object.assign(Error('not_found'), {code: 'not_found', status: 404})
    }
  }
  const SHELL = {
    universe: {id: () => chosen, refresh: async () => {}, all: () => universes, enter: async one => entered.push(one)},
    surface: 'app',
    engine,
    today: async (op, data) => (did.push([op, data]), {ok: true}),
    state: () => ({}),
    go() {},
    toast: (text, warn) => toasts.push([text, warn]),
    modal(element) {
      document.body.append(element)
      return () => element.remove()
    },
    scope: () => 'account-1',
    online: () => true
  }
  const graphOf = origin => ({
    client: {
      unlocked: () => true,
      removeUniverse: async id => void writes.push(['removeUniverse', id]),
      restoreUniverse: async (id, at) => (writes.push(['restoreUniverse', id, at]), {id, further: false}),
      removed: async () =>
        writes.filter(one => one[0] === 'removeUniverse').map(([, id]) => ({id, name: 'Kept name', at: '2026-12-01'}))
    },
    runtime: {remove: async () => void writes.push(['runtime.remove', origin])},
    ...opened[origin]
  })
  const graphs = {
    async open(origin) {
      opens.push(origin)
      if (hold) await new Promise(done => (state.release = done))
      return graphOf(origin)
    }
  }
  globalThis.universePage = (stage, given) => {
    const page = {given, did: []}
    pages.push(page)
    const marker = document.createElement('div')
    marker.className = 'graph-page'
    stage.append(marker, given.below)
    return {
      update: () => page.did.push('update'),
      park: () => page.did.push('park'),
      dispose: () => page.did.push('dispose'),
      dirty: () => state.dirty
    }
  }
  const host = document.createElement('div')
  document.body.append(host)
  const seed = {go, graphs}
  const shown = mount(host, SHELL, seed, {clock, document})
  const all = () => document.body.all()
  const one = name => all().find(node => node.className.split(' ').includes(name))
  await flush()
  const buttons = within => within.all().filter(node => node.tag === 'button' && !node.hidden)
  const button = (within, text) => buttons(within).find(node => node.textContent === text)
  return {
    document,
    host,
    seed,
    calls,
    did,
    opens,
    pages,
    writes,
    toasts,
    entered,
    state,
    shown,
    one,
    button,
    words: within => buttons(within).map(node => node.textContent),
    shells: () => all().filter(node => node.className.split(' ').includes('luma-skeleton')),
    lists: () => calls.filter(([entry]) => entry === 'knowledge.list').map(([, input]) => input),
    sheet: () => one('universe-list-sheet'),
    note: () => one('universe-list-note')?.textContent ?? '',
    // The label chose another one, and the page of one graph asked the list for it.
    async choose(id) {
      shown.update({}, {go: {universe: id, entry: null}, graphs})
      await flush()
    },
    async press(within, text) {
      button(within, text).click()
      await flush()
    }
  }
}

test('it opens on the Universe that the window works in, else on the default one', async () => {
  const page = await mounted({universes: many(60), chosen: idOf(55)})
  assert.deepEqual(page.lists(), [
    {query: null, cursor: null, limit: 50},
    {query: null, cursor: 'p1.50', limit: 50}
  ])
  assert.deepEqual(page.opens, ['local'])
  const {given} = page.pages[0]
  assert.deepEqual([given.universe, given.mode], [idOf(55), 'edit'])
  assert.deepEqual([given.tools.map.name, given.tools.dialogs.name], ['createUniverseMap', 'createUniverseDialogs'])
  page.shown.dispose()

  const other = await mounted({universes: [universe(0), universe(1, {default: true})], chosen: idOf(9)})
  assert.equal(other.pages[0].given.universe, idOf(1))
})

test('a person with no Universe gets the map of the own one, and nothing is written', async () => {
  const page = await mounted({universes: []})
  assert.deepEqual([...new Set(page.opens)], ['local'])
  assert.deepEqual([page.pages[0].given.universe, page.pages[0].given.mode], [null, 'edit'])
  assert.deepEqual(page.writes, [])
  assert.deepEqual(page.did, [])
})

test('what cannot be written is shown and not changed, and an open editor with unsaved text stays', async () => {
  const page = await mounted({
    universes: [universe(0), linkedOne(1, {state: 'offline', can: {view: true, edit: false, remove: false}})]
  })
  await page.choose(idOf(1))
  assert.equal(page.pages[1].given.mode, 'view')
  assert.equal(page.pages[1].given.onDelete, null)
  page.state.dirty = true
  await page.choose(idOf(0))
  page.shown.park()
  assert.equal(page.pages.length, 2)
  assert.deepEqual(page.pages[1].did, [])
  assert.equal(page.toasts.length, 1)
})

test('Delete says what is put away, Restore brings it back, and Disconnect is another action with other words', async () => {
  const holds = {notes: 12, chats: 4, goals: 0, schedules: 1, workflows: 3}
  const page = await mounted({
    universes: [universe(0, {name: 'Garden', holds, entries: 20}), linkedOne(1, {name: 'Shared'})],
    linked: {state: 'open', until: null},
    // The linked graph holds no deleted one.
    opened: {
      linked: {
        client: {
          unlocked: () => true,
          removeUniverse: async () => {},
          restoreUniverse: async () => {},
          removed: async () => []
        },
        runtime: {remove: async () => void page.writes.push(['runtime.remove', 'linked'])}
      }
    }
  })
  page.pages[0].given.onDelete(null)
  await flush()
  assert.equal(page.sheet().querySelector('h2').textContent, 'Delete “Garden”?')
  assert.match(
    page.sheet().textContent,
    /Garden holds 12 notes, 4 chats, 1 schedule, 3 workflows and 20 entries\. They are put away with it\. Its schedule stops\./
  )
  assert.deepEqual(page.writes, [])
  await page.press(page.sheet(), 'Delete')
  assert.deepEqual(page.writes, [['removeUniverse', idOf(0)]])
  assert.equal(page.sheet(), undefined)
  assert.match(page.note(), /^Deleted “Garden”\./)

  await page.press(page.one('universe-list-foot'), 'Deleted Universes')
  assert.doesNotMatch(page.sheet().textContent, /00000000/)
  await page.press(page.sheet(), 'Restore')
  assert.deepEqual(page.writes.at(-1), ['restoreUniverse', idOf(0), '2026-12-01'])

  // Disconnect asks in its own words and calls today's removal of the enrolment. Nothing is deleted.
  await page.choose(idOf(1))
  page.pages.at(-1).given.onDisconnect(null)
  assert.equal(page.sheet().querySelector('h2').textContent, 'Disconnect “Shared”?')
  assert.match(page.sheet().textContent, /Nothing is deleted/)
  assert.equal(page.button(page.sheet(), 'Delete'), undefined)
  const before = page.writes.length
  await page.press(page.sheet(), 'Disconnect')
  assert.deepEqual(page.writes.slice(before), [['runtime.remove', 'linked']])
  assert.match(page.note(), /^Disconnected\./)
})

test('a Universe in which something runs is not deleted, and Open goes to what runs', async () => {
  const page = await mounted({universes: [universe(0, {now: {running: 1, waiting: 0, chat: 'chat_1'}})]})
  page.pages[0].given.onDelete(null)
  await flush()
  assert.match(page.sheet().textContent, /Something is running there/)
  assert.equal(page.button(page.sheet(), 'Delete'), undefined)
  assert.ok(page.button(page.sheet(), 'Close'))
  assert.deepEqual(page.writes, [])
})

test('a link with the full ID, one with a short one, and a short one that fits two, which asks which', async () => {
  const E = 'eeeeeeee-0000-4000-8000-000000000001'
  const full = await mounted({universes: many(5), go: {universe: idOf(3), entry: E}})
  assert.equal(full.pages[0].given.universe, idOf(3))
  assert.equal(full.pages[0].given.entry, E)
  assert.equal(full.pages[0].given.mode, 'edit')

  const short = await mounted({universes: many(5), go: {universe: '00000004', entry: null}})
  assert.equal(short.pages[0].given.universe, idOf(4))

  const twins = [
    universe(1, {id: 'abcd1234-1000-4000-8000-000000000000', short: 'abcd1234-1', name: 'Garden'}),
    universe(2, {id: 'abcd1234-2000-4000-8000-000000000000', short: 'abcd1234-2', name: 'Garden'})
  ]
  const two = await mounted({universes: twins, go: {universe: 'abcd1234', entry: E}})
  // The first Universe stands behind the question, and the choice names each by the short ID of the strip.
  assert.equal(two.pages[0].given.universe, twins[0].id)
  assert.deepEqual(two.words(two.sheet()).slice(1, 3), [
    'Garden · abcd1234-1Local on Studio Mac',
    'Garden · abcd1234-2Local on Studio Mac'
  ])
  two.sheet().querySelectorAll('.universe-list-which')[1].click()
  await flush()
  assert.equal(two.pages[1].given.universe, twins[1].id)
  assert.equal(two.pages[1].given.entry, E)

  // An entry alone: the resolver says which Universe holds it.
  const entry = await mounted({
    universes: many(5),
    go: {universe: null, entry: E},
    found: {state: 'ok', item: {reference: {kind: 'universe-entry', id: E, universe: idOf(2)}}, candidates: []}
  })
  assert.equal(entry.pages[0].given.universe, idOf(2))

  const gone = await mounted({universes: many(5), go: {universe: 'ffffffff', entry: null}})
  assert.equal(gone.pages[0].given.universe, idOf(0))
  assert.equal(gone.note(), 'This Universe is not available here.')
})

test('a lesson that waits for a destination shows its choice, its reason and Undo', async () => {
  const value = {run: 'run-1', origin: null, universe: null, entry: null, previous: null, evidence: null, code: null}
  const page = await mounted({
    universes: many(3),
    lessons: [
      {
        ...value,
        event: 'les_2',
        state: 'filed',
        action: 'Added',
        at: 1000,
        until: null,
        title: 'Prune in March',
        apply: 'relevant'
      },
      {
        ...value,
        event: 'les_3',
        state: 'filed',
        action: 'Updated',
        at: 1000,
        until: null,
        title: 'Old',
        code: 'source_gone',
        apply: 'named'
      },
      {...value, event: 'les_4', state: 'undone', action: 'Added', at: 1000, until: null, title: 'Away', apply: null}
    ]
  })
  const cards = page.one('universe-list-lessons').querySelectorAll('.universe-list-lesson')
  assert.deepEqual(
    cards.map(card => card.dataset.event),
    ['les_2', 'les_3']
  )
  const filed = page.one('universe-list-lessons').querySelectorAll('.universe-list-lesson')
  assert.match(filed[0].textContent, /Added by Luma/)
  assert.match(filed[0].textContent, /Prune in March/)
  assert.match(filed[1].textContent, /Updated by Luma/)
  assert.match(filed[1].textContent, /The source is gone/)
  await page.press(filed[0], 'Undo')
  assert.deepEqual(page.did.at(-1), ['universe', {op: 'lesson-undo', event: 'les_2'}])
})

test('a park and an update keep the open graph, and dispose ends it', async () => {
  const page = await mounted()
  page.shown.park()
  page.shown.update({}, page.seed)
  await flush()
  assert.deepEqual(page.pages[0].did, ['park', 'update'])
  page.shown.dispose()
  assert.deepEqual(page.pages[0].did, ['park', 'update', 'dispose'])
  assert.equal(page.host.childNodes.length, 0)
})

test('Create Universe writes one with the chosen name and machines into the local graph, and opens it', async () => {
  await import('../../web/universe-new.js')
  const root = {entries: [], universes: []}
  const page = await mounted({
    universes: [],
    opened: {
      local: {
        client: {
          unlocked: () => true,
          universes: async () => [{id: 'first', name: '', first: true, default: true, colour: 'sea', entries: []}],
          change: async update => update(root)
        },
        devices: () => [
          {id: 'studio', name: 'Studio Mac'},
          {id: 'laptop', name: 'Laptop'}
        ]
      }
    }
  })
  page.pages[0].given.onCreate(null)
  await flush()
  const sheet = page.sheet()
  const input = label => sheet.all().find(node => node.getAttribute?.('aria-label') === label)
  const name = input('Name of the new Universe'),
    laptop = input('Laptop')
  assert.equal(name.value, 'My Second Workspace')
  assert.ok(sheet.textContent.includes('Your current Universe is called Personal'))
  name.value = 'Project X'
  laptop.checked = false
  sheet
    .all()
    .find(node => node.tag === 'form')
    .dispatch('submit')
  await flush()
  assert.deepEqual(
    root.universes.map(one => [one.name, one.members, one.entries]),
    [['Project X', ['studio'], []]]
  )
  assert.equal(page.pages.at(-1).given.universe, root.universes[0].id)
  // And it is the one that the window works in.
  assert.deepEqual(page.entered, [{id: root.universes[0].id, name: 'Project X', colour: root.universes[0].colour}])
})
