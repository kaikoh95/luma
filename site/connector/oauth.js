// @ts-check
// Sign-in at the hosted Worker (Contract 5.26, part 2): the pure checks. OAuth 2.1 with PKCE S256, clients known
// by their Client ID Metadata Document alone. The routes, the object and the poll are site/connector/worker.js.
// A refusal carries the code of OAuth and nothing that the client sent.
import {isPrivate} from './address.js'

const HANDLE = /^conn_[A-Za-z0-9_-]{22}$/
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/
// base64url of the token's fields, a dot, the host's signature. The Worker cannot make one, only see its form.
const TOKEN = /^[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_+/=-]{1,512}$/
const JSON_TYPE = /^application\/([a-z0-9.-]+\+)?json\s*(;|$)/i
const LOOPBACK = ['127.0.0.1', '[::1]', 'localhost']
const DOCUMENT_BYTES = 65_536
const DOCUMENT_MS = 5_000
const STATELESS = '2026-07-28'
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const HEADER_MISMATCH = -32020
const SENTINEL = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/

/**
 * @typedef {{ok: false, status: number, error: string}} Refusal
 * @typedef {{id: string, host: string, name: string, document: string}} Client
 */

/** @returns {Refusal} */
const refuse = (error, status = 400) => ({ok: false, status, error})

const base64url = bytes =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

const sha256 = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))

