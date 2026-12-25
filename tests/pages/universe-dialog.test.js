// Contract 5.21, THE PAGE: createUniverseDialogs over the real client of a graph and a sealed document in memory.
// The document and the editor of a note are doubles, the modal is the one of web/theme.js. A click outside a dialog reaches it as
// the event cancel, like Escape: web/theme.js turns the one into the other, so both are sent as cancel here.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'

const double = source => 'data:text/javascript,' + encodeURIComponent(source)
const served = {
  'icons.js': double('export default new Proxy({}, {get: () => ""})'),
  'note-rich.js': double('export const notePreview = async (host, text) => { host.textContent = text }'),
  'note-editor.js': double(`export function noteEditor(host, options) {
    const field = document.createElement('textarea')
    field.value = options.text
    host.append(field)
    return {busy: false, get value() { return field.value }, dispose() {}}
  }`)
}
registerHooks({
  resolve: (specifier, context, next) => next(served[specifier.split('/').at(-1)] ?? specifier, context)
})

globalThis.Option = class {
  constructor(label, value) {
    const option = document.createElement('option')
    option.textContent = label
    option.value = value
    return option
  }
}
globalThis.location = {search: '', href: 'https://luma.test/universes'}
const viewport = {height: 568, listeners: new Set()}
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  history: {state: null, replaceState() {}},
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  visualViewport: {
    get height() {
      return viewport.height
    },
    addEventListener: (type, run) => viewport.listeners.add(run),
    removeEventListener: (type, run) => viewport.listeners.delete(run)
  }
}

const {newUniverse, universeClient} = await import('../../web/universe-client.js')
const {openUniverseGraph, sealUniverseBytes, sealUniverseGraph, universeKey} = await import(
  '../../web/universe-crypto.js'
)
const {createUniverseDialogs} = await import('../../web/universe-dialog.js')
const {mountUniverse} = await import('../../web/universe-page.js')

const recovery = 'A'.repeat(43)
const id = (group, number) => group + '0000000-0000-4000-8000-00000000000' + number
const [E1, E2, E3] = [id(2, 1), id(2, 2), id(2, 3)]
const [T1, TW, TN] = [id(3, 1), id(3, 2), id(3, 3)]
const [L1, F1, W1, U2] = [id(5, 1), id(6, 1), id(7, 1), id(8, 1)]

const entry = (entryId, title, more = {}) => ({
  id: entryId,
  kind: 'Note',
  title,
  text: 'Text of ' + title,
  source: '',
  tags: [],
  machine: '',
  themes: [],
  related: [],
  use: 'reference',
  apply: 'mention',
  scope: '',
  design: 'amber',
  createdAt: '2026-11-01T00:00:00.000Z',
  ...more
})
const held = (number, theme, machine) => ({
  id: id(9, number),
  from: 'theme:' + theme,
  to: 'machine:' + machine,
  kind: 'line',
  scope: true
})
// Roses is about a saved workflow, has a file and was changed by Luma. Tulips names Roses. Lilies is in two themes:
// Wide is held to Desk and Laptop, Narrow to Laptop alone, so Lilies is read on Laptop alone.
const graphOf = () => ({
  ...newUniverse(),
  entries: [
    entry(E1, 'Roses', {
      themes: [T1],
      related: [E2],
      machine: 'desk',
      source: 'workflows/' + W1,
      original: {id: F1, name: 'plan.txt', type: 'text/plain'},
      learning: {
        action: 'Updated',
        date: '2026-11-05T00:00:00.000Z',
        evidence: 'Asked twice',
        previous: 'Old',
        turn: 't1'
      }
    }),
    entry(E2, 'Tulips', {related: [E1]}),
    entry(E3, 'Lilies', {themes: [TW, TN]})
  ],
  themes: [
    {id: T1, title: 'Flowers'},
    {id: TW, title: 'Wide'},
    {id: TN, title: 'Narrow'}
  ],
  machines: [
    {id: 'desk', name: 'Desk', former: false},
    {id: 'laptop', name: 'Laptop', former: false}
  ],
  edges: [held(1, TW, 'desk'), held(2, TW, 'laptop'), held(3, TN, 'laptop'), {id: L1, from: E2, to: E3, kind: 'line'}]
})

