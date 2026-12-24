// @ts-check
// Contract 5.15, part 1, as the page draws it: Agent activity of one turn, one component for both shells and the
// popup, for a live turn and an old one. One order: summary, state, steps, model, effort and permission, receipts,
// usage. A value that is not known reads 'Unavailable' and never 0. Every node is made once and written over, so
// nothing moves while details arrive. Every text of a value is written with textContent.
import {element} from './request-card.js'

const MISSING = 'Unavailable'
export const STATES = {
  sending: 'Sending',
  refused: 'Not sent',
  running: 'Running',
  waiting: 'Waiting',
  done: 'Done',
  failed: 'Failed',
  denied: 'Denied',
  unavailable: 'Unavailable',
  stopped: 'Stopped',
  unknown: 'Not known',
  blocked: 'Blocked',
  reported: 'Reported'
}
// The reasons are codes of Contract N. The page says them in its own words, and one it does not know by its name.
const REASONS = {
  needs_person: 'Only you can do this.',
  declined: 'You declined this.',
  denied: 'This was not allowed.',
  expired: 'The time for this ran out.',
  stale_revision: 'The item changed since it was read.',
  card_changed: 'What was shown has changed.',
  machine_offline: 'The machine cannot be reached.',
  coordinator_offline: 'The machine that runs Luma cannot be reached.',
  busy: 'Luma could not take this.',
  model_signed_out: 'The AI is signed out. Sign in to it on your computer.',
  answer_unreadable: 'Luma could not read the answer of the AI.',
  limit_reached: 'A limit was reached.',
  budget_reached: 'The budget does not cover this.',
  unsupported: 'This cannot be done here.',
  not_found: 'It is not available.',
  unknown_outcome: 'It is not known whether this took effect.',
  signed_out: 'Luma is signed out.',
  update_needed: 'Luma on the other machine is too old for this.',
  unpriced_route: 'This provider has no known price.'
}
export const reasonText = code => (code ? (REASONS[code] ?? `Reason: ${String(code).replaceAll('_', ' ')}.`) : '')

const styled = new WeakSet()
// One <link> for a document, with the whole address as one string (Contract 5.2).
export function turnStyle(document) {
  if (styled.has(document)) return
  styled.add(document)
  const link = element(document, 'link')
  link.rel = 'stylesheet'
  link.href = '/chat-turn.css'
  document.head.append(link)
}

const COUNTS = [
  ['input', 'Input'],
  ['cacheRead', 'Cached, read'],
  ['cacheWrite', 'Cached, written'],
  ['output', 'Output'],
  ['reasoning', 'Reasoning']
]
const known = value => typeof value === 'number' && Number.isFinite(value)
const number = value => value.toLocaleString('en-US')
const named = value => (value === null || value === undefined || value === 'unknown' || value === '' ? MISSING : value)
const working = turn => ['sending', 'running', 'waiting'].includes(turn.state) || turn.paused === true
// An attempt that has not ended, or whose end is not known, is not confirmed.
const unsettled = call => call.state === 'running' || call.state === 'unknown'

// The sum says 'at least' where one call of the list does not know its part of it.
function count(total, calls, name) {
  const value = total?.[name]
  if (!known(value)) return MISSING
  return calls.some(call => call.usage?.[name] === 'unknown') ? `At least ${number(value)}` : number(value)
}
function cost(value) {
  if (!value || !known(value.amount)) return MISSING
  const basis = value.basis === 'reported' ? 'reported by the provider' : 'estimate'
  return `${(value.amount / 1e6).toFixed(4)} ${value.currency}, ${basis}`
}
function seconds(ms) {
  return known(ms) && ms > 0 ? `${(ms / 1000).toFixed(1)} s` : `Time ${MISSING.toLowerCase()}`
}
const tokens = (value, word) => (known(value) ? `${number(value)} ${word}` : `${word} ${MISSING.toLowerCase()}`)

const elapsed = ms => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)

// Who answered and how long it took, in one line: Luma, the computer, the AI, the model, the time.
function headline(turn, names) {
  const calls = turn.activity?.calls ?? []
  const last = calls.findLast(call => named(call.provider) !== MISSING)
  const rounds = calls.filter(call => call.kind !== 'provider').length
  const ms = calls.reduce((sum, call) => sum + (known(call.ms) ? call.ms : 0), 0)
  return [
    // A turn that did not simply end says how it stands.
    turn.state === 'done' ? '' : (STATES[turn.state] ?? named(turn.state)),
    'Luma',
    last && names?.machine(last.machine),
    last && (names?.provider(last.provider, last.machine) ?? last.provider),
    last && named(last.model) !== MISSING ? last.model : '',
    rounds ? `${rounds} round${rounds === 1 ? '' : 's'}` : '',
    ms ? `${elapsed(ms)} elapsed` : ''
  ]
    .filter(Boolean)
    .join(' · ')
}

