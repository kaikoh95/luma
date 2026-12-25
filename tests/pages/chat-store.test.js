// The page's state of its chats, against a scripted door: the real client, outbox and reader, a database in memory
// and the scripted clock. Nothing runs off the event loop, so the order of a test is the same on every machine.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createChatStore} from '../../web/chat-store.js'
import {createOutbox, indexedStore} from '../../web/chat-outbox.js'
import {createClient} from '../../web/engine-client.js'
import {createReader, PACES} from '../../web/turn-stream.js'
import {clock as scripted, random} from '../support/clock.js'
import {fakeIndexedDB} from '../support/indexed-db.js'

const RUNS = ['running', 'waiting']
const refusal = (code, status) => Object.assign(new Error(code), {code, status})

// The coordinator. lose(entry) does the work and drops the answer. hold(entry) keeps the next request back before
// the work, and holdReply(entry) after it, until the function that it gives is called.
function door(time) {
  const calls = [],
    turns = [],
    files = new Map(),
    queues = new Map(),
    deleted = new Set(),
    losses = new Map(),
    before = new Map(),
    after = new Map()
  const keys = new Map()
  let n = 0
  const gate = map => entry => {
    let release
    map.set(entry, new Promise(done => (release = done)))
    return release
  }
  const rows = chat => turns.filter(t => t.chat === chat)
  const resultOf = t => ({state: t.state, problem: t.reason, ids: {operation: t.operation}, data: []})
  const self = {
    calls,
    turns,
    files,
    queues,
    deleted,
    next: {},
    lose: (entry, times = 1) => losses.set(entry, times),
    hold: gate(before),
    holdReply: gate(after),
    of: entry => calls.filter(c => c.entry === entry),
    start(chat, key, text, more = {}) {
      if (keys.has(key)) return keys.get(key)
      n++
      const turn = {
        id: 'turn_' + n,
        chat,
        operation: 'op_' + n,
        kind: 'turn',
        state: 'running',
        reason: null,
        paused: false,
        ask: {id: 'ask_' + n, text, length: text.length, references: []},
        answer: null,
        steps: [],
        cards: [],
        activity: {revision: 0, calls: [], total: {}},
        results: [],
        ...self.next,
        ...more
      }
      self.next = {}
      turns.push(turn)
      keys.set(key, turn)
      return turn
    },
    head: chat => ({id: chat, title: 'Chat', state: rows(chat).some(t => RUNS.includes(t.state)) ? 'running' : 'idle'}),
    async send(entry, input, {signal}) {
      const call = {entry, input: structuredClone(input)}
      calls.push(call)
      const wait = before.get(entry)
      before.delete(entry)
      await wait
      const answer = await self.take(entry, input, signal)
      const late = after.get(entry)
      after.delete(entry)
      await late
      if (losses.get(entry)) {
        losses.set(entry, losses.get(entry) - 1)
        throw Object.assign(new Error('no answer'), {status: undefined})
      }
      return answer
    },
    async take(entry, input, signal) {
      if (entry === 'chats.page') {
        if (deleted.has(input.chat)) throw refusal('not_found', 404)
        const found = rows(input.chat).filter(t => !input.around || t.id === input.around)
        const queue = queues.get(input.chat) ?? null
        return {value: structuredClone({head: self.head(input.chat), turns: found, before: null, queue})}
      }
      if (entry === 'chats.list') {
        const items = [...new Set(turns.filter(t => RUNS.includes(t.state)).map(t => t.chat))].map(self.head)
        return {value: {items, next: null}}
      }
      if (deleted.has(input.chat)) throw refusal('not_found', 404)
      if (entry === 'chats.files') {
        for (const file of input.items) files.set(file.id, file)
        return {value: {references: input.items.map(f => ({kind: 'file', id: f.id}))}}
      }
      if (entry === 'chats.send') {
        const turn = self.start(input.chat, input.key, input.text)
        turn.ask.references = input.references
        return {value: {result: resultOf(turn), chat: input.chat, turn: turn.id}}
      }
      if (entry === 'chats.queue') {
        if (input.op === 'put') {
          const stands = queues.get(input.item.chat)
          if (stands?.id === input.item.id && stands.text !== input.item.text) throw refusal('key_reused', 409)
          if (stands && stands.id !== input.item.id) throw refusal('busy', 409)
          const item = stands ?? {...input.item, state: 'waiting', reason: null}
          queues.set(input.item.chat, item)
          return {value: {item}}
        }
        const held = [...queues.values()].find(q => q.id === input.id)
        if (!held) return {value: {taken: false, operation: keys.get(input.id)?.operation ?? null}}
        if (input.op === 'take') {
          queues.delete(held.chat)
          return {value: {taken: true, item: held}}
        }
        queues.delete(held.chat)
        self.start(held.chat, held.id, held.text)
        return {value: {item: held}}
      }
      if (entry === 'inspect' && input.key) {
        const turn = keys.get(input.key)
        return {result: turn ? resultOf(turn) : {state: 'denied', problem: 'not_found', ids: {}, data: []}}
      }
      const turn = turns.find(t => t.operation === input.operation)
      if (entry === 'inspect') {
        await time.sleep(25000, signal)
        return {result: {state: turn.state, problem: turn.reason, ids: {cursor: 'c'}, data: []}}
      }
      if (entry === 'stop' || entry === 'withdraw') {
        if (RUNS.includes(turn.state)) turn.state = 'stopped'
      } else if (entry === 'continue') Object.assign(turn, {state: 'running', reason: null, paused: false})
      else if (entry === 'reconcile') turn.state = 'done'
      return {result: resultOf(turn)}
    }
  }
  return self
}

