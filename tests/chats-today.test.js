// Contract 5.13, part 7: the way of today. The clients of before ask today's hub, and what they do stands in the
// journal of the engine. A real host and a real hub, each in a temporary folder.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {readMark} from '../hub/chat-marks.js'
import {baseId} from '../hub/coordinator.js'
import {Goals} from '../hub/goals.js'
import {canonical} from '../hub/engine-identity.js'
import {
  account,
  chatRow,
  engineOf,
  hubOf,
  MACHINE,
  old,
  settle,
  textRow,
  todayWorld,
  uuid,
  workspace
} from './support/today-chats.js'

const says = text => ({text})
const holds = {hold: true}
const notThere = {status: 404, message: 'Chat turn unavailable.'}
const offline = {status: 503, code: 'coordinator_offline'}
const retiredId = (self, turn) =>
  createHash('sha256')
    .update('luma.turn.v1:' + self + ':' + turn)
    .digest('base64url')
const stored = hub => readFileSync(hub.file, 'utf8')
const held = () => ({chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: [], reviewed: false})
const inputOf = (view, run) => JSON.parse(view.text(view.operation(run.operation).input).text)
// What a refused request must leave as it was: the marks, the kept turn IDs, the chats and the state of each run.
const archive = (sessions, self, chatId) => sessions.handle(self, {op: 'archive', chatId, archived: true})
const standing = view =>
  canonical({
    texts: view
      .rows('texts')
      .filter(row => /^chat(mark|turn|queue|retired)/.test(row.id))
      .map(row => [row.id, row.sha]),
    chats: view.chats().map(chat => [chat.id, view.chat(chat.id).runs.map(id => view.run(id).state)])
  })

test('one turnId sent three times: one run. The session, status and the list bear the turnId that the client sent, also after a restart. A turn whose hash stands in chatretired and one of a deleted chat are refused, also after a restart', async t => {
  const world = await todayWorld(t, {lines: [says('The answer'), says('Another')]})
  const {sessions, view, turn, op, model} = world
  const input = turn(uuid(1))
  const answers = [await sessions.ask(baseId, input), await sessions.ask(baseId, input)]
  await settle()
  answers.push(await sessions.ask(baseId, input))
  assert.equal(world.runsOf(uuid(1)).length, 1)
  assert.equal(model.calls.length, 1)
  for (const answer of answers) assert.equal(answer.session.turnId, input.turnId)
  assert.equal(answers[2].reply, 'The answer')
  assert.equal((await op(baseId, 'status', input)).session.turnId, input.turnId)
  assert.deepEqual(
    sessions.list(baseId).map(session => [session.chatId, session.turnId]),
    [[uuid(1), input.turnId]]
  )
  const again = {status: 409, message: 'This turn was already sent.'}
  await assert.rejects(sessions.ask(baseId, {...input, text: 'Other words'}), again)
  await assert.rejects(sessions.ask(baseId, {...input, chatId: uuid(2)}), again)

  const kept = turn(uuid(3)),
    past = turn(uuid(4))
  const pairs = [
    [retiredId(baseId, kept.turnId), 4_070_908_800_000],
    [retiredId(baseId, past.turnId), 1]
  ]
  await world.put(textRow('chatretired', canonical({v: 1, pairs})))
  const retired = {status: 409, message: sessions.sentences.retired}
  await assert.rejects(sessions.ask(baseId, kept), retired)
  assert.deepEqual(await op(baseId, 'forget', input), {ok: true})
  await assert.rejects(sessions.ask(baseId, turn(uuid(1))), retired)
  await assert.rejects(sessions.ask(baseId, input), retired)
  // A pair whose time has passed holds nothing back.
  assert.equal((await world.asked(baseId, past)).session.turnId, past.turnId)
  assert.equal(view.chat(uuid(3)), null)

  await world.close()
  sessions.close()
  const engine = await engineOf(t, {dir: world.dir})
  const next = hubOf(t, engine.opened.today, {dir: world.home})
  const status = await next.sessions.handle(baseId, {op: 'status', chatId: uuid(4), turnId: past.turnId})
  assert.equal(status.session.turnId, past.turnId)
  assert.equal(status.result.reply, 'Another')
  assert.equal((await next.sessions.ask(baseId, past)).session.turnId, past.turnId)
  assert.equal(engine.view.chat(uuid(4)).runs.length, 1)
  assert.deepEqual(
    next.sessions.list(baseId).map(session => session.turnId),
    [past.turnId]
  )
  await assert.rejects(next.sessions.ask(baseId, kept), retired)
  await assert.rejects(next.sessions.ask(baseId, turn(uuid(1))), retired)
  await assert.rejects(next.sessions.ask(baseId, input), retired)
  assert.equal(engine.model.calls.length, 0)
})

