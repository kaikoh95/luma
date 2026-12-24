// Contract 5.13, part 5: the entries of chats at the door, over a real host in a temporary folder, and the way
// 'history' of Contract 5.1.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chatDoors} from '../hub/chat-doors.js'
import {todayTurn} from '../hub/chat-join.js'
import {createHistory} from '../hub/chat-history.js'
import {createSources} from '../hub/chat-sources.js'
import {openEngine} from '../hub/cutover.js'
import {createProducts} from '../hub/engine-products.js'
import {hostSecrets} from '../hub/host-secrets.js'
import {filesKind} from '../hub/products-files.js'
import {sha} from '../hub/engine-identity.js'
import {clock as scripted, random} from './support/clock.js'
import {route} from './support/gate.js'
import {tempFolder} from './support/temp.js'

const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222',
  pairing = 'pair_1'
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = {kind: 'owner', id: account, label: 'none'}
const RELAY_ANSWER = 786_432

async function world(t, {queue = null, doors = {}, attach} = {}) {
  const dir = tempFolder(t),
    clock = scripted({at: 1_800_000_000_000})
  const local = {
    chats: new Set(),
    added: [],
    out: false,
    has: chat => local.chats.has(chat),
    add: chat => (local.added.push(chat), local.chats.add(chat)),
    signedOut: () => local.out,
    away: requester => requester.kind === 'web'
  }
  const driver = {current: queue}
  const products = createProducts({kinds: [filesKind({clock})]})
  const history = createHistory({local, machine: 'machine_1'})
  // The parts of the host are there only once it is open.
  let host
  const sources = createSources({
    history,
    products,
    isolation: {mayRead: (...args) => host.parts.isolation.mayRead(...args)}
  })
  const table = chatDoors({history, sources, local, queue: () => driver.current, now: clock.now})
  const opened = await openEngine({
    dir,
    engine: {
      classes: {chat: 'v1'},
      account,
      workspace,
      program: 'test',
      ports: {
        products,
        clock,
        random: random('chats-door'),
        link: {},
        // A provider that never answers: every run that asks it stays under way.
        models: {
          async *call(_request, signal) {
            await new Promise(done => signal?.addEventListener('abort', done, {once: true}))
          }
        },
        web: {},
        catalogue: {
          routes: () => (host ? [route({host: host.machine, connection: 'none'})] : []),
          list: () => [],
          machine: id => ({id, account}),
          refresh: async () => {}
        }
      },
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      doors: {...table, ...doors},
      attach
    }
  })
  t.after(() => opened.close())
  assert.equal(opened.fault, null)
  const {door} = opened
  host = opened.host
  const ask =
    surface =>
    async (entry, input = {}) => {
      const peer = surface === 'portal' ? {id: pairing} : null
      return (await door.handle({surface, peer, body: {entry, input}})).value
    }
  const put = (...changes) => host.parts.journal.transact(() => ({changes, value: true}), {lane: 'owner', flush: true})
  return {
    host,
    door,
    constellation: opened.constellation,
    clock,
    local,
    driver,
    table,
    inApp: ask('app'),
    inPortal: ask('portal'),
    put
  }
}

