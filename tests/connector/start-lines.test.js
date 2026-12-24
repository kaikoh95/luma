// Contract 4H and Contract 6.2: the wrapping key in the start line, and the start lines of the two apps. The native
// sources are read as text: nothing of Swift or C# is compiled or started here.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {PassThrough} from 'node:stream'
import {parentPipe} from '../../hub/parent-pipe.js'
import {random} from '../support/clock.js'

const bytes = random('start-lines')
const secret = () => bytes(32).toString('base64url')
const line = more => ({
  type: 'start',
  token: secret(),
  proof: secret(),
  instance: '5b0c1f6e-8a52-4d0b-9c1e-2f4a6b8c0d1e',
  linkKey: null,
  ...more
})

async function read(written) {
  const input = new PassThrough()
  const pipe = parentPipe(input)
  input.write(`${JSON.stringify(written)}\n`)
  try {
    return await pipe.start({timeout: 1000})
  } finally {
    pipe.close()
  }
}

test('the start line with and without a wrapping key is read as written', async () => {
  const wrapKey = bytes(32).toString('base64')
  const withKey = line({wrapKey})
  assert.deepEqual(await read(withKey), withKey)
  assert.equal((await read(line({wrapKey: null}))).wrapKey, null)
  assert.equal((await read(line())).wrapKey, null)
  // A key of another length is no key: the hub must not start with it.
  await assert.rejects(read(line({wrapKey: bytes(16).toString('base64')})), /no_start_line/)
})

test('the start lines of both apps, read as text, carry the Node flags of the packages', () => {
  const text = name => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8').replace(/[",]/g, '')
  for (const name of ['mac/Launcher/Hub.swift', 'windows/Coordinator.cs', 'scripts/package-coordinator.py']) {
    assert.ok(text(name).includes('--no-maglev-osr --disable-sigusr1'), name)
  }
  // The Mac app hands the key of the host's secrets to the hub, from the keychain item of its own service.
  assert.ok(
    text('mac/Launcher/App.swift').includes('wrapKey: { LinkKey.read(profile: Luma.profile service: LinkKey.host) }')
  )
  assert.ok(text('mac/Launcher/LinkKey.swift').includes('static let host = io.kaikoh.luma.host'))
})
