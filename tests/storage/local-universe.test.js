// Contract 5.21, the strict rule of localUniverse: never a fresh graph where one may have been. The folder is
// made up and holds nothing of a person.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync, readFileSync, readdirSync, rmSync, statSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {localUniverse} from '../../hub/universe-local.js'
import {newUniverse} from '../../web/universe-client.js'
import {importUniverseKey, openUniverseGraph, sealUniverseGraph} from '../../web/universe-crypto.js'
import {random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
// Every file below a folder with its hash.
const filesOf = dir =>
  readdirSync(dir, {recursive: true})
    .map(String)
    .filter(name => statSync(join(dir, name)).isFile())
    .sort()
    .map(name => [name, sha(readFileSync(join(dir, name)))])
const graphPath = dir => join(dir, 'local-universe', 'graph.json')
const keyPath = dir => join(dir, 'secrets', 'local-universe-connections.json')
const markPath = dir => join(dir, 'local-universe', '.new')
const locked = {status: 503, message: 'The local Universe cannot be opened on this machine.'}

test('the first use on an empty folder works as today', async t => {
  const dir = tempFolder(t)
  const local = localUniverse(dir)
  assert.equal(local.exists(), false)
  const first = await local.connection()
  assert.equal(local.exists(), true)
  assert.match(first.store.read().scope, /^luma-local:[0-9a-f-]{36}$/)
  assert.deepEqual(readdirSync(join(dir, 'local-universe')), ['graph.json'])
  const graph = await openUniverseGraph(await importUniverseKey(first.dataKey), first.store.read().row)
  assert.deepEqual(graph, newUniverse())
})

test('the first use on an empty folder: an encrypted graph opens and saves an entry, and opens again with the key of that machine', async t => {
  const dir = tempFolder(t)
  const first = await localUniverse(dir).connection()
  const key = await importUniverseKey(first.dataKey)
  const version = '00000000-0000-4000-8000-000000000001'
  const graph = {...newUniverse(), entries: [{id: version, title: 'Saved', text: 'Synthetic.'}]}
  first.store.write({
    expected: first.store.read().row.version,
    version,
    ciphertext: await sealUniverseGraph(key, version, graph)
  })
  assert.equal(readFileSync(graphPath(dir)).includes('Synthetic.'), false)

  const again = await localUniverse(dir).connection()
  assert.deepEqual([again.dataKey, again.store.read().row.version], [first.dataKey, version])
  const read = await openUniverseGraph(await importUniverseKey(again.dataKey), again.store.read().row)
  assert.deepEqual(read.entries, graph.entries)
})

test('with strict a key without a graph and a graph without a key: locked, and no file is written. The first use on an empty folder works, also when it was cut after the key.', async t => {
  await t.test('a key without a graph', async t => {
    const dir = tempFolder(t)
    await localUniverse(dir).connection()
    rmSync(graphPath(dir))
    const before = filesOf(dir)
    await assert.rejects(localUniverse(dir).connection(), locked)
    assert.deepEqual(filesOf(dir), before)
    assert.equal(existsSync(graphPath(dir)), false)
  })

  await t.test('a graph without a key', async t => {
    const dir = tempFolder(t)
    await localUniverse(dir).connection()
    rmSync(keyPath(dir))
    const before = filesOf(dir)
    await assert.rejects(localUniverse(dir).connection(), locked)
    assert.deepEqual(filesOf(dir), before)
    assert.equal(existsSync(keyPath(dir)), false)
  })

  await t.test('cut after the key', async t => {
    const dir = tempFolder(t)
    // The key store answers for the new key and is gone before the graph is made.
    const wrapKey = random('wrap')(32).toString('base64')
    let asked = 0
    const cut = async () => {
      if (++asked > 1) throw new Error('cut')
      return {key: wrapKey}
    }
    await assert.rejects(localUniverse(dir, cut).connection(), {status: 503})
    assert.deepEqual(
      [existsSync(keyPath(dir)), existsSync(graphPath(dir)), existsSync(markPath(dir))],
      [true, false, true]
    )

    const local = await localUniverse(dir, async () => ({key: wrapKey})).connection()
    assert.deepEqual(readdirSync(join(dir, 'local-universe')), ['graph.json'])
    const graph = await openUniverseGraph(await importUniverseKey(local.dataKey), local.store.read().row)
    assert.deepEqual(graph, newUniverse())
  })
})
