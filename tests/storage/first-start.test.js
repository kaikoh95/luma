// Contract 6.1, the first start. Every folder is made up and lies in a temporary folder of the test.
// A start "in a new process" is a start over the same folder under a new path: hostSecrets keeps one port for a real
// path in a process (Contract 4B), and a new process has none.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {openRecord} from '../../hub/engine-record.js'
import {openStore} from '../../hub/engine-store.js'
import {firstStart, putBack} from '../../hub/first-start.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {localUniverse} from '../../hub/universe-local.js'
import {importWorkspace, readToday} from '../../hub/workspace-import.js'
import {importUniverseKey, openUniverseGraph} from '../../web/universe-crypto.js'
import {deviceKeys} from '../../web/workspace-crypto.js'
import {clock, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

// 5 January 2027, 12:00 UTC
const AT = 1799150400000
const DAY = '2027-01-05'
const WRAP = random('wrap')(32).toString('base64')
const MiB = 1024 * 1024
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const hashes = value =>
  Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, sha(JSON.stringify(inner))]))

// Every file below a folder with its hash, and every folder.
function tree(dir, skip = []) {
  if (!existsSync(dir)) return null
  return readdirSync(dir, {recursive: true})
    .map(String)
    .filter(name => !skip.some(top => name === top || name.startsWith(top + '/')))
    .sort()
    .map(name => [name, statSync(join(dir, name)).isFile() ? sha(readFileSync(join(dir, name))) : 'folder'])
}

const SECRETS = {
  portal: 'portal-key-0123456789abcdef',
  device: 'device-token-0123456789abcdef',
  link: 'link-credential-0123456789abcdef',
  provider: 'provider-key-0123456789abcdef',
  tls: 'tls-key-0123456789abcdef'
}
const IMPORTED = {
  notes: [],
  memberNotes: {},
  chatRuns: [],
  chatArchives: [],
  usage: {days: {}},
  agentSettings: {mode: 'ask'},
  workflows: [],
  beamWorkflows: []
}
const PARTS = {aiProvider: 'ollama', aiModel: 'made-up'}
const KEPT = {
  accounts: [{id: 'owner', name: 'Made Up'}],
  devices: [{id: 'phone', token: SECRETS.device}],
  shares: [{id: 'share-1', to: 'member'}],
  destinations: [{id: 'destination-1'}],
  cloud: {account: 'portal-account-1', key: SECRETS.portal, localWork: {noteIds: ['n1']}},
  timers: [{id: 'timer-1', endsAt: 1}],
  pool: {size: 2},
  network: {name: 'home'},
  jobs: [{id: 'job-1', status: 'done'}],
  screenLink: {credential: SECRETS.link}
}
const data = () => ({...IMPORTED, ...KEPT, profile: {name: 'Made Up', ...PARTS}})
const FOLDERS = {
  'attachments/notes/one.bin': random('one')(5000),
  'agent-workspaces/a/run.txt': Buffer.from('made-up run'),
  'web-workspaces/b/page.txt': Buffer.from('made-up page'),
  'other/thing.txt': Buffer.from('no importer names this'),
  'secrets/ai-connections.json': Buffer.from(JSON.stringify({key: SECRETS.provider})),
  'hub.key': Buffer.from(SECRETS.tls),
  'mac-link.json': Buffer.from(JSON.stringify({credential: SECRETS.link}))
}

let count = 0
// The same folder under a new path, as a new process finds it.
function again(t, dir) {
  const next = join(tempFolder(t), 'luma-' + ++count)
  renameSync(dir, next)
  return next
}

async function profile(t, change = value => value) {
  const dir = join(tempFolder(t), 'luma-' + ++count)
  mkdirSync(dir)
  for (const [place, bytes] of Object.entries(FOLDERS)) {
    mkdirSync(join(dir, place, '..'), {recursive: true})
    writeFileSync(join(dir, place), bytes)
  }
  await localUniverse(dir).connection()
  writeFileSync(join(dir, 'luma.json'), JSON.stringify(change(data())))
  return dir
}

