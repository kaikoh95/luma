// @ts-check
// Contract 5.19: the device actions of one machine as work for its executor, and what that machine has told of its
// apps, its Shortcuts and what is open on it. It does nothing by itself: act, inventory and open are handed in.
import {toolRows} from './action-registry.js'
import {limits} from './engine-contract.js'
import {sha} from './engine-identity.js'

const DEVICE = 'devices.run.'
// A phone's own rows are work here too: today's hub of this computer hands them to the phone.
const rows = toolRows.filter(
  row => row.id.startsWith(DEVICE) && (row.executors.includes('machine') || row.executors.includes('phone'))
)
const timeouts = new Map(rows.map(row => [row.id, row.timeoutMs]))

// What act leaves of the time of a command for itself to end in, where it waits for another device.
const ENDING_MS = 1000

const answered = (outcome, proof, data = []) => ({outcome, proof, revision: null, evidence: null, data})

/**
 * @param {{act: (request: object, wait: {until: number, stopped: () => boolean}) =>
 *   Promise<{state: string, say?: string}>,
 *   clock: {now: () => number, sleep: (ms: number, signal?: AbortSignal) => Promise<void>}}} ports
 */
export function createActions({act, clock}) {
  const ready = command => (timeouts.has(command.action) ? null : 'unsupported')

  // No answer inside the time of the command throws, so the executor says unknown and nothing is sent again.
  async function inTime(request, ms, may) {
    const wait = {until: clock.now() + Math.max(0, ms - ENDING_MS), stopped: () => !may().ok}
    const over = new AbortController()
    try {
      return await Promise.race([
        act(request, wait),
        clock.sleep(ms, over.signal).then(() => {
          if (!over.signal.aborted) throw new Error('no_answer')
        })
      ])
    } finally {
      over.abort()
    }
  }

  async function perform(command, {may}) {
    if (ready(command)) return answered('failed', null)
    if (!may().ok) return answered('stopped', null)
    // The operation is the step's: a phone's job keeps it, so that its preview finds the turn.
    const request = {...command.input, action: command.action.slice(DEVICE.length), operation: command.operation}
    const ms = Math.min(timeouts.get(command.action), (command.deadline ?? Infinity) - clock.now())
    const {state, say} = (await inTime(request, ms, may)) ?? {}
    // The device's words are text from outside: the answer of a phone's own AI, or why it did not do the step.
    const words = say
      ? [
          item(
            'device',
            outside,
            clock.now(),
            {text: say},
            {kind: 'machine', id: request.machine, revision: null, sha: null}
          )
        ]
      : []
    if (state === 'done') return answered('done', 'dispatched', request.action === 'ask_ai' ? words : [])
    if (state === 'failed') return answered('failed', 'dispatched', words)
    // Nothing was begun, as with a browser that is not there.
    if (state === 'refused') return answered('failed', null, words)
    throw new Error('no_answer')
  }

  return Object.freeze({actions: Object.freeze([...timeouts.keys()]), ready, perform})
}

const luma = {kind: 'luma', id: 'none', label: 'none'}
const outside = {kind: 'external', id: 'none', label: 'none'}
const owned = {kind: 'owner', id: 'none', label: 'none'}

/** @param {object | null} [source] */
const item = (kind, author, at, value, source = null) => ({
  kind,
  author,
  at,
  value,
  source,
  restrictedTo: 'none',
  partial: false,
  omitted: 0,
  sources: []
})

// From start on, the ITEMs that one page holds. A list with a cursor names the next one of them.
function page(all, start) {
  const data = []
  let size = 2
  for (const next of all.slice(start)) {
    size += JSON.stringify(next).length + 1
    if (size > limits.page) break
    data.push(next)
  }
  return {data, omitted: all.length - start - data.length}
}

/**
 * @param {{clock: {now: () => number},
 *   inventory: (machine: string) => {apps: string[], shortcuts: string[], seenAt: number} | null,
 *   open: (machine: string, workspace: string) => {tabs: any[], beams: any[], flows: any[]} | null}} ports
 */
export function machineKind({clock, inventory, open}) {
  const offline = Object.freeze({ok: false, code: 'machine_offline'})

  function listed(input, field, kind, wanted) {
    const told = inventory(input.machine)
    if (!told) return offline
    let start = 0
    if (input.cursor !== undefined) {
      const form = /^p1\.(\d{1,9})$/.exec(input.cursor)
      if (!form) return {ok: false, code: 'invalid_input', at: 'cursor'}
      start = Number(form[1])
    }
    const found = told[field]
      .filter(name => name.toLowerCase().includes(wanted))
      .map(name => item(kind, luma, told.seenAt, {name}))
    const {data, omitted} = page(found, start)
    return {
      ok: true,
      data,
      omitted,
      cursor: omitted ? 'p1.' + (start + data.length) : null,
      evidence: {kind: 'digest', ref: field, sha: sha(data.map(one => one.value))}
    }
  }

  function opened(input, requester) {
    const told = open(input.machine, requester.workspace)
    if (!told) return offline
    const at = clock.now()
    const source = (kind, id, revision) => ({kind, id, revision: revision ?? null, sha: null})
    const looked = told.beams.filter(one => one.address)
    const found = [
      ...told.tabs.map(({tab, revision, address}) =>
        item('tab', outside, at, {tab, revision, address}, source('tab', tab, revision))
      ),
      ...looked.map(({tab, beam, address}) => item('tab', outside, at, {tab, beam, address}, source('tab', tab, null))),
      ...told.flows.map(({workflow, name, revision, address}) =>
        item('recording', owned, at, {workflow, name, revision, address}, source('recording', workflow, revision))
      )
    ]
    const {data, omitted} = page(found, 0)
    return {
      ok: true,
      data,
      omitted: omitted + told.beams.length - looked.length,
      cursor: null,
      evidence: {kind: 'digest', ref: 'open', sha: sha(data.map(one => one.value))}
    }
  }

  const reads = {
    'apps.search': ({input}) => listed(input, 'apps', 'app', (input.text ?? '').toLowerCase()),
    'shortcuts.list': ({input}) => listed(input, 'shortcuts', 'shortcut', ''),
    'browser.list': ({input, requester}) => opened(input, requester)
  }
  const unsupported = () => ({ok: false, code: 'unsupported'})

  return Object.freeze({
    name: 'machine',
    kinds: [],
    actions: Object.keys(reads),
    item: () => null,
    at: () => null,
    precheck: () => ({ok: true}),
    read: (_view, request) => reads[request.action]?.(request) ?? unsupported(),
    change: unsupported,
    readBack: () => null,
    find: () => null
  })
}
