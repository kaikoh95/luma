// Contract 5.19, READING A PAGE: the reader alone, over a made-up server and a made-up resolver. No network.
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {test} from 'node:test'
import {createSurfaces} from '../hub/engine-surfaces.js'
import {createPageReader, linkElsewhere, linkReasons, pageRequest} from '../hub/page-read.js'
import {clock as scripted} from './support/clock.js'

const AT = 1_796_083_200_000
const html = body => ({
  status: 200,
  headers: {'content-type': 'text/html; charset=utf-8'},
  body: Buffer.from('<html><body>' + body + '</body></html>')
})
const to = location => ({status: 302, headers: {location}, body: Buffer.alloc(0)})
const status = code => ({status: code, headers: {'content-type': 'text/html'}, body: Buffer.from('<p>No.</p>')})

// The made-up server: {address: reply | (call) => reply | 'hold'}. It keeps every request that reached it.
function world(pages, {names = {}} = {}) {
  const clock = scripted({at: AT}),
    requests = [],
    resolved = []
  const reader = createPageReader({
    clock,
    surfaces: createSurfaces({portal: 'https://luma.example.com', hosts: []}),
    async resolve(host) {
      resolved.push(host)
      const answers = names[host]
      const ip = answers
        ? answers[Math.min(answers.length, resolved.filter(one => one === host).length) - 1]
        : '93.0.0.1'
      if (ip === 'private') throw new Error('Unavailable address')
      return ip
    },
    request(call) {
      requests.push(call)
      const page = pages['https://' + call.host + call.path]
      if (page === 'hold')
        return new Promise((_, reject) =>
          call.signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true})
        )
      if (!page) return Promise.resolve(status(404))
      return Promise.resolve(typeof page === 'function' ? page(call) : page)
    }
  })
  // Lets a read run and moves the clock until it has answered.
  const read = async (address, options = {}) => {
    const pending = reader.fetch(address, options)
    let settled = false
    pending.then(() => (settled = true))
    for (let n = 0; n < 40 && !settled; n++) await clock.advance(1000)
    return pending
  }
  return {clock, reader, requests, resolved, read}
}
const no = (code, reason) => ({ok: false, code, reason})
const asked = w => w.requests.map(call => 'https://' + call.host + call.path)

test("a short link over three origins is read, with the origin of the last. Six steps, a loop, a step down to http, one to a private host, one to Luma's own surface and a name that resolves anew to a private address are each stopped before the request", async () => {
  const chain = n => 'https://chain.example.com/' + n
  const w = world(
    {
      'https://sho.rt/abc': to('https://mid.example.com/go'),
      'https://mid.example.com/go': to('https://end.example.com/page'),
      'https://end.example.com/page': html('<h1>Arrived</h1><p>The page.</p>'),
      ...Object.fromEntries([0, 1, 2, 3, 4, 5].map(n => [chain(n), to(chain(n + 1))])),
      [chain(6)]: html('Too far.'),
      'https://loop.example.com/a': to('https://loop.example.com/b'),
      'https://loop.example.com/b': to('/a'),
      'https://down.example.com/a': to('http://plain.example.com/a'),
      'https://inner.example.com/a': to('https://printer.local/a'),
      'https://own.example.com/a': to('https://luma.example.com/notes'),
      'https://turn.example.com/a': to('https://other.example.com/a'),
      'https://other.example.com/a': to('https://turn.example.com/b'),
      'https://turn.example.com/b': html('Inside.')
    },
    {names: {'turn.example.com': ['93.0.0.7', 'private'], 'end.example.com': ['93.0.0.9']}}
  )
  const got = await w.read('https://sho.rt/abc')
  assert.equal(got.ok, true)
  assert.deepEqual(got.hops, ['https://sho.rt', 'https://mid.example.com', 'https://end.example.com'])
  assert.equal(got.address, 'https://end.example.com/page')
  assert.equal(got.text.split('\n')[0], 'Read at https://end.example.com')
  assert.match(got.text, /Arrived/)
  assert.match(got.text, /The page\./)
  assert.equal(got.at, AT)
  assert.match(got.sha, /^sha256:[0-9a-f]{64}$/)
  assert.ok(got.bytes > 0)
  // The connection goes to the address that was resolved for the check, under the name it was asked for.
  assert.deepEqual(w.requests.at(-1).address, '93.0.0.9')
  assert.equal(w.requests.at(-1).host, 'end.example.com')

  const stopped = async (address, last) => {
    const from = w.requests.length
    assert.deepEqual(await w.read(address), no('unsupported', 'redirect'), address)
    assert.deepEqual(asked(w).slice(from).at(-1), last, address)
    return w.requests.length - from
  }
  assert.equal(await stopped(chain(0), chain(5)), 6)
  assert.equal(await stopped('https://loop.example.com/a', 'https://loop.example.com/b'), 2)
  assert.equal(await stopped('https://down.example.com/a', 'https://down.example.com/a'), 1)
  assert.equal(await stopped('https://inner.example.com/a', 'https://inner.example.com/a'), 1)
  assert.equal(await stopped('https://own.example.com/a', 'https://own.example.com/a'), 1)
  assert.equal(await stopped('https://turn.example.com/a', 'https://other.example.com/a'), 2)
  assert.equal(w.resolved.filter(host => host === 'turn.example.com').length, 2)
})