const LEFT = [
  {class: 'usage', id: null, place: 'luma.json/usage', code: 'invalid_input'},
  {class: 'chats', id: 'a', place: 'agent-workspaces/a/run.txt', code: 'unsupported'}
]
// The merged importWorkspace behind the arguments and the answer of Contract 6.1.
const transport = await deviceKeys()
const importer = async args => {
  const got = await importWorkspace({...args, transport, scratch: join(args.folder, 'scratch')})
  return {...got, left: LEFT}
}
const cloning = {
  free: () => 4096 * MiB,
  clone(from, to) {
    copyFileSync(from, to)
    return true
  }
}
const start = (dir, more = {}) =>
  firstStart({dir, clock: clock({at: AT}), random: random('ids'), wrapKey: WRAP, importer, disk: cloning, ...more})
const stopAt = name => step => {
  if (step === name) throw new Error('stop')
}

// The rows of the store of a folder, as [table, id].
async function rows(dir) {
  const engine = join(dir, 'engine')
  const record = await openRecord({dir: engine, secrets: hostSecrets({dir: engine, wrapKey: WRAP}), program: 'test'})
  const store = openStore({
    file: join(engine, 'engine.db'),
    key: record.secret('store'),
    id: record.storeId,
    machine: record.machine,
    program: 'test'
  })
  await store.open()
  const {items} = await store.snapshot()
  await store.close()
  return items.map(({table, id}) => [table, id])
}
const pieces = dir => tree(join(dir, 'engine', 'chunks')).map(([name]) => name)
// The folder of before without the local Universe, whose key and bytes each made-up folder makes anew.
const kept = folder => tree(folder, ['local-universe'])
// Where the report's place lies in the folder of before.
function found(folder, place) {
  const [file, ...path] = place.split('/')
  if (file !== 'luma.json' && !file.endsWith('.json')) return existsSync(join(folder, place))
  const kept = json(join(folder, file === 'luma.json' ? 'keys.json' : file))
  const [key, ...fields] = path
  let value = Object.hasOwn(kept.keys, key) ? kept.keys[key] : kept.parts[key]
  for (const field of fields) value = value?.[field]
  return value !== undefined
}

test('a new folder: no copy and no import, and the field is cleaned with a workspace and an account of its own', async t => {
  let calls = 0
  const never = async () => calls++
  const dir = join(tempFolder(t), 'none')
  const got = await start(dir, {importer: never})
  const {v1} = json(join(dir, 'luma.json'))
  assert.deepEqual(got, {state: 'new', workspace: v1.workspace, account: v1.account, folder: null, report: null})
  assert.deepEqual([v1.state, v1.folder], ['cleaned', null])
  assert.match(v1.workspace, /^[0-9a-f-]{36}$/)
  assert.match(v1.account, /^[0-9a-f-]{36}$/)
  assert.notEqual(v1.workspace, v1.account)
  assert.deepEqual(readdirSync(dir).sort(), ['engine', 'luma.json'])
  assert.deepEqual(
    [json(join(dir, 'engine', 'host.json')).workspace, json(join(dir, 'engine', 'host.json')).account],
    [v1.workspace, v1.account]
  )

  // One without any key that an importer names.
  const bare = join(tempFolder(t), 'bare')
  mkdirSync(bare)
  writeFileSync(join(bare, 'luma.json'), JSON.stringify(KEPT))
  assert.equal((await start(bare, {importer: never})).state, 'new')
  const {v1: field, ...after} = json(join(bare, 'luma.json'))
  assert.equal(field.state, 'cleaned')
  assert.deepEqual(hashes(after), hashes(KEPT))
  assert.deepEqual(readdirSync(bare).sort(), ['engine', 'luma.json'])
  assert.equal(calls, 0)
})

test('keys.json has the value of every imported key and part, and the copied folder equals its source byte for byte, before the first write of the import', async t => {
  const dir = await profile(t)
  let seen = 0
  await start(dir, {
    onStep(name) {
      if (name !== 'first.3') return
      seen++
      const folder = join(dir, 'before-v1-' + DAY)
      assert.equal(existsSync(join(dir, 'engine.part')), false)
      assert.deepEqual(json(join(folder, 'keys.json')), {v: 1, keys: IMPORTED, parts: {profile: PARTS}})
      assert.deepEqual(tree(join(folder, 'local-universe')), tree(join(dir, 'local-universe')))
      assert.ok(tree(join(folder, 'local-universe')).length > 0)
      assert.equal(json(join(dir, 'luma.json')).v1, undefined)
    }
  })
  assert.equal(seen, 1)
})