test("a phone stops, archives, deletes and answers its own. A second phone and the first ask each op for a chat of the app, of the portal and of each other, and ask into it: the status and body of the hub of today for a chat that is not there, and nothing is changed. The linked pair reaches each other's, and not after the link is gone", async t => {
  const world = await todayWorld(t, {
    lines: [{hold: true, text: 'Held'}, holds, says('Of the app'), says('Of the portal'), holds, holds, says('Then')]
  })
  const {hub, sessions, view, turn, op, pair, link, asked} = world
  const first = pair('ios'),
    second = pair('android'),
    web = link()

  // Its own: an answer to its card, a stop, an archive and a delete.
  const carded = turn(uuid(1))
  await asked(first, carded)
  const handoff = await world.card(first, carded)
  assert.equal((await op(first, 'status', carded)).session.detail, 'Waiting for your input')
  assert.deepEqual(Object.keys(handoff), ['id', 'kind', 'message'])
  assert.deepEqual(await op(first, 'respond', carded, {handoffId: handoff.id, decision: 'approve'}), {ok: true})
  await assert.rejects(op(first, 'respond', carded, {handoffId: handoff.id, decision: 'approve'}), {status: 409})
  world.model.release()
  await settle()
  assert.equal((await op(first, 'status', carded)).result.reply, 'Held')
  const answeredBy = world
    .runsOf(uuid(1))[0]
    .handoffs.map(id => view.handoff(id))
    .find(card => card.decision)
  assert.deepEqual([answeredBy.decision, answeredBy.surface, answeredBy.by.id], ['approve', 'device', first])

  const own = turn(uuid(2))
  await asked(first, own)
  assert.equal((await op(first, 'stop', own)).session.state, 'stopped')
  assert.equal(world.runsOf(uuid(2))[0].state, 'stopped')
  assert.deepEqual(await archive(sessions, first, uuid(2)), {ok: true, archivedChatIds: [uuid(2)]})
  assert.equal(readMark(view, uuid(2)).archived, true)
  assert.deepEqual(await op(first, 'forget', {chatId: uuid(2)}), {ok: true})
  assert.ok(readMark(view, uuid(2)).deleted)

  // A chat of the app, of the portal and of the other phone.
  const ofApp = turn(uuid(3)),
    ofPortal = turn(uuid(4)),
    ofSecond = turn(uuid(5))
  await asked(baseId, ofApp)
  await asked(web, ofPortal)
  await asked(second, ofSecond)
  const card = (await world.card(second, ofSecond)).id
  const before = standing(view)
  const runs = view.chats().reduce((sum, chat) => sum + chat.runs, 0)
  const strangers = [
    [first, ofApp],
    [first, ofPortal],
    [first, ofSecond],
    [second, carded]
  ]
  for (const [self, theirs] of strangers) {
    for (const name of ['status', 'stop', 'pause']) await assert.rejects(op(self, name, theirs), notThere)
    await assert.rejects(op(self, 'respond', theirs, {handoffId: card, decision: 'approve'}), notThere)
    await assert.rejects(op(self, 'watch', theirs, {after: 0}), {status: 404, message: 'Agent turn unavailable.'})
    assert.deepEqual(await archive(sessions, self, theirs.chatId), {ok: true, archivedChatIds: []})
    assert.deepEqual(await op(self, 'forget', {chatId: theirs.chatId}), {ok: true})
    await assert.rejects(sessions.ask(self, turn(theirs.chatId, 'Into it')), notThere)
    assert.equal(
      sessions.list(self).some(session => session.chatId === theirs.chatId),
      false
    )
  }
  assert.equal(standing(view), before)
  assert.equal(
    view.chats().reduce((sum, chat) => sum + chat.runs, 0),
    runs
  )

  // The app's dashboard and the one bound web workspace reach each other's.
  const linked = {linked: true}
  assert.equal((await op(web, 'status', ofApp, linked)).session.linked, true)
  assert.equal((await op(baseId, 'status', ofPortal, linked)).session.turnId, ofPortal.turnId)
  const running = turn(uuid(6))
  await asked(baseId, running)
  assert.deepEqual(await op(web, 'stop', running, linked), {ok: true})
  assert.equal(world.runsOf(uuid(6))[0].state, 'stopped')
  const page = await sessions.handle(web, {op: 'history', revision: 'r', offset: 0})
  assert.deepEqual(page.rows.map(row => row.chatId).sort(), [uuid(3), uuid(6)])
  // The web workspace goes on in the app's chat, and the app in the web's.
  assert.equal((await asked(web, turn(uuid(6), 'And then?'))).session.chatId, uuid(6))
  assert.equal(world.runsOf(uuid(6)).length, 2)

  hub.workspaceOwner = () => false
  const unlinked = standing(view)
  await assert.rejects(op(web, 'status', ofApp, linked), notThere)
  await assert.rejects(op(web, 'stop', ofApp, linked), notThere)
  await assert.rejects(op(baseId, 'status', ofPortal, linked), notThere)
  await assert.rejects(sessions.ask(web, turn(uuid(3), 'Into it')), notThere)
  await assert.rejects(sessions.handle(web, {op: 'history', revision: 'r', offset: 0}), {status: 403})
  assert.equal(standing(view), unlinked)
  // Its own turns stay its own.
  assert.equal((await op(web, 'status', ofPortal)).session.turnId, ofPortal.turnId)
})

