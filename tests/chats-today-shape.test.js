// Contract 5.13, part 7: what a client of before gets back has the fields and types that it reads. The shapes are
// written here, as today's hub answers them (hub/sessions.js, hub/run-events.js, hub/linked-history.js).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {baseId} from '../hub/coordinator.js'
import {settle, shapeOf, todayWorld, uuid} from './support/today-chats.js'

const number = 'number',
  string = 'string',
  boolean = 'boolean'
const usage = Object.fromEntries(
  [
    'cacheWrite',
    'cached',
    'calls',
    'cost',
    'external',
    'failed',
    'input',
    'measured',
    'missingUsage',
    'ms',
    'output',
    'reportedCosts',
    'reportedUSD',
    'requests',
    'unavailable',
    'unpriced'
  ].map(name => [name, number])
)
const agent = running => ({
  autoSteps: boolean,
  ...(running ? {canPause: boolean} : {}),
  execution: {model: string},
  files: [],
  host: string,
  live: boolean,
  modelLed: boolean,
  provider: string,
  resume: boolean,
  rounds: number,
  serial: number,
  startedAt: string,
  stepCount: number,
  steps: [{detail: string, state: string, title: string}],
  usage
})
const session = (running, linked) => ({
  agent: agent(running),
  chatId: string,
  delegates: [],
  detail: string,
  hadAgent: boolean,
  // A turn of the other one of the pair, and whether it can be stopped from here.
  ...(linked ? {linked: boolean, linkedControl: boolean} : {}),
  luma: boolean,
  state: string,
  target: string,
  turnId: string,
  updatedAt: string
})
const written = linked => ({
  ask: {background: boolean, session: session(true)},
  running: {session: session(true, linked)},
  watch: {
    cursor: number,
    ended: boolean,
    events: [{kind: string, seq: number, state: string, text: string}],
    session: session(true)
  },
  list: [session(true)],
  stop: linked ? {ok: boolean} : {result: {job: 'null', reply: string}, session: session(false)},
  // The status of a linked turn is its session alone.
  done: linked ? {session: session(false, true)} : {result: {job: 'null', reply: string}, session: session(false)},
  again: {job: 'null', reply: string, session: session(false)},
  archive: {archivedChatIds: [string], ok: boolean},
  forget: {ok: boolean}
})

test('with it: the same requests to a hub of today and to one with the class at v1 give answers with the same fields and types, for a phone, Windows, a paired Mac and a linked pair', async t => {
  const clients = ['ios', 'windows', 'macos', 'web', 'app']
  const world = await todayWorld(t, {lines: clients.flatMap(() => [{text: 'Done'}, {hold: true}])})
  const {sessions, turn, op, pair, link} = world
  const web = link()
  for (const [index, name] of clients.entries()) {
    const self = name === 'web' ? web : name === 'app' ? baseId : pair(name)
    // The linked pair: each one of the two reads and stops what the other one asked for.
    const other = name === 'web' ? baseId : name === 'app' ? web : null
    const reader = other ?? self
    const linked = other ? {linked: true} : {}
    const done = turn(uuid(10 + index)),
      held = turn(uuid(20 + index))
    const got = {}
    await sessions.ask(self, done)
    await settle()
    got.done = await op(reader, 'status', done, linked)
    got.again = await sessions.ask(self, done)
    got.ask = await sessions.ask(self, held)
    await settle()
    got.running = await op(reader, 'status', held, linked)
    got.watch = await op(self, 'watch', held, {after: 0})
    got.list = sessions.list(self).filter(row => row.turnId === held.turnId)
    got.stop = await op(reader, 'stop', held, linked)
    got.archive = await sessions.handle(self, {op: 'archive', chatId: done.chatId, archived: true})
    got.forget = await op(self, 'forget', {chatId: done.chatId})
    const shapes = written(!!other)
    for (const request of Object.keys(shapes))
      assert.deepEqual(shapeOf(got[request]), shapes[request], name + ' ' + request)
    // What the client sent comes back as it sent it.
    assert.deepEqual([got.ask.session.chatId, got.ask.session.turnId], [held.chatId, held.turnId])
    assert.equal(got.ask.session.target, baseId)
  }
})
