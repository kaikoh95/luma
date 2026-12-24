// THE WIRE of Contract 5.9, for every adapter over HTTP. No word of an error body, a fetch error, an address
// or a key leaves this file: a failure is a code or one of the errors 'invalid_answer', 'unavailable' and 'lost'.
export const maxOutput = 8192
const maxRequest = 128 * 1024,
  maxAnswer = 2 * 1024 * 1024,
  maxLine = 256 * 1024

const invalid = () => new Error('invalid_answer')
const no = (code, retryAfter = null) => ({ok: false, code, retryAfter})

// Date.parse makes a date out of much that is none, so only the shape of an HTTP date reaches it.
function waitOf(value) {
  const text = value?.trim() ?? ''
  const ms = /^\d+(\.\d+)?$/.test(text)
    ? Number(text) * 1000
    : /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,? .*\d\d:\d\d:\d\d/.test(text)
      ? Date.parse(text) - Date.now()
      : NaN
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : null
}

function codeOf(status, wait) {
  if (status === 429 || ((status === 503 || status === 529) && wait !== null)) return 'limited'
  if (status === 401 || status === 403) return 'signed_out'
  if (status === 413) return 'too_large'
  // A 404 says that a model or an address is gone: that puts the route in doubt, not the answer.
  if (status === 404 || status >= 500 || (status >= 300 && status < 400)) return 'unavailable'
  return 'invalid_answer'
}

// body: the JSON text, or a value that is written as JSON here.
// lines: the chunks of the answer as they arrive, for events() or records(). Reading them throws
// 'invalid_answer' over a bound, 'unavailable' when the connection ends before a first byte and 'lost'
// after one. A signal of the caller that ends rejects with its reason, here and there.
// most: the bound of the body, which only a call that carries a picked file raises.
export async function post({
  url,
  headers,
  body,
  signal,
  fetcher = fetch,
  connectMs = 30000,
  whole = 300000,
  most = maxRequest
}) {
  signal?.throwIfAborted()
  const sent = typeof body === 'string' ? body : JSON.stringify(body)
  if (Buffer.byteLength(sent) > most) return no('too_large')
  const end = new AbortController()
  const connecting = setTimeout(() => end.abort(), connectMs)
  const all = setTimeout(() => end.abort(), whole)
  let reader
  const close = () => {
    clearTimeout(connecting)
    clearTimeout(all)
    reader?.cancel().catch(() => {})
    end.abort()
  }
  let response
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers: {'content-type': 'application/json', ...headers},
      body: sent,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, end.signal]) : end.signal
    })
  } catch {
    close()
    signal?.throwIfAborted()
    return no('unavailable')
  }
  clearTimeout(connecting)
  reader = response.body?.getReader()
  if (!response.ok || response.redirected) {
    close()
    const wait = waitOf(response.headers.get('retry-after'))
    return no(response.redirected ? 'unavailable' : codeOf(response.status, wait), wait)
  }
  if (!reader || Number(response.headers.get('content-length')) > maxAnswer) {
    close()
    return no('invalid_answer')
  }
  async function* lines() {
    let total = 0,
      line = 0
    try {
      for (;;) {
        let step
        try {
          step = await reader.read()
        } catch {
          signal?.throwIfAborted()
          throw new Error(total ? 'lost' : 'unavailable')
        }
        if (step.done) return
        const chunk = step.value
        total += chunk.byteLength
        if (total > maxAnswer) throw invalid()
        let from = 0
        for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
          if (line + at - from > maxLine) throw invalid()
          line = 0
          from = at + 1
        }
        line += chunk.byteLength - from
        if (line > maxLine) throw invalid()
        yield chunk
      }
    } finally {
      close()
    }
  }
  return {ok: true, lines: lines(), close}
}

// Whole lines out of chunks that may be cut at any byte. A byte 10 is never a part of a longer letter.
async function* split(chunks) {
  let held = []
  for await (const chunk of chunks) {
    let from = 0
    for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
      held.push(chunk.subarray(from, at))
      yield {bytes: Buffer.concat(held), ended: true}
      held = []
      from = at + 1
    }
    held.push(chunk.subarray(from))
  }
  const rest = Buffer.concat(held)
  if (rest.length) yield {bytes: rest, ended: false}
}

function textOf(bytes) {
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes).replace(/\r$/, '')
  } catch {
    throw invalid()
  }
}

// An event without its blank line never arrived whole and is dropped.
export async function* events(lines) {
  let event = '',
    data = []
  for await (const {bytes, ended} of split(lines)) {
    if (!ended) return
    const line = textOf(bytes)
    if (!line) {
      if (data.length) yield {event: event || 'message', data: data.join('\n')}
      event = ''
      data = []
      continue
    }
    if (line.startsWith(':')) continue
    const field = /^(event|data|id|retry)(?:: ?(.*))?$/s.exec(line)
    if (!field) throw invalid()
    if (field[1] === 'event') event = field[2] ?? ''
    if (field[1] === 'data') data.push(field[2] ?? '')
  }
}

export async function* records(lines) {
  for await (const {bytes} of split(lines)) {
    const line = textOf(bytes)
    if (!line.trim() || line.startsWith(':')) continue
    let value
    try {
      value = JSON.parse(line)
    } catch {
      throw invalid()
    }
    yield value
  }
}

export function names(tools) {
  const own = new Map()
  const out = tools.map(({name, description, schema}) => {
    const clean = name.replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 64) || '_'
    let wire = clean
    for (let n = 2; own.has(wire); n++) wire = clean.slice(0, 63 - String(n).length) + '_' + n
    own.set(wire, name)
    return {name: wire, description, schema}
  })
  return {out, back: name => own.get(name) ?? null}
}

export function use(text) {
  if (text === '') return {}
  let input
  try {
    input = JSON.parse(text)
  } catch {
    throw invalid()
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid()
  return input
}

export function prompt(parts) {
  const joined = trusted =>
    parts
      .filter(part => (part.trusted === true) === trusted)
      .map(part => part.text)
      .join('\n\n')
  return {system: joined(true), user: joined(false)}
}

// THE PICKED FILES: the bound of the body for a call that carries a file, and undefined, the usual one, for every other.
export const mostFor = parts => (parts.some(part => part.data) ? 17 * 1024 * 1024 : undefined)
