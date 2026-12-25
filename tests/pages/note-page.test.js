// Contract 5.11, 6, and Contract 5.2: the page of notes, mounted by the real shell of both surfaces as app.js and
// workspace.js mount an entry of window.lumaPages. The store is the real one over a scripted copy and a scripted
// door. The list and the editor are doubles that draw what they were given.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

const file = name => new URL('../../web/' + name, import.meta.url).href
const double = source => 'data:text/javascript,' + encodeURIComponent(source)
const served = {
  '/note-rich.js': double('export const notePreview = async () => {}\nexport const longNotePreview = () => false'),
  '/note-lines.js': file('note-lines.js'),
  // The portal's address of the page: it says when it was asked for.
  '/note-page.js': double('globalThis.notePageLoads = (globalThis.notePageLoads ?? 0) + 1\nexport const mount = 1'),
  '/usage-page.js': double('export const load = () => ({})'),
  '/provider-settings.js': double('export const load = () => ({})')
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})
const {mount} = await import('../../web/note-page.js')
const {createShell} = await import('../../web/engine-shell.js')
const {createNoteStore} = await import('../../web/note-store.js')
const {productPages} = await import('../../site/public/workspace-products.js')

const one = '11111111-1111-4111-8111-111111111111',
  two = '22222222-2222-4222-8222-222222222222'
// Two blocks: a text block ends at the first blank line after 200 characters (Contract 5.11, 1).
const text = ['# Plan', '', 'First paragraph. ' + 'word '.repeat(50), '', 'Second paragraph.', ''].join('\n')

// A promise that a test ends when it chooses.
function gate() {
  let open
  const wait = new Promise(resolve => (open = resolve))
  return {wait, open}
}
const refused = (code, status) => Object.assign(Error(code), {code, status})
const head = (id, n) => ({id, revision: 1, title: null, line: 'Note ' + n, deleted: false})

