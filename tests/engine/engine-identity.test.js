import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash, createHmac} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {
  canonical,
  sha,
  keyed,
  newId,
  operationDigest,
  operationId,
  patchDigest,
  checkKey,
  machineId
} from '../../hub/engine-identity.js'

const secret = Buffer.alloc(32, 7)
const target = {kind: 'note', id: 'note_1', revision: 'r1'}

test('equal data gives equal bytes and one digest for every requester kind', () => {
  assert.equal(canonical('e\u0301'), canonical('\u00e9'))
  const a = {b: [1, {d: 'é', c: null}], a: true}
  const b = {a: true, b: [1, {c: null, d: 'é'}]}
  assert.equal(canonical(a), '{"a":true,"b":[1,{"c":null,"d":"é"}]}')
  assert.equal(canonical(b), canonical(a))
  assert.equal(canonical({z: 1, Z: 2, _: 3}), '{"Z":2,"_":3,"z":1}')
  for (const bad of [
    undefined,
    NaN,
    Infinity,
    {a: undefined},
    [1, , 2],
    () => 1,
    new Map(),
    {'\u00e9': 1, 'e\u0301': 2}
  ])
    assert.throws(() => canonical(bad))
  let deep = 1
  for (let i = 0; i < 12; i++) deep = [deep]
  canonical(deep)
  assert.throws(() => canonical([deep]))

  assert.equal(sha(a), 'sha256:' + createHash('sha256').update(canonical(a)).digest('hex'))
  assert.equal(sha(Buffer.from('x')), 'sha256:' + createHash('sha256').update('x').digest('hex'))
  assert.equal(keyed(secret, 'key', 'k'), createHmac('sha256', secret).update('key\n"k"').digest('base64url'))
  assert.throws(() => keyed(secret, 'other', 'k'))

  const parts = {action: 'notes.draft.change', version: 1, target, input: {title: 'T'}}
  const digest = operationDigest(secret, parts)
  assert.equal(digest, keyed(secret, 'operation-digest', parts))
  // The requester is no part of the digest, whatever else the caller's object holds
  for (const kind of ['coordinator', 'web', 'device', 'schedule', 'run', 'connection'])
    assert.equal(operationDigest(secret, {...parts, requester: {kind}}), digest)

  assert.equal(patchDigest({changes: []}), patchDigest({title: null, content: null}))
  assert.equal(patchDigest({title: 'T'}), sha({title: 'T', content: null, changes: []}))
  assert.equal(
    newId('run_', bytes => Buffer.alloc(bytes, 1)),
    'run_' + Buffer.alloc(24, 1).toString('base64url')
  )
  assert.equal(newId('run_', bytes => Buffer.alloc(bytes, 1)).length, 36)
  assert.deepEqual(machineId('2b6f0cc9-04d1-4ea7-9f5e-0a8b0f3c2d11'), {
    ok: true,
    value: '2b6f0cc9-04d1-4ea7-9f5e-0a8b0f3c2d11'
  })
  assert.deepEqual(machineId('mac'), {ok: false, code: 'invalid_input', at: 'machine'})
})

test('each origin gives one operation ID, and a new key gives a new one', () => {
  const origins = key => [
    ['connection', 'conn_1', key],
    ['bridge', 'run_1', 'op_launch', key],
    ['client', 'account', 'workspace', key],
    ['schedule', 'sched', key],
    ['step', 'run_1', 0, 'none', 0, key],
    ['commit', 'draft_1', key],
    ['launch', 'run_1', 0, key]
  ]
  const seen = new Set()
  for (const origin of origins('first')) {
    const id = operationId(secret, origin)
    assert.match(id, /^op_[A-Za-z0-9_-]{32}$/)
    assert.equal(id, 'op_' + keyed(secret, 'operation-id', origin).slice(0, 32))
    assert.equal(operationId(secret, [...origin]), id)
    seen.add(id)
  }
  for (const origin of origins('second')) seen.add(operationId(secret, origin))
  assert.equal(seen.size, 14)
})

