// Contract 5.26, part 2 and the Worker's side of part 3: the hosted door, luma-connector. NOT DEPLOYED.
// A Worker of its own: no cookie and no secret of the portal. It holds a call only sealed to the host's key, asks
// the portal before each step whether the route still stands, and is closed whenever it cannot ask.
// No type check in this file: it imports the shipped tool list, whose text a type message could quote.
//
// THE ADDRESS OF A HOST is <ADDRESS>/<route>: the route, the hash of the host's sign key, is the first part of every
// path but /poll and /reply, whose voucher names it. So an address is bound to one key by its own text.
// BINDINGS: ADDRESS (this Worker's origin), CLIENTS (a JSON list of client ID hosts), DOOR (the object below) and
// PORTAL (the portal's entrypoint HostedDoor). wrangler.json sets the object alone: without the others every
// answer is a refusal.
import {createCodec} from '../../hub/connector-mcp.js'
import * as shipped from '../../hub/connector-tools.js'
import {refusal} from '../../hub/engine-contract.js'
import {canonical, newKey, open, seal, wrap} from '../../web/workspace-crypto.js'
import {
  answer,
  authorize,
  checkAuthorize,
  checkHeaders,
  checkRevoke,
  checkToken,
  clientDocument,
  digest,
  resourceMetadata,
  serverMetadata
} from './oauth.js'

const second = 1000
const CALL_BYTES = 90_000
const HOST_BYTES = 400_000
const FORM_BYTES = 16_384
const WAIT = 30 * second
const HELD = 25 * second
const ASK = 2 * second
const FLOW = 600 * second
const MINUTE = 60 * second
const LIMITS = {handle: 20, waiting: 2, known: 60, unknown: 20, keys: 8192}
const ROUTE = '[0-9a-f]{64}'
const HANDLE = 'conn_[A-Za-z0-9_-]{22}'
const PATHS = [
  ['mcp', new RegExp(`^/(${ROUTE})/c/(${HANDLE})/mcp$`), null],
  ['authorize', new RegExp(`^/(${ROUTE})/authorize$`), 'GET'],
  ['token', new RegExp(`^/(${ROUTE})/token$`), 'POST'],
  ['revoke', new RegExp(`^/(${ROUTE})/revoke$`), 'POST'],
  ['metadata', new RegExp(`^/\\.well-known/oauth-protected-resource/(${ROUTE})/c/(${HANDLE})/mcp$`), 'GET'],
  ['metadata', new RegExp(`^/\\.well-known/oauth-authorization-server/(${ROUTE})$`), 'GET'],
  ['poll', /^\/poll$/, 'POST'],
  ['reply', /^\/reply$/, 'POST']
]
const COOKIE = 'luma_flow'
const BUSY = Symbol('busy')

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', {fatal: true})
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = bytes =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
const bytesOf = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))

const real = {
  clock: {
    now: () => Date.now(),
    sleep: (ms, signal) =>
      new Promise(resolve => {
        const timer = setTimeout(resolve, ms)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          {once: true}
        )
      })
  },
  random: bytes => crypto.getRandomValues(new Uint8Array(bytes)),
  fetch: (...args) => fetch(...args),
  log: line => console.log(line)
}

// run after ms, and a way to call it off: the form that clientDocument of oauth.js takes.
const afterOn = clock => (ms, run) => {
  const stop = new AbortController()
  clock.sleep(ms, stop.signal).then(() => stop.signal.aborted || run())
  return () => stop.abort()
}

async function signedBy(sign, signature, message) {
  const key = await crypto.subtle.importKey('raw', bytesOf(sign), 'Ed25519', false, ['verify'])
  return crypto.subtle.verify('Ed25519', key, bytesOf(signature), encoder.encode(message))
}

