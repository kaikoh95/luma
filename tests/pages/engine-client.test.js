import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createClient} from '../../web/engine-client.js'

test('call with once true makes one request: no answer, 429 and 5xx go to the caller at once, with status 0 where there was no answer', async () => {
  for (const [status, expected] of [
    [undefined, 0],
    [429, 429],
    [500, 500],
    [503, 503]
  ]) {
    let sent = 0
    const client = createClient({
      surface: 'app',
      send: async () => {
        sent++
        throw Object.assign(new Error('lost'), {status})
      }
    })
    await assert.rejects(client.call('agents.list', {}, {once: true}), {status: expected})
    assert.equal(sent, 1)
  }
})

test('the client has the field surface that it was given', () => {
  assert.equal(createClient({surface: 'portal', send: async () => ({})}).surface, 'portal')
})
