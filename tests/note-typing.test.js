import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {noteRows, noteWireBytes} from '../web/note-lines.js'
import {toClipboard} from '../web/note-clipboard.js'
import {fakeDocument} from './pages/dom.js'
import {random} from './support/clock.js'

// The page imports by the paths the server serves. The drawing module is a double: it draws nothing.
const drawing = `export const diagramPreview=()=>{const svg=document.createElement('svg');svg.setAttribute('aria-label','2 boxes');svg.getBBox=()=>({x:0,y:0,width:0,height:0});svg.getClientRects=()=>[];return svg}
export const editDiagram=async()=>{globalThis.opened=(globalThis.opened??0)+1;return null}
export const diagramReader=svg=>svg`
const served = {
  '/workflows.js': new URL('../web/references.js', import.meta.url).href,
  '/note-lines.js': new URL('../web/note-lines.js', import.meta.url).href,
  '/diagram.js': 'data:text/javascript,' + encodeURIComponent(drawing)
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})

let selection
globalThis.getSelection = () => selection
globalThis.requestAnimationFrame = run => setImmediate(run)
globalThis.cancelAnimationFrame = () => {}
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

const {noteRich, keptNote} = await import('../web/note-rich.js')

test('the kept byte count and offsets equal those of the whole text after 2,000 seeded edits', () => {
  const draw = random('s5d-rich')
  const below = n => draw(4).readUInt32BE() % n
  const pieces = ['a', 'b ', '\n', '\n', '\r', '\r\n', '```', '~~~', '\x60', '"', '\\', '\u0001', 'é', '€']
  pieces.push('\ud83d', '\ude00', '- [ ] task', '| x |', '```luma-diagram\n', ' ')
  const made = () => Array.from({length: below(6)}, () => pieces[below(pieces.length)]).join('')
  let text = ''
  const kept = keptNote(text)
  for (let edit = 0; edit < 2000; edit++) {
    const at = below(text.length + 1)
    const cut = below(text.length > 1500 ? 200 : 6)
    text = text.slice(0, at) + made() + text.slice(at + cut)
    assert.equal(kept.change(text), true)
    assert.equal(kept.bytes, noteWireBytes(text), 'bytes after edit ' + edit)
    assert.deepEqual(kept.rows, Array.from(noteRows(text)), 'rows after edit ' + edit)
  }
})

test('a change over the byte limit is refused and leaves the counts as they were', () => {
  const kept = keptNote('abc')
  assert.equal(kept.change('abcdef', 6), false)
  assert.deepEqual([kept.text, kept.bytes], ['abc', 5])
})

function field(value) {
  const draft = document.createElement('textarea')
  Object.assign(draft, {value, selectionStart: 0, selectionEnd: 0, selectionDirection: 'forward', placeholder: ''})
  draft.setSelectionRange = (start, end, dir = 'none') => {
    Object.assign(draft, {selectionStart: start, selectionEnd: end, selectionDirection: dir})
  }
  draft.dispatchEvent = () => true
  document.body.append(draft)
  return draft
}

function editor(text, options = {blocks: true}) {
  globalThis.document = fakeDocument()
  selection = {
    anchorNode: null,
    focusNode: null,
    anchorOffset: 0,
    focusOffset: 0,
    isCollapsed: true,
    setBaseAndExtent(a, x, b, y) {
      Object.assign(this, {anchorNode: a, anchorOffset: x, focusNode: b, focusOffset: y})
      this.isCollapsed = a === b && x === y
    },
    getRangeAt: () => ({
      cloneRange: () => ({collapse() {}, getBoundingClientRect: () => ({height: 1, top: 20, bottom: 40})})
    })
  }
  const draft = field(text)
  const said = []
  const rich = noteRich(draft, {announce: line => said.push(line), blocked: () => false, ...options})
  const surface = rich.surface
  Object.assign(surface, {scrollTop: 0, clientHeight: 600, scrollHeight: 100000})
  surface.getBoundingClientRect = () => ({top: 0, bottom: 600})
  const send = (type, event = {}) => {
    const sent = {preventDefault() {}, stopPropagation() {}, cancelable: true, ...event}
    surface.dispatch(type, sent)
    return sent
  }
  // The text stays and the selection moves, by the editor's own call.
  const select = (start, end = start) => rich.replaceRange(start, end, draft.value.slice(start, end), start, end)
  const key = (name, more = {}) => {
    const sent = send('keydown', {key: name, ...more})
    send('keyup', {key: name, ...more})
    return sent
  }
  const clipboard = (type, held = {}) => {
    const data = new Map(Object.entries(held))
    send(type, {clipboardData: {getData: kind => data.get(kind) ?? '', setData: (kind, v) => data.set(kind, v)}})
    return Object.fromEntries(data)
  }
  return {rich, draft, surface, said, send, select, key, clipboard}
}