test('a stop after each step, and in the middle of step 6: the next start ends with the same rows, nothing twice, and each file of before exactly once', async t => {
  const whole = await profile(t)
  const first = await start(whole)
  assert.equal(first.state, 'imported')
  const wanted = {
    rows: await rows(whole),
    pieces: pieces(whole),
    before: kept(first.folder),
    top: readdirSync(whole).sort(),
    keys: Object.keys(json(join(whole, 'luma.json'))).sort()
  }
  assert.ok(wanted.rows.length > 0 && wanted.pieces.length > 0)
  assert.equal(new Set(wanted.rows.map(String)).size, wanted.rows.length)

  const steps = [
    'first.1',
    'first.2',
    'first.3',
    'first.4',
    'first.5.report',
    'first.5.filled',
    'first.5',
    'first.6.mark',
    'first.6.keys',
    'first.6.folders',
    'first.6'
  ]
  for (const name of steps) {
    const dir = await profile(t)
    await assert.rejects(start(dir, {onStep: stopAt(name)}), {message: 'stop'}, name)
    const next = again(t, dir)
    const got = await start(next)
    assert.equal(got.state, name === 'first.6' ? 'open' : 'imported', name)
    assert.deepEqual(await rows(next), wanted.rows, name)
    assert.deepEqual(pieces(next), wanted.pieces, name)
    assert.deepEqual(readdirSync(next).sort(), wanted.top, name)
    assert.deepEqual(kept(got.folder), wanted.before, name)
    assert.deepEqual(tree(join(got.folder, 'local-universe')), tree(join(next, 'local-universe')), name)
    assert.deepEqual(Object.keys(json(join(next, 'luma.json'))).sort(), wanted.keys, name)
    assert.equal(json(join(next, 'luma.json')).v1.state, 'cleaned', name)
  }
})

test('only engine.part is ever deleted: engine without the field is opened or gives store_damaged, and stands byte for byte', async t => {
  const dir = await profile(t)
  mkdirSync(join(dir, 'engine.part'))
  writeFileSync(join(dir, 'engine.part', 'cut'), 'from a cut try')
  const first = await start(dir)
  assert.equal(existsSync(join(dir, 'engine', 'cut')), false)
  assert.equal(existsSync(join(dir, 'engine.part')), false)

  // The field is gone, the engine stands.
  const now = json(join(dir, 'luma.json'))
  delete now.v1
  writeFileSync(join(dir, 'luma.json'), JSON.stringify(now))
  const next = again(t, dir)
  const engine = tree(join(next, 'engine'))
  const got = await start(next, {random: random('other')})
  assert.deepEqual(got, {
    state: 'open',
    workspace: first.workspace,
    account: first.account,
    folder: null,
    report: null
  })
  assert.deepEqual(json(join(next, 'luma.json')).v1, {
    workspace: first.workspace,
    account: first.account,
    state: 'cleaned',
    folder: null
  })
  assert.deepEqual(tree(join(next, 'engine')), engine)

  // An engine whose record names no workspace.
  const damaged = await profile(t)
  mkdirSync(join(damaged, 'engine'))
  writeFileSync(join(damaged, 'engine', 'host.json'), '{"v":1,"workspace":null}')
  writeFileSync(join(damaged, 'engine', 'engine.db'), 'made-up bytes')
  const before = tree(damaged)
  await assert.rejects(start(damaged), {message: 'store_damaged'})
  assert.deepEqual(tree(damaged), before)
})

test('the field without engine and without engine.part gives store_missing, never a new Luma and never a second import', async t => {
  for (const state of ['filled', 'imported', 'cleaned']) {
    let calls = 0
    const dir = await profile(t, value => ({
      ...value,
      v1: {workspace: 'w', account: 'a', state, folder: state === 'cleaned' ? null : 'before-v1-' + DAY}
    }))
    const before = tree(dir)
    await assert.rejects(start(dir, {importer: async () => calls++}), {message: 'store_missing'}, state)
    assert.deepEqual(tree(dir), before, state)
    assert.equal(calls, 0)
  }
})

