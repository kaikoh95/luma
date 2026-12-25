// @ts-check
// A route on a paired machine (Contract 5.9). One reasoning call goes to that machine, which answers with its own
// provider. The coordinator keeps the run, its usage and its stop. Both ends of the link are here: the queue of the
// coordinator, which the machine polls over its own authenticated link, and the poll of the machine.
import {randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'

// What the link to another computer carries in one message, the request class of an upload there: an input to think
// about and a thought, each way.
export const thoughtBytes = 500 * 1024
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
const refused = (/** @type {string} */ code, retryAfter = null) => ({type: 'refused', code, retryAfter})

// What another machine sends is checked before the port sees it.
/** @param {any} event */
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

/** @param {{think: (host: any, input: any, signal?: AbortSignal) => Promise<any>}} ports */
export function createPaired({think}) {
  return {
    async *ask({call, route, parts, tools, schema}, /** @type {{signal?: AbortSignal}} */ {signal} = {}) {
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
      if (Buffer.byteLength(JSON.stringify(input)) > thoughtBytes) {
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

// A call is delivered once. It has its own lease, which the machine renews while it holds the call, so a lost reply
// ends it. A thought that was taken is never asked for again.
const lease = 35000
const pageBytes = 14000,
  maxPages = 40
const bytes = (/** @type {unknown} */ value) => Buffer.byteLength(JSON.stringify(value))
const lost = (/** @type {string} */ call) => ({v: 1, call, events: [{type: 'lost'}]})
const uuid = (/** @type {unknown} */ id) =>
  typeof id === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
/** @param {any} device */
const validMachine = device =>
  device?.accountId === 'owner' && !device.shared && ['macos', 'windows', 'linux'].includes(device.platform)

// A paired machine is another machine's word: every field of a row is checked.
/** @param {unknown} value */
const text = value =>
  typeof value === 'string' &&
  value.length <= 256 &&
  !/\p{C}/u.test(value) &&
  // no path and no address
  !/:\/\/|^(?:[/\\~.]|[A-Za-z]:[/\\])|(?:^|\s)~?\/[^\s/]+\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|\blocalhost\b|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}:\d{2,5}\b/i.test(
    value
  )
const optionID = (/** @type {unknown} */ value) =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)
const word = (/** @type {any} */ value) => text(value) && value.length > 0
const orNone = (/** @type {(value: any) => unknown} */ check) => (/** @type {any} */ value) =>
  value === undefined || value === null || check(value)
const oneOf =
  (/** @type {string[]} */ ...allowed) =>
  (/** @type {any} */ value) =>
    allowed.includes(value)
const listOf = (/** @type {(value: any) => unknown} */ check) => (/** @type {any} */ value) =>
  Array.isArray(value) && value.length <= 80 && value.every(check)
const bool = (/** @type {unknown} */ value) => typeof value === 'boolean'
const fourValued = oneOf('yes', 'no', 'unknown')
const takes = ['images', 'audio', 'tools', 'schema']
/** @type {Record<string, (value: any) => unknown>} */
const rowFields = {
  provider: optionID,
  type: oneOf('api', 'cli', 'local'),
  model: word,
  effort: orNone(optionID),
  efforts: orNone(listOf(optionID)),
  holds: listOf(oneOf('reasoning-only', 'machine-run')),
  permissions: listOf(optionID),
  takes: value => value && Object.keys(value).length === takes.length && takes.every(key => bool(value[key])),
  context: value => Number.isSafeInteger(value) && value > 0,
  cap: oneOf('enforced', 'bounded', 'metered'),
  bridge: bool,
  relaysPrompts: bool,
  reportedMode: orNone(word),
  revision: word,
  found: fourValued,
  ready: fourValued,
  available: fourValued,
  reason: orNone(text),
  to: orNone(word)
}
/** @param {any} row */
const goodRow = row =>
  !!row &&
  typeof row === 'object' &&
  !Array.isArray(row) &&
  Object.keys(row).every(key => Object.hasOwn(rowFields, key)) &&
  Object.entries(rowFields).every(([key, check]) => check(row[key]))

/** Whole rows only, in pages that fit a poll. A row that fills more than a page by itself is left out. */
/** @param {{revision: string, routes: any[]}} table */
function paginate({revision, routes}) {
  const base = bytes({revision, index: 9999, of: 9999, routes: []})
  /** @type {any[][]} */
  const pages = [[]]
  let size = base
  for (const route of routes) {
    const length = bytes(route) + 1
    if (base + length > pageBytes) continue
    if (size + length > pageBytes) {
      pages.push([])
      size = base
    }
    pages[pages.length - 1].push(route)
    size += length
  }
  return pages.map((page, index) => ({revision, index, of: pages.length, routes: page}))
}

// Returns what to answer the poll with, and hands the rows on once all are here.
/** @param {any} link @param {string} target @param {any} host @param {any} page */
function takePage(link, target, host, page) {
  const {revision, index, of, routes} = page || {}
  if (!word(revision) || !Number.isSafeInteger(of) || of < 1 || !Number.isSafeInteger(index) || index < 0) return
  if (index >= of || !Array.isArray(routes)) return
  // Index 0 starts over, as does another revision: what was there is dropped.
  if (!index || host.pages?.revision !== revision || host.pages.of !== of) host.pages = {revision, of, got: new Map()}
  const {got} = host.pages,
    wanted = Math.min(of, maxPages)
  if (index < wanted) got.set(index, routes)
  let next = 0
  while (next < wanted && got.has(next)) next++
  if (next < wanted) return {revision, next}
  if (!host.pages.done) {
    host.pages.done = true
    const all = Array.from({length: wanted}, (_, i) => got.get(i)).flat()
    try {
      link.advert(target, {
        revision,
        complete: of <= maxPages,
        routes: all.filter(goodRow)
      })
    } catch {
      // The catalogue's trouble never stops the calls.
    }
  }
  return {revision, next: null}
}

/**
 * The queue of the coordinator, one for each hub. hub.providerLink is set by a started engine.
 * @param {any} hub
 */
export function createPairedHost(hub) {
  /** @type {Map<string, any>} */
  const hosts = new Map()
  /** @param {string} target */
  const live = target => {
    const host = hosts.get(target)
    return host && host.until > Date.now() && host.device === hub.clipOwner(target) && validMachine(host.device)
      ? host
      : null
  }
  /** @param {string} target */
  const remove = target => {
    const host = hosts.get(target)
    if (!host) return
    hosts.delete(target)
    clearTimeout(host.timer)
    host.wake?.(false)
    for (const job of host.jobs.values()) job.end()
  }
  return Object.freeze({
    remove,
    close() {
      for (const target of hosts.keys()) remove(target)
    },
    /** A machine that polls now can host a call. Its routes go to the catalogue through advert. */
    chatInventory: (/** @type {string} */ target) => (live(target) ? {providers: [], defaultProvider: null} : null),
    /**
     * @param {string} target the sender of the request, from its pairing
     * @param {any} data
     */
    poll(target, {instance, revision, inventoryV1, done, update}) {
      const device = hub.clipOwner(target)
      requireThat(target !== baseId && validMachine(device), 403, 'This machine cannot take calls.')
      let host = hosts.get(target)
      if (host && (!revision || host.device !== device || host.instance !== instance || host.until <= Date.now())) {
        remove(target)
        host = undefined
      }
      if (!revision) return {active: []}
      requireThat(uuid(instance) && /^[a-f0-9]{24,64}$/.test(revision), 400, 'Check machine settings.')
      // A queue that is new here, after a restart too, has no rows of the machine: it asks for them again.
      const refresh = !host && inventoryV1 === undefined
      if (!host) hosts.set(target, (host = {device, instance, jobs: new Map()}))
      clearTimeout(host.timer)
      host.until = Date.now() + lease
      host.timer = setTimeout(() => remove(target), lease)
      host.timer.unref()
      const link = hub.providerLink
      const answer = link && inventoryV1 !== undefined ? takePage(link, target, host, inventoryV1) : undefined
      try {
        link?.seen(target)
      } catch {
        // As above.
      }
      const job = done && host.jobs.get(done.id)
      if (link && job?.sent && done.thoughtV1) job.end(done.thoughtV1)
      const running = update && host.jobs.get(update.id)
      if (running?.sent) running.renew()
      const next = [...host.jobs.values()].find(each => !each.sent)
      if (next) {
        next.sent = true
        next.renew()
      }
      host.ready = false
      return {
        active: [...host.jobs.keys()],
        ...(host.jobs.size ? {} : {watch: true}),
        ...(next ? {task: next.task} : {}),
        ...(answer ? {inventoryV1: answer} : {}),
        ...(refresh ? {refresh: true} : {})
      }
    },
    // An idle machine can wait for a cue instead of the next periodic poll. This carries no task data.
    /** @param {string} target @param {any} data @param {AbortSignal} [signal] */
    watch(target, {instance}, signal) {
      const host = live(target)
      requireThat(host && host.instance === instance, 409, 'Check machine settings.')
      if (host.ready || [...host.jobs.values()].some(job => !job.sent)) return {ready: true}
      if (signal?.aborted || host.wake) return {ready: false}
      // Leave relay capacity available for other accounts, chats and receipts.
      if (host.device.cloudPin && [...hosts.values()].filter(each => each.device.cloudPin && each.wake).length >= 8)
        return {ready: false}
      return new Promise(resolve => {
        const cancel = () => host.wake?.(false)
        const timer = setTimeout(cancel, 13000)
        timer.unref()
        host.wake = (/** @type {boolean} */ ready) => {
          delete host.wake
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancel)
          resolve({ready})
        }
        signal?.addEventListener('abort', cancel, {once: true})
      })
    },
    /** One reasoning call on a paired machine. */
    /** @param {string} target @param {any} input @param {AbortSignal} [signal] */
    think(target, input, signal) {
      const fail = (/** @type {string} */ code, message = code) =>
        Promise.reject(Object.assign(new Error(message), {code}))
      if (signal?.aborted) return Promise.reject(signal.reason)
      const host = live(target)
      if (!hub.providerLink || !host) return fail('unavailable')
      return new Promise((resolve, reject) => {
        const task = {id: randomUUID(), thinkV1: input}
        /** @type {NodeJS.Timeout | undefined} */
        let timer
        /** @param {any} [thought] */
        const end = thought => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', stop)
          host.jobs.delete(task.id)
          if (!thought && job.sent) {
            host.ready = true
            host.wake?.(true)
          }
          if (signal?.aborted) reject(signal.reason)
          else
            resolve(
              thought?.v === 1 && thought.call === input.call && bytes(thought) <= thoughtBytes
                ? thought
                : lost(input.call)
            )
        }
        const stop = () => end()
        const renew = () => {
          clearTimeout(timer)
          timer = setTimeout(stop, lease)
          timer.unref()
        }
        const job = {task, sent: false, end, renew}
        signal?.addEventListener('abort', stop, {once: true})
        host.jobs.set(task.id, job)
        host.wake?.(true)
      })
    }
  })
}

/** THOUGHT in at most thoughtBytes. A delta is left out where the reply has the text. */
/** @param {any} thought @param {string} call */
function fitThought(thought, call) {
  if (!Array.isArray(thought?.events)) return lost(call)
  const whole = thought.events.some((/** @type {any} */ event) => event?.type === 'reply')
  const kept = thought.events.filter((/** @type {any} */ event) => !whole || event?.type !== 'delta')
  const fit = {v: 1, call, events: kept}
  if (bytes(fit) <= thoughtBytes) return fit
  fit.events = kept.filter((/** @type {any} */ event) => event?.type !== 'delta')
  if (bytes(fit) <= thoughtBytes) return fit
  const usage = fit.events.filter((/** @type {any} */ event) => event?.type === 'usage').slice(-1)
  return {v: 1, call, events: [...usage, refused('too_large')]}
}

/**
 * The end of the paired machine. It takes reasoning calls only while the owner of this computer lets the coordinator
 * use it (hostGoals of the link). No turn, tool, handoff or machine run starts here.
 * @param {any} hub
 * @param {() => void} wake asks for the next poll at once
 */
export function createPairedMachine(hub, wake) {
  /** @type {Map<string, {thinking: AbortController, thought?: any}>} */
  const tasks = new Map()
  let instance = randomUUID(),
    advertised = false,
    /** @type {any} */ paging = null,
    /** @type {any} */ watching = null,
    polls = 0,
    /** @type {NodeJS.Timeout | undefined} */ timer
  const stop = (/** @type {string} */ id) => {
    tasks.get(id)?.thinking.abort()
    tasks.delete(id)
  }
  const disconnect = () => {
    clearTimeout(timer)
    for (const id of tasks.keys()) stop(id)
    advertised = false
    paging = null
    watching = null
    instance = randomUUID()
  }
  /** @param {any} task */
  function think({id, thinkV1: input}) {
    const link = hub.providerLink
    if (!link || !uuid(id) || tasks.has(id) || typeof input?.call !== 'string') return
    /** @type {{thinking: AbortController, thought?: any}} */
    const entry = {thinking: new AbortController()}
    tasks.set(id, entry)
    const settle = (/** @type {any} */ thought) => {
      entry.thought = fitThought(thought, input.call)
      if (tasks.get(id) === entry) wake()
    }
    const refuse = (/** @type {string} */ code) => ({events: [codes.has(code) ? refused(code) : {type: 'lost'}]})
    if (input.v !== 1 || bytes(input) > thoughtBytes) return settle(refuse('unsupported'))
    Promise.resolve()
      .then(() => link.think(input, entry.thinking.signal))
      .then(settle, error => settle(refuse(error?.code)))
  }
  return Object.freeze({
    get instance() {
      return instance
    },
    busy: () => tasks.size > 0,
    disconnect,
    /** @param {any} link the link to the coordinator @param {any} state its state */
    async poll(link, state) {
      const peer = link.info,
        provider = hub.providerLink
      const allowed = () =>
        !!link.info?.hostGoals && link.info.id === peer.id && !hub.sessions?.closed && provider?.state().on !== false
      if (
        !peer?.hostGoals ||
        !provider ||
        state.self !== peer.id ||
        state.account?.id !== 'owner' ||
        state.account.role !== 'owner' ||
        !validMachine(state.devices?.find((/** @type {any} */ device) => device.id === state.self)) ||
        !allowed()
      ) {
        if (advertised) {
          disconnect()
          await link.call('agent', {op: 'machinePoll', instance})
        }
        return
      }
      const mine = instance
      const current = () => mine === instance && allowed()
      const table = provider.rows()
      if (paging?.revision !== table.revision) paging = {revision: table.revision, pages: paginate(table), next: 0}
      const at = paging.next
      /** @type {Record<string, any>} */
      const data = {op: 'machinePoll', instance, revision: table.revision, thinkV1: true}
      const done = [...tasks].find(([, entry]) => entry.thought)
      const open = [...tasks].filter(([, entry]) => !entry.thought)
      // Several calls can be in work and a poll names one: each in turn, so that every lease is renewed.
      const running = open[polls++ % (open.length || 1)]
      if (done) data.done = {id: done[0], thoughtV1: done[1].thought}
      // A call in work is named, which renews its lease. A page of the rows waits for a poll with nothing to say.
      if (running) data.update = {id: running[0]}
      if (at !== null && !done) data.inventoryV1 = paging.pages[at]
      const response = await link.call('agent', data)
      if (!current() || !Array.isArray(response?.active)) return
      advertised = true
      clearTimeout(timer)
      timer = setTimeout(disconnect, lease)
      timer.unref()
      if (data.inventoryV1 && !response.refresh) {
        const next = response.inventoryV1?.next
        paging.next = Number.isSafeInteger(next) && next >= 0 && next < paging.pages.length ? next : null
        if (paging.next !== null) wake()
      }
      if (response.refresh) {
        paging = null
        wake()
      }
      for (const id of tasks.keys()) if (!response.active.includes(id)) stop(id)
      if (response.task?.thinkV1 && response.active.includes(response.task.id)) think(response.task)
      if (response.watch && !watching && current()) {
        const wait = link.call('agent', {op: 'machineWatch', instance})
        watching = wait
        wait
          .then((/** @type {any} */ result) => {
            if (watching === wait && result.ready && current()) wake()
          })
          .catch(() => {})
          .finally(() => {
            if (watching === wait) watching = null
          })
      }
    }
  })
}