// WebCrypto ends on a thread of its own, when that thread is ready. These answer at once and seal nothing: the
// outbox's own tests seal.
const copy = async (algorithm, key, bytes) => new Uint8Array(bytes).slice().buffer
function unsealed() {
  const bytes = random('chat-store')
  return {
    getRandomValues: array => (array.set(bytes(array.length)), array),
    subtle: {generateKey: async () => ({}), encrypt: copy, decrypt: copy}
  }
}

// Ends when the event loop has nothing left to run. A sleep on the scripted clock is not such a thing.
async function quiet() {
  do await new Promise(setImmediate)
  while (process.getActiveResourcesInfo().includes('Immediate'))
}

let scopes = 0
function world() {
  const time = scripted({at: 1000})
  const host = door(time)
  const factory = fakeIndexedDB()
  const scope = 'scope' + ++scopes
  let drawn = 0
  const uuid = () => `00000000-0000-4000-8000-${String(++drawn).padStart(12, '0')}`
  const crypto = unsealed()
  // One page of the browser. A reload is another one over the same database.
  function page({shellScope = () => 'one', universe} = {}) {
    const engine = createClient({send: host.send, surface: 'app', clock: time, uuid})
    const history = {
      page: (input, signal) => engine.call('chats.page', input, {signal}),
      list: (input, signal) => engine.call('chats.list', input, {signal}),
      text: (input, signal) => engine.call('chats.text', input, {signal})
    }
    const outbox = createOutbox({scope, store: indexedStore(factory), crypto, clock: time, uuid})
    const reader = createReader({client: engine, history, clock: time, paces: PACES.app, hidden: () => false})
    const shell = {surface: 'app', engine, scope: shellScope, ...(universe && {universe})}
    const store = createChatStore({shell, outbox, reader, history, clock: time, uuid})
    return {store, outbox}
  }
  // The scripted time moves only when nothing else can happen.
  async function until(holds, step = 500) {
    for (let i = 0; i < 200; i++) {
      await quiet()
      if (await holds()) return
      await time.advance(step)
    }
    assert.fail('the condition never held')
  }
  return {time, host, page, until}
}

const draft = (text, files = []) => ({
  text,
  references: [{kind: 'note', id: 'note_1'}],
  files: files.map(name => ({name, mime: 'text/plain', bytes: new TextEncoder().encode(name)})),
  machine: null,
  answer_only: false,
  local_only: false
})
const rows = (store, chat) => store.chat(chat).turns