const text = (id, words) => {
  const bytes = Buffer.from(words)
  return {table: 'texts', id, value: {id, author: owner, text: words, bytes: bytes.length, sha: sha(bytes)}}
}
const old = (turn, more = {}) => ({
  turn,
  at: 1000,
  source: 'portal',
  self: null,
  ask: {text: 'a question', cut: false, source: 'portal'},
  answer: null,
  other: [],
  state: 'done',
  detail: '',
  machine: null,
  parent: null,
  delegates: [],
  usage: null,
  execution: null,
  was: null,
  ...more
})
const chatRow = (id, turns, more = {}) => ({
  table: 'chats',
  id,
  value: {
    kind: 'chat',
    id,
    revision: 1,
    title: null,
    account,
    workspace,
    author: owner,
    draftedBy: null,
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe: 'none',
    status: 'known',
    operation: null,
    digest: null,
    body: {rows: [], turns, files: []},
    ...more
  }
})
const send = (chat, more = {}) => ({
  chat,
  key: uuid(900),
  text: 'what now',
  references: [],
  machine: null,
  answer_only: false,
  local_only: false,
  ...more
})
const fileItem = (n, more = {}) => ({
  id: 'file_' + String(n).padStart(32, 'x'),
  name: `note${n}.txt`,
  text: 'some words',
  ...more
})
const item = (chat, bound, more = {}) => ({
  id: uuid(700),
  chat,
  bound,
  text: 'and then this',
  references: [],
  input: {machine: null, answer_only: false, local_only: false},
  mode: 'next',
  ...more
})
const runsOf = (w, chat) => w.host.view.chat(chat)?.runs ?? []
const channelOfApp = w => ({
  via: 'app',
  account: {id: account, standing: 'owner'},
  constellation: w.constellation,
  workspace,
  machine: w.host.machine,
  deviceClass: 'hub',
  shares: 0,
  label: null,
  handle: null,
  capability: null,
  peer: null,
  insideRun: null,
  proof: null
})

test('each entry over the app and over the portal against a real host in a temporary folder. A paired device and a member: 403', async t => {
  const w = await world(t)
  await w.put(chatRow('chat_1', [old('turn_1')]))
  for (const [ask, title] of [
    [w.inApp, 'By the app'],
    [w.inPortal, 'By the portal']
  ]) {
    const list = await ask('chats.list')
    assert.deepEqual(
      list.items.map(head => head.id),
      ['chat_1']
    )
    assert.deepEqual([list.boxes, list.gone], [[], []])
    const page = await ask('chats.page', {chat: 'chat_1'})
    assert.equal(page.turns[0].id, 'turn_1')
    assert.equal((await ask('chats.text', {id: 'old:turn_1:ask'})).text, 'a question')
    for (const name of ['chats.source', 'chats.artefact'])
      assert.equal((await ask(name, {chat: 'chat_1', turn: 'turn_1', id: 'cite_no'})).state, 'not_found')
    await ask('chats.rename', {chat: 'chat_1', title})
    await ask('chats.archive', {chat: 'chat_1', archived: false})
    assert.equal((await ask('chats.head', {chat: 'chat_1'})).title, title)
  }
  const device = {kind: 'device', account: {id: account, standing: 'owner'}}
  const member = {kind: 'web', account: {id: account, standing: 'member'}}
  // A member is let through at the nine entries of the closed list (Contract 6.5) and refused at the other five.
  const closed = ['chats.send', 'chats.steer', 'chats.source', 'chats.artefact', 'chats.handover']
  const asked = async (entry, requester) => {
    try {
      await entry.run({view: w.host.view, host: w.host, requester, channel: {via: 'app'}, input: {}})
      return null
    } catch (error) {
      return [error.code, error.status].join(' ')
    }
  }
  for (const [name, entry] of Object.entries(w.table)) {
    assert.equal(await asked(entry, device), 'not_owner 403', name)
    assert.equal((await asked(entry, member)) === 'not_owner 403', closed.includes(name), name)
  }
})

