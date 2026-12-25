// @ts-check
// The one serial writer of the engine (Contract J). Everything it must remember goes through transact.
// The store, the clock, the state table and the contract versions are passed in. Its one import is read of
// connector-standing.js, which is pure: the journal writes no switches that it refuses (Contracts Q and 5.25).
/** @import {Clock, Entry, Store} from '../types/engine.js' */
/** @typedef {{fn: (view: any) => any, flush: boolean, resolve: (value: any) => void, reject: (error: unknown) => void}} Job */
import {read} from './connector-standing.js'

export const tableNames = Object.freeze([
  'notes',
  'drafts',
  'media',
  'universes',
  'automations',
  'chats',
  'files',
  'schedules',
  'goals',
  'texts',
  'edits',
  'replicas',
  'uploads',
  'held',
  'clips'
])
const itemKinds = [
  'note',
  'draft',
  'media',
  'universe',
  'universe-entry',
  'automation',
  'chat',
  'file',
  'schedule',
  'goal'
]
const lanes = ['owner', 'usual', 'background']

// ---------------------------------------------------------------- closed field lists
// A schema answers null, or the path of the first thing it refuses. Every listed field must be present.
const isObject = value =>
  value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
const isScalar = value =>
  value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)
// A field holds null only where Contract J, or the contract of the form it holds, gives it none: maybe and nullable.
const sc = (value, at) => (isScalar(value) ? null : at)
const val = (value, at) => (value !== null && isScalar(value) ? null : at)
const id = (value, at) => (typeof value === 'string' ? null : at)
const nullable = schema => (value, at) => (value === null ? null : schema(value, at))
const oneOf =
  (...values) =>
  (value, at) =>
    values.includes(value) ? null : at
const list = schema => (value, at) => {
  if (!Array.isArray(value)) return at
  for (let i = 0; i < value.length; i++) {
    const bad = schema(value[i], at + '.' + i)
    if (bad) return bad
  }
  return null
}
const within = (fields, value, at, optional = false) => {
  if (!isObject(value)) return at
  for (const key of Object.keys(value)) if (!Object.hasOwn(fields, key)) return at + '.' + key
  for (const key of Object.keys(fields)) {
    if (value[key] === undefined) {
      if (optional && !Object.hasOwn(value, key)) continue
      return at + '.' + key
    }
    const bad = fields[key](value[key], at + '.' + key)
    if (bad) return bad
  }
  return null
}
const shape = fields => (value, at) => within(fields, value, at)
const some = fields => (value, at) => within(fields, value, at, true)
// The fields of added may be left out, as in an entry or a row from before them.
const later = (fields, added) => (value, at) =>
  within(
    {
      ...fields,
      ...Object.fromEntries(Object.entries(added).filter(([key]) => isObject(value) && Object.hasOwn(value, key)))
    },
    value,
    at
  )
const fields = (names, schema) => Object.fromEntries(names.split(' ').map(name => [name, schema]))
const words = names => fields(names, val)
const maybe = names => fields(names, sc)
const mapOf = schema => (value, at) => {
  if (!isObject(value)) return at
  for (const [key, item] of Object.entries(value)) {
    const bad = schema(item, at + '.' + key)
    if (bad) return bad
  }
  return null
}
// For the few values with no fixed form. It still refuses what stands in no body.
const free = (value, at) => {
  if (isScalar(value)) return null
  if (Array.isArray(value)) return list(free)(value, at)
  if (!isObject(value)) return at
  for (const [key, item] of Object.entries(value)) {
    if (['channel', 'capability', 'key', 'secret'].includes(key) || (key === 'label' && item !== 'none'))
      return at + '.' + key
    const bad = free(item, at + '.' + key)
    if (bad) return bad
  }
  return null
}
// The same with no null at any depth.
const present = (value, at) => {
  if (value === null) return at
  if (typeof value === 'object')
    for (const [key, item] of Object.entries(value)) {
      const bad = present(item, at + '.' + key)
      if (bad) return bad
    }
  return free(value, at)
}

const origin = (value, at) => (value === 'none' ? null : within(words('connection grant'), value, at))
const ref = shape({...words('kind id account machine grant'), origin})
const author = shape({...words('kind id'), label: oneOf('none')})
const target = shape({...words('kind id'), ...maybe('revision')})
const executor = shape(words('kind machine'))
// All of the switches of a connection, by name. What a value may be is judged by read of Contract 5.25, for the
// record or the admission that holds them.
const switches = shape(
  fields('version reasoning_start task_and_workflow_start device_action own_note_save web_address', () => null)
)
const goodSwitches = (schema, recordOf) => (value, at) =>
  schema(value, at) ?? (value.switches === null || read(recordOf(value)).ok ? null : at + '.switches')
const admission = goodSwitches(
  // unasked: the mode that the person chose let this step through without a press.
  later(
    {
      ...words('via connection grant epoch registry standing constellation review at'),
      switches: nullable(switches)
    },
    {unasked: oneOf(true)}
  ),
  ({connection, switches}) => ({id: connection, switches})
)
// A person's, or the standing grant that let the call through (Contract 5.25): that one has no surface and no card.
const personApprover = later(words('kind id surface proofClass card digest at'), {answeredIn: val})
const standingApprover = shape({
  ...words('kind id digest at'),
  ...fields('surface proofClass', oneOf('none')),
  card: oneOf(null)
})
const approver = (value, at) =>
  value === null ? null : (value?.kind === 'standing' ? standingApprover : personApprover)(value, at)
const evidence = nullable(shape(words('kind ref sha')))
const receipt = shape({
  ...words('v id operation action version digest epoch attempt outcome at'),
  ...maybe('run step proof revision'),
  target,
  executor,
  evidence,
  approver,
  requester: ref
})
const usageFields = words('input cacheRead cacheWrite output reasoning source')
// PRICE and COST of Contract L: whole micro-units of the currency, for a million tokens and for one row.
const micro = (value, at) => (Number.isSafeInteger(value) && value >= 0 ? null : at)
const priceForm = {currency: oneOf('USD'), source: id, at: micro}
const orUnpriced = fields => (value, at) => (value === 'unpriced' ? null : within(fields, value, at))
const price = orUnpriced({
  ...priceForm,
  input: nullable(micro),
  cacheRead: nullable(micro),
  cacheWrite: nullable(micro),
  output: nullable(micro)
})
const cost = orUnpriced({...priceForm, amount: micro, basis: oneOf('estimate', 'reported')})
// The usage of a call or a launch. It has a cost and the name of the model only where the provider reported them.
const reportedCost = shape({currency: oneOf('USD'), amount: micro})
const settledUsage = (value, at) => {
  if (!isObject(value)) return at
  const {cost: given, model, ...counts} = value
  if (Object.hasOwn(value, 'model') && typeof model !== 'string') return at + '.model'
  return within(usageFields, counts, at) ?? (Object.hasOwn(value, 'cost') ? reportedCost(given, at + '.cost') : null)
}
const askFields =
  'runs dispatches calls wallMs outputBytes money raises asks drafts draftBytes addresses fetches webBytes localMs'.split(
    ' '
  )
