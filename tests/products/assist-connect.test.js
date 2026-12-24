// Connect as a command (screens.control): connectWork of hub/assist.js over the real session registry. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance, connectWork} from '../../hub/assist.js'
import {createSessions} from '../../hub/run-session.js'
import {flush} from '../pages/dom.js'
import {desktop} from '../support/desktop.js'

const machine = 'machine_1'
const by = {account: 'owner', viewer: 'web-1'}
// The account ID of the host, as the engine puts it into a command.
const HOST = '11111111-1111-4111-8111-111111111111'

function world(options, account = () => HOST) {
  const made = desktop(Assistance, options)
  let ids = 0
  const sessions = createSessions({clock: made.time, newId: prefix => prefix + ++ids})
  const work = connectWork({assist: made.assist, sessions, account, sleep: made.time.sleep})
  let stopped = false
  let operations = 0
  // One operation, as the executor runs it.
  made.run = (requester = {kind: 'web', id: 'web-1', account: 'owner'}) => {
    const operation = 'op_' + ++operations
    const command = {
      action: 'screens.control',
      operation,
      run: 'run_' + operations,
      step: 0,
      workspace: 'workspace_1',
      input: {machine},
      target: {kind: 'machine', id: machine, revision: null},
      requester,
      deadline: made.time.now() + 60_000
    }
    const held = {done: false, answer: null, command}
    held.ready = work.ready(command)
    held.end = work
      .perform(command, {may: () => ({ok: !stopped && made.time.now() < command.deadline})})
      .then(answer => Object.assign(held, {done: true, answer}))
    return held
  }
  return Object.assign(made, {
    sessions,
    work,
    stop: () => (stopped = true),
    view: (viewer = by) => sessions.list(viewer).filter(view => view.state !== 'ended'),
    // What the app does while its indicator stands: it confirms, and says so again.
    async indicator(ms = 1000) {
      await made.time.advance(ms)
      if (made.assist.session) await made.assist.confirmIndicator(made.assist.session.id)
      await made.time.advance(500)
      await flush()
    }
  })
}
const requests = made => made.assist.session?.id ?? null

test('connect under a grant that stands: one session, no question, done only after a sign of life. Twice at once: the same session. Without a permission of the system: the code, and nothing viewed. Without a grant it holds, nothing is viewed, and at the deadline it ends with target_not_granted', async () => {
  const one = world()
  const first = one.run()
  const second = one.run()
  await flush()
  const id = requests(one)
  assert.ok(id)
  await one.indicator(0)
  assert.equal(one.assist.session.active, true)
  assert.deepEqual([first.done, second.done], [false, false])
  assert.deepEqual(
    one.view().map(view => view.state),
    ['working', 'working']
  )
  await one.indicator()
  await first.end
  await second.end
  assert.equal(requests(one), id)
  for (const held of [first, second]) assert.equal(held.answer.outcome, 'done')
  assert.equal(first.answer.proof, 'read_back')
  assert.equal(first.answer.evidence.ref, id)
  assert.deepEqual(one.sent, [])

  const unpermitted = world()
  unpermitted.permitted = false
  const refused = unpermitted.run()
  await refused.end
  assert.deepEqual([refused.answer.outcome, refused.answer.code], ['failed', 'unsupported'])
  assert.equal(requests(unpermitted), null)

  const locked = world()
  locked.assist.observeDesktop('locked')
  const barred = locked.run()
  assert.equal(barred.ready, 'unsupported')
  await barred.end
  assert.equal(barred.answer.code, 'unsupported')
  assert.equal(requests(locked), null)

  const ungranted = world()
  ungranted.revoke()
  const held = ungranted.run()
  await ungranted.time.advance(2000)
  assert.equal(held.done, false)
  assert.equal(requests(ungranted), null)
  const [view] = ungranted.view()
  assert.deepEqual([view.state, view.reason, view.blocked], ['held', 'person_step', 'target_not_granted'])
  assert.deepEqual(view.controls, ['continue', 'stop'])
  await ungranted.time.advance(60_000)
  await held.end
  assert.deepEqual([held.answer.outcome, held.answer.code], ['failed', 'target_not_granted'])
  assert.deepEqual(ungranted.hub.data.assistAccounts, [])
  assert.deepEqual(ungranted.sent, [])
})

test('a pairing that the Mac has not trusted is confirmed there, and the operation then ends done', async () => {
  const made = world({trusted: false})
  const held = made.run()
  await made.time.advance(1000)
  assert.equal(made.view()[0].reason, 'person_step')
  assert.equal(made.assist.session.active, false)
  await made.assist.handle('mac', {op: 'approve', id: made.assist.session.id, agent: false})
  await made.time.advance(1000)
  await made.assist.handle('mac', {op: 'heartbeat', id: made.assist.session.id})
  await made.time.advance(500)
  await held.end
  assert.equal(held.answer.outcome, 'done')
})

