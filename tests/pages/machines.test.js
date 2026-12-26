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

test('the switch Open Luma at login, by the word of the Mac', t => {
  const node = host()
  // The part of the update uses the page's global document.
  globalThis.document = node.ownerDocument
  // As the Mac's own app: its address, and the handler that opens System Settings.
  const posted = []
  globalThis.location = {hostname: '127.0.0.1', pathname: '/'}
  globalThis.webkit = {messageHandlers: {lumaLogin: {postMessage: word => posted.push(word)}}}
  t.after(() => ['document', 'location', 'webkit'].forEach(name => delete globalThis[name]))
  const pressed = []
  const screens = []
  let reachable = true
  const update = {
    local: true,
    refresh: () => {},
    call: async (entry, input) => pressed.push([entry, input]),
    desktop: id => (reachable ? () => screens.push(id) : undefined)
  }
  const draw = login => {
    const machines = state.pool.machines.map(row => (row.id === 'mac' ? {...row, luma: {login}} : row))
    machinePage(node, {state: {...state, pool: {...state.pool, machines}}, id: 'mac', back: () => {}, update})
  }
  const flip = () => node.querySelector('[role=switch]')
  const says = () => node.querySelector('.machine-login').textContent
  draw(null)
  assert.equal(node.querySelector('.machine-login'), null)
  draw('off')
  assert.equal(flip().getAttribute('aria-checked'), 'false')
  flip().click()
  assert.deepEqual(pressed, [['login.set', {machine: 'mac', on: true}]])
  draw('off')
  assert.equal(flip().getAttribute('aria-checked'), 'true', 'it waits for the word')
  draw('on')
  assert.equal(flip().getAttribute('aria-checked'), 'true')
  assert.equal(flip().getAttribute('aria-busy'), 'false')
  draw('approve')
  assert.equal(flip().getAttribute('aria-checked'), 'false')
  assert.equal(node.querySelector('.machine-login > .btn'), null)
  assert.doesNotMatch(says(), /Login Items|blocking/)
  flip().click()
  assert.equal(flip().getAttribute('aria-checked'), 'false')
  assert.match(says(), /Allow Luma in Login Items\. This turns on by itself\./)
  assert.deepEqual(posted, ['settings'])
  assert.equal(pressed.length, 1, 'the hub is not asked to open anything')
  draw('on')
  assert.equal(flip().getAttribute('aria-checked'), 'true')
  assert.doesNotMatch(says(), /Login Items/)
  // Anywhere else.
  globalThis.location = {hostname: 'luma.example.org', pathname: '/'}
  draw('approve')
  flip().click()
  assert.match(says(), /macOS is blocking this\. Allow Luma on Desk first\./)
  node.querySelector('.machine-login > .btn').click()
  assert.deepEqual([screens, posted.length], [['mac'], 1])
  reachable = false
  draw('off')
  draw('approve')
  flip().click()
  assert.match(says(), /blocking/)
  assert.equal(node.querySelector('.machine-login > .btn'), null)
  draw('helper')
  assert.equal(flip(), null)
  assert.match(says(), /The login helper opens Luma\./)
})

test('what a machine says of its Luma, first match first', () => {
  const mac = {platform: 'macos', online: true, shared: false}
  const luma = {version: '1.2.2', latest: '1.2.3', behind: true, can: true, updating: false, failed: false}
  const say = (more, on = mac, row = {}) => {
    const {text, action, sign} = updateWords(on, {...row, luma: {...luma, ...more}})
    return [text, action, sign]
  }
  assert.deepEqual(updateWords(mac, {}), {text: '', action: null, sign: false})
  assert.equal(updateWords(mac, {coordinator: true}).text, 'Open Luma on it to update')
  assert.equal(updateWords({...mac, shared: true}, {coordinator: true}).text, '')
  assert.deepEqual(say({updating: true}, {...mac, online: false}), ['Updating…', null, false])
  assert.deepEqual(say({}, {...mac, online: false}), ['v1.2.2', null, false])
  assert.deepEqual(say({version: null}), ['Open Luma on it to update', 'download', false])
  assert.deepEqual(say({version: null}, {...mac, platform: 'windows'}), ['', 'download', false])
  assert.deepEqual(say({}), ['v1.2.2 · v1.2.3 is out', 'update', true])
  assert.deepEqual(say({can: false}), ['v1.2.2 · v1.2.3 is out', 'download', true])
  assert.deepEqual(say({failed: true}), ['The update didn’t work. Luma is as it was.', 'update', true])
  assert.deepEqual(say({behind: false, failed: true}), ['v1.2.2', null, false])
})
