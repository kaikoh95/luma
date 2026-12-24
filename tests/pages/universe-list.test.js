// Contract 5.21, THE PAGE: Universes as a list. The list, the search field and the loading state are the real
// files. The door, the shell, the graphs and the page of one graph are doubles that record what they are asked.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

const double = source => 'data:text/javascript,' + encodeURIComponent(source)
const served = {
  'universe-page.js': double('export const mountUniverse = (host, given) => globalThis.universePage(host, given)'),
  'universe-map.js': double('export function createUniverseMap() {}'),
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
  version: 'v1',
  problems: 0,
  can: ALL,
  ...more
})
const many = count => Array.from({length: count}, (_, n) => universe(n))
const linkedOne = (n, more = {}) =>
  universe(n, {origin: 'linked', place: 'Synced', can: {...ALL, disconnect: true}, ...more})

const ROW = 64,
  VIEW = 640,
  OVERSCAN = 8
// Never more than in view + 2 * overscan + 2 (Contract 5.2).
const BOUND = Math.ceil(VIEW / ROW) + 1 + 2 * OVERSCAN + 2

function storageOf() {
  const kept = new Map()
  return {getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value)}
}

// The page in a document, over a door that answers knowledge.list as Contract 5.21 says.
async function mounted({
  universes = many(3),
  linked = {state: 'none', until: null},
  lessons = null,
  found = null,
  go = null,
  storage = storageOf(),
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
    state = {dirty: false, release: null}
  document.box = node => (node.className === 'luma-row' ? {height: ROW} : {})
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
    stage.append(marker)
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
  const shown = mount(host, SHELL, seed, {clock, document, storage})
  const all = () => document.body.all()
  const one = name => all().find(node => node.className.split(' ').includes(name))
  // The list gets its height once it stands in the page.
  const sized = async () => {
    await flush()
    const scroller = one('luma-list')
    if (scroller && !scroller.clientHeight) {
      scroller.clientHeight = VIEW
      scroller.scrollTop = 0
      scroller.dispatch('scroll')
      await flush()
    }
  }
  const beforeFirst = {shells: all().filter(node => node.className.split(' ').includes('loading-shell'))}
  await sized()
  const rows = () => all().filter(node => node.className === 'luma-row')
  const row = n => rows().find(node => node.dataset.key === idOf(n))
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
    state,
    shown,
    storage,
    beforeFirst,
    one,
    rows,
    row,
    button,
    sized,
    words: within => buttons(within).map(node => node.textContent),
    shells: () => all().filter(node => node.className.split(' ').includes('loading-shell')),
    lists: () => calls.filter(([entry]) => entry === 'knowledge.list').map(([, input]) => input),
    sheet: () => one('universe-list-sheet'),
    note: () => one('universe-list-note')?.textContent ?? '',
    kept: () => JSON.parse(storage.getItem('luma.universes.account-1')),
    async scroll(top) {
      const scroller = one('luma-list')
      scroller.scrollTop = top
      scroller.dispatch('scroll')
      await flush()
    },
    async press(within, text) {
      button(within, text).click()
      await sized()
    },
    async back() {
      pages.at(-1).given.onClose()
      await sized()
    }
  }
}

test('500 Universes: bounded rows, pages on demand, and no graph is read for a closed section', async () => {
  const page = await mounted({universes: many(500)})
  assert.deepEqual(page.lists(), [{query: null, cursor: null, limit: 50}])
  assert.ok(page.rows().length > 0 && page.rows().length <= BOUND)
  assert.equal(page.row(0).querySelector('.universe-list-name').textContent, 'Universe 0')
  assert.equal(page.row(0).querySelector('.universe-list-short').textContent, '00000000')

  await page.scroll(45 * ROW)
  assert.deepEqual(page.lists()[1], {query: null, cursor: 'p1.50', limit: 50})
  assert.equal(page.lists().length, 2)
  assert.ok(page.rows().length <= BOUND)
  assert.deepEqual(page.opens, [])
  assert.deepEqual(page.pages, [])
})