test('against a scripted door: a lost answer at each request, a reload at each step, two tabs. One run for one send, and the row keeps its node key', async () => {
  for (const lost of ['chats.send', 'chats.files']) {
    const {host, page, until} = world()
    const {store} = page()
    const chat = store.newChat()
    host.lose(lost, 2)
    store.send(chat, draft('hello', ['a.txt']))
    await until(() => rows(store, chat)[0]?.turn.operation)
    assert.equal(host.turns.length, 1)
    assert.equal(rows(store, chat).length, 1)
    assert.ok(rows(store, chat)[0].turn.key)
  }
  // A reload while the files are out, while the send is out, and after its answer was lost.
  for (const [held, gate] of [
    ['chats.files', 'hold'],
    ['chats.send', 'hold'],
    ['chats.send', 'holdReply']
  ]) {
    const {host, page, until} = world()
    const first = page()
    const chat = first.store.newChat()
    const release = host[gate](held)
    first.store.send(chat, draft('hello', ['a.txt']))
    await until(() => host.of(held).length === 1)
    first.store.dispose()
    const second = page()
    await second.store.open(chat)
    release()
    await until(async () => (await second.outbox.all(chat)).length === 0)
    await second.store.open(chat)
    assert.equal(host.turns.length, 1)
    assert.equal(rows(second.store, chat).length, 1)
    assert.equal(new Set(host.of('chats.send').map(c => c.input.key)).size, 1)
  }
  // Two tabs over one database.
  const {host, page, until} = world()
  const one = page(),
    two = page()
  const chat = one.store.newChat()
  const release = host.hold('chats.send')
  one.store.send(chat, draft('hello'))
  await until(() => host.of('chats.send').length === 1)
  const key = rows(one.store, chat)[0].turn.key
  await two.store.open(chat)
  await quiet()
  release()
  await until(() => rows(one.store, chat)[0].turn.operation)
  assert.equal(host.turns.length, 1)
  assert.equal(rows(one.store, chat)[0].turn.key, key)
  assert.equal(rows(one.store, chat)[0].turn.id, 'turn_1')
})

test('undo at every moment: queued, not sent yet, on its way, accepted, after a model call, after a recorded effect. The draft is back each time, the stop names that operation alone, and the row says what is true. A withdrawn item that the coordinator took late is stopped and not sent again', async () => {
  const back = (given, text) => {
    assert.equal(given.text, text)
    assert.equal(given.references.length, 1)
  }
  {
    // queued
    const {host, page, until} = world()
    const {store} = page()
    const chat = store.newChat()
    await store.send(chat, draft('first'))
    await store.queue(chat, draft('next', ['a.txt']), 'next')
    assert.equal(store.chat(chat).undo.kind, 'queued')
    const given = await store.undo(chat)
    back(given, 'next')
    assert.equal(given.files[0].name, 'a.txt')
    assert.equal(store.chat(chat).queue, null)
    await until(() => host.queues.size === 0)
    assert.equal(host.turns.length, 1)
    assert.equal(host.of('stop').length, 0)
  }
  {
    // not sent yet
    const {host, page, until} = world()
    const {store, outbox} = page()
    const chat = store.newChat()
    const release = host.hold('chats.files')
    store.send(chat, draft('unsent', ['a.txt']))
    await until(() => host.of('chats.files').length === 1)
    back(await store.undo(chat), 'unsent')
    release()
    await until(async () => (await outbox.all(chat)).length === 0)
    await quiet()
    assert.equal(host.of('chats.send').length, 0)
    assert.equal(rows(store, chat)[0].undone.outcome, 'withdrawn')
  }
  for (const gate of ['hold', 'holdReply']) {
    // on its way: the undo comes before the coordinator took it, and after it did but before its answer
    const {host, page, until} = world()
    const {store, outbox} = page()
    const chat = store.newChat()
    const release = host[gate]('chats.send')
    store.send(chat, draft('flying'))
    await until(() => host.of('chats.send').length === 1)
    back(await store.undo(chat), 'flying')
    release()
    await until(() => host.turns[0]?.state === 'stopped')
    await until(async () => (await outbox.all(chat)).length === 0)
    await quiet()
    assert.equal(host.of('chats.send').length, 1)
    assert.equal(host.turns.length, 1)
    assert.deepEqual([...new Set(host.of('stop').map(c => c.input.operation))], ['op_1'])
    await until(() => rows(store, chat)[0].undone?.outcome === 'stopped')
    await quiet()
    assert.equal(rows(store, chat).length, 1)
  }
  for (const [made, effect] of [
    [false, false],
    [true, false],
    [true, true]
  ]) {
    // accepted, after a model call, after a recorded effect
    const {host, page, until} = world()
    const {store} = page()
    const other = store.newChat()
    await store.send(other, draft('other'))
    const chat = store.newChat()
    host.next = {
      activity: {revision: 1, calls: made ? [{call: 'c1'}] : [], total: {}},
      steps: effect ? [{index: 0, state: 'done', receipt: 'r1'}] : []
    }
    await store.send(chat, draft('taken'))
    await store.open(chat)
    back(await store.undo(chat), 'taken')
    await until(() => rows(store, chat)[0].undone?.outcome === 'stopped')
    assert.equal(rows(store, chat)[0].undone.provider, made)
    assert.equal(rows(store, chat)[0].turn.steps.length, effect ? 1 : 0)
    assert.deepEqual(
      host.of('stop').map(c => c.input.operation),
      ['op_2']
    )
    assert.equal(host.turns[0].state, 'running')
    assert.equal(host.of('chats.send').length, 2)
  }
  {
    // undo after a reload: the withdrawn item is never sent again
    const {host, page, until} = world()
    const first = page()
    const chat = first.store.newChat()
    const release = host.hold('chats.send')
    first.store.send(chat, draft('gone'))
    await until(() => host.of('chats.send').length === 1)
    await first.store.undo(chat)
    first.store.dispose()
    const second = page()
    await second.store.open(chat)
    await quiet()
    release()
    await until(() => host.turns[0]?.state === 'stopped')
    assert.equal(host.of('chats.send').length, 1)
    await until(async () => (await second.outbox.all(chat)).length === 0)
    await second.store.open(chat)
    assert.equal(rows(second.store, chat).length, 1)
  }
})

