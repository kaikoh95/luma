// Contract 5.8, THE IMPORTED CHOICES: today's choices of provider and model become the one row text_choices.
// No key, rate or address is read: the sealed connection file is never opened.

import {workerNames} from './agent-workers.js'
import {canonical, sha} from './engine-identity.js'
import {providerNames} from './provider-catalogue.js'
import {choose, features} from './provider-choices.js'
import {addRow, isObject} from './workspace-import.js'

export const name = 'providers'
export const keys = ['agentSettings', 'chatRoute', 'workerPreferences', 'noteWriterPreference', 'featureRoutes']
export const folders = []
// The profile stays where it is. These four of its fields say which model is its own.
export const parts = {profile: ['aiProvider', 'aiModel', 'ollama', 'intelligence']}

// The names that today's code gives (hub/intelligence.js and hub/agent.js).
const API = {openai: 'OpenAI', anthropic: 'Claude', gemini: 'Gemini', xai: 'Grok', 'ollama-custom': 'Ollama endpoint'}
const CLI = {claude: 'Claude Code', codex: 'Codex CLI', gemini: 'Gemini CLI'}
// The scope of a program's permissions that each place reads. A desktop task has none of its own.
const SCOPE = {
  planner: 'default',
  chat: 'chat',
  notes: 'notes',
  goals: 'goals',
  schedules: 'schedules',
  desktop: 'default'
}

const PLANNER = 'route.role.reasoning-only'
const AGENTS = 'route.role.machine-run'
const featureName = feature => 'route.feature.' + features.find(each => each.feature === feature).action
const hex24 = value => sha(value).slice('sha256:'.length, 'sha256:'.length + 24)
const same = (a, b) => canonical(a ?? null) === canonical(b ?? null)

// ---------------------------------------------------------------- the forms of an ID

const isApi = provider => Object.hasOwn(API, provider)
const programOf = id => /^(?:worker:)?(codex|claude|gemini)$/.exec(id)?.[1] ?? null
const providerOfProgram = program => (program === 'gemini' ? 'gemini-cli' : program)

// The profile's own choice as an ID, or null where nothing is selected (hub/intelligence.js, selected).
function ownId(profile) {
  if (isApi(profile.aiProvider)) return 'saved:' + profile.aiProvider
  if (profile.aiProvider === 'apple') return 'apple'
  return profile.ollama ? 'local:' + profile.ollama : null
}

// What an ID names. model is {old:<ID>} where the keys alone do not say it, and null for the connection's own.
function read1(id, profile) {
  if (typeof id !== 'string') return null
  if (id === 'apple') return {provider: 'apple', model: null}
  const local = /^(local|lmstudio|llamacpp):(.+)$/s.exec(id)
  if (local) return {provider: local[1] === 'local' ? 'ollama' : local[1], model: local[2]}
  const program = programOf(id)
  if (program) return {provider: providerOfProgram(program), model: null, id}
  const saved = /^saved:([a-z-]+)(?::([a-f0-9]{24}))?$/.exec(id)
  if (!saved || !isApi(saved[1])) return null
  const model = saved[2] ? {old: id} : profile.aiProvider === saved[1] && profile.aiModel ? profile.aiModel : null
  return {provider: saved[1], model, id}
}

// ---------------------------------------------------------------- what a field may look like

const PLAIN = /^[\w .:@·()+/-]{0,256}$/
// The value without the fields that look like a key, an address or a path. Each place names fields and no value.
function clean(value, place, left) {
  if (typeof value === 'string') {
    if (PLAIN.test(value) && !value.includes('://')) return value
    left.push(place)
    return undefined
  }
  if (Array.isArray(value))
    return value.map((each, i) => clean(each, place + '/' + i, left)).filter(each => each !== undefined)
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .map(([field, each]) => [field, clean(each, place + '/' + field, left)])
      .filter(([, each]) => each !== undefined)
  )
}

// The rules of hub/feature-routes.js, as the one writer of the choices holds them.
const shownFits = value =>
  choose(
    {text: () => null, setting: () => null},
    {name: 'providers.shown', value},
    {routes: [], bound: () => null, now: 0}
  ).ok

function cleanShown(value, left) {
  if (value === undefined) return undefined
  const place = 'luma.json/featureRoutes'
  if (isObject(value) && shownFits(value)) return value
  const {custom, enabled, ...more} = isObject(value) ? value : {}
  const keep = (list, field, fits) =>
    (Array.isArray(list) ? list : (left.push(place + '/' + field), [])).filter((each, i) => {
      if (fits(each)) return true
      left.push(place + '/' + field + '/' + i)
      return false
    })
  left.push(...Object.keys(more).map(field => place + '/' + field))
  const made = {
    custom: keep(custom, 'custom', row => shownFits({custom: [row], enabled: []})),
    enabled: keep(enabled, 'enabled', id => shownFits({custom: [], enabled: [id]}))
  }
  if (shownFits(made)) return made
  left.push(place)
  return undefined
}

// ---------------------------------------------------------------- reading

const rowOf = choices => {
  const text = canonical(choices)
  const bytes = Buffer.from(text)
  return {
    id: 'text_choices',
    author: {kind: 'luma', id: 'none', label: 'none'},
    text,
    bytes: bytes.length,
    sha: sha(bytes)
  }
}

