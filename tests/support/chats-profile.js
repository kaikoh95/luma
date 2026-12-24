// One made-up profile of chats in its three sources (Contract 5.13, part 9): the coordinator's folder in today's form,
// the list of the app's browser and a sealed box of the portal. Beside it a real host with the entries of chats,
// and a page's client over its door. Nothing here is of a person.
import assert from 'node:assert/strict'
import {createHash, webcrypto} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chatDoors} from '../../hub/chat-doors.js'
import {createHistory} from '../../hub/chat-history.js'
import * as chats from '../../hub/import-chats.js'
import {createSources} from '../../hub/chat-sources.js'
import {openEngine} from '../../hub/cutover.js'
import {createProducts} from '../../hub/engine-products.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {filesKind} from '../../hub/products-files.js'
import {readToday} from '../../hub/workspace-import.js'
import {createClient} from '../../web/engine-client.js'
import {clock as scripted, random} from './clock.js'
import {route} from './gate.js'
import {tempFolder} from './temp.js'

export const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222'
export const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const sha = value => createHash('sha256').update(value).digest('hex')
export const replyOf = id => id.slice(0, 14) + '8' + id.slice(15)

export const MACHINE = uuid(900),
  PHONE = uuid(901),
  PORTAL = uuid(902)
// The chats: in all three sources, in the app alone, on the coordinator alone and archived, in the box alone, and one
// whose only turn the person cleared.
export const ALL = uuid(1),
  APP = uuid(2),
  ARCHIVED = uuid(3),
  BOXED = uuid(4),
  CLEARED = uuid(5)
export const BOX = sha(PORTAL) + '.json'
// The Constellation of the portal's link, which seals its box.
export const POOL = 'c'.repeat(32)

// Minute n of the first hour of 2026, in UTC.
export const minute = n => 1767225600000 + n * 60000
const cut = 'x'.repeat(10000),
  whole = 'p'.repeat(11000)

// Today's list of the coordinator, newest first.
const run = (n, chat, more = {}) => ({
  chatId: chat,
  turnId: uuid(n),
  self: 'mac',
  account: 'owner',
  target: 'mac',
  requestedTarget: 'mac',
  text: 'Question ' + n,
  reply: 'Answer ' + n,
  state: 'complete',
  detail: 'Finished',
  updatedAt: `2026-01-01T00:${String(n).padStart(2, '0')}:00.000Z`,
  ...more
})
const retired = [[sha('a retired turn'), 4102444800000]]
const data = {
  devices: [
    {id: PHONE, platform: 'ios', accountId: 'owner'},
    {id: PORTAL, platform: 'web', accountId: 'owner', cloudPin: sha('pin')}
  ],
  chatRuns: [
    run(51, CLEARED, {historyCleared: true}),
    run(32, ARCHIVED),
    run(31, ARCHIVED),
    // The portal asked it, and the coordinator cut the reply at its limit.
    run(13, ALL, {self: PORTAL, reply: whole.slice(0, 10000)}),
    run(12, ALL, {reply: cut}),
    run(11, ALL)
  ],
  chatArchives: {mac: [ARCHIVED]},
  retiredTurns: retired
}

// The app's list as its browser keeps it: no time, and one item of before turn IDs.
export const item = (n, more = {}) => ({
  turnId: uuid(n),
  target: 'mac',
  text: 'Question ' + n,
  reply: 'Answer ' + n,
  phase: 'complete',
  received: true,
  ...more
})
const LEGACY = {text: 'A question of before turn IDs', reply: 'Its answer'}
export const list = [
  {
    id: ALL,
    title: 'A planted title',
    target: 'mac',
    items: [item(11), item(12, {reply: cut}), item(14, {reply: 'Answer 14, which the app alone has'})]
  },
  {
    id: APP,
    title: 'Twenty-two turns',
    target: 'mac',
    items: [LEGACY, ...Array.from({length: 21}, (_, i) => item(201 + i))]
  }
]

// The rows of the box. The reply to turn 13 is whole here.
export const said = (chat, id, role, text, time) => ({chat, id, role, text, time})
const LOOSE = '00000000-0000-4000-8000-00000000aaaa'
export const boxRows = [
  said(ALL, uuid(13), 'user', 'Question 13', minute(13)),
  said(ALL, replyOf(uuid(13)), 'assistant', whole, minute(13)),
  said(ALL, uuid(15), 'user', 'Question 15, which the box alone has', minute(15)),
  said(BOXED, uuid(41), 'user', 'Question 41', minute(41)),
  said(BOXED, replyOf(uuid(41)), 'assistant', 'Answer 41', minute(41)),
  said(BOXED, LOOSE, 'assistant', 'A reply of before turn IDs', minute(42))
]

// What stands at the end: each chat with its turns in their order, as [turn, ask, answer].
const pair = n => [uuid(n), 'Question ' + n, 'Answer ' + n]
export const planted = {
  [ALL]: [
    pair(11),
    [uuid(12), 'Question 12', cut],
    [uuid(14), 'Question 14', 'Answer 14, which the app alone has'],
    [uuid(13), 'Question 13', whole],
    [uuid(15), 'Question 15, which the box alone has', null]
  ],
  [APP]: [[null, LEGACY.text, LEGACY.reply], ...Array.from({length: 21}, (_, i) => pair(201 + i))],
  [ARCHIVED]: [pair(31), pair(32)],
  [BOXED]: [
    [uuid(41), 'Question 41', 'Answer 41'],
    [LOOSE, null, 'A reply of before turn IDs']
  ]
}
export const plantedRetired = retired

