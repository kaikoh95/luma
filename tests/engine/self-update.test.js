import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {engineParts} from '../../hub/engine-parts.js'
import {createUpdater, newer, pick, updateDoors} from '../../hub/self-update.js'
import {tempFolder} from '../support/temp.js'

const IMAGE = Buffer.from('a disk image')
const asset = {
  name: 'Luma-macOS-arm64.dmg',
  size: IMAGE.length,
  digest: 'sha256:' + createHash('sha256').update(IMAGE).digest('hex')
}
const release = {tag_name: 'v999.0.0', draft: false, prerelease: false, assets: [asset]}

// An updater for an app in a temporary folder. Nothing runs and nothing is asked of the network.
async function updater(t, {download, verifies = true, view, busy} = {}) {
  const folder = tempFolder(t)
  const root = join(folder, 'Luma.app/Contents/Resources')
  const dir = join(folder, 'profile')
  mkdirSync(join(root, 'mac'), {recursive: true})
  mkdirSync(dir)
  writeFileSync(join(root, 'mac/self-update.sh'), '')
  const fetched = []
  const ran = []
  const spawned = []
  const made = createUpdater({
    hub: {},
    dir,
    port: 1,
    view,
    busy,
    system: {platform: 'darwin', arch: 'arm64', env: {LUMA_MAC: '1'}, root},
    fetcher: async url => {
      fetched.push(url)
      if (url.startsWith('https://api.github.com/')) return {ok: true, json: async () => release}
      return download ?? {status: 200, body: [IMAGE]}
    },
    run: async (file, args) => {
      ran.push(args[0])
      if (args[0] === '-d') return {stdout: 'designated => identifier "local.luma.mac"\n'}
      if (args[0] === '--verify' && !verifies) throw new Error('another signer')
      if (file.endsWith('ditto')) mkdirSync(args[1])
      return {stdout: args[1] === 'CFBundleIdentifier' ? 'local.luma.mac\n' : '999.0.0\n'}
    },
    spawn: (...given) => {
      spawned.push(given)
      return {once() {}, unref() {}}
    }
  })
  t.after(() => made.close())
  await made.start()
  return {made, fetched, ran, spawned}
}

async function ended(made) {
  while (made.state().updating && !made.quit()) await new Promise(done => setImmediate(done))
}

test('only a higher version of three numbers is newer', () => {
  assert.equal(newer('1.10.0', '1.9.0'), true)
  for (const [a, b] of [
    ['1.9.0', '1.9.0'],
    ['1.8.9', '1.9.0'],
    ['2.0', '1.9.0'],
    ['2.0.0-beta', '1.9.0'],
    ['v2.0.0', '1.9.0']
  ])
    assert.equal(newer(a, b), false, a)
})

test('a release is offered only when it is final and holds the disk image with its checksum', () => {
  assert.deepEqual(pick(release, '1.2.0'), {version: '999.0.0', sha: asset.digest.slice(7), size: IMAGE.length})
  for (const odd of [
    {draft: true},
    {prerelease: true},
    {assets: [{...asset, digest: null}]},
    {assets: [{...asset, name: 'Luma.dmg'}]}
  ])
    assert.equal(pick({...release, ...odd}, '1.2.0'), null)
})

test('a redirect to another host is not followed', async t => {
  const download = {status: 302, headers: new Headers({location: 'https://elsewhere.example/Luma.dmg'})}
  const {made, fetched, spawned} = await updater(t, {download})
  made.update({version: '999.0.0'})
  await ended(made)
  assert.equal(made.state().failed, true)
  assert.equal(fetched.length, 2)
  assert.equal(spawned.length, 0)
})