test('Gate list 84: a turn blocked with busy because its append was refused offers Send again, which is a new run. Continue is not offered. unknown offers Check again alone', async () => {
  const {host, page, until} = world()
  const {store} = page()
  const chat = store.newChat()
  host.next = {state: 'blocked', reason: 'busy'}
  await store.send(chat, draft('refused'))
  await store.open(chat)
  assert.deepEqual(rows(store, chat)[0].offers, ['send_again'])
  await store.resume('op_1')
  assert.equal(host.of('continue').length, 0)
  await Promise.all([store.sendAgain('op_1'), store.sendAgain('op_1')])
  assert.equal(host.turns.length, 2)
  assert.equal(host.of('chats.send').length, 2)
  assert.notEqual(host.of('chats.send')[0].input.key, host.of('chats.send')[1].input.key)
  assert.equal(host.of('chats.send')[1].input.text, 'refused')
  assert.deepEqual(rows(store, chat)[0].offers, [])

  host.turns[1].state = 'unknown'
  await store.open(chat)
  assert.deepEqual(rows(store, chat)[1].offers, ['check_again'])
  await store.sendAgain('op_2')
  await store.resume('op_2')
  assert.equal(host.of('chats.send').length, 2)
  assert.equal(host.of('continue').length, 0)
  await store.recheck('op_2')
  assert.equal(host.of('reconcile').length, 1)
  await until(() => rows(store, chat)[1].turn.state === 'done')
})

test('a delete elsewhere while an item waits: refused, the text stays with Send in a new chat', async () => {
  const {host, page, until} = world()
  const {store} = page()
  const chat = store.newChat()
  host.deleted.add(chat)
  await store.send(chat, draft('kept'))
  const [item] = store.chat(chat).sending
  assert.equal(item.state, 'refused')
  assert.equal(item.text, 'kept')
  assert.deepEqual(rows(store, chat)[0].offers, ['send_new_chat'])
  const next = await store.sendAgain(rows(store, chat)[0].turn.key)
  assert.notEqual(next.chat, chat)
  assert.equal(host.turns[0].chat, next.chat)
  assert.equal(host.turns[0].ask.text, 'kept')
  await until(() => store.chat(chat).sending.length === 0)
})

