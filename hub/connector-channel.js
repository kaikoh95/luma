// Contract X: the messages between the launcher and the hub, one JSON object to a line, both ends.
import {contractVersion, limits, refusal} from './engine-contract.js'
import {revision} from './connector-tools.js'

// The fields of each message besides v, id and type. A hello carries a label or a capability, never both.
const FORMS = {
  hello: [
    ['label', 'served'],
    ['capability', 'served']
  ],
  list: [['served']],
  call: [['tool', 'input']],
  cancel_wait: [['wait']]
}
const isText = value => typeof value === 'string' && value.length > 0
const isDigest = value => value === null || isText(value)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const VALID = {
  label: isText,
  capability: isText,
  served: isDigest,
  tool: isText,
  input: isObject,
  wait: Number.isInteger
}

const parse = line => {
  if (typeof line !== 'string' || Buffer.byteLength(line) > limits.line) return null
  try {
    const message = JSON.parse(line)
    if (!isObject(message) || ![contractVersion, contractVersion - 1].includes(message.v)) return null
    if (!Number.isInteger(message.id) || !Object.hasOwn(FORMS, message.type)) return null
    const fields = Object.keys(message).filter(name => !['v', 'id', 'type'].includes(name))
    const formed = FORMS[message.type].some(
      form => form.length === fields.length && form.every(name => fields.includes(name) && VALID[name](message[name]))
    )
    return formed ? message : null
  } catch {
    return null
  }
}

// What the hub holds in memory for one contract: the open channels and the newest served digest of each known connection.
const hubs = new WeakMap()
const hubOf = contract => {
  if (!hubs.has(contract)) hubs.set(contract, {open: new Set(), served: new Map(), sessions: 0})
  return hubs.get(contract)
}

export function serve({contract, stamp, toolCall}, {channel, stream, clock}) {
  const hub = hubOf(contract)
  const self = {connection: null, refused: false}
  const waits = new Map()
  const greeted = new AbortController()
  let held = null,
    session = null,
    last = -Infinity,
    over = false
  // What a call without a session is stamped with: the channel of the refused hello, else one that names nobody.
  let asking = {...channel, label: null, capability: null}

  function end() {
    if (over) return
    over = true
    hub.open.delete(self)
    // A run's key holds its capability, which is not to outlive the channel.
    if (held?.capability) hub.served.delete(self.connection)
    greeted.abort()
    for (const wait of waits.values()) wait.abort()
    waits.clear()
    stream.close()
  }
  const handle = {served: () => hub.served.get(self.connection) ?? null, close: end}
  if (hub.open.size >= limits.channels.all) {
    stream.close()
    return handle
  }
  hub.open.add(self)

  const reply = (message, body) => {
    if (!over) stream.send(JSON.stringify({v: contractVersion, re: message.id, ...body}))
  }
  const stamped = () => stamp(held)
  const keep = served => {
    if (served !== null) hub.served.set(self.connection, served)
  }

  function greet(message) {
    greeted.abort()
    const asked = {...channel, label: message.label ?? null, capability: message.capability ?? null}
    held = asked
    // An unknown label is refused before the rest of its hello is read, so nothing is kept for it.
    const who = stamped()
    // All refused channels count as one label, whatever they call themselves.
    if (!who.ok) {
      held = null
      asking = asked
      if (!self.refused && [...hub.open].filter(one => one.refused).length >= limits.channels.label) return end()
      self.refused = true
      return reply(message, {code: who.code})
    }
    const connection = JSON.stringify([asked.via, asked.machine, asked.label ?? asked.capability])
    if (
      asked.label !== null &&
      [...hub.open].filter(one => one.connection === connection).length >= limits.channels.label
    )
      return end()
    self.connection = connection
    self.refused = false
    session = 'session_' + ++hub.sessions
    keep(message.served)
    reply(message, {ok: true, session, revision})
  }

  async function list(message) {
    if (session === null) return reply(message, {code: 'not_connected'})
    keep(message.served)
    const who = stamped()
    if (!who.ok) return reply(message, {code: who.code})
    const described = await contract.describe({
      channel: held,
      requester: who.requester,
      input: {},
      signal: new AbortController().signal
    })
    if (described.problem !== null) return reply(message, {code: described.problem})
    const tools = described.data.find(item => item.kind === 'tools')?.value ?? []
    reply(message, {tools: tools.map(tool => tool.name), revision})
  }

  async function call(message) {
    // The stamp counts traffic with no connection, so such a call goes through it too, whatever it answers.
    if (session === null) {
      stamp(asking)
      return reply(message, {result: refusal('not_connected')})
    }
    const who = stamped()
    if (!who.ok) return reply(message, {result: refusal(who.code)})
    const wait = new AbortController()
    waits.set(message.id, wait)
    const result = await toolCall({
      channel: held,
      requester: who.requester,
      tool: message.tool,
      input: message.input,
      signal: wait.signal
    })
    waits.delete(message.id)
    reply(message, {result})
  }

  function receive(line) {
    const message = parse(line)
    if (!message || message.id <= last) return end()
    last = message.id
    if (message.type === 'hello') return session === null ? greet(message) : end()
    if (message.type === 'list') return list(message)
    if (message.type === 'call') return call(message)
    waits.get(message.wait)?.abort()
    reply(message, {ok: true})
  }

  clock.sleep(limits.helloMs, greeted.signal).then(() => {
    if (!greeted.signal.aborted) end()
  })
  ;(async () => {
    // A call is not awaited, so that a held one never keeps the next message waiting.
    for await (const line of stream.lines()) {
      if (over) break
      Promise.resolve(receive(line)).catch(end)
    }
    end()
  })().catch(end)
  return handle
}

