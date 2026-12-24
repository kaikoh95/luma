// Contract O: the run owner, shown over the shipped parts joined in one small world (tests/support/world.js).
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {limits} from '../../hub/engine-contract.js'
import {createEngine} from '../../hub/engine.js'
import {createWorld, ids, stepNode, resultNode, workflow} from '../support/world.js'

// ---- helpers

async function open(t, options) {
  const w = await createWorld(options)
  t.after(() => w.close())
  return w
}
const uuid = n => '7e570000-0000-4000-8000-' + String(n).padStart(12, '0')
const timer = {machine: ids.desk, action: 'timer', seconds: 60}
const file = {chat: ids.chat, name: 'a.txt', content: 'x'}
const change = (content = 'New text', revision = 1, note = ids.note) => ({note, base_revision: revision, content})
const dispatch = {machine: ids.desk, provider: 'claude', goal: 'Run the checks.'}
const noteText = (w, id = ids.note) => w.view.row('notes', id).body.text
const run = (w, r) => w.view.run(r.ids.run)
const stepsOf = (w, r) => w.view.steps(r.ids.run)
const states = steps => steps.map(step => step.state)
const handoff = (w, r) => w.view.handoff(r.waiting.handoff)
const stop = (w, r, by) => w.call('stop', {operation: r.ids.operation}, {by})
const pause = (w, r, by) => w.call('pause', {operation: r.ids.operation}, {by})
const carry = (w, r, by) => w.call('continue', {operation: r.ids.operation}, {by})
const reconcile = (w, r, by) => w.call('reconcile', {operation: r.ids.operation}, {by})
// Every write from here on, as the engine handed it to the store.
function writes(w) {
  const list = [],
    append = w.store.append
  w.store.append = batch => (list.push(batch), append(batch))
  return list
}
// What the store holds now, as a count of appends and flushes.
const counted = w => w.store.counts()
const since = (w, from) => {
  const now = w.store.counts()
  return {appends: now.appends - from.appends, flushes: now.flushes - from.flushes}
}
const types = (w, from = 0) =>
  w
    .entries()
    .slice(from)
    .map(entry => entry.type)
const runs = w => w.entries('run.opened')
const places = w => w.view.running(null).length
const connectionNow = w => w.view.connection('conn_agent')
const hold = (w, op) =>
  w.done(
    w.engine.change({
      requester: w.owner.requester,
      change: {op, id: 'conn_agent', by: op === 'suspend' ? 'account-link' : 'owner'}
    })
  )
// A connection's draft that nobody has saved yet, with its card.
const agentDraft = (w, content) => w.start('notes.draft.change', change(content), {by: w.agent})
const saveCard = w => w.view.waiting({}).find(card => card.class === 'save')
const draftOfCard = card => 'draft_' + card.operation.slice(3)
const saveOf = (w, card = saveCard(w), more = {}) =>
  w.start('notes.save', {draft: draftOfCard(card)}, {by: w.agent, ...more})
// The two model calls that load a tool and use it.
const load = id => ({use: [{name: 'look_up', input: {kind: 'tool', id}}]})
// Both draft actions share the tool notes_draft.
const toolOf = id =>
  id.startsWith('notes.draft') ? 'notes_draft' : id.startsWith('devices.run') ? 'devices_run' : id.replaceAll('.', '_')
const uses = (id, input) => [load(id), {use: [{name: toolOf(id), input}]}]

// Presses a card for work that goes on: world.answer would move the clock until the machine's work ended.
async function press(w, asked) {
  const card = handoff(w, asked)
  const input = {handoff: card.id, digest: card.digest, decision: 'approve', choice: null, text: null, shown: []}
  const {channel, requester} = w.owner
  w.parts.contract.answer({channel, requester, input, signal: new AbortController().signal}).catch(() => {})
  await w.settle()
  return asked
}

// ---- start, typed commands and reads

const PARTS = [
  'journal',
  'access',
  'isolation',
  'registry',
  'operations',
  'limits',
  'activity',
  'gate',
  'handoffs',
  'cards',
  'context',
  'turns',
  'routes',
  'machine',
  'bridge',
  'scheduler',
  'control',
  'reconcile'
]

test('An engine that lacks a part does not start and names the missing part', async t => {
  const w = await open(t)
  for (const name of PARTS) {
    const parts = {...w.parts, [name]: undefined}
    assert.throws(() => createEngine({ports: {}, parts}), new RegExp('missing parts: ' + name + '$'))
  }
})

test('A typed command is a run of one step and calls no model', async t => {
  const w = await open(t)
  const done = await w.start('files.write', file)
  assert.equal(done.state, 'done')
  assert.equal(run(w, done).kind, 'command')
  assert.equal(done.steps.length, 1)
  assert.equal(w.models.calls.length, 0)
})

test('A typed read answers at once and opens no run', async t => {
  const w = await open(t)
  const got = await w.start('notes.read', {note: ids.note})
  assert.equal(got.state, 'done')
  assert.equal(got.data.length, 1)
  assert.equal(got.ids.run, null)
  assert.equal(runs(w).length, 0)
  assert.equal(w.models.calls.length, 0)
})

test('A typed read that needs a press runs only after that press', async t => {
  const w = await open(t, {reviews: {'notes.read': {connection: 'press', owner: 'none'}}})
  const asked = await w.start('notes.read', {note: ids.note}, {by: w.agent})
  assert.equal(asked.state, 'waiting')
  assert.equal(w.products.reads, 0)
  const got = await w.answer(asked)
  assert.equal(got.state, 'done')
  assert.equal(w.products.reads, 1)
})

test('A refused request opens no run and names the field at fault', async t => {
  const w = await open(t)
  const got = await w.start('devices.run.timer', {...timer, seconds: 0})
  assert.equal(got.problem, 'invalid_input')
  assert.equal(got.data[0].kind, 'field')
  assert.match(String(got.data[0].value), /seconds/)
  assert.equal(got.ids.run, null)
  assert.equal(runs(w).length, 0)
})

test('A request in words with no usable route is refused and leaves no run behind', async t => {
  const w = await open(t)
  for (const route of w.machines.record(ids.coordinator).providers) route.allowed = 'no'
  await w.machines.catalogue.refresh(ids.coordinator)
  const got = await w.ask('what is up')
  assert.ok(got.problem)
  assert.equal(got.ids.run, null)
  assert.equal(runs(w).length, 0)
  assert.equal(w.models.calls.length, 0)
})

test('A reasoning-only request makes two flushed writes, one before the call and one at the end', async t => {
  const w = await open(t, {lines: [{hold: true, text: 'Hi.'}]})
  const from = counted(w)
  const asking = w.ask('what is up')
  await w.settle()
  assert.equal(w.models.calls.length, 1)
  assert.equal(since(w, from).flushes, 1)
  w.models.release()
  assert.equal((await w.done(asking)).state, 'done')
  assert.equal(since(w, from).flushes, 2)
})

test('A request in words goes from the question to one stored answer with a receipt', async t => {
  const w = await open(t, {lines: [{text: 'All is well.'}]})
  const got = await w.ask('what is up')
  assert.equal(got.state, 'done')
  assert.deepEqual(
    got.data.map(item => item.kind),
    ['answer']
  )
  assert.equal(got.data[0].value.text ?? got.data[0].value, 'All is well.')
  const receipts = w.entries('effect.settled')
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].receipt.id, got.ids.receipt)
  assert.equal(receipts[0].receipt.action, 'luma.ask')
  assert.equal(receipts[0].receipt.outcome, 'done')
})

test('A read inside a turn makes one unflushed write and reserves nothing', async t => {
  const w = await open(t, {lines: [...uses('notes.read', {note: ids.note}), {text: 'Read.'}]})
  const written = writes(w)
  await w.ask('read the plan')
  const [read, ...more] = written.filter(batch => holds(batch, entry => entry.type === 'read'))
  assert.equal(more.length, 0)
  assert.equal(read.flush, false)
  assert.deepEqual(
    read.entries.map(entry => entry.type).filter(type => type !== 'activity'),
    ['step.opened', 'read']
  )
  assert.equal(w.entries('operation.reserved').length, 1)
  assert.equal(w.entries('limit.reserved').length, 1)
})

test('A finished command leaves one activity row that names its receipt', async t => {
  const w = await open(t)
  const done = await w.start('files.write', file)
  const rows = w.entries('activity')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].row.receipt, done.ids.receipt)
})

test('No change is made before its intent is flushed', async t => {
  const w = await open(t)
  await w.start('files.write', file)
  const records = w.store
    .bytes()
    .toString()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
  const change = records.find(record => record.changes.some(one => one.table === 'goals'))
  assert.ok(change.entries.some(entry => entry.type === 'effect.intended'))

  // For a command on another machine: a crash at the moment of the effect, which drops whatever was not flushed.
  w.machines.effect(() => new Promise(() => {}))
  const asked = await w.start('devices.run.timer', timer)
  w.answer(asked).catch(() => {})
  await w.settle()
  assert.equal(w.machines.effects.length, 1)
  await w.restart({recover: false})
  assert.ok(w.entries('effect.intended').some(entry => entry.operation === asked.ids.operation))
})

test('A draft is staged before its Save card is raised', async t => {
  const w = await open(t)
  const asked = await agentDraft(w)
  const list = types(w)
  assert.ok(list.indexOf('draft.staged') >= 0)
  assert.ok(list.indexOf('draft.staged') < list.indexOf('handoff.raised'))
  assert.equal(asked.state, 'done')
})

test('A draft and its Save take five flushed writes, six after a look first and seven for a connection', async t => {
  const w = await open(t)
  let from = counted(w)
  await w.start('notes.draft.change', change('One'))
  assert.equal(since(w, from).flushes, 5)

  from = counted(w)
  const looked = await w.start('notes.draft.change', change('Two', 2), {review: true})
  await w.answer(looked, 'save')
  assert.equal(since(w, from).flushes, 6)

  from = counted(w)
  await w.start('notes.draft.change', change('Three', 3), {by: w.agent})
  const card = saveCard(w)
  await saveOf(w, card)
  await w.answer(card.id, 'save')
  assert.equal(since(w, from).flushes, 7)
})

// ---- drafts and their Save

const revision = (w, id = ids.note) => w.view.row('notes', id).revision
// A closed draft keeps its record and says how it closed; its row is gone.
const draftIn = (w, card) => w.view.draft(draftOfCard(card))
const stateOf = (w, r) => ({run: run(w, r).state, steps: states(stepsOf(w, r))})
const reviewed = (w, content = 'New text') => w.start('notes.draft.change', change(content), {review: true})

