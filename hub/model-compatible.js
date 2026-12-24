// Contract 5.9, THE ADAPTERS OVER HTTP, compatible(name): OpenAI by its responses form, and xAI, LM Studio and
// llama.cpp by chat completions. No word of an error that a provider sends leaves this file.
import {post, events, names, use, prompt, maxOutput, mostFor} from './model-wire.js'

// Commercial origins are fixed. A loopback server has the base that open() gives.
const origins = {openai: 'https://api.openai.com/v1/', xai: 'https://api.x.ai/v1/'}
// The field in which a chat completions server takes the bound of an answer.
const limits = {xai: 'max_completion_tokens', lmstudio: 'max_tokens', llamacpp: 'max_tokens'}

const refused = (code, retryAfter = null) => ({type: 'refused', code, retryAfter})
const invalid = () => new Error('invalid_answer')
const count = n => (Number.isSafeInteger(n) && n >= 0 && n < 1e9 ? n : 'unknown')

// The untrusted parts, one block each. A picked picture stands behind the part that names it.
const blocks = (parts, type, picture) =>
  parts
    .filter(part => part.trusted !== true)
    .flatMap(part => [{type, text: part.text}, ...(part.data ? [picture(part)] : [])])
const dataUrl = ({file, data}) => 'data:' + file.type + ';base64,' + data
const effortOf = ({effort, efforts}) => (effort && efforts?.includes(effort) ? effort : null)

function responsesRequest({route, parts, schema}, tools) {
  const {system} = prompt(parts),
    effort = effortOf(route)
  return [
    'responses',
    {
      model: route.model,
      ...(system ? {instructions: system} : {}),
      input: [
        {
          role: 'user',
          content: blocks(parts, 'input_text', part => ({
            type: 'input_image',
            image_url: dataUrl(part),
            detail: 'auto'
          }))
        }
      ],
      store: false,
      stream: true,
      max_output_tokens: maxOutput,
      ...(tools.length
        ? {
            tools: tools.map(({name, description, schema}) => ({
              type: 'function',
              name,
              description,
              parameters: schema,
              strict: false
            }))
          }
        : {}),
      ...(effort ? {reasoning: {effort}} : {}),
      ...(schema ? {text: {format: {type: 'json_schema', name: 'luma_response', schema}}} : {})
    }
  ]
}

function chatRequest({route, parts, schema}, tools) {
  const {system} = prompt(parts),
    effort = effortOf(route)
  return [
    'chat/completions',
    {
      model: route.model,
      messages: [
        ...(system ? [{role: 'system', content: system}] : []),
        {role: 'user', content: blocks(parts, 'text', part => ({type: 'image_url', image_url: {url: dataUrl(part)}}))}
      ],
      stream: true,
      stream_options: {include_usage: true},
      [limits[route.provider]]: maxOutput,
      ...(tools.length
        ? {
            tools: tools.map(({name, description, schema}) => ({
              type: 'function',
              function: {name, description, parameters: schema}
            }))
          }
        : {}),
      ...(effort ? {reasoning_effort: effort} : {}),
      ...(schema ? {response_format: {type: 'json_schema', json_schema: {name: 'luma_response', schema}}} : {})
    }
  ]
}

// A reader takes one piece of the stream and gives {delta, usage, done}: done is true at the end mark. calls
// holds the tool uses as they arrive, and end() says how an answer with an end mark stopped.
function responsesReader() {
  const calls = new Map()
  let stop = null,
    declined = false
  const usageOf = u =>
    u && {
      input: count(u.input_tokens),
      cacheRead: count(u.input_tokens_details?.cached_tokens),
      cacheWrite: count(u.input_tokens_details?.cache_write_tokens),
      output: count(u.output_tokens),
      reasoning: count(u.output_tokens_details?.reasoning_tokens)
    }
  return {
    calls,
    end: () => (declined ? 'other' : stop),
    take({data}) {
      const value = JSON.parse(data),
        {type, item, output_index: at} = value
      if (type === 'response.output_text.delta') return {delta: value.delta}
      if (type === 'response.refusal.delta') declined = true
      else if (
        (type === 'response.output_item.added' || type === 'response.output_item.done') &&
        item?.type === 'function_call'
      )
        calls.set(at, {name: item.name, args: item.arguments || calls.get(at)?.args || ''})
      else if (type === 'response.function_call_arguments.delta' && calls.has(at)) calls.get(at).args += value.delta
      else if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
        stop =
          type === 'response.completed'
            ? 'reply'
            : value.response?.incomplete_details?.reason === 'max_output_tokens'
              ? 'length'
              : 'other'
        return {usage: usageOf(value.response?.usage), done: true}
      } else if (type === 'error') throw invalid()
      return {}
    }
  }
}

function chatReader(provider) {
  const calls = new Map()
  let stop = null,
    declined = false,
    finished = false
  // Grok counts reasoning beside the completion tokens. Another server does where its total says so.
  const usageOf = u => {
    const input = count(u.prompt_tokens),
      output = count(u.completion_tokens)
    const reasoning = count(u.completion_tokens_details?.reasoning_tokens)
    const beside =
      Number.isSafeInteger(reasoning) && (provider === 'xai' || u.total_tokens === input + output + reasoning)
    // Before the stop, what the model writes can still grow.
    return {
      input,
      cacheRead: count(u.prompt_tokens_details?.cached_tokens),
      cacheWrite: 'unknown',
      output: !finished || output === 'unknown' ? 'unknown' : output + (beside ? reasoning : 0),
      reasoning: finished ? reasoning : 'unknown'
    }
  }
  return {
    calls,
    end: () => (declined ? 'other' : stop),
    take({data}) {
      if (data === '[DONE]') return {done: true}
      const value = JSON.parse(data)
      if (value.error) throw invalid()
      const choice = value.choices?.[0],
        delta = choice?.delta
      if (delta?.refusal) declined = true
      for (const {index = 0, function: part} of delta?.tool_calls ?? []) {
        const call = calls.get(index) ?? {name: '', args: ''}
        if (part?.name) call.name = part.name
        call.args += part?.arguments ?? ''
        calls.set(index, call)
      }
      if (choice?.finish_reason) {
        finished = true
        stop = ['stop', 'tool_calls'].includes(choice.finish_reason)
          ? 'reply'
          : choice.finish_reason === 'length'
            ? 'length'
            : 'other'
      }
      return {delta: delta?.content, usage: value.usage && usageOf(value.usage)}
    }
  }
}

export function createCompatible(name, {fetcher, open}) {
  const [request, reader] = name === 'openai' ? [responsesRequest, responsesReader] : [chatRequest, chatReader]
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
    const [path, body] = request(spec, tools.out)
    let answer
    try {
      answer = await post({
        url: (origins[name] ?? connection.base) + path,
        body,
        signal,
        fetcher,
        most: mostFor(spec.parts),
        headers: {accept: 'text/event-stream', ...(connection.key ? {authorization: 'Bearer ' + connection.key} : {})}
      })
      if (!answer.ok) {
        yield refused(answer.code, answer.retryAfter)
        return
      }
      const read = reader(name)
      let text = '',
        told = '',
        done = false
      for await (const event of events(answer.lines)) {
        let piece
        try {
          piece = read.take(event)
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
      const stopped = read.end()
      if (stopped !== 'reply') {
        yield refused(stopped === 'length' ? 'too_long' : 'invalid_answer')
        return
      }
      const uses = []
      for (const {name: wire, args} of read.calls.values()) {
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
