// The portal's list is local to assets(), and site/server.js only listens when it is the program, so these tests
// import it and ask assets() what it serves. Failures name files and print no source.
import assert from 'node:assert/strict'
import {basename} from 'node:path'
import test from 'node:test'
import {assets} from '../../site/server.js'

// A quoted relative or absolute address of a script or stylesheet: an import, a link or a script tag.
const address = /(["'`])((?:\.{1,2})?\/[\w./-]+\.(?:js|css))(?:\?v=\w+)?\1/g

// Built by site/build-auth.js, never committed, and served only by a portal that has accounts configured.
const built = '/auth-client.js'

let portal
function served() {
  try {
    portal ??= assets()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    assert.fail('The portal lists a name with no file: ' + basename(error.path))
  }
  return portal.pages
}

test('every name in the portal list has its file', () => {
  assert.ok(served().size)
})

test('every script and stylesheet that a served page or script names is served', () => {
  const pages = served()
  const missing = []
  for (const [path, page] of pages) {
    if (page.pdf || (page.type !== 'js' && page.type !== 'html')) continue
    for (const [, , named] of page.files.identity.toString('utf8').matchAll(address)) {
      const target = new URL(named, 'https://portal.invalid' + path).pathname
      if (target !== built && !pages.has(target)) missing.push(path + ' names ' + target)
    }
  }
  assert.deepEqual([...new Set(missing)], [])
})

test("every script and page that the portal serves names each served script and style with the version, whether it is written './name' or '/name', and a name that is not served stays as it is", () => {
  const pages = served()
  const stamp = '?v=' + portal.version
  const wrong = []
  const left = new Set()
  for (const [path, page] of pages) {
    if (page.pdf || (page.type !== 'js' && page.type !== 'html')) continue
    const text = page.files.identity.toString('utf8')
    for (const [, , named, query] of text.matchAll(/(["'])\.?(\/[a-z-]+\.(?:js|css))(\?v=\w+)?\1/g)) {
      if (!pages.has(named)) left.add(named + (query ?? ''))
      else if (query !== stamp) wrong.push(path + ' names ' + named)
    }
  }
  assert.deepEqual([...new Set(wrong)], [])
  // Served only by a portal that has accounts configured, so this one serves it to nobody.
  assert.ok(left.has(built))
})