test("An owner's change without a review is saved at once and offers undo", async t => {
  const w = await open(t)
  const got = await w.start('notes.draft.change', change())
  assert.equal(got.state, 'done')
  assert.equal(noteText(w), 'New text')
  assert.equal(w.view.waiting({}).length, 0)
  assert.equal(got.next.who, 'owner')
  assert.match(got.next.say, /undo/)
})

test('An owner who asked to look first gets a Save card, and Save changes the note once', async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  assert.equal(asked.state, 'waiting')
  assert.equal(asked.waiting.for, 'save')
  assert.equal(revision(w), 1)
  const saved = await w.answer(asked, 'save')
  assert.equal(saved.state, 'done')
  assert.equal(noteText(w), 'New text')
  assert.equal(revision(w), 2)
  await w.answer(asked, 'save')
  assert.equal(revision(w), 2)
})

test("The wish to look first holds for every draft of that run, a provider's drafts too", async t => {
  const w = await open(t)
  w.machines.script({
    events: [
      {type: 'tool', tool: 'notes_draft', input: {...change('First'), key: uuid(1)}},
      {type: 'tool', tool: 'notes_draft', input: {...change('Second', 1, ids.other), key: uuid(2)}}
    ]
  })
  const asked = await w.start('tasks.run', dispatch, {review: true, wait: 0})
  await w.answer(asked)
  await w.settle()
  assert.equal(w.view.waiting({}).filter(card => card.class === 'save').length, 2)
  assert.equal(revision(w), 1)
  assert.equal(revision(w, ids.other), 1)
})

test("A connection's draft always waits for the owner's Save", async t => {
  const w = await open(t)
  const got = await w.start('notes.draft.change', change(), {by: w.agent, review: false})
  assert.equal(got.state, 'done')
  assert.equal(saveCard(w).answerers, 'owner')
  assert.equal(revision(w), 1)
})

test('A draft whose Save is refused before it begins is kept and gets a Save card', async t => {
  const w = await open(t)
  const precheck = w.products.precheck
  w.products.precheck = (view, request) =>
    request.row.id === 'notes.save' ? {ok: false, code: 'stale_revision', place: 'note'} : precheck(view, request)
  const got = await w.start('notes.draft.change', change())
  assert.equal(revision(w), 1)
  const card = saveCard(w)
  assert.ok(card)
  assert.ok(draftIn(w, card))
  assert.equal(stepsOf(w, got)[1].state, 'blocked')
})

test('Discard closes the draft and denies the save that waited on it', async t => {
  const w = await open(t)
  await agentDraft(w)
  const card = saveCard(w)
  const asked = await saveOf(w, card)
  assert.equal(asked.state, 'waiting')
  await w.answer(card.id, 'discard')
  assert.equal(draftIn(w, card).closed, 'discarded')
  assert.equal(w.view.row('drafts', draftOfCard(card)) ?? null, null)
  assert.equal(revision(w), 1)
  assert.deepEqual(stateOf(w, asked), {run: 'denied', steps: ['denied']})
})

test('Save on one of two drafts moves only the step that waits on that card', async t => {
  const w = await open(t)
  await agentDraft(w, 'First')
  const first = saveCard(w)
  await w.start('notes.draft.change', change('Second', 1, ids.other), {by: w.agent})
  const second = w.view.waiting({}).find(card => card.class === 'save' && card.id !== first.id)
  const one = await saveOf(w, first)
  const two = await saveOf(w, second)
  await w.answer(first.id, 'save')
  assert.equal(run(w, one).state, 'done')
  assert.equal(run(w, two).state, 'waiting')
  assert.equal(noteText(w), 'First')
  assert.equal(revision(w, ids.other), 1)
})

test('A Save sent twice changes the note once and returns the first receipt', async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  const once = await w.answer(asked, 'save')
  const again = await w.answer(asked, 'save')
  assert.equal(revision(w), 2)
  assert.equal(again.ids.receipt, once.ids.receipt)
})

test('A Save completes the waiting save request of an active connection', async t => {
  const w = await open(t)
  await agentDraft(w)
  const card = saveCard(w)
  const asked = await saveOf(w, card, {key: uuid(3)})
  assert.equal(asked.state, 'waiting')
  await w.answer(card.id, 'save')
  const got = await saveOf(w, card, {key: uuid(3)})
  assert.equal(got.state, 'done')
  assert.equal(got.ids.run, asked.ids.run)
  assert.equal(noteText(w), 'New text')
})

test("A Save of a paused connection's draft goes through as the owner's and blocks that connection's request", async t => {
  const w = await open(t)
  await agentDraft(w)
  const card = saveCard(w)
  const asked = await saveOf(w, card)
  await hold(w, 'pause')
  await w.answer(card.id, 'save')
  assert.equal(noteText(w), 'New text')
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(stepsOf(w, asked)[0].reason, 'paused')
  const commit = w.entries('effect.intended').at(-1)
  assert.equal(commit.requester.origin, 'none')
})

test("A Save of a connection's draft that nobody asked to save makes a run of the owner", async t => {
  const w = await open(t)
  const drafted = await agentDraft(w)
  const got = await w.answer(saveCard(w).id, 'save')
  assert.notEqual(got.ids.run, drafted.ids.run)
  assert.equal(run(w, got).parent, drafted.ids.run)
  assert.equal(run(w, got).requester.origin, 'none')
  assert.equal(noteText(w), 'New text')
})

// The note is found changed at the moment of the effect, once.
function refuseFirstSave(w) {
  const change = w.products.change
  let refused = false
  w.products.change = (view, request) => {
    if (request.command.action !== 'notes.save' || refused) return change(view, request)
    refused = true
    return {ok: false, code: 'stale_revision'}
  }
}

test('A Save whose note has moved is blocked and the draft gets its card back', async t => {
  const w = await open(t)
  refuseFirstSave(w)
  const asked = await reviewed(w)
  const got = await w.answer(asked, 'save')
  assert.equal(got.state, 'blocked')
  assert.equal(got.problem, 'stale_revision')
  assert.equal(revision(w), 1)
  const card = saveCard(w)
  assert.notEqual(card.id, asked.waiting.handoff)
  assert.ok(draftIn(w, card))
})

test('A second Save after a refused one goes on in the same run', async t => {
  const w = await open(t)
  refuseFirstSave(w)
  const asked = await reviewed(w)
  await w.answer(asked, 'save')
  const got = await w.answer(saveCard(w).id, 'save')
  assert.equal(got.state, 'done')
  assert.equal(got.ids.run, asked.ids.run)
  assert.equal(runs(w).length, 1)
  assert.equal(revision(w), 2)
})

test("A stop between the press of Save and the change discards the owner's draft and changes no note", async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  const card = handoff(w, asked)
  const press = w.answer(asked, 'save')
  const stopping = stop(w, asked)
  await w.done(Promise.all([press, stopping]))
  assert.equal(w.entries('handoff.answered').length, 1)
  assert.equal(revision(w), 1)
  assert.equal(draftIn(w, {operation: card.operation}).closed, 'discarded')
  assert.equal(run(w, asked).state, 'stopped')
})

test("A stop between the press of Save and the change gives a connection's draft its card back", async t => {
  const w = await open(t)
  await agentDraft(w)
  const card = saveCard(w)
  const asked = await saveOf(w, card)
  const press = w.answer(card.id, 'save')
  const stopping = stop(w, asked, w.owner)
  await w.done(Promise.all([press, stopping]))
  assert.equal(revision(w), 1)
  assert.equal(run(w, asked).state, 'stopped')
  const back = saveCard(w)
  assert.ok(back && back.id !== card.id)
  assert.ok(draftIn(w, back))
})

// ---- presses

const agentTask = (w, more) => w.start('tasks.run', dispatch, {by: w.agent, wait: 0, ...more})

test('A declined start card denies the run and gives its place back', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  assert.equal(asked.state, 'waiting')
  const got = await w.answer(asked, 'decline')
  assert.equal(got.state, 'denied')
  assert.equal(places(w), 0)
  assert.equal(w.machines.launches.length, 0)
})

test('A press on a card whose context has moved runs nothing and replaces the card', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  w.machines.record(ids.desk).providers[0].revision = 'r2'
  await w.machines.catalogue.refresh(ids.desk)
  const got = await w.answer(asked)
  assert.equal(got.problem, 'card_changed')
  assert.equal(w.view.handoff(asked.waiting.handoff).state, 'replaced')
  const [card, ...more] = w.view.waiting({})
  assert.equal(more.length, 0)
  assert.notEqual(card.id, asked.waiting.handoff)
  assert.equal(run(w, asked).state, 'waiting')
  assert.equal(w.machines.launches.length, 0)
})

test('A press that finds both run places taken is not recorded and can be given again', async t => {
  const w = await open(t)
  const card = await agentTask(w)
  const mine = []
  for (const goal of ['One', 'Two']) {
    mine.push(await press(w, await w.start('tasks.run', {...dispatch, goal}, {by: w.agent, wait: 0})))
  }
  assert.equal(places(w), 2)
  const refused = await w.answer(card)
  assert.equal(refused.problem, 'limit_reached')
  assert.equal(w.view.handoff(card.waiting.handoff).state, 'open')
  await stop(w, mine[0])
  await w.clock.advance(5000)
  await w.settle()
  assert.equal(places(w), 1)
  await press(w, card)
  assert.equal(w.view.handoff(card.waiting.handoff).state, 'answered')
  assert.equal(w.machines.launches.length, 3)
})

test('A run that is refused after its press ends blocked and gives its place back', async t => {
  const parts = {machine: real => ({...real, prepare: () => ({ok: false, code: 'target_not_granted'})})}
  const w = await open(t, {parts})
  const asked = await agentTask(w)
  const got = await w.answer(asked)
  assert.equal(got.state, 'blocked')
  assert.equal(places(w), 0)
  assert.equal(w.machines.launches.length, 0)
})

const fits = (w, more) => w.start('diagrams.query', {note: ids.note, query: 'find'}, more)

test('A read that two items fit waits for a choice and answers with the chosen one', async t => {
  const w = await open(t)
  const asked = await fits(w)
  assert.equal(asked.state, 'waiting')
  assert.equal(handoff(w, asked).control, 'choose')
  const got = await w.answer(asked, 'choose', {choice: 'fits-second'})
  assert.equal(got.state, 'done')
  assert.equal(w.models.calls.length, 0)
  assert.match(JSON.stringify(got.data), /fits-second/)
})

