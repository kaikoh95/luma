// Contract 5.13, part 4: the queued follow-up. The queue's rows are real rows of a real journal in a folder of the
// test's own, the runs they are bound to are scripted, and so is the contract that a send goes through.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {createQueue, judge} from '../hub/chat-queue.js'
import {queue as writeQueue} from '../hub/chat-marks.js'
import {openJournal} from '../hub/engine-journal.js'
import {levels} from '../hub/engine-levels.js'
import {openStore} from '../hub/engine-store.js'
import {clock} from './support/clock.js'
import {tempFolder} from './support/temp.js'

const account = 'a11ce000-0000-4000-8000-00000000000a',
  machine = 'a11ce000-0000-4000-8000-000000000002'

const turn = () => new Promise(setImmediate)
async function until(holds) {
  for (let i = 0; i < 200; i++) {
    if (holds()) return
    await turn()
  }
  assert.fail('it never happened')
}

function world(t) {
  const file = join(tempFolder(t), 'store'),
    time = clock({at: 1000})
  const runs = new Map(),
    cards = new Map(),
    settings = new Map(),
    watchers = new Set(),
    reads = {rows: 0}
  let epoch = 1,
    store,
    journal
  const open = () => {
    store = openStore({file, key: Buffer.alloc(32, 7), id: 'store_1', machine: 'machine_1', program: 'program_1'})
    journal = openJournal({store, clock: time, moves: {}, versions: [1]})
  }
  open()
  t.after(() => journal.close())

  const overlay = view => ({
    ...view,
    rows: table => (reads.rows++, view.rows(table)),
    epoch: () => epoch,
    setting: name => settings.get(name) ?? null,
    operation: id => {
      const run = [...runs.values()].find(r => r.operation === id)
      return run ? {operation: id, run: run.id} : null
    },
    run: id => runs.get(id) ?? null,
    steps: id => runs.get(id)?.steps ?? [],
    waiting: ({run}) => [...cards.values()].filter(card => card.run === run && card.state === 'open'),
    handoff: id => cards.get(id) ?? null,
    chat: id => ({rows: [], runs: [], revision: 0, id})
  })
  const port = {
    get view() {
      return overlay(journal.view)
    },
    transact: (fn, options) => journal.transact(view => fn(overlay(view)), options),
    changed: (run, signal) =>
      new Promise((resolve, reject) => {
        const watcher = {run, resolve}
        watchers.add(watcher)
        signal?.addEventListener('abort', () => (watchers.delete(watcher), reject(signal.reason)), {once: true})
      })
  }

  // The scripted contract. It keeps one run for each key, as the engine does.
  const calls = [],
    opened = new Map()
  const script = {start: null}
  const contract = {
    async start(args) {
      calls.push({entry: 'start', ...args})
      const key = args.input.key
      await script.start?.(args)
      if (!opened.has(key)) opened.set(key, 'run_sent_' + opened.size)
      return {state: 'running', ids: {run: opened.get(key)}, problem: null}
    },
    async steer(args) {
      calls.push({entry: 'steer', ...args})
      return {state: 'waiting', ids: {run: 'run_1'}, problem: null}
    },
    async answer(args) {
      calls.push({entry: 'answer', ...args})
      return {state: 'running', ids: {}, problem: null}
    }
  }
  const link = {up: true}
  // Stands for the door's own function.
  const door = {
    machine,
    fail: false,
    channelOf(by) {
      if (door.fail) throw new Error('no such door')
      return {via: by.via, account: {id: account, standing: 'owner'}, machine: door.machine, handle: by.handle}
    }
  }
  const drivers = []
  const driver = () => {
    const made = createQueue({
      journal: port,
      contract,
      stamp: channel => ({ok: true, requester: {channel}}),
      history: {sees: () => true},
      levels,
      linked: async () => {
        await link.wait
        return link.up
      },
      channelOf: door.channelOf,
      clock: time
    })
    drivers.push(made)
    return made
  }
  t.after(() => drivers.forEach(made => made.close()))

  const run = (name, state = 'done', more = {}) => {
    const id = 'run_' + name
    runs.set(id, {id, operation: 'op_' + name, state, reason: null, steps: [], ...more})
    return 'op_' + name
  }
  const move = (name, state, more = {}) => {
    const id = 'run_' + name
    Object.assign(runs.get(id), {state, ...more})
    for (const watcher of [...watchers]) if (watcher.run === id) watchers.delete(watcher), watcher.resolve()
  }
  const read = chat => {
    const text = journal.view.text('chatqueue_' + chat)?.text
    return text ? JSON.parse(text) : null
  }
  const write = (chat, item) => journal.transact(view => writeQueue(view, item, chat), {flush: true})
  // What the door writes at a put (Contract 5.13, PUT, TAKE, SEND).
  const put = async (made, chat, more = {}) => {
    const item = {
      v: 1,
      id: 'key_' + chat,
      chat,
      bound: 'op_' + chat,
      text: 'and then this',
      references: [],
      input: {machine: null, answer_only: false, local_only: false},
      by: {via: 'app', handle: null},
      scope: made.scopeOf(port.view, {chat, machine: null}),
      released: false,
      mode: 'next',
      state: 'waiting',
      reason: null,
      operation: null,
      at: 1000,
      ...more
    }
    await write(chat, item)
    return item
  }
  return {
    port,
    time,
    calls,
    opened,
    script,
    link,
    door,
    reads,
    settings,
    cards,
    driver,
    run,
    move,
    read,
    write,
    put,
    newEpoch: () => epoch++,
    async restart() {
      await journal.close()
      watchers.clear()
      open()
    },
    starts: () => calls.filter(call => call.entry === 'start')
  }
}