// Every call of a client is held until it has ended, so that a test waits for what was asked and for nothing else.
const pending = new Set()
const tracked = client =>
  Object.fromEntries(
    Object.entries(client).map(([name, run]) => [
      name,
      (...given) => {
        const result = run(...given)
        if (name === 'scoped') return tracked(result)
        if (typeof result?.then === 'function') {
          pending.add(result)
          const done = () => pending.delete(result)
          result.then(done, done)
        }
        return result
      }
    ])
  )
async function settle() {
  for (;;) {
    await flush()
    if (!pending.size) return
    await Promise.allSettled([...pending])
  }
}

// One sealed document in memory with its files, and the real client over it.
async function stored(graph, scope) {
  const key = await universeKey(recovery, scope)
  const store = {
    versions: [id(1, 1)],
    row: null,
    files: new Map(),
    read: async () => ({scope, row: store.row}),
    async write({version, expected, ciphertext}) {
      if (store.row.version !== expected) throw Object.assign(Error('stale'), {status: 409})
      store.row = {version, ciphertext}
      store.versions.push(version)
    },
    async original(method, fileId, body) {
      if (method === 'PUT') store.files.set(fileId, body)
      else if (method === 'DELETE') store.files.delete(fileId)
      else return store.files.get(fileId)
    }
  }
  store.row = {version: store.versions[0], ciphertext: await sealUniverseGraph(key, store.versions[0], graph)}
  store.files.set(F1, await sealUniverseBytes(key, 'original', F1, new TextEncoder().encode('the plan')))
  const client = universeClient(store)
  await client.unlock(recovery)
  return {store, client, document: () => openUniverseGraph(key, store.row)}
}

async function world({
  mode = 'edit',
  more = {},
  references = () => [],
  graph: start = graphOf(),
  builtin,
  shell = {}
} = {}) {
  globalThis.document = fakeDocument({markup: true})
  loadModal(document, globalThis.window)
  viewport.height = 568
  viewport.listeners.clear()
  pending.clear()
  const {store, client, document: saved} = await stored(start, 'luma-local:' + id(1, 0))
  const events = []
  const went = []
  const SHELL = {
    surface: 'app',
    engine: null,
    go: (route, item) => went.push([route, item]),
    today: () => events.push('today'),
    ...shell
  }
  const opened = {
    client: tracked(client),
    runtime: undefined,
    identity: 'abcd1234',
    recordingKey: null,
    devices: () => [
      {id: 'desk', name: 'Desk'},
      {id: 'laptop', name: 'Laptop'}
    ],
    deviceScope: () => '',
    references,
    mentionReferences: undefined,
    discover: null,
    classify: null,
    destination: null,
    ...more
  }
  const dialogs = createUniverseDialogs({
    SHELL,
    opened,
    universe: null,
    mode,
    say: text => events.push('say: ' + text),
    changed: () => events.push('changed'),
    builtin,
    closed: () => events.push('closed')
  })
  // What a dialog is opened from: a planet, a theme and a line of the map.
  const from = Object.fromEntries(
    ['planet', 'theme', 'line'].map(name => {
      const node = document.createElement('button')
      document.body.append(node)
      return [name, node]
    })
  )
  const show = async (kind, item, back = from.planet) => {
    back.focus()
    dialogs.open(kind, item, back)
    await settle()
    return top()
  }
  return {dialogs, client, store, saved, events, went, SHELL, opened, from, show}
}

const sheets = () => document.body.querySelectorAll('dialog')
const top = () => sheets().at(-1)
const titleOf = dialog => dialog.querySelector('h2').textContent
const named = (host, name) => host.querySelectorAll('button').find(button => button.textContent.trim() === name)
const labelled = (host, name) =>
  host.querySelectorAll('input,select,textarea').find(node => node.getAttribute('aria-label') === name)
const actions = dialog => dialog.querySelector('footer').children.map(button => button.textContent.trim())
const alertOf = dialog => dialog.querySelectorAll('p').find(node => node.getAttribute('role') === 'alert').textContent
const typed = (field, text) => {
  field.value = text
  field.dispatchEvent(new Event('input', {bubbles: true}))
}
// A press by pointer or by key: the button has the focus, then it acts.
const press = async (host, name) => {
  named(host, name).focus()
  named(host, name).click()
  await settle()
  return top()
}
const submit = async dialog => {
  void dialog.querySelector('form').onsubmit({preventDefault() {}})
  await settle()
  return top()
}
// Escape, and a click outside.
const escape = async dialog => {
  const sent = {prevented: 0}
  dialog.dispatch('cancel', {preventDefault: () => sent.prevented++})
  await settle()
  return sent
}

