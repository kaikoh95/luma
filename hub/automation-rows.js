// @ts-check
// Every change of a saved workflow, a goal or a schedule goes through command. Pure: the caller writes the new row.
import {ownMode} from './engine-levels.js'
import {fullMode, markOf, ofConnection, worked} from './step-marks.js'
import {Temporal} from '@js-temporal/polyfill'
import {promptLimit} from '../web/references.js'
import {workflowPlan} from '../web/workflow-plan.js'
import {consentSha, grantOf, holdOf, holdsOf} from './automation-holds.js'
import {actor} from './engine-contract.js'
import {sha} from './engine-identity.js'
import {slotAfter} from './schedule-times.js'
import {definitionOf, drawnFrom} from './workflow-definition.js'
import {written as storedIn} from './universe-home.js'
import {isObject, textSha, titled} from './workspace-import.js'

export {holdOf, holdsOf}

// Their file says nothing of the types of now and offered.
/** @type {any} */
const firstHold = holdOf
/** @type {any} */
const allHolds = holdsOf

const cadences = ['once', 'interval', 'daily', 'weekdays', 'weekly']
const lifted = ['connection_ended', 'connection_paused', 'machine_removed']
const holdWords = ['restored', ...lifted, 'automation_changed', 'automation_deleted', 'consent']
export const emptyMarks = () => ({last: null, from: null, pending: null, cancelled: [], history: [], grant: null})

class Refusal extends Error {
  constructor(code, at) {
    super(code)
    this.code = code
    this.at = at
  }
}
const refuse = (code, at) => {
  throw new Refusal(code, at)
}
const require = (condition, at, code = 'invalid_input') => condition || refuse(code, at)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const iso = at => new Date(at).toISOString()
const nullOr = (value, test) => value === null || test(value)
const own = (row, account) => row !== null && row.account === account && row.status !== 'deleted'

// The live row that an ID names, on the revision that the caller read.
function present(view, table, id, at, {account, base}) {
  const row = view.row(table, id)
  require(own(row, account), at, 'not_found')
  require(base === row.revision, 'base', 'stale_revision')
  return row
}
// A row of the next revision. A content change has the saver as author and whoever drafted it as draftedBy. A change of
// its state alone keeps both, because a hold of a connection goes by draftedBy.
const next = (was, fields) => ({...was, revision: was.revision + 1, operation: null, digest: null, ...fields})
const made = (kind, id, {account, requester, universe = 'none'}, title, body, draftedBy = null) => ({
  kind,
  id,
  revision: 1,
  title,
  account,
  workspace: requester.workspace,
  author: requester.author,
  draftedBy,
  withheld: false,
  restrictedTo: 'none',
  draftOf: 'none',
  ownerOfChat: 'none',
  universe,
  status: 'known',
  operation: null,
  digest: null,
  body
})
const removed = (row, was = row) => ({row: next(was, {status: 'deleted'}), was})

// Whether a workflow of this Universe, as a row stores it, has this name.
function nameTaken(view, {account, home, title, except}) {
  const wanted = title.toLowerCase()
  return view
    .rows('automations')
    .some(
      row =>
        own(row, account) &&
        row.id !== except &&
        row.title.toLowerCase() === wanted &&
        storedIn(view, row.universe) === home
    )
}

// The name under which a workflow can stand in the Universe that it moves into: its own, or else with a number.
/** @param {any} view @param {any} row @param {string} home */
export function freeName(view, row, home) {
  let title = row.title
  for (let n = 2; nameTaken(view, {account: row.account, home, title, except: row.id}); n++) {
    const end = ' (' + n + ')'
    title = Array.from(row.title)
      .slice(0, 60 - end.length)
      .join('')
      .trimEnd()
    title += end
  }
  return title
}

// ---------------------------------------------------------------- workflows.save
function draftOf(view, {account, input, at}) {
  if (!input.draft) return null
  const row = view.row('drafts', input.draft)
  require(own(row, account) && row.body.automation === (input.automation ?? 'new'), 'draft', 'not_found')
  require(row.body.expires > at, 'draft', 'expired')
  return row
}