test('no cookie, no referrer and no name of the owner reaches the made-up server', async () => {
  const w = world({
    'https://sho.rt/abc': {status: 302, headers: {location: 'https://end.example.com/page', 'set-cookie': 'id=1'}},
    'https://end.example.com/page': html('Here.')
  })
  assert.equal((await w.read('https://sho.rt/abc', {run: 'run_1'})).ok, true)
  assert.equal(w.requests.length, 2)
  for (const call of w.requests) {
    assert.deepEqual(Object.keys(call).sort(), ['address', 'headers', 'host', 'limit', 'path', 'signal'])
    assert.deepEqual(Object.keys(call.headers).sort(), ['Accept', 'Accept-Encoding', 'User-Agent'])
    assert.doesNotMatch(JSON.stringify(call.headers), /cookie|referer|authorization|run_1|id=1|sho\.rt/i)
    assert.equal(call.limit, 2_097_152)
  }
})

test('the request of its own connects to the one address it is given and keeps the name for the certificate', async () => {
  const sent = []
  const get = (options, receive) => {
    sent.push(options)
    const response = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headers: {'content-type': 'text/html'},
      complete: true,
      destroy() {}
    })
    queueMicrotask(() => {
      receive(response)
      response.emit('data', Buffer.from('<p>Hi.</p>'))
      response.emit('end')
    })
    return Object.assign(new EventEmitter(), {destroy() {}})
  }
  const got = await pageRequest(get)({
    address: '93.0.0.1',
    host: 'end.example.com',
    path: '/page',
    headers: {Accept: 'text/html'},
    limit: 100,
    signal: new AbortController().signal
  })
  assert.deepEqual(got, {status: 200, headers: {'content-type': 'text/html'}, body: Buffer.from('<p>Hi.</p>')})
  const [{signal, ...options}] = sent
  assert.ok(signal instanceof AbortSignal)
  assert.deepEqual(options, {
    host: '93.0.0.1',
    servername: 'end.example.com',
    port: 443,
    method: 'GET',
    path: '/page',
    agent: false,
    rejectUnauthorized: true,
    headers: {Host: 'end.example.com', Connection: 'close', Accept: 'text/html'}
  })
})

