// What the app and the portal both draw is styled by a sheet that both of them load.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const linked = page => [...read(page).matchAll(/href="(\/[\w-]+\.css)"/g)].map(match => match[1])

test('the unlock, the ended share, the Desktops popup, the phone preview and the terminals each have a rule in both', () => {
  const portal = new Set(linked('site/public/workspace.html'))
  const rules = linked('web/index.html')
    .filter(sheet => portal.has(sheet))
    .map(sheet => read('web' + sheet).replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n')
  const names = `screen-unlock share-ended display-options desktop-guide cr-back cr-body cr-header cr-machines
    pt-copy pt-dismiss pt-enlarge pt-head pt-request pt-stop pt-toggle pt-viewer advanced-tmux`.split(/\s+/)
  const bare = names.filter(name => !new RegExp('\\.' + name + '(?![\\w-])[^{}]*\\{').test(rules))
  assert.deepEqual(bare, [])
})
