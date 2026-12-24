import {beforeEach, test} from 'node:test'
import assert from 'node:assert/strict'
import * as hub from '../../hub/workspace-texts.js'
import {join as hubJoin, pageOf} from '../../hub/workspace-pages.js'
import * as vault from '../../web/workspace-crypto.js'
import {join as webJoin, indexedStore} from '../../web/workspace-replica.js'
import {clearNotes, noteLink, openNotes, spanOf, unsentNotes} from '../../web/note-link.js'
import {fakeIndexedDB} from '../support/indexed-db.js'

let idb
beforeEach(() => {
  idb = fakeIndexedDB()
  globalThis.indexedDB = idb
})
// Each test has a database of its own name: the stores of web/note-link.js stay open.
let databases = 0
const fresh = () => 'test.notes.' + ++databases

const bytes = value => Buffer.byteLength(JSON.stringify(value))
const refusal = (code, status) => Object.assign(new Error(code), {code, status})
const offline = () => Object.assign(new Error('lost'), {})

// The door as far as the link and the copy use it. handlers replace an entry, calls keeps what was asked.
function coordinator({account = 'account_1', workspace = 'workspace_1'} = {}) {
  const calls = [],
    handlers = {}
  let n = 0,
    key,
    publicKey,
    rows = []
  const api = {
    calls,
    handlers,
    account,
    workspace,
    of: entry => calls.filter(call => call.entry === entry),
    setRows: next => (rows = next),
    async envelope() {
      key ??= await vault.newKey()
      return vault.wrap({key, keyVersion: 1, workspace: api.workspace, recipient: publicKey})
    },
    async boxed({table = 'notes', id, revision = 1, row}) {
      const place = [api.account, api.workspace, table, id, revision, 1]
      const sealed = await vault.seal(key, place, new TextEncoder().encode(JSON.stringify(row)))
      return {table, id, revision, n: 1, line: 'first', box: Buffer.from(sealed).toString('base64url')}
    },
    async feed({cursor}) {
      return {
        ok: true,
        rows: cursor ? [] : rows,
        next: rows.length ? 1 : cursor,
        snapshot: false,
        keyVersion: 1,
        envelope: await api.envelope(),
        line: 'first',
        ancestry: [],
        more: null
      }
    },
    client: {
      async call(entry, input, options) {
        calls.push({entry, input: structuredClone(input), options})
        if (handlers[entry]) return handlers[entry](input)
        if (entry === 'notes.enrol') {
          publicKey = input.publicKey
          const envelope = await api.envelope()
          return {ok: true, cursor: 0, envelope, line: 'first', account: api.account, workspace: api.workspace}
        }
        if (entry === 'notes.feed') return api.feed(input)
        if (entry === 'notes.submit')
          return {ok: true, outcome: 'applied', revision: 1, n: ++n, held: null, line: 'first'}
        return {ok: true}
      }
    }
  }
  return api
}

function shellOf({surface = 'app', scope = 'scope_a', self} = {}) {
  const toasts = []
  return {surface, scope: () => scope, state: () => ({self}), toast: text => toasts.push(text), toasts}
}
const open = (door, database, shell = shellOf()) => openNotes({shell, client: door.client, database})
const create = (replica, id, text) => replica.edit({kind: 'note', id, change: {op: 'create', fields: {text}}})
const edit = (replica, id, text) => replica.edit({kind: 'note', id, change: {op: 'edit', fields: {text}}})

test('spanOf here and in hub/workspace-texts.js give the same SPAN for pairs with CRLF and emoji. fromSpan makes the text again. A composed and a decomposed form of one word do not fit each other', async () => {
  const pairs = [
    ['', 'a\r\nb'],
    ['one\r\ntwo\r\n', 'one\r\nTWO\r\n'],
    ['hi 😀 there', 'hi 😁 there'],
    ['😀😀', '😀x😀'],
    ['a\r\n\r\nb', 'a\nb'],
    ['same', 'same'],
    ['gone', ''],
    ['lone \ud800', 'lone \udc00']
  ]
  for (const [before, after] of pairs) {
    const span = await spanOf(before, after)
    assert.deepEqual(span, hub.spanOf(before, after))
    assert.equal(hub.fromSpan(before, span), after)
  }
  const composed = 'caf\u00e9',
    decomposed = 'cafe\u0301'
  assert.equal(hub.fromSpan(composed, await spanOf(decomposed, decomposed + '!')), null)
  assert.equal(hub.fromSpan(decomposed, await spanOf(composed, composed + '!')), null)
})