function parsed(drawn) {
  if (drawn === null || drawn === undefined) return null
  require(typeof drawn !== 'string' || drawn.length <= 60000, 'drawn')
  let graph
  try {
    graph = typeof drawn === 'string' ? JSON.parse(drawn) : drawn
    return workflowPlan(graph).graph
  } catch {
    // Text that is no drawing names no node.
    return refuse(
      'invalid_input',
      graph === undefined
        ? 'drawn'
        : nodeOf(definitionOf({id: '', revision: 0, name: '', mode: 'drawn', prompt: '', drawn: graph}))
    )
  }
}
// Where a drawing is refused: the first node that definitionOf names, and 'drawn' where it names none.
const nodeOf = refused => refused.at?.[0] ?? 'drawn'

// A save from a device of the owner's own vouches for the row. Another one leaves it as it was.
/** @param {any} args @param {any} [was] */
const vouched = (args, was) => ({vouched: !args.unproven || was?.vouched === true})

function saveWorkflow(view, args) {
  const {account, input, base, newId} = args
  const was = input.automation ? present(view, 'automations', input.automation, 'automation', args) : null
  require(was || base === null, 'base', 'stale_revision')
  if (input.remove) {
    require(was, 'automation', 'not_found')
    return removed(was)
  }
  const draft = draftOf(view, args)
  const given =
    input.drawn !== undefined ? input.drawn : draft ? drawnFrom(draft.body.steps) : (was?.body.drawn ?? null)
  const drawn = parsed(given)
  // A drawing is not replaced by words alone.
  require(!was?.body.drawn || drawn, 'drawn')
  const words = was?.body.mode === 'instructions' ? was.body.nodes[0].instructions : was?.body.shared
  const prompt = input.prompt ?? words ?? ''
  require(typeof prompt === 'string' &&
    (drawn || prompt.trim()) &&
    prompt.length <= (drawn ? 600 : 2000) &&
    !prompt.includes('\0'), 'prompt')
  const name = input.name ?? draft?.body.name ?? was?.title
  require(name === undefined || (typeof name === 'string' && name.length <= 60 && !/\p{C}/u.test(name)), 'name')
  const title =
    name?.trim() ||
    Array.from(prompt.trim().replace(/[\p{C}\s]+/gu, ' '))
      .slice(0, 48)
      .join('')
      .trim()
  // A name is one of a kind within its Universe.
  const home = storedIn(view, was ? was.universe : (draft?.universe ?? args.universe))
  require(title && !nameTaken(view, {account, home, title, except: was?.id}), 'name')
  const id = was?.id ?? newId('row')
  const revision = (was?.revision ?? 0) + 1
  const mode = drawn ? 'drawn' : 'instructions'
  const definition = definitionOf({id, revision, name: title, mode, prompt: prompt.trim(), drawn})
  require(definition.ok, nodeOf(definition))
  const body = {...definition.body, was: was?.body.was ?? null}
  const stepMarks = marksOfSave(view, args, {id, revision, title, words, draft, was, body})
  const draftedBy = drafterOf(stepMarks, was, draft)
  return {
    row: was
      ? next(was, {title, body, stepMarks, draftedBy, author: args.requester.author, ...vouched(args, was)})
      : {
          // A saved draft is the workflow of the Universe it was drafted in.
          ...made('automation', id, {...args, universe: draft?.universe ?? args.universe}, title, body, draftedBy),
          stepMarks,
          ...vouched(args)
        },
    was
  }
}

// What one step says and where and how it does it, with the words that every step of the workflow is given.
const said = (node, shared) =>
  JSON.stringify(
    [
      ...'kind instructions machine provider model effort mode machineText device references'
        .split(' ')
        .map(name => node[name]),
      shared
    ].map(one => one ?? null)
  )

// The writer of this save: the owner by their own hand, Luma's model, or a connection.
function writerOf(view, {requester, operation, unproven = false}) {
  if (requester.kind === 'connection') return 'connection:' + requester.id
  if (requester.origin && requester.origin !== 'none') return 'connection:' + requester.origin.connection
  if (unproven) return 'unproven'
  return ['step', 'bridge'].includes(view.operation?.(operation)?.origin) ? 'luma' : 'owner'
}

