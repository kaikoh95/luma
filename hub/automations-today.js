// @ts-check
// Contract 5.18, 8: today's clients over the rows of saved workflows, goals and schedules. The hub asks this ADAPTER
// as hub.adapters.workflows. Today's code reads rows of today from it and hands whole rows back, and each of them
// becomes one change of the new row through workspace.keep. The three lists of luma.json are never written.
import {createHash, randomBytes} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {emptyMarks} from './automation-rows.js'
import {launch, open} from './automations-classic.js'
import {baseId} from './coordinator.js'
import {notesRefused, Problem} from './core.js'
import {requester as stamped} from './engine-contract.js'
import {canonical, newId as identityId} from './engine-identity.js'
import {todayOfGoal, todayOfSchedule, todayOfWorkflow} from './import-automations.js'
import {inApp} from './local-work.js'
import {runDescription} from './run-history.js'
import {Schedules} from './schedules.js'
import {createWorkspace} from './workspace.js'

const kinds = ['goals', 'schedules', 'workflows']
const tables = {goals: 'goals', schedules: 'schedules', workflows: 'automations'}
const lists = {goals: 'goalIds', schedules: 'scheduleIds', workflows: 'workflowIds'}
const kindOf = {automation: 'workflows', goal: 'goals', schedule: 'schedules'}
// The status of a goal for each state of today, as the import reads it (hub/import-automations.js).
const statuses = {planned: 'planned', active: 'active', review: 'active', complete: 'accepted', cancelled: 'cancelled'}
const statusOf = state => statuses[state] ?? 'stopped'
// The usual op that brings an imported goal of mode agent to a status.
const opFor = {stopped: 'stop', accepted: 'accept', cancelled: 'cancel'}
const statuses409 = {invalid_input: 400, not_found: 404}

const plain = value => JSON.parse(JSON.stringify(value ?? null))
const same = (a, b) => isDeepStrictEqual(plain(a), plain(b))
const frozen = value => {
  if (value && typeof value === 'object') Object.values(value).forEach(frozen)
  return Object.freeze(value)
}

// A refusal of the rows as the hub answers it: it takes the status of a Problem alone.
function refusedBy(code) {
  if (code === 'coordinator_offline') return notesRefused()
  const problem = new Problem(statuses409[code] ?? 409, 'The change could not be saved. Try again.')
  return Object.assign(problem, {code})
}
const answered = async run => {
  try {
    return await run()
  } catch (error) {
    if (error instanceof Problem) throw error
    if (typeof error?.message === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(error.message))
      throw refusedBy(error.code ?? error.message)
    throw error
  }
}

const offline = () => {
  const refused = () => Promise.reject(notesRefused())
  return Object.freeze({
    offline: true,
    handle: refused,
    handles,
    rows: () => Object.freeze([]),
    put: refused,
    forget: refused,
    launch: refused,
    open: () => false,
    written: () => null,
    localWork: async () => {}
  })
}

/** @param {any} data */
const handles = data => data?.kind === 'goals' || data?.kind === 'schedules'

