import assert from 'node:assert/strict'
import test from 'node:test'
import {readdirSync, readFileSync} from 'node:fs'

// Some scripts are read by no type check, no lint and no test, and one that does not parse stops its whole page.
// A module is parsed before what it imports is run, and the import added here throws: no body of a script runs.
const STOP = "\nimport 'data:text/javascript,throw 0'"

test('every script of web/ and site/public/ parses as a module', async () => {
  for (const folder of ['../../web/', '../../site/public/']) {
    const at = new URL(folder, import.meta.url)
    for (const name of readdirSync(at).filter(name => name.endsWith('.js'))) {
      const source = readFileSync(new URL(name, at), 'utf8')
      // Only the kind and the words of the fault are told, never a line of the source.
      const fault = await import('data:text/javascript,' + encodeURIComponent(source + STOP)).catch(error => error)
      assert.ok(fault?.name !== 'SyntaxError', `${name}: ${fault?.message}`)
    }
  }
})
