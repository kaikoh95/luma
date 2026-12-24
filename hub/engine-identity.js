// @ts-check
// Contract I: canonical form, digests, operation IDs and keys. Pure, and it imports no Luma file.
import {createHash, createHmac} from 'node:crypto'

const depthLimit = 12
const labels = new Set(['operation-id', 'operation-digest', 'decline', 'cursor', 'address', 'key'])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const keyForm = /^[A-Za-z0-9_-]{22,64}$/

function normal(value, depth) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'string') return JSON.stringify(value.normalize('NFC'))
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  const array = Array.isArray(value)
  if (!array && !(typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))))
    throw new TypeError('This value has no canonical form.')
  if (depth >= depthLimit) throw new TypeError('This value is nested too deep.')
  // Array.from visits holes, so a sparse array is refused like any other undefined
  if (array) return '[' + Array.from(value, item => normal(item, depth + 1)).join(',') + ']'
  const entries = Object.entries(value)
    .map(([name, item]) => [name.normalize('NFC'), item])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  if (entries.some(([name], i) => i && name === entries[i - 1][0])) throw new TypeError('Two keys are equal in NFC.')
  return '{' + entries.map(([name, item]) => JSON.stringify(name) + ':' + normal(item, depth + 1)).join(',') + '}'
}

export const canonical = value => normal(value, 0)

export const sha = value =>
  'sha256:' +
  createHash('sha256')
    .update(Buffer.isBuffer(value) ? value : canonical(value))
    .digest('hex')

export function keyed(secret, label, value) {
  if (!labels.has(label)) throw new TypeError('Unknown label.')
  return createHmac('sha256', secret)
    .update(label + '\n' + canonical(value))
    .digest('base64url')
}

export const newId = (prefix, random) => prefix + random(24).toString('base64url')

export const operationDigest = (secret, {action, version, target, input}) =>
  keyed(secret, 'operation-digest', {action, version, target, input})

export const operationId = (secret, origin) => 'op_' + keyed(secret, 'operation-id', origin).slice(0, 32)

// What the owner is shown: every field but those that say who asks, where the change goes and on what it stands. An
// input with neither name nor find is a note's, where a missing title, content or changes counts as none.
export function patchDigest(input) {
  const {key, separate_from, chat, note, automation, base_revision, file, revision, ...change} = input
  if (change.name !== undefined || change.find !== undefined) return sha(change)
  return sha({...change, title: change.title ?? null, content: change.content ?? null, changes: change.changes ?? []})
}

export const checkKey = key =>
  typeof key === 'string' && (uuid.test(key) || keyForm.test(key))
    ? {ok: true}
    : {ok: false, code: 'key_required', at: 'key'}

export const machineId = value =>
  typeof value === 'string' && uuid.test(value) ? {ok: true, value} : {ok: false, code: 'invalid_input', at: 'machine'}