test('too little space, a copy that differs and import_differs leave the old folder as it was, with their code and the bytes needed', async t => {
  const dir = await profile(t)
  const before = tree(dir)
  const today = await readToday({dir})
  const needed =
    today.files.reduce((sum, file) => sum + file.size + file.pieces * 32, 0) +
    2 * today.rows.reduce((sum, row) => sum + Buffer.byteLength(row.text), 0) +
    512 * MiB
  assert.ok(needed > 512 * MiB)

  await assert.rejects(start(dir, {disk: {...cloning, free: () => needed - 1}}), {
    message: 'space',
    needed,
    free: needed - 1
  })
  assert.deepEqual(tree(dir), before)

  // Where the disk cannot share blocks, the copy counts too.
  const copy = tree(join(dir, 'local-universe')).reduce(
    (sum, [name]) => sum + statSync(join(dir, 'local-universe', name)).size,
    0
  )
  const plain = {free: () => needed + copy - 1, clone: () => false}
  await assert.rejects(start(dir, {disk: plain}), {message: 'space', needed: needed + copy, free: needed + copy - 1})
  assert.deepEqual(tree(dir), before)

  const wrong = {
    ...cloning,
    clone(from, to) {
      writeFileSync(to, 'other bytes')
      return true
    }
  }
  await assert.rejects(start(dir, {disk: wrong}), {message: 'copy'})
  assert.deepEqual(tree(dir), before)

  const differs = async () => {
    throw Object.assign(new Error('import_differs'), {places: [['notes', 'n1']]})
  }
  await assert.rejects(start(dir, {importer: differs, disk: {...plain, free: () => needed + copy}}), {
    message: 'import_differs',
    places: [['notes', 'n1']]
  })
  // The copy of before and the cut engine.part are v1's own. Nothing of before has changed.
  const own = ['engine.part', 'before-v1-' + DAY]
  assert.deepEqual(tree(dir, own), before)
  assert.deepEqual(
    readdirSync(dir)
      .filter(name => !before.some(([place]) => place === name))
      .sort(),
    own.toSorted()
  )
  assert.deepEqual(tree(join(dir, own[1], 'local-universe')), tree(join(dir, 'local-universe')))
})

test('a key leaves luma.json only in the state imported and only where its hash is that of keys.json. Accounts, devices, grants, registration, timers, settings, jobs and local work keep their bytes', async t => {
  const dir = await profile(t)
  const named = [...Object.keys(IMPORTED), 'profile']
  const first = hashes(data())
  const seen = []
  await assert.rejects(
    start(dir, {
      onStep(name) {
        const now = json(join(dir, 'luma.json'))
        if (now.v1?.state !== 'cleaned') assert.deepEqual(hashes({...now, v1: 0}), {...first, v1: sha('0')}, name)
        seen.push(now.v1?.state)
        if (name === 'first.5') throw new Error('stop')
      }
    }),
    {message: 'stop'}
  )
  assert.deepEqual([...new Set(seen)], [undefined, 'filled', 'imported'])

  // One key and one part change before step 6, as if something had written them.
  const now = json(join(dir, 'luma.json'))
  now.usage = {days: {later: 1}}
  now.profile.aiModel = 'another'
  writeFileSync(join(dir, 'luma.json'), JSON.stringify(now))
  const next = again(t, dir)
  await start(next)
  const after = json(join(next, 'luma.json'))
  assert.deepEqual(
    named.filter(key => Object.hasOwn(after, key)),
    ['usage', 'profile']
  )
  assert.deepEqual(after.usage, {days: {later: 1}})
  assert.deepEqual(after.profile, {name: 'Made Up', aiModel: 'another'})
  assert.deepEqual(hashes(Object.fromEntries(Object.keys(KEPT).map(key => [key, after[key]]))), hashes(KEPT))
  assert.equal(after.v1.state, 'cleaned')
})

