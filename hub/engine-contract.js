// @ts-check
// The words of the engine: names, codes, limits, the requester and the one result shape.
// It imports no Luma file and every value it exports is frozen. Other engine files take these words from here.
/** @import {Code, Item, Requester, RequesterRef, Result, Retry, Who} from '../types/engine.js' */

const freeze = value => {
  if (value && (typeof value === 'object' || typeof value === 'function') && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) freeze(value[key])
  }
  return value
}

export const contractVersion = 1
export const kinds = freeze(['coordinator', 'web', 'device', 'schedule', 'run', 'connection'])
export const effects = freeze(['read', 'draft', 'commit', 'execute', 'publish'])
// 'owner' can never be granted: it is the scope of what stays with a person and of Luma's own steps.
export const scopes = freeze([
  'status',
  'ask',
  'machines:read',
  'devices:propose',
  'interactive:propose',
  'tasks:run',
  'notes:read',
  'notes:draft',
  'notes:write',
  'media:read',
  'web:read',
  'owner_chats:read',
  'automation:read',
  'automation:draft',
  'automation:run',
  'universe:read',
  'owner'
])
export const states = freeze([
  'done',
  'running',
  'waiting',
  'reported',
  'blocked',
  'denied',
  'unavailable',
  'stopped',
  'failed',
  'unknown'
])
export const proofs = freeze([
  'dispatched',
  'accepted_by_os',
  'confirmed_by_device',
  'read_back',
  'reported_by_provider'
])
export const classes = freeze(['ambiguity', 'question', 'approval', 'save', 'start', 'private-step', 'provider-prompt'])
export const doors = freeze(['local', 'paired', 'hosted'])
export const entries = freeze([
  'describe',
  'start',
  'inspect',
  'steer',
  'pause',
  'continue',
  'stop',
  'withdraw',
  'answer',
  'reconcile'
])

const code = (check, sentence, who, retry) => ({check, sentence, who, retry})
export const codes = freeze({
  not_connected: code('gate 1, 2', 'Luma does not know this connection. The owner can add it in Luma.', 'owner', 'no'),
  luma_not_running: code(
    'launcher',
    'Luma is not open on this machine. Open Luma, then call again.',
    'owner',
    'same-key'
  ),
  signed_out: code('gate 2', 'The owner is signed out of Luma. Sign in again to go on.', 'owner', 'same-key'),
  paused: code('gate 2', 'This connection is paused. The owner can resume it in Luma.', 'owner', 'same-key'),
  ended: code('gate 2', 'This connection has ended. The owner can add a new one.', 'owner', 'no'),
  restored: code('gate 2', 'This connection came back from a backup. The owner must confirm it.', 'owner', 'same-key'),
  scope_needed: code(
    'gate 4',
    'This connection was not given this action. The owner can change that in Luma.',
    'owner',
    'new-key'
  ),
  target_not_granted: code(
    'gate 4',
    'This connection was not given this machine or provider. The owner can change that in Luma.',
    'owner',
    'new-key'
  ),
  needs_person: code(
    'gate 4, 5 and press, handoffs, machine, executor',
    "Only the owner can do this, in the Luma app or the owner's portal.",
    'owner',
    'no'
  ),
  declined: code(
    'gate 7',
    'The owner said no to this. Do not repeat it by yourself. If they ask for it again, send it.',
    'owner',
    'new-key'
  ),
  expired: code(
    'cards, gate 5, executor, machine',
    'The time for this ran out. Check what stands, and send it again if it is still wanted.',
    'agent',
    'new-key'
  ),
  key_required: code(
    'gate, key lookup (no key, or a short one)',
    'This needs a key: a UUID or at least 22 random characters. Make one and keep it for repeats.',
    'agent',
    'new-key'
  ),
  key_reused: code('gate, key lookup', 'This key was used for something else. Make a new key.', 'agent', 'new-key'),
  key_expired: code(
    'gate, key lookup',
    'This key is more than 30 days old. Make a new key if it is still wanted.',
    'agent',
    'new-key'
  ),
  possible_repeat: code(
    'gate 7',
    'The same request is still open as {operation}. Check it, or name it in separate_from to run a second one.',
    'agent',
    'new-key'
  ),
  stale_revision: code(
    'gate 5 (after the key lookup), product command',
    'The item changed since it was read. Read it again, then send the change.',
    'agent',
    'new-key'
  ),
  card_changed: code('cards', 'What was shown has changed. Look at the new card.', 'owner', 'no'),
  text_not_displayable: code(
    'gate, after 4',
    'The text holds characters that cannot be shown to the owner. Remove them.',
    'agent',
    'new-key'
  ),
  ambiguous: code(
    'gate 5 for a named target that more than one item fits, and as the reason of a handoff (Contract W, 5c)',
    'More than one item fits. Choose one from the list.',
    'agent',
    'new-key'
  ),
  invalid_input: code(
    'gate, after 4',
    'The input does not fit this tool. Correct the named field.',
    'agent',
    'new-key'
  ),
  coordinator_offline: code(
    'gate 3, carrying app',
    'The machine that runs Luma cannot be reached. Nothing was queued. Try later.',
    'nobody',
    'same-key'
  ),
  machine_offline: code('machine', 'The chosen machine cannot be reached. Nothing ran on it.', 'owner', 'same-key'),
  busy: code(
    'engine (a fault of Luma, or its queue is full)',
    'Luma could not take this now. Try again shortly.',
    'agent',
    'same-key'
  ),
  limit_reached: code(
    'gate 0, 6, and a press that finds both run places taken',
    'The limit for this connection is reached. Try later.',
    'nobody',
    'same-key'
  ),
  budget_reached: code('gate 6', 'What is left of the budget does not cover this.', 'owner', 'same-key'),
  unpriced_route: code(
    'gate 6',
    'This provider has no known price, so it cannot run under a money limit.',
    'owner',
    'new-key'
  ),
  model_signed_out: code(
    'model port',
    'The AI that answers is signed out. Sign in to it on this computer, then ask again.',
    'owner',
    'new-key'
  ),
  files_refused: code('model port', 'The AI did not accept the files in this message.', 'owner', 'new-key'),
  answer_unreadable: code('model port', 'Luma could not read the answer of the AI. Ask again.', 'agent', 'new-key'),
  unsupported: code('gate 4, machine', 'This cannot be done here.', 'nobody', 'no'),
  update_needed: code('carrying app', 'Luma on the other machine is too old for this. Update it.', 'owner', 'same-key'),
  inside_a_run: code(
    'gate 1',
    'This call came from inside a Luma run. Use the tools that the run was given.',
    'agent',
    'no'
  ),
  not_found: code('gate 4, 5', 'No such item is available here.', 'agent', 'no'),
  unknown_outcome: code(
    'executor, reconciler',
    'It is not known whether this took effect. It was not sent again. Check {operation}.',
    'luma',
    'same-key'
  )
})