// A voucher of this route: its route is the hash of its key, its signature holds and it is not past.
async function goodVoucher(voucher, route, now) {
  try {
    const {v, sign, seal: sealKey, epoch, generation, expires, signature} = voucher
    if (v !== 1 || voucher.route !== route || typeof sealKey !== 'string' || !(expires > now)) return false
    if (![epoch, generation, expires].every(Number.isSafeInteger)) return false
    if ((await digest(bytesOf(sign))) !== route) return false
    const signed = canonical(['luma.hosted.v1', route, sign, sealKey, epoch, generation, expires])
    return await signedBy(sign, signature, signed)
  } catch {
    return false
  }
}

// The part of a token that the Worker can check and cannot make: the host's signature over an access token of
// this handle, this epoch and this generation that is not past.
async function goodToken(token, handle, voucher, now) {
  try {
    const [body, signature, ...more] = token.split('.')
    if (token.length > 600 || !body || !signature || more.length) return false
    const value = JSON.parse(decoder.decode(bytesOf(body)))
    if (value.k !== 'access' || value.h !== handle || !(value.e > now)) return false
    if (value.p !== voucher.epoch || value.g !== voucher.generation) return false
    return await signedBy(voucher.sign, signature, body)
  } catch {
    return false
  }
}

// The handle that a token names, unchecked: the host judges the token.
function handleIn(token) {
  try {
    const handle = JSON.parse(decoder.decode(bytesOf(token.split('.')[0]))).h
    return new RegExp(`^${HANDLE}$`).test(handle) ? handle : null
  } catch {
    return null
  }
}

/**
 * THE OBJECT, one for each route. Kept: the voucher with the highest epoch and generation, and for a sign-in that
 * waits the hashes of its browser, its question and its client document. In memory: the waiting calls, as
 * ciphertext, and the counts. It is reached through the binding alone.
 */
export class Door {
  constructor(state, env, ports = real) {
    this.storage = state.storage
    this.env = env
    this.clock = ports.clock
    this.voucher = undefined
    this.calls = new Map()
    this.poller = null
    this.counts = {reset: 0, handle: new Map(), known: new Map(), unknown: new Map()}
  }

  async fetch(request) {
    const {op, ...args} = await request.json()
    if (!['enter', 'call', 'poll', 'reply', 'flow', 'keep', 'forget'].includes(op))
      return new Response(null, {status: 404})
    return Response.json(await this[op](args))
  }

  async held() {
    if (this.voucher === undefined) this.voucher = (await this.storage.get('voucher')) ?? null
    return this.voucher
  }

  // THE QUESTION TO THE PORTAL. Nothing keeps the answer, and everything but a plain yes within 2 s is a no.
  async current(route, epoch, handle) {
    const stop = new AbortController()
    try {
      const said = await Promise.race([
        this.env.PORTAL.current({route, epoch, handle}),
        this.clock.sleep(ASK, stop.signal).then(() => null)
      ])
      return isObject(said) && Object.keys(said).length === 1 && said.ok === true
    } catch {
      return false
    } finally {
      stop.abort()
    }
  }

  count(name, key, limit) {
    const map = this.counts[name]
    const used = map.get(key) ?? 0
    if (used >= limit || (!used && map.size >= LIMITS.keys)) return false
    map.set(key, used + 1)
    return true
  }

  // Lines 2 to 4 of a call, and for a step of the sign-in the count of its address and the question.
  async enter({route, handle, address, bearer, token}) {
    const now = this.clock.now()
    if (now >= this.counts.reset) {
      this.counts = {reset: now + MINUTE, handle: new Map(), known: new Map(), unknown: new Map()}
    }
    const voucher = await this.held()
    if (bearer) {
      if (!voucher || !(await goodToken(token, handle, voucher, now))) {
        return {verdict: this.count('unknown', address, LIMITS.unknown) ? 'unauthorized' : 'busy'}
      }
      if (!this.count('known', address, LIMITS.known) || !this.count('handle', handle, LIMITS.handle)) {
        return {verdict: 'busy'}
      }
    } else if (!this.count('unknown', address, LIMITS.unknown)) return {verdict: 'busy'}
    if (!voucher || !(await this.current(route, voucher.epoch, handle))) return {verdict: 'closed'}
    return {verdict: 'ok', seal: voucher.seal, live: voucher.expires > now}
  }

