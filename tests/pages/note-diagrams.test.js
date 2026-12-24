// Contract 5.16 in the note editor: Ask AI on a drawing asks in words with a review, shows the change of the card,
// and Replace answers the card. The editor is the real one over a scripted store and a scripted client. The
// drawing module is a double that keeps what it was asked to draw and to edit.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {patchDiagram} from '../../web/diagram-patch.js'
import {indexBlocks, patchText} from '../../web/note-blocks.js'
import {parse} from '../../web/references.js'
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
  '/note-recorder.js': double(`export function noteRecorder(host) {
    const root = document.createElement('section')
    root.className = 'note-recorder'
    host.append(root)
    return {root, busy: false, hasDraft: false, state: 'idle', open() {}, stop() {}, excerpt: () => null, dispose() {}}
  }`),
  '/workflows.js': double(
    `export * from ${JSON.stringify(file('references.js'))}\nexport const mentionField = () => ({})`
  ),
  '/agent-routing.js': double('export const writingOptions = () => {}'),
  // It draws every block as a picture that names its source, and an editor stays open until the test ends it.
  '/diagram.js': double(`export const diagramPreview = block => {
    const svg = document.createElement('svg')
    svg.setAttribute('aria-label', '1 box')
    svg.dataset.source = block
    svg.getBBox = () => ({x: 0, y: 0, width: 0, height: 0})
    svg.getClientRects = () => []
    return svg
  }
  export const editDiagram = options => new Promise(end => globalThis.editors.push({options, end}))
  export const diagramReader = svg => svg`)
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})

let selection, windowListeners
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
  value: {onLine: true, clipboard: {writeText: async () => {}}}
})

const {notePage} = await import('../../web/note-editor.js')

const noteId = '11111111-1111-4111-8111-111111111111'
const fence = label => ['```luma-diagram', 'canvas 960 600', `A box 0 0 132 64 "${label}"`, '```'].join('\n')
const text = `Intro\n\n${fence('a')}\n\nEnd\n`
const writing = {
  enabled: true,
  canCustomize: true,
  name: 'Model',
  revision: 'w1',
  external: false,
  provider: 'p1',
  providers: [{id: 'p1', name: 'Model', revision: 'w1', external: false}]
}

// The coordinator of the test: one note, its blocks with IDs of its own, and the cards of its drafts.
function coordinator(first) {
  let made = 0
  const ids = {newId: () => 'blk' + ++made, revision: 1}
  const held = {text: first, revision: 1, index: indexBlocks(first, ids), listeners: new Set(), card: null}
  const diagram = () => held.index.blocks.find(block => block.kind === 'diagram')
  const set = next => {
    held.text = next
    held.revision++
    made = 0
    held.index = indexBlocks(next, {...ids, revision: held.revision})
  }
  const store = {
    asked: [],
    insights: 'Model words',
    async request(data) {
      store.asked.push(data)
      if (data.op === 'insights') return {text: store.insights, model: 'Model'}
      if (data.op !== 'create' && data.op !== 'edit') return {}
      set(data.text)
      for (const listener of [...held.listeners]) listener({id: noteId})
      return {saved: {id: noteId, text: held.text, version: 'r:' + held.revision + ':0', draft: true}}
    },
    open: async () => ({id: noteId, text: held.text, version: 'r:' + held.revision + ':0', draft: true}),
    on(listener) {
      held.listeners.add(listener)
      return () => held.listeners.delete(listener)
    },
    state: () => 'Saved',
    choice: () => null,
    async resolve() {
      return {ok: true}
    },
    async flush() {},
    claim: async () => () => {}
  }
  const card = label => ({
    handoff: 'hand_1',
    digest: 'digest_' + label,
    control: 'save-discard',
    state: 'open',
    card: {patch: {title: null, changes: [{op: 'set-label', node: diagram().id + '.A', label}]}}
  })
  const engine = {
    calls: [],
    asked: [],
    answers: [],
    // What the next press hears, in order. Without one a Save is done by the patch of the card that stands.
    replies: [],
    async call(entry, input) {
      engine.calls.push({entry, input})
      if (entry === 'inspect') return {data: [{kind: 'card', value: held.card}]}
      assert.equal(entry, 'notes.open')
      return {
        head: {revision: held.revision},
        body: {diagrams: [{id: diagram()?.id, title: '', mark: 3, from: null}]},
        blocks: held.index.blocks,
        from: 0,
        to: held.text.length,
        length: held.text.length,
        text: held.text
      }
    },
    ask(sent) {
      engine.asked.push(sent)
      held.card = card('Changed')
      const result = {state: 'waiting', problem: null, ids: {operation: 'op_1'}, waiting: {handoff: 'hand_1'}}
      return {key: 'key_1', result: Promise.resolve(result)}
    },
    async follow() {
      assert.fail('the run waits already')
    },
    async answer(value, decision) {
      engine.answers.push({digest: value.digest, decision})
      const reply = engine.replies.shift()
      if (reply) return reply()
      if (decision === 'save') {
        const patched = patchText(held.text, held.index, value.card.patch.changes, {
          diagram: patchDiagram,
          diagrams: [{id: diagram().id, mark: 3}]
        })
        assert.equal(patched.ok, true)
        set(patched.text)
      }
      return {state: 'done', problem: null}
    }
  }
  return {store, engine, held, set, card, diagram}
}

