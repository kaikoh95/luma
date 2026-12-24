// @ts-check
// Contract 5.9, THE PORT: the model port of Contract E over the adapters. Whatever an adapter does, a call ends with
// exactly one terminal event, or with none once the caller's signal has ended it.
const SILENCE = 90000,
  DELTA_BYTES = 512 * 1024,
  KEPT = 64,
  KEPT_MS = 600000
// The refusals that say something about the route itself, and which of its values they put in doubt.
const MARKS = {signed_out: 'ready', unavailable: 'available'}
// The programs and a paired machine answer whole, with no delta before it, so their own time bounds them and the silence
// does not: a program its 120 s, a paired call its lease and its host's port. ADAPTER has no field that says so.
const WHOLE = new Set(['codex', 'claude', 'gemini-cli'])
// What ends the wait for an adapter's next event in its place.
const CUT = Symbol('cut')

// A file of these types goes as it is, in base64. Every other one goes as text.
const AS_DATA = /^(?:image|audio|video)\/|^application\/pdf$/

const refused = (code, retryAfter = null) => ({type: 'refused', code, retryAfter})

// What is held in memory by its call: the newest 64 for 10 minutes. An older value is let go at the next touch, with no
// timer. What goes in and what comes out is a copy.
function held(clock) {
  const values = new Map()
  // The oldest stands first.
  const prune = () => {
    for (const [call, {at}] of values) {
      if (clock.now() - at < KEPT_MS) break
      values.delete(call)
    }
  }
  return {
    prune,
    clear: () => values.clear(),
    set(call, value) {
      values.delete(call)
      values.set(call, {at: clock.now(), value: structuredClone(value)})
      if (values.size > KEPT) values.delete(values.keys().next().value)
    },
    get(call) {
      prune()
      return values.has(call) ? structuredClone(values.get(call).value) : null
    }
  }
}

/**
 * @param {{adapters: Record<string, any>, own: () => string|null, clock: any, failed: Function,
 *   files?: (id: string, signal: AbortSignal) => Promise<Uint8Array|null>}} ports
 */
export function createModels({adapters, own, clock, failed, files}) {
  const replies = held(clock),
    usages = held(clock),
    inHand = new Set()
  let closed = false
  const prune = () => {
    replies.prune()
    usages.prune()
  }
  const kept = call => {
    prune()
    return replies.get(call)
  }
  const spent = call => {
    prune()
    return usages.get(call)
  }
  const mark = (route, code) => {
    // A mark that cannot be written changes nothing about how the call ends.
    try {
      if (Object.hasOwn(MARKS, code)) Promise.resolve(failed(route.id, MARKS[code])).catch(() => {})
    } catch {}
  }
  // A phone's own AI has an adapter of its own. Any other route on another machine is the paired adapter's, and
  // no route of this one is.
  const adapterFor = route =>
    route.provider === 'phone'
      ? adapters.phone
      : route.host !== own()
        ? adapters.paired
        : route.provider !== 'paired' && Object.hasOwn(adapters, route.provider)
          ? adapters[route.provider]
          : undefined

  // A PART WITH file: the copy of SPEC that the adapter gets, with a text file as quoted text and any other with
  // data, its base64. null where a file is not there, is not the one of its row, is no text, or is of a kind that
  // this route does not take. The SPEC of the caller is never changed, so no byte reaches a journal.
  async function withFiles(spec, signal) {
    if (!spec.parts.some(part => part.file)) return spec
    const parts = []
    for (const part of spec.parts) {
      const {file, ...rest} = part
      if (!file) {
        parts.push(part)
        continue
      }
      // A picture that the caller brought itself, of a screen: it is in no store and is never put in one.
      if (part.data !== undefined) {
        if (spec.route.takes?.images !== true) return null
        parts.push(part)
        continue
      }
      const bytes = await Promise.resolve(files?.(file.id, signal)).catch(() => null)
      if (!bytes || bytes.length !== file.size) return null
      if (AS_DATA.test(file.type)) {
        if (spec.route.takes?.[file.type.startsWith('image/') ? 'images' : 'audio'] !== true) return null
        parts.push({...part, data: Buffer.from(bytes).toString('base64')})
        continue
      }
      let text
      try {
        text = new TextDecoder('utf-8', {fatal: true}).decode(bytes)
      } catch {
        return null
      }
      if (text.includes('\0')) return null
      parts.push({...rest, text: rest.text + '\n' + JSON.stringify(text)})
    }
    return {...spec, parts}
  }

  async function* call(spec, signal) {
    prune()
    if (signal?.aborted) return
    if (closed) {
      yield refused('unavailable')
      return
    }
    const adapter = spec.purpose === 'reasoning-only' ? adapterFor(spec.route) : undefined
    if (!adapter) {
      yield refused('unsupported')
      return
    }

    const ended = new AbortController()
    let wake
    const cut = new Promise(resolve => {
      wake = resolve
    })
    // The wait is left first, so that nothing the adapter does about its signal is taken as an event.
    const end = () => {
      wake(CUT)
      ended.abort()
    }
    signal?.addEventListener('abort', end, {once: true})
    inHand.add(end)

    const whole = spec.route.host !== own() || WHOLE.has(spec.route.provider)
    let iterator,
      usage = null,
      last = {type: 'lost'},
      bytes = 0
    try {
      const sent = await Promise.race([cut, withFiles(spec, ended.signal)])
      // A file that cannot go: no provider is asked, and the route keeps its state.
      if (sent === null) last = refused('unsupported')
      else if (sent !== CUT) iterator = adapter.ask(sent, {signal: ended.signal})[Symbol.asyncIterator]()
      while (iterator) {
        const quiet = new AbortController()
        if (!whole)
          clock.sleep(SILENCE, quiet.signal).then(() => {
            if (!quiet.signal.aborted) end()
          })
        let next
        try {
          next = await Promise.race([cut, iterator.next()])
        } finally {
          quiet.abort()
        }
        if (next === CUT || next.done) break
        const event = next.value
        if (event.type === 'usage') {
          usage = event
          usages.set(spec.call, event)
        } else if (event.type === 'delta') {
          bytes += Buffer.byteLength(event.text)
          if (bytes > DELTA_BYTES) {
            last = refused('too_large')
            break
          }
          if (signal?.aborted) return
          yield {type: 'delta', text: event.text}
          if (signal?.aborted) return
        } else if (event.type === 'reply') {
          replies.set(spec.call, {text: event.text, use: event.use})
          last = {type: 'reply', text: event.text, use: event.use}
          break
        }
        // Only these three fields go on: no word of an error body may.
        else if (event.type === 'refused') {
          last = refused(event.code, event.retryAfter ?? null)
          mark(spec.route, event.code)
          break
        } else if (event.type === 'lost') break
      }
    } catch {
      last = {type: 'lost'}
    } finally {
      signal?.removeEventListener('abort', end)
      inHand.delete(end)
      ended.abort()
      // Not awaited: an adapter that never answers would hold the call.
      try {
        iterator?.return?.()?.catch(() => {})
      } catch {}
    }

    if (signal?.aborted) return
    if (usage) {
      yield usage
      if (signal?.aborted) return
    }
    yield last
  }

  function close() {
    closed = true
    for (const end of inHand) end()
    replies.clear()
    usages.clear()
  }

  return Object.freeze({call, kept, spent, close})
}
