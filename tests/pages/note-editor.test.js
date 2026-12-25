// Contract 5.11, 6, THE EDITOR: today's editor with the options store, blocks, take and player, over a scripted
// store. The page is the real one. The recorder, the transcript pane and the drawing are doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {fakeDocument, flush} from './dom.js'

const file = name => new URL('../../web/' + name, import.meta.url).href
const double = source => 'data:text/javascript,' + encodeURIComponent(source)
const served = {
  '/icons.js': double('export default new Proxy({}, {get: () => ""})'),
  '/note-previews.js': double('export const previewHistory = () => ({running: () => false, dispose() {}})'),
  '/note-rich.js': file('note-rich.js'),
  '/note-lines.js': file('note-lines.js'),
  '/note-attachments.js': file('note-attachments.js'),
  '/note-choice.js': file('note-choice.js'),
  '/note-source.js': double(
    'export const noteSource = () => ({dirty: false, reading: false, open() {}, dispose() {}, setBusy() {}})'
  ),
  // It keeps what it was given, and counts what would start a capture.
  '/note-recorder.js': double(`export function noteRecorder(host, options) {
    const root = document.createElement('section')
    root.className = 'note-recorder'
    root.dataset.state = 'idle'
    host.append(root)
    const api = {options, root, busy: false, hasDraft: false, state: 'idle', opened: [], stopped: 0, sources: '',
      duration: '00:01', open: mode => api.opened.push(mode), stop: () => api.stopped++, excerpt: () => null,
      dispose() {}}
    globalThis.recorders.push(api)
    return api
  }`),
  '/workflows.js': double(
    `export * from ${JSON.stringify(file('references.js'))}\nexport const mentionField = () => ({})`
  ),
  '/agent-routing.js': double('export const writingOptions = () => {}'),
  '/diagram.js': double(`export const diagramPreview = () => {
    const svg = document.createElement('svg')
    svg.setAttribute('aria-label', '2 boxes')
    svg.getBBox = () => ({x: 0, y: 0, width: 0, height: 0})
    svg.getClientRects = () => []
    return svg
  }
  export const editDiagram = async () => null
  export const diagramReader = svg => svg`)
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})

let selection, windowListeners, copied
globalThis.getSelection = () => selection
globalThis.requestAnimationFrame = run => setImmediate(run)
globalThis.cancelAnimationFrame = () => {}
globalThis.innerWidth = 1200
globalThis.innerHeight = 800
globalThis.InputEvent = class extends Event {
  constructor(type, init) {
    super(type, init)
    Object.assign(this, {inputType: init?.inputType})
  }
}
globalThis.Option = class {
  constructor(label, value) {
    const option = document.createElement('option')
    option.textContent = label
    option.value = value
    return option
  }
}
globalThis.ResizeObserver = globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
}
globalThis.location = {hash: '', pathname: '/notes'}
globalThis.history = {pushState() {}, replaceState() {}}
globalThis.window = {
  addEventListener: (type, run) => (windowListeners[type] ??= new Set()).add(run),
  removeEventListener: (type, run) => windowListeners[type]?.delete(run)
}
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {onLine: true, clipboard: {writeText: async text => void copied.push(text)}}
})

const {notePage} = await import('../../web/note-editor.js')

const noteId = '11111111-1111-4111-8111-111111111111'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const fence = ['```luma-diagram', 'canvas 960 600', 'A box 0 0 132 64 "a"', '```'].join('\n')

