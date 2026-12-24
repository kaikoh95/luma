// @ts-check
// Contract 5.9, APPLE: Apple's own model over the helper of today, as a plain written answer. The helper takes one
// text and no tools, so no tool and no schema is sent. No word of an error of the helper leaves this file.
import {prompt} from './model-wire.js'
import {count} from './model-anthropic.js'

const refused = code => ({type: 'refused', code, retryAfter: null})
// The helper gives no counts.
const estimate = text => count(Math.ceil(Buffer.byteLength(text) / 4))

// helper(input, args, signal) is null where this machine has none. signal, where given, ends every call.
export function createApple({helper, signal: ended}) {
  async function* ask(spec, {signal}) {
    if (signal.aborted) return
    const either = ended ? AbortSignal.any([signal, ended]) : signal
    if (!helper || either.aborted) {
      yield refused('unavailable')
      return
    }
    const {system, user} = prompt(spec.parts)
    const text = [system, user].filter(Boolean).join('\n\n')
    let result
    try {
      result = await helper({text, context: '', capabilities: []}, ['--write'], either)
    } catch {
      if (!signal.aborted) yield refused('unavailable')
      return
    }
    if (signal.aborted) return
    if (result?.available === false) {
      yield refused('unavailable')
      return
    }
    const reply = result?.reply
    if (typeof reply !== 'string' || !reply.trim()) {
      yield refused('invalid_answer')
      return
    }
    yield {
      type: 'usage',
      input: estimate(text),
      cacheRead: 'unknown',
      cacheWrite: 'unknown',
      output: estimate(reply),
      reasoning: 'unknown',
      source: 'estimate'
    }
    yield {type: 'delta', text: reply}
    yield {type: 'reply', text: reply, use: []}
  }
  return {ask}
}
