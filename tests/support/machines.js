// The link and catalogue ports over scripted machines. Each runs the shipped executor over its own scripted store.
//
//   machines(list, {clock, epoch, may, bridgeCall, schedule})   (world.js makes it: use world.machines)
//     list: [{id, name, account, providers: [ROUTE], ...fields of the catalogue record}]
//     .link, .catalogue    the two ports
//     .script(...starts)   each provider start takes the next one: {events, silent}. With none left the start plays
//                          nothing and waits for the test (see .launches).
//         events: {type: 'progress', text} | {type: 'usage', input, output, cached, source, cacheWrite?, cost?}
//           | {type: 'prompt', prompt, text, choices, expiresIn}  (waits for an approving answer)
//           | {type: 'report', text, outcome: 'reported'|'failed', files} | {type: 'stopped'}
//           | {type: 'tool', tool, input, peer?}  (a bridge call; its reply lands in .bridged)
//           each may carry afterMs. A stop is confirmed by itself unless silent: true.
//     .effect(fn)          what a command does: (command, {may}) => {outcome, proof, ...}; default done, accepted_by_os
//     .ready(fn)           what a machine says before a command: (command) => null, or the code it refuses with
//     .launches            one per provider start: {machine, launch, capability, peer, stops, answers, emit(event)}
//     .effects             one per command or look that reached the effect: {machine, command}
//     .bridged             replies of the scripted tool events
//     .sent(op?)           every message handed to the link, dropped ones too: {machine, op, body}
//     .fault(op, what, {nth})  what: 'drop-request' | 'drop-reply'; op: do|launch|poll|answer|stop|lookup|...
//     .away(id, on = true) no message arrives and no reply comes
//     .record(id)          the machine's live record; record.providers is what its executor checks, and
//                          record.ignoresWait = true makes it answer a poll at once
//     .refresh             the catalogue shows a changed record only after catalogue.refresh(id)
//     .restart(id)         a new executor over the machine's flushed store; running providers are gone
import {limits} from '../../hub/engine-contract.js'
import {engineParts} from '../../hub/engine-parts.js'
import {playerOf} from './evidence.js'
import {createStore} from './store.js'

const noReply = () => new Error('no_reply')

