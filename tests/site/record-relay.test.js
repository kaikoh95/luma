// Contracts 5.24 part 3, 5.26 part 3 and 5.27 part 2: the class connector, the ops of the record, the wake and an
// account link that ends, through the handler that both portals build from tasks(). Every value is made up.
import assert from 'node:assert/strict'
import {createHash, createHmac} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {EncryptJWT} from 'jose'
import {createTaskStore, tasks} from '../../site/lib/tasks.js'
import {fileStorage, signer, sqliteStorage} from '../../site/lib/workspace-record.js'
import {tempFolder} from '../support/temp.js'

const origin = 'https://luma.kaikoh.io'
const secret = Buffer.alloc(32, 7).toString('base64url')
const at = 1_800_000_000_000
// The last day of the year 9999, as the portal writes a link that stands until it is removed.
const forever = 253_402_214_400_000
const unavailable = {error: 'Task unavailable.'}
const busy = {...unavailable, code: 'busy'}
const yes = {ok: true}

const digest = value => createHash('sha256').update(value).digest('hex')
const proof = (name, value) =>
  createHmac('sha256', Buffer.from(secret, 'base64url'))
    .update('tasks:v1:' + name + ':' + value)
    .digest('hex')
const keyOf = letter => letter.repeat(43)
const pinOf = letter => letter.repeat(64)
const linkOf = letter => letter.repeat(32)
const connection = letter => 'conn_' + letter.repeat(22)
const boxOf = (letter, length = 40) => letter.repeat(length)
const host = letter => ({machine: 'machine-' + letter, key: Buffer.from(letter.repeat(44)).toString('base64')})
const person = 'person-1'
const settle = () => new Promise(done => setImmediate(done))

// The registry of today as the portal stores it: computers with their owners, and pins with their account links.
function registry({computers, pins = []}) {
  return {
    version: 3,
    keys: computers.map(({key}) => [proof('key', key), forever]),
    pins: pins.map(({pin, key, link = null, owner = person, personal = false, active = true}) => [
      proof('pin', pin),
      proof('key', key),
      forever,
      active,
      link && {id: link, account: proof('account', owner), route: digest(pin)},
      ...(personal ? [true] : [])
    ]),
    machines: computers
      .filter(({owner}) => owner !== null)
      .map(({key, owner = person}) => [proof('key', key), proof('account', owner), 'macos'])
  }
}

const account = {
  url: 'https://made-up.supabase.co',
  publishableKey: 'sb_publishable_made_up_key',
  acl: true,
  google: true
}
const member = 'supabase:made-up:11111111-1111-4111-8111-111111111111'