test('join of web/workspace-replica.js and of hub/workspace-pages.js give the same rows for the same pages, cut boxes too', () => {
  const rows = ['a', 'b', 'c'].map((id, i) => ({
    table: 'notes',
    id,
    revision: i + 1,
    n: 1,
    box: id.repeat(400 * i + 50)
  }))
  const one = webJoin(),
    other = hubJoin()
  let more = null,
    pages = 0,
    cut = false,
    mine,
    theirs
  do {
    const page = {
      line: 'first',
      next: 4,
      keyVersion: 1,
      ...pageOf(rows, {bytes: 300, more: more && {...more, next: 4}})
    }
    if (page.more) page.more.next = 4
    cut ||= page.rows.some(row => row.slice)
    mine = one.add(structuredClone(page))
    theirs = other.add(structuredClone(page))
    assert.deepEqual(mine, theirs)
    more = page.more
    pages++
  } while (more && pages < 20)
  assert.ok(cut && pages > 2)
  assert.deepEqual(mine, rows)
})

const entry = (change, on, more) => ({
  operation: 'op_1',
  kind: 'note',
  id: 'note_1',
  base: 1,
  change,
  on,
  line: 'first',
  ...more
})

test('an edit goes as a SPAN. The outbox keeps the order', async () => {
  const door = coordinator()
  const link = noteLink({client: door.client, device: 'app-1'})
  const before = 'first line\r\nsecond line',
    after = 'first line\r\nsecond LINE'
  await link.submit(entry({op: 'edit', fields: {text: after}}, {text: before}))
  const [call] = door.of('notes.submit')
  assert.equal(call.options.long, 'file')
  assert.equal(call.input.device, 'app-1')
  assert.equal(call.input.parts, null)
  assert.deepEqual(Object.keys(call.input.edit), ['operation', 'kind', 'id', 'base', 'change', 'on', 'line'])
  const on = hub.fromSpan(before, call.input.edit.on.text)
  assert.equal(on, before)
  assert.equal(call.input.edit.on.text.text, '')
  assert.equal(hub.fromSpan(on, call.input.edit.change.fields.text), after)

  const database = fresh(),
    ordered = coordinator()
  const {replica, dispose} = await open(ordered, database)
  await create(replica, 'note_1', 'one')
  await edit(replica, 'note_1', 'one two')
  await create(replica, 'note_2', 'other')
  await replica.sync()
  assert.deepEqual(
    ordered.of('notes.submit').map(call => [call.input.edit.id, call.input.edit.change.op]),
    [
      ['note_1', 'create'],
      ['note_1', 'edit'],
      ['note_2', 'create']
    ]
  )
  dispose()
})

test('need text sends the same operation whole, in parts where it is over 550,000 bytes, with a lost part sent again', async () => {
  const short = coordinator()
  short.handlers['notes.submit'] = input => (typeof input.edit.on.text === 'string' ? {ok: true} : {need: 'text'})
  const change = {op: 'edit', fields: {text: 'b'}}
  await noteLink({client: short.client, device: 'app-1'}).submit(entry(change, {text: 'a'}))
  assert.deepEqual(short.of('notes.submit')[1].input.edit, entry(change, {text: 'a'}))

  // Quotes and characters of three bytes: a part is bounded by its bytes and not by its characters alone.
  const text = '"€😀\n'.repeat(150_000)
  const door = coordinator(),
    got = []
  let lost = 1,
    forgot = 1
  door.handlers['notes.part'] = input => {
    if (lost-- > 0) throw offline()
    got[input.index] = input.text
    return {got: got.length}
  }
  door.handlers['notes.submit'] = input => {
    if (!input.parts) return {need: 'text'}
    if (forgot-- > 0) return {need: 'text'}
    return {ok: true, edit: JSON.parse(got.join(''))}
  }
  const whole = entry({op: 'edit', fields: {text: text + 'x'}}, {text})
  const answer = await noteLink({client: door.client, device: 'app-1'}).submit(whole)
  assert.deepEqual(answer.edit, whole)
  const parts = door.of('notes.part')
  assert.deepEqual(parts[0].input, parts[1].input)
  for (const call of door.calls) {
    assert.ok(bytes({entry: call.entry, input: call.input}) <= 550_000)
    assert.equal(call.options.long, 'file')
    if (call.entry === 'notes.part') assert.ok(call.input.text.length <= 380_000)
  }
  assert.ok(door.of('notes.submit').every(call => call.input.parts === null || call.input.edit.operation === 'op_1'))
})

