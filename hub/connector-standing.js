// @ts-check
// Contract 5.25: whether an owner's standing grant covers a call. Pure, and covers() is the only place that decides.
// canonical and sha are written in engine-identity.js alone (Contract I), so the digest takes them from there.
import {sha} from './engine-identity.js'

const DAY = 86_400_000
const NAMES = ['reasoning_start', 'task_and_workflow_start', 'device_action', 'own_note_save', 'web_address']
const DEVICE_ACTIONS = ['timer', 'volume', 'window', 'launch']
// A Map, so that a row id such as 'constructor' finds nothing.
const ROWS = new Map([
  ['luma.ask', 'reasoning_start'],
  ['luma.steer', 'reasoning_start'],
  ['tasks.run', 'task_and_workflow_start'],
  ['automations.run', 'task_and_workflow_start'],
  ...DEVICE_ACTIONS.map(type => /** @type {[string, string]} */ (['devices.run.' + type, 'device_action'])),
  ['notes.save', 'own_note_save'],
  ['web.read', 'web_address']
])
const PRIVATE_READS = [
  'notes:read',
  'media:read',
  'owner_chats:read',
  'automation:read',
  'universe:read',
  'interactive:propose',
  'tasks:run'
]
// The origins of an operation that no grant reaches. A child of an asked run is a 'step'.
const NEVER_FROM = ['step', 'schedule', 'launch', 'bridge']
const ID = /^stand_[A-Za-z0-9_-]{22}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DIGEST = /^sha256:[0-9a-f]{64}$/
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
// A last label of digits or in hex makes a URL parser read the host as an address in numbers.
const NUMBER = /(^|\.)([0-9]+|0x[0-9a-f]*)$/

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && value.length > 0
const isWhole = value => Number.isInteger(value) && value >= 0
// Exactly these fields, each with a value.
const closed = (value, fields) =>
  isObject(value) &&
  Object.keys(value).length === fields.length &&
  fields.every(field => Object.hasOwn(value, field) && value[field] !== undefined)
const listOf = (value, ok) =>
  Array.isArray(value) && value.length > 0 && value.every(ok) && new Set(value).size === value.length

const deviceCovers = (value, givenAt) => {
  const launches = Array.isArray(value?.actions) && value.actions.includes('launch')
  return (
    closed(value, ['machine', 'actions', ...(launches ? ['apps'] : []), 'until']) &&
    UUID.test(value.machine) &&
    listOf(value.actions, action => DEVICE_ACTIONS.includes(action)) &&
    (!launches || listOf(value.apps, isText)) &&
    isWhole(value.until) &&
    value.until <= givenAt + 366 * DAY
  )
}

const taskCovers = value => {
  if (value?.kind === 'task')
    return (
      closed(value, ['kind', 'provider', 'machine', 'mode']) &&
      isText(value.provider) &&
      UUID.test(value.machine) &&
      isText(value.mode)
    )
  return (
    closed(value, ['kind', 'id', 'revision', 'definition', 'freeText']) &&
    (value.kind === 'workflow' || value.kind === 'goal') &&
    isText(value.id) &&
    isWhole(value.revision) &&
    value.revision >= 1 &&
    DIGEST.test(value.definition) &&
    typeof value.freeText === 'boolean'
  )
}

// The closed form of COVERS for each name.
const FORMS = {
  reasoning_start: value =>
    closed(value, ['provider', 'machine', 'model']) &&
    isText(value.provider) &&
    UUID.test(value.machine) &&
    isText(value.model),
  task_and_workflow_start: taskCovers,
  device_action: deviceCovers,
  own_note_save: value => closed(value, []),
  web_address: value => closed(value, ['host']) && HOST.test(value.host) && !NUMBER.test(value.host)
}

export const digestOf = (id, connection, name, covers, given) =>
  sha(['luma.standing.v1', id, connection, name, covers, given])

// What Always allow on a card covers as it is given. A device action has an end date: the furthest one, a year on.
export const lasting = (name, covers, now) => (name === 'device_action' ? {...covers, until: now + 365 * DAY} : covers)