test('another scope: nothing of the first is left. Page and popup read the same object', async () => {
  const {page} = world()
  let scope = 'first'
  const {store} = page({shellScope: () => scope})
  const chat = store.newChat()
  await store.send(chat, draft('mine'))
  assert.equal(store.chat(chat), store.chat(chat))
  assert.equal(rows(store, chat).length, 1)
  scope = 'second'
  const after = store.chat(chat)
  assert.deepEqual(after.turns, [])
  assert.equal(after.head, null)
  assert.equal(after.queue, null)
  assert.equal(after.undo, null)
  assert.deepEqual(after.sending, [])
})

test('a chat that runs in the background is asked by the list every 15 s, and one held read is open at most', async () => {
  const {time, host, page} = world()
  // A held read is open until it is answered or given up.
  const open = new Set()
  let most = 0
  const send = host.send
  host.send = async (entry, input, more) => {
    if (entry !== 'inspect' || !input.cursor) return send(entry, input, more)
    open.add(more.signal)
    most = Math.max(most, [...open].filter(signal => !signal.aborted).length)
    try {
      return await send(entry, input, more)
    } finally {
      open.delete(more.signal)
    }
  }
  const {store} = page()
  const one = store.newChat(),
    two = store.newChat()
  await store.send(one, draft('one'))
  await store.send(two, draft('two'))
  await store.open(one)
  await store.open(two)
  await quiet()
  const asked = host.of('chats.list').length
  await time.advance(15000)
  await quiet()
  await time.advance(15000)
  await quiet()
  assert.equal(host.of('chats.list').length, asked + 2)
  assert.equal(most, 1)
  host.turns[0].state = 'done'
  await time.advance(15000)
  await quiet()
  assert.equal(rows(store, one)[0].turn.state, 'done')
  store.dispose()
})

test('a send and a queue with two files: chats.files first with the IDs of the item, then the send with their references. A lost answer at either, and a reload between them: two files and one run', async () => {
  for (const kind of ['send', 'queue']) {
    const entry = kind === 'send' ? 'chats.send' : 'chats.queue'
    for (const lost of ['chats.files', entry]) {
      const {host, page, until} = world()
      const {store} = page()
      const chat = store.newChat()
      if (kind === 'queue') await store.send(chat, draft('before'))
      const made = host.turns.length
      const seen = host.calls.length
      host.lose(lost)
      store[kind](chat, draft('two files', ['a.txt', 'b.txt']), 'next')
      await until(() => (kind === 'send' ? host.turns.length > made : host.queues.size === 1))
      await until(() => store.chat(chat).sending.length === 0 && host.of(lost).length >= 2)
      const calls = host.calls.slice(seen).filter(c => c.entry === 'chats.files' || c.entry === entry)
      assert.equal(calls[0].entry, 'chats.files')
      assert.equal(host.files.size, 2)
      const ids = [...new Set(calls.flatMap(c => c.input.items ?? []).map(f => f.id))]
      const carried = calls.at(-1).input.item ?? calls.at(-1).input
      assert.deepEqual(
        carried.references.filter(r => r.kind === 'file').map(r => r.id),
        ids
      )
      assert.equal(host.turns.length, kind === 'send' ? 1 : 1)
      assert.equal(host.queues.size, kind === 'send' ? 0 : 1)
    }
    // A reload between chats.files and the request that follows it.
    const {host, page, until} = world()
    const first = page()
    const chat = first.store.newChat()
    if (kind === 'queue') await first.store.send(chat, draft('before'))
    const sent = host.of(entry).length
    const release = host.holdReply('chats.files')
    first.store[kind](chat, draft('two files', ['a.txt', 'b.txt']), 'next')
    await until(() => host.of('chats.files').length === 1)
    first.store.dispose()
    const second = page()
    await second.store.open(chat)
    release()
    await until(async () => (await second.outbox.all(chat)).length === 0)
    assert.equal(host.files.size, 2)
    assert.equal(host.turns.length, 1)
    assert.equal(host.queues.size, kind === 'send' ? 0 : 1)
    assert.ok(host.of(entry).length > sent)
  }
})