export const limits = freeze({
  // A guard against a program that runs wild, and no other ceiling on what an owner or a program does.
  callsPerMinute: {local: 1200, paired: 1200, hosted: 1200, allLocal: 1200},
  drafts: {days: 7},
  waitMs: {usual: 20000, most: 25000},
  // One call is what one request between a page, the hub and the portal holds (hub/reference-payload.js).
  call: {bytes: 550_000, large: 550_000},
  line: 1_048_576,
  channels: {all: 16, label: 4},
  helloMs: 5000,
  cardMs: 86400000,
  deviceCardMs: 900000,
  declineMs: 86400000,
  declinesToPause: 3,
  keyDays: 30,
  activityDays: 90,
  page: 20000,
  inline: 2000,
  reportBytes: 24000,
  // A workflow that starts itself has to end somewhere.
  childDepth: 20,
  clockSkewMs: 60000,
  lostContactMs: 35000,
  pollMs: 1000
})

// The bound that the engine hands to the gate. The engine fills what depends on the input: localMs of words,
// the steps of a workflow and the bytes of a draft.
const ask = fields => ({
  runs: 0,
  dispatches: 0,
  calls: 0,
  wallMs: 0,
  outputBytes: 0,
  money: null,
  raises: 0,
  asks: 0,
  drafts: 0,
  draftBytes: 0,
  addresses: 0,
  fetches: 0,
  webBytes: 0,
  localMs: 0,
  ...fields
})
export const asks = freeze({
  words: ask({runs: 1, asks: 1}),
  dispatch: ask({runs: 1, dispatches: 1}),
  workflow: ask({runs: 1, dispatches: 1}),
  draft: ask({runs: 1, drafts: 1}),
  address: ask({runs: 1, addresses: 1, fetches: 1}),
  command: ask({runs: 1})
})

export const nextSentences = freeze({
  chosen: 'The workflow runs when you end. End your answer now and do not do the task yourself.',
  waiting: 'The owner decides this in Luma. Check {operation} later.',
  save: 'The owner saves or discards this in Luma. Check {operation} later.',
  question: 'The owner answers this in Luma. Check {operation} later.',
  running: 'This is still running. Check {operation} later.',
  reported: 'The provider reported this. Luma did not check it.',
  paused: 'This run is paused. Continue {operation} to go on.',
  draft: 'The draft is not saved. Save it with notes_save, or let the owner decide.',
  cut: 'Luma lost this while it ran. Some of it may have happened. Look before you ask for it again.',
  undo: 'This was saved. The owner can undo it in Luma.',
  noteDraft: 'Luma does not save device notes for an agent. Write the note with notes_draft.',
  savedMachine: 'Send this again with the machine named here, or tell the person if they named another one.',
  whichMachine: 'Ask the person which of these machines to use, then send this again with that one.',
  badJson: 'Nothing was saved. A .json file has to be one complete JSON value. Repair the text and save it again.',
  badCsv: 'Nothing was saved. A .csv file needs closed quotes and rows of one width. Repair the text and save it again.'
})
// Who acts on each of them.
const SAYS = {
  waiting: 'owner',
  save: 'owner',
  question: 'owner',
  running: 'luma',
  reported: 'nobody',
  paused: 'owner',
  cut: 'owner',
  draft: 'agent',
  undo: 'owner',
  noteDraft: 'agent',
  savedMachine: 'agent',
  whichMachine: 'agent',
  badJson: 'agent',
  badCsv: 'agent',
  chosen: 'agent'
}
// The title of a step that waits for a person's answer, on its card and in a result. A workflow's own word stays in data.
export const personTitle = 'Your answer is needed'

