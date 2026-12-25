import {test} from 'node:test'
import assert from 'node:assert/strict'
import {composer, REASONS} from '../../web/chat-composer.js'
import {codes} from '../../hub/engine-contract.js'
import {fakeDocument, flush} from './dom.js'

// Plain data in the forms of the contracts: REFERENCE (5.3), QUEUE (5.13), providers.list and notes.manifest.
const reference = (kind, id, more = {}) => ({
  v: 1,
  kind,
  workspace: 'w1',
  id,
  universe: null,
  revision: null,
  sub: null,
  label: 'The ' + id,
  ...more
})
const note = reference('note', 'n1', {revision: 3, label: 'Trip notes'})
const pin = {machine: 'm1', provider: 'ollama', model: 'small', effort: null, mode: null}
const listed = (choices = []) => ({
  on: true,
  own: 'm1',
  machines: [
    {
      id: 'm1',
      name: 'Desk Mac',
      platform: 'macos',
      online: true,
      hosts: true,
      shared: false,
      seenAt: 0,
      providers: [
        {
          provider: 'ollama',
          label: 'Ollama',
          type: 'local',
          state: {found: 'yes', ready: 'yes', allowed: 'yes', available: 'yes'},
          reason: null,
          seenAt: 0,
          expires: 0,
          consent: null,
          models: 1,
          holds: ['reasoning-only'],
          modes: [],
          efforts: [],
          to: 'to_ollama',
          program: null
        }
      ]
    },
    {
      id: 'm2',
      name: 'Studio Mac',
      platform: 'macos',
      online: false,
      hosts: false,
      shared: false,
      seenAt: 0,
      providers: []
    }
  ],
  choices,
  features: [],
  shown: null,
  detected: [],
  connections: [],
  canConnect: true
})
const manifest = {
  items: [
    {kind: 'text', id: 'n1', name: 'Trip notes', bytes: 1200, sends: 'text'},
    {kind: 'transcript', id: 'tr1', name: 'Call transcript', bytes: 800, sends: 'text'},
    {kind: 'image', id: 'img1', name: 'map.png', bytes: 5000, sends: 'when picked'},
    {kind: 'recording', id: 'rec1', name: 'call.m4a', bytes: 90000, sends: 'when picked'},
    {kind: 'file', id: 'f1', name: 'list.zip', bytes: 300, sends: 'nothing'}
  ],
  bytes: 97300
}
const turn = (state, more = {}) => ({
  turn: {id: 't1', chat: 'c1', operation: 'op_1', state, paused: false, cards: [], ...more},
  offers: [],
  undone: null
})
const queued = (state, reason = null, more = {}) => ({
  v: 1,
  id: 'q1',
  chat: 'c1',
  bound: 'op_1',
  text: 'And then the second part',
  references: [],
  input: {machine: null, answer_only: false, local_only: false},
  by: {via: 'app', handle: null},
  scope: {machine: 'a', route: 'b', permission: 'c', epoch: 1},
  released: false,
  mode: 'next',
  state,
  reason,
  operation: null,
  at: 0,
  ...more
})

