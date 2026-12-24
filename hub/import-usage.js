// @ts-check
// Contract 5.4, IMPORT of what the earlier version counted, and Contract 5.10, THE IMPORTED BLOCK. The key usage comes
// in whole as one row that nothing of the engine writes again.
import {addRow, isObject, textSha, unread} from './workspace-import.js'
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
