// The model port over a script (call, kept, spent). Each call takes the next line, in order.
//
//   models(lines = [], {clock, schedule})
//     .script(...lines)  more lines
//     .calls             one record per call: {call, purpose, route, parts, tools: [names], instructions: {bytes, sha},
//                        aborted}. parts are whole. The instructions are kept as size and hash only: never print them.
//     .release()         lets every held call go on
//     .fault(what, {nth}) 'drop-request' (the model never saw it) or 'drop-reply' (answered, the answer is lost)
//
// A line, all fields optional (or a function of the request that returns one):
//   {text, use: [{name, input}],          the reply (text 'Answered.' when there is no use)
//    deltas: ['a', {text: 'b', ms: 50}],  pieces before the reply, each after its ms on the clock
//    usage: {input, output, ...},         a usage event before the reply
//    hold: true,                          waits after deltas and usage until release() or the call's signal
//    spent: {...},                        what spent(callId) answers
//    ms,                                  waits before anything
//    answer: 'refused' | 'invalid' | 'lost',   code, retryAfter (ms) go with 'refused'
//    kept: true}                          kept(callId) answers the reply afterwards, as for a lost one
import {createHash} from 'node:crypto'
import {playerOf} from './evidence.js'

const sha = text => 'sha256:' + createHash('sha256').update(text).digest('hex')

export function models(lines = [], {clock, schedule} = {}) {
  const queue = [...lines],
    faults = playerOf(schedule),
    calls = [],
    kept = new Map(),
    spent = new Map(),
    held = new Set()

  function call(request, signal) {
    const {instructions, parts, tools, ...rest} = request
    const text = JSON.stringify(instructions ?? null)
    const seen = structuredClone({
      call: rest.call,
      purpose: rest.purpose,
      route: rest.route,
      parts,
      tools: tools.map(tool => tool.name),
      instructions: {bytes: Buffer.byteLength(text), sha: sha(text)},
      aborted: false
    })
    calls.push(seen)
    signal?.addEventListener('abort', () => (seen.aborted = true), {once: true})
    const row = faults.play('hub-model', 'call')
    // A dropped request never reached the model, so it takes no line.
    if (row?.what === 'drop-request') return play(null, rest.call, signal)
    let line = queue.shift()
    if (typeof line === 'function') line = line(request)
    if (line && row?.what === 'drop-reply') line = {...line, answer: 'lost'}
    if (line?.spent) spent.set(rest.call, line.spent)
    if (line?.kept) kept.set(rest.call, {...whole(line), ...(line.usage && {usage: line.usage})})
    return play(line, rest.call, signal)
  }

  const whole = line => ({
    type: 'reply',
    text: line.text ?? (line.use?.length ? '' : 'Answered.'),
    use: structuredClone(line.use ?? [])
  })
  const wait = async (ms, signal) => {
    if (ms) await clock.sleep(ms, signal)
  }

  async function* play(line, id, signal) {
    if (line === null) return void (yield {type: 'lost'})
    if (!line) throw new Error('models: no script line for call ' + id)
    await wait(line.ms, signal)
    for (const piece of line.deltas ?? []) {
      const {text, ms} = typeof piece === 'string' ? {text: piece} : piece
      await wait(ms, signal)
      if (signal?.aborted) return
      yield {type: 'delta', text}
    }
    if (line.usage && !signal?.aborted) yield {type: 'usage', ...line.usage}
    if (line.hold && !signal?.aborted)
      await new Promise(resolve => {
        held.add(resolve)
        signal?.addEventListener('abort', resolve, {once: true})
      })
    if (signal?.aborted) return
    if (line.answer === 'lost') yield {type: 'lost'}
    else if (line.answer === 'refused')
      yield {type: 'refused', code: line.code ?? 'limit_reached', retryAfter: line.retryAfter ?? null}
    else if (line.answer === 'invalid') yield {type: 'reply', text: '', use: []}
    else yield whole(line)
  }

  return {
    call,
    kept: id => structuredClone(kept.get(id) ?? null),
    spent: id => structuredClone(spent.get(id) ?? null),
    calls,
    script: (...more) => void queue.push(...more),
    release() {
      for (const resolve of held) resolve()
      held.clear()
    },
    fault: (what, {nth} = {}) => faults.add({hop: 'hub-model', message: 'call', what, nth})
  }
}