test('send: a lost answer sent again gives one run. A deleted chat, a local one from the portal and one of an agent start nothing. A new ID opens a chat. While signed out a new chat and an older one that goes on are given to local.add before the run, the file or the queue row, and a steer too', async t => {
  const w = await world(t)
  const first = await w.inApp('chats.send', send('chat_new'))
  const again = await w.inApp('chats.send', send('chat_new'))
  assert.equal(first.chat, 'chat_new')
  assert.ok(first.turn)
  assert.deepEqual(again.turn, first.turn)
  assert.equal(runsOf(w, 'chat_new').length, 1)

  await w.put(chatRow('chat_gone', [old('turn_1')], {status: 'deleted'}))
  await w.put(chatRow('chat_local', [old('turn_1')]))
  w.local.chats.add('chat_local')
  await w.put(
    chatRow('chat_agent', [old('turn_1')], {
      ownerOfChat: {kind: 'connection', id: 'conn_1', account, machine: 'm', grant: 1, origin: 'none'}
    })
  )
  await assert.rejects(w.inApp('chats.send', send('chat_gone')), {code: 'not_found'})
  await assert.rejects(w.inPortal('chats.send', send('chat_local')), {code: 'not_found'})
  await assert.rejects(w.inApp('chats.send', send('chat_agent')), {code: 'unsupported'})
  for (const chat of ['chat_gone', 'chat_local', 'chat_agent']) assert.deepEqual(runsOf(w, chat), [])

  w.local.out = true
  await w.put(chatRow('chat_older', [old('turn_1')]))
  await w.inApp('chats.send', send('chat_older', {key: uuid(901)}))
  await w.inApp('chats.files', {chat: 'chat_files', items: [fileItem(1)]})
  assert.deepEqual(w.local.added, ['chat_older', 'chat_files'])
  w.driver.current = {wake: async () => {}, scopeOf: () => ({machine: 'a', route: 'b', permission: 'c', epoch: 1})}
  const run = w.host.view.run(runsOf(w, 'chat_older')[0])
  await w.inApp('chats.queue', {op: 'put', item: item('chat_older', run.operation)})
  assert.deepEqual(w.local.added, ['chat_older', 'chat_files', 'chat_older'])
  await w.inApp('chats.steer', {chat: 'chat_older', id: uuid(700)})
  assert.equal(w.local.added.at(-1), 'chat_older')
  assert.equal(w.local.added.length, 4)
})

test('the way history refuses an entry, a table that is not named, a text of another chat and a rejected append, with nothing written', async t => {
  let write, stored
  const after = []
  const doors = {
    'probe.write': {
      read: false,
      long: false,
      through: 'history',
      lane: () => null,
      run: async () => ({write, after: value => after.push(value)})
    }
  }
  const w = await world(t, {doors})
  await w.put(text('text_other', 'words of another chat'))
  const probe = () => w.inApp('probe.write')
  const own = text('chatmark_chat_1', 'x')
  const cases = [
    {ok: true, entries: [{type: 'setting', name: 'a', value: 1}], changes: [own], value: 1},
    {ok: true, entries: [], changes: [own, {table: 'notes', id: 'n', value: null}], value: 1},
    {ok: true, entries: [], changes: [own, text('text_other', 'rewritten')], value: 1},
    {ok: true, entries: [], changes: [own, {table: 'texts', id: 'text_other', value: null}], value: 1}
  ]
  for (const found of cases) {
    write = () => found
    await assert.rejects(probe(), {code: 'invalid_input'})
  }
  write = () => ({ok: true, entries: [], changes: [own, {table: 'chats', id: 'bad', value: 7}], value: 1})
  await assert.rejects(probe())
  stored = id => w.host.view.text(id)?.text ?? null
  assert.deepEqual([stored('chatmark_chat_1'), stored('text_other'), after], [null, 'words of another chat', []])
  write = () => ({ok: true, entries: [], changes: [own], value: 1})
  assert.equal(await probe(), 1)
  assert.deepEqual([stored('chatmark_chat_1'), after], ['x', [1]])
})

test('chats.files with a lost answer: one row for each file. Its references go with the send and stand in the ask of the run. 17 files and a file of 70,000 bytes go. A file over 500,000 bytes and a name twice are refused with nothing written', async t => {
  const w = await world(t)
  const input = {chat: 'chat_1', items: [fileItem(1), fileItem(2)]}
  const first = await w.inApp('chats.files', input)
  assert.deepEqual(await w.inApp('chats.files', input), first)
  assert.equal(w.host.view.rows('files').length, 2)
  await w.inApp('chats.send', send('chat_1', {references: first.references}))
  const run = w.host.view.run(runsOf(w, 'chat_1')[0])
  const stored = JSON.parse(w.host.view.text(w.host.view.operation(run.operation).input).text)
  assert.deepEqual(
    stored.references.map(reference => reference.id),
    [fileItem(1).id, fileItem(2).id]
  )

  const refusals = [
    [fileItem(30, {text: 'a'.repeat(500_001)})],
    [fileItem(31, {name: 'same.txt'}), fileItem(32, {name: 'SAME.txt'})]
  ]
  for (const items of refusals) await assert.rejects(w.inApp('chats.files', {chat: 'chat_1', items}))
  assert.equal(w.host.view.rows('files').length, 2)

  const many = Array.from({length: 17}, (_, n) => fileItem(10 + n))
  await w.inApp('chats.files', {chat: 'chat_1', items: many})
  await w.inApp('chats.files', {chat: 'chat_1', items: [fileItem(40, {text: 'a'.repeat(70_000)})]})
  assert.equal(w.host.view.rows('files').length, 20)
})

