// @ts-check
// The gate, turns.first and the launch all ask this, so that the card, the call and the launch name one route.

import {fromConnection} from './engine-contract.js'
import {features, fullModeOf, silences} from './provider-choices.js'
import {unsure} from './step-marks.js'

export {silences}

const isText = value => typeof value === 'string' && value.length > 0
const optional = value => value === null || isText(value)

// A choice is a card's {route, revision, effort, mode} or a setting's {machine, provider, model, effort, mode}.
// Anything else is no choice.
const chosen = value => {
  if (!value || typeof value !== 'object') return null
  const {route, revision, machine, provider, model, effort, mode} = value
  const named = isText(route) ? isText(revision) : isText(machine) && isText(provider) && optional(model)
  return named && optional(effort) && optional(mode) ? value : null
}

// 'mac' in an ask means this machine. What is stored, and its digest, keep the word.
export const askOn = (action, input, own) =>
  action === 'luma.ask' && input?.machine === 'mac' ? {...input, machine: own} : input

// What that choice does to Luma's own cards, action by action, for a program inside a chat: 'both' is no card in
// automatic and in full, 'full' is none in full alone (those can send or pay), and 'asks' keeps the card.
// An action that is not named here always asks.
export const LUMA_CARDS = Object.freeze({
  'devices.run.timer': 'both',
  'devices.run.launch': 'both',
  'devices.run.volume': 'both',
  'devices.run.window': 'both',
  'devices.run.open_url': 'both',
  'devices.run.browse': 'both',
  'devices.run.maps': 'both',
  'devices.run.clipboard': 'both',
  'devices.run.reminder': 'both',
  'devices.run.note': 'both',
  'devices.run.ask_ai': 'both',
  'desktop.inspect': 'both',
  'devices.run.shortcut': 'full',
  'devices.run.session': 'full',
  // These two are not among the tools that a program in a chat gets, and Luma's own models have no mode.
  'desktop.activate': 'asks',
  'machines.command': 'asks'
})

/**
 * The choice of a mode that the person made for this program on this computer, or null for the program's own setting.
 * Only settings are read, and only the owner writes them. A pin of another computer does not count, and neither does
 * the role's pin of another purpose. confirmed says that they pressed for full access. otherwise is what ownFull
 * answers for the run: where it is a mode, the run is the owner's own, so it is taken where nothing was chosen, and a
 * full access that they chose counts without a press.
 * @param {any} view
 * @param {{machine?: string | null, provider?: string | null, chat?: string | null, automation?: string | null,
 *   action?: string | null, purpose?: string, otherwise?: string | null}} of
 * @returns {{mode: string, confirmed: boolean} | null}
 */
export function ownChoice(
  view,
  {machine, provider, chat, automation, action, purpose = 'reasoning-only', otherwise = null}
) {
  if (!isText(provider)) return null
  const names = [
    isText(automation) ? 'route.automation.' + automation : isText(chat) ? 'route.chat.' + chat : null,
    isText(action) ? 'route.feature.' + action : null,
    'route.role.' + purpose,
    purpose === 'machine-run' && isText(machine) ? 'route.machine.' + machine : null
  ]
  const pin = names
    .filter(Boolean)
    .map(name => view.setting(name))
    .find(one => one?.machine === machine && one.provider === provider && isText(one.mode))
  if (pin) return {mode: pin.mode, confirmed: pin.confirmed === true || !!otherwise}
  const program = view.setting('providers.program.' + machine + '.' + provider)
  const feature = features.find(one => one.action === action)?.feature
  const mode = program?.modes?.[feature ?? 'default'] ?? program?.modes?.default
  if (!isText(mode)) return otherwise ? {mode: otherwise, confirmed: true} : null
  const confirmed = program?.confirmed === true || !!otherwise
  // For a run that is not the owner's own, a default in full that nobody pressed for is not used.
  if (!confirmed && silences(provider, mode) === 'full') return null
  return {mode, confirmed}
}

export const ownMode = (view, of) => ownChoice(view, of)?.mode ?? null

const chain = (view, runId, found) => {
  for (let run = view.run(runId); run; run = run.parent ? view.run(run.parent) : null) if (found(run)) return true
  return false
}
/** Whether a schedule started this run, or one that it stands in. */
export const ofSchedule = (view, runId) =>
  chain(
    view,
    runId,
    run => run.kind === 'schedule' || run.about?.kind === 'schedule' || run.requester?.kind === 'schedule'
  )
/** Whether this run, or one that it stands in, works from words that a connected program drafted. */
export const ofDraft = (view, runId) => chain(view, runId, run => !!run.draftedBy)

// What another person asks for of the owner's (hub/cutover.js names the channel so) counts as a stranger's: its steps
// keep their cards.
export const forAnother = ref => ref?.kind === 'web' && ref.id?.endsWith(':owner') === true