function draftWriter(view, draft) {
  const by = [draft.draftedBy, draft.author].find(one => one?.kind === 'connection')
  if (by) return 'connection:' + by.id
  const origin = view.operation?.(draft.operation)?.origin
  return draft.author?.kind !== 'luma' && origin === 'client' ? 'owner' : 'luma'
}

// A step that stands as it stood keeps its writer, whoever saves. A changed or new one gets the writer of this save.
function marksOfSave(view, args, {id, revision, title, words, draft, was, body}) {
  const now = writerOf(view, args)
  // The words that every step is given are part of each step where a model or a connection wrote them. Where the owner
  // saves, a step that they did not touch keeps its writer.
  const says = (node, {shared}) => said(node, now === 'owner' ? null : shared)
  const stood = (was?.body.nodes ?? []).filter(worked)
  const drafted = draft
    ? definitionOf({
        id,
        revision,
        name: title,
        mode: 'drawn',
        prompt: words ?? '',
        drawn: parsed(drawnFrom(draft.body.steps))
      }).body
    : null
  const held = new Set((drafted?.nodes ?? []).map(node => says(node, drafted)))
  return Object.fromEntries(
    body.nodes.filter(worked).map(node => {
      const words = says(node, body)
      const same = one => says(one, was.body) === words
      // A draft numbers its steps anew, so there a step is known by what it says alone.
      const old = stood.find(one => one.id === node.id && same(one)) ?? (draft ? stood.find(same) : undefined)
      if (old) return [node.id, markOf(was, old.id)]
      const writer = now !== 'unproven' && held.has(words) ? draftWriter(view, draft) : now
      const full = writer === 'owner' || (writer === 'luma' && now === 'luma' && ranFull(view, args, id, node))
      return [node.id, {writer, full}]
    })
  )
}

// Whether the model's save of this step was let through for full access. The gate puts a card to the owner for every
// changed step that would run in full, unless the turn itself ran in the owner's confirmed full access.
function ranFull(view, {requester, operation, hostOf}, automation, node) {
  if (node.mode) return fullMode(node.mode)
  if (node.provider) {
    const machine = hostOf?.(node.machine) ?? (node.machine === 'mac' ? requester.machine : node.machine)
    const of = {machine, provider: node.provider, automation, action: 'automations.run', purpose: 'machine-run'}
    return fullMode(ownMode(view, of))
  }
  const card = view.answered?.(operation, ['approval'])
  return card?.decision === 'approve' && fullMode(JSON.parse(view.text(card.card).text).mode)
}

// A row says it was drafted by a connection while one step of it is that connection's, and by a model while one is.
function drafterOf(marks, was, draft) {
  const writers = Object.values(marks).map(mark => mark.writer)
  const connection = writers.find(ofConnection)?.slice('connection:'.length)
  const known = [was?.draftedBy, draft?.draftedBy, draft?.author].filter(Boolean)
  if (connection)
    return (
      known.find(one => one.kind === 'connection' && one.id === connection) ?? {
        kind: 'connection',
        id: connection,
        label: 'none'
      }
    )
  if (!writers.includes('luma')) return null
  return known.find(one => one.kind !== 'connection') ?? null
}

// ---------------------------------------------------------------- what a schedule and a goal share
// The workflow that a schedule or a goal names, pinned as it stands.
function pinned(view, account, id, revision, at) {
  const row = view.row('automations', id)
  require(own(row, account), at, 'not_found')
  require(revision === null || revision === undefined || revision === row.revision, at, 'stale_revision')
  return {row, automation: {id, revision: row.revision, digest: sha(row.body)}}
}

const written = (view, {requester, at}) => ({
  by: actor(requester),
  at,
  line: view.setting('restored')?.line ?? 'first',
  holds: [],
  automation: null
})

// A review lifts only the hold that it names, and only the one that the page showed.
function reviewed(view, row, {input, requester, at, offered = null}) {
  const {hold} = input
  require(firstHold(view, row, {now: at, offered}) === hold && hold !== null, 'hold', 'stale_revision')
  require(hold !== 'consent', 'hold')
  const standing = allHolds(view, row, {now: at, offered})
  const before = row.body.reviewed
  const holds = new Set([hold, ...lifted.filter(word => !standing.includes(word))])
  if (before?.holds.includes('automation_deleted')) holds.add('automation_deleted')
  const automation =
    hold === 'automation_changed' ? pinned(view, row.account, row.body.automation.id, null, 'hold').automation : null
  return {
    ...written(view, {requester, at}),
    holds: [...holds],
    automation: automation ? {revision: automation.revision, digest: automation.digest} : (before?.automation ?? null)
  }
}