test('an answer over the relay stays below its limit with 20 long turns', async t => {
  const w = await world(t)
  const long = {text: 'é'.repeat(16_000), cut: false, source: 'portal'}
  const turns = Array.from({length: 25}, (_, n) => old('turn_' + n, {at: 1000 + n, ask: long, answer: long}))
  await w.put(chatRow('chat_1', turns))
  const page = await w.inPortal('chats.page', {chat: 'chat_1', limit: 20})
  assert.ok(page.turns.length > 1)
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < RELAY_ANSWER)
})

test('chats.queue put and send wake the driver of a double once after the append, and not when it was rejected. Without a driver: coordinator_offline', async t => {
  const woke = []
  const w = await world(t)
  await w.inApp('chats.send', send('chat_1'))
  const bound = w.host.view.run(runsOf(w, 'chat_1')[0]).operation
  const put = {op: 'put', item: item('chat_1', bound)}
  await assert.rejects(w.inApp('chats.queue', put), {code: 'coordinator_offline', status: 503})
  w.driver.current = {
    wake: async chat => woke.push([chat, w.host.view.text('chatqueue_' + chat) !== null]),
    scopeOf: () => ({machine: 'a', route: 'b', permission: 'c', epoch: 1})
  }
  await w.inApp('chats.queue', put)
  assert.deepEqual(woke, [['chat_1', true]])
  await assert.rejects(w.inApp('chats.queue', {op: 'put', item: item('chat_1', bound, {id: uuid(701)})}), {
    code: 'busy'
  })
  assert.equal(woke.length, 1)
  await w.inApp('chats.queue', {op: 'send', id: uuid(700)})
  assert.equal(woke.length, 2)
  const row = JSON.parse(w.host.view.text('chatqueue_chat_1').text)
  assert.deepEqual([row.state, row.released], ['waiting', true])
  w.driver.current = null
  await assert.rejects(w.inApp('chats.queue', {op: 'send', id: uuid(700)}), {code: 'coordinator_offline'})
  const taken = await w.inApp('chats.queue', {op: 'take', id: uuid(700)})
  assert.deepEqual([taken.taken, taken.item.text], [true, 'and then this'])
  assert.equal(w.host.view.text('chatqueue_chat_1'), null)
  assert.deepEqual(await w.inApp('chats.queue', {op: 'take', id: uuid(700)}), {taken: false, operation: null})
})

test('chats.queue put takes exactly the seven fields: one with by, scope, released or state is invalid_input, and so is a bound of another chat', async t => {
  const w = await world(t)
  w.driver.current = {wake: async () => {}, scopeOf: () => ({machine: 'a', route: 'b', permission: 'c', epoch: 1})}
  await w.inApp('chats.send', send('chat_1'))
  await w.inApp('chats.send', send('chat_2', {key: uuid(901)}))
  const boundOf = chat => w.host.view.run(runsOf(w, chat)[0]).operation
  for (const [name, value] of [
    ['by', {via: 'portal', handle: 'x'}],
    ['scope', {}],
    ['released', true],
    ['state', 'sent']
  ])
    await assert.rejects(
      w.inApp('chats.queue', {op: 'put', item: item('chat_1', boundOf('chat_1'), {[name]: value})}),
      {code: 'invalid_input'},
      name
    )
  await assert.rejects(w.inApp('chats.queue', {op: 'put', item: item('chat_1', boundOf('chat_2'))}), {
    code: 'invalid_input'
  })
  assert.equal(w.host.view.text('chatqueue_chat_1'), null)
  await w.inPortal('chats.queue', {op: 'put', item: item('chat_1', boundOf('chat_1'))})
  assert.deepEqual(JSON.parse(w.host.view.text('chatqueue_chat_1').text).by, {via: 'portal', handle: pairing})
})

