// What a notification of the portal says, and when there is one.
import assert from 'node:assert/strict'
import test from 'node:test'
import {agentAlerts} from '../../site/public/workspace-alerts.js'

test('a turn that ends while the tab is hidden says so without a title, machine or detail', async () => {
  const shown = []
  class Notice {
    static permission = 'granted'
    constructor(title, options) {
      shown.push([title, options.body])
    }
  }
  const page = {hidden: false}
  const toggle = {setAttribute() {}}
  const alerts = agentAlerts({card: {}, toggle, info: {}, open() {}, page, Notice})
  let turn = {id: 't', state: 'running', text: 'private words'}
  let emit
  alerts.watch({on: listener => (emit = listener), chat: () => ({head: {title: 'Secret plan'}, turns: [{turn}]})})
  await toggle.onclick({isTrusted: true})
  emit('c')
  assert.equal(alerts.hidden(), false)
  page.hidden = true
  turn = {...turn, state: 'done'}
  emit('c')
  emit('c')
  assert.deepEqual(shown, [['Luma', 'A task finished.']])
})