test('A choice that is no longer needed is withdrawn and the read goes on', async t => {
  const w = await open(t)
  const asked = await fits(w)
  const card = handoff(w, asked)
  w.products.scripted.precheck = () => ({ok: true})
  const got = await w.answer(asked, 'choose', {choice: 'fits-first'})
  assert.equal(w.view.handoff(card.id).state, 'replaced')
  assert.equal(got.state, 'done')
})

// ---- expiry

test('A card that runs out blocks its run with expired and gives its place back', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  await w.clock.advance(limits.cardMs + 10)
  await w.settle()
  assert.equal(w.view.handoff(asked.waiting.handoff).state, 'expired')
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(stepsOf(w, asked)[0].reason, 'expired')
  assert.equal(places(w), 0)
})

test('A draft whose card runs out is closed as expired', async t => {
  const w = await open(t)
  await agentDraft(w)
  const card = saveCard(w)
  await w.clock.advance(card.expires - w.clock.now() + 10)
  await w.settle()
  assert.equal(draftIn(w, card).closed, 'expired')
})

test('An expiry that could not be stored is tried again after one second', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  w.store.fault({when: 'before'})
  await w.clock.advance(limits.cardMs + 10)
  await w.settle()
  assert.equal(w.view.handoff(asked.waiting.handoff).state, 'open')
  await w.clock.advance(1000)
  await w.settle()
  assert.equal(w.view.handoff(asked.waiting.handoff).state, 'expired')
})

// ---- writes that fail

test('A lost save reply is read back from the changed note and not saved again', async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  w.store.fault({when: 'after-flush', holds: 'notes'})
  const got = await w.answer(asked, 'save')
  assert.equal(got.state, 'done')
  assert.equal(revision(w), 2)
  assert.equal(w.entries('effect.intended').filter(e => e.approver).length, 1)
})

test('A save whose write fails and left no row is blocked with busy and can be saved again', async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  w.store.fault({when: 'before', holds: 'notes'})
  const got = await w.answer(asked, 'save')
  assert.equal(got.problem, 'busy')
  assert.equal(revision(w), 1)
  const again = await w.answer(saveCard(w).id, 'save')
  assert.equal(again.state, 'done')
  assert.equal(revision(w), 2)
})

test('A failed write before anything was sent blocks the step with busy', async t => {
  const w = await open(t)
  const asked = await w.start('devices.run.timer', timer)
  w.store.fault({at: 2, when: 'before'})
  const got = await w.answer(asked)
  assert.equal(got.state, 'blocked')
  assert.equal(got.problem, 'busy')
  assert.equal(w.machines.effects.length, 0)
})

test('The last write of a turn is made once more when the store did not take it', async t => {
  const w = await open(t, {lines: [{hold: true, text: 'Hi.'}]})
  const asking = w.ask('what is up')
  await w.settle()
  w.store.fault({when: 'before'})
  w.models.release()
  const got = await w.done(asking)
  assert.equal(got.state, 'done')
  assert.equal(w.models.calls.length, 1)
  assert.equal(w.entries('effect.settled').length, 1)
})

test('A result is withheld from a connection that was ended while its command ran', async t => {
  const w = await open(t, {reviews: {'devices.run.timer': {connection: 'none', owner: 'today'}}})
  let release
  w.machines.effect(() => new Promise(resolve => (release = resolve)))
  const asked = w.start('devices.run.timer', timer, {by: w.agent, wait: 60})
  await w.settle()
  assert.equal(w.machines.effects.length, 1)
  await hold(w, 'end')
  release({outcome: 'done', proof: 'accepted_by_os'})
  const got = await w.done(asked)
  assert.equal(got.problem, 'ended')
  assert.equal(got.ids.receipt, null)
  assert.deepEqual(got.data, [])
})

test('The same key returns the same receipt after the coordinator has changed', async t => {
  const w = await open(t)
  const once = await w.start('files.write', file, {key: uuid(20)})
  w.authority.raise()
  const again = await w.start('files.write', file, {key: uuid(20)})
  assert.equal(again.state, 'done')
  assert.equal(again.ids.receipt, once.ids.receipt)
  assert.equal(w.entries('effect.settled').length, 1)
})

const device = w => {
  const channel = {
    via: 'device',
    account: {id: ids.account, standing: 'owner'},
    constellation: ids.constellation,
    workspace: ids.workspace,
    machine: '7e570000-0000-4000-8000-0000000000ff',
    proof: 'os-prompt'
  }
  return {
    channel,
    get requester() {
      return w.parts.stamp(channel).requester
    }
  }
}

test("A paired device that repeats a Save of the owner's open draft hears waiting with the card", async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  const card = saveCard(w)
  const got = await w.start('notes.save', {draft: draftOfCard(card)}, {by: device(w)})
  assert.equal(got.state, 'waiting')
  assert.equal(got.waiting.handoff, asked.waiting.handoff)
  assert.equal(revision(w), 1)
})

// ---- holds on a connection

test('Pausing a connection closes its cards and blocks the runs that waited on them', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  await hold(w, 'pause')
  assert.equal(w.view.handoff(asked.waiting.handoff).state, 'withdrawn')
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(stepsOf(w, asked)[0].reason, 'paused')
})

const agentAsk = (w, more) =>
  w.start('luma.ask', {text: 'what is up', local_only: true}, {by: w.agent, wait: 0, ...more})

test('Pausing a connection ends the signal of its running turn, which ends blocked with paused', async t => {
  const w = await open(t, {lines: [{hold: true, text: 'Hi.'}]})
  const asked = await agentAsk(w)
  assert.equal(run(w, asked).state, 'running')
  await hold(w, 'pause')
  await w.settle()
  assert.equal(w.models.calls[0].aborted, true)
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(stepsOf(w, asked)[0].reason, 'paused')
})

const changeConnections = (w, more) => w.done(w.engine.change({requester: w.owner.requester, ...more}))

test('A refused change of a connection writes nothing', async t => {
  const w = await open(t)
  const from = counted(w)
  const got = await changeConnections(w, {change: {op: 'pause', id: 'conn_none', by: 'owner'}, setting: false})
  assert.equal(got.ok, false)
  assert.equal(counted(w).appends, from.appends)
})

test('A change of a connection and its setting are written together', async t => {
  const w = await open(t)
  const from = counted(w)
  const length = w.entries().length
  await changeConnections(w, {change: {op: 'pause', id: 'conn_agent', by: 'owner'}, setting: false})
  assert.equal(since(w, from).appends, 1)
  assert.equal(since(w, from).flushes, 1)
  const written = types(w, length)
  assert.ok(written.includes('connection') && written.includes('setting'))
})

test('A setting of the connections can be changed without a change of any connection', async t => {
  const w = await open(t)
  const length = w.entries().length
  const got = await changeConnections(w, {change: null, setting: false})
  assert.equal(got.ok, true)
  assert.equal(got.connection, null)
  assert.deepEqual(types(w, length), ['setting'])
  assert.equal(w.entries('setting').at(-1).value, false)
})

const revocation = {id: 'rev_1', connection: 'conn_agent', to: 'ended', reason: 'owner', at: 1}
const applying = (w, more) => w.done(w.engine.applying({requester: w.owner.requester, ...more}))

// A connection with a card open and a provider running, whose bridge is open.
async function agentAtWork(w) {
  const asked = await agentTask(w)
  const working = await press(w, await w.start('tasks.run', {...dispatch, goal: 'Lint.'}, {by: w.agent, wait: 0}))
  const [launched] = w.machines.launches
  const channel = {via: 'bridge', capability: launched.capability, peer: launched.peer}
  return {asked, working, channel}
}
const bridgeRead = (w, channel, key = uuid(31)) =>
  w.done(w.tool(channel, {tool: 'notes_read', input: {note: ids.note, key}}))

test("A pending revocation that is applied ends the connection's cards and bridges at once", async t => {
  const w = await open(t)
  const {asked, channel} = await agentAtWork(w)
  w.authority.revoke(revocation)
  await applying(w)
  assert.equal(w.view.handoff(asked.waiting.handoff).state, 'withdrawn')
  assert.equal(connectionNow(w).base, 'ended')
  assert.equal((await bridgeRead(w, channel)).code, 'not_connected')
})

test('Applying revocations when none is pending writes nothing', async t => {
  const w = await open(t)
  const from = counted(w)
  await applying(w)
  assert.equal(counted(w).appends, from.appends)
})

test('A removal that is added in the same write as the check for revocations counts at once', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  const given = await applying(w, {
    first: () => {
      w.authority.revoke(revocation)
      return 'added'
    }
  })
  assert.equal(given, 'added')
  assert.equal(connectionNow(w).base, 'ended')
  assert.equal(w.view.handoff(asked.waiting.handoff).state, 'withdrawn')
})

test("A connection's continue lifts a pause that it set itself", async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  await changeConnections(w, {change: {op: 'pause', id: 'conn_agent', by: 'connection'}})
  assert.equal(w.parts.access.stateOf(w.view, 'conn_agent').state, 'paused')
  await carry(w, asked, w.agent)
  assert.equal(w.parts.access.stateOf(w.view, 'conn_agent').state, 'active')
})

test('A steer that is taken writes one activity row, and the same steer again writes none', async t => {
  const w = await open(t)
  const working = await w.start('tasks.run', dispatch, {wait: 0})
  const before = w.entries('activity').length
  const steer = () => w.call('steer', {operation: working.ids.operation, text: 'Also lint.', key: uuid(40)})
  await steer()
  await steer()
  const rows = w.entries('activity').slice(before)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].row.action, 'luma.steer')
})

// ---- pause, stop, withdraw, a new coordinator, close

const handOver = {use: [{name: 'hand_over', input: {machine: ids.desk, provider: 'claude', goal: 'Run the checks.'}}]}
const words = (w, more) => w.start('luma.ask', {text: 'do the thing'}, {wait: 0, ...more})
const turnSettles = async (w, ms = 1000) => {
  await w.settle()
  await w.clock.advance(ms)
  await w.settle()
}
const release = async w => {
  w.models.release()
  await turnSettles(w)
}

test('A run paused between two steps does not start the next one', async t => {
  const w = await open(t, {lines: [{hold: true, ...handOver}]})
  const asked = await words(w)
  await pause(w, asked)
  await release(w)
  assert.equal(w.machines.launches.length, 0)
  assert.equal(w.entries('step.opened').length, 1)
  assert.equal(run(w, asked).state, 'blocked')
})

test('A paused run keeps its place and goes on after continue', async t => {
  const w = await open(t, {lines: [{hold: true, ...load('notes.read')}, {text: 'Done.'}]})
  const asked = await w.start('luma.ask', {text: 'what is up', local_only: true}, {by: w.agent, wait: 0})
  await pause(w, asked)
  await release(w)
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(places(w), 1)
  await carry(w, asked)
  await turnSettles(w)
  assert.equal(run(w, asked).state, 'done')
  assert.equal(places(w), 0)
})

