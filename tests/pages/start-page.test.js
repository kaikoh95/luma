// Contract 6.2: what the hub answers while the first start runs, and the page that says so.
// Every value below is plain data, copied from the contract.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {dashboardCodes} from '../../hub/dashboard-codes.js'
import {startPage} from '../../hub/start-page.js'
import {watch} from '../../web/start.js'
import {clock as scripted, random} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

// 25 December 2026, 00:00 UTC.
const AT = 1798156800000

const PORT = 9143
const HOST = '127.0.0.1:' + PORT
const INSTANCE = '6f1d2c9a-3b4e-4f60-8a71-9c2d3e4f5a6b'
const COPYING = {step: 'copy', done: 1, of: 5, fault: null, ready: false}
const IMPORTING = {step: 'import.fill', done: 3, of: 5, fault: null, ready: false}
const FAULT = {step: 'copy', done: 1, of: 5, fault: {code: 'copy', needed: null, free: null}, ready: false}
const READY = {step: null, done: 5, of: 5, fault: null, ready: true}

// One request to the handler, with no socket. `handled` is what the handler returned.
async function call(handler, {method = 'GET', path, headers = {}, body} = {}) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    url: path,
    headers: {host: HOST, ...headers}
  })
  const got = {status: 200, headers: {}, text: ''}
  let done
  const ended = new Promise(resolve => (done = resolve))
  const res = {
    headersSent: false,
    setHeader: (name, value) => (got.headers[name.toLowerCase()] = value),
    writeHead(status, more = {}) {
      got.status = status
      Object.assign(got.headers, lower(more))
      return res
    },
    end(data = '') {
      got.text = String(data)
      done()
    }
  }
  const handled = handler(req, res)
  if (!handled) return {handled}
  await ended
  return {handled, ...got}
}

function host(status, {codes = dashboardCodes({bytes: random('start-page')})} = {}) {
  return {codes, handler: startPage({port: PORT, instance: INSTANCE, codes, status})}
}

// The page's fetch over the handler. What the handler leaves alone goes to `hub`, the hub that is ready.
const fetchOver =
  (handler, hub = async () => ({status: 404, text: '{}'})) =>
  async (path, {method = 'GET', headers = {}, body} = {}) => {
    const request = {method, path, headers: lower(headers), body: body === undefined ? undefined : JSON.parse(body)}
    let answer = await call(handler, request)
    if (!answer.handled) answer = await hub(request)
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => JSON.parse(answer.text)
    }
  }
const lower = from => Object.fromEntries(Object.entries(from).map(([name, value]) => [name.toLowerCase(), value]))

// The page over a status that the test sets, with a scripted clock.
function page(state, {key = async () => 'key', go = async () => {}} = {}) {
  const document = fakeDocument()
  const time = scripted({at: AT})
  const {handler} = host(() => state.now)
  const view = watch({document, fetch: fetchOver(handler), key, go, sleep: ms => time.sleep(ms)})
  return {document, time, view, text: () => document.body.textContent}
}

test('health answers 200 with the instance header while copying, while importing and after a fault', async () => {
  for (const state of [COPYING, IMPORTING, FAULT]) {
    const {handler} = host(() => state)
    const answer = await call(handler, {path: '/health'})
    assert.equal(answer.status, 200)
    assert.deepEqual(JSON.parse(answer.text), {ok: true})
    assert.equal(answer.headers['x-luma-instance'], INSTANCE)
  }
})

test('a call of a device, the relay or a page meanwhile gets 503 with a retry time, never 401 or 403 and never an empty list', async () => {
  const calls = [
    {path: '/v1/state', headers: {authorization: 'Bearer a-device-token'}},
    {path: '/v1/sessions', headers: {authorization: 'Bearer a-device-token'}},
    {method: 'POST', path: '/v1/ask', headers: {authorization: 'Bearer a-device-token'}, body: {text: 'hello'}},
    {method: 'POST', path: '/v1/pair', body: {code: '123456'}},
    {method: 'POST', path: '/v1/relay', body: {op: 'state'}},
    {method: 'POST', path: '/v1/engine', headers: {authorization: 'Bearer a-page-key'}, body: {op: 'describe'}},
    {method: 'POST', path: '/v1/host/dashboard-code', headers: {authorization: 'Bearer token.proof'}, body: {}},
    {method: 'POST', path: '/v1/dashboard-open', headers: {origin: 'http://' + HOST}, body: {}},
    {path: '/app.js'},
    {path: '/index.html'},
    {path: '/peer.html'}
  ]
  for (const state of [COPYING, IMPORTING, FAULT]) {
    const {handler} = host(() => state)
    for (const one of calls) {
      const answer = await call(handler, one)
      assert.equal(answer.status, 503, one.path)
      assert.match(String(answer.headers['retry-after']), /^[1-9]\d*$/, one.path)
      const told = JSON.parse(answer.text)
      assert.equal(told.code, 'preparing', one.path)
      assert.equal(Array.isArray(told), false)
    }
  }
})