// A STORE of Contract 5.11, 6 that answers from a map and says what the test sets.
function scriptedStore(rows = []) {
  const notes = new Map(rows.map(row => [row.id, row]))
  const listeners = new Set()
  const waiting = []
  let revision = 1
  const store = {
    notes,
    asked: [],
    resolved: [],
    flushed: [],
    claims: [],
    labels: new Map(),
    choices: new Map(),
    slow: false,
    held: false,
    saved: null,
    async request(data) {
      store.asked.push(data)
      if (store.slow) await new Promise(done => waiting.push(done))
      if (data.op !== 'create' && data.op !== 'edit') return {}
      const id = data.id ?? data.draftId
      const note = {...notes.get(id), id, text: data.text, version: 'r:' + ++revision + ':1'}
      notes.set(id, note)
      store.saved?.(note)
      store.emit({id})
      return {saved: {...note}}
    },
    async open(id) {
      if (!notes.has(id)) throw Object.assign(Error('This note is no longer available.'), {status: 404})
      return {...notes.get(id)}
    },
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    state: id => store.labels.get(id) ?? (notes.has(id) ? 'Saved' : null),
    choice: id => store.choices.get(id) ?? null,
    async resolve(id, choice) {
      store.resolved.push([id, choice])
      return {ok: true}
    },
    async flush(id) {
      store.flushed.push(id)
    },
    async claim(id, given) {
      store.claims.push({id, ...given})
      return store.held && !given.take ? null : () => store.claims.push({id, released: true})
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event)
    },
    answer() {
      waiting.shift()?.()
    }
  }
  return store
}

const timed = new WeakSet()

// The page of a note in a document, with the hands of a person.
async function mounted(t, {note = null, mac = false, ...options} = {}) {
  if (!timed.has(t)) t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_800_000_000_000})
  timed.add(t)
  globalThis.document = fakeDocument({markup: true})
  document.documentElement = document.createElement('html')
  if (mac) document.documentElement.dataset.lumaMeeting = 'available'
  document.getSelection = () => selection
  windowListeners = {}
  copied = []
  globalThis.recorders = []
  selection = {
    anchorNode: null,
    focusNode: null,
    anchorOffset: 0,
    focusOffset: 0,
    isCollapsed: true,
    rangeCount: 0,
    removeAllRanges() {},
    setBaseAndExtent(a, x, b, y) {
      Object.assign(this, {anchorNode: a, anchorOffset: x, focusNode: b, focusOffset: y})
      this.isCollapsed = a === b && x === y
    },
    getRangeAt: () => ({
      cloneRange: () => ({collapse() {}, getBoundingClientRect: () => ({height: 1, top: 20, bottom: 40})})
    })
  }
  const alerts = Object.assign(document.createElement('div'), {id: 'alerts'})
  const host = document.createElement('div')
  document.body.append(alerts, host)
  const today = [],
    closed = []
  const page = notePage(host, {
    note,
    autosave: true,
    publishV1: true,
    request: async (...sent) => {
      today.push(sent)
      return {saved: {id: sent[0].id ?? sent[0].draftId, text: sent[0].text, version: 'v' + today.length, draft: true}}
    },
    filters: () => ({}),
    refresh() {},
    closed: (...given) => closed.push(given),
    reopen() {},
    ...options
  })
  const root = host.querySelector('.note-editor')
  const draft = root.querySelector('.ne-draft')
  const surface = root.querySelector('.ne-rich')
  Object.assign(surface, {scrollTop: 0, clientHeight: 600, scrollHeight: 100000})
  surface.getBoundingClientRect = () => ({top: 0, bottom: 600})
  const send = (type, event = {}) => {
    const sent = {preventDefault() {}, stopPropagation() {}, cancelable: true, target: surface, ...event}
    surface.dispatch(type, sent)
    return sent
  }
  const view = {
    page,
    host,
    root,
    draft,
    surface,
    today,
    closed,
    send,
    recorder: globalThis.recorders[0],
    type(text) {
      for (const sign of text) send('beforeinput', {inputType: 'insertText', data: sign})
    },
    // The caret moves, as a press or an arrow key moves it: into the words of a line that is drawn as it is written.
    caret(at) {
      let from = 0
      for (const node of surface.all().filter(one => one.tag === '#text' && one.own)) {
        const start = draft.value.indexOf(node.own, from)
        from = start + node.own.length
        if (at < start || at > from) continue
        surface.focus()
        selection.setBaseAndExtent(node, at - start, node, at - start)
        document.dispatch('selectionchange')
        return
      }
      assert.fail('no drawn text at ' + at)
    },
    key: (name, more = {}) => send('keydown', {key: name, ...more}),
    at: () => [draft.selectionStart, draft.selectionEnd],
    label: () => root.querySelector('.ne-sync').textContent,
    buttons: () => root.querySelectorAll('.nc-button').map(button => button.textContent),
    press: label =>
      root
        .querySelectorAll('button')
        .find(button => button.textContent === label)
        .click(),
    // The time of the autosave passes, and what it began runs to its end.
    async saved() {
      t.mock.timers.tick(1350)
      await flush()
    }
  }
  await flush()
  return view
}