test('every field and action of today is there, for an entry: copy, attachments, duplicate, Suggest theme, Download, Restore previous text', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const made = t.mock.method(URL, 'createObjectURL', () => 'blob:luma-test')
  const {show, saved, store} = await world({
    more: {destination: async () => null, classify: async () => ({theme: 'Bulbs'})}
  })
  let preview = await show('entry', E1)
  assert.equal(titleOf(preview), 'Roses')
  const meta = preview.querySelector('.universe-dialog-meta').textContent
  for (const part of ['Machine · Desk', 'Themes', 'Flowers', 'Updated by Luma', 'Asked twice'])
    assert.ok(meta.includes(part), part)
  assert.ok(preview.querySelector('.universe-dialog-text').textContent.includes('Text of Roses'))
  for (const name of ['Open source', 'Tulips', 'Download original', 'Copy to another Universe'])
    assert.ok(named(preview, name), name)

  await press(preview, 'Download original')
  assert.equal(made.mock.callCount(), 1)
  assert.equal(alertOf(preview), '')

  preview = await press(preview, 'Restore previous text')
  assert.equal((await saved()).entries[0].text, 'Old')
  assert.equal(named(preview, 'Restore previous text'), undefined)

  // Duplicate is asked from the map's menu of the entry.
  const copy = await show('duplicate', E1)
  assert.equal(titleOf(copy), 'Add entry')
  assert.equal(labelled(copy, 'Title').value, 'Roses copy')
  await press(copy, 'Cancel')
  preview = await show('entry', E1)

  const editor = await press(preview, 'Edit')
  assert.equal(titleOf(editor), 'Edit Roses')
  for (const name of [
    'Title',
    'Attach a file or recording',
    'Remove attachments',
    'New theme',
    'Use on',
    'Use as a standing instruction'
  ])
    assert.ok(labelled(editor, name), name)
  assert.equal(editor.querySelector('textarea').value, 'Old')
  assert.equal(named(editor, 'Flowers').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(
    labelled(editor, 'Use on').options.map(option => option.textContent),
    ['All machines in this Universe', 'Desk', 'Laptop']
  )
  await press(editor, 'Suggest theme')
  await press(editor, 'Bulbs')
  assert.equal(labelled(editor, 'New theme').value, 'Bulbs')
  const picker = labelled(editor, 'Attach a file or recording')
  picker.files = [new File(['more'], 'more.txt', {type: 'text/plain'})]
  picker.onchange()
  assert.ok(named(editor, 'more.txt ×'))
  assert.ok(named(editor, 'Attach files'))

  await submit(editor)
  const roses = (await saved()).entries[0]
  assert.equal(roses.files.length, 1)
  assert.equal(roses.files[0].name, 'more.txt')
  assert.equal(store.files.size, 2)
  assert.ok((await saved()).themes.some(theme => theme.title === 'Bulbs'))

  const theme = await show('theme', T1)
  assert.equal(labelled(theme, 'Name').value, 'Flowers')
  const line = await show('line', L1)
  assert.equal(titleOf(line), 'Edit line')
  assert.equal(labelled(line, 'Label').value, '')
})

test('preview: Delete, Edit. Editor: Cancel, Delete, Save, in this order at every width. A line is drawn only where the content scrolls', async () => {
  const {show} = await world({more: {destination: async () => null}})
  const preview = await show('entry', E1)
  assert.deepEqual(actions(preview), ['Delete', 'Edit'])
  // Copy and Download stand with the content, and not in the row of actions.
  const body = preview.querySelector('.luma-modal-body')
  for (const name of ['Download original', 'Copy to another Universe']) assert.ok(named(body, name), name)

  assert.deepEqual(actions(await press(preview, 'Edit')), ['Cancel', 'Delete', 'Save'])
  assert.deepEqual(actions(await show('new-entry')), ['Cancel', 'Save'])
  assert.deepEqual(actions(await show('new-theme')), ['Cancel', 'Save'])
  assert.deepEqual(actions(await show('theme', T1)), ['Cancel', 'Delete', 'Save'])
  const line = await show('line', L1)
  assert.deepEqual(actions(line), ['Cancel', 'Remove connection', 'Save'])
  // No width changes the order: the row never wraps, and no rule of the style moves an action.
  const css = readFileSync(new URL('../../web/theme.css', import.meta.url), 'utf8')
  const foot = css.match(/\.luma-modal-foot\{[^}]*\}/)[0]
  assert.match(foot, /display:flex/)
  assert.doesNotMatch(foot, /wrap|reverse|order:/)
})

