import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {render} from '../../scripts/action-tools.js'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

test('the committed tool file equals a freshly generated one byte for byte', () => {
  const committed = readFileSync(new URL('../../hub/connector-tools.js', import.meta.url))
  assert.equal(hash(committed), hash(Buffer.from(render())), 'hub/connector-tools.js differs from a generated one')
})
