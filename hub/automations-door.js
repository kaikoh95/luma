// @ts-check
// Contract 5.18, 7: the entries of workflows, goals and schedules at the door of Contract 5.1, and the keeper that
// starts with the host and ends with it. The reads ask the view alone. The two entries that start a run go through
// host.contract, so the gate judges each start, and nothing here writes a row.
import {Temporal} from '@js-temporal/polyfill'
import {emptyMarks, holdOf} from './automation-rows.js'
import {realClock} from './engine-clock.js'
import {limits, refusal} from './engine-contract.js'
import {bodyAt} from './engine-products.js'
import {startGoal, stateOf} from './goal-runs.js'
import {flowsOf} from './beam-flows.js'
import {createKeeper, removedOf} from './schedule-keeper.js'
import {homeOf} from './universe-home.js'
import {askedUniverse, isAway, ownsUniverses, takes, toldWith} from './universe-lists.js'
import {nextOf, slots} from './schedule-times.js'

const PAGE = 25,
  MOST = 50,
  RUNS = 10
// What a reply shows of a report that is over its bound, and what all replies of one answer may hold whole, so that
// the answer fits a sealed box of the relay (Contract 5.1).
const PART = 8000,
  WHOLE = 400_000
const cadences = ['once', 'interval', 'daily', 'weekdays', 'weekly']
// Where the row of each kind of item stands.
const tables = {
  note: 'notes',
  draft: 'drafts',
  media: 'media',
  automation: 'automations',
  schedule: 'schedules',
  goal: 'goals',
  chat: 'chats',
  file: 'files'
}

/** @param {string} code */
const refused = (code, status = 400) => Object.assign(Error(code), {code, status})
const invalid = () => refused('invalid_input')
const missing = () => refused('not_found', 404)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isId = value => typeof value === 'string' && value.length > 0 && value.length <= 128
const live = row => !!row && row.status !== 'deleted'
const millis = at => new Date(at).getTime()
const byTitle = (a, b) => a.title.localeCompare(b.title, 'en') || (a.id < b.id ? -1 : 1)
const cut = (text, most) => (text.length <= most ? text : text.slice(0, most).replace(/[\ud800-\udbff]$/, ''))

// Exactly these fields. One whose name ends in '?' may be left out.
function fields(input, names) {
  if (!isObject(input)) throw invalid()
  const known = names.map(name => name.replace('?', ''))
  if (Object.keys(input).some(name => !known.includes(name))) throw invalid()
  if (names.some(name => !name.endsWith('?') && input[name] === undefined)) throw invalid()
  return input
}

// The owner's two surfaces alone: the app as the coordinator, the portal as the web. members: a member reads the
// entry too, and sees the rows of the own account (Contract 6.5).
/** @param {(call: any) => unknown} run */
const owned =
  (run, members = false) =>
  async call => {
    const {kind, account} = call.requester ?? {}
    const may = account?.standing === 'owner' || (members && account?.standing === 'member')
    if (!['coordinator', 'web'].includes(kind) || !may) throw refused('not_owner', 403)
    return run(call)
  }
/** @param {(call: any) => unknown} run */
const reading = (run, members = false) =>
  Object.freeze({read: true, long: false, through: null, lane: () => null, run: owned(run, members)})
/** @param {(input: any) => string} lane @param {(call: any) => unknown} run */
const starting = (lane, run) => Object.freeze({read: false, long: false, through: 'contract', lane, run: owned(run)})

// Whether this surface reads the row: the rule of notes for what is held back from the portal, then isolation, with
// this machine as the one reader. A tombstone that is kept for a removed device is judged as the row that it was.
function sees({view, host, channel, requester}, row) {
  // Account first: isolation refuses a row of any other account, a member's to the owner and the other way round.
  if (!row) return false
  if (channel.via === 'portal' && row.withheld !== false) return false
  const judged = row.status === 'deleted' ? {...row, status: 'known'} : row
  return host.parts.isolation.mayRead(view, requester, judged, [host.machine]) === true
}