test('A turn whose Save is pressed while it is paused saves nothing until continue', async t => {
  const w = await open(t, {lines: [...uses('notes.draft.change', change()), {text: 'Saved.'}]})
  const asked = await words(w, {review: true})
  await turnSettles(w)
  await pause(w, asked)
  await w.answer(saveCard(w).id, 'save')
  await turnSettles(w)
  assert.equal(revision(w), 1)
  await carry(w, asked)
  await turnSettles(w)
  assert.equal(revision(w), 2)
})

test('A paused run whose dispatch ends blocked shows that reason and gives its place back', async t => {
  const w = await open(t)
  w.machines.script({events: [{type: 'prompt', prompt: 'p1', text: 'Go on?', choices: [], expiresIn: 60000}]})
  const asked = await press(w, await agentTask(w))
  await turnSettles(w)
  await pause(w, asked)
  const card = w.view.waiting({}).find(one => one.class === 'provider-prompt')
  await w.answer(card.id, 'decline')
  await turnSettles(w)
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(run(w, asked).reason, 'declined')
  assert.equal(places(w), 0)
})

test('A stop of a waiting run closes its card and ends it as stopped', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  await stop(w, asked)
  assert.notEqual(w.view.handoff(asked.waiting.handoff).state, 'open')
  assert.equal(run(w, asked).state, 'stopped')
})

test("A stop of the owner's run also closes its unsaved draft", async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  const card = saveCard(w)
  await stop(w, asked)
  assert.equal(draftIn(w, card).closed, 'discarded')
  assert.equal(w.view.handoff(card.id).state === 'open', false)
  assert.equal(run(w, asked).state, 'stopped')
})

test("A stop of a connection's run leaves its draft with a card that can still be saved", async t => {
  const w = await open(t)
  await agentDraft(w)
  const card = saveCard(w)
  const asked = await saveOf(w, card)
  await stop(w, asked, w.owner)
  assert.equal(run(w, asked).state, 'stopped')
  assert.equal(draftIn(w, card).closed ?? null, null)
  const left = saveCard(w)
  assert.ok(left)
  await w.answer(left.id, 'save')
  assert.equal(noteText(w), 'New text')
})

test('A stop of a paused run ends it as stopped in one write', async t => {
  const w = await open(t, {lines: [{hold: true, ...load('notes.read')}]})
  const asked = await words(w)
  await pause(w, asked)
  await release(w)
  assert.equal(run(w, asked).state, 'blocked')
  const written = writes(w)
  await stop(w, asked)
  const [only, ...more] = written.filter(batch => batch.flush)
  assert.equal(more.length, 0)
  assert.ok(holds(only, entry => entry.type === 'stop.asked'))
  assert.ok(holds(only, entry => entry.type === 'state' && entry.of === 'run' && entry.to === 'stopped'))
  assert.equal(run(w, asked).state, 'stopped')
})

test('A stop that arrives after the change keeps the change and the time of both', async t => {
  const w = await open(t)
  let finish
  w.machines.effect(() => new Promise(resolve => (finish = resolve)))
  const asked = await w.start('devices.run.timer', timer)
  const press = w.answer(asked)
  await w.settle()
  await w.clock.advance(500)
  await stop(w, asked)
  await w.clock.advance(500)
  finish({outcome: 'done', proof: 'accepted_by_os'})
  await w.done(press)
  await turnSettles(w)
  const {receipt} = w.entries('effect.settled').at(-1)
  assert.equal(receipt.outcome, 'done')
  assert.equal(stepsOf(w, asked)[0].state, 'done')
  assert.ok(run(w, asked).stop.at < receipt.at)
})

test('A stop while a provider waits for an answer closes that card and the provider is told to stop', async t => {
  const w = await open(t)
  w.machines.script({events: [{type: 'prompt', prompt: 'p1', text: 'Go on?', choices: [], expiresIn: 60000}]})
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await turnSettles(w)
  const card = w.view.waiting({}).find(one => one.class === 'provider-prompt')
  await stop(w, asked)
  await turnSettles(w)
  assert.equal(w.view.handoff(card.id).state === 'open', false)
  assert.equal(w.machines.launches[0].stops, 1)
  assert.equal(run(w, asked).state, 'stopped')
})

test("An owner's stop is written ahead of every waiting write", async t => {
  const w = await open(t)
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  const length = w.entries().length
  const usual = [1, 2, 3].map(n => w.start('notes.draft.new', {title: 'T' + n, content: 'x'}, {by: w.agent}))
  const stopping = stop(w, asked)
  await w.done(Promise.all([...usual, stopping]))
  const after = w.entries().slice(length)
  const stopAt = after.findIndex(e => e.type === 'stop.asked')
  const opened = after.flatMap((e, i) => (e.type === 'run.opened' ? [i] : []))
  // Only the one write that had begun may stand before the stop.
  assert.ok(opened.length >= 2 && stopAt >= 0 && stopAt < opened[1], String([stopAt, opened]))
})

test('A stop that could not be stored ends no running work', async t => {
  const w = await open(t)
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  w.store.fault({when: 'before'})
  await stop(w, asked).catch(() => {})
  await turnSettles(w)
  assert.equal(w.entries('stop.asked').length, 0)
  assert.equal(w.machines.launches[0].stops, 0)
  assert.equal(run(w, asked).state, 'running')
})

test('A withdrawn request closes its card, ends as stopped and gives its place back', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  await w.call('withdraw', {operation: asked.ids.operation}, {by: w.agent})
  assert.equal(w.view.handoff(asked.waiting.handoff).state === 'open', false)
  assert.equal(run(w, asked).state, 'stopped')
  assert.equal(places(w), 0)
})

test('A change of coordinator ends the work of older runs and closes their way back into Luma once', async t => {
  const w = await open(t, {lines: [{hold: true, text: 'Hi.'}]})
  const closes = []
  const close = w.parts.bridge.close
  w.parts.bridge.close = (...args) => {
    closes.push(args)
    return close.apply(w.parts.bridge, args)
  }
  await words(w)
  w.authority.raise()
  await w.start('files.write', file)
  await w.start('files.write', {...file, name: 'b.txt'})
  await w.settle()
  assert.equal(w.models.calls[0].aborted, true)
  assert.equal(closes.filter(([, how]) => how === 'epoch').length, 1)
})

test('A closed engine ends all work in hand and writes nothing more', async t => {
  const w = await open(t, {lines: [{hold: true, text: 'Hi.'}]})
  await words(w)
  w.engine.close()
  const from = counted(w)
  await release(w)
  await turnSettles(w, 120000)
  assert.equal(w.models.calls[0].aborted, true)
  assert.equal(counted(w).appends, from.appends)
})

// The RUN handle that the machine driver was given.
function handles() {
  const taken = []
  return {
    taken,
    parts: {
      machine: real => ({...real, dispatch: (handle, launch) => (taken.push(handle), real.dispatch(handle, launch))})
    }
  }
}
const opener = index => ({
  type: 'step.opened',
  index,
  action: 'notes.read',
  title: 'Read',
  required: false,
  machine: null,
  provider: null,
  inputRevision: null
})

test('After a stop the work of a run can store no further step', async t => {
  const h = handles()
  const w = await open(t, {parts: h.parts})
  w.machines.script({events: [], silent: true})
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await stop(w, asked)
  await assert.rejects(
    h.taken[0].record(() => ({entries: [opener(5)], changes: []})),
    {state: 'stopped'}
  )
  assert.equal(w.entries('step.opened').length, 1)
})

test("After a stop the end of a provider's work can still be stored", async t => {
  const h = handles()
  const w = await open(t, {parts: h.parts})
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await stop(w, asked)
  await turnSettles(w)
  assert.equal(w.entries('launch.settled').length, 1)
  assert.equal(run(w, asked).state, 'stopped')
})

test('What is stored after a stop to end the work may not change a note', async t => {
  const h = handles()
  const w = await open(t, {parts: h.parts})
  w.machines.script({events: [], silent: true})
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await stop(w, asked)
  const changes = [{table: 'notes', id: ids.note, value: {...w.view.row('notes', ids.note), body: {text: 'x'}}}]
  await assert.rejects(
    h.taken[0].record(() => ({entries: [], changes}), {claim: true}),
    /may not hold/
  )
  assert.equal(noteText(w), 'The release goes out after QA.')
})

test('A fault inside a run ends it as failed or unknown and never leaves it running', async t => {
  const parts = {
    machine: real => ({
      ...real,
      dispatch: async () => {
        throw new Error('synthetic')
      }
    })
  }
  const w = await open(t, {parts})
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await turnSettles(w)
  assert.ok(['failed', 'unknown'].includes(run(w, asked).state), run(w, asked).state)
})

// ---- turns and machine tasks

const report = (text = 'All done.', outcome = 'reported') => ({type: 'report', text, outcome, files: []})
const reports = (w, ...events) => w.machines.script({events: events.length ? events : [report()]})
const later = async w => turnSettles(w, 5000)
const ownStep = (w, r) => stepsOf(w, r)[0]
const dispatched = w => w.machines.sent('launch').length
const taskStep = (w, r) => stepsOf(w, r).find(step => step.action === 'tasks.run')

test('A turn that asks twice for the same task runs it once and hears that it was repeated', async t => {
  const w = await open(t, {
    lines: [...uses('notes.draft.change', change()), {use: [{name: 'notes_draft', input: change()}]}, {text: 'Ok.'}]
  })
  await w.ask('change the plan')
  assert.equal(w.entries('draft.staged').length, 1)
  assert.equal(revision(w), 2)
  assert.match(
    w.models.calls
      .at(-1)
      .parts.map(part => part.text)
      .join(),
    /already asked for/
  )
})

test('After a pressed step of a turn is done the turn ends with no further model call', async t => {
  const w = await open(t, {lines: [...uses('notes.draft.change', change())]})
  const asked = await w.start('luma.ask', {text: 'change the plan'}, {review: true})
  await later(w)
  assert.equal(w.models.calls.length, 2)
  await w.answer(saveCard(w).id, 'save')
  await later(w)
  assert.equal(w.models.calls.length, 2)
  assert.equal(run(w, asked).state, 'done')
  assert.equal(revision(w), 2)
})

