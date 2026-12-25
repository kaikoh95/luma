// @ts-check
// The choice that each level holds for one call (Contract E). The gate, turns.first and the launch all ask this, so
// that the card, the call and the launch name one route. Pure: it reads settings through the view and writes nothing.
// Contract 5.8 owns who writes them.

import {features, silences} from './provider-choices.js'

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

// Contract O, AN ASK THAT NAMES 'mac': whoever reads the input of an ask reads the own machine in place of the word.
// What is stored, and its digest, keep the word.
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
  // These five are not among the tools that a program in a chat gets, and Luma's own models have no mode. Before
  // browser.act is ever offered to a program: hub/engine-input.js relies on a press for a tab that the person hid.
  'browser.act': 'asks',
  'beam.act': 'asks',
  'beam.replay': 'asks',
  'desktop.activate': 'asks',
  'machines.command': 'asks'
})

/**
 * The choice of a mode that the person made for this program on this computer, or null for the program's own setting.
 * Only settings are read, and only the owner writes them. A pin of another computer does not count, and neither does
 * the role's pin of another purpose. confirmed says that they pressed for full access.
 * @param {any} view
 * @param {{machine?: string | null, provider?: string | null, chat?: string | null, automation?: string | null,
 *   action?: string | null, purpose?: string}} of
 * @returns {{mode: string, confirmed: boolean} | null}
 */
export function ownChoice(view, {machine, provider, chat, automation, action, purpose = 'reasoning-only'}) {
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
  if (pin) return {mode: pin.mode, confirmed: pin.confirmed === true}
  const program = view.setting('providers.program.' + machine + '.' + provider)
  const feature = features.find(one => one.action === action)?.feature
  const mode = program?.modes?.[feature ?? 'default'] ?? program?.modes?.default
  const confirmed = program?.confirmed === true
  // A default in full that nobody pressed for is not used.
  if (!isText(mode) || (!confirmed && silences(provider, mode) === 'full')) return null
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

// The choice for a step of a run: that of its chat or its workflow, and of what it is for. A schedule never takes the
// choice of the AI of tasks.
export function personChoice(view, runId, {machine, provider, purpose = 'machine-run'}) {
  const run = view.run(runId)
  const automation = run?.automation?.id ?? null
  const scheduled = ofSchedule(view, runId)
  return ownChoice(view, {
    machine,
    provider,
    chat: run?.chat ?? null,
    automation,
    action: scheduled ? 'automations.schedule' : automation ? 'automations.run' : 'luma.ask',
    purpose: scheduled ? 'reasoning-only' : purpose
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