test('focus starts on the first field, on the title and on Cancel, stays inside, and goes back to the planet, theme or line', async () => {
  const {show, from} = await world()
  const preview = await show('entry', E1)
  assert.equal(document.activeElement, preview.querySelector('h2'))

  // Tab from the last stop goes to the first, and back with Shift.
  const stops = preview.querySelectorAll('button')
  const tab = shiftKey => {
    let prevented = 0
    preview.dispatch('keydown', {key: 'Tab', shiftKey, preventDefault: () => prevented++})
    return prevented
  }
  stops.at(-1).focus()
  assert.equal(tab(false), 1)
  assert.equal(document.activeElement, stops[0])
  assert.equal(tab(true), 1)
  assert.equal(document.activeElement, stops.at(-1))
  stops[1].focus()
  assert.equal(tab(false), 0)

  const editor = await press(preview, 'Edit')
  assert.equal(document.activeElement, labelled(editor, 'Title'))
  await press(editor, 'Cancel')
  assert.equal(document.activeElement, named(preview, 'Edit'))

  const question = await press(preview, 'Delete')
  assert.equal(document.activeElement, named(question, 'Cancel'))
  await press(question, 'Cancel')
  assert.equal(top(), preview)
  assert.equal(document.activeElement, named(preview, 'Delete'))
  await escape(preview)
  assert.equal(sheets().length, 0)
  assert.equal(document.activeElement, from.planet)

  const theme = await show('theme', T1, from.theme)
  assert.equal(document.activeElement, labelled(theme, 'Name'))
  await escape(theme)
  assert.equal(document.activeElement, from.theme)

  const line = await show('line', L1, from.line)
  assert.equal(document.activeElement, labelled(line, 'Label'))
  await press(line, 'Cancel')
  assert.equal(document.activeElement, from.line)
})

test('Delete of an entry that others name lists them once, and asks again when they changed. Delete of a theme says that its entries stay, and they do', async () => {
  const {show, client, saved, store, events} = await world({references: () => ['Garden plan', 'Tulips']})
  const preview = await show('entry', E1)
  let question = await press(preview, 'Delete')
  assert.equal(titleOf(question), 'Delete Roses?')
  assert.deepEqual(
    question.querySelectorAll('li').map(row => row.textContent),
    ['Tulips', 'Garden plan']
  )
  assert.equal(sheets().length, 2)
  await press(question, 'Cancel')
  assert.equal(top(), preview)
  assert.equal(store.versions.length, 1)

  // Lilies names Roses too, after the question was drawn.
  question = await press(preview, 'Delete')
  await client.change(graph => {
    graph.entries[2].related = [E1]
  })
  await press(question, 'Delete')
  assert.equal(top(), question)
  assert.match(alertOf(question), /references changed/)
  assert.deepEqual(
    question.querySelectorAll('li').map(row => row.textContent),
    ['Tulips', 'Lilies', 'Garden plan']
  )
  assert.equal((await saved()).entries.length, 3)

  await press(question, 'Delete')
  assert.equal(sheets().length, 0)
  const after = await saved()
  assert.deepEqual(
    after.entries.map(row => row.title),
    ['Tulips', 'Lilies']
  )
  assert.deepEqual(after.entries[0].related, [])
  assert.deepEqual(events.slice(-2), ['closed', 'changed'])

  const theme = await show('theme', TW)
  question = await press(theme, 'Delete')
  assert.equal(titleOf(question), 'Delete Wide?')
  assert.ok(question.textContent.includes('Entries will stay in this Universe.'))
  assert.deepEqual(actions(question), ['Cancel', 'Delete'])
  await press(question, 'Delete')
  assert.equal(sheets().length, 0)
  const last = await saved()
  assert.deepEqual(
    last.themes.map(row => row.title),
    ['Flowers', 'Narrow']
  )
  assert.deepEqual(
    last.entries.map(row => row.title),
    ['Tulips', 'Lilies']
  )
  assert.deepEqual(last.entries[1].themes, [TN])
})