const stored = text => ({id: noteId, text, version: 'r:1:0', draft: true})

test('typing at the start, in the middle and at the end during a slow save over a scripted store: every key is in the text, and the caret stays', async t => {
  const store = scriptedStore([stored('one two')])
  const view = await mounted(t, {note: stored('one two'), store, blocks: true})
  view.caret(7)
  view.type('A')
  store.slow = true
  t.mock.timers.tick(1350)
  await flush()
  assert.deepEqual(
    store.asked.map(data => data.text),
    ['one twoA']
  )
  view.caret(0)
  view.type('B')
  view.caret(5)
  view.type('C')
  view.caret(view.draft.value.length)
  view.type('D')
  assert.equal(view.draft.value, 'Bone CtwoAD')
  const caret = view.at()
  store.answer()
  await flush()
  assert.equal(view.draft.value, 'Bone CtwoAD')
  assert.deepEqual(view.at(), caret)
  assert.equal(view.label(), 'Saving…')
  store.slow = false
  await view.saved()
  assert.equal(store.asked.at(-1).text, 'Bone CtwoAD')
  assert.equal(store.asked.at(-1).id, noteId)
  assert.equal(view.label(), 'Draft saved')
  assert.deepEqual(view.at(), caret)
})

test('the labels in order, also offline and when an edit is not accepted, with its three ways out', async t => {
  const store = scriptedStore([stored('words')])
  const view = await mounted(t, {note: stored('words'), store, blocks: true})
  const seen = [view.label()]
  store.saved = () => store.labels.set(noteId, 'Saved on this device')
  view.caret(5)
  view.type('!')
  seen.push(view.label())
  await view.saved()
  seen.push(view.label())
  // A late answer of an older save says nothing over newer typing.
  view.type('?')
  store.labels.set(noteId, 'Saved')
  store.emit({})
  seen.push(view.label())
  await view.saved()
  store.labels.set(noteId, 'Saved')
  store.emit({})
  await flush()
  seen.push(view.label())
  assert.deepEqual(seen, ['Draft saved', 'Saving…', 'Saved on this device', 'Saving…', 'Draft saved'])

  store.saved = () => store.labels.set(noteId, 'Offline. Saved on this device')
  view.type('.')
  await view.saved()
  assert.equal(view.label(), 'Offline. Saved on this device')

  const refused = {kind: 'refused', id: 'op-1', item: noteId, code: 'invalid_input', mine: 'words!?.', theirs: null}
  store.labels.set(noteId, 'Not accepted')
  store.choices.set(noteId, {...refused, reason: 'It was not accepted.', base: null, file: null})
  store.emit({id: noteId})
  await flush()
  assert.equal(view.label(), 'Not accepted')
  assert.equal(view.root.querySelector('.ne-sync').classList.contains('ne-error'), true)
  assert.equal(view.root.querySelector('.nc-said').textContent, 'It was not accepted.')
  assert.deepEqual(view.buttons(), ['Save as a new note', 'Copy the text', 'Drop this change'])
  view.press('Copy the text')
  await flush()
  assert.deepEqual(copied, ['words!?.'])
  view.press('Drop this change')
  await flush()
  assert.deepEqual(store.resolved, [])
  view.press('Press again to drop it')
  view.press('Save as a new note')
  await flush()
  assert.deepEqual(store.resolved, [
    [noteId, 'discard'],
    [noteId, 'new']
  ])
})