// The words of Contract 6.2, FAULTS. `next` is the one next step.
const SENTENCES = {
  space: {says: 'Luma needs 1.5 GB more free on this disk.', next: 'Make room, then open Luma again'},
  copy: {says: 'The copy of your data could not be made. Nothing was changed.', next: 'Try again'},
  import_differs: {
    says: 'Your data could not be brought in whole. Nothing was changed.',
    next: 'Try again, and keep this message if it comes back'
  },
  // The contract gives this one no next step: a question for main is filed.
  old_data_unreadable: {says: 'Luma cannot read the file of the earlier version. It was left as it is', next: null},
  store_damaged: {
    says: "Luma's data is damaged and was left untouched.",
    next: 'Open a backup, or put the earlier data back (docs/install.md)'
  },
  store_newer: {says: 'This data was written by a newer Luma.', next: 'Install the newest version'},
  store_missing: {says: "Luma's data is not in its folder.", next: 'Put the folder back, or open a backup'},
  keys_locked: {says: 'Your data is whole.', next: 'Unlock this computer and open Luma again'},
  moved: {says: 'Luma was moved to another computer from here.', next: 'Choose which computer stays'}
}
const GIB = 1024 ** 3

test('each fault of Contract 6.2 has its sentence and one next step. keys_locked says that the data is whole', async () => {
  for (const [code, {says, next}] of Object.entries(SENTENCES)) {
    const fault = code === 'space' ? {code, needed: 4 * GIB, free: 2.5 * GIB} : {code, needed: null, free: null}
    const {document, view} = page({now: {...FAULT, fault}})
    await flush()
    view.stop()
    const alert = document.body.querySelector('.start-fault')
    assert.equal(alert.getAttribute('role'), 'alert')
    assert.equal(alert.hidden, false, code)
    assert.equal(alert.querySelector('.fault-says').textContent, says, code)
    const steps = alert.querySelectorAll('.fault-next')
    assert.equal(steps.length, 1, code)
    if (next) assert.equal(steps[0].textContent, next, code)
    else assert.equal(steps[0].hidden, true, code)
  }
  // The two codes of the host's secrets are told as keys_locked, and that says that the data is whole.
  for (const code of ['keys_locked', 'secrets_locked', 'store_key']) {
    const {handler} = host(() => ({...FAULT, fault: {code}}))
    const told = JSON.parse((await call(handler, {path: '/v1/start'})).text)
    assert.equal(told.fault.code, 'keys_locked')
    const {text, view} = page({now: {...FAULT, fault: {code}}})
    await flush()
    view.stop()
    assert.match(text(), /Your data is whole\./)
    assert.match(text(), /a backup and its recovery key open it/)
  }
})