// ---------------------------------------------------------------- the box, sealed as today's portal seals it
const subtle = webcrypto.subtle
const base64url = bytes => Buffer.from(bytes).toString('base64url')
const cipher = (iv, revision) => ({
  name: 'AES-GCM',
  iv,
  tagLength: 128,
  additionalData: Buffer.from('luma.workspace.chat.v1:' + POOL + ':' + revision)
})
const keyOf = bytes => subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])

/** The rows of a box file, for the browser that has its key. */
export async function openBox(bytes, key) {
  const {revision, box} = JSON.parse(String(bytes))
  const packet = Buffer.from(box, 'base64url')
  const plain = await subtle.decrypt(cipher(packet.subarray(0, 12), revision), await keyOf(key), packet.subarray(12))
  return JSON.parse(Buffer.from(plain).toString('utf8')).rows
}

/**
 * The coordinator's folder in today's form, with the box of the portal in it.
 * @param {import('node:test').TestContext} t
 */
export async function profileFolder(t) {
  const dir = tempFolder(t),
    bytes = random('chats-profile'),
    key = bytes(32),
    iv = bytes(12)
  const sealed = await subtle.encrypt(
    cipher(iv, 1),
    await keyOf(key),
    Buffer.from(JSON.stringify({v: 1, rows: boxRows}))
  )
  const record = {
    pool: POOL,
    access: base64url(bytes(48)),
    revision: 1,
    box: base64url(Buffer.concat([iv, Buffer.from(sealed)]))
  }
  await writeFile(join(dir, 'luma.json'), JSON.stringify(data))
  await mkdir(join(dir, 'web-workspaces'))
  await writeFile(join(dir, 'web-workspaces', BOX), JSON.stringify(record))
  return {dir, key, box: join(dir, 'web-workspaces', BOX)}
}

/** What the import reads from a folder, as the host of this file takes it. */
export const imported = dir => readToday({dir, machine: MACHINE, account, workspace, importers: [chats]})

// ---------------------------------------------------------------- a host with the entries of chats, and its pages
/**
 * A real host in a temporary folder with the class chat at v1.
 * @param {import('node:test').TestContext} t
 */
export async function chatsHost(t) {
  const dir = tempFolder(t),
    clock = scripted({at: 1_800_000_000_000})
  const local = {has: () => false, add() {}, signedOut: () => false, away: requester => requester.kind === 'web'}
  const products = createProducts({kinds: [filesKind({clock})]})
  const history = createHistory({local, machine: MACHINE})
  let host = null
  const table = chatDoors({
    history,
    sources: {
      source: (...args) => sources.source(...args),
      artefact: (...args) => sources.artefact(...args)
    },
    local,
    queue: () => null,
    now: clock.now
  })
  const sources = createSources({
    history,
    products,
    isolation: {mayRead: (...args) => host.parts.isolation.mayRead(...args)}
  })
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
        random: random('chats-profile-host'),
        link: {},
        models: {async *call() {}},
        web: {},
        catalogue: {
          routes: () => (host ? [route({host: host.machine, connection: 'none'})] : []),
          list: () => [],
          machine: id => ({id, account}),
          refresh: async () => {}
        }
      },
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      doors: table
    }
  })
  t.after(() => opened.close())
  assert.equal(opened.fault, null)
  host = /** @type {any} */ (opened.host)
  const {door} = opened

  /** The rows of an import go in as one append. */
  const fill = rows =>
    host.parts.journal.transact(
      () => ({changes: rows.map(({table, id, text}) => ({table, id, value: JSON.parse(text)})), value: true}),
      {lane: 'owner', flush: true}
    )
  // A page of one surface: the client of web/engine-client.js over the door, and each call that went through.
  function page(surface) {
    const calls = []
    const peer = surface === 'portal' ? {id: PORTAL} : null
    const made = {calls, after: null, client: null}
    made.client = createClient({
      surface,
      clock,
      async send(entry, input) {
        const answer = await door.handle({surface, peer, body: {entry, input}})
        calls.push({entry, input})
        made.after?.(calls.length)
        return answer
      }
    })
    return made
  }
  // Everything of chats that stands in the store. counts of a box is left out where a caller says so: a batch whose
  // answer was lost is counted again.
  const state = ({counts = true} = {}) => ({
    chats: host.view.rows('chats'),
    texts: host.view
      .rows('texts')
      .filter(row => row.id.startsWith('chat'))
      .map(row => (counts || !row.id.startsWith('chatbox_') ? row.text : {...JSON.parse(row.text), counts: null}))
  })
  // An entry asked by a requester that the door of this host does not make, such as a member: what the entry answers,
  // and for the way 'history' what its write answers, appended as the door appends it.
  async function entry(name, {channel, requester}, input = {}) {
    const ran = await table[name].run({view: host.view, host, channel, requester, input})
    if (table[name].through !== 'history') return ran
    return host.parts.journal.transact(
      view => {
        const found = ran.write(view)
        return found.ok ? {changes: found.changes, value: found} : {value: found}
      },
      {lane: 'owner', flush: true}
    )
  }
  return {
    host,
    view: host.view,
    door,
    clock,
    fill,
    page,
    state,
    history,
    table,
    entry,
    constellation: opened.constellation
  }
}

/** A browser's store: today's chats as bytes, and beside them the mark of the hand-over. */
export function browser(surface, {raw, key = null}) {
  const store = {today: raw, mark: null}
  return {
    store,
    async read() {
      if (surface === 'app') return {box: null, list: JSON.parse(String(store.today)), mark: store.mark}
      return {box: BOX, rows: key ? await openBox(store.today, key) : null, mark: store.mark}
    },
    write(mark) {
      store.mark = structuredClone(mark)
    }
  }
}