  // A sealed call waits for its sealed answer, at most 30 s. null: no host.
  async call({id, handle, box}) {
    const voucher = await this.held()
    if (!voucher || !(voucher.expires > this.clock.now())) return {box: null}
    if ([...this.calls.values()].filter(one => one.call.handle === handle).length >= LIMITS.waiting) return {busy: true}
    return new Promise(resolve => {
      const stop = new AbortController()
      const done = answerBox => {
        stop.abort()
        this.calls.delete(id)
        resolve({box: answerBox})
      }
      this.calls.set(id, {call: {id, handle, box}, sent: false, done})
      this.clock.sleep(WAIT, stop.signal).then(() => stop.signal.aborted || done(null))
      this.poller?.(false)
    })
  }

  // A voucher that may speak for this route. The highest epoch and generation is kept.
  async take(route, voucher) {
    const held = await this.held()
    if (!(await goodVoucher(voucher, route, this.clock.now()))) return false
    if (held && (voucher.epoch < held.epoch || voucher.generation < held.generation)) return false
    if (!held || voucher.epoch !== held.epoch || voucher.generation !== held.generation || voucher.seal !== held.seal) {
      await this.storage.put('voucher', voucher)
    }
    this.voucher = voucher
    return true
  }

  // THE POLL, held for at most 25 s. A second poller ends the first, which then takes nothing.
  async poll({route, voucher}) {
    if (!(await this.take(route, voucher))) return {status: 403}
    if (!(await this.current(route, voucher.epoch, null))) {
      // A route that is closed admits nothing, and what waited is dropped.
      for (const one of [...this.calls.values()]) one.done(null)
      return {status: 403}
    }
    this.poller?.(true)
    const fresh = () => [...this.calls.values()].filter(one => !one.sent)
    if (!fresh().length) {
      const stop = new AbortController()
      const ended = await new Promise(resolve => {
        this.poller = resolve
        this.clock.sleep(HELD, stop.signal).then(() => resolve(false))
      })
      stop.abort()
      if (ended) return {status: 200, calls: []}
      this.poller = null
    }
    const calls = fresh()
    for (const one of calls) one.sent = true
    return {status: 200, calls: calls.map(one => one.call)}
  }

  async reply({route, voucher, id, box}) {
    if (!(await this.take(route, voucher))) return {status: 403}
    if (typeof box === 'string') this.calls.get(id)?.done(box)
    return {status: 200}
  }

  // A SIGN-IN THAT WAITS: hashes alone, so that the page that asks again fetches no document again.
  async flow({handle}) {
    const kept = await this.storage.get('flow:' + handle)
    if (kept && kept.expires > this.clock.now()) return {flow: kept}
    if (kept) await this.storage.delete('flow:' + handle)
    return {flow: null}
  }

  async keep({handle, browser, asked, document}) {
    await this.storage.put('flow:' + handle, {browser, asked, document, expires: this.clock.now() + FLOW})
    return {}
  }

  async forget({handle}) {
    await this.storage.delete('flow:' + handle)
    return {}
  }
}

const plain = {'cache-control': 'no-store', 'x-content-type-options': 'nosniff'}
const empty = (status, headers = {}) => new Response(null, {status, headers: {...plain, ...headers}})
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {status, headers: {...plain, 'content-type': 'application/json', ...headers}})

const escaped = value =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