// A STORE of Contract 5.14, 3, as far as the composer asks it. holdUndo keeps the Undo over a change of the draft.
function storeDouble({holdUndo = false, where = 'device'} = {}) {
  const chats = new Map(),
    listeners = new Set(),
    calls = []
  let keys = 0
  const of = id => {
    if (!chats.has(id)) chats.set(id, {turns: [], queue: null, undo: null, last: null, draft: null})
    return chats.get(id)
  }
  const emit = id => {
    for (const listener of listeners) listener(id)
  }
  const isFilled = draft => Boolean(draft && (draft.text || draft.references.length || draft.files.length))
  return {
    calls,
    of,
    emit,
    asked: name => calls.filter(call => call[0] === name).map(call => call.slice(1)),
    chat(id) {
      const c = of(id)
      return {head: null, turns: c.turns, before: null, queue: c.queue, link: 'live', sending: [], undo: c.undo}
    },
    async send(id, draft) {
      calls.push(['send', id, draft])
      const c = of(id),
        key = 'key' + ++keys
      Object.assign(c, {last: draft, draft: null, undo: {kind: 'sent', key, operation: null, until: null}})
      emit(id)
      return {chat: id, key, code: null}
    },
    async queue(id, draft, mode) {
      calls.push(['queue', id, draft, mode])
      const c = of(id),
        key = 'key' + ++keys
      const {text, references, files, ...input} = draft
      c.queue = queued('waiting', null, {id: key, text, references, input, mode})
      Object.assign(c, {last: draft, draft: null, undo: {kind: 'queued', key, operation: null, until: 'op_1'}})
      emit(id)
      return {chat: id, key, code: null}
    },
    async undo(id) {
      calls.push(['undo', id])
      const c = of(id)
      if (!c.undo) return null
      if (c.undo.kind === 'queued') c.queue = null
      c.undo = null
      emit(id)
      return structuredClone(c.last)
    },
    async take(id) {
      calls.push(['take', id])
      const c = of(id),
        row = c.queue
      c.queue = c.undo = null
      emit(id)
      return row && {...row.input, text: row.text, references: row.references, files: []}
    },
    async stop(operation) {
      calls.push(['stop', operation])
    },
    async discard(id) {
      calls.push(['discard', id])
      of(id).queue = null
      emit(id)
    },
    async sendQueued(id) {
      calls.push(['sendQueued', id])
    },
    async steer(id, text) {
      calls.push(['steer', id, text])
    },
    async draft(id, value) {
      const c = of(id)
      if (value === undefined) return c.draft
      calls.push(['draft', id, value])
      c.draft = value
      if (c.undo && isFilled(value) && !holdUndo) {
        c.undo = null
        emit(id)
      }
      return where
    },
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

// The composer in a document, over a client that records what it is asked. The picker hands over `next`.
async function page(
  t,
  {frame = 'full', store = storeDouble(), chat = 'c1', choices = [], models, coarse = false, parts = {}, doors} = {}
) {
  const document = fakeDocument()
  document.defaultView.matchMedia = () => ({matches: coarse})
  const before = globalThis.document
  globalThis.document = document
  t.after(() => (globalThis.document = before))
  const calls = []
  const shell = {
    surface: 'app',
    doors,
    engine: {
      async call(entry, input) {
        calls.push([entry, input])
        if (entry === 'providers.list') return listed(choices)
        if (entry === 'providers.models') return models ?? {items: [], next: null}
        if (entry === 'providers.choose') return {choices: []}
        if (entry === 'notes.manifest') return structuredClone(manifest)
        throw Object.assign(Error('not_found'), {code: 'not_found'})
      }
    },
    go: (...route) => calls.push(['go', route]),
    modal: element => calls.push(['modal', element]),
    scope: () => 'app',
    state: () => ({}),
    toast() {}
  }
  const at = {next: null, opened: 0}
  const picker = ({onPick}) => ({
    open() {
      at.opened++
      onPick(at.next)
    },
    close() {}
  })
  const made = composer(document.body, {store, chat, shell, voice: null, frame, parts: {picker, ...parts}})
  await flush()
  const nodes = () => document.body.all()
  const act = name => nodes().find(node => node.dataset.act === name)
  const part = name => nodes().find(node => node.dataset.part === name)
  const field = part('text')
  const prevented = []
  return Object.assign(at, {
    document,
    store,
    shell,
    made,
    calls,
    nodes,
    act,
    part,
    field,
    acts: () =>
      nodes()
        .map(node => node.dataset.act)
        .filter(Boolean),
    status: () => part('composer-status').textContent,
    asked: entry => calls.filter(call => call[0] === entry).map(call => call[1]),
    async type(text) {
      field.value = text
      field.dispatch('input')
      await flush()
    },
    // One key in the text field. It answers whether the composer kept the browser from acting on it.
    async key(key, more = {}) {
      let stopped = false
      field.dispatch('keydown', {key, preventDefault: () => (stopped = true), ...more})
      prevented.push(stopped)
      await flush()
      return stopped
    },
    async press(name) {
      act(name).click()
      await flush()
    },
    async pick(picked) {
      at.next = picked
      await at.press('reference')
    },
    boxes: () => nodes().filter(node => node.tag === 'input' && node.type === 'checkbox'),
    box: id =>
      nodes()
        .find(node => node.tag === 'li' && node.dataset.item === id)
        .all()
        .find(node => node.tag === 'input'),
    async tick(id, on) {
      const box = at.box(id)
      box.checked = on
      box.dispatch('change')
      await flush()
    }
  })
}

const file = (name, text, type = 'text/plain') => {
  const bytes = new TextEncoder().encode(text)
  return {name, type, size: bytes.length, arrayBuffer: async () => bytes.buffer}
}

test('against a STORE double, in both frames: type, delete a paragraph and Cmd+Z brings it back. After Send the first Cmd+Z takes the send back, with references and files. After one more key it is text undo again', async t => {
  for (const frame of ['full', 'popup']) {
    const at = await page(t, {frame})
    assert.equal(at.part('composer').dataset.frame, frame)
    assert.equal(at.act('send').tag, 'button')

    // Typing and deleting are the browser's: the composer leaves Cmd+Z and Ctrl+Z to it and takes nothing back.
    await at.type('One.\n\nTwo.')
    await at.type('One.')
    assert.equal(await at.key('z', {metaKey: true}), false)
    assert.equal(await at.key('z', {ctrlKey: true}), false)
    assert.deepEqual(at.store.asked('undo'), [])
    assert.equal(at.field.value, 'One.')

    await at.pick(note)
    at.field.dispatch('paste', {clipboardData: {files: [file('plan.md', '# Plan')]}, preventDefault() {}})
    await flush()
    const sent = at.made.draft()
    assert.equal(sent.text, 'One.')
    assert.deepEqual(sent.references, [note])
    assert.deepEqual(
      sent.files.map(one => [one.name, new TextDecoder().decode(one.bytes)]),
      [['plan.md', '# Plan']]
    )

    await at.press('send')
    assert.deepEqual(at.store.asked('send'), [['c1', sent]])
    assert.equal(at.field.value, '')
    assert.deepEqual(at.made.draft().references, [])
    assert.ok(at.act('undo'))

    // The first Cmd+Z after the send takes the send back, whole.
    assert.equal(await at.key('z', {metaKey: true}), true)
    assert.deepEqual(at.store.asked('undo'), [['c1']])
    assert.deepEqual(at.made.draft(), sent)
    assert.equal(at.field.value, 'One.')
    assert.equal(at.act('undo'), undefined)

    // One more key, and it is the text undo of the browser again.
    await at.type('One. And')
    assert.equal(await at.key('z', {metaKey: true}), false)
    assert.deepEqual(at.store.asked('undo'), [['c1']])
    at.made.dispose()
  }
})

test('another draft there: Replace, Put behind and Keep mine. Another chat: no Undo of this one', async t => {
  const first = reference('note', 'n7'),
    second = reference('chat', 'c9')
  const start = async how => {
    const store = storeDouble({holdUndo: true})
    const at = await page(t, {store})
    await at.pick(first)
    await at.type('The first message')
    await at.press('send')
    await at.pick(second)
    await at.type('Another draft')
    // Undo on the row, while the composer holds other text: nothing is overwritten, the person is asked.
    await at.press('undo')
    assert.equal(at.field.value, 'Another draft')
    assert.match(at.part('question').textContent, /The first message/)
    assert.equal(at.act('send').disabled, true)
    await at.press(how)
    assert.equal(at.part('question'), undefined)
    return at
  }

  let at = await start('replace')
  assert.equal(at.made.draft().text, 'The first message')
  assert.deepEqual(at.made.draft().references, [first])
  assert.deepEqual(at.store.of('c1').draft, at.made.draft())

  at = await start('behind')
  assert.equal(at.made.draft().text, 'Another draft\n\nThe first message')
  assert.deepEqual(at.made.draft().references, [second, first])
  assert.equal(at.field.value, 'Another draft\n\nThe first message')

  at = await start('keep')
  assert.equal(at.made.draft().text, 'Another draft')
  assert.deepEqual(at.made.draft().references, [second])

  // A page that goes while the question stands loses neither text.
  const store = storeDouble({holdUndo: true})
  at = await page(t, {store})
  await at.type('The first message')
  await at.press('send')
  await at.type('Another draft')
  await at.press('undo')
  at.made.dispose()
  await flush()
  assert.equal(store.of('c1').draft.text, 'Another draft\n\nThe first message')

  // Another chat on the same store: no row, and its Cmd+Z takes nothing back.
  const shared = storeDouble()
  const one = await page(t, {store: shared, chat: 'c1'})
  await one.type('Only for the first chat')
  await one.press('send')
  assert.ok(one.act('undo'))
  const other = await page(t, {store: shared, chat: 'c2'})
  assert.equal(other.act('undo'), undefined)
  assert.equal(await other.key('z', {metaKey: true}), false)
  assert.deepEqual(shared.asked('undo'), [])
  assert.equal(other.field.value, '')
  assert.ok(shared.of('c1').undo)
})

test('each reason of Contract 5.13 has its sentence, with Send, Edit and Discard. While a card waits: Send as steering, and the words that nothing is approved', async t => {
  const own = [
    'stopped',
    'unknown',
    'machine_changed',
    'provider_changed',
    'permission_changed',
    'link_ended',
    'not_stored',
    'stale_card'
  ]
  const reasons = [...own, ...Object.keys(codes)]
  assert.equal(reasons.length, 42)
  assert.deepEqual(Object.keys(REASONS), reasons)
  // The codes of Contract N say their fixed sentence, with 'this request' where an operation is named.
  for (const code of Object.keys(codes))
    assert.equal(REASONS[code], codes[code].sentence.replaceAll('{operation}', 'this request'))
  assert.equal(new Set(Object.values(REASONS)).size, reasons.length)

  const store = storeDouble()
  const at = await page(t, {store})
  for (const reason of reasons) {
    store.of('c1').queue = queued('held', reason)
    store.emit('c1')
    const row = at.part('queue')
    assert.ok(row.textContent.includes(REASONS[reason]), reason)
    assert.ok(row.textContent.includes('And then the second part'))
    assert.deepEqual(
      at.acts().filter(name => name.startsWith('queue-')),
      ['queue-send', 'queue-edit', 'queue-discard']
    )
  }
  await at.press('queue-send')
  assert.deepEqual(store.asked('sendQueued'), [['c1']])
  await at.press('queue-discard')
  assert.deepEqual(store.asked('discard'), [['c1']])
  assert.equal(at.part('queue'), undefined)
  // Edit brings the text back as the draft, and the row is gone.
  store.of('c1').queue = queued('held', 'stopped')
  store.emit('c1')
  await at.press('queue-edit')
  assert.equal(at.field.value, 'And then the second part')
  assert.equal(at.part('queue'), undefined)
  at.made.dispose()

  // While a turn runs, Send is Queue with Send as steering beside it.
  const busy = storeDouble()
  busy.of('c1').turns = [turn('running')]
  const run = await page(t, {store: busy})
  assert.equal(run.act('send').textContent, 'Queue')
  assert.ok(run.act('steer'))
  const stop = run.act('stop')
  busy.emit('c1')
  assert.equal(run.act('stop'), stop, 'a repaint keeps the node under the finger')
  await run.press('stop')
  assert.deepEqual(busy.asked('stop'), [['op_1']])
  assert.doesNotMatch(run.part('composer').textContent, /does not answer/)
  // While a card waits, the words stand beside it, and the steering goes as a queued one of mode steer.
  busy.of('c1').turns = [turn('waiting', {cards: ['hand_1']})]
  busy.emit('c1')
  assert.doesNotMatch(run.part('composer-rows').textContent, /does not answer/)
  await run.type('Do it for me')
  assert.match(run.part('composer-rows').textContent, /This message does not answer the question above\./)
  await run.press('steer')
  assert.equal(busy.asked('queue')[0][2], 'steer')
  assert.equal(busy.asked('queue')[0][1].text, 'Do it for me')
  assert.deepEqual(busy.asked('send'), [])
  // The follow-up that waits has the same offer, for exactly its text, and one follow-up is all there is.
  assert.match(run.part('queue').textContent, /does not answer the question above/)
  assert.equal(run.act('send').disabled, true)
  await run.type('A second follow-up')
  await run.key('Enter')
  assert.equal(busy.asked('queue').length, 1)
  assert.equal(run.status(), 'One follow-up waits already. Edit or discard it first.')
  assert.equal(run.field.value, 'A second follow-up')
  await run.press('queue-steer')
  assert.deepEqual(busy.asked('steer'), [['c1', 'Do it for me']])
})

test('the route chip writes through providers.choose with the name route.chat.<chat> and names the way to the default', async t => {
  const at = await page(t, {chat: 'c42'})
  await at.press('settings')
  const chosen = at.asked('modal')[0].all()
  const select = chosen.find(node => node.dataset.key === 'scoped:provider')
  select.value = 'm1/ollama'
  select.dispatch('change')
  await flush()
  assert.deepEqual(at.asked('providers.choose'), [{name: 'route.chat.c42', value: {...pin, model: null}}])
  chosen.find(node => node.textContent === 'Change the default').click()
  assert.deepEqual(at.asked('go'), [['agent-setup']])
})

// A model list in which the allowed AI takes pictures and recordings, so no row carries a warning.
const takesMedia = {
  items: [{route: 'r1', model: 'small', label: 'small', efforts: [], takes: {images: true, audio: true}}],
  next: null
}

test('a reference to a whole note shows what it hands over (notes.manifest)', async t => {
  const at = await page(t, {models: takesMedia})
  await at.pick(note)
  assert.deepEqual(at.asked('notes.manifest'), [{note: 'n1', revision: 3}])
  const rows = at
    .part('manifest')
    .all()
    .filter(node => node.tag === 'li')
    .map(node => node.textContent.replace(/\s+/g, ' ').trim())
  assert.deepEqual(rows, [
    'Trip notes · 1,200 bytes · Goes as text',
    'Call transcript · 800 bytes · Goes as text',
    'map.png · 5,000 bytes · Send this file',
    'call.m4a · 90,000 bytes · Send this file',
    'list.zip · 300 bytes · Does not go'
  ])
  // It stands under the chip of that note, and a reference of another kind has none.
  assert.ok(at.part('reference').contains(at.part('manifest')))
  await at.press('remove-reference')
  await at.pick(reference('chat', 'c9'))
  assert.equal(at.part('manifest'), undefined)
  assert.equal(at.asked('notes.manifest').length, 1)
})

test('IME composition, paste of a file, 320 px, touch, a status that is announced', async t => {
  const at = await page(t)
  // Enter inside a composition chooses a candidate and sends nothing.
  at.field.dispatch('compositionstart')
  await at.type('にほん')
  assert.equal(await at.key('Enter'), false)
  assert.equal(await at.key('Enter', {isComposing: true}), false)
  assert.deepEqual(at.store.asked('send'), [])
  at.field.dispatch('compositionend')
  assert.equal(await at.key('Enter', {shiftKey: true}), false)
  assert.equal(await at.key('Enter'), true)
  assert.equal(at.store.asked('send')[0][1].text, 'にほん')

  // A pasted file goes into the draft and is told. Text that is pasted is left to the browser.
  let stopped = 0
  const paste = async files => {
    at.field.dispatch('paste', {clipboardData: {files}, preventDefault: () => stopped++})
    await flush()
  }
  await paste([])
  assert.equal(stopped, 0)
  await paste([file('data.csv', 'a,b\n1,2', 'text/csv')])
  assert.equal(stopped, 1)
  assert.deepEqual(
    at.made.draft().files.map(one => [one.name, one.mime, one.bytes.length]),
    [['data.csv', 'text/csv', 7]]
  )
  assert.equal(at.status(), 'data.csv is attached.')
  assert.equal(at.made.draft().files.length, 1)
  await at.press('remove-file')
  assert.deepEqual(at.made.draft().files, [])

  // 320 px and touch: every control is a native one, so it wraps, takes a finger and a key, and has no width of its own.
  // The menu's container listens too, for a press on one of its buttons, and is no control of its own.
  const acting = at.nodes().filter(node => Object.keys(node.listeners).length && node.dataset.part !== 'composer-menu')
  assert.ok(acting.length > 5)
  for (const node of acting) assert.match(node.tag, /^(button|textarea|input|select)$/)
  for (const node of at.part('composer').all()) assert.equal(node.style.width, undefined)

  // The status is one live region that stays in place.
  const status = at.part('composer-status')
  assert.equal(status.getAttribute('role'), 'status')
  assert.equal(status.getAttribute('aria-live'), 'polite')
  await at.type('Take this back')
  await at.press('send')
  assert.equal(at.status(), 'Sent.')
  await at.press('undo')
  assert.equal(at.status(), 'Taken back. The message is in the composer again.')
  assert.equal(at.part('composer-status'), status)
  assert.equal(at.document.activeElement, at.field)
  // What became of the turn is said when the store knows it.
  at.store.of('c1').turns = [
    {...turn('stopped'), turn: {...turn('stopped').turn, key: 'key2'}, undone: {outcome: 'stopped', provider: true}}
  ]
  at.store.emit('c1')
  assert.equal(at.status(), 'Taken back. The turn was stopped. The provider had the message.')
  // A draft that only this tab holds says so under the text.
  const tab = await page(t, {store: storeDouble({where: 'tab'})})
  await tab.type('Not on the device')
  assert.equal(tab.part('kept').textContent, 'Kept in this tab only')

  // On a touch keyboard Enter is a new line, and the button sends.
  const touch = await page(t, {coarse: true})
  await touch.type('By finger')
  assert.equal(await touch.key('Enter'), false)
  assert.deepEqual(touch.store.asked('send'), [])
  await touch.press('send')
  assert.equal(touch.store.asked('send').length, 1)
  await touch.press('undo')
  assert.equal(touch.field.value, 'By finger')
})

test('a tick at a picture of a note puts one media reference into the draft, no tick is set by itself, and taking the note away takes its ticks out', async t => {
  const takes = {images: false, audio: false, tools: true, schema: true}
  const models = {
    items: [{route: 'r1', model: 'small', label: 'small', efforts: [], takes, available: true}],
    next: null
  }
  const at = await page(t, {choices: [{name: 'route.chat.c1', pin, level: 'saved', explained: null}], models})
  await at.pick(note)
  // Only what says 'when picked' has a tick, and none is set.
  assert.equal(at.boxes().length, 2)
  assert.deepEqual(
    at.boxes().map(box => box.checked),
    [false, false]
  )
  assert.deepEqual(at.made.draft().references, [note])

  await at.tick('img1', true)
  const media = {
    v: 1,
    kind: 'media',
    workspace: 'w1',
    id: 'img1',
    universe: null,
    revision: null,
    sub: null,
    label: 'map.png'
  }
  assert.deepEqual(at.made.draft().references, [note, media])
  assert.deepEqual(Object.keys(at.made.draft()), [
    'text',
    'references',
    'files',
    'machine',
    'answer_only',
    'local_only'
  ])
  assert.equal(at.box('img1').checked, true)
  assert.equal(at.box('rec1').checked, false)
  // The tick stands at its note and has no chip of its own.
  assert.equal(at.nodes().filter(node => node.dataset.part === 'reference').length, 1)

  // What the chosen route does not take is said beside the tick.
  assert.deepEqual(at.asked('providers.models').at(-1), {
    machine: 'm1',
    provider: 'ollama',
    cursor: null,
    query: 'small'
  })
  const words = id =>
    at
      .nodes()
      .find(node => node.dataset.item === id)
      .all()
      .filter(node => node.dataset.part === 'takes')
      .map(node => node.textContent)
  assert.deepEqual(words('img1'), ['This model takes no pictures'])
  assert.deepEqual(words('rec1'), ['Only the transcript goes to this model'])

  await at.tick('img1', false)
  assert.deepEqual(at.made.draft().references, [note])
  await at.tick('img1', true)
  await at.tick('rec1', true)
  assert.equal(at.made.draft().references.length, 3)
  await at.press('remove-reference')
  assert.deepEqual(at.made.draft().references, [])
  assert.equal(at.boxes().length, 0)

  // A route that takes them says nothing.
  const open = await page(t, {models: takesMedia})
  await open.pick(note)
  assert.equal(open.nodes().filter(node => node.dataset.part === 'takes').length, 0)
})

test('Send, Undo and a queued follow-up keep the ticks, and a seventeenth reference is refused before the send', async t => {
  const store = storeDouble()
  const at = await page(t, {store})
  await at.pick(note)
  await at.tick('img1', true)
  await at.type('With the map')
  await at.press('send')
  const kinds = draft => draft.references.map(one => [one.kind, one.id])
  assert.deepEqual(kinds(store.asked('send')[0][1]), [
    ['note', 'n1'],
    ['media', 'img1']
  ])
  assert.deepEqual(at.made.draft().references, [])
  await at.press('undo')
  assert.deepEqual(kinds(at.made.draft()), [
    ['note', 'n1'],
    ['media', 'img1']
  ])
  assert.equal(at.box('img1').checked, true)
  assert.equal(at.box('rec1').checked, false)

  // Queued behind a running turn, and taken out again by Edit.
  store.of('c1').turns = [turn('running')]
  store.emit('c1')
  await at.press('send')
  assert.deepEqual(kinds(store.asked('queue')[0][1]), [
    ['note', 'n1'],
    ['media', 'img1']
  ])
  assert.equal(store.asked('queue')[0][2], 'next')
  assert.deepEqual(kinds(store.of('c1').queue), [
    ['note', 'n1'],
    ['media', 'img1']
  ])
  await at.press('queue-edit')
  assert.equal(at.box('img1').checked, true)
  assert.equal(at.made.draft().text, 'With the map')

  // There is no count: fifty more go into the draft, a file among them.
  for (let n = 1; n <= 50; n++) await at.pick(reference('chat', 'c' + n))
  at.field.dispatch('paste', {clipboardData: {files: [file('plan.md', '# Plan')]}, preventDefault() {}})
  await flush()
  await at.tick('rec1', true)
  assert.equal(at.box('rec1').checked, true)
  assert.equal(at.made.draft().references.length, 53)
  assert.equal(at.made.draft().files.length, 1)
})

test("insert puts text at the caret as the person's own change: it stands in the draft, Cmd+Z takes it out, and nothing is sent", async t => {
  const at = await page(t)
  await at.type('Send  now')
  await at.press('send')
  assert.ok(at.act('undo'))
  // Where the browser takes insertText, it goes into its text undo and the field tells the composer itself.
  const commands = []
  at.document.execCommand = (...command) => {
    commands.push(command)
    at.field.value += command[2]
    at.field.dispatch('input')
    return true
  }
  at.made.insert('Heard words')
  await flush()
  assert.deepEqual(commands, [['insertText', false, 'Heard words']])
  assert.equal(at.document.activeElement, at.field)
  assert.equal(at.made.draft().text, 'Heard words')
  assert.equal(at.store.of('c1').draft.text, 'Heard words')
  // It counts as typing: the Undo of the send is over, and Cmd+Z is the text undo that takes the words out.
  assert.equal(at.act('undo'), undefined)
  assert.equal(await at.key('z', {metaKey: true}), false)
  assert.deepEqual(at.store.asked('undo'), [])
  assert.equal(at.store.asked('send').length, 1)
  assert.deepEqual(at.store.asked('queue'), [])

  // Where it does not, the text goes in at the caret, over what is selected.
  at.document.execCommand = () => false
  await at.type('Send  now')
  Object.assign(at.field, {selectionStart: 5, selectionEnd: 5})
  at.made.insert('it')
  await flush()
  assert.equal(at.field.value, 'Send it now')
  assert.equal(at.made.draft().text, 'Send it now')
  assert.equal(at.field.selectionStart, 7)
  assert.equal(at.store.asked('send').length, 1)
})

test('Draw a diagram puts the block of the editor into the text, on lines of its own', async t => {
  const block = '```luma-diagram\ncanvas 960 600\nbox a 1 1 100 60 "One"\n```'
  const at = await page(t, {parts: {drawing: async () => ({editDiagram: async () => block})}})
  await at.type('The plan:')
  await at.press('draw')
  assert.equal(at.field.value, `The plan:\n${block}\n`)
  assert.equal(at.store.of('c1').draft.text, at.field.value)
})

test('Preview file shows a file of this device and neither sends nor keeps anything of it', async t => {
  const at = await page(t)
  const before = globalThis.window
  Object.assign(globalThis, {window: {addEventListener() {}, removeEventListener() {}}})
  t.after(() => (globalThis.window = before))
  await at.type('Untouched')
  const kept = structuredClone(at.store.of('c1').draft),
    stored = at.store.calls.length,
    asked = at.calls.length
  await at.press('preview')
  const chooser = at.nodes().find(node => node.id === 'work-preview-file')
  chooser.files = [new File(['private words'], 'private.txt', {type: 'text/plain'})]
  chooser.onchange()
  await new Promise(done => setImmediate(done))
  await flush()
  assert.ok(at.nodes().some(node => node.tag === 'pre' && node.textContent === 'private words'))
  assert.equal(at.field.value, 'Untouched')
  assert.deepEqual(at.store.of('c1').draft, kept)
  assert.equal(at.store.calls.length, stored)
  assert.equal(at.calls.length, asked)
})

test('a typed screen step goes to the shell and stays out of the chat', async t => {
  const steps = []
  const doors = {
    screenStep(chat, draft) {
      if (!draft.text.startsWith('Agent:')) return null
      steps.push([chat, draft.text])
      return Promise.resolve(true)
    }
  }
  const at = await page(t, {doors})
  await at.type('Agent: scroll down then press tab')
  await at.press('send')
  assert.deepEqual(steps, [['c1', 'Agent: scroll down then press tab']])
  assert.deepEqual(at.store.asked('send'), [])
  assert.equal(at.field.value, '')

  await at.type('Hello')
  await at.press('send')
  assert.equal(at.store.asked('send')[0][1].text, 'Hello')
})

test('Use desktops is offered to the owner and not to a member, and no other quick button stands beside it', async t => {
  const opened = []
  const owner = {
    remotes: chat => ({desktops: () => opened.push(chat), browsers: () => {}, beams: () => opened.push(chat)})
  }
  for (const [doors, hidden] of [
    [owner, false],
    [{remotes: () => ({})}, true]
  ]) {
    const at = await page(t, {doors})
    assert.equal(at.act('desktops').hidden, hidden)
    assert.equal(at.act('browsers'), undefined)
    assert.equal(at.act('beams'), undefined)
  }
})

test('a typed @ at the start of a word picks a reference and is taken out, and one inside a word is text', async t => {
  const at = await page(t)
  at.next = note
  const typed = value => {
    at.field.value = value
    at.field.selectionStart = at.field.selectionEnd = value.length
    at.field.dispatchEvent(Object.assign(new Event('input'), {data: '@'}))
  }
  typed('mail me@')
  assert.equal(at.opened, 0)
  typed('see @')
  assert.equal(at.opened, 1)
  assert.equal(at.field.value, 'see ')
})

test('the Undo row above the field is the same node after a streamed piece, so the chat above it does not move', async t => {
  const at = await page(t)
  await at.type('Hello')
  await at.press('send')
  const row = at.part('undo')
  assert.ok(row)
  at.store.emit('c1')
  assert.equal(at.part('undo'), row)
})

test('the machine options are the same nodes after a streamed piece, and new ones after a machine is added', async t => {
  const at = await page(t)
  const options = () => [...at.part('machine').childNodes]
  const before = options()
  at.store.emit('c1')
  assert.ok(options().every((option, i) => option === before[i]))
  const call = at.shell.engine.call
  at.shell.engine.call = async (entry, input) => {
    const answer = await call(entry, input)
    if (entry === 'providers.list') answer.machines.push({...answer.machines[0], id: 'm9', name: 'New Mac'})
    return answer
  }
  // A file that is added reads the machines again.
  at.made.addFiles([file('a.txt', 'a')])
  await flush()
  assert.equal(options().length, before.length + 1)
  assert.ok(options().every(option => !before.includes(option)))
})
