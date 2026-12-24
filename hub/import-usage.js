// @ts-check
// Contract 5.4, IMPORT of what the earlier version counted, and Contract 5.10, THE IMPORTED BLOCK and THE WAY BACK
// OF WHAT V1 COUNTED. The key usage comes in whole as one row that nothing of the engine writes again.
import {Metrics} from './metrics.js'
import {addRow, derived, isId, isObject, textSha, unread} from './workspace-import.js'
import {execution} from '../web/usage-report.js'
import {canonical} from '../web/workspace-crypto.js'

export const name = 'usage'
export const keys = ['usage']
export const folders = []

// ---------------------------------------------------------------- what of the value can be taken in
// A form says what today's readers and the view rely on. A field that no form names is carried as it stands.
const text = value => typeof value === 'string'
const count = value => Number.isFinite(value) && value >= 0
const list = form => ({list: form})
const object = (fields, needs = []) => ({fields, needs})
const counters = Object.fromEntries(
  [
    'requests',
    'calls',
    'input',
    'output',
    'cost',
    'failed',
    'ms',
    'measured',
    'cached',
    'cacheWrite',
    'external',
    'unpriced',
    'missingUsage',
    'unavailable',
    'reportedCosts',
    'reportedUSD'
  ].map(key => [key, count])
)
const model = object({...counters, provider: text, model: text})
const work = object({
  ...counters,
  actor: text,
  kind: text,
  host: text,
  target: text,
  parentChatId: text,
  provider: text,
  model: text
})
const session = object(
  {
    ...counters,
    id: text,
    sender: text,
    category: text,
    updatedAt: text,
    execution: object({model: text}),
    models: list(model),
    work: list(work)
  },
  ['id']
)
const account = object({
  total: object({...counters, models: list(model)}),
  sessions: list(session),
  actors: list(object({...counters, actor: text}, ['actor'])),
  timeline: object({since: text, days: list(object({...counters, date: text}, ['date']))}, ['since', 'days'])
})

// The value without its broken parts, or undefined where this part is broken as a whole. Each place is told once.
function taken(value, form, place, broken) {
  const no = () => {
    broken(place, value)
  }
  if (typeof form === 'function') return form(value) ? value : no()
  if (form.list) {
    if (!Array.isArray(value)) return no()
    return value
      .map((entry, i) => taken(entry, form.list, place + '/' + i, broken))
      .filter(entry => entry !== undefined)
  }
  // A part without a field that it needs is no part at all.
  if (!isObject(value) || form.needs.some(key => value[key] === undefined)) return no()
  const out = {}
  for (const [key, inner] of Object.entries(value)) {
    const kept = Object.hasOwn(form.fields, key) ? taken(inner, form.fields[key], place + '/' + key, broken) : inner
    if (kept !== undefined) out[key] = kept
    else if (form.needs.includes(key)) return undefined
  }
  return out
}

export async function read({data}) {
  const rows = [],
    left = unread(),
    value = data.usage
  const broken = (place, part) => left.nameRow('texts', null, place, 'invalid_input', part)
  const done = () => ({rows, files: left.files, unresolved: left.unresolved})
  if (value === undefined) return done()
  if (!isObject(value)) {
    broken('luma.json/usage', value)
    return done()
  }
  const accounts = {}
  for (const [id, group] of Object.entries(value)) {
    const kept = taken(group, account, 'luma.json/usage/' + id, broken)
    if (kept !== undefined) accounts[id] = kept
  }
  // The newest time that was counted, so that a second import gives the same row.
  const at = Object.values(accounts)
    .flatMap(group => group.sessions ?? [])
    .reduce((newest, row) => Math.max(newest, Date.parse(row.updatedAt) || 0), 0)
  const block = canonical({v: 1, at, counted: 'earlier', ...(left.unresolved.length ? {partial: true} : {}), accounts})
  addRow(rows, 'texts', {
    id: 'text_usage',
    author: {kind: 'luma', id: 'none', label: 'none'},
    text: block,
    bytes: Buffer.byteLength(block),
    sha: textSha(block)
  })
  return done()
}

// Nothing of the engine writes the row, so it is always the right value. Where it is not the whole value, or there is
// no row, the key stays in the folder as it stood.
export function write({rows}) {
  const row = rows.find(entry => entry.table === 'texts' && entry.id === 'text_usage')
  const block = row && JSON.parse(JSON.parse(row.text).text)
  if (!block || block.partial) return {data: {}, asis: ['usage'], files: [], unresolved: []}
  return {data: {usage: block.accounts}, files: [], unresolved: []}
}

export const change = () => ({changes: [], edited: null, added: null, removed: null})

// ---------------------------------------------------------------- the way back of what v1 counted
const providers = {
  openai: 'OpenAI',
  anthropic: 'Claude',
  gemini: 'Gemini',
  xai: 'Grok',
  'ollama-custom': 'Ollama endpoint',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  llamacpp: 'llama.cpp',
  apple: 'Apple Intelligence',
  codex: 'Codex CLI',
  claude: 'Claude Code',
  'gemini-cli': 'Gemini CLI'
}
const actors = {provider: 'machine', child: 'delegated', learning: 'other'}
const number = value => (typeof value === 'number' ? value : 0)
const uuidOf = (id, kind) => (isId(id) ? id.toLowerCase() : derived(kind, id))

