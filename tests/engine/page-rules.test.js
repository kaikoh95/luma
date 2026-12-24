// The address rule of the reader, a task tab and Beam, and the installed browser that a task tab is started with.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {browserDiscovery} from '../../hub/agent-browser.js'
import {browserAddress, browserPage, publicPage} from '../../hub/page-read.js'

const resolver = address => ({
  resolve: async (_name, type) => (type === 'A' ? [address] : []),
  cancel() {}
})

test('a private, loopback or local address is refused, by its name and by what the name resolves to', async () => {
  for (const address of ['127.0.0.1', '10.0.0.5', '192.168.1.2', '169.254.169.254'])
    await assert.rejects(browserAddress('shop.example.com', resolver(address)))
  await assert.rejects(browserAddress('luma.local', resolver('93.184.216.34')))
  assert.equal(await browserAddress('shop.example.com', resolver('93.184.216.34')), '93.184.216.34')
  for (const page of ['https://127.0.0.1/', 'https://localhost/', 'https://shop.example.com:9043/'])
    assert.throws(() => publicPage(page))
  assert.throws(() => browserPage('https://192.168.1.2/?q=1'))
})

const systems = [
  ['darwin', {HOME: '/Users/a'}],
  ['win32', {ProgramFiles: 'C:\\Program Files', SystemRoot: 'C:\\Windows'}],
  ['linux', {}]
]

test('a task tab is started with an installed browser on Mac, Windows and Linux, and with none it is refused', async () => {
  for (const [platform, env] of systems) {
    const found = browserDiscovery({platform, env, exists: () => true, exec: async () => ({stdout: ''}), now: () => 0})
    assert.match(await found.executable(), /chrome/i, platform)
    const none = browserDiscovery({platform, env, exists: () => false, exec: async () => ({stdout: ''}), now: () => 0})
    await assert.rejects(none.executable(), {status: 409}, platform)
  }
})