const askForm = {...words(askFields.filter(name => name !== 'money').join(' ')), ...maybe('money')}
// Only a route is pinned without a sha.
const pinned = list((value, at) =>
  within({...words('kind id'), ...maybe('revision'), sha: value?.kind === 'route' ? sc : val}, value, at)
)
const launch = later(
  {
    ...words(
      'v operation run step machine provider connection action version digest workspace model mode permission routeRevision epoch lostContactMs needsApprover bridge'
    ),
    ...maybe('effort'),
    target,
    requester: ref,
    actor: ref,
    goal: id,
    continuity: nullable(id),
    inputs: list(later({...words('id revision sha name'), text: id}, {file: shape(words('type size'))})),
    approver,
    resultTo: shape({...words('chat'), ...maybe('turn')})
  },
  {guidance: id}
)
// The caps of Contract N, by name. A connection may hold any part of them. channels.label is a number of channels.
const count = (value, at) => (Number.isFinite(value) ? null : at)
const counts = names => some(Object.fromEntries(names.split(' ').map(name => [name, count])))
const caps = some({
  ...Object.fromEntries(
    'line helloMs cardMs deviceCardMs declineMs declinesToPause keyDays activityDays page inline reportBytes childDepth clockSkewMs lostContactMs pollMs'
      .split(' ')
      .map(name => [name, count])
  ),
  callsPerMinute: counts('local paired hosted allLocal'),
  drafts: counts('days'),
  waitMs: counts('usual most'),
  call: counts('bytes large'),
  channels: counts('all label')
})
const connection = goodSwitches(
  later(
    {
      ...words(
        'v id account confirmedBy constellation door device label reportedName registryRevision grantRevision base'
      ),
      ...maybe('lastUse'),
      scopes: list(
        shape({
          scope: val,
          targets: present,
          providers: (value, at) => (value === 'none' ? null : list(shape(words('machine provider')))(value, at)),
          universes: present,
          automations: present,
          actions: present
        })
      ),
      limits: caps,
      switches,
      approved: nullable(shape({by: present, at: val, surface: val})),
      holds: list(shape(words('kind by at')))
    },
    // The time without the portal (Contract 5.25). An entry from before it has none, and reads as null.
    {
      away: nullable(shape({after: oneOf(900000, 3600000, 86400000), since: count})),
      // Allow gave all that the owner has. asked is the request of a program that the owner has not allowed.
      access: oneOf('all', 'chosen'),
      asked: shape({program: val, path: sc, at: val, refused: val})
    }
  ),
  record => record
)
const activityRow = shape({
  ...words('connection action target state receipt route count'),
  address: nullable(shape(words('domain digest length')))
})
const usageRow = shape({
  ...words('run call kind input cacheRead cacheWrite output reasoning source'),
  requester: ref,
  price: cost
})
// A refused row may also keep the code of the limit that refused it.
const limitCode = oneOf('limit_reached', 'budget_reached', 'unpriced_route')
const refusedRow = (value, at) => {
  if (!isObject(value) || !Object.hasOwn(value, 'code')) return activityRow(value, at)
  const {code, ...rest} = value
  // The connection none has no limit, so its row takes no code.
  return activityRow(rest, at) ?? (rest.connection === 'none' ? at + '.code' : limitCode(code, at + '.code'))
}
// The row of an activity entry has the form that its kind says.
const rowOfKind = (value, at) => (value === null ? at : null)
// The range that a read step read. A to of null is the end.
const offset = (value, at) => (Number.isSafeInteger(value) && value >= 0 ? null : at)
const range = shape({from: offset, to: nullable(offset)})
const bodies = {
  'run.opened': {
    ...words('chat kind contract registry'),
    ...maybe('turn parent deadline'),
    asked: list(val),
    automation: nullable(shape({...words('id revision digest'), steps: id})),
    draftedBy: nullable(author),
    about: nullable(shape({kind: oneOf('goal', 'schedule'), id})),
    // The Universe of the run. Without the field it is the first one.
    universe: (value, at) => (typeof value === 'string' && value.length > 0 && value.length <= 76 ? null : at)
  },
  'operation.reserved': {
    ...words('action version digest origin minted'),
    ...maybe('chat keySha deadline base commit'),
    target,
    input: id,
    separateFrom: free,
    admission
  },
  'step.opened': {...words('index action title required'), ...maybe('machine provider inputRevision')},
  'call.intended': {
    ...words('call purpose transportBytes attempt'),
    restrictedTo: (value, at) => (value === 'none' ? null : list(id)(value, at)),
    route: shape({...words('connection provider type model host revision'), ...maybe('effort')}),
    parts: mapOf(val),
    price
  },
  'call.settled': {...words('call outcome kept partial'), usage: settledUsage, reply: nullable(id)},
  'draft.staged': {...words('draft patchDigest expires'), ...maybe('base'), target, patch: id, author},
  'draft.closed': words('draft how'),
  'handoff.raised': {
    ...words('handoff class digest expires control private answerers'),
    ...maybe('reason prompt'),
    target,
    card: id,
    pinned,
    candidates: nullable(id),
    decline: nullable(id)
  },
  'handoff.answered': {
    ...words('handoff decision digest surface proofClass'),
    ...maybe('choice'),
    by: ref,
    text: nullable(id),
    // The program in whose own window the owner answered. Left out where Luma's own card was.
    answeredIn: val
  },
  'handoff.closed': words('handoff how'),
  'effect.intended': {...words('receiptId digest deadline'), ...maybe('draft'), target, executor, approver},
  'effect.settled': {receipt},
  'launch.intended': {launch, ...words('attempt'), ...maybe('label'), price, restrictedTo: list(id)},
  'launch.settled': {
    receipt,
    report: nullable(id),
    files: list(shape(words('name bytes sha'))),
    usage: nullable(settledUsage)
  },
  withdrawn: {...maybe('launch'), ...words('reason')},
  'stop.asked': {by: ref},
  'stop.confirmed': words('by'),
  steered: {text: id, ...words('applied')},
  paused: {by: ref},
  continued: {by: ref},
  state: {...words('of from to'), ...maybe('reason')},
  'limit.reserved': {...words('actor reservation'), ...maybe('parent'), ...askForm},
  'limit.settled': {...words('reservation bound'), used: nullable(shape(askForm))},
  read: {receipt, data: nullable(id), restrictedTo: list(id), range},
  delivered: {},
  declined: words('decline machine until'),
  connection: {record: connection},
  setting: {...words('name'), value: free},
  activity: {kind: oneOf('effect', 'read', 'refused', 'usage'), row: rowOfKind},
  event: {...words('name'), value: free}
}
// The types that must stand in a flushed append before what follows them.
const flushed = new Set([
  'run.opened',
  'operation.reserved',
  'call.intended',
  'call.settled',
  'draft.staged',
  'draft.closed',
  'handoff.raised',
  'handoff.answered',
  'effect.intended',
  'effect.settled',
  'launch.intended',
  'launch.settled',
  'withdrawn',
  'stop.asked',
  'stop.confirmed',
  'steered',
  'paused',
  'continued',
  'state',
  'limit.reserved',
  'limit.settled',
  'declined',
  'connection',
  'setting'
])