test('a change from elsewhere comes in only when nothing waits, and the caret stays at its words. With something waiting: one choice card', async t => {
  const first = 'A paragraph. '.repeat(20) + '\n\nbeta gamma\n'
  const store = scriptedStore([stored(first)])
  const view = await mounted(t, {note: stored(first), store, blocks: true})
  view.caret(first.indexOf('gamma'))
  const elsewhere = 'new\n\n' + first
  store.notes.set(noteId, {...stored(elsewhere), version: 'r:2:0'})
  store.emit({})
  await flush()
  assert.equal(view.draft.value, elsewhere)
  assert.equal(view.draft.value.slice(view.draft.selectionStart), 'gamma\n')
  assert.equal(view.label(), 'Draft saved')
  assert.deepEqual(store.asked, [])

  // Something of this device waits: the text of elsewhere stays out.
  view.type('my ')
  const mine = view.draft.value
  const theirs = 'theirs\n\n' + elsewhere
  store.notes.set(noteId, {...stored(theirs), version: 'r:3:0'})
  store.emit({})
  await flush()
  assert.equal(view.draft.value, mine)
  // The coordinator holds the edit: the copy has their text, and the store has a question.
  store.saved = () => {
    store.notes.set(noteId, {...stored(theirs), version: 'r:4:0'})
    store.labels.set(noteId, 'Needs your choice')
    store.choices.set(noteId, {kind: 'edit', id: 'held-1', item: noteId, mine, theirs, base: elsewhere, file: null})
  }
  await view.saved()
  store.emit({})
  store.emit({id: noteId})
  await flush()
  assert.equal(view.draft.value, mine)
  assert.equal(view.label(), 'Needs your choice')
  assert.equal(view.root.querySelectorAll('.nc-card').length, 1)
  assert.deepEqual(view.buttons(), ['Keep both', 'Use mine', 'Keep theirs', 'Compare'])
  view.press('Keep theirs')
  await flush()
  assert.deepEqual(store.resolved, [[noteId, 'discard']])
  store.choices.delete(noteId)
  store.labels.set(noteId, 'Saved')
  store.emit({id: noteId})
  await flush()
  assert.equal(view.root.querySelectorAll('.nc-card').length, 0)
  assert.equal(view.draft.value, theirs)
})

const take = {id: 'take-1', name: 'take.webm', mime: 'audio/webm', kind: 'audio', size: 10, fingerprint: 'f', anchor: 0}
const limits = {maxFiles: 10, maxFile: 1000, chunkSize: 1000, recordings: true, anchors: true}

function players() {
  const made = []
  const createPlayer = given => {
    const player = {given, played: 0, element: document.createElement('div'), play: () => player.played++}
    Object.assign(player, {seek() {}, set() {}, dispose() {}})
    made.push(player)
    return player
  }
  return {made, createPlayer}
}

test('no Select in the note and in the pane. Recording and file are selected, named and not started', async t => {
  const text = 'before\n' + fence + '\nafter'
  const note = {...stored(text), attachments: [take]}
  const store = scriptedStore([note])
  const {made, createPlayer} = players()
  const asked = []
  const speech = new Proxy(
    {},
    {
      get:
        (_, name) =>
        (...given) =>
          void asked.push(name)
    }
  )
  const more = {workspace: 'w1', speech}
  const view = await mounted(t, {note, store, blocks: true, player: createPlayer, attachmentsV1: limits, ...more})
  await import('/diagram.js')
  await flush()
  assert.ok(view.root.querySelector('.ne-diagram'))
  assert.equal(view.root.querySelector('.ne-select-diagram'), null)
  assert.equal(view.root.querySelector('.ne-select-media'), null)

  view.recorder.hasDraft = true
  view.root.querySelector('.ne-return-audio').click()
  const pane = view.root.querySelector('.note-audio')
  const opened = view.recorder.opened.length
  assert.equal(pane.hidden, false)
  assert.equal(view.root.querySelector('.ne-select-media'), null)
  assert.equal(pane.getAttribute('aria-label'), 'Recording')
  pane.dispatch('click', {target: pane})
  assert.equal(pane.getAttribute('aria-current'), 'true')
  assert.ok('data-note-selected' in pane.attributes)

  const row = view.root.querySelectorAll('.nf-row').find(one => one.dataset.fileId === 'take-1')
  assert.equal(row.getAttribute('aria-label'), 'Recording take.webm')
  row.dispatch('click', {target: row})
  assert.ok('data-note-selected' in row.attributes)
  assert.equal(row.getAttribute('aria-current'), 'true')
  assert.equal('data-note-selected' in pane.attributes, false)
  assert.equal(pane.getAttribute('aria-current'), null)
  // workspace and speech are handed on as they come: a copy names the workspace, and the recording asks speech for its transcript.
  const data = new Map()
  row.dispatch('copy', {target: row, clipboardData: {setData: (kind, value) => data.set(kind, value)}})
  assert.equal(JSON.parse(data.get('web application/x-luma-note')).workspace, 'w1')
  row.querySelector('.nf-again').click()
  await flush()
  assert.ok(asked.includes('request'))
  // Nothing was started, loaded or played by a selection.
  assert.equal(view.recorder.opened.length, opened)
  assert.deepEqual(
    made.map(player => player.played),
    made.map(() => 0)
  )
  assert.deepEqual(store.asked, [])
  assert.deepEqual(view.today, [])
})