/** @param {{host: any, clock?: {now(): number}}} given */
export function automationsToday({host, clock = {now: Date.now}}) {
  if (!host) return offline()
  const {account: ownerAccount, workspace, record} = host.inside
  /** @type {any} */
  const view = host.view
  const newId = prefix => identityId(prefix, randomBytes)
  // As hub/cutover.js makes it for a hub that has no Constellation of its own.
  const constellation = createHash('sha256')
    .update(canonical(['luma.constellation.v1', workspace]))
    .digest('hex')
    .slice(0, 32)
  const offered = () => host.parts.registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)

  // ---------------------------------------------------------------- who writes
  // A member keeps rows of their own, as with notes.
  const members = new Map()
  function space(of) {
    if (of === ownerAccount) return host.workspace
    let own = members.get(of)
    if (!own) {
      own = createWorkspace({
        journal: host.parts.journal,
        clock,
        newId,
        workspace,
        account: of,
        keys: record.keys,
        member: true
      })
      members.set(of, own)
    }
    return own
  }

  const accountOf = (hub, self) => {
    const {id} = hub.identity(self)
    return id === 'owner' ? ownerAccount : id
  }

  // The device of today that a row belongs to stands in its requester, so that a client finds its own rows again.
  const who = (of, device) => {
    const standing = of === ownerAccount ? 'owner' : 'member'
    return stamped({
      kind: device === baseId ? 'coordinator' : 'device',
      id: device === baseId ? host.machine : device,
      account: {id: of, standing},
      constellation,
      workspace,
      machine: host.machine,
      grant: 'none',
      origin: 'none',
      author: {kind: standing, id: of, label: 'none'}
    })
  }
  const madeBy = row => (row.body.requester?.kind === 'device' ? row.body.requester.id : undefined)

  // ---------------------------------------------------------------- the rows of today
  const live = kind => view.rows(tables[kind]).filter(row => row.status !== 'deleted' && row.workspace === workspace)
  const marksOf = id => JSON.parse(view.text('timing_' + id)?.text ?? 'null')

  // Today's lists have the newest first. A row made in v1 is new, and the imported ones keep the order they had.
  const newestFirst = (kind, found) => {
    if (kind === 'goals') return found
    const isNew = row => row.body.was === null
    return [...found.filter(isNew).reverse(), ...found.filter(row => !isNew(row))]
  }

  function project(kind, row, goals) {
    if (kind === 'workflows') return todayOfWorkflow(row)
    const owner = madeBy(row)
    if (kind === 'goals') return todayOfGoal(row, {owner})
    const today = todayOfSchedule(row, marksOf(row.id), {owner})
    if (row.body.template.action !== 'classic') return today
    // The result of a run is what its goal says now, as today's tick writes it.
    today.history = today.history.map(entry => {
      const goal = goals.get(entry.id)
      return goal ? {...entry, result: runDescription(goal)} : entry
    })
    if (today.history.length) today.lastResult = today.history[0].result
    return today
  }

  const goalsOf = found => {
    const made = found.map(row => project('goals', row))
    // Stable, so goals of one moment keep the order of the rows, newest first.
    return made.reverse().sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
  }

  /**
   * @param {any} hub
   * @param {'goals' | 'schedules' | 'workflows'} kind
   * @param {string | null} [self] the sender of a request, or null where nobody asks
   */
  function rows(hub, kind, self = null) {
    let found = live(kind)
    if (self !== null) {
      const of = accountOf(hub, self)
      found = found.filter(row => row.account === of)
      // What the owner holds back is for no device of the portal, also before the list names it.
      if (!inApp(hub, self)) found = found.filter(row => !row.withheld)
    }
    if (kind === 'goals') return frozen(goalsOf(found))
    const goals = new Map(kind === 'schedules' ? goalsOf(live('goals')).map(goal => [goal.id, goal]) : [])
    return frozen(newestFirst(kind, found).map(row => project(kind, row, goals)))
  }

  // ---------------------------------------------------------------- one change of a row
  async function keep(of, device, action, input, base, more = {}) {
    const answer = await space(of).keep({
      account: of,
      self: device,
      command: {
        operation: newId('op_'),
        requester: who(of, device),
        account: of,
        action,
        input,
        base,
        at: clock.now(),
        ...more
      }
    })
    if (!answer.ok) throw refusedBy(answer.code)
    return answer
  }

  const timingOf = row => ({
    cadence: row.cadence,
    firstAt: row.firstAt,
    timeZone: row.timeZone,
    minutes: row.cadence === 'interval' ? row.minutes : null
  })
  const classicFields = row => ({
    name: row.name,
    timing: timingOf(row),
    template: {action: 'classic', today: row.template},
    status: row.status === 'finished' ? 'done' : row.status
  })
  const askOf = row => ({
    action: 'luma.ask',
    input: {text: row.template.brief, references: row.template.references ?? [], machine: row.template.target ?? baseId}
  })

  // Today's form has the words, the references and the machine of an ask, and nothing else of a template. What it
  // does not know stays as the row holds it: the pin, the budget, and each of the three that the edit left alone. A
  // schedule that runs a workflow has none of the three, so a change of them is refused and never takes its place.
  function templateEdit(id, row, was) {
    const now = askOf(row),
      before = askOf(was)
    if (same(now, before)) return {}
    const stored = view.row('schedules', id)?.body.template
    if (!stored) return {template: now}
    if (stored.action !== 'luma.ask') throw refusedBy('invalid_input')
    const input = {...stored.input}
    for (const name of Object.keys(now.input))
      if (!same(now.input[name], before.input[name])) input[name] = now.input[name]
    return {template: {...stored, input}}
  }

  async function putSchedule(of, device, row, was, more) {
    const id = row.id
    const revision = () => view.row('schedules', id)?.revision ?? null
    const change = (action, input) => keep(of, device, action, {schedule: id, ...input}, revision(), more)
    if (row.template?.mode !== 'agent') {
      if (!was || !same(classicFields(row), classicFields(was)))
        await change('schedules.change', {op: 'classic', ...classicFields(row)})
    } else if (!was) {
      await keep(
        of,
        device,
        'schedules.change',
        {op: 'create', name: row.name, timing: timingOf(row), template: askOf(row)},
        null,
        {
          ...more,
          newId: () => id
        }
      )
      if (row.status === 'active') await change('workflows.activate', {on: true})
    } else {
      const edit = {
        ...(row.name === was.name ? {} : {name: row.name}),
        ...(same(timingOf(row), timingOf(was)) ? {} : {timing: timingOf(row)}),
        ...templateEdit(id, row, was)
      }
      const edited = Object.keys(edit).length > 0
      // An edit leaves the schedule paused, and a resume is the owner's yes.
      if (edited) await change('schedules.change', {op: 'edit', ...edit})
      if (row.status === 'active' && (edited || was.status !== 'active')) await change('workflows.activate', {on: true})
      else if (row.status === 'paused' && was.status === 'active' && !edited) {
        if (row.needsConsent && !was.needsConsent) await change('schedules.change', {op: 'hold', reason: 'consent'})
        else await change('workflows.activate', {on: false})
      }
    }
    if (row.skippedSlot && row.skippedSlot !== was?.skippedSlot)
      await change('schedules.change', {op: 'skip', slot: row.skippedSlot})
    // A run that today's code started by hand is a line of the history, and no slot.
    const known = new Set((was?.history ?? []).map(entry => entry.id))
    const runs = (row.history ?? []).filter(entry => !known.has(entry.id))
    if (runs.length)
      await space(of).marks({
        schedule: id,
        change: before => {
          const marks = before ?? emptyMarks()
          const lines = runs.map(entry => ({
            occurrence: entry.id,
            slot: entry.scheduledAt ?? entry.at,
            at: entry.at,
            operation: null,
            what: 'ran',
            code: null
          }))
          return {...marks, history: [...lines, ...marks.history]}
        }
      })
  }

  async function putGoal(of, device, row, more) {
    const stored = view.row('goals', row.id)
    const status = statusOf(row.state)
    // Every goal that today's code puts is classic: today's goal whole, and it runs on today's jobs and sessions.
    if (!stored || stored.body.classic !== null)
      return keep(
        of,
        device,
        'goals.change',
        {goal: row.id, op: 'classic', brief: row.brief, status, classic: row},
        stored?.revision ?? null,
        more
      )
    // An imported goal of mode agent takes the usual ops, for its status alone.
    if (stored.body.status === status) return
    const op = opFor[status] ?? (stored.body.status === 'planned' ? 'start' : 'resume')
    return keep(of, device, 'goals.change', {goal: row.id, op}, stored.revision, more)
  }

  function putWorkflow(of, row, was, more) {
    const stored = was && view.row('automations', was.id)
    const input = {
      ...(was ? {automation: was.id} : {}),
      name: row.name,
      prompt: row.prompt,
      ...(row.graph ? {drawn: row.graph} : {})
    }
    return keep(of, baseId, 'workflows.save', input, stored?.revision ?? null, {...more, newId: () => row.id})
  }

  /**
   * @param {any} hub
   * @param {'goals' | 'schedules' | 'workflows'} kind
   * @param {any} row the row of today as it shall stand, or null to take it away
   * @param {any} was the row as it was read, or null for a new one
   */
  function put(hub, kind, row, was, self = null) {
    return answered(async () => {
      const id = (row ?? was).id
      const stored = view.row(tables[kind], id)
      const device = kind === 'workflows' ? baseId : ((row ?? was).owner ?? baseId)
      const of = stored?.account ?? (kind === 'workflows' ? ownerAccount : accountOf(hub, device))
      // Today's code has put the ID into the list of what the owner holds back before it hands the row over.
      const withheld = !!hub.data.cloud?.localWork?.[lists[kind]]?.includes(id)
      // A workflow keeps that a paired device which is not proven own saved it.
      const unproven = kind === 'workflows' && self !== null && self !== baseId && hub.ownDevice?.(self) !== true
      const more = {withheld, offered: offered(), ...(unproven && {unproven})}
      if (!row) {
        const input =
          kind === 'workflows'
            ? {automation: id, remove: true}
            : {[kind === 'goals' ? 'goal' : 'schedule']: id, op: 'remove'}
        await keep(
          of,
          device,
          kind === 'workflows' ? 'workflows.save' : kind + '.change',
          input,
          stored?.revision ?? null,
          more
        )
      } else if (kind === 'workflows') await putWorkflow(of, row, was, more)
      else if (kind === 'goals') await putGoal(of, device, row, more)
      else await putSchedule(of, device, row, was, more)
    })
  }

  // ---------------------------------------------------------------- a removed device, a removed member
  let forgetting = Promise.resolve()
  async function forgotten(hub, id) {
    const theirs = ['goals', 'schedules'].flatMap(kind =>
      live(kind)
        .filter(row => project(kind, row, new Map()).owner === id)
        .map(row => ({kind, row}))
    )
    if (!theirs.length) {
      // A member: the rows go, with their timing texts.
      if (id !== ownerAccount && id !== baseId) await host.workspace.forget(id)
      members.delete(id)
      return
    }
    // A device: tombstones that keep body and marks. No client of today sees them, and nothing starts them.
    for (const {kind, row} of theirs) {
      const input = {[kind === 'goals' ? 'goal' : 'schedule']: row.id, op: 'forget', device: id}
      try {
        await keep(row.account, baseId, kind + '.change', input, row.revision)
      } catch (error) {
        // The row went meanwhile, with its member.
        if (error.code !== 'not_found') throw error
      }
    }
  }
  /** @param {any} hub @param {string} id a device, or the account of a member */
  function forget(hub, id) {
    const turn = forgetting.then(() => answered(() => forgotten(hub, id)))
    forgetting = turn.catch(() => {})
    return turn
  }

  // ---------------------------------------------------------------- local work
  // What the page by its door or a run of the engine wrote after n: they know no sign-in. Of goals and schedules only
  // those that today's inventory holds back: the owner's own on this Mac, and no run of a schedule.
  function written(n) {
    const edits = view.rows('edits').filter(row => row.account === ownerAccount && row.workspace === workspace)
    const found = {
      n: edits.reduce((most, row) => Math.max(most, row.n), 0),
      workflowIds: [],
      goalIds: [],
      scheduleIds: []
    }
    for (const edit of n === null ? [] : edits) {
      const kind = kindOf[edit.kind]
      if (!kind || edit.n <= n || edit.outcome !== 'applied') continue
      const row = view.row(tables[kind], edit.item)
      if (!row || row.status === 'deleted') continue
      const today = project(kind, row, new Map())
      if (kind !== 'workflows' && ((today.owner ?? baseId) !== baseId || today.scheduleId)) continue
      if (!found[lists[kind]].includes(row.id)) found[lists[kind]].push(row.id)
    }
    return found
  }

  // The field withheld of a row follows the three lists of what the owner holds back. seen is what was applied last.
  /** @type {Set<string> | null} */
  let seen = null
  let applying = Promise.resolve()
  async function apply(hub) {
    const work = hub.data.cloud?.localWork
    const list = new Set(kinds.flatMap(kind => work?.[lists[kind]] ?? []))
    const own = kinds.flatMap(kind =>
      live(kind)
        .filter(row => row.account === ownerAccount)
        .map(row => ({kind, row}))
    )
    let held, free
    const before = seen
    if (!before) {
      // The first one of a start compares all. A row that the lists lack is listed: a crash hides and never shows.
      const missing = hub.data.cloud ? own.filter(({row}) => row.withheld && !list.has(row.id)) : []
      if (missing.length) {
        const next = {chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: [], ...work, reviewed: false}
        for (const {kind, row} of missing) {
          next[lists[kind]] = [...next[lists[kind]], row.id]
          list.add(row.id)
        }
        hub.data.cloud.localWork = next
        hub.save()
      }
      held = own.filter(({row}) => !row.withheld && list.has(row.id)).map(({row}) => row.id)
      free = []
    } else {
      held = [...list].filter(id => !before.has(id))
      free = [...before].filter(id => !list.has(id))
    }
    if (held.length || free.length) await host.workspace.withhold({account: ownerAccount, held, free})
    seen = list
  }
  /** @param {any} hub */
  function localWork(hub) {
    const turn = applying.then(() => answered(() => apply(hub)))
    applying = turn.catch(() => {})
    return turn
  }

  // ---------------------------------------------------------------- today's requests
  /** @param {any} hub @param {string} self @param {any} data {kind:'goals'|'schedules', ...the request of today} */
  async function handle(hub, self, data) {
    const {kind, ...input} = data
    if (kind === 'goals') return hub.goalRunner.handle(input, self)
    if (kind === 'schedules') return new Schedules(hub).handle(input, self)
    throw new Problem(400, 'Unknown request.')
  }

  return {
    offline: false,
    handle,
    handles,
    rows,
    put,
    forget,
    launch,
    open,
    written,
    localWork
  }
}
