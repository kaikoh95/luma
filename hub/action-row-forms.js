// The small makers of the rows in hub/action-rows-*.js (Contract R, Contract 5.4). It imports nothing.

export const BYTES = 'bytes in UTF-8.'
export const MAX = Number.MAX_SAFE_INTEGER
export const object = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false
})
export const chars = maxLength => ({type: 'string', maxLength})
export const bytes = maxLength => ({type: 'string', maxLength, description: 'At most ' + maxLength + ' ' + BYTES})
// What a person or an AI writes in one field. With the rest of its call it fits one request.
export const written = bytes(500_000)
export const oneWord = values => ({
  type: 'string',
  enum: values,
  maxLength: Math.max(...values.map(value => value.length))
})
export const int = (minimum, maximum) => ({type: 'integer', minimum, maximum})
export const list = (items, maxItems) => ({type: 'array', items, maxItems})
export const bool = {type: 'boolean'}
export const id = chars(64),
  cursor = chars(512),
  revision = int(1, MAX),
  position = int(0, MAX),
  wait = int(0, 25)
export const value = {type: ['string', 'number', 'boolean'], maxLength: 2000, minimum: -MAX, maximum: MAX}
export const references = {
  type: 'array',
  items: object(
    {kind: oneWord(['note', 'draft', 'media', 'universe-entry', 'automation', 'chat', 'file']), id, revision},
    ['kind', 'id']
  )
}
// Stands for the whole RESULT of Contract S, whose own validator checks it. So it closes nothing, and it is not published.
export const result = {type: 'object', properties: {state: chars(16)}, required: ['state']}

export const NONE = {connection: 'none', owner: 'none'}
export const PRESS = {connection: 'press', owner: 'none'}
export const ASKED = {connection: 'press', owner: 'when-asked'}
export const LOCAL = {local: 'yes', paired: 'yes', hosted: 'no'}
export const ALL = {local: 'yes', paired: 'yes', hosted: 'yes'}
export const typed = {agent: 'typed-tool', models: 'all', reason: 'A typed tool in plan 12, Inventory.'}

export function row(name, title, line, properties, required, over = {}) {
  return {
    id: name,
    version: 1,
    title,
    line,
    input: object(properties, required),
    result,
    effect: 'read',
    scope: 'ask',
    second: 'none',
    target: 'none',
    executors: ['coordinator'],
    review: NONE,
    timeoutMs: 10000,
    cancel: 'none',
    retry: 'safe',
    proof: ['read_back'],
    size: 'usual',
    limit: 'live',
    exposure: typed,
    door: ALL,
    family: 'none',
    freeText: [],
    ...over
  }
}
// A keyed row publishes key and separate_from. validate leaves both out again.
export function keyed(name, title, line, properties, required, over = {}) {
  return row(name, title, line, {...properties, key: chars(64), separate_from: id}, [...required, 'key'], {
    retry: 'keyed',
    cancel: 'before-effect',
    ...over
  })
}
