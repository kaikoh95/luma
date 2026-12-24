// The inputs of one tab task, Contract 3C. Each step is looked for in the page, and then, with no await from
// the first question to the last send, asked for and sent over the tab's own protocol session.
//
// The driver's click and fill are never used: they wait inside, where nobody asks may.
//
// With sessions (Contract 5.20) a person can take the tab over and hand it back, and a step that cannot be made holds.
// The task then waits and goes on. It also reads a tab: browser.read gives no input and takes no lease.
// @ts-check
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'

const lookMs = 250,
  pauseMs = 100
const typed = ['textbox', 'searchbox']
// A wait for the person is asked for in slices, so that a stop, a revocation and a new epoch count within one.
const sliceMs = 500
// What browser.read gives at most: a page of data of a RESULT. Contract 3C names node alone as an import.
const readMost = 20_000,
  titleMost = 500
// The task may not go on yet: the person has the tab, or it holds.
const wait = 'wait'
const no = code => ({ok: false, code})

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

// The visible text of a document, cut in the page, with its whole length.
function visible(most) {
  const text = document.body?.innerText ?? ''
  return {text: text.slice(0, most), length: text.length}
}

export function createInput({
  tabs,
  surfaces,
  clock,
  stepMs = 5000,
  sentMs = 5000,
  sessions = /** @type {any} */ (null)
}) {
  // The tabs that a person has hidden. A hand back that succeeds shows one again, and so does the next browser.act on it
  // once its session has begun, because the owner has pressed its card. A read never does.
  const hidden = new WeakSet()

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
    const reads = !!sessions && action === 'browser.read'
    if (!reads && (action !== 'browser.act' || version !== 2)) return 'unsupported'
    const address = surfaces.address(input.address)
    if (!address.ok) return 'unsupported'
    const misfit = ({op, role, text}) =>
      op === 'type' ? typeof text !== 'string' || !typed.includes(role) : text !== undefined
    if (!reads && input.steps.some(misfit)) return 'invalid_input'
    const held = tabs.held(target.id)
    if (!held?.live() || held.workspace !== workspace || held.actor.account !== requester.account) return 'not_found'
    const {generation, control} = held.lease.target()
    // A read may name no revision: the present one counts. Who holds the tab is asked by the read itself.
    const moved = (!reads || (target.revision ?? null) !== null) && target.revision !== generation
    if (moved || (!reads && !isDeepStrictEqual(control, held.actor)) || held.address() !== address.href)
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

  // The lease for the task. Its own input is numbered from 0 again.
  function take(work) {
    work.held.lease.takeover(work.holder)
    work.target = work.held.lease.target()
    work.seq = 0
  }

  function place(work) {
    const address = surfaces.address(work.held.address())
    if (address.ok) work.session.place(address.origin)
  }

  // ended, and with a session also whether the task has to wait. An address that left the task's holds.
  function judge(work) {
    const {held, session} = work
    if (!session) return ended(held, work.target, work.may)
    if (!held.live()) return 'stopped'
    const turn = session.turn()
    if (turn === 'ended') return 'stopped'
    if (turn !== 'agent' || work.back) return wait
    if (!surfaces.address(held.address()).ok) return 'failed'
    if (!held.lease.check(work.target).ok || held.address() !== work.address) {
      // Only a navigation leaves the control with the task. Anything else took the tab away.
      if (!isDeepStrictEqual(held.lease.target().control, work.target.control)) return 'stopped'
      session.hold('page_changed')
      return wait
    }
    return work.may().ok ? null : 'stopped'
  }

  // Waits until it is the task's turn again and takes the lease afresh. Else the outcome that ends the task.
  async function resume(work) {
    const {held, session, may} = work
    for (;;) {
      if (!held.live()) return 'stopped'
      const turn = session.turn()
      if (turn === 'ended') return 'stopped'
      if (turn === 'agent') break
      // While the person has the tab, a refused address is for the hand back to say no to.
      if (turn === 'held' && !surfaces.address(held.address()).ok) return 'failed'
      const now = clock.now()
      if (now < work.deadline) await session.wait({until: Math.min(now + sliceMs, work.deadline)})
      // Past the deadline may still allows for the skew of the clocks: without this the loop would spin.
      else await clock.sleep(pauseMs)
      const said = may()
      if (!said.ok) {
        work.expired = said.code === 'expired'
        return 'stopped'
      }
      if (held.live()) place(work)
    }
    const {control} = held.lease.target()
    if (!isDeepStrictEqual(control, work.person) && !isDeepStrictEqual(control, work.target.control)) return 'stopped'
    work.back = false
    work.person = null
    take(work)
    place(work)
    return null
  }

  // What the person can do with the tab of this task (Contract 5.20).
  function hooks(work) {
    const {held} = work
    return {
      takeover(by) {
        if (!held.live()) return no('not_found')
        const taken = held.lease.takeover(by)
        if (!taken.ok) return taken
        work.person = held.lease.target().control
        return {ok: true}
      },
      // A sign-in may have moved on: the address that stands now is the task's, on the origin of the card.
      handback() {
        if (!held.live()) return no('not_found')
        const now = surfaces.address(held.address())
        if (!now.ok || now.origin !== work.origin) return no('unsupported')
        work.address = now.href
        work.back = true
        hidden.delete(held)
        return {ok: true}
      },
      frame: () => tabs.frame(held.handle),
      input({seq, input}) {
        const target = held.lease.target()
        if (!isDeepStrictEqual(target.control, work.person)) return no('stale_revision')
        return tabs.touch(held.handle, {target, seq, input})
      },
      private() {
        hidden.add(held)
        return {ok: true}
      },
      allowed: null
    }
  }

  function begin(command, work) {
    return sessions.begin({
      operation: command.operation,
      run: command.run,
      step: command.step,
      account: command.requester.account,
      workspace: command.workspace,
      kind: 'tab',
      target: {
        machine: command.input.machine,
        title: 'Luma browser',
        place: work.origin,
        profile: null,
        tab: command.input.tab
      },
      count: command.input.steps.length,
      asks: true,
      hooks: hooks(work)
    })
  }

  // One step, begun again after each wait. null when its input was sent, else the outcome that ends the task.
  async function step(work, one, count) {
    const {held} = work
    for (;;) {
      const until = clock.now() + stepMs
      let late = /** @type {string | null} */ (null)
      while (clock.now() < until) {
        late = judge(work)
        if (late) break
        const at = await look(held.page, one)
        if (!at) {
          await clock.sleep(pauseMs)
          continue
        }
        // A look takes time of its own, and nothing is sent after stepMs.
        if (clock.now() >= until) break
        // THE STRETCH: no await from here to the last send.
        late = judge(work)
        if (late) break
        if (!held.lease.input({target: work.target, seq: work.seq, value: one.op}).applied) return 'stopped'
        work.seq++
        count()
        await within(sentMs, Promise.all(send(held.cdp, one, at)))
        return null
      }
      // Asked once more: a takeover during a look that ran out of its time ends the task as stopped.
      late ??= judge(work)
      if (!late) {
        if (!work.session) return 'failed'
        work.session.hold('control_changed')
      } else if (late !== wait) return late
      const over = await resume(work)
      if (over) return over
    }
  }

  // The visible text of the page and of its frames from the same origin, title first.
  async function textOf(page) {
    const main = page.mainFrame(),
      origin = new URL(main.url()).origin,
      own = new Set(),
      parts = [(await within(stepMs, page.title())).slice(0, titleMost)],
      title = parts[0]
    let cut = 0,
      missed = false
    for (const frame of page.frames()) {
      const url = frame.url()
      // A frame without an address of its own has the origin of its parent.
      const same =
        frame === main ||
        (['', 'about:blank', 'about:srcdoc'].includes(url)
          ? own.has(frame.parentFrame())
          : URL.parse(url)?.origin === origin)
      if (!same) continue
      own.add(frame)
      try {
        const {text, length} = await within(stepMs, frame.evaluate(visible, readMost))
        parts.push(text)
        cut += length - text.length
      } catch (error) {
        if (frame === main) throw error
        missed = true
      }
    }
    const whole = parts.filter(Boolean).join('\n')
    // A cut never leaves half of a surrogate pair.
    const text = whole.slice(0, readMost).replace(/[\ud800-\udbff]$/, '')
    const omitted = whole.length - text.length + cut
    return {title, text, omitted, partial: missed || omitted > 0}
  }

  // browser.read: once, no input, no lease.
  async function read(command) {
    const failed = code => ({outcome: 'failed', code, proof: null, revision: null, evidence: null, data: []})
    const refused = ready(command)
    if (refused) return failed(refused)
    const held = tabs.held(command.target.id),
      target = held.lease.target()
    // The questions of a without may. Asked again after the read: nothing leaves a tab that was taken meanwhile.
    const barred = () => {
      if (!held.live()) return 'not_found'
      if (!surfaces.address(held.address()).ok) return 'unsupported'
      if (hidden.has(held) || !isDeepStrictEqual(held.lease.target().control, held.actor)) return 'needs_person'
      return held.lease.check(target).ok ? null : 'stale_revision'
    }
    const before = barred()
    if (before) return failed(before)
    const address = held.address()
    let page
    try {
      page = await textOf(held.page)
    } catch {
      return failed(barred() ?? 'busy')
    }
    const after = barred()
    if (after) return failed(after)
    const {title, text, omitted, partial} = page
    const sha = 'sha256:' + createHash('sha256').update(text).digest('hex')
    return {
      outcome: 'done',
      proof: 'read_back',
      revision: target.generation,
      evidence: {kind: 'revision', ref: command.target.id, sha},
      data: [
        {
          kind: 'page',
          author: {kind: 'external', id: 'none', label: 'none'},
          at: clock.now(),
          value: {title, address, text},
          source: {kind: 'tab', id: command.target.id, revision: target.generation, sha},
          restrictedTo: 'none',
          partial,
          omitted,
          sources: []
        }
      ]
    }
  }

  async function perform(command, {may}) {
    if (sessions && command.action === 'browser.read') return read(command)
    const held = tabs.held(command.target.id)
    let sent = 0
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
    // A tab that has ended since it was named has left the map.
    if (!held?.live()) return answer('stopped')
    if (ready(command)) return answer('failed')
    const address = surfaces.address(command.input.address)
    const work = {
      held,
      may,
      holder: {...command.actor, operation: command.operation},
      target: /** @type {any} */ (null),
      seq: 0,
      session: /** @type {any} */ (null),
      person: null,
      back: false,
      expired: false,
      address: address.href,
      origin: address.origin,
      deadline: command.deadline
    }
    take(work)
    let outcome = /** @type {string | null} */ (null)
    try {
      if (sessions) {
        work.session = begin(command, work)
        hidden.delete(held)
      }
      for (const [index, one] of command.input.steps.entries()) {
        work.session?.at(index, one.name)
        outcome = await step(work, one, () => sent++)
        if (outcome) break
      }
    } finally {
      work.session?.end(work.expired ? 'expired' : (outcome ?? 'done'))
      // The owner has the tab again, unless somebody else has taken it since. A person who took it over through the
      // session, which has ended, is not somebody else.
      const {control} = held.lease.target()
      const ours = [work.target.control, work.person].some(by => by && isDeepStrictEqual(control, by))
      if (held.live() && ours) held.lease.takeover(held.actor)
    }
    return answer(outcome ?? 'done')
  }

  // Whether a person has made this tab private (Contract 5.19, WHAT IS OPEN).
  const hides = tab => hidden.has(tabs.held(tab))

  return Object.freeze({ready, perform, hides})
}