// Today's preferences of one program may stand under its own ID and under that of its worker.
const programIds = (old, program) => {
  const chosen = [old.agentSettings?.provider, old.chatRoute?.id].filter(id => programOf(id) === program)
  return [...chosen, 'worker:' + program, program].filter(id => old.workerPreferences?.[id])
}

function settingsOf(old, shown) {
  const profile = old.profile
  const settings = {},
    ids = {}
  const agent = old.agentSettings,
    chat = old.chatRoute
  const own = ownId(profile)

  // As settings() of hub/agent.js works it out, and off where intelligence is off with no chat route.
  const ownRead = read1(own, profile)
  const without = !!ownRead && !isApi(ownRead.provider) && profile.intelligence === true
  const on = !!(agent ? agent.enabled : without) && !(profile.intelligence === false && !chat)
  settings['providers.on'] = on

  // 'current' of the agent is the profile's own model. With the agent off the Planner is that of the chat.
  const chatId = chat?.id ?? own
  const agentId = agent?.provider ?? 'current'
  const plannerId = !on ? chatId : agentId === 'current' ? own : agentId

  const prefs = id => old.workerPreferences?.[id]
  const pinOf = (id, place) => {
    const read = read1(id, profile)
    if (!read) return null
    if (read.id?.startsWith('saved:')) ids[read.id] = [read.provider, read.model]
    const saved = programOf(id) ? prefs(id) : null
    return {
      machine: 'mac',
      provider: read.provider,
      model: saved?.model || read.model,
      effort: saved?.effort || null,
      mode: saved?.permissions?.[SCOPE[place]] || saved?.permissions?.default || null
    }
  }

  const planner = pinOf(plannerId, 'planner')
  if (planner) settings[PLANNER] = planner
  // A writer set to 'current' is the profile's own model, as the agent's 'current' is.
  const writerId = old.noteWriterPreference?.provider
  // Where it has none, a provider of an API with no model among them, today shows that writer as not available.
  const unavailable = writerId === 'current' && (own === null || (isApi(profile.aiProvider) && !profile.aiModel))
  const writer = unavailable ? null : writerId === 'current' ? own : writerId
  const chosen = {chat: chatId, notes: writer ?? plannerId, goals: plannerId, schedules: plannerId, desktop: plannerId}
  const set = {chat: !!chat, notes: !!writer}
  for (const {feature} of features) {
    // The notes follow the Planner then, so they get no pin, also where their mode would differ.
    if (unavailable && feature === 'notes') continue
    const pin = pinOf(chosen[feature], feature)
    if (pin && (set[feature] || !same(pin, planner))) settings[featureName(feature)] = pin
  }
  // A worker runs today's native tasks.
  if (on && agent?.enabled && agent.workerConsent === true && Object.hasOwn(workerNames, agentId) && planner)
    settings[AGENTS] = planner

  // Only a yes that today's data holds, for what runs today without asking again.
  const consent = (id, label) => {
    const read = read1(id, profile)
    if (!read) return
    const type = providerNames[read.provider].type
    if (type === 'local') return
    settings['providers.consent.mac.' + read.provider] = {
      at: null,
      name: label || providerNames[read.provider].label,
      to: null
    }
  }
  if (profile.intelligence === true && isApi(profile.aiProvider)) consent(own, providerNames[profile.aiProvider].label)
  if (agent?.enabled === true) {
    const id = agentId === 'current' ? own : agentId
    // Today saves an enabled agent only with the yes (hub/agent.js), and a worker with a yes of its own.
    if (!Object.hasOwn(workerNames, id) || agent.workerConsent === true) consent(id, agent.name)
  }
  if (chat) consent(chat.id, chat.name)

  for (const program of Object.keys(CLI)) {
    const [id] = programIds(old, program)
    if (!id) continue
    const {model, effort, permissions} = prefs(id)
    settings['providers.program.mac.' + providerOfProgram(program)] = {
      model: model || null,
      effort: effort || null,
      modes: Object.fromEntries(Object.entries(permissions ?? {}).filter(([, mode]) => mode))
    }
  }
  if (shown !== undefined) settings['providers.shown'] = shown
  // The connection of the profile can be chosen again, so it keeps its ID too.
  const primary = read1(isApi(profile.aiProvider) ? own : null, profile)
  if (primary) ids[primary.id] = [primary.provider, primary.model]
  return {settings, ids, unavailable}
}

export async function read({data, machine}) {
  const left = []
  const old = {}
  for (const key of keys.filter(key => key !== 'featureRoutes'))
    old[key] = data[key] === undefined ? null : (clean(data[key], 'luma.json/' + key, left) ?? null)
  old.profile = Object.fromEntries(
    parts.profile.map(field => {
      const value = data.profile?.[field]
      return [field, value === undefined ? null : (clean(value, 'luma.json/profile/' + field, left) ?? null)]
    })
  )
  const shown = cleanShown(data.featureRoutes, left)
  const {settings, ids, unavailable} = settingsOf(old, shown)
  if (unavailable) left.push('luma.json/noteWriterPreference/provider')
  // Which fields stayed behind, by name, so that the way back leaves their keys alone.
  if (left.length) old.left = left
  const taken = Object.fromEntries(Object.entries(settings).map(([each, value]) => [each, hex24(value)]))
  const rows = []
  addRow(rows, 'texts', rowOf({v: 1, machine, settings, taken, ids, old}))
  return {rows, files: [], unresolved: left.map(place => ({table: 'texts', id: null, place, code: 'not_carried'}))}
}
