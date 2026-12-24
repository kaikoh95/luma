// @ts-check
// Contract R, connectors.call, as work of the coordinator's own machine (Contract 5.19, THE TABLE OF WORK): the read
// tools of the local MCP servers that the owner has allowed. The rule itself stays in hub/agent-connectors.js, whose
// list and call are handed in: loopback alone, read-only, the approved form of the tool, sizes.
import {createHash} from 'node:crypto'

const ACTION = 'connectors.call'
const outside = {kind: 'external', id: 'none', label: 'none'}

const item = (kind, at, value) => ({
  kind,
  author: outside,
  at,
  value,
  source: null,
  restrictedTo: 'none',
  partial: false,
  omitted: 0,
  sources: []
})
const ended = (outcome, code) => ({outcome, proof: null, revision: null, evidence: null, data: [], ...(code && {code})})
const failed = code => ended('failed', code)
const read = (ref, data) => ({
  outcome: 'done',
  proof: 'read_back',
  revision: null,
  evidence: {
    kind: 'digest',
    ref,
    sha:
      'sha256:' +
      createHash('sha256')
        .update(JSON.stringify(data.map(one => one.value)))
        .digest('hex')
  },
  data
})
// What hub/agent-connectors.js refuses before it calls the tool, by the status of its Problem.
const CODES = {400: 'invalid_input', 409: 'stale_revision'}

/**
 * @param {{
 *   connectors: () => Record<string, {id: string, name: string, endpoint: string}> | null,
 *   list: (entry: any) => Promise<{id: string, name: string, description: string}[]>,
 *   call: (entry: any, tool: string, input: object, options: {signal?: AbortSignal}) => Promise<{text: string}>,
 *   machine: () => string | null,
 *   clock?: {now: () => number}}} ports
 * connectors() gives, at each use, the server of each tool that the owner has allowed now, by the tool's ID, or null
 * while today's hub is not there. machine() is the coordinator.
 */
export function createConnectorWork({connectors, list, call, machine, clock = {now: () => Date.now()}}) {
  function ready(command) {
    if (command.action !== ACTION) return 'unsupported'
    const {input} = command
    if (input.machine !== machine()) return 'unsupported'
    const allowed = connectors()
    if (!allowed) return 'unsupported'
    if (input.tool === undefined) return input.arguments === undefined ? null : 'invalid_input'
    if (!Object.hasOwn(allowed, input.tool)) return 'not_found'
    const names = (input.arguments ?? []).map(one => one.name)
    return new Set(names).size === names.length ? null : 'invalid_input'
  }

  async function perform(command, {may}) {
    const code = ready(command)
    if (code) return failed(code)
    if (!may().ok) return ended('stopped')
    const allowed = /** @type {Record<string, any>} */ (connectors())
    const {tool} = command.input
    try {
      if (tool === undefined) {
        const servers = new Map(Object.values(allowed).map(entry => [entry.id, entry]))
        const data = []
        for (const entry of servers.values())
          for (const found of await list(entry))
            if (allowed[found.id]?.id === entry.id)
              data.push(item('tool', clock.now(), {tool: found.id, name: found.name, description: found.description}))
        return read('tools', data)
      }
      const input = Object.fromEntries((command.input.arguments ?? []).map(one => [one.name, one.value]))
      const {text} = await call(allowed[tool], tool, input, {})
      return read(tool, [item('page', clock.now(), {tool, text})])
    } catch (error) {
      return failed(CODES[/** @type {any} */ (error)?.status] ?? 'not_found')
    }
  }

  return Object.freeze({actions: Object.freeze([ACTION]), ready, perform})
}