const headFields = {
  ...words('type epoch workspace account'),
  requester: ref,
  run: nullable(id),
  step: sc,
  operation: nullable(id)
}
const stamped = ['v', 'seq', 'at']

// A row keeps the AUTHOR of what was brought, so it is not held to the label rule of an entry.
const rowAuthor = shape(maybe('kind id label'))
const revision = (value, at) => (Number.isInteger(value) && value >= 1 ? null : at)
const itemRow = later(
  {
    revision,
    ...maybe('id title account workspace withheld draftOf universe status operation digest'),
    kind: oneOf(...itemKinds),
    author: rowAuthor,
    draftedBy: nullable(rowAuthor),
    restrictedTo: free,
    ownerOfChat: (value, at) => (value === 'none' ? null : ref(value, at)),
    body: (value, at) => (isObject(value) ? null : at)
  },
  {stepMarks: nullable(mapOf(shape({writer: val, full: free}))), byItself: free, vouched: free}
)
// A field that an earlier step did not have may be missing, and then reads as null. It is never filled in.
// A span stands for the text, so a row never holds both.
const textForm = later(
  {id, author: rowAuthor, text: nullable(id), bytes: sc, sha: sc},
  {span: nullable(shape(words('start end text')))}
)
const textRow = (value, at) => textForm(value, at) ?? (value.span && value.text !== null ? at + '.text' : null)

// size, raw and pieces are null together: always in a reserved upload, in a discarded one only if it was reserved
// (which one row cannot tell), and in no other.
const uploadForm = later(
  {
    ...words('id workspace account device note file name mime'),
    ...maybe('size raw pieces'),
    got: list(nullable(id)),
    state: oneOf('reserved', 'open', 'paused', 'done', 'discarded'),
    ...maybe('reason anchor')
  },
  maybe('sound duration block chat')
)
const uploadRow = (value, at) => {
  const bad = uploadForm(value, at)
  if (bad) return bad
  const three = ['size', 'raw', 'pieces']
  const none = value.state === 'reserved' || (value.state === 'discarded' && three.every(key => value[key] === null))
  const wrong = three.find(key => (value[key] === null) !== none)
  return wrong ? at + '.' + wrong : null
}

// A row of clips is a clip or the choice of days of an account (Contract 5.22). No engine part reads either.
const clipForm = shape({
  form: oneOf('clip'),
  ...words('id account workspace device createdAt'),
  revision: oneOf(1),
  kind: oneOf('text', 'image', 'video', 'audio', 'file'),
  ...fields('text name mime fingerprint', nullable(id)),
  size: nullable(micro),
  file: nullable(shape(words('id name size raw pieces')))
})
const policyForm = shape({form: oneOf('policy'), ...words('id account workspace'), revision, days: oneOf(7, 30, 90, 0)})
const clipRow = (value, at) => (value.form === 'policy' ? policyForm : clipForm)(value, at)

// The rows of the other five tables (Contracts 4G and 5.22). Every field is there, and null only where the contract
// says so. The sha of an edits row alone may be left out: only a save by the engine has one.
const fourRows = {
  edits: later(
    {
      ...words('id n workspace account device item digest revision at'),
      ...maybe('base held'),
      kind: oneOf('note', 'media', 'automation', 'schedule', 'goal'),
      outcome: oneOf('applied', 'already', 'merged', 'held')
    },
    words('sha')
  ),
  replicas: shape({
    ...words('id workspace account publicKey cursor keyVersion'),
    via: oneOf('relay', 'direct'),
    envelope: shape(words('recipient keyVersion ephemeral box')),
    state: oneOf('active', 'removed')
  }),
  uploads: uploadRow,
  held: shape({
    ...words('id workspace account item device at'),
    ...maybe('base'),
    change: (value, at) => (isObject(value) ? null : at),
    on: (value, at) => (value === null || isObject(value) ? null : at),
    closed: nullable(oneOf('restore', 'new', 'discard', 'followed'))
  }),
  clips: clipRow
}
const rowSchema = table => (table === 'texts' ? textRow : Object.hasOwn(fourRows, table) ? fourRows[table] : itemRow)

const refuse = (code, at) => Object.assign(new Error(code + ': ' + at), {code, at})

function checkEntry(entry, at) {
  if (!isObject(entry) || !Object.hasOwn(bodies, entry.type)) throw refuse('invalid_entry', at + '.type')
  for (const key of stamped) if (Object.hasOwn(entry, key)) throw refuse('invalid_entry', at + '.' + key)
  // A field of a later step may be left out, as in an entry from before it: a price then reads as unpriced, and
  // about and the range of a read as null. So may restrictedTo of a read or a launch, which then narrows nothing. A call has to say it.
  const later = [
    'price',
    'about',
    'range',
    'answeredIn',
    'universe',
    ...(entry.type === 'call.intended' ? [] : ['restrictedTo'])
  ]
  const body = Object.fromEntries(
    Object.entries(bodies[entry.type]).filter(([name]) => !later.includes(name) || Object.hasOwn(entry, name))
  )
  const bad =
    within({...headFields, ...body}, entry, at) ??
    (entry.type === 'activity'
      ? (entry.kind === 'usage' ? usageRow : entry.kind === 'refused' ? refusedRow : activityRow)(
          entry.row,
          at + '.row'
        )
      : null)
  if (bad) throw refuse('invalid_entry', bad)
}

function checkChange(change, at) {
  const bad = within(
    {table: oneOf(...tableNames), id, value: (value, path) => (value === null || isObject(value) ? null : path)},
    change,
    at
  )
  if (bad) throw refuse('invalid_change', bad)
  if (change.value === null) return
  const wrong = rowSchema(change.table)(change.value, at + '.value')
  if (wrong || change.value.id !== change.id) throw refuse('invalid_change', wrong ?? at + '.value.id')
}