export const moves = freeze({
  running: states.filter(state => state !== 'running'),
  waiting: ['running', 'denied', 'stopped', 'blocked', 'unavailable', 'failed'],
  reported: ['done', 'unknown'],
  blocked: ['running', 'denied', 'stopped', 'failed'],
  unavailable: ['running', 'stopped'],
  unknown: ['done', 'reported', 'failed', 'stopped', 'blocked'],
  done: [],
  denied: [],
  stopped: [],
  failed: []
})

export class Refusal extends Error {
  /**
   * @param {string} problem
   * @param {{check?: string, at?: string | null}} [options]
   */
  constructor(problem, {check, at = null} = {}) {
    super(problem)
    this.code = problem
    this.check = check
    this.at = at
  }
}
freeze(Refusal)

const refuse = (at, problem = 'invalid_input') => {
  throw new Refusal(problem, {check: 'form', at})
}
const need = (ok, at, problem) => {
  if (!ok) refuse(at, problem)
}
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && value.length > 0
const isWhole = value => Number.isInteger(value) && value >= 0
const own = (object, key) => Object.hasOwn(object, key)
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// A closed object: every named field is there and no other one.
const closed = (value, fields, at) => {
  need(isObject(value), at)
  for (const field of fields) need(own(value, field) && value[field] !== undefined, at ? `${at}.${field}` : field)
  need(
    Object.keys(value).every(key => fields.includes(key)),
    at
  )
}
const defined = (value, at) => {
  need(value !== undefined, at)
  if (value && typeof value === 'object') for (const key of Object.keys(value)) defined(value[key], `${at}.${key}`)
}

const REQUESTER = ['kind', 'id', 'account', 'constellation', 'workspace', 'machine', 'grant', 'origin', 'author']
const AUTHOR_KINDS = ['owner', 'member', 'connection', 'provider', 'external', 'luma']
const STANDINGS = ['owner', 'member', 'other', 'guest']

const checkAuthor = (author, at) => {
  closed(author, ['kind', 'id', 'label'], at)
  need(AUTHOR_KINDS.includes(author.kind), `${at}.kind`)
  need(isText(author.id), `${at}.id`)
  need(isText(author.label), `${at}.label`)
}

/** @returns {Requester} */
export function requester(value) {
  need(isObject(value), 'requester')
  // An unknown kind is refused first, so that nothing else is looked at for it.
  if (own(value, 'kind') && value.kind !== undefined) need(kinds.includes(value.kind), 'kind', 'not_connected')
  closed(value, REQUESTER, '')
  const {kind, id, account, constellation, workspace, machine, grant, origin, author} = value
  need(isText(id), 'id')
  closed(account, ['id', 'standing'], 'account')
  need(uuid.test(account.id), 'account.id')
  need(STANDINGS.includes(account.standing), 'account.standing')
  need(isText(constellation), 'constellation')
  need(isText(workspace) && workspace !== constellation, 'workspace')
  need(machine === 'none' || (typeof machine === 'string' && uuid.test(machine)), 'machine')
  need(grant === 'none' || isWhole(grant), 'grant')
  if (origin !== 'none') {
    closed(origin, ['connection', 'grant'], 'origin')
    need(isText(origin.connection), 'origin.connection')
    need(isWhole(origin.grant), 'origin.grant')
  }
  if (kind === 'connection') need(origin !== 'none' && origin.connection === id && origin.grant === grant, 'origin')
  checkAuthor(author, 'author')
  return freeze({
    kind,
    id,
    account: {...account},
    constellation,
    workspace,
    machine,
    grant,
    origin: origin === 'none' ? origin : {...origin},
    author: {...author}
  })
}

const accountId = r => (typeof r.account === 'string' ? r.account : r.account.id)

/** @returns {RequesterRef} */
export function actor(r) {
  const named =
    r.origin === 'none'
      ? {kind: r.kind, id: r.id, grant: r.grant}
      : {kind: 'connection', id: r.origin.connection, grant: r.origin.grant}
  return freeze({
    kind: named.kind,
    id: named.id,
    account: accountId(r),
    machine: r.machine,
    grant: named.grant,
    origin: r.origin === 'none' ? 'none' : {...r.origin}
  })
}

export function actorKey(r) {
  if (r.kind === 'connection') return `connection:${r.id}`
  return r.origin === 'none' ? `${r.kind}:${r.id}` : `connection:${r.origin.connection}`
}

export function fromConnection(r) {
  return r.kind === 'connection' || r.origin !== 'none'
}