// An edit keeps the review, but one that names another workflow says nothing of the one that was deleted.
const carried = (body, automation) =>
  body.reviewed && automation?.id !== body.automation?.id
    ? {...body.reviewed, holds: body.reviewed.holds.filter(word => word !== 'automation_deleted')}
    : body.reviewed

// One of Luma's own ops: the state alone. Everything else stays, the author and whoever drafted it too, because a
// hold of a connection goes by draftedBy.
function state(was, from, fields) {
  require(from.includes(was.body.status), 'op')
  return {row: {...was, revision: was.revision + 1, body: {...was.body, ...fields}}, was}
}

// The tombstone of a removed device. The body and the marks stay.
const forgotten = (was, {input, at}) => {
  require(typeof input.device === 'string' && input.device.length > 0, 'device')
  return {row: next(was, {status: 'deleted', body: {...was.body, removed: {device: input.device, at}}}), was}
}

// The row that op classic writes: a new one under the ID that is handed in, or one that is classic already.
function classicOne(view, table, id, field, args, isClassic) {
  if (view.row(table, id) !== null) {
    const was = present(view, table, id, field, args)
    require(isClassic(was.body), 'op')
    return was
  }
  require(typeof id === 'string' && id.length > 0, field)
  require(args.base === null, 'base', 'stale_revision')
  return null
}

// ---------------------------------------------------------------- schedules
function timingOf(input, before, at) {
  require(isObject(input), 'timing')
  const {cadence, firstAt, timeZone, minutes} = input
  require(cadences.includes(cadence), 'timing')
  require(typeof firstAt === 'string' && firstAt.endsWith('Z') && Number.isFinite(Date.parse(firstAt)), 'timing')
  require(cadence !== 'interval' || (Number.isInteger(minutes) && minutes >= 5 && minutes <= 10080), 'timing')
  require(typeof timeZone === 'string' && timeZone.length <= 80 && /^[A-Za-z0-9_+/-]+$/.test(timeZone), 'timing')
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timeZone)
  } catch {
    refuse('invalid_input', 'timing')
  }
  const timing = {cadence, firstAt: iso(firstAt), timeZone, minutes: cadence === 'interval' ? minutes : null}
  // A first time that was not touched may lie behind.
  require(same(timing, before) || Date.parse(timing.firstAt) > at, 'timing')
  return timing
}

const words = (text, at) =>
  require(typeof text === 'string' && text.trim() && text.length <= promptLimit(text) && !text.includes('\0'), at) &&
  text

const runInput = item =>
  isObject(item) &&
  Object.keys(item).length === 2 &&
  typeof item.name === 'string' &&
  item.name.length <= 120 &&
  (typeof item.value === 'boolean' ||
    Number.isSafeInteger(item.value) ||
    (typeof item.value === 'string' && item.value.length <= 2000))

function templateOf(view, account, input) {
  require(isObject(input) && isObject(input.input), 'template')
  const {action, pin = null, budget = null} = input
  require(nullOr(budget, isObject), 'template')
  if (action === 'luma.ask') {
    const {text, references = [], machine = 'mac'} = input.input
    words(text, 'template')
    require(Array.isArray(references) && typeof machine === 'string' && nullOr(pin, isObject), 'template')
    return {template: {action, input: {text, references, machine}, pin, budget}, automation: null}
  }
  require(action === 'automations.run', 'template')
  const {automation: id, revision, input: given = []} = input.input
  require(Array.isArray(given) && given.length <= 16 && given.every(runInput), 'template')
  const {row, automation} = pinned(view, account, id, revision, 'template')
  return {template: {action, input: {automation: id, revision: row.revision, input: given}, budget}, automation}
}

const nameOf = name => {
  require(typeof name === 'string' && name.trim() && name.length <= 60 && !/\p{C}/u.test(name), 'name')
  return name.trim()
}

const missedOf = missed => require(missed === 'latest' || missed === 'skip', 'missed') && missed