test("luma.json gets no chat turn, archive or retired ID for the owner. A member's turn goes on in it as today", async t => {
  const world = await todayWorld(t, {lines: [says('One'), says('Two')]})
  const {hub, sessions, view, turn, op, pair, asked} = world
  const phone = pair('ios')
  const mine = turn(uuid(1)),
    phones = turn(uuid(2))
  await asked(baseId, mine)
  await asked(phone, phones)
  await archive(sessions, baseId, uuid(1))
  await op(phone, 'forget', {chatId: uuid(2)})
  hub.save()
  const file = JSON.parse(stored(hub))
  assert.deepEqual(file.chatRuns, [])
  assert.equal(file.chatArchives, undefined)
  assert.equal(file.retiredTurns, undefined)

  const member = hub.manage({op: 'create', name: 'Sam'}).account.id
  const device = pair('ios', member)
  const theirs = turn(uuid(3), 'Hello there', {target: device})
  const answer = await asked(device, theirs)
  assert.equal(answer.session.turnId, theirs.turnId)
  assert.equal(view.chat(uuid(3)), null)
  hub.save()
  const rows = JSON.parse(stored(hub)).chatRuns
  assert.deepEqual(
    rows.map(row => [row.self, row.chatId, row.turnId]),
    [[device, uuid(3), theirs.turnId]]
  )
  assert.equal((await op(device, 'status', theirs)).session.turnId, theirs.turnId)
  assert.deepEqual(
    sessions.list(device).map(session => session.chatId),
    [uuid(3)]
  )
})

