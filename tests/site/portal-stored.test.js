// Contract 5.27, part 1, sentence 8: the record's tables are new, and no table, key or file that the portal holds is
// altered. With it the refusal of site/cloud/deploy.js and the words of the privacy page. Every value is made up
// and written by hand: no program of an earlier version runs here.
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join, relative} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {EncryptJWT} from 'jose'
import {filePublicNotes, publicNoteResponse, sqlitePublicNotes} from '../../site/lib/public-notes.js'
import {createTaskStore, tasks} from '../../site/lib/tasks.js'
import {fileStorage, sqliteStorage} from '../../site/lib/workspace-record.js'
import {canonical} from '../../hub/engine-identity.js'
import {
  carrying,
  coordinator,
  device,
  message,
  outwardOf,
  request,
  sha,
  uuid,
  workAnswer,
  workCall
} from '../support/link.js'
import {tempFolder} from '../support/temp.js'

const origin = 'https://luma.kaikoh.io'
const secret = Buffer.alloc(32, 7).toString('base64url')
const at = 1_800_000_000_000
const forever = 253_402_214_400_000
const person = 'person-1'
const key = '1'.repeat(43)
const workspace = 'w'.repeat(32)
const chat = 'c'.repeat(32)
const slug = 's'.repeat(24)
const source = 'e'.repeat(64)
const template = '<title>__TITLE__</title><meta content="__DESCRIPTION__"><link href="__URL__">'
const host = {machine: 'machine-a', key: Buffer.from('a'.repeat(44)).toString('base64')}
const live = [
  {connection: 'conn_' + 'a'.repeat(22), door: 'hosted'},
  {connection: 'conn_' + 'b'.repeat(22), door: 'local'}
]
const yes = {ok: true}

const proof = (name, value) =>
  createHmac('sha256', Buffer.from(secret, 'base64url'))
    .update('tasks:v1:' + name + ':' + value)
    .digest('hex')

// What the portal has stored: one computer with its owner, a pairing, a link that still holds its web chat, that
// chat and a public note.
const registry = {
  version: 3,
  keys: [[proof('key', key), forever]],
  pins: [
    [
      proof('pin', '1'.repeat(64)),
      proof('key', key),
      forever,
      true,
      {id: chat, account: proof('account', person), box: 'A'.repeat(40)}
    ],
    [proof('pin', '2'.repeat(64)), proof('key', key), forever, true, null]
  ],
  machines: [[proof('key', key), proof('account', person), 'macos']]
}
const webChat = {revision: 3, box: 'B'.repeat(64)}
const note = {title: 'Plan', description: 'Made-up words', revision: '0123456789abcdef', parts: ['Made-up ', 'words']}

// The cookie of a browser that signed in before, sealed with the key that the portal has stored.
async function cookie(stored) {
  const binding = 'b'.repeat(43),
    now = at / 1000
  const sealed = await new EncryptJWT({sub: person, binding})
    .setProtectedHeader({alg: 'dir', enc: 'A256GCM'})
    .setIssuer(origin)
    .setAudience('__Host-luma')
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .encrypt(Buffer.from(stored, 'base64url'))
  return {origin, 'x-luma-binding': binding, cookie: '__Host-luma=' + sealed}
}

// One request through the handler that both portals build from tasks().
async function call(inbox, body, headers = {}) {
  const res = {
    statusCode: 0,
    data: undefined,
    setHeader() {},
    end(data) {
      this.data = data
    },
    once() {},
    off() {}
  }
  const req = {
    method: 'POST',
    body,
    headers: {host: new URL(origin).host, 'content-type': 'application/json', ...headers},
    clientAddress: 'address-1'
  }
  await inbox(req, res)
  assert.equal(res.statusCode, 200)
  return res.data
}

// What a person reads of the stored data: the links of the account, the web chat and the public note.
async function reads(inbox, notes, signedIn) {
  return {
    pools: await call(inbox, {op: 'pools'}, signedIn),
    chat: await call(inbox, {op: 'transcript', id: chat}, signedIn),
    page: publicNoteResponse(notes, {slug}, {origin, template}),
    parts: [0, 1].map(part => publicNoteResponse(notes, {slug, part}, {origin, template}))
  }
}

// The record's tables, each filled: a record, a transfer, a live handle, a tombstone and a pending row.
async function fill(inbox, signedIn) {
  const op = async (body, headers) => JSON.parse(await call(inbox, body, headers))
  const first = {key, workspace, transfer: 'first', destination: host}
  assert.deepEqual(await op({op: 'recordOpen', ...first, kind: 'first', from: 0}), yes)
  assert.equal((await op({op: 'recordPromote', ...first, from: 0, to: 1})).epoch, 1)
  assert.deepEqual(await op({op: 'recordTell', key, workspace, epoch: 1, live, route: null}), yes)
  assert.equal((await op({op: 'recordDisconnect', workspace, connection: live[0].connection}, signedIn)).ok, true)
  const read = await op({op: 'recordRead', key, workspace})
  assert.deepEqual([read.epoch, read.tombstones, read.pending.length], [1, [live[0].connection], 1])
}