// One browser page with the page of notes in the shell of that surface.
function world({surface = 'app', path = null, notes = [head(one, 1), head(two, 2)], classes = {notes: 'v1'}} = {}) {
  const document = fakeDocument(),
    clock = scripted({at: 0}),
    base = surface === 'portal' ? '/workspace/notes' : '/notes'
  const listeners = {}
  const window = {
    location: {pathname: path ? base + '/' + path : base, hash: ''},
    history: {replaceState: (state, title, to) => (window.location.pathname = to)},
    addEventListener: (type, run) => (listeners[type] ??= new Set()).add(run),
    removeEventListener: (type, run) => listeners[type]?.delete(run),
    dispatch: type => [...(listeners[type] ?? [])].forEach(run => run({}))
  }
  const at = {
    scope: 'acct/ws',
    state: {self: 'pair-1', engine: {contract: 1, classes}},
    notes,
    texts: {[one]: text, [two]: 'Second note.'},
    // What a test holds back or lets fail.
    heads: null,
    open: null,
    failHeads: null,
    module: null,
    editor: null,
    sync: null,
    signedOut: false,
    refuse: null
  }
  const sent = [],
    toasts = [],
    syncs = [],
    edits = [],
    opened = [],
    lists = [],
    editors = []

  async function send(entry, input) {
    sent.push([entry, input])
    if (entry === 'notes.heads') {
      await at.heads?.wait
      if (at.failHeads) throw at.failHeads
      return {value: {items: structuredClone(at.notes), next: null, total: at.notes.length}}
    }
    if (entry === 'notes.open') {
      await at.open?.wait
      const found = at.notes.find(note => note.id === input.note)
      if (!found) throw refused('not_found', 404)
      const body = at.texts[input.note]
      return {
        value: {
          head: {...found, author: {kind: 'owner'}, draftedBy: null},
          body: {draft: true},
          blocks: [],
          from: 0,
          to: body.length,
          length: body.length,
          text: body,
          held: [],
          files: []
        }
      }
    }
    throw refused('not_found', 404)
  }

  // The copy of a device (Contract 4G) as far as the store reads and writes it.
  function copy() {
    const rows = [],
      outbox = []
    return {
      rows: () => structuredClone(rows),
      outbox: () => structuredClone(outbox),
      open: async () => {},
      async sync() {
        syncs.push(clock.now())
        await at.sync?.wait
        return {sent: 0, received: 0, held: 0}
      },
      async take(row) {
        rows.push({table: 'notes', id: row.id, revision: row.revision, row: structuredClone(row)})
      },
      async edit({id, change}) {
        edits.push({id, change})
        const record = rows.find(row => row.id === id)
        if (record) Object.assign(record.row.body, change.fields)
        outbox.push({id, operation: 'op-' + edits.length, change})
      },
      unsent(count) {
        for (let n = 0; n < count; n++) outbox.push({id: one, operation: 'left-' + n, change: {op: 'edit'}})
      }
    }
  }
  async function openNotes({shell}) {
    if (at.refuse) throw at.refuse
    const made = {
      scope: shell.scope(),
      replica: copy(),
      device: 'app-1',
      account: 'acct',
      workspace: 'ws',
      signedOut: () => at.signedOut,
      disposed: false,
      dispose: () => (made.disposed = true)
    }
    opened.push(made)
    return made
  }

  // The list: it asks the store for its first page and draws one row for a HEAD.
  function noteList(host, {store, open}) {
    const root = document.createElement('div')
    root.className = 'note-list'
    host.append(root)
    const draw = async () => {
      const {items} = await store.heads({query: '', filter: {}, cursor: null})
      root.replaceChildren(
        ...items.map(item => {
          const row = document.createElement('article')
          row.className = 'nl-card'
          row.textContent = item.line
          return row
        })
      )
    }
    const made = {
      store,
      open,
      root,
      restored: [],
      refreshed: 0,
      disposed: false,
      refresh: () => (made.refreshed++, draw()),
      place: () => ({key: two, offset: 12, focus: two, query: '', filter: 'all', tag: null}),
      restore: async place => void made.restored.push(place),
      dispose() {
        made.disposed = true
        root.remove()
      }
    }
    lists.push(made)
    void draw()
    return made
  }

  // The editor: the page of today, as far as the page of notes asks it.
  const parts = {
    notePage(host, options) {
      const page = document.createElement('section')
      page.className = 'note-page'
      page.textContent = options.note?.text ?? ''
      host.append(page)
      const made = {
        options,
        page,
        id: options.note?.id ?? 'new',
        parked: false,
        active: false,
        flushed: 0,
        disposed: false,
        park() {
          if (made.active) made.parked = true
          return made.parked
        },
        resume: () => (made.parked = false),
        flush: async () => void made.flushed++,
        note: async () => made.id,
        anchor: () => 7,
        dispose() {
          made.disposed = true
          page.remove()
        }
      }
      editors.push(made)
      window.location.pathname = base + '/' + made.id
      return made
    },
    createTakeJournal: () => ({list: async () => []}),
    createTakeFlow: ({link}) => ({link}),
    createPlayer: () => ({}),
    dropTakeNote: () => async () => {},
    referenceSource: () => () => []
  }

  const host = document.createElement('div')
  document.body.append(host)
  const made = createShell({
    surface,
    send,
    today: async () => ({autosave: true, publishV1: true, note: null}),
    state: () => at.state,
    go: () => {},
    toast: (words, warn) => void toasts.push([words, warn]),
    modal: () => () => {},
    scope: () => at.scope,
    online: () => true,
    clock,
    document,
    uuid: () => crypto.randomUUID()
  })
  // As an entry of window.lumaPages is loaded: the module of the page first, and then its mount.
  const load = async () => {
    await at.module?.wait
    return {
      mount: (element, shell, seed) =>
        mount(element, shell, seed, {
          clock,
          document,
          window,
          openNotes,
          noteList,
          createNoteStore: given => createNoteStore({...given, locks: null, channel: null}),
          editor: async () => {
            await at.editor?.wait
            return parts
          }
        })
    }
  }
  const all = () => document.body.all()
  const named = name => all().filter(node => node.className.split(' ').includes(name))
  return {
    at,
    document,
    window,
    clock,
    host,
    shell: made,
    sent,
    toasts,
    syncs,
    edits,
    opened,
    lists,
    editors,
    all,
    named,
    statuses: () => all().filter(node => node.getAttribute('role') === 'status'),
    words: () => document.body.textContent,
    draw: (seed = null) => made.mount('notes', host, load, seed),
    asked: entry => sent.filter(([name]) => name === entry)
  }
}

