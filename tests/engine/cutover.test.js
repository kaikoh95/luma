// Contract 5.1: what hub/cutover.js loads and writes without the connector, and what it hands the door from today's
// hub. This file imports nothing of the door, so that a load of one of its modules shows.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readdirSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {connectorPorts, openEngine} from '../../hub/cutover.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {clock, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

// What the door alone brings in. The channel and the launcher's reader are loaded by the parts of every host.
const ofDoor = /\/connector-(door|socket|peer|setup|watch|proof|challenge|rows|gates|gate-results)\.js$/

test('without connector: no file, no socket, no module of it is loaded', async t => {
  const loaded = []
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const found = next(specifier, context)
      if (ofDoor.test(found.url)) loaded.push(found.url)
      return found
    }
  })
  t.after(() => hooks.deregister())
  const opening = async connector => {
    const dir = tempFolder(t)
    const opened = await openEngine({
      dir,
      engine: {
        classes: {notes: 'v1'},
        account: '11111111-1111-4111-8111-111111111111',
        workspace: 'ws_1',
        program: 'test',
        connector,
        ports: {products: {}, clock: clock({at: 1_800_000_000_000}), random: random('cutover')},
        secrets: hostSecrets({dir, wrapKey: random('wrap')(32)})
      }
    })
    t.after(() => opened.close())
    return {dir, opened}
  }
  for (const connector of [undefined, false]) {
    const {dir, opened} = await opening(connector)
    assert.equal(opened.fault, null)
    // The secrets are the test's own: nothing of a door is beside them.
    assert.deepEqual(readdirSync(dir).sort(), ['engine', 'secrets'])
    assert.equal('agents' in opened.door.info(), false)
    await assert.rejects(opened.door.handle({surface: 'app', body: {entry: 'agents.list', input: {}}}), {
      code: 'invalid_input'
    })
    await opened.close()
  }
  assert.deepEqual(loaded, [])
  // The hook does see them: with the connector the same start loads the door.
  await opening({
    identity: () => ({signedIn: false, account: null, registration: null}),
    socket: () => ({sync: async () => {}, close: async () => {}})
  })
  assert.ok(loaded.some(url => url.endsWith('/connector-door.js')))
})

test('send: a send of hub/cloud.js that fails with relayStatus 403, with 429 and with none gives status 403, 429 and 0, and the key is read at each call. identity: no universeAccount is account null with the registration', async () => {
  const sent = []
  let relayStatus, data
  const cloud = {
    signedIn: true,
    async send(body, options) {
      sent.push([body, options.timeout])
      throw Object.assign(new Error('failed'), {status: 503, relayStatus})
    }
  }
  const ports = connectorPorts({cloud, data: () => data, site: 'https://portal.example'})
  for (const [status, key] of [
    [403, 'first'],
    [429, 'second'],
    [undefined, 'third']
  ]) {
    relayStatus = status
    data = {key}
    await assert.rejects(ports.send({op: 'startGrant'}), {status: status ?? 0})
    assert.deepEqual(sent.at(-1), [{op: 'startGrant', key}, 8000])
  }
  data = {machineId: 'registration_1'}
  assert.deepEqual(ports.identity(), {signedIn: true, account: null, registration: 'registration_1'})
})
