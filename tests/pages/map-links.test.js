// A link of the map opened cold, or typed, names its page and its item on the hub's page and on the portal.
import assert from 'node:assert/strict'
import test from 'node:test'
import {keepLink, resumeLink, workspacePath, workspaceRoute} from '../../site/public/workspace-routes.js'
import {pageSeeds} from '../../web/engine-shell.js'
import {itemTail, parsePage} from '../../web/routes.js'

const uuid = '20000000-0000-4000-8000-00000000000a'

test('every address of the map resolves to its page', () => {
  for (const [path, screen, id] of [
    ['/notes', 'notes'],
    ['/notes/' + uuid, 'notes', uuid],
    ['/goals/rowA_-1', 'goals', 'rowA_-1'],
    ['/schedules/rowB', 'schedules', 'rowB'],
    ['/workflows/rowC', 'workflows', 'rowC'],
    ['/universes/' + uuid, 'universes', uuid]
  ]) {
    assert.equal(parsePage(path)?.screen, screen, path)
    const found = workspaceRoute('/workspace' + path)
    assert.equal(found?.id, id, path)
    assert.equal(workspacePath(found.page, id), '/workspace' + path)
    assert.equal(itemTail(screen, id), path.slice(screen.length + 1))
  }
  assert.equal(parsePage('/goals/a title'), null)
  // A machine's page, which the portal calls by another name.
  assert.equal(parsePage('/pool/mac').screen, 'pool')
  assert.equal(itemTail('pool', 'mac'), '/mac')
  assert.equal(parsePage('/pool/a b'), null)
  assert.equal(parsePage('/linked/pool/mac'), null)
  assert.deepEqual(workspaceRoute('/workspace/constellation/m-1_A'), {
    page: 'machines',
    id: 'm-1_A',
    path: '/workspace/constellation/m-1_A'
  })
  assert.equal(workspacePath('machines', 'm-1_A'), '/workspace/constellation/m-1_A')
  assert.equal(workspaceRoute('/workspace/constellation/a b'), undefined)
})

test('an address opens its item once, also where the page is mounted late', () => {
  const seeds = pageSeeds()
  seeds.linked('goals', 'rowA')
  const first = seeds.seed('goals', true)
  assert.deepEqual(first, {open: 'rowA'})
  seeds.linked('goals', 'rowA')
  assert.equal(seeds.seed('goals', false), first)
  seeds.linked('workflows', 'rowC')
  const flow = seeds.seed('workflows', true)
  assert.deepEqual(flow, {id: 'rowC'})
  seeds.linked('workflows', 'rowC')
  assert.equal(seeds.seed('workflows', false), flow)
})

test('a link to one thing is there again after sign-in', () => {
  const held = new Map()
  const storage = {
    getItem: key => held.get(key) ?? null,
    setItem: (key, value) => held.set(key, value),
    removeItem: key => held.delete(key)
  }
  globalThis.location = {pathname: '/workspace/goals/rowA'}
  globalThis.history = {state: null, replaceState: (_state, _title, path) => (location.pathname = path)}
  keepLink(storage, 1000)
  location.pathname = '/workspace/goals'
  resumeLink(storage, 2000)
  assert.equal(location.pathname, '/workspace/goals/rowA')
  assert.equal(held.size, 0)
})