test('one shell in the form of the list, then one in the form of the canvas, and never two', async () => {
  const page = await mounted({hold: true})
  // It opens on the list: one loading state like the list, and then the rows.
  assert.equal(page.beforeFirst.shells.length, 1)
  assert.equal(page.beforeFirst.shells[0].getAttribute('aria-label'), 'Loading Universes')
  assert.equal(page.beforeFirst.shells[0].classList.contains('universe-list-canvas'), false)
  assert.equal(page.shells().length, 0)
  assert.equal(page.rows().length, 3)
  assert.deepEqual(page.pages, [])

  await page.press(page.row(1), 'View')
  assert.equal(page.shells().length, 1)
  assert.equal(page.shells()[0].getAttribute('aria-label'), 'Loading Universe')
  assert.ok(page.shells()[0].classList.contains('universe-list-canvas'))
  assert.equal(page.rows().length, 0)
  page.state.release()
  await flush()
  assert.equal(page.shells().length, 0)
  assert.ok(page.one('graph-page'))

  // A link that opens a graph: the one shell that stands is taken over, and no second one is drawn.
  const link = await mounted({hold: true, go: {universe: idOf(2), entry: null}})
  assert.equal(link.shells().length, 1)
  assert.equal(link.shells()[0], link.beforeFirst.shells[0])
  assert.equal(link.shells()[0].getAttribute('aria-label'), 'Loading Universe')
  link.state.release()
  await flush()
  assert.equal(link.shells().length, 0)
  assert.ok(link.one('graph-page'))
})

test('owner, a surface without the right, and a locked one: only the actions that can say yes. View changes nothing by mouse, touch or key', async () => {
  const page = await mounted({
    universes: [
      universe(0),
      universe(1, {can: {view: true, edit: false, remove: false, disconnect: false}}),
      linkedOne(2, {
        state: 'locked',
        name: null,
        entries: null,
        can: {view: false, edit: false, remove: false, disconnect: true}
      })
    ],
    linked: {state: 'locked', until: null}
  })
  assert.deepEqual(page.words(page.row(0)), ['View', 'Edit', 'Delete'])
  assert.deepEqual(page.words(page.row(1)), ['View'])
  assert.deepEqual(page.words(page.row(2)), ['Unlock', 'Disconnect'])
  assert.equal(page.row(2).querySelector('.universe-list-name').textContent, 'Linked Universe')
  assert.equal(page.button(page.row(0), 'View').getAttribute('aria-label'), 'View · Universe 0 · 00000000')

  // A touch or a press of the pointer on a row opens nothing.
  page.row(1).dispatch('pointerdown')
  page.row(1).dispatch('touchstart')
  await flush()
  assert.deepEqual(page.opens, [])

  await page.press(page.row(1), 'View')
  assert.equal(page.pages[0].given.mode, 'view')
  assert.equal(page.pages[0].given.universe, idOf(1))
  await page.back()

  // Enter on a row is View, and on one that cannot be viewed it is nothing.
  page.one('universe-list-rows').dispatch('keydown', {key: 'Enter', target: page.row(2)})
  await flush()
  assert.equal(page.pages.length, 1)
  page.one('universe-list-rows').dispatch('keydown', {key: 'Enter', target: page.row(0)})
  await flush()
  assert.equal(page.pages[1].given.mode, 'view')
  assert.deepEqual(page.writes, [])
  assert.deepEqual(page.did, [])
})