// The page of the note in a document, with the hands of a person.
async function mounted(t, {v1 = true, first = text} = {}) {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_800_000_000_000})
  globalThis.document = fakeDocument({markup: true})
  document.documentElement = document.createElement('html')
  document.getSelection = () => selection
  windowListeners = {}
  globalThis.editors = []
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
  const world = coordinator(first)
  const page = notePage(host, {
    note: {id: noteId, text: first, version: 'r:1:0', draft: true},
    autosave: true,
    publishV1: true,
    writing,
    request: async () => assert.fail('the store answers'),
    filters: () => ({}),
    refresh() {},
    closed() {},
    reopen() {},
    store: world.store,
    blocks: true,
    ...(v1 ? {engine: world.engine} : {})
  })
  const root = host.querySelector('.note-editor')
  const draft = root.querySelector('.ne-draft')
  const surface = root.querySelector('.ne-rich')
  Object.assign(surface, {scrollTop: 0, clientHeight: 600, scrollHeight: 100000})
  surface.getBoundingClientRect = () => ({top: 0, bottom: 600})
  await flush()
  const find = name => root.querySelector('.ne-' + name)
  const view = {
    ...world,
    page,
    root,
    draft,
    surface,
    find,
    // Ask AI on what is selected, with a wish in words.
    async ask(wish) {
      find('instructions').value = wish
      find('instructions').dispatchEvent(new Event('input', {bubbles: true}))
      find('generate').click()
      await flush()
    },
    // Rows of the Markdown text are selected and handed to Ask AI.
    select(from, to) {
      draft.setSelectionRange(from, to)
      document.dispatch('selectionchange')
      find('highlight').click()
    },
    area: () => find('change'),
    drawn: () => find('change')?.querySelector('svg')?.dataset.source,
    async press(name) {
      find(name).click()
      await flush()
    }
  }
  return view
}

test('Ask AI on a drawing: the changed area, Replace and Discard on the card. Replace saves by the patch, one undo', async t => {
  const view = await mounted(t)
  view.root.querySelector('.ne-ask-diagram').click()
  await view.ask('Name the box')
  // One request in words with a review, about the drawing by its ID, with the note pinned at its revision.
  assert.equal(view.engine.asked.length, 1)
  const [{action, review, input}] = view.engine.asked
  assert.deepEqual([action, review], ['luma.ask', true])
  assert.deepEqual(input.references, [{kind: 'note', id: noteId, revision: 1}])
  assert.ok(input.text.startsWith('Name the box\n'))
  const [{reference}] = parse(input.text)
  assert.deepEqual([reference.kind, reference.id, reference.revision], ['diagram', view.diagram().id, 1])
  // The card: the drawing as the change leaves it, Replace and Discard, and no text of a model to put anywhere.
  assert.equal(view.drawn(), fence('Changed'))
  assert.deepEqual(
    [view.find('replace').hidden, view.find('replace').disabled, view.find('reset').textContent],
    [false, false, 'Discard']
  )
  for (const name of ['append', 'insert', 'copy']) assert.equal(view.find(name).hidden, true)
  assert.equal(view.draft.value, text)
  assert.equal(view.held.text, text)

  await view.press('replace')
  assert.deepEqual(view.engine.answers, [{digest: 'digest_Changed', decision: 'save'}])
  // The coordinator saved by the patch. The page sent no text of its own, and shows what was saved.
  assert.deepEqual(
    view.store.asked.filter(data => data.op === 'edit' || data.op === 'create'),
    []
  )
  assert.equal(view.held.text, text.replace('"a"', '"Changed"'))
  assert.equal(view.draft.value, view.held.text)
  assert.equal(view.area(), null)
  // One undo of the editor gives the drawing of before.
  view.root.querySelector('[data-format=undo]').click()
  assert.equal(view.draft.value, text)

  // Discard answers the card and writes nothing.
  view.root.querySelector('.ne-ask-diagram').click()
  await view.ask('Name the box again')
  assert.equal(view.drawn(), fence('Changed'))
  const before = view.held.text
  await view.press('reset')
  assert.equal(view.engine.answers.at(-1).decision, 'discard')
  assert.deepEqual([view.area(), view.held.text, view.find('result').hidden], [null, before, true])
})