function createSchedule(view, args) {
  const {account, input, requester, at, newId, base} = args
  require(base === null, 'base', 'stale_revision')
  const name = nameOf(input.name)
  const timing = timingOf(input.timing, null, at)
  const {template, automation} = templateOf(view, account, input.template)
  const body = {
    requester: actor(requester),
    automation,
    timing,
    missed: missedOf(input.missed ?? 'latest'),
    overlap: 'skip',
    template,
    status: 'paused',
    reason: null,
    consent: null,
    reviewed: written(view, args),
    ceiling: null,
    exact: null,
    was: null,
    removed: null
  }
  return {row: made('schedule', newId('row'), args, name, body), was: null}
}

function editSchedule(view, args, was) {
  const {account, input, at} = args
  const old = was.body
  const timing = input.timing ? timingOf(input.timing, old.timing, at) : old.timing
  const named = input.template ? templateOf(view, account, input.template) : null
  const template = named?.template ?? old.template
  const automation = named ? named.automation : old.automation
  const body = {
    ...old,
    timing,
    template,
    automation,
    missed: missedOf(input.missed ?? old.missed),
    status: 'paused',
    reason: null,
    reviewed: carried(old, automation),
    exact: null
  }
  // Another person's change ends the yes to run: only the owner gives it again.
  if (args.unproven || consentSha({body}) !== consentSha(was)) body.consent = null
  const title = input.name === undefined ? was.title : nameOf(input.name)
  return {row: next(was, {title, body, author: args.requester.author, draftedBy: null}), was}
}

// A slot that the owner cancels, or takes back. It is a mark and no revision.
function cancel(was, {input, at}) {
  const {slot, op} = input
  const time = Date.parse(slot)
  require(Number.isFinite(time) && time > at && slotAfter(was.body.timing, time - 1) === iso(time), 'slot')
  const marks = before => {
    const now = before ?? emptyMarks()
    const others = now.cancelled.filter(other => Date.parse(other) !== time)
    return {...now, cancelled: op === 'skip' ? [...others, iso(time)].sort() : others}
  }
  return {row: was, was, marks}
}

// What was under way when the backup was taken is not run again.
const dropPending = at => before =>
  before?.pending
    ? {
        ...before,
        pending: null,
        history: [{...before.pending, at: iso(at), operation: null, what: 'missed', code: null}, ...before.history]
      }
    : before

// The code of today has judged these fields, so they are set as they are given.
function classicSchedule(view, args) {
  const {input, requester, at} = args
  const was = classicOne(view, 'schedules', input.schedule, 'schedule', args, b => b.template.action === 'classic')
  const {name, timing, template, status} = input
  require(template?.action === 'classic', 'template')
  const fields = {timing, template, status, reason: null, consent: null}
  const body = was
    ? {...was.body, ...fields}
    : {
        requester: actor(requester),
        automation: null,
        ...fields,
        missed: 'latest',
        overlap: 'skip',
        reviewed: written(view, args),
        ceiling: null,
        exact: null,
        was: null,
        removed: null
      }
  const row = was ? next(was, {title: name, body}) : made('schedule', input.schedule, args, name, body)
  const starts = status === 'active' && was?.body.status !== 'active'
  return {row, was, marks: starts ? before => ({...(before ?? emptyMarks()), from: iso(at)}) : null}
}

function changeSchedule(view, args) {
  const {input, at, offered = null} = args
  const {op} = input
  if (op === 'create') return createSchedule(view, args)
  if (op === 'classic') return classicSchedule(view, args)
  const was = present(view, 'schedules', input.schedule, 'schedule', args)
  const body = fields => ({row: next(was, {body: {...was.body, ...fields}}), was})
  if (op === 'edit') {
    // The command of a simple schedule stays: an edit changes its name and time alone.
    require(was.body.template.action !== 'classic' || input.template === undefined, 'op')
    return editSchedule(view, args, was)
  }
  if (op === 'remove') return removed(was)
  if (op === 'forget') return forgotten(was, args)
  if (op === 'skip' || op === 'unskip') return cancel(was, args)
  // The two of the keeper, which no row offers.
  if (op === 'hold') {
    require(holdWords.includes(input.reason), 'reason')
    return state(was, ['active'], {status: 'paused', reason: input.reason})
  }
  if (op === 'done') return state(was, ['active'], {status: 'done', reason: null})
  require(op === 'review', 'op')
  const review = reviewed(view, was, args)
  const back = was.body.status === 'paused' && was.body.reason === input.hold
  const row = {...was, body: {...was.body, reviewed: review}}
  const active = back && !allHolds(view, row, {now: at, offered}).includes('consent')
  return {
    ...body({reviewed: review, ...(active ? {status: 'active', reason: null} : {})}),
    marks: input.hold === 'restored' ? dropPending(at) : null
  }
}

