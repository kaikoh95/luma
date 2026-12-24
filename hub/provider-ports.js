// @ts-check
// Contract 5.10, PUT TOGETHER: the one place where the files of providers, models and usage become the ports of the
// engine. Nothing here is loaded by a hub without the start option.
import {discoverCLI} from './agent-cli.js'
import {createTools} from './ai-tools.js'
import {connectorSettings} from './agent-connectors.js'
import {discoverServers} from './agent-discovery.js'
import {realClock} from './engine-clock.js'
import {sha} from './engine-identity.js'
import {wholeFile} from './workspace-uploads.js'
import {createInstalled} from './installed.js'
import {createAnthropic} from './model-anthropic.js'
import {createApple} from './model-apple.js'
import {createCompatible} from './model-compatible.js'
import {createGemini} from './model-gemini.js'
import {createOllama} from './model-ollama.js'
import {createPaired} from './model-paired.js'
import {createPhone} from './model-phone.js'
import {phoneAI} from './planner.js'
import {createModels} from './model-port.js'
import {patientFetch} from './model-wire.js'
import {createProgram, findProgram, probeProgram} from './model-program.js'
import {createCatalogue, providerNames, withNamed} from './provider-catalogue.js'
import {choiceOf, takeOver} from './provider-choices.js'
import {levels} from './engine-levels.js'
import {providerDoors} from './provider-doors.js'
import {helperCall} from './helper-calls.js'
import {providerStore} from './provider-store.js'
import {listModels} from './providers.js'
import {codexReader, createLimitsReader} from './usage-limits.js'
import {createUsageView} from './usage-view.js'
import {spawn} from 'node:child_process'

const API = ['openai', 'anthropic', 'gemini', 'xai', 'ollama-custom']
const PROGRAMS = ['codex', 'claude', 'gemini-cli']
// The servers of this machine, at the addresses of hub/agent-discovery.js.
const LOCAL = {
  ollama: 'http://127.0.0.1:11434/api/',
  lmstudio: 'http://127.0.0.1:1234/v1/',
  llamacpp: 'http://127.0.0.1:8080/v1/'
}
const LIST_MS = 1000

const hex24 = value => sha(value).slice('sha256:'.length, 'sha256:'.length + 24)
const connectionId = (machine, provider, saved) => 'conn_' + hex24([machine, provider, saved])
// The BOUND of a saved connection: a new address or key asks again, and neither stands in it in the clear.
const boundOf = (provider, row) => hex24([provider, row.endpoint ?? null, row.sealed ?? null])

/**
 * The saved connections, with no key and no address. Without `rates` the prices that the catalogue kept stand.
 * @param {Record<string, any>} rows the rows of providerStore
 * @param {any} ai today's hub.ai
 */
export function connectionsOf(rows, ai, {rates = true} = {}) {
  return API.filter(provider => rows[provider]?.model).map(provider => {
    const row = rows[provider]
    const variants = Object.fromEntries(
      (ai?.agentVariants('saved:' + provider) ?? []).map(({id}) => [id, ai.agentModel(id)?.model])
    )
    return {
      provider,
      id: provider,
      model: row.model,
      models: row.discovery?.models ?? [],
      ...(row.imageInput === undefined ? {} : {imageInput: row.imageInput}),
      ...(row.inputModalities === undefined ? {} : {inputModalities: row.inputModalities}),
      ...(rates ? {rates: row.rates ?? null} : {}),
      to: boundOf(provider, row),
      variants
    }
  })
}

/**
 * scan of Contract 5.8 over what this machine has.
 * @param {{states: Record<string, {state(): Promise<any>}>, fetcher: typeof fetch, think: Function|null|undefined,
 *   connections: () => any[], clients?: () => Promise<any[]>, tools?: any}} parts
 */