test('a key is a UUID or 22 to 64 characters of the key alphabet', () => {
  for (const key of ['2b6f0cc9-04d1-4ea7-9f5e-0a8b0f3c2d11', 'a'.repeat(22), 'A_-9'.repeat(16)])
    assert.deepEqual(checkKey(key), {ok: true})
  for (const key of [undefined, null, '', 'a'.repeat(21), 'a'.repeat(65), 'a'.repeat(21) + ' ', 5])
    assert.deepEqual(checkKey(key), {ok: false, code: 'key_required', at: 'key'})
})

test('a patch digest covers the change of a note, an automation or a file, and not where it goes', () => {
  const note = {note: 'n1', chat: 'c', base_revision: 3, title: 'T', content: 'Body', changes: [{op: 'x'}]}
  assert.equal(patchDigest(note), 'sha256:0fb7817626f8b9c8553f2a101c8bf5cbde90ccb45da64b7fada735827b4c011a')
  const automation = {name: 'Daily', steps: [{id: 'a', title: 'One'}]}
  assert.equal(patchDigest(automation), sha(automation))
  assert.notEqual(patchDigest(automation), patchDigest({name: 'Daily', steps: [{id: 'a', title: 'Two'}]}))
  assert.equal(patchDigest({find: 'a', replace: 'b'}), sha({find: 'a', replace: 'b'}))
  assert.notEqual(patchDigest({find: 'a', replace: 'b'}), patchDigest({find: 'z', replace: 'b'}))
  const left = {chat: 'c', automation: 'au1', base_revision: 2, file: 'f1', revision: 4}
  for (const input of [automation, {name: 'a.txt', content: 'x'}, {find: 'a', replace: 'b'}])
    assert.equal(patchDigest({...input, ...left}), patchDigest(input))
})

const request = {action: 'notes.draft.change', version: 1, target, input: {title: 'T'}}

test('another secret gives another operation ID and another digest for the same request', () => {
  const other = Buffer.alloc(32, 8)
  const origin = ['connection', 'conn_1', 'k'.repeat(22)]
  assert.notEqual(operationId(other, origin), operationId(secret, origin))
  assert.notEqual(operationDigest(other, request), operationDigest(secret, request))
})

test('a change of action, version, target or input changes the operation digest', () => {
  const digests = [
    request,
    {...request, action: 'notes.save'},
    {...request, version: 2},
    {...request, target: {...target, kind: 'file'}},
    {...request, target: {...target, id: 'note_2'}},
    {...request, target: {...target, revision: 'r2'}},
    {...request, input: {title: 'U'}}
  ].map(parts => operationDigest(secret, parts))
  assert.equal(new Set(digests).size, digests.length)
})

test('equal data under two labels gives two different values', () => {
  const labels = ['operation-id', 'operation-digest', 'decline', 'cursor', 'address', 'key']
  assert.equal(new Set(labels.map(label => keyed(secret, label, {a: 1}))).size, labels.length)
})

test('two equal uses in one reply have two operation IDs and one digest', () => {
  const use = place => {
    const digest = operationDigest(secret, request)
    return {digest, id: operationId(secret, ['step', 'run_1', 0, 'none', place, digest])}
  }
  const first = use(0),
    second = use(1)
  assert.equal(first.digest, second.digest)
  assert.notEqual(first.id, second.id)
})

test('a further field of a note change counts in its patch digest', () => {
  const change = {title: 'T', content: 'Body'}
  assert.notEqual(patchDigest({...change, pinned: true}), patchDigest(change))
  assert.notEqual(patchDigest({...change, pinned: true}), patchDigest({...change, pinned: false}))
})

test('the identity file uses no other file of Luma', () => {
  const source = readFileSync(new URL('../../hub/engine-identity.js', import.meta.url), 'utf8')
  const imports = [
    ...source.matchAll(
      /(?:^|\n)\s*(?:import|export)[^;\n]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g
    )
  ].map(match => match.slice(1).find(Boolean))
  assert.deepEqual(
    imports.filter(name => !name.startsWith('node:')),
    []
  )
})