test('Cancel, Escape and a click outside ask before unsaved words are lost', async () => {
  const {show, dialogs, store} = await world()
  let editor = await show('new-entry')
  await press(editor, 'Cancel')
  assert.equal(sheets().length, 0)

  editor = await show('new-entry')
  typed(labelled(editor, 'Title'), 'Unsaved words')
  assert.equal(dialogs.dirty(), true)
  let question = await press(editor, 'Cancel')
  assert.equal(titleOf(question), 'Discard unsaved changes?')
  assert.deepEqual(actions(question), ['Cancel', 'Discard'])
  await press(question, 'Cancel')
  assert.equal(top(), editor)
  assert.equal(labelled(editor, 'Title').value, 'Unsaved words')

  // Escape, and a click outside, which web/theme.js sends as the same event.
  for (const _ of ['Escape', 'a click outside']) {
    const sent = await escape(editor)
    assert.equal(sent.prevented, 1)
    assert.equal(titleOf(top()), 'Discard unsaved changes?')
    await press(top(), 'Cancel')
    assert.equal(top(), editor)
  }

  const closing = dialogs.close()
  await settle()
  await press(top(), 'Cancel')
  assert.equal(await closing, false)
  assert.equal(top(), editor)

  await escape(editor)
  await press(top(), 'Discard')
  assert.equal(sheets().length, 0)
  assert.equal(dialogs.dirty(), false)
  assert.equal(store.versions.length, 1)
})

test('a change that lets more machines read an entry names them and asks', async () => {
  const {show, saved, store} = await world()
  const preview = await show('entry', E3)
  const editor = await press(preview, 'Edit')
  named(editor, 'Narrow').click()
  let question = await submit(editor)
  assert.equal(titleOf(question), 'Let more machines use this entry?')
  assert.ok(question.textContent.includes('“Lilies” can then also be used on Desk.'))
  assert.deepEqual(actions(question), ['Cancel', 'Allow'])
  assert.equal(store.versions.length, 1)

  await press(question, 'Cancel')
  assert.equal(top(), editor)
  assert.equal(store.versions.length, 1)
  assert.deepEqual((await saved()).entries[2].themes, [TW, TN])

  question = await submit(editor)
  await press(question, 'Allow')
  const lilies = (await saved()).entries[2]
  assert.deepEqual(lilies.themes, [TW])
  assert.equal(lilies.kept, undefined)
  assert.equal(titleOf(top()), 'Lilies')
})

test('an entry about a saved workflow opens that workflow and starts nothing', async () => {
  const {show, went, events, store} = await world()
  const preview = await show('entry', E1)
  await press(preview, 'Open source')
  assert.deepEqual(went, [['workflows', W1]])
  assert.equal(sheets().length, 0)
  assert.deepEqual(events, ['closed'])
  assert.equal(store.versions.length, 1)
})

test('with 280 px of 568 taken by a keyboard the dialog is held to the 288 px that are left, and its actions keep their order', async () => {
  const {show} = await world()
  const editor = await show('entry', E1).then(preview => press(preview, 'Edit'))
  assert.equal(editor.style['--luma-modal-room'], '568px')
  viewport.height = 288
  for (const run of viewport.listeners) run()
  assert.equal(editor.style['--luma-modal-room'], '288px')
  assert.deepEqual(actions(editor), ['Cancel', 'Delete', 'Save'])
  // The style holds the dialog to that room, lets the content scroll and never lets the row of actions shrink away.
  const css = readFileSync(new URL('../../web/theme.css', import.meta.url), 'utf8')
  assert.match(css, /max-height:calc\(var\(--luma-modal-room,100dvh\) - 16px\)/)
  assert.match(css, /\.luma-modal-body\{[^}]*flex:0 1 auto[^}]*overflow-y:auto/)
  assert.match(css, /\.luma-modal-foot\{[^}]*flex:none/)
})

test('copy to another Universe asks for the destination', async () => {
  const other = await stored(
    {...newUniverse(), universes: [{...newUniverse(), id: U2, name: 'Work'}]},
    'luma-local:' + id(1, 9)
  )
  const {show, events} = await world({more: {destination: async () => tracked(other.client)}})
  const preview = await show('entry', E1)
  const question = await press(preview, 'Copy to another Universe')
  assert.equal(titleOf(question), 'Copy Roses?')
  const choice = labelled(question, 'Copy to')
  assert.deepEqual(
    choice.options.map(option => option.textContent),
    ['Choose a Universe', 'My Universe · This computer', 'Work · This computer']
  )
  assert.deepEqual(actions(question), ['Cancel', 'Copy'])

  await press(question, 'Copy')
  assert.equal(alertOf(question), 'Choose the Universe to copy to.')
  assert.equal(other.store.versions.length, 1)

  choice.value = '1'
  await press(question, 'Copy')
  const [copied] = (await other.document()).universes[0].entries
  assert.equal(copied.title, 'Roses')
  assert.equal(copied.source, 'Universe abcd1234')
  assert.equal(copied.original.name, 'plan.txt')
  assert.deepEqual((await other.document()).entries, [])
  assert.equal(sheets().length, 0)
  assert.deepEqual(events, ['closed', 'say: Copied to This computer.'])
})