function files(dir) {
  return Object.fromEntries(
    readdirSync(dir, {recursive: true, withFileTypes: true})
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name))
      .sort()
      .map(path => [relative(dir, path), readFileSync(path).toString('base64')])
  )
}

test('What the portal has stored stays', async t => {
  t.mock.timers.enable({apis: ['Date'], now: at})
  const dir = tempFolder(t)
  mkdirSync(join(dir, 'transcripts'))
  mkdirSync(join(dir, 'public-notes'))
  writeFileSync(join(dir, 'cookie.key'), secret)
  writeFileSync(join(dir, 'tasks.json'), JSON.stringify(registry))
  writeFileSync(join(dir, 'transcripts', chat + '.json'), JSON.stringify(webChat))
  writeFileSync(join(dir, 'public-notes', slug + '.' + source + '.json'), JSON.stringify(note))
  const stored = files(dir)
  const open = () => {
    const publicNotes = filePublicNotes(dir)
    const inbox = tasks({
      clientId: '1-made-up.apps.googleusercontent.com',
      secret: readFileSync(join(dir, 'cookie.key'), 'utf8'),
      origin,
      dir,
      publicNotes,
      record: fileStorage(join(dir, 'workspaces.json'))
    })
    return {inbox, publicNotes}
  }
  const signedIn = await cookie(secret)

  // The portal reads what is stored.
  const first = open()
  const before = await reads(first.inbox, first.publicNotes, signedIn)
  // With the opaque ID of the Mac behind the link, which nothing stored holds.
  const [{computer, ...listed}] = JSON.parse(before.pools).pools
  assert.match(computer, /^[a-f0-9]{32}$/)
  assert.deepEqual(listed, {id: chat, box: 'A'.repeat(40), expires: forever})
  assert.equal(before.chat, JSON.stringify(webChat))
  assert.equal(
    before.page.body,
    template
      .replace('__TITLE__', 'Plan')
      .replace('__DESCRIPTION__', 'Made-up words')
      .replace('__URL__', origin + '/workspace/public/notes/' + slug)
  )
  assert.deepEqual(
    before.parts.map(part => JSON.parse(part.body).text),
    note.parts
  )
  assert.deepEqual(files(dir), stored)

  // The new tables filled: the record lies in a file of its own, and every other file is as it was.
  await fill(first.inbox, signedIn)
  assert.deepEqual(await reads(first.inbox, first.publicNotes, signedIn), before)
  const {'workspaces.json': record, ...rest} = files(dir)
  assert.deepEqual(rest, stored)
  assert.equal(JSON.parse(Buffer.from(record, 'base64').toString()).record.length, 1)

  // A portal that starts again over the same folder: the same answers, the cookie of before, the same bytes.
  const again = open()
  assert.deepEqual(await reads(again.inbox, again.publicNotes, signedIn), before)
  assert.deepEqual(files(dir), {...stored, 'workspaces.json': record})
})

test('the tables of the Durable Object of today keep every row and their form when the tables of the record are made and filled', async t => {
  t.mock.timers.enable({apis: ['Date'], now: at})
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
  store.initialize(registry, [{id: chat, ...webChat}])
  const publicNotes = sqlitePublicNotes(sql)
  publicNotes.manage('sharePublicNote', source, '# Plan\nMade-up words')
  const tables = () => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
  const today = tables()
  const rows = () =>
    today.map(({name}) => [
      name,
      db
        .prepare(`SELECT * FROM "${name}"`)
        .all()
        .map(row => JSON.stringify(row))
        .sort()
    ])
  const stored = rows()
  assert.ok(stored.every(([, kept]) => kept.length > 0))

  const inbox = tasks({
    clientId: '1-made-up.apps.googleusercontent.com',
    secret,
    origin,
    store,
    publicNotes,
    record: sqliteStorage(sql, transactionSync)
  })
  const signedIn = await cookie(secret)
  assert.equal(await call(inbox, {op: 'transcript', id: chat}, signedIn), JSON.stringify(webChat))
  await fill(inbox, signedIn)

  assert.deepEqual(rows(), stored)
  assert.deepEqual(
    tables().filter(({name}) => today.some(one => one.name === name)),
    today
  )
  assert.deepEqual(
    tables()
      .map(({name}) => name)
      .filter(name => !today.some(one => one.name === name)),
    ['record', 'record_live', 'record_pending', 'record_tombstone', 'record_transfer']
  )
  assert.equal(await call(inbox, {op: 'transcript', id: chat}, signedIn), JSON.stringify(webChat))
})