test('in both shells through window.lumaPages: a slow module and slow data give one skeleton, then the content at once', async () => {
  for (const surface of ['app', 'portal']) {
    const page = world({surface})
    page.at.module = gate()
    page.at.heads = gate()
    void page.draw()
    await flush()
    const [skeleton] = page.named('luma-skeleton')
    assert.equal(page.named('luma-skeleton').length, 1, surface)
    assert.equal(page.statuses().length, 1, surface)

    // The module is there and the data is not: the same element stands.
    page.at.module.open()
    await flush()
    await page.clock.advance(200)
    assert.deepEqual(page.named('luma-skeleton'), [skeleton], surface)
    assert.equal(page.statuses().length, 1, surface)
    assert.equal(page.named('note-list').length, 0, surface)
    assert.equal(page.asked('notes.heads').length, 1, surface)

    page.at.heads.open()
    await flush()
    assert.equal(page.named('luma-skeleton').length, 0, surface)
    assert.deepEqual(
      page.named('nl-card').map(row => row.textContent),
      ['Note 1', 'Note 2'],
      surface
    )
    // The rows came from the page that was read under the skeleton.
    assert.equal(page.asked('notes.heads').length, 1, surface)
    page.shell.dispose()
  }
})

test('a direct route: one skeleton until that note stands', async () => {
  for (const surface of ['app', 'portal']) {
    const page = world({surface, path: one})
    page.at.open = gate()
    page.at.editor = gate()
    void page.draw()
    await flush()
    const [skeleton] = page.named('luma-skeleton')

    // The note is read and the editor is not loaded yet.
    page.at.open.open()
    await flush()
    assert.deepEqual(page.named('luma-skeleton'), [skeleton], surface)
    assert.equal(page.editors.length, 0, surface)
    assert.equal(page.asked('notes.heads').length, 0, surface)

    page.at.editor.open()
    await flush()
    assert.equal(page.named('luma-skeleton').length, 0, surface)
    assert.equal(page.named('note-page')[0].textContent, text, surface)
    assert.equal(page.editors[0].options.portal, surface === 'portal', surface)
    page.shell.dispose()
  }
})

test('a refresh keeps the list. Empty, error and retry each alone. Leaving during the load shows nothing later', async () => {
  const page = world()
  await page.draw()
  await flush()
  // What a sync or a write tells: the rows stay, and no skeleton is drawn over them.
  await page.lists[0].refresh()
  await page.draw()
  await flush()
  assert.equal(page.named('nl-card').length, 2)
  assert.equal(page.named('luma-skeleton').length, 0)
  assert.equal(page.lists.length, 1)
  page.shell.dispose()

  const empty = world({notes: []})
  await empty.draw()
  await flush()
  assert.equal(empty.named('note-list').length, 1)
  assert.equal(empty.named('nl-card').length, 0)
  assert.equal(empty.named('luma-skeleton').length, 0)
  assert.equal(empty.all().filter(node => node.getAttribute('role') === 'alert').length, 0)
  empty.shell.dispose()

  const failing = world()
  failing.at.failHeads = refused('not_owner', 403)
  await failing.draw()
  await flush()
  assert.equal(failing.named('luma-skeleton').length, 0)
  assert.equal(failing.named('note-list').length, 0)
  assert.deepEqual(
    failing
      .all()
      .filter(node => node.getAttribute('role') === 'alert')
      .map(node => node.textContent),
    ['Notes did not load.']
  )
  // Try again: the skeleton alone, and then the list alone.
  failing.at.failHeads = null
  failing.at.heads = gate()
  failing
    .all()
    .find(node => node.tag === 'button' && node.textContent === 'Try again')
    .click()
  await flush()
  assert.equal(failing.named('luma-skeleton').length, 1)
  assert.equal(failing.all().filter(node => node.getAttribute('role') === 'alert').length, 0)
  failing.at.heads.open()
  await flush()
  assert.equal(failing.named('luma-skeleton').length, 0)
  assert.equal(failing.named('nl-card').length, 2)
  failing.shell.dispose()

  const leaving = world()
  leaving.at.heads = gate()
  void leaving.draw()
  await flush()
  assert.equal(leaving.named('luma-skeleton').length, 1)
  leaving.shell.park('notes')
  assert.equal(leaving.named('luma-skeleton').length, 0)
  leaving.at.heads.open()
  await flush()
  await leaving.clock.advance(1000)
  assert.equal(leaving.lists.length, 0)
  assert.equal(leaving.host.all().length, 0)
  leaving.shell.dispose()
})

test('one status and no shift of the page above 1 px', async () => {
  const page = world({path: one})
  page.at.module = gate()
  page.at.open = gate()
  page.at.editor = gate()
  void page.draw()
  await flush()
  const [status] = page.statuses()
  const box = () => [status.className.includes('luma-skeleton'), status.parentNode]
  const steps = [() => page.at.module.open(), () => page.clock.advance(200), () => page.at.open.open()]
  for (const step of steps) {
    await step()
    await flush()
    // The same element stands for the module and for the data, in the same place.
    assert.deepEqual(page.statuses(), [status])
    assert.equal(box()[0], true)
    assert.equal(box()[1], status.parentNode)
  }
  assert.equal(status.getAttribute('aria-label'), 'Loading note')
  page.at.editor.open()
  await flush()
  assert.equal(page.statuses().length, 0)
  assert.equal(page.named('note-page').length, 1)
  page.shell.dispose()
})

