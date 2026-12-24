import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {Hub} from '../../hub/core.js'
import {tempFolder} from '../support/temp.js'

test('a hub starts on a folder that holds only the mark of the first start', t => {
  const dir = tempFolder(t)
  const v1 = {workspace: 'w', account: 'a', state: 'cleaned', folder: null}
  writeFileSync(join(dir, 'luma.json'), JSON.stringify({v1}))

  const hub = new Hub(dir, {name: 'Ada'})
  hub.save()

  const saved = JSON.parse(readFileSync(join(dir, 'luma.json'), 'utf8'))
  assert.deepEqual(saved.v1, v1)
  assert.deepEqual([saved.devices, saved.jobs, saved.timers, saved.network], [[], [], [], null])
  assert.equal(saved.profile.name, 'Ada')
  assert.equal(saved.accounts[0].name, 'Ada')
})
