// Contract 5.21, THE SEALED NAMES of a linked graph: the two functions and the one migration.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {importUniverseKey, universeDecode, universeEncode} from '../../web/universe-crypto.js'
import {openNames, sealNames} from '../../web/universe-names.js'
import {random} from '../support/clock.js'

const version = '70000000-0000-4000-8000-000000000001'
const other = '70000000-0000-4000-8000-000000000002'
const names = [
  {id: '40000000-0000-4000-8000-000000000001', name: 'Home'},
  {id: '40000000-0000-4000-8000-000000000002', name: 'Démo · 二'}
]

test('names sealed for one version do not open for another. The migration text adds one column and two grants, and nothing else: read by the test, and replayed on an empty database by CI as every migration is', async () => {
  const bytes = random('names')
  const key = await importUniverseKey(new Uint8Array(bytes(32)))
  const sealed = await sealNames(key, version, names)

  assert.match(sealed, /^[A-Za-z0-9_-]{38,65536}$/, 'the form that the column checks')
  assert.equal(sealed.includes('Home'), false)
  assert.deepEqual(await openNames(key, version, sealed), names)
  assert.equal(await openNames(key, other, sealed), null)
  assert.equal(await openNames(await importUniverseKey(new Uint8Array(bytes(32))), version, sealed), null)
  assert.equal(await openNames(key, version, null), null, 'a row without names')
  assert.equal(await openNames(key, version, 'not sealed'), null)
  const changed = universeDecode(sealed)
  changed[changed.length - 1] ^= 1
  assert.equal(await openNames(key, version, universeEncode(changed)), null)

  // Only an ID and a name go in, whatever else the caller holds.
  const more = await sealNames(key, version, [{...names[0], entries: ['x']}])
  assert.deepEqual(await openNames(key, version, more), [names[0]])

  const text = readFileSync(
    new URL('../../supabase/migrations/20261224100000_luma_universe_names.sql', import.meta.url),
    'utf8'
  )
  const statements = text
    .replace(/--.*$/gm, '')
    .split(';')
    .map(one => one.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  assert.deepEqual(statements, [
    'begin',
    "alter table luma.universe add column names text null check (length(names) between 38 and 65536 and names ~ '^[A-Za-z0-9_-]+$')",
    'grant insert (names), update (names) on luma.universe to authenticated',
    'commit'
  ])
})