const fence = ['```luma-diagram', 'canvas 960 600', 'A box 0 0 132 64 "a"', '```'].join('\n')
const lines = (from, count) => Array.from({length: count}, (_, i) => 'line ' + (from + i)).join('\n')
const loaded = async () => {
  await import('/diagram.js')
  await new Promise(done => setImmediate(done))
}

async function drawn(options) {
  const note = editor('before\n' + fence + '\nafter', options)
  await loaded()
  const line = () => note.surface.childNodes.find(node => node.dataset.block === 'diagram')
  return {...note, line, start: 7, end: 7 + fence.length}
}

const at = note => [note.draft.selectionStart, note.draft.selectionEnd]

test('with blocks true a press on a drawing selects it by its number and does not open it', async () => {
  const note = await drawn()
  const button = note.line().querySelector('.ne-diagram')
  assert.equal(note.line().querySelector('.ne-select-diagram'), null)
  assert.equal(button.getAttribute('aria-label'), 'Diagram 1')
  globalThis.opened = 0
  button.click()
  assert.deepEqual(at(note), [note.start, note.end])
  assert.equal(button.getAttribute('aria-pressed'), 'true')
  assert.equal(globalThis.opened, 0)
  assert.deepEqual(note.said, ['Diagram 1 selected. Press Enter to edit.'])
  assert.equal(note.clipboard('copy')['text/plain'], fence)
})

test('the Edit diagram button and Enter on the selected drawing open it, and Space does nothing', async () => {
  const note = await drawn()
  globalThis.opened = 0
  note.line().querySelector('.ne-edit-diagram').click()
  await loaded()
  assert.equal(globalThis.opened, 1)
  note.select(note.start, note.end)
  assert.equal(note.key(' ').key, ' ')
  note.send('beforeinput', {inputType: 'insertText', data: ' '})
  assert.equal(note.draft.value, 'before\n' + fence + '\nafter')
  note.key('Enter')
  await loaded()
  assert.equal(globalThis.opened, 2)
})

test('arrow keys select a drawing and then pass it, and with Shift the range grows by the whole drawing', async () => {
  const note = await drawn()
  note.select(6)
  note.key('ArrowRight')
  assert.deepEqual(at(note), [note.start, note.end])
  note.key('ArrowRight')
  assert.deepEqual(at(note), [note.end + 1, note.end + 1])
  note.key('ArrowLeft')
  assert.deepEqual(at(note), [note.start, note.end])
  note.select(3, 6)
  note.key('ArrowRight', {shiftKey: true})
  assert.deepEqual(at(note), [3, note.end])
})

test('Backspace takes the selected drawing out with its line, and one undo brings it back', async () => {
  const note = await drawn()
  note.select(note.start, note.end)
  note.key('Backspace')
  assert.equal(note.draft.value, 'before\nafter')
  note.key('z', {metaKey: true})
  assert.equal(note.draft.value, 'before\n' + fence + '\nafter')
})

test('a note of twice the length mounts no more rows, also with all of it selected', () => {
  const mounted = count => {
    const note = editor(lines(0, count))
    const rows = () => note.surface.childNodes.length
    const first = rows()
    note.select(0, note.draft.value.length)
    return [first, rows()]
  }
  const [small, all] = mounted(1000)
  const [large, allOfLarge] = mounted(2000)
  assert.ok(large <= small)
  assert.ok(allOfLarge <= all)
})

test('lines that read the same keep a row each when the mounted parts move', () => {
  const text = Array(1000).fill('same').join('\n')
  const count = note => note.surface.childNodes.length
  const moved = editor(text)
  const fresh = editor(text)
  const far = text.length - 2000
  moved.select(0, text.length)
  moved.select(far)
  moved.select(0, far)
  fresh.select(0, far)
  assert.equal(count(moved), count(fresh))
})

test('rows edited and undone as Markdown are the rows of the text again', () => {
  const text = lines(0, 100)
  const note = editor(text)
  const toggle = () =>
    note.rich.toolbar
      .querySelectorAll('button')
      .find(b => b.dataset.format === 'source')
      .click()
  toggle()
  // The row of line 50 is replaced while it stands shifted, and then all is undone by hand.
  const at = text.indexOf('line 50')
  note.rich.replaceRange(0, 0, 'new\n')
  note.rich.replaceRange(at + 4, at + 8, 'LINE')
  note.rich.replaceRange(0, 4, '')
  note.rich.replaceRange(at, at + 4, 'line')
  toggle()
  note.select(at)
  assert.equal(note.rich.lineAt(at).textContent, 'line 50')
})

test('both ends of a selection stay mounted', () => {
  const note = editor(lines(0, 1000))
  note.select(0, note.draft.value.length)
  const shown = note.surface.childNodes.map(node => node.textContent)
  assert.ok(shown.includes('line 0') && shown.includes('line 999'))
  assert.equal(note.clipboard('copy')['text/plain'], note.draft.value)
})

