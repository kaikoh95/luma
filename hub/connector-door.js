// Contract 5.6: the door for agents, put together over a host that has started. openEngine of hub/cutover.js imports
// this file only with ENGINE.connector. It logs codes alone. No type check: it imports the list of tools.
import {randomBytes} from 'node:crypto'
import {hostname} from 'node:os'
import {fileURLToPath} from 'node:url'
import {createChallenges} from './connector-challenge.js'
import {serve as serveChannel} from './connector-channel.js'
import {createGates} from './connector-gates.js'
import {observePeer} from './connector-peer.js'
import {createProofs} from './connector-proof.js'
import {createSetup} from './connector-setup.js'
import {channelOf as peerChannel, openSocket} from './connector-socket.js'
import {revision} from './connector-tools.js'
import {createWatch} from './connector-watch.js'
import {createOver} from './connector.js'
import {realClock} from './engine-clock.js'
import {canonical, sha} from './engine-identity.js'
import {pressJob} from './engine-press.js'

const beatMs = 2000
const systems = {darwin: 'macos', win32: 'windows', linux: 'linux'}

// socket is openSocket, or what a test puts in its place.
export async function openConnector({host, dir, engine, presence, log = () => {}}) {
  const {
    send,
    site,
    identity,
    peer = observePeer(),
    results,
    system = systems[process.platform],
    root,
    launcher = () => ({node: process.execPath, script: fileURLToPath(new URL('./luma-mcp.js', import.meta.url))}),
    clock = engine.ports.clock ?? realClock(),
    socket: makeSocket = openSocket
  } = engine.connector === true ? {} : engine.connector
  const random = engine.ports.random ?? randomBytes
  const {view} = host
  const {access, registry} = host.parts

  const gates = createGates({system, results})
  const challenges = createChallenges({send, site, clock, random})
  const proofs = createProofs({challenges, clock, random})
  const watch = createWatch({host, identity, clock})
  const over = createOver({parts: host.parts, ports: {authority: {epoch: host.epoch}, machineId: host.machine}})

  // The code of a fault, once for as long as it stays the same.
  let told = null
  const report = error => {
    const code = [error?.message, error?.code].find(one => /^[a-z][a-z0-9_]{0,39}$/.test(one)) ?? 'door_failed'
    if (code !== told) log((told = code))
  }

  // The names of the tools that one connection may list, in the order that a list has them. null where it is not active.
  function namesOf(record) {
    if (access.stateOf(view, record.id).state !== 'active') return null
    const rights = access.rights(view, {
      account: {id: record.account, standing: 'owner'},
      origin: {connection: record.id, grant: record.grantRevision}
    })
    return registry.toolsFor(rights, record.door).map(tool => tool.name)
  }

  // CHANNELS. served and seen are kept under the ID of the connection that a hello was given.
  const open = new Set()
  const served = new Map(),
    seen = new Set()
  function serve({channel, stream, clock}) {
    let stamped = null,
      connection = null,
      handle = null,
      over = false
    const watched = {
      send(line) {
        if (JSON.parse(line).session) seen.add((connection = stamped))
        const digest = handle.served()
        if (connection && digest) served.set(connection, digest)
        stream.send(line)
      },
      // A line is handed on only after the watch has seen the identity of this moment. Where it cannot, the channel ends.
      async *lines() {
        for await (const line of stream.lines()) {
          try {
            await watch.watch()
          } catch (error) {
            return report(error)
          }
          yield line
        }
      },
      close() {
        over = true
        open.delete(handle)
        stream.close()
      }
    }
    const stamp = asked => {
      const who = host.stamp(asked)
      if (who.ok) stamped = who.requester.id
      return who
    }
    handle = serveChannel({contract: host.contract, stamp, toolCall: host.toolCall}, {channel, stream: watched, clock})
    // With every place taken the channel is closed at once, and is not one to keep.
    if (!over) open.add(handle)
    return handle
  }
  const shutChannels = () => {
    for (const handle of [...open]) handle.close()
  }

  const socket = makeSocket({
    dir,
    root,
    peer,
    clock,
    serve,
    channelOf: found => ({
      ...peerChannel(found),
      account: {id: engine.account, standing: 'owner'},
      constellation: engine.constellation,
      workspace: engine.workspace,
      machine: host.machine,
      shares: 0,
      handle: null,
      capability: null
    })
  })

  // THE ROUTE AND THE NAMES FILE. Written where they differ from what was last written, and at each change of setup.
  let written = null
  async function sync({force = true} = {}) {
    const on = gates.door() && access.settings(view).connections
    const names = Object.fromEntries(
      view
        .connections()
        .filter(record => record.base !== 'ended' && record.door === 'local')
        .map(record => [record.label, namesOf(record) ?? []])
    )
    const next = canonical([on, names])
    if (!force && next === written) return
    if (!on) shutChannels()
    await socket.sync(on, names)
    written = next
  }

  const setup = createSetup({
    host,
    proofs,
    identity,
    door: {
      sync,
      served: id => served.get(id) ?? null,
      seen: id => seen.has(id),
      live(id) {
        const record = view.connection(id)
        const tools = record && namesOf(record)
        return tools ? sha({revision, tools}) : null
      }
    },
    gates,
    press: pressJob({contract: host.contract, stamp: host.stamp, presence, sentences: gates.sentences}),
    machines: () => [
      {id: host.machine, name: hostname(), here: true, system: system === 'macos' ? 'mac' : (system ?? null)}
    ],
    launcher,
    clock,
    random
  })

  // The watch has run before the socket opens. A socket that cannot open is tried again at each beat.
  try {
    await watch.watch()
    await sync()
  } catch (error) {
    report(error)
  }

  let beating = null
  const beat = () => {
    beating ??= (async () => {
      try {
        await watch.watch()
        await sync({force: false})
        await over()
      } catch (error) {
        report(error)
      } finally {
        beating = null
      }
    })()
    return beating
  }
  const stopBeat = clock.every(beatMs, beat)

  let closing = null
  return {
    doors: setup.entries,
    jobs: proofs,
    info: () => ({news: setup.news()}),
    // The door shuts first, so that no call is refused after what was still open is written.
    close() {
      closing ??= (async () => {
        stopBeat()
        setup.close()
        proofs.close()
        challenges.close()
        shutChannels()
        await socket.close().catch(report)
        await beating
        watch.close()
        await over({all: true}).catch(report)
      })()
      return closing
    }
  }
}