test('A step that was blocked before it began no longer counts once the same was asked again', async t => {
  let w
  w = await open(t, {
    lines: [
      ...uses('tasks.run', dispatch),
      () => {
        w.machines.away(ids.desk, false)
        return {use: [{name: 'tasks_run', input: dispatch}]}
      },
      {text: 'Done.'}
    ]
  })
  reports(w)
  w.machines.away(ids.desk)
  const asked = await w.ask('do the thing')
  await later(w)
  assert.deepEqual(states(stepsOf(w, asked)).slice(1), ['unavailable', 'reported'])
  assert.equal(run(w, asked).state, 'reported')
})

test('A machine task is launched once and ends as reported, never as done', async t => {
  const w = await open(t)
  reports(w)
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await later(w)
  assert.equal(dispatched(w), 1)
  assert.equal(run(w, asked).state, 'reported')
  assert.equal(taskStep(w, asked).state, 'reported')
  assert.equal(
    w.entries('state').some(entry => entry.to === 'done'),
    false
  )
})

test("A provider's claim that all is done leaves an open Save outstanding", async t => {
  const w = await open(t)
  reports(w, {type: 'tool', tool: 'notes_draft', input: {...change(), key: uuid(50)}}, report('Everything is saved.'))
  const asked = await w.answer(await w.start('tasks.run', dispatch, {review: true, wait: 0}))
  await later(w)
  assert.equal(w.entries('launch.settled').length, 1)
  assert.equal(run(w, asked).state, 'waiting')
  assert.equal(revision(w), 1)
})

test('After a press the launch keeps the route, effort and mode that the card showed', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  const {providers} = w.machines.record(ids.desk)
  const shown = handoff(w, asked).pinned.find(pin => pin.kind === 'route')
  // Another route of the same provider comes to stand first. A choice made now would take it.
  providers.unshift({...providers[0], id: 'route-new', model: 'model-new', effort: 'high'})
  await w.machines.catalogue.refresh(ids.desk)
  await w.answer(asked)
  const [{body}] = w.machines.sent('launch')
  const {model, effort, mode, routeRevision} = body.launch
  assert.deepEqual([model, effort, mode, routeRevision], ['model-claude', null, 'default', shown.revision])
})

test('A launch whose route changed is checked once more and then blocked with stale_revision', async t => {
  let w
  let prepared = 0
  const parts = {
    machine: real => ({
      ...real,
      prepare(view, request) {
        // The route moves between the press and the first check.
        if (prepared++ === 0) {
          w.machines.record(ids.desk).providers[0].revision = 'r2'
          w.machines.catalogue.refresh(ids.desk)
        }
        return real.prepare(view, request)
      }
    })
  }
  w = await open(t, {parts})
  const asked = await w.answer(await agentTask(w))
  await later(w)
  assert.equal(prepared, 2)
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(taskStep(w, asked).reason, 'stale_revision')
  assert.equal(w.machines.launches.length, 0)
})

test("The owner's continue of a blocked dispatch starts the next attempt with a new reservation", async t => {
  const w = await open(t)
  // The machine holds a newer route than the catalogue shows, so it refuses the first launch.
  w.machines.record(ids.desk).providers[0].revision = 'r2'
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await later(w)
  assert.equal(run(w, asked).state, 'blocked')
  await w.machines.catalogue.refresh(ids.desk)
  const reserved = w.entries('limit.reserved').length
  await carry(w, asked)
  await later(w)
  assert.equal(w.entries('limit.reserved').length, reserved + 1)
  assert.deepEqual(
    w.entries('launch.intended').map(entry => entry.attempt),
    [1, 2]
  )
  assert.equal(w.machines.launches.length, 1)
})

test('A handed-over task that was blocked and then reported ends its turn as reported', async t => {
  const w = await open(t, {lines: [handOver]})
  w.machines.away(ids.desk)
  const asked = await w.ask('do the thing')
  assert.equal(ownStep(w, asked).state, 'unavailable')
  w.machines.away(ids.desk, false)
  reports(w)
  await carry(w, asked)
  await later(w)
  // The turn's own step goes with the dispatch and is settled as a hand-over: done, and the run shows reported.
  assert.equal(ownStep(w, asked).state, 'done')
  assert.equal(run(w, asked).state, 'reported')
  assert.equal(w.models.calls.length, 1)
})

test('One continue takes up a paused turn and starts no blocked dispatch of it', async t => {
  const w = await open(t, {
    lines: [...uses('tasks.run', dispatch), {hold: true, ...load('notes.read')}, {text: 'The machine was away.'}]
  })
  w.machines.away(ids.desk)
  const asked = await words(w)
  await later(w)
  await pause(w, asked)
  await release(w)
  assert.equal(taskStep(w, asked).state, 'unavailable')
  assert.equal(run(w, asked).state, 'blocked')
  w.machines.away(ids.desk, false)
  const sent = dispatched(w)
  await carry(w, asked)
  await later(w)
  assert.equal(w.models.calls.length, 4)
  assert.equal(dispatched(w), sent)
  assert.equal(taskStep(w, asked).state, 'unavailable')
})

// A command on the desk whose reply and lookup are lost, so that nobody knows how it went.
async function unknownCommand(w) {
  w.machines.fault('do', 'drop-reply')
  w.machines.fault('lookup', 'drop-reply')
  const asked = await w.answer(await w.start('devices.run.timer', timer))
  await later(w)
  return asked
}

test('A continue starts nothing while a step of the run is unknown', async t => {
  const w = await open(t)
  const asked = await unknownCommand(w)
  assert.equal(run(w, asked).state, 'unknown')
  const from = w.machines.sent().length
  await carry(w, asked)
  await later(w)
  assert.equal(w.machines.sent().length, from)
  assert.equal(run(w, asked).state, 'unknown')
})

// ---- commands on another machine

const commanded = async (w, {input = timer, action = 'devices.run.timer', by} = {}) => {
  const asked = await w.start(action, input, {by})
  return w.answer(asked)
}
const receiptOf = w => w.entries('effect.settled').at(-1).receipt
const messages = (w, op) => w.machines.sent(op).length

test("A command on another machine ends with the outcome of that machine's receipt", async t => {
  const w = await open(t)
  w.machines.effect(async () => ({outcome: 'failed', proof: 'exit_status'}))
  const got = await commanded(w)
  assert.equal(got.state, 'failed')
  assert.equal(receiptOf(w).outcome, 'failed')
})

test('A command for a tab goes to the machine that its input names', async t => {
  const w = await open(t)
  const input = {
    machine: ids.laptop,
    tab: 'tab-1',
    revision: 1,
    address: 'https://example.com/',
    goal: 'Look',
    steps: [{op: 'click', role: 'link', name: 'Next'}]
  }
  await commanded(w, {action: 'browser.act', input})
  assert.deepEqual(
    w.machines.sent('do').map(message => message.machine),
    [ids.laptop]
  )
})

test('A lost command reply is looked up on the same machine and the command is not sent again', async t => {
  const w = await open(t)
  w.machines.fault('do', 'drop-reply')
  const got = await commanded(w)
  await later(w)
  assert.equal(messages(w, 'do'), 1)
  assert.deepEqual(
    w.machines.sent('lookup').map(message => message.machine),
    [ids.desk]
  )
  assert.equal(run(w, got).state, 'done')
})

test('A command that never reached its machine is withdrawn and blocked with machine_offline', async t => {
  const w = await open(t)
  w.machines.fault('do', 'drop-request')
  const got = await commanded(w)
  await later(w)
  assert.equal(messages(w, 'withdraw'), 1)
  assert.equal(run(w, got).state, 'blocked')
  assert.equal(stepsOf(w, got)[0].reason, 'machine_offline')
  assert.equal(w.machines.effects.length, 0)
})

test("A command that its machine refuses is withdrawn and blocked with the machine's own code", async t => {
  const w = await open(t)
  w.machines.ready(() => 'target_not_granted')
  const got = await commanded(w)
  await later(w)
  assert.equal(got.state, 'blocked')
  assert.equal(got.problem, 'target_not_granted')
  assert.equal(w.entries('withdrawn').length, 1)
  assert.equal(w.machines.effects.length, 0)
})

test('A continue of a command that its machine refused sends nothing again', async t => {
  const w = await open(t)
  w.machines.ready(() => 'target_not_granted')
  const got = await commanded(w)
  w.machines.ready(() => null)
  await carry(w, got)
  await later(w)
  assert.equal(messages(w, 'do'), 1)
  assert.equal(w.machines.effects.length, 0)
})

// A command held at its effect. finish() lets the machine answer.
async function held(w, {by = w.owner} = {}) {
  let finish
  w.machines.effect(() => new Promise(resolve => (finish = resolve)))
  const asked = await w.start('devices.run.timer', timer, {by})
  await press(w, asked)
  return {
    asked,
    operation: asked.ids.operation,
    async finish(outcome = 'done') {
      finish({outcome, proof: 'accepted_by_os'})
      await later(w)
    }
  }
}
const ends = w => {
  const step = w.view.steps(w.entries('run.opened')[0].run)[0]
  return [step.state, step.reason ?? null]
}
const narrow = (w, scopes) => {
  const now = w.view.connection('conn_agent')
  return changeConnections(w, {change: {op: 'narrow', id: now.id, record: {...now, scopes}, by: 'owner'}})
}
const withoutDevices = w => w.view.connection('conn_agent').scopes.filter(one => one.scope !== 'devices:propose')

test('A command that ended by a stop shows stopped', async t => {
  const w = await open(t)
  const command = await held(w)
  await stop(w, command.asked)
  await command.finish('stopped')
  assert.deepEqual(ends(w), ['stopped', null])
  assert.equal(run(w, command.asked).state, 'stopped')
})

test('A command that its machine ended by itself shows stopped without a reason', async t => {
  const w = await open(t)
  const command = await held(w)
  await command.finish('stopped')
  assert.deepEqual(ends(w), ['stopped', null])
  assert.equal(w.entries('stop.asked').length, 0)
})

test('A command that ended because its connection ended shows blocked with ended', async t => {
  const w = await open(t)
  const command = await held(w, {by: w.agent})
  await hold(w, 'end')
  await command.finish('stopped')
  assert.deepEqual(ends(w), ['blocked', 'ended'])
})

test('A command that ended because its grant was narrowed shows blocked with the reason of that refusal', async t => {
  const w = await open(t)
  const command = await held(w, {by: w.agent})
  assert.equal((await narrow(w, withoutDevices(w))).ok, true)
  const refused = w.engine.may(command.operation)
  await command.finish('stopped')
  assert.equal(refused.state, 'blocked')
  assert.deepEqual(ends(w), ['blocked', refused.code])
})

test('A command that a change of coordinator ended shows unavailable with coordinator_offline', async t => {
  const w = await open(t)
  const command = await held(w)
  w.authority.raise()
  await command.finish('stopped')
  assert.deepEqual(ends(w), ['unavailable', 'coordinator_offline'])
})