test('chat at v1 and workflows at today: a goal, a schedule, a delegate, a workflow and a paired agent run as before, in today’s store. An ask of each client, which all send background true, goes to the engine', async t => {
  const world = await todayWorld(t, {lines: [1, 2, 3, 4, 5, 6].map(n => says('Answer ' + n))})
  const {hub, sessions, view, turn, op, pair, link, asked, adapter} = world
  // What the adapter of the chats is asked, and an adapter of the workflows over a list.
  const asks = []
  const chat = {
    ...adapter,
    handles: (...given) => (asks.push('handles ' + given[2]), adapter.handles(...given)),
    ask: (...given) => (asks.push('ask'), adapter.ask(...given))
  }
  const workflows = {
    offline: false,
    goals: [],
    puts: [],
    rows(_hub, kind) {
      return kind === 'goals' ? Object.freeze([...this.goals]) : Object.freeze([])
    },
    async put(_hub, kind, row, was) {
      this.puts.push([kind, row.id])
      this.goals = was ? this.goals.map(goal => (goal === was ? row : goal)) : [row, ...this.goals]
    }
  }
  hub.adapters = {chat, workflows}

  const goal = turn(uuid(1), 'Plan the week'),
    schedule = turn(uuid(2), 'Every morning'),
    paired = turn(uuid(3), 'For the other Mac')
  const goalRow = {
    id: uuid(50),
    owner: baseId,
    chatId: uuid(1),
    turnId: goal.turnId,
    state: 'active',
    brief: 'Plan',
    steps: [{kind: 'agent', title: 'Agent', state: 'running', detail: ''}]
  }
  await asked(baseId, goal, undefined, goalRow)
  await sessions.ask(baseId, goal, undefined, goalRow)
  await sessions.ask(baseId, schedule, {id: uuid(51), name: 'Daily'})
  await sessions.ask(baseId, paired, undefined, undefined, undefined, {paired: true, chat: true})
  // A delegate needs its parent under way, and a workflow its agent: today's code says so, and nobody else is asked.
  const parent = {chatId: uuid(4), turnId: uuid(40), self: baseId, luma: true, delegating: true}
  await assert.rejects(sessions.ask(baseId, turn(uuid(5), 'A part'), undefined, undefined, parent))
  const drawn = {luma: true, modelFirst: true, agent: true, workflow: {id: uuid(60), version: uuid(61), input: {}}}
  await assert.rejects(sessions.ask(baseId, turn(uuid(6), 'Run it', drawn)))
  await settle()

  assert.deepEqual(asks, [])
  assert.deepEqual(view.chats(), [])
  assert.deepEqual(
    hub.data.chatRuns.map(row => [row.chatId, row.agentGoalId, row.scheduleId, row.goalSelection?.paired]).reverse(),
    [
      [uuid(1), uuid(50), undefined, undefined],
      [uuid(2), undefined, uuid(51), undefined],
      [uuid(3), undefined, undefined, true]
    ]
  )
  // The goal went to the adapter of the workflows, and so did what its turn ended with (Contract 5.18, 8). Today's
  // key was not written.
  assert.deepEqual(workflows.puts, [
    ['goals', uuid(50)],
    ['goals', uuid(50)]
  ])
  assert.deepEqual(hub.data.goals, [])
  // Its turn is answered from today's store.
  assert.equal((await op(baseId, 'status', goal)).session.agentGoalId, uuid(50))
  assert.deepEqual(asks, ['handles status'])

  const clients = [baseId, pair('ios'), pair('android'), pair('windows'), pair('macos'), link()]
  const today = hub.data.chatRuns.length
  for (const [index, self] of clients.entries()) {
    const input = turn(uuid(10 + index))
    assert.equal(input.background, true)
    assert.equal((await asked(self, input)).session.turnId, input.turnId)
    assert.equal(world.runsOf(uuid(10 + index)).length, 1)
  }
  assert.equal(hub.data.chatRuns.length, today)
  assert.equal(world.model.calls.length, clients.length)
})

test('attachments of an older client stand as files of the chat and as references of the run. A follow-up with steer stops the turn before it and runs once', async t => {
  const world = await todayWorld(t, {lines: [says('Read.'), holds, says('Steered.')]})
  const {sessions, view, turn, asked} = world
  const text = 'Plain words of a file'
  const sha256 = createHash('sha256').update(text).digest('hex')
  const filed = turn(uuid(1), 'Read my file', {luma: true, attachments: [{name: 'words.txt', text, sha256}]})
  await asked(baseId, filed)
  await asked(baseId, filed)
  const files = view.rows('files')
  assert.deepEqual(
    files.map(file => [file.body.chat, file.body.name, file.body.text]),
    [[uuid(1), 'words.txt', text]]
  )
  const [run] = world.runsOf(uuid(1))
  assert.deepEqual(inputOf(view, run).references, [{kind: 'file', id: files[0].id, revision: 1}])
  assert.equal(run.state, 'done')

  const before = turn(uuid(2), 'Do this')
  await asked(baseId, before)
  const said = sessions.sentences
  await assert.rejects(sessions.ask(baseId, turn(uuid(2), 'And that')), {status: 409, message: said.busy})
  const wrong = turn(uuid(2), 'Rather that', {steer: true, previousTurnId: uuid(99)})
  await assert.rejects(sessions.ask(baseId, wrong), {status: 409, message: said.steer})
  const steered = turn(uuid(2), 'Rather that', {steer: true, previousTurnId: before.turnId})
  for (let i = 0; i < 3; i++) await asked(baseId, steered)
  assert.deepEqual(
    world.runsOf(uuid(2)).map(found => found.state),
    ['stopped', 'done']
  )
  assert.equal(world.model.calls.length, 3)
  assert.equal(inputOf(view, world.runsOf(uuid(2))[1]).text, 'Rather that')
})