// ---------------------------------------------------------------- what the entries say
// An entry of the previous contract version is read as it stands: nothing is added that could start work.
export const upgrade = entry => entry

const actorKey = requester =>
  requester.kind === 'connection' || requester.origin !== 'none'
    ? 'connection:' + (requester.origin !== 'none' ? requester.origin.connection : requester.id)
    : requester.kind + ':' + requester.id
const zero = () => Object.fromEntries(askFields.map(name => [name, name === 'money' ? null : 0]))
const add = (sum, row, only) => {
  for (const name of only ?? askFields) if (typeof row[name] === 'number') sum[name] = (sum[name] ?? 0) + row[name]
}
// Each call, read and launch narrows its run: what one of them may not reach, the run may not. The same holds for
// the run that opened it, and for the one before that: what was read can travel back to them.
function narrow(runs, run, entry) {
  const only = entry.restrictedTo
  if (only === undefined || only === 'none') return
  for (let row = run; row; row = runs.get(row.parent))
    row.restrictedTo =
      row.restrictedTo === 'none' ? [...only] : row.restrictedTo.filter(machine => only.includes(machine))
}
const bodyOf = entry =>
  Object.fromEntries(Object.entries(entry).filter(([key]) => !stamped.includes(key) && !Object.hasOwn(headFields, key)))

function emptyState() {
  return {
    entries: /** @type {Entry[]} */ ([]),
    tables: Object.fromEntries(tableNames.map(name => [name, new Map()])),
    seq: 0,
    epoch: null,
    runs: new Map(),
    operations: new Map(),
    steps: new Map(),
    calls: new Map(),
    launches: new Map(),
    drafts: new Map(),
    handoffs: new Map(),
    reservations: new Map(),
    receipts: new Map(),
    runReceipts: new Map(),
    delivered: new Set(),
    declines: [],
    connections: new Map(),
    settings: new Map(),
    learned: new Set(),
    walks: new Map(),
    // The workflows offered to the program of a message that went whole, and the one that it took.
    offers: new Map(),
    uses: new Map(),
    chats: new Map(),
    activity: [],
    // The runs about each goal and schedule, and the last time that each connection was held or ended.
    aboutRuns: new Map(),
    heldAt: new Map(),
    // Indexes, so that a read about one run or one operation does not walk the past of all the others.
    entriesOf: new Map(),
    newestAt: new Map(),
    stepsOf: new Map(),
    childrenOf: new Map(),
    effectsOf: new Map(),
    callsOf: new Map(),
    openReservations: new Map(),
    receiptEffects: new Map()
  }
}

function applyChanges(state, changes) {
  for (const {table, id: key, value} of changes) {
    if (value === null) state.tables[table].delete(key)
    else state.tables[table].set(key, value)
  }
}

const under = (index, key, make) => {
  if (!index.has(key)) index.set(key, make())
  return index.get(key)
}
const stepKey = (run, index) => run + '/' + index
const aboutKey = (kind, id) => JSON.stringify([kind, id])
// A connection record is held anew by a hold that the one before it did not have, and by an end.
const heldAnew = (before, record) =>
  (record.base === 'ended' && before?.base !== 'ended') ||
  record.holds.some(hold => !before?.holds.some(old => old.kind === hold.kind && old.by === hold.by))
// What the index of a chat keeps: its runs in order, and which of them wait or run now. at and seq are those of its
// newest run.opened.
const newChat = () => ({runs: [], revision: 0, at: 0, seq: 0, waiting: new Set(), running: new Set()})
const standsAt = (chat, run, to) => {
  for (const name of ['waiting', 'running']) {
    if (name === to) chat[name].add(run)
    else chat[name].delete(run)
  }
}
const frozen = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const part of Object.values(value)) frozen(part)
  }
  return value
}
const newStep = () => ({
  operation: null,
  state: 'running',
  reason: null,
  approval: null,
  attempt: 1,
  receipt: null,
  data: null,
  range: null
})