test('a put whose answer was lost gives the same answer again and writes one row. The same id with another text is key_reused, and another id busy', async t => {
  const w = await world(t)
  w.driver.current = {wake: async () => {}, scopeOf: () => ({machine: 'a', route: 'b', permission: 'c', epoch: 1})}
  await w.inApp('chats.send', send('chat_1'))
  const bound = w.host.view.run(runsOf(w, 'chat_1')[0]).operation
  const put = {op: 'put', item: item('chat_1', bound)}
  const first = await w.inApp('chats.queue', put)
  w.clock.advance(1000)
  assert.deepEqual(await w.inApp('chats.queue', put), first)
  assert.equal(w.host.view.rows('texts').filter(row => row.id.startsWith('chatqueue_')).length, 1)
  await assert.rejects(w.inApp('chats.queue', {op: 'put', item: item('chat_1', bound, {text: 'else'})}), {
    code: 'key_reused'
  })
  await assert.rejects(w.inApp('chats.queue', {op: 'put', item: item('chat_1', bound, {id: uuid(701)})}), {
    code: 'busy'
  })
})

test('chats.handover: a box of the portal with a question and its reply with the 8 at place 15: chats.page shows one turn, and a second hand-over changes nothing. A turn whose hash stands in chatretired is taken in. last sets the row of the box to done, and chats.list says so', async t => {
  const w = await world(t)
  const box = sha(Buffer.from(pairing)).slice(7) + '.json'
  const boxRow = 'chatbox_1'
  await w.put(
    text(boxRow, JSON.stringify({v: 1, box, state: 'waiting', counts: null})),
    text('chatretired', JSON.stringify({v: 1, pairs: [[sha('x'), 9e12]]}))
  )
  const question = uuid(1),
    reply = question.slice(0, 14) + '8' + question.slice(15)
  const batch = {
    source: 'portal',
    chat: 'chat_box',
    title: null,
    archived: null,
    turns: [old(question), old(reply, {ask: null, answer: {text: 'an answer', cut: false, source: 'portal'}})]
  }
  const input = {source: 'portal', box, batch, last: true}
  await assert.rejects(w.inApp('chats.handover', input), {code: 'invalid_input'})
  await assert.rejects(w.inPortal('chats.handover', {...input, box: 'b'.repeat(64) + '.json'}), {code: 'not_found'})
  const first = await w.inPortal('chats.handover', input)
  assert.equal(first.added, 1)
  const page = await w.inPortal('chats.page', {chat: 'chat_box'})
  assert.deepEqual(
    page.turns.map(turn => [turn.ask.text, turn.answer.text]),
    [['a question', 'an answer']]
  )
  const row = w.host.view.row('chats', 'chat_box')
  assert.equal(row.ownerOfChat.kind, 'web')
  const second = await w.inPortal('chats.handover', input)
  assert.equal(second.added, 0)
  assert.deepEqual(w.host.view.row('chats', 'chat_box'), row)
  assert.deepEqual((await w.inPortal('chats.list')).boxes, [{box, state: 'done'}])
  assert.deepEqual(JSON.parse(w.host.view.text(boxRow).text).counts, {added: 1, joined: 3, longer: 0})
})