test('a turn that waits resumes by its own operation and starts no second run', async () => {
  const {host, page} = world()
  const {store} = page()
  const chat = store.newChat()
  host.next = {state: 'blocked', reason: 'machine_offline'}
  await store.send(chat, draft('wait'))
  await store.open(chat)
  assert.deepEqual(rows(store, chat)[0].offers, ['continue'])
  await store.resume('op_1')
  assert.deepEqual(
    host.of('continue').map(c => c.input),
    [{operation: 'op_1'}]
  )
  assert.equal(host.of('chats.send').length, 1)
  assert.equal(host.turns.length, 1)
})

test('a put sends the seven fields and no other, and a lost answer ends with one queue row on the page', async () => {
  const {time, host, page} = world()
  const {store} = page()
  const chat = store.newChat()
  await store.send(chat, draft('before'))
  const first = host.holdReply('chats.queue')
  host.lose('chats.queue')
  store.queue(chat, draft('next'))
  await quiet()
  assert.equal(host.of('chats.queue').length, 1)
  first()
  await quiet()
  assert.equal(store.chat(chat).link, 'reconnecting')
  assert.equal(store.chat(chat).sending.length, 1)
  assert.equal(store.chat(chat).queue, null)
  const second = host.holdReply('chats.queue')
  await time.advance(500)
  await quiet()
  assert.equal(host.of('chats.queue').length, 2)
  assert.equal(store.chat(chat).sending.length, 1)
  second()
  await quiet()
  const [one, two] = host.of('chats.queue').map(c => c.input.item)
  assert.deepEqual(Object.keys(one).sort(), ['bound', 'chat', 'id', 'input', 'mode', 'references', 'text'])
  assert.deepEqual(Object.keys(one.input).sort(), ['answer_only', 'local_only', 'machine'])
  assert.deepEqual(two, one)
  assert.equal(host.queues.size, 1)
  assert.deepEqual(store.chat(chat).sending, [])
  assert.equal(store.chat(chat).queue.id, one.id)
})

test('a queued text stands in exactly one place, sending or queue, at every moment the page can see', async () => {
  for (const read of [false, true]) {
    const {time, host, page} = world()
    const {store} = page()
    const chat = store.newChat()
    await store.send(chat, draft('before'))
    const places = () => {
      const {sending, queue} = store.chat(chat)
      return sending.filter(item => item.text === 'next').length + Number(queue?.text === 'next')
    }
    const seen = []
    store.on(() => seen.push(places()))
    host.lose('chats.queue')
    await store.queue(chat, draft('next'))
    if (read) {
      // The coordinator holds it and the page has no answer: a read of the chat shows the same text.
      await store.open(chat)
      seen.push(places())
    }
    await time.advance(500)
    await quiet()
    seen.push(places())
    assert.deepEqual(store.chat(chat).sending, [])
    assert.deepEqual([...new Set(seen.slice(seen.indexOf(1)))], [1])
  }
})

test('a read of the chat that was asked before a put was answered does not take the queued text away', async () => {
  const {host, page} = world()
  const {store} = page()
  const chat = store.newChat()
  await store.send(chat, draft('before'))
  const release = host.holdReply('chats.page')
  const opened = store.open(chat)
  await quiet()
  await store.queue(chat, draft('next'))
  assert.equal(store.chat(chat).queue.text, 'next')
  release()
  await opened
  assert.equal(store.chat(chat).queue?.text, 'next')
})

test('a put that answers key_reused leaves the text as not queued, with the composer holding it', async () => {
  const {host, page} = world()
  const {store} = page()
  const chat = store.newChat()
  await store.send(chat, draft('before'))
  const send = host.send
  host.send = (entry, input, more) => {
    if (entry === 'chats.queue') return Promise.reject(refusal('key_reused', 409))
    return send(entry, input, more)
  }
  const other = page().store
  await other.open(chat)
  const answer = await other.queue(chat, draft('not queued'))
  assert.equal(answer.code, 'key_reused')
  assert.equal(other.chat(chat).queue, null)
  assert.equal((await other.draft(chat)).text, 'not queued')
  assert.deepEqual(other.chat(chat).sending, [])
})