function accounting(turn) {
  const {partial, calls = [], revision} = turn.activity ?? {}
  const at = revision > 0 ? ` Revision ${revision}.` : ''
  if (!partial) return `Final.${at}`
  if (working(turn)) return `Partial. This turn is still running.${at}`
  const open = calls.filter(unsettled).length
  return `Partial. ${open === 1 ? 'One attempt is' : 'Some attempts are'} not confirmed, and a later figure takes its place once.${at}`
}

function receipt(call) {
  const what = call.kind === 'provider' ? 'Provider run' : 'Model call'
  return [
    `Attempt ${known(call.attempt) ? call.attempt : MISSING.toLowerCase()}`,
    what,
    [named(call.provider), call.model && call.model !== 'unknown' ? call.model : ''].filter(Boolean).join(' '),
    STATES[call.state] ?? named(call.state),
    seconds(call.ms),
    tokens(call.usage?.input, 'in'),
    tokens(call.usage?.output, 'out')
  ].join(' · ')
}

// The effective settings are those of the newest call that names them.
function settings(calls) {
  const of = name => named(calls.findLast(call => named(call[name]) !== MISSING)?.[name])
  return [
    ['Model', of('model')],
    ['Effort', of('effort')],
    ['Permissions', of('permission')]
  ]
}

function write(node, text) {
  if (node.textContent !== text) node.textContent = text
  node.hidden = !text
}

// A list whose rows are made once for their key and written over after that.
function keyed(document, list) {
  const held = new Map()
  return rows => {
    const wanted = new Set(rows.map(([key]) => key))
    for (const [key, node] of held)
      if (!wanted.has(key)) {
        node.remove()
        held.delete(key)
      }
    rows.forEach(([key, text], index) => {
      let node = held.get(key)
      if (!node) held.set(key, (node = element(document, 'li')))
      const there = list.children[index]
      if (there !== node) {
        if (there) there.before(node)
        else list.append(node)
      }
      write(node, text)
    })
    list.hidden = !rows.length
  }
}

function pairs(document, className, label) {
  const list = element(document, 'dl', className)
  list.setAttribute('aria-label', label)
  const held = new Map()
  return {
    list,
    set(rows) {
      for (const [name, value] of rows) {
        let node = held.get(name)
        if (!node) {
          node = element(document, 'dd')
          held.set(name, node)
          list.append(element(document, 'dt', '', name), node)
        }
        if (node.textContent !== value) node.textContent = value
      }
    }
  }
}

/**
 * @param {any} host @param {any} turn
 * @param {{open?:boolean, frame?:'full'|'popup', names?:{machine:Function, provider:Function}|null}} [options]
 */
export function drawActivity(host, turn, {open = false, frame = 'full', names = null} = {}) {
  const document = host.ownerDocument
  turnStyle(document)
  const root = element(document, 'details', 'luma-activity agent-activity')
  root.dataset.part = 'activity'
  root.dataset.frame = frame
  root.open = open
  const summary = element(document, 'summary', 'luma-activity-summary')
  const line = element(document, 'span', 'luma-activity-headline agent-activity-meta')
  summary.append(element(document, 'strong', 'luma-activity-name', 'Agent activity'), line)
  const body = element(document, 'div', 'luma-activity-body')
  const state = element(document, 'p', 'luma-activity-state')
  const why = element(document, 'p', 'luma-activity-why')
  const steps = element(document, 'ol', 'luma-activity-steps')
  steps.setAttribute('aria-label', 'Steps')
  const setting = pairs(document, 'luma-activity-settings', 'Settings')
  const receipts = element(document, 'ul', 'luma-activity-receipts')
  receipts.setAttribute('aria-label', 'Receipts')
  const usage = pairs(document, 'luma-activity-usage', 'Usage of this turn')
  const account = element(document, 'p', 'luma-activity-account')
  body.append(state, why, steps, setting.list, receipts, usage.list, account)
  root.append(summary, body)
  host.append(root)
  const setSteps = keyed(document, steps),
    setReceipts = keyed(document, receipts)

  function update(next) {
    const {calls = [], total} = next.activity ?? {}
    write(line, headline(next, names))
    write(state, `State: ${STATES[next.state] ?? named(next.state)}${next.paused ? ', paused' : ''}`)
    // The reason of the turn, a reason of this platform too, stands inside the component.
    write(why, reasonText(next.reason))
    setSteps(
      (next.steps ?? []).map((step, index) => [
        `${step.index}:${index}`,
        [step.title, STATES[step.state] ?? named(step.state), step.say ?? reasonText(step.reason)]
          .filter(Boolean)
          .join(' · ')
      ])
    )
    setting.set(settings(calls))
    setReceipts(calls.map(call => [String(call.call), receipt(call)]))
    usage.set([...COUNTS.map(([name, label]) => [label, count(total, calls, name)]), ['Cost', cost(total?.cost)]])
    write(account, accounting(next))
  }
  update(turn)
  return {
    update,
    dispose: () => root.remove()
  }
}
