// Every address of the pages that Desktops took the place of opens Desktops.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {workspaceRoute} from '../../site/public/workspace-routes.js'
import {parsePage, screenPath} from '../../web/routes.js'

const addresses = ['remotes', 'remotes/browsers', 'remotes/desktops', 'remotes/beams', 'browsers']

test('every old address opens Desktops in the app and in the portal', () => {
  for (const address of addresses) {
    assert.equal(parsePage('/' + address)?.screen, 'desktops', address)
    assert.equal(workspaceRoute('/workspace/' + address)?.page, 'desktops', address)
  }
  assert.equal(screenPath('desktops'), '/remotes/desktops')
})
