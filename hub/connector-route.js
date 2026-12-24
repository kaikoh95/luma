// Contract X, the launcher's side of the private socket: where it is, what it may list and how to reach it. A reader
// that trusts nothing it finds. It imports Node's own modules and nothing of Luma, and it writes nothing.
import {closeSync, constants, fstatSync, lstatSync, openSync, readSync} from 'node:fs'
import {createConnection} from 'node:net'
import {homedir} from 'node:os'
import {dirname, join, posix, win32} from 'node:path'

const FILE_BYTES = 65536,
  PATH_BYTES = 103

// The default folder is the rule of hub/portable.js, written again because nothing of Luma is imported here.
export function dataFolder({env = process.env, platform = process.platform, home = homedir()} = {}) {
  if (env.LUMA_HOME) return env.LUMA_HOME
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'Luma')
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA
    return win32.join(local && win32.isAbsolute(local) ? local : win32.join(home, 'AppData', 'Local'), 'Luma', 'Hub')
  }
  const data = env.XDG_DATA_HOME
  return posix.join(data && posix.isAbsolute(data) ? data : posix.join(home, '.local', 'share'), 'luma')
}

// The JSON of a plain file of this user that no other can reach, else null. It is judged on the file that was opened,
// which is never a link, and a pipe in its place does not make the reader wait.
function privateJson(path, uid) {
  let fd = null
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > FILE_BYTES || stat.uid !== uid || stat.mode & 0o077) return null
    const held = Buffer.alloc(FILE_BYTES + 1)
    let size = 0,
      read
    while (size < held.length && (read = readSync(fd, held, size, held.length - size, null)) > 0) size += read
    return size > FILE_BYTES ? null : JSON.parse(held.toString('utf8', 0, size))
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

// door.sock of mode 0600 in a folder of mode 0700, both of this user and neither a link.
function privateSocket(path, uid) {
  if (typeof path !== 'string' || Buffer.byteLength(path) > PATH_BYTES || path !== join(dirname(path), 'door.sock'))
    return false
  if (!path.startsWith('/')) return false
  try {
    const folder = lstatSync(dirname(path)),
      socket = lstatSync(path)
    return (
      folder.isDirectory() &&
      folder.uid === uid &&
      (folder.mode & 0o777) === 0o700 &&
      socket.isSocket() &&
      socket.uid === uid &&
      (socket.mode & 0o777) === 0o600
    )
  } catch {
    return false
  }
}

export function readRoute(folder, {uid = process.getuid?.()} = {}) {
  const route = privateJson(join(folder, 'connector-route.json'), uid)
  if (route?.v !== 1) return null
  if (route.state === 'off') return {state: 'off'}
  return route.state === 'on' && privateSocket(route.path, uid) ? {state: 'on', path: route.path} : null
}

export function readNames(folder, label, {uid = process.getuid?.()} = {}) {
  const file = privateJson(join(folder, 'connector-names.json'), uid)
  if (file?.v !== 1 || !file.labels || !Object.hasOwn(file.labels, label)) return null
  const names = file.labels[label]
  return Array.isArray(names) ? names.filter(name => typeof name === 'string') : null
}

// A socket as the stream of a channel: one message to a line. A line over 'most' bytes closes it.
export function streamOf(socket, most = Infinity) {
  // An error ends the lines, where the close of the channel follows from it.
  socket.on('error', () => {})
  return {
    send(line) {
      if (socket.writable) socket.write(line + '\n')
    },
    async *lines() {
      let held = [],
        size = 0
      try {
        for await (const chunk of socket) {
          let from = 0,
            at
          while ((at = chunk.indexOf(10, from)) >= 0) {
            if (size + at - from > most) return
            held.push(chunk.subarray(from, at))
            yield Buffer.concat(held).toString('utf8')
            held = []
            size = 0
            from = at + 1
          }
          size += chunk.length - from
          if (size > most) return
          held.push(chunk.subarray(from))
        }
      } catch {}
    },
    close() {
      socket.destroy()
    }
  }
}

export const dial = path =>
  new Promise((resolve, reject) => {
    const socket = createConnection(path)
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.off('error', reject)
      resolve(streamOf(socket))
    })
  })