const LOST = Object.freeze({code: 'luma_not_running'})

export function connect({stream, clock}) {
  const pending = new Map()
  let sent = 0,
    lost = false

  const settle = (id, answer) => {
    const waiting = pending.get(id)
    if (!waiting) return
    pending.delete(id)
    waiting.done.abort()
    waiting.resolve(answer)
  }
  function drop() {
    lost = true
    for (const id of [...pending.keys()]) settle(id, LOST)
  }
  // No answer within ms is the same as a lost stream for that one request.
  function ask(type, fields, ms, signal) {
    if (lost) return Promise.resolve(LOST)
    const id = ++sent
    const line = JSON.stringify({v: contractVersion, id, type, ...fields})
    const done = new AbortController()
    const answer = new Promise(resolve => pending.set(id, {resolve, done}))
    stream.send(line)
    clock.sleep(ms, done.signal).then(() => {
      if (!done.signal.aborted) settle(id, LOST)
    })
    if (signal) {
      const cancel = () => {
        ask('cancel_wait', {wait: id}, limits.helloMs)
      }
      if (signal.aborted) cancel()
      else signal.addEventListener('abort', cancel, {once: true, signal: done.signal})
    }
    return answer
  }

  ;(async () => {
    for await (const line of stream.lines()) {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        stream.close()
        break
      }
      const {v, re, ...body} = message
      settle(re, body)
    }
    drop()
  })().catch(drop)

  return {
    hello: fields => ask('hello', fields, limits.helloMs),
    list: served => ask('list', {served}, limits.helloMs),
    call: async (tool, input, signal) => {
      const answer = await ask('call', {tool, input}, limits.waitMs.most + limits.helloMs, signal)
      return answer.result ?? answer
    },
    lost: () => lost,
    close() {
      stream.close()
      drop()
    }
  }
}

// Two ends in memory, for tests. drop(n) loses the nth line that this end sends.
export function pair({peerA, peerB}) {
  const queues = [[], []],
    wake = [[], []]
  let closed = false
  const stir = side => {
    for (const resolve of wake[side].splice(0)) resolve()
  }
  const close = () => {
    closed = true
    stir(0)
    stir(1)
  }
  return [peerA, peerB].map((peer, side) => {
    const dropped = new Set()
    let count = 0
    return {
      peer,
      send(line) {
        if (closed || dropped.has(++count)) return
        queues[1 - side].push(line)
        stir(1 - side)
      },
      async *lines() {
        for (;;) {
          if (queues[side].length) yield queues[side].shift()
          else if (closed) return
          else await new Promise(resolve => wake[side].push(resolve))
        }
      },
      close,
      drop(n) {
        dropped.add(n)
      }
    }
  })
}
