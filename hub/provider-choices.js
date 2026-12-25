// The choices of provider and model (Contract 5.8): their names and forms, the order in which they are read, and
// the one writer. Pure and synchronous: it reads the view it is given and answers what to append.

import {sensitive} from './agent-handoffs.js'
import {canonical, machineId, sha} from './engine-identity.js'
import {providerNames, withNamed} from './provider-catalogue.js'

// The providers and their types are those of the catalogue. A phone's own AI is no setting's provider.
const typeOf = provider =>
  provider !== 'phone' && Object.hasOwn(providerNames, provider) ? providerNames[provider].type : null
const PURPOSES = ['reasoning-only', 'machine-run']
const LEVELS = ['saved', 'feature', 'role', 'machineOverride']

// The two last actions are names of a level and no rows of the registry.
export const features = Object.freeze(
  [
    ['chat', 'luma.ask', 'Chat'],
    ['notes', 'notes.draft', 'Notes'],
    ['goals', 'automations.run', 'Goals'],
    ['schedules', 'automations.schedule', 'Schedules'],
    ['desktop', 'desktop.task', 'Desktop']
  ].map(([feature, action, label]) => Object.freeze({feature, action, label}))
)

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
// Exactly these fields, none of them undefined.
const exact = (value, names) =>
  isObject(value) && Object.keys(value).length === names.length && names.every(name => value[name] !== undefined)
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 256
const textOrNull = value => value === null || text(value)
const PIN = ['machine', 'provider', 'model', 'effort', 'mode']

// The two modes of each program in which the person asked not to be asked. Every other mode is neither.
const NOT_ASKED = {
  claude: {full: 'bypassPermissions', automatic: 'auto'},
  codex: {full: 'danger-full-access', automatic: 'automatic'},
  'gemini-cli': {full: 'yolo'}
}
/** The mode of the program in which it does not ask at all, or null. */
export const fullModeOf = provider => (Object.hasOwn(NOT_ASKED, provider) ? NOT_ASKED[provider].full : null)
/** 'full', 'automatic', or null for a mode that leaves every card of Luma's where it is. */
export const silences = (provider, mode) =>
  Object.entries(NOT_ASKED[provider] ?? {}).find(([, id]) => id === mode)?.[0] ?? null

// These fields, and beside them the mark that the person confirmed full access. A choice from before it has none.
const marked = (value, names) =>
  exact(value, names) || (value?.confirmed === true && exact(value, [...names, 'confirmed']))
const isPin = value =>
  marked(value, PIN) &&
  text(value.machine) &&
  text(value.provider) &&
  textOrNull(value.model) &&
  textOrNull(value.effort) &&
  textOrNull(value.mode)
const hex24 = value => sha(value).slice('sha256:'.length, 'sha256:'.length + 24)

// ---------------------------------------------------------------- names

const subject = value => /^[A-Za-z0-9_.:-]{1,128}$/.test(value)
const ROUTES = {
  chat: subject,
  automation: subject,
  feature: action => features.some(f => f.action === action),
  role: purpose => PURPOSES.includes(purpose),
  machine: id => machineId(id).ok
}

// What a name names, or null for a name that nothing may write here.
function parse(name) {
  if (name === 'providers.on') return {kind: 'on'}
  if (name === 'providers.shown') return {kind: 'shown'}
  if (typeof name !== 'string') return null
  const [head, group, ...rest] = name.split('.')
  const tail = rest.join('.')
  if (head === 'route')
    return Object.hasOwn(ROUTES, group) && ROUTES[group](tail) ? {kind: 'route', group, id: tail} : null
  if (head !== 'providers' || !['consent', 'program'].includes(group) || rest.length !== 2) return null
  const [machine, provider] = rest
  if (!machineId(machine).ok || !typeOf(provider)) return null
  return {kind: group, machine, provider}
}

// ---------------------------------------------------------------- the row of all choices

const empty = machine => ({v: 1, machine, settings: {}, taken: {}, ids: {}, old: null})
const read = view => {
  const row = view.text('text_choices')
  return row ? JSON.parse(row.text) : empty(null)
}
function change(choices) {
  const body = canonical(choices)
  const bytes = Buffer.from(body)
  return {
    table: 'texts',
    id: 'text_choices',
    value: {
      id: 'text_choices',
      author: {kind: 'luma', id: 'none', label: 'none'},
      text: body,
      bytes: bytes.length,
      sha: sha(bytes)
    }
  }
}
// The owner's own words stand in the row alone. The journal holds their digest.
const entry = (name, value) => ({
  type: 'setting',
  name,
  value: name === 'providers.shown' && value !== null ? {sha: sha(value)} : value
})

// ---------------------------------------------------------------- routes

const fits = (route, pin) =>
  route.host === pin.machine &&
  route.provider === pin.provider &&
  (pin.model === null || (route.model !== 'undisclosed' && route.model === pin.model))
// A route without a list of efforts offers none.
const offers = (route, {effort, mode}) =>
  // A program takes what it takes: it alone says that it does not know an effort.
  (effort === null || route.type === 'cli' || route.efforts?.includes(effort) === true) &&
  (mode === null || route.permissions.includes(mode))

