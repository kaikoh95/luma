// A program that Luma starts finds its own sign-in by the name of the account, also where the hub was started without one.
import assert from 'node:assert/strict'
import {userInfo} from 'node:os'
import {test} from 'node:test'
import {environment} from '../../hub/program-run.js'

test('a program gets the name of the account, also when the hub has none', t => {
  const kept = {USER: process.env.USER, LOGNAME: process.env.LOGNAME}
  t.after(() => {
    for (const [key, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  delete process.env.USER
  delete process.env.LOGNAME
  const env = environment('/opt/tool/claude', '/home/a')
  const {username} = userInfo()
  assert.deepEqual([env.USER, env.LOGNAME, env.HOME], [username, username, '/home/a'])
})
