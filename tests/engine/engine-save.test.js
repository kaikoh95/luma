// A Save on a draft: of a note that has moved since its card was raised, and of a workflow.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRegistry, toolRows} from '../../hub/action-registry.js'
import {todayRows} from '../../hub/action-rows-today.js'
import {nextSentences} from '../../hub/engine-contract.js'
import {patchDigest} from '../../hub/engine-identity.js'
import {done, engineWorld} from '../support/engine.js'
import {agent, item} from '../support/gate.js'

test("a press of Save on a draft whose note moved and that can go on: the old card is closed as replaced, the new one stands with the present revision, a connection's save goes on waiting, nothing is reserved, and the second press saves under the same operation", async () => {
  const changed = []
  // The precheck says ok over the moved note, and the row takes the change.
  const w = await engineWorld({
    connect: true,
    products: {
      find: () => null,
      change: (view, {command}) => {
        changed.push(command)
        return {ok: false, code: 'busy'}
      }
    }
  })
  const staged = await w.stageDraft({requester: agent})
  const card = await w.raise(staged.call, staged.answer)
  const view = w.journal.view
  const draftOperation = staged.answer.operation
  await w.put('note', 'note_1', {revision: 2})
  const reserved = () => w.entries(card.run, 'operation.reserved').length
  const before = reserved()

  const answer = await w.approve(card, {decision: 'save'})
  assert.equal(answer.problem, 'card_changed')
  assert.equal(answer.ids.operation, draftOperation)
  assert.equal(view.handoff(card.id).state, 'replaced')
  const [next, ...more] = w.cardsOf(card.run)
  assert.equal(more.length, 0)
  assert.notEqual(next.id, card.id)
  assert.equal(next.pinned.find(pin => pin.kind === 'note').revision, 2)
  assert.equal(view.run(card.run).state, 'waiting')
  assert.equal(reserved(), before)
  assert.equal(changed.length, 0)

  await w.approve(next, {decision: 'save'})
  assert.equal(view.handoff(next.id).state, 'answered')
  // The commit of that draft goes to the row, and the press is of the draft's own operation.
  assert.equal(changed.length, 1)
  assert.equal(changed[0].input.draft, 'draft_' + draftOperation.slice(3))
  assert.equal(view.handoff(next.id).operation, draftOperation)
})

// workflows.save as the workflow page will send it: the draft it saves.
const saving = createRegistry(
  [...toolRows, ...todayRows].map(row =>
    row.id === 'workflows.save'
      ? {...row, input: {...row.input, properties: {draft: {type: 'string', maxLength: 64}}}}
      : row
  )
)

// A product that writes the draft row of a drafted workflow and takes its save.
function workflows() {
  const rows = new Map()
  return {
    precheck: () => ({ok: true}),
    find: (_, operation) => rows.get(operation) ?? null,
    change: (view, {command}) => {
      const draft = command.action === 'automations.draft' && 'draft_' + command.operation.slice(3)
      const body = {patchDigest: patchDigest(command.input), base: null, expires: 1_800_000_000_000}
      const row = item('draft', draft || 'draft_none', {body})
      rows.set(command.operation, {operation: command.operation, digest: command.digest, target: command.target})
      return {ok: true, changes: draft ? [{table: 'drafts', id: draft, value: row}] : []}
    },
    readBack: (_, {operation}) => ({...rows.get(operation), revision: 1, sha: 's'})
  }
}

test('a workflow that the owner’s turn drafts is staged with its card and is not saved, the run is done, and workflows.save of that draft closes the draft and its card in the append of the row', async () => {
  let drafted
  const w = await engineWorld({
    registry: saving,
    products: workflows(),
    script: async RUN => {
      const input = {name: 'Flow', steps: [{title: 'A', instructions: 'Do', machine: 'mac', provider: 'synthetic'}]}
      drafted = await RUN.step({action: 'automations.draft', input, callId: 'use_1', review: true})
      return done
    }
  })
  const {ids} = await w.ask()
  const view = w.journal.view
  const [card] = w.cardsOf(ids.run)
  assert.equal(card.class, 'save')
  assert.equal(drafted.next.say, nextSentences.save)
  assert.equal(drafted.next.who, 'owner')
  assert.equal(view.run(ids.run).state, 'done')
  assert.equal(
    view.steps(ids.run).some(step => step.action === 'notes.save'),
    false
  )

  const draft = 'draft_' + card.operation.slice(3)
  const saved = await w.start('workflows.save', {draft})
  assert.equal(saved.state, 'done')
  assert.equal(view.draft(draft).closed !== null, true)
  assert.equal(view.handoff(card.id).state, 'withdrawn')
  const entries = w.journal.after(saved.ids.run, 0)
  assert.ok(entries.some(entry => entry.type === 'effect.intended'))
  assert.ok(entries.some(entry => entry.type === 'draft.closed'))
})