test('the person connects during the hold: the same operation ends done, once. A session that another viewer of the account opened leaves it held with other_session until Continue. One of another machine or account leaves it held and is never named. A stop during the hold ends it within a second', async () => {
  const mine = world()
  mine.revoke()
  const held = mine.run()
  await mine.time.advance(1000)
  mine.hub.data.assistAccounts = ['owner']
  await mine.connect('web-1')
  await mine.indicator()
  await held.end
  assert.equal(held.answer.outcome, 'done')
  assert.equal(mine.sessions.list(by).length, 1)

  const other = world()
  await other.connect('web-2')
  const waiting = other.run()
  await other.indicator()
  await other.indicator()
  assert.equal(waiting.done, false)
  const [view] = other.view()
  assert.deepEqual([view.state, view.reason], ['held', 'other_session'])
  assert.equal((await other.sessions.control(view.id, {revision: view.revision, op: 'continue'}, by)).ok, true)
  await other.indicator()
  await waiting.end
  assert.equal(waiting.answer.outcome, 'done')

  for (const elsewhere of [{target: 'web-2', remote: {}}, {upstream: 'linked'}]) {
    const busy = world()
    await busy.connect('web-2')
    Object.assign(busy.assist.session, elsewhere)
    // A session of that kind is kept alive by another path, which these doubles do not have.
    busy.assist.expire = () => {}
    const kept = busy.run()
    await busy.time.advance(2000)
    assert.equal(kept.done, false)
    assert.deepEqual([busy.view()[0].state, busy.view()[0].reason], ['held', 'person_step'])
    busy.stop()
    await busy.time.advance(1000)
    await kept.end
    assert.equal(kept.answer.outcome, 'stopped')
    assert.equal(busy.view().length, 0)
    assert.ok(busy.assist.session)
  }

  const stranger = world()
  stranger.hub.identity = self => (self === 'web-2' ? {id: 'other'} : {id: 'owner'})
  await stranger.connect('web-2')
  const apart = stranger.run()
  await stranger.indicator()
  assert.equal(stranger.view()[0].reason, 'person_step')
  stranger.stop()
  await stranger.time.advance(1000)
  await apart.end
  assert.equal(apart.answer.outcome, 'stopped')
})

test('a stop before anything was confirmed leaves no request on the Mac', async () => {
  const made = world()
  const held = made.run()
  await flush()
  assert.ok(made.assist.session)
  made.stop()
  await made.time.advance(1000)
  await held.end
  assert.equal(held.answer.outcome, 'stopped')
  assert.equal(made.assist.session, null)
})

const app = {kind: 'coordinator', id: machine, account: HOST}

test('a screens.control command of the app of this Mac, whose account is the account ID of the host, is granted where the owner has screen access, and one of another account is not', async () => {
  const made = world()
  const mine = made.run(app)
  await mine.end
  assert.deepEqual([mine.answer.outcome, mine.answer.proof], ['done', 'read_back'])

  const other = made.run({...app, account: '22222222-2222-4222-8222-222222222222'})
  const word = made.run({...app, account: 'owner'})
  await made.time.advance(61_000)
  for (const held of [other, word]) {
    await held.end
    assert.deepEqual([held.answer.outcome, held.answer.code], ['failed', 'target_not_granted'])
  }

  // Before the host is there no account is known, and nothing is granted.
  const early = world({}, () => null)
  const none = early.run({...app, account: null})
  await early.time.advance(61_000)
  await none.end
  assert.equal(none.answer.code, 'target_not_granted')
})

test("this Mac from its own app: done after a fresh check of the helper, with no session and no picture. Without the owner's screen access it holds and ends done once that is set. Locked, or without a permission: unsupported with the code. From the portal the same request opens a session as for any Mac", async () => {
  const made = world({trusted: false})
  const done = made.run(app)
  await done.end
  assert.deepEqual([done.answer.outcome, done.answer.proof, done.answer.evidence.ref], ['done', 'read_back', machine])
  assert.equal(made.assist.session, null)
  assert.deepEqual(made.sent, [])

  const without = world()
  without.revoke()
  const held = without.run(app)
  await without.time.advance(2000)
  assert.equal(held.done, false)
  assert.equal(without.view({account: HOST, viewer: 'app'})[0].reason, 'person_step')
  without.hub.data.assistAccounts = ['owner']
  await without.time.advance(500)
  await held.end
  assert.equal(held.answer.outcome, 'done')
  assert.equal(without.assist.session, null)

  const locked = world()
  locked.assist.observeDesktop('locked')
  const unpermitted = world()
  unpermitted.permitted = false
  for (const barred of [locked.run(app), unpermitted.run(app)]) {
    await barred.end
    assert.deepEqual([barred.answer.outcome, barred.answer.code], ['failed', 'unsupported'])
  }

  const portal = world()
  const page = portal.run()
  await flush()
  assert.ok(portal.assist.session)
  await portal.indicator(0)
  await portal.indicator()
  await page.end
  assert.equal(page.answer.evidence.ref, portal.assist.session.id)
})

test('the same for this Mac from its own app and from the portal', async () => {
  const made = world()
  made.revoke()
  const asked = [made.run(app), made.run()]
  await made.time.advance(61_000)
  for (const held of asked) {
    await held.end
    assert.deepEqual([held.answer.outcome, held.answer.code], ['failed', 'target_not_granted'])
  }
})