test('a wrong checksum or another signer ends before the script starts', async t => {
  const wrong = await updater(t, {download: {status: 200, body: [Buffer.from('a disk imagf')]}})
  const other = await updater(t, {verifies: false})
  for (const {made, spawned} of [wrong, other]) {
    made.update({version: '999.0.0'})
    await ended(made)
    assert.equal(made.state().failed, true)
    assert.equal(made.quit(), false)
    assert.equal(spawned.length, 0)
  }
  assert.equal(wrong.ran.includes('attach'), false)
  assert.equal(other.ran.includes('--verify'), true)
  const good = await updater(t)
  good.made.update({version: '999.0.0'})
  await ended(good.made)
  assert.equal(good.made.quit(), true)
  assert.equal(good.spawned.length, 1)
})

test('opening the account menu asks for a newer version, at most once a minute', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 1_000_000})
  const {made, fetched} = await updater(t)
  assert.equal((await made.fresh()).version, '999.0.0')
  assert.equal(fetched.length, 1)
  t.mock.timers.tick(60_000)
  await made.fresh()
  await made.fresh()
  assert.equal(fetched.length, 2)
})

test('while something runs, an update needs the word to stop it', async t => {
  const view = {recent: () => [{run: 'one'}], run: () => ({state: 'running'})}
  const {made} = await updater(t, {view})
  assert.equal(made.state().running, true)
  assert.throws(() => made.update({version: '999.0.0'}), {status: 409})
  made.update({version: '999.0.0', stop: true})
  await ended(made)
  assert.equal(made.quit(), true)
})

test("the coordinator's word is checked against a new look, and work of the coordinator counts as running", async t => {
  let working = true
  const {made, fetched} = await updater(t, {busy: () => working})
  assert.deepEqual(made.told(), {
    version: made.told().version,
    can: true,
    running: true,
    updating: false,
    failed: false
  })
  await assert.rejects(made.asked({version: '998.0.0', stop: true}), {code: 'update_not_offered'})
  assert.equal(fetched.length, 2)
  await assert.rejects(made.asked({version: '999.0.0'}), {code: 'luma_running'})
  working = false
  made.watch(null, () => true)
  assert.equal(made.told().running, true)
  made.watch(null, () => false)
  await made.asked({version: '999.0.0'})
  await ended(made)
  assert.equal(made.quit(), true)
})

test('the doors take the owner in the app and the portal, and no member or connected program', async () => {
  const doors = updateDoors({fresh: async () => 'state', update: () => 'started'}, {ask: () => 'asked'})
  const owner = {kind: 'device', origin: 'none', account: {standing: 'owner'}}
  const member = {...owner, account: {standing: 'member'}}
  const connection = {...owner, kind: 'connection'}
  for (const [name, answer] of [
    ['update.state', 'state'],
    ['update.start', 'started']
  ]) {
    const ask = (via, requester) => doors[name].run({channel: {via}, requester, input: {}})
    for (const via of ['app', 'portal']) {
      assert.equal(await ask(via, owner), answer)
      for (const requester of [member, connection]) await assert.rejects(ask(via, requester), {code: 'not_owner'})
    }
    await assert.rejects(ask('mcp', owner), {code: 'not_owner'})
  }
  const other = requester => doors['update.start'].run({channel: {via: 'app'}, requester, input: {machine: 'm1'}})
  assert.equal(await other(owner), 'asked')
  for (const requester of [member, connection]) await assert.rejects(other(requester), {code: 'not_owner'})
})

test('no action of the registry starts an update, so no AI and no schedule has it', () => {
  const ids = engineParts.registry([...engineParts.toolRows, ...engineParts.todayRows]).actions.map(row => row.id)
  assert.ok(ids.length)
  assert.equal(ids.includes('update.start'), false)
})

test('the release still makes what the updater looks for', () => {
  const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
  assert.match(read('scripts/build-release.py'), /^DMG = "Luma-macOS-arm64\.dmg"$/m)
  assert.match(read('scripts/package-downloads.py'), /^APP = "Luma\.app"$/m)
  assert.match(read('mac/Launcher/Info.plist'), /<key>CFBundleIdentifier<\/key><string>local\.luma\.mac<\/string>/)
})