// The two pages of the sign-in. Neither has an Allow: the owner answers in the portal.
function page(status, approve = null, cookie = null) {
  const body = approve
    ? `<meta http-equiv="refresh" content="2"><h1>Waiting for your answer in Luma</h1>` +
      `<p><a href="${escaped(approve)}" target="_blank" rel="noopener noreferrer">Open Luma to answer</a></p>` +
      `<p>This page goes on by itself once you have answered.</p>`
    : `<h1>This sign-in cannot go on</h1><p>Start again from Connected agents in Luma.</p>`
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Luma</title>${body}</html>`, {
    status,
    headers: {
      ...plain,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      ...(cookie && {'set-cookie': cookie})
    }
  })
}

async function readBytes(request, limit) {
  if (Number(request.headers.get('content-length')) > limit || !request.body) return null
  const bytes = new Uint8Array(limit)
  let size = 0
  for await (const chunk of request.body) {
    if (size + chunk.byteLength > limit) return null
    bytes.set(chunk, size)
    size += chunk.byteLength
  }
  return bytes.subarray(0, size)
}

async function formOf(request) {
  if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(request.headers.get('content-type') ?? '')) return null
  const bytes = await readBytes(request, FORM_BYTES)
  try {
    return bytes && new URLSearchParams(decoder.decode(bytes))
  } catch {
    return null
  }
}

function settingsOf(env) {
  try {
    const clients = JSON.parse(env.CLIENTS)
    const address = new URL(env.ADDRESS)
    if (address.protocol !== 'https:' || address.origin !== env.ADDRESS || !env.DOOR) return null
    return Array.isArray(clients) && clients.every(one => typeof one === 'string')
      ? {origin: env.ADDRESS, clients}
      : null
  } catch {
    return null
  }
}

async function handle(request, env, ports, note) {
  const settings = settingsOf(env)
  if (!settings) return empty(503)
  const url = new URL(request.url)
  if (url.origin !== settings.origin) return empty(404)
  const found = PATHS.map(([kind, form, method]) => ({kind, method, match: form.exec(url.pathname)})).find(
    one => one.match
  )
  if (!found) return empty(404)
  note.route = found.kind
  if (request.method !== (found.method ?? 'POST')) return empty(405)
  const [, route, name] = found.match

  const network = request.headers.get('cf-connecting-ip') ?? ''
  const ask = async (to, op, args) => {
    const stub = env.DOOR.get(env.DOOR.idFromName(to))
    const response = await stub.fetch('https://door/', {method: 'POST', body: JSON.stringify({op, route: to, ...args})})
    return response.json()
  }
  // The address of this host, which stands in every document and is the issuer of its tokens.
  const address = `${settings.origin}/${route}`
  const door = {address, clients: settings.clients, fetch: ports.fetch, after: afterOn(ports.clock)}

  // One call, sealed to the host's key before it waits, and its answer opened. null: no host and no answer.
  async function send(sealKey, {handle: to, token, op, body}) {
    const id = 'call_' + text(ports.random(16))
    const key = await newKey()
    const envelope = await wrap({key, keyVersion: 1, workspace: route, recipient: sealKey})
    const inner = canonical({id, key: text(key), token, handle: to, op, body})
    const sealed = text(await seal(key, ['hosted', 'call', id], encoder.encode(inner)))
    const got = await ask(route, 'call', {id, handle: to, box: {envelope, sealed}})
    if (got.busy) return BUSY
    try {
      return JSON.parse(decoder.decode(await open(key, ['hosted', 'reply', id], bytesOf(got.box))))
    } catch {
      return null
    }
  }

  if (found.kind === 'poll' || found.kind === 'reply') {
    const bytes = await readBytes(request, HOST_BYTES)
    let body
    try {
      body = JSON.parse(decoder.decode(bytes))
    } catch {
      return empty(400)
    }
    const to = body?.voucher?.route
    if (typeof to !== 'string' || !new RegExp(`^${ROUTE}$`).test(to)) return empty(403)
    const {status, calls} = await ask(to, found.kind, {voucher: body.voucher, id: body.id, box: body.box})
    return status === 200 ? json(200, found.kind === 'poll' ? {calls} : {}) : empty(status)
  }

  if (found.kind === 'metadata') {
    return json(200, name ? resourceMetadata(address, name) : serverMetadata(address))
  }

  if (found.kind === 'mcp') {
    // 1 size and Origin
    const origin = request.headers.get('origin')
    const bytes = await readBytes(request, CALL_BYTES)
    if (!bytes || (origin !== null && origin !== settings.origin)) return empty(403)
    // 2 the token, 3 the counts, 4 the question to the portal
    const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
    const entered = await ask(route, 'enter', {handle: name, address: network, bearer: true, token})
    if (entered.verdict === 'unauthorized') {
      const metadata = `${settings.origin}/.well-known/oauth-protected-resource/${route}/c/${name}/mcp`
      return json(401, {error: 'invalid_token'}, {'www-authenticate': `Bearer resource_metadata="${metadata}"`})
    }
    if (entered.verdict === 'busy') return empty(429)
    if (entered.verdict !== 'ok') return empty(503)
    // 5 the headers against the body
    let message
    try {
      message = decoder.decode(bytes)
      message = JSON.parse(message)
    } catch {
      message ??= ''
    }
    const mismatch = checkHeaders(request.headers, message)
    if (mismatch) return json(mismatch.status, mismatch.body)
    // 6 the codec, 7 seal and wait
    let busy = false
    const toHost = async (op, body) => {
      const got = entered.live ? await send(entered.seal, {handle: name, token, op, body}) : null
      if (got === BUSY) busy = true
      return got === BUSY ? null : got
    }
    const codec = createCodec({
      tools: shipped.tools,
      instructions: shipped.instructions,
      async call(tool, input) {
        const got = await toHost('call', {tool, input})
        if (got?.ok === true) return got.result
        try {
          return refusal(got === null ? 'coordinator_offline' : got.code)
        } catch {
          return refusal('not_connected')
        }
      },
      async list() {
        const got = await toHost('list', null)
        return got?.ok === true && Array.isArray(got.tools) ? got.tools : []
      }
    })
    // One reply to one request: a revision with sessions is told by its header, since nothing is kept between two.
    const version = request.headers.get('mcp-protocol-version')
    if (version !== null) {
      await codec.receive({jsonrpc: '2.0', id: 0, method: 'initialize', params: {protocolVersion: version}})
    }
    const reply = await codec.receive(message)
    if (busy) return empty(429)
    return reply === null ? empty(202) : json(200, reply)
  }

  // THE SIGN-IN. Each step counts for its address and asks the portal before anything is fetched or sent.
  const enter = async to => {
    const entered = await ask(route, 'enter', {handle: to, address: network, bearer: false})
    return entered.verdict === 'ok' && !entered.live ? {verdict: 'closed'} : entered
  }

  if (found.kind === 'authorize') {
    const asked = checkAuthorize(url.searchParams, door)
    if (!asked.ok) return page(asked.status)
    const entered = await enter(asked.handle)
    if (entered.verdict !== 'ok') return page(entered.verdict === 'busy' ? 429 : 503)
    const cookie = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(
      request.headers.get('cookie') ?? ''
    )
    const question = await digest(canonical([asked.client, asked.redirect, asked.challenge, asked.state]))
    const {flow} = await ask(route, 'flow', {handle: asked.handle})
    let client, browser
    let fresh = null
    if (flow) {
      // The page that waits asks again. Another browser, or another question, learns nothing.
      browser = cookie && (await digest(cookie[1]))
      if (flow.browser !== browser || flow.asked !== question) return page(403)
      client = {id: asked.client, host: new URL(asked.client).hostname, name: '', document: flow.document}
    } else {
      const read = await authorize(url.searchParams, door)
      if (!read.ok) return page(read.status)
      client = read.client
      fresh = text(ports.random(32))
      browser = await digest(fresh)
    }
    const got = await send(entered.seal, {
      handle: asked.handle,
      token: null,
      op: 'authorize',
      body: {
        handle: asked.handle,
        client,
        redirect: asked.redirect,
        challenge: asked.challenge,
        resource: asked.resource,
        state: await digest(asked.state ?? ''),
        browser
      }
    })
    if (got === BUSY) return page(429)
    if (got?.ok !== true) return page(got === null ? 503 : 403)
    if (typeof got.code === 'string') {
      await ask(route, 'forget', {handle: asked.handle})
      const location = answer(asked.redirect, {code: got.code, state: asked.state, address})
      return empty(302, {location, 'referrer-policy': 'no-referrer'})
    }
    if (typeof got.approve !== 'string' || !got.approve.startsWith('https://')) return page(403)
    if (!fresh) return page(200, got.approve)
    await ask(route, 'keep', {handle: asked.handle, browser, asked: question, document: client.document})
    const path = `/${route}/authorize`
    return page(200, got.approve, `${COOKIE}=${fresh}; Path=${path}; Max-Age=600; HttpOnly; Secure; SameSite=Lax`)
  }

  const form = await formOf(request)
  if (!form) return json(400, {error: 'invalid_request'})
  const closed = verdict => (verdict === 'busy' ? empty(429) : json(503, {error: 'temporarily_unavailable'}))

  if (found.kind === 'token') {
    const asked = checkToken(form, door)
    if (!asked.ok) return json(asked.status, {error: asked.error})
    const to = handleIn(asked.token)
    if (!to || (asked.handle !== null && asked.handle !== to)) return json(400, {error: 'invalid_grant'})
    const entered = await enter(to)
    if (entered.verdict !== 'ok') return closed(entered.verdict)
    // The document is fetched at each use: a changed one refuses a refresh at the host.
    const read = await clientDocument(asked.client, door)
    if (!read.ok) return json(read.status, {error: read.error})
    const {document} = read.client
    const body =
      asked.grant === 'authorization_code'
        ? {
            grant: asked.grant,
            code: asked.token,
            verifier: asked.verifier,
            client: asked.client,
            document,
            redirect: asked.redirect
          }
        : {grant: asked.grant, refresh: asked.token, client: asked.client, document}
    const got = await send(entered.seal, {handle: to, token: null, op: 'token', body})
    if (got === BUSY || got === null) return closed(got === BUSY ? 'busy' : 'closed')
    if (got.ok !== true) return json(400, {error: 'invalid_grant'})
    return json(200, {
      access_token: got.access,
      token_type: 'Bearer',
      expires_in: Math.max(0, Math.floor((got.expires - ports.clock.now()) / second)),
      refresh_token: got.refresh,
      scope: got.scope
    })
  }

  // /revoke. A token without the form of one is no fault, and nobody is asked.
  const asked = checkRevoke(form)
  if (!asked.ok) return json(asked.status, {error: asked.error})
  const to = asked.token && handleIn(asked.token)
  if (!to) return empty(200)
  const entered = await enter(to)
  if (entered.verdict !== 'ok') return closed(entered.verdict)
  const got = await send(entered.seal, {handle: to, token: null, op: 'revoke', body: {token: asked.token}})
  return got === BUSY || got === null ? closed(got === BUSY ? 'busy' : 'closed') : empty(200)
}

export default {
  // ports is for a test alone: the runtime hands in three arguments.
  async fetch(request, env, _context, ports = real) {
    const began = ports.clock.now()
    const note = {route: 'other'}
    let response
    try {
      response = await handle(request, env, ports, note)
    } catch {
      response = empty(503)
    }
    // LOGS: status, class of route, size and time, and nothing else.
    ports.log(
      JSON.stringify({
        status: response.status,
        route: note.route,
        size: Number(request.headers.get('content-length')) || 0,
        ms: ports.clock.now() - began
      })
    )
    return response
  }
}
