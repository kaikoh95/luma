// @ts-check
// Contract 5.19, READING A PAGE: the real web port of the engine, for the anonymous reader. One public page, with a
// chain of redirects followed by hand. No profile, no cookie, no sign-in, and nothing that names the owner.
import {createHash} from 'node:crypto'
import {Resolver} from 'node:dns/promises'
import {get as httpsGet} from 'node:https'
import {BlockList, isIP} from 'node:net'
import {Problem} from './core.js'

// THE ADDRESS RULE, for the reader and for a site that the owner opens.
const invalid = 'Use a public HTTPS page without sign-in, credentials, ports, query parameters or fragments.'
const maxURL = 495 // An address stays short enough to be shown whole in an approval of 500 characters.
const privateSuffix =
  /(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$/i
const restricted =
  /(?:^|[-_. ])(?:log[-_ ]?(?:in|out|on)|sign[-_ ]?(?:in|out|up)|register|sso|oauth2?|auth|authorize|authentication|callback|accounts?|admin|sessions?|password|passcode|reset|verify|activate|confirm|invites?|join|pair|unsubscribe|webhooks?|checkout|payment|billing|delete|tokens?|secret|api[-_ ]?key|bearer|private)(?:$|[-_. ])/i
const opaque =
  /(?:^|[._-])(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|eyJ)[\w-]{8,}|[a-z\d]{32,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i
function safePart(raw) {
  const part = decodeURIComponent(raw).normalize('NFKC')
  return (
    part !== '.' &&
    part !== '..' &&
    /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(part) &&
    !restricted.test(part) &&
    !opaque.test(part)
  )
}

export function publicPage(value) {
  // Inspect the original authority and path too. URL normalizes away
  // explicit :443, empty credentials and traversal segments.
  if (typeof value === 'string' && value.length <= maxURL && value.isWellFormed() && !/[\s\\?#\p{C}]/u.test(value)) {
    const match = /^https:\/\/([a-z0-9.-]+)(\/.*)?$/i.exec(value)
    if (match)
      try {
        const url = new URL(value),
          host = url.hostname
        if (
          url.href.length <= maxURL &&
          host === match[1].toLowerCase() &&
          host.length <= 253 &&
          /\.[a-z]{2,63}$/.test(host) &&
          !isIP(host) &&
          !privateSuffix.test(host) &&
          host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) && safePart(label)) &&
          !url.pathname.includes('//') &&
          (match[2] || '').split('/').every(safePart)
        )
          return url
      } catch {
        /* URL and decoding errors may contain the input. */
      }
  }
  throw new Problem(400, invalid)
}

// Conservative globally routable subset only. In particular exclude shared
// and link-local space, IPv4-mapped addresses, translation and tunnel ranges.
const blocked = new BlockList()
for (const [ip, bits] of /** @type {[string, number][]} */ ([
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['168.63.129.16', 32],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3]
]))
  blocked.addSubnet(ip, bits)
for (const [ip, bits] of /** @type {[string, number][]} */ ([
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['2620:4f:8000::', 48],
  ['3fff::', 20]
]))
  blocked.addSubnet(ip, bits, 'ipv6')
function routable(ip, family) {
  if (typeof ip !== 'string' || ip.includes('%') || isIP(ip) !== family) return false
  return family === 4 ? !blocked.check(ip) : /^[23][a-f0-9]{3}:/i.test(ip) && !blocked.check(ip, 'ipv6')
}
async function addresses(resolver, hostname, family) {
  // Absolute names avoid the local search suffix. Never accept a partially
  // vetted set just because the other record family timed out.
  try {
    const ips = await resolver.resolve(hostname + '.', family === 4 ? 'A' : 'AAAA')
    if (!Array.isArray(ips) || ips.length > 64 || !ips.every(ip => routable(ip, family))) throw new Error()
    return ips
  } catch (error) {
    if (error?.code === 'ENODATA') return []
    throw error
  }
}

