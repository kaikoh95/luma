// The reader of one turn (Contract 5.14, 2) over the real client and the scripted clock.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createClient} from '../../web/engine-client.js'
import {createReader, open, PACES} from '../../web/turn-stream.js'
import {clock as scripted} from '../support/clock.js'

async function quiet() {
  do await new Promise(setImmediate)
  while (process.getActiveResourcesInfo().includes('Immediate'))
}

test('a read with no answer, which the client reports with status 0, is a loss and never the end', async () => {
  const time = scripted({at: 0})
  const asked = []
  // Nothing answers: every request fails as a fetch does when the network is gone.
  const send = async entry => {
    asked.push(entry)
    throw new TypeError('Failed to fetch')
  }
  const client = createClient({send, surface: 'app', clock: time, uuid: () => 'key'})
  const history = {
    page: (input, signal) => client.call('chats.page', input, {signal, once: true}),
    list: (input, signal) => client.call('chats.list', input, {signal, once: true}),
    text: (input, signal) => client.call('chats.text', input, {signal, once: true})
  }
  const reader = createReader({client, history, clock: time, paces: PACES.app, hidden: () => false})
  const turn = {id: 'turn_1', chat: 'c1', operation: 'op_1', state: 'running', paused: false, answer: null}
  const links = []
  const stop = reader.watch('c1', {...turn, steps: [], cards: [], activity: {revision: 0}}, live => {
    if (links.at(-1) !== live.link) links.push(live.link)
  })
  assert.equal(open(turn).link, 'live')
  for (let i = 0; i < 20; i++) {
    await quiet()
    await time.advance(500)
  }
  await quiet()
  assert.deepEqual(links, ['live', 'behind', 'reconnecting'])
  assert.ok(asked.filter(entry => entry === 'inspect').length >= 3)
  stop()
  reader.close()
})
