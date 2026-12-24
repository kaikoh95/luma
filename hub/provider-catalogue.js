// One record for each route to a model, with four states, a reason and an age (Contract 5.8). Reading it answers from
// memory and starts nothing: only refresh and advert change what it holds.

import tools from './ai-tools.json' with {type: 'json'}
import {sha} from './engine-identity.js'

const table = rows => Object.fromEntries(rows.map(([name, label, type]) => [name, Object.freeze({label, type})]))
// In the order in which a machine lists its routes: local, api, programs.
export const providerNames = table([
  ['ollama', 'Ollama', 'local'],
  ['lmstudio', 'LM Studio', 'local'],
  ['llamacpp', 'llama.cpp', 'local'],
  ['apple', 'Apple Intelligence', 'local'],
  ['phone', 'This phone’s AI', 'local'],
  ['openai', 'OpenAI', 'api'],
  ['anthropic', 'Anthropic', 'api'],
  ['gemini', 'Gemini', 'api'],
  ['xai', 'xAI', 'api'],
  ['ollama-custom', 'Ollama server', 'api'],
  ['codex', 'Codex CLI', 'cli'],
  ['claude', 'Claude Code', 'cli'],
  ['gemini-cli', 'Gemini CLI', 'cli'],
  ...tools.map(tool => [tool.id, tool.name, 'cli'])
])
const order = () => Object.keys(providerNames)
const ofType = type => order().filter(name => providerNames[name].type === type)

/** A tool that the owner added, so that it has a name like the others. */
export function nameTool(id, label) {
  providerNames[id] = Object.freeze({label, type: 'cli'})
}

const PAIRED_AGE = 35_000
const LONGEST_WAIT = 6 * 3_600_000
const ROWS = 400
const CONTEXT = {api: 32_768, cli: 32_768, local: 4_096, paired: 125_000}
const HOLDS = ['reasoning-only', 'machine-run']
const STATES = ['yes', 'no', 'unknown']

// The reasons are sentences of ours. No text of a provider is ever one.
const NOT_SAFE = 'Luma found it but cannot call it safely.'
const NO_MODEL = 'It has no model ready.'
const STOPPED = 'It is not answering now.'
const SIGNED_OUT = 'You are not signed in.'
const NOT_AGREED = 'You have not agreed to use this connection.'
const CHANGED = 'This connection has changed. Agree again.'
const OFF = 'Luma intelligence is off'
const OFFLINE = 'offline'
const CANNOT_HOLD = "This version can't keep its own tools off"
const UPDATE = 'Update Luma on '
const KNOWN = [NOT_SAFE, NO_MODEL, STOPPED, SIGNED_OUT, CANNOT_HOLD]

const hex24 = value => sha(value).slice('sha256:'.length, 'sha256:'.length + 24)

// What was found out about a program's file, as the sentence of the yes. It is part of what the yes is bound to, so a
// yes is asked again when it changes, and an update by the maker asks nothing.
const NOTES = {
  changeable: 'Another account on this computer can change this program.',
  unsigned: 'This copy is not signed by its maker.'
}
export const programTo = (provider, note) => hex24(['program', provider, ...(Object.hasOwn(NOTES, note) ? [note] : [])])
/** The sentence that a program's BOUND stands for, or null. */
export const noteOf = (provider, to) =>
  Object.entries(NOTES).find(([note]) => programTo(provider, note) === to)?.[1] ?? null
const list = value => (Array.isArray(value) ? value : [])
const unique = values => [...new Set(values)]
const plain = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\p{C}/u.test(value)
const answer = value =>
  value === true || value === 'yes' ? 'yes' : value === false || value === 'no' ? 'no' : 'unknown'
const validMachine = device =>
  device?.accountId === 'owner' && !device.shared && ['macos', 'windows', 'linux'].includes(device.platform)

