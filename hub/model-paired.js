// The adapter of a route on a paired machine (Contract 5.9). One reasoning call
// goes to that machine, which answers with its own provider. The coordinator
// keeps the run, its usage and its stop.
const limit = 13000
const codes = new Set([
  'limited',
  'signed_out',
  'too_large',
  'too_long',
  'tool_refused',
  'invalid_answer',
  'unavailable',
  'unsupported'
])
const refused = (code, retryAfter = null) => ({type: 'refused', code, retryAfter})

// What another machine sends is checked before the port sees it.
function wellFormed(event) {
  switch (event?.type) {
    case 'delta':
      return typeof event.text === 'string'
    case 'usage':
      return true
    case 'reply':
      return typeof event.text === 'string' && Array.isArray(event.use)
    case 'refused':
      return (
        codes.has(event.code) &&
        (event.retryAfter === null || (Number.isSafeInteger(event.retryAfter) && event.retryAfter >= 0))
      )
    case 'lost':
      return true
    default:
      return false
  }
}

export function createPaired({think}) {
  return {
    async *ask({call, route, parts, tools, schema}, {signal} = {}) {
      if (signal?.aborted) return
      const input = {
        v: 1,
        call,
        provider: route.provider,
        model: route.model,
        effort: route.effort ?? null,
        parts,
        tools: tools ?? [],
        schema: schema ?? null
      }
      if (Buffer.byteLength(JSON.stringify(input)) > limit) {
        yield refused('too_large')
        return
      }
      let thought
      try {
        thought = await think(route.host, input, signal)
      } catch (error) {
        if (!signal?.aborted) yield codes.has(error?.code) ? refused(error.code) : {type: 'lost'}
        return
      }
      const events = thought?.v === 1 && thought.call === call && Array.isArray(thought.events) ? thought.events : []
      for (const event of events) {
        if (signal?.aborted) return
        if (!wellFormed(event)) break
        yield event
        if (event.type !== 'delta' && event.type !== 'usage') return
      }
      if (!signal?.aborted) yield {type: 'lost'}
    }
  }
}
