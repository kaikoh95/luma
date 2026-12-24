// Contract 5.13, part 8: the parts of chats put together by chatParts, in one real host in a temporary folder, with a
// real Hub and its sessions beside it. Nothing listens. The model is scripted.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {attachAll, chatParts} from '../hub/chat-parts.js'
import {CloudTasks} from '../hub/cloud.js'
import {baseId} from '../hub/coordinator.js'
import {localWorkStatus} from '../hub/local-work.js'
import {startGoal} from '../hub/goal-runs.js'
import {linkReasons} from '../hub/page-read.js'
import {automationsKind} from '../hub/products-automations.js'
import {filesKind} from '../hub/products-files.js'
import {providerPorts} from '../hub/provider-ports.js'
import {clock as scripted} from './support/clock.js'
import {account, engineOf, hubOf, MACHINE, settle, uuid, workspace} from './support/today-chats.js'

const GATED = 'https://club.example.com/members'
const says = text => ({text})
const uses = (...use) => ({use})
const ownerApp = {kind: 'coordinator', id: 'none', account: {id: account, standing: 'owner'}}

const send = (chat, n, more = {}) => ({
  chat,
  key: uuid(900 + n),
  text: 'what now',
  references: [],
  machine: null,
  answer_only: false,
  local_only: false,
  ...more
})
const item = (chat, bound, n = 0, more = {}) => ({
  id: uuid(700 + n),
  chat,
  bound,
  text: 'and then this',
  references: [],
  input: {machine: null, answer_only: false, local_only: false},
  mode: 'next',
  ...more
})

async function world(t, {lines = [], web, kinds = clock => [filesKind({clock})]} = {}) {
  const clock = scripted({at: 1_800_000_000_000})
  const today = hubOf(t, null)
  const parts = chatParts({clock, words: {'web.read': linkReasons}, kinds: kinds(clock)})
  const log = []
  const noted = (name, attach) => async given => {
    const made = await attach?.(given)
    log.push('open ' + name)
    return {
      async close() {
        await made?.close()
        log.push('close ' + name)
      }
    }
  }
  const engine = await engineOf(t, {
    clock,
    lines,
    web,
    kinds: parts.kinds,
    today: parts.today,
    doors: {
      ...parts.doors,
      'providers.sessions': providerPorts({clock, names: parts.names}).doors['providers.sessions']
    },
    attach: attachAll([noted('first'), noted('chats', parts.attach), noted('last')]),
    made: {hub: today.hub}
  })
  assert.equal(engine.opened.fault, null)
  today.hub.adapters = engine.opened.today
  const ask =
    (surface, peer) =>
    async (entry, input = {}) => {
      const answer = await engine.opened.door.handle({surface, peer, body: {entry, input}})
      return answer.value ?? answer.result
    }
  const runsOf = chat => (engine.view.chat(chat)?.runs ?? []).map(id => engine.view.run(id))
  return {...engine, ...today, parts, log, runsOf, inApp: ask('app', null), portal: id => ask('portal', {id})}
}

test('words of the caller reach the history, the usage view names a chat by its title, all parts start and close in order, and two attach functions both run and both close', async t => {
  // Before attach nothing of the host is there: no title and no driver of the queue.
  const idle = chatParts({clock: scripted({at: 0})})
  assert.equal(idle.names.chat(uuid(1)), null)
  const put = {requester: ownerApp, input: {op: 'put', item: item(uuid(1), 'op_1')}}
  await assert.rejects(idle.doors['chats.queue'].run(put), {code: 'coordinator_offline', status: 503})

  const w = await world(t, {
    lines: [
      uses({name: 'look_up', input: {kind: 'tool', id: 'web.read'}}),
      uses({name: 'web_read', input: {address: GATED}}),
      {text: 'It was not read.', usage: {input: 5, output: 3}}
    ],
    web: {fetch: async () => ({ok: false, code: 'target_not_granted', reason: 'gated'})}
  })
  assert.deepEqual(w.log, ['open first', 'open chats', 'open last'])

  const chat = uuid(1)
  const sent = await w.inApp('chats.send', send(chat, 1, {text: 'Read ' + GATED + ' please.'}))
  assert.equal(sent.chat, chat)
  await settle()
  const page = await w.inApp('chats.page', {chat})
  const read = page.turns[0].steps.find(step => step.action === 'web.read')
  assert.deepEqual(
    [read.state, read.reason, read.say],
    ['blocked', 'target_not_granted', linkReasons.target_not_granted.say]
  )

  await w.inApp('chats.rename', {chat, title: 'The club'})
  assert.equal(w.parts.names.chat(chat), 'The club')
  const usage = await w.inApp('providers.sessions', {cursor: null, query: null, machine: null, provider: null})
  assert.deepEqual(
    usage.items.map(session => [session.chat, session.title]),
    [[chat, 'The club']]
  )

  await w.close()
  assert.deepEqual(w.log, ['open first', 'open chats', 'open last', 'close last', 'close chats', 'close first'])
  assert.equal(w.parts.names.chat(chat), null)
  await assert.rejects(w.parts.doors['chats.queue'].run(put), {code: 'coordinator_offline', status: 503})
})