test('signed out, through the page of before: one new chat and one older one that goes on. Signed in, Keep, out and in again: both are hidden from the portal and from a phone over the relay after each step, and Share shows both', async t => {
  const world = await todayWorld(t, {lines: [says('One'), says('Two'), says('Three')]})
  const {hub, sessions, turn, op, pair, link, asked} = world
  const web = link(),
    phone = pair('ios')
  hub.data.devices.find(device => device.id === phone).cloudPin = 'pin-2'
  const {cloud} = hub.data
  const older = turn(uuid(1))
  await asked(baseId, older)

  cloud.signedOut = true
  cloud.localWork = held()
  const onward = turn(uuid(1), 'It goes on'),
    fresh = turn(uuid(2), 'A new one')
  await asked(baseId, onward)
  await asked(baseId, fresh)
  assert.deepEqual(cloud.localWork.chatIds, [uuid(1), uuid(2)])

  const linked = {linked: true}
  const hidden = async () => {
    for (const input of [older, onward, fresh]) {
      await assert.rejects(op(web, 'status', input, linked), notThere)
      await assert.rejects(op(phone, 'status', input), notThere)
      await assert.rejects(sessions.ask(web, turn(input.chatId, 'Into it')), notThere)
    }
    assert.deepEqual(sessions.list(web), [])
    assert.deepEqual(sessions.list(phone), [])
    assert.deepEqual(cloud.localWork.chatIds, [uuid(1), uuid(2)])
  }
  await hidden()
  delete cloud.signedOut
  await hidden()
  assert.deepEqual((await sessions.handle(web, {op: 'history', revision: 'r', offset: 0})).rows, [])
  cloud.localWork.reviewed = true
  await hidden()
  cloud.signedOut = true
  await hidden()
  delete cloud.signedOut
  await hidden()

  delete cloud.localWork
  assert.equal((await op(web, 'status', fresh, linked)).session.turnId, fresh.turnId)
  assert.equal((await op(web, 'status', onward, linked)).session.turnId, onward.turnId)
  const page = await sessions.handle(web, {op: 'history', revision: 'r', offset: 0})
  assert.deepEqual([...new Set(page.rows.map(row => row.chatId))].sort(), [uuid(1), uuid(2)])
  // A phone reaches what it asked for itself, and nothing more after Share.
  await assert.rejects(op(phone, 'status', fresh), notThere)
})

test('Clear local history empties the list of the app, and leaves a running chat, a chat with turns of the portal and the chats of a phone. A removed phone: its chats leave every list, are counted, keep their texts, and answer nothing to its old ID', async t => {
  const world = await todayWorld(t, {lines: [says('Done'), says('Mixed'), says('Portal'), says('Phone'), holds, holds]})
  const {hub, sessions, view, adapter, turn, op, pair, link, asked} = world
  const web = link(),
    phone = pair('ios')
  const done = turn(uuid(1)),
    running = turn(uuid(2)),
    mixed = turn(uuid(3)),
    phones = turn(uuid(4), 'What the phone asked'),
    phoneRuns = turn(uuid(5))
  await asked(baseId, done)
  await asked(baseId, mixed)
  await asked(web, turn(uuid(3), 'The portal goes on'))
  await asked(phone, phones)
  await asked(baseId, running)
  await asked(phone, phoneRuns)

  await sessions.clearHistory(baseId)
  assert.deepEqual(
    sessions
      .list(baseId)
      .map(session => session.chatId)
      .sort(),
    [uuid(2), uuid(3)]
  )
  assert.ok(readMark(view, uuid(1)).deleted)
  await assert.rejects(op(baseId, 'status', done), notThere)
  assert.equal(world.runsOf(uuid(2))[0].state, 'running')
  assert.equal(readMark(view, uuid(3)).deleted, null)
  assert.deepEqual(
    sessions
      .list(phone)
      .map(session => session.chatId)
      .sort(),
    [uuid(4), uuid(5)]
  )

  hub.unpair(phone)
  await sessions.remove(phone)
  assert.equal(world.runsOf(uuid(5))[0].state, 'stopped')
  const marks = [uuid(4), uuid(5)].map(chat => readMark(view, chat))
  assert.deepEqual(
    marks.map(mark => [mark.gone.device, mark.deleted]),
    [
      [phone, null],
      [phone, null]
    ]
  )
  // Counted, as chats.list tells the owner.
  const counted = view.rows('texts').filter(row => row.id.startsWith('chatmark_') && JSON.parse(row.text).gone)
  assert.equal(counted.length, 2)
  assert.equal(adapter.gone(uuid(4)), true)
  assert.equal(inputOf(view, world.runsOf(uuid(4))[0]).text, 'What the phone asked')
  assert.deepEqual(
    sessions
      .list(baseId)
      .map(session => session.chatId)
      .sort(),
    [uuid(2), uuid(3)]
  )
  assert.deepEqual(
    sessions.list(web).map(session => session.chatId),
    [uuid(3)]
  )
  // Its old ID is no device any more, and a new phone reaches none of them.
  await assert.rejects(async () => op(phone, 'status', phones), {status: 401})
  await assert.rejects(async () => sessions.ask(phone, turn(uuid(4), 'Again')), {status: 401})
  const next = pair('ios')
  await assert.rejects(op(next, 'status', phones), notThere)
  await assert.rejects(sessions.ask(next, turn(uuid(4), 'Into it')), notThere)
})