export function childOf(parent) {
  return requester({...parent})
}

export function bridgeOf(parent, runId, providerId) {
  return requester({...parent, kind: 'run', id: runId, author: {kind: 'provider', id: providerId, label: 'none'}})
}

export function requesterOf(head, admission) {
  const {kind, id, machine, grant, origin, account} = head.requester
  const author = kind === 'connection' ? 'connection' : admission.standing === 'member' ? 'member' : 'owner'
  return requester({
    kind,
    id,
    account: {id: account, standing: admission.standing},
    constellation: admission.constellation,
    workspace: head.workspace,
    machine,
    grant,
    origin,
    author: {kind: author, id, label: 'none'}
  })
}

const RESULT = ['state', 'proof', 'ids', 'steps', 'waiting', 'problem', 'next', 'repeated', 'error', 'data']
const IDS = ['operation', 'run', 'chat', 'receipt', 'cursor', 'omitted']
const STEP = ['index', 'action', 'title', 'state', 'proof', 'receipt', 'problem', 'required']
const ITEM = ['kind', 'author', 'at', 'value', 'source', 'restrictedTo', 'partial', 'omitted', 'sources']
// The words for a request that waits for a yes to an AI (engine-ai.js) name what was found, so they are not fixed.
const isAiSentence = sentence =>
  typeof sentence === 'string' &&
  sentence.length <= 600 &&
  /^Luma (?:found .+ on .+(?:needs the owner's yes to use one|cannot answer now)\.|has found no AI on .+\.) Ask the owner .+, then check again\.$/.test(
    sentence
  )
const SENTENCES = new Set([...Object.values(codes).map(c => c.sentence), ...Object.values(nextSentences)])

const oneOrNull = (value, list, at) => need(value === null || list.includes(value), at)
const problemOf = reason => (reason && own(codes, reason) ? reason : null)

/** @returns {Result} */
export function result(parts) {
  need(isObject(parts), 'result')
  if (own(parts, 'v')) need(parts.v === contractVersion, 'v')
  const {v, ...fields} = parts
  closed(fields, RESULT, '')
  defined(fields, 'result')
  const {state, proof, ids, steps, waiting, problem, next, repeated, error, data} = fields
  need(states.includes(state), 'state')
  oneOrNull(proof, proofs, 'proof')
  // A provider's word is never shown as done.
  need(!(state === 'done' && proof === 'reported_by_provider'), 'proof')
  closed(ids, IDS, 'ids')
  need(isWhole(ids.omitted), 'ids.omitted')
  need(Array.isArray(steps), 'steps')
  steps.forEach((step, n) => {
    closed(step, STEP, `steps.${n}`)
    need(states.includes(step.state), `steps.${n}.state`)
    oneOrNull(step.proof, proofs, `steps.${n}.proof`)
    need(!(step.state === 'done' && step.proof === 'reported_by_provider'), `steps.${n}.proof`)
    need(step.problem === null || own(codes, step.problem), `steps.${n}.problem`)
  })
  if (waiting !== null) {
    need(state === 'waiting', 'waiting')
    closed(waiting, ['for', 'handoff', 'target', 'expires', 'link'], 'waiting')
    need(classes.includes(waiting.for), 'waiting.for')
  }
  need(problem === null || own(codes, problem), 'problem')
  if (next !== null) {
    closed(next, ['who', 'say', 'retry', 'ids'], 'next')
    need(['agent', 'owner', 'luma', 'nobody'].includes(next.who), 'next.who')
    need(SENTENCES.has(next.say) || isAiSentence(next.say), 'next.say')
    need(['same-key', 'new-key', 'no'].includes(next.retry), 'next.retry')
    need(Array.isArray(next.ids), 'next.ids')
  }
  if (repeated !== null) closed(repeated, ['at'], 'repeated')
  need(typeof error === 'boolean', 'error')
  need(state !== 'failed' || error, 'error')
  need(!error || state === 'failed' || problem !== null, 'error')
  need(Array.isArray(data), 'data')
  data.forEach((item, n) => {
    closed(item, ITEM, `data.${n}`)
    checkAuthor(item.author, `data.${n}.author`)
  })
  return freeze(structuredClone({v: contractVersion, ...fields}))
}

/**
 * @param {Code} problem
 * @param {{ids?: Partial<Result['ids']>, data?: Item[], say?: string}} [options]
 * @returns {Result}
 */
export function refusal(problem, {ids = {}, data = [], say} = {}) {
  need(typeof problem === 'string' && own(codes, problem), 'code')
  const state =
    problem === 'budget_reached'
      ? 'blocked'
      : ['machine_offline', 'coordinator_offline'].includes(problem)
        ? 'unavailable'
        : 'denied'
  const made = {operation: null, chat: null, receipt: null, cursor: null, omitted: 0, ...ids, run: null}
  need(say === undefined || own(nextSentences, say), 'say')
  const {retry} = codes[problem]
  const sentence = say === undefined ? codes[problem].sentence : nextSentences[say]
  const who = say === undefined ? codes[problem].who : SAYS[say]
  return result({
    state,
    proof: null,
    ids: made,
    steps: [],
    waiting: null,
    problem,
    next: {who, say: sentence, retry, ids: made.operation ? [made.operation] : []},
    repeated: null,
    error: true,
    data
  })
}

const WHOLE = ['running', 'waiting', 'unknown', 'blocked', 'unavailable', 'denied', 'stopped', 'failed', 'reported']

export function whole(steps) {
  const required = steps.filter(step => step.required)
  const first = WHOLE.find(state => required.some(step => step.state === state))
  if (first) return first
  // A required step without a receipt is never done. A person's step is the one that needs none.
  return required.every(step => step.receipt || step.action === 'person.step') ? 'done' : 'running'
}

const WAITS = {
  start: 'waiting',
  approval: 'waiting',
  'private-step': 'waiting',
  save: 'save',
  question: 'question',
  'provider-prompt': 'question'
}
const SINGLE = ['step', 'bridge', 'commit']
// Contract I: a draft takes the 32 characters of the operation that staged it.
const draftIdOf = operation => `draft_${operation.slice(3)}`
/** @returns {Item} */
const item = (kind, author, at, value, source, sources = []) => ({
  kind,
  author,
  at,
  value,
  source,
  restrictedTo: 'none',
  partial: false,
  omitted: 0,
  sources
})
const parsed = (view, textId) => {
  const text = textId ? view.text(textId)?.text : null
  return text ? JSON.parse(text) : null
}

// A value that is a string, or the field text of a value.
const textIn = value => (typeof value === 'string' ? value : typeof value?.text === 'string' ? value.text : null)
const cutTo = (entry, keep) => {
  const text = textIn(entry.value)
  // A cut never leaves half of a surrogate pair.
  const kept = text.slice(0, keep).replace(/[\ud800-\udbff]$/, '')
  return {
    ...entry,
    value: typeof entry.value === 'string' ? kept : {...entry.value, text: kept},
    partial: true,
    omitted: entry.omitted + text.length - kept.length
  }
}

// ---------------------------------------------------------------- three rules, for the gate and the run owner alike
// A step that is known to have had no effect: it was denied, or it is over with no intent in the journal. One that is
// running or waiting, or that a pause cut (blocked with no reason), goes on. operation: the ID whose intents count.
export function noEffect(view, step, operation = step?.operation) {
  if (step?.state === 'denied') return true
  const goesOn = ['running', 'waiting'].includes(step?.state) || (step?.state === 'blocked' && !step.reason)
  return !goesOn && !view.intents(operation).length
}

// Contract O, A STEP THAT A LATER ONE REPLACED: a step with no effect gives way to the newest later step of its run
// with the same action and digest. A workflow's own steps replace none of each other, and a step with no stored
// operation, as a read has none, is the same as no other. Answers that later step, or null.
// run: the row of the run, or null for one that this append opens. digestOf: for a caller that knows of operations
// that are not stored yet.
export function replacedBy(view, run, steps, step, digestOf = id => view.operation(id)?.digest) {
  if (run?.kind === 'workflow' || !step.operation) return null
  // What costs a read of the view comes last: most steps have no later one with their action.
  const asksAgain = other => other.index > step.index && other.action === step.action && !!other.operation
  if (!steps.findLast(asksAgain) || !noEffect(view, step)) return null
  const digest = digestOf(step.operation)
  if (digest === undefined) return null
  return steps.findLast(other => asksAgain(other) && digestOf(other.operation) === digest) ?? null
}
// The steps that count: all but the replaced ones.
export const counted = (view, run, steps, digestOf) =>
  steps.filter(step => !replacedBy(view, run, steps, step, digestOf))

// Contract O, WHEN A TURN HAS ENDED: its own step is done, or blocked for a reason, or unavailable. One that is paused
// in the middle has more to say.
export function turnEnded(steps) {
  const own = steps.find(step => step.index === 0)
  return own?.state === 'done' || own?.state === 'unavailable' || (own?.state === 'blocked' && !!own.reason)
}

// Contract O, AFTER A BLOCKED DISPATCH: a dispatch (action tasks.run) that did not start or did not end, blocked for
// a reason or unavailable. One at blocked with no reason was cut by a pause. Only the owner's continue starts its next
// attempt.
export const deadDispatch = step =>
  step.action === 'tasks.run' && (step.state === 'unavailable' || (step.state === 'blocked' && !!step.reason))

// Contract 6.8, APPROVE FOR THIS CHAT. One press on a card allows the further actions of that kind in the chat. The
// setting chat_approval.<chat> holds {actions: [one action ID], at, by}, and null once it has ended.
const NOTE_DRAFTS = ['notes.draft.new', 'notes.draft.change']
const HANDS = ['coordinator', 'web', 'device']
// The actions of Luma's own models that one press covers for one computer. Not here, and so always asked: a Shortcut
// and a new terminal session, and the actions in a page or a Beam tab, since a card cannot bind the website that a
// later step of the same tab stands on.
const ON_A_COMPUTER = [
  ...[
    'timer',
    'launch',
    'volume',
    'window',
    'open_url',
    'browse',
    'maps',
    'clipboard',
    'reminder',
    'ask_ai',
    'note'
  ].map(name => 'devices.run.' + name),
  'desktop.inspect',
  'desktop.activate',
  'machines.command'
]
/** Whether an approval for a chat of this action is one for a computer. @param {string} action */
export const approvedForComputer = action => ON_A_COMPUTER.includes(action)
// The actions whose approval for a chat is one for the site of the address, and what names that site.
/** @param {string} action */
export const approvedForSite = action => ['devices.run.open_url', 'devices.run.browse'].includes(action)
/** @param {unknown} address its origin, or all of it where it has none */
export const siteOf = address => {
  try {
    const {origin} = new URL(String(address))
    return origin === 'null' ? String(address) : origin
  } catch {
    return String(address)
  }
}
/** @param {string} chat */
export const chatApprovalName = chat => 'chat_approval.' + chat

// The action that a press on the card of this call can allow for the rest of its chat, else null. The call is a step
// of the owner's own turn in a chat: asked in words by the owner's own hand, with no connection, schedule, goal,
// member or delegated run behind it. A draft of a note stands for its Save.
// An action on a computer is covered only as a step of a model of Luma's: a program in a chat has its own mode.
/** @param {any} view @param {{action: string, requester: any, run: string | null, origin?: string | null}} call */
export function chatApprovalOf(view, {action, requester, run: runId, origin}) {
  const direct = action === 'notes.publish' || (origin === 'step' && approvedForComputer(action)) ? action : null
  const allows = NOTE_DRAFTS.includes(action) ? 'notes.save' : direct
  const run = allows && runId ? view.run(runId) : null
  if (!run?.chat || run.kind !== 'turn' || run.parent || run.automation || run.draftedBy || run.about) return null
  if (!HANDS.includes(requester.kind) || requester.origin !== 'none') return null
  if (!HANDS.includes(run.requester.kind) || run.requester.origin !== 'none') return null
  const asked = view.operation(run.operation)
  return asked?.action === 'luma.ask' && asked.admission.standing === 'owner' ? allows : null
}

// What ends every approval of this kind that stands: for a move, a restore, a sign-out and the owner who takes one
// back. chats names the chats, and without it all of them are meant.
/** @param {any} view @param {string[]} [chats] */
export const chatApprovalsEnded = (view, chats = view.chats().map((/** @type {any} */ chat) => chat.id)) =>
  chats
    .map(chatApprovalName)
    .filter(name => view.setting(name) != null)
    .map(name => ({type: 'setting', name, value: null}))

// limits.page is counted over the data as asText writes it. The longest text is cut first, then items go from the end.
export function pageData(data, most = limits.page) {
  const fits = list => line(list).length <= most
  if (fits(data)) return {data, omitted: 0}
  const lengths = data.map(entry => textIn(entry.value)?.length ?? 0)
  const longest = lengths.indexOf(Math.max(...lengths))
  let shown = data
  if (lengths[longest]) {
    const cut = keep => data.with(longest, cutTo(data[longest], keep))
    let low = 0,
      high = lengths[longest] - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (fits(cut(middle))) low = middle
      else high = middle - 1
    }
    shown = cut(low)
  }
  let count = shown.length
  while (!fits(shown.slice(0, count))) count--
  return {data: shown.slice(0, count), omitted: data.length - count}
}
freeze(pageData)