test('each row of the table of 09 Queued follow-ups against the simulated store and a scripted contract: done, reported, failed and denied send once, stopped and unknown hold with that reason', async t => {
  const w = world(t),
    queue = w.driver()
  for (const state of ['done', 'reported', 'failed', 'denied', 'stopped', 'unknown']) {
    w.run(state, 'running')
    await w.put(queue, state)
  }
  await queue.start()
  assert.equal(w.calls.length, 0)
  for (const state of ['done', 'reported', 'failed', 'denied', 'stopped', 'unknown']) w.move(state, state)
  await until(() => w.starts().length === 4 && w.read('unknown')?.state === 'held')
  await until(() => ['done', 'reported', 'failed', 'denied'].every(chat => w.read(chat) === null))
  assert.deepEqual(
    w
      .starts()
      .map(call => call.input.key)
      .sort(),
    ['key_denied', 'key_done', 'key_failed', 'key_reported']
  )
  for (const chat of ['stopped', 'unknown']) {
    const row = w.read(chat)
    assert.deepEqual([row.state, row.reason, row.text], ['held', chat, 'and then this'])
  }
})

test('a send carries the queued words as a new luma.ask turn from the app, with its key and no wait', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a')
  await w.put(queue, 'a', {input: {machine: null, answer_only: true, local_only: false}})
  await queue.start()
  const [call] = w.starts()
  assert.deepEqual(call.input, {
    action: 'luma.ask',
    input: {text: 'and then this', references: [], chat: 'a', answer_only: true, local_only: false},
    key: 'key_a',
    separateFrom: null,
    wait: 0,
    base: null,
    deadline: null,
    minted: false,
    review: false,
    tell: 'chat'
  })
  assert.equal(call.channel.via, 'app')
  assert.equal(call.channel.machine, machine)
  assert.deepEqual(call.requester, {channel: call.channel})
})

test('the channel is asked for at the send and not at the put, so a machine ID that changed in between is the one that start gets', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a', 'running')
  await w.put(queue, 'a')
  await queue.start()
  w.door.machine = 'a11ce000-0000-4000-8000-000000000003'
  w.move('a', 'done')
  await until(() => w.read('a') === null)
  assert.equal(w.starts()[0].channel.machine, 'a11ce000-0000-4000-8000-000000000003')
})

test('a channel that cannot be made holds the text with not_connected', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a')
  await w.put(queue, 'a')
  w.door.fail = true
  await queue.start()
  assert.deepEqual(
    [w.read('a').state, w.read('a').reason, w.read('a').text],
    ['held', 'not_connected', 'and then this']
  )
  assert.equal(w.calls.length, 0)
})

test('a step of the bound run that is unknown holds a run that reads as done', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a', 'done', {steps: [{state: 'unknown'}]})
  await w.put(queue, 'a')
  await queue.start()
  assert.deepEqual([w.read('a').state, w.read('a').reason], ['held', 'unknown'])
})

test('a blocked or unavailable run holds with its own code, and a paused run is waited for', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a', 'blocked', {reason: 'expired'})
  w.run('b', 'unavailable', {reason: 'machine_offline'})
  w.run('c', 'blocked', {reason: null})
  for (const chat of ['a', 'b', 'c']) await w.put(queue, chat)
  await queue.start()
  assert.deepEqual([w.read('a').reason, w.read('b').reason], ['expired', 'machine_offline'])
  assert.equal(w.read('c').state, 'waiting')
  assert.equal(w.calls.length, 0)
})

test('a crash before the send, after the send and before the note, and after the note: one run each time, by the same key', async t => {
  for (const when of ['before', 'after', 'noted']) {
    const w = world(t),
      first = w.driver()
    w.run('a')
    await w.put(first, 'a')
    if (when === 'before')
      w.script.start = () => {
        throw new Error('the process ended')
      }
    if (when === 'after') w.script.start = () => first.close()
    await first.start()
    first.close()
    w.script.start = null
    assert.equal(w.read('a')?.state ?? null, when === 'noted' ? null : 'sent')
    await w.restart()
    await w.driver().start()
    assert.equal(w.read('a'), null)
    assert.deepEqual([...w.opened.keys()], ['key_a'])
    assert.equal(w.starts().length, when === 'noted' ? 1 : 2)
  }
})

