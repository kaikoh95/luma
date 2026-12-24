// The tab target of Contract U, over synthetic targets. The real tab is step 3.
import {isDeepStrictEqual} from 'node:util'

// The order in which a difference is named: a new page or holder comes before which tab it is.
const fields = ['generation', 'control', 'kind', 'workspace', 'actor', 'device', 'profile', 'handle']
const no = (code, at) => ({ok: false, code, at})
// An actor is kept as a frozen copy, so a caller's later change to its object does not reach the tab.
const freeze = value => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}
const keep = actor => freeze(structuredClone(actor))

export function createTab({workspace, actor, device, profile, handle}) {
  actor = keep(actor)
  let generation = 1,
    control = actor,
    closed = false,
    last = -1
  const target = () => ({kind: 'tab', workspace, actor, device, profile, handle, generation, control})

  function check(given) {
    if (!given || typeof given !== 'object') return no('invalid_input', 'target')
    const own = target()
    // A tab that was made without a field holds nothing to compare with, so it takes no command.
    // Looked for in the order of target(), so a tab made without an actor names 'actor' and not 'control'.
    const missing = Object.keys(own).find(name => given[name] === undefined || own[name] === undefined)
    if (missing) return no('invalid_input', missing)
    if (closed) return no('stale_revision', 'handle')
    const other = fields.find(name => !isDeepStrictEqual(given[name], own[name]))
    return other ? no('stale_revision', other) : {ok: true}
  }

  // Input still on its way carries the old generation, so raising it drops that input.
  // The next holder numbers its own input from the start.
  const raise = () => {
    generation++
    last = -1
  }

  return {
    target,
    check,
    input({target: given, seq, value} = {}) {
      const checked = check(given)
      if (!checked.ok) return checked
      if (!Number.isSafeInteger(seq) || seq < 0) return no('invalid_input', 'seq')
      if (value === undefined) return no('invalid_input', 'value')
      // A repeat is acknowledged and an older one dropped. Neither is applied.
      if (seq <= last) return {ok: true, applied: false}
      last = seq
      return {ok: true, applied: true}
    },
    takeover(by) {
      if (by === undefined || by === null) return no('invalid_input', 'control')
      control = keep(by)
      raise()
      return {ok: true}
    },
    navigate: raise,
    close() {
      closed = true
      raise()
    }
  }
}
