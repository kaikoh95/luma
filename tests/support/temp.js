// @ts-check
import {mkdtempSync, realpathSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

/**
 * A folder of this test's own, removed when the test ends.
 * @param {import('node:test').TestContext} t
 */
export function tempFolder(t) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'luma-test-')))
  t.after(() => rmSync(folder, {recursive: true, force: true}))
  return folder
}
