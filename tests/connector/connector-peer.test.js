// Contract 5.28, the peer: where hub/connector-peer.js takes its helper from on each system. The helper is a double
// that keeps how it was started and answers one line, so no test starts a process.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {sep} from 'node:path'
import {observePeer} from '../../hub/connector-peer.js'

const socket = {_handle: {fd: 7}, destroyed: false}
const answer = {
  pid: 40,
  uid: 1000,
  path: '/usr/bin/agent',
  chain: [
    {pid: 40, path: '/usr/bin/agent'},
    {pid: 1, path: '/sbin/init'}
  ]
}

// What spawn of node:child_process gives, as far as observePeer uses it. missing: the file is not there, which Node
// reports as an 'error' on the child.
function helpers({line = JSON.stringify(answer) + '\n', missing = false} = {}) {
  const started = []
  const spawn = (file, args, options) => {
    started.push({file, args, options})
    const child = Object.assign(new EventEmitter(), {
      stdout: Object.assign(new EventEmitter(), {destroy() {}}),
      kill() {}
    })
    queueMicrotask(() => {
      if (missing) return child.emit('error', Object.assign(new Error('spawn ENOENT'), {code: 'ENOENT'}))
      child.stdout.emit('data', Buffer.from(line))
      child.emit('close', 0)
    })
    return child
  }
  return {started, spawn}
}

const ends = (file, ...parts) => file.endsWith(sep + parts.join(sep))

test("on Linux the helper is taken from linux/bin, and without it the answer is null. The Mac's answers are as before", async () => {
  const linux = helpers()
  assert.deepEqual(await observePeer({platform: 'linux', spawn: linux.spawn})(socket), answer)
  assert.equal(linux.started.length, 1)
  assert.ok(ends(linux.started[0].file, 'linux', 'bin', 'luma-peer'))
  assert.deepEqual(linux.started[0].args, [])
  assert.deepEqual(linux.started[0].options.env, {})
  assert.equal(linux.started[0].options.stdio[3], socket)

  const none = helpers({missing: true})
  assert.equal(await observePeer({platform: 'linux', spawn: none.spawn})(socket), null)
  assert.equal(none.started.length, 1)

  const mac = helpers()
  assert.deepEqual(await observePeer({platform: 'darwin', spawn: mac.spawn})(socket), answer)
  assert.ok(ends(mac.started[0].file, 'mac', 'bin', 'luma-peer'))
  assert.equal(mac.started[0].options.stdio[3], socket)

  const long = helpers({line: JSON.stringify({...answer, path: '/' + 'a'.repeat(16 * 1024)}) + '\n'})
  assert.equal(await observePeer({platform: 'darwin', spawn: long.spawn})(socket), null)

  const windows = helpers()
  assert.equal(await observePeer({platform: 'win32', spawn: windows.spawn})(socket), null)
  assert.equal(windows.started.length, 0)

  const handed = helpers()
  await observePeer({helper: '/opt/luma/peer', platform: 'linux', spawn: handed.spawn})(socket)
  assert.equal(handed.started[0].file, '/opt/luma/peer')
})
