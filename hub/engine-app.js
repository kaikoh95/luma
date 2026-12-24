// @ts-check
// The performer of a task in a desktop app (Contract 3D), a thin layer around the adapter of hub/assist.js. It imports
// nothing: the adapter and the surfaces are handed in. The native helper stays the authority over windows.
export function createAppTask({adapter, surfaces}) {
  function ready(command) {
    if (command.action !== 'desktop.activate') return 'unsupported'
    if (!surfaces.app({application: command.input.application}).ok) return 'unsupported'
    const {steps} = command.input
    return Array.isArray(steps) && steps.length ? null : 'invalid_input'
  }

  async function perform(command, {may}) {
    let sent = false,
      scope = null
    const answer = outcome => ({outcome, proof: sent ? 'dispatched' : null, revision: null, evidence: null, data: []})
    if (ready(command)) return answer('failed')
    const {application, steps} = command.input
    const signal = new AbortController().signal

    // What the window shows now, or null where it is no longer the window of this task.
    async function look() {
      let seen
      // An inspect presses nothing, so one that rejects leaves nothing in doubt.
      try {
        seen = await adapter({op: 'inspect'}, ['--assist'], signal)
      } catch {
        return null
      }
      if (
        seen?.ok !== true ||
        !surfaces.app({application: seen.application, bundle: seen.bundle ?? null}).ok ||
        seen.application !== application ||
        (scope !== null && seen.scope !== scope)
      )
        return null
      scope = seen.scope
      return seen
    }

    for (const step of steps) {
      if (!may().ok) return answer('stopped')
      const seen = await look()
      if (!seen) return answer('failed')
      const found = (Array.isArray(seen.controls) ? seen.controls : []).filter(
        control => control?.role === step.role && control.label === step.name
      )
      if (found.length !== 1) return answer('failed')
      // Nothing is awaited between this yes and the send.
      if (!may().ok) return answer('stopped')
      const response = await adapter({op: 'activate', scope, signature: found[0].signature}, ['--assist'], signal)
      // The press may have arrived, so this is thrown and never sent again.
      if (response?.ok !== true) throw new Error('the activation was not confirmed')
      sent = true
    }
    return answer((await look()) ? 'done' : 'failed')
  }

  return Object.freeze({ready, perform})
}
