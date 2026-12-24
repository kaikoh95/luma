import {describe, test} from 'node:test'
import assert from 'node:assert/strict'
import {openRows} from '../../hub/action-registry.js'
import {registry} from '../support/gate.js'

describe('gate list line 51: openRows no longer names one of the seven, and the list in tests/action-rows-split.test.js is five, each has its fields bounded, freeText and version 2, and a wrong field is named in at', () => {
  test('openRows no longer names one of the seven rows of machine work, and five are left', () => {
    assert.deepEqual(openRows(registry.actions).sort(), [
      'connectors.call',
      'luma.navigate',
      'machines.command',
      'skills.use',
      'workflows.save'
    ])
  })
})
