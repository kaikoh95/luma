// @ts-check
// Asks the macOS helper who is on the other end of an accepted unix socket.
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const limit = 16 * 1024
const wait = 1500

const id = value => Number.isSafeInteger(value) && value > 0

function parse(text) {
  try {
    const found = JSON.parse(text)
    if (
      id(found?.pid) &&
      Number.isSafeInteger(found.uid) &&
      found.uid >= 0 &&
      typeof found.path === 'string' &&
      found.path &&
      Array.isArray(found.chain) &&
      found.chain[0]?.pid === found.pid &&
      found.chain.every(one => id(one?.pid) && typeof one.path === 'string')
    )
      return found
  } catch {}
  return null
}

export function observePeer({helper = fileURLToPath(new URL('../mac/bin/luma-peer', import.meta.url))} = {}) {
  return socket =>
    new Promise(resolve => {
      const descriptor = socket?._handle?.fd
      if (process.platform !== 'darwin' || socket?.destroyed || !(descriptor >= 0)) return resolve(null)
      let child
      try {
        child = spawn(helper, [], {env: {}, stdio: ['ignore', 'pipe', 'ignore', socket]})
      } catch {
        return resolve(null)
      }
      const chunks = []
      let length = 0
      let refused = false
      const stop = () => {
        refused = true
        child.kill('SIGKILL')
        child.stdout?.destroy()
      }
      const timer = setTimeout(stop, wait)
      const done = answer => {
        clearTimeout(timer)
        resolve(answer)
      }
      child.stdout?.on('data', chunk => {
        length += chunk.length
        if (length > limit) stop()
        else chunks.push(chunk)
      })
      child.once('error', () => done(null))
      child.once('close', code => done(code === 0 && !refused ? parse(Buffer.concat(chunks).toString()) : null))
    })
}
