// Contract 5.6: the door for agents, put together over a host that has started. openEngine of hub/cutover.js imports
// this file only with ENGINE.connector. It logs codes alone. No type check: it imports the list of tools.
// From part 5i on it holds both doors, the local one and the hosted one, the coordinator's end of the carried call
// and, on a computer that is linked to a coordinator, the carrying end (Contracts 5.24 and 5.26).
import {randomBytes} from 'node:crypto'
import {hostname} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createCarried, createLent, homeTag} from './connector-carried.js'
import {createCarrier, homeFile} from './connector-carrier.js'
import {createChallenges} from './connector-challenge.js'
import {serve as serveChannel} from './connector-channel.js'
import {createGates} from './connector-gates.js'
import {createRequests} from './connector-requests.js'
import {createPaired} from './connector-paired.js'
import {observePeer} from './connector-peer.js'
import {createProofs} from './connector-proof.js'
import {createInstaller} from './connector-install.js'
import {createSetup} from './connector-setup.js'
import {channelOf as peerChannel, openPipeDoor, openSocket} from './connector-socket.js'
import {revision} from './connector-tools.js'
import {createWatch} from './connector-watch.js'
import {createOver} from './connector.js'
import {createAsked} from './connector-asked.js'
import {realClock} from './engine-clock.js'
import {canonical, sha} from './engine-identity.js'
import {pressJob} from './engine-press.js'

const beatMs = 2000
const systems = {darwin: 'macos', win32: 'windows', linux: 'linux'}
const optionsOf = connector => (connector === true ? {} : connector)
const mine = device => device.native === true && device.shares === 0

// What the hosted side sends to its Worker, where the caller of start() hands in no post of its own.
const postTo =
  address =>
  async (path, body, {signal} = {}) => {
    const answer = await fetch(address + path, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify(body),
      redirect: 'error',
      signal
    })
    return {status: answer.status, body: await answer.json().catch(() => null)}
  }

