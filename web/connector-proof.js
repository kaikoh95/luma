// @ts-check
// Contract 5.6, part 5: the proofs of one confirmation, as far as a page takes part. The caller draws the STATE, its
// code and its link. The same file runs in the app and in the portal.
import {pageClock, shown, unless} from './engine-client.js'

/** @typedef {{on?: (state: any) => void, signal?: AbortSignal}} Hooks */

const GAP_MS = {app: 1000, portal: 2500}
// The words of the native prompt that send nothing. Any other word it answers counts as unavailable.
const NOT_SENT = new Set(['cancelled', 'interrupted', 'busy', 'unavailable'])

export function proofFlow({
  client,
  surface,
  native = globalThis.webkit?.messageHandlers?.lumaPress,
  clock = pageClock
}) {
  async function run(state, /** @type {Hooks} */ {on, signal} = {}) {
    const stop = signal ?? new AbortController().signal
    let current = state
    const tell = next => {
      current = next
      on?.(next)
    }

    const poll = async cut => {
      while (current.state === 'open') {
        await shown(cut)
        await unless(cut, clock.sleep(GAP_MS[surface], cut))
        await shown(cut)
        if (cut.aborted) throw cut.reason
        tell(await client.call('agents.state', {id: current.id}, {signal: cut}))
      }
      return current
    }
    // Ends the job at the hub. A cancel after the commit began changes nothing, so the end of the job is waited for.
    const end = async more => {
      const after = await client.call('agents.cancel', {id: current.id}).catch(() => null)
      if (after && after.state !== 'cancelled') {
        current = after
        return poll(new AbortController().signal)
      }
      return {...current, ...after, state: 'cancelled', ...more}
    }

    tell(state)
    if (current.state !== 'open') return current
    try {
      if (stop.aborted) throw stop.reason
      if (current.waits.includes('os')) {
        // An ordinary browser has no prompt to open.
        if (!native) return await end({code: 'needs_person'})
        const outcome = await unless(
          stop,
          Promise.resolve()
            .then(() => native.postMessage({press: current.id}))
            .then(
              reply => reply?.outcome,
              () => 'unavailable'
            )
        )
        if (outcome !== 'sent') return await end({outcome: NOT_SENT.has(outcome) ? outcome : 'unavailable'})
      }
      return await poll(stop)
    } catch (error) {
      if (stop.aborted) return end()
      throw error
    }
  }

  async function press(
    value,
    decision,
    {choice = null, text = null, shown: files = []} = {},
    /** @type {Hooks} */ {on, signal} = {}
  ) {
    // Not cut by the signal: a job that was opened has to be known, so that run can cancel it.
    const state = await client.call('agents.press', {
      handoff: value.handoff,
      digest: value.digest,
      decision,
      choice,
      text,
      shown: files
    })
    return run(state, {on, signal})
  }

  return {run, press}
}
