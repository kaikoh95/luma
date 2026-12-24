// Contract 5.9, THE ADAPTERS OVER HTTP, ollama: the Ollama on this machine and a saved address, by api/chat. A saved
// address that ends in /v1/ is called by chat completions, as today, and the compatible adapter does that.
// The Ollama of this machine is asked for its list before each call, and a saved address is not. No word of an error
// that a server sends leaves this file.
import {post, records, names, use, prompt, maxOutput, mostFor} from './model-wire.js'
import {count} from './model-anthropic.js'
import {createCompatible} from './model-compatible.js'

const refused = (code, retryAfter = null) => ({type: 'refused', code, retryAfter})
const invalid = () => new Error('invalid_answer')

const loopback = host => host === 'localhost' || host === '[::1]' || /^127(\.\d+){3}$/.test(host)

// Whether this route may use the address that open() gave. The Ollama of this machine is on loopback and by api/chat.
// A saved address was checked when it was saved, and its key goes over HTTPS or loopback alone.
function allowed(provider, {key}, url) {
  const near = loopback(url.hostname)
  if (provider !== 'ollama-custom') return near && !url.pathname.endsWith('/v1/')
  return url.protocol === 'https:' || !key || near
}

// The longest list that is read, and the longest wait for it.
const maxList = 2 * 1024 * 1024,
  listMs = 2500

// The row of a tag that runs on this machine, by the rule of modelId in providers.js.
const runsHere = (row, model) => {
  const id = row?.name ?? row?.model
  return (
    id === model &&
    /^[a-z0-9][a-z0-9_.:/-]{0,119}$/i.test(id) &&
    !id.includes('..') &&
    !id.includes('//') &&
    !/(?:^|[.:/_-])cloud(?:$|[.:/_-])/i.test(id) &&
    !row.remote_model &&
    !row.remote_host &&
    Number.isSafeInteger(row.size) &&
    row.size > 1024 * 1024
  )
}

// Whether the server holds the tag now as one that runs on this machine. A tag can be replaced with a cloud model
// after the owner chose it, and its text would then leave the machine. It rejects where there is no list.
async function holds(base, model, {fetcher, signal}) {
  const response = await fetcher(base + 'tags', {
    method: 'GET',
    headers: {accept: 'application/json'},
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(listMs)])
  })
  if (!response.ok || response.redirected) {
    response.body?.cancel().catch(() => {})
    throw new Error('unavailable')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxList) throw invalid()
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')).models.some(row => runsHere(row, model))
}

function request({route, parts, schema}, tools) {
  const {system, user} = prompt(parts)
  // The picked pictures, in Ollama's own form: their base64 beside the text of the message.
  const images = parts.filter(part => part.data).map(part => part.data)
  return {
    model: route.model,
    messages: [
      ...(system ? [{role: 'system', content: system}] : []),
      {role: 'user', content: user, ...(images.length ? {images} : {})}
    ],
    stream: true,
    think: false,
    options: {num_predict: maxOutput},
    ...(tools.length
      ? {
          tools: tools.map(({name, description, schema}) => ({
            type: 'function',
            function: {name, description, parameters: schema}
          }))
        }
      : {}),
    ...(schema ? {format: schema} : {})
  }
}

// The last record alone has the counts.
function usageOf(record) {
  const usage = {
    input: count(record.prompt_eval_count),
    cacheRead: count(record.prompt_eval_cached_count),
    cacheWrite: 'unknown',
    output: count(record.eval_count),
    reasoning: 'unknown'
  }
  return Object.values(usage).some(Number.isSafeInteger) ? {type: 'usage', ...usage, source: 'provider'} : null
}

export function createOllama({fetcher = fetch, open}) {
  // Chat completions, for a saved address that ends in /v1/. The connection is the one read for this call. The name
  // is that of the server whose request has today's form: max_tokens.
  const chat = (spec, connection, signal) =>
    createCompatible('llamacpp', {fetcher, open: async () => connection}).ask(
      {...spec, route: {...spec.route, provider: 'llamacpp'}},
      {signal}
    )

  async function* ask(spec, {signal}) {
    const {route} = spec
    let connection
    // open() rejects where the key may not be opened, and nothing is sent then.
    try {
      connection = await open(route.connection)
    } catch {
      if (!signal.aborted) yield refused('signed_out')
      return
    }
    if (signal.aborted) return
    const url = URL.parse(connection.base ?? '')
    if (!url || !allowed(route.provider, connection, url)) {
      yield refused('unsupported')
      return
    }
    const offered = route.takes?.tools === true ? spec.tools : []
    if (url.pathname.endsWith('/v1/')) {
      yield* chat({...spec, tools: offered}, connection, signal)
      return
    }
    if (route.provider === 'ollama') {
      // No list and no such row end alike: nothing of the request is sent.
      const present = await holds(connection.base, route.model, {fetcher, signal}).catch(() => false)
      if (signal.aborted) return
      if (!present) {
        yield refused('unavailable')
        return
      }
    }
    const tools = names(offered)
    let answer
    try {
      answer = await post({
        url: connection.base + 'chat',
        body: request(spec, tools.out),
        signal,
        fetcher,
        most: mostFor(spec.parts),
        headers: {
          accept: 'application/x-ndjson',
          ...(route.provider === 'ollama-custom' && connection.key ? {authorization: 'Bearer ' + connection.key} : {})
        }
      })
      if (!answer.ok) {
        yield refused(answer.code, answer.retryAfter)
        return
      }
      const calls = []
      let text = '',
        last = null
      for await (const record of records(answer.lines)) {
        if (!record || typeof record !== 'object' || record.error) throw invalid()
        const message = record.message
        for (const call of message?.tool_calls ?? []) calls.push(call.function)
        const delta = message?.content
        const told = typeof delta === 'string' && delta !== ''
        if (told) {
          text += delta
          yield {type: 'delta', text: delta}
        }
        if (record.done === true) {
          last = record
          break
        }
        // Thinking, a tool use and a sign of life: the model is still working.
        if (!told) yield {type: 'working'}
      }
      if (!last) {
        yield {type: 'lost'}
        return
      }
      const usage = usageOf(last)
      if (usage) yield usage
      const reason = last.done_reason
      if (reason !== undefined && reason !== 'stop') {
        yield refused(reason === 'length' ? 'too_long' : 'invalid_answer')
        return
      }
      const uses = []
      for (const call of calls) {
        const own = tools.back(call?.name)
        if (own === null) {
          yield refused('tool_refused')
          return
        }
        uses.push({name: own, input: use(JSON.stringify(call.arguments ?? {}))})
      }
      yield {type: 'reply', text, use: uses}
    } catch (error) {
      if (signal.aborted) return
      yield ['invalid_answer', 'unavailable'].includes(error.message) ? refused(error.message) : {type: 'lost'}
    } finally {
      answer?.close?.()
    }
  }
  return {ask}
}
