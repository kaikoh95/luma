// @ts-check
// Contract 5.18, 2: the calendar of a schedule and the ID of an occurrence. Pure.
// TIMING = {cadence, firstAt, timeZone, minutes|null}, as today's schedule has them.

import {createHash} from 'node:crypto'
import {Temporal} from '@js-temporal/polyfill'

const iso = t => new Date(t).toISOString()
const fromMs = (ms, zone) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone)

// A copy of nextTime of hub/schedules.js, which has the reasons: `after` is in milliseconds. It answers null
// where nextTime answers '', after a schedule that runs once.
export function slotAfter(timing, after) {
  const first = Date.parse(timing.firstAt)
  if (after < first && (timing.cadence !== 'weekdays' || fromMs(first, timing.timeZone).dayOfWeek <= 5))
    return timing.firstAt
  if (timing.cadence === 'once') return null
  if (timing.cadence === 'interval') {
    const period = timing.minutes * 60000
    return iso(first + (Math.floor((after - first) / period) + 1) * period)
  }
  const base = fromMs(first, timing.timeZone)
  const at = base.toPlainTime()
  let date = fromMs(Math.max(first, after), timing.timeZone).toPlainDate()
  for (let n = 0; n <= 7; n++, date = date.add({days: 1})) {
    if (timing.cadence === 'weekdays' && date.dayOfWeek > 5) continue
    if (timing.cadence === 'weekly' && date.dayOfWeek !== base.dayOfWeek) continue
    const ms = date.toZonedDateTime({timeZone: timing.timeZone, plainTime: at}).epochMilliseconds
    if (ms >= first && ms > after) return iso(ms)
  }
  throw new Error('No next date')
}

// The schedule and the slot alone, so that an edit, a restart, a move and a clock set back find the same run.
export function occurrenceOf(scheduleId, slot) {
  return (
    'occ_' +
    createHash('sha256')
      .update(JSON.stringify([scheduleId, iso(slot)]))
      .digest('base64url')
  )
}

// The slot that runs next: the first one after the last that ran, the activation and a review that lifted a hold,
// which is not cancelled. Only an active schedule has one.
export function nextOf(row, marks) {
  const {timing, status, reviewed} = row.body
  if (!timing || row.status === 'deleted' || status !== 'active') return null
  const millis = at => new Date(at).getTime()
  const cancelled = new Set((marks?.cancelled ?? []).map(millis))
  const times = [marks?.last, marks?.from, reviewed?.holds.length ? reviewed.at : null].filter(at => at != null)
  let after = Math.max(Number.NEGATIVE_INFINITY, ...times.map(millis))
  for (let n = 0; n <= 50; n++) {
    const slot = slotAfter(timing, after)
    if (slot === null) return null
    after = millis(slot)
    if (!cancelled.has(after)) return slot
  }
  return null
}

// The next `count` slots that are strictly later than `from`, at most 50.
export function slots(timing, from, count) {
  const list = []
  let after = new Date(from).getTime()
  while (list.length < Math.min(count, 50)) {
    const slot = slotAfter(timing, after)
    if (!slot) break
    list.push(slot)
    after = Date.parse(slot)
  }
  return list
}

// What the marks leave to run at `now`, or null. Only the newest of the slots that passed runs and the others are
// missed. With the policy 'skip' that one does not run either once it is more than 60 s late. A slot at or before
// MARKS.last never comes back, so a clock set back gives nothing until time has passed it.
export function due(timing, marks, now, policy, scheduleId) {
  const time = new Date(now).getTime()
  const cancelled = new Set((marks?.cancelled ?? []).map(slot => Date.parse(slot)))
  const from = marks?.last ? new Date(marks.last).getTime() : Date.parse(timing.firstAt) - 1
  const passed = []
  let slot = slotAfter(timing, from)
  for (; slot && Date.parse(slot) <= time; slot = slotAfter(timing, Date.parse(slot)))
    if (!cancelled.has(Date.parse(slot))) passed.push(slot)
  const newest = passed.pop()
  if (!newest || (policy === 'skip' && time - Date.parse(newest) > 60000)) return null
  while (slot && cancelled.has(Date.parse(slot))) slot = slotAfter(timing, Date.parse(slot))
  return {occurrence: occurrenceOf(scheduleId, newest), slot: newest, missed: passed, next: slot}
}
