// Contract 6.4, THE OPPOSITE ORDER: a v1 computer that is linked to a coordinator without v1.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {seal, unseal} from '../../hub/cloud.js'
import {carrying, device} from '../support/link.js'

test('a v1 computer linked to a coordinator without v1 says so, keeps its link and its own data, and sends no write', async t => {
  const as = device(2, {relay: true})
  // The coordinator behind a made-up portal: it writes down each operation that reaches it.
  const reached = []
  let v1 = false
  const portal = async ({box}) => {
    const asked = unseal(box, as.hash, as.cloudPin, 'request')
    reached.push(asked.op)
    const data = asked.op === 'state' ? {self: as.id, jobs: [], devices: [], ...(v1 ? {v1: true} : {})} : {ok: true}
    return {box: seal({request: asked.request, status: 200, data}, as.hash, as.cloudPin, 'response')}
  }
  const {linked, dir} = carrying(t, {to: null, as, portal})
  const file = join(dir, 'mac-link.json')
  const before = readFileSync(file)
  const told = {status: 409, code: 'update_needed', message: 'Update Luma on your main computer'}

  await assert.rejects(linked.handle('state'), told)
  await assert.rejects(linked.handle('ask', {text: 'hello', target: as.id}), told)
  await assert.rejects(linked.madeLink.connector({v: 1}), {message: 'link_failed', status: 409})
  await linked.poll()
  assert.deepEqual(reached, ['state', 'state'])
  assert.equal(linked.link.connected, true)
  assert.deepEqual(readFileSync(file), before)

  // Once the main computer has v1 the same link carries on.
  v1 = true
  assert.equal((await linked.handle('state')).self, as.id)
  assert.deepEqual(await linked.handle('ask', {text: 'hello', target: as.id}), {ok: true})
  assert.deepEqual(reached.slice(2), ['state', 'ask'])
})