test('rows inside a drawing selected in Markdown mode count as the whole drawing, and no text of a model lands between its rows', async t => {
  const view = await mounted(t)
  view.root.querySelector('[data-format=source]').click()
  const start = text.indexOf('```luma-diagram'),
    end = start + fence('a').length
  const row = text.indexOf('A box')
  view.select(row + 2, row + 9)
  await view.ask('Name the box')
  // The whole drawing was asked about: the block from its first fence to its last.
  const read = view.engine.calls.find(call => call.entry === 'notes.open')
  assert.deepEqual([read.input.from, read.input.to], [start, end])
  assert.equal(view.engine.asked.length, 1)
  assert.equal(view.drawn(), fence('Changed'))
  await view.press('reset')

  // A text of a model, with the caret between two rows of the drawing: it goes behind the drawing.
  view.find('unset').click()
  await view.ask('Say something')
  assert.equal(view.find('result').querySelector('textarea').value, 'Model words')
  view.draft.setSelectionRange(row, row)
  await view.press('insert')
  assert.equal(view.draft.value, text.replace(fence('a'), fence('a') + '\n\nModel words'))
})

test('the note changed meanwhile: a fresh preview or a sentence, and never an old one saved', async t => {
  const view = await mounted(t)
  view.root.querySelector('.ne-ask-diagram').click()
  await view.ask('Name the box')
  assert.equal(view.drawn(), fence('Changed'))
  // The note moved and the ops still fit: the coordinator replaced the card, and the press saved nothing.
  view.engine.replies.push(() => {
    view.held.card = view.card('Fresh')
    return {state: 'blocked', problem: 'card_changed'}
  })
  await view.press('replace')
  assert.equal(view.held.text, text)
  assert.equal(view.drawn(), fence('Fresh'))
  assert.equal(view.find('replace').disabled, false)
  await view.press('replace')
  assert.deepEqual(
    view.engine.answers.map(answer => answer.digest),
    ['digest_Changed', 'digest_Fresh']
  )
  assert.equal(view.held.text, text.replace('"a"', '"Fresh"'))

  // The note moved and the ops fit no longer: the sentence, Replace off, nothing saved, and Discard still there.
  view.root.querySelector('.ne-ask-diagram').click()
  await view.ask('Name it once more')
  const before = view.held.text
  view.engine.replies.push(() => ({state: 'failed', problem: 'stale_revision'}))
  await view.press('replace')
  assert.equal(view.held.text, before)
  assert.match(view.area().textContent, /^The note changed, so this change no longer fits\. Nothing was saved\./)
  assert.deepEqual([view.find('replace').disabled, view.find('reset').textContent], [true, 'Discard'])
  await view.press('reset')
  assert.equal(view.area(), null)
})

test('a drawing opened from a note gets its mark, a watch and a copy, and its save is one edit', async t => {
  const view = await mounted(t)
  view.root.querySelector('.ne-edit-diagram').click()
  await flush()
  const [editor] = globalThis.editors
  assert.deepEqual([editor.options.block, editor.options.mark], [fence('a'), 3])
  // A change of the drawing from elsewhere is told to the open editor, once.
  const told = []
  const stop = editor.options.watch(block => told.push(block))
  view.set(text.replace('"a"', '"b"'))
  view.store.state = () => 'Saved'
  for (const listener of [...view.held.listeners]) listener({id: noteId})
  await flush()
  assert.deepEqual(told, [fence('b')])
  // What the editor gives back takes the place of the drawing as it now stands: one edit of the note.
  const edits = () => view.store.asked.filter(data => data.op === 'edit')
  assert.equal(edits().length, 0)
  editor.end(fence('c'))
  await flush()
  stop()
  assert.equal(view.draft.value, text.replace('"a"', '"c"'))
  t.mock.timers.tick(1350)
  await flush()
  assert.deepEqual(
    edits().map(data => data.text),
    [text.replace('"a"', '"c"')]
  )

  // A copy stands beside the old drawing as a diagram of its own, and the old one stays as it is.
  view.root.querySelector('.ne-edit-diagram').click()
  await flush()
  const second = globalThis.editors[1]
  second.options.copy(fence('d'))
  second.end(null)
  await flush()
  assert.equal(view.draft.value, text.replace(fence('a'), fence('c') + '\n\n' + fence('d')))
})

test('with notes or diagrams at today the picker, Ask AI and Replace do what they do now', async t => {
  const view = await mounted(t, {v1: false})
  view.root.querySelector('.ne-ask-diagram').click()
  await view.ask('Name the box')
  // Today's writing call, a text in the preview, and no Replace for a drawing.
  assert.equal(view.store.asked.filter(data => data.op === 'insights').length, 1)
  assert.deepEqual([view.engine.asked, view.engine.calls], [[], []])
  assert.equal(view.area(), null)
  assert.equal(view.find('result').querySelector('textarea').value, 'Model words')
  assert.equal(view.find('replace').hidden, true)
  assert.equal(view.find('append').hidden, false)
  // The editor of a drawing asks no door for a mark.
  view.root.querySelector('.ne-edit-diagram').click()
  await flush()
  const {mark, watch, copy} = globalThis.editors[0].options
  assert.deepEqual([mark, typeof watch, typeof copy], [0, 'function', 'function'])
})