export function machineScan({states, fetcher, think, connections, clients = discoverCLI, tools = null}) {
  async function servers() {
    const found = await discoverServers(fetcher)
    if (!found.servers.some(server => server.id === 'ollama' && server.detected)) return found
    let own
    try {
      own = await listModels({provider: 'ollama', local: true}, (url, options) =>
        fetcher(url, {...options, signal: AbortSignal.any([options?.signal, AbortSignal.timeout(LIST_MS)])})
      )
    } catch {
      // The catalogue keeps the models that it knew.
      return {
        servers: found.servers.map(server => (server.id === 'ollama' ? {...server, detected: false} : server)),
        providers: found.providers.filter(row => row.service !== 'ollama')
      }
    }
    const known = new Set(found.providers.map(row => row.id))
    const more = own
      .filter(model => !known.has('local:' + model))
      .map(model => ({id: 'local:' + model, name: 'Ollama · ' + model, service: 'ollama'}))
    return {servers: found.servers, providers: [...found.providers, ...more]}
  }
  const apple = async () => {
    if (!think) return []
    const found = await Promise.resolve(think({}, ['--check'])).catch(() => null)
    return found?.available ? [{id: 'apple', name: 'Apple Intelligence', service: 'apple'}] : []
  }
  return async function scan() {
    const [programs, seen, local, own, found] = await Promise.all([
      Promise.all(PROGRAMS.map(async name => [name, await states[name].state()])),
      clients().catch(() => []),
      servers(),
      apple(),
      tools?.states().catch(() => ({})) ?? {}
    ])
    return {
      programs: {...Object.fromEntries(programs), ...found},
      clients: seen,
      servers: local.servers,
      models: [...local.providers, ...own],
      connections: connections()
    }
  }
}

/**
 * today of Contract 5.8 over today's hub. The coordinator's row goes under the machine ID of the host.
 * @param {() => {hub: any, own: string}|null} at null before attach
 * @param {(id: string) => any} [inventory] what a paired machine told, of hub/installed.js
 */
export function todayOf(at, inventory = () => null) {
  const rows = () => {
    const now = at()
    if (!now) return []
    return now.hub.devices().map(device => ({row: device, id: device.id === 'mac' ? now.own : device.id}))
  }
  return {
    // Picked by name: a device row of the hub holds the digest of its token.
    devices: () =>
      rows().map(({row: {name, platform, accountId, shared, online, capabilities, mobileAI}, id}) => ({
        // Only where the phone's own AI can be asked.
        ...(phoneAI({platform, accountId, shared: !!shared, capabilities, mobileAI}) && {phoneAI: true}),
        id,
        name,
        platform,
        accountId,
        shared: !!shared,
        online: !!online
      })),
    actions: device => [...(rows().find(each => each.id === device.id)?.row.capabilities ?? [])],
    inventory
  }
}

/** The machine of the limits readers, from the rows of today.devices(). */
export const limitsMachine = (today, own) => id => {
  const row = today.devices().find(device => device.id === id)
  return row ? {own: row.accountId === 'owner' && !row.shared, online: row.online, host: id === own()} : null
}

/**
 * The reader of the Codex limits over `programs`, with both guards of today's lookup: a program with no signature or a
 * wrong one is never started, and its database and its log stay in a folder of this one start.
 */
/** @param {{find?: Function, start?: any, probe?: Function, platform?: string}} [programs] */
export function guardedCodexReader({find = findProgram, start = spawn, probe = probeProgram, platform} = {}) {
  return codexReader({
    async find(name) {
      const entry = await find(name)
      if (!entry?.signature) return null
      // A program whose file gives a note is not started to read its limits.
      if (entry.note) return null
      return (await probe(entry, {start, platform, may: false})).signed ? entry : null
    },
    start: (file, args, options) =>
      start(
        file,
        [...args, '-c', 'sqlite_home=' + JSON.stringify(options.cwd), '-c', 'log_dir=' + JSON.stringify(options.cwd)],
        options
      )
  })
}