test('keys that stand there again after cleaned are kept, copied into the folder of before and named as written_later', async t => {
  const dir = await profile(t)
  const {folder} = await start(dir)
  const now = json(join(dir, 'luma.json'))
  now.notes = [{id: 'n9'}]
  now.profile.aiModel = 'another'
  writeFileSync(join(dir, 'luma.json'), JSON.stringify(now))
  const bytes = readFileSync(join(dir, 'luma.json'))

  for (const round of [1, 2]) {
    const got = await start(dir)
    assert.equal(got.state, 'open')
    assert.deepEqual(readFileSync(join(dir, 'luma.json')), bytes, 'round ' + round)
    assert.deepEqual(json(join(folder, 'later-' + DAY + '.json')), {
      v: 1,
      keys: {notes: [{id: 'n9'}]},
      parts: {profile: {aiModel: 'another'}}
    })
    assert.deepEqual(
      got.report.left.filter(row => row.code === 'written_later'),
      [
        {class: 'notes', id: null, place: 'later-' + DAY + '.json/notes', code: 'written_later'},
        {class: 'providers', id: null, place: 'later-' + DAY + '.json/profile/aiModel', code: 'written_later'}
      ]
    )
    assert.deepEqual(got.report, json(join(folder, 'report.json')))
    assert.equal(readdirSync(folder).filter(name => name.startsWith('later-')).length, 1)
  }
})

test('the folder of before has mode 0700 and holds no portal key, device token, link credential, provider key, TLS key or wrapping key', async t => {
  const dir = await profile(t)
  const {folder} = await start(dir)
  assert.equal(statSync(folder).mode & 0o777, 0o700)
  const never = [
    ...Object.values(SECRETS).map(text => Buffer.from(text)),
    Buffer.from(WRAP),
    Buffer.from(WRAP, 'base64'),
    ...readdirSync(join(dir, 'secrets')).map(name => readFileSync(join(dir, 'secrets', name))),
    ...readdirSync(join(dir, 'engine', 'secrets')).map(name => readFileSync(join(dir, 'engine', 'secrets', name)))
  ]
  const files = tree(folder).filter(([, mark]) => mark !== 'folder')
  assert.ok(files.length > 4)
  for (const [name] of files) {
    const bytes = readFileSync(join(folder, name))
    for (const secret of never) assert.equal(bytes.includes(secret), false, name)
  }
  assert.equal(existsSync(join(folder, 'secrets')), false)
})

test('after cleaned nothing that was converted lies outside the folder of before, and a file that no importer names stays where it is', async t => {
  const dir = await profile(t)
  const universe = tree(join(dir, 'local-universe'))
  const {folder} = await start(dir)
  const after = json(join(dir, 'luma.json'))
  for (const key of Object.keys(IMPORTED)) assert.equal(Object.hasOwn(after, key), false, key)
  assert.deepEqual(after.profile, {name: 'Made Up'})
  for (const place of ['attachments/notes', 'agent-workspaces']) {
    assert.equal(existsSync(join(dir, place)), false, place)
    assert.equal(existsSync(join(folder, place)), true, place)
  }
  for (const place of ['attachments/notes/one.bin', 'agent-workspaces/a/run.txt', 'web-workspaces/b/page.txt'])
    assert.deepEqual(readFileSync(join(folder, place)), FOLDERS[place])
  for (const place of ['other/thing.txt', 'secrets/ai-connections.json', 'hub.key', 'mac-link.json'])
    assert.deepEqual(readFileSync(join(dir, place)), FOLDERS[place])
  // v1 goes on reading the links of the browsers, so they stay, with a copy in the folder of before.
  const link = 'web-workspaces/b/page.txt'
  assert.deepEqual(readFileSync(join(dir, link)), FOLDERS[link])
  // v1 goes on writing into the local Universe, so it stays and its copy lies in the folder of before.
  assert.deepEqual(tree(join(dir, 'local-universe')), universe)
  assert.deepEqual(tree(join(folder, 'local-universe')), universe)
})

test('putBack over a folder that stands again brings back each saved file whose name is not in it, and keeps the newer one', async t => {
  const dir = await profile(t)
  const {folder} = await start(dir)
  mkdirSync(join(dir, 'agent-workspaces', 'b'), {recursive: true})
  writeFileSync(join(dir, 'agent-workspaces', 'b', 'new.txt'), 'written by v1')
  writeFileSync(join(folder, 'agent-workspaces', 'same.txt'), 'older')
  writeFileSync(join(dir, 'agent-workspaces', 'same.txt'), 'newer')
  await putBack({dir, folder, clock: clock({at: AT})})
  const read = place => readFileSync(join(dir, 'agent-workspaces', place), 'utf8')
  assert.deepEqual([read('a/run.txt'), read('b/new.txt'), read('same.txt')], ['made-up run', 'written by v1', 'newer'])
})

