// @ts-check
// What belongs to Luma. Every executor of step 3 asks this file, so there is no second list (Contract 3A).
// It fails closed: an address or app that it cannot judge is refused.

export const passport = 'https://kaikoh.io'

const privateEndings = new Set([
  'local',
  'localhost',
  'localdomain',
  'internal',
  'intranet',
  'home',
  'lan',
  'private',
  'corp',
  'arpa',
  'onion'
])
const browsers = [
  'safari',
  'chrome',
  'chromium',
  'browser',
  'firefox',
  'msedge',
  'microsoftedge',
  'brave',
  'vivaldi',
  'opera',
  'comet',
  'webkit'
]

const refused = at => ({ok: false, code: 'unsupported', at})

function parse(value) {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

// Asks about a parsed https URL. The parser has already turned every IPv4 notation into four numbers.
function publicHost({hostname}) {
  if (hostname.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return false
  if (!hostname.includes('.') || hostname.endsWith('.')) return false
  if (privateEndings.has(hostname.slice(hostname.lastIndexOf('.') + 1))) return false
  return hostname !== 'ts.net' && !hostname.endsWith('.ts.net')
}

// An origin together with its www form, or its form without www.
function forms(origin) {
  const url = typeof origin === 'string' ? parse(origin) : null
  if (url?.protocol !== 'https:' || url.href !== url.origin + '/')
    throw new TypeError('A surface of Luma must be an https origin')
  const other = url.host.startsWith('www.') ? url.host.slice(4) : 'www.' + url.host
  return [url.origin, 'https://' + other]
}

export function createSurfaces({portal, hosts = []}) {
  const own = new Set([portal, passport, ...hosts].flatMap(forms))

  function address(value) {
    const url = typeof value === 'string' && value.length <= 2000 ? parse(value) : null
    if (url?.protocol !== 'https:' || url.username || url.password || url.port || !publicHost(url))
      return refused('address')
    if (own.has(url.origin)) return refused('own-surface')
    return {ok: true, origin: url.origin, href: url.href}
  }

  function app(value) {
    const {application, bundle = null} = value ?? {}
    const name =
      typeof application === 'string'
        ? application
            .normalize('NFKC')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]/gu, '')
        : ''
    const id = typeof bundle === 'string' ? bundle.toLowerCase() : ''
    if (name.includes('luma') || id === 'local.luma' || id.startsWith('local.luma.')) return refused('own-surface')
    if (!name || name === 'arc' || browsers.some(word => name.includes(word))) return refused('application')
    return {ok: true}
  }

  return Object.freeze({address, app})
}