test('a note opens by notes.open before the copy is there, and the first edit waits for nothing', async () => {
  const page = world({path: one})
  // The first sync never ends: the copy holds no row.
  page.at.sync = gate()
  await page.draw()
  await flush()
  assert.equal(page.syncs.length, 1)
  assert.deepEqual(page.asked('notes.open')[0][1], {device: 'app-1', note: one, revision: null, from: null, to: null})
  const [editor] = page.editors
  assert.equal(editor.options.note.text, text)
  assert.equal(editor.options.workspace, 'ws')

  const {store, note} = editor.options
  const answer = await store.request({
    kind: 'notes',
    op: 'edit',
    id: one,
    version: note.version,
    text: text + 'More.',
    checkpoint: true
  })
  assert.equal(answer.saved.text, text + 'More.')
  assert.equal(page.edits.length, 1)
  assert.equal(store.state(one), 'Saved on this device')
  page.shell.dispose()
})

test('another account: nothing of the first is there, also not from a parked page', async () => {
  const page = world({path: one})
  await page.draw()
  await flush()
  const [editor] = page.editors,
    [first] = page.opened
  // A recording goes on, so the editor stays behind its bar when the page is parked.
  editor.active = true
  page.shell.park('notes')
  assert.equal(editor.parked, true)
  assert.equal(editor.disposed, false)

  page.at.scope = 'other/ws'
  page.at.notes = [head(two, 9)]
  page.window.location.pathname = '/notes'
  await page.draw()
  await flush()
  assert.equal(editor.disposed, true)
  assert.equal(first.disposed, true)
  assert.equal(first.scope, 'acct/ws')
  assert.equal(page.opened[1].scope, 'other/ws')
  assert.doesNotMatch(page.words(), /First paragraph|Note 1/)
  assert.deepEqual(
    page.named('nl-card').map(row => row.textContent),
    ['Note 9']
  )
  // The store of the first account answers nobody any more.
  await assert.rejects(editor.options.store.open(one), {code: 'closed'})
  page.shell.dispose()
})

test('park and back: the list goes back to its place, and an editor is kept with what it holds', async () => {
  const page = world()
  await page.draw()
  await flush()
  page.shell.park('notes')
  await page.draw()
  await flush()
  assert.equal(page.lists.length, 1)
  assert.equal(page.lists[0].restored.length, 1)
  assert.equal(page.lists[0].restored[0].key, two)

  // A note from the list, and away: it is flushed, and the same editor stands there on the way back.
  page.lists[0].open(one)
  await flush()
  const [editor] = page.editors
  page.shell.park('notes')
  assert.equal(editor.flushed, 1)
  await page.draw()
  await flush()
  assert.deepEqual(page.editors, [editor])
  assert.equal(editor.disposed, false)
  assert.equal(page.named('note-page').length, 1)
  page.shell.dispose()
})

test('sync: after an edit, at focus and at online, every 5 s while visible, 15 s after 429, and never while hidden', async () => {
  const page = world({path: one})
  await page.draw()
  await flush()
  // At open.
  assert.deepEqual(page.syncs, [0])
  const {store, note} = page.editors[0].options
  await store.request({kind: 'notes', op: 'edit', id: one, version: note.version, text: 'New.', checkpoint: true})
  await flush()
  assert.equal(page.syncs.length, 2)
  page.window.dispatch('focus')
  await flush()
  page.window.dispatch('online')
  await flush()
  assert.equal(page.syncs.length, 4)

  await page.clock.advance(5000)
  await flush()
  await page.clock.advance(5000)
  await flush()
  assert.deepEqual(page.syncs.slice(4), [5000, 10000])

  // Hidden: no timer, no focus and no edit asks for anything.
  page.document.hidden = true
  await page.clock.advance(20000)
  page.window.dispatch('focus')
  await flush()
  assert.equal(page.syncs.length, 6)
  page.document.hidden = false

  // The door says slow down: nothing for 15 s, also not at focus, and then the next.
  page.at.failHeads = refused('busy', 429)
  await store.heads({query: '', filter: {}, cursor: null})
  const from = page.clock.now()
  page.window.dispatch('focus')
  await page.clock.advance(14000)
  await flush()
  assert.equal(page.syncs.length, 6)
  await page.clock.advance(1000)
  await flush()
  assert.deepEqual(page.syncs.slice(6), [from + 15000])

  // One at a time: a sync that is out is not asked a second time.
  page.at.sync = gate()
  page.window.dispatch('focus')
  page.window.dispatch('online')
  await flush()
  assert.equal(page.syncs.length, 8)
  page.at.sync.open()
  page.shell.dispose()
})

