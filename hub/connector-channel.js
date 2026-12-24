// Contract X: the messages between the launcher and the hub, one JSON object to a line, both ends.
import {homeTag, splitName} from './connector-carried.js'
import {codes, contractVersion, limits, refusal} from './engine-contract.js'
import {revision} from './connector-tools.js'

// The fields of each message besides v, id and type. A hello carries a label or a capability, never both.
const FORMS = {
  hello: [
    ['label', 'served'],
    // The name that the program gives itself, where the launcher learnt it.
    ['label', 'name', 'served'],
    ['capability', 'served']
  ],
  list: [['served']],
  call: [
    ['tool', 'input'],
    ['tool', 'input', 'asks']
  ],
  // decision null waits for the question to be answered elsewhere.
  answer: [['handoff', 'digest', 'decision', 'choice']],
  cancel_wait: [['wait']]
}
const isText = value => typeof value === 'string' && value.length > 0
const isDigest = value => value === null || isText(value)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const VALID = {
  label: isText,
  name: isText,
  capability: isText,
  served: isDigest,
  tool: isText,
  input: isObject,
  wait: Number.isInteger,
  asks: value => value === true,
  handoff: isText,
  digest: isText,
  decision: value => value === null || isText(value),
  choice: value => value === null || isText(value)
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

// carry(tag) -> CARRY|null is asked at the hello of a name with the tag of another Constellation (Contract 5.24).
// With a CARRY each message is handed on and nothing is stamped here.
// ask({channel, label, name}) -> 'asked'|'not_allowed'|null is asked at the hello of a label of this hub. null says
// that no request of the owner stands behind it, and the stamp judges it.
// borrowed(capability, peer) -> CARRY|null is asked at the hello of a capability that a coordinator gave this computer.
// asked is that of hub/connector-asked.js: the questions that the program may show itself. null: it shows none.
export function serve(
  {contract, stamp, toolCall, carry = null, borrowed = null, ask = null, asked = null},
  {channel, stream, clock}
) {
  const hub = hubOf(contract)
  const self = {connection: null, refused: false}
  const inside = channel.insideRun ?? null
  // The way of a carried name once its hello was answered: {way, label, served}.
  let far = null,
    greeting = false
  const waits = new Map()
  // What this channel was asked, by handoff. No other question can be answered over it.
  const questions = new Map()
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
  const handle = {served: () => (far ? null : (hub.served.get(self.connection) ?? null)), close: end}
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

  // All refused channels count as one label, whatever they call themselves.
  function refuse(message, code) {
    if (!self.refused && [...hub.open].filter(one => one.refused).length >= limits.channels.label) return end()
    self.refused = true
    reply(message, {code})
  }
  // The channels of one name are counted, and the session begins.
  function begin(message, connection, counted, answered, served = null) {
    if (counted && [...hub.open].filter(one => one.connection === connection).length >= limits.channels.label)
      return end()
    self.connection = connection
    self.refused = false
    session = 'session_' + ++hub.sessions
    keep(served)
    reply(message, {ok: true, session, revision: answered})
  }
  const codeOf = answer => (Object.hasOwn(codes, answer?.code) ? answer.code : 'coordinator_offline')

  async function greetFar(message, way, label, key) {
    greeting = true
    const answer = await way.hello(label, message.served, inside)
    greeting = false
    if (over) return
    if (answer?.ok !== true) return refuse(message, codeOf(answer))
    far = {way, label, served: message.served}
    begin(message, JSON.stringify(key), true, answer.revision)
  }

  async function greet(message) {
    greeted.abort()
    const lent = message.capability ? (borrowed?.(message.capability, channel.peer ?? null) ?? null) : null
    if (lent) return greetFar(message, lent, null, ['lent', message.capability])
    // A name without a tag, or with the tag of this hub's own Constellation, is a local one. Any other is carried.
    const name = typeof message.label === 'string' ? splitName(message.label) : null
    const own = typeof channel.constellation === 'string' ? homeTag(channel.constellation) : null
    const carried = !!name?.tag && name.tag !== own
    const way = carried ? (carry?.(name.tag) ?? null) : null
    if (way) return greetFar(message, way, name.label, ['carried', name.tag, name.label])
    const asked = {
      ...channel,
      label: (carried ? message.label : name?.label) ?? message.label ?? null,
      capability: message.capability ?? null,
      // A capability speaks for its run and for no connection (Contract M).
      ...(message.capability && {via: 'bridge'})
    }
    if (ask && !carried && asked.label !== null) {
      greeting = true
      const state = await ask({channel, label: asked.label, name: message.name ?? null}).finally(
        () => (greeting = false)
      )
      if (over) return
      if (state) return refuse(message, state)
    }
    held = asked
    // An unknown label is refused before the rest of its hello is read, so nothing is kept for it. A carried name
    // with no way is no label of this hub: the stamp counts it as one.
    const who = stamped()
    if (!who.ok || carried) {
      held = null
      asking = asked
      return refuse(message, who.ok ? 'not_connected' : who.code)
    }
    begin(
      message,
      JSON.stringify([asked.via, asked.machine, asked.label ?? asked.capability]),
      asked.label !== null,
      revision,
      message.served
    )
  }

  async function list(message) {
    if (session === null) return reply(message, {code: 'not_connected'})
    if (far) {
      if (message.served !== null) far.served = message.served
      const answer = await far.way.list(far.label, message.served, inside)
      return reply(
        message,
        Array.isArray(answer?.tools) ? {tools: answer.tools, revision: answer.revision} : {code: codeOf(answer)}
      )
    }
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
    if (far) {
      const wait = new AbortController()
      waits.set(message.id, wait)
      const answer = await far.way.call(far.label, far.served, inside, message.tool, message.input, wait.signal)
      waits.delete(message.id)
      return reply(message, {result: answer?.result ?? refusal(codeOf(answer))})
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
    const ask = message.asks ? await questionOf(who, result, result.ids.operation) : null
    reply(message, {result, ...(ask && {ask})})
  }

  // A fault here leaves the question to the card in Luma.
  async function questionOf(who, result, operation) {
    const made = await asked?.question({channel: held, requester: who.requester}, result).catch(() => null)
    if (!made) return null
    questions.set(made.handoff, {asked: made, operation})
    const {handoff, digest, message, options} = made
    return {handoff, digest, message, options}
  }

  async function answer(message) {
    if (session === null || far) return reply(message, {result: refusal('not_connected')})
    const who = stamped()
    if (!who.ok) return reply(message, {result: refusal(who.code)})
    const known = questions.get(message.handoff)
    if (!known || known.asked.digest !== message.digest) return reply(message, {result: refusal('not_found')})
    const wait = new AbortController()
    waits.set(message.id, wait)
    const {decision, choice} = message
    const by = {channel: held, requester: who.requester}
    const result = await asked.answer(by, {...known, decision, choice}, wait.signal)
    waits.delete(message.id)
    const ask = await questionOf(who, result, known.operation)
    reply(message, {result, ...(ask && {ask})})
  }

  function receive(line) {
    const message = parse(line)
    if (!message || message.id <= last) return end()
    last = message.id
    if (message.type === 'hello') return session === null && !greeting ? greet(message) : end()
    if (message.type === 'list') return list(message)
    if (message.type === 'call') return call(message)
    if (message.type === 'answer') return answer(message)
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

  const held = limits.waitMs.most + limits.helloMs
  // ask is what the program may show, where the hub says that there is such a question.
  const resultOf = (answer, onAsk) => {
    if (answer.ask) onAsk?.(answer.ask)
    return answer.result ?? answer
  }

  return {
    hello: fields => ask('hello', fields, limits.helloMs),
    list: served => ask('list', {served}, limits.helloMs),
    call: async (tool, input, signal, onAsk) =>
      resultOf(await ask('call', {tool, input, ...(onAsk && {asks: true})}, held, signal), onAsk),
    answer: async (fields, signal, onAsk) => resultOf(await ask('answer', fields, held, signal), onAsk),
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
