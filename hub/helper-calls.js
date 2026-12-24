// @ts-check
// Contract 6.7: a small model call outside a chat. One call of the model port, one usage row under the account that
// asked, no tool and no memory of a chat. The route is chosen as for a turn: the owner's choice for the feature, its
// consent, local only. No call falls to another provider. The instructions stay with the caller, which hands them in
// as input.system: this file holds none.
import {randomUUID} from 'node:crypto'
import {realClock} from './engine-clock.js'
import {levels} from './engine-levels.js'

const PURPOSE = 'reasoning-only'
// The feature whose choice of a route a purpose follows. null follows the choice for the role alone.
const FEATURE = Object.freeze({
  preview: 'notes.draft',
  outline: 'automations.run',
  goal: 'automations.run',
  theme: null,
  command: 'luma.ask'
})
export const purposes = Object.freeze(Object.keys(FEATURE))

/** @type {WeakMap<object, {models: any, catalogue: any, clock: any, newId: () => string}>} */
const ports = new WeakMap()
const isText = value => typeof value === 'string' && value.length > 0
const bytesOf = text => Buffer.byteLength(text)
/** @param {string} code @returns {{ok: false, code: string}} */
const no = code => ({ok: false, code})

/**
 * ENGINE.attach: the model port and the catalogue of this host, and hub.helper for the callers that have today's hub
 * and a device in place of an account.
 * @param {{models: any, catalogue: any, clock?: any, newId?: () => string}} given
 */
export const helperAttach =
  ({models, catalogue, clock = realClock(), newId = () => 'call_' + randomUUID().replaceAll('-', '')}) =>
  /** @param {{host: any, made?: any}} at */
  async ({host, made}) => {
    ports.set(host, {models, catalogue, clock, newId})
    const hub = made?.hub
    if (hub)
      hub.helper = /** @param {any} asked */ ({self, ...call}) => {
        const id = hub.identity(self).id
        return helperCall({...call, host, account: id === 'owner' ? host.inside.account : id})
      }
    return {
      close() {
        ports.delete(host)
        if (hub) hub.helper = null
      }
    }
  }

// What a caller with today's hub asks. Without an engine nothing is called.
export const hubHelper = (hub, call) => hub.helper?.(call) ?? Promise.resolve(no('coordinator_offline'))

/**
 * input = {system, user, schema, local_only, machine}: system is the caller's instruction and goes in the instruction
 * channel, user is the person's text and goes as data. machine names the one machine whose routes may answer.
 * refs = [{text}], each quoted as data before the text.
 * @param {{host: any, account: string, purpose: string, input: any, refs?: {text: string}[], signal?: AbortSignal}} call
 * @returns {Promise<{ok: true, value: string, usage: any} | {ok: false, code: string}>}
 */
export async function helperCall({host, account, purpose, input, refs = [], signal}) {
  const at = ports.get(host)
  if (!at) return no('coordinator_offline')
  if (
    !Object.hasOwn(FEATURE, purpose) ||
    !isText(account) ||
    !isText(input?.user) ||
    !(input.system == null || isText(input.system)) ||
    !(input.machine == null || isText(input.machine)) ||
    !refs.every(ref => isText(ref?.text))
  )
    return no('invalid_input')
  if (signal?.aborted) return no('stopped')
  const {view, machine} = host
  const owner = account === host.inside.account
  const local = input.local_only === true

  const parts = [
    ...(input.system ? [{name: 'wrapper', text: input.system, trusted: true}] : []),
    ...refs.map(ref => ({name: 'references', text: ref.text, trusted: false})),
    {name: 'other', text: input.user, trusted: false}
  ]
  let known = at.catalogue.routes(null)
  // A member gets a connected model of this computer, never an installed program and never a paired computer.
  if (!owner) known = known.filter(route => route.type !== 'cli' && route.host === machine)
  // No local route becomes a cloud route.
  if (local) known = known.filter(route => route.type === 'local')
  if (input.machine) known = known.filter(route => route.host === input.machine)
  const chosen = host.parts.routes.choose({
    purpose: PURPOSE,
    // The choices are the owner's. A member's call takes the first route that the owner's rules leave.
    ...(owner
      ? levels(view, {
          action: FEATURE[purpose],
          chat: null,
          automation: null,
          machine: input.machine ?? null,
          purpose: PURPOSE
        })
      : {}),
    rights: {providers: 'all'},
    dataClass: local ? 'local-only' : 'usual',
    size: {bytes: parts.reduce((sum, part) => sum + bytesOf(part.text), 0), images: 0, audio: 0},
    budget: {money: null},
    catalogue: known
  })
  if (!chosen.ok) return no(chosen.code)
  const {route} = chosen

  const id = at.newId()
  const spec = {
    call: id,
    purpose: PURPOSE,
    route,
    instructions: 'helper-' + purpose,
    parts,
    tools: [],
    schema: input.schema ?? null
  }
  /** @type {any} */ let usage = null
  /** @type {any} */ let outcome = no('lost')
  let release
  try {
    release = await host.parts.limits.enter(route.connection, 'owner', signal)
  } catch {
    // Stopped while it waited for the slot: nothing was sent, so there is nothing to count.
    return no('stopped')
  }
  try {
    for await (const {type, ...said} of at.models.call(spec, signal)) {
      if (type === 'usage') usage = said
      else if (type === 'reply')
        outcome = isText(said.text?.trim()) ? {ok: true, value: said.text} : no('invalid_answer')
      else if (type === 'refused') outcome = no(said.code)
    }
  } catch {
    outcome = no('lost')
  } finally {
    release()
  }
  if (signal?.aborted) {
    // What the provider had reported before the stop was spent.
    outcome = no('stopped')
    try {
      usage = at.models.spent?.(id) ?? usage
    } catch {}
  }

  const {input: read, cacheRead, cacheWrite, output, reasoning, source, cost} = usage ?? {}
  const count = value => value ?? 'unknown'
  const row = {
    requester: {kind: 'coordinator', id: machine, account, machine, grant: 'none', origin: 'none'},
    // A helper call has no run. It stands as one of its own, so that it is counted once.
    run: id,
    call: id,
    kind: 'turn',
    input: count(read),
    cacheRead: count(cacheRead),
    cacheWrite: count(cacheWrite),
    output: count(output),
    reasoning: count(reasoning),
    source: source ?? 'unknown',
    // Only what the provider itself reported.
    price: cost
      ? {currency: cost.currency, amount: cost.amount, source: 'provider', at: at.clock.now(), basis: 'reported'}
      : 'unpriced'
  }
  const head = {
    epoch: host.epoch(),
    workspace: host.inside.workspace,
    account: host.inside.account,
    run: null,
    step: null,
    operation: null,
    requester: row.requester
  }
  const written = host.parts.activity.usage(row)
  await host.parts.journal.transact(
    () => ({entries: written.entries.map(entry => ({...head, ...entry})), changes: []}),
    {flush: false, lane: 'background'}
  )
  if (!outcome.ok) return outcome
  const {input: counted, cacheRead: fromCache, cacheWrite: toCache, output: said, reasoning: thought} = row
  return {
    ...outcome,
    usage: {
      input: counted,
      cacheRead: fromCache,
      cacheWrite: toCache,
      output: said,
      reasoning: thought,
      source: row.source
    }
  }
}