// `group` is the append that the entry came in, which decides how a read step starts.
function applyEntry(state, entry, group) {
  const {type, run: runId, step, operation: op, at, requester} = entry
  state.entries.push(entry)
  // An entry of no run is kept under null: after(null, seq) reads those.
  under(state.entriesOf, runId, () => []).push(entry)
  state.newestAt.set(runId, Math.max(at, state.newestAt.get(runId) ?? at))
  state.seq = entry.seq
  state.epoch = entry.epoch
  const run = state.runs.get(runId)
  if (run) run.seq = entry.seq
  const stepRow = () => state.steps.get(stepKey(runId, step))
  const keepReceipt = value => {
    // Frozen through and through: stepRows hands the stored receipt out as it is.
    state.receipts.set(value.id, frozen(value))
    if (runId !== null) {
      if (!state.runReceipts.has(runId)) state.runReceipts.set(runId, new Set())
      state.runReceipts.get(runId).add(value.id)
    }
    const row = stepRow()
    if (row) row.receipt = value.id
  }

  switch (type) {
    case 'run.opened': {
      const chat = under(state.chats, entry.chat, newChat)
      chat.runs.push(runId)
      Object.assign(chat, {revision: entry.seq, at, seq: entry.seq})
      standsAt(chat, runId, 'running')
      const about = entry.about ?? null
      if (about) under(state.aboutRuns, aboutKey(about.kind, about.id), () => []).push(runId)
      state.runs.set(runId, {
        id: runId,
        operation: op,
        chat: entry.chat,
        turn: entry.turn,
        kind: entry.kind,
        parent: entry.parent,
        contract: entry.contract,
        registry: entry.registry,
        asked: entry.asked,
        deadline: entry.deadline,
        automation: entry.automation,
        draftedBy: entry.draftedBy,
        about,
        ...(entry.universe && {universe: entry.universe}),
        requester,
        workspace: entry.workspace,
        account: entry.account,
        epoch: entry.epoch,
        at,
        openedSeq: entry.seq,
        state: 'running',
        reason: null,
        // A run that another one opened holds what that one has read, so it starts no wider.
        restrictedTo: structuredClone(state.runs.get(entry.parent)?.restrictedTo ?? 'none'),
        paused: false,
        pausedBy: null,
        stop: null,
        confirmed: null,
        operations: [],
        calls: [],
        launches: [],
        handoffs: [],
        steers: [],
        seq: entry.seq
      })
      if (entry.parent && ['child', 'workflow'].includes(entry.kind))
        under(state.childrenOf, entry.parent, () => []).push(runId)
      break
    }
    case 'operation.reserved': {
      const earlier = state.operations.get(op)
      state.operations.set(op, {
        ...bodyOf(entry),
        operation: op,
        run: runId,
        step,
        at,
        requester,
        workspace: entry.workspace,
        account: entry.account,
        order: earlier?.order ?? entry.seq
      })
      if (run && !run.operations.includes(op)) run.operations.push(op)
      const row = stepRow()
      if (row) row.operation = op
      break
    }
    case 'step.opened': {
      const read = group.find(other => other.type === 'read' && other.run === runId && other.step === entry.index)
      const reservedHere = (run?.operations ?? [])
        .map(key => state.operations.get(key))
        .filter(o => o.run === runId && o.step === entry.index)
        .sort((a, b) => b.order - a.order)[0]
      const opened = {
        ...newStep(),
        ...bodyOf(entry),
        run: runId,
        at,
        seq: entry.seq,
        operation: reservedHere?.operation ?? op,
        state: read ? read.receipt.outcome : 'running'
      }
      state.steps.set(stepKey(runId, entry.index), opened)
      under(state.stepsOf, runId, () => new Map()).set(entry.index, opened)
      break
    }
    case 'call.intended': {
      state.calls.set(entry.call, {
        price: 'unpriced',
        ...bodyOf(entry),
        run: runId,
        step,
        operation: op,
        at,
        seq: entry.seq,
        settled: null
      })
      under(state.callsOf, op, () => new Set()).add(entry.call)
      run?.calls.push(entry.call)
      narrow(state.runs, run, entry)
      const row = stepRow()
      if (row) row.attempt = entry.attempt
      break
    }
    case 'call.settled': {
      const call = state.calls.get(entry.call)
      if (call)
        call.settled = {
          at,
          outcome: entry.outcome,
          kept: entry.kept,
          usage: entry.usage,
          reply: entry.reply,
          partial: entry.partial
        }
      break
    }
    case 'draft.staged':
      state.drafts.set(entry.draft, {...bodyOf(entry), operation: op, requester, closed: null})
      break
    case 'draft.closed': {
      const draft = state.drafts.get(entry.draft)
      if (draft) draft.closed = entry.how
      break
    }
    case 'handoff.raised':
      state.handoffs.set(entry.handoff, {
        id: entry.handoff,
        class: entry.class,
        run: runId,
        step,
        operation: op,
        reason: entry.reason,
        target: entry.target,
        expires: entry.expires,
        control: entry.control,
        digest: entry.digest,
        card: entry.card,
        pinned: entry.pinned,
        candidates: entry.candidates,
        decline: entry.decline,
        prompt: entry.prompt,
        private: entry.private,
        answerers: entry.answerers,
        state: 'open',
        by: null,
        at,
        seq: entry.seq,
        answeredAt: null,
        decision: null,
        surface: null,
        proofClass: null,
        choice: null,
        text: null,
        requester,
        answeredSeq: null
      })
      run?.handoffs.push(entry.handoff)
      break
    case 'handoff.answered': {
      const handoff = state.handoffs.get(entry.handoff)
      if (!handoff) break
      Object.assign(handoff, {
        state: 'answered',
        answeredAt: at,
        answeredSeq: entry.seq,
        decision: entry.decision,
        by: entry.by,
        surface: entry.surface,
        proofClass: entry.proofClass,
        choice: entry.choice,
        text: entry.text,
        ...(entry.answeredIn && {answeredIn: entry.answeredIn})
      })
      const row = state.steps.get(stepKey(handoff.run, handoff.step))
      if (row) row.approval = handoff.digest
      break
    }
    case 'handoff.closed': {
      const handoff = state.handoffs.get(entry.handoff)
      if (handoff) handoff.state = entry.how === 'stopped' ? 'withdrawn' : entry.how
      break
    }
    case 'effect.intended': {
      const intent = {type, at, seq: entry.seq, operation: op, body: bodyOf(entry), settled: false}
      under(state.effectsOf, op, () => []).push(intent)
      // The first intent of a receipt ID is the one that its receipt settles.
      if (!state.receiptEffects.has(intent.body.receiptId)) state.receiptEffects.set(intent.body.receiptId, intent)
      break
    }
    case 'effect.settled': {
      const intent = state.receiptEffects.get(entry.receipt.id)
      if (intent) intent.settled = true
      keepReceipt(entry.receipt)
      break
    }
    case 'launch.intended': {
      const key = entry.launch.operation
      state.launches.set(key, {
        launch: entry.launch,
        run: runId,
        step,
        operation: op,
        at,
        seq: entry.seq,
        attempt: entry.attempt,
        label: entry.label,
        price: entry.price ?? 'unpriced',
        settled: null,
        withdrawn: null
      })
      const intent = {type, at, seq: entry.seq, operation: op, body: bodyOf(entry), settled: false}
      under(state.effectsOf, op, () => []).push(intent)
      run?.launches.push(key)
      narrow(state.runs, run, entry)
      const row = stepRow()
      if (row) row.attempt = entry.attempt
      break
    }
    case 'launch.settled': {
      // It names the reserved operation: the launch is the newest one of it that is still open.
      const intent = state.effectsOf.get(op)?.findLast(e => e.type === 'launch.intended' && !e.settled)
      if (intent) {
        intent.settled = true
        state.launches.get(intent.body.launch.operation).settled = {
          at,
          receipt: entry.receipt,
          report: entry.report,
          files: entry.files,
          usage: entry.usage
        }
      }
      keepReceipt(entry.receipt)
      break
    }
    case 'withdrawn': {
      const intent = state.effectsOf
        .get(op)
        ?.findLast(
          e =>
            !e.settled &&
            (entry.launch === null
              ? e.type === 'effect.intended'
              : e.type === 'launch.intended' && e.body.launch.operation === entry.launch)
        )
      if (intent) intent.settled = true
      const launched = state.launches.get(entry.launch)
      if (launched) launched.withdrawn = {at, reason: entry.reason}
      break
    }
    case 'stop.asked':
      if (run) run.stop ??= {by: entry.by, at}
      break
    case 'stop.confirmed':
      if (run) run.confirmed ??= {by: entry.by, at}
      break
    case 'steered':
      run?.steers.push({text: entry.text, applied: entry.applied, at, seq: entry.seq})
      if (run) state.chats.get(run.chat).revision = entry.seq
      break
    case 'activity': {
      // A usage row from before step 5 has no cacheWrite.
      const row =
        entry.kind === 'usage' && !Object.hasOwn(entry.row, 'cacheWrite') ? {...entry.row, cacheWrite: null} : entry.row
      state.activity.push({seq: entry.seq, at, kind: entry.kind, run: runId, row})
      break
    }
    case 'paused':
      if (run) Object.assign(run, {paused: true, pausedBy: entry.by})
      break
    case 'continued':
      if (run) Object.assign(run, {paused: false, pausedBy: null})
      break
    case 'state': {
      const row = entry.of === 'run' ? run : state.steps.get(stepKey(runId, entry.of))
      if (row) {
        row.state = entry.to
        row.reason = entry.reason
      }
      if (row && entry.of === 'run') standsAt(state.chats.get(run.chat), runId, entry.to)
      break
    }
    case 'limit.reserved': {
      const reservation = {...bodyOf(entry), run: runId, step, operation: op, at, settled: null}
      state.reservations.set(entry.reservation, reservation)
      state.openReservations.set(entry.reservation, reservation)
      break
    }
    case 'limit.settled': {
      const reservation = state.reservations.get(entry.reservation)
      if (reservation) reservation.settled = {at, used: entry.used}
      state.openReservations.delete(entry.reservation)
      break
    }
    case 'read': {
      narrow(state.runs, run, entry)
      keepReceipt(entry.receipt)
      const row = stepRow()
      if (row) Object.assign(row, {data: entry.data, range: entry.range ?? null})
      break
    }
    case 'delivered':
      state.delivered.add(op)
      break
    case 'declined':
      state.declines.push({decline: entry.decline, machine: entry.machine, until: entry.until, at})
      break
    case 'connection':
      if (heldAnew(state.connections.get(entry.record.id), entry.record)) state.heldAt.set(entry.record.id, at)
      state.connections.set(entry.record.id, {...entry.record, away: entry.record.away ?? null})
      break
    case 'setting':
      state.settings.set(entry.name, entry.value)
      break
    case 'event':
      if (entry.name === 'learn' && entry.value === false) state.learned.add(runId)
      if (entry.name === 'offer') state.offers.set(runId, entry.value)
      if (entry.name === 'use') state.uses.set(runId, entry.value)
      // What the walks of a run went through, each row once.
      if (entry.name === 'walk') {
        const held = state.walks.get(runId) ?? []
        const more = entry.value.filter(one => !held.some(old => old.kind === one.kind && old.id === one.id))
        state.walks.set(runId, [...held, ...more])
      }
      // Until when the provider asked to wait, for the person to read.
      if (entry.name === 'progress' && run && entry.value?.until) run.until = entry.value.until
      break
  }
}