// A name is data. Each source is held to the rule that today's code has for it, so what works today is listed.
// A saved connection's model: hub/intelligence.js, modelName. It is kept as the source names it, an address or not.
const savedName = value =>
  typeof value === 'string' &&
  value !== 'undisclosed' &&
  /^[a-z0-9][a-z0-9_.:/@-]{0,199}$/i.test(value) &&
  !value.includes('..') &&
  !value.includes('//') &&
  !/^(?:sk-|xai-|AIza)[a-z0-9_-]{18,}$/i.test(value)
// A model that a provider or a program lists: hub/intelligence.js, listedModels.
const listedName = value =>
  savedName(value) &&
  !value.includes('@') &&
  !/^(?:https?:|localhost:|\d+\.\d+\.\d+\.\d+)|^[\w.-]+\.[a-z]{2,}(?::\d+|\/)|(?:sk-|xai-|AIza)[a-z0-9_-]{18,}/i.test(
    value
  )
// A name with one of these words is no model to reason with, or no local one.
const NOT_LOCAL =
  /(?:^|[-_.:/])(?:cloud|remote|embeddings?|embed|rerank(?:er)?|whisper|tts|transcribe|audio|image|video|moderation)(?:$|[-_.:/])/i
// A model of a local server: hub/agent-discovery.js, textName.
const localName = value =>
  typeof value === 'string' &&
  value !== 'undisclosed' &&
  value.length <= 120 &&
  /^[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)?(?::[a-z0-9][a-z0-9_.-]*)?(?:@q[a-z0-9_.-]+)?$/i.test(value) &&
  !value.includes('..') &&
  !/^(?:sk-|xai-|AIza|gh[pousr]_|github_pat_|hf_|https?:|localhost:|\d+\.\d+\.\d+\.\d+|[a-z0-9.-]+\.[a-z]{2,}(?::\d+|\/))/i.test(
    value
  ) &&
  !NOT_LOCAL.test(value)
// Today's choice of an Ollama model offers and runs more than discovery lists, hf.co/user/model:Q4 for one. So the
// owner's own are held to the rule of a saved model.
const ownOllamaName = value => savedName(value) && !NOT_LOCAL.test(value)
// What a paired machine's row may name, by the type of its route.
const NAMES = {api: savedName, local: localName, cli: listedName}
const effortName = value => typeof value === 'string' && /^[a-z]{1,16}$/.test(value)
const modeName = value => typeof value === 'string' && /^[A-Za-z][A-Za-z_-]{0,31}$/.test(value)
const names = values => unique(list(values).filter(listedName))

const NO_TAKES = {images: false, audio: false, tools: false, schema: false}
// Whether a saved connection takes pictures: yes, but where today's supportsImageInput (hub/providers.js) says no.
const pictures = source =>
  source?.enabled !== false &&
  source?.imageInput !== false &&
  (source?.inputModalities === undefined ||
    (Array.isArray(source.inputModalities) && source.inputModalities.includes('image')))
// audio stands for sound, video and PDF, which Gemini alone takes. A program takes text, and a screen picture by its scan.
const takesOf = (type, source, provider) =>
  type === 'api'
    ? {images: pictures(source), audio: provider === 'gemini', tools: true, schema: true}
    : type === 'cli'
      ? {...NO_TAKES, schema: true}
      : {
          ...NO_TAKES,
          images: source?.imageInput === true,
          tools: source?.tools === true,
          schema: source?.schema === true
        }
const contextOf = source => (Number.isSafeInteger(source?.context) && source.context > 0 ? source.context : undefined)