test('by keyboard alone', async () => {
  const {show, saved, from} = await world()
  // Enter on the planet opens it, Enter on Edit opens the editor, Enter in a field saves, Escape closes.
  const preview = await show('entry', E2)
  assert.equal(document.activeElement, preview.querySelector('h2'))
  const editor = await press(preview, 'Edit')
  typed(document.activeElement, 'Tulips in spring')
  const again = await submit(editor)
  assert.equal((await saved()).entries[1].title, 'Tulips in spring')
  assert.equal(titleOf(again), 'Tulips in spring')
  assert.equal(document.activeElement, again.querySelector('h2'))
  await escape(again)
  assert.equal(document.activeElement, from.planet)

  const theme = await show('theme', T1, from.theme)
  typed(document.activeElement, 'Blooms')
  await submit(theme)
  assert.equal((await saved()).themes[0].title, 'Blooms')
  assert.equal(sheets().length, 0)
  assert.equal(document.activeElement, from.theme)
})

test('one action row, one form of Delete, after Cancel where there is one', async () => {
  const {show} = await world()
  const seen = []
  const preview = await show('entry', E1)
  seen.push(preview, await press(preview, 'Delete'))
  await press(top(), 'Cancel')
  seen.push(await press(preview, 'Edit'))
  const theme = await show('theme', T1)
  seen.push(theme, await press(theme, 'Delete'))
  await press(top(), 'Cancel')
  const line = await show('line', L1)
  seen.push(line, await press(line, 'Remove connection'))
  assert.equal(seen.length, 7)
  for (const dialog of seen) {
    assert.equal(dialog.querySelectorAll('footer').length, 1)
    const word = dialog === line ? 'Remove connection' : 'Delete'
    assert.equal(
      dialog.querySelector('footer').children.find(node => node.textContent !== 'Cancel'),
      named(dialog, word)
    )
    assert.equal(named(dialog, word).className, 'luma-modal-action danger')
    if (dialog.getAttribute('data-kind') === 'confirm') assert.deepEqual(actions(dialog), ['Cancel', 'Delete'])
  }
})

test('mode view: an entry, a theme and a line are shown and nothing can be changed', async () => {
  const {show, dialogs} = await world({mode: 'view', more: {destination: async () => null}})
  const preview = await show('entry', E1)
  assert.deepEqual(
    preview.querySelectorAll('button').map(button => button.textContent.trim()),
    ['', 'Open source', 'Tulips', 'Download original']
  )
  assert.deepEqual(actions(preview), [])
  for (const [kind, item] of [
    ['theme', TW],
    ['line', L1]
  ]) {
    const shown = await show(kind, item)
    assert.equal(shown.getAttribute('data-kind'), 'preview')
    assert.equal(shown.querySelectorAll('input').length, 0)
    assert.deepEqual(actions(shown), [])
  }
  dialogs.dispose()
  assert.equal(sheets().length, 0)
  dialogs.open('new-entry', null, null)
  await settle()
  assert.equal(sheets().length, 0)
})