test('switch, park and close flush first. Undo is not joined over another edit', async t => {
  const store = scriptedStore([stored('note')])
  let view = await mounted(t, {note: stored('note'), store, blocks: true})
  view.caret(4)
  view.type(' switched')
  let resumed = 0
  view.page.requestClose(() => resumed++)
  await flush()
  assert.equal(store.asked.at(-1).text, 'note switched')
  assert.deepEqual([view.closed.length, resumed], [1, 1])

  view = await mounted(t, {note: stored('note'), store, blocks: true})
  view.caret(4)
  view.type(' parked')
  view.host.scrollTop = 120
  view.recorder.busy = true
  view.recorder.state = 'recording'
  const before = view.at()
  assert.equal(view.page.park(), true)
  await flush()
  assert.equal(store.asked.at(-1).text, 'note parked')
  view.host.scrollTop = 0
  view.page.resume()
  await flush()
  assert.deepEqual(view.at(), before)
  assert.equal(view.host.scrollTop, 120)
  view.recorder.busy = false
  view.key('z', {metaKey: true})
  assert.equal(view.draft.value, 'note')

  view = await mounted(t, {note: stored('note'), store, blocks: true})
  view.caret(4)
  view.type(' hidden')
  for (const run of windowListeners.pagehide) run({})
  assert.equal(store.asked.at(-1).text, 'note hidden')
  view.type(' and closed')
  view.page.dispose()
  assert.equal(store.asked.at(-1).text, 'note hidden and closed')
  assert.equal(store.asked.at(-1).id, noteId)

  store.notes.set(noteId, stored('note'))
  view = await mounted(t, {note: stored('note'), store, blocks: true})
  view.caret(4)
  view.type('ab')
  await view.saved()
  store.notes.set(noteId, {...stored('top\n\nnoteab'), version: 'r:9:0'})
  store.emit({})
  await flush()
  assert.equal(view.draft.value, 'top\n\nnoteab')
  view.type('cd')
  assert.equal(view.draft.value, 'top\n\nnoteabcd')
  view.key('z', {metaKey: true})
  assert.equal(view.draft.value, 'top\n\nnoteab')
  view.key('z', {metaKey: true})
  assert.equal(view.draft.value, 'noteab')
  view.key('z', {metaKey: true})
  assert.equal(view.draft.value, 'note')
})

test('a composed text waits for its end, and keys alone select the pane of the recording', async t => {
  const store = scriptedStore([stored('word')])
  let view = await mounted(t, {note: stored('word'), store, blocks: true})
  // While a composition runs, a change from elsewhere waits, and the composed text is saved like a key.
  view.caret(4)
  view.send('compositionstart')
  store.notes.set(noteId, {...stored('elsewhere word'), version: 'r:2:0'})
  store.emit({})
  await flush()
  assert.equal(view.draft.value, 'word')
  view.send('compositionend', {data: 'é'})
  assert.equal(view.draft.value, 'wordé')
  await view.saved()
  assert.equal(store.asked.at(-1).text, 'wordé')

  // Keys alone select the pane of the recording and let it go.
  view.recorder.hasDraft = true
  view.root.querySelector('.ne-return-audio').click()
  const pane = view.root.querySelector('.note-audio')
  assert.equal(pane.tabIndex, 0)
  pane.dispatch('keydown', {target: pane, key: 'Enter'})
  assert.equal(pane.getAttribute('aria-current'), 'true')
  pane.dispatch('keydown', {target: pane, key: 'Escape'})
  assert.equal(pane.getAttribute('aria-current'), null)
})