test('machine, provider, permission and the link changed: held with its own reason, by its own field of SCOPE. After the word send a stopped and an unknown one go once by the scope of now, and a change after that word holds it again', async t => {
  const w = world(t),
    queue = w.driver()
  const choose = change =>
    w.settings.set('route.chat.a', {
      machine: 'm1',
      provider: 'p1',
      model: 'x',
      effort: null,
      mode: 'ask',
      ...change
    })
  choose({})
  w.run('a', 'running')
  const item = await w.put(queue, 'a', {by: {via: 'portal', handle: 'pair_1'}})
  const held = async expected => {
    w.move('a', 'done')
    await w.write('a', {...item, state: 'waiting'})
    await queue.wake('a')
    assert.deepEqual([w.read('a').state, w.read('a').reason], ['held', expected])
  }
  choose({machine: 'm2'})
  await held('machine_changed')
  choose({provider: 'p2'})
  await held('provider_changed')
  choose({model: 'y'})
  await held('provider_changed')
  choose({mode: 'full'})
  await held('permission_changed')
  choose({})
  w.newEpoch()
  await held('machine_changed')
  w.link.up = false
  await w.write('a', {...item, scope: queue.scopeOf(w.port.view, {chat: 'a', machine: null})})
  await queue.wake('a')
  assert.equal(w.read('a').reason, 'link_ended')
  w.link.up = true
  assert.equal(w.calls.length, 0)

  // The word send writes the scope of now.
  for (const state of ['stopped', 'unknown']) {
    w.move('a', state)
    const scope = queue.scopeOf(w.port.view, {chat: 'a', machine: null})
    await w.write('a', {...item, id: 'key_' + state, scope, released: true})
    await queue.wake('a')
    assert.equal(w.read('a'), null)
  }
  assert.deepEqual([...w.opened.keys()], ['key_stopped', 'key_unknown'])

  const scope = queue.scopeOf(w.port.view, {chat: 'a', machine: null})
  choose({provider: 'p3'})
  await w.write('a', {...item, scope, released: true})
  await queue.wake('a')
  assert.deepEqual([w.read('a').state, w.read('a').reason], ['held', 'provider_changed'])
  assert.equal(w.starts().length, 2)
})

test('steer goes to the waiting run as steering and answers no card. With the card gone: stale_card and the text is there', async t => {
  const w = world(t),
    queue = w.driver()
  const card = {id: 'h1', run: 'run_a', state: 'open', class: 'approval', control: 'approve', pinned: [], seq: 5}
  w.cards.set('h1', card)
  w.run('a', 'waiting', {chat: 'a', steers: []})
  await w.put(queue, 'a', {mode: 'steer'})
  await queue.start()
  assert.deepEqual(
    w.calls.map(call => [call.entry, call.input]),
    [['steer', {operation: 'op_a', text: 'and then this', key: 'key_a'}]]
  )
  assert.equal(card.state, 'open')
  assert.equal(w.read('a'), null)

  card.state = 'withdrawn'
  await w.put(queue, 'a', {mode: 'steer'})
  await queue.wake('a')
  assert.deepEqual(
    [w.read('a').state, w.read('a').reason, w.read('a').text],
    ['refused', 'stale_card', 'and then this']
  )
  assert.equal(w.calls.length, 1)
})

test('a follow-up that is not steering waits while the bound run waits', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a', 'waiting')
  await w.put(queue, 'a')
  await queue.start()
  assert.equal(w.calls.length, 0)
  w.move('a', 'done')
  await until(() => w.read('a') === null)
  assert.equal(w.starts().length, 1)
})

test('two triggers at once, and a restart with 20 rows: one send each, and the driver reads each row once', async t => {
  const w = world(t),
    first = w.driver()
  w.run('a')
  await w.put(first, 'a')
  await Promise.all([first.wake('a'), first.wake('a')])
  assert.equal(w.starts().length, 1)

  for (let i = 0; i < 20; i++) {
    w.run('c' + i)
    await w.put(first, 'c' + i)
  }
  await w.restart()
  w.reads.rows = 0
  await w.driver().start()
  assert.equal(w.reads.rows, 1)
  assert.equal(w.starts().length, 21)
  assert.equal(new Set(w.starts().map(call => call.input.key)).size, 21)
})

