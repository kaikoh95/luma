// @ts-check
// Contract 5.18, 8: classic goals, Apple Shortcuts and classic schedules on today's jobs, over the new rows. Today's
// code changes a row in place and saves after. Here each place gets a copy and hands back a whole row, so a write
// that is refused leaves nothing in memory. launch and open are the two functions of the ADAPTER of
// hub/automations-today.js that come from here.
import {isDeepStrictEqual} from 'node:util'
import {notesRefused, Problem} from './core.js'
import {inFlight} from './run-history.js'

const plain = value => JSON.parse(JSON.stringify(value ?? null))
const same = (a, b) => isDeepStrictEqual(plain(a), plain(b))

/**
 * Whether the rows cannot be reached: a class at v1 without an ADAPTER, or one with a fault.
 * @param {any} hub
 */
export const classicOffline = hub => {
  const way = hub.adapters?.workflows
  return way === null || way?.offline === true
}

/**
 * The rows of one kind as a list that today's code may change, and keep(), which hands back each row that differs.
 * Without the key workflows in hub.adapters it is the list of luma.json itself. With pick only the first row that
 * it says yes to is copied.
 * @param {any} hub
 * @param {'goals' | 'schedules' | 'workflows'} kind
 * @param {string | null} [self]
 * @param {((row: any) => any) | null} [pick]
 */
export function table(hub, kind, self = null, pick = null) {
  const way = hub.adapters?.workflows
  if (way === undefined) {
    let list = hub.data[kind] || []
    const today = {
      way: null,
      get rows() {
        return list
      },
      set rows(rows) {
        list = hub.data[kind] = rows
      },
      stale: () => false,
      puts() {
        hub.data[kind] = list
      },
      keep: answer => keepAll(hub, [today], answer)
    }
    return today
  }
  if (!way || way.offline) throw notesRefused()
  const read = () => way.rows(hub, kind, self)
  const one = (list, id) => list.find(row => row.id === id) ?? null
  /** @type {any[]} */
  let before = pick ? read().filter(pick).slice(0, 1) : [...read()]
  /** @type {any[]} */
  let rows = before.map(row => structuredClone(row))
  const held = {
    way,
    get rows() {
      return rows
    },
    set rows(list) {
      rows = list
    },
    // Somebody else has changed the row since it was read or kept here.
    stale: row => !same(one(read(), row.id), one(before, row.id)),
    async puts() {
      for (const row of rows) {
        const was = one(before, row.id)
        if (!same(row, was)) await way.put(hub, kind, plain(row), was, self)
      }
      for (const was of before) if (!one(rows, was.id)) await way.put(hub, kind, null, was)
      const now = read()
      before = rows.map(row => one(now, row.id)).filter(Boolean)
    },
    keep: answer => keepAll(hub, [held], answer)
  }
  return held
}

/**
 * One save for what the tables hold. An answer is made after every put resolved.
 * @param {any} hub
 * @param {any[]} tables
 * @param {() => any} [answer]
 */
export function keepAll(hub, tables, answer = () => undefined) {
  if (!tables[0].way) {
    for (const one of tables) one.puts()
    hub.save()
    return answer()
  }
  return (async () => {
    for (const one of tables) await one.puts()
    // Jobs and the marks of local work stay in luma.json.
    hub.save()
    return answer()
  })()
}

/** @param {any} step */
export function cleanStep(step) {
  const {kind, title, text, action, value, target} = step
  return {kind, title, text, action, value, target, state: 'queued', detail: ''}
}

/**
 * The goal that one run of a classic schedule is.
 * @param {any} schedule the row of today
 * @param {any} today its template
 * @param {string} id
 * @param {string} at
 */
export const classicRun = (schedule, today, id, at) => ({
  ...today,
  steps: today.steps.map(cleanStep),
  owner: schedule.owner,
  id,
  state: 'active',
  index: 0,
  createdAt: at,
  scheduleId: schedule.id,
  scheduleName: schedule.name,
  autoRun: schedule.autoRun
})

/**
 * One slot of a classic schedule. The occurrence is the ID of its goal, so a second launch answers the first.
 * Today's checks of its rights run at each step, in the tick of hub/goals.js.
 * @param {any} hub
 * @param {{schedule: string, occurrence: string, template: any}} job
 * @returns {Promise<{operation: string}>}
 */
export async function launch(hub, {schedule, occurrence, template}) {
  const goals = table(hub, 'goals')
  if (goals.rows.some(goal => goal.id === occurrence)) return {operation: occurrence}
  const row = hub.adapters.workflows.rows(hub, 'schedules', null).find(one => one.id === schedule)
  if (!row) throw new Problem(404, 'No such schedule.')
  goals.rows.unshift(classicRun(row, template.today, occurrence, new Date().toISOString()))
  // As today: the runs of the history stay, and one that still goes on.
  const retained = new Set([occurrence, ...(row.history ?? []).map(entry => entry.id)])
  goals.rows = goals.rows.filter(goal => goal.scheduleId !== schedule || retained.has(goal.id) || inFlight(goal))
  return goals.keep(() => ({operation: occurrence}))
}

/**
 * True while a goal or a job of an earlier slot of that schedule is not final.
 * @param {any} hub
 * @param {string} schedule
 */
export function open(hub, schedule) {
  if (classicOffline(hub)) return false
  const waiting = new Set(hub.data.jobs.filter(job => ['pending', 'running'].includes(job.status)).map(job => job.id))
  return hub.adapters.workflows
    .rows(hub, 'goals', null)
    .some(goal => goal.scheduleId === schedule && (inFlight(goal) || goal.steps.some(step => waiting.has(step.jobId))))
}
