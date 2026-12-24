// @ts-check
// Contract 5.9, PHONE: a phone's own AI as a route. The phone gets the person's newest text and nothing else: no
// history, no instruction and no tool. Its answer is shown as written and nothing in it is run.
import {count} from './model-anthropic.js'

const MOST = 1300
// How long the receipt of the phone is waited for, and what is left of it for the sending itself to end in.
const WAIT_MS = 60_000
const refused = code => ({type: 'refused', code, retryAfter: null})
const estimate = text => count(Math.ceil(Buffer.byteLength(text) / 4))

// act(request, wait) is act of hub/machine-ports.js. signal of a call ends the wait and cancels a job not yet taken.
export function createPhone({act, clock}) {
  async function* ask(spec, {signal}) {
    if (signal.aborted) return
    // The request is the last part of this name that no client wrote as trusted.
    const text = spec.parts.findLast(part => part.name === 'other' && part.trusted !== true)?.text
    if (typeof text !== 'string' || !text.trim()) {
      yield refused('invalid_answer')
      return
    }
    if (text.length > MOST) {
      yield refused('too_large')
      return
    }
    let found
    try {
      found = await act(
        {action: 'ask_ai', machine: spec.route.host, text},
        {until: clock.now() + WAIT_MS, stopped: () => signal.aborted}
      )
    } catch {
      found = null
    }
    if (signal.aborted) return
    const reply = found?.state === 'done' ? found.say : null
    if (typeof reply !== 'string' || !reply.trim()) {
      yield refused('unavailable')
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
