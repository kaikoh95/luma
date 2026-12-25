import test from 'node:test'
import assert from 'node:assert/strict'
import {pieces} from '../../web/universe-map.js'

test('A long dashed way is drawn as short pieces cut after whole dashes, a shared stretch once', () => {
  const made = pieces(['M 0 0 V 600', 'M 0 0 V 600 L 30 600'], 6)
  assert.deepEqual(made, ['M 0 0 L 0 240', 'M 0 240 L 0 480', 'M 0 480 L 0 600', 'M 0 600 L 30 600'])
})
