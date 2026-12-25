// The viewer's buttons carry icons by name (web/desktop-view.js). Every name exists, and both pages that load the
// viewer hand it the drawings of web/icons.js: the portal once gave it one drawing for every name.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import icons from '../../web/icons.js'
import {desktopKeyboard} from '../../web/assist.js'

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')

test('each icon the viewer and the Desktops cards name is drawn, on the portal and in the app', () => {
  const named = ['web/desktop-view.js', 'web/sidebar.js'].flatMap(path =>
    [...read(path).matchAll(/\bicon(?:\?\.)?\('([A-Za-z0-9]+)'/g)].map(found => found[1])
  )
  for (const name of ['Monitor', 'Ellipsis', 'Copy', 'Clipboard']) assert.ok(named.includes(name), name)
  assert.deepEqual(
    named.filter(name => !icons[name]),
    []
  )
  for (const page of ['site/public/workspace.js', 'web/app.js']) {
    const source = read(page)
    assert.match(source, /import icons from '\.?\/icons\.js'/, page)
    assert.match(source, /icons\[(name|key)\]/, page)
  }
  // The portal's sheet hides drawings in a bar on a narrow screen; the viewer's buttons say otherwise.
  assert.match(read('web/desktop-view.css'), /\.desk-controls svg\{display:block;/)
})

test('the keyboard row of a phone is not replaced by the on-screen keyboard when its place is measured', () => {
  let replaced = 0
  const deck = {hidden: false, clientWidth: 390, querySelector: () => null, replaceChildren: () => replaced++}
  desktopKeyboard({}, {}, deck, () => {}).resize()
  assert.equal(replaced, 0)
})
