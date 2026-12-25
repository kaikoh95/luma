// Contracts 5.1, 6.2 and 6.3: the order in which the hub starts, the host of the one engine and the one door for a
// page. The files of the engine are loaded inside openEngine, so that one that cannot be loaded is the fault of the
// start and the start page can name it.
import {createHash} from 'node:crypto'
import {chmod, mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'

export const classes = Object.freeze([
  'references',
  'chat',
  'notes',
  'media',
  'diagrams',
  'workflows',
  'knowledge',
  'clipboard',
  'storage',
  'providers',
  'browser'
])

// What a state tells a page beside the contract: every class runs on the engine. The pages of the products read a
// name of it, so the field stays in the state until they ask on() of their shell alone.
const everyClass = Object.freeze(Object.fromEntries(classes.map(name => [name, 'v1'])))

const reads = ['describe', 'inspect']
const unqueued = ['stop', 'pause', 'withdraw', 'answer']
const ofRun = ['steer', 'continue', 'reconcile']

// What the door answers where no host runs: refusal('coordinator_offline') of the engine, held here because the file
// that builds it may be the one that cannot be loaded.
const offline = () => ({
  v: 1,
  state: 'unavailable',
  proof: null,
  ids: {operation: null, chat: null, receipt: null, cursor: null, omitted: 0, run: null},
  steps: [],
  waiting: null,
  problem: 'coordinator_offline',
  next: {
    who: 'nobody',
    say: 'The machine that runs Luma cannot be reached. Nothing was queued. Try later.',
    retry: 'same-key',
    ids: []
  },
  repeated: null,
  error: true,
  data: []
})

const refused = (code, status) => Object.assign(Error(code), {code, status})

// Contract 6.5, THE CLOSED LIST FOR A MEMBER. Every other name, a new one too, is not the member's. A device action
// passes here and is judged by the People grant at the gate.
const memberEntries = ['describe', 'inspect', 'start', 'steer', 'continue', 'stop', 'pause', 'withdraw', 'answer']
const memberStarts = ['luma.ask', 'notes.save', 'notes.draft.new', 'notes.draft.change']
const memberDoors = [
  'chats.list',
  'chats.page',
  'chats.text',
  'chats.head',
  'chats.queue',
  'chats.files',
  'chats.attached',
  'chats.file',
  'chats.rename',
  'chats.archive',
  'chats.remove',
  'references.search',
  'references.resolve',
  'notes.feed',
  'notes.status',
  'notes.heads',
  'notes.open',
  'notes.file',
  'notes.manifest',
  'notes.speech.state',
  'notes.enrol',
  'notes.submit',
  'notes.part',
  'notes.acknowledge',
  'notes.begin',
  'notes.piece',
  'notes.finish',
  'notes.choose',
  'notes.speech',
  'workflows.goals',
  'workflows.recordings',
  'workflows.schedules',
  'clipboard.page',
  'providers.usage',
  'providers.sessions',
  'providers.session'
]
export const memberMay = ({entry, input}) =>
  entry === 'start'
    ? typeof input?.action === 'string' &&
      (memberStarts.includes(input.action) || input.action.startsWith('devices.run.'))
    : memberEntries.includes(entry) || memberDoors.includes(entry)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// The entries beside the ten. An entry that writes names its way: check() and the receipts stand behind contract and
// submit, notes counts a repeat once in its own rows, a setting is a choice of the owner that the door appends, and
// history is what the owner says about chats, appended in the same way. live is the way of the entries named here:
// they act on what is open on this machine, or on today's own data, and write nothing into a store.
const live = [
  ...['browser.control', 'browser.input'],
  ...['providers.connector.add', 'providers.connector.remove', 'providers.connector.allow'],
  ...['providers.tool.add', 'providers.tool.remove']
]
function table(entries, taken, given, added) {
  for (const name of Object.keys(given))
    if (taken.includes(name) || Object.hasOwn(added, name)) throw new Error('kind_taken')
  const all = {...given, ...added}
  for (const [name, {read, through}] of Object.entries(all))
    if (
      read
        ? through !== null
        : through === 'live'
          ? !live.includes(name)
          : !['contract', 'submit', 'notes', 'setting', 'history'].includes(through)
    )
      throw refused('invalid_input', 400)
  return Object.freeze(all)
}

// What the door for agents gets from today's hub: the coordinator's key is put into each body as it stands at that
// call, and nothing of an address is told.
export function connectorPorts({cloud, data, site}) {
  return {
    site,
    async send(body, {signal} = {}) {
      try {
        return await cloud.send({...body, key: data()?.key}, {signal, timeout: 8000})
      } catch (error) {
        throw Object.assign(Error('send_failed'), {status: error.relayStatus ?? 0})
      }
    },
    identity: () => ({
      signedIn: Boolean(cloud.signedIn),
      account: data()?.universeAccount ?? null,
      registration: data()?.machineId ?? null
    })
  }
}

// The systems of a native desktop pairing, as today's hub names them.
const desktops = ['macos', 'windows', 'linux']
const codeOf = (error, other) => [error?.message, error?.code].find(one => /^[a-z][a-z0-9_]{0,39}$/.test(one)) ?? other

// Contract 6.2, THE ORDER. Each part is a function of start() in hub/server.js, and a test hands in scripted ones.
// It answers as soon as the port is taken and the start page stands. ready ends when the clocks run, or with the
// fault that the start page names. After a fault no later part runs, so nothing is opened to a device and nothing
// is written. status is what the start page asks.
const later = ['hub', 'engine', 'adapters', 'outside', 'clocks']
// The steps that an import tells (Contract 6.1).
const importSteps = 15
export async function inOrder({port, page, moving, first, ended = () => false, ...parts}) {
  const taken = await port()
  const state = {step: null, done: 0, of: later.length, fault: null, ready: false}
  page(() => state)
  const ready = (async () => {
    try {
      moving()
      const start = await first(name => {
        state.of = importSteps + later.length
        state.step = name
        state.done = Math.min(state.done + 1, importSteps)
      })
      state.done = state.of - later.length
      for (const name of later) {
        if (ended()) throw new Error('closed')
        state.step = 'start.' + name
        await parts[name](start)
        state.done++
      }
      state.ready = true
    } catch (error) {
      state.fault = {code: codeOf(error, 'unknown'), needed: error?.needed, free: error?.free}
      throw error
    }
  })()
  // The caller may never ask: the start page tells the fault.
  ready.catch(() => {})
  return {port: taken, ready}
}

export async function openEngine({dir, engine, made, log = () => {}}) {
  // A file of the engine that cannot be loaded is the fault of this start.
  let unloaded = null
  const load = async file => {
    try {
      return await import(file)
    } catch (error) {
      unloaded ??= error
      return {}
    }
  }
  const {actor, contractVersion = null, entries = [], refusal} = await load('./engine-contract.js')
  const {canonical} = await load('./engine-identity.js')
  const {doorEntries} = await load('./references.js')
  const {startHost} = await load('./engine-host.js')
  const {createPresence, createPressDoor} = await load('./engine-press.js')
  const {hostSecrets} = await load('./host-secrets.js')
  // A wrong door table is refused all the same.
  let doors = table({}, entries, engine.doors ?? {}, doorEntries?.({more: engine.more}) ?? {})

  const {account, workspace, program} = engine
  // Contract Q asks for two distinct IDs. A hub that has no Constellation of its own gets one in the form of an ID,
  // the same after every restart.
  const constellation =
    engine.constellation ??
    (canonical
      ? createHash('sha256')
          .update(canonical(['luma.constellation.v1', workspace]))
          .digest('hex')
          .slice(0, 32)
      : null)
  const channelOf = (host, surface, peer) => {
    const app = surface === 'app'
    if (!app && (surface !== 'portal' || !peer?.id)) throw refused('invalid_input', 400)
    // Contract 6.5, THE DOOR: hub/cloud.js names the account of a member's verified web workspace. The body never does.
    const member = app ? undefined : peer.account
    if (member !== undefined && (typeof member !== 'string' || !member || member === account || member === 'owner'))
      throw refused('invalid_input', 400)
    return {
      via: surface,
      account: member ? {id: member, standing: 'member'} : {id: account, standing: 'owner'},
      constellation,
      workspace,
      machine: app ? host.machine : 'none',
      deviceClass: app ? 'hub' : 'web',
      shares: 0,
      label: null,
      handle: app ? null : peer.id,
      capability: null,
      peer: null,
      insideRun: null,
      proof: null
    }
  }

  const ways = Object.entries(engine.today ?? {}).filter(([name]) => classes.includes(name))
  let adapters = []

  // Contract 5.6: the devices of today's hub with their share rows, read anew at each call. A device of the owner has
  // the account as the engine names it, so that a paired connection is compared with its own account.
  const devices = () => {
    const data = made?.hub?.data
    return (data?.devices ?? []).map(device => ({
      id: device.id,
      name: device.name,
      accountId: device.accountId === 'owner' ? account : device.accountId,
      platform: device.platform,
      native: desktops.includes(device.platform),
      shares: (data.shares ?? []).filter(share => share.deviceId === device.id).length
    }))
  }
  // The machines that are linked here and may take work: native, the owner's and without a share row.
  const linked = () =>
    devices()
      .filter(device => device.native && device.accountId === account && device.shares === 0)
      .map(device => device.id)
  const link = made?.link ?? null

  // A start that fails is told as fault, and every call is then refused.
  let host = null,
    press = null,
    attached = null,
    connector = null,
    fault = null,
    // Contract 5.24, 5: the coordinator's side of the work of a second machine, and this machine's far end.
    far = null,
    farEnd = null,
    turning = Promise.resolve(),
    ending = false,
    clock = null
  // Ends every held read at close, and the wait for a home that did not answer.
  const stop = new AbortController()

  // The far end: after the first HOME of the pairing, with the workspace, the root and the epoch that the carrying end
  // keeps of it, and the device of the link as its machine.
  async function startFarEnd() {
    const info = link.info()
    if (!info) return null
    if (!(await connector.carrier.home())) {
      // The coordinator did not answer. It is asked again as the carrying end asks.
      clock.sleep(60000, stop.signal).then(
        () => {
          if (!farEnd) turn()
        },
        () => {}
      )
      return null
    }
    const kept = () => {
      const held = connector.home.load()
      return held?.pairing === info.pairing ? held : null
    }
    const first = kept()
    if (!first) return null
    const {guard} = await import('./engine-fence.js')
    const {createFarEnd} = await import('./machine-far.js')
    let end = null,
      executor = null
    const guarded = guard({
      machine: info.device,
      workspace: first.workspace,
      // A coordinator that showed a statement is held to it.
      fence: first.key !== null,
      root: first.root,
      load() {
        const held = kept()
        return held && {epoch: held.epoch, key: held.key}
      },
      save({epoch, key}) {
        const held = kept()
        if (held) connector.home.save({...held, epoch, key})
      },
      executor: {receive: message => executor.receive(message)}
    })
    executor = await engine.ports.far({
      machine: info.device,
      may: command => end.may(command),
      epoch: guarded.epoch,
      open: operation => end.open(operation),
      closed: operation => end.closed(operation),
      lent: connector.lent
    })
    end = createFarEnd({
      call: (workcall, signal) => link.work(workcall, {signal}),
      receive: message => guarded.receive(message, {authenticated: true}),
      epoch: guarded.epoch,
      clock
    })
    end.start()
    return {
      async close() {
        end.close()
        await executor.close()
      }
    }
  }
  // One at a time: the far end of before is ended, and a new one is made where a link stands.
  function turn() {
    if (!engine.far || !link || !connector?.carrier || typeof engine.ports.far !== 'function') return turning
    turning = turning
      .then(async () => {
        await farEnd?.close()
        farEnd = null
        if (!ending) farEnd = await startFarEnd()
      })
      .catch(error => log(codeOf(error, 'far_failed')))
    return turning
  }

  try {
    if (unloaded) throw unloaded
    const folder = join(dir, 'engine')
    await mkdir(folder, {recursive: true, mode: 0o700})
    await chmod(folder, 0o700)
    const presence = engine.ports.presence ?? createPresence()
    // Every product runs on the engine. s6-moved takes the port out.
    const moved = () => true
    clock = engine.ports.clock ?? (await import('./engine-clock.js')).realClock()
    // The portal's record: the port that was handed in, or with true the one over the send of the connector. The same
    // send asks for the portal's public key, which the carrying end of a link needs.
    const send = engine.connector?.send ?? null
    const overSend =
      send && (engine.portal === true || link) ? (await import('./portal-port.js')).createPortal({send, clock}) : null
    const portal = engine.portal === true ? overSend : (engine.portal ?? null)
    const root = portal?.root ?? overSend?.root ?? null
    // The door for agents. One that cannot be loaded leaves the rest as it is.
    let door = null
    if (engine.connector)
      try {
        door = await import('./connector-door.js')
      } catch (error) {
        log(codeOf(error, 'door_failed'))
      }
    // The caller of start() cannot make the link to a second machine before there is a host, so it is made inside
    // the link function, with the may that the host gives.
    const own = engine.ports.link
    const linking =
      typeof own === 'function'
        ? async given => {
            // A paired device that today's hub of this computer alone reaches: a phone, a PC with the Windows app, and
            // any other that is no linked machine. A web page does nothing, and this computer is not carried.
            const carries = id => {
              const device = devices().find(one => one.id === id)
              if (!device || id === given.machine || id === 'mac' || device.platform === 'web') return false
              return device.platform === 'windows' || !linked().includes(id)
            }
            if (!engine.far) return own({...given, carries})
            const {createFar} = await import('./machine-far.js')
            // A machine that is not there any more keeps no way back into its runs.
            const lost = id => host?.parts.bridge.close({machine: id}, 'lost')
            far = createFar({clock, may: given.may, machines: linked, lost})
            return own({...given, carries, other: far.link})
          }
        : own
    host = await startHost({
      dir: folder,
      secrets: engine.secrets ?? hostSecrets({dir: folder}),
      portal,
      fence: engine.fence ?? false,
      root: null,
      // The start never waits for the portal, and a fault of the record shuts no door of this computer.
      later: true,
      program,
      account,
      workspace,
      ports: {
        ...engine.ports,
        link: linking,
        presence,
        ownDevice: id => made?.hub?.ownDevice?.(id) === true,
        // A link whose workspace was never proved, and that is still paired.
        oldLinks: () => {
          const data = made?.hub?.data
          return !!data?.devices?.some(device => data.cloud?.unverifiedChatLinks?.includes(device.id))
        },
        ...(engine.connector ? {moved} : {})
      }
    })
    // Contract 6.5, RIGHTS: the People grants of today's hub, read anew at each call. A capability is the last word
    // of its device action.
    host.parts.access.people(member =>
      (made?.hub?.data?.shares ?? [])
        .filter(share => share.accountId === member)
        .map(share => ({device: share.deviceId, actions: share.capabilities.map(name => 'devices.run.' + name)}))
    )
    // A door for agents that cannot open leaves the rest as it is.
    if (door)
      try {
        const opened = await door.openConnector({
          host,
          dir,
          engine: {...engine, constellation},
          presence,
          log,
          link,
          devices,
          portalRoot: root
        })
        doors = Object.freeze({...doors, ...opened.doors})
        connector = opened
      } catch (error) {
        log(codeOf(error, 'door_failed'))
      }
    press = createPressDoor({
      contract: host.contract,
      stamp: host.stamp,
      channel: channelOf(host, 'app', null),
      presence,
      input: engine.press ?? new PassThrough(),
      jobs: connector?.jobs ?? null
    })
    // For ports that need the host and what today's hub has made.
    attached = await engine.attach?.({
      host,
      made,
      channelOf: ({via, handle}) => channelOf(host, via, via === 'portal' ? {id: handle} : null)
    })
    adapters = ways.map(([name, make]) => [name, make({host})])
    // Nobody waits for the first HOME of the link.
    turn()
  } catch (error) {
    ending = true
    stop.abort()
    far?.close()
    if (connector) await connector.close()
    await turning
    await farEnd?.close().catch(() => {})
    far = farEnd = null
    press?.close()
    // The error of the start is the one that is told.
    try {
      await attached?.close()
    } catch {}
    await host?.close()
    host = press = attached = connector = null
    fault = error?.message || 'host_failed'
    log(/^[a-z][a-z0-9_]{0,39}$/.test(fault) ? fault : (error?.code ?? 'host_failed'))
  }

  // The ways 'setting' and 'history': the entry writes nothing itself, and its write is pure. What it gives is
  // appended here, and only while the doors of the host stand open. Each way takes what is its own and no more.
  const takes = {
    setting: (view, entries, changes) =>
      entries.every(entry => entry.type === 'setting') && changes.every(change => change.table === 'texts'),
    // No run, no receipt and no text of another chat: of the texts that stand, only the rows of the chats feature
    // are rewritten, and any other can only be dropped.
    history: (view, entries, changes) =>
      !entries.length &&
      changes.every(
        ({table, id, value}) =>
          table === 'chats' ||
          table === 'files' ||
          (table === 'texts' && (/^chat(mark|queue|box)_/.test(id) || (value?.text === null && !!view.text(id))))
      )
  }
  const statuses = {
    setting: {invalid_input: 400, coordinator_offline: 503},
    history: {invalid_input: 400, unsupported: 400, not_found: 404, coordinator_offline: 503}
  }
  async function append(way, channel, requester, {write, after}) {
    const head = {
      epoch: host.epoch(),
      workspace,
      // The row is the requester's own: a member's chat is named, archived and removed under the member's account.
      account: requester.account.id,
      run: null,
      step: null,
      operation: null,
      requester: actor(requester)
    }
    const done = await host.parts.journal.transact(
      view => {
        const open = host.stamp(channel)
        if (!open.ok) return {value: open}
        const found = write(view)
        if (!found.ok) return {value: found}
        const {entries: given = [], changes = [], value} = found
        if (!takes[way](view, given, changes)) return {value: {ok: false, code: 'invalid_input'}}
        return {entries: given.map(entry => ({...entry, ...head})), changes, value: {ok: true, value}}
      },
      {flush: true, lane: 'owner'}
    )
    if (!done.ok) throw refused(done.code, statuses[way][done.code] ?? 409)
    // The append is stored: what follows it is waited for, and an error of it does not change the answer.
    try {
      await after?.(done.value)
    } catch {}
    return done.value
  }

  // With a fault the way of each class is made too, with no host. One that throws again gives none.
  if (fault !== null)
    adapters = ways.flatMap(([name, make]) => {
      try {
        return [[name, make({host: null})]]
      } catch {
        return []
      }
    })
  // Every class has a key, so that the hub never writes another store where a class has no ADAPTER.
  const found = new Map(adapters)
  const today = Object.freeze(Object.fromEntries(classes.map(name => [name, found.get(name) ?? null])))

  const parsed = body => {
    if (
      !isObject(body) ||
      Object.keys(body).length !== 2 ||
      !Object.hasOwn(body, 'entry') ||
      !Object.hasOwn(body, 'input') ||
      // Without the files that name the entries, any name is answered as offline.
      !(unloaded ? typeof body.entry === 'string' : entries.includes(body.entry) || Object.hasOwn(doors, body.entry))
    )
      throw refused('invalid_input', 400)
    return body
  }

  const door = Object.freeze({
    async handle({surface, peer = null, body, signal}) {
      const {entry, input} = parsed(body)
      if (peer?.account !== undefined && !memberMay({entry, input})) throw refused('not_owner', 403)
      if (!host) return {result: offline()}
      const channel = channelOf(host, surface, peer)
      const own = !entries.includes(entry)
      const who = host.stamp(channel)
      if (!who.ok) {
        if (own) throw refused(who.code, who.code === 'coordinator_offline' ? 503 : 403)
        return {result: refusal(who.code)}
      }
      const {requester} = who
      const ends = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
      if (!own) return {result: await host.contract[entry]({channel, requester, input, signal: ends})}
      const ran = await doors[entry].run({
        view: host.view,
        host,
        products: engine.ports.products,
        channel,
        requester,
        input,
        signal: ends
      })
      const {through} = doors[entry]
      return {value: Object.hasOwn(takes, through) ? await append(through, channel, requester, ran) : ran}
    },
    // They decide the relay's handling and nothing about rights. hub/cloud.js puts its self+':' before a lane.
    traits(body) {
      const {entry, input} = body ?? {}
      if (Object.hasOwn(doors, entry)) {
        const {read, lane, long} = doors[entry]
        // hub/cloud.js may ask before handle has looked at the body: an entry's lane never reads a missing input.
        return {read, lane: read || !isObject(input) ? null : (lane(input) ?? null), long}
      }
      if (!entries.includes(entry)) return {read: false, lane: null, long: false}
      const read = reads.includes(entry)
      const asked = entry === 'start' && input?.action === 'luma.ask'
      const chat = asked ? input.input?.chat : undefined
      const lane =
        read || unqueued.includes(entry)
          ? null
          : ofRun.includes(entry)
            ? 'run:' + input?.operation
            : chat
              ? 'chat:' + chat
              : 'engine'
      return {read, lane, long: asked || input?.action === 'workflows.save'}
    },
    info: () => ({
      contract: contractVersion,
      classes: everyClass,
      machine: host.machine,
      ...(connector ? {agents: connector.info()} : {})
    })
  })

  // Contract 5.24, 6: the names between today's hub and the engine. null without the door for agents or with a fault.
  const outward = connector
    ? Object.freeze({
        paired: connector.paired,
        work: far ? far.work : () => Promise.reject(refused('update_needed', 404)),
        wake: () => host.wake(),
        linkChanged() {
          connector.linkChanged()
          return turn()
        }
      })
    : null

  let closing = null
  return {
    fault,
    host,
    door,
    constellation,
    today,
    outward,
    card: async handoff => (press ? press.card(handoff) : null),
    // The polls, the held calls, both doors, the far end and the host, in this order.
    close() {
      closing ??= (async () => {
        ending = true
        connector?.stop()
        press?.close()
        stop.abort()
        far?.close()
        if (connector) await connector.close()
        await turning
        try {
          await farEnd?.close()
        } catch {}
        try {
          await attached?.close()
        } finally {
          await host?.close()
        }
      })()
      return closing
    }
  }
}