// The titles that a workflow gives its own steps are its author's words, so they stand in data. The steps of the
// definition keep their positions as step numbers.
function workflowSteps(view, run, steps) {
  const {id, revision, digest, steps: textId} = run.automation
  const definition = parsed(view, textId)
  if (!definition) return []
  const {author} = view.text(textId)
  return steps
    .filter(step => definition[step.index]?.title)
    .map(step => ({
      ...item(
        'step',
        author,
        step.at,
        {index: step.index, title: definition[step.index].title},
        {kind: 'automation', id, revision, sha: digest}
      ),
      restrictedTo: run.restrictedTo
    }))
}

/** @returns {Result | null} */
export function resultOf(view, operation, {includeText = true} = {}) {
  const op = view.operation(operation)
  if (!op) return null
  const run = view.run(op.run)
  const single = SINGLE.includes(op.origin)
  // A single operation reads its own step and its own receipts alone, where the view has them one by one: a command
  // of a long run does not copy the run. all and receipts then hold nothing of another step.
  const narrow = single && typeof view.step === 'function'
  const own = narrow ? view.step(op.run, op.step) : null
  const all = narrow ? (own ? [own] : []) : view.steps(op.run)
  const steps = single ? all.filter(step => step.index === op.step) : all
  const receipts = narrow ? view.receiptsOf(op.run, operation) : view.receipts(op.run)
  const mine = all.find(step => step.index === op.step)

  let state = single ? mine.state : run.state
  let receipt = mine?.receipt ?? null
  let reason = single ? mine.reason : run.reason
  // An operation that waits on a commit takes the commit's receipt once there is one.
  const commit = op.commit && op.commit !== operation ? view.operation(op.commit) : null
  const committed = commit ? view.receipts(commit.run).findLast(r => r.operation === op.commit) : null
  if (committed) {
    const step = view.steps(commit.run).find(s => s.index === commit.step)
    receipt = committed
    state = step.state
    reason = step.reason
  }
  let problem = problemOf(reason)
  if (state === 'unknown') problem ??= 'unknown_outcome'

  /** @type {any} */
  let open = null
  if (state === 'waiting') {
    const held = view.waiting({run: op.run}).filter(h => !single || h.step === op.step)
    // A finished draft's Save card stays open. The handoff the run waits on is the one whose step is waiting.
    // An owner's review card and a workflow's start card have no such step.
    open = held.find(h => all.some(step => step.index === h.step && step.state === 'waiting')) ?? held[0] ?? null
    if (!open && op.action === 'notes.save') {
      const draft = parsed(view, op.input)?.draft ?? op.target.id
      open = view.waiting({operation: view.draft(draft).operation})[0] ?? null
    }
  }
  // A turn's own step runs on beside the program that asks, so the question alone says that the turn waits.
  if (state === 'running' && !single) {
    const asks = view
      .waiting({run: op.run})
      .find(h => h.class === 'provider-prompt' && all.some(step => step.index === h.step && step.state === 'waiting'))
    if (asks) [open, state] = [asks, 'waiting']
  }
  const waiting = open && {
    for: open.class,
    handoff: open.id,
    target: open.target ? {kind: open.target.kind, id: open.target.id} : null,
    expires: open.expires,
    link: `luma:/run/${open.run}`
  }

  // The operations whose drafts this result shows.
  const staging =
    single || !['luma.ask', 'tasks.run', 'automations.run'].includes(op.action) ? [operation] : run.operations
  const drafts = staging.map(id => [id, view.draft(draftIdOf(id))]).filter(([, draft]) => draft)
  const openDraft = (single ? [operation] : run.operations).some(id => view.draft(draftIdOf(id))?.closed === null)
  const savedBy = () => {
    if (op.origin === 'commit') return operation
    if (op.action === 'notes.save' && (committed || receipts.some(r => r.operation === operation)))
      return op.commit ?? operation
    if (single) return null
    return (
      run.operations.findLast(
        id => view.operation(id)?.origin === 'commit' && receipts.some(r => r.operation === id && r.outcome === 'done')
      ) ?? null
    )
  }

  /** @type {(who: Who, sentence: string, retry?: Retry, id?: string) => NonNullable<Result['next']>} */
  const say = (who, sentence, retry = 'no', id = operation) => ({who, say: sentence, retry, ids: [id]})
  /** @type {Result['next']} */
  let next = null
  // What was lost on the way, with a receipt of a step that is shown: the sentence of the code would be false.
  if (problem === 'coordinator_offline' && steps.some(step => step.receipt)) next = say('owner', nextSentences.cut)
  else if (problem) next = say(codes[problem].who, codes[problem].sentence, codes[problem].retry)
  else if (state === 'waiting') {
    if (open?.class === 'ambiguity') next = say(codes.ambiguous.who, codes.ambiguous.sentence)
    else {
      const card = open?.class === 'start' ? parsed(view, open.card) : null
      next = say('owner', card?.ai?.say ?? nextSentences[WAITS[open?.class] ?? 'waiting'])
    }
  } else if (state === 'running') next = say('luma', nextSentences.running)
  else if (state === 'reported') next = say('nobody', nextSentences.reported)
  else if (state === 'blocked') next = say('owner', nextSentences.paused)
  else if (state === 'done') {
    const saved = openDraft ? null : savedBy()
    // No agent can save a draft of a workflow.
    const flowDraft =
      openDraft && drafts.some(([id, d]) => d.closed === null && view.operation(id).action === 'automations.draft')
    if (flowDraft) next = say('owner', nextSentences.save)
    else if (openDraft) next = say('agent', nextSentences.draft)
    else if (saved) next = say('owner', nextSentences.undo, 'no', saved)
  }

  // Contract F: a workflow that stopped before a handover also names the run of that step.
  if (run.kind === 'workflow' && state === 'blocked' && ['invalid_input', 'not_found'].includes(problem))
    next = {.../** @type {NonNullable<Result['next']>} */ (next), ids: [operation, op.run]}

  let data
  if (open?.candidates) data = parsed(view, open.candidates) ?? []
  else {
    // The answer of a turn and the report of a machine run are the texts that their receipts name.
    const inScope = single ? receipts.filter(r => r.operation === operation) : receipts
    // The sources of an answer are what every step of the run read: asked for only where there is an answer.
    const sourcesOf = () => [
      ...new Map(
        (narrow ? view.steps(op.run) : all)
          .filter(step => !step.required && step.receipt)
          .map(({receipt: r}) => [
            `${r.target.kind}:${r.target.id}:${r.revision}`,
            {kind: r.target.kind, id: r.target.id, revision: r.revision}
          ])
      ).values()
    ]
    data = inScope.flatMap(r => {
      const kind = r.evidence?.kind === 'report' ? 'report' : r.action === 'luma.ask' && r.evidence ? 'answer' : null
      if (!kind) return []
      const text = view.text(r.evidence.ref)
      return [item(kind, text.author, r.at, text.text, null, kind === 'answer' ? sourcesOf() : [])]
    })
    if (!data.length) data = steps.flatMap(step => parsed(view, step.data) ?? [])
    for (const [id, draft] of drafts) {
      data.push(
        item(
          'draft',
          draft.author,
          view.operation(id).at,
          {note: draft.target.id, base: draft.base, patchDigest: draft.patchDigest, expires: draft.expires},
          {kind: 'draft', id: draft.draft, revision: null, sha: draft.patchDigest}
        )
      )
    }
    if (!single && run.kind === 'workflow' && run.automation) data.push(...workflowSteps(view, run, all))
  }
  if (!includeText) data = data.map(entry => ({...entry, value: null}))
  const paged = pageData(data)

  const shown = steps.map(step => ({
    index: step.index,
    action: step.action,
    title: step.action === 'person.step' ? personTitle : step.title,
    state: step.state,
    proof: step.receipt?.proof ?? null,
    receipt: step.receipt?.id ?? null,
    problem: problemOf(step.reason),
    required: step.required
  }))
  // An error: it failed, or it has a problem and nothing ran.
  const error =
    state === 'failed' ||
    (problem !== null && ['denied', 'unavailable', 'stopped'].includes(state) && !steps.some(step => step.receipt))
  return result({
    state,
    proof: receipt?.proof ?? null,
    ids: {
      operation,
      run: op.run,
      chat: run.chat ?? null,
      receipt: receipt?.id ?? null,
      cursor: null,
      omitted: paged.omitted
    },
    steps: shown,
    waiting,
    problem,
    next,
    repeated: null,
    error,
    data: paged.data
  })
}

