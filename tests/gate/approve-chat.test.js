// Contract 6.8, APPROVE FOR THIS CHAT: one press on a card allows the further saves of that chat. The real gate,
// handoffs and cards over the real journal. All of it is made up.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {asks, chatApprovalsEnded} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {account, channel, gateWorld, machine, other, ownerAuthor, registry} from '../support/gate.js'

const NAME = 'chat_approval.chat_1'
const MEMBER = 'a11ce000-0000-4000-8000-0000000000b1'
let count = 0
// A note that a step of the run drafts. Each one is new, so that none is taken for a repeat.
const draft = (w, seeded, over) => ({
  ...w.stepCall(seeded, {action: 'notes.draft.new', input: {title: 'Note ' + ++count}, ask: asks.draft, ...over}),
  origin: ['step', seeded.run, count, 'none', 0]
})
// Whether the gate puts a Review changes card before the save of such a draft.
const carded = async (w, seeded, over) => {
  const answer = await w.check(draft(w, seeded, over))
  return !answer.ok || answer.raise?.class === 'save'
}

// A turn of the owner in chat_1 who asked to look first, and the press on the card of its first draft.
async function approved({choice = 'chat'} = {}) {
  const w = await gateWorld()
  const seeded = await w.seedRun({review: true})
  const call = draft(w, seeded)
  const answer = await w.admit(call, {step: 1})
  const handoff = await w.raise(call, answer, {step: 1})
  const pressed = await w.answer(handoff, {decision: 'save', choice})
  return {w, seeded, answer, handoff, pressed}
}

test('it covers the named kind of action in the named chat alone, and only from a card the owner pressed', async () => {
  // A plain Save allows nothing more.
  const plain = await approved({choice: null})
  assert.equal(plain.w.view.setting(NAME), null)
  assert.equal(await carded(plain.w, plain.seeded), true)

  const {w, seeded, answer, pressed} = await approved()
  assert.equal(answer.raise.card.forChat, 'notes.save')
  assert.equal(pressed.ok, true)
  const given = w.view.setting(NAME)
  assert.deepEqual([given.actions, given.at, given.by.account], [['notes.save'], w.clock.now(), account])

  const next = await w.check(draft(w, seeded))
  assert.deepEqual([next.ok, next.needs, next.raise, next.admission.review], [true, 'none', null, false])
  // A later turn of the same chat has it too, and another kind of action in that chat does not.
  assert.equal(await carded(w, await w.seedRun({review: true})), false)
  assert.equal((await w.check(w.stepCall(seeded, {review: true}))).needs, 'press')
})

test('another chat, a connection, a schedule and a member never use it', async () => {
  const {w, seeded} = await approved()
  await w.put('chat', 'chat_2')
  assert.equal(await carded(w, await w.seedRun({review: true, chat: 'chat_2'})), true)
  assert.equal(await carded(w, await w.seedRun({requester: w.agent, chat: 'chat_1'})), true)
  assert.equal(await carded(w, await w.seedRun({requester: w.schedule, review: true})), true)
  const via = channel('portal', {account: {id: MEMBER, standing: 'member'}, handle: 'web_member', machine: 'none'})
  const member = w.access.stamp(w.view, via).requester
  assert.equal(await carded(w, seeded, {requester: member}), true)
  // What a provider drafts inside the owner's turn is a delegated run.
  await w.seedLaunch(seeded)
  const delegated = w.bridgeCall(seeded, {action: 'notes.draft.new', input: {title: 'Theirs'}, ask: asks.draft})
  assert.equal((await w.check(delegated)).raise?.class, 'save')
})

test('Stop, the end of the chat and taking it back end it at once', async () => {
  const {w, seeded} = await approved()
  const given = w.view.setting(NAME)
  const stop = await w.check(
    w.call({entry: 'stop', action: null, input: null, operation: seeded.operation, key: null, ask: null})
  )
  assert.deepEqual(
    stop.entries.filter(entry => entry.type === 'setting'),
    [{type: 'setting', name: NAME, value: null}]
  )
  await w.append(stop.entries.filter(entry => entry.type === 'setting'))
  const turn = await w.seedRun({review: true})
  assert.equal(await carded(w, turn), true)

  await w.set(NAME, given)
  assert.equal(await carded(w, turn), false)
  await w.append(chatApprovalsEnded(w.view))
  assert.equal(await carded(w, turn), true)

  await w.set(NAME, given)
  const text = JSON.stringify({deleted: w.clock.now(), gone: null})
  const mark = {id: 'chatmark_chat_1', author: ownerAuthor, text, bytes: text.length, sha: sha(Buffer.from(text))}
  await w.append([], [{table: 'texts', id: mark.id, value: mark}])
  assert.equal(await carded(w, turn), true)
})

test('it is refused for every action that needs proof of presence', async () => {
  const w = await gateWorld()
  const seeded = await w.seedRun({requester: w.agent})
  const call = draft(w, seeded)
  const answer = await w.admit(call, {step: 1})
  assert.equal(answer.raise.card.forChat, undefined)
  const handoff = await w.raise(call, answer, {step: 1})
  const pressed = await w.answer(handoff, {decision: 'save', choice: 'chat'})
  assert.deepEqual([pressed.ok, pressed.code, pressed.entries], [false, 'invalid_input', []])
  assert.equal(w.view.handoff(handoff.id).state, 'open')
  assert.equal(w.view.setting('chat_approval.chat_agent'), null)
})

test('one press covers the same action on the same computer in that chat, and nothing beside it', async () => {
  const w = await gateWorld({registry})
  w.catalogue.allows = () => true
  const app = (seeded, on = machine, more = {}) => ({
    ...w.stepCall(seeded, {
      action: 'devices.run.launch',
      input: {machine: on, action: 'launch', app: 'App ' + ++count},
      ...more
    }),
    origin: ['step', seeded.run, count, 'call_' + count, 0]
  })
  const seeded = await w.seedRun()
  const call = app(seeded)
  const answer = await w.admit(call, {step: 1})
  assert.equal(answer.raise.card.forChat, 'devices.run.launch')
  const pressed = await w.answer(await w.raise(call, answer, {step: 1}), {decision: 'approve', choice: 'chat'})
  assert.equal(pressed.ok, true, pressed.code)

  const next = app(seeded)
  const covered = await w.admit(next, {step: 2})
  assert.deepEqual([covered.needs, covered.admission.unasked], ['none', true], covered.code)
  const effect = await w.check({
    ...next,
    point: 'effect',
    channel: null,
    operation: covered.operation,
    origin: null,
    admission: null
  })
  assert.deepEqual([effect.ok, effect.needsApprover], [true, false], effect.code)

  await w.put('chat', 'chat_2')
  const pressNeeded = async call => (await w.check(call)).needs
  assert.equal(await pressNeeded(app(await w.seedRun({chat: 'chat_2'}))), 'press')
  assert.equal(await pressNeeded(app(seeded, other)), 'press')
  assert.equal(await pressNeeded(app(await w.seedRun({requester: w.schedule}))), 'press')
  assert.equal(await pressNeeded(app(seeded, machine, {review: true})), 'press')
})
