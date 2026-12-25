import {test} from 'node:test'
import assert from 'node:assert/strict'
import {habitOf} from '../../hub/universe-habits.js'

const DAY = 86_400_000
const now = 100 * DAY
const asked = (day, more = {}) => ({
  chat: 'c' + day,
  at: day * DAY,
  text: 'Summarise the harbour mooring report',
  ok: true,
  workflow: null,
  offered: false,
  next: null,
  ...more
})
const of = (turns, more = {}) => habitOf({turns, workflows: [], known: [], now, ...more})

test('the same done well three times on two days proposes a workflow, and a no is remembered', () => {
  const found = of([asked(90), asked(90), asked(95)])
  assert.equal(found.turns.length, 3)
  assert.equal(of([asked(90), asked(90), asked(95)], {known: [found.sign]}), null)
  assert.equal(of([asked(90), asked(90), asked(90)]), null)
  assert.equal(of([asked(50), asked(90), asked(95)]), null)
  const corrected = {next: {at: 95 * DAY + 1000, text: 'no, only the dates'}}
  assert.equal(of([asked(90), asked(91), asked(95, corrected)]), null)
  assert.equal(of([asked(90), asked(91), asked(95)], {workflows: [{id: 'w', title: 'Harbour report'}]}), null)
})

test('a used workflow that was corrected twice proposes a change of it', () => {
  const corrected = day => asked(day, {workflow: 'w', next: {at: day * DAY + 1000, text: 'only the dates'}})
  const found = of([corrected(90), corrected(91)], {workflows: [{id: 'w', title: 'Harbour'}]})
  assert.equal(found.automation, 'w')
})