test('undo of a refused send takes it away, and no request is made for it', async () => {
  const {host, page} = world()
  const {store, outbox} = page()
  const chat = store.newChat()
  host.deleted.add(chat)
  await store.send(chat, draft('kept'))
  assert.equal((await store.undo(chat)).text, 'kept')
  assert.deepEqual(await outbox.all(chat), [])
  assert.deepEqual(rows(store, chat), [])
  assert.equal(host.of('inspect').length, 0)
})

test('a queued turn that the coordinator starts when the turn before ends is shown and followed', async () => {
  const {host, page, until} = world()
  const {store} = page()
  const chat = store.newChat()
  await store.send(chat, draft('one'))
  await store.queue(chat, draft('two'))
  host.turns[0].state = 'done'
  const queued = store.chat(chat).queue
  host.queues.delete(chat)
  host.start(chat, queued.id, queued.text)
  await until(() => rows(store, chat).length === 2 && host.of('inspect').some(c => c.input.operation === 'op_2'), 25000)
  assert.equal(store.chat(chat).queue, null)
})

test('a finished turn stays the same object while another one changes', async () => {
  const {host, page, until} = world()
  const {store} = page()
  const chat = store.newChat()
  await store.send(chat, draft('one'))
  host.turns[0].state = 'done'
  await store.open(chat)
  await store.send(chat, draft('two'))
  const [done, running] = rows(store, chat)
  host.turns[1].state = 'done'
  await until(() => rows(store, chat)[1] !== running, 25000)
  assert.equal(rows(store, chat)[0], done)
})

// A queued text whose put the coordinator took and never answered, read back by the page.
async function unanswered() {
  const {time, host, page} = world()
  const {store, outbox} = page()
  const chat = store.newChat()
  await store.send(chat, draft('before'))
  host.lose('chats.queue')
  await store.queue(chat, draft('next'))
  await store.open(chat)
  assert.equal(store.chat(chat).queue.text, 'next')
  const asked = op => host.of('chats.queue').filter(c => c.input.op === op).length
  return {time, host, page, store, outbox, chat, asked}
}

async function gone({time, host, store, outbox, chat}) {
  await time.advance(60000)
  await quiet()
  assert.equal(host.queues.size, 0)
  assert.equal(host.turns.length, 1)
  assert.equal(store.chat(chat).queue, null)
  assert.deepEqual(store.chat(chat).sending, [])
  assert.deepEqual(await outbox.all(chat), [])
}

for (const [title, back] of [
  ['take after a read that shows a put without an answer removes it at the coordinator and is not put again', 'take'],
  ['undo after a read that shows a put without an answer removes it at the coordinator and is not put again', 'undo']
])
  test(title, async () => {
    const at = await unanswered()
    assert.equal((await at.store[back](at.chat)).text, 'next')
    await quiet()
    assert.equal(at.host.queues.size, 0)
    await gone(at)
    assert.equal(at.asked('put'), 1)
  })

test('a take while the put is being tried again waits for that try, and then removes what it left', async () => {
  for (const gate of ['hold', 'holdReply']) {
    const at = await unanswered()
    const release = at.host[gate]('chats.queue')
    at.host.lose('chats.queue')
    await at.time.advance(500)
    await quiet()
    assert.equal(at.asked('put'), 2)
    await at.store.take(at.chat)
    await quiet()
    assert.equal(at.store.chat(at.chat).queue, null)
    release()
    await quiet()
    await gone(at)
    assert.equal(at.asked('put'), 2)
  }
})

test('a take that does not reach the coordinator is asked again, also after a reload, and no read shows the row', async () => {
  for (const reload of [false, true]) {
    const at = await unanswered()
    const answer = at.host.take
    let down = true
    at.host.take = (entry, input, signal) =>
      down && input.op === 'take' ? Promise.reject(new Error('no answer')) : answer(entry, input, signal)
    if (reload) at.store.dispose()
    const first = reload ? at.page() : null
    if (first) await first.store.open(at.chat)
    const one = first ?? at
    await one.store.take(at.chat)
    await quiet()
    await one.store.open(at.chat)
    assert.equal(one.store.chat(at.chat).queue, null)
    assert.equal(at.host.queues.size, 1)
    first?.store.dispose()
    down = false
    const now = first ? at.page() : at
    await gone({...at, store: now.store, outbox: now.outbox})
  }
})