function load(opened, versions) {
  const state = emptyState()
  for (const [name, map] of Object.entries(opened.tables)) state.tables[name] = new Map(map)
  for (const stored of opened.entries) {
    if (!versions.includes(stored.v)) throw refuse('unknown_version', String(stored.v))
  }
  const entries = opened.entries.map(entry => (entry.v === Math.max(...versions) ? entry : upgrade(entry)))
  entries.forEach((entry, i) => applyEntry(state, entry, entry.type === 'step.opened' ? appendOf(entries, i) : []))
  return state
}
// The stored log does not mark its appends. The entries of one share their time and follow one another. Where that
// takes in a later read of the same step, the state entry behind it sets the same state again.
function appendOf(entries, from) {
  const group = []
  for (let i = from; i < entries.length && entries[i].at === entries[from].at; i++) group.push(entries[i])
  return group
}

// A state entry moves from the state that stands, and only along the table that was passed in.
function checkMoves(state, entries, moves) {
  const stand = new Map()
  const current = key => {
    if (stand.has(key)) return stand.get(key)
    const [run, index] = key.split('/')
    return index === undefined ? state.runs.get(run)?.state : state.steps.get(key)?.state
  }
  entries.forEach((entry, i) => {
    if (entry.type === 'run.opened') stand.set(entry.run, 'running')
    else if (entry.type === 'step.opened') {
      const read = entries.find(other => other.type === 'read' && other.run === entry.run && other.step === entry.index)
      stand.set(stepKey(entry.run, entry.index), read ? read.receipt.outcome : 'running')
    } else if (entry.type === 'state') {
      const key = entry.of === 'run' ? entry.run : stepKey(entry.run, entry.of)
      const from = current(key)
      if (from !== entry.from || !moves[from]?.includes(entry.to)) throw refuse('invalid_entry', 'entries.' + i + '.to')
      stand.set(key, entry.to)
    }
  })
}