test('a code minted before an import of ten scripted minutes ends at Home, and a second open during the import shows the same page', async t => {
  const time = scripted({at: AT})
  const codes = dashboardCodes({clock: time.now, bytes: random('ten-minutes')})
  let state = COPYING
  const handler = startPage({port: PORT, instance: INSTANCE, codes, status: () => state})
  // The hub once it is ready, with the same codes object (Contract 4H).
  const hub = async ({method, path, headers}) => {
    const key = headers.authorization?.slice(7)
    if (method === 'POST' && path === '/v1/dashboard-code' && codes.owns(key))
      return {status: 200, text: JSON.stringify({code: codes.mint({key})})}
    return {status: 401, text: '{}'}
  }
  const minted = codes.mint()

  // A browser that opens the address with the code, as web/local-key.js sees it.
  let leave
  const left = new Promise(resolve => (leave = resolve))
  const before = Object.fromEntries(
    ['window', 'location', 'history', 'sessionStorage', 'fetch'].map(name => [name, globalThis[name]])
  )
  t.after(() => Object.assign(globalThis, before))
  Object.assign(globalThis, {
    window: {},
    location: {hash: '#code=' + minted, pathname: '/', search: '', replace: leave, assign: leave},
    history: {state: null, replaceState() {}},
    sessionStorage: {removeItem() {}},
    fetch: fetchOver(handler, hub)
  })
  const {key, go} = await import('../../web/local-key.js')

  const first = await call(handler, {path: '/'})
  assert.equal(first.status, 200)
  assert.match(first.headers['content-type'], /^text\/html/)
  const document = fakeDocument()
  const view = watch({document, fetch: globalThis.fetch, key, go, sleep: ms => time.sleep(ms)})
  t.after(view.stop)
  const held = await key()
  assert.equal(codes.owns(held), true)

  // A second launch during the import: a new code, and the same page.
  state = IMPORTING
  await time.advance(120_000)
  const second = await call(handler, {path: '/'})
  assert.equal(second.status, 200)
  assert.equal(second.text, first.text)
  const other = JSON.parse(
    (await call(handler, {method: 'POST', path: '/v1/dashboard-key', body: {code: codes.mint()}})).text
  )
  assert.equal(codes.owns(other.key), true)
  // A code that nobody minted opens nothing, as on the dashboard.
  assert.equal((await call(handler, {method: 'POST', path: '/v1/dashboard-key', body: {code: 'unknown'}})).status, 401)

  await time.advance(480_000)
  assert.match(document.body.textContent, /bringing your data in/i)
  assert.equal(codes.owns(held), true)
  state = READY
  await time.advance(1000)
  const to = await left
  assert.match(to, /^\/#code=[\w-]{43}$/)
  // Home trades that code for its own key.
  assert.equal(codes.owns(codes.redeem(to.slice(7))), true)
})

test('the page goes to Home by itself when status says ready', async () => {
  const went = []
  const state = {now: IMPORTING}
  const {time, text, view} = page(state, {go: async (...given) => went.push(given)})
  await flush()
  assert.match(text(), /bringing your data in/i)
  assert.match(text(), /Step 3 of 5/)
  assert.match(text(), /Nothing is lost/)
  await time.advance(3000)
  assert.deepEqual(went, [])
  state.now = READY
  await time.advance(1000)
  await flush()
  assert.deepEqual(went, [['/', {replace: true}]])
  // It asked once a second, and asks no more.
  await time.advance(5000)
  assert.equal(went.length, 1)
  view.stop()
})

test('no answer holds a title, a name, a private path or a key', async () => {
  const planted = ['Budget for the house', 'Morgan Example', '/Users/someone/Luma', 'c2VjcmV0LWtleS1ieXRlcw']
  const [title, name, path, key] = planted
  const status = () => ({
    step: path,
    done: 2,
    of: 5,
    ready: false,
    title,
    name,
    folder: path + '/before-v1-2026-12-25',
    key,
    fault: {code: 'import_differs', needed: null, free: null, places: ['notes/' + title], message: path, name, key}
  })
  const {handler} = host(status)
  const calls = [
    {path: '/health'},
    {path: '/v1/start'},
    {path: '/'},
    {path: '/notes'},
    {path: '/start.js'},
    {path: '/start.css'},
    {path: '/local-key.js'},
    {path: '/v1/state?title=' + encodeURIComponent(title)},
    {method: 'POST', path: '/v1/dashboard-key', body: {code: key}},
    {method: 'POST', path: '/v1/ask', body: {text: title, name}}
  ]
  for (const one of calls) {
    const answer = await call(handler, one)
    for (const word of planted) {
      assert.equal(answer.text.includes(word), false, one.path)
      assert.equal(JSON.stringify(answer.headers).includes(word), false, one.path)
    }
  }
  assert.deepEqual(JSON.parse((await call(handler, {path: '/v1/start'})).text), {
    step: null,
    done: 2,
    of: 5,
    fault: {code: 'import_differs', needed: null, free: null},
    ready: false
  })
  // A page address gets the start page and its files, and no other file.
  assert.equal((await call(handler, {path: '/app.css'})).status, 503)
  assert.equal((await call(handler, {path: '/routes.js'})).status, 503)
})

test('another host name or origin is refused as on the dashboard', async () => {
  const {handler, codes} = host(() => IMPORTING)
  const paths = [
    {path: '/health'},
    {path: '/'},
    {path: '/v1/start'},
    {path: '/v1/state'},
    {method: 'POST', path: '/v1/dashboard-key', body: {code: codes.mint()}}
  ]
  const others = [
    {host: 'localhost:' + PORT},
    {host: '127.0.0.1:' + (PORT + 1)},
    {host: 'luma.example'},
    {origin: 'http://localhost:' + PORT},
    {origin: 'https://evil.example'},
    {origin: 'null'}
  ]
  for (const one of paths)
    for (const headers of others) assert.equal((await call(handler, {...one, headers})).status, 403, one.path)
  // The page's own origin passes, and so does a call without one.
  assert.equal((await call(handler, {path: '/v1/start', headers: {origin: 'http://' + HOST}})).status, 200)
  assert.equal((await call(handler, {path: '/v1/start'})).status, 200)
})