// A start of the engine that fails: its ADAPTER is made with no host.
const failing = () =>
  new Proxy(
    {},
    {
      get() {
        throw new Error('host_failed')
      }
    }
  )

test('with a fault of the engine: 503 for a request, an empty list, and the rest of the state goes on', async t => {
  const engine = await engineOf(t, {secrets: failing()})
  assert.equal(engine.opened.fault, 'host_failed')
  const {hub, sessions, pair} = hubOf(t, engine.opened.today)
  const input = {chatId: uuid(1), turnId: uuid(2), text: 'A question', target: baseId, background: true}
  await assert.rejects(sessions.ask(baseId, input), offline)
  for (const op of ['status', 'stop', 'forget'])
    await assert.rejects(sessions.handle(baseId, {op, chatId: uuid(1), turnId: uuid(2)}), offline)
  await assert.rejects(sessions.handle(baseId, {op: 'watch', chatId: uuid(1), turnId: uuid(2), after: 0}), offline)
  await assert.rejects(sessions.clearHistory(baseId), offline)
  assert.deepEqual(sessions.list(baseId), [])
  assert.equal(hub.adapters.chat.localChats(), null)

  const state = hub.state(baseId)
  assert.deepEqual(state.chatSessions, [])
  assert.ok(state.devices.length > 0)
  // A member's chat is in today's store, and goes on.
  const member = hub.manage({op: 'create', name: 'Sam'}).account.id
  const device = pair('ios', member)
  const theirs = {chatId: uuid(3), turnId: uuid(4), text: 'Hello there', target: device, background: true}
  assert.equal((await sessions.ask(device, theirs)).session.turnId, uuid(4))
  await settle()
  assert.equal(sessions.handle(device, {op: 'status', chatId: uuid(3), turnId: uuid(4)}).session.state, 'complete')
})

test('hub.adapters with chat null: ask, sessions, clear and watch are refused with 503 coordinator_offline and the list is empty. With workflows null a goal is refused in the same way. luma.json keeps its bytes both times', async t => {
  const {hub, sessions} = hubOf(t, {chat: null})
  hub.data.chatRuns.push({self: baseId, account: 'owner', chatId: uuid(9), turnId: uuid(8), state: 'complete'})
  hub.save()
  const before = stored(hub)
  const input = {chatId: uuid(1), turnId: uuid(2), text: 'A question', target: baseId, background: true}
  await assert.rejects(sessions.ask(baseId, input), offline)
  for (const op of ['status', 'stop', 'pause', 'forget', 'archive', 'history'])
    await assert.rejects(sessions.handle(baseId, {op, chatId: uuid(9), turnId: uuid(8)}), offline)
  await assert.rejects(sessions.handle(baseId, {op: 'watch', chatId: uuid(9), turnId: uuid(8), after: 0}), offline)
  await assert.rejects(sessions.events.watch(baseId, uuid(9), uuid(8), 0), offline)
  await assert.rejects(sessions.clearHistory(baseId), offline)
  assert.deepEqual(sessions.list(baseId), [])
  hub.save()
  assert.equal(stored(hub), before)

  const world = await todayWorld(t)
  world.hub.adapters = {chat: world.adapter, workflows: null}
  world.hub.save()
  const kept = stored(world.hub)
  const goal = {id: uuid(50), owner: baseId, chatId: uuid(1), turnId: uuid(2), state: 'active', brief: 'Plan'}
  await assert.rejects(world.sessions.ask(baseId, input, undefined, goal), offline)
  assert.deepEqual(world.sessions.goalRows(baseId), [])
  world.hub.save()
  assert.equal(stored(world.hub), kept)
  assert.deepEqual(world.view.chats(), [])
})

