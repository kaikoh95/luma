// The iPhone, Android and Windows apps ship in v1 as they are: what their sources name, the hub has to answer.
// Only names are read out of the sources. No line of a source is printed: a message names the name and the file.
import assert from 'node:assert/strict'
import {readdirSync, readFileSync} from 'node:fs'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const text = file => readFileSync(root + file, 'utf8')
const sources = (folder, ending) =>
  readdirSync(root + folder, {recursive: true})
    .map(name => `${folder}/${String(name).replaceAll('\\', '/')}`)
    .filter(file => file.endsWith(ending))
    .sort()

const native = [
  ...sources('ios/Luma', '.swift'),
  ...sources('ios/Shared', '.swift'),
  ...sources('ios/Widget', '.swift'),
  ...sources('android/src', '.java'),
  ...sources('android/src', '.kt'),
  ...sources('windows', '.cs').filter(file => !file.startsWith('windows/tests/'))
]

// The sub-operations and the tables of the relay: the door of the hub, the relay of the hub and the four handlers
// behind them. The envelope of a relayed request (send, clipFile, chatMessage) is answered by the portal.
const doors = ['hub/server.js', 'hub/cloud.js']
const handlers = [
  ...doors,
  'hub/sessions.js',
  'hub/goals.js',
  'hub/schedules.js',
  'hub/remote-clips.js',
  'site/lib/tasks.js'
]

const words = part => [...part.matchAll(/["']([A-Za-z]+)["']/g)].map(match => match[1])
const firsts = (source, pattern) => [...source.matchAll(pattern)].map(match => match[1])

// An operation: the value given to "op" (`"op": "x"`, `put("op", "x")`, `["op"] = "x"`, `op = "x"`, with every
// branch of a choice), the helper `packet("x"`, and the raw values of a Swift enum whose name ends in Operation.
const operationsOf = source => [
  ...firsts(source, /(?:"op"\]?\s*[:=,]|\bop\s*=(?!=))([^,;)\]\n]*)/g).flatMap(words),
  ...firsts(source, /\bpacket\("([A-Za-z]+)"/g),
  ...firsts(source, /enum \w*Operation: String[^{]*\{\s*case ([a-z, ]+)/g).flatMap(part =>
    part.split(/[, ]+/).filter(Boolean)
  )
]

// A path: the first part after `/v1/` of a written path, and the path a Swift `request("x"` is sent to.
const pathsOf = (source, file) => [
  ...firsts(source, /"\/v1\/([a-z-]+)/g),
  ...(file.endsWith('.swift') ? firsts(source, /\brequest\("([a-z]+)/g) : [])
]

// A relayed path is both: the list of Windows, the choice of Android and the cases of the iPhone.
const relayedOf = source => [
  ...firsts(source, /\bOperations\s*=\s*\[([^\]]*)\]/g).flatMap(words),
  ...firsts(source, /"\/v1\/\(([a-z|]+)\)"/g).flatMap(part => part.split('|')),
  ...firsts(source, /case ((?:"[a-z]+",? ?)+):\s*packet\["op"\] = path/g).flatMap(words)
]

test('every operation and path that the sources of the native apps name has a handler in the hub (names only are read)', () => {
  const operations = new Map()
  const paths = new Map()
  const note = (map, names, file) => {
    for (const name of names) if (!map.has(name)) map.set(name, file)
  }
  for (const file of native) {
    const source = text(file)
    const relayed = relayedOf(source)
    note(operations, [...operationsOf(source), ...relayed], file)
    note(paths, [...pathsOf(source, file), ...relayed], file)
  }

  const handledOperations = new Set()
  for (const file of handlers) {
    const source = text(file)
    for (const name of firsts(source, /\bop\s*===?\s*'(\w+)'/g)) handledOperations.add(name)
    for (const name of firsts(source, /\bcase '(\w+)':/g)) handledOperations.add(name)
    for (const name of firsts(source, /\[([^\]]*)\]\.includes\((?:\w+\??\.)*op\)/g).flatMap(words))
      handledOperations.add(name)
  }
  const handledPaths = new Set(doors.flatMap(file => firsts(text(file).replaceAll('\\', ''), /\/v1\/([a-z-]+)/g)))

  // A pattern that stops matching fails here, not silently.
  for (const platform of ['ios/', 'android/', 'windows/'])
    assert.ok(
      native.some(file => file.startsWith(platform)),
      `no source of ${platform} was found`
    )
  for (const name of ['pair', 'state', 'ask', 'sessions', 'status', 'watch', 'create', 'write', 'start', 'send'])
    assert.ok(operations.has(name), `the sources no longer name the operation ${name}`)
  for (const name of [
    'pair',
    'state',
    'ask',
    'sessions',
    'goals',
    'schedules',
    'clipboard',
    'clips',
    'jobs',
    'destinations'
  ])
    assert.ok(paths.has(name), `the sources no longer name the path /v1/${name}`)
  for (const name of ['state', 'ask', 'status'])
    assert.ok(handledOperations.has(name), `no handler of ${name} was read`)
  assert.ok(handledPaths.has('state') && handledPaths.has('ask'), 'no path of the hub was read')

  const missing = [
    ...[...operations]
      .filter(([name]) => !handledOperations.has(name))
      .map(([name, file]) => `operation ${name} (${file})`),
    ...[...paths].filter(([name]) => !handledPaths.has(name)).map(([name, file]) => `path /v1/${name} (${file})`)
  ]
  assert.deepEqual(missing, [], `without a handler in the hub: ${missing.join(', ')}`)
})