test('gated, too slow, too large, empty and unknown each give their reason. A link that was refused is not asked again in the same run, one that was too slow once more, and both again in a later run, by counter. A signal ends the request', async () => {
  const w = world({
    'https://shop.example.com/a': status(403),
    'https://shop.example.com/limit': status(429),
    'https://shop.example.com/wall': {
      ...status(200),
      headers: {'content-type': 'text/html', 'cf-mitigated': 'challenge'}
    },
    'https://shop.example.com/members': html('<form><input type="password" name="p"></form>'),
    'https://shop.example.com/door': to('https://shop.example.com/login'),
    'https://slow.example.com/a': 'hold',
    'https://slow.example.com/b': 'hold',
    'https://big.example.com/a': {...html(''), body: Buffer.alloc(2_097_153, 'a')},
    'https://void.example.com/a': html('<script>let a = 1</script>  '),
    'https://gone.example.com/a': status(404),
    'https://down.example.com/a': status(503),
    'https://file.example.com/a': {status: 200, headers: {'content-type': 'application/pdf'}, body: Buffer.from('%PDF')}
  })
  const run = 'run_1'
  const gated = no('target_not_granted', 'gated'),
    unknown = no('not_found', 'unknown'),
    slow = no('busy', 'timeout')
  for (const path of ['a', 'limit', 'wall', 'members', 'door'])
    assert.deepEqual(await w.read('https://shop.example.com/' + path, {run}), gated, path)
  for (const host of ['big', 'void', 'gone', 'down', 'file'])
    assert.deepEqual(await w.read('https://' + host + '.example.com/a', {run}), unknown, host)
  const before = w.clock.now()
  assert.deepEqual(await w.read('https://slow.example.com/a', {run}), slow)
  assert.equal(w.clock.now() - before, 15_000)
  assert.equal(w.requests.at(-1).signal.aborted, true)

  // The same run: a refused link is answered without a request, a slow one is asked once more and then kept.
  const count = address => asked(w).filter(one => one === address).length
  assert.deepEqual(await w.read('https://shop.example.com/a', {run}), gated)
  assert.deepEqual(await w.read('https://gone.example.com/a', {run}), unknown)
  assert.equal(count('https://shop.example.com/a'), 1)
  assert.equal(count('https://gone.example.com/a'), 1)
  assert.deepEqual(await w.read('https://slow.example.com/a', {run}), slow)
  assert.deepEqual(await w.read('https://slow.example.com/a', {run}), slow)
  assert.equal(count('https://slow.example.com/a'), 2)

  // A later run asks both again, and so does a read that names no run.
  assert.deepEqual(await w.read('https://shop.example.com/a', {run: 'run_2'}), gated)
  assert.deepEqual(await w.read('https://slow.example.com/a', {run: 'run_2'}), slow)
  assert.equal(count('https://shop.example.com/a'), 2)
  assert.equal(count('https://slow.example.com/a'), 3)
  await w.read('https://shop.example.com/a')
  await w.read('https://shop.example.com/a')
  assert.equal(count('https://shop.example.com/a'), 4)

  // A run is dropped 15 minutes after its last fetch.
  await w.clock.advance(15 * 60_000)
  assert.deepEqual(await w.read('https://gone.example.com/a', {run}), unknown)
  assert.equal(count('https://gone.example.com/a'), 2)

  // A signal ends the request, at once and with no wait for the 15 s, and that end is not kept.
  const stop = new AbortController()
  const pending = w.reader.fetch('https://slow.example.com/b', {signal: stop.signal, run: 'run_3'})
  w.requests.length = 0
  await w.clock.advance(0)
  assert.equal(w.requests.length, 1)
  stop.abort()
  assert.deepEqual(await pending, slow)
  assert.equal(w.requests[0].signal.aborted, true)
  await w.read('https://slow.example.com/b', {run: 'run_3'})
  await w.read('https://slow.example.com/b', {run: 'run_3'})
  assert.equal(w.requests.length, 3)
})

test('the words of each reason stand under the code that the step of a run keeps', () => {
  assert.deepEqual(linkReasons, {
    unsupported: {reason: 'redirect', say: 'It redirects in a way that Luma does not follow.'},
    target_not_granted: {reason: 'gated', say: 'The site asks for a sign-in or refuses readers.'},
    busy: {reason: 'timeout', say: 'The page took too long.'},
    not_found: {reason: 'unknown', say: 'The page could not be read.'}
  })
})

test('a link inside a page stands in its text as a whole address', async () => {
  const w = world({
    'https://end.example.com/page': html(
      '<style>p{}</style><p>See <a class="x" href="/more">more</a> &amp; <a href="https://far.example.com/b">far</a>.</p>'
    )
  })
  const got = await w.read('https://end.example.com/page')
  assert.equal(got.text, 'See more (https://end.example.com/more) & far (https://far.example.com/b).')
})

test('with the real reader and two made-up hosts: only names the first, which redirects to the second. The answer is target_not_granted and the second has had no request. The first address on another host: none either. Without only the read follows as before, and a read that ended so is asked again', async () => {
  const first = 'https://first.example.com/start',
    second = 'https://second.example.com/page'
  const w = world({[first]: to(second), [second]: html('<p>The other site.</p>')})
  const elsewhere = no('target_not_granted', 'elsewhere')
  const only = 'first.example.com'

  assert.deepEqual(await w.read(first, {run: 'run_1', only}), elsewhere)
  assert.deepEqual(asked(w), [first])
  assert.deepEqual(w.resolved, ['first.example.com'])

  // The first address itself is compared too, before anything is asked.
  assert.deepEqual(await w.read(second, {run: 'run_1', only}), elsewhere)
  assert.deepEqual(asked(w), [first])
  assert.deepEqual(w.resolved, ['first.example.com'])

  // That end is no try: the same run asks the same address again, with the grant and after a press.
  assert.deepEqual(await w.read(first, {run: 'run_1', only}), elsewhere)
  assert.deepEqual(asked(w), [first, first])
  const got = await w.read(first, {run: 'run_1'})
  assert.equal(got.ok, true)
  assert.deepEqual(got.hops, ['https://first.example.com', 'https://second.example.com'])
  assert.match(got.text, /The other site\./)
  assert.deepEqual(asked(w), [first, first, first, second])

  assert.deepEqual(linkElsewhere, {
    code: 'target_not_granted',
    reason: 'elsewhere',
    say: 'It leads to another site than the one you allowed.'
  })
})