const COMPARED = ['action', 'version', 'target', 'digest', 'outcome', 'proof']
const sameTarget = (a, b) => a.kind === b.kind && a.id === b.id && a.revision === b.revision

export function compare(a, b) {
  return COMPARED.filter(name => (name === 'target' ? !sameTarget(a.target, b.target) : a[name] !== b[name]))
}
freeze(compare)

const LINES = ['state', 'proof', 'ids', 'steps', 'waiting', 'problem', 'next', 'repeated', 'error', 'data']
// JSON leaves the two Unicode line separators and NEL as they are. A reader may break a line there.
const line = value =>
  JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

export function asText(value) {
  return LINES.map(name => `${name}: ${line(value[name])}`).join('\n')
}

export function fromText(text) {
  const lines = String(text).split('\n')
  need(lines.length === LINES.length, 'text')
  const facts = Object.fromEntries(
    LINES.map((name, n) => {
      need(lines[n].startsWith(`${name}: `), `text.${name}`)
      try {
        return [name, JSON.parse(lines[n].slice(name.length + 2))]
      } catch {
        return refuse(`text.${name}`)
      }
    })
  )
  const {v, ...checked} = result(facts)
  return freeze(checked)
}

for (const fn of [
  requester,
  actor,
  actorKey,
  fromConnection,
  childOf,
  bridgeOf,
  requesterOf,
  result,
  resultOf,
  refusal,
  whole,
  noEffect,
  replacedBy,
  counted,
  turnEnded,
  deadDispatch,
  chatApprovalName,
  chatApprovalOf,
  chatApprovalsEnded,
  asText,
  fromText
])
  freeze(fn)