test('accounts, devices, grants, settings and the link file have equal values after a whole session with the option on', async t => {
  const near = device(1),
    far = device(2, {relay: true}),
    lent = device(3)
  const made = outwardOf()
  const w = coordinator(t, {devices: [near, far, lent], outward: made.outward})
  w.hub.data.accounts = [
    {id: 'owner', role: 'owner', name: 'Owner'},
    {id: 'acct-member', role: 'member', name: 'Member'}
  ]
  w.hub.data.shares.push({deviceId: lent.id, accountId: 'acct-member', capabilities: ['note']})
  w.hub.data.profile = {name: 'Owner', clipSync: false}
  const stored = structuredClone(w.hub.data)
  const {linked, peer, dir} = carrying(t, {to: w, as: far})
  const linkFile = files(dir)
  assert.deepEqual(Object.keys(linkFile), ['mac-link.json'])
  const info = linked.madeLink.info()
  assert.deepEqual(info, {device: far.id, pairing: sha(canonical([far.id, peer.host, peer.port, peer.pin]))})

  // A session: a call of each paired device, a call and a round of work of the carrying computer.
  const signal = new AbortController().signal
  const direct = await w.lines.direct({self: near.id, local: false, browser: false, req: request(message(1)), signal})
  assert.equal(direct.ok, true)
  assert.equal((await w.task(far, 'connector', message(2), {kind: 'connector'})).data.ok, true)
  assert.equal((await linked.madeLink.connector(message(3), {signal})).re, uuid(103))
  assert.deepEqual(await linked.madeLink.work(workCall, {signal}), workAnswer)
  assert.equal(made.calls.paired.length, 3)

  assert.deepEqual(w.hub.data, stored)
  assert.equal(w.hub.saves, 0)
  assert.deepEqual(linked.madeLink.info(), info)
  assert.deepEqual(files(dir), linkFile)
})

// The script runs when it is loaded, with the arguments of the process. The key of each folder here has a form
// that the script refuses before it starts a program, so nothing leaves the test where the record is no reason.
async function move(t, action, state) {
  const base = tempFolder(t)
  mkdirSync(join(base, 'state', 'transcripts'), {recursive: true})
  writeFileSync(
    join(base, 'supabase.json'),
    JSON.stringify({
      url: 'https://made-up.supabase.co',
      publishableKey: 'sb_publishable_made_up_key',
      acl: true,
      google: true
    })
  )
  writeFileSync(join(base, 'state', 'cookie.key'), 'no key')
  writeFileSync(join(base, 'state', 'tasks.json'), JSON.stringify({version: 3, keys: [], pins: []}))
  if (state !== null) writeFileSync(join(base, 'state', 'workspaces.json'), state)
  const stored = files(base)
  const argv = process.argv
  process.argv = [...argv.slice(0, 2), action, base]
  let refusal
  try {
    await import('../../site/cloud/deploy.js?' + ++moves)
  } catch (error) {
    refusal = error.message
  } finally {
    process.argv = argv
  }
  assert.deepEqual(files(base), stored)
  return refusal
}
let moves = 0
const sentence =
  'This portal holds a workspace record, and a move to the cloud does not take it along. Nothing was moved.'
const empty = {v: 1, record: [], record_transfer: [], record_tombstone: [], record_pending: [], record_live: []}

test('a move of a Node portal to the cloud that holds a record is refused with a sentence, and nothing is written', async t => {
  const held = JSON.stringify({...empty, record: [{workspace, epoch: 1}]})
  assert.equal(await move(t, 'migrate', held), sentence)
  assert.equal(await move(t, 'check', held), sentence)
  // A record that cannot be read is never taken for an empty one.
  assert.equal(await move(t, 'migrate', 'no record'), sentence)
  // A portal without a record goes on to the next check of the script.
  assert.equal(await move(t, 'migrate', null), 'Invalid portal key')
  assert.equal(await move(t, 'migrate', JSON.stringify(empty)), 'Invalid portal key')
})

test('the privacy page names: handles of ended and, if allowed, of live agent connections, epoch, host key and the opaque hash by which the portal knows the computer already. It says that no name, label or content is among them', () => {
  const page = readFileSync(new URL('../../site/public/privacy.html', import.meta.url), 'utf8')
  const [, part] = /<p id="workspace-record">(.*?)<\/p>/s.exec(page) ?? []
  assert.ok(part)
  for (const words of [
    'handles of agent connections you have ended',
    'handles of connections that are live',
    'epoch',
    'host key',
    'opaque hash by which the portal already knows the computer',
    'No name, label or content is among them'
  ])
    assert.ok(part.includes(words), words)
})