// The standing grant that covers exactly the call a card shows, as [action, covers], or null.
export function shownBy({row, input, target, launch, workflow}) {
  if (row.effect === 'draft') return target.kind === 'note' ? ['notes.save', {}] : null
  if (row.id === 'luma.ask' && launch?.provider)
    return [row.id, {provider: launch.provider, machine: launch.machine, model: launch.model ?? 'any'}]
  if (row.id === 'tasks.run' && launch?.provider)
    return [row.id, {kind: 'task', provider: launch.provider, machine: launch.machine, mode: input.mode ?? 'default'}]
  if (row.id === 'automations.run' && workflow) {
    const {id, revision, definition, freeText} = workflow
    return [row.id, {kind: 'workflow', id, revision, definition, freeText}]
  }
  if (row.id.startsWith('devices.run.')) {
    const action = row.id.slice('devices.run.'.length)
    return [row.id, {machine: input.machine, actions: [action], ...(action === 'launch' && {apps: [input.app]})}]
  }
  if (row.id === 'web.read') return [row.id, {host: URL.parse(input.address)?.hostname}]
  return null
}

function goodGrant(grant, name, connection) {
  if (!closed(grant, ['id', 'connection', 'covers', 'given', 'digest'])) return false
  const {id, covers: what, given, digest} = grant
  return (
    typeof id === 'string' &&
    ID.test(id) &&
    grant.connection === connection &&
    closed(given, ['by', 'at', 'surface']) &&
    UUID.test(given.by) &&
    isWhole(given.at) &&
    (given.surface === 'app' || given.surface === 'portal') &&
    FORMS[name](what, given.at) &&
    digest === digestOf(id, connection, name, what, given)
  )
}

function parse({id, door, switches}) {
  if (!closed(switches, ['version', ...NAMES])) return null
  const {version} = switches
  if (version !== 1 && version !== 2) return null
  const seen = new Set()
  for (const name of NAMES) {
    const value = switches[name]
    if (value === 'press') continue
    if (version === 1 || door === 'hosted') return null
    if (!closed(value, ['value', 'grants']) || value.value !== 'standing') return null
    const {grants} = value
    if (!Array.isArray(grants) || grants.length < 1 || grants.length > 20) return null
    for (const grant of grants) {
      if (!goodGrant(grant, name, id) || seen.has(grant.id)) return null
      seen.add(grant.id)
    }
  }
  return {...switches, version: 2}
}

// The switches of a connection's record. One bad value fails the whole record.
export function read(record) {
  try {
    const switches = parse(record)
    if (switches) return {ok: true, switches}
  } catch {
    // A value with no canonical form has no digest that fits.
  }
  return {ok: false, code: 'scope_needed'}
}

export function nameOf({row}) {
  return ROWS.get(row.id) ?? null
}

// A dispatch goes to the named provider and machine, under a consent that is not later than the grant.
function dispatch(what, grant, {route, consentedAt}) {
  if (!route || route.provider !== what.provider || route.host !== what.machine) return 'route'
  if (!isWhole(consentedAt) || consentedAt > grant.given.at) return 'consent'
  return null
}

const onHost = (address, host) => {
  const url = URL.parse(address)
  return (
    url !== null && url.protocol === 'https:' && url.hostname === host && !url.port && !url.username && !url.password
  )
}

