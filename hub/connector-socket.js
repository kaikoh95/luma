// Contract X, the hub's door: one socket that only its own user reaches, and the two files a launcher finds it by.
import {chmodSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync} from 'node:fs'
import {createConnection, createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {openPipe} from './connector-pipe.js'
import {readRoute, streamOf} from './connector-route.js'
import {limits} from './engine-contract.js'

const PREFIX = 'luma-door-',
  PATH_BYTES = 103,
  PEER_MS = 2000

// What the door knows of a channel. insideRun is null where the peer could not be placed.
export function channelOf(peer) {
  const chain = Array.isArray(peer?.chain) ? peer.chain.map(one => one.pid) : []
  return {
    via: 'local',
    deviceClass: 'hub',
    label: null,
    proof: null,
    // parent is the file of the program that started the launcher, where the helper knows it.
    peer: peer ? {pid: peer.pid, path: peer.path, ...(peer.chain?.[1]?.path && {parent: peer.chain[1].path})} : null,
    insideRun: chain.includes(process.pid) ? true : chain.includes(1) || peer?.whole === true ? false : null
  }
}

// A new file and a rename, so that a reader never meets a part of one.
function write(path, value) {
  const next = path + '.' + randomBytes(6).toString('hex')
  writeFileSync(next, JSON.stringify(value), {mode: 0o600, flag: 'wx'})
  chmodSync(next, 0o600)
  renameSync(next, path)
}

// Never a removal with what is in it: a folder that holds anything but the socket stays as it is.
function removeFolder(folder) {
  try {
    const held = readdirSync(folder)
    if (held.some(name => name !== 'door.sock')) return
    if (held.length) unlinkSync(join(folder, 'door.sock'))
    rmdirSync(folder)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

const answers = path =>
  new Promise(done => {
    const socket = createConnection(path)
    socket.once('connect', () => {
      socket.destroy()
      done(true)
    })
    socket.once('error', () => done(false))
  })

export function openSocket({dir, serve, channelOf, peer, clock, root = tmpdir()}) {
  const routeFile = join(dir, 'connector-route.json')
  const route = (state, path) => write(routeFile, {v: 1, state, path})
  let door = null,
    wrote = false,
    turn = Promise.resolve()
  // One change of the door at a time.
  const next = job => (turn = turn.catch(() => {}).then(job))

  // What an earlier run left. A live door is never replaced. A folder goes only where a launcher would have used it
  // and openSocket made it.
  async function clearEarlier() {
    const found = readRoute(dir)
    if (found?.state !== 'on') return
    if (await answers(found.path)) throw new Error('door_taken')
    const folder = dirname(found.path)
    if (dirname(folder) === resolve(root) && basename(folder).startsWith(PREFIX)) removeFolder(folder)
  }

  async function accept(socket) {
    const waited = new AbortController()
    const found = await Promise.race([
      Promise.resolve()
        .then(() => peer(socket))
        .catch(() => null),
      clock.sleep(PEER_MS, waited.signal).then(() => null)
    ])
    waited.abort()
    if (socket.destroyed) return
    if (found && found.uid !== process.getuid()) return socket.destroy()
    serve({channel: channelOf(found), stream: streamOf(socket, limits.line), clock})
  }

  async function open() {
    const folder = mkdtempSync(join(resolve(root), PREFIX))
    const path = join(folder, 'door.sock')
    const sockets = new Set()
    // Nothing is read until the peer is known.
    const server = createServer({pauseOnConnect: true}, socket => {
      sockets.add(socket)
      socket.on('error', () => {})
      socket.once('close', () => sockets.delete(socket))
      accept(socket).catch(() => socket.destroy())
    })
    server.maxConnections = limits.channels.all
    const shut = () => {
      for (const socket of sockets) socket.destroy()
      // The close of the server unlinks its socket.
      server.close()
      removeFolder(folder)
    }
    try {
      chmodSync(folder, 0o700)
      // A longer path would be bound cut short, where nobody looks for it.
      if (Buffer.byteLength(path) > PATH_BYTES) throw new Error('door_path_too_long')
      await new Promise((done, failed) => {
        server.once('error', failed)
        server.listen(path, () => {
          server.off('error', failed)
          done()
        })
      })
      server.on('error', () => {})
      chmodSync(path, 0o600)
    } catch (error) {
      shut()
      throw error
    }
    return {path, shut}
  }

  const shut = () => {
    door?.shut()
    door = null
  }

  return {
    sync: (on, names = {}) =>
      next(async () => {
        if (!door) await clearEarlier()
        write(join(dir, 'connector-names.json'), {v: 1, labels: names})
        wrote = true
        if (!on) {
          shut()
          return route('off', null)
        }
        door ??= await open()
        route('on', door.path)
      }),
    // A door that never wrote leaves the files of another alone.
    close: () =>
      next(async () => {
        shut()
        if (wrote) rmSync(routeFile, {force: true})
        wrote = false
      })
  }
}

const DIAL_MS = 1000

// Contract 5.28, the door on Windows. Luma.exe holds both pipes: the hub is the client of pipe.name, keeps one
// connection waiting there and opens the next when Luma.exe takes one for an agent. openPipe writes no file, so the
// route, with the name of the pipe for agents, and the names of each label are written here as openSocket does.
// pipe = {name, secret, agents}, as the start line gave it. connect is what a test puts in place of the pipe.
export function openPipeDoor({dir, pipe = null, serve, channelOf, clock, connect = createConnection}) {
  const routeFile = join(dir, 'connector-route.json')
  let wrote = false

  function listen(accept) {
    const ended = new AbortController()
    let waiting = null
    const dial = () => {
      if (ended.signal.aborted) return
      const stream = (waiting = connect(pipe.name))
      let taken = false
      stream.on('error', () => {})
      // The first bytes are the secret of Luma.exe: an agent is there.
      stream.once('readable', () => {
        if (ended.signal.aborted || !stream.readableLength) return
        taken = true
        accept(stream)
        dial()
      })
      stream.once('close', () => {
        if (!taken) clock.sleep(DIAL_MS, ended.signal).then(dial, () => {})
      })
    }
    dial()
    return {
      close() {
        ended.abort()
        waiting?.destroy()
      }
    }
  }

  const door = openPipe({listen, secret: pipe?.secret ?? '', serve, channelOf, clock})
  return {
    async sync(on, names = {}) {
      if (on && !pipe) throw new Error('door_failed')
      write(join(dir, 'connector-names.json'), {v: 1, labels: names})
      wrote = true
      await door.sync(on)
      write(routeFile, on ? {v: 1, state: 'on', pipe: pipe.agents} : {v: 1, state: 'off', path: null})
    },
    async close() {
      await door.close()
      if (wrote) rmSync(routeFile, {force: true})
      wrote = false
    }
  }
}