// ---------------------------------------------------------------- providers.shown

// The rules of hub/feature-routes.js for a row that the owner wrote.
const label = value =>
  typeof value === 'string' &&
  value.trim() === value &&
  /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,63}$/u.test(value) &&
  !value.includes('..') &&
  !sensitive(value) &&
  !/\b(?:com|org|net|io|dev)\b$/i.test(value.split('.').length > 1 ? value : '')
const plain = (value, max) =>
  typeof value === 'string' &&
  value.length <= max &&
  value.isWellFormed() &&
  !/[\p{C}]/u.test(value.replace(/[\r\n\t]/g, '')) &&
  !sensitive(value)
const normalize = value => value.normalize('NFKC').toLowerCase().trim()
const unique = list => new Set(list).size === list.length

function customRow(row) {
  if (!exact(row, ['id', 'kind', 'name', 'via', 'detail', 'origin', 'enabled'])) return false
  const own = row.via === 'Luma'
  return (
    text(row.id) &&
    ['skill', 'connector'].includes(row.kind) &&
    label(row.name) &&
    label(row.via) &&
    (own ? row.kind === 'skill' : normalize(row.via) !== 'luma') &&
    plain(row.detail, own ? 1500 : 200) &&
    row.detail === row.detail.trim() &&
    (!own || row.detail !== '') &&
    row.origin === 'custom' &&
    typeof row.enabled === 'boolean'
  )
}
const shown = value =>
  exact(value, ['custom', 'enabled']) &&
  Array.isArray(value.custom) &&
  Array.isArray(value.enabled) &&
  value.custom.length <= 48 &&
  value.custom.every(customRow) &&
  value.enabled.every(text) &&
  unique(value.enabled) &&
  unique(value.custom.map(row => row.id)) &&
  unique(value.custom.map(row => JSON.stringify([row.kind, normalize(row.name), normalize(row.via)]))) &&
  value.custom.filter(row => row.enabled).length + value.enabled.length <= 24

// ---------------------------------------------------------------- reading

export function choiceOf(view, {feature, chat, automation, machine, purpose}) {
  const action = features.find(f => f.feature === feature)?.action ?? feature
  const at = name => {
    const value = view.setting(name)
    return isPin(value) ? value : null
  }
  const found = {
    // A run of an automation never takes the choice of the chat it was started in.
    saved: automation != null ? at('route.automation.' + automation) : chat != null ? at('route.chat.' + chat) : null,
    feature: action != null ? at('route.feature.' + action) : null,
    role: purpose != null ? at('route.role.' + purpose) : null,
    machineOverride: machine != null ? at('route.machine.' + machine) : null
  }
  const level = LEVELS.find(name => found[name]) ?? null
  return {pin: level && found[level], level}
}

export function explain(view, pin, routes, nameOf) {
  const no = (reason, route = null) => ({available: false, reason, route})
  if (!pin) return {available: true, reason: null, route: null}
  const there = withNamed(routes, pin).filter(route => fits(route, pin))
  if (!there.length)
    return no(`This model is no longer offered on ${nameOf?.(pin.machine) ?? 'that machine'}. Choose another.`)
  const offered = there.filter(route => offers(route, pin))
  if (!offered.length) return no('This effort or permission mode is no longer offered. Choose another.')
  const usable = route => route.allowed === 'yes' && route.ready !== 'no' && route.available !== 'no'
  const route = offered.find(usable)
  if (route) return {available: true, reason: null, route}
  const [first] = offered
  return no(
    first.reason ??
      (first.allowed !== 'yes'
        ? 'You have not agreed to use this connection.'
        : first.ready === 'no'
          ? 'It is not ready on this machine.'
          : 'It is not answering now.'),
    first
  )
}

// ---------------------------------------------------------------- writing

const NONE = {model: null, effort: null, modes: {}}
const modeOf = (program, feature) => program.modes[feature] ?? program.modes.default ?? null
const isProgram = value =>
  marked(value, ['model', 'effort', 'modes']) &&
  textOrNull(value.model) &&
  textOrNull(value.effort) &&
  isObject(value.modes) &&
  Object.entries(value.modes).every(
    ([key, mode]) => (key === 'default' || features.some(f => f.feature === key)) && text(mode)
  )