const money = (currency, source, at, input, output, cacheRead, cacheWrite) => ({
  currency,
  source,
  at,
  input,
  cacheRead,
  cacheWrite,
  output
})
// The owner's rates are in USD for a million tokens. A price keeps the time it was first read while it stays the same.
function priceOf(type, rates, at) {
  if (type === 'local') return money('USD', 'local', at, 0, 0, 0, 0)
  if (type !== 'api' || !rates) return 'unpriced'
  const micro = value => (Number.isFinite(value) && value >= 0 ? Math.round(value * 1_000_000) : null)
  const input = micro(rates.input),
    output = micro(rates.output)
  if (input === null || output === null) return 'unpriced'
  return money(
    'USD',
    'owner',
    at,
    input,
    output,
    micro(rates.cached ?? rates.cacheRead) ?? input,
    micro(rates.cacheWrite) ?? input
  )
}
const amounts = price => (price === 'unpriced' ? price : {...price, at: 0})
const capOf = (type, price) => (type === 'local' || (type === 'api' && price !== 'unpriced') ? 'bounded' : 'metered')

// The revision is the digest of what a choice rests on, not of how the route stands at the moment.
function revise(route) {
  const {revision, seenAt, ready, available, allowed, reason, price, ...rest} = route
  return {...route, revision: hex24({...rest, price: amounts(price)})}
}

function record(machine, provider, fields, {to, connection = 'own'}) {
  const type = providerNames[provider].type
  const link = 'conn_' + hex24([machine, provider, connection])
  const price = fields.price ?? priceOf(type, null, 0)
  const route = {
    id: 'route_' + hex24([machine, provider, link, fields.model]),
    provider,
    connection: link,
    type,
    host: machine,
    model: fields.model,
    effort: null,
    ...(fields.efforts?.length ? {efforts: fields.efforts} : {}),
    holds: fields.holds,
    permissions: fields.permissions ?? ['default'],
    takes: fields.takes ?? takesOf(type, null, provider),
    context: fields.context ?? CONTEXT[type],
    // Nobody reports this model's size: the number above only shapes what is packed, and refuses nothing.
    ...(fields.context === undefined ? {guessed: true} : {}),
    price,
    cap: capOf(type, price),
    bridge: fields.bridge ?? false,
    relaysPrompts: false,
    reportedMode: null,
    found: 'yes',
    ready: fields.ready ?? 'yes',
    available: fields.available ?? 'yes',
    reason: fields.reason ?? null
  }
  return {route: revise(route), to}
}

// There, and not callable: no purpose holds it.
const detected = (machine, provider, reason, to) =>
  record(machine, provider, {model: 'undisclosed', holds: [], ready: 'no', available: 'unknown', reason}, {to})

// ---------------------------------------------------------------- what a scan of the own machine says

function localRecords(machine, found, before, now) {
  return ofType('local').flatMap(provider => {
    const to = hex24(['local', provider])
    const rows = list(found.models).filter(row => row?.service === provider)
    const server = list(found.servers).find(row => row?.id === provider)
    const old = before.filter(each => each.route.provider === provider)
    if (!rows.length && server?.detected !== true)
      // One that answered before has stopped. Apple's model is there or it is not.
      return provider === 'apple'
        ? []
        : old.map(each => ({...each, route: {...each.route, available: 'no', reason: STOPPED}}))
    const prefix = (provider === 'ollama' ? 'local' : provider) + ':'
    const named = provider === 'ollama' ? ownOllamaName : localName
    const models = new Map()
    for (const row of rows) {
      const model =
        provider === 'apple'
          ? 'undisclosed'
          : typeof row.id === 'string' && row.id.startsWith(prefix)
            ? row.id.slice(prefix.length)
            : null
      if (model !== null && (model === 'undisclosed' || named(model)) && !models.has(model)) models.set(model, row)
    }
    if (!models.size) return [detected(machine, provider, NO_MODEL, to)]
    return [...models].map(([model, row]) =>
      record(
        machine,
        provider,
        {
          model,
          holds: ['reasoning-only'],
          takes: provider === 'apple' ? NO_TAKES : takesOf('local', row),
          context: contextOf(row),
          price: priceOf('local', null, old.find(each => each.route.model === model)?.route.price.at ?? now)
        },
        {to}
      )
    )
  })
}