test('Delete names the Universe and its short ID, Restore brings it back and says so where it comes back as a further one, and Disconnect is another action with other words', async () => {
  const further = idOf(99)
  const page = await mounted({
    universes: [universe(0, {name: 'Garden'}), linkedOne(1, {name: 'Shared'})],
    linked: {state: 'open', until: null}
  })
  await page.press(page.row(0), 'Delete')
  assert.equal(page.sheet().querySelector('h2').textContent, 'Delete “Garden · 00000000”?')
  assert.deepEqual(page.writes, [])
  await page.press(page.sheet(), 'Delete')
  assert.deepEqual(page.writes, [['removeUniverse', idOf(0)]])
  assert.deepEqual(page.opens, ['local'])
  assert.equal(page.sheet(), undefined)
  assert.match(page.note(), /^Deleted “Garden · 00000000”\./)

  await page.press(page.one('universe-list-note'), 'Restore')
  assert.deepEqual(page.writes.at(-1), ['restoreUniverse', idOf(0), '2026-12-01'])
  assert.equal(page.note(), 'Restored “Garden”.')

  // Where the first Universe has entries of its own, it comes back as one more, and the page says so.
  const second = await mounted({
    universes: [universe(0, {name: 'Garden'})],
    opened: {
      local: {
        client: {
          unlocked: () => true,
          removeUniverse: async () => {},
          restoreUniverse: async () => ({id: further, further: true}),
          removed: async () => [{id: idOf(0), name: 'Garden', at: '2026-12-02'}]
        }
      }
    }
  })
  await second.press(second.one('universe-list-foot'), 'Deleted Universes')
  await second.press(second.sheet(), 'Restore')
  assert.match(second.note(), /^Restored “Garden” as a further Universe, 00000099/)

  // Disconnect asks in its own words and calls today's removal of the enrolment. Nothing is deleted.
  await page.press(page.row(1), 'Disconnect')
  assert.equal(page.sheet().querySelector('h2').textContent, 'Disconnect “Shared · 00000001”?')
  assert.match(page.sheet().textContent, /Nothing is deleted/)
  assert.equal(page.button(page.sheet(), 'Delete'), undefined)
  const before = page.writes.length
  await page.press(page.sheet(), 'Disconnect')
  assert.deepEqual(page.writes.slice(before), [['runtime.remove', 'linked']])
  assert.match(page.note(), /^Disconnected\./)
})

test('reload and back: the same place and the same open section', async () => {
  const storage = storageOf()
  const page = await mounted({universes: many(200), storage})
  await page.scroll(10 * ROW + 20)
  await page.press(page.row(12), 'View')
  assert.deepEqual(page.kept().open, {
    id: idOf(12),
    origin: 'local',
    name: 'Universe 12',
    short: '00000012',
    mode: 'view',
    entry: null
  })
  assert.deepEqual({key: page.kept().place.key, offset: page.kept().place.offset}, {key: idOf(10), offset: 20})

  // Back: the same rows at the same place, and the row that was open carries the mark.
  await page.back()
  assert.deepEqual(page.pages[0].did, ['dispose'])
  assert.equal(page.row(12).querySelector('.universe-list-row').getAttribute('aria-current'), 'true')
  assert.equal(page.row(11).querySelector('.universe-list-row').getAttribute('aria-current'), null)
  page.shown.park()
  assert.deepEqual({key: page.kept().place.key, offset: page.kept().place.offset}, {key: idOf(10), offset: 20})
  assert.equal(page.kept().open, null)

  // A reload with a section open: that graph opens again, in its mode, and the list is not asked first.
  await page.press(page.row(12), 'Edit')
  const again = await mounted({universes: many(200), storage})
  assert.equal(again.pages[0].given.universe, idOf(12))
  assert.equal(again.pages[0].given.mode, 'edit')
  assert.deepEqual(again.lists(), [])
  await again.back()
  again.shown.park()
  assert.deepEqual({key: again.kept().place.key, offset: again.kept().place.offset}, {key: idOf(10), offset: 20})

  // An editor with unsaved text keeps the page open, and a park leaves it as it stands.
  const dirty = await mounted()
  await dirty.press(dirty.row(0), 'Edit')
  dirty.state.dirty = true
  await dirty.back()
  dirty.shown.park()
  assert.deepEqual(dirty.pages[0].did, [])
  assert.equal(dirty.toasts.length, 1)
})

