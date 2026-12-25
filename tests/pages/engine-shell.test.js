import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createShell, pageSeeds} from '../../web/engine-shell.js'
import {fakeDocument, flush} from './dom.js'

test('news is handed on once for a page, and not without agents in the state', async t => {
  await import('../../web/connected-agents.js')
  const document = fakeDocument()
  const before = globalThis.document
  globalThis.document = document
  t.after(() => (globalThis.document = before))
  let account = 'one'
  let state = {engine: {contract: 1}}
  const shell = createShell({
    surface: 'app',
    send: async () => ({}),
    today: async () => {},
    state: () => state,
    go: () => {},
    toast: () => {},
    modal: () => {},
    scope: () => account,
    online: () => true,
    document
  })
  const update = async next => {
    state = next
    shell.update(state)
    await flush()
  }
  await update(state)
  assert.equal(document.body.textContent, '')

  const news = [{connection: 'conn_1', label: 'Desk agent', what: 'new', at: 1}]
  await update({engine: {contract: 1, agents: {news}}})
  await update({engine: {contract: 1, agents: {news}}})
  assert.equal(document.body.textContent.split('New connection: Desk agent').length - 1, 1)

  // Nothing of one account is seen by the next.
  account = 'two'
  await update({engine: {contract: 1}})
  assert.equal(document.body.textContent, '')
})

test('go with an ID mounts the page of workflows with seed {id}', async () => {
  const document = fakeDocument()
  const seeds = pageSeeds()
  const state = {engine: {contract: 1, classes: {workflows: 'v1'}}}
  const got = []
  const page = {
    load: async () => ({
      mount(_host, _shell, seed) {
        got.push(seed)
        return {update: (_state, next) => got.push(next), park() {}, dispose() {}}
      }
    })
  }
  let mounted = null
  // What a shell does: go keeps the ID, and the mount asks for the seed of the page it draws.
  const show = async name => {
    const seed = seeds.seed(name, mounted !== name)
    if (mounted && mounted !== name) made.park(mounted)
    mounted = name
    if (name === 'workflows') await made.mount(name, host, page.load, seed)
    await flush()
  }
  const made = createShell({
    surface: 'app',
    send: async () => ({}),
    today: async () => {},
    state: () => state,
    go: (route, id) => seeds.went(route, id),
    toast: () => {},
    modal: () => {},
    scope: () => 'one',
    online: () => true,
    document
  })
  const host = document.createElement('div')

  made.shell.go('workflows', 'auto_7')
  await show('workflows')
  assert.deepEqual(got, [{id: 'auto_7'}])
  // The page is drawn again while the person stays: the same seed.
  await show('workflows')
  assert.deepEqual(got.at(-1), {id: 'auto_7'})
  // Left and reached again without a go: the ID is gone.
  await show('notes')
  await show('workflows')
  assert.equal(got.at(-1), null)
  // A go without an ID, and a go to another page with one, give the page of workflows nothing.
  made.shell.go('workflows')
  await show('workflows')
  made.shell.go('goals', 'goal_1')
  await show('goals')
  assert.equal(seeds.seed('goals', false), null)
  await show('workflows')
  assert.equal(got.at(-1), null)
  // A go to the page that stands opens the next one there.
  made.shell.go('workflows', 'draft_2')
  await show('workflows')
  assert.deepEqual(got.at(-1), {id: 'draft_2'})
})

test('go with the ID of a note gives the page of notes that ID in its seed, and the page opens that note', () => {
  const seeds = pageSeeds()
  seeds.went('notes', 'note_1')
  assert.deepEqual(seeds.seed('notes', true), {id: 'note_1'})
  // Drawn again while the person stays: the same seed. Left and reached again without a go: none.
  assert.deepEqual(seeds.seed('notes', false), {id: 'note_1'})
  assert.equal(seeds.seed('workflows', true), null)
  assert.equal(seeds.seed('notes', true), null)
  // A go without an ID, and a go to another page with one, give the page of notes nothing.
  seeds.went('notes')
  assert.equal(seeds.seed('notes', true), null)
  seeds.went('workflows', 'auto_7')
  assert.equal(seeds.seed('notes', true), null)
})

test("the page's shape stands before its module loads and stays until it draws", async () => {
  const document = fakeDocument()
  const made = createShell({
    surface: 'app',
    send: async () => ({}),
    today: async () => {},
    state: () => ({engine: {contract: 1}}),
    go: () => {},
    toast: () => {},
    modal: () => {},
    scope: () => 'one',
    online: () => true,
    document
  })
  const host = document.createElement('div')
  let loaded = _product => {}
  const mounting = made.mount('usage', host, () => new Promise(done => (loaded = done)))
  const shape = () => host.firstChild.firstChild?.className
  assert.equal(shape(), 'luma-skeleton page-load figures-load')
  loaded({mount: () => ({update() {}, park() {}, dispose() {}})})
  await mounting
  assert.equal(shape(), 'luma-skeleton page-load figures-load')
})