// Saved connections come with a bound that names no address and with no key.
function apiRecords(machine, connections, before, now, state) {
  const order = ofType('api')
  return [...list(connections)]
    .filter(each => order.includes(each?.provider) && plain(each.to))
    .sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider))
    .flatMap(connection => {
      const {provider} = connection
      const listed = new Map(
        list(connection.models).map(each => (typeof each === 'string' ? [each, null] : [each?.model, each]))
      )
      const own = savedName(connection.model) ? [connection.model] : []
      const others = names([...listed.keys(), ...Object.values(connection.variants ?? {})])
      return unique([...own, ...others]).map(model => {
        const old = before.find(each => each.route.provider === provider && each.route.model === model)?.route.price
        let price = model === connection.model ? priceOf('api', connection.rates, now) : 'unpriced'
        // At a start the connections carry no rates, and the price that was kept stands until the scan.
        if (old && old !== 'unpriced') {
          if (connection.rates === undefined) price = old
          else if (price !== 'unpriced' && sha(amounts(price)) === sha(amounts(old))) price = old
        }
        return record(
          machine,
          provider,
          {
            model,
            holds: ['reasoning-only'],
            takes: takesOf('api', connection, provider),
            price,
            context: contextOf(listed.get(model)),
            ...state
          },
          {to: connection.to, connection: connection.id ?? provider}
        )
      })
    })
}

function programRecords(machine, found) {
  return ofType('cli').flatMap(provider => {
    const state = found.programs?.[provider]
    const to = programTo(provider, state?.note)
    const reason = plain(state?.reason) ? state.reason : null
    if (!state?.found) {
      const client = provider === 'gemini-cli' ? 'gemini' : provider
      return list(found.clients).some(each => each?.id === client && each.detected === true)
        ? [detected(machine, provider, reason ?? NOT_SAFE, to)]
        : []
    }
    const ready = answer(state.ready)
    const efforts = list(state.efforts).filter(effortName)
    const modes = list(state.modes)
      .map(mode => (typeof mode === 'string' ? mode : mode?.id))
      .filter(modeName)
    return ['undisclosed', ...names(state.models)].map(model => {
      const own =
        state.byModel && Object.hasOwn(state.byModel, model) ? list(state.byModel[model]).filter(effortName) : null
      return record(
        machine,
        provider,
        {
          model,
          efforts: own ?? efforts,
          permissions: unique(['default', ...modes]),
          takes: {...takesOf('cli'), images: state.images === true},
          holds: state.holds === true ? [...HOLDS] : ['machine-run'],
          bridge: state.bridge === true,
          ready,
          reason: reason ?? (ready === 'no' ? SIGNED_OUT : null)
        },
        {to}
      )
    })
  })
}

// ---------------------------------------------------------------- a name that no list has

// The model that a person chose, typed or said goes to the program as it is: only the program says that it does not
// know it. Its route is the program's route that names none, under that name. The name is kept by the route's ID, so
// that a choice which holds the ID alone, a card's for one, still finds it.
const typed = new Map()
const argument = value => typeof value === 'string' && /^(?!-)[^\p{C}]{1,120}$/u.test(value)

/** @param {any[]} routes @param {any} pin @returns {any[]} routes, with the route of the model that pin names */
export function withNamed(routes, pin) {
  if (!pin) return routes
  if (pin.route !== undefined && routes.some(route => route.id === pin.route)) return routes
  const {machine, provider, model} = pin.route === undefined ? pin : (typed.get(pin.route) ?? {})
  if (!argument(model) || model === 'undisclosed') return routes
  const there = routes.filter(route => route.host === machine && route.provider === provider)
  if (there.some(route => route.model === model)) return routes
  const base = there.find(route => route.type === 'cli' && route.model === 'undisclosed')
  if (!base) return routes
  const id = 'route_' + hex24([base.host, base.provider, base.connection, model])
  typed.set(id, {machine, provider, model})
  return [...routes, {...base, id, model, revision: hex24([base.revision, model])}]
}