test('a refusal of the door is an answer, and a lost or slowed call is thrown', async () => {
  const door = coordinator()
  const link = noteLink({client: door.client, device: 'app-1'})
  for (const [code, status] of [
    ['not_connected', 403],
    ['coordinator_offline', 503]
  ]) {
    door.handlers['notes.feed'] = () => {
      throw refusal(code, status)
    }
    assert.deepEqual(await link.feed({cursor: 0, line: null, more: null}), {ok: false, code})
  }
  for (const error of [offline(), refusal('limit_reached', 429)]) {
    door.handlers['notes.feed'] = () => {
      throw error
    }
    await assert.rejects(link.feed({cursor: 0, line: null, more: null}), error)
  }
})

test('a feed with more is taken to its end, and a page that fails commits nothing', async () => {
  const database = fresh(),
    door = coordinator()
  const {replica, dispose} = await open(door, database)
  const sealed = []
  for (const id of ['a', 'b', 'c']) sealed.push(await door.boxed({id, row: {id, body: {text: id.repeat(700)}}}))
  let failing = true
  door.handlers['notes.feed'] = async input => {
    if (input.cursor) return door.feed(input)
    if (failing && input.more) throw offline()
    const page = pageOf(sealed, {bytes: 600, more: input.more})
    if (page.more) page.more.next = 1
    return {...(await door.feed(input)), ...page, next: 1}
  }
  await replica.sync()
  assert.ok(door.of('notes.feed').length > 1)
  assert.deepEqual(replica.rows(), [])
  failing = false
  await replica.sync()
  assert.deepEqual(
    replica.rows().map(row => row.id),
    ['a', 'b', 'c']
  )
  dispose()
})

test('the first open enrols once and keeps device, account and workspace. The second does not ask. Offline with a record the copy opens', async () => {
  const database = fresh(),
    door = coordinator()
  const first = await open(door, database)
  assert.match(first.device, /^app-[0-9a-f-]{36}$/)
  assert.deepEqual([first.account, first.workspace], ['account_1', 'workspace_1'])
  await create(first.replica, 'note_1', 'kept')
  first.dispose()
  door.client.call = async () => assert.fail('it asked')
  const second = await open(door, database)
  assert.equal(second.device, first.device)
  assert.deepEqual(
    second.replica.rows().map(row => row.id),
    ['note_1']
  )
  assert.equal(door.of('notes.enrol').length, 1)
  second.dispose()
})

test('not_connected enrols once more and the outbox is still there. A second one ends with Sign in again and no loop', async () => {
  const database = fresh(),
    door = coordinator(),
    shell = shellOf()
  const {replica, signedOut, dispose} = await open(door, database, shell)
  await create(replica, 'note_1', 'waits')
  let refusals = 1
  door.handlers['notes.submit'] = () => {
    if (refusals-- > 0) throw refusal('not_connected', 403)
    throw offline()
  }
  await replica.sync()
  assert.equal(door.of('notes.enrol').length, 2)
  assert.equal(replica.outbox().length, 1)
  assert.deepEqual(shell.toasts, [])
  assert.equal(signedOut(), false)

  refusals = Infinity
  await replica.sync()
  assert.deepEqual(shell.toasts, ['Sign in again'])
  assert.equal(signedOut(), true)
  assert.equal(replica.outbox().length, 1)
  const asked = door.calls.length
  await replica.sync()
  await replica.sync()
  assert.equal(door.calls.length, asked)
  assert.equal(door.of('notes.enrol').length, 3)
  dispose()
})

