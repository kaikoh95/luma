import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import test from 'node:test'
import {oldTmux, openTerminal} from '../../hub/tmux-client.js'

// A made-up tmux server: one session with one client that is not ours.
function madeUp(version = '3.5') {
  const sessions = new Map([['$1', {created: '1000', clients: new Set(['other'])}]])
  const calls = [],
    written = []
  let next = 500
  const io = {
    os: 'darwin',
    installed: () => true,
    async run(file, args) {
      calls.push(args)
      return {stdout: `$1/1000/77/${version}\n`}
    },
    spawn(file, args) {
      calls.push(args)
      const child = new EventEmitter()
      Object.assign(child, {pid: next++, exitCode: null, signalCode: null})
      child.stdout = Object.assign(new EventEmitter(), {setEncoding() {}})
      const say = text => child.stdout.emit('data', text)
      const clients = sessions.get('$1').clients
      const leave = () => {
        if (!clients.delete(child)) return
        child.exitCode = 0
        child.emit('close')
      }
      child.stdin = Object.assign(new EventEmitter(), {
        write(command) {
          written.push(command)
          queueMicrotask(() =>
            say(`%begin 1 2 1\n77/${child.pid}/$1/1000/%3/80/24/0/control-mode,ignore-size,no-output\n%end 1 2 1\n`)
          )
        },
        end: () => queueMicrotask(leave)
      })
      child.kill = leave
      clients.add(child)
      queueMicrotask(() => say('%session-changed $1 work\n'))
      return child
    }
  }
  return {io, sessions, calls, written}
}
const open = (server, signal) =>
  openTerminal({platform: 'macos', id: '$1', created: '1000', authorized: () => true, signal}, server.io)

test('detach, refresh, reattach: the made-up server has the same session ID and its other client, and no new session', async () => {
  const server = madeUp()
  const first = await open(server)
  await first.detach()
  assert.deepEqual([...server.sessions.keys()], ['$1'])
  assert.deepEqual([...server.sessions.get('$1').clients], ['other'])
  const second = await open(server)
  assert.equal(server.sessions.get('$1').clients.size, 2)
  assert.ok(server.sessions.get('$1').clients.has('other'))
  await second.detach()
  assert.ok(server.calls.every(args => !args.includes('new-session') && !args.includes('kill-session')))
  assert.deepEqual([...server.sessions.keys()], ['$1'])
})

test('a tmux below 3.4 is refused with the sentence the page knows, and nothing attaches', async () => {
  const server = madeUp('3.3a')
  await assert.rejects(open(server), {message: oldTmux, status: 503})
  assert.equal(server.calls.length, 1)
})