function page(found, {cursor, limit = PAGE}, shape) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MOST) throw invalid()
  let from = 0
  if (cursor !== undefined) {
    const form = typeof cursor === 'string' ? /^p1\.(\d{1,9})$/.exec(cursor) : null
    if (!form) throw invalid()
    from = Number(form[1])
  }
  const to = from + limit
  return {items: found.slice(from, to).map(shape), next: to < found.length ? 'p1.' + to : null, total: found.length}
}

// What every row is told with.
// holdOf says nothing of its type, so hold is taken as it comes.
/** @param {any} row @param {any} [hold] @param {string | null} [next] */
const head = (row, hold = null, next = null) => ({
  id: row.id,
  kind: row.kind,
  title: row.title,
  author: row.author,
  draftedBy: row.draftedBy,
  revision: row.revision,
  withheld: row.withheld !== false,
  hold,
  next
})

const marksOf = (view, id) => {
  const row = view.text('timing_' + id)
  return row ? JSON.parse(row.text) : emptyMarks()
}

const offeredOf = host => host.parts.registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)

// The runs of a workflow that somebody started, oldest first.
function runsOf(view, id) {
  return view
    .recent(null, 0)
    .filter(op => op.action === 'automations.run' && op.target?.id === id)
    .map(op => ({op, run: view.run(op.run)}))
    .filter(({op, run}) => run?.kind === 'workflow' && run.operation === op.operation)
    .map(({op, run}) => ({
      operation: op.operation,
      run: run.id,
      revision: run.automation?.revision ?? null,
      state: run.state,
      reason: run.reason,
      chat: run.chat,
      about: run.about ?? null,
      draftedBy: run.draftedBy ?? null,
      at: op.at ?? null
    }))
}

// What the owner is told of the Universe of a row. away: it names one that is not there, so it does not start.
const homeTold = ({view, requester}, row) => ({
  ...toldWith(view, requester, row),
  ...(ownsUniverses(requester) && isAway(view, homeOf(view, row)) && {away: true})
})

// The operation of a run about a schedule that waits on a card, for the owner: the page shows such a schedule
// whichever Universe is chosen.
function waitsOf({view, requester}, row) {
  if (!ownsUniverses(requester)) return null
  for (const id of view.runsAbout('schedule', row.id)) if (view.waiting({run: id}).length) return view.run(id).operation
  return null
}

// The chat of the run of an operation, of the asker's own account alone: whoever shows a run takes its chat from it
// (Contract 5.18).
function chatOfRun(view, requester, operation) {
  const op = operation ? view.operation(operation) : null
  const run = op ? view.run(op.run) : null
  return run?.requester.account === requester.account.id ? (run.chat ?? null) : null
}

// ---------------------------------------------------------------- the result of one run, step by step
// Whole while it is within the bound of a report and the answer has room, else its beginning and where the rest is.
function replyOf(run, text, room) {
  if (!text || text.text === null) return {left: 'not_found'}
  const whole = Buffer.byteLength(text.text) <= limits.reportBytes && text.text.length <= room.left
  const shown = whole ? text.text : cut(text.text, Math.min(PART, room.left))
  room.left -= shown.length
  return {
    author: text.author,
    text: shown,
    length: text.text.length,
    rest: whole ? null : {chat: run.chat, text: text.id, from: shown.length}
  }
}