test('app and portal: the device is app- with a UUID, or self of the state. Another scope opens nothing of the first', async () => {
  const database = fresh(),
    door = coordinator()
  const app = await open(door, database)
  assert.match(app.device, /^app-[0-9a-f-]{36}$/)
  await create(app.replica, 'note_1', 'of the first scope')
  app.dispose()

  const other = coordinator({account: 'account_2', workspace: 'workspace_2'})
  const portal = await open(other, database, shellOf({surface: 'portal', scope: 'scope_b', self: 'pairing_9'}))
  assert.equal(portal.device, 'pairing_9')
  assert.equal(other.of('notes.enrol')[0].input.device, 'pairing_9')
  assert.deepEqual(portal.replica.rows(), [])
  assert.deepEqual(portal.replica.outbox(), [])
  portal.dispose()
})

test('another account in the same browser: opening its notes leaves no row and no key of the first, but for unsent edits, which go out when the first account opens its workspace again. Another workspace of the same account keeps its copy', async () => {
  const database = fresh()
  const stored = async (account, workspace) =>
    indexedStore(`${database}/${JSON.stringify([account, workspace])}`).load()
  const first = coordinator(),
    sibling = coordinator({workspace: 'workspace_b'}),
    stranger = coordinator({account: 'account_2', workspace: 'workspace_2'})
  const one = await open(first, database, shellOf({scope: 'one'}))
  await create(one.replica, 'sent', 'was sent')
  await one.replica.sync()
  await create(one.replica, 'unsent', 'waits')
  one.dispose()
  const two = await open(sibling, database, shellOf({scope: 'two'}))
  await create(two.replica, 'other', 'of the other workspace')
  await two.replica.sync()
  two.dispose()
  assert.equal((await stored('account_1', 'workspace_1')).outbox.length, 1)
  assert.ok((await stored('account_1', 'workspace_b')).rows.length)

  // The first account with a second workspace left the first one alone. Now another account opens.
  const three = await open(stranger, database, shellOf({scope: 'three'}))
  for (const workspace of ['workspace_1', 'workspace_b']) {
    const copy = await stored('account_1', workspace)
    assert.deepEqual(copy.rows, [])
    assert.equal(copy.key, null)
  }
  assert.equal((await stored('account_1', 'workspace_b')).own, undefined)
  assert.equal((await stored('account_1', 'workspace_1')).outbox.length, 1)
  three.dispose()

  const again = await open(first, database, shellOf({scope: 'one'}))
  await again.replica.sync()
  assert.equal(first.of('notes.submit').at(-1).input.edit.id, 'unsent')
  assert.deepEqual(again.replica.outbox(), [])
  again.dispose()
})

test('a second not_connected in a row clears the copy and keeps the outbox. No answer and coordinator_offline clear nothing', async () => {
  const database = fresh(),
    door = coordinator(),
    shell = shellOf()
  const {replica, dispose} = await open(door, database, shell)
  await create(replica, 'note_1', 'sent')
  await replica.sync()
  await create(replica, 'note_2', 'waits')
  for (const error of [offline(), refusal('coordinator_offline', 503)]) {
    door.handlers['notes.submit'] = () => {
      throw error
    }
    await replica.sync()
    assert.deepEqual(
      replica.rows().map(row => row.id),
      ['note_1', 'note_2']
    )
  }
  door.handlers['notes.submit'] = () => {
    throw refusal('not_connected', 403)
  }
  await replica.sync()
  assert.deepEqual(replica.rows(), [])
  assert.equal(replica.outbox().length, 1)
  dispose()
})

