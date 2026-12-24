// The row beam.manage is a commit that a machine carries out: it goes to that machine, and no product is asked.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {contractVersion} from '../../hub/engine-contract.js'
import {engineWorld} from '../support/engine.js'
import {other} from '../support/gate.js'

// What a machine answers when it has done a command.
const answered = command => ({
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
  outcome: 'done',
  proof: 'read_back',
  revision: null,
  evidence: null,
  approver: command.approver,
  requester: command.requester,
  at: 0
})

test('beam.manage through start reaches its machine and ends with what the machine answers, and is not taken for a change of a product', async () => {
  const sent = []
  const changed = []
  const link = {
    send: async (machine, {op, body}) => {
      sent.push({machine, op, action: body.action})
      if (op !== 'do') throw new Error('no_reply')
      return {ok: true, receipt: answered(body)}
    }
  }
  const w = await engineWorld({link})
  const change = w.products.change
  w.products.change = (...given) => {
    changed.push(given[1]?.command.action)
    return change(...given)
  }
  let made = await w.start('beam.manage', {machine: other, browser: 'chrome'})
  // The owner's press, where the row asks for one.
  for (const card of w.cardsOf(made.ids.run)) made = await w.approve(card)

  assert.deepEqual(sent, [{machine: other, op: 'do', action: 'beam.manage'}])
  assert.deepEqual(changed, [])
  // done and read_back are the machine's own words: the engine has no other source for them here.
  assert.deepEqual([made.state, made.proof, made.problem], ['done', 'read_back', null])
})