const typed = (action, input) => ({
  action,
  input,
  key: null,
  separateFrom: null,
  wait: 0,
  base: null,
  deadline: null,
  minted: false,
  review: false,
  tell: 'client'
})

// A chat that the signed-out app keeps on this machine, with one file in it.
async function keptFile(t) {
  const w = await world(t, {lines: [says('Kept.')]})
  const link = w.link()
  const inPortal = w.portal(link)
  // Signed out, what the app does in a chat keeps it on this machine.
  Object.assign(w.hub.data.cloud, {
    signedOut: true,
    localWork: {chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: []}
  })
  const chat = uuid(3)
  await w.inApp('chats.send', send(chat, 3))
  await settle()
  const file = {id: 'file_' + 'x'.repeat(32), name: 'plan.txt', text: 'the harbour plan'}
  const {references} = await w.inApp('chats.files', {chat, items: [file]})
  assert.deepEqual(w.hub.data.cloud.localWork.chatIds, [chat])
  return {w, inPortal, chat, references}
}

test('references.search from the portal does not find a file of a chat that is held back, and finds it from the app', async t => {
  const {w, inPortal} = await keptFile(t)
  const names = async ask =>
    (await ask('references.search', {query: 'plan', kinds: ['file']})).items.map(hit => hit.title)
  assert.deepEqual(await names(w.inApp), ['plan.txt'])
  assert.deepEqual(await names(inPortal), [])
})

test('a file of a chat that is held back: the portal finds it neither in a search nor by a reference, the app does. After Share both do', async t => {
  const {w, inPortal, chat, references} = await keptFile(t)

  const found = async ask => {
    const byReference = await ask('references.resolve', {reference: references[0]})
    const search = await ask('start', typed('files.search', {chat, text: 'harbour'}))
    return [byReference.state, search.problem, search.data.map(hit => hit.value.name)]
  }
  assert.deepEqual(await found(w.inApp), ['ok', null, ['plan.txt']])
  assert.deepEqual(await found(inPortal), ['not_found', 'not_found', []])

  // Share, as the owner presses it after a sign-in.
  w.hub.startClipboard = () => {}
  const cloud = new CloudTasks(w.hub, {}, async () => ({id: MACHINE, expires: w.hub.data.cloud.expires}))
  w.hub.data.cloud.signedOut = false
  const {revision} = localWorkStatus(w.hub, cloud.ownerPool())
  await cloud.setup({op: 'localWork', action: 'share', revision, machineId: MACHINE})
  assert.deepEqual(w.hub.data.cloud.localWork?.chatIds ?? [], [])
  assert.deepEqual(await found(w.inApp), ['ok', null, ['plan.txt']])
  assert.deepEqual(await found(inPortal), ['ok', null, ['plan.txt']])
})

test('a follow-up put while the host runs goes once when the turn before it ends, with no restart', async t => {
  const w = await world(t, {lines: [{hold: true, text: 'First'}, says('Second')]})
  const chat = uuid(4)
  await w.inApp('chats.send', send(chat, 4))
  await settle()
  const [first] = w.runsOf(chat)
  assert.equal(first.state, 'running')
  const put = await w.inApp('chats.queue', {op: 'put', item: item(chat, first.operation)})
  assert.equal(put.item.state, 'waiting')
  await settle()
  assert.equal(w.runsOf(chat).length, 1)

  w.model.release()
  await settle()
  const page = await w.inApp('chats.page', {chat})
  assert.deepEqual(
    page.turns.map(turn => [turn.ask.text, turn.answer?.text, turn.state]),
    [
      ['what now', 'First', 'done'],
      ['and then this', 'Second', 'done']
    ]
  )
  assert.equal(page.queue, null)
  // Once: the row is gone, and nothing more opens.
  assert.equal(w.view.text('chatqueue_' + chat), null)
  await settle()
  assert.equal(w.runsOf(chat).length, 2)
  assert.equal(w.model.calls.length, 2)
})