test('an entry that the person closed is not opened again by the next change, and dirty and park of the page ask the new dialogs too', async () => {
  const {opened, SHELL} = await world()
  const host = document.createElement('div')
  document.body.append(host)
  const maps = []
  const mount = mountUniverse(host, {
    opened,
    universe: null,
    mode: 'edit',
    entry: null,
    SHELL,
    tools: {
      dialogs: createUniverseDialogs,
      map(ports) {
        maps.push(ports)
        return {draw() {}, focus() {}, undo() {}, redo() {}, dispose() {}}
      }
    },
    onClose() {}
  })
  await settle()
  const [map] = maps

  map.open('entry', E1)
  await settle()
  assert.equal(titleOf(top()), 'Roses')
  // A change while it is open draws it again, as before.
  map.changed()
  await settle()
  assert.equal(titleOf(top()), 'Roses')
  await escape(top())
  assert.equal(sheets().length, 0)
  map.changed()
  await settle()
  assert.equal(sheets().length, 0)

  // A parked page has no dialog, and the entry is there again when the page comes back.
  map.open('entry', E2)
  await settle()
  mount.park()
  assert.equal(sheets().length, 0)
  mount.update()
  await settle()
  assert.equal(titleOf(top()), 'Tulips')
  await escape(top())

  assert.equal(mount.dirty(), false)
  map.open('new-entry')
  await settle()
  typed(labelled(top(), 'Title'), 'Unsaved words')
  assert.equal(mount.dirty(), true)
  mount.dispose()
  assert.equal(sheets().length, 0)
})

test('a learning proposal becomes an entry only by Save, and then leaves the list', async () => {
  const {show, saved} = await world({
    graph: {...graphOf(), proposals: [{id: 'p1', title: 'Cut late', text: 'Cut after the frost', theme: 'Pruning'}]}
  })
  const review = await show('proposal', 'p1')
  assert.equal(titleOf(review), 'Review lesson')
  assert.equal(labelled(review, 'Title').value, 'Cut late')
  assert.equal(labelled(review, 'New theme').value, 'Pruning')
  assert.equal((await saved()).proposals.length, 1)
  await submit(review)
  const graph = await saved()
  assert.deepEqual(graph.proposals, [])
  assert.equal(graph.entries.at(-1).title, 'Cut late')
  assert.equal(graph.entries.at(-1).text, 'Cut after the frost')
  assert.equal(graph.themes.at(-1).title, 'Pruning')
})

// What the four built-in parts of the map have read.
const NOTE = id(4, 1)
const builtins = () => {
  const items = {
    workflows: [{id: 'rowFlow', title: 'Morning', steps: 2}],
    notes: [{id: NOTE, title: 'Soil'}],
    goals: [{id: 'rowGoal', title: 'Dig', body: {status: 'planned'}}],
    schedules: [{id: 'rowPlan', title: 'Water', body: {status: 'paused'}}]
  }
  return {node: key => ({items: items[key], total: 1, loaded: true, failed: false}), press() {}}
}
const linkOf = dialog => dialog.querySelectorAll('a')[0]

test('the card of a node says what it is and links to its page where it has one', async () => {
  const {show, went, from} = await world({builtin: builtins()})
  for (const [point, href] of [
    ['workflows', '/workflows'],
    ['notes', '/notes'],
    ['goals', '/goals'],
    ['schedules', '/schedules'],
    ['star:workflows:rowFlow', '/workflows/rowFlow'],
    ['star:notes:' + NOTE, '/notes/' + NOTE],
    ['star:goals:rowGoal', '/goals/rowGoal'],
    ['star:schedules:rowPlan', '/schedules/rowPlan'],
    [E1, '/universes/' + E1],
    ['system', null],
    ['intelligence', null],
    ['theme:' + T1, null]
  ]) {
    const card = await show('about', point)
    assert.equal(sheets().length, 1, point)
    assert.ok(card.querySelector('p').textContent, point)
    assert.equal(linkOf(card)?.getAttribute('href') ?? null, href, point)
    await escape(card)
    assert.equal(document.activeElement, from.planet, point)
  }
  assert.deepEqual(went, [])
})

test('the link of a card opens a new tab in a browser and the same window in an app without tabs', async () => {
  const tabs = []
  for (const [shell, href, target] of [
    [{surface: 'portal'}, '/workspace/goals/rowGoal', '_blank'],
    [{openTab: path => tabs.push(path)}, '/goals/rowGoal', '_blank'],
    [{}, '/goals/rowGoal', null]
  ]) {
    const went = []
    const {show} = await world({builtin: builtins(), shell: {...shell, go: (...given) => went.push(given)}})
    const link = linkOf(await show('about', 'star:goals:rowGoal'))
    assert.equal(link.getAttribute('href'), href)
    assert.equal(link.getAttribute('target'), target)
    if (shell.surface === 'portal') assert.equal(link.onclick ?? null, null)
    else link.click()
    await settle()
    assert.deepEqual(went, shell.surface || shell.openTab ? [] : [['goals', {open: 'rowGoal'}, true]])
  }
  assert.deepEqual(tabs, ['/goals/rowGoal'])
})
