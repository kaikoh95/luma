// The dashboard's own key (web/local-key.js) where the browser opens no tab. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'

test('where no tab opens, the page itself goes there with a code of its own', async t => {
  const went = []
  const names = ['window', 'location', 'history', 'sessionStorage', 'fetch']
  const before = Object.fromEntries(names.map(name => [name, globalThis[name]]))
  t.after(() => Object.assign(globalThis, before))
  const answers = {'/v1/dashboard-key': {key: 'key'}, '/v1/dashboard-code': {code: 'next'}}
  Object.assign(globalThis, {
    window: {open: () => null},
    location: {hash: '#code=first', pathname: '/', search: '', assign: to => went.push(to)},
    history: {state: null, replaceState() {}},
    sessionStorage: {removeItem() {}},
    fetch: async path => ({ok: true, status: 200, json: async () => answers[path]})
  })
  const {openTab} = await import('../../web/local-key.js')
  await openTab('/notes')
  assert.deepEqual(went, ['/notes#code=next'])
})
