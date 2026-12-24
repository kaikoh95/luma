// @ts-check
// Contract 6.2: what the loopback listener answers from the moment the port stands until the hub is ready.
// A phone that hears 401 forgets its pairing, so everything that is not named here gets 503 and a retry time.
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {parsePage} from '../web/routes.js'

const web = fileURLToPath(new URL('../web/', import.meta.url))
// The start page, its files and what it imports. No other file is served meanwhile.
const files = new Map([
  ['/start.js', 'text/javascript; charset=utf-8'],
  ['/start.css', 'text/css'],
  ['/local-key.js', 'text/javascript; charset=utf-8']
])
const security = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin'
}
const RETRY_SECONDS = 5
const FAULTS = new Set([
  'space',
  'copy',
  'import_differs',
  'old_data_unreadable',
  'store_damaged',
  'store_newer',
  'store_missing',
  'keys_locked',
  'moved'
])
// The two codes of the host's secrets are told as keys_locked.
const TOLD_AS = new Map([
  ['secrets_locked', 'keys_locked'],
  ['store_key', 'keys_locked'],
  // A move of v1 that stands, or that has retired this computer: the same question as for the old mark.
  ['host_moving', 'moved'],
  ['host_retired', 'moved']
])

const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null)

// status() as a page may hear it: the named fields alone, and a code of the closed list. So no path, title or
// name gets out, whatever the caller's object holds.
function told(state) {
  const code = state.fault && (TOLD_AS.get(state.fault.code) ?? state.fault.code)
  return {
    step: typeof state.step === 'string' && /^[a-z][a-z0-9.-]{0,39}$/.test(state.step) ? state.step : null,
    done: count(state.done) ?? 0,
    of: count(state.of) ?? 0,
    fault: state.fault
      ? {code: FAULTS.has(code) ? code : 'unknown', needed: count(state.fault.needed), free: count(state.fault.free)}
      : null,
    ready: state.ready === true
  }
}

function send(res, status, body, headers = {}) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))
  res.writeHead(status, {...security, 'Content-Type': 'application/json', ...headers, 'Content-Length': bytes.length})
  res.end(bytes)
}

// A small JSON object, or an empty one. Nothing here takes more than a code.
async function read(req) {
  const parts = []
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size <= 4096) parts.push(part)
  }
  if (size > 4096) return {}
  try {
    const value = JSON.parse(Buffer.concat(parts).toString())
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

/**
 * @param {{port: number, instance: string|null, codes: ReturnType<typeof import('./dashboard-codes.js').dashboardCodes>, status: () => any}} options
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => boolean}
 * True where it answers the request. Once status says ready that is /v1/start alone, and the hub answers the rest.
 */
export function startPage({port, instance, codes, status}) {
  const host = '127.0.0.1:' + port

  async function post(req, res, path) {
    if (path === '/v1/dashboard-key') {
      const {code} = await read(req)
      const key = typeof code === 'string' ? codes.redeem(code) : null
      return key ? send(res, 200, {key}) : send(res, 401, {error: 'Open the dashboard again.'})
    }
    const header = req.headers.authorization
    const key = header?.startsWith('Bearer ') ? header.slice(7) : null
    await read(req)
    if (!key || !codes.owns(key)) return send(res, 401, {error: 'Open the dashboard again.'})
    // A key passes its family on, so ending that family ends this code too.
    send(res, 200, {code: codes.mint({key})})
  }

  return (req, res) => {
    const path = req.url ?? ''
    const get = req.method === 'GET'
    const state = status()
    if (state.ready && !(get && path === '/v1/start')) return false
    // The dashboard's rule for Host and Origin.
    const {origin} = req.headers
    if (req.headers.host !== host || (origin && origin !== 'http://' + host))
      send(res, 403, {error: 'This address is not allowed.'})
    else if (get && path === '/health') send(res, 200, {ok: true}, instance ? {'X-Luma-Instance': instance} : {})
    else if (get && path === '/v1/start') send(res, 200, told(state))
    else if (get && files.has(path))
      send(res, 200, readFileSync(web + path.slice(1)), {'Content-Type': files.get(path)})
    else if (get && parsePage(path))
      send(res, 200, readFileSync(web + 'start.html'), {'Content-Type': 'text/html; charset=utf-8'})
    else if (req.method === 'POST' && (path === '/v1/dashboard-key' || path === '/v1/dashboard-code'))
      post(req, res, path).catch(() => {
        if (!res.headersSent) send(res, 500, {error: 'Luma could not answer.'})
        else res.end()
      })
    else send(res, 503, {code: 'preparing', error: 'Luma is getting ready.'}, {'Retry-After': String(RETRY_SECONDS)})
    return true
  }
}