test('clearNotes with null and with one scope, and one that failed is done at the next openNotes', async () => {
  const database = fresh(),
    one = coordinator(),
    two = coordinator({workspace: 'workspace_b'})
  const a = await open(one, database, shellOf({scope: 'a'}))
  await create(a.replica, 'note_a', 'a')
  await a.replica.sync()
  const b = await open(two, database, shellOf({scope: 'b'}))
  await create(b.replica, 'note_b', 'b')

  assert.deepEqual(await clearNotes({database, scope: 'a'}), {left: 0})
  await a.replica.open()
  await b.replica.open()
  assert.deepEqual(a.replica.rows(), [])
  assert.equal(b.replica.rows().length, 1)
  assert.deepEqual(await clearNotes({database}), {left: 1})
  await b.replica.open()
  assert.deepEqual(b.replica.rows(), [])
  assert.equal(b.replica.outbox().length, 1)
  // Nothing of scope a was left, so its record is gone and it enrols again. b still has its own.
  a.dispose()
  b.dispose()
  const again = await open(one, database, shellOf({scope: 'a'}))
  assert.equal(one.of('notes.enrol').length, 2)
  await create(again.replica, 'note_c', 'c')
  await again.replica.sync()

  const error = console.error,
    logged = []
  console.error = code => logged.push(code)
  try {
    idb.fail(`${database}/${JSON.stringify(['account_1', 'workspace_1'])}`)
    await clearNotes({database, scope: 'a'})
  } finally {
    console.error = error
  }
  assert.deepEqual(logged, ['notes_clear_failed'])
  await again.replica.open()
  assert.equal(again.replica.rows().length, 1)
  again.dispose()
  const after = await open(one, database, shellOf({scope: 'a'}))
  assert.deepEqual(after.replica.rows(), [])
  after.dispose()
})

test('unsentNotes counts the waiting and the refused edits of every scope, answers what clearNotes then gives as left, and answers 0 without making a database', async () => {
  const database = fresh()
  assert.equal(await unsentNotes({database}), 0)
  assert.deepEqual(await clearNotes({database}), {left: 0})
  assert.deepEqual(idb.names(), [])

  const one = coordinator(),
    two = coordinator({workspace: 'workspace_b'})
  const a = await open(one, database, shellOf({scope: 'a'}))
  one.handlers['notes.submit'] = () => ({ok: false, code: 'invalid_input'})
  await create(a.replica, 'refused', 'x')
  await a.replica.sync()
  assert.equal(a.replica.state('refused'), 'refused')
  const b = await open(two, database, shellOf({scope: 'b'}))
  await create(b.replica, 'waits', 'y')
  await edit(b.replica, 'waits', 'yz')
  a.dispose()
  b.dispose()
  assert.equal(await unsentNotes({database}), 3)
  assert.deepEqual(await clearNotes({database}), {left: 3})
})

test('a new pairing that could not enrol at open sends under its own device and enrols at the first not_connected', async () => {
  const database = fresh(),
    door = coordinator()
  const portal = self => shellOf({surface: 'portal', self})
  const first = await open(door, database, portal('pairing_1'))
  await create(first.replica, 'note_1', 'waits')
  first.dispose()
  door.handlers['notes.enrol'] = () => {
    throw offline()
  }
  const {replica, device, dispose} = await open(door, database, portal('pairing_2'))
  assert.equal(device, 'pairing_2')
  delete door.handlers['notes.enrol']
  let unknown = 1
  door.handlers['notes.submit'] = input => {
    assert.equal(input.device, 'pairing_2')
    if (unknown-- > 0) throw refusal('not_connected', 403)
    return {ok: true, outcome: 'applied', revision: 1, n: 1, held: null, line: 'first'}
  }
  await replica.sync()
  assert.equal(door.of('notes.enrol').at(-1).input.device, 'pairing_2')
  assert.deepEqual(replica.outbox(), [])
  dispose()
})

test('signedOut() is true after the second not_connected also where the clear fails, and there is one toast', async () => {
  const database = fresh(),
    door = coordinator(),
    shell = shellOf()
  const {replica, signedOut, dispose} = await open(door, database, shell)
  await create(replica, 'note_1', 'waits')
  door.handlers['notes.submit'] = () => {
    throw refusal('not_connected', 403)
  }
  assert.equal(signedOut(), false)
  const error = console.error,
    logged = []
  console.error = code => logged.push(code)
  try {
    idb.fail(`${database}/${JSON.stringify(['account_1', 'workspace_1'])}`)
    await replica.sync()
    await replica.sync()
  } finally {
    console.error = error
  }
  assert.deepEqual(logged, ['notes_clear_failed'])
  assert.equal(signedOut(), true)
  assert.deepEqual(shell.toasts, ['Sign in again'])
  dispose()
})