function routeOf(view, row) {
  if (row.kind === 'provider') {
    const found = view.launch(row.call)
    const {machine, provider, model: named, effort, permission} = found?.launch ?? {}
    return {
      machine,
      provider,
      model: named,
      effort,
      permission,
      type: 'cli',
      failed: found?.settled?.receipt.outcome === 'failed',
      ms: found?.settled ? found.settled.at - found.at : 0
    }
  }
  const found = view.call(row.call)
  const {host: machine, provider, model: named, effort, type} = found?.route ?? {}
  return {
    machine,
    provider,
    model: named,
    effort,
    type,
    failed: !!found?.settled && !['answered', 'cancelled'].includes(found.settled.outcome),
    ms: found?.settled ? found.settled.at - found.at : 0
  }
}

// The counters of hub/metrics.js for one row, without its request: that is recorded by itself, as a turn does.
function countsOf(row, route) {
  const {input, output, cacheRead, cacheWrite, source} = row
  const known = typeof input === 'number' && typeof output === 'number'
  const price = row.price === 'unpriced' ? null : row.price
  const reportedCost = price?.basis === 'reported'
  const read = number(cacheRead),
    written = number(cacheWrite),
    split = read + written <= number(input)
  return {
    calls: 1,
    input: number(input),
    output: number(output),
    cost: (price?.amount ?? 0) / 1e6,
    failed: Number(route.failed),
    ms: Math.max(0, Math.round(route.ms)),
    measured: Number(known && source === 'provider'),
    cached: split ? read : 0,
    cacheWrite: split ? written : 0,
    external: Number(route.type !== 'local' || !price || reportedCost),
    unpriced: Number(!price),
    missingUsage: Number(!known),
    unavailable: 0,
    reportedCosts: Number(reportedCost),
    reportedUSD: reportedCost ? price.amount / 1e6 : 0
  }
}

// Today's counters have no word for a count that is not known, and none for cached parts that exceed their input.
const unheld = row =>
  ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'].some(key => typeof row[key] !== 'number') ||
  row.cacheRead + row.cacheWrite > row.input

// Today's meter can go on in an account that is not there yet, or that is whole.
function goesOn(group) {
  if (group === undefined) return true
  let whole = true
  taken(group, account, '', () => {
    whole = false
  })
  return whole && !!group.total && !!group.sessions
}

export function back(usage, view) {
  const usable = usage === undefined || isObject(usage)
  // Each account is judged once, as it was stored, before the meter writes into it.
  const judged = new Map()
  const open = of => {
    if (!judged.has(of)) judged.set(of, usable && goesOn(usage && Object.hasOwn(usage, of) ? usage[of] : undefined))
    return judged.get(of)
  }
  const data = {usage: structuredClone(usage)}
  const metrics = new Metrics({data, identity: id => ({id}), save() {}})
  // A call counts once: the newest row of it, at the place of the first.
  const byCall = new Map()
  for (const entry of view.activity()) if (entry.kind === 'usage') byCall.set(entry.row.call, entry)
  // Today calls the coordinator 'mac'. A requester of that kind names the machine it is.
  const coordinators = new Set(
    [...byCall.values()].filter(({row}) => row.requester.kind === 'coordinator').map(({row}) => row.requester.machine)
  )
  const unresolved = [],
    seen = new Set()

  // The meter reads the clock where it records, so the clock stands at the time of each row.
  const clock = Date.now
  try {
    for (const [call, {at, row}] of byCall) {
      const run = view.run(row.run),
        {requester} = row
      const owner = !!run && view.operation(run.operation)?.admission?.standing === 'owner'
      const of = owner ? 'owner' : requester.account
      const first = !seen.has(row.run)
      seen.add(row.run)
      const named = () =>
        unresolved.push({table: 'texts', id: call, place: 'luma.json/usage/' + of, code: 'unsupported'})
      if (!open(of)) {
        named()
        continue
      }
      if (unheld(row)) named()

      const route = routeOf(view, row)
      const connected = requester.kind === 'connection' || !!requester.origin?.connection
      const parent = run?.parent ? view.run(run.parent)?.chat : null
      const host = coordinators.has(route.machine) ? 'mac' : (route.machine ?? 'unknown')
      const local = route.type === 'local'
      const chosen = route.model && route.model !== 'undisclosed' ? route.model : null
      const label = (providers[route.provider] ?? route.provider ?? 'unknown') + (chosen ? ' · ' + chosen : '')
      const settings = execution({model: chosen, effort: route.effort, permission: route.permission})
      const info = {
        provider: route.provider === 'gemini-cli' ? 'geminiCLI' : (route.provider ?? 'unknown'),
        display: providers[route.provider] ?? route.provider ?? 'unknown',
        model: label,
        local,
        execution: settings
      }

      const chat = run?.chat ?? null
      const id = chat ? uuidOf(chat, 'usage-chat') : derived('usage-run', row.run)
      const sender = ['device', 'web'].includes(requester.kind) ? requester.id : 'mac'
      Date.now = () => at
      const {group} = metrics.entry(of, id, 'Chat')
      const entry = {
        group,
        row: {id, sender, category: chat ? 'Chat' : 'Model'},
        route: {
          actor: run?.parent ? 'delegated' : connected ? 'other' : (actors[row.kind] ?? 'luma'),
          kind: run?.kind === 'schedule' ? 'schedule' : 'chat',
          host,
          target: host,
          ...(parent ? {parentChatId: uuidOf(parent, 'usage-chat')} : {})
        }
      }
      if (first) metrics.record(entry, {requests: 1})
      metrics.record(entry, countsOf(row, route), info)
      Date.now = clock
    }
  } finally {
    Date.now = clock
  }
  return {usage: usable ? data.usage : structuredClone(usage), unresolved}
}