test('Backspace at the start of a mounted part joins the line that stands before it in the text', () => {
  const text = lines(0, 1000)
  const note = editor(text)
  note.select(0, text.length)
  const start = text.indexOf('line 960')
  note.select(start)
  note.key('Backspace')
  assert.equal(note.draft.value, text.slice(0, start - 1) + text.slice(start))
})

test('composition, undo and redo over a block that was not mounted, and one undo for one paste', () => {
  const text = lines(0, 1000)
  const note = editor(text)
  const far = text.indexOf('line 900')
  note.select(far)
  note.send('compositionstart')
  note.send('compositionend', {data: 'é'})
  const composed = text.slice(0, far) + 'é' + text.slice(far)
  assert.equal(note.draft.value, composed)
  note.select(0)
  note.key('z', {metaKey: true})
  assert.equal(note.draft.value, text)
  note.select(0)
  note.key('z', {metaKey: true, shiftKey: true})
  assert.equal(note.draft.value, composed)
  note.select(far)
  note.clipboard('paste', {'text/plain': 'one\ntwo\n'})
  note.select(0)
  note.key('z', {metaKey: true})
  assert.equal(note.draft.value, composed)
})

const source = 'see luma:ref/abc\n' + fence + '\n'
const elsewhere = {blocks: true, workspace: 'w2'}

test('a drawing and a reference copied in Luma and pasted without the own type are the same text as before', () => {
  const {plain, html} = toClipboard({text: source, from: 0, to: source.length, workspace: 'w1'})
  const note = editor('', elsewhere)
  note.select(0)
  globalThis.DOMParser = class {
    parseFromString() {
      const body = document.createElement('body')
      const own = document.createElement('div')
      own.setAttribute('data-luma-note', '')
      own.localName = 'div'
      body.append(own)
      return {body}
    }
  }
  note.clipboard('paste', {'text/plain': plain, 'text/html': html})
  delete globalThis.DOMParser
  assert.equal(note.draft.value, source)
})

test('a paste into another note names each file as missing in one line, and one Undo takes the paste back', () => {
  const files = [
    {id: 'f1', anchor: 3, kind: 'file', name: 'a.pdf'},
    {id: 'f2', anchor: 4, kind: 'image', name: 'cat.png'}
  ]
  const copied = toClipboard({text: 'words', from: 0, to: 5, workspace: 'w1', files})
  const note = editor('here\n', elsewhere)
  note.select(5)
  note.clipboard('paste', {'text/plain': copied.plain, 'web application/x-luma-note': copied.luma})
  assert.equal(note.draft.value, 'here\nwords')
  const line = () => document.body.querySelector('.ne-paste-missing')
  assert.equal(line().childNodes[0].textContent, 'Not pasted: file a.pdf, image cat.png.')
  line().childNodes[1].click()
  assert.equal(note.draft.value, 'here\n')
  assert.equal(line(), null)
})

test('inside a code block a paste takes the plain text', () => {
  const note = editor('```\n\n```', elsewhere)
  note.select(4)
  note.clipboard('paste', {
    'text/plain': 'x',
    'web application/x-luma-note': toClipboard({text: 'other', from: 0, to: 5, workspace: 'w1'}).luma
  })
  assert.equal(note.draft.value, '```\nx\n```')
})

test('a place by block and offset stays with its words when the note changes elsewhere', () => {
  const words = 'A paragraph. '.repeat(20) + '\n\n'
  const note = editor(words + 'the end\n')
  note.select(words.length + 4)
  const place = note.rich.place()
  note.draft.value = 'new\n\n' + note.draft.value
  note.rich.sync()
  assert.equal(note.rich.goTo(place), true)
  assert.equal(note.draft.value.slice(note.draft.selectionStart), 'end\n')
  assert.equal(note.rich.goTo({...place, start: {...place.start, block: 'gone'}}), false)
})

test('without the options a drawing keeps its Select button and copy sets the two types of today', async () => {
  const note = await drawn({})
  assert.ok(note.line().querySelector('.ne-select-diagram'))
  note.select(0, 6)
  assert.deepEqual(Object.keys(note.clipboard('copy')), ['text/plain', 'text/markdown'])
})

test('a note that is read only selects and copies a drawing and opens nothing', async () => {
  let readOnly = false
  const note = await drawn({blocks: true, blocked: () => readOnly})
  readOnly = true
  globalThis.opened = 0
  note.line().querySelector('.ne-diagram').click()
  assert.deepEqual(at(note), [note.start, note.end])
  assert.equal(note.clipboard('copy')['text/plain'], fence)
  note.line().querySelector('.ne-edit-diagram').click()
  await loaded()
  assert.equal(globalThis.opened, 0)
})
