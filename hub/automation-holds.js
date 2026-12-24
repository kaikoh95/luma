// Contract 5.18, 3: the one rule for why a schedule or a goal must wait, and what the run of an imported schedule
// may use. Pure: it reads rows and settings by ID and writes nothing.

import {isDeepStrictEqual} from 'node:util'
import {sha} from './engine-identity.js'
import {choiceOf} from './provider-choices.js'

// 'mac' is the coordinator, also after a move.
const own = (id, machine) => (id === 'mac' ? machine : id)
const textOf = (view, id) => {
  const row = view.text(id)
  return row ? JSON.parse(row.text) : null
}

// ---------------------------------------------------------------- the grant of a schedule

// What the schedule could use now. Two of them are compared as they stand, so every list is sorted.
export function grantOf(view, template, offered) {
  const choices = textOf(view, 'text_choices')
  const settings = choices?.settings ?? {}
  const machine = own(template.input?.machine ?? null, choices?.machine ?? null)
  const pin =
    template.pin ?? choiceOf(view, {feature: 'schedules', automation: template.input?.automation, machine}).pin
  const consents = [],
    modes = []
  for (const [name, value] of Object.entries(settings)) {
    const [head, group, host, provider] = name.split('.')
    if (head !== 'providers' || value === null) continue
    if (group === 'consent') consents.push(host + '/' + provider)
    if (group === 'program')
      for (const [feature, mode] of Object.entries(value.modes)) modes.push(`${host}/${provider}/${feature}=${mode}`)
  }
  return {
    pin,
    on: settings['providers.on'] !== false,
    consents: consents.sort(),
    modes: modes.sort(),
    offered: offered === null ? null : [...offered].sort()
  }
}

// The leave to run unattended is for exactly these four. The writer of consent and holdOf use this one function.
export const consentSha = ({body}) =>
  sha({timing: body.timing, template: body.template, automation: body.automation, pin: body.template.pin ?? null})

function consented(view, row, offered) {
  const {template, consent} = row.body
  // A classic template has no GRANT: today's checks of its rights run at launch.
  if (template.action === 'classic') return true
  // An imported row has no grant of its own: the one in its marks counts.
  const given = consent && (consent.grant ?? textOf(view, 'timing_' + row.id)?.grant)
  if (!given || consent.sha !== consentSha(row)) return false
  const present = grantOf(view, template, offered)
  // offered null leaves that one part out.
  return isDeepStrictEqual(offered === null ? {...given, offered: null} : given, present)
}

// ---------------------------------------------------------------- why it must wait

const connectionOf = ref =>
  ref.origin !== 'none' && ref.origin ? ref.origin.connection : ref.kind === 'connection' ? ref.id : null
const millis = at => new Date(at).getTime()

// The connections that hold this row: a goal its requester's, a schedule those that drafted its current revision.
function connections(view, row) {
  if (row.kind === 'goal') return [connectionOf(row.body.requester)].filter(Boolean)
  const automation = row.body.automation && view.row('automations', row.body.automation.id)
  return [row.draftedBy, automation?.draftedBy].filter(by => by?.kind === 'connection').map(by => by.id)
}

// The machines that the row names. 'mac' is the coordinator, which is never removed.
const machinesOf = ({kind, body}) =>
  (kind === 'goal'
    ? [body.machine, body.pin?.machine]
    : [body.template.input?.machine, body.template.pin?.machine]
  ).filter(id => id && id !== 'mac')

// A review lifts only the holds that it names. holds empty, as the create and the import write it, names them all.
const names = (reviewed, word) => !reviewed.holds.length || reviewed.holds.includes(word)

function machineRemoved(view, row) {
  const {reviewed} = row.body
  return machinesOf(row).some(id => {
    const removed = view.setting('machine_removed.' + id)
    return removed !== null && !(reviewed && millis(reviewed.at) >= removed.at && names(reviewed, 'machine_removed'))
  })
}

// A connection holds from its last hold on, also after it was resumed. Only a later review lifts that.
function connectionHolds(view, row) {
  const {reviewed} = row.body
  return connections(view, row).flatMap(id => {
    const since = view.lastHeld(id)
    if (since === null) return []
    const word = view.connection(id)?.base === 'ended' ? 'connection_ended' : 'connection_paused'
    return reviewed && millis(reviewed.at) > since && names(reviewed, word) ? [] : [word]
  })
}

