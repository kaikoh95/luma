// @ts-check
// The performer of a task in a desktop app (Contract 3D), a thin layer around the adapter of hub/assist.js. It imports
// nothing: the adapter, the surfaces and the sessions are handed in. The native helper stays the authority over
// windows. With sessions (Contract 5.20) a step that cannot be made holds, and a Continue looks again with no model.
const sliceMs = 500,
  pauseMs = 100
const systemClock = {
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
}

export function createAppTask({
  adapter,
  surfaces,
  sessions = /** @type {any} */ (null),
  allowed = /** @type {(label: string) => boolean} */ (() => false),
  clock = /** @type {any} */ (systemClock)
}) {
  function ready(command) {
    const inspects = !!sessions && command.action === 'desktop.inspect'
    if (command.action !== 'desktop.activate' && !inspects) return 'unsupported'
    if (!surfaces.app({application: command.input.application}).ok) return 'unsupported'
    if (inspects) return null
    const {steps} = command.input
    return Array.isArray(steps) && steps.length ? null : 'invalid_input'
  }

  /**
   * @param {string} outcome
   * @param {{proof?: string | null, evidence?: any, data?: any[]}} [more]
   */
  const answer = (outcome, {proof = null, evidence = null, data = []} = {}) => ({
    outcome,
    proof,
    revision: null,
    evidence,
    data
  })

  // What the window shows now, or null where it is no longer the window of this task.
  async function look(application, work) {
    let seen
    // An inspect presses nothing, so one that rejects leaves nothing in doubt.
    try {
      seen = await adapter({op: 'inspect'}, ['--assist'], work.signal)
    } catch {
      return null
    }
    if (
      seen?.ok !== true ||
      !surfaces.app({application: seen.application, bundle: seen.bundle ?? null}).ok ||
      seen.application !== application ||
      (work.scope !== null && seen.scope !== work.scope)
    )
      return null
    work.scope = seen.scope
    return seen
  }

  const controlsOf = seen => (Array.isArray(seen.controls) ? seen.controls : [])

  async function read(command) {
    const {application} = command.input
    const seen = await look(application, {signal: new AbortController().signal, scope: null})
    if (!seen) return answer('failed')
    // Names and roles alone: no field's content, and no label that may not be shown.
    const all = controlsOf(seen)
    const controls = all
      .filter(control => typeof control?.label === 'string' && allowed(control.label))
      .map(({role, label}) => ({role, label}))
    const omitted = all.length - controls.length
    const id = command.input.machine
    return answer('done', {
      proof: 'read_back',
      data: [
        {
          kind: 'window',
          author: {kind: 'external', id: 'none', label: 'none'},
          at: clock.now(),
          value: {application, controls},
          source: {kind: 'machine', id, revision: null, sha: null},
          restrictedTo: 'none',
          partial: omitted > 0,
          omitted,
          sources: []
        }
      ]
    })
  }

  // The window is the person's to mend. A hand back or a Continue looks at it afresh.
  const begin = (command, work) =>
    sessions.begin({
      operation: command.operation,
      run: command.run,
      step: command.step,
      account: command.requester.account,
      workspace: command.workspace,
      kind: 'app',
      target: {
        machine: command.input.machine,
        title: command.input.application,
        place: null,
        profile: null,
        tab: null
      },
      count: command.input.steps.length,
      asks: true,
      hooks: {
        takeover: () => ({ok: true}),
        async handback() {
          return (await look(command.input.application, work)) ? {ok: true} : {ok: false, code: 'unsupported'}
        },
        frame: null,
        input: null,
        private: null,
        allowed: null
      }
    })

  async function perform(command, {may}) {
    if (ready(command)) return answer('failed')
    if (command.action === 'desktop.inspect') return read(command)
    const {application, steps} = command.input
    const work = {signal: new AbortController().signal, scope: null}
    let sent = false,
      expired = false
    const end = outcome => answer(outcome, {proof: sent ? 'dispatched' : null})
    const session = sessions && begin(command, work)

    // may() is the engine's no: a stop, a revocation, a new epoch or the deadline.
    const asked = () => {
      const said = may()
      if (!said.ok) expired = said.code === 'expired'
      return said.ok
    }
    // Waits, in slices, until it is the task's turn. False where the task has ended.
    async function resume() {
      if (!session) return true
      for (;;) {
        const turn = session.turn()
        if (turn === 'agent') return true
        if (turn === 'ended') return false
        const now = clock.now(),
          deadline = command.deadline ?? Infinity
        // Past the deadline may still allows for the skew of the clocks.
        if (now < deadline) await session.wait({until: Math.min(now + sliceMs, deadline)})
        else await clock.sleep(pauseMs)
        if (!asked()) return false
      }
    }
    async function hold(reason) {
      if (!asked()) return false
      session.hold(reason)
      return resume()
    }

    async function run() {
      // After the last step one more look checks that the window is still there.
      for (let index = 0; index <= steps.length; index++) {
        const step = steps[index]
        if (step) session?.at(index, step.name)
        // Begun again after each wait, until this step was pressed.
        for (;;) {
          if (!(await resume())) return end('stopped')
          if (step && !asked()) return end('stopped')
          const seen = await look(application, work)
          if (!seen) {
            if (!session) return end('failed')
            if (!(await hold('page_changed'))) return end('stopped')
            continue
          }
          if (!step) return end('done')
          const found = controlsOf(seen).filter(control => control?.role === step.role && control.label === step.name)
          if (found.length !== 1) {
            if (!session) return end('failed')
            if (!(await hold('control_changed'))) return end('stopped')
            continue
          }
          // Nothing is awaited between this yes and the send.
          if (!asked()) return end('stopped')
          if (session && session.turn() !== 'agent') continue
          const response = await adapter(
            {op: 'activate', scope: work.scope, signature: found[0].signature},
            ['--assist'],
            work.signal
          )
          // The press may have arrived, so this is thrown and never sent again.
          if (response?.ok !== true) throw new Error('the activation was not confirmed')
          sent = true
          break
        }
      }
      return end('done')
    }

    let result
    try {
      result = await run()
      return result
    } finally {
      session?.end(expired ? 'expired' : (result?.outcome ?? 'failed'))
    }
  }

  return Object.freeze({ready, perform})
}