test('An unknown command found stopped after a change of coordinator shows blocked with coordinator_offline', async t => {
  const w = await open(t)
  w.machines.effect(async () => ({outcome: 'stopped', proof: 'accepted_by_os'}))
  const asked = await unknownCommand(w)
  assert.equal(run(w, asked).state, 'unknown')
  w.authority.raise()
  await reconcile(w, asked)
  await later(w)
  assert.deepEqual(ends(w), ['blocked', 'coordinator_offline'])
})

// ---- may

test('A running command may go on', async t => {
  const w = await open(t)
  const command = await held(w)
  assert.deepEqual(w.engine.may(command.operation), {ok: true})
})

test('A command may go on while its run is paused', async t => {
  const w = await open(t)
  const command = await held(w)
  await pause(w, command.asked)
  assert.deepEqual(w.engine.may(command.operation), {ok: true})
})

test('A command of a stopped run may not go on', async t => {
  const w = await open(t)
  const command = await held(w)
  await stop(w, command.asked)
  assert.deepEqual(w.engine.may(command.operation), {ok: false, state: 'stopped', code: null})
})

test('A command may not go on once its connection is paused, suspended or ended', async t => {
  // A suspension has the code of a pause, but for one by a sign-out.
  for (const [op, state, code] of [
    ['pause', 'paused', 'paused'],
    ['suspend', 'suspended', 'paused'],
    ['end', 'ended', 'ended']
  ]) {
    const w = await open(t)
    const command = await held(w, {by: w.agent})
    await hold(w, op)
    assert.equal(w.parts.access.stateOf(w.view, 'conn_agent').state, state)
    assert.deepEqual(w.engine.may(command.operation), {ok: false, state: 'blocked', code})
  }
})

test('A command may not go on when a revocation is still pending', async t => {
  const w = await open(t)
  const command = await held(w, {by: w.agent})
  w.authority.revoke(revocation)
  assert.deepEqual(w.engine.may(command.operation), {ok: false, state: 'blocked', code: 'ended'})
})

test('A command from before a change of coordinator may not go on', async t => {
  const w = await open(t)
  const command = await held(w)
  w.authority.raise()
  assert.deepEqual(w.engine.may(command.operation), {ok: false, state: 'unavailable', code: 'coordinator_offline'})
})

test('A command may not go on once the grant has lost its machine or action', async t => {
  for (const without of [
    withoutDevices,
    w =>
      w.view
        .connection('conn_agent')
        .scopes.map(one => (one.scope === 'devices:propose' ? {...one, targets: [ids.laptop]} : one))
  ]) {
    const w = await open(t)
    const command = await held(w, {by: w.agent})
    assert.equal((await narrow(w, without(w))).ok, true)
    const got = w.engine.may(command.operation)
    assert.equal(got.ok, false)
    assert.equal(got.state, 'blocked')
  }
})

test('An unknown or settled command may not go on', async t => {
  const w = await open(t)
  const none = {ok: false, state: 'blocked', code: 'not_found'}
  assert.deepEqual(w.engine.may('op_none'), none)
  const got = await commanded(w)
  assert.deepEqual(w.engine.may(got.ids.operation), none)
})

test('No command may go on after the engine is closed', async t => {
  const w = await open(t)
  const command = await held(w)
  w.engine.close()
  assert.deepEqual(w.engine.may(command.operation), {ok: false, state: 'unavailable', code: 'coordinator_offline'})
})

test('Asking whether a command may go on writes nothing', async t => {
  const w = await open(t)
  const command = await held(w)
  const from = counted(w)
  w.engine.may(command.operation)
  w.engine.may('op_none')
  await w.settle()
  assert.deepEqual(counted(w), from)
})

// ---- web pages

const address = 'https://example.com/a'
const pages = {[address]: {text: 'A page.'}}
const readPage = (w, more) => w.start('web.read', {address}, {by: w.agent, key: uuid(60), ...more})
// A read whose record was lost counts at its bound, the one reserved fetch.
const fetches = w =>
  w.entries('limit.settled').reduce((sum, entry) => sum + (entry.used?.fetches ?? (entry.bound ? 1 : 0)), 0)

test('A page is fetched once after its press and a repeat shows the stored page', async t => {
  const w = await open(t, {pages})
  const asked = await readPage(w)
  assert.equal(asked.state, 'waiting')
  assert.equal(w.web.fetched.length, 0)
  const got = await w.answer(asked)
  assert.equal(got.state, 'done')
  const again = await readPage(w)
  assert.equal(w.web.fetched.length, 1)
  assert.deepEqual(again.data, got.data)
  assert.equal(again.data[0].kind, 'page')
})

test('A page whose fetch is refused ends blocked with the code of the refusal', async t => {
  const w = await open(t, {pages: {[address]: {code: 'unsupported'}}})
  const got = await w.answer(await readPage(w))
  assert.equal(got.state, 'blocked')
  assert.equal(got.problem, 'unsupported')
})

test('A page that could not be stored is fetched again only after a continue, and both reads count', async t => {
  const w = await open(t, {pages})
  const asked = await readPage(w)
  w.store.fault({at: 2, when: 'before'})
  const got = await w.answer(asked)
  assert.equal(got.state, 'blocked')
  assert.equal(got.problem, 'busy')
  await later(w)
  assert.equal(w.web.fetched.length, 1)
  await carry(w, got)
  await later(w)
  assert.equal(w.web.fetched.length, 2)
  assert.equal(fetches(w), 2)
})

// ---- the way back from a provider (the bridge)

// A provider at work on the desk, asked for by the connection unless the owner is named, with its way back.
async function bridged(t, {by = 'agent', options = {}, events, silent, review, before} = {}) {
  const w = await open(t, {pages, ...options})
  before?.(w)
  if (events || silent) w.machines.script({events: events ?? [], silent})
  let asked = await w.start('tasks.run', dispatch, {by: w[by], review, wait: 0})
  // A provider's own prompt stays open; a start card of the connection is pressed.
  if (asked.waiting && handoff(w, asked).class !== 'provider-prompt') await press(w, asked)
  await turnSettles(w)
  const [launched] = w.machines.launches
  const channel = {via: 'bridge', capability: launched.capability, peer: launched.peer}
  const call = (tool, input) => w.done(w.tool(channel, {tool, input}))
  return {w, asked, launched, channel, call}
}
const draftCall = (key = uuid(70)) => ['notes_draft', {...change(), key}]
const pageCall = (key = uuid(71)) => ['web_read', {address, key}]
const bridgeStep = (w, asked, action) => stepsOf(w, asked).find(step => step.action === action)
const pageCard = w => w.view.waiting({}).find(card => card.class !== 'save')
const finish = async (w, launched) => {
  await w.done(launched.emit(report()))
  await later(w)
}

test('A bridge call becomes a step of the run its provider works in', async t => {
  const {w, asked, call} = await bridged(t)
  await call('notes_read', {note: ids.note})
  assert.deepEqual(
    stepsOf(w, asked).map(step => step.action),
    ['tasks.run', 'notes.read']
  )
  assert.equal(runs(w).length, 1)
})

test('A repeated bridge call returns the first receipt', async t => {
  const {w, call} = await bridged(t)
  const once = await call(...draftCall())
  const again = await call(...draftCall())
  assert.ok(once.ids.receipt)
  assert.equal(again.ids.receipt, once.ids.receipt)
  assert.equal(w.entries('draft.staged').length, 1)
})

test('A bridge call with no open launch is answered not_connected', async t => {
  const {w, launched, call} = await bridged(t)
  await finish(w, launched)
  const got = await call('notes_read', {note: ids.note})
  assert.equal(got.code ?? got.problem, 'not_connected')
})

test('A bridge call to a paused run is answered paused and opens no step', async t => {
  const {w, asked, call} = await bridged(t)
  await pause(w, asked)
  const got = await call('notes_read', {note: ids.note})
  assert.equal(got.problem, 'paused')
  assert.equal(stepsOf(w, asked).length, 1)
})

test('A declined bridge card ends its own step and the provider goes on', async t => {
  const {w, asked, launched, call} = await bridged(t)
  await call(...pageCall())
  await w.answer(pageCard(w).id, 'decline')
  assert.equal(bridgeStep(w, asked, 'web.read').state, 'denied')
  assert.equal(run(w, asked).state, 'running')
  assert.equal(launched.stops, 0)
})

test('A bridge card that runs out ends its own step and the provider goes on', async t => {
  // A card lasts a day and a launch ten minutes, so this gate gives the page card a short life.
  let clock
  const gate = real => ({
    ...real,
    check(view, call) {
      const got = real.check(view, call)
      return got.raise && call.action === 'web.read'
        ? {...got, raise: {...got.raise, expires: clock.now() + 1000}}
        : got
    }
  })
  const {w, asked, launched, call} = await bridged(t, {
    options: {
      parts: {gate}
    },
    before: world => (clock = world.clock)
  })
  await call(...pageCall())
  await w.clock.advance(1500)
  await w.settle()
  const step = bridgeStep(w, asked, 'web.read')
  assert.deepEqual([step.state, step.reason], ['blocked', 'expired'])
  assert.equal(run(w, asked).state, 'running')
  assert.equal(launched.stops, 0)
})

test('A bridge card that ran out while the hub was off ends its own step, and the run ends by what its launch left', async t => {
  const {w, asked, call} = await bridged(t)
  const read = await call(...pageCall())
  const card = pageCard(w)
  const engine = await w.restart({recover: false})
  await w.clock.advance(limits.cardMs + 1000)
  await w.done(engine.recover())
  await w.settle()

  assert.equal(w.view.handoff(card.id).state, 'expired')
  const step = bridgeStep(w, asked, 'web.read')
  assert.deepEqual([step.state, step.reason], ['blocked', 'expired'])
  const reserved = w.entries('limit.reserved').filter(entry => entry.operation === read.ids.operation)
  assert.equal(reserved.length, 1)
  const settled = w.entries('limit.settled').filter(entry => entry.reservation === reserved[0].reservation)
  assert.equal(settled.length, 1)
  // The card's end is blocked. The run has what the launch left instead: stopped, ten minutes being long over.
  const left = w.entries('launch.settled')
  assert.deepEqual(
    left.map(entry => entry.receipt.outcome),
    ['stopped']
  )
  assert.equal(run(w, asked).state, 'stopped')
  assert.equal(w.entries('launch.intended').length, 1)
  assert.equal(w.machines.launches.length, 1)
})

