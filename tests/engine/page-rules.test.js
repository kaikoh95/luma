// The address rule of the reader.
import assert from 'node:assert/strict'
import {test} from 'node:test'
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