// ---------------------------------------------------------------- the view
function viewOf(now) {
  const copy = value => (value === undefined ? null : structuredClone(value))
  const state = () => now()
  const sorted = rows => rows.sort((a, b) => a.order - b.order)
  const operationForm = row => {
    const {order, ...fields} = row
    return copy({...fields, delivered: state().delivered.has(row.operation)})
  }
  const operationsWhere = test => sorted([...state().operations.values()].filter(test)).map(operationForm)
  // What an operation stands at: its own step for a step Luma takes, else its run.
  const standing = row =>
    ['step', 'bridge', 'commit'].includes(row.origin)
      ? state().steps.get(stepKey(row.run, row.step))?.state
      : state().runs.get(row.run)?.state

  // A call that was made again stands under its newest operation alone.
  const intentsOf = op =>
    (state().effectsOf.get(op) ?? []).concat(
      [...(state().callsOf.get(op) ?? [])]
        .map(key => state().calls.get(key))
        .filter(call => call.operation === op)
        .map(call => ({
          type: 'call.intended',
          at: call.at,
          operation: call.operation,
          settled: call.settled !== null,
          seq: call.seq,
          body: {
            call: call.call,
            purpose: call.purpose,
            route: call.route,
            parts: call.parts,
            transportBytes: call.transportBytes,
            restrictedTo: call.restrictedTo,
            attempt: call.attempt
          }
        }))
    )

  const runForm = id_ => {
    const run = state().runs.get(id_)
    if (!run) return null
    const {handoffs} = run
    const addresses = []
    for (const key of handoffs) {
      const handoff = state().handoffs.get(key)
      // A device action or a request shows addresses on its card too, and its press allows no web_read.
      if (handoff.target.kind !== 'address' || handoff.decision !== 'approve') continue
      const text = state().tables.texts.get(handoff.card)?.text
      if (!text) continue
      /** @type {{addresses?: string[]} | null} */
      let card = null
      try {
        card = JSON.parse(text)
      } catch {}
      for (const address of card?.addresses ?? []) if (!addresses.includes(address)) addresses.push(address)
    }
    const children = state().childrenOf.get(id_) ?? []
    const walk = state().walks.get(id_)
    const offer = state().offers.get(id_),
      use = state().uses.get(id_)
    return copy({
      ...run,
      learn: !state().learned.has(id_),
      addresses,
      children,
      ...(walk && {walk}),
      ...(offer && {offer}),
      ...(use && {use})
    })
  }
  const stepForm = step => ({
    index: step.index,
    action: step.action,
    title: step.title,
    required: step.required,
    machine: step.machine,
    provider: step.provider,
    inputRevision: step.inputRevision,
    operation: step.operation,
    state: step.state,
    reason: step.reason,
    approval: step.approval,
    attempt: step.attempt,
    receipt: state().receipts.get(step.receipt) ?? null,
    data: step.data,
    range: step.range,
    at: step.at,
    seq: step.seq
  })
  const handoffForm = row => {
    if (!row) return null
    const {requester, answeredSeq, ...fields} = row
    return copy(fields)
  }
  const openReservations = () => [...state().openReservations]
  // By the actor that the reservation names: the head of a press's entries says nothing about who is counted.
  const keyed = ({actor, run}, key) => {
    if (key === null) return actor.startsWith('connection:')
    if (key.startsWith('machine:'))
      return actor.startsWith('connection:') && state().runs.get(run)?.requester.machine === key.slice(8)
    return actor === key
  }
  const askOf = row => Object.fromEntries(askFields.map(name => [name, row[name]]))

  return Object.freeze({
    row: (table, key) => copy(state().tables[table]?.get(key)),
    rows: table => copy([...(state().tables[table]?.values() ?? [])]),
    // What tells whether a row changed, and no text of it.
    heads: table =>
      [...(state().tables[table]?.values() ?? [])].map(({id, revision, status}) => ({id, revision, status})),
    text: key => copy(state().tables.texts.get(key)),
    run: runForm,
    runByOperation: op => runForm(state().operations.get(op)?.run),
    steps: run => copy([...(state().stepsOf.get(run)?.values() ?? [])].sort((a, b) => a.index - b.index).map(stepForm)),
    // The steps for the unit of an append, which runs with every command: a new row for each, as steps(run) gives it,
    // but with the stored receipt itself, which is frozen. Nothing of the run is copied through and through.
    stepRows: run =>
      [...(state().stepsOf.get(run)?.values() ?? [])]
        .sort((a, b) => a.index - b.index)
        .map(step => ({...stepForm(step), range: step.range && {...step.range}})),
    // One step as steps(run) gives it, or null, and the receipts of one operation as receipts(run) gives them: what
    // the result of a single operation reads, so that a command of a long run does not copy the run.
    step: (run, index) => {
      const row = state().stepsOf.get(run)?.get(index)
      return row ? copy(stepForm(row)) : null
    },
    receiptsOf: (run, op) =>
      copy(
        [...(state().runReceipts.get(run) ?? [])]
          .map(key => state().receipts.get(key))
          .filter(receipt => receipt.operation === op)
      ),
    operation: op => {
      const row = state().operations.get(op)
      return row ? operationForm(row) : null
    },
    openByDigest: (actor, digest) =>
      operationsWhere(
        row =>
          row.digest === digest &&
          actorKey(row.requester) === actor &&
          (['waiting', 'running', 'unknown'].includes(standing(row)) || !state().delivered.has(row.operation))
      ),
    commit: op => operationsWhere(row => row.commit === op),
    saves: draft => operationsWhere(row => row.action === 'notes.save' && row.target.id === draft),
    recent: (actor, since) =>
      operationsWhere(
        row =>
          (actor === null || actorKey(row.requester) === actor) &&
          (['waiting', 'running'].includes(standing(row)) || (since !== null && state().newestAt.get(row.run) >= since))
      ),
    // Contract 4A: what a recovery has to look at, in the order of recent(null, 0).
    unsettled: () =>
      sorted(
        [...state().operations.values()].filter(
          row =>
            state().runs.get(row.run)?.state === 'running' ||
            ['running', 'waiting'].includes(state().steps.get(stepKey(row.run, row.step))?.state) ||
            intentsOf(row.operation).some(intent => !intent.settled)
        )
      ).map(row => row.operation),
    intents: op =>
      copy(
        intentsOf(op)
          .sort((a, b) => a.seq - b.seq)
          .map(({type, at, body, settled}) => ({type, at, body, settled}))
      ),
    call: key => {
      const row = state().calls.get(key)
      if (!row) return null
      const {restrictedTo, ...fields} = row
      return copy(fields)
    },
    launch: key => copy(state().launches.get(key)),
    draft: key => copy(state().drafts.get(key)),
    drafts: actor =>
      [...state().drafts.values()].filter(row => !row.closed && actorKey(row.requester) === actor).map(copy),
    handoff: key => handoffForm(state().handoffs.get(key)),
    answered: (op, classes) =>
      handoffForm(
        [...state().handoffs.values()]
          .filter(h => h.operation === op && h.state === 'answered' && classes.includes(h.class))
          .sort((a, b) => b.answeredSeq - a.answeredSeq)[0]
      ),
    waiting: (filter = {}) =>
      [...state().handoffs.values()]
        .filter(
          h =>
            h.state === 'open' &&
            (filter.run === undefined || h.run === filter.run) &&
            (filter.operation === undefined || h.operation === filter.operation) &&
            (filter.connection === undefined || actorKey(h.requester) === 'connection:' + filter.connection) &&
            (filter.target === undefined || (h.target.kind === filter.target.kind && h.target.id === filter.target.id))
        )
        .map(handoffForm),
    receipts: run => copy([...(state().runReceipts.get(run) ?? [])].map(key => state().receipts.get(key))),
    receipt: key => copy(state().receipts.get(key)),
    chat: key => {
      const row = state().tables.chats.get(key),
        index = state().chats.get(key)
      return row || index
        ? copy({rows: row?.body.rows ?? [], runs: index?.runs ?? [], revision: index?.revision ?? 0})
        : null
    },
    chats: () =>
      [...state().chats]
        .map(([id, chat]) => ({
          id,
          runs: chat.runs.length,
          at: chat.at,
          seq: chat.seq,
          state: chat.waiting.size ? 'waiting' : chat.running.size ? 'running' : 'idle'
        }))
        .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)),
    reservations: op =>
      copy(
        openReservations()
          .filter(([, r]) => r.operation === op)
          .map(([reservation, r]) => ({
            reservation,
            actor: r.actor,
            parent: r.parent,
            run: r.run,
            at: r.at,
            ...askOf(r)
          }))
      ),
    running: key =>
      copy(
        openReservations()
          .filter(([, r]) => r.runs > 0 && keyed(r, key))
          .map(([, r]) => {
            const run = state().runs.get(r.run)
            return {
              run: r.run,
              operation: run?.operation ?? r.operation,
              step: r.step,
              actor: r.actor,
              chat: run?.chat ?? null,
              at: r.at
            }
          })
      ),
    used: (key, since) => {
      const settled = zero(),
        open = zero()
      for (const r of state().reservations.values()) {
        if (!keyed(r, key)) continue
        // A child counts inside its parent, but for the cards it raised.
        const only = r.parent === null ? null : ['raises']
        if (!r.settled) add(open, r, only)
        else if (r.settled.at >= since) add(settled, r.settled.used ?? r, only)
      }
      return {settled, open}
    },
    decline: (machine, digest, at) => {
      const mine = state().declines.filter(d => d.machine === machine)
      const until = Math.max(0, ...mine.filter(d => d.decline === digest && d.until > at).map(d => d.until))
      return {until: until || null, recent: mine.filter(d => d.until > at).length}
    },
    connection: key => copy(state().connections.get(key)),
    connections: () => copy([...state().connections.values()]),
    runsAbout: (kind, key) => copy(state().aboutRuns.get(aboutKey(kind, key)) ?? []),
    lastHeld: key => state().heldAt.get(key) ?? null,
    setting: name => copy(state().settings.get(name)),
    epoch: () => state().epoch,
    activity: () => copy(state().activity),
    activitySeq: kind => state().activity.findLast(entry => entry.kind === kind)?.seq ?? 0
  })
}

