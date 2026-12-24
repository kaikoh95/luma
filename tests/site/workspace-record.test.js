// Contract 5.27, part 1: the portal's own record, over node:sqlite and over the one file. Every value is made up.
import assert from 'node:assert/strict'
import {readFileSync, statSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {verify} from '../../hub/engine-fence.js'
import {createRecords, fileStorage, signer, sqliteStorage} from '../../site/lib/workspace-record.js'
import {clock as scripted, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const secret = 'S'.repeat(43)
const yes = {ok: true}
const no = code => ({ok: false, code})
const workspace = 'ws_record_test'
const owner = 'account-1',
  computer = 'computer-1'
const mine = {owner, computer, workspace}
const connection = letter => 'conn_' + letter.repeat(22)
const host = letter => ({machine: 'machine-' + letter, key: Buffer.from(letter.repeat(44)).toString('base64')})
const tables = ['record', 'record_transfer', 'record_tombstone', 'record_pending', 'record_live']

// What the Durable Object hands in, over a database in memory.
function sqlite() {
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
  return {
    storage: () => sqliteStorage(sql, transactionSync),
    whole: () => JSON.stringify(tables.map(name => db.prepare('SELECT * FROM ' + name).all()))
  }
}
function file(t) {
  const path = join(tempFolder(t), 'workspaces.json')
  return {path, storage: () => fileStorage(path), whole: () => readFileSync(path, 'utf8')}
}
const storages = {'node:sqlite': sqlite, 'the file': file}

// A record over one storage. again() is the portal after a kill: nothing is closed, and the storage is opened anew.
function start(t, name, sign = signer({secret})) {
  const kept = storages[name](t)
  const clock = scripted({at: 1_800_000_000_000})
  const made = {clock, whole: kept.whole, path: kept.path, root: sign.root, records: null, again: null}
  made.again = (signed = sign) => {
    made.records = createRecords({storage: kept.storage(), sign: signed, clock, random: random('record')})
    made.root = signed.root
  }
  made.again()
  return made
}
const each = (title, run) => {
  for (const name of Object.keys(storages)) test(`${title} (${name})`, t => run(start(t, name), t))
}

const opening = (transfer, from, destination, kind = 'move') => ({...mine, transfer, kind, from, destination})
const promotion = (transfer, from, destination, to = from + 1) => ({...mine, transfer, from, to, destination})
async function first({records}, destination = host('a'), as = mine) {
  const transfer = 'first_' + destination.machine
  assert.deepEqual(await records.open({...opening(transfer, 0, destination, 'first'), ...as}), yes)
  const answer = await records.promote({...promotion(transfer, 0, destination), ...as})
  assert.deepEqual([answer.ok, answer.epoch], [true, 1])
  return answer
}
const rows = async ({records}) =>
  (await records.read(mine)).pending.map(({connection, to, reason}) => ({connection, to, reason}))

test('the signer derives the seed, imports it as Ed25519 and signs: node:crypto verifies it with root, the same secret makes the same root and another secret another', async () => {
  const one = signer({secret})
  const statement = await one.sign({workspace, epoch: 3, ...host('a')})
  assert.deepEqual(statement, {v: 1, workspace, epoch: 3, ...host('a'), signature: statement.signature})
  assert.equal(verify(statement, one.root), true)
  assert.equal(verify({...statement, epoch: 4}, one.root), false)
  assert.equal(signer({secret}).root, one.root)
  assert.deepEqual(await signer({secret}).sign({workspace, epoch: 3, ...host('a')}), statement)
  const other = signer({secret: 'T'.repeat(43)})
  assert.notEqual(other.root, one.root)
  assert.equal(verify(statement, other.root), false)
})

each('a record is missing until the first open of kind first makes it, and a promotion signs its host', async made => {
  const {records} = made
  assert.deepEqual(await records.read(mine), no('record_missing'))
  assert.deepEqual(await records.open(opening('move-1', 0, host('a'))), no('record_missing'))
  assert.deepEqual(await records.end({...mine, connection: connection('a')}), no('record_missing'))
  const start = opening('first_machine-a', 0, host('a'), 'first')
  assert.deepEqual(await records.open(start), yes)
  assert.deepEqual(await records.read(mine), {
    ok: true,
    epoch: 0,
    host: null,
    statement: null,
    tombstones: [],
    pending: [],
    root: made.root
  })
  const taken = await records.promote(promotion(start.transfer, 0, host('a')))
  assert.deepEqual([taken.ok, taken.epoch], [true, 1])
  assert.equal(verify(taken.statement, made.root), true)
  assert.deepEqual(taken.statement, {v: 1, workspace, epoch: 1, ...host('a'), signature: taken.statement.signature})
  const read = await records.read(mine)
  assert.deepEqual([read.epoch, read.host, read.statement], [1, host('a'), taken.statement])
})

each(
  'open and promote: the same call again is the same answer, other values are transfer_used, and one conditional update moves the epoch',
  async made => {
    const {records} = made
    const start = opening('first_machine-a', 0, host('a'), 'first')
    assert.deepEqual(await records.open(start), yes)
    assert.deepEqual(await records.open(start), yes)
    for (const change of [{destination: host('b')}, {from: 1}, {kind: 'move'}])
      assert.deepEqual(await records.open({...start, ...change}), no('transfer_used'))
    assert.deepEqual(await records.promote(promotion('never-opened', 0, host('a'))), no('transfer_unknown'))
    assert.deepEqual(await records.promote(promotion(start.transfer, 0, host('b'))), no('transfer_used'))
    assert.deepEqual(await records.promote(promotion(start.transfer, 0, host('a'), 0)), no('epoch_moved'))
    assert.equal((await records.read(mine)).epoch, 0)
    const taken = await records.promote(promotion(start.transfer, 0, host('a')))
    assert.deepEqual(await records.promote(promotion(start.transfer, 0, host('a'))), taken)
    assert.deepEqual(await records.promote(promotion(start.transfer, 0, host('a'), 2)), no('transfer_used'))

    for (const [transfer, to] of [
      ['won', host('b')],
      ['late', host('c')],
      ['dropped', host('b')],
      ['stale', host('c')]
    ])
      assert.deepEqual(await records.open(opening(transfer, 1, to)), yes)
    assert.deepEqual(await records.abort({...mine, transfer: 'dropped'}), yes)
    assert.deepEqual(await records.abort({...mine, transfer: 'dropped'}), yes)
    assert.deepEqual(await records.promote(promotion('dropped', 1, host('b'))), no('transfer_aborted'))
    assert.deepEqual(await records.abort({...mine, transfer: start.transfer}), no('transfer_promoted'))
    assert.equal((await records.promote(promotion('won', 1, host('b')))).epoch, 2)
    assert.deepEqual(await records.promote(promotion('late', 1, host('c'))), no('epoch_moved'))
    assert.deepEqual(await records.promote(promotion('stale', 2, host('c'))), no('transfer_used'))
    assert.deepEqual(await records.promote(promotion(start.transfer, 0, host('a'))), taken)
    const read = await records.read(mine)
    assert.deepEqual([read.epoch, read.host], [2, host('b')])
  }
)

each('two promotes from one epoch at once: one yes and one epoch_moved', async made => {
  const {records} = made
  await first(made)
  for (const [transfer, to] of [
    ['one', host('b')],
    ['two', host('c')]
  ])
    assert.deepEqual(await records.open(opening(transfer, 1, to)), yes)
  const answers = await Promise.all([
    records.promote(promotion('one', 1, host('b'))),
    records.promote(promotion('two', 1, host('c')))
  ])
  // Which of the two is signed first is not said: the one that won is the host.
  const won = answers[0].ok ? 0 : 1
  assert.deepEqual([answers[won].epoch, answers[1 - won]], [2, no('epoch_moved')])
  assert.deepEqual((await records.read(mine)).host, host(won ? 'c' : 'b'))
})

each(
  'an end is a tombstone for ever, a disconnect is a tombstone and a pending row before its answer, and applied with an old epoch leaves the rows',
  async made => {
    const {records, clock} = made
    await first(made)
    assert.deepEqual(await records.open(opening('move-1', 1, host('b'))), yes)
    assert.equal((await records.promote(promotion('move-1', 1, host('b')))).epoch, 2)
    assert.deepEqual(await records.end({...mine, connection: connection('a')}), yes)
    assert.deepEqual(await records.end({...mine, connection: connection('a')}), yes)
    assert.deepEqual((await records.read(mine)).tombstones, [connection('a')])

    const ended = await records.disconnect({owner, workspace, connection: connection('b')})
    assert.deepEqual(ended, {ok: true, id: ended.id, computer})
    assert.deepEqual(await records.disconnect({owner, workspace, connection: connection('b')}), ended)
    const waiting = await records.read(mine)
    assert.deepEqual(waiting.tombstones.sort(), [connection('a'), connection('b')])
    assert.deepEqual(waiting.pending, [
      {id: ended.id, connection: connection('b'), to: 'ended', reason: 'owner', at: clock.now()}
    ])
    const stated = async () => (await records.state({owner, workspace})).workspaces
    assert.deepEqual(await stated(), [
      {
        workspace,
        epoch: 2,
        live: [],
        pending: [{id: ended.id, connection: connection('b'), to: 'ended', at: clock.now()}],
        applied: []
      }
    ])

    assert.deepEqual(await records.applied({...mine, ids: [ended.id], epoch: 1}), no('epoch_moved'))
    assert.deepEqual(await records.read(mine), waiting)
    await clock.advance(1000)
    const reached = clock.now()
    assert.deepEqual(await records.applied({...mine, ids: [ended.id], epoch: 2}), yes)
    assert.deepEqual(await records.applied({...mine, ids: [ended.id], epoch: 2}), yes)
    const done = await records.read(mine)
    assert.deepEqual([done.pending, done.tombstones.sort()], [[], [connection('a'), connection('b')]])
    assert.deepEqual((await stated())[0].applied, [{id: ended.id, connection: connection('b'), at: reached}])
    // An applied row is shown for 24 hours. Its tombstone stays.
    await clock.advance(24 * 60 * 60000)
    assert.deepEqual((await stated())[0].applied, [])
    assert.deepEqual(await records.applied({...mine, ids: [], epoch: 2}), yes)
    assert.equal(made.whole().includes(ended.id), false)
    assert.deepEqual((await records.read(mine)).tombstones.sort(), [connection('a'), connection('b')])
  }
)

each(
  'tell: the whole set replaces the last one, another epoch is epoch_moved, and an account link that ends writes ended for hosted and suspended for the rest and deletes nothing',
  async made => {
    const {records} = made
    await first(made)
    const tell = (live, epoch = 1, route = null) => records.tell({...mine, epoch, live, route})
    const replaced = [
      {connection: connection('a'), door: 'local'},
      {connection: connection('b'), door: 'hosted'}
    ]
    const last = [
      {connection: connection('c'), door: 'paired'},
      {connection: connection('d'), door: 'hosted'}
    ]
    assert.deepEqual(await tell(replaced), yes)
    assert.deepEqual(await tell(last), yes)
    assert.deepEqual(await tell(last), yes)
    assert.deepEqual(await tell(replaced, 0), no('epoch_moved'))
    assert.deepEqual(await tell(Array(201).fill(last[0])), no('invalid_input'))
    assert.deepEqual((await records.state({owner})).workspaces[0].live, last)

    const before = await records.read(mine)
    // Another computer of the owner, and the same link a second time, write nothing.
    assert.deepEqual(await records.unlink({owner, computer: 'computer-2', link: 'link-1'}), {ok: true, rows: 0})
    assert.deepEqual(await records.unlink({owner, computer, link: 'link-1'}), {ok: true, rows: 2})
    assert.deepEqual(await records.unlink({owner, computer, link: 'link-1'}), {ok: true, rows: 0})
    assert.deepEqual(
      (await rows(made)).sort((a, b) => a.connection.localeCompare(b.connection)),
      [
        {connection: connection('c'), to: 'suspended', reason: 'account-link'},
        {connection: connection('d'), to: 'ended', reason: 'account-link'}
      ]
    )
    const after = await records.read(mine)
    assert.deepEqual(after.tombstones, [connection('d')])
    assert.deepEqual([after.epoch, after.host, after.statement], [before.epoch, before.host, before.statement])
  }
)

each(
  'the hosted door is open for the registered route at the record epoch and a handle that is neither ended nor pending, and a promotion clears the route',
  async made => {
    const {records} = made
    await first(made)
    const route = 'ab'.repeat(32)
    const live = [
      {connection: connection('a'), door: 'hosted'},
      {connection: connection('b'), door: 'hosted'}
    ]
    assert.deepEqual(await records.tell({...mine, epoch: 1, live, route}), yes)
    const asked = (handle, epoch = 1, at = route) => records.current({route: at, epoch, handle})
    assert.deepEqual(await asked(null), {ok: true})
    assert.deepEqual(await asked(connection('a')), {ok: true})
    assert.deepEqual(await asked(connection('a'), 0), {ok: false})
    assert.deepEqual(await asked(connection('a'), 1, 'cd'.repeat(32)), {ok: false})
    await records.disconnect({owner, workspace, connection: connection('a')})
    await records.pend({workspace, connection: connection('b'), to: 'paused', reason: 'owner'})
    assert.deepEqual(await asked(connection('a')), {ok: false})
    assert.deepEqual(await asked(connection('b')), {ok: false})
    assert.deepEqual(await records.open(opening('move-1', 1, host('b'))), yes)
    assert.equal((await records.promote(promotion('move-1', 1, host('b')))).epoch, 2)
    assert.deepEqual(await asked(null, 2), {ok: false})
  }
)

each('every answer that was given stands after the storage is opened anew', async made => {
  const answer = await first(made)
  const {records} = made
  assert.deepEqual(await records.open(opening('moved', 1, host('b'))), yes)
  assert.deepEqual(await records.open(opening('dropped', 1, host('a'))), yes)
  assert.deepEqual(await records.abort({...mine, transfer: 'dropped'}), yes)
  assert.deepEqual(await records.end({...mine, connection: connection('a')}), yes)
  const paused = await records.pend({workspace, connection: connection('b'), to: 'paused', reason: 'owner'})
  assert.deepEqual(await records.applied({...mine, ids: [paused.id], epoch: 1}), yes)
  await records.disconnect({owner, workspace, connection: connection('c')})
  const record = await records.read(mine),
    state = await records.state({owner})

  made.again()
  assert.notEqual(made.records, records)
  assert.deepEqual(await made.records.read(mine), record)
  assert.deepEqual(await made.records.state({owner}), state)
  assert.deepEqual(await made.records.promote(promotion('first_machine-a', 0, host('a'))), answer)
  assert.deepEqual(await made.records.open(opening('moved', 1, host('a'))), no('transfer_used'))
  assert.deepEqual(await made.records.promote(promotion('dropped', 1, host('a'))), no('transfer_aborted'))
  assert.equal((await made.records.promote(promotion('moved', 1, host('b')))).epoch, 2)
})

test('a kill after the answer and before the next call: the answer stands, in the file', async t => {
  const made = start(t, 'the file')
  const answer = await first(made)
  const ended = await made.records.disconnect({owner, workspace, connection: connection('a')})
  assert.equal(statSync(made.path).mode & 0o777, 0o600)
  // Nothing is closed or flushed by the test: what the answer said is in the file already.
  const after = createRecords({
    storage: fileStorage(made.path),
    sign: signer({secret}),
    clock: made.clock,
    random: random('after')
  })
  const read = await after.read(mine)
  assert.deepEqual([read.epoch, read.statement, read.tombstones], [1, answer.statement, [connection('a')]])
  assert.deepEqual(
    read.pending.map(row => row.id),
    [ended.id]
  )
})

test('a file that is cut or of another form: the record answers 503, the rest of the portal starts, and the file is not written', async t => {
  const made = start(t, 'the file')
  await first(made)
  const good = readFileSync(made.path, 'utf8')
  const calls = records => [
    () => records.read(mine),
    () => records.open(opening('first_machine-b', 0, host('b'), 'first')),
    () => records.promote(promotion('first_machine-a', 0, host('a'))),
    () => records.abort({...mine, transfer: 'any'}),
    () => records.end({...mine, connection: connection('a')}),
    () => records.applied({...mine, ids: [], epoch: 1}),
    () => records.tell({...mine, epoch: 1, live: [], route: null}),
    () => records.state({owner}),
    () => records.disconnect({owner, workspace, connection: connection('a')}),
    () => records.pend({workspace, connection: connection('a'), to: 'paused', reason: 'owner'}),
    () => records.unlink({owner, computer}),
    () => records.current({route: 'ab'.repeat(32), epoch: 1})
  ]
  const forms = [good.slice(0, good.length - 9), '', '[]', JSON.stringify({...JSON.parse(good), v: 2}), '{"v":1}']
  for (const bytes of forms) {
    writeFileSync(made.path, bytes)
    made.again()
    for (const call of calls(made.records)) await assert.rejects(call(), {status: 503})
    assert.equal(readFileSync(made.path, 'utf8'), bytes)
  }
})

each('two owners, one workspace ID: the second gets record_missing and changes nothing', async made => {
  const {records} = made
  await first(made)
  assert.deepEqual(await records.open(opening('open', 1, host('a'))), yes)
  const ended = await records.disconnect({owner, workspace, connection: connection('a')})
  const record = await records.read(mine),
    whole = made.whole()
  const theirs = {owner: 'account-2', computer: 'computer-9'}
  const asked = {
    read: {},
    open: {transfer: 'open', kind: 'move', from: 1, destination: host('a')},
    promote: {transfer: 'open', from: 1, to: 2, destination: host('a')},
    abort: {transfer: 'open'},
    end: {connection: connection('b')},
    applied: {ids: [ended.id], epoch: 1},
    tell: {epoch: 1, live: [], route: null},
    disconnect: {connection: connection('b')}
  }
  for (const [op, values] of Object.entries(asked)) {
    const known = await records[op]({...theirs, workspace, ...values})
    const unknown = await records[op]({...theirs, workspace: 'ws_record_unknown', ...values})
    assert.deepEqual(known, no('record_missing'), op)
    assert.equal(JSON.stringify(known), JSON.stringify(unknown), op)
  }
  // Nor does a first start under the same ID take the record over.
  assert.deepEqual(
    await records.open({...opening('first_machine-a', 0, host('a'), 'first'), ...theirs}),
    no('record_missing')
  )
  assert.deepEqual(await records.state({owner: theirs.owner, workspace}), {workspaces: []})
  assert.deepEqual(await records.unlink({...theirs, link: 'link-1'}), {ok: true, rows: 0})
  assert.equal(made.whole(), whole)
  assert.deepEqual(await records.read(mine), record)
})

each(
  'a search of the whole storage finds none of ten canaries in the labels, names and rights that a test puts into a call',
  async made => {
    const {records} = made
    const canaries = Array.from({length: 10}, (_, i) => 'canary-' + i + '-harbour')
    const [label, name, rights, title, address, token, content, account, model, note] = canaries
    const extra = {label, name, rights: [rights], title}
    const destination = host('a')
    assert.deepEqual(await records.open({...opening('first_machine-a', 0, destination, 'first'), ...extra}), yes)
    assert.equal((await records.promote({...promotion('first_machine-a', 0, destination), ...extra, address})).epoch, 1)
    // A field too many inside a value is refused whole.
    assert.deepEqual(await records.open(opening('move-1', 1, {...host('b'), name})), no('invalid_input'))
    const live = [{connection: connection('a'), door: 'local'}]
    assert.deepEqual(await records.tell({...mine, epoch: 1, live, route: null, token, content}), yes)
    assert.deepEqual(
      await records.tell({...mine, epoch: 1, live: [{...live[0], label, rights: [rights]}], route: null}),
      no('invalid_input')
    )
    assert.deepEqual(await records.end({...mine, connection: connection('b'), label, account}), yes)
    assert.equal((await records.disconnect({owner, workspace, connection: connection('c'), name, model})).ok, true)
    const pended = {workspace, connection: connection('d'), to: 'paused', reason: 'owner', label, note}
    assert.equal((await records.pend(pended)).ok, true)
    assert.deepEqual(await records.pend({...pended, reason: 'the ' + note}), no('invalid_input'))
    assert.deepEqual(await records.end({...mine, connection: 'a label: ' + label}), no('invalid_input'))
    assert.deepEqual(await records.abort({...mine, transfer: 'move-2', title}), yes)
    assert.deepEqual(await records.applied({...mine, ids: [], epoch: 1, content}), yes)
    assert.deepEqual(await records.unlink({owner, computer, link: 'link-1', label}), {ok: true, rows: 1})
    const whole = made.whole()
    assert.equal(whole.includes(connection('d')), true)
    for (const canary of canaries) assert.equal(whole.includes(canary), false, canary)
  }
)

each('record_full at the ninth workspace', async made => {
  const {records} = made
  const at = n => ({...mine, workspace: 'ws_record_' + n})
  const begin = n => records.open({...opening('first_machine-a', 0, host('a'), 'first'), ...at(n)})
  for (let n = 1; n <= 8; n++) assert.deepEqual(await begin(n), yes)
  assert.deepEqual(await begin(9), no('record_full'))
  assert.deepEqual(await records.read(at(9)), no('record_missing'))
  // The eight stand, another owner has places of its own, and a known one opens as before.
  assert.equal((await records.state({owner})).workspaces.length, 8)
  assert.deepEqual(await begin(8), yes)
  assert.deepEqual(
    await records.open({...opening('first_machine-b', 0, host('b'), 'first'), ...at(9), owner: 'account-2'}),
    yes
  )
})

test('read of the record answers its root, over node:sqlite and the file', async t => {
  for (const name of Object.keys(storages)) {
    const made = start(t, name)
    const {statement} = await first(made)
    const read = await made.records.read(mine)
    assert.equal(read.root, signer({secret}).root, name)
    assert.equal(verify(read.statement, read.root), true, name)
    // A changed secret changes the root: the same fields are signed anew at the next read, and kept.
    const changed = signer({secret: 'T'.repeat(43)})
    made.again(changed)
    const next = await made.records.read(mine)
    assert.equal(next.root, changed.root, name)
    assert.notEqual(next.root, read.root, name)
    assert.equal(verify(next.statement, changed.root), true, name)
    assert.deepEqual({...next.statement, signature: statement.signature}, statement, name)
    assert.equal(made.whole().includes(next.statement.signature), true, name)
    assert.deepEqual(await made.records.read(mine), next, name)
  }
})

each(
  'pend writes a row with paused or suspended for a handle that is not live, and disconnect takes no state and no reason from its caller',
  async made => {
    const {records, clock} = made
    await first(made)
    assert.deepEqual((await records.state({owner})).workspaces[0].live, [])
    const paused = await records.pend({workspace, connection: connection('a'), to: 'paused', reason: 'owner'})
    const suspended = await records.pend({
      workspace,
      connection: connection('b'),
      to: 'suspended',
      reason: 'account-link'
    })
    assert.deepEqual([paused.ok, paused.computer, suspended.ok], [true, computer, true])
    assert.deepEqual(
      await records.pend({workspace, connection: connection('c'), to: 'resumed', reason: 'owner'}),
      no('invalid_input')
    )
    assert.deepEqual(
      await records.pend({workspace: 'ws_record_unknown', connection: connection('c'), to: 'paused', reason: 'owner'}),
      no('record_missing')
    )
    const ended = await records.disconnect({
      owner,
      workspace,
      connection: connection('c'),
      to: 'paused',
      reason: 'account-link'
    })
    const read = await records.read(mine)
    assert.deepEqual(
      read.pending.sort((a, b) => a.connection.localeCompare(b.connection)),
      [
        {id: paused.id, connection: connection('a'), to: 'paused', reason: 'owner', at: clock.now()},
        {id: suspended.id, connection: connection('b'), to: 'suspended', reason: 'account-link', at: clock.now()},
        {id: ended.id, connection: connection('c'), to: 'ended', reason: 'owner', at: clock.now()}
      ]
    )
    // Only an end is a tombstone.
    assert.deepEqual(read.tombstones, [connection('c')])
  }
)
