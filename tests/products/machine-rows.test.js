import {describe, test} from 'node:test'
import assert from 'node:assert/strict'
import {agent, createHarness, machine, owner, registry} from '../support/gate.js'

const address = 'https://shop.example.com/cart'
// The seven rows of machine work that run on a press, each with a real input.
const ACTIONS = {
  'browser.read': {machine, tab: 'tab_shop', revision: 7777, address},
  'browser.act': {
    machine,
    tab: 'tab_shop',
    revision: 7777,
    address,
    goal: 'Send the order form.',
    steps: [{op: 'type', role: 'textbox', name: 'Your name', text: 'Ada Lovelace'}]
  },
  'beam.read': {machine, tab: 'beam_key_9', address},
  'beam.act': {
    machine,
    tab: 'beam_key_9',
    address,
    goal: 'Fill the delivery note.',
    steps: [{op: 'fill', role: 'textbox', name: 'Delivery note', text: 'Leave it at the door.'}]
  },
  'beam.replay': {machine, tab: 'new', workflow: 'flow_weekly', revision: 4242, address, from: 3},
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
  for (const action of ['browser.act', 'beam.act', 'desktop.activate']) {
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

describe('desktop.inspect in a turn of the owner raises one card, before and after outside text came in. browser.read and beam.read raise none', () => {
  test('desktop.inspect in a turn of the owner raises one card, before and after outside text came in', () => {
    for (const flagged of [false, true]) {
      const answer = createHarness().step('desktop.inspect', ACTIONS['desktop.inspect'], {flagged})
      assert.equal(answer.needs, 'press', 'flagged ' + flagged)
      assert.equal(answer.raise.card.action, 'desktop.inspect')
    }
  })

  test('browser.read and beam.read raise no card in a turn of the owner, before and after outside text came in', () => {
    for (const flagged of [false, true])
      for (const action of ['browser.read', 'beam.read']) {
        const answer = createHarness().step(action, ACTIONS[action], {flagged})
        assert.deepEqual([answer.ok, answer.needs, answer.raise], [true, 'none', null], action + ' ' + flagged)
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

test('browser.list from a connection or a run that one started is refused with needs_person', () => {
  const h = createHarness()
  const answer = h.step('browser.list', {machine}, {requester: agent})
  assert.deepEqual([answer.ok, answer.code], [false, 'needs_person'])
  const run = {...agent, kind: 'run', id: 'run_of_agent'}
  assert.equal(h.step('browser.list', {machine}, {requester: run}).code, 'needs_person')
})

test('browser.list in a turn of the owner raises no card', () => {
  const answer = createHarness().step('browser.list', {machine})
  assert.deepEqual([answer.ok, answer.needs, answer.raise], [true, 'none', null])
})