test('a put after start(): wake reads that row and it goes, with no restart. A take at the same moment as the send: one of the two', async t => {
  const w = world(t),
    queue = w.driver()
  await queue.start()
  w.run('a')
  await w.put(queue, 'a')
  await queue.wake('a')
  assert.equal(w.starts().length, 1)

  // What the door does at a take.
  const take = chat =>
    w.port.transact(view => {
      const text = view.text('chatqueue_' + chat)?.text
      if (!text || JSON.parse(text).state !== 'waiting') return {value: false}
      return {changes: writeQueue(view, null, chat).changes, value: true}
    })
  for (const [chat, takeFirst] of [
    ['b', true],
    ['c', false]
  ]) {
    w.run(chat)
    await w.put(queue, chat)
    const before = w.starts().length
    const [a, b] = takeFirst ? [take(chat), queue.wake(chat)] : [queue.wake(chat), take(chat)]
    const taken = await (takeFirst ? a : b)
    await (takeFirst ? b : a)
    assert.equal(w.starts().length - before, taken ? 0 : 1)
    assert.equal(w.read(chat), null)
  }
})

test('judge sends for a run that ended and waits for one that runs', () => {
  const view = state => ({
    operation: () => ({run: 'run_1'}),
    run: () => ({id: 'run_1', state, reason: null}),
    steps: () => []
  })
  const item = {bound: 'op_1', by: {via: 'app'}, scope: {}, released: false, mode: 'next'}
  const now = {scope: {}, linked: true}
  assert.deepEqual(judge(view('done'), item, now), {do: 'send', reason: null})
  assert.deepEqual(judge(view('running'), item, now), {do: 'wait', reason: null})
})

test('a wake that comes while the row is being looked at resolves only after it was judged again', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a', 'running')
  await w.put(queue, 'a', {by: {via: 'portal', handle: 'pair_1'}})
  const gate = Promise.withResolvers()
  w.link.wait = gate.promise
  const first = queue.wake('a')
  // The put of another item, behind a run that has ended, while the first look still asks for the link.
  w.run('b')
  w.link.wait = null
  await w.write('a', {...w.read('a'), id: 'key_again', bound: 'op_b'})
  const second = queue.wake('a')
  gate.resolve()
  await second
  assert.equal(w.starts().length, 1)
  await first
})

test('Steer now on a running run is one contract.steer and no start, and the row is gone, also when the run ends right after it', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a', 'running', {chat: 'a', steers: []})
  await w.put(queue, 'a', {mode: 'steer', released: true})
  await queue.wake('a')
  w.move('a', 'done')
  await queue.wake('a')
  assert.deepEqual(
    w.calls.map(call => call.entry),
    ['steer']
  )
  assert.equal(w.read('a'), null)
})

test('after a restart at sent with the text among the steers of the ended run nothing is sent', async t => {
  const w = world(t),
    queue = w.driver()
  await queue.start()
  queue.close()
  await w.port.transact(
    () => ({
      changes: [
        {
          table: 'texts',
          id: 'text_steered',
          value: {
            id: 'text_steered',
            author: {kind: 'owner', id: account, label: 'none'},
            text: 'and then this',
            bytes: 13,
            sha: 'sha256:0'
          }
        }
      ],
      value: true
    }),
    {flush: true}
  )
  w.run('a', 'done', {chat: 'a', steers: [{text: 'text_steered'}]})
  await w.put(queue, 'a', {mode: 'steer', released: true, state: 'sent'})
  await w.restart()
  await w.driver().start()
  assert.equal(w.read('a'), null)
  assert.equal(w.calls.length, 0)
})

test('a queued follow-up with a reference of the page is sent with the three fields that a run takes', async t => {
  const w = world(t),
    queue = w.driver()
  w.run('a')
  const reference = {
    v: 1,
    kind: 'file',
    workspace: 'w',
    id: 'f1',
    universe: null,
    revision: 1,
    sub: null,
    label: 'a.txt'
  }
  await w.put(queue, 'a', {references: [reference]})
  await queue.start()
  assert.deepEqual(w.starts()[0].input.input.references, [{kind: 'file', id: 'f1', revision: 1}])
})

test('a change of the default mode of the program holds a message whose own choice names none', () => {
  const pin = {machine: 'm-1', provider: 'claude', model: null, effort: null, mode: null}
  const settings = {'route.role.reasoning-only': pin}
  const view = {setting: name => settings[name], epoch: () => 1}
  const queue = createQueue(/** @type {any} */ ({levels}))
  const scope = () => queue.scopeOf(view, {chat: 'chat_1', machine: undefined})
  const before = scope()
  settings['providers.program.m-1.claude'] = {
    model: null,
    effort: null,
    modes: {default: 'bypassPermissions'},
    confirmed: true
  }
  const after = scope()
  assert.notEqual(after.permission, before.permission)
  assert.deepEqual([after.machine, after.route], [before.machine, before.route])
})
