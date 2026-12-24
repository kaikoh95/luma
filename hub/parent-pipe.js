// Contract PIPE, the one reader of standard input. Nothing here logs: a line holds secrets.
import {PassThrough} from 'node:stream'

const LIMIT = 65536
const KEPT = 16
const SECRET = /^[A-Za-z0-9_-]{32,128}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const FIELDS = ['type', 'token', 'proof', 'instance', 'linkKey']
// wrapKey may be left out: a writer of step 4 does not send it.
const OPTIONAL = ['wrapKey']
const utf8 = new TextDecoder('utf-8', {fatal: true})
const failed = () => new Error('no_start_line')

// The object of a line with a known type, or null.
function parsed(bytes) {
  let line
  try {
    line = JSON.parse(utf8.decode(bytes))
  } catch {
    return null
  }
  return line?.type === 'start' || line?.type === 'press' ? line : null
}

const key = value =>
  value === null ||
  (typeof value === 'string' &&
    Buffer.from(value, 'base64').length === 32 &&
    Buffer.from(value, 'base64').toString('base64') === value)
const good = line =>
  Object.keys(line).every(field => FIELDS.includes(field) || OPTIONAL.includes(field)) &&
  FIELDS.every(field => Object.hasOwn(line, field)) &&
  typeof line.token === 'string' &&
  SECRET.test(line.token) &&
  typeof line.proof === 'string' &&
  SECRET.test(line.proof) &&
  typeof line.instance === 'string' &&
  UUID.test(line.instance) &&
  key(line.linkKey) &&
  key(line.wrapKey ?? null)

// Hands each line of at most LIMIT bytes to take. A longer one is dropped up to its line feed.
function reader(take) {
  let parts = [],
    size = 0,
    long = false
  return chunk => {
    let rest = Buffer.from(chunk)
    for (;;) {
      const end = rest.indexOf(10)
      const part = end < 0 ? rest : rest.subarray(0, end)
      size += part.length
      long ||= size > LIMIT
      if (long) parts = []
      else parts.push(part)
      if (end < 0) return
      if (!long) take(Buffer.concat(parts))
      parts = []
      size = 0
      long = false
      rest = rest.subarray(end + 1)
    }
  }
}

const quietly = (fn, value) => {
  try {
    fn(value)
  } catch {}
}

export function parentPipe(stream) {
  const sinks = {start: [], press: []}
  const kept = []
  const enders = []
  const waiting = new Set()
  const outputs = []
  // The first start line, good or bad, settles this for good.
  let start = null
  let over = false

  const read = reader(bytes => {
    const value = parsed(bytes)
    if (!value) return
    const line = {bytes, value}
    if (value.type === 'start') {
      if (start) return
      start = good(value) ? {...line, value: Object.freeze({...value, wrapKey: value.wrapKey ?? null})} : {error: true}
      for (const settle of [...waiting]) settle()
      if (start.error) return
    }
    const to = sinks[value.type]
    if (to.length) for (const sink of to) sink(line)
    else if (value.type !== 'start' && kept.length < KEPT) kept.push(line)
  })

  function subscribe(type, sink) {
    if (!sinks[type]) return
    sinks[type].push(sink)
    if (type === 'start') {
      if (start && !start.error) sink(start)
      return
    }
    for (let at = 0; at < kept.length; ) {
      if (kept[at].value.type === type) sink(...kept.splice(at, 1))
      else at++
    }
  }

  function finish() {
    if (over) return
    over = true
    for (const settle of [...waiting]) settle(true)
    for (const out of outputs) out.end()
    for (const fn of enders.splice(0)) quietly(fn)
  }

  stream.on('data', read)
  stream.on('end', finish)
  stream.on('close', finish)
  stream.on('error', finish)

  return {
    on(type, fn) {
      subscribe(type, line => quietly(fn, line.value))
    },
    start({timeout = 10000} = {}) {
      return new Promise((resolve, reject) => {
        let timer
        const settle = last => {
          if (!start && !last) return
          clearTimeout(timer)
          waiting.delete(settle)
          if (start && !start.error) resolve(start.value)
          else reject(failed())
        }
        if (start || over) return settle(true)
        waiting.add(settle)
        timer = setTimeout(settle, timeout, true)
      })
    },
    lines(type) {
      const out = new PassThrough()
      subscribe(type, ({bytes}) => {
        if (out.writable) out.write(Buffer.concat([bytes, Buffer.from('\n')]))
      })
      if (over) out.end()
      else outputs.push(out)
      return out
    },
    ended(fn) {
      if (over) process.nextTick(quietly, fn)
      else enders.push(fn)
    },
    close() {
      stream.off('data', read)
      stream.off('end', finish)
      stream.off('close', finish)
      stream.off('error', finish)
      // A late fault of a closed pipe must not end the process.
      stream.on('error', () => {})
      stream.pause()
    }
  }
}
