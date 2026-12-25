// @ts-check
// The choice that each level holds for one call (Contract E). The gate, turns.first and the launch all ask this, so
// that the card, the call and the launch name one route. Pure: it reads settings through the view and writes nothing.
// Contract 5.8 owns who writes them.

import {features} from './provider-choices.js'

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

// The two modes of each program in which the person asked not to be asked. Every other mode is neither.
const NOT_ASKED = {
  claude: {full: 'bypassPermissions', automatic: 'auto'},
  codex: {full: 'danger-full-access', automatic: 'automatic'},
  'gemini-cli': {full: 'yolo'}
}

/** 'full', 'automatic', or null for a mode that leaves every card of Luma's where it is. */
export const silences = (provider, mode) =>
  Object.entries(NOT_ASKED[provider] ?? {}).find(([, id]) => id === mode)?.[0] ?? null

// What that choice does to Luma's own cards, action by action, for a program inside a chat: 'both' is no card in
// automatic and in full, 'full' is none in full alone, and 'asks' is always a card. An action that is not named here
// always asks. THE OWNER HAS NOT DECIDED on the riskier ones: a yes is the word of its line.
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
  'devices.run.shortcut': 'asks',
  'devices.run.session': 'asks',
  'browser.act': 'asks',
  'beam.act': 'asks',
  'beam.replay': 'asks',
  'desktop.activate': 'asks',
  'machines.command': 'asks'
})

/**
 * The mode that the person chose for this program on this computer, or null for the program's own setting. Only
 * settings are read, and only the owner writes them.
 * @param {any} view
 * @param {{machine?: string | null, provider?: string | null, chat?: string | null, automation?: string | null,
 *   action?: string | null}} of
 */
export function ownMode(view, {machine, provider, chat, automation, action}) {
  if (!isText(provider)) return null
  const at = name => {
    const pin = view.setting(name)
    return pin?.provider === provider && isText(pin.mode) ? pin : null
  }
  const pins = [
    isText(automation) ? at('route.automation.' + automation) : isText(chat) ? at('route.chat.' + chat) : null,
    isText(action) ? at('route.feature.' + action) : null,
    at('route.role.reasoning-only'),
    at('route.role.machine-run'),
    isText(machine) ? at('route.machine.' + machine) : null
  ].filter(Boolean)
  const pin = pins.find(one => one.machine === machine) ?? pins[0]
  if (pin) return pin.mode
  const modes = view.setting('providers.program.' + machine + '.' + provider)?.modes
  const feature = features.find(one => one.action === action)?.feature
  return modes?.[feature ?? 'default'] ?? modes?.default ?? null
}

/** Whether a schedule started this run, or one that it stands in. */
export function ofSchedule(view, runId) {
  for (let run = view.run(runId); run; run = run.parent ? view.run(run.parent) : null)
    if (run.kind === 'schedule' || run.about?.kind === 'schedule' || run.requester?.kind === 'schedule') return true
  return false
}

/** ownMode for a step of a run: the choices of its chat or its workflow, and of what it is for. */
export function runMode(view, runId, {machine, provider}) {
  const run = view.run(runId)
  const automation = run?.automation?.id ?? null
  const action = ofSchedule(view, runId) ? 'automations.schedule' : automation ? 'automations.run' : 'luma.ask'
  return ownMode(view, {machine, provider, chat: run?.chat ?? null, automation, action})
}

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