// A portal over one storage: the file of the Node portal, or the SQLite of the Durable Object in memory.
function portal(t, seed, {sqlite = false, acl = false, broken = false} = {}) {
  t.mock.timers.enable({apis: ['Date'], now: at})
  const settings = acl ? {supabase: account} : {clientId: '1-made-up.apps.googleusercontent.com'}
  let stores
  if (sqlite) {
    const db = new DatabaseSync(':memory:')
    const sql = {exec: (query, ...values) => db.prepare(query).all(...values)}
    function transactionSync(fn) {
      db.exec('BEGIN')
      try {
        const answer = fn()
        db.exec('COMMIT')
        return answer
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    const store = createTaskStore({sql, transactionSync})
    store.initialize(registry(seed))
    stores = {store, record: sqliteStorage(sql, transactionSync)}
  } else {
    const dir = tempFolder(t)
    writeFileSync(join(dir, 'tasks.json'), JSON.stringify(registry(seed)))
    if (broken) writeFileSync(join(dir, 'workspaces.json'), 'no record')
    stores = {dir, record: fileStorage(join(dir, 'workspaces.json'))}
  }
  const inbox = tasks({...settings, secret, origin, ...stores})
  let calls = 0
  // One request. close() is the caller that goes away, which ends its wait with 504.
  function start(body, headers = {}) {
    const closing = new Set()
    const res = {
      statusCode: 0,
      destroyed: false,
      writableEnded: false,
      data: undefined,
      setHeader() {},
      end(data) {
        this.writableEnded = true
        this.data = data
      },
      once: (event, fn) => event === 'close' && closing.add(fn),
      off: (event, fn) => closing.delete(fn)
    }
    const req = {
      method: 'POST',
      body,
      headers: {host: new URL(origin).host, 'content-type': 'application/json', ...headers},
      clientAddress: 'address-' + ++calls
    }
    const call = {
      ended: false,
      done: inbox(req, res).then(() => {
        call.ended = true
        return {status: res.statusCode, text: res.data, body: JSON.parse(res.data)}
      }),
      close() {
        for (const fn of [...closing]) fn()
        return call.done
      }
    }
    return call
  }
  const call = (body, headers) => start(body, headers).done
  // The answer of an op of the record, which is 200 for a yes and for a no.
  async function op(body, headers) {
    const answer = await call(body, headers)
    assert.equal(answer.status, 200)
    return answer.body
  }
  // A record at epoch 1 whose host told its live handles.
  async function record(key, workspace, live, route = null) {
    const first = {key, workspace, transfer: 'first', destination: host('a')}
    assert.deepEqual(await op({op: 'recordOpen', ...first, kind: 'first', from: 0}), yes)
    assert.equal((await op({op: 'recordPromote', ...first, from: 0, to: 1})).epoch, 1)
    assert.deepEqual(await op({op: 'recordTell', key, workspace, epoch: 1, live, route}), yes)
  }
  async function rows(key, workspace) {
    const {tombstones, pending} = await op({op: 'recordRead', key, workspace})
    return {
      tombstones: tombstones.sort(),
      pending: pending
        .map(({connection, to, reason}) => ({connection, to, reason}))
        .sort((a, b) => (a.connection < b.connection ? -1 : 1))
    }
  }
  return {inbox, start, call, op, record, rows}
}

// The session of a signed-in browser, sealed as the portal seals it.
async function session(sub = person) {
  const key = Buffer.from(secret, 'base64url'),
    binding = 'b'.repeat(43),
    now = at / 1000
  const seal = (claims, audience) =>
    new EncryptJWT(claims)
      .setProtectedHeader({alg: 'dir', enc: 'A256GCM'})
      .setIssuer(origin)
      .setAudience(audience)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .encrypt(key)
  const cookies =
    sub === member
      ? [
          '__Host-luma=' + (await seal({sub, provider: 'supabase', parts: 1, binding}, '__Host-luma')),
          '__Host-luma-acl=' + (await seal({sub, binding, jwt: 'aaa.bbb.ccc'}, '__Host-luma-acl'))
        ]
      : ['__Host-luma=' + (await seal({sub, binding}, '__Host-luma'))]
  return {origin, 'x-luma-binding': binding, cookie: cookies.join('; ')}
}

const two = letter => [
  {connection: connection(letter), door: 'hosted'},
  {connection: connection(letter.toUpperCase()), door: 'local'}
]
const ended = letter => ({
  tombstones: [connection(letter)],
  pending: [
    {connection: connection(letter.toUpperCase()), to: 'suspended', reason: 'account-link'},
    {connection: connection(letter), to: 'ended', reason: 'account-link'}
  ]
})
const nothing = {tombstones: [], pending: []}
const woken = '{"tasks":[],"record":true}'

for (const sqlite of [false, true]) {
  const storage = sqlite ? 'SQLite' : 'the file'
  test(`each op of the record answers through the handler as the record does, with the owner and the computer of the key (${storage})`, async t => {
    const p = portal(
      t,
      {
        computers: [{key: keyOf('1')}, {key: keyOf('2'), owner: 'person-2'}, {key: keyOf('3'), owner: null}],
        pins: []
      },
      {sqlite}
    )
    const key = keyOf('1'),
      workspace = 'ws_one',
      mine = {key, workspace}
    const {root} = signer({secret})
    assert.deepEqual(await p.op({op: 'recordRoot'}), {root})
    assert.deepEqual(await p.op({op: 'recordRead', ...mine}), {ok: false, code: 'record_missing'})

    await p.record(key, workspace, two('a'), 'f'.repeat(64))
    const read = await p.op({op: 'recordRead', ...mine})
    assert.deepEqual(
      {...read, statement: null},
      {ok: true, epoch: 1, host: host('a'), statement: null, tombstones: [], pending: [], root}
    )
    assert.deepEqual([read.statement.epoch, read.statement.machine], [1, 'machine-a'])

    assert.deepEqual(await p.op({op: 'recordEnd', ...mine, connection: connection('z')}), yes)
    const owner = await session()
    const cut = await p.op({op: 'recordDisconnect', workspace, connection: connection('a')}, owner)
    assert.deepEqual(Object.keys(cut), ['ok', 'id'])
    assert.deepEqual(await p.rows(key, workspace), {
      tombstones: [connection('a'), connection('z')],
      pending: [{connection: connection('a'), to: 'ended', reason: 'owner'}]
    })
    const [state] = (await p.op({op: 'recordState', workspace: null}, owner)).workspaces
    assert.deepEqual(state, {
      workspace,
      epoch: 1,
      live: [{connection: connection('A'), door: 'local'}],
      pending: [{id: cut.id, connection: connection('a'), to: 'ended', at}],
      applied: []
    })
    assert.deepEqual(await p.op({op: 'recordApplied', ...mine, ids: [cut.id], epoch: 1}), yes)
    assert.deepEqual((await p.op({op: 'recordState', workspace}, owner)).workspaces[0].applied, [
      {id: cut.id, connection: connection('a'), at}
    ])

    const move = {...mine, transfer: 'move', destination: host('b')}
    assert.deepEqual(await p.op({op: 'recordAbort', ...mine, transfer: 'never'}), yes)
    assert.deepEqual(await p.op({op: 'recordOpen', ...move, kind: 'move', from: 1}), yes)
    assert.equal((await p.op({op: 'recordPromote', ...move, from: 1, to: 2})).epoch, 2)
    assert.deepEqual(await p.op({op: 'recordTell', ...mine, epoch: 1, live: [], route: null}), {
      ok: false,
      code: 'epoch_moved'
    })

    // Another owner's computer and its browser find no record, a wrong form is a no, and both are 200.
    assert.deepEqual(await p.op({op: 'recordRead', key: keyOf('2'), workspace}), {ok: false, code: 'record_missing'})
    assert.deepEqual((await p.op({op: 'recordState', workspace: null}, await session('person-2'))).workspaces, [])
    assert.deepEqual(await p.op({op: 'recordEnd', ...mine, connection: 7}), {ok: false, code: 'invalid_input'})

    // Who may ask: a key whose computer has an owner and no Origin, or the owner's signed-in browser.
    assert.equal((await p.call({op: 'recordRead', key: keyOf('3'), workspace})).status, 403)
    assert.equal((await p.call({op: 'recordRead', key: keyOf('9'), workspace})).status, 403)
    assert.equal((await p.call({op: 'recordRead', ...mine}, {origin})).status, 403)
    assert.equal((await p.call({op: 'recordState', workspace: null})).status, 403)
    assert.equal((await p.call({op: 'recordDisconnect', workspace, connection: connection('A')})).status, 403)
    assert.equal((await p.call({op: 'recordRead', ...mine, epoch: 1})).status, 400)
    assert.equal((await p.call({op: 'recordRead', key})).status, 400)
    assert.equal((await p.call({op: 'recordRoot', key})).status, 400)
  })
}

test('a record that cannot be read answers 503 for every op of the record, and leave answers as today', async t => {
  const p = portal(
    t,
    {computers: [{key: keyOf('1')}], pins: [{pin: pinOf('a'), key: keyOf('1'), link: linkOf('1')}]},
    {broken: true}
  )
  const owner = await session()
  assert.equal((await p.call({op: 'recordRoot'})).status, 503)
  assert.equal((await p.call({op: 'recordRead', key: keyOf('1'), workspace: 'ws_one'})).status, 503)
  assert.equal((await p.call({op: 'recordState', workspace: null}, owner)).status, 503)
  assert.deepEqual(await p.inbox.current({route: 'f'.repeat(64), epoch: 1, handle: null}), {ok: false})
  assert.deepEqual(await p.call({op: 'leave', id: linkOf('1')}, owner), {status: 200, text: '{"ok":true}', body: yes})
})

test('50 and 100 a minute, 6 of 24 places, 131,072 characters, by the clock. A full class leaves send its 150, 300 and 18 places, and full sends leave the class its 6', async t => {
  const key = keyOf('1'),
    box = boxOf('A')
  const p = portal(t, {
    computers: [{key}],
    pins: ['a', 'b', 'c'].map(letter => ({pin: pinOf(letter), key}))
  })
  // A call that got through waits for the coordinator. Its caller goes away, so it holds no place: 504.
  const through = async (op, letter, times) => {
    for (let n = 0; n < times; n++) assert.equal((await p.start({op, pin: pinOf(letter), box}).close()).status, 504)
  }
  const refused = async (op, letter, body) => {
    const answer = await p.call({op, pin: pinOf(letter), box})
    assert.deepEqual([answer.status, answer.body], [429, body])
  }

  await through('connectorSend', 'a', 50)
  await refused('connectorSend', 'a', busy)
  await through('connectorSend', 'b', 50)
  await refused('connectorSend', 'c', busy)
  // The class is full for this minute, and send has all of its own.
  await through('send', 'a', 150)
  await refused('send', 'a', unavailable)
  await through('send', 'b', 150)
  await refused('send', 'c', unavailable)
  t.mock.timers.tick(59_999)
  await refused('connectorSend', 'c', busy)
  await refused('send', 'c', unavailable)
  t.mock.timers.tick(1)
  await through('connectorSend', 'c', 1)
  await through('send', 'c', 1)

  // Places. Six of the class wait, then send has 18 of the 24.
  const waiting = []
  const wait = async (op, letter, times) => {
    for (let n = 0; n < times; n++) waiting.push(p.start({op, pin: pinOf(letter), box}))
    await settle()
    assert.equal(
      waiting.some(call => call.ended),
      false
    )
  }
  const leave = async () => {
    for (const call of waiting.splice(0)) assert.equal((await call.close()).status, 504)
  }
  await wait('connectorSend', 'a', 6)
  await refused('connectorSend', 'b', busy)
  await wait('send', 'a', 18)
  await refused('send', 'b', unavailable)
  await leave()
  // 24 sends wait, and the class still has its six and no more.
  await wait('send', 'a', 24)
  await refused('send', 'b', unavailable)
  await wait('connectorSend', 'a', 6)
  await refused('connectorSend', 'b', busy)
  await leave()

  // The size of the box, in characters.
  const large = p.start({op: 'connectorSend', pin: pinOf('b'), box: boxOf('A', 131_072)})
  await settle()
  assert.equal(large.ended, false)
  assert.equal((await large.close()).status, 504)
  assert.equal((await p.call({op: 'connectorSend', pin: pinOf('b'), box: boxOf('A', 131_076)})).status, 400)
  assert.equal((await p.call({op: 'send', pin: pinOf('b'), box: boxOf('A', 131_072)})).status, 400)
  assert.equal((await p.call({op: 'connectorSend', pin: pinOf('b'), box, class: 'connector'})).status, 400)
})

test('the receive answer hands a connectorSend over with class connector and a send without it, and the result goes back to its sender', async t => {
  const key = keyOf('1')
  const p = portal(t, {computers: [{key}], pins: [{pin: pinOf('a'), key}]})
  const carried = p.start({op: 'connectorSend', pin: pinOf('a'), box: boxOf('A')})
  const sent = p.start({op: 'send', pin: pinOf('a'), box: boxOf('B')})
  const {tasks: handed} = (await p.call({op: 'receive', key})).body
  assert.deepEqual(handed, [
    {pinHash: digest(pinOf('a')), id: handed[0].id, box: boxOf('A'), class: 'connector'},
    {pinHash: digest(pinOf('a')), id: handed[1].id, box: boxOf('B')}
  ])
  assert.deepEqual((await p.call({op: 'result', key, id: handed[0].id, box: boxOf('C')})).body, yes)
  assert.deepEqual(await carried.done, {status: 200, text: JSON.stringify({box: boxOf('C')}), body: {box: boxOf('C')}})
  assert.equal((await sent.close()).status, 504)
})

test('a web pin and a browser get 403 at connectorSend', async t => {
  const key = keyOf('1'),
    box = boxOf('A')
  const p = portal(t, {
    computers: [{key}],
    pins: [
      {pin: pinOf('a'), key},
      {pin: pinOf('b'), key, personal: true},
      {pin: pinOf('c'), key, link: linkOf('1')},
      {pin: pinOf('d'), key, active: false}
    ]
  })
  const owner = await session()
  const status = async (letter, headers) =>
    (await p.call({op: 'connectorSend', pin: pinOf(letter), box}, headers)).status
  assert.equal(await status('b'), 403)
  assert.equal(await status('b', owner), 403)
  assert.equal(await status('c'), 403)
  assert.equal(await status('c', owner), 403)
  assert.equal(await status('a', {origin}), 403)
  assert.equal(await status('a', owner), 403)
  assert.equal(await status('a', {'x-luma-binding': 'b'.repeat(43)}), 403)
  assert.equal(await status('d'), 403)
  assert.equal(await status('e'), 403)
  // The native pairing itself gets through and waits.
  const native = p.start({op: 'connectorSend', pin: pinOf('a'), box})
  await settle()
  assert.equal(native.ended, false)
  assert.equal((await native.close()).status, 504)
})

test('recordDisconnect ends the waiting receive at once, and its answer has record true. The same receive without it is as today, byte for byte', async t => {
  const key = keyOf('1'),
    workspace = 'ws_one'
  const p = portal(t, {computers: [{key}], pins: [{pin: pinOf('a'), key}]})
  await p.record(key, workspace, two('a'))
  const owner = await session()

  const held = p.start({op: 'receive', key})
  await settle()
  assert.equal(held.ended, false)
  const cut = await p.op({op: 'recordDisconnect', workspace, connection: connection('a')}, owner)
  assert.deepEqual(Object.keys(cut), ['ok', 'id'])
  assert.deepEqual(await held.done, {status: 200, text: woken, body: {tasks: [], record: true}})

  // Without a pending row a receive waits as today, and a send ends it with the bytes of today.
  const plain = p.start({op: 'receive', key})
  await settle()
  assert.equal(plain.ended, false)
  const sent = p.start({op: 'send', pin: pinOf('a'), box: boxOf('B')})
  const answer = await plain.done
  const [{id}] = answer.body.tasks
  assert.equal(answer.text, JSON.stringify({tasks: [{pinHash: digest(pinOf('a')), id, box: boxOf('B')}]}))
  assert.equal((await sent.close()).status, 504)

  // A row that is added while no receive waits is told with the next one, once.
  await p.op({op: 'recordDisconnect', workspace, connection: connection('A')}, owner)
  assert.equal((await p.call({op: 'receive', key})).text, woken)
  const after = p.start({op: 'receive', key})
  await settle()
  assert.equal(after.ended, false)
  assert.equal((await after.close()).status, 504)
})

test("one owner with two computers: leave at one writes nothing for the handles of the other and does not end its receive. The wake goes to the computer of the record. Leave, and remove of the account's link, each write ended for a hosted and suspended for another live handle. disable writes nothing. The record stands, and the computer's key reads it", async t => {
  const [one, other, third] = [keyOf('1'), keyOf('2'), keyOf('3')]
  const p = portal(t, {
    computers: [{key: one}, {key: other}, {key: third}],
    pins: [
      {pin: pinOf('a'), key: one, link: linkOf('1')},
      {pin: pinOf('b'), key: other, link: linkOf('2')},
      {pin: pinOf('c'), key: third, link: linkOf('3')}
    ]
  })
  await p.record(one, 'ws_one', two('a'))
  await p.record(other, 'ws_two', two('b'))
  await p.record(third, 'ws_three', two('c'))
  const owner = await session()
  const first = p.start({op: 'receive', key: one})
  const second = p.start({op: 'receive', key: other})
  await settle()

  assert.deepEqual((await p.call({op: 'leave', id: linkOf('2')}, owner)).body, yes)
  assert.equal((await second.done).text, woken)
  await settle()
  assert.equal(first.ended, false)
  assert.deepEqual(await p.rows(one, 'ws_one'), nothing)
  assert.deepEqual(await p.rows(other, 'ws_two'), ended('b'))

  assert.deepEqual((await p.call({op: 'remove', key: one, pin: pinOf('a')})).body, yes)
  assert.equal((await first.done).text, woken)
  assert.deepEqual(await p.rows(one, 'ws_one'), ended('a'))

  assert.deepEqual((await p.call({op: 'disable', key: third})).body, yes)
  const {workspaces} = await p.op({op: 'recordState', workspace: 'ws_three'}, owner)
  assert.deepEqual([workspaces[0].live, workspaces[0].pending], [two('c'), []])
  // A computer that signed itself out has no key any more, so nothing reads through it.
  assert.equal((await p.call({op: 'recordRead', key: third, workspace: 'ws_three'})).status, 403)
})

test('leave where another link of that account to that computer is left writes nothing, and the last one writes the rows', async t => {
  const key = keyOf('1')
  const p = portal(t, {
    computers: [{key}],
    pins: [
      {pin: pinOf('a'), key, link: linkOf('1')},
      {pin: pinOf('b'), key, link: linkOf('2')}
    ]
  })
  await p.record(key, 'ws_one', two('a'))
  const owner = await session()
  assert.deepEqual((await p.call({op: 'leave', id: linkOf('1')}, owner)).body, yes)
  assert.deepEqual(await p.rows(key, 'ws_one'), nothing)
  assert.deepEqual((await p.call({op: 'leave', id: linkOf('2')}, owner)).body, yes)
  assert.deepEqual(await p.rows(key, 'ws_one'), ended('a'))
})

test('HostedDoor answers ok for the present route alone, no after promote, for a tombstone and for a pending handle, and no request from outside reaches it', async t => {
  const key = keyOf('1'),
    workspace = 'ws_one',
    route = 'f'.repeat(64)
  const p = portal(t, {computers: [{key}], pins: [{pin: pinOf('a'), key, link: linkOf('1')}]})
  const live = [...two('a'), {connection: connection('h'), door: 'hosted'}]
  await p.record(key, workspace, live, route)
  const current = p.inbox.current
  const no = {ok: false}

  assert.deepEqual(await current({route, epoch: 1, handle: null}), yes)
  assert.deepEqual(await current({route, epoch: 1}), yes)
  assert.deepEqual(await current({route, epoch: 1, handle: connection('h')}), yes)
  assert.deepEqual(await current({route: 'e'.repeat(64), epoch: 1, handle: null}), no)
  assert.deepEqual(await current({route, epoch: 0, handle: null}), no)
  assert.deepEqual(await current({route, epoch: '1', handle: null}), no)
  assert.deepEqual(await current({route, epoch: 1, handle: 7}), no)
  assert.deepEqual(await current(undefined), no)

  // A tombstone, and a handle that is pending and no tombstone: the suspended one of an account link that ended.
  assert.deepEqual(await p.op({op: 'recordEnd', key, workspace, connection: connection('h')}), yes)
  assert.deepEqual(await current({route, epoch: 1, handle: connection('h')}), no)
  assert.deepEqual((await p.call({op: 'remove', key, pin: pinOf('a')})).body, yes)
  assert.deepEqual(await current({route, epoch: 1, handle: connection('A')}), no)
  assert.deepEqual(await current({route, epoch: 1, handle: null}), yes)

  const move = {key, workspace, transfer: 'move', destination: host('b')}
  assert.deepEqual(await p.op({op: 'recordOpen', ...move, kind: 'move', from: 1}), yes)
  assert.equal((await p.op({op: 'recordPromote', ...move, from: 1, to: 2})).epoch, 2)
  assert.deepEqual(await current({route, epoch: 1, handle: null}), no)
  assert.deepEqual(await current({route, epoch: 2, handle: null}), no)

  // It is no op: the handler knows no such value, with a key, with a session or with neither.
  for (const op of ['current', 'recordCurrent', 'HostedDoor']) {
    assert.equal((await p.call({op, route, epoch: 2, handle: null})).status, 400)
    assert.equal((await p.call({op, key, route, epoch: 2, handle: null})).status, 400)
    assert.equal((await p.call({op, route, epoch: 2, handle: null}, await session())).status, 400)
  }
})

test('a grant row that was revoked at a made-up account server: the next list of that account writes ended for the hosted and suspended for the other handle, a second list writes nothing more, and a 503 of the account server or an answer of another form writes nothing', async t => {
  const key = keyOf('1'),
    workspace = 'ws_one'
  const p = portal(
    t,
    {computers: [{key, owner: member}], pins: [{pin: pinOf('a'), key, link: linkOf('1'), owner: member}]},
    {acl: true}
  )
  // The account server: what it answers next, and how often it was asked.
  let answer,
    asked = 0
  t.mock.method(globalThis, 'fetch', async () => {
    asked++
    return new Response(JSON.stringify(answer.body), {status: answer.status})
  })
  const granted = {status: 200, body: [{grant_id: linkOf('1'), expires_at: '2027-01-15T09:00:00.000Z'}]}
  const revoked = {status: 200, body: []}
  await p.record(key, workspace, two('a'))
  const owner = await session(member)
  const list = async op => {
    const before = asked
    const got = await p.call({op}, owner)
    assert.equal(asked, before + 1)
    return got
  }

  answer = granted
  assert.equal((await list('myComputers')).body.computers[0].paired, true)
  assert.deepEqual(await p.rows(key, workspace), nothing)
  answer = {status: 503, body: []}
  assert.equal((await list('pools')).status, 503)
  assert.equal((await list('myComputers')).status, 503)
  answer = {status: 200, body: {grant_id: linkOf('1')}}
  assert.equal((await list('pools')).status, 503)
  assert.deepEqual(await p.rows(key, workspace), nothing)

  const held = p.start({op: 'receive', key})
  await settle()
  answer = revoked
  assert.deepEqual((await list('pools')).body, {pools: []})
  assert.deepEqual(await p.rows(key, workspace), ended('a'))
  assert.equal((await held.done).text, woken)

  // The host applied them. The link is still lacking, and no list writes for it again.
  const {pending} = await p.op({op: 'recordRead', key, workspace})
  assert.deepEqual(await p.op({op: 'recordApplied', key, workspace, ids: pending.map(row => row.id), epoch: 1}), yes)
  assert.deepEqual(await p.op({op: 'recordTell', key, workspace, epoch: 1, live: [two('a')[1]], route: null}), yes)
  assert.equal((await list('myComputers')).body.computers[0].paired, false)
  assert.deepEqual((await list('pools')).body, {pools: []})
  assert.deepEqual((await p.rows(key, workspace)).pending, [])
})