export function machines(list, {clock, epoch = 1, may, bridgeCall, schedule}) {
  const faults = playerOf(schedule),
    fleet = new Map(),
    starts = [],
    launches = [],
    effects = [],
    bridged = [],
    sent = []
  let effect = async () => ({outcome: 'done', proof: 'accepted_by_os'}),
    ready = () => null

  function start(one, life, launch, {emit, signal, capability}) {
    const script = starts.shift() ?? {events: []}
    const halt = new AbortController()
    const over = AbortSignal.any([signal, life.signal, halt.signal])
    let resume = null,
      ended = false
    const say = event => {
      const {expiresIn, ...said} = event
      if (expiresIn !== undefined) said.expires = clock.now() + expiresIn
      if (said.type === 'report' || said.type === 'stopped') ended = true
      return emit(said)
    }
    const handle = {
      machine: one.record.id,
      launch: structuredClone(launch),
      capability,
      peer: {pid: 1000 + launches.length, path: '/synthetic/bin/' + launch.provider},
      stops: 0,
      answers: [],
      emit: say
    }
    launches.push(handle)
    async function replay() {
      await null
      for (const {afterMs, ...event} of script.events) {
        if (afterMs) await clock.sleep(afterMs, over)
        if (over.aborted) return
        if (event.type === 'tool') {
          const channel = {via: 'bridge', capability, peer: event.peer ?? handle.peer}
          bridged.push(await bridgeCall(channel, {tool: event.tool, input: structuredClone(event.input)}))
        } else if (event.type === 'prompt') {
          const answered = new Promise(resolve => {
            resume = resolve
            over.addEventListener('abort', resolve, {once: true})
          })
          await say(event)
          await answered
        } else await say(event)
      }
    }
    replay().catch(error => bridged.push({fault: error.message}))
    return {
      stop() {
        handle.stops++
        halt.abort()
        if (!script.silent && !ended) say({type: 'stopped'})
      },
      answer({prompt, decision, choice, expired}) {
        handle.answers.push({prompt, decision, choice, expired})
        if (decision !== 'decline') resume?.()
      }
    }
  }

  // One process of a machine. What it held of the store is shut when the next one starts.
  function boot(one) {
    const {record, store} = one
    const life = new AbortController()
    const held = () => {
      if (life.signal.aborted) throw new Error('writer_held')
    }
    const door = {
      open() {
        held()
        return store.open()
      },
      async append(batch) {
        held()
        return store.append(batch)
      },
      close() {
        if (!life.signal.aborted) store.close()
      }
    }
    const route = id => record.providers.find(route => route.provider === id && route.holds.includes('machine-run'))
    // The route of a provider and a model, and the first one of the provider where the launch names no model.
    const routeOf = (id, model) =>
      model === null || model === 'undisclosed'
        ? route(id)
        : record.providers.find(
            route => route.provider === id && route.model === model && route.holds.includes('machine-run')
          )
    one.life = life
    one.executor = engineParts.executor({
      machine: record.id,
      store: door,
      clock,
      limits,
      ready: command => ready(command),
      provider: {
        consented: id => route(id)?.allowed === 'yes',
        installed: id => ({ok: route(id)?.found === 'yes', reason: route(id)?.reason ?? null}),
        revision: (id, model) => routeOf(id, model)?.revision,
        modes: (id, model) => routeOf(id, model)?.permissions ?? [],
        start: (launch, port) => start(one, life, launch, port)
      },
      perform: async (command, port) => {
        effects.push({machine: record.id, command: structuredClone(command)})
        return effect(command, port)
      },
      authority: {
        epoch: () => one.epoch,
        may: command => may?.(command.operation) ?? {ok: false, state: 'blocked', code: 'not_found'}
      }
    })
  }

  for (const given of list) {
    const record = structuredClone({
      class: 'desktop',
      hosts: true,
      shared: false,
      providers: [],
      state: 'online',
      ...given
    })
    const one = {record, store: createStore({clock}), seen: structuredClone(record.providers), away: false, epoch}
    boot(one)
    fleet.set(record.id, one)
  }

  const reach = (id, signal) => {
    const one = fleet.get(id)
    if (!one || one.away || one.record.state !== 'online' || signal?.aborted) throw noReply()
    return one
  }

  async function deliver(id, message, signal) {
    const one = reach(id, signal),
      {life} = one
    const order = message.op === 'launch' ? message.body.launch : message.body
    if (order?.epoch > one.epoch) one.epoch = order.epoch
    const given = structuredClone(message)
    if (one.record.ignoresWait) delete given.body.wait
    const reply = one.executor.receive(given)
    let abort
    const aborted = new Promise((resolve, reject) => {
      abort = () => reject(noReply())
      signal?.addEventListener('abort', abort, {once: true})
    })
    try {
      const value = await Promise.race([reply, aborted])
      if (life.signal.aborted) throw noReply()
      return structuredClone(value)
    } catch {
      throw noReply()
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }

  const link = {
    async send(id, message, signal) {
      sent.push({machine: id, op: message.op, body: structuredClone(message.body)})
      const row = faults.play('hub-executor', message.op)
      if (row?.what === 'drop-request') throw noReply()
      const reply = await deliver(id, structuredClone(message), signal)
      if (row?.what === 'drop-reply') throw noReply()
      return reply
    }
  }

  const routes = id =>
    structuredClone((id === null ? [...fleet.values()] : fleet.has(id) ? [fleet.get(id)] : []).flatMap(one => one.seen))
  const found = (id, provider) =>
    routes(id).find(route => route.provider === provider && route.holds.includes('machine-run'))
  const catalogue = {
    list: () => [...fleet.keys()],
    routes,
    machine(id) {
      const record = fleet.get(id)?.record
      if (!record) return null
      const {hosts, shared, account, state, name, platform = null, load = null} = record
      const {actions = [], sessions = null, seenAt = null} = record
      const facts = {hosts, shared, class: record.class, account, online: state === 'online' && !fleet.get(id).away}
      return structuredClone({...facts, name, platform, load, actions, sessions, seenAt})
    },
    consented: (id, provider) => found(id, provider)?.allowed === 'yes',
    installed: (id, provider) => ({
      ok: found(id, provider)?.found === 'yes',
      reason: found(id, provider)?.reason ?? null
    }),
    async refresh(id) {
      const one = fleet.get(id)
      if (one) one.seen = structuredClone(one.record.providers)
    }
  }

  return {
    link,
    catalogue,
    launches,
    effects,
    bridged,
    script: (...more) => void starts.push(...more),
    effect(fn) {
      effect = fn
    },
    ready(fn) {
      ready = fn
    },
    sent: op => sent.filter(message => !op || message.op === op),
    fault: (op, what, {nth} = {}) => faults.add({hop: 'hub-executor', message: op, what, nth}),
    away(id, on = true) {
      fleet.get(id).away = on
    },
    record: id => fleet.get(id)?.record ?? null,
    restart(id) {
      const one = fleet.get(id)
      one.life.abort()
      one.store.crash()
      boot(one)
    }
  }
}