test('a file without an anchor stands with the note at no place in its text, and a time link of another kind opens nothing', async t => {
  const loose = {...take, id: 'take-2', name: 'moved.webm', anchor: undefined}
  const note = {...stored('one\ntwo'), attachments: [take, loose]}
  const view = await mounted(t, {note, store: scriptedStore([note]), blocks: true, attachmentsV1: limits})
  const row = id => view.root.querySelectorAll('.nf-row').find(one => one.dataset.fileId === id)
  assert.equal('data-ne-loose' in row('take-1').attributes, false)
  assert.ok('data-ne-loose' in row('take-2').attributes)
  // A range over the whole text holds the file that has a place in it, and not the other.
  view.draft.setSelectionRange(0, 7)
  document.dispatch('selectionchange')
  assert.ok('data-note-selected' in row('take-1').attributes)
  assert.equal('data-note-selected' in row('take-2').attributes, false)
  assert.equal(await view.page.open({kind: 'note', id: 'take-1', sub: 't=1000'}), false)
  assert.equal(view.page.anchor(), 7)
})

test('with take and the mark of the Mac app: data-take has note, block and place of the caret, the press flushes a new note first, and a second press has another block. Without take the attribute is not there', async t => {
  const store = scriptedStore()
  const given = {scope: 'account workspace'}
  let view = await mounted(t, {store, blocks: true, take: given, mac: true})
  assert.equal(view.recorder.options.take, given)
  view.type('hello')
  view.caret(3)
  const aimed = () => JSON.parse(view.root.querySelector('.note-recorder').dataset.take)
  const first = aimed()
  assert.deepEqual(Object.keys(first), ['note', 'block', 'anchor'])
  assert.match(first.note, uuid)
  assert.match(first.block, uuid)
  assert.equal(first.anchor, 3)
  assert.deepEqual(store.asked, [])

  // The press of Record screen in the Mac app.
  const press = async () => {
    view.caret(view.draft.value.length)
    view.type(' /screen')
    view.root
      .querySelector('.ne-commands')
      .querySelectorAll('div')
      .find(item => item.dataset.command === 'screen')
      .click()
    await flush()
  }
  await press()
  assert.equal(store.asked.length, 1)
  assert.deepEqual(
    [store.asked[0].op, store.asked[0].draftId, store.asked[0].text],
    ['create', first.note, view.draft.value]
  )
  const second = aimed()
  assert.equal(second.note, first.note)
  assert.match(second.block, uuid)
  assert.notEqual(second.block, first.block)
  await press()
  assert.notEqual(aimed().block, second.block)
  assert.equal(view.page.id, first.note)
  assert.equal(await view.page.note(), first.note)

  view = await mounted(t, {store: scriptedStore(), blocks: true, mac: true})
  view.type('hello')
  view.caret(3)
  assert.equal(view.root.querySelector('.note-recorder').dataset.take, undefined)
})

test('a note shows its author, and Drafted by where a connection drafted it', async t => {
  const signed = {...stored('text'), author: {kind: 'owner', id: 'o', label: 'Owner'}}
  const drafted = {...signed, draftedBy: {kind: 'connection', id: 'c', label: 'Desk agent'}}
  let view = await mounted(t, {note: drafted, store: scriptedStore([stored('text')]), blocks: true})
  const line = () => view.root.querySelector('.ne-byline')
  assert.equal(line().textContent, 'Owner · Drafted by Desk agent')
  assert.equal(line().hidden, false)
  // The owner's own save keeps both.
  view.caret(4)
  view.type('s')
  await view.saved()
  assert.equal(line().textContent, 'Owner · Drafted by Desk agent')

  view = await mounted(t, {note: {...signed, draftedBy: null}, store: scriptedStore([stored('text')]), blocks: true})
  assert.equal(line().textContent, 'Owner')
  const member = {...stored('text'), author: {kind: 'member', id: 'm', label: 'none'}, draftedBy: null}
  view = await mounted(t, {note: member, store: scriptedStore([stored('text')]), blocks: true})
  assert.equal(line().hidden, true)
})

