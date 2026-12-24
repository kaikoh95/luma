// Today's hub over the chats of the engine (Contract 5.13, part 7): a real host in a temporary folder with the class
// chat at v1, and a real Hub with its sessions in another one. Nothing listens. The clients are the functions that
// the routes of the hub call: sessions.ask, sessions.handle, sessions.list, clearHistory and remove.
import assert from 'node:assert/strict'
import {chatToday} from '../../hub/chat-today.js'
import {baseId} from '../../hub/coordinator.js'
import {actor} from '../../hub/engine-contract.js'
import {Hub} from '../../hub/core.js'
import {openEngine} from '../../hub/cutover.js'
import {sha} from '../../hub/engine-identity.js'
import {createProducts} from '../../hub/engine-products.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {Metrics} from '../../hub/metrics.js'
import {filesKind} from '../../hub/products-files.js'
import {ChatSessions} from '../../hub/sessions.js'
import {clock as scripted, random} from './clock.js'
import {route} from './gate.js'
import {models} from './models.js'
import {tempFolder} from './temp.js'

export const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222'
export const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const MACHINE = 'a'.repeat(32),
  POOL = 'b'.repeat(32)
const far = '2099-01-01T00:00:00.000Z'

const owner = {kind: 'owner', id: account, label: 'none'}
export const textRow = (id, words) => {
  const bytes = Buffer.from(words)
  return {table: 'texts', id, value: {id, author: owner, text: words, bytes: bytes.length, sha: sha(bytes)}}
}
/** A turn as an import leaves it (OLD of Contract 5.13). */
export const old = (turn, more = {}) => ({
  turn,
  at: 1000,
  source: 'coordinator',
  self: baseId,
  ask: {text: 'an earlier question', cut: false, source: 'coordinator'},
  answer: {text: 'an earlier answer', cut: false, source: 'coordinator'},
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
export const chatRow = (id, turns, more = {}) => ({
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

/**
 * The engine alone. dir opens a host again over the folder of one that was closed.
 * @param {import('node:test').TestContext} t
 * @param {{dir?: string, today?: object, lines?: any[], secrets?: any, clock?: any, kinds?: any[], doors?: object,
 *   attach?: Function, made?: object, web?: object}} [options] secrets that fail give a start with a fault. clock,
 *   kinds, doors, attach, made and web are for a test that puts parts of its own into the host
 */
export async function engineOf(
  t,
  {
    dir = tempFolder(t),
    today = {chat: chatToday},
    lines = [],
    secrets,
    clock = scripted({at: 1_800_000_000_000}),
    kinds = [filesKind({clock})],
    doors,
    attach,
    made,
    web = {}
  } = {}
) {
  const model = models(lines, {clock})
  let host = null
  const opened = await openEngine({
    dir,
    engine: {
      classes: {chat: 'v1'},
      account,
      workspace,
      program: 'test',
      ports: {
        products: createProducts({kinds}),
        clock,
        random: random('today-chats'),
        link: {},
        models: model,
        web,
        catalogue: {
          routes: () => (host ? [route({host: host.machine, connection: 'none'})] : []),
          list: () => [],
          machine: id => ({id, account}),
          refresh: async () => {}
        }
      },
      secrets: secrets ?? hostSecrets({dir, wrapKey: random('wrap')(32)}),
      today,
      doors,
      attach
    },
    made
  })
  let closed = null
  const close = () => (closed ??= opened.close())
  t.after(close)
  host = /** @type {any} */ (opened.host)
  const put = (...changes) => host.parts.journal.transact(() => ({changes, value: true}), {lane: 'owner', flush: true})
  return {dir, clock, model, opened, host, view: host?.view, close, put}
}

/**
 * Today's hub with its sessions. adapters is what hub/server.js sets as hub.adapters.
 * @param {import('node:test').TestContext} t
 * @param {any} adapters
 */
export function hubOf(t, adapters, {dir = tempFolder(t)} = {}) {
  const hub = /** @type {any} */ (
    new Hub(dir, {hostPlatform: 'macos', think: async () => ({action: 'chat', reply: 'An answer of today'})})
  )
  hub.adapters = adapters
  const sessions = (hub.sessions = new ChatSessions(hub, new Metrics(hub), {grace: 0}))
  t.after(() => sessions.close())
  function pair(platform = 'ios', accountId = 'owner') {
    const invite = hub.createInvite(accountId)
    const browser = platform === 'web'
    invite.browser = browser
    return hub.pair(
      {code: invite.code, name: platform, platform, capabilities: browser ? [] : ['timer', 'note']},
      browser
    ).deviceId
  }
  // The one web workspace that is bound to the owner's sign-in: with it the app and this browser are the linked pair.
  function link() {
    const id = pair('web')
    Object.assign(
      hub.data.devices.find(device => device.id === id),
      {cloudPin: 'pin', expiresAt: far}
    )
    hub.data.cloud = {machineId: MACHINE, expires: 4_070_908_800_000}
    hub.workspaceOwner = () => true
    hub.workspacePool = () => POOL
    return id
  }
  return {hub, sessions, pair, link, home: dir}
}

/**
 * Both, with the ops of a client.
 * @param {import('node:test').TestContext} t
 * @param {{lines?: any[]}} [options]
 */
export async function todayWorld(t, options = {}) {
  const engine = await engineOf(t, options)
  assert.equal(engine.opened.fault, null)
  const made = hubOf(t, engine.opened.today)
  const {sessions} = made
  let turns = 100
  const turn = (chatId, text = 'A question', more = {}) => ({
    chatId,
    turnId: uuid(++turns),
    text,
    target: baseId,
    background: true,
    ...more
  })
  const op = (self, op, {chatId, turnId}, more = {}) => sessions.handle(self, {op, chatId, turnId, ...more})
  // A card on the newest turn of a chat, as its sender sees it: the ID that a client answers with.
  const shown = async (self, input) => {
    await card(engine.host, engine.view.run(engine.view.chat(input.chatId).runs.at(-1)))
    const first = (await op(self, 'status', input)).session.agent.handoff.id
    // The engine did not make that card: the first answer is refused and the engine's own takes its place.
    await assert.rejects(op(self, 'respond', input, {handoffId: first, decision: 'approve'}), {status: 409})
    return (await op(self, 'status', input)).session.agent.handoff
  }
  const runsOf = chat => (engine.view.chat(chat)?.runs ?? []).map(id => engine.view.run(id))
  // An ask that is settled before the test goes on.
  const asked = async (self, input, ...more) => {
    const answer = await sessions.ask(self, input, ...more)
    await settle()
    return answer
  }
  return {...engine, ...made, adapter: engine.opened.today.chat, turn, op, runsOf, asked, card: shown}
}

/**
 * A card on a run that is under way. The engine puts its own card in the place of one that it did not make, and that
 * one is what a client then sees and answers.
 */
export async function card(host, run) {
  const made = await host.parts.journal.transact(
    view => {
      const raised = host.parts.handoffs.raise(view, {
        class: 'approval',
        step: null,
        reason: null,
        target: {kind: 'machine', id: host.machine, revision: null},
        digest: 'digest-1',
        card: {title: 'A card', files: [], choices: []},
        pinned: [],
        decline: null,
        prompt: null,
        expires: 1_900_000_000_000,
        control: 'press',
        candidates: null,
        private: false,
        answerers: 'owner',
        run: run.id,
        operation: run.operation
      })
      if (!raised.ok) return {value: raised}
      const head = {
        epoch: host.epoch(),
        workspace,
        account,
        run: run.id,
        step: null,
        operation: run.operation,
        requester: actor(run.requester)
      }
      return {entries: raised.entries.map(entry => ({...entry, ...head})), changes: raised.changes, value: raised}
    },
    {flush: true, lane: 'owner'}
  )
  assert.equal(made.ok, true)
  return made.handoff
}

/** The owner allows the connected model of the world for members (Contract 6.5, MODELS). */
export const allowModels = ({host}) =>
  host.parts.journal.transact(
    () => ({
      entries: [
        {
          type: 'setting',
          name: 'providers.members',
          value: true,
          epoch: host.epoch(),
          workspace,
          account,
          run: null,
          step: null,
          operation: null,
          requester: {kind: 'coordinator', id: MACHINE, account, machine: MACHINE, grant: 'none', origin: 'none'}
        }
      ],
      value: true
    }),
    {lane: 'owner', flush: true}
  )

/** Lets what was started go on until nothing is under way. */
export const settle = async () => {
  for (let i = 0; i < 50; i++) await new Promise(setImmediate)
}

/** The fields of a value and their types, sorted: what two answers of one shape have in common. */
export function shapeOf(value) {
  if (Array.isArray(value)) return value.length ? [shapeOf(value[0])] : []
  if (value === null || typeof value !== 'object') return value === null ? 'null' : typeof value
  return Object.fromEntries(
    Object.keys(value)
      .filter(name => value[name] !== undefined)
      .sort()
      .map(name => [name, shapeOf(value[name])])
  )
}
