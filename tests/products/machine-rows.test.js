import {describe, test} from 'node:test'
import assert from 'node:assert/strict'
import {agent, createHarness, machine, owner, registry} from '../support/gate.js'

// The rows of machine work that run on a press, each with a real input.
const ACTIONS = {
  'desktop.inspect': {machine, application: 'Numbers'},
  'desktop.activate': {
    machine,
    application: 'Numbers',
    goal: 'Export the sheet.',
    steps: [{role: 'button', name: 'Export now'}]
  }
}

const leaves = value => (value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [String(value)])
// Everything that the card shows.
const shown = card =>
  [card.machine, card.target.id, card.text, ...card.addresses, ...card.fields.map(field => field.value)].join('\n')

describe('gate list line 72: with real inputs each of the actions through ask raises one card with every value on it, one press starts one thing, and a second press starts none', () => {
  for (const [action, input] of Object.entries(ACTIONS)) {
    test(`${action} through ask raises one card with every value on it, and only the first press starts it`, () => {
      const h = createHarness()
      const first = h.step(action, input, {requester: agent})
      assert.equal(first.ok, true, first.code)
      assert.equal(first.needs, 'press')
      const card = first.raise.card
      for (const value of leaves(input)) assert.ok(shown(card).includes(value), 'the card lacks ' + value)
      const handoff = h.raise(first)
      const pressed = h.press(handoff)
      assert.equal(pressed.ok, true, pressed.code)
      assert.equal(pressed.repeat, undefined)
      const again = h.press(handoff)
      assert.deepEqual(
        {ok: again.ok, repeat: again.repeat, reservation: again.reservation},
        {ok: true, repeat: first.operation, reservation: undefined}
      )
    })
  }
})

test('a goal and a step with a hidden character are refused before a card', () => {
  const hidden = '\u202e'
  for (const action of ['desktop.activate']) {
    const input = ACTIONS[action]
    const h = createHarness()
    for (const [over, at] of [
      [{goal: input.goal + hidden}, 'goal'],
      [{steps: [{...input.steps[0], name: 'Send' + hidden}]}, 'steps']
    ]) {
      const answer = h.step(action, {...input, ...over})
      assert.deepEqual(
        {ok: answer.ok, code: answer.code, at: answer.at, raise: answer.raise},
        {ok: false, code: 'text_not_displayable', at, raise: null},
        action + ' ' + at
      )
    }
  }
})

describe('desktop.inspect in a turn of the owner raises one card, before and after outside text came in', () => {
  test('desktop.inspect in a turn of the owner raises one card, before and after outside text came in', () => {
    for (const flagged of [false, true]) {
      const answer = createHarness().step('desktop.inspect', ACTIONS['desktop.inspect'], {flagged})
      assert.equal(answer.needs, 'press', 'flagged ' + flagged)
      assert.equal(answer.raise.card.action, 'desktop.inspect')
    }
  })
})

test('screens.control has its field and stands in the turns of the owner', () => {
  const answer = createHarness().step('screens.control', {machine})
  assert.equal(answer.ok, true, answer.code)
  assert.deepEqual(answer.target, {kind: 'machine', id: machine, revision: null})
  const offered = requester =>
    registry
      .summaryFor({actions: new Set(['screens.control']), scopes: new Set(['owner'])}, requester)
      .map(row => row.id)
  assert.deepEqual(offered(owner), ['screens.control'])
  assert.deepEqual(offered(agent), [])
})
