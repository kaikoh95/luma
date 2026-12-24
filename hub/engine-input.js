// The inputs of one tab task, Contract 3C. Each step is looked for in the page, and then, with no await from
// the first question to the last send, asked for and sent over the tab's own protocol session.
//
// The driver's click and fill are never used: they wait inside, where nobody asks may.
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'

const lookMs = 250,
  pauseMs = 100
const typed = ['textbox', 'searchbox']

// Where the control takes the input now, or null. It reads alone: nothing is scrolled or focused.
function point(element, op) {
  const box = element.getBoundingClientRect()
  if (
    !(
      box.width > 0 &&
      box.height > 0 &&
      box.left >= 0 &&
      box.top >= 0 &&
      box.right <= innerWidth &&
      box.bottom <= innerHeight
    )
  )
    return null
  const x = box.left + box.width / 2,
    y = box.top + box.height / 2
  if (op === 'type') return document.activeElement === element ? {x, y} : null
  return element.contains(document.elementFromPoint(x, y)) ? {x, y} : null
}

export function createInput({tabs, surfaces, clock, stepMs = 5000, sentMs = 5000}) {
  // The answer of a promise, or a rejection after ms.
  async function within(ms, promise) {
    const timer = new AbortController()
    try {
      return await Promise.race([
        promise,
        clock.sleep(ms, timer.signal).then(() => {
          if (!timer.signal.aborted) throw new Error('no_answer')
        })
      ])
    } finally {
      timer.abort()
    }
  }

  // The point of the step's one control, or null: not found yet.
  async function look(page, {op, role, name}) {
    try {
      const control = page.getByRole(role, {name, exact: true})
      if ((await within(lookMs, control.count())) !== 1) return null
      if (!(await within(lookMs, control.isVisible()))) return null
      if (!(await within(lookMs, control.isEnabled({timeout: lookMs})))) return null
      return await within(lookMs, control.evaluate(point, op, {timeout: lookMs}))
    } catch {
      return null
    }
  }

  function ready(command) {
    const {action, version, target, input, workspace, requester} = command
    if (action !== 'browser.act' || version !== 2) return 'unsupported'
    const address = surfaces.address(input.address)
    if (!address.ok) return 'unsupported'
    const misfit = ({op, role, text}) =>
      op === 'type' ? typeof text !== 'string' || !typed.includes(role) : text !== undefined
    if (input.steps.some(misfit)) return 'invalid_input'
    const held = tabs.held(target.id)
    if (!held?.live() || held.workspace !== workspace || held.actor.account !== requester.account) return 'not_found'
    const {generation, control} = held.lease.target()
    if (target.revision !== generation || !isDeepStrictEqual(control, held.actor) || held.address() !== address.href)
      return 'stale_revision'
    return null
  }

  // Why no input may follow, as the outcome, or null. may is the last question.
  function ended(held, target, may) {
    if (!held.live()) return 'stopped'
    if (!surfaces.address(held.address()).ok) return 'failed'
    if (!held.lease.check(target).ok) return 'stopped'
    return may().ok ? null : 'stopped'
  }

  // Hands one input to the browser and gives back the answers to come. A click is three messages, all of
  // them sent before any is awaited.
  function send(cdp, {op, text}, at) {
    if (op === 'type') return [cdp.send('Input.insertText', {text})]
    const button = {...at, button: 'left', clickCount: 1}
    return [
      cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...at}),
      cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', ...button}),
      cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', ...button})
    ]
  }

  async function step(held, target, may, one, seq, count) {
    const until = clock.now() + stepMs
    while (clock.now() < until) {
      const early = ended(held, target, may)
      if (early) return early
      const at = await look(held.page, one)
      if (!at) {
        await clock.sleep(pauseMs)
        continue
      }
      // A look takes time of its own, and nothing is sent after stepMs.
      if (clock.now() >= until) break
      // THE STRETCH: no await from here to the last send.
      const late = ended(held, target, may)
      if (late) return late
      if (!held.lease.input({target, seq, value: one.op}).applied) return 'stopped'
      count()
      await within(sentMs, Promise.all(send(held.cdp, one, at)))
      return null
    }
    return 'failed'
  }

  async function perform(command, {may}) {
    let held = tabs.held(command.target.id),
      sent = 0
    const answer = outcome => ({
      outcome,
      proof: sent ? 'dispatched' : null,
      revision: held?.lease.target().generation ?? null,
      evidence: held?.live()
        ? {
            kind: 'observation',
            ref: `${command.target.id}#${sent}`,
            sha: 'sha256:' + createHash('sha256').update(held.address()).digest('hex')
          }
        : null,
      data: []
    })
    if (ready(command)) return answer('failed')
    held.lease.takeover({...command.actor, operation: command.operation})
    const target = held.lease.target()
    let outcome = null
    try {
      for (const [seq, one] of command.input.steps.entries()) {
        outcome = await step(held, target, may, one, seq, () => sent++)
        if (outcome) break
      }
    } finally {
      // The owner has the tab again, unless somebody else has taken it since.
      if (held.live() && isDeepStrictEqual(held.lease.target().control, target.control)) held.lease.takeover(held.actor)
    }
    return answer(outcome ?? 'done')
  }

  return Object.freeze({ready, perform})
}