// For each name: null where the grant covers the call, else why it does not.
const EACH = {
  reasoning_start(what, grant, call) {
    // A steer, or a choice, only to a run of reasoning that a grant of this name started.
    if (call.row.id === 'luma.steer' && (call.steered?.task !== false || call.steered.grant !== 'reasoning_start'))
      return 'steer'
    const why = dispatch(what, grant, call)
    if (why) return why
    return what.model === 'any' || call.route.model === what.model ? null : 'model'
  },
  task_and_workflow_start(what, grant, call) {
    const {row, input, connection, workflow} = call
    if (what.kind === 'task') {
      if (row.id !== 'tasks.run') return 'kind'
      if (input.provider !== what.provider || input.machine !== what.machine || (input.mode ?? 'default') !== what.mode)
        return 'input'
      if (connection.machine !== what.machine) return 'machine'
      return dispatch(what, grant, call)
    }
    if (row.id !== 'automations.run' || !workflow) return 'kind'
    if (workflow.id !== what.id || workflow.revision !== what.revision || workflow.definition !== what.definition)
      return 'definition'
    if (workflow.draftedBy?.id === connection.id) return 'drafted'
    return workflow.freeText !== false && !what.freeText ? 'free-text' : null
  },
  device_action(what, _grant, {row, input, now}) {
    const action = row.id.slice('devices.run.'.length)
    if (input.machine !== what.machine) return 'machine'
    if (input.action !== action || !what.actions.includes(action)) return 'action'
    if (action === 'launch' && !what.apps.includes(input.app)) return 'app'
    return now < what.until ? null : 'until'
  },
  own_note_save(_what, _grant, {note, connection}) {
    if (!note) return 'note'
    if (note.author?.kind !== 'connection' || note.author.id !== connection.id) return 'author'
    // An owner's edit stays in the journal, so a grant given after it does not begin the note again.
    return note.share === false && note.ownerEditAt === null ? null : 'ended'
  },
  web_address(what, _grant, {input, hop, union}) {
    if (!onHost(input.address, what.host) || (hop !== null && !onHost(hop, what.host))) return 'host'
    return union.some(scope => PRIVATE_READS.includes(scope)) ? 'union' : null
  }
}

/** @returns {{ok: true, grant: any} | {ok: false, why: string}} */
export function covers(call) {
  const no = why => ({ok: /** @type {const} */ (false), why})
  const {name, connection, origin, now} = call
  if (connection.door === 'hosted') return no('door')
  if (connection.state !== 'active') return no('state')
  if (NEVER_FROM.includes(origin)) return no('origin')
  if (!name || name !== nameOf(call)) return no('name')
  const held = read({id: connection.id, door: connection.door, switches: call.switches})
  if (!held.ok) return no('switches')
  let why = 'press'
  for (const grant of held.switches[name].grants ?? []) {
    why = grant.given.at > now ? 'given' : EACH[name](grant.covers, grant, call)
    if (why === null) return {ok: true, grant}
  }
  return no(why)
}

// The words of a grant, for its row and for the lines of its job. machines is [{id, name}] and titles is that of
// grantLines (Contract 5.6); what has no name shows its ID.
/**
 * @param {string} name
 * @param {any} what
 * @param {{machines?: {id: string, name: string}[], titles?: {automations?: Record<string, string>}}} [known]
 */
export function wordsOf(name, what, {machines = [], titles = {}} = {}) {
  const machine = machines.find(one => one.id === what.machine)?.name ?? what.machine
  if (name === 'reasoning_start')
    return `Ask ${what.provider} on ${machine}, with ${what.model === 'any' ? 'any model' : 'the model ' + what.model}`
  if (name === 'own_note_save')
    return 'Save a new note from its own draft, and later changes to it, until the note is shared or the owner edits it'
  if (name === 'web_address') return `Read addresses on ${what.host}`
  if (name === 'device_action') {
    const actions = what.actions.map(action =>
      action === 'launch'
        ? 'open ' + what.apps.join(', ')
        : {timer: 'start a timer', volume: 'set the volume', window: 'position a window'}[action]
    )
    const last = actions.pop()
    const list = actions.length ? actions.join(', ') + ' and ' + last : last
    const until = new Date(what.until).toISOString().slice(0, 10)
    return `${list[0].toUpperCase()}${list.slice(1)} on ${machine}, until ${until}`
  }
  if (what.kind === 'task') return `Run a task with ${what.provider} on ${machine} in mode ${what.mode}`
  const title = titles.automations?.[what.definition] ?? what.id
  const text = what.freeText ? 'with free text' : 'with no free text'
  return `Start the ${what.kind} ${title} at revision ${what.revision}, ${text}`
}
