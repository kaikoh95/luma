// Contract 5.26, part 2: sign-in at the hosted Worker, the pure checks. Every value is made up.
import assert from 'node:assert/strict'
import test from 'node:test'
import {isPrivate} from '../../site/connector/address.js'
import {
  answer,
  authorize,
  challengeOf,
  checkHeaders,
  checkRevoke,
  checkToken,
  clientDocument,
  resourceMetadata,
  serverMetadata,
  verifies
} from '../../site/connector/oauth.js'

const address = 'https://door.example.org'
const clients = ['agent.example.org']
const handle = 'conn_' + 'a'.repeat(22)
const resource = `${address}/c/${handle}/mcp`
const id = 'https://agent.example.org/client.json'
const redirect = 'https://agent.example.org/back'
const verifier = 'v'.repeat(43)
const token = 'e30.' + 's'.repeat(86)
const refused = error => ({ok: false, status: 400, error})
const page = {client_id: id, client_name: 'Agent', redirect_uris: [redirect]}

// A made-up fetch: one answer, and a note of what was asked.
function fetching(body, {status = 200, type = 'application/json'} = {}) {
  const asked = []
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
  const fetch = async (href, options) => {
    asked.push({href, redirect: options.redirect})
    return new Response(bytes, {status, headers: {'content-type': type}})
  }
  return {fetch, asked}
}

const query = async (changes = {}) =>
  new URLSearchParams({
    response_type: 'code',
    client_id: id,
    redirect_uri: redirect,
    code_challenge: await challengeOf(verifier),
    code_challenge_method: 'S256',
    resource,
    state: 'state-1',
    scope: 'everything',
    ...changes
  })

test('metadata validates against the published fields, names S256 alone, client documents as the way and no registration endpoint', () => {
  const server = serverMetadata(address)
  assert.equal(server.issuer, address)
  assert.deepEqual(server.code_challenge_methods_supported, ['S256'])
  assert.deepEqual(server.response_types_supported, ['code'])
  assert.equal(server.client_id_metadata_document_supported, true)
  assert.equal(server.authorization_response_iss_parameter_supported, true)
  assert.equal('registration_endpoint' in server, false)
  for (const name of ['authorization_endpoint', 'token_endpoint', 'revocation_endpoint']) {
    assert.equal(new URL(server[name]).origin, address)
  }
  assert.deepEqual(resourceMetadata(address, handle), {
    resource,
    authorization_servers: [address],
    scopes_supported: ['status'],
    bearer_methods_supported: ['header']
  })
})

test('a client signs in: the document is fetched once without a redirect, and the answer carries code, state and iss', async () => {
  const {fetch, asked} = fetching(JSON.stringify(page))
  const found = await authorize(await query(), {address, clients, fetch})
  assert.equal(found.ok, true)
  assert.deepEqual(asked, [{href: id, redirect: 'manual'}])
  assert.deepEqual(
    {...found, client: {...found.client, document: found.client.document.length}},
    {
      ok: true,
      handle,
      client: {id, host: 'agent.example.org', name: 'Agent', document: 64},
      redirect,
      challenge: await challengeOf(verifier),
      resource,
      state: 'state-1'
    }
  )
  assert.equal(await verifies(verifier, found.challenge), true)
  assert.equal(
    answer(redirect, {code: token, state: 'state-1', address}),
    `${redirect}?code=${token}&state=state-1&iss=${encodeURIComponent(address)}`
  )
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: token,
    code_verifier: verifier,
    client_id: id
  })
  assert.deepEqual(checkToken(form, {address}), {
    ok: true,
    grant: 'authorization_code',
    token,
    verifier,
    client: id,
    redirect: null,
    handle: null
  })
  assert.deepEqual(checkRevoke(new URLSearchParams({token})), {ok: true, token})
  assert.deepEqual(checkRevoke(new URLSearchParams({token: 'no token'})), {ok: true, token: null})
})

test('a wrong redirect, resource, verifier, code form and client host are each refused, with the code of OAuth and no text of the client', async () => {
  const door = {address, clients, ...fetching(JSON.stringify(page))}
  const wrong = {
    invalid_request: [
      {redirect_uri: 'https://agent.example.org/other'},
      {redirect_uri: 'http://agent.example.org/back'},
      {code_challenge_method: 'plain'},
      {code_challenge: 'short'}
    ],
    invalid_target: [
      {resource: 'https://other.example.org/c/' + handle + '/mcp'},
      {resource: address + '/c/conn_short/mcp'},
      {resource: address}
    ],
    unsupported_response_type: [{response_type: 'token'}],
    invalid_client: [
      {client_id: 'https://unlisted.example.org/client.json'},
      {client_id: 'http://agent.example.org/client.json'},
      {client_id: 'https://agent.example.org:8443/client.json'},
      {client_id: 'https://user@agent.example.org/client.json'},
      {client_id: 'https://agent.example.org/client.json#part'}
    ]
  }
  for (const [error, cases] of Object.entries(wrong)) {
    for (const changes of cases)
      assert.deepEqual(await authorize(await query(changes), door), refused(error), JSON.stringify(changes))
  }
  const twice = await query()
  twice.append('redirect_uri', redirect)
  assert.deepEqual(await authorize(twice, door), refused('invalid_request'))
  // A listed host that is a private address is refused all the same.
  const inside = await query({client_id: 'https://10.0.0.8/client.json'})
  assert.deepEqual(await authorize(inside, {...door, clients: ['10.0.0.8']}), refused('invalid_client'))

  const form = changes =>
    new URLSearchParams({
      grant_type: 'authorization_code',
      code: token,
      code_verifier: verifier,
      client_id: id,
      ...changes
    })
  assert.deepEqual(checkToken(form({code_verifier: 'short'}), {address}), refused('invalid_grant'))
  assert.deepEqual(checkToken(form({code: 'no code'}), {address}), refused('invalid_grant'))
  assert.deepEqual(checkToken(form({grant_type: 'password'}), {address}), refused('unsupported_grant_type'))
  assert.deepEqual(checkToken(form({resource: 'https://other.example.org/'}), {address}), refused('invalid_target'))
  assert.equal(await verifies('w'.repeat(43), await challengeOf(verifier)), false)
})

