// @ts-check
// Addresses the hosted Worker will not fetch (Contract 5.26). A Worker cannot see the address that a name
// resolved to: the list of hosts that Kai sets is therefore the real bound, and isPrivate is the second.

// Version 4 blocks that are loopback, private, link-local, shared or reserved: first address and prefix length.
const BLOCKS = [
  [0, 0, 0, 0, 8],
  [10, 0, 0, 0, 8],
  [100, 64, 0, 0, 10],
  [127, 0, 0, 0, 8],
  [169, 254, 0, 0, 16],
  [172, 16, 0, 0, 12],
  [192, 0, 0, 0, 24],
  [192, 0, 2, 0, 24],
  [192, 88, 99, 0, 24],
  [192, 168, 0, 0, 16],
  [198, 18, 0, 0, 15],
  [198, 51, 100, 0, 24],
  [203, 0, 113, 0, 24],
  [224, 0, 0, 0, 3] // multicast, reserved and broadcast
].map(([a, b, c, d, bits]) => ({first: ((a * 256 + b) * 256 + c) * 256 + d, size: 2 ** (32 - bits)}))

// Names that stay on this computer or this network.
const LOCAL = ['localhost', 'local', 'internal', 'lan', 'home', 'corp', 'arpa', 'test', 'invalid', 'example', 'onion']

const NUMBER = /^(0x[0-9a-f]*|[0-9]+)$/

// One part as a browser reads it: 0x is hexadecimal, a leading 0 is octal.
function part(text) {
  if (text.startsWith('0x')) return text.length === 2 ? 0 : Number.parseInt(text.slice(2), 16)
  if (text.length > 1 && text[0] === '0') return /^[0-7]+$/.test(text) ? Number.parseInt(text, 8) : Number.NaN
  return Number(text)
}

// The 32 bits of a version 4 address in any form a browser accepts, or null: 127.1, 0177.0.0.1, 0x7f000001.
function four(host) {
  const parts = host.split('.')
  if (parts.length > 4 || !parts.every(text => NUMBER.test(text))) return null
  const numbers = parts.map(part)
  const last = numbers.pop()
  if (numbers.some(number => !(number <= 255)) || !(last < 256 ** (4 - numbers.length))) return null
  return numbers.reduce((sum, number, index) => sum + number * 256 ** (3 - index), last)
}

// The eight groups of a version 6 address, or null.
function six(text) {
  const dotted = /:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number)
    if (Math.max(a, b, c, d) > 255) return null
    text = `${text.slice(0, dotted.index + 1)}${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const [head, tail] = halves.map(half => (half ? half.split(':') : []))
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head
  if (groups.length !== 8 || (tail && head.length + tail.length > 7)) return null
  if (!groups.every(group => /^[0-9a-f]{1,4}$/.test(group))) return null
  return groups.map(group => Number.parseInt(group, 16))
}

// Version 6 is public only inside 2000::/3, without the protocol, documentation and 6to4 blocks. That leaves
// out loopback, mapped, translated, unique local, link-local and multicast addresses together.
function publicSix([first, second]) {
  if (first < 0x2000 || first > 0x3fff) return false
  if (first === 0x2001 && (second < 0x200 || second === 0xdb8)) return false
  if (first === 0x2002 || (first === 0x3fff && second < 0x1000)) return false
  return true
}

/**
 * True for every loopback, private, link-local, shared, mapped and reserved address, for a name that is one,
 * and for whatever cannot be read as a public host.
 * @param {string} address a host as a URL holds it: a name, or an address of version 4 or 6
 * @returns {boolean}
 */
export function isPrivate(address) {
  if (typeof address !== 'string') return true
  let host = address.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (host.includes(':')) {
    const groups = six(host)
    return !groups || !publicSix(groups)
  }
  if (host.endsWith('.')) host = host.slice(0, -1)
  const labels = host.split('.')
  const last = labels[labels.length - 1]
  if (NUMBER.test(last)) {
    const number = four(host)
    return number === null || BLOCKS.some(({first, size}) => number >= first && number < first + size)
  }
  if (labels.length < 2 || !labels.every(label => /^[a-z0-9-]{1,63}$/.test(label))) return true
  return LOCAL.includes(last)
}