/**
 * The full mode of a program for a run that is the owner's own and was started from their own device, where that
 * program on that computer lists it; else null. So a member, a guest, a connected program, a paired device that does
 * not count as the owner's own, and words that another one drafted never reach it, nor do the runs that they start.
 * mine says the same of a run without asking for a program, and stranger whether a paired device of the owner's account
 * that does not count as their own started it. proven(id) says that of a device, as for full control. oldLinks() says
 * whether a link whose workspace was never proved is paired now; unknown then says of a row from before saves named
 * their device that nobody can tell whose it is.
 * A member's own run on a machine that is ticked for them (lent) takes the same mode as the owner's.
 * @param {{catalogue: any, proven?: (id: string) => boolean, oldLinks?: () => boolean,
 *   lent?: (account: string, machine: any) => boolean}} given
 */
export function createOwnFull({catalogue, proven = () => false, oldLinks = () => false, lent = () => false}) {
  const unknown = row => unsure(row) && oldLinks() === true
  /** @param {any} view @param {{requester?: any, runId?: string | null, automation?: string | null}} of */
  const mine = (view, {requester = null, runId = null, automation = null}) => {
    // A requester, a row or a mark that is not there is nobody's own.
    /** @type {(ref: any) => boolean} */
    const theirs = ref =>
      !!ref &&
      !fromConnection(ref) &&
      !forAnother(ref) &&
      (ref.kind !== 'device' || proven(ref.id) === true) &&
      (ref.kind !== 'schedule' || theirs(view.row('schedules', ref.id)?.body.requester))
    const made = id => {
      if (!id) return true
      const row = view.row('automations', id)
      return !!row && !unknown(row)
    }
    if (requester && (requester.account.standing !== 'owner' || !theirs(requester))) return false
    if (!made(automation)) return false
    for (let run = runId ? view.run(runId) : null; run; run = run.parent ? view.run(run.parent) : null) {
      const standing = view.operation(run.operation)?.admission?.standing
      if (run.draftedBy || (standing && standing !== 'owner') || !theirs(run.requester)) return false
      if (!made(run.automation?.id)) return false
    }
    return true
  }
  /** @param {any} view @param {{requester?: any, runId?: string | null, automation?: string | null, machine?: any}} of */
  const theirOwn = (view, {requester = null, runId = null, automation = null, machine = null}) => {
    const account = requester?.account
    if (account?.standing !== 'member' || fromConnection(requester) || automation) return false
    if (!lent(account.id, machine)) return false
    for (let run = runId ? view.run(runId) : null; run; run = run.parent ? view.run(run.parent) : null)
      if (run.draftedBy || run.account !== account.id) return false
    return true
  }
  /**
   * @param {any} view
   * @param {{requester?: any, runId?: string | null, automation?: string | null, machine?: string | null,
   *   provider?: string | null}} of
   * @returns {string | null}
   */
  const full = (view, of) => {
    const {machine, provider} = of
    const mode = fullModeOf(provider)
    if (!mode || !(mine(view, of) || theirOwn(view, of))) return null
    const listed = catalogue
      .routes(null)
      .some(route => route.host === machine && route.provider === provider && route.permissions?.includes(mode))
    return listed ? mode : null
  }
  /** @param {any} view @param {{requester?: any, runId?: string | null}} of */
  const stranger = (view, {requester = null, runId = null}) => {
    const far = ref =>
      (ref?.kind === 'device' && proven(ref.id) !== true) ||
      forAnother(ref) ||
      (ref?.kind === 'schedule' && far(view.row('schedules', ref.id)?.body.requester))
    if (requester?.account.standing === 'owner' && far(requester)) return true
    return chain(view, runId, run => {
      const standing = view.operation(run.operation)?.admission?.standing
      return standing !== 'member' && far(run.requester)
    })
  }
  return Object.assign(full, {mine, stranger, unknown})
}

// The choice for a step of a run: that of its chat or its workflow, and of what it is for. A schedule never takes the
// choice of the AI of tasks.
export function personChoice(view, runId, {machine, provider, purpose = 'machine-run', otherwise = null}) {
  const run = view.run(runId)
  const automation = run?.automation?.id ?? null
  const scheduled = ofSchedule(view, runId)
  return ownChoice(view, {
    machine,
    provider,
    chat: run?.chat ?? null,
    automation,
    action: scheduled ? 'automations.schedule' : automation ? 'automations.run' : 'luma.ask',
    purpose: scheduled ? 'reasoning-only' : purpose,
    otherwise
  })
}

/** The mode that a task of the run takes where it names none. Drafted words never take the person's. */
export const runMode = (view, runId, of) =>
  ofDraft(view, runId) ? null : (personChoice(view, runId, of)?.mode ?? null)

export function levels(view, {action, chat, automation, machine, purpose}) {
  const read = (level, name) => (isText(name) ? chosen(view.setting('route.' + level + '.' + name)) : null)
  // A step of a workflow has its workflow's choice and never that of the chat.
  const saved = isText(automation) ? read('automation', automation) : read('chat', chat)
  return {
    saved,
    // Present only where saved is what the chat itself chose.
    ...(saved && !isText(automation) && {ofChat: true}),
    feature: read('feature', action),
    role: read('role', purpose),
    machineOverride: read('machine', machine)
  }
}