test('a take in a tab that was open before another tab queued the text removes it at the coordinator too', async () => {
  const {time, host, page} = world()
  const one = page(),
    two = page()
  await quiet()
  const chat = one.store.newChat()
  await one.store.send(chat, draft('before'))
  host.lose('chats.queue')
  await one.store.queue(chat, draft('next'))
  await two.store.open(chat)
  assert.equal((await two.store.take(chat)).text, 'next')
  await quiet()
  assert.equal(host.queues.size, 0)
  await time.advance(60000)
  await quiet()
  assert.equal(host.queues.size, 0)
  assert.equal(host.of('chats.queue').filter(c => c.input.op === 'put').length, 1)
  assert.deepEqual(await one.outbox.all(chat), [])
})

test('a send and a queue with keep true leave the stored draft of the chat and its undo as they were, and without keep both are as before', async () => {
  const {host, page} = world()
  const {store, outbox} = page()
  const chat = store.newChat()
  await store.send(chat, draft('first'))
  // What the person has typed and not sent, with the undo of the last send still there.
  const typed = draft('typed', ['a.txt'])
  await outbox.draft(chat, typed)
  const undo = store.chat(chat).undo
  assert.equal(undo.kind, 'sent')

  // The first turn runs, so this one is queued behind it.
  const queued = await store.queue(chat, draft('spoken while it runs'), 'next', {keep: true})
  assert.equal(queued.code, null)
  assert.equal(store.chat(chat).queue.text, 'spoken while it runs')
  assert.deepEqual(await store.draft(chat), typed)
  assert.deepEqual(store.chat(chat).undo, undo)

  const other = store.newChat()
  await outbox.draft(other, typed)
  const sent = await store.send(other, draft('spoken'), {keep: true})
  assert.equal(sent.code, null)
  assert.equal(host.turns.length, 2)
  assert.deepEqual(await store.draft(other), typed)
  assert.equal(store.chat(other).undo, null)

  // Without keep, as before: the stored draft is gone and the undo is that of this send.
  const plain = await store.send(other, draft('typed and sent'))
  assert.equal(await store.draft(other), null)
  assert.deepEqual([store.chat(other).undo.kind, store.chat(other).undo.key], ['sent', plain.key])
  const third = store.newChat()
  await store.send(third, draft('one'))
  await outbox.draft(third, typed)
  const behind = await store.queue(third, draft('two'))
  assert.equal(await store.draft(third), null)
  assert.deepEqual([store.chat(third).undo.kind, store.chat(third).undo.key], ['queued', behind.key])
})

test('a program that reported offers its step on the newest turn alone, and the answer keeps the choices', async () => {
  const {host, page, until} = world()
  const {store} = page()
  const chat = store.newChat()
  const steps = [{index: 1, action: 'tasks.run', state: 'reported'}]
  host.next = {state: 'reported', steps}
  await store.send(chat, {...draft('set up the phone'), local_only: true})
  await store.open(chat)
  assert.deepEqual(rows(store, chat)[0].offers, ['step_done'])
  await store.stepDone('op_1')
  await until(() => host.turns.length === 2)
  const sent = host.of('chats.send')[1].input
  assert.equal(sent.chat, chat)
  assert.equal(sent.local_only, true)
  assert.equal(sent.machine, null)
  await store.open(chat)
  assert.deepEqual(rows(store, chat)[0].offers, [])
  // Pressed for a turn that is no longer the newest one, it sends nothing.
  await store.stepDone('op_1')
  assert.equal(host.turns.length, 2)
})

test('a new chat is sent into the Universe that its first words were written in, also after a switch', async () => {
  const {host, page} = world()
  let chosen = 'work'
  const {store} = page({universe: {id: () => chosen, all: () => [{id: 'work'}, {id: 'home'}]}})
  const chat = store.newChat()
  await store.draft(chat, draft('plan'))
  chosen = 'home'
  assert.equal(store.universe(chat), 'work')
  await store.send(chat, draft('plan'))
  assert.equal(host.of('chats.send')[0].input.universe, 'work')
})
