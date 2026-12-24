// Contract 5.1: the host of the engine beside today's hub, behind one start option, and the one door for a page. Only
// node's own modules are imported here: the files of the engine are loaded inside openEngine, so that a hub without
// the option loads none of them.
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

export function switches(given = {}) {
  const known = Object.entries(given).every(
    ([name, value]) => classes.includes(name) && ['today', 'v1'].includes(value)
  )
  if (!known) throw new Error('invalid_switch')
  return Object.freeze(Object.fromEntries(classes.map(name => [name, given[name] ?? 'today'])))
}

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
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// The entries beside the ten. An entry that writes names its way: check() and the receipts stand behind contract and
// submit, notes counts a repeat once in its own rows, a setting is a choice of the owner that the door appends, and
// history is what the owner says about chats, appended in the same way. live is the way of four entries and of no
// other: they act on what is open on this machine at this moment and write nothing into a store.
const live = ['browser.control', 'browser.input', 'browser.open', 'browser.close']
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

// The class that a row of a product belongs to, by the first word of its ID. Every other row is the engine's own.
const products = {
  chats: 'chat',
  files: 'chat',
  notes: 'notes',
  diagrams: 'diagrams',
  media: 'media',
  automations: 'workflows',
  universe: 'knowledge',
  web: 'browser'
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

export async function openEngine({dir, engine, made, log = () => {}}) {
  if (!engine) return null
  const on = switches(engine.classes)
  if (Object.values(on).every(value => value === 'today')) return null

  // A file of the engine that cannot be loaded does not stop today's hub: it is the fault of this start.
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
    return {
      via: surface,
      account: {id: account, standing: 'owner'},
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

  const ways = Object.entries(engine.today ?? {}).filter(([name]) => on[name] === 'v1')
  let adapters = []

  // A start that fails does not stop today's hub.
  let host = null,
    press = null,
    attached = null,
    connector = null,
    fault = null
  try {
    if (unloaded) throw unloaded
    const folder = join(dir, 'engine')
    await mkdir(folder, {recursive: true, mode: 0o700})
    await chmod(folder, 0o700)
    const presence = engine.ports.presence ?? createPresence()
    const moved = row => {
      const kind = products[row.id.split('.')[0]]
      return !kind || on[kind] === 'v1'
    }
    host = await startHost({
      dir: folder,
      secrets: engine.secrets ?? hostSecrets({dir: folder}),
      portal: null,
      fence: false,
      root: null,
      program,
      account,
      workspace,
      ports: {...engine.ports, presence, ...(engine.connector ? {moved} : {})}
    })
    // A door for agents that cannot open leaves the rest as it is.
    if (engine.connector)
      try {
        const {openConnector} = await import('./connector-door.js')
        const opened = await openConnector({host, dir, engine: {...engine, constellation}, presence, log})
        doors = Object.freeze({...doors, ...opened.doors})
        connector = opened
      } catch (error) {
        log(/^[a-z][a-z0-9_]{0,39}$/.test(error?.message) ? error.message : (error?.code ?? 'door_failed'))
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
  } catch (error) {
    if (connector) await connector.close()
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
      account,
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
  // Every class at v1 has a key, so that the hub never takes one without an ADAPTER for a class at today.
  const found = new Map(adapters)
  const today = Object.freeze(
    Object.fromEntries(classes.filter(name => on[name] === 'v1').map(name => [name, found.get(name) ?? null]))
  )

  // Ends every held read at close.
  const stop = new AbortController()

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
      return {read, lane, long: asked}
    },
    info: () => ({
      contract: contractVersion,
      classes: on,
      machine: host.machine,
      ...(connector ? {agents: connector.info()} : {})
    })
  })

  let closing = null
  return {
    fault,
    host,
    door,
    constellation,
    today,
    card: async handoff => (press ? press.card(handoff) : null),
    close() {
      closing ??= (async () => {
        if (connector) await connector.close()
        press?.close()
        stop.abort()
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