test('a link with the full ID, one with a short one, and a short one that fits two, which asks which', async () => {
  const E = 'eeeeeeee-0000-4000-8000-000000000001'
  const full = await mounted({universes: many(5), go: {universe: idOf(3), entry: E}})
  assert.equal(full.pages[0].given.universe, idOf(3))
  assert.equal(full.pages[0].given.entry, E)
  assert.equal(full.pages[0].given.mode, 'view')

  const short = await mounted({universes: many(5), go: {universe: '00000004', entry: null}})
  assert.equal(short.pages[0].given.universe, idOf(4))

  const twins = [
    universe(1, {id: 'abcd1234-1000-4000-8000-000000000000', short: 'abcd1234-1', name: 'Garden'}),
    universe(2, {id: 'abcd1234-2000-4000-8000-000000000000', short: 'abcd1234-2', name: 'Garden'})
  ]
  const two = await mounted({universes: twins, go: {universe: 'abcd1234', entry: E}})
  assert.deepEqual(two.pages, [])
  assert.deepEqual(two.opens, [])
  // The choice names each Universe by the short ID that its row shows.
  assert.deepEqual(two.words(two.sheet()).slice(0, 2), [
    'Garden · abcd1234-1Local on Studio Mac',
    'Garden · abcd1234-2Local on Studio Mac'
  ])
  assert.deepEqual(
    two.rows().map(node => node.querySelector('.universe-list-short').textContent),
    ['abcd1234-1', 'abcd1234-2']
  )
  two.sheet().querySelectorAll('.universe-list-which')[1].click()
  await flush()
  assert.equal(two.pages[0].given.universe, twins[1].id)
  assert.equal(two.pages[0].given.entry, E)

  // An entry alone: the resolver says which Universe holds it.
  const entry = await mounted({
    universes: many(5),
    go: {universe: null, entry: E},
    found: {state: 'ok', item: {reference: {kind: 'universe-entry', id: E, universe: idOf(2)}}, candidates: []}
  })
  assert.equal(entry.pages[0].given.universe, idOf(2))

  const gone = await mounted({universes: many(5), go: {universe: 'ffffffff', entry: null}})
  assert.deepEqual(gone.pages, [])
  assert.equal(gone.note(), 'This Universe is not available here.')
  assert.equal(gone.rows().length, 5)
})

test('no local and no linked graph: connect, unlock or recover, by what is the case. A lesson that waits for a destination shows its choice, its reason and Undo', async () => {
  const none = await mounted({universes: [], linked: {state: 'none', until: null}})
  assert.deepEqual(none.words(none.one('universe-list-none')), ['Connect'])
  assert.deepEqual(none.opens, [])
  await none.press(none.one('universe-list-none'), 'Connect')
  assert.deepEqual(none.opens, ['linked'])
  assert.equal(none.pages[0].given.mode, 'view')
  const locked = await mounted({universes: [], linked: {state: 'locked', until: null}})
  assert.deepEqual(locked.words(locked.one('universe-list-none')), ['Unlock'])
  const expired = await mounted({universes: [], linked: {state: 'expired', until: null}})
  assert.deepEqual(expired.words(expired.one('universe-list-none')), ['Recover'])

  const value = {run: 'run-1', origin: null, universe: null, entry: null, previous: null, evidence: null, code: null}
  const page = await mounted({
    lessons: [
      {...value, event: 'les_1', state: 'pending', action: null, at: 1000, until: 2000, title: null, apply: null},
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
        apply: 'mention'
      },
      {...value, event: 'les_4', state: 'undone', action: 'Added', at: 1000, until: null, title: 'Away', apply: null}
    ]
  })
  const cards = page.one('universe-list-lessons').querySelectorAll('.universe-list-lesson')
  assert.deepEqual(
    cards.map(card => card.dataset.event),
    ['les_1', 'les_2', 'les_3']
  )
  // The one that waits: its reason and its choice. The learner undoes a filed one alone.
  assert.match(cards[0].textContent, /More than one Universe could keep it/)
  assert.deepEqual(page.words(cards[0]), ['Choose a Universe'])
  assert.deepEqual(page.words(page.row(1)), ['View', 'Edit', 'Delete'])
  await page.press(cards[0], 'Choose a Universe')
  assert.deepEqual(page.words(page.row(1)), ['Keep the lesson here', 'View', 'Edit', 'Delete'])
  await page.press(page.row(1), 'Keep the lesson here')
  assert.deepEqual(page.did, [['universe', {op: 'lesson-choose', event: 'les_1', universe: idOf(1)}]])
  assert.deepEqual(page.opens, [])

  const filed = page.one('universe-list-lessons').querySelectorAll('.universe-list-lesson')
  assert.match(filed[1].textContent, /Added by Luma/)
  assert.match(filed[1].textContent, /Prune in March/)
  assert.match(filed[2].textContent, /Updated by Luma/)
  assert.match(filed[2].textContent, /The source is gone/)
  await page.press(filed[1], 'Undo')
  assert.deepEqual(page.did.at(-1), ['universe', {op: 'lesson-undo', event: 'les_2'}])
})