function activate(view, args) {
  const {input, requester, at, offered} = args
  const was = present(view, 'schedules', input.schedule, 'schedule', args)
  if (!input.on) return {row: next(was, {body: {...was.body, status: 'paused', reason: null}}), was}
  // Consent is what this gives. Every other hold has a review of its own.
  const other = allHolds(view, was, {now: at}).some(word => word !== 'consent')
  require(!other, 'hold', 'stale_revision')
  const {template, timing} = was.body
  const fresh = was.body.status !== 'active'
  require(!fresh || slotAfter(timing, at) !== null, 'timing')
  /** @type {object | null} */
  let grant = null
  if (template.action !== 'classic') {
    if (!Array.isArray(offered)) throw new TypeError('An activation needs the actions that are offered.')
    grant = grantOf(view, template, offered)
  }
  const consent = {by: actor(requester), at, sha: consentSha(was), grant, today: null}
  const body = {...was.body, status: 'active', reason: null, consent, ceiling: null}
  const marks = fresh ? before => ({...(before ?? emptyMarks()), from: iso(at)}) : null
  return {row: next(was, {body}), was, marks}
}

// ---------------------------------------------------------------- goals
const isCount = value => Number.isSafeInteger(value) && value >= 0

// The fields of a goal that the owner gives. One that is left out stays as it was.
function goalFields(view, {account, input, at}, old) {
  const pick = (name, test) => {
    const value = input[name] === undefined ? old[name] : input[name]
    require(test(value), name)
    return value
  }
  const id = input.automation === undefined ? (old.automation?.id ?? null) : input.automation
  return {
    brief: words(input.brief ?? old.brief, 'brief'),
    evidence: pick('evidence', v => nullOr(v, text => typeof text === 'string' && text.length <= 700)),
    references: pick('references', Array.isArray),
    machine: pick('machine', v => typeof v === 'string' && v.length > 0),
    pin: pick('pin', v => nullOr(v, isObject)),
    budget: pick('budget', v =>
      nullOr(v, b => isObject(b) && [b.calls, b.input, b.output].every(limit => limit === null || isCount(limit)))
    ),
    deadline: pick('deadline', v => nullOr(v, time => Number.isFinite(time) && (time > at || time === old.deadline))),
    automation:
      input.automation === undefined || id === null
        ? id === null
          ? null
          : old.automation
        : pinned(view, account, id, null, 'automation').automation
  }
}

// The statuses that each op may leave.
const from = {
  edit: ['planned', 'active', 'stopped'],
  review: ['planned', 'active', 'stopped'],
  stop: ['active'],
  accept: ['active', 'stopped'],
  cancel: ['planned', 'active', 'stopped'],
  start: ['planned'],
  resume: ['active', 'stopped']
}
const becomes = {stop: 'stopped', accept: 'accepted', cancel: 'cancelled', start: 'active', resume: 'active'}
// A blocked run with no reason is a paused run, and a run goes on until it is final.
const underWay = (view, id) =>
  view.runsAbout('goal', id).some(at => {
    const run = view.run(at)
    return !!run && (['running', 'waiting'].includes(run.state) || (run.state === 'blocked' && !run.reason))
  })

function classicGoal(view, args) {
  const {input, requester, newId} = args
  const was = classicOne(view, 'goals', input.goal, 'goal', args, b => b.classic !== null)
  const {brief, status, classic} = input
  require(isObject(classic), 'classic')
  const chat = classic.chatId ?? was?.body.chat ?? newId('chat')
  const fields = {brief, status, classic, chat, reason: null}
  const body = was
    ? {...was.body, ...fields}
    : {
        requester: actor(requester),
        automation: null,
        ...fields,
        evidence: null,
        references: [],
        machine: 'mac',
        pin: null,
        budget: null,
        deadline: null,
        attempt: 1,
        reviewed: written(view, args),
        was: null,
        removed: null
      }
  const title = titled(brief)
  return {row: was ? next(was, {title, body}) : made('goal', input.goal, args, title, body), was}
}