/**
 * Every field that is left out is the real one. The caller of start() gives models and catalogue to ENGINE.ports,
 * doors to ENGINE.doors and attach to ENGINE.attach.
 * @param {{clock?: any, period?: number, fetcher?: typeof fetch, limits?: boolean, scan?: any, programs?: any,
 *   names?: {chat(id: string): string|null}, look?: () => Promise<any[]>, phone?: Function,
 *   findFile?: ((name: string) => Promise<any>)|null, tools?: any}} [options]
 * look is the scan of hub/installed.js for skills and connectors, which a test hands in. findFile is that of
 * hub/program-places.js, by which the AI tools of hub/ai-tools.json are found.
 */
export function providerPorts({
  clock = realClock(),
  period,
  fetcher,
  limits = false,
  scan,
  programs,
  names,
  look,
  phone = async () => null,
  findFile = null,
  tools = createTools({findFile, clock})
} = {}) {
  // What attach was handed. Nothing of the person's machine is read before.
  /** @type {{host: any, made: any}|null} */
  let at = null
  // What attach was handed, for the calls that only come after it.
  const attached = () => /** @type {{host: any, made: any}} */ (at)
  const own = () => at?.host.machine ?? null
  const send = (url, options) => (fetcher ?? at?.made.fetcher ?? patientFetch)(url, options)
  const rows = () => (at ? providerStore(at.made.dir, at.made.keychain, 'ai').all() : {})
  // The installed skills and connectors, the approved tools and the paired machines. A test that hands in scan
  // looks at no home folder unless it hands in its own look too.
  const installed = createInstalled({
    hub: () => at?.made.hub ?? null,
    fetcher,
    ...((look ?? scan) && {scan: look ?? (async () => [])})
  })
  const today = todayOf(() => (at ? {hub: at.made.hub, own: at.host.machine} : null), installed.inventory)

  // The key is read for this one call. A connection that changed since the yes opens no key.
  async function open(connection) {
    const machine = own()
    for (const [provider, base] of Object.entries(LOCAL))
      if (connection === connectionId(machine, provider, 'own')) return {key: null, base}
    const store = providerStore(attached().made.dir, attached().made.keychain, 'ai')
    const saved = store.all()
    const provider = API.find(name => saved[name] && connection === connectionId(machine, name, name))
    if (!provider) throw Error('signed_out')
    const row = saved[provider]
    if (attached().host.view.setting(`providers.consent.${machine}.${provider}`)?.to !== boundOf(provider, row)) {
      catalogue.refresh(machine)
      throw Error('signed_out')
    }
    return {key: (await store.open(provider, row)) ?? null, base: row.endpoint}
  }

  // THE PICKED FILES: the bytes of a finished file of a note, read at the call. null where the file is not there or
  // is not the one of its row.
  /** @param {string} id @param {AbortSignal} signal */
  async function files(id, signal) {
    return wholeFile(at?.host.uploads, id, signal)
  }

  // The yes of the person lets a program with a note be started to learn what it can do.
  const programAdapters = Object.fromEntries(
    PROGRAMS.map(name => [name, createProgram(name, {allowed: () => catalogue.consented(own(), name), ...programs})])
  )
  const http = {fetcher: send, open}
  const models = createModels({
    adapters: {
      openai: createCompatible('openai', http),
      xai: createCompatible('xai', http),
      lmstudio: createCompatible('lmstudio', http),
      llamacpp: createCompatible('llamacpp', http),
      anthropic: createAnthropic(http),
      gemini: createGemini(http),
      ollama: createOllama(http),
      'ollama-custom': createOllama(http),
      apple: {ask: (spec, options) => createApple({helper: at?.made.think, signal: undefined}).ask(spec, options)},
      ...programAdapters,
      paired: createPaired({
        think: installed.think
      }),
      // The sending is the machines' part, which is made after this one.
      phone: createPhone({act: (request, wait) => phone(request, wait), clock})
    },
    own,
    clock,
    failed: (route, field) => catalogue.failed(route, field),
    files
  })

  const connections = () => connectionsOf(rows(), at?.made.hub.ai)

  async function scanned({asked = false} = {}) {
    const {made} = attached()
    const extra = []
    // It asks no provider and no connector, and a look that fails leaves the rows of before.
    if (asked || !installed.detected()) extra.push(installed.look().catch(() => {}))
    // The one time that an API connection is asked for its list of models.
    if (asked) extra.push(Promise.resolve(made.hub.ai?.scanSavedModels?.()).catch(() => {}))
    await Promise.all(extra)
    const real =
      scan ??
      machineScan({
        states: programAdapters,
        fetcher: fetcher ?? made.fetcher,
        think: made.think,
        connections,
        tools
      })
    return real({asked})
  }

  const catalogue = createCatalogue({clock, scan: scanned, today, period})

  const usage = createUsageView({
    names: {
      machine: id => catalogue.machine(id)?.name ?? id,
      chat: id => names?.chat(id) ?? null
    },
    own
  })

  const reader = createLimitsReader({
    readers: {codex: guardedCodexReader(programs), machine: limitsMachine(today, own)},
    clock,
    on: limits
  })

  const doors = providerDoors({
    catalogue,
    usage,
    limits: reader,
    connections: () =>
      Object.entries(rows())
        .filter(([provider]) => API.includes(provider))
        .map(([provider, row]) => ({provider, model: row.model ?? null, hasKey: !!row.sealed})),
    // hub/provider-doors.js takes it with a default of null, which is all that its type says.
    detected: /** @type {any} */ (installed.detected),
    servers: connectorSettings({hub: () => at?.made.hub ?? null, fetcher}),
    tools,
    // The route, its consent and its usage row are those of any small call for a command.
    probe: () => {
      // A door is called after the attach, so the host stands.
      const {host} = /** @type {any} */ (at)
      return helperCall({
        host,
        account: host.inside.account,
        purpose: 'command',
        input: {user: 'Reply with OK.'},
        signal: AbortSignal.timeout(20_000)
      })
    }
  })

  // The door's write is pure, so the scan that a choice asks for is begun here: for a choice that names a route which
  // is not listed, and for new defaults of a program.
  const chooses = doors['providers.choose']
  const choosing = Object.freeze({
    ...chooses,
    async run(call) {
      const made = await chooses.run(call)
      const {name, value} = call.input
      return {
        write(view) {
          const found = made.write(view)
          // Asked after this write stands: what waited for this yes goes on.
          if (found.ok && value !== null && name.startsWith('providers.consent.'))
            queueMicrotask(() => {
              // A host that is closing answers nothing, and the card stays for the next look.
              at?.host.consented?.({channel: call.channel, requester: call.requester})?.catch(() => {})
            })
          // After a yes a scan reads what the program can do.
          const program = name.startsWith('providers.program.') || name.startsWith('providers.consent.')
          if (program ? found.ok : found.code === 'not_offered') {
            const machine = program ? name.split('.')[2] : value.machine
            queueMicrotask(() => catalogue.refresh(machine))
          }
          return found
        }
      }
    }
  })

  async function attach({host, made}) {
    at = {host, made}
    await tools.load(made.dir)
    const {machine} = host
    const {account, workspace} = host.inside
    const head = () => ({
      epoch: host.epoch(),
      workspace,
      account,
      run: null,
      step: null,
      operation: null,
      requester: {kind: 'coordinator', id: machine, account, machine, grant: 'none', origin: 'none'}
    })
    const written = entries => entries.map(entry => ({...head(), ...entry}))
    const saved = connectionsOf(rows(), made.hub.ai, {rates: false})

    const taken = await host.parts.journal.transact(
      view => {
        const found = takeOver(view, {machine, connections: saved, now: clock.now()})
        return found ? {entries: written(found.entries), changes: found.changes} : {value: null}
      },
      {flush: true, lane: 'owner'}
    )
    if (taken?.ok === false) throw Error(taken.code)

    catalogue.attach({
      own: machine,
      account: host.inside.account,
      name: made.hub.devices().find(device => device.id === 'mac')?.name ?? 'This computer',
      view: host.view,
      append: async entries => {
        const done = await host.parts.journal.transact(() => ({entries: written(entries)}), {
          flush: false,
          lane: 'background'
        })
        if (done?.ok === false) throw Error(done.code)
      },
      connections: saved
    })

    // THE HOST'S OWN CALL for a coordinator: one reasoning call, and no turn, tool, handoff or machine run.
    async function think(input, signal) {
      const route = withNamed(catalogue.routes(machine), {machine, provider: input.provider, model: input.model}).find(
        each =>
          each.provider === input.provider &&
          each.model === input.model &&
          each.holds.includes('reasoning-only') &&
          each.allowed === 'yes' &&
          (input.effort === null || each.type === 'cli' || each.efforts?.includes(input.effort))
      )
      const events = []
      if (!route) events.push({type: 'refused', code: 'unsupported', retryAfter: null})
      else
        for await (const event of models.call(
          {
            call: input.call,
            purpose: 'reasoning-only',
            route: {...route, effort: input.effort},
            instructions: null,
            parts: input.parts,
            tools: input.tools,
            schema: input.schema
          },
          signal
        ))
          events.push(event)
      return {v: 1, call: input.call, events}
    }

    // Whether Luma intelligence is on, and the reasoning model that the owner pinned: its name, and whether it
    // answers outside this computer. Both null where none is pinned.
    function state() {
      const {pin} = choiceOf(host.view, /** @type {any} */ ({purpose: 'reasoning-only'}))
      const known = pin ? providerNames[pin.provider] : null
      return {
        on: host.view.setting('providers.on') !== false,
        name: known ? known.label + (pin.model ? ' · ' + pin.model : '') : null,
        external: known ? known.type !== 'local' : null
      }
    }
    // The route that an action gets by the owner's choices, chosen as a turn chooses it. A member's has the rights of
    // a member's turn (hub/connections.js). null where no route is left for it.
    function routed(action, member = false) {
      const chosen = host.parts.routes.choose({
        purpose: 'reasoning-only',
        ...levels(host.view, {action, chat: null, automation: null, machine: null, purpose: 'reasoning-only'}),
        rights: {
          providers: 'all',
          ...(member && {models: {host: machine}})
        },
        dataClass: 'usual',
        size: {bytes: 0, images: 0, audio: 0},
        budget: {money: null},
        catalogue: catalogue.routes(null)
      })
      if (!chosen.ok) return null
      const {id, revision, effort = null, provider, model} = chosen.route
      const known = providerNames[provider]
      const named = model && model !== 'undisclosed' ? model : null
      return {
        name: known.label + (named ? ' · ' + named : ''),
        provider,
        model: named,
        external: known.type !== 'local',
        choice: [id, revision, effort]
      }
    }
    // The usage answer of the phone and Windows apps for the owner, whose device asks under today's ID.
    const answer = self => {
      const id = made.hub.identity(self).id
      const asking =
        id === 'owner'
          ? {account, standing: /** @type {const} */ ('owner')}
          : {account: id, standing: /** @type {const} */ ('member')}
      return usage.answer(host.view, {...asking, self, provider: state().name ?? 'On-device'})
    }

    made.hub.providerLink = {
      rows: catalogue.rows,
      advert: catalogue.advert,
      seen: catalogue.seen,
      think,
      state,
      routed,
      usage: answer
    }

    return {
      async close() {
        catalogue.close()
        models.close()
        made.hub.providerLink = null
      }
    }
  }

  return Object.freeze({
    models,
    catalogue,
    doors: {...doors, 'providers.choose': choosing},
    attach,
    installed,
    tools
  })
}
