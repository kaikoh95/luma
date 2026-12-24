// Contract 4I: seal(), which the start of the hub calls after the first start.
import assert from 'node:assert/strict'
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {MacLink} from '../../hub/mac-link.js'
import {device, pin, token} from '../support/link.js'
import {tempFolder} from '../support/temp.js'

const opened = async (dir, key) => {
  const link = new MacLink(dir)
  await link.load({key})
  return link
}

test('without a key the file keeps its bytes, with one the credential is sealed, and a sealed file with a wrong key is locked, keeps its bytes and sends nothing', async t => {
  const dir = tempFolder(t)
  const as = device(1)
  const file = join(dir, 'mac-link.json')
  const plain = JSON.stringify({
    host: '10.0.0.2',
    port: 9044,
    // Another digit than the token's, so that the search for the token below finds the token alone.
    pin: pin(2),
    id: as.id,
    name: as.name,
    accountName: 'Owner',
    token: token(1)
  })
  writeFileSync(file, plain, {mode: 0o600})
  const key = Buffer.alloc(32, 3)

  assert.deepEqual(await (await opened(dir, null)).seal(), {ok: false, code: 'no_key'})
  assert.equal(readFileSync(file, 'utf8'), plain)
  assert.equal(existsSync(join(dir, 'mac-link.sealed')), false)

  assert.deepEqual(await (await opened(dir, key)).seal(), {ok: true})
  const sealed = readFileSync(file, 'utf8')
  assert.equal(sealed.includes(token(1)), false)
  assert.equal(typeof JSON.parse(sealed).sealed, 'string')
  assert.equal('token' in JSON.parse(sealed), false)

  const again = await opened(dir, key)
  assert.equal(again.connected, true)
  assert.equal(again.info.id, as.id)

  const wrong = await opened(dir, Buffer.alloc(32, 4))
  assert.deepEqual([wrong.locked, wrong.connected, wrong.info], [true, false, null])
  await assert.rejects(wrong.call('state'), {status: 409})
  assert.equal(readFileSync(file, 'utf8'), sealed)
})
