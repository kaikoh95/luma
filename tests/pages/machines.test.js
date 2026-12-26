// The list of machines and the page of one, as the app and the portal draw them.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {machineList, machinePage} from '../../web/machines.js'
import {updateWords} from '../../web/self-update.js'
import {fakeDocument} from './dom.js'

const device = (id, name, platform, more = {}) => ({
  id,
  name,
  platform,
  online: true,
  shared: false,
  accountId: 'owner',
  capabilities: [],
  ...more
})
const state = {
  account: {id: 'owner'},
  engine: {agents: {}},
  devices: [
    device('p1', 'Studio', 'macos', {online: false}),
    device('web1', 'Browser', 'web'),
    device('mac', 'Desk', 'macos'),
    device('s1', 'Loan', 'linux', {shared: true, accountName: 'Sam'})
  ],
  pool: {
    reserve: {cpu: 15, memory: 15, disk: 10},
    machines: [
      {id: 'p1', status: 'offline'},
      {
        id: 'mac',
        coordinator: true,
        status: 'ready',
        usage: {cpu: 6},
        metrics: {cores: 8},
        sampledAt: 1_000_000,
        pressure: []
      },
      {id: 's1', status: 'ready'}
    ]
  }
}

function host() {
  const document = fakeDocument({markup: true})
  const node = document.createElement('div')
  document.body.append(node)
  return node
}
const none = /Use machine|Chat on|Connect\b/

test('one row for each machine, the coordinator first, and a press opens it', () => {
  const node = host()
  const opened = []
  const draw = () => machineList(node, {state, open: id => opened.push(id)})
  draw()
  const rows = node.querySelectorAll('.machine-open')
  assert.deepEqual(
    rows.map(row => [row.querySelector('.machine-name').textContent, row.querySelector('.meta').textContent]),
    [
      ['Desk', 'Coordinator · Online'],
      ['Studio', 'Offline'],
      ['Loan', 'Online · Sam shared']
    ]
  )
  assert.doesNotMatch(node.textContent, none)
  rows[1].click()
  assert.deepEqual(opened, ['p1'])
  draw()
  assert.equal(node.querySelectorAll('.machine-open')[0], rows[0], 'a row stays while nothing in it changed')
})

test('the page of the coordinator, of a paired machine and of one that is gone', () => {
  const node = host()
  const draw = id => machinePage(node, {state, id, back: () => {}})
  draw('mac')
  assert.match(node.textContent, /Coordinator · Online/)
  assert.match(node.textContent, /Reserves · CPU 15% · Memory 15% · Storage warning at 10% free/)
  assert.match(node.textContent, /Updated /)
  assert.ok(node.querySelector('#connected-agents'))
  assert.doesNotMatch(node.textContent, none)
  draw('p1')
  assert.doesNotMatch(node.textContent, /Reserves/)
  assert.ok(node.querySelector('#connected-agents'))
  assert.doesNotMatch(node.textContent, none)
  draw('s1')
  assert.equal(node.querySelector('#connected-agents'), null)
  draw('nobody')
  assert.match(node.textContent, /This machine is no longer connected\./)
  assert.equal(node.querySelector('button').textContent.trim(), 'Constellation')
})

test('what a machine says of its Luma, first match first', () => {
  const mac = {platform: 'macos', online: true, shared: false}
  const luma = {version: '1.2.2', latest: '1.2.3', behind: true, can: true, updating: false, failed: false}
  const say = (more, on = mac, row = {}) => {
    const {text, action, sign} = updateWords(on, {...row, luma: {...luma, ...more}})
    return [text, action, sign]
  }
  assert.deepEqual(updateWords(mac, {}), {text: '', action: null, sign: false})
  assert.equal(updateWords(mac, {coordinator: true}).text, 'Update it on that machine once')
  assert.equal(updateWords({...mac, shared: true}, {coordinator: true}).text, '')
  assert.deepEqual(say({updating: true}, {...mac, online: false}), ['Updating…', null, false])
  assert.deepEqual(say({}, {...mac, online: false}), ['v1.2.2', null, false])
  assert.deepEqual(say({version: null}), ['Update it on that machine once', 'download', false])
  assert.deepEqual(say({version: null}, {...mac, platform: 'windows'}), ['', 'download', false])
  assert.deepEqual(say({}), ['v1.2.2 · v1.2.3 is out', 'update', true])
  assert.deepEqual(say({can: false}), ['v1.2.2 · v1.2.3 is out', 'download', true])
  assert.deepEqual(say({failed: true}), ['The update didn’t work. Luma is as it was.', 'update', true])
  assert.deepEqual(say({behind: false, failed: true}), ['v1.2.2', null, false])
})