test('gone is true for a deleted chat and for one whose device was removed, and false for a chat with files and no turn, for one that nobody knows, and with a fault', async t => {
  const world = await todayWorld(t, {lines: [says('One'), says('Two')]})
  const {hub, sessions, adapter, turn, op, pair, asked} = world
  const phone = pair('ios')
  await asked(baseId, turn(uuid(1)))
  await asked(phone, turn(uuid(2)))
  assert.equal(adapter.gone(uuid(1)), false)
  await op(baseId, 'forget', {chatId: uuid(1)})
  hub.unpair(phone)
  await sessions.remove(phone)
  assert.equal(adapter.gone(uuid(1)), true)
  assert.equal(adapter.gone(uuid(2)), true)

  // A chat that has files and no turn yet, and an imported one that stands.
  const file = {
    kind: 'file',
    id: 'file_' + 'a'.repeat(32),
    revision: 1,
    title: 'a.txt',
    account,
    workspace,
    author: {kind: 'owner', id: account, label: 'none'},
    draftedBy: null,
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe: 'none',
    status: 'known',
    operation: null,
    digest: null,
    body: {chat: uuid(3), name: 'a.txt', text: 'a', sha: 'sha256:x'}
  }
  await world.put({table: 'files', id: file.id, value: file}, chatRow(uuid(4), [old(uuid(40))]))
  assert.equal(adapter.gone(uuid(3)), false)
  assert.equal(adapter.gone(uuid(4)), false)
  assert.equal(adapter.gone(uuid(5)), false)
  assert.deepEqual(adapter.localChats(), [{chatId: uuid(4), turns: [[uuid(40), 'done']]}])

  const engine = await engineOf(t, {secrets: failing()})
  assert.equal(engine.opened.today.chat.gone(uuid(1)), false)
  assert.equal(MACHINE.length, 32)
})

test('a goal is cancelled with the chat through the workflows adapter: the answer is awaited, and a put that is refused rejects nothing that nobody takes', async t => {
  const goal = {
    id: 'g-1',
    owner: baseId,
    mode: 'write',
    brief: 'Write a greeting',
    target: baseId,
    steps: [{kind: 'draft', title: 'Draft', state: 'running', detail: ''}],
    index: 0,
    state: 'active'
  }
  // A stand-in for the adapter of the workflows over one list.
  const way = {
    offline: false,
    refuse: false,
    goals: [goal],
    rows: (hub, kind) => Object.freeze(kind === 'goals' ? [...way.goals] : []),
    async put(hub, kind, row, was) {
      // A real put answers later.
      await null
      if (way.refuse) throw Object.assign(new Error('stale_revision'), {code: 'stale_revision', status: 409})
      way.goals = way.goals.map(one => (one.id === was.id ? row : one))
    }
  }
  const {hub, sessions} = hubOf(t, {workflows: way})
  hub.goalRunner = new Goals(hub, false)
  const told = t.mock.method(console, 'error', () => {})
  const turn = n => {
    const row = {
      self: baseId,
      account: 'owner',
      chatId: uuid(n),
      turnId: uuid(n + 10),
      goalId: goal.id,
      state: 'running'
    }
    hub.data.chatRuns.push(row)
    return row
  }

  // The put is refused: the stop itself stands, nothing rejects, and the refusal is told.
  way.refuse = true
  const first = turn(1)
  assert.equal(await sessions.stop(first), undefined)
  assert.equal(first.state, 'stopped')
  assert.equal(way.goals[0].state, 'active')
  assert.deepEqual(
    told.mock.calls.map(call => call.arguments),
    [['Goals: stale_revision']]
  )

  // The put is taken: the goal is cancelled when the answer is there.
  way.refuse = false
  const stopping = sessions.stop(turn(2))
  assert.equal(way.goals[0].state, 'active')
  await stopping
  assert.equal(way.goals[0].state, 'cancelled')
  assert.equal(told.mock.callCount(), 1)
  assert.deepEqual(hub.data.goals, [])
})