test('A withdrawal of a bridge call ends that step alone and the provider goes on', async t => {
  const {w, asked, launched, call} = await bridged(t)
  const read = await call(...pageCall())
  await w.call('withdraw', {operation: read.ids.operation}, {by: w.agent})
  assert.equal(bridgeStep(w, asked, 'web.read').state, 'stopped')
  assert.equal(run(w, asked).state, 'running')
  assert.equal(launched.stops, 0)
})

test('A withdrawn save request of a provider leaves the draft and its card', async t => {
  const {w, asked, call} = await bridged(t)
  await call(...draftCall())
  const card = saveCard(w)
  const save = await call('notes_save', {draft: draftOfCard(card), key: uuid(72)})
  assert.equal(save.state, 'waiting')
  await w.call('withdraw', {operation: save.ids.operation}, {by: w.agent})
  assert.equal(bridgeStep(w, asked, 'notes.save').state, 'stopped')
  assert.equal(w.view.handoff(card.id).state, 'open')
  assert.equal(draftIn(w, card).closed ?? null, null)
})

test('When a launch ends its open page-read card is withdrawn', async t => {
  const {w, asked, launched, call} = await bridged(t)
  await call(...pageCall())
  const card = pageCard(w)
  await finish(w, launched)
  assert.equal(w.view.handoff(card.id).state, 'withdrawn')
  assert.equal(bridgeStep(w, asked, 'web.read').state, 'stopped')
  assert.equal(run(w, asked).state, 'reported')
})

test('When a launch ends a waiting Save keeps the run open until the owner answers', async t => {
  const {w, asked, launched, call} = await bridged(t)
  await call(...draftCall())
  const card = saveCard(w)
  await call('notes_save', {draft: draftOfCard(card), key: uuid(73)})
  await finish(w, launched)
  assert.equal(run(w, asked).state, 'waiting')
  await w.answer(card.id, 'save')
  await later(w)
  assert.equal(run(w, asked).state, 'reported')
  assert.equal(noteText(w), 'New text')
})

test('A stop with an open bridge card gives the place back only when the launch is settled', async t => {
  const {w, asked, launched, call} = await bridged(t, {silent: true})
  await call(...pageCall())
  const card = pageCard(w)
  await stop(w, asked, w.owner)
  await later(w)
  assert.equal(w.view.handoff(card.id).state === 'open', false)
  assert.equal(places(w), 1)
  await w.done(launched.emit({type: 'stopped'}))
  await later(w)
  assert.equal(places(w), 0)
})

test('An answered provider prompt reaches the provider and its run goes on', async t => {
  const {w, asked, launched} = await bridged(t, {
    by: 'owner',
    events: [{type: 'prompt', prompt: 'p1', text: 'Go on?', choices: [], expiresIn: 600000}]
  })
  const card = w.view.waiting({}).find(one => one.class === 'provider-prompt')
  await w.answer(card.id, 'approve')
  await later(w)
  assert.equal(launched.answers.length, 1)
  assert.equal(launched.answers[0].decision, 'approve')
  assert.equal(run(w, asked).state, 'running')
})

// ---- workflows

const flow = (w, more) => w.start('automations.run', {automation: ids.workflow, revision: 1, input: []}, more)
const question = w => w.view.waiting({}).find(card => card.class === 'question')
const answerPerson = (w, text = 'Yes, go on.') => w.answer(question(w).id, 'answer', {text})
const launchesOf = w => w.machines.sent('launch').map(message => message.body.launch)

async function flowToPerson(t) {
  const w = await open(t)
  reports(w, report('First done.'))
  const asked = await flow(w)
  await later(w)
  return {w, asked}
}

test("A person's step waits for an answer, and the answer goes to the next machine step", async t => {
  const {w, asked} = await flowToPerson(t)
  assert.equal(run(w, asked).state, 'waiting')
  assert.equal(launchesOf(w).length, 1)
  await answerPerson(w, 'Use the staging address.')
  await later(w)
  assert.equal(launchesOf(w).length, 2)
  assert.match(launchesOf(w)[1].goal, /Use the staging address\./)
})

test('A workflow goes through its steps in order and ends as reported', async t => {
  const {w, asked} = await flowToPerson(t)
  reports(w, report('Third done.'))
  await answerPerson(w)
  await later(w)
  assert.deepEqual(
    launchesOf(w).map(launch => launch.machine),
    [ids.desk, ids.laptop]
  )
  assert.deepEqual(states(stepsOf(w, asked)), ['reported', 'done', 'reported'])
  assert.equal(run(w, asked).state, 'reported')
})

test('A workflow whose drawing is refused starts nothing and names the nodes', async t => {
  const nodes = [stepNode('a', ids.desk, 'claude'), stepNode('b', ids.desk, 'claude'), resultNode('c')]
  const forked = workflow('f1000000-0000-4000-8000-000000000002', nodes, [
    {from: 'a', to: 'b'},
    {from: 'a', to: 'c'},
    {from: 'b', to: 'c'}
  ])
  const w = await open(t, {rows: {automations: [forked]}})
  const got = await w.start('automations.run', {automation: forked.id, revision: 1, input: []})
  assert.equal(got.problem, 'invalid_input')
  assert.match(JSON.stringify(got.data[0].value), /a/)
  assert.equal(runs(w).length, 0)
  assert.equal(launchesOf(w).length, 0)
})

test('A workflow that a connection started waits for its own start card at each machine step', async t => {
  const w = await open(t)
  reports(w, report('First done.'))
  const startCard = () => w.view.waiting({}).find(one => one.class === 'start')
  await w.answer(await flow(w, {by: w.agent}))
  await later(w)
  // The workflow was approved and its first machine step still waits.
  assert.equal(launchesOf(w).length, 0)
  await w.answer(startCard().id)
  await later(w)
  assert.equal(launchesOf(w).length, 1)
  await answerPerson(w)
  await later(w)
  assert.equal(launchesOf(w).length, 1)
  await w.answer(startCard().id)
  await later(w)
  assert.equal(launchesOf(w).length, 2)
})

// The desk goes out of reach while its provider works, and comes back with the report.
async function lostLaunch(t, start, {events = [report('Done late.')]} = {}) {
  const w = await open(t)
  w.machines.script({events: events.map(event => ({...event, afterMs: 2000}))})
  // The desk answers each poll at once, so that none is under way when it goes out of reach.
  w.machines.record(ids.desk).ignoresWait = true
  const asked = await start(w)
  await w.settle()
  w.machines.away(ids.desk)
  await w.clock.advance(3_600_000)
  await w.settle()
  w.machines.away(ids.desk, false)
  return {w, asked}
}

test("A workflow that a reconcile settles opens its next step only after the owner's continue", async t => {
  const {w, asked} = await lostLaunch(t, w => flow(w, {wait: 0}))
  assert.equal(run(w, asked).state, 'unknown')
  await reconcile(w, asked)
  await later(w)
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(question(w), undefined)
  await carry(w, asked)
  await later(w)
  assert.ok(question(w))
})

test("A person's step whose card expired is not asked again by a continue", async t => {
  const {w, asked} = await flowToPerson(t)
  await w.clock.advance(limits.cardMs + 10)
  await w.settle()
  assert.equal(run(w, asked).state, 'blocked')
  await carry(w, asked)
  await later(w)
  assert.equal(question(w), undefined)
  assert.equal(w.entries('handoff.raised').length, 1)
})

test("A person's step that failed before it was asked is asked by a continue", async t => {
  const w = await open(t)
  w.machines.script({events: [{...report('First done.'), afterMs: 1000}]})
  const asked = await flow(w, {wait: 0})
  await w.settle()
  // The next write after the report is the end of the first step; the one after it asks the person.
  const raise = w.parts.cards.card
  let failed = false
  w.parts.cards.card = (...args) => {
    if (!failed) w.store.fault({when: 'before'})
    failed = true
    return raise.apply(w.parts.cards, args)
  }
  await later(w)
  assert.ok(failed)
  assert.equal(question(w), undefined)
  await carry(w, asked)
  await later(w)
  assert.ok(question(w))
})

// ---- reconcile

const lostTask = (t, more = {}) => lostLaunch(t, w => w.start('tasks.run', dispatch, {wait: 0}), more)

test('An unknown run holds no place', async t => {
  const {w, asked} = await lostLaunch(t, async w => {
    const card = await agentTask(w, {wait: 0})
    w.answer(card).catch(() => {})
    return card
  })
  assert.equal(run(w, asked).state, 'unknown')
  assert.equal(places(w), 0)
})

test('A reconcile that learns nothing writes nothing', async t => {
  const w = await open(t)
  const asked = await unknownCommand(w)
  w.machines.away(ids.desk)
  const from = counted(w)
  const got = await reconcile(w, asked)
  assert.equal(got.state, 'unknown')
  assert.deepEqual(counted(w), from)
})

test('A reconcile leaves a run that is still being driven alone', async t => {
  const w = await open(t)
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  const from = counted(w)
  const got = await reconcile(w, asked)
  assert.equal(got.state, 'running')
  assert.equal(messages(w, 'lookup'), 0)
  assert.deepEqual(counted(w), from)
})

test('A reconcile that learns the usage of an unknown run replaces the amount booked for it', async t => {
  const usage = {type: 'usage', input: 100, output: 10, cached: 0, source: 'provider'}
  const {w, asked} = await lostTask(t, {events: [usage, report()]})
  assert.equal(run(w, asked).state, 'unknown')
  const booked = w.entries('limit.settled')
  assert.equal(booked.at(-1).bound, true)
  await reconcile(w, asked)
  await later(w)
  const again = w.entries('limit.settled').slice(booked.length)
  const replaced = again.find(entry => entry.reservation === booked.at(-1).reservation)
  assert.ok(replaced)
  assert.notDeepEqual(replaced.used, booked.at(-1).used)
})

test('A turn whose unknown step a reconcile settles waits for one continue', async t => {
  // The owner needs no press for it here, so the turn still has to speak about its result.
  const w = await open(t, {
    lines: [...uses('devices.run.timer', timer), {text: 'The timer runs.'}],
    reviews: {'devices.run.timer': {connection: 'press', owner: 'none'}}
  })
  w.machines.fault('do', 'drop-reply')
  w.machines.fault('lookup', 'drop-reply')
  const asked = await words(w)
  await later(w)
  assert.equal(run(w, asked).state, 'unknown')
  await reconcile(w, asked)
  await later(w)
  assert.equal(ownStep(w, asked).state, 'blocked')
  assert.equal(w.models.calls.length, 2)
  await carry(w, asked)
  await later(w)
  assert.equal(w.models.calls.length, 3)
  assert.equal(run(w, asked).state, 'done')
  assert.equal(w.machines.effects.length, 1)
})

