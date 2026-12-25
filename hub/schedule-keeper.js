// @ts-check
// Contract 5.18, 5: the one clock that starts schedules. A due slot starts one run, whatever stops, moves or repeats,
// because the key of the start is the occurrence, which the schedule and the slot alone make. The marks say what is
// under way: pending before the start, and last with a line of history after it.
import {removedUse} from '../web/workflow-plan.js'
import {removedSteps} from './workflow-definition.js'
import {createHash} from 'node:crypto'
import {grantOf} from './automation-holds.js'
import {emptyMarks, holdOf} from './automation-rows.js'
import {canonical, sha} from './engine-identity.js'
import {due, occurrenceOf, slotAfter} from './schedule-times.js'
import {homeOf} from './universe-home.js'
import {isAway} from './universe-lists.js'

// Their file says nothing of the types of now and offered.
/** @type {any} */
const firstHold = holdOf

const STARTS = 4
const iso = at => new Date(at).toISOString()
const millis = at => new Date(at).getTime()

// -> the sentence of a schedule whose start uses what Luma no longer has, or null.
/** @param {any} view @param {any} body @returns {string | null} */
export function removedOf(view, {template, automation}) {
  // A goal's time and a row of another kind start no action.
  if (!template) return null
  if (template.action !== 'automations.run') return removedUse(JSON.stringify(template))
  const held = view.row('automations', automation.id)?.body
  return (held && removedSteps(held)?.say) || null
}
// NOT FINAL of Contract 5.18, 3.
const goesOn = run => !!run && (['running', 'waiting'].includes(run.state) || (run.state === 'blocked' && !run.reason))

/** @param {any} view @param {string} id */
const marksOf = (view, id) => {
  const row = view.text('timing_' + id)
  return row ? JSON.parse(row.text) : emptyMarks()
}

// What due gets: slots up to an activation never run, and neither do those up to a review that lifted a hold.
/** @param {any} row @param {any} marks */
function counted(row, marks) {
  const {reviewed} = row.body
  const times = [marks.last, marks.from, reviewed?.holds.length ? reviewed.at : null].filter(at => at != null)
  return {...marks, last: times.length ? iso(Math.max(...times.map(millis))) : null}
}

/**
 * @param {{host: any, clock: any, today?: () => any, drawn?: any, tick?: number}} options
 * @returns {{wake(): void, close(): void}}
 */