function changeGoal(view, args) {
  const {input, requester, newId, base, at} = args
  const {op} = input
  if (op === 'create') {
    require(base === null, 'base', 'stale_revision')
    const empty = {evidence: null, references: [], machine: 'mac', pin: null, budget: null, deadline: null}
    const fields = goalFields(view, args, {...empty, automation: null})
    const body = {
      requester: actor(requester),
      ...fields,
      chat: newId('chat'),
      attempt: 1,
      status: 'planned',
      reason: null,
      reviewed: written(view, args),
      classic: null,
      was: null,
      removed: null
    }
    return {row: made('goal', newId('row'), args, titled(fields.brief), body), was: null}
  }
  if (op === 'classic') return classicGoal(view, args)
  const was = present(view, 'goals', input.goal, 'goal', args)
  if (op === 'remove') return removed(was)
  if (op === 'forget') return forgotten(was, args)
  require(op !== 'edit' || was.body.classic === null, 'op')
  require(Object.hasOwn(from, op) && from[op].includes(was.body.status), 'op')
  if (op === 'review') return {row: next(was, {body: {...was.body, reviewed: reviewed(view, was, args)}}), was}
  if (op === 'edit') {
    const fields = goalFields(view, args, was.body)
    const body = {...was.body, ...fields, reviewed: carried(was.body, fields.automation)}
    // Another person's change stops a running goal until the owner starts it.
    if (args.unproven && body.status === 'active') Object.assign(body, {status: 'stopped', reason: null})
    return {row: next(was, {title: titled(fields.brief), body, author: requester.author, draftedBy: null}), was}
  }
  // A second attempt never stands beside a run of the one before, and none is accepted while it goes on.
  require(!['resume', 'accept'].includes(op) || !underWay(view, was.id), 'goal', 'limit_reached')
  const starts = op === 'start' || op === 'resume'
  require(!starts || firstHold(view, was, {now: at}) === null, 'hold', 'stale_revision')
  const attempt = was.body.attempt + (op === 'resume' ? 1 : 0)
  return state(was, from[op], {status: becomes[op], reason: null, attempt})
}

// ---------------------------------------------------------------- the marks of a schedule
// -> the change of the row of texts that holds them, or null where nothing changed. change(MARKS|null) -> MARKS. The
// history holds 12, newest first.
export function marksChange(view, {account, schedule, change}) {
  const id = 'timing_' + schedule
  const before = view.text(id)?.text ?? null
  const next = change(before === null ? null : JSON.parse(before))
  const text = next === null ? null : JSON.stringify({...next, history: next.history.slice(0, 12)})
  if (text === before) return null
  const value =
    text === null
      ? null
      : {
          id,
          author: {kind: 'owner', id: account, label: 'none'},
          text,
          bytes: Buffer.byteLength(text),
          sha: textSha(text),
          span: null
        }
  return {table: 'texts', id, value}
}

// ---------------------------------------------------------------- the one door
// The switch of one workflow, Luma may use this by itself: a mark of the row, which leaves its revision.
function choose(view, args) {
  const {input} = args
  const was = present(view, 'automations', input.automation, 'automation', args)
  require(was, 'automation', 'not_found')
  return {row: {...was, byItself: input.on}, was}
}

const actions = {
  'workflows.choose': choose,
  'workflows.save': saveWorkflow,
  'workflows.activate': activate,
  'schedules.change': changeSchedule,
  'goals.change': changeGoal
}

// -> {ok:true, row, was, marks} | {ok:false, code, at}. marks is null, or the change of the marks of the schedule,
// (MARKS|null) -> MARKS, which the caller writes in the same append as the row.
export function command(view, args) {
  try {
    const run = actions[args.action]
    require(run, 'action')
    return {ok: true, marks: null, ...run(view, args)}
  } catch (error) {
    if (error instanceof Refusal) return {ok: false, code: error.code, at: error.at}
    throw error
  }
}
