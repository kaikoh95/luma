// Contract 5.8, THE IMPORTED CHOICES: today's choices of provider and model become the one row text_choices, and the
// row goes back into today's keys. No key, rate or address is read: the sealed connection file is never opened.

import {serverModel} from './agent-discovery.js'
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

function nameOf(id, profile) {
  if (id === null) return 'No model selected'
  if (id === 'apple') return 'Apple Intelligence'
  if (Object.hasOwn(workerNames, id)) return workerNames[id]
  if (Object.hasOwn(CLI, id)) return CLI[id]
  if (id.startsWith('local:')) return 'Ollama · ' + id.slice(6)
  if (id.startsWith('saved:')) {
    const provider = id.split(':')[1]
    return API[provider] + ' · ' + profile.aiModel
  }
  return serverModel(id)?.name ?? id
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

// ---------------------------------------------------------------- the way back

const choicesOf = rows => {
  const row = rows.find(each => each.table === 'texts' && each.id === 'text_choices')
  return row ? JSON.parse(JSON.parse(row.text).text) : null
}

// The chat route in the form that setChat of hub/intelligence.js writes.
function chatRouteOf(id, profile) {
  const read = read1(id, profile),
    program = programOf(id)
  const model = id.startsWith('saved:') ? profile.aiModel : program || id === 'apple' ? null : read.model
  return {
    id,
    provider: program ? (program === 'gemini' ? 'geminiCLI' : program) : read.provider,
    kind: Object.hasOwn(workerNames, id) ? 'worker' : program ? 'cli' : id.startsWith('saved:') ? 'saved' : 'model',
    local: id === 'apple' || id.startsWith('local:'),
    ...(model ? {model} : {}),
    name: nameOf(id, profile)
  }
}

export function write({rows}) {
  const choices = choicesOf(rows)
  if (!choices) return {data: {}, files: [], unresolved: [], asis: []}
  const {settings, taken, ids, machine} = choices
  const old = choices.old ?? {}
  const unresolved = []
  const data = structuredClone(Object.fromEntries(keys.map(key => [key, old[key] ?? undefined])))
  data.featureRoutes = settings['providers.shown']
  const profile = Object.fromEntries(parts.profile.map(field => [field, old.profile?.[field] ?? undefined]))
  data.profile = profile

  const changed = [...new Set([...Object.keys(settings), ...Object.keys(taken)])].filter(
    each => (Object.hasOwn(settings, each) ? hex24(settings[each]) : undefined) !== taken[each]
  )
  const moved = each => changed.includes(each)
  const refuse = each => unresolved.push({table: 'texts', id: each, place: each, code: 'no_old_form'})
  const own = ownId(old.profile ?? {})
  const here = pin => pin.machine === 'mac' || pin.machine === machine

  // Today's ID for a pin, with the one that stood there before where it still fits.
  const idOf = (pin, before) => {
    if (!here(pin)) return null
    const type = providerNames[pin.provider].type
    if (type === 'cli') {
      const program = pin.provider === 'gemini-cli' ? 'gemini' : pin.provider
      return programOf(before) === program ? before : program
    }
    if (pin.provider === 'apple') return 'apple'
    if (type === 'local')
      return pin.model === null ? null : (pin.provider === 'ollama' ? 'local' : pin.provider) + ':' + pin.model
    const fits = id => ids[id]?.[0] === pin.provider && (pin.model === null || ids[id][1] === pin.model)
    return fits(before) ? before : (Object.keys(ids).find(fits) ?? null)
  }
  const named = id => {
    const model = ids[id]?.[1]
    return nameOf(id, model ? {...old.profile, aiModel: model} : (old.profile ?? {}))
  }

  // The agent. providers.on is its switch.
  const agent = () =>
    (data.agentSettings ??= {
      enabled: settings['providers.on'] !== false,
      provider: 'current',
      name: named(own),
      tools: [],
      connectors: {}
    })
  // Whether v1 holds a yes for what an ID runs. A local model needs none.
  const machineOf = each => each.split('.')[2]
  const consented = id => {
    const provider = read1(id, old.profile ?? {})?.provider
    return (
      !provider ||
      providerNames[provider].type === 'local' ||
      Object.keys(settings).some(
        each =>
          each.startsWith('providers.consent.') && each.endsWith('.' + provider) && here({machine: machineOf(each)})
      )
    )
  }
  const on = settings['providers.on'] !== false
  const switched = moved('providers.on') && on
  if (moved('providers.on') && !on) agent().enabled = false
  // Switched on, today's row has to say what the Planner says, also where the Planner itself did not change.
  const agentBefore = old.agentSettings?.provider ?? 'current'
  if (moved(PLANNER) || switched) {
    const setting = switched ? 'providers.on' : PLANNER
    const pin = settings[PLANNER]
    const id = pin ? idOf(pin, agentBefore === 'current' ? own : agentBefore) : 'current'
    if (id === null || !consented(id === 'current' ? own : id)) refuse(setting)
    else {
      agent().provider = id
      agent().name = named(id === 'current' ? own : id)
      if (Object.hasOwn(workerNames, id)) agent().workerConsent = true
      else delete agent().workerConsent
      if (switched) {
        agent().enabled = true
        // With intelligence on, today runs the profile's own model without asking.
        if (profile.intelligence === false && consented(own)) profile.intelligence = true
      }
    }
  }

  // Chat and notes.
  for (const [feature, key] of [
    ['chat', 'chatRoute'],
    ['notes', 'noteWriterPreference']
  ]) {
    const setting = featureName(feature)
    // A chat that never had a choice of its own follows a new Planner, so today's needs a route for it.
    const follows =
      feature === 'chat' &&
      !settings[setting] &&
      !taken[setting] &&
      moved(PLANNER) &&
      !unresolved.some(each => each.id === PLANNER)
    if (!moved(setting) && !follows) continue
    const pin = settings[setting] ?? (follows ? settings[PLANNER] : undefined)
    if (!pin) {
      data[key] = undefined
      continue
    }
    const before = feature === 'chat' ? old.chatRoute?.id : old.noteWriterPreference?.provider
    const id = idOf(pin, before)
    // The profile's own model is what a chat without a route runs on.
    if (follows && id === own && !programOf(id)) continue
    // No route goes back to a provider that v1 holds no yes for, wherever the yes was first given.
    if (id === null || !consented(id)) {
      refuse(setting)
      continue
    }
    data[key] =
      feature === 'chat'
        ? chatRouteOf(id, {...old.profile, aiModel: ids[id]?.[1] ?? old.profile?.aiModel})
        : {provider: id, name: named(id), external: !(id === 'apple' || id.startsWith('local:'))}
  }

  // Programs keep one model and one effort for each ID, and a mode for each feature.
  const preferences = () => (data.workerPreferences ??= {})
  for (const each of changed.filter(each => each.startsWith('providers.program.')))
    if (!here({machine: machineOf(each)})) refuse(each)
  for (const program of Object.keys(CLI)) {
    const provider = providerOfProgram(program)
    const setting = changed.find(
      each => each.startsWith('providers.program.') && each.endsWith('.' + provider) && here({machine: machineOf(each)})
    )
    if (!setting) continue
    const value = settings[setting]
    const found = programIds(old, program)
    const id = found[0] ?? program
    if (!value) delete preferences()[id]
    else
      preferences()[id] = {
        model: value.model ?? '',
        effort: value.effort ?? '',
        ...(Object.keys(value.modes).length ? {permissions: {...value.modes}} : {})
      }
  }
  // Which ID each place runs on after the way back.
  const chatId = data.chatRoute?.id ?? own
  const agentId = data.agentSettings?.provider ?? 'current'
  const plannerId = data.agentSettings?.enabled === false ? chatId : agentId === 'current' ? own : agentId
  const writer = data.noteWriterPreference?.provider
  const runs = {
    planner: plannerId,
    chat: chatId,
    notes: writer === 'current' ? own : (writer ?? plannerId),
    goals: plannerId,
    schedules: plannerId,
    desktop: plannerId
  }
  const settingOf = place => (place === 'planner' ? PLANNER : featureName(place))
  const pinAt = place => settings[settingOf(place)] ?? settings[PLANNER]
  for (const place of Object.keys(SCOPE)) {
    const setting = settingOf(place)
    if (!(moved(setting) || switched) || unresolved.some(each => each.id === setting)) continue
    const pin = pinAt(place),
      id = runs[place]
    if (!pin) continue
    // A feature with no key of its own today follows the Planner's provider.
    if (!here(pin) || !id || read1(id, old.profile ?? {})?.provider !== pin.provider) {
      refuse(setting)
      continue
    }
    if (!programOf(id)) {
      const model = read1(id, old.profile ?? {}).model
      const there = model?.old !== undefined ? ids[id]?.[1] : (model ?? ids[id]?.[1])
      if (pin.model !== null && there !== pin.model) refuse(setting)
      continue
    }
    // All who run on this ID have to agree on its model and effort.
    const others = Object.keys(SCOPE)
      .filter(each => runs[each] === id)
      .map(pinAt)
    const scope = SCOPE[place]
    const saved = preferences()[id] ?? {model: '', effort: ''}
    const mode = saved.permissions?.[scope] || saved.permissions?.default || null
    if (
      others.some(each => each && (each.model !== pin.model || each.effort !== pin.effort)) ||
      (place === 'desktop' && pin.mode !== mode)
    ) {
      refuse(setting)
      continue
    }
    const permissions = {...saved.permissions, ...(pin.mode !== mode && pin.mode ? {[scope]: pin.mode} : {})}
    if (pin.mode === null) delete permissions[scope]
    const next = {
      model: pin.model ?? '',
      effort: pin.effort ?? '',
      ...(Object.keys(permissions).length ? {permissions} : {})
    }
    if (next.model || next.effort || next.permissions) preferences()[id] = next
    else delete preferences()[id]
  }
  // A mode written for one place is not the mode of another that runs on the same program.
  for (const place of Object.keys(SCOPE)) {
    const setting = settingOf(place),
      pin = pinAt(place),
      id = runs[place]
    const saved = data.workerPreferences?.[id]
    if (
      !saved ||
      !pin ||
      !here(pin) ||
      unresolved.some(each => each.id === setting) ||
      read1(id, old.profile ?? {}).provider !== pin.provider
    )
      continue
    const scope = SCOPE[place]
    if ((saved.permissions?.[scope] || saved.permissions?.default || null) === pin.mode) continue
    if (scope === 'default' || !pin.mode) {
      refuse(setting)
      continue
    }
    data.workerPreferences[id] = {...saved, permissions: {...saved.permissions, [scope]: pin.mode}}
  }
  // Today has one field for the Planner and the machine agents. Where it holds something else, that is said.
  const agents = settings[AGENTS]
  const row = data.agentSettings,
    id = row?.provider
  const worker = Object.hasOwn(workerNames, id ?? '') && row.workerConsent === true
  const saved = data.workerPreferences?.[id]
  const held = agents
    ? worker &&
      here(agents) &&
      read1(id, old.profile ?? {}).provider === agents.provider &&
      (saved?.model || null) === agents.model &&
      (saved?.effort || null) === agents.effort &&
      (saved?.permissions?.default || null) === agents.mode
    : // One that was taken away in v1 is still there in today's row.
      !(moved(AGENTS) && worker && row.enabled)
  if (!held && !unresolved.some(each => each.id === AGENTS)) refuse(AGENTS)
  // Other choices have no form today.
  for (const each of changed) {
    if (/^route\.(chat|machine|automation)\./.test(each) && settings[each]) refuse(each)
  }

  // A yes that was taken back stays taken back.
  for (const each of changed) {
    const match = /^providers\.consent\.[^.]+\.(.+)$/.exec(each)
    if (!match || settings[each] || !here({machine: machineOf(each)})) continue
    const uses = id => read1(id, old.profile ?? {})?.provider === match[1]
    if (data.agentSettings && uses(agentId === 'current' ? own : agentId)) data.agentSettings.enabled = false
    if (data.chatRoute && uses(data.chatRoute.id)) data.chatRoute = undefined
    if (profile.aiProvider === match[1]) profile.intelligence = false
  }

  // A key that lost a field to the import stays as it stands while its choice is unchanged.
  const asis = []
  for (const key of [...keys, 'profile']) {
    const places = (old.left ?? []).filter(
      place => place === 'luma.json/' + key || place.startsWith('luma.json/' + key + '/')
    )
    if (!places.length) continue
    const unchanged =
      key === 'featureRoutes'
        ? !moved('providers.shown')
        : key === 'profile'
          ? parts.profile.every(field => same(profile[field], old.profile?.[field]))
          : same(data[key], old[key])
    if (unchanged) asis.push(key)
    else unresolved.push(...places.map(place => ({table: 'texts', id: null, place, code: 'not_carried'})))
  }
  return {data, files: [], unresolved, asis}
}

// ---------------------------------------------------------------- one edit, one new choice, one taken away

export function change({rows}) {
  const choices = choicesOf(rows)
  const settings = {...choices.settings}
  settings['providers.on'] = settings['providers.on'] === false
  const pin = settings[PLANNER] ?? settings[featureName('chat')]
  if (pin && !settings[featureName('notes')]) settings[featureName('notes')] = pin
  delete settings[featureName('chat')]
  return {
    changes: [{table: 'texts', id: 'text_choices', value: rowOf({...choices, settings})}],
    edited: 'text_choices',
    added: null,
    removed: null
  }
}