// ---------------------------------------------------------------- the writer
/** @param {{store: Store, clock: Clock, moves: Record<string, readonly string[]>, versions: readonly number[]}} options */
export function openJournal({store, clock, moves, versions}) {
  const current = Math.max(...versions)
  const openState = () => {
    const opened = store.open()
    try {
      return load(opened, versions)
    } catch (error) {
      store.close()
      throw error
    }
  }
  let state = openState()
  const view = viewOf(() => state)
  /** @type {Record<string, Job[]>} */
  const queues = Object.fromEntries(lanes.map(lane => [lane, []]))
  const watchers = new Set()
  /** @type {Promise<void> | null} */
  let busy = null
  /** @type {Error | null} */
  let dead = null

  const wake = entries => {
    for (const watcher of [...watchers]) if (entries.some(entry => entry.run === watcher.run)) watcher.done()
  }
  const shut = error => {
    dead = error
    for (const lane of lanes) for (const job of queues[lane].splice(0)) job.reject(error)
    for (const watcher of [...watchers]) watcher.fail(error)
  }

  // What stands from a seq on, read from the end: a search for one append does not go over the past.
  const since = seq => {
    let i = state.entries.length
    while (i && state.entries[i - 1].seq >= seq) i--
    return state.entries.slice(i)
  }

  // Only the answer of a failed append may be lost: the store says whether it stands.
  function recover(entries, changes) {
    store.close()
    try {
      state = openState()
    } catch (error) {
      shut(error)
      throw error
    }
    const stored = new Map(
      (entries.length ? since(entries[0].seq) : []).map(entry => [entry.seq, JSON.stringify(entry)])
    )
    const stands = entries.length
      ? entries.every(entry => stored.get(entry.seq) === JSON.stringify(entry))
      : [...new Map(changes.map(change => [change.table + '/' + change.id, change])).values()].every(
          ({table, id: key, value}) => JSON.stringify(state.tables[table].get(key) ?? null) === JSON.stringify(value)
        )
    if (!stands) throw new Error('not_stored')
  }

  async function run({fn, flush}) {
    const answer = fn(view)
    if (typeof answer?.then === 'function') throw new Error('transact: fn must be synchronous')
    const {entries: given = [], changes = [], value} = answer ?? {}
    given.forEach((entry, i) => checkEntry(entry, 'entries.' + i))
    changes.forEach((change, i) => checkChange(change, 'changes.' + i))
    checkMoves(state, given, moves)
    if (!given.length && !changes.length) return value
    const at = clock.now()
    // Through JSON once: what the view holds is what a restart reads.
    const entries = JSON.parse(
      JSON.stringify(given.map((entry, i) => ({v: current, seq: state.seq + i + 1, at, ...entry})))
    )
    const rows = JSON.parse(JSON.stringify(changes))
    const onlyEvents = !rows.length && entries.every(entry => entry.type === 'event')
    // The workflow a program took is told to it at once, so it has to outlast a crash.
    const mustFlush =
      entries.some(entry => entry.type === 'event' && entry.name === 'use') ||
      (!onlyEvents && (Boolean(answer.flush ?? flush) || entries.some(entry => flushed.has(entry.type))))
    try {
      await store.append({entries, changes: rows, flush: mustFlush})
    } catch {
      try {
        recover(entries, rows)
      } finally {
        if (!dead) {
          const stood = new Set((entries.length ? since(entries[0].seq) : []).map(e => e.seq))
          wake(entries.filter(e => stood.has(e.seq)))
        }
      }
      return value
    }
    applyChanges(state, rows)
    for (const entry of entries) applyEntry(state, entry, entries)
    wake(entries)
    return value
  }

  function pump() {
    if (busy || dead) return
    const lane = lanes.find(name => queues[name].length)
    if (!lane) return
    const job = /** @type {Job} */ (queues[lane].shift())
    // One turn of the event loop between two jobs. An unflushed append comes back in a microtask, so a queue of
    // reads would otherwise run back to back, and what arrives meanwhile could not reach its lane.
    busy = run(job)
      .then(job.resolve, job.reject)
      .then(() => new Promise(setImmediate))
      .then(() => {
        busy = null
        pump()
      })
  }

  return Object.freeze({
    view,
    transact(fn, {flush = false, lane = 'usual'} = {}) {
      if (dead) return Promise.reject(dead)
      if (!lanes.includes(lane)) return Promise.reject(new Error('transact: no such lane'))
      return new Promise((resolve, reject) => {
        queues[lane].push({fn, flush, resolve, reject})
        // Started from a microtask, so that calls made together are taken by lane.
        queueMicrotask(pump)
      })
    },
    after: (runId, seq) => structuredClone((state.entriesOf.get(runId) ?? []).filter(entry => entry.seq > seq)),
    changed(runId, signal) {
      if (dead) return Promise.reject(dead)
      if (signal?.aborted) return Promise.reject(signal.reason)
      return /** @type {Promise<void>} */ (
        new Promise((resolve, reject) => {
          const watcher = {run: runId}
          const leave = () => {
            watchers.delete(watcher)
            signal?.removeEventListener('abort', abort)
          }
          const abort = () => {
            leave()
            reject(signal.reason)
          }
          watcher.done = () => {
            leave()
            resolve()
          }
          watcher.fail = error => {
            leave()
            reject(error)
          }
          signal?.addEventListener('abort', abort, {once: true})
          watchers.add(watcher)
        })
      )
    },
    // The append in hand ends first. What waits behind it is refused.
    async close() {
      if (dead) return
      shut(new Error('closed'))
      if (busy) await busy
      store.close()
    }
  })
}