// ---------------------------------------------------------------- a delete against a start at the same moment
const asked = (chat, n, more = {}) => ({
  ...typed('luma.ask', {text: 'and now', references: [], chat, answer_only: false, local_only: false}),
  key: uuid(800 + n),
  tell: 'chat',
  ...more
})
// What was said in the runs of a chat: the words of each ask, steer and answer that still stand.
function saidIn(w, chat) {
  const {view} = w
  return w.runsOf(chat).flatMap(run => {
    const ids = [
      ...run.operations.map(operation => view.operation(operation)?.input),
      ...run.steers.map(steer => steer.text),
      ...run.calls.map(call => view.call(call)?.settled?.reply),
      ...view.receipts(run.id).map(receipt => receipt.evidence?.ref)
    ]
    return ids.flatMap(id => (id && view.text(id)?.text) ?? [])
  })
}

// One chat with one finished turn, then the delete and the start at once. The answer of a start that the model would
// give is held, so that a start that won is still under way when the delete is judged.
async function race(t, start, {first = (w, chat) => w.inApp('chats.send', send(chat, 0)), ...options} = {}) {
  const w = await world(t, {lines: [says('First'), {hold: true, text: 'Raced'}], ...options})
  // A goal has a chat of its own.
  const own = await first(w, uuid(2))
  const chat = typeof own === 'string' ? own : uuid(2)
  await settle()
  assert.deepEqual(
    w.runsOf(chat).map(run => run.state),
    ['done']
  )
  assert.notDeepEqual(saidIn(w, chat), [])

  const [removed] = await Promise.allSettled([w.inApp('chats.remove', {chat}), start(w, chat, 1)])
  await settle()
  const won = removed.status === 'fulfilled' ? 'remove' : 'start'
  if (won === 'remove') assert.equal(w.runsOf(chat).length, 1)
  else {
    // The start won: the delete was refused while its run was under way, and passes once that has ended.
    assert.equal(removed.reason.code, 'busy')
    assert.deepEqual(
      w.runsOf(chat).map(run => run.state),
      ['done', 'running']
    )
    w.model.release()
    await settle()
    await w.inApp('chats.remove', {chat})
  }

  const runs = w.runsOf(chat).length
  assert.deepEqual(saidIn(w, chat), [])
  // Afterwards the same way in opens nothing.
  await start(w, chat, 2).then(
    answer => assert.equal(answer?.problem ?? answer?.result?.problem, 'not_found'),
    error => assert.ok(error.code === 'not_found' || error.status === 404 || error.status === 409, String(error))
  )
  await settle()
  assert.equal(w.runsOf(chat).length, runs)
  assert.deepEqual(saidIn(w, chat), [])
  assert.equal(w.view.text('chatqueue_' + chat), null)
  return won
}

test('remove against a start at the same moment by chats.send, by the queue, by a phone, by the plain entry start and by a run about a goal: one of the two wins each time, and no text of the chat is left and no run opens in it afterwards', async t => {
  const won = {}
  won.send = await race(t, (w, chat, n) => w.inApp('chats.send', send(chat, n)))
  won.queue = await race(t, (w, chat, n) =>
    w.inApp('chats.queue', {op: 'put', item: item(chat, w.runsOf(chat)[0].operation, n)})
  )
  let phone
  const byPhone = (w, chat, n) =>
    w.sessions.ask((phone ??= w.pair('ios')), {
      chatId: chat,
      turnId: uuid(600 + n),
      text: 'and now',
      target: baseId,
      background: true
    })
  won.phone = await race(t, byPhone, {first: (w, chat) => byPhone(w, chat, 0)}).finally(() => (phone = undefined))
  won.start = await race(t, (w, chat, n) => w.inApp('start', asked(chat, n)))

  // A goal: each attempt is one run about it, in the chat of the goal (hub/goal-runs.js).
  let goal
  const owner = w => {
    const channel = {
      via: 'app',
      account: {id: account, standing: 'owner'},
      constellation: w.opened.constellation,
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
    }
    return {channel, requester: w.host.stamp(channel).requester}
  }
  const attempt = (w, resume) => startGoal({host: w.host, ...owner(w), goal, resume, clock: w.clock})
  async function firstAttempt(w) {
    const {requester} = owner(w)
    const command = {
      operation: 'op_goal_made',
      requester,
      account,
      action: 'goals.change',
      input: {op: 'create', brief: 'Tidy the notes'},
      base: null,
      at: w.clock.now()
    }
    const kept = await w.host.workspace.keep({account, self: null, command})
    assert.equal(kept.ok, true)
    goal = kept.id
    const started = await attempt(w, false)
    assert.equal(started.problem, null)
    assert.deepEqual(w.view.runsAbout('goal', goal), [started.ids.run])
    return w.view.row('goals', goal).body.chat
  }
  won.goal = await race(t, w => attempt(w, true), {
    first: firstAttempt,
    kinds: clock => [filesKind({clock}), automationsKind({clock, offered: []})]
  })
  // Each of the two wins in one way at least, so both sides of the gate's line are met.
  assert.deepEqual([...new Set(Object.values(won))].sort(), ['remove', 'start'])
})