export function createKeeper({host, clock, today = () => null, drawn = null, tick = 1000}) {
  const {workspace} = host.inside
  // As hub/cutover.js makes it for a hub that has no Constellation of its own.
  const constellation = createHash('sha256')
    .update(canonical(['luma.constellation.v1', workspace]))
    .digest('hex')
    .slice(0, 32)
  let closed = false,
    again = false,
    granted = false
  /** @type {Promise<void> | null} */
  let running = null

  const offered = () => host.parts.registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)

  /** @param {any} row */
  function caller(row) {
    const channel = {
      via: 'schedule',
      handle: row.id,
      account: {id: row.account, standing: row.account === host.inside.account ? 'owner' : 'member'},
      constellation,
      workspace,
      machine: host.machine,
      deviceClass: 'hub',
      shares: 0,
      label: null,
      capability: null,
      peer: null,
      insideRun: null,
      proof: null
    }
    const stamped = host.stamp(channel)
    return stamped.ok ? {channel, requester: stamped.requester} : null
  }

  // One line of history for the slot, one for each slot that was missed before it, and nothing pending any more.
  /** @param {any} row @param {{occurrence: string, slot: string}} one @param {string} what @param {any} [more] */
  function settle(row, {occurrence, slot}, what, {operation = null, code = null, missed = []} = {}) {
    const at = iso(clock.now())
    const line = (occurrence, slot, what, operation, code) => ({occurrence, slot, at, operation, what, code})
    return host.workspace.marks({
      schedule: row.id,
      change: before => {
        const marks = before ?? emptyMarks()
        const known = new Set(marks.history.map(entry => entry.occurrence))
        const lines = [
          line(occurrence, slot, what, operation, code),
          ...[...missed]
            .sort((a, b) => millis(b) - millis(a))
            .map(slot => line(occurrenceOf(row.id, slot), slot, 'missed', null, null))
        ].filter(entry => !known.has(entry.occurrence))
        const last = marks.last && millis(marks.last) > millis(slot) ? marks.last : slot
        return {...marks, pending: null, last, history: [...lines, ...marks.history]}
      }
    })
  }

  // The two changes of a row that are Luma's own. The same one again, after a lost answer, is the same operation.
  /** @param {any} row @param {any} who @param {any} input */
  const keep = (row, who, input) =>
    host.workspace.keep({
      account: row.account,
      self: null,
      command: {
        operation: 'op_' + sha([row.id, input.op, row.revision]).slice(7, 50),
        requester: who.requester,
        account: row.account,
        action: 'schedules.change',
        input: {schedule: row.id, ...input},
        base: row.revision,
        at: clock.now()
      }
    })

  // The slots that passed before this one and did not run.
  /** @param {any} row @param {any} marks @param {string} slot */
  function missedBefore(row, marks, slot) {
    const found = due(row.body.timing, counted(row, marks), millis(slot), 'latest', row.id)
    return found?.slot === slot ? found.missed : []
  }

  // What stands in the way of a start that the gate would refuse for ever.
  /** @param {any} view @param {any} body */
  function refusalOf(view, body) {
    // A step that Luma no longer has is never run and never left out.
    if (removedOf(view, body)) return 'removed_step'
    if (body.template.action !== 'automations.run') return null
    if (view.row('automations', body.automation.id)?.body.mode !== 'drawn') return null
    const {id: automation, revision, digest} = body.automation
    const may = drawn ? drawn(view, {automation, revision, digest}) : {ok: false, code: 'unsupported'}
    return may.ok ? null : may.code
  }

  // -> the start that this schedule is due, or null. What needs no start is written here.
  /** @param {any} row @param {number} now @param {string[]} list */
  async function look(row, now, list) {
    const view = host.view
    const {id, body} = row
    const who = caller(row)
    // A schedule whose Universe is deleted is passed over and spends no slot: after Restore it catches up.
    if (!who || isAway(view, homeOf(view, row))) return null
    const classic = body.template.action === 'classic'
    const active = body.status === 'active'
    const hold = active ? firstHold(view, row, {now, offered: list}) : null
    const marks = marksOf(view, id)
    const free = active && hold === null
    /** @type {{occurrence: string, slot: string} | null} */
    let unstarted = null
    if (marks.pending) {
      const {pending} = marks
      if (classic) {
        if (!free) return void (await settle(row, pending, 'missed'))
        // A second launch with the occurrence answers the first.
        return today() ? {row, who, ...pending, missed: missedBefore(row, marks, pending.slot), fresh: false} : null
      }
      const found = await host.contract.inspect({...who, input: {key: pending.occurrence, wait: 0}})
      const operation = found.ids?.operation ?? null
      if (operation)
        return void (await settle(row, pending, 'ran', {operation, missed: missedBefore(row, marks, pending.slot)}))
      if (found.problem !== 'not_found') return null
      if (!free) return void (await settle(row, pending, 'missed'))
      unstarted = pending
    }
    if (!active) return null
    if (hold !== null) return void (await keep(row, who, {op: 'hold', reason: hold}))

    const {timing} = body
    const from = counted(row, marks)
    const found = due(timing, from, now, body.missed, id)
    if (!found) {
      if (unstarted) return void (await settle(row, unstarted, 'missed'))
      if (slotAfter(timing, now) !== null) return null
      // THE END. What the policy skip let go is told as missed.
      const let_ = due(timing, from, now, 'latest', id)
      if (let_) return void (await settle(row, let_, 'missed', {missed: let_.missed}))
      return void (await keep(row, who, {op: 'done'}))
    }
    const one = {occurrence: found.occurrence, slot: found.slot}
    const fresh = unstarted?.slot !== found.slot
    const missed = unstarted && fresh ? [...new Set([...found.missed, unstarted.slot])] : found.missed
    // The overlap rule: a run that waits on a card is one too.
    if (classic) {
      const way = today()
      if (!way) return null
      if (way.open(id)) return void (await settle(row, one, 'skipped', {code: 'limit_reached', missed}))
    } else if (view.runsAbout('schedule', id).some(run => goesOn(view.run(run))))
      return void (await settle(row, one, 'skipped', {code: 'limit_reached', missed}))
    const code = refusalOf(view, body)
    if (code) return void (await settle(row, one, 'refused', {code, missed}))
    return {row, who, ...one, missed, fresh}
  }

  /** @param {any} job */
  async function begin({row, who, occurrence, slot, missed, fresh}) {
    const {id, body} = row
    const {template} = body
    const one = {occurrence, slot}
    if (fresh)
      await host.workspace.marks({
        schedule: id,
        change: before => ({...(before ?? emptyMarks()), pending: one})
      })
    if (template.action === 'classic') {
      const launched = await today().launch({schedule: id, occurrence, template})
      return settle(row, one, 'ran', {operation: launched.operation, missed})
    }
    const input = {
      action: template.action,
      input: template.input,
      key: occurrence,
      about: {kind: 'schedule', id},
      wait: 0,
      review: false,
      tell: 'chat'
    }
    const result = await host.contract.start({...who, input})
    const operation = result.ids?.operation ?? null
    if (operation) return settle(row, one, 'ran', {operation, missed})
    const code = result.problem
    const at = result.data?.find(item => item.kind === 'field')?.value
    // A run about it was opened in between.
    if (code === 'limit_reached' && at === 'schedule') return settle(row, one, 'skipped', {code, missed})
    // No free place, or closed doors: pending stays, and the next tick tries again.
    if (!code || code === 'limit_reached' || code === 'coordinator_offline') return
    return settle(row, one, 'refused', {code, missed})
  }

  // An imported row has no grant of its own: the present one is written into its marks, once.
  /** @param {any[]} rows @param {string[]} list */
  async function firstGrants(rows, list) {
    for (const {id, body} of rows) {
      if (body.template.action === 'classic' || !body.consent || body.consent.grant) continue
      if (marksOf(host.view, id).grant) continue
      await host.workspace.marks({
        schedule: id,
        change: before =>
          before?.grant ? before : {...(before ?? emptyMarks()), grant: grantOf(host.view, body.template, list)}
      })
    }
    granted = true
  }

  async function pass() {
    const now = clock.now()
    const list = offered()
    const rows = host.view.rows('schedules').filter(row => row.status !== 'deleted')
    if (!granted) await firstGrants(rows, list)
    const jobs = []
    for (const row of rows) {
      if (closed) return
      // A row that cannot be judged now, as behind closed doors, is looked at again at the next tick.
      const job = await look(row, now, list).catch(() => null)
      if (job) jobs.push(job)
    }
    jobs.sort((a, b) => millis(a.slot) - millis(b.slot))
    let next = 0
    const worker = async () => {
      while (next < jobs.length && !closed) await begin(jobs[next++]).catch(() => {})
    }
    await Promise.all(Array.from({length: STARTS}, worker))
  }

  // One pass at a time. A wake during a pass gives one more after it.
  function wake() {
    if (closed) return
    if (running) {
      again = true
      return
    }
    running = pass()
      .catch(() => {})
      .finally(() => {
        running = null
        if (again) {
          again = false
          wake()
        }
      })
  }
  // The pass is handed back, so that a scripted clock waits for it.
  const stop = clock.every(tick, () => {
    wake()
    return running
  })
  wake()

  return {
    wake,
    close() {
      closed = true
      stop()
    }
  }
}