/** Lower-case hex SHA-256 of a text or of bytes: the form of document, state and browser in the host's message. */
export async function digest(value) {
  const bytes = await sha256(typeof value === 'string' ? new TextEncoder().encode(value) : value)
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

/** The address of a handle: the resource of its tokens. */
export const resourceOf = (address, handle) => `${address}/c/${handle}/mcp`

/** The protected resource document of a handle (RFC 9728): the same for every handle but its own address. */
export function resourceMetadata(address, handle) {
  return {
    resource: resourceOf(address, handle),
    authorization_servers: [address],
    scopes_supported: ['status'],
    bearer_methods_supported: ['header']
  }
}

/** The authorization server document (RFC 8414). It names no registration endpoint: there is none. */
export function serverMetadata(address) {
  return {
    issuer: address,
    authorization_endpoint: `${address}/authorize`,
    token_endpoint: `${address}/token`,
    revocation_endpoint: `${address}/revoke`,
    scopes_supported: ['status'],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true
  }
}

// Each named parameter once at most (OAuth 2.1), null where it is absent. null for the whole when one repeats.
function read(params, names) {
  const fields = {}
  for (const name of names) {
    const all = params.getAll(name)
    if (all.length > 1) return null
    fields[name] = all.length ? all[0] : null
  }
  return fields
}

// The handle that a resource names, or null where it is not the address of a handle at this Worker.
function handleOf(resource, address) {
  const start = `${address}/c/`
  if (typeof resource !== 'string' || !resource.startsWith(start) || !resource.endsWith('/mcp')) return null
  const handle = resource.slice(start.length, -'/mcp'.length)
  return HANDLE.test(handle) ? handle : null
}

// A client ID is the URL of its document: https, port 443, a path, written as a URL writes it, a listed host.
function clientURL(id, clients) {
  let url
  try {
    url = new URL(id)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null
  if (url.href !== id || url.pathname === '/') return null
  return clients.includes(url.hostname) && !isPrivate(url.hostname) ? url : null
}

// A redirect is https, or http to this computer alone. The exact one has to stand in the client's document.
function redirectForm(redirect) {
  let url
  try {
    url = new URL(redirect)
  } catch {
    return false
  }
  if (url.hash || url.username || url.password) return false
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.includes(url.hostname))
}

/** True where a redirect leads to the same computer: the host's consent warns about it. */
export function isLoopback(redirect) {
  const url = new URL(redirect)
  return url.protocol === 'http:' && LOOPBACK.includes(url.hostname)
}

/**
 * The query of GET /authorize, before anything is fetched. scope is not read: a connection starts at status.
 * @param {URLSearchParams} params
 * @param {{address: string, clients: string[]}} door
 * @returns {Refusal | {ok: true, handle: string, client: string, redirect: string, challenge: string, resource: string, state: string|null}}
 */
export function checkAuthorize(params, {address, clients}) {
  const fields = read(params, [
    'response_type',
    'client_id',
    'redirect_uri',
    'code_challenge',
    'code_challenge_method',
    'resource',
    'state'
  ])
  if (!fields?.client_id || !fields.redirect_uri) return refuse('invalid_request')
  if (!clientURL(fields.client_id, clients)) return refuse('invalid_client')
  if (!redirectForm(fields.redirect_uri)) return refuse('invalid_request')
  if (fields.response_type !== 'code') return refuse('unsupported_response_type')
  if (fields.code_challenge_method !== 'S256' || !CHALLENGE.test(fields.code_challenge ?? '')) {
    return refuse('invalid_request')
  }
  const handle = handleOf(fields.resource, address)
  if (!handle) return refuse('invalid_target')
  return {
    ok: true,
    handle,
    client: fields.client_id,
    redirect: fields.redirect_uri,
    challenge: fields.code_challenge,
    resource: fields.resource,
    state: fields.state
  }
}

// The bytes of a 200 answer of type JSON, counted while they come, or null.
async function load(fetch, href, signal) {
  const response = await fetch(href, {redirect: 'manual', signal, headers: {accept: 'application/json'}})
  if (response.status !== 200 || !JSON_TYPE.test(response.headers.get('content-type') ?? '') || !response.body) {
    return null
  }
  const reader = response.body.getReader()
  const bytes = new Uint8Array(DOCUMENT_BYTES)
  let size = 0
  for (;;) {
    const {done, value} = await reader.read()
    if (done) return bytes.subarray(0, size)
    if (size + value.byteLength > DOCUMENT_BYTES) {
      await reader.cancel()
      return null
    }
    bytes.set(value, size)
    size += value.byteLength
  }
}

const timer = (ms, run) => {
  const id = setTimeout(run, ms)
  return () => clearTimeout(id)
}

/**
 * Fetches a client's document at the Worker: https, port 443, a host from clients, no redirect, 5 s,
 * 65,536 bytes, type JSON, client_id equal to its URL. Every failure is the one refusal invalid_client.
 * @param {string} id the client ID
 * @param {{clients: string[], fetch: typeof globalThis.fetch, after?: (ms: number, run: () => void) => () => void}} door
 * @returns {Promise<Refusal | {ok: true, client: Client, redirects: string[]}>}
 */
export async function clientDocument(id, {clients, fetch, after = timer}) {
  const url = clientURL(id, clients)
  if (!url) return refuse('invalid_client')
  const stop = new AbortController()
  let cancel = () => {}
  const late = new Promise(resolve => {
    cancel = after(DOCUMENT_MS, () => {
      stop.abort()
      resolve(null)
    })
  })
  const bytes = await Promise.race([late, load(fetch, url.href, stop.signal).catch(() => null)])
  cancel()
  if (!bytes) return refuse('invalid_client')
  let document
  try {
    document = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
  } catch {
    return refuse('invalid_client')
  }
  const redirects = document?.redirect_uris
  if (document?.client_id !== id || !Array.isArray(redirects) || !redirects.every(one => typeof one === 'string')) {
    return refuse('invalid_client')
  }
  const name = typeof document.client_name === 'string' ? document.client_name : ''
  return {ok: true, client: {id, host: url.hostname, name, document: await digest(bytes)}, redirects}
}

/**
 * All of /authorize that comes before the host is asked: the query, the client's document, the exact redirect.
 * The answer holds what the host's authorize message names. state is as the client sent it.
 * @param {URLSearchParams} params
 * @param {{address: string, clients: string[], fetch: typeof globalThis.fetch, after?: (ms: number, run: () => void) => () => void}} door
 */
export async function authorize(params, door) {
  const asked = checkAuthorize(params, door)
  if (!asked.ok) return asked
  const found = await clientDocument(asked.client, door)
  if (!found.ok) return found
  if (!found.redirects.includes(asked.redirect)) return refuse('invalid_request')
  return {...asked, client: found.client}
}

/** Where the browser goes after consent: the redirect with code, state and iss (RFC 9207). */
export function answer(redirect, {code, state, address}) {
  const url = new URL(redirect)
  url.searchParams.set('code', code)
  if (state !== null && state !== undefined) url.searchParams.set('state', state)
  url.searchParams.set('iss', address)
  return url.href
}

/** The S256 challenge of a verifier. */
export async function challengeOf(verifier) {
  return base64url(await sha256(new TextEncoder().encode(verifier)))
}

/** PKCE: whether a verifier is the one behind a challenge. */
export async function verifies(verifier, challenge) {
  return typeof verifier === 'string' && VERIFIER.test(verifier) && (await challengeOf(verifier)) === challenge
}

/**
 * The form of POST /token. The host judges the token itself; here only what has no form at all is refused.
 * @param {URLSearchParams} params
 * @param {{address: string}} door
 * @returns {Refusal | {ok: true, grant: 'authorization_code'|'refresh_token', token: string, verifier: string|null, client: string, redirect: string|null, handle: string|null}}
 */
export function checkToken(params, {address}) {
  const fields = read(params, [
    'grant_type',
    'code',
    'code_verifier',
    'client_id',
    'redirect_uri',
    'refresh_token',
    'resource'
  ])
  if (!fields?.grant_type || !fields.client_id) return refuse('invalid_request')
  const handle = fields.resource === null ? null : handleOf(fields.resource, address)
  if (fields.resource !== null && !handle) return refuse('invalid_target')
  const rest = {client: fields.client_id, redirect: fields.redirect_uri, handle}
  if (fields.grant_type === 'authorization_code') {
    if (fields.code === null || fields.code_verifier === null) return refuse('invalid_request')
    if (!TOKEN.test(fields.code) || !VERIFIER.test(fields.code_verifier)) return refuse('invalid_grant')
    return {ok: true, grant: 'authorization_code', token: fields.code, verifier: fields.code_verifier, ...rest}
  }
  if (fields.grant_type === 'refresh_token') {
    if (fields.refresh_token === null) return refuse('invalid_request')
    if (!TOKEN.test(fields.refresh_token)) return refuse('invalid_grant')
    return {ok: true, grant: 'refresh_token', token: fields.refresh_token, verifier: null, ...rest}
  }
  return refuse('unsupported_grant_type')
}

/**
 * The form of POST /revoke (RFC 7009). A token without the form of one is no fault: token is null, the answer
 * is 200 and nobody is asked.
 * @param {URLSearchParams} params
 * @returns {Refusal | {ok: true, token: string|null}}
 */
export function checkRevoke(params) {
  const fields = read(params, ['token', 'token_type_hint'])
  if (!fields?.token) return refuse('invalid_request')
  if (fields.token_type_hint !== null && !['access_token', 'refresh_token'].includes(fields.token_type_hint)) {
    return refuse('unsupported_token_type')
  }
  return {ok: true, token: TOKEN.test(fields.token) ? fields.token : null}
}

// Mcp-Name as the client meant it: plain, or UTF-8 in Base64 between the two marks.
function named(value) {
  const coded = SENTINEL.exec(value)
  if (!coded) return value
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(atob(coded[1]), char => char.charCodeAt(0)))
  } catch {
    return null
  }
}

/**
 * On 2026-07-28 the headers MCP-Protocol-Version and Mcp-Method, and Mcp-Name for a tool call, say what the
 * body says. An older revision needs none of them.
 * @param {{get(name: string): string|null}} headers
 * @param {any} message the parsed body
 * @returns {null | {status: 400, body: object}} null where the call may go on
 */
export function checkHeaders(headers, message) {
  const version = message?.params?._meta?.[VERSION_KEY]
  if (version === undefined) return null
  const same =
    version === STATELESS &&
    headers.get('MCP-Protocol-Version') === version &&
    headers.get('Mcp-Method') === message.method &&
    (message.method !== 'tools/call' || named(headers.get('Mcp-Name') ?? '') === message.params.name)
  if (same) return null
  const id = typeof message.id === 'string' || Number.isInteger(message.id) ? {id: message.id} : {}
  return {status: 400, body: {jsonrpc: '2.0', ...id, error: {code: HEADER_MISMATCH, message: 'HeaderMismatch'}}}
}