// True for a turn that went whole to a program of the owner's: it called no model, and the run of its own step is its
// answer. Said of a run of a luma.ask alone, which has a step of a machine run only this way or by a call's use.
export const ran = state => ['done', 'reported'].includes(state)
// The program of a message that went whole has ended and has taken a workflow: what stands now is that workflow, and
// nothing is sent to the program again.
export const taken = (view, id) =>
  !!view.run(id).use && view.steps(id).some(step => step.action === 'tasks.run' && ran(step.state))

export const goneWhole = (view, run) => !run.calls.length && view.operation(run.operation)?.action === 'luma.ask'

const answers = receipt => receipt.evidence && (receipt.evidence.kind === 'report' || receipt.action === 'luma.ask')

/**
 * The receipt that holds the answer of a run, or undefined. Where a turn's last step is a workflow and no model spoke
 * of it, the last report of that workflow is the answer, and not the short note of the program that took it.
 */
export function answerReceipt(view, run) {
  const own = view.receipts(run.id).findLast(answers)
  if (own && own.action === 'luma.ask' && own.evidence.kind !== 'report') return own
  const last = view.steps(run.id).findLast(step => step.index && step.required)
  if (last?.action !== 'automations.run') return own
  const child = run.children?.find(id => view.run(id).operation === last.operation && view.run(id).kind === 'workflow')
  return (child && view.receipts(child).findLast(answers)) ?? own
}