test('a note that another tab edits is read here until Edit here, and a note that is taken away is read', async t => {
  const store = scriptedStore([stored('text')])
  store.held = true
  const view = await mounted(t, {note: stored('text'), store, blocks: true})
  const bar = view.root.querySelector('.ne-reading')
  assert.equal(bar.hidden, false)
  view.caret(4)
  view.type('x')
  assert.equal(view.draft.value, 'text')
  // The other tab saved and let go: its text is taken before a key is.
  store.notes.set(noteId, {...stored('text of the other tab'), version: 'r:2:0'})
  view.press('Edit here')
  await flush()
  assert.equal(bar.hidden, true)
  assert.equal(store.claims.at(-1).take, true)
  assert.equal(view.draft.value, 'text of the other tab')
  view.caret(4)
  view.type('!')
  assert.equal(view.draft.value, 'text! of the other tab')
  // What this tab typed is what the flush of its claim saves.
  await store.claims.at(-1).flush()
  assert.equal(store.asked.at(-1).text, 'text! of the other tab')
  store.emit({id: noteId, lost: true})
  assert.equal(bar.hidden, false)
  view.type('?')
  assert.equal(view.draft.value, 'text! of the other tab')
})

test('a note that is deleted from its page is not written back by a save that comes late, and is kept for Undo', async t => {
  const store = scriptedStore([stored('Buy tea')])
  const asked = []
  window.LumaModal = {confirm: async question => (asked.push(question.action), true)}
  const view = await mounted(t, {note: stored('Buy tea'), store})
  view.caret(7)
  view.type(' now')
  view.press('Delete')
  await flush()
  await view.saved()
  assert.deepEqual(asked, ['Delete'])
  const ops = store.asked.map(data => data.op)
  // What was typed went to the note before it went, and nothing follows the removal.
  assert.equal(ops.at(-1), 'remove')
  assert.equal(store.notes.get(noteId).text, 'Buy tea now')
  // The page hands the list the ID, for Undo.
  assert.equal(view.closed.at(-1)[3], noteId)
})

const writer = {
  enabled: true,
  canCustomize: true,
  name: 'Model',
  revision: 'w1',
  external: false,
  provider: 'p1',
  providers: [{id: 'p1', name: 'Model', revision: 'w1', external: false}]
}

// A note with words highlighted in its Markdown, and the small popup at them.
async function highlighted(t) {
  const store = scriptedStore([stored('one two three')])
  const request = store.request.bind(store)
  store.request = async data => (data.op === 'insights' ? (store.asked.push(data), {text: 'TWO'}) : request(data))
  const view = await mounted(t, {note: stored('one two three'), store, writing: writer})
  const select = async (from, to) => {
    view.draft.focus()
    view.draft.setSelectionRange(from, to)
    document.dispatch('selectionchange')
    t.mock.timers.tick(250)
    await flush()
  }
  return {view, store, select, popup: () => view.root.querySelector('.ne-ask')}
}

test('highlighted words get the Ask popup, a caret does not, and only they are sent. Replace changes them and Undo restores', async t => {
  const {view, store, select, popup} = await highlighted(t)
  await select(5, 5)
  assert.equal(popup().hidden, true)
  await select(4, 7)
  popup().querySelector('.ne-ask-open').click()
  popup().querySelector('.ne-ask-chip').click()
  await flush()
  const sent = store.asked.find(data => data.op === 'insights')
  assert.equal(sent.text, 'two')
  assert.equal(view.draft.value, 'one two three')
  view.press('Replace')
  assert.equal(view.draft.value, 'one TWO three')
  view.root.querySelector('.ne-undo').click()
  assert.equal(view.draft.value, 'one two three')
})

test('Replace is refused after the highlighted words changed', async t => {
  const {view, select, popup} = await highlighted(t)
  await select(4, 7)
  popup().querySelector('.ne-ask-open').click()
  popup().querySelector('.ne-ask-chip').click()
  await flush()
  view.draft.value = 'one 2wo three'
  view.press('Replace')
  assert.equal(view.draft.value, 'one 2wo three')
  assert.match(popup().textContent, /was not replaced/)
})