test('A stop that stands wins when a reconcile settles the last open step', async t => {
  // The last step that is open: the steps of the workflow behind it were never opened.
  const {w, asked} = await lostLaunch(t, w => flow(w, {wait: 0}))
  await stop(w, asked)
  await reconcile(w, asked)
  await later(w)
  assert.equal(run(w, asked).state, 'stopped')
  assert.equal(stepsOf(w, asked)[0].state, 'reported')
  assert.equal(question(w), undefined)
})

// ---- recovery after a restart

// The engine dies as it is about to make the first write that fits, and a new one takes over the store.
function crashBefore(w, fits, options) {
  const append = w.store.append
  const crash = {done: false, restarted: null}
  w.store.append = batch => {
    if (crash.done || !fits(batch)) return append(batch)
    crash.done = true
    crash.restarted = w.restart(options)
    return Promise.reject(new Error('crash'))
  }
  return crash
}
const holds = (batch, fits) => batch.entries.some(fits)
const settles = batch => holds(batch, e => e.type === 'effect.settled')
const commits = batch => holds(batch, e => e.type === 'effect.intended' && e.approver)
const settlesCommit = batch => holds(batch, e => e.type === 'effect.settled' && e.receipt.action === 'notes.save')
const ending = to => batch => holds(batch, e => e.type === 'state' && e.of === 'run' && e.to === to)
const restarted = async (w, crash) => {
  await w.settle()
  assert.ok(crash.done, 'no write met the crash')
  await w.done(crash.restarted)
  await later(w)
}

test('A new engine starts nothing before recovery is asked for', async t => {
  const w = await open(t, {lines: [{hold: true, text: 'Hi.'}]})
  await words(w)
  await w.restart({recover: false})
  const from = counted(w)
  await later(w)
  assert.equal(w.models.calls.length, 1)
  assert.deepEqual(counted(w), from)
})

test('A restart after a draft was staged finds the draft and raises no second one', async t => {
  const w = await open(t)
  const crash = crashBefore(w, settles)
  agentDraft(w).catch(() => {})
  await restarted(w, crash)
  assert.equal(w.entries('draft.staged').length, 1)
  assert.equal(w.entries('handoff.raised').length, 1)
  assert.equal(saveCard(w).state, 'open')
})

test('A restart after Save was pressed but before the change saves the note once', async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  const crash = crashBefore(w, commits)
  w.answer(asked, 'save').catch(() => {})
  await restarted(w, crash)
  assert.equal(noteText(w), 'New text')
  assert.equal(revision(w), 2)
})

test('A restart after the note was changed settles the Save from the note', async t => {
  const w = await open(t)
  const asked = await reviewed(w)
  const crash = crashBefore(w, settlesCommit)
  w.answer(asked, 'save').catch(() => {})
  await restarted(w, crash)
  assert.equal(revision(w), 2)
  assert.equal(w.entries('effect.intended').filter(e => e.approver).length, 1)
  assert.equal(run(w, asked).state, 'done')
})

test('A restart leaves a card open, and its press still works', async t => {
  const w = await open(t)
  const asked = await agentTask(w)
  await w.restart()
  assert.equal(w.view.handoff(asked.waiting.handoff).state, 'open')
  await w.answer(asked)
  await later(w)
  assert.equal(w.machines.launches.length, 1)
})

test('A restart follows a provider that still runs and launches nothing', async t => {
  const w = await open(t)
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await w.restart()
  await finish(w, w.machines.launches[0])
  assert.equal(w.machines.launches.length, 1)
  assert.equal(dispatched(w), 1)
  assert.equal(run(w, asked).state, 'reported')
})

test('After a restart a bridge call of a provider that still runs is answered not_connected', async t => {
  const {w, call} = await bridged(t)
  await w.restart()
  const got = await call('notes_read', {note: ids.note})
  assert.equal(got.code ?? got.problem, 'not_connected')
})

test("A restart ends a step whose provider's report was stored, and launches nothing", async t => {
  const w = await open(t)
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  const crash = crashBefore(w, ending('reported'))
  w.machines.launches[0].emit(report())
  await restarted(w, crash)
  assert.equal(w.entries('launch.settled').length, 1)
  assert.equal(taskStep(w, asked).state, 'reported')
  assert.equal(dispatched(w), 1)
})

test('A restart that finds nothing about a provider withdraws its open prompt and shows unknown', async t => {
  const w = await open(t)
  w.machines.script({events: [{type: 'prompt', prompt: 'p1', text: 'Go on?', choices: [], expiresIn: 600000}]})
  const asked = await w.start('tasks.run', dispatch, {wait: 0})
  await turnSettles(w)
  const card = w.view.waiting({}).find(one => one.class === 'provider-prompt')
  w.machines.restart(ids.desk)
  await w.restart()
  await later(w)
  assert.equal(w.view.handoff(card.id).state, 'withdrawn')
  assert.equal(run(w, asked).state, 'unknown')
})

test('A restart while a command runs leaves it unknown until a reconcile finds its receipt', async t => {
  const w = await open(t)
  const command = await held(w)
  await w.restart()
  await later(w)
  assert.equal(run(w, command.asked).state, 'unknown')
  await command.finish()
  await reconcile(w, command.asked)
  await later(w)
  assert.equal(run(w, command.asked).state, 'done')
  assert.equal(messages(w, 'do'), 1)
})

test('A restart takes a kept model answer and does not pay for it again', async t => {
  const w = await open(t, {lines: [{hold: true, kept: true, text: 'Hi.'}]})
  const asked = await words(w)
  await w.restart()
  await later(w)
  assert.equal(run(w, asked).state, 'done')
  assert.equal(w.models.calls.length, 1)
})

test('A kept model answer that asks for a tool runs nothing and waits for a continue', async t => {
  const w = await open(t, {lines: [{hold: true, kept: true, ...handOver}, {text: 'Done.'}]})
  const asked = await words(w)
  await w.restart()
  await later(w)
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(dispatched(w), 0)
  assert.equal(w.models.calls.length, 1)
  await carry(w, asked)
  await later(w)
  assert.equal(w.models.calls.length, 2)
})

test('A restart in the middle of a page read blocks it with busy', async t => {
  const w = await open(t, {pages: {[address]: {hold: true, text: 'A page.'}}})
  const asked = await w.start('web.read', {address}, {wait: 0})
  await w.settle()
  await w.restart()
  await later(w)
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(stepsOf(w, asked)[0].reason, 'busy')
  assert.equal(w.web.fetched.length, 1)
})

test('A restart between two steps of a workflow opens the next step', async t => {
  const w = await open(t)
  reports(w, report('First done.'))
  const crash = crashBefore(w, batch => holds(batch, e => e.type === 'handoff.raised'))
  const asked = await flow(w, {wait: 0})
  await later(w)
  await restarted(w, crash)
  assert.ok(question(w))
  assert.equal(launchesOf(w).length, 1)
  assert.equal(run(w, asked).state, 'waiting')
})

test('A restart after a pressed step of a turn was done ends the turn with no model call', async t => {
  const w = await open(t, {lines: [...uses('notes.draft.change', change())]})
  const asked = await w.start('luma.ask', {text: 'change the plan'}, {review: true})
  await later(w)
  const crash = crashBefore(w, ending('done'))
  w.answer(saveCard(w).id, 'save').catch(() => {})
  await restarted(w, crash)
  assert.equal(run(w, asked).state, 'done')
  assert.equal(w.models.calls.length, 2)
  assert.equal(revision(w), 2)
})

test('A run that was paused before a restart stays paused and goes on after one continue', async t => {
  const w = await open(t, {lines: [{hold: true, ...load('notes.read')}, {text: 'Done.'}]})
  const asked = await words(w)
  await pause(w, asked)
  await release(w)
  await w.restart()
  await later(w)
  assert.equal(run(w, asked).state, 'blocked')
  assert.equal(w.models.calls.length, 1)
  await carry(w, asked)
  await later(w)
  assert.equal(run(w, asked).state, 'done')
})

test('A restart does not start work that was stopped before it', async t => {
  const w = await open(t)
  w.machines.script({events: [], silent: true})
  const asked = await flow(w, {wait: 0})
  await w.settle()
  await stop(w, asked)
  await w.restart()
  await w.done(w.machines.launches[0].emit({type: 'stopped'}))
  await later(w)
  assert.equal(run(w, asked).state, 'stopped')
  assert.equal(launchesOf(w).length, 1)
  assert.equal(question(w), undefined)
})

test('A fault in recovering one run does not keep the others from being recovered', async t => {
  const w = await open(t, {lines: [{hold: true, kept: true, text: 'One.'}]})
  const one = await words(w)
  const two = await held(w)
  w.models.kept = () => {
    throw new Error('synthetic')
  }
  // The fault is told when the rest has been recovered.
  await assert.rejects(w.restart(), /synthetic/)
  await later(w)
  assert.equal(run(w, one).state, 'running')
  assert.equal(run(w, two.asked).state, 'unknown')
})

// ---- what usage costs

const price = {
  input: 10_000_000,
  output: 20_000_000,
  cacheRead: 1_000_000,
  cacheWrite: 0,
  currency: 'USD',
  source: 'list',
  at: 1
}
const figures = {input: 1000, cacheRead: 900, cacheWrite: 0, output: 10, reasoning: 0, source: 'provider'}

async function usageOf(t, usage, priced = price) {
  const w = await open(t, {lines: [{usage, text: 'Hi.'}]})
  if (priced) w.machines.record(ids.coordinator).providers[0].price = priced
  await w.machines.catalogue.refresh(ids.coordinator)
  await w.ask('what is up')
  const [entry] = w.entries('activity').filter(one => one.kind === 'usage')
  return entry.row.price
}

test('A usage row takes a cost that the provider reported before any estimate', async t => {
  const got = await usageOf(t, {...figures, cost: {currency: 'USD', amount: 7}})
  assert.deepEqual([got.amount, got.basis, got.source], [7, 'reported', 'provider'])
})

test('An estimated cost counts cached input at the cache price and not at the input price', async t => {
  const got = await usageOf(t, figures)
  // 100 tokens at the input price, 900 at the cache price and 10 at the output price, per million.
  assert.deepEqual([got.amount, got.basis], [100 * 10 + 900 * 1 + 10 * 20, 'estimate'])
})

test('Usage without a price or without figures is shown as unpriced', async t => {
  assert.equal(await usageOf(t, figures, null), 'unpriced')
  assert.equal(await usageOf(t, {...figures, source: 'unknown'}), 'unpriced')
})