test('graphs.open is asked for one graph at View or Edit and never for the list. What OPENED does not have has no button', async () => {
  const page = await mounted({
    universes: [universe(0), linkedOne(1), linkedOne(2)],
    linked: {state: 'open', until: null},
    opened: {linked: {runtime: {}}}
  })
  assert.deepEqual(page.opens, [])
  assert.deepEqual(page.words(page.row(2)), ['View', 'Edit', 'Delete', 'Disconnect'])
  await page.press(page.row(1), 'View')
  assert.deepEqual(page.opens, ['linked'])
  await page.back()
  // The OPENED of the linked graph has no removal: its rows lose Disconnect, and the local one keeps what it has.
  assert.deepEqual(page.words(page.row(1)), ['View', 'Edit', 'Delete'])
  assert.deepEqual(page.words(page.row(2)), ['View', 'Edit', 'Delete'])
  assert.deepEqual(page.words(page.row(0)), ['View', 'Edit', 'Delete'])
  await page.press(page.row(0), 'Edit')
  assert.deepEqual(page.opens, ['linked', 'local'])
  assert.equal(page.pages[1].given.mode, 'edit')
  assert.equal(page.pages[1].given.opened.client.unlocked(), true)
})

test('the list hands mountUniverse the new map and the new dialogs as tools', async () => {
  const page = await mounted()
  await page.press(page.row(0), 'Edit')
  const {tools, SHELL, onClose} = page.pages[0].given
  assert.deepEqual([tools.map.name, tools.dialogs.name], ['createUniverseMap', 'createUniverseDialogs'])
  assert.equal(SHELL.surface, 'app')
  assert.equal(typeof onClose, 'function')
})

test('a park and an update keep the open graph, and dispose ends it', async () => {
  const page = await mounted({universes: many(120)})
  await page.shown.update({}, page.seed)
  assert.equal(page.lists().length, 1)
  await page.press(page.row(3), 'View')
  page.shown.park()
  page.shown.update({}, page.seed)
  assert.deepEqual(page.pages[0].did, ['park', 'update'])
  page.shown.dispose()
  assert.deepEqual(page.pages[0].did, ['park', 'update', 'dispose'])
  assert.equal(page.host.childNodes.length, 0)
})

test('New Universe writes one with the chosen name and machines into the local graph, and opens it', async () => {
  await import('../../web/universe-client.js')
  const root = {universes: []}
  const page = await mounted({
    universes: [],
    opened: {
      local: {
        client: {unlocked: () => true, change: async update => update(root)},
        devices: () => [
          {id: 'studio', name: 'Studio Mac'},
          {id: 'laptop', name: 'Laptop'}
        ]
      }
    }
  })
  await page.press(page.host, 'New Universe')
  const sheet = page.sheet()
  const [name, , laptop] = sheet.all().filter(node => node.tag === 'input')
  name.value = 'Project X'
  laptop.checked = false
  sheet
    .all()
    .find(node => node.tag === 'form')
    .dispatch('submit')
  await page.sized()
  assert.deepEqual(
    root.universes.map(one => [one.name, one.members, one.entries]),
    [['Project X', ['studio'], []]]
  )
  assert.equal(page.pages[0].given.universe, root.universes[0].id)
})