test('coordinator-move.json has exactly the v1 content after the import. Another content stops the start with moved and nothing is written', async t => {
  const dir = await profile(t)
  await start(dir, {
    onStep(name) {
      if (name === 'first.5') assert.equal(existsSync(join(dir, 'coordinator-move.json')), false)
    }
  })
  assert.equal(readFileSync(join(dir, 'coordinator-move.json'), 'utf8'), '{"v1":true}')
  // v1 passes over its own mark.
  assert.equal((await start(dir)).state, 'open')

  for (const [name, text] of [
    ['coordinator-move.json', '{"v1":true}\n'],
    ['coordinator-move.json', '{"to":"another computer"}'],
    ['.move-source', '']
  ]) {
    const other = await profile(t)
    writeFileSync(join(other, name), text)
    const before = tree(other)
    await assert.rejects(start(other), {message: 'moved'}, name)
    assert.deepEqual(tree(other), before, name)
  }
})

test('putBack, then a start: the same IDs, counts and hashes. The first engine stands aside under a dated name, and the local Universe opens with the key that stayed in its place', async t => {
  const dir = await profile(t)
  const old = {data: hashes(data()), tree: tree(dir, ['luma.json'])}
  const key = (await localUniverse(dir).connection()).dataKey
  const first = await start(dir)
  const wanted = {rows: await rows(dir), pieces: pieces(dir), counts: first.report.counts}
  const engine = tree(join(dir, 'engine'))
  // v1 wrote into the local Universe since.
  writeFileSync(join(dir, 'local-universe', 'graph.json'), 'written by v1')

  const {aside} = await putBack({dir, folder: first.folder, clock: clock({at: AT})})
  assert.equal(aside, join(dir, 'engine-aside-' + DAY))
  assert.deepEqual(tree(aside), engine)
  assert.equal(existsSync(join(dir, 'engine')), false)
  assert.deepEqual(hashes(json(join(dir, 'luma.json'))), old.data)
  assert.equal(readFileSync(join(dir, 'coordinator-move.json'), 'utf8'), '{"v1":true}')
  const own = ['luma.json', 'coordinator-move.json', 'engine-aside-' + DAY, 'before-v1-' + DAY]
  assert.deepEqual(tree(dir, own), old.tree)
  assert.equal(
    readFileSync(join(first.folder, 'replaced-' + DAY, 'local-universe', 'graph.json'), 'utf8'),
    'written by v1'
  )

  const next = again(t, dir)
  const second = await start(next)
  assert.equal(second.state, 'imported')
  assert.notEqual(second.folder, join(next, 'before-v1-' + DAY))
  assert.deepEqual(await rows(next), wanted.rows)
  assert.deepEqual(pieces(next), wanted.pieces)
  assert.deepEqual(second.report.counts, wanted.counts)
  assert.deepEqual(json(join(second.folder, 'keys.json')), json(join(next, 'before-v1-' + DAY, 'keys.json')))
  assert.deepEqual(tree(join(next, 'engine-aside-' + DAY)), engine)

  const local = await localUniverse(next).connection()
  assert.equal(local.dataKey, key)
  assert.ok(await openUniverseGraph(await importUniverseKey(local.dataKey), local.store.read().row))
})

test('each item left behind is found in the folder of before under the place that the report names', async t => {
  const dir = await profile(t)
  const {folder, report} = await start(dir)
  assert.deepEqual(report.left, LEFT)
  for (const {place} of report.left) assert.equal(found(folder, place), true, place)
  assert.equal(found(folder, 'luma.json/absent'), false)
  assert.deepEqual(Object.keys(report), ['v', 'at', 'counts', 'left', 'waiting', 'bytes'])
  assert.deepEqual([report.v, report.at], [1, '2027-01-05T12:00:00.000Z'])
  assert.ok(report.bytes > 5000)

  const now = json(join(dir, 'luma.json'))
  now.usage = {days: {later: 1}}
  writeFileSync(join(dir, 'luma.json'), JSON.stringify(now))
  const later = (await start(dir)).report.left
  assert.equal(later.length, LEFT.length + 1)
  for (const {place} of later) assert.equal(found(folder, place), true, place)
})

