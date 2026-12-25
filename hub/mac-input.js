// @ts-check
// The one running helper that makes the inputs of a shared screen, in order. A program per click made every click
// wait for a start. A session's AbortSignal is its only identity here, as in mac-frames.js.
import {spawn} from 'node:child_process'
import {homedir} from 'node:os'

const most = 65536
// What the helper has after its pipe closed to finish the press or the character it is making, and to let go of the
// button and of held modifier keys.
const leaving = 3000

export function macInput(executable, {launch = spawn, timeoutMs = 6000} = {}) {
  let live
  return (command, signal) => {
    if (!signal || signal.aborted) return Promise.reject(new Error('Screen session ended.'))
    if (live?.signal !== signal || live.closed()) {
      live?.stop()
      const child = launch(executable, ['--inputs'], {
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8'}
      })
      live = worker(child, signal, timeoutMs)
    }
    return live.send(command)
  }
}

// One command waits for its answer before the next is written. An answer that does not come leaves it unknown
// whether the input was made: that is an error, never a plain "no".
function worker(child, signal, timeoutMs) {
  let closed = false
  let pending
  let timer
  let held = ''
  let queue = Promise.resolve()
  function stop() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    pending?.reject(new Error('The input helper stopped.'))
    pending = undefined
    child.stdin.end()
    if (child.exitCode == null) {
      const kill = setTimeout(() => child.kill('SIGKILL'), leaving)
      kill.unref?.()
      child.once('exit', () => clearTimeout(kill))
    }
  }
  signal.addEventListener('abort', stop, {once: true})
  child.on('error', stop)
  child.once('exit', stop)
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  child.stdout.on('data', chunk => {
    held += chunk
    const end = held.indexOf('\n')
    if (!pending || held.length > most || (end >= 0 && end !== held.length - 1)) return stop()
    if (end < 0) return
    let reply
    try {
      reply = JSON.parse(held)
    } catch {
      return stop()
    }
    held = ''
    clearTimeout(timer)
    pending.resolve(reply)
    pending = undefined
  })
  function write(command) {
    if (closed) return Promise.reject(new Error('The input helper stopped.'))
    return new Promise((resolve, reject) => {
      pending = {resolve, reject}
      timer = setTimeout(stop, timeoutMs)
      child.stdin.write(JSON.stringify(command) + '\n')
    })
  }
  return {
    signal,
    stop,
    closed: () => closed,
    send(command) {
      const made = queue.then(() => write(command))
      queue = made.catch(() => {})
      return made
    }
  }
}
