// Contract 6.1: the first start takes the keys of the importers out of luma.json, so nothing live may read them there.
import assert from 'node:assert/strict'
import {readdirSync, readFileSync} from 'node:fs'
import test from 'node:test'
import {importers} from '../../hub/workspace-import.js'

const folder = new URL('../../hub/', import.meta.url)
const may = name => name.startsWith('import-') || name === 'first-start.js' || name === 'portable.js'

test('no file of hub/ but the importers, the first start and the exchange names a key that an importer takes', () => {
  const keys = importers.flatMap(importer => importer.keys)
  const fields = importers.flatMap(importer =>
    Object.entries(/** @type {any} */ (importer).parts ?? {}).flatMap(([key, names]) =>
      names.map(name => key + '\\??\\.' + name)
    )
  )
  const named = new RegExp(
    `\\bdata\\??(\\.(${keys.join('|')})\\b|\\[['"](${keys.join('|')})['"]\\])|\\b(${fields.join('|')})\\b`
  )
  // The place only: a line can hold model instructions.
  const found = readdirSync(folder)
    .filter(name => name.endsWith('.js') && !may(name))
    .flatMap(name =>
      readFileSync(new URL(name, folder), 'utf8')
        .split('\n')
        .flatMap((line, index) => (named.test(line) ? [`hub/${name}:${index + 1}`] : []))
    )
  assert.deepEqual(found, [])
})