// Each form answers null, or the code that refuses the value.
const FORMS = {
  on: value => (typeof value === 'boolean' ? null : 'invalid_input'),
  shown: value => (shown(value) ? null : 'invalid_input'),
  route(value, _, view, {routes, bound}) {
    if (!isPin(value)) return 'invalid_input'
    const there = withNamed(routes, value).filter(route => fits(route, value))
    if (!there.some(route => offers(route, value))) return 'not_offered'
    if (!there.some(route => route.type !== 'local')) return null
    const given = view.setting(`providers.consent.${value.machine}.${value.provider}`)
    return given && given.to === bound(value.machine, value.provider) ? null : 'consent_needed'
  },
  consent(value, {machine, provider}, _, {bound}) {
    if (!exact(value, ['name', 'to']) || !text(value.name) || !text(value.to)) return 'invalid_input'
    return value.to === bound(machine, provider) ? null : 'stale_revision'
  },
  // The pins that follow a default are written pins, so a default has to be offered as one.
  program(value, {machine, provider}, _, {routes}) {
    if (!isProgram(value)) return 'invalid_input'
    const modes = Object.values(value.modes)
    if (value.model === null && value.effort === null && !modes.length) return null
    const pin = {machine, provider, model: value.model}
    const there = withNamed(routes, pin).filter(route => fits(route, pin))
    return (modes.length ? modes : [null]).every(mode =>
      there.some(route => offers(route, {effort: value.effort, mode}))
    )
      ? null
      : 'not_offered'
  }
}

// The route settings whose pin had the program's model and effort take the new ones. No mode is ever written into a
// pin: one that names none follows the default by itself. A pin that holds the automatic or full mode of the default
// loses it when the default does, so that taking it back takes it back everywhere.
function followers(settings, {machine, provider}, before, after) {
  const moved = []
  for (const [name, pin] of Object.entries(settings)) {
    const at = parse(name)
    if (at?.kind !== 'route' || pin.machine !== machine || pin.provider !== provider) continue
    const feature =
      at.group === 'chat' ? 'chat' : at.group === 'feature' ? features.find(f => f.action === at.id).feature : 'default'
    const was = modeOf(before, feature)
    const taken = pin.mode === was && modeOf(after, feature) !== was && silences(provider, was) !== null
    const follows =
      pin.model === before.model && pin.effort === before.effort && (pin.mode === null || pin.mode === was)
    if (!taken && !follows) continue
    const next = {...pin, ...(follows && {model: after.model, effort: after.effort}), ...(taken && {mode: null})}
    if (taken) delete next.confirmed
    if (PIN.some(field => next[field] !== pin[field])) moved.push([name, next])
  }
  return moved
}

export function choose(view, {name, value}, {routes, bound, now}) {
  const at = parse(name)
  const code =
    !at || value === undefined
      ? 'invalid_input'
      : value === null
        ? null
        : FORMS[at.kind](value, at, view, {routes, bound})
  if (code) return {ok: false, code}
  const stored = at.kind === 'consent' && value !== null ? {at: now, name: value.name, to: value.to} : value
  const choices = read(view)
  const writes = [[name, stored]]
  if (at.kind === 'program')
    writes.push(...followers(choices.settings, at, choices.settings[name] ?? NONE, stored ?? NONE))
  for (const [each, next] of writes) {
    if (next === null) delete choices.settings[each]
    else choices.settings[each] = next
  }
  return {ok: true, entries: writes.map(([each, next]) => entry(each, next)), changes: [change(choices)], value: stored}
}

// ---------------------------------------------------------------- taking over what was imported

// The import knows the coordinator only as 'mac', and an old ID of a saved connection only as {old:<ID>}.
export function takeOver(view, {machine, connections, now}) {
  if (view.setting('providers.imported') != null) return null
  const imported = {type: 'setting', name: 'providers.imported', value: {at: now}}
  if (!view.text('text_choices')) return {entries: [imported], changes: [change(empty(machine))]}
  const choices = read(view)
  const connectionOf = provider => connections.find(each => each.provider === provider)
  const modelOf = (provider, model) => {
    const connection = connectionOf(provider)
    if (model?.old !== undefined) return connection?.variants[model.old] ?? model.old
    return model ?? connection?.model ?? null
  }
  const local = id => (id === 'mac' ? machine : id)
  const settings = {}
  for (const [was, value] of Object.entries(choices.settings)) {
    const parts = was.split('.')
    if (parts[0] === 'providers' && (parts[1] === 'consent' || parts[1] === 'program')) parts[2] = local(parts[2])
    if (parts[0] === 'route' && parts[1] === 'machine') parts[2] = local(parts[2])
    const name = parts.join('.')
    if (parts[0] === 'route') {
      const host = local(value.machine)
      // Saved connections are the coordinator's own, so only its pins take a model from them.
      settings[name] = {
        ...value,
        machine: host,
        model: host === machine ? modelOf(value.provider, value.model) : value.model
      }
    } else if (parts[1] === 'consent') {
      const provider = parts[3]
      const to = typeOf(provider) === 'cli' ? hex24(['program', provider]) : connectionOf(provider)?.to
      // A consent whose connection is gone is left out.
      if (to) settings[name] = {at: value.at ?? now, name: value.name, to}
    } else settings[name] = value
  }
  const ids = Object.fromEntries(
    Object.entries(choices.ids).map(([id, [provider, model]]) => [id, [provider, modelOf(provider, model)]])
  )
  const taken = Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, hex24(value)]))
  return {
    entries: [...Object.entries(settings).map(([name, value]) => entry(name, value)), imported],
    changes: [change({v: 1, machine, settings, taken, ids, old: choices.old})]
  }
}
