// A stop, a new epoch and a press that lands late.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {contractVersion, nextSentences, resultOf} from '../../hub/engine-contract.js'
import {done, engineWorld, settle} from '../support/engine.js'
import {machine, other} from '../support/gate.js'
import {callIntended} from '../support/journal-entries.js'

const task = {action: 'tasks.run', input: {machine, provider: 'synthetic', goal: 'go'}}

// A provider run that asks its owner and goes on to wait.
const asking = w => (RUN, made) => {
  const record = RUN.view().launch(made.operation)
  const head = {run: made.run, step: made.step, operation: record.operation}
  const raise = RUN.record(view => {
    const raised = w.handoffs.raise(view, {
      ...head,
      class: 'provider-prompt',
      reason: null,
      target: made.target,
      card: {title: 'May I?'},
      digest: 'd',
      pinned: [],
      decline: null,
      prompt: 'prompt_1',
      expires: w.clock.now() + 3_600_000,
      control: 'press',
      private: false,
      answerers: 'owner',
      candidates: []
    })
    const waits = {type: 'state', ...head, of: made.step, from: 'running', to: 'waiting', reason: null}
    return {entries: [...raised.entries, waits], changes: raised.changes}
  })
  // w.speaks() is the next thing that the provider says.
  return new Promise((resolve, reject) => {
    w.speaks = () => raise.then(() => RUN.record(() => ({entries: [], changes: []}))).then(() => resolve(done), reject)
  })
}

for (const first of ['an answer', 'a restart']) {
  test(`a provider's prompt card is closed in the append that ends its run after a new epoch: with ${first} first, no open card of an ended run is left, and a later press on it starts nothing`, async () => {
    const w = await engineWorld()
    w.dispatched = asking(w)
    const {ids} = await w.ask(task)
    const view = w.journal.view
    const [card] = w.cardsOf(ids.run)
    assert.equal(card.class, 'provider-prompt')

    w.epoch++
    if (first === 'an answer') {
      await w.approve(card)
      w.speaks()
      await settle()
    } else await w.restart()
    assert.equal(w.cardsOf(ids.run).length, 0)
    assert.notEqual(view.run(ids.run).state, 'waiting')

    await w.approve(card)
    assert.equal(w.launches.length, 1)
    assert.equal(w.cardsOf(ids.run).length, 0)
  })
}

const desktop = {
  action: 'desktop.activate',
  input: {machine: other, application: 'Notes', goal: 'Write', steps: [{role: 'button', name: 'Save'}]}
}
// What a machine answers when its command was stopped after some of its inputs.
const stopped = command => ({
  v: contractVersion,
  id: command.receiptId,
  operation: command.operation,
  action: command.action,
  version: command.version,
  target: command.target,
  digest: command.digest,
  run: command.run,
  step: command.step,
  epoch: command.epoch,
  executor: {kind: 'machine', machine: other},
  attempt: 1,
  outcome: 'stopped',
  proof: 'read_back',
  revision: null,
  evidence: null,
  approver: command.approver,
  requester: command.requester,
  at: 0
})

test('a new epoch while a pressed command has sent part of its inputs: the reply to the press has the run and the receipt and says cut, a later inspect says the same, and without a receipt the sentence of the code stays', async () => {
  for (const receipt of [true, false]) {
    let w
    const link = {
      send: async (_, {op, body}) => {
        // Without a receipt the machine says that it reserved nothing.
        if (op === 'withdraw') return {state: 'withdrawn'}
        if (op !== 'do') throw new Error('no_reply')
        w.epoch++
        if (receipt) return {ok: true, receipt: stopped(body)}
        return {ok: false, code: 'coordinator_offline'}
      }
    }
    // A step of an ask that read text from outside waits for a press.
    const script = async RUN => {
      const shown = await RUN.step({...desktop, callId: 'use_1', review: true})
      return {...done, state: shown.state === 'waiting' ? 'waiting' : 'done'}
    }
    w = await engineWorld({link, script})
    const asked = await w.ask()
    const [card] = w.cardsOf(asked.ids.run)
    const reply = await w.approve(card)
    // What an inspect reads of the stored operation.
    const later = resultOf(w.journal.view, reply.ids.operation)
    assert.equal(reply.ids.run, asked.ids.run)
    for (const result of [reply, later]) {
      assert.equal(result.problem, 'coordinator_offline')
      if (receipt) assert.equal(result.next.say, nextSentences.cut)
      else assert.notEqual(result.next.say, nextSentences.cut)
    }
    if (receipt) assert.ok(reply.ids.receipt)
  }
})

test('a press that lands while a reconcile looks for the lost model call of its turn: the pressed step runs once to its end and is never failed with busy', async () => {
  const {epoch, workspace, account, requester, run, step, operation, ...intent} = callIntended({call: 'call_lost'})
  let fetched = 0
  const w = await engineWorld({
    // The model asks for a page and its call is never answered.
    script: async RUN => {
      await RUN.step({
        action: 'web.read',
        input: {address: 'https://example.com/a'},
        callId: 'use_1',
        review: 'address'
      })
      await RUN.record(() => ({entries: [intent]}))
      return new Promise(() => {})
    }
  })
  w.web.fetch = async () => (fetched++, {ok: true, at: w.clock.now(), text: 'page', sha: 's', bytes: 4})
  const {ids} = await w.ask()
  const view = w.journal.view
  const [card] = w.cardsOf(ids.run)

  let answered
  w.models.kept = () => new Promise(resolve => (answered = resolve))
  w.engine.close()
  w.open()
  const recovered = w.engine.recover()
  await settle()
  assert.ok(answered, 'the reconcile looks for the call')
  await w.approve(card)
  answered(null)
  await recovered
  await settle()

  const read = view.steps(ids.run).find(one => one.action === 'web.read')
  assert.equal(read.state, 'done')
  assert.equal(fetched, 1)
  assert.equal(w.entries(ids.run, 'state').filter(entry => entry.reason === 'busy').length, 0)
})