// ---------------------------------------------------------------- what a paired machine says

const ROW = [
  'provider',
  'type',
  'model',
  'effort',
  'holds',
  'permissions',
  'takes',
  'context',
  'cap',
  'bridge',
  'relaysPrompts',
  'reportedMode',
  'revision',
  'found',
  'ready',
  'available',
  'reason',
  'to'
]

function advertised(machine, row, name) {
  if (!row || typeof row !== 'object') return null
  const keys = Object.keys(row).filter(key => key !== 'efforts' && key !== 'guessed')
  if (keys.length !== ROW.length || !ROW.every(key => keys.includes(key))) return null
  const {
    provider,
    type,
    model,
    effort,
    efforts = [],
    holds,
    permissions,
    takes,
    context,
    cap,
    bridge,
    relaysPrompts,
    reportedMode,
    revision,
    found,
    ready,
    available,
    reason,
    to
  } = row
  const every = (values, test) => Array.isArray(values) && values.length <= 32 && values.every(test)
  if (
    !Object.hasOwn(providerNames, provider) ||
    providerNames[provider].type !== type ||
    !(model === 'undisclosed' || NAMES[type](model)) ||
    !(effort === null || effortName(effort)) ||
    !every(efforts, effortName) ||
    !every(holds, each => HOLDS.includes(each) && (each !== 'machine-run' || type === 'cli')) ||
    !every(permissions, modeName) ||
    !takes ||
    !Object.keys(NO_TAKES).every(key => typeof takes[key] === 'boolean') ||
    !Number.isSafeInteger(context) ||
    context < 1 ||
    !['enforced', 'bounded', 'metered'].includes(cap) ||
    typeof bridge !== 'boolean' ||
    typeof relaysPrompts !== 'boolean' ||
    !(reportedMode === null || modeName(reportedMode)) ||
    !plain(revision) ||
    ![found, ready, available].every(each => STATES.includes(each)) ||
    !(reason === null || plain(reason)) ||
    !plain(to)
  )
    return null
  const made = record(
    machine,
    provider,
    {
      model,
      efforts,
      holds,
      permissions,
      ready,
      available,
      takes: {...NO_TAKES, tools: takes.tools, schema: takes.schema},
      bridge,
      context: row.guessed === true ? undefined : Math.min(context, CONTEXT.paired),
      reason: KNOWN.includes(reason) || reason === UPDATE + name ? reason : null
    },
    {to}
  )
  made.route = revise({...made.route, found})
  return made
}

// A host of before sends no pages: its routes come from today's list, and it cannot think for the coordinator yet.
function beforeRecords(machine, providers, name) {
  const made = new Map()
  const add = (provider, model, fields = {}) => {
    const key = provider + ' ' + model
    if (made.has(key)) return
    made.set(
      key,
      record(
        machine,
        provider,
        {model, holds: ['reasoning-only'], context: CONTEXT.paired, reason: UPDATE + name, ...fields},
        {to: hex24(['before', machine, provider])}
      )
    )
  }
  for (const each of list(providers)) {
    const id = typeof each?.id === 'string' ? each.id : ''
    const program = /^(?:worker:)?(codex|claude|gemini)$/.exec(id)?.[1]
    const [head, ...rest] = id.split(':')
    if (program) {
      const provider = program === 'gemini' ? 'gemini-cli' : program
      const options = each.options ?? {}
      const modes = list(options.permissionModes)
        .map(mode => mode?.id)
        .filter(modeName)
      for (const model of ['undisclosed', ...names(options.models)]) {
        const own = options.byModel && Object.hasOwn(options.byModel, model) ? options.byModel[model] : options.efforts
        add(provider, model, {
          efforts: list(own).filter(effortName),
          permissions: unique(['default', ...modes]),
          holds: [...HOLDS]
        })
      }
    } else if (id === 'apple') add('apple', 'undisclosed', {takes: NO_TAKES})
    else if (['local', 'lmstudio', 'llamacpp'].includes(head)) {
      const model = rest.join(':')
      if (localName(model)) add(head === 'local' ? 'ollama' : head, model)
    } else if (head === 'saved' && ofType('api').includes(rest[0])) {
      const model = String(each.name ?? '')
        .split(' · ')
        .at(-1)
      if (savedName(model)) add(rest[0], model)
    }
  }
  return [...made.values()].sort((a, b) => order().indexOf(a.route.provider) - order().indexOf(b.route.provider))
}