test('two folders get two workspace IDs, and neither comes from the portal account, a name or a path', async t => {
  const draw = random('shared')
  const one = await start(join(tempFolder(t), 'same'), {random: draw})
  const two = await start(join(tempFolder(t), 'same'), {random: draw})
  assert.equal(new Set([one.workspace, one.account, two.workspace, two.account]).size, 4)

  // The same bytes of the random port give the same IDs, whatever the account, the name and the path are.
  const named = change => profile(t, value => ({...value, ...change}))
  const a = await start(await named({}), {random: random('fixed')})
  const b = await start(await named({cloud: {account: 'another-account'}, profile: {name: 'Another', ...PARTS}}), {
    random: random('fixed')
  })
  assert.deepEqual([b.workspace, b.account], [a.workspace, a.account])
  const c = await start(await named({}), {random: random('other')})
  assert.notEqual(c.workspace, a.workspace)
  assert.notEqual(c.account, a.account)
})

test('the wrapping key is handed in for engine.part and again for engine', async t => {
  const dir = await profile(t)
  let part = null
  await start(dir, {
    async onStep(name) {
      if (name !== 'first.4') return
      // A port of this folder exists, made with the key: without one it could not be opened.
      part = await hostSecrets({dir: join(dir, 'engine.part')}).get('machine')
      assert.equal(json(join(dir, 'engine.part', 'secrets', 'engine-connections.json')).method, 'keychain')
    }
  })
  assert.match(part, /^[0-9a-f-]{36}$/)
  assert.deepEqual(readdirSync(join(dir, 'engine', 'secrets')), ['engine-connections.json'])
  assert.equal(await hostSecrets({dir: join(dir, 'engine')}).get('machine'), part)

  // Without the key the same file stays shut.
  const next = again(t, dir)
  await assert.rejects(hostSecrets({dir: join(next, 'engine')}).get('machine'), {message: 'secrets_locked'})
})

test('a new folder that is cut before its engine stands starts as new again and never answers store_missing', async t => {
  const record = dir => json(join(dir, 'engine', 'host.json'))
  const dir = join(tempFolder(t), 'cut')
  const first = await start(dir)
  assert.deepEqual([record(dir).workspace, record(dir).account], [first.workspace, first.account])

  // Cut before the rename: engine.part stands, and neither engine nor the field.
  renameSync(join(dir, 'engine'), join(dir, 'engine.part'))
  unlinkSync(join(dir, 'luma.json'))
  const second = again(t, dir)
  const got = await start(second, {random: random('other')})
  assert.equal(got.state, 'new')
  assert.notEqual(got.workspace, first.workspace)
  assert.deepEqual([record(second).workspace, record(second).account], [got.workspace, got.account])
  assert.deepEqual(readdirSync(second).sort(), ['engine', 'luma.json'])
  assert.deepEqual(json(join(second, 'luma.json')).v1, {
    workspace: got.workspace,
    account: got.account,
    state: 'cleaned',
    folder: null
  })

  // Cut after the rename: engine stands, and the field was never written.
  unlinkSync(join(second, 'luma.json'))
  const third = again(t, second)
  const engine = tree(join(third, 'engine'))
  const open = await start(third, {random: random('third')})
  assert.deepEqual(open, {state: 'open', workspace: got.workspace, account: got.account, folder: null, report: null})
  assert.deepEqual(tree(join(third, 'engine')), engine)
  assert.equal((await start(third)).state, 'open')
})

test('the tools that the owner approved still stand with their server after the first start and after a second one', async t => {
  const server = {id: 'server-1', name: 'Shelves', endpoint: 'http://127.0.0.1:4100/mcp'}
  const dir = await profile(t, value => ({
    ...value,
    agentConnectors: [server],
    agentSettings: {
      tools: ['mcp.kept', 'mcp.gone'],
      connectors: {'mcp.kept': 'server-1', 'mcp.gone': 'server-removed', 'mcp.not-approved': 'server-1'}
    }
  }))
  const expected = [{...server, tools: ['mcp.kept']}]
  await start(dir)
  assert.deepEqual(json(join(dir, 'luma.json')).agentConnectors, expected)
  const next = again(t, dir)
  await start(next)
  assert.deepEqual(json(join(next, 'luma.json')).agentConnectors, expected)
})
