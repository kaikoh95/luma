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

test('the choice of alerts is kept in the browser: a reload has them on again, and turning them off forgets it', async () => {
  const held = new Map()
  const store = {getItem: k => held.get(k) ?? null, setItem: (k, v) => held.set(k, v), removeItem: k => held.delete(k)}
  class Notice {
    static permission = 'granted'
  }
  const make = () => {
    const toggle = {setAttribute() {}, textContent: ''}
    const alerts = agentAlerts({card: {}, toggle, info: {}, open() {}, page: {hidden: true}, Notice, store})
    alerts.sync(true)
    return {toggle, alerts}
  }
  const first = make()
  assert.notEqual(first.toggle.textContent, 'On')
  await first.toggle.onclick({isTrusted: true})
  assert.equal(make().toggle.textContent, 'On')
  await first.toggle.onclick({isTrusted: true})
  assert.notEqual(make().toggle.textContent, 'On')
})