// socket is openSocket, or openPipeDoor on Windows, or what a test puts in its place. link is made.link of Contract
// 5.24, 6, or null. devices() are those of today's hub, with the owner's account as the engine names it. portalRoot
// asks the portal for its public key, or is null.
export async function openConnector({
  host,
  dir,
  engine,
  presence,
  log = () => {},
  link = null,
  devices = () => [],
  portalRoot = null
}) {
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
    pipe = null,
    hosted: hostedOption = null,
    installer = createInstaller(),
    socket: makeSocket = system === 'windows' ? openPipeDoor : openSocket
  } = optionsOf(engine.connector)
  const random = engine.ports.random ?? randomBytes
  // The runs of a coordinator on this computer, while each goes on.
  const lent = createLent()
  const tells = engine.tells ?? true
  const {view} = host
  const {access, registry} = host.parts

  const gates = createGates({system, results})
  const challenges = createChallenges({send, site, clock, random})
  const proofs = createProofs({challenges, clock, random})
  const watch = createWatch({host, identity, clock, devices, tells})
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

  // SOCKET OF THE CARRYING COMPUTER: the door stays on for a name with a tag while the last good HOME said open.
  const forAll = () => access.settings(view).connections === true || carrier?.open() === true
  // An unknown program may ask until the owner turns Connections off.
  const mayAsk = () => view.setting('connections') !== false

  const requests = createRequests({
    host,
    account: engine.account,
    constellation: engine.constellation,
    open: () => gates.door() && mayAsk(),
    sync: () => sync({force: false}).catch(report),
    clock,
    random
  })

  // QUESTIONS that a program at the local door shows in its own window. Its answer goes in as the owner's.
  const asked = createAsked({
    contract: host.contract,
    view,
    stamp: host.stamp,
    owner: {
      via: 'app',
      account: {id: engine.account, standing: 'owner'},
      constellation: engine.constellation,
      workspace: engine.workspace,
      machine: host.machine,
      deviceClass: 'hub',
      shares: 0,
      label: null,
      handle: null,
      capability: null
    },
    clock
  })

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
      // A door that is open for a run alone is open to that run alone.
      if (asked.via !== 'bridge' && !forAll()) return {ok: false, code: 'not_connected'}
      const who = host.stamp(asked)
      if (who.ok) stamped = who.requester.id
      return who
    }
    // A name goes on over the link only where the door is open for all.
    const byName = theirs => (forAll() ? carry(theirs) : null)
    const borrowed = (capability, seenPeer) =>
      lent.has(capability) ? (carrier?.lend(capability, seenPeer) ?? null) : null
    handle = serveChannel(
      {contract: host.contract, stamp, toolCall: host.toolCall, carry: byName, borrowed, ask: requests.ask, asked},
      {channel, stream: watched, clock}
    )
    // With every place taken the channel is closed at once, and is not one to keep.
    if (!over) open.add(handle)
    return handle
  }
  const shutChannels = () => {
    for (const handle of [...open]) handle.close()
  }

  // THE COORDINATOR'S END of the carried call. No session: each message is stamped anew, after the watch.
  const tag = homeTag(engine.constellation)
  const paired = createPaired({
    host,
    home: sender => ({
      tag,
      workspace: engine.workspace,
      epoch: host.epoch(),
      open:
        access.settings(view).connections === true &&
        view
          .connections()
          .some(record => record.door === 'paired' && record.device === sender.id && record.base !== 'ended')
    }),
    prove: nonce => host.prove({nonce, to: 'connector'}),
    watch: () => watch.watch(),
    carried: createCarried(),
    clock,
    constellation: engine.constellation
  })

  // THE CARRYING END, on a computer that has a link. It judges the home and the budget and holds no grant.
  const home = homeFile(dir)
  const carrier = link
    ? createCarrier({
        call: link.connector,
        link: link.info,
        root: portalRoot ?? (async () => null),
        load: home.load,
        save: home.save,
        clock,
        random
      })
    : null
  // The names of a list ANSWER, under label.tag, for the names file of this computer.
  const carriedNames = new Map()
  function carry(theirs) {
    const way = carrier?.carry(theirs) ?? null
    if (!way) return null
    const listed = label => answer => {
      if (answer?.ok === true && Array.isArray(answer.tools)) {
        carriedNames.set(label + '.' + theirs, answer.tools)
        sync({force: false}).catch(report)
      }
      return answer
    }
    return {
      hello: (label, ...rest) => way.hello(label, ...rest).then(listed(label)),
      list: (label, ...rest) => way.list(label, ...rest).then(listed(label)),
      call: way.call
    }
  }

  const socket = makeSocket({
    dir,
    root,
    peer,
    clock,
    pipe,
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
    // Also with Connections off while a run of Luma goes on that may come back to it, this computer's or a lent one.
    const on = gates.door() && (forAll() || mayAsk() || host.parts.bridge.any() || lent.any())
    if (carrier?.open() !== true) carriedNames.clear()
    const names = Object.fromEntries([
      ...view
        .connections()
        .filter(record => record.base !== 'ended' && record.door === 'local')
        .map(record => [record.label, namesOf(record) ?? []]),
      ...carriedNames
    ])
    const next = canonical([on, names])
    if (!force && next === written) return
    if (!on) shutChannels()
    await socket.sync(on, names)
    written = next
  }

  // THE HOSTED DOOR, only with its own option: without it the file is not loaded, no key is made and nothing is
  // polled. A fault of it leaves the local door as it is.
  let hosted = null
  if (hostedOption)
    try {
      const {createHosted} = await import('./connector-hosted.js')
      const {address, clients, post = postTo(address)} = hostedOption
      hosted = createHosted({
        secrets: host.inside.secrets,
        file: join(dir, 'engine', 'hosted.json'),
        host,
        challenges,
        address,
        clients,
        account: engine.account,
        constellation: engine.constellation,
        workspace: engine.workspace,
        clock,
        random,
        post
      })
      Promise.resolve()
        .then(() => hosted.start())
        .catch(report)
    } catch (error) {
      hosted = null
      report(error?.code === 'ERR_MODULE_NOT_FOUND' ? Error('hosted_failed') : error)
    }

  // The door of a connection is asked for what it served and saw.
  const overLink = id => view.connection(id)?.door === 'paired'
  const systemOf = name => (name === 'macos' ? 'mac' : (name ?? null))
  const setup = createSetup({
    host,
    proofs,
    identity,
    door: {
      sync,
      served: id => (overLink(id) ? paired.served(id) : (served.get(id) ?? null)),
      seen: id => (overLink(id) ? paired.seen(id) : seen.has(id)),
      live(id) {
        const record = view.connection(id)
        const tools = record && namesOf(record)
        return tools ? sha({revision, tools}) : null
      }
    },
    gates,
    press: pressJob({contract: host.contract, stamp: host.stamp, presence, sentences: gates.sentences}),
    // The coordinator and each paired desktop that is native, belongs to the owner and has no share row.
    machines: () => [
      {id: host.machine, name: hostname(), here: true, system: systemOf(system)},
      ...devices()
        .filter(device => mine(device) && device.accountId === engine.account)
        .map(device => ({
          id: device.id,
          name: device.name ?? device.id,
          here: false,
          system: systemOf(device.platform)
        }))
    ],
    launcher,
    clock,
    random,
    tells,
    hosted,
    installer
  })

  // The watch has run before the socket opens. A socket that cannot open is tried again at each beat.
  try {
    await watch.watch()
    await sync()
  } catch (error) {
    report(error)
  }
  // The home of the link is asked now, so that its door opens without a first use.
  if (link?.info()) carrier.changed()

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
  // A run opens the door at once, and its end shuts it.
  const resync = () => sync({force: false}).catch(report)
  const unwatch = host.parts.bridge.watch(resync),
    unlent = lent.watch(resync)
  // The polls: the beat and the questions of the carrying end.
  const stop = () => {
    stopBeat()
    unwatch()
    unlent()
    carrier?.close()
  }

  let closing = null
  return {
    doors: setup.entries,
    jobs: proofs,
    info: () => ({news: setup.news(), asking: setup.asking()}),
    paired: paired.receive,
    carrier,
    home,
    lent,
    // The link was made, moved or lost.
    linkChanged() {
      carriedNames.clear()
      lent.clear()
      carrier?.changed()
    },
    stop,
    // The door shuts first, so that no call is refused after what was still open is written.
    close() {
      closing ??= (async () => {
        stop()
        setup.close()
        proofs.close()
        challenges.close()
        shutChannels()
        await socket.close().catch(report)
        try {
          await hosted?.close()
        } catch (error) {
          report(error)
        }
        await beating
        watch.close()
        await over({all: true}).catch(report)
      })()
      return closing
    }
  }
}