function stepsOf(call, run) {
  const {view, host} = call
  const sealed = JSON.parse(view.text(run.automation.steps).text)
  const rows = new Map(view.steps(run.id).map(row => [row.index, row]))
  const receipts = view.receipts(run.id)
  const launches = run.launches.map(key => view.launch(key))
  const answers = run.handoffs.map(key => view.handoff(key))
  // What the run read binds what it made: outside those machines nothing of a result is told.
  const kept = run.restrictedTo !== 'none' && !run.restrictedTo.includes(host.machine)
  const room = {left: WHOLE}

  const said = (index, row) => {
    if (row.action === 'person.step') {
      const given = answers.findLast(one => one.step === index && one.state === 'answered' && one.text)
      return given ? view.text(given.text) : null
    }
    return row.receipt?.evidence?.kind === 'report' ? view.text(row.receipt.evidence.ref) : null
  }
  const made = index => [
    ...receipts
      .filter(one => one.step === index && one.outcome === 'done' && one.revision !== null)
      .filter(one => Object.hasOwn(tables, one.target.kind))
      .map(one => {
        const {kind} = one.target
        const row = view.row(tables[kind], one.evidence?.ref ?? one.target.id)
        if (!live(row)) return {kind, left: 'not_found'}
        if (kept || !sees(call, row)) return {kind, left: 'restricted'}
        return {kind, id: row.id, revision: one.revision, title: row.title}
      }),
    ...launches
      .filter(one => one.step === index)
      .flatMap(one =>
        (one.settled?.files ?? []).map(file =>
          kept
            ? {kind: 'artefact', left: 'restricted'}
            : {kind: 'artefact', name: file.name, bytes: file.bytes, sha: file.sha, machine: one.launch.machine}
        )
      )
  ]

  // The steps of the definition in their order, then those that a call of a provider opened behind them.
  const behind = [...rows.keys()].filter(index => index >= sealed.length)
  return [...sealed.keys(), ...behind].map(index => {
    const row = rows.get(index) ?? null
    const step = sealed[index] ?? null
    const text = row ? said(index, row) : null
    return {
      index,
      title: step?.title ?? row.title,
      machine: row?.machine ?? step?.machine ?? null,
      provider: row?.provider ?? step?.provider ?? null,
      // A step that was not opened yet has no state.
      state: row?.state ?? null,
      reason: row?.reason ?? null,
      reply: !text ? null : kept ? {left: 'restricted'} : replyOf(run, text, room),
      items: row ? made(index) : [],
      operation: row?.operation ?? null
    }
  })
}

// ---------------------------------------------------------------- slots
// Where a change of the clock moves a slot: a wall time that is left out runs later, and one that comes twice runs
// at the first.
function clockChanges(timing, list) {
  if (!['daily', 'weekdays', 'weekly'].includes(timing.cadence)) return []
  const zoned = at => Temporal.Instant.from(at).toZonedDateTimeISO(timing.timeZone)
  const wall = zoned(timing.firstAt).toPlainTime()
  return list.flatMap(slot => {
    const at = zoned(slot)
    const shown = at.toPlainTime().toString({smallestUnit: 'minute'})
    if (!at.toPlainTime().equals(wall)) return [{slot, change: 'forward', wall: shown}]
    const plain = at.toPlainDateTime()
    const both = ['earlier', 'later'].map(
      disambiguation =>
        plain.toZonedDateTime(timing.timeZone, {disambiguation: /** @type {any} */ (disambiguation)}).epochMilliseconds
    )
    return both[0] === both[1] ? [] : [{slot, change: 'back', wall: shown}]
  })
}

/** @typedef {(view: any, automation: {automation: string, revision: number, digest: string}) => any} Drawn */