test('after the second not_connected the page shows Sign in again and the number of unsent edits, and no empty list', async () => {
  const page = world()
  await page.draw()
  await flush()
  assert.equal(page.named('nl-card').length, 2)
  // The link met the second not_connected in this sync and cleared the copy.
  page.opened[0].replica.unsent(2)
  page.at.signedOut = true
  page.window.dispatch('focus')
  await flush()
  assert.equal(page.named('note-list').length, 0)
  assert.equal(page.named('nl-card').length, 0)
  assert.deepEqual(
    page.named('note-page-signin')[0].childNodes.map(line => line.textContent),
    ['Sign in again', 'Edits that were not sent stay on this device: 2.']
  )
  // The toast is that of the link: the page makes no second one.
  assert.deepEqual(page.toasts, [])
  assert.equal(page.lists[0].disposed, true)
  page.shell.dispose()

  // The same where the device cannot be enrolled at all, with no number.
  const refusedPage = world()
  refusedPage.at.refuse = refused('not_connected', 403)
  await refusedPage.draw()
  await flush()
  assert.deepEqual(
    refusedPage.named('note-page-signin')[0].childNodes.map(line => line.textContent),
    ['Sign in again']
  )
  assert.equal(refusedPage.named('note-list').length, 0)
  refusedPage.shell.dispose()
})

test('with notes at v1 the page of notes in the portal loads note-page.js', async () => {
  const {notes} = productPages()
  assert.equal(notes.class, 'notes')
  // The portal mounts an entry only where on(class) says so (site/public/workspace.js, syncProduct).
  assert.equal(globalThis.notePageLoads, undefined)
  const v1 = world({surface: 'portal'})
  assert.equal(v1.shell.on(notes.class), true)
  assert.equal((await notes.load()).mount, 1)
  assert.equal(globalThis.notePageLoads, 1)
  v1.shell.dispose()
})

test('go with the ID of a note gives the page of notes that ID in its seed, and the page opens that note', async () => {
  const page = world()
  await page.draw({id: one})
  await flush()
  // The note opens at once, and the list is not loaded first.
  assert.equal(page.asked('notes.open').length, 1)
  assert.equal(page.asked('notes.open')[0][1].note, one)
  assert.equal(page.asked('notes.heads').length, 0)
  assert.equal(page.editors.length, 1)
  assert.equal(page.editors[0].id, one)
  // The same seed again opens nothing anew. A seed that names another note opens that one.
  await page.draw({id: one})
  await flush()
  assert.equal(page.asked('notes.open').length, 1)
  await page.draw({id: two})
  await flush()
  assert.equal(page.asked('notes.open').at(-1)[1].note, two)
  page.shell.dispose()

  // No ID: the list, as before.
  const plain = world()
  await plain.draw()
  await flush()
  assert.equal(plain.asked('notes.open').length, 0)
  assert.equal(plain.asked('notes.heads').length, 1)
  plain.shell.dispose()

  // A note that is not there: the list, and the page's own words for it.
  const gone = world()
  gone.at.open = {
    wait: Promise.reject(Object.assign(Error('That note is not there.'), {code: 'not_found', status: 404}))
  }
  await gone.draw({id: one})
  await flush()
  assert.deepEqual(gone.toasts, [['That note is not there.', true]])
  assert.equal(gone.editors.length, 0)
  assert.equal(gone.asked('notes.heads').length, 1)
  gone.shell.dispose()
})

test('after a note was deleted from its page, Undo over the list restores it', async () => {
  const page = world({path: one})
  await page.draw()
  await flush()
  const [editor] = page.editors
  const asked = []
  const {store} = editor.options
  const request = store.request.bind(store)
  store.request = async data => (asked.push(data), data.op === 'restore' ? {} : request(data))
  editor.options.closed(one, false, false, one)
  await flush()
  assert.ok(page.words().includes('Note deleted.'))
  page
    .named('btn')
    .find(node => node.textContent === 'Undo')
    .click()
  await flush()
  assert.deepEqual(asked.at(-1), {kind: 'notes', op: 'restore', id: one})
  assert.ok(!page.words().includes('Note deleted.'))
  page.shell.dispose()
})