// A review lifts a change for the revision that it looked at, and a deletion by its word.
function automationHold(view, {automation, reviewed}) {
  if (!automation) return null
  const row = view.row('automations', automation.id)
  if (!row || row.status === 'deleted')
    return reviewed?.holds.includes('automation_deleted') ? null : 'automation_deleted'
  const digest = sha(row.body)
  const same = of => of?.revision === row.revision && of.digest === digest
  return same(automation) || same(reviewed?.automation) ? null : 'automation_changed'
}

// Every word that stands, in the order of the contract, each once.
export function holdsOf(view, row, {offered = null} = {}) {
  const {body} = row
  const connected = connectionHolds(view, row)
  return [
    (body.reviewed?.line ?? 'first') !== (view.setting('restored')?.line ?? 'first') && 'restored',
    connected.includes('connection_ended') && 'connection_ended',
    connected.includes('connection_paused') && 'connection_paused',
    machineRemoved(view, row) && 'machine_removed',
    automationHold(view, body),
    row.kind === 'schedule' && !consented(view, row, offered) && 'consent'
  ].filter(Boolean)
}

export const holdOf = (view, row, options) => holdsOf(view, row, options)[0] ?? null

// ---------------------------------------------------------------- the ceiling and the exact instruction

const DEVICE = 'devices.run.'
const EXACT = new Set(['timer', 'launch', 'volume', 'window', 'maps', 'open_url', 'browse'].map(name => DEVICE + name))
const runOf = (view, run) => (typeof run === 'string' ? view.run(run) : run)
// A tombstone is a row like any other.
const scheduleOf = (view, about) => view.row('schedules', about.id)

export function withinCeiling(view, run, {action, input, machine}) {
  let at = runOf(view, run)
  while (at && !at.about) at = at.parent ? view.run(at.parent) : null
  if (at?.about.kind !== 'schedule') return true
  const row = scheduleOf(view, at.about)
  if (!row) return false
  const {ceiling} = row.body
  if (!ceiling) return true
  if (action === 'tasks.run')
    return ceiling.task !== null && input.provider === ceiling.task.provider && own(input.machine, machine) === machine
  if (!ceiling.actions.includes(action)) return false
  // The device of the ceiling, never the one that the template names now.
  return (
    !action.startsWith(DEVICE) ||
    (ceiling.device !== null && own(input.machine, machine) === own(ceiling.device, machine))
  )
}

// Only the run that the schedule started: the words of a run below it are the model's.
export function exactCall(view, run, {action, input, origin, machine}) {
  const at = runOf(view, run)
  if (origin !== 'step' || at?.about?.kind !== 'schedule' || at.kind === 'child') return null
  const body = scheduleOf(view, at.about)?.body
  if (!body?.exact || body.template.action !== 'luma.ask' || body.template.input.references?.length) return null
  const device = own(body.exact.device, machine)
  const named = EXACT.has(action)
    ? own(input.machine, machine) === device
    : action === 'notes.draft.new' && device === machine
  return named ? {machine: device, words: body.template.input.text} : null
}

// ---------------------------------------------------------------- what is left of a goal

const FIGURES = ['calls', 'input', 'output']
const counted = figure => (typeof figure === 'number' ? figure : 0)

// budget minus what the runs about the goal have made, those of the runs below them too. A launch is one call. A run
// that goes on counts what it has reserved where that is more. input and output are tokens of what is settled.
export function leftOf(view, row) {
  const {budget} = row.body
  if (!budget) return null
  const used = {calls: 0, input: 0, output: 0}
  for (const id of view.runsAbout('goal', row.id)) {
    const top = view.run(id)
    const tree = [top]
    for (const run of tree) tree.push(...(run.children ?? []).map(child => view.run(child)))
    let made = 0
    for (const run of tree) {
      const settled = [
        ...run.calls.map(call => view.call(call)?.settled),
        ...run.launches.map(launch => view.launch(launch)?.settled)
      ]
      made += settled.length
      for (const {usage} of settled.filter(Boolean)) {
        used.input += counted(usage?.input)
        used.output += counted(usage?.output)
      }
    }
    const goesOn = ['running', 'waiting'].includes(top.state) || (top.state === 'blocked' && !top.reason)
    // A child's reservation is inside that of its parent.
    const held = tree
      .flatMap(run => run.operations.flatMap(operation => view.reservations(operation)))
      .reduce((sum, reservation) => sum + (reservation.parent === null ? reservation.calls : 0), 0)
    used.calls += goesOn ? Math.max(made, held) : made
  }
  return Object.fromEntries(
    FIGURES.map(name => [name, typeof budget[name] === 'number' ? Math.max(0, budget[name] - used[name]) : null])
  )
}
