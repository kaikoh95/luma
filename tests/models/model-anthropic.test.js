import assert from 'node:assert/strict'
import test from 'node:test'
import {createAnthropic} from '../../hub/model-anthropic.js'

const spec = {
  route: {connection: 'c', model: 'claude-x', effort: null},
  parts: [{name: 'request', text: 'Hi'}],
  tools: []
}
const ran = async (adapter, signal = new AbortController().signal) => {
  for await (const _ of adapter.ask(spec, {signal}));
}

test('An answer may be as long as the provider says the model can write, asked once, and a large request is sent', async () => {
  const asked = [],
    sent = []
  const fetcher = async (url, options) => {
    if (!options.method) {
      asked.push(url)
      return Response.json({max_tokens: 128000})
    }
    sent.push(JSON.parse(options.body))
    return new Response('event: message_stop\ndata: {"type":"message_stop"}\n\n')
  }
  const adapter = createAnthropic({fetcher, open: async () => ({key: 'synthetic'})})
  spec.parts[0].text = 'x'.repeat(300_000)
  await ran(adapter)
  await ran(adapter)
  assert.equal(asked.length, 1)
  assert.deepEqual(
    sent.map(body => [body.max_tokens, body.messages[0].content[0].text.length]),
    [
      [128000, 300_000],
      [128000, 300_000]
    ]
  )
})