test('a handed-over turn whose ID a run of the chat already has stands in refused with key_reused and not in the row, and an empty last batch sets the box to done and makes no chat', async t => {
  const w = await world(t)
  const box = sha(Buffer.from(pairing)).slice(7) + '.json'
  await w.put(text('chatbox_1', JSON.stringify({v: 1, box, state: 'waiting', counts: null})))
  await w.inApp('chats.send', send('chat_1'))
  const ran = todayTurn(w.host.view, w.host.view.run(w.host.view.chat('chat_1').runs[0]))
  const batch = {
    source: 'app',
    chat: 'chat_1',
    title: null,
    archived: null,
    turns: [old(ran, {source: 'app'}), old(uuid(2), {source: 'app'})]
  }
  const report = await w.inApp('chats.handover', {source: 'app', box: null, batch, last: true})
  assert.deepEqual(report, {added: 1, joined: 0, longer: 0, refused: [{turn: ran, code: 'key_reused'}]})
  assert.deepEqual(
    w.host.view.row('chats', 'chat_1').body.turns.map(turn => turn.turn),
    [uuid(2)]
  )

  const chats = w.host.view.rows('chats')
  const end = {source: 'portal', chat: 'chat_1', title: null, archived: null, turns: []}
  const ended = await w.inPortal('chats.handover', {source: 'portal', box, batch: end, last: true})
  assert.deepEqual(ended, {added: 0, joined: 0, longer: 0, refused: []})
  assert.deepEqual((await w.inPortal('chats.list')).boxes, [{box, state: 'done'}])
  assert.deepEqual(w.host.view.rows('chats'), chats)
})

test('list: the first page gives the old boxes and the chats of a removed device, and a later page neither', async t => {
  const w = await world(t)
  await w.put(
    chatRow('chat_1', [old('turn_1')]),
    chatRow('chat_2', [old('turn_2')]),
    text(
      'chatmark_chat_2',
      JSON.stringify({v: 1, title: null, archived: false, deleted: null, gone: {device: 'd1', at: 1}})
    )
  )
  const first = await w.inApp('chats.list', {limit: 1})
  assert.deepEqual(first.gone, [{device: 'd1', chats: 1}])
  const later = await w.inApp('chats.list', {cursor: Buffer.from('[5000,"z"]').toString('base64url')})
  assert.equal('gone' in later, false)
})

test('the channel that attach gets makes the channel of the app and of the portal', async t => {
  let given
  const w = await world(t, {
    attach: async ({channelOf}) => {
      given = channelOf
      return {close: async () => {}}
    }
  })
  assert.equal(given({via: 'app', handle: null}).machine, w.host.machine)
  assert.equal(given({via: 'portal', handle: pairing}).handle, pairing)
})

test('chats.steer lets the queued words go as steering to a run under way, through the driver alone. A run that has ended: stale_card', async t => {
  const woke = []
  const w = await world(t)
  w.driver.current = {
    wake: async chat => woke.push(chat),
    scopeOf: () => ({machine: 'a', route: 'b', permission: 'c', epoch: 1})
  }
  const chat = 'chat_1'
  await w.inApp('chats.send', send(chat))
  const run = w.host.view.run(runsOf(w, chat)[0])
  await w.inApp('chats.queue', {op: 'put', item: item(chat, run.operation)})
  const steer = () => w.inApp('chats.steer', {chat, id: uuid(700)})
  assert.equal(run.state, 'running')
  const {item: made} = await steer()
  assert.deepEqual([made.mode, made.released, made.state], ['steer', true, 'waiting'])
  assert.deepEqual(woke, [chat, chat])
  await w.host.contract.stop({
    channel: {...channelOfApp(w)},
    requester: w.host.stamp(channelOfApp(w)).requester,
    input: {operation: run.operation},
    signal: new AbortController().signal
  })
  await assert.rejects(steer(), {code: 'stale_card'})
  await assert.rejects(w.inApp('chats.steer', {chat, id: uuid(701)}), {code: 'not_found'})
})

test('chats.remove sent again for a chat that is deleted answers the same and writes nothing', async t => {
  const w = await world(t)
  await w.put(chatRow('chat_1', [old('turn_1')]))
  const first = await w.inApp('chats.remove', {chat: 'chat_1'})
  const mark = w.host.view.text('chatmark_chat_1').text
  w.clock.advance(1000)
  assert.deepEqual(await w.inApp('chats.remove', {chat: 'chat_1'}), first)
  assert.equal(w.host.view.text('chatmark_chat_1').text, mark)
})
