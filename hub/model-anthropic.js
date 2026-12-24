// Contract 5.9, THE ADAPTERS OVER HTTP, anthropic. hub/model-gemini.js takes adapter() and count() from here.
// No word of an error that a provider sends leaves this file.
import {post, events, names, use, prompt, patientFetch} from './model-wire.js'

const refused = (code, retryAfter = null) => ({type: 'refused', code, retryAfter})
const invalid = () => new Error('invalid_answer')
// Where the provider does not say what a model can write: what every current model takes.
const OUTPUT = 64000
export const count = n => (Number.isSafeInteger(n) && n >= 0 && n < 1e9 ? n : 'unknown')
export const effortOf = ({effort, efforts}) => (effort && efforts?.includes(effort) ? effort : null)

// One call over a provider's stream. request(SPEC, tools) -> {url, headers(key), body}. read() -> a reader of one
// answer: take(value) reads one event and gives {delta, usage, done}, done at the provider's end mark. calls holds
// the tool uses as they arrive, their input as JSON text, and end() says how an answer with an end mark stopped.
export function adapter({request, read}, {fetcher, open}) {
  async function* ask(spec, {signal}) {
    let connection
    // open() rejects where the key may not be opened, and nothing is sent then.
    try {
      connection = await open(spec.route.connection)
    } catch {
      if (!signal.aborted) yield refused('signed_out')
      return
    }
    if (signal.aborted) return
    const tools = names(spec.tools)
    const {url, headers, body} = await request(spec, tools.out, {key: connection.key, signal})
    let answer
    try {
      answer = await post({
        url,
        body,
        signal,
        fetcher,
        headers: {accept: 'text/event-stream', ...headers(connection.key)}
      })
      if (!answer.ok) {
        yield refused(answer.code, answer.retryAfter)
        return
      }
      const reader = read()
      let text = '',
        told = '',
        done = false
      for await (const {data} of events(answer.lines)) {
        let piece
        try {
          piece = reader.take(JSON.parse(data))
        } catch {
          throw invalid()
        }
        let gave = false
        if (typeof piece.delta === 'string' && piece.delta) {
          text += piece.delta
          gave = true
          yield {type: 'delta', text: piece.delta}
        }
        if (piece.usage && Object.values(piece.usage).some(Number.isSafeInteger)) {
          const usage = {type: 'usage', ...piece.usage, source: 'provider'}
          if (JSON.stringify(usage) !== told) {
            told = JSON.stringify(usage)
            gave = true
            yield usage
          }
        }
        if (piece.done) {
          done = true
          break
        }
        // STILL WORKING: a record that gave nothing else still tells the port that the answer goes on. It carries no
        // word of what the model wrote there.
        if (!gave) yield {type: 'working'}
      }
      if (!done) {
        yield {type: 'lost'}
        return
      }
      const stopped = reader.end()
      if (stopped !== 'reply') {
        yield refused(stopped === 'length' ? 'too_long' : 'invalid_answer')
        return
      }
      const uses = []
      for (const {name: wire, args} of reader.calls.values()) {
        const own = tools.back(wire)
        if (own === null) {
          yield refused('tool_refused')
          return
        }
        uses.push({name: own, input: use(args)})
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

// Anthropic takes no request without a bound of the answer, so the bound is the most that the model can write, as the
// provider says it. It is asked once for each model.
const outputs = fetcher => {
  const known = new Map()
  return async (model, key, signal) => {
    if (known.has(model)) return known.get(model)
    try {
      const response = await fetcher('https://api.anthropic.com/v1/models/' + encodeURIComponent(model), {
        headers: {'x-api-key': key, 'anthropic-version': '2023-06-01'},
        redirect: 'error',
        signal
      })
      const most = response.ok ? (await response.json()).max_tokens : null
      if (!Number.isSafeInteger(most) || most < 1) return OUTPUT
      known.set(model, most)
      return most
    } catch {
      return OUTPUT
    }
  }
}

async function request({route, parts, schema}, tools, {key, signal}, outputOf) {
  const {system} = prompt(parts),
    effort = effortOf(route)
  const output = {...(effort ? {effort} : {}), ...(schema ? {format: {type: 'json_schema', schema}} : {})}
  return {
    url: 'https://api.anthropic.com/v1/messages',
    headers: key => ({'x-api-key': key, 'anthropic-version': '2023-06-01'}),
    body: {
      model: route.model,
      ...(system ? {system: [{type: 'text', text: system}]} : {}),
      messages: [
        {
          role: 'user',
          // A picked picture or PDF stands behind the part that names it.
          content: parts
            .filter(part => part.trusted !== true)
            .flatMap(({text, file, data}) => [
              {type: 'text', text},
              ...(data
                ? [
                    {
                      type: file.type === 'application/pdf' ? 'document' : 'image',
                      source: {type: 'base64', media_type: file.type, data}
                    }
                  ]
                : [])
            ])
        }
      ],
      max_tokens: await outputOf(route.model, key, signal),
      stream: true,
      ...(tools.length
        ? {tools: tools.map(({name, description, schema}) => ({name, description, input_schema: schema}))}
        : {}),
      ...(Object.keys(output).length ? {output_config: output} : {})
    }
  }
}

function read() {
  const calls = new Map()
  // The counts as the provider has told them so far.
  let told = {},
    stop = null,
    finished = false
  const tell = u => {
    if (!u) return
    for (const [field, value] of Object.entries(u)) if (value !== null) told[field] = value
    const cacheRead = count(told.cache_read_input_tokens),
      cacheWrite = count(told.cache_creation_input_tokens)
    // The provider's input leaves out what was read from and written to a cache.
    const input =
      count(told.input_tokens) === 'unknown'
        ? 'unknown'
        : count(
            told.input_tokens + (cacheRead === 'unknown' ? 0 : cacheRead) + (cacheWrite === 'unknown' ? 0 : cacheWrite)
          )
    // Before the stop, what the model writes can still grow.
    return {
      input,
      cacheRead,
      cacheWrite,
      output: finished ? count(told.output_tokens) : 'unknown',
      reasoning: finished ? count(told.output_tokens_details?.thinking_tokens) : 'unknown'
    }
  }
  return {
    calls,
    end: () => stop,
    take(value) {
      const {type, index, delta} = value
      if (type === 'message_start') return {usage: tell(value.message?.usage)}
      if (type === 'content_block_start' && value.content_block?.type === 'tool_use')
        calls.set(index, {name: value.content_block.name, args: ''})
      else if (type === 'content_block_delta') {
        if (delta.type === 'text_delta') return {delta: delta.text}
        if (delta.type === 'input_json_delta' && calls.has(index)) calls.get(index).args += delta.partial_json
      } else if (type === 'message_delta') {
        const reason = delta?.stop_reason
        if (reason) {
          finished = true
          stop = ['end_turn', 'tool_use', 'stop_sequence'].includes(reason)
            ? 'reply'
            : ['max_tokens', 'model_context_window_exceeded'].includes(reason)
              ? 'length'
              : 'other'
        }
        return {usage: tell(value.usage)}
      } else if (type === 'message_stop') return {done: true}
      else if (type === 'error') throw invalid()
      return {}
    }
  }
}

export function createAnthropic({fetcher = patientFetch, open}) {
  const outputOf = outputs(fetcher)
  return adapter({request: (spec, tools, at) => request(spec, tools, at, outputOf), read}, {fetcher, open})
}