test('the client document over a made-up fetch: a redirect, 65,537 bytes, 5 s, another type, another client_id: refused. The size is counted while it comes', async () => {
  const no = refused('invalid_client')
  const door = made => ({clients, ...made})
  const filled = size => JSON.stringify(page).padEnd(size, ' ')
  assert.equal((await clientDocument(id, door(fetching(filled(65_536))))).ok, true)
  assert.deepEqual(await clientDocument(id, door(fetching(filled(65_537)))), no)
  assert.deepEqual(await clientDocument(id, door(fetching('', {status: 302}))), no)
  assert.deepEqual(await clientDocument(id, door(fetching(JSON.stringify(page), {type: 'text/html'}))), no)
  assert.deepEqual(await clientDocument(id, door(fetching(JSON.stringify({...page, client_id: id + '2'})))), no)
  assert.deepEqual(await clientDocument(id, door(fetching('{'))), no)

  // A body without an end, and no length that says so: it is given up after the piece that passes the bound.
  let pieces = 0
  let cancelled = false
  const endless = new ReadableStream(
    {
      pull(controller) {
        pieces += 1
        controller.enqueue(new Uint8Array(16_384).fill(32))
      },
      cancel() {
        cancelled = true
      }
    },
    {highWaterMark: 0}
  )
  const flood = async () => new Response(endless, {headers: {'content-type': 'application/json'}})
  assert.deepEqual(await clientDocument(id, {clients, fetch: flood}), no)
  assert.equal(pieces, 5)
  assert.equal(cancelled, true)

  // A host that never answers: refused when the 5 s are over, and the fetch is told to stop.
  let wait = 0
  let late = () => {}
  let stopped = false
  const silent = (href, {signal}) =>
    new Promise(() => {
      signal.addEventListener('abort', () => {
        stopped = true
      })
    })
  const after = (ms, run) => {
    wait = ms
    late = run
    return () => {}
  }
  const pending = clientDocument(id, {clients, fetch: silent, after})
  await new Promise(setImmediate)
  late()
  assert.deepEqual(await pending, no)
  assert.equal(wait, 5_000)
  assert.equal(stopped, true)
})

test('isPrivate: addresses in version 4 and 6, mapped, in octal and as a name', () => {
  const inside = [
    '127.0.0.1',
    '127.1',
    '0177.0.0.1',
    '0x7f.0.0.1',
    '0x7f000001',
    '2130706433',
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '192.0.2.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '1.2.3.4.5',
    '08.8.8.8',
    '[::1]',
    '::',
    '::ffff:127.0.0.1',
    '::ffff:8.8.8.8',
    '[::ffff:7f00:1]',
    '64:ff9b::7f00:1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fe80::1%en0',
    'ff02::1',
    '2001:db8::1',
    '2002:7f00:1::',
    '1::2::3',
    'localhost',
    'LOCALHOST.',
    'printer.local',
    'api.internal',
    'intranet',
    'a_b.example.org',
    ''
  ]
  const outside = [
    '8.8.8.8',
    '172.32.0.1',
    '100.128.0.1',
    '1.1.1.1',
    '2606:4700:4700::1111',
    '[2a00:1450::200e]',
    'agent.example.org',
    'example.com.'
  ]
  for (const host of inside) assert.equal(isPrivate(host), true, host)
  for (const host of outside) assert.equal(isPrivate(host), false, host)
})

test('each of the three headers missing, malformed and different: 400 HeaderMismatch. An older revision needs none of them', () => {
  const meta = {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}
  const call = {jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'luma_status', arguments: {}, _meta: meta}}
  const good = {'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'luma_status'}
  const mismatch = {status: 400, body: {jsonrpc: '2.0', id: 7, error: {code: -32020, message: 'HeaderMismatch'}}}
  assert.equal(checkHeaders(new Headers(good), call), null)
  assert.equal(checkHeaders(new Headers({...good, 'Mcp-Name': '=?base64?bHVtYV9zdGF0dXM=?='}), call), null)
  for (const name of Object.keys(good)) {
    const {[name]: _, ...missing} = good
    assert.deepEqual(checkHeaders(new Headers(missing), call), mismatch, name + ' missing')
    assert.deepEqual(checkHeaders(new Headers({...good, [name]: 'other'}), call), mismatch, name + ' different')
    assert.deepEqual(checkHeaders(new Headers({...good, [name]: '=?base64?!?='}), call), mismatch, name + ' malformed')
  }
  const list = {jsonrpc: '2.0', id: 7, method: 'tools/list', params: {_meta: meta}}
  assert.equal(
    checkHeaders(new Headers({'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list'}), list),
    null
  )
  const older = {jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'luma_status', arguments: {}}}
  assert.equal(checkHeaders(new Headers(), older), null)
})
