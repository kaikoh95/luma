// @ts-check
// Contract 5.19: the link of one home, the executor of this machine over a store of its own, and the table of
// work. Nothing that the started hub loads imports it: machine-ports.js hands it in.
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {createExecutor} from './engine-executor.js'
import {openStore} from './engine-store.js'

// The one row that says when the file was made.
const since = 'since_machine'

const noReply = () => new Error('no_reply')

/**
 * @typedef {{actions: readonly string[], ready: (command: any) => string | null,
 *   perform: (command: any, tools: any) => Promise<any>}} Work
 */

/**
 * The table of work: each action goes to the one part that names it.
 *
 * @param {{parts: Work[]}} options
 */
export function works({parts}) {
  const named = new Map()
  for (const part of parts)
    for (const action of part.actions) {
      if (named.has(action)) throw new Error('kind_taken')
      named.set(action, part)
    }
  return {
    // Asked at each command, so a part that was not there yet is found later.
    ready: command => (named.has(command.action) ? named.get(command.action).ready(command) : 'unsupported'),
    perform: (command, tools) => named.get(command.action).perform(command, tools)
  }
}

/**
 * The link port of one home. A message and its reply are copies, as between two machines.
 *
 * carries(id) says that this computer's executor does the commands of that device: one that today's hub alone reaches.
 *
 * @param {{machine: string, receive: (message: any) => Promise<any>, carries?: (id: string) => boolean,
 *   other?: {send: (machine: string, message: any, signal?: AbortSignal) => Promise<any>} | null}} options
 */
export function machineLink({machine, receive, carries = (/** @type {string} */ _id) => false, other = null}) {
  return {
    async send(to, message, signal) {
      if (to !== machine && !carries(to)) {
        if (!other) throw noReply()
        return other.send(to, message, signal)
      }
      const reply = receive(structuredClone(message)).then(structuredClone, () => {
        throw noReply()
      })
      if (!signal) return reply
      // The signal ends the wait alone: the far end goes on.
      let end
      const ended = new Promise((_, reject) => {
        end = () => reject(noReply())
        if (signal.aborted) end()
        else signal.addEventListener('abort', end, {once: true})
      })
      try {
        return await Promise.race([reply, ended])
      } finally {
        signal.removeEventListener('abort', end)
      }
    }
  }
}

// When the journal meant this operation for a machine: a launch by its own ID, a command by its operation.
const intendedAt = (view, operation) =>
  view.launch(operation)?.at ?? view.intents(operation).find(intent => intent.type === 'effect.intended')?.at

/**
 * The executor of this machine, over <dir>/engine/<file>. A file that is gone proves nothing: where the engine
 * had work before the file was made, an operation as old as that is never answered with 'none'.
 *
 * @param {{dir: string, machine: string, secret: (name: string) => Promise<Buffer>, program: string,
 *   made: boolean, view: () => any, clock: any, limits: any, provider: any, work: ReturnType<typeof works>,
 *   epoch: () => number, may: (operation: string, command: any) => any, file?: string,
 *   carries?: (id: string) => boolean}} options
 */
export async function machineExecutor({
  dir,
  machine,
  secret,
  program,
  made,
  view,
  clock,
  limits,
  provider,
  work,
  epoch,
  may,
  carries,
  file = 'machine.db'
}) {
  const folder = join(dir, 'engine')
  mkdirSync(folder, {recursive: true, mode: 0o700})
  const key = await secret('machine.store')
  const real = openStore({file: join(folder, file), key, id: machine, machine, program})
  let closed = false,
    held
  const store = {
    open() {
      // The executor opens again after a write that failed, which must not happen after the close.
      if (closed) throw new Error('store_closed')
      const opened = real.open()
      held = opened.tables.held?.get(since)
      return opened
    },
    append: change => real.append(change),
    close: () => real.close()
  }
  async function close() {
    closed = true
    await store.close()
  }

  const executor = createExecutor({
    machine,
    store,
    clock,
    limits,
    perform: work.perform,
    ready: work.ready,
    provider,
    carries,
    // The command goes with it: the far end of a second machine reads the epoch of it (Contract 5.24, 5).
    authority: {epoch, may: command => may(command.operation, command)}
  })
  if (!held) {
    held = {id: since, since: clock.now(), late: made}
    try {
      await store.append({entries: [], changes: [{table: 'held', id: since, value: held}], flush: true})
    } catch (error) {
      await close()
      throw error
    }
  }

  async function receive(message) {
    const reply = await executor.receive(message)
    if (message.op !== 'lookup' || reply.found !== 'none' || !held.late) return reply
    const live = view()
    // Without the view nothing says how old the operation is.
    if (live && !(intendedAt(live, message.body.operation) < held.since)) return reply
    return {...reply, found: 'reserved'}
  }

  return {receive, close}
}