// ---------------------------------------------------------------- the catalogue

export function createCatalogue({clock, scan, today, period = 900_000}) {
  const machines = new Map()
  const overlay = new Map()
  const listeners = new Set()
  let attached = null,
    stop = null,
    closed = false

  function entry(id) {
    let one = machines.get(id)
    if (!one)
      machines.set(
        id,
        (one = {
          records: [],
          seenAt: null,
          expires: 0,
          fails: 0,
          next: 0,
          running: null,
          advertised: false,
          written: '',
          told: ''
        })
      )
    return one
  }
  const device = id => list(today.devices()).find(each => each.id === id) ?? null
  const paired = id => id !== attached?.own && validMachine(device(id))
  const signature = records => records.map(each => each.route.id + ' ' + each.route.revision).join()

  function changed(one) {
    const now = sha(one.records.map(each => each.route))
    if (now === one.told) return
    one.told = now
    for (const fn of listeners) fn()
  }

  // The kept form is written when the list or a revision changed, never for the time alone.
  function keep(id) {
    const one = entry(id)
    const now = signature(one.records)
    if (now === one.written) return
    one.written = now
    const value = {v: 1, at: clock.now(), routes: one.records.map(({route, to}) => ({...route, to}))}
    const lost = () => {
      one.written = ''
    }
    attached.append([{type: 'setting', name: 'providers.catalogue.' + id, value}]).catch(lost)
  }

  function hold(id, records) {
    const one = entry(id)
    for (const each of [...one.records, ...records]) overlay.delete(each.route.id)
    one.records = records
    keep(id)
    changed(one)
  }

  function seenNow(one, age) {
    one.seenAt = clock.now()
    one.expires = one.seenAt + age
  }
  const succeeded = (one, started) => {
    one.fails = 0
    one.next = started + period
  }
  const failedScan = (one, started) => {
    one.fails++
    one.next = started + Math.min(period * 2 ** (one.fails - 1), LONGEST_WAIT)
  }

  async function scanOwn(one, asked) {
    const started = clock.now()
    try {
      const found = await scan({asked})
      if (closed) return
      const {own} = attached
      const api = one.records.filter(each => each.route.type === 'api')
      seenNow(one, 3 * period)
      hold(own, [
        ...localRecords(
          own,
          found,
          one.records.filter(each => each.route.type === 'local'),
          started
        ),
        ...apiRecords(own, found.connections ?? [], api, started, {ready: 'yes', available: 'unknown'}),
        ...programRecords(own, found)
      ])
      succeeded(one, started)
    } catch {
      failedScan(one, started)
    }
  }

  // A paired machine is read from what the coordinator already holds, so this ends at once.
  function readPaired(id) {
    const one = entry(id)
    const started = clock.now()
    try {
      const inventory = today.inventory(id)
      if (!inventory) return failedScan(one, started)
      for (const each of one.records) overlay.delete(each.route.id)
      if (!one.advertised) {
        seenNow(one, PAIRED_AGE)
        hold(id, beforeRecords(id, inventory.providers, device(id).name))
      }
      succeeded(one, started)
    } catch {
      failedScan(one, started)
    }
  }

  function refresh(id, {asked = false} = {}) {
    if (closed || !attached) return Promise.resolve()
    if (id === attached.own) {
      const one = entry(id)
      if (!one.running) {
        // Cleared a step later, so also after a scan that threw at once.
        one.running = scanOwn(one, asked === true).finally(() => {
          one.running = null
        })
      }
      return one.running
    }
    if (paired(id)) readPaired(id)
    return Promise.resolve()
  }

  function ids() {
    if (!attached) return []
    const others = list(today.devices())
      .filter(each => each.id !== attached.own)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)))
    return [attached.own, ...others.map(each => each.id)]
  }

  // The record as it stands now: its age and what a call found, and no consent yet.
  function current(id, {route}) {
    const one = machines.get(id)
    let now = {...route, ...overlay.get(route.id), seenAt: one.seenAt ?? 0, expires: one.expires}
    if (clock.now() > one.expires) {
      now =
        id === attached.own
          ? {...now, ready: 'unknown', available: 'unknown'}
          : {...now, available: 'no', reason: OFFLINE}
    }
    return now
  }

  const matches = (route, pin) =>
    !!pin &&
    route.host === pin.machine &&
    route.provider === pin.provider &&
    (pin.model === null || (route.model !== 'undisclosed' && route.model === pin.model))

  function read(id, each, view, route = current(id, each)) {
    const {own} = attached
    // The owner's own phone is as much the owner's as the models of this computer.
    const free = route.type === 'local' && (id === own || route.provider === 'phone')
    const given = free ? null : view.setting(`providers.consent.${id}.${route.provider}`)
    const allowed = free || given?.to === each.to
    let made = {
      ...route,
      allowed: allowed ? 'yes' : 'no',
      reason: route.reason ?? (allowed ? null : given ? CHANGED : NOT_AGREED)
    }
    if (view.setting('providers.on') === false) {
      const pins = ['route.role.reasoning-only', 'route.feature.notes.draft'].map(name => view.setting(name))
      made = {...made, holds: made.holds.filter(purpose => purpose !== 'machine-run')}
      if (!pins.some(pin => matches(made, pin))) made = {...made, allowed: 'no', reason: OFF}
    }
    return structuredClone(made)
  }

  const recordsOf = id => machines.get(id)?.records ?? []

  // A phone's own AI, read at each use from what the phone last reported and never kept.
  function phoneRoute(id) {
    const found = id === attached.own ? null : device(id)
    if (!found?.phoneAI) return null
    const {route, to} = record(
      id,
      'phone',
      {
        model: 'undisclosed',
        holds: ['reasoning-only'],
        takes: NO_TAKES,
        available: found.online ? 'yes' : 'no',
        reason: found.online ? null : OFFLINE
      },
      {to: hex24(['phone', id])}
    )
    return {route: {...route, seenAt: clock.now(), expires: clock.now() + PAIRED_AGE}, to}
  }
  // view is the one that consent and the switch are judged by: the live one, or one as a write will leave it.
  function routes(id, view = attached?.view) {
    const known = ids()
    const some = id === null ? known : known.filter(each => each === id)
    return some.flatMap(machine => {
      const made = recordsOf(machine).map(each => read(machine, each, view))
      const phone = phoneRoute(machine)
      return phone ? [...made, read(machine, phone, view, phone.route)] : made
    })
  }

  function machine(id) {
    if (!attached) return null
    const found = device(id)
    const own = id === attached.own
    if (!own && !found) return null
    const hosts = own || (validMachine(found) && today.inventory(id) != null)
    const seenAt = machines.get(id)?.seenAt ?? null
    return {
      hosts,
      shared: own ? false : !!found.shared,
      class: ['ios', 'android'].includes(found?.platform) ? 'phone' : 'desktop',
      // The gate compares this with the ID of the requester's account, so today's word 'owner' is the host's account.
      account: own || found.accountId === 'owner' ? attached.account : found.accountId,
      online: own || hosts || found.online === true,
      name: own ? attached.name : found.name,
      platform: found?.platform ?? null,
      load: null,
      actions: found ? [...list(today.actions(found))] : [],
      sessions: null,
      seenAt
    }
  }

  function rows() {
    if (!attached) return {revision: hex24([]), routes: []}
    const made = recordsOf(attached.own).map(each => {
      const {id, host, connection, allowed, seenAt, expires, price, ...row} = current(attached.own, each)
      return structuredClone({...row, to: each.to})
    })
    return {revision: hex24(made), routes: made}
  }

  function attach({own, account, name, view, append, connections}) {
    attached = {own, account, name, view, append}
    for (const id of ids()) {
      const kept = view.setting('providers.catalogue.' + id)
      if (kept?.v !== 1) continue
      const one = entry(id)
      one.records = list(kept.routes).map(({to, ...route}) => ({
        route: {...route, ready: 'unknown', available: 'unknown'},
        to
      }))
      one.written = signature(one.records)
      one.seenAt = kept.at
      one.expires = id === own ? kept.at + 3 * period : clock.now() + PAIRED_AGE
      one.advertised = id !== own && !one.records.some(each => each.route.reason?.startsWith(UPDATE))
    }
    // Saved connections answer at once, so an API choice works before the first scan has ended.
    const one = entry(own)
    const api = one.records.filter(each => each.route.type === 'api')
    const saved = apiRecords(own, connections, api, clock.now(), {ready: 'unknown', available: 'unknown'})
    const at = one.records.findIndex(each => each.route.type !== 'local')
    const rest = one.records.filter(each => each.route.type !== 'api')
    rest.splice(at < 0 ? rest.length : at, 0, ...saved)
    one.records = rest
    if (saved.length && one.seenAt === null) seenNow(one, 3 * period)
    stop = clock.every(period, () => {
      // A timer may run a little early or late, so what is due within half a period is due now.
      for (const id of ids()) if (entry(id).next - clock.now() < period / 2) refresh(id)
    })
    for (const id of ids()) refresh(id)
  }

  function advert(id, inventory) {
    if (closed || !attached || !paired(id)) return
    const one = entry(id)
    const {name} = device(id)
    seenNow(one, PAIRED_AGE)
    one.advertised = Array.isArray(inventory?.routes)
    hold(
      id,
      one.advertised
        ? inventory.routes
            .slice(0, ROWS)
            .map(row => advertised(id, row, name))
            .filter(Boolean)
            .sort((a, b) => order().indexOf(a.route.provider) - order().indexOf(b.route.provider))
        : beforeRecords(id, today.inventory(id)?.providers, name)
    )
    succeeded(one, clock.now())
  }

  function seen(id) {
    if (closed || !attached || !paired(id)) return
    const one = entry(id)
    seenNow(one, PAIRED_AGE)
    if (!one.fails) return
    one.fails = 0
    refresh(id)
  }

  return {
    routes,
    list: ids,
    machine,
    consented: (id, provider) =>
      routes(id).some(
        route => route.provider === provider && route.holds.includes('machine-run') && route.allowed === 'yes'
      ),
    installed(id, provider) {
      const found = recordsOf(id)
        .map(each => each.route)
        .filter(route => route.provider === provider && route.type === 'cli')
      return found.some(route => route.holds.includes('machine-run'))
        ? {ok: true, reason: null}
        : {ok: false, reason: found[0]?.reason ?? null}
    },
    refresh,
    attach,
    advert,
    seen,
    rows,
    bound: (id, provider) => recordsOf(id).find(each => each.route.provider === provider)?.to ?? null,
    failed(routeId, field) {
      if (field !== 'ready' && field !== 'available') return
      overlay.set(routeId, {...overlay.get(routeId), [field]: 'no'})
      for (const fn of listeners) fn()
    },
    on(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    close() {
      closed = true
      stop?.()
      listeners.clear()
    }
  }
}