// A connection goes to a vetted, literal address: a name with no address, or with any that is not public, has none.
export async function browserAddress(hostname, resolver = new Resolver({timeout: 3000, tries: 1})) {
  if (
    typeof hostname !== 'string' ||
    hostname.length > 253 ||
    !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(hostname) ||
    privateSuffix.test(hostname) ||
    !hostname.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
  )
    throw new Error('Unavailable address')
  try {
    const [v4, v6] = await Promise.all([addresses(resolver, hostname, 4), addresses(resolver, hostname, 6)])
    const ip = v4[0] || v6[0]
    if (!ip) throw new Error('Unavailable address')
    return ip
  } finally {
    resolver.cancel()
  }
}

// Shared by the address field and the manual tab launcher. Inspect the raw
// path before URL normalization, including query keys and hash routes.
function publicStart(value) {
  if (typeof value !== 'string' || value.length > 495 || !value.isWellFormed() || /[\s\\\p{C}]/u.test(value))
    return false
  const [base, ...suffix] = value.split(/[?#]/)
  const match = /^https:\/\/([a-z0-9.-]+)(\/.*)?$/i.exec(base)
  if (!match) return false
  try {
    const url = new URL(value),
      host = url.hostname
    if (
      url.href.length > 495 ||
      host !== match[1].toLowerCase() ||
      host.length > 253 ||
      !/\.[a-z]{2,63}$/.test(host) ||
      url.pathname.includes('//') ||
      /(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$/i.test(
        host
      )
    )
      return false
    const labels = host.split('.')
    if (!labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false
    const parts = suffix
      .flatMap(s => s.split(/[&/]/))
      .flatMap(pair => {
        const [key, ...values] = pair.split('=')
        const name = decodeURIComponent(key)
          .normalize('NFKC')
          .replace(/[-_. ]/g, '')
        if (
          values.length &&
          /(?:code|token|secret|auth|signature|password|session|credential|passkey|apikey|accesskey|^(?:key|sig|pin|ticket|state|jwt|sid|pwd|otp))$/i.test(
            name
          )
        )
          throw Error()
        return [key, ...values].map(v => v.replaceAll('+', ' '))
      })
    return [...labels, ...(match[2] || '').split('/'), ...parts].every(raw => {
      const part = decodeURIComponent(raw).normalize('NFKC')
      return (
        part !== '.' &&
        part !== '..' &&
        /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(part) &&
        !/(?:^|[-_. ])(?:log[-_ ]?(?:in|out|on)|sign[-_ ]?(?:in|out|up)|register|sso|oauth2?|auth|authorize|authentication|callback|accounts?|admin|sessions?|password|passcode|reset|verify|activate|confirm|invites?|join|pair|unsubscribe|webhooks?|checkout|payment|billing|delete|tokens?|secret|api[-_ ]?key|bearer|private)(?:$|[-_. ])/i.test(
          part
        ) &&
        !/(?:^|[._-])(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|eyJ)[\w-]{8,}|[a-z\d]{32,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i.test(
          part
        )
      )
    })
  } catch {
    return false
  }
}

// Only a user-initiated tab may include a public query or fragment. The
// anonymous reader uses publicPage.
export function browserPage(value) {
  if (!publicStart(value)) throw new Problem(400, 'Enter a public HTTPS address without private access details.')
  publicPage(value.split(/[?#]/, 1)[0])
  return new URL(value)
}

export const linkReasons = Object.freeze({
  unsupported: {reason: 'redirect', say: 'It redirects in a way that Luma does not follow.'},
  target_not_granted: {reason: 'gated', say: 'The site asks for a sign-in or refuses readers.'},
  busy: {reason: 'timeout', say: 'The page took too long.'},
  not_found: {reason: 'unknown', say: 'The page could not be read.'}
})
// ONLY (Contract 5.25, A REDIRECT): the end of a read that a standing grant for one host let begin.
export const linkElsewhere = Object.freeze({
  code: 'target_not_granted',
  reason: 'elsewhere',
  say: 'It leads to another site than the one you allowed.'
})
const ends = Object.fromEntries(
  Object.entries(linkReasons).map(([code, {reason}]) => [reason, Object.freeze({ok: false, code, reason})])
)
ends.elsewhere = Object.freeze({ok: false, code: linkElsewhere.code, reason: linkElsewhere.reason})

const steps = 5,
  wholeMs = 15_000,
  bytes = 2_097_152,
  keptMs = 15 * 60_000
const headers = Object.freeze({
  Accept: 'text/html, text/plain;q=0.8',
  'Accept-Encoding': 'identity',
  'User-Agent': 'LumaReader/1.0'
})
const moved = [301, 302, 303, 307, 308],
  refuses = [401, 402, 403, 407, 429, 451]
const signIn = /(?:^|[-_./])(?:log[-_]?in|sign[-_]?in|sso|oauth2?|auth|authorize|authenticate)(?:$|[-_./])/i

/**
 * The small request of the reader's own: one GET to the one address it is given, under the name of the host, which
 * the certificate is checked against. It reads a body of status 200 alone, up to limit.
 * @param {typeof httpsGet} get
 */
export function pageRequest(get = httpsGet) {
  return ({address, host, path, headers, limit, signal}) =>
    new Promise((resolve, reject) => {
      const request = get(
        {
          host: address,
          servername: host,
          port: 443,
          method: 'GET',
          path,
          agent: false,
          rejectUnauthorized: true,
          headers: {Host: host, Connection: 'close', ...headers},
          signal
        },
        response => {
          const fail = () => {
            response.destroy()
            reject(new Error('unread'))
          }
          const {statusCode: status, headers: got} = response
          if (status !== 200) {
            response.destroy()
            return resolve({status, headers: got, body: Buffer.alloc(0)})
          }
          if (Number(got['content-length']) > limit) return fail()
          const parts = []
          let size = 0
          response.on('error', fail).on('aborted', fail)
          response.on('data', part => {
            size += part.length
            if (size > limit) fail()
            else parts.push(part)
          })
          response.on('end', () =>
            response.complete ? resolve({status, headers: got, body: Buffer.concat(parts)}) : fail()
          )
        }
      )
      request.on('error', reject)
    })
}

const entities = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '}
const plain = text =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (all, dec, hex, name) => {
    if (name) return entities[name.toLowerCase()] ?? all
    const point = dec ? Number(dec) : Number.parseInt(hex, 16)
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : all
  })

// The words of a page, and each link of it as a whole address behind its words.
function readable(html, base) {
  const linked = (all, a, b, c, words) => {
    try {
      const to = new URL(plain(a ?? b ?? c), base)
      return to.protocol === 'https:' ? words + ' (' + to.href + ')' : words
    } catch {
      return words
    }
  }
  return plain(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, linked)
      .replace(
        /<\/?(?:p|div|br|li|ul|ol|h[1-6]|tr|table|section|article|header|footer|title|blockquote|pre)\b[^>]*>/gi,
        '\n'
      )
      .replace(/<[^>]*>/g, '')
  )
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

/**
 * @param {{request?: Function, resolve?: (host: string) => Promise<string>, clock: any, surfaces: any}} ports
 */
export function createPageReader({request = pageRequest(), resolve = browserAddress, clock, surfaces}) {
  // TRIES: for each run the addresses that ended for good, and those that were too slow once.
  const runs = new Map()

  // An address that the anonymous reader may ask: not Luma's own surface, and a public host by today's rule.
  function judged(href) {
    if (!surfaces.address(href).ok) return null
    try {
      return publicPage(href)
    } catch {
      return null
    }
  }

  async function chain(address, signal, only) {
    const first = judged(address)
    if (!first) return ends.unknown
    let url = first
    const asked = url.origin,
      seen = new Set([url.href]),
      hops = [asked]
    for (let step = 0; ; step++) {
      // With only, no request and no question for its address goes to another host, the first one included.
      if (only !== null && url.hostname !== only) return ends.elsewhere
      let to
      try {
        // Resolved anew before each request, and the connection goes to this answer and to no other.
        to = await resolve(url.hostname)
      } catch {
        return step ? ends.redirect : ends.unknown
      }
      if (signal.aborted) return ends.timeout
      const reply = await request({address: to, host: url.hostname, path: url.pathname, headers, limit: bytes, signal})
      const {status, body} = reply,
        got = reply.headers ?? {}
      if (refuses.includes(status) || got['cf-mitigated'] === 'challenge') return ends.gated
      if (moved.includes(status)) {
        if (step === steps || typeof got.location !== 'string') return ends.redirect
        let named
        try {
          named = new URL(got.location, url)
        } catch {
          return ends.redirect
        }
        if (named.protocol === 'https:' && signIn.test(named.pathname)) return ends.gated
        const next = judged(named.href)
        if (!next || seen.has(next.href)) return ends.redirect
        seen.add(next.href)
        if (hops.at(-1) !== next.origin) hops.push(next.origin)
        url = next
        continue
      }
      const type = /^\s*(text\/html|application\/xhtml\+xml|text\/plain)\s*(?:;(.*))?$/i.exec(
          got['content-type'] ?? ''
        ),
        charset = /charset\s*=\s*"?([^";\s]+)/i.exec(type?.[2] ?? '')?.[1]
      if (
        status !== 200 ||
        !type ||
        (charset && !/^utf-?8$/i.test(charset)) ||
        !/^identity$/i.test(got['content-encoding'] ?? 'identity') ||
        !Buffer.isBuffer(body) ||
        !body.length ||
        body.length > bytes
      )
        return ends.unknown
      let text
      try {
        text = new TextDecoder('utf-8', {fatal: true}).decode(body)
      } catch {
        return ends.unknown
      }
      if (type[1].toLowerCase() !== 'text/plain') {
        if (/<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(text)) return ends.gated
        text = readable(text, url)
      }
      text = text.trim()
      if (!text || text.includes('\0')) return ends.unknown
      if (url.origin !== asked) text = 'Read at ' + url.origin + '\n' + text
      return {
        ok: true,
        text,
        bytes: body.length,
        sha: 'sha256:' + createHash('sha256').update(text).digest('hex'),
        at: clock.now(),
        address: url.href,
        hops
      }
    }
  }

  /**
   * @param {string} address
   * @param {{signal?: AbortSignal | null, run?: string | null, only?: string | null}} [options] only is null or the
   *   one host name that a standing grant names.
   */
  async function fetch(address, {signal = null, run = null, only = null} = {}) {
    const now = clock.now()
    for (const [id, one] of runs) if (now - one.at >= keptMs) runs.delete(id)
    /** @type {{at: number, ended: Map<string, object>, slow: Set<string>} | null} */
    let kept = null
    if (run !== null) {
      const mine = runs.get(run) ?? {at: now, ended: new Map(), slow: new Set()}
      mine.at = now
      runs.set(run, mine)
      if (mine.ended.has(address)) return mine.ended.get(address)
      kept = mine
    }
    if (signal?.aborted) return ends.timeout

    const whole = new AbortController(),
      stop = () => whole.abort()
    signal?.addEventListener('abort', stop, {once: true})
    clock.sleep(wholeMs, whole.signal).then(stop)
    const late = new Promise(done => whole.signal.addEventListener('abort', () => done(ends.timeout), {once: true}))
    const result = await Promise.race([chain(address, whole.signal, only).catch(() => ends.unknown), late])
    whole.abort()
    signal?.removeEventListener('abort', stop)

    // A stop of the run is no try, and neither is the end at another host: a press may still allow that address. A
    // slow page is asked once more, so that a continue of the owner can help.
    if (kept && !result.ok && !signal?.aborted && result !== ends.elsewhere) {
      if (result !== ends.timeout || kept.slow.has(address)) kept.ended.set(address, result)
      else kept.slow.add(address)
    }
    return result
  }

  return {fetch}
}
