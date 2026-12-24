// @ts-check
// The Beam tasks of Contract 3D: a thin performer around Beams. It imports nothing of Luma: beams, surfaces and
// sessions are handed in. Nothing is used on a surface of Luma. Without sessions it only opens a new tab and acts
// there. With sessions (Contract 5.20) a step that cannot be made holds, and a Continue looks again with no model.
import {createHash} from 'node:crypto'

const sliceMs = 500,
  pauseMs = 100
const systemClock = {
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
}
// Why a replay that paused cannot go on, by the kind of its step.
const paused = {click: 'control_changed', visit: 'page_changed', check: 'check_failed'}
const no = code => ({ok: false, code})
const sha = text => 'sha256:' + createHash('sha256').update(text).digest('hex')
// The canonical form of Contract I, for the strings, numbers, lists and plain objects of a FLOW.
const canonical = value => {
  if (typeof value === 'string') return JSON.stringify(value.normalize('NFC'))
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map(name => JSON.stringify(name) + ':' + canonical(value[name]))
      .join(',') +
    '}'
  )
}

export function createBeamTask({
  beams,
  surfaces,
  newChat,
  sessions = /** @type {any} */ (null),
  clock = /** @type {any} */ (systemClock)
}) {
  const originOf = url => {
    const seen = surfaces.address(url)
    return seen.ok ? seen.origin : null
  }
  const browserNamed = wanted =>
    beams
      .detected()
      .find(one => one.supported && [one.id, one.name.toLowerCase()].includes(String(wanted).toLowerCase()))

  function ready(command) {
    const {action, input, target} = command
    if (action === 'beam.manage') return sessions && browserNamed(input.browser) ? null : 'unsupported'
    if (!['beam.act', 'beam.read', 'beam.replay'].includes(action)) return 'unsupported'
    if (action !== 'beam.act' && !sessions) return 'unsupported'
    const origin = originOf(input.address)
    if (!origin) return 'unsupported'
    if (action === 'beam.replay') {
      if (target.id !== 'new') return 'unsupported'
      let flow
      try {
        flow = beams.workflow(input.workflow).workflow
      } catch (error) {
        return error.code ?? 'not_found'
      }
      // The replay opens the address of the recording, so it has to be on the origin of the card.
      return flow.revision === input.revision && originOf(flow.url) === origin ? null : 'stale_revision'
    }
    if (target.id === 'new') return action === 'beam.act' ? null : 'unsupported'
    if (!sessions) return 'unsupported'
    const tab = beams.tabs.get(target.id)
    return tab?.controller === 'agent' && originOf(tab.view?.url) === origin ? null : 'stale_revision'
  }

  /**
   * @param {string} outcome
   * @param {{proof?: string | null, evidence?: any, data?: any[], code?: string | null}} [more]
   */
  const answer = (outcome, {proof = null, evidence = null, data = [], code = null} = {}) => ({
    outcome,
    ...(code && {code}),
    proof,
    revision: null,
    evidence,
    data
  })

  // What the person can do with the tab of this task (Contract 5.20). A Beam gives no picture here.
  function hooks(tabOf, origin) {
    const control = async op => {
      const tab = tabOf()
      if (!tab) return no('not_found')
      await beams.control(tab, op)
      return {ok: true}
    }
    return {
      takeover: () => control('takeover'),
      async handback() {
        const tab = tabOf()
        if (!tab) return no('not_found')
        const wasPrivate = tab.private
        await beams.control(tab, 'handback')
        if (originOf(tab.view?.url) === origin) return {ok: true}
        await beams.control(tab, wasPrivate ? 'private' : 'takeover')
        return no('unsupported')
      },
      private: () => control('private'),
      frame: null,
      input: null,
      allowed: null
    }
  }

  const begin = (command, {title, place, tab = null, profile = null, count, hooks}) =>
    sessions.begin({
      operation: command.operation,
      run: command.run,
      step: command.step,
      account: command.requester.account,
      workspace: command.workspace,
      kind: 'beam',
      target: {machine: command.input.machine, title, place, profile, tab},
      count,
      asks: true,
      hooks
    })

  // The task and its session. What ends the session is what the body answers, or the fault that it throws.
  async function within(command, may, session, body) {
    const work = {
      session,
      expired: false,
      // may() is the engine's no: a stop, a revocation, a new epoch or the deadline.
      may() {
        const said = may()
        if (!said.ok) work.expired = said.code === 'expired'
        return said.ok
      },
      // One slice of a wait. Past the deadline may still allows for the skew of the clocks.
      async slice() {
        const now = clock.now(),
          deadline = command.deadline ?? Infinity
        if (now < deadline) await session.wait({until: Math.min(now + sliceMs, deadline)})
        else await clock.sleep(pauseMs)
      },
      // Waits until it is the task's turn. False where the task has ended.
      async resume() {
        if (!session) return true
        for (;;) {
          const turn = session.turn()
          if (turn === 'agent') return true
          if (turn === 'ended') return false
          await work.slice()
          if (!work.may()) return false
        }
      },
      async hold(reason) {
        if (!work.may()) return false
        session.hold(reason)
        return work.resume()
      }
    }
    let result
    try {
      result = await body(work)
      return result
    } finally {
      session?.end(work.expired ? 'expired' : (result?.outcome ?? 'failed'))
    }
  }

  async function act(command, may) {
    const {address, steps} = command.input
    const attached = command.target.id !== 'new'
    let tab
    try {
      tab = attached
        ? beams.tabs.get(command.target.id)
        : await beams.open({chat: newChat(), url: address, agent: 'Luma', run: command.run, controller: 'agent'})
    } catch {
      return answer('failed')
    }
    const taken = () => tab.private || tab.controller !== 'agent'
    if (!sessions && taken()) return answer('stopped')
    const origin = originOf(address)
    const session =
      sessions &&
      begin(command, {
        title: beams.profiles[tab.beam]?.name ?? 'Beam',
        place: origin,
        tab: tab.key,
        profile: tab.beam,
        count: steps.length,
        hooks: hooks(() => tab, origin)
      })
    let sent = false
    const end = outcome => answer(outcome, {proof: sent ? 'dispatched' : null})

    return within(command, may, session, async work => {
      for (const [index, step] of steps.entries()) {
        session?.at(index, step.name)
        // Begun again after each wait, until the input of this step was sent.
        for (;;) {
          if (!(await work.resume()) || !work.may()) return end('stopped')
          if (session && taken()) {
            if (!(await work.hold(tab.private ? 'private_step' : 'person_step'))) return end('stopped')
            continue
          }
          let view
          try {
            view = await beams.action(tab, tab.chat, {op: 'inspect'})
          } catch {
            if (!taken()) return end('failed')
            if (!session) return end('stopped')
            continue
          }
          if (view.private) {
            if (!session || !(await work.hold('private_step'))) return end('stopped')
            continue
          }
          const seen = originOf(view.url)
          if (!seen) return end('failed')
          const found = view.controls.filter(
            one => one.role === step.role && one.label === step.name && one.op === step.op
          )
          const moved = session && seen !== origin
          if (moved || found.length !== 1) {
            if (!session) return end('failed')
            if (!(await work.hold(moved ? 'page_changed' : 'control_changed'))) return end('stopped')
            continue
          }

          let refused = /** @type {string | null} */ (null),
            passed = false
          // Beam calls this after every refusal of its own, with nothing awaited before the packet.
          const before = () => {
            if (!originOf(view.url)) refused = 'failed'
            else if (!work.may()) refused = 'stopped'
            if (refused) throw new Error('the input is refused')
            passed = true
          }
          let after
          try {
            after = await beams.action(tab, tab.chat, {
              op: step.op,
              ref: found[0].ref,
              revision: view.revision,
              value: step.text,
              before
            })
          } catch (error) {
            // Once before has passed the packet may have arrived, so nothing is sent again.
            if (passed) throw error
            if (refused) return end(refused)
            if (taken()) {
              if (!session) return end('stopped')
              continue
            }
            // A page that changed since the look: nothing was sent. A text that Beams refuses stays refused.
            if (!session || error.status !== 409) return end('failed')
            if (!(await work.hold('page_changed'))) return end('stopped')
            continue
          }
          sent = true
          // Beam looked again by itself after the input.
          if (after.private) {
            if (!session) return end('stopped')
          } else if (!originOf(after.url)) return end('failed')
          break
        }
      }
      return end('done')
    })
  }

  async function replay(command, may) {
    const {workflow, address, from} = command.input
    const flow = beams.workflow(workflow).workflow
    const chat = newChat(),
      origin = originOf(address)
    // The replay opens its tab itself, and the chat of this task alone names it.
    const tabOf = () => [...beams.tabs.values()].find(tab => tab.chat === chat)
    const session = begin(command, {
      title: 'Beam',
      place: origin,
      count: flow.steps.length,
      hooks: hooks(tabOf, origin)
    })
    let sent = false
    const end = (outcome, more) => answer(outcome, {proof: sent ? 'dispatched' : null, ...more})

    return within(command, may, session, async work => {
      let key,
        verified = false,
        again = false
      for (;;) {
        if (!(await work.resume()) || !work.may()) return end('stopped')
        let refused = /** @type {string | null} */ (null)
        const before = () => {
          const url = tabOf()?.view?.url
          if (url && !originOf(url)) refused = 'failed'
          else if (!work.may()) refused = 'stopped'
          if (refused) throw new Error('the input is refused')
          sent = true
        }
        let reply
        try {
          reply = await beams.replay({
            id: workflow,
            chat,
            key,
            verified,
            again,
            from: key ? undefined : from,
            before
          })
        } catch {
          if (refused) return end(refused)
          // The person took the tab in the panel of Beam and not here.
          const tab = tabOf()
          if (!key || !tab || (tab.controller === 'agent' && !tab.private)) return end('failed')
          if (!(await work.hold(tab.private ? 'private_step' : 'person_step'))) return end('stopped')
          continue
        }
        if (reply.done) {
          return end('done', {
            evidence: {kind: 'observation', ref: `${flow.id}#${flow.steps.length}`, sha: sha(canonical(flow))}
          })
        }
        key = reply.tab.key
        // The click went out and got no answer: the executor says unknown_outcome, and it is never sent again.
        if (reply.uncertain) throw new Error('the click was not confirmed')
        const step = flow.steps[reply.index]
        session.at(reply.index, step.label ?? null)
        const reason =
          step.op === 'manual'
            ? 'person_step'
            : reply.tab.private || tabOf()?.replay?.private
              ? 'private_step'
              : paused[step.op]
        if (!(await work.hold(reason))) return end('stopped')
        // A step that only a person can take was made by them. Every other one is tried again.
        verified = session.done()
        again = !verified
      }
    })
  }

  async function read(command) {
    const failed = code => answer('failed', {code})
    const tab = beams.tabs.get(command.target.id)
    let view
    try {
      view = await beams.action(tab, tab.chat, {op: 'inspect'})
    } catch {
      return failed(tab.controller === 'agent' ? 'busy' : 'needs_person')
    }
    if (view.private || tab.private || tab.controller !== 'agent') return failed('needs_person')
    if (originOf(view.url) !== originOf(command.input.address)) return failed('stale_revision')
    const value = {
      title: view.title,
      address: view.url,
      headings: view.headings,
      text: view.pageText,
      controls: view.controls.map(({role, label}) => ({role, label}))
    }
    const digest = sha(JSON.stringify(value))
    return answer('done', {
      proof: 'read_back',
      evidence: {kind: 'revision', ref: command.target.id, sha: digest},
      data: [
        {
          kind: 'page',
          author: {kind: 'external', id: 'none', label: 'none'},
          at: clock.now(),
          value,
          source: {kind: 'tab', id: command.target.id, revision: null, sha: digest},
          restrictedTo: 'none',
          partial: false,
          omitted: 0,
          sources: []
        }
      ]
    })
  }

  // The setup of Beam is the person's. This only waits until a profile of that browser is connected.
  async function manage(command, may) {
    const browser = browserNamed(command.input.browser)
    const connected = () =>
      Object.entries(beams.profiles).find(([id, one]) => one.browser === browser.id && beams.links.has(id))?.[0]
    const done = id => answer('done', {proof: 'read_back', evidence: {kind: 'observation', ref: id, sha: null}})
    if (!may().ok) return answer('stopped')
    if (connected()) return done(connected())
    const session = begin(command, {
      title: browser.name,
      place: null,
      count: 1,
      hooks: {takeover: null, handback: () => ({ok: true}), private: null, frame: null, input: null, allowed: null}
    })
    return within(command, may, session, async work => {
      for (;;) {
        if (!work.may() || session.turn() === 'ended') return answer('stopped')
        const profile = connected()
        if (profile) return done(profile)
        // A Continue only looks at once: it never takes the setup as made.
        session.hold('person_step')
        await work.slice()
      }
    })
  }

  async function perform(command, {may}) {
    const code = ready(command)
    if (code) return answer('failed', {code})
    if (command.action === 'beam.read') return read(command)
    if (command.action === 'beam.replay') return replay(command, may)
    if (command.action === 'beam.manage') return manage(command, may)
    return act(command, may)
  }

  return Object.freeze({ready, perform})
}