/** @param {{drawn?: Drawn | null, clock?: {now(): number}}} [options] drawn is the switch DRAWN (Contract 5.18, 9). */
export function createAutomationDoors({drawn = null, clock = realClock()} = {}) {
  const list = reading(call => {
    const {view, input} = call
    const {query = '', cursor, limit, universe: chosen} = fields(input, ['query?', 'cursor?', 'limit?', 'universe?'])
    const universe = askedUniverse(call.requester, chosen)
    const here = row => universe === null || takes(view, universe, homeOf(view, row))
    if (typeof query !== 'string' || query.length > 200) throw invalid()
    const words = query.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)
    const found = view
      .rows('automations')
      .filter(row => live(row) && sees(call, row) && here(row))
      .filter(row => words.every(word => row.title.normalize('NFKC').toLowerCase().includes(word)))
      .sort(byTitle)
    const listed = page(found, {cursor, limit}, row => ({
      ...head(row),
      ...homeTold(call, row),
      mode: row.body.mode,
      steps: row.body.nodes.filter(node => node.kind === 'step' || node.kind === 'human').length
    }))
    // What Luma proposes stands beside the list, on its first page: a draft that runs nowhere.
    const suggested = view
      .rows('drafts')
      .filter(row => row.body?.suggested && row.body.expires > clock.now() && sees(call, row) && here(row))
      .map(row => ({
        id: row.id,
        title: row.title,
        change: row.body.automation !== 'new',
        ...toldWith(view, call.requester, row)
      }))
    return cursor || query || !suggested.length ? listed : {...listed, suggested}
  })

  const read = reading(call => {
    const {view, products, input} = call
    const {automation, revision = null} = fields(input, ['automation', 'revision?'])
    const row = isId(automation) ? view.row('automations', automation) : null
    if (!live(row) || !sees(call, row)) throw missing()
    if (revision !== null && !Number.isSafeInteger(revision)) throw invalid()
    const now = revision === null || revision === row.revision
    const old = now ? row : bodyAt(view, {kind: 'automation', id: row.id, revision})
    if (!old) throw refused('stale_revision', 409)
    // The dry run is that of the revision that stands.
    const checked = now
      ? products.read(view, {action: 'automations.check', input: {automation}, allowed: () => true})
      : null
    return {
      row: {
        ...head({...row, revision: old.revision}),
        ...homeTold(call, row),
        body: old.body,
        byItself: row.byItself !== false
      },
      check: checked?.ok ? checked.data[0].value : null,
      runs: runsOf(view, row.id).slice(-RUNS)
    }
  })

  const run = reading(call => {
    const {view, channel, requester, input} = call
    const {operation} = fields(input, ['operation'])
    const op = isId(operation) ? view.operation(operation) : null
    const found = op ? view.run(op.run) : null
    if (found?.kind !== 'workflow' || !found.automation || found.requester.account !== requester.account.id)
      throw missing()
    // The runs of a deleted workflow stay. Those of one that this surface does not see are not there.
    const row = view.row('automations', found.automation.id)
    if (row && (live(row) ? !sees(call, row) : channel.via === 'portal' && row.withheld !== false)) throw missing()
    return {steps: stepsOf(call, found)}
  })

  // The rows of one of the two kinds, and with kept those of a removed device too.
  const rowsOf = (call, table) => {
    const names = ['cursor?', 'limit?', 'kept?', 'universe?']
    const {cursor, limit, kept = false, universe: chosen} = fields(call.input, names)
    if (typeof kept !== 'boolean') throw invalid()
    const universe = askedUniverse(call.requester, chosen)
    const found = call.view
      .rows(table)
      .filter(row => (live(row) || (kept && !!row.body.removed)) && sees(call, row))
      .filter(row => universe === null || takes(call.view, universe, homeOf(call.view, row)))
      .sort(byTitle)
    return {found, cursor, limit}
  }

  // The date of the backup beside the rows, so that a page can say from when a hold restored is.
  const restoredOf = view => {
    const set = view.setting('restored')
    return set ? {backupAt: set.backupAt} : null
  }

  const schedules = reading(call => {
    const {view, host, requester} = call
    const {found, cursor, limit} = rowsOf(call, 'schedules')
    const offered = offeredOf(host)
    const listed = page(found, {cursor, limit}, row => {
      const {grant, ...marks} = marksOf(view, row.id)
      const {consent} = row.body
      const waits = waitsOf(call, row)
      return {
        ...head(row, holdOf(view, row, {offered}), nextOf(row, marks)),
        ...homeTold(call, row),
        ...(waits && {waits}),
        // Nothing of a schedule whose Universe is deleted starts, so no next time is told.
        ...(isAway(view, homeOf(view, row)) && {next: null}),
        // What the schedule could use when the owner said yes is compared here, and is no part of the answer.
        body: {...row.body, consent: consent && {by: consent.by, at: consent.at}},
        marks: {
          ...marks,
          history: marks.history.map(line => ({...line, chat: chatOfRun(view, requester, line.operation)}))
        },
        kept: !live(row),
        removed: removedOf(view, row.body)
      }
    })
    return {...listed, restored: restoredOf(view)}
  }, true)

  // The recordings that Beam made. Luma can no longer replay them, and holds them to be read.
  const recordings = reading(({view, input}) => {
    fields(input, [])
    return {recordings: flowsOf(view).map(({id, name, url, steps}) => ({id, name, url, steps}))}
  })

  const goals = reading(call => {
    const {view, requester} = call
    const {found, cursor, limit} = rowsOf(call, 'goals')
    const listed = page(found, {cursor, limit}, row => {
      const state = stateOf(view, row)
      const attempts = state.attempts.map(one => ({...one, chat: chatOfRun(view, requester, one.operation)}))
      const shown = {...head(row, state.hold), ...homeTold(call, row), body: row.body}
      return {...shown, state: {...state, attempts}, kept: !live(row)}
    })
    return {...listed, restored: restoredOf(view)}
  }, true)

  const slotsOf = reading(({input}) => {
    const {timing, count = 10, after = clock.now()} = fields(input, ['timing', 'count?', 'after?'])
    const from = millis(after)
    if (
      !isObject(timing) ||
      !cadences.includes(timing.cadence) ||
      typeof timing.firstAt !== 'string' ||
      Number.isNaN(Date.parse(timing.firstAt)) ||
      typeof timing.timeZone !== 'string' ||
      (timing.cadence === 'interval' && !(Number.isSafeInteger(timing.minutes) && timing.minutes > 0)) ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > MOST ||
      Number.isNaN(from)
    )
      throw invalid()
    try {
      const found = slots(timing, from, count)
      return {slots: found, notes: clockChanges(timing, found)}
    } catch {
      // A zone that nobody knows.
      throw invalid()
    }
  })

  const goal = starting(
    input => 'goal:' + input.goal,
    ({host, channel, requester, input}) => {
      const {goal, op} = fields(input, ['goal', 'op'])
      if (!isId(goal) || !['start', 'resume'].includes(op)) throw invalid()
      return startGoal({host, channel, requester, goal, resume: op === 'resume', drawn, clock})
    }
  )

  // Run now: a start on the owner's own channel. It is no occurrence, so no mark moves, and the gate refuses it
  // beside an open run about the schedule and for a schedule with a hold.
  const now = starting(
    input => 'schedule:' + input.schedule,
    ({view, host, channel, requester, input, signal}) => {
      const {schedule, key} = fields(input, ['schedule', 'key'])
      if (!isId(schedule) || !isId(key)) throw invalid()
      const row = view.row('schedules', schedule)
      if (!live(row) || row.account !== requester.account.id) return refusal('not_found')
      const {template, automation} = row.body
      // A classic one is run from its page of today.
      if (template.action === 'classic') return refusal('unsupported')
      if (removedOf(view, row.body) || isAway(view, homeOf(view, row))) return refusal('unsupported')
      if (template.action === 'automations.run' && view.row('automations', automation.id)?.body.mode === 'drawn') {
        const {id, revision, digest} = automation
        const may = drawn ? drawn(view, {automation: id, revision, digest}) : {ok: false, code: 'unsupported'}
        if (!may.ok) return refusal(may.code)
      }
      return host.contract.start({
        channel,
        requester,
        signal,
        input: {
          action: template.action,
          input: template.input,
          key,
          about: {kind: 'schedule', id: row.id},
          wait: 0,
          review: false,
          tell: 'chat'
        }
      })
    }
  )

  return Object.freeze({
    'workflows.list': list,
    'workflows.read': read,
    'workflows.run': run,
    'workflows.schedules': schedules,
    'workflows.goals': goals,
    'workflows.recordings': recordings,
    'workflows.slots': slotsOf,
    'workflows.goal': goal,
    'workflows.now': now
  })
}

export const automationDoors = createAutomationDoors()

/**
 * The keeper beside the host. Classic slots go the way of today's clients, which stands in hub.adapters only after
 * attach, so it is read at each use.
 * @param {{host: any, made: any, drawn?: Drawn | null, clock?: any}} options
 * @returns {Promise<{close(): void}>}
 */
export async function automationsAttach({host, made, drawn = null, clock = realClock()}) {
  const hub = made?.hub
  if (!host || !hub) throw new Error('invalid_input')
  const today = () => {
    const way = hub.adapters?.workflows
    return way ? {open: id => way.open(hub, id), launch: job => way.launch(hub, job)} : null
  }
  const keeper = createKeeper({host, clock, today, drawn})
  return {close: () => keeper.close()}
}
