// Contract X: the small program that an agent's app or a run's provider starts. It holds no key, writes nothing and
// starts nothing. Nothing it imports may reach hub/beam-host.js, which ends a process that has two arguments.
import {readFileSync, realpathSync, unlinkSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {connect as connectHub} from './connector-channel.js'
import {splitName} from './connector-carried.js'
import {createCodec} from './connector-mcp.js'
import {dataFolder, dial, readNames, readRoute} from './connector-route.js'
import {limits, refusal, result} from './engine-contract.js'
import {sha} from './engine-identity.js'
import * as shipped from './connector-tools.js'

// '--as <label>', or '--as <label>.<tag>' on a paired machine (Contract 5.24): the name goes to the hub as it stands.
const asked = argv => {
  if (argv.length === 1 && argv[0] === '--run') return {run: true}
  if (argv.length === 2 && argv[0] === '--as' && splitName(argv[1])) return {label: argv[1]}
  return null
}

// The descriptor first, so that the capability never touches the disk. The file goes once it was read.
function capabilityFrom({env, readDescriptor, readFile, unlink}) {
  const attempt = read => {
    try {
      return String(read()).trim() || null
    } catch {
      return null
    }
  }
  const given = env.LUMA_RUN_FD ? attempt(() => readDescriptor(Number(env.LUMA_RUN_FD))) : null
  if (given !== null || !env.LUMA_RUN_FILE) return given
  const kept = attempt(() => readFile(env.LUMA_RUN_FILE))
  if (kept !== null) attempt(() => unlink(env.LUMA_RUN_FILE))
  return kept
}

// What an unknown label gets for luma_status: an answer that holds nothing of Luma.
const noState = () =>
  result({
    state: 'done',
    proof: null,
    ids: {operation: null, run: null, chat: null, receipt: null, cursor: null, omitted: 0},
    steps: [],
    waiting: null,
    problem: null,
    next: null,
    repeated: null,
    error: false,
    data: []
  })

// While Luma asks its owner, a call is held. A client that is known to wait is held until the answer; any other gets
// a word of it after HOLD_MS, before it gives the call up.
const ASK_MS = 1000,
  HOLD_MS = 45000,
  PATIENT = ['claude-code']
const ASKS_YOU = 'Luma asks you in its window. Allow it there, then ask again.'
const asksYou = () =>
  result({
    state: 'denied',
    proof: null,
    ids: {operation: null, run: null, chat: null, receipt: null, cursor: null, omitted: 0},
    steps: [],
    waiting: null,
    problem: 'needs_person',
    next: {who: 'owner', say: ASKS_YOU, retry: 'later', ids: []},
    repeated: null,
    error: true,
    data: []
  })

// The name that a program gives itself, from the line that opens its session.
const nameIn = line => {
  try {
    const name = JSON.parse(line)?.params?.clientInfo?.name
    return typeof name === 'string' && name ? name : null
  } catch {
    return null
  }
}

// What the client's reply says to a question, or null where it says nothing. To close it or to refuse it is a No.
function decided({options}, reply) {
  if (reply?.action === 'decline' || reply?.action === 'cancel') return {decision: 'decline', choice: null}
  if (reply?.action !== 'accept') return null
  const said = reply.content?.answer
  if (!options) {
    if (typeof said === 'string' && said) return {decision: 'answer', choice: said}
    return {decision: 'decline', choice: null}
  }
  const {decision = 'decline', choice = null} = options.find(option => option.label === said) ?? {}
  return {decision, choice}
}
const shown = ({message, options}) => ({message, options: options?.map(option => option.label) ?? null})

// The launcher's side of the hub: the one session, what the hub said of it, and the list the client was served.
function session({identity, inRun, connect, clock, tools}) {
  const all = tools.tools.map(tool => tool.name)
  // Read at each list, so that the list follows the names file while the hub is closed.
  const cached = () => {
    const saved = tools.saved
    return saved ? all.filter(name => saved.includes(name)) : all
  }
  let hub = null,
    opening = null,
    greeted = false,
    unknown = false,
    asksOwner = false,
    live = null,
    served = null,
    closed = false

  // A hub that does not take the connection in time counts as closed. One that comes later is closed at once.
  async function reach() {
    const waited = new AbortController()
    const stream = Promise.resolve(connect())
    // sleep also returns when it is called off
    const late = clock.sleep(limits.helloMs, waited.signal).then(() => {
      if (waited.signal.aborted) return
      stream.then(
        found => found.close(),
        () => {}
      )
      throw new Error('luma_not_running')
    })
    try {
      return await Promise.race([stream, late])
    } finally {
      waited.abort()
    }
  }

  async function greet() {
    try {
      if (!hub || hub.lost()) {
        greeted = false
        live = null
        hub = connectHub({stream: await reach(), clock})
        if (closed) hub.close()
      }
      const answer = await hub.hello({...identity, served})
      asksOwner = answer.code === 'asked'
      if (answer.ok) {
        greeted = true
        unknown = false
        return null
      }
      if (answer.code === 'not_connected' || answer.code === 'not_allowed') unknown = true
      else if (!asksOwner) hub.close()
      return answer.code
    } catch {
      return 'luma_not_running'
    }
  }
  // null once the hub knows this connection, else the code that says why not.
  const open = () => {
    if (greeted && !hub.lost()) return Promise.resolve(null)
    opening ??= greet().finally(() => {
      opening = null
    })
    return opening
  }

  // The hub learns the digest of what was served, and answers with the names that the client gets next time.
  async function report() {
    if (await open()) return
    const answer = await hub.list(served)
    if (answer.tools) live = answer.tools
  }

  // What was put to a client that answers with its next call, by handoff.
  const put = new Map()

  // One message of the answer: the result, and the question that stands behind it where there is one.
  async function said({handoff, digest}, {decision, choice}, signal) {
    let ask = null
    const result = await hub.answer({handoff, digest, decision, choice}, signal, next => (ask = next))
    return {result, ask}
  }

  // Until the card was answered somewhere else.
  async function elsewhere(question, signal) {
    for (;;) {
      const found = await said(question, {decision: null, choice: null}, signal)
      if (signal.aborted || found.ask?.handoff !== question.handoff) return found
    }
  }

  // The client's window and the card in Luma stand side by side: the first answer counts, and the other closes.
  async function follow(result, question, person, signal) {
    while (question && !signal.aborted) {
      const stop = new AbortController()
      const end = () => stop.abort()
      signal.addEventListener('abort', end, {once: true})
      const first = await Promise.race([
        person.ask(shown(question), stop.signal).then(reply => ({reply})),
        elsewhere(question, stop.signal).then(found => ({found}))
      ])
      stop.abort()
      signal.removeEventListener('abort', end)
      if (first.found) ({result, ask: question} = first.found)
      else {
        const answer = decided(question, first.reply)
        if (!answer) return result
        ;({result, ask: question} = await said(question, answer, signal))
      }
    }
    return result
  }

  // The call of a tool where the client can be asked. A client with no request of ours is asked in the result.
  async function asking(tool, input, signal, person) {
    let result, question
    if (person.resume) {
      const before = put.get(person.resume.state)
      // Nothing is called again for an answer to a question that is not known here.
      if (!before) return refusal('card_changed')
      const answer = decided(before, person.resume.reply)
      if (!answer) return refusal('invalid_input')
      put.delete(person.resume.state)
      ;({result, ask: question} = await said(before, answer, signal))
    } else result = await hub.call(tool, input, signal, ask => (question = ask))
    if (result.code) return result
    if (person.ask) return follow(result, question, person, signal)
    if (!question) return result
    put.set(question.handoff, question)
    return {question: shown(question), state: question.handoff}
  }

  async function names() {
    if (tools.off) return []
    // A label is answered before the hub is, but a run is only ever shown what its grants cover.
    if (inRun || unknown || asksOwner) await open()
    if (inRun && greeted && !live) await report()
    if (inRun) return greeted ? (live ?? []) : []
    // A client keeps the first list, so while Luma asks it is given every tool. None works before the Allow.
    if (asksOwner) return all
    return unknown ? ['luma_status'] : (live ?? cached())
  }

  return {
    open,
    async list() {
      if (!identity) return []
      const listed = await names()
      served = sha({revision: tools.revision, tools: listed})
      // An unknown label is reported with its next hello: the hub keeps nothing for it now.
      if (!unknown) report().catch(() => {})
      return listed
    },
    async call(tool, input, signal, person) {
      if (!identity || tools.off) return refusal('not_connected')
      let code = await open()
      const patient = PATIENT.includes(identity.name)
      for (let held = 0; code === 'asked' && !signal?.aborted && (patient || held < HOLD_MS); held += ASK_MS) {
        await clock.sleep(ASK_MS, signal)
        code = await open()
      }
      if (code === 'asked') return asksYou()
      if (code === 'not_allowed') code = 'not_connected'
      if (code === 'not_connected' && !inRun && tool === 'luma_status') return noState()
      if (code) return refusal(code)
      // A run's program is asked nothing: its questions go to the connection that started it, or to the card.
      const answer = await (person && !inRun ? asking(tool, input, signal, person) : hub.call(tool, input, signal))
      return answer.code ? refusal(answer.code) : answer
    },
    close() {
      closed = true
      hub?.close()
    }
  }
}

// The lines of stdin as they were read. A line over the channel's size comes as null and is not kept.
async function* linesOf(stdin) {
  const decoder = new TextDecoder()
  let held = '',
    over = false
  for await (const chunk of stdin) {
    const parts = (typeof chunk === 'string' ? chunk : decoder.decode(chunk, {stream: true})).split('\n')
    for (const [n, part] of parts.entries()) {
      if (!over) held += part
      if (Buffer.byteLength(held) > limits.line) {
        over = true
        held = ''
      }
      if (n === parts.length - 1) break
      if (over) yield null
      else if (held.trim()) yield held
      held = ''
      over = false
    }
  }
}

export async function run({argv, env, stdin, stdout, readFile, readDescriptor, unlink, connect, clock, tools}) {
  const mode = asked(argv)
  if (!mode) return 2
  const capability = mode.run ? capabilityFrom({env, readDescriptor, readFile, unlink}) : null
  // A run with no capability has nobody to speak for, so it never reaches for the hub.
  const identity = mode.run ? capability && {capability} : {label: mode.label}
  const hub = session({identity, inRun: !!mode.run, connect, clock, tools})
  const codec = createCodec({
    tools: tools.tools,
    instructions: tools.instructions,
    call: hub.call,
    list: hub.list,
    send: message => stdout.write(JSON.stringify(message) + '\n')
  })
  // A run's hello goes at once. A label's waits for the first line, which holds the name of the program.
  let greeting = identity && mode.run ? hub.open() : null
  const answering = new Set()
  // Not awaited in the loop, so that a held call never keeps the next message waiting.
  for await (const line of linesOf(stdin)) {
    if (identity && !greeting) {
      const name = nameIn(line)
      if (name) identity.name = name
      greeting = hub.open()
    }
    const reply = codec.receive(line ?? '').then(message => {
      if (message) stdout.write(JSON.stringify(message) + '\n')
    })
    answering.add(reply)
    reply.finally(() => answering.delete(reply))
  }
  // The client has gone. Its waits end with the stream.
  codec.close()
  await greeting
  hub.close()
  await Promise.all(answering)
  return 0
}

const realClock = {
  sleep: (ms, signal) =>
    new Promise(resolve => {
      const timer = setTimeout(resolve, ms)
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          resolve()
        },
        {once: true}
      )
    })
}

// The real ports. The hub's two files are read again at each use, so that a door that was opened, turned off or
// opened anew is found without a restart of the agent.
export function realPorts(argv, folder = dataFolder(), {route = readRoute, names = readNames} = {}) {
  const label = asked(argv)?.label
  return {
    connect: async () => {
      const found = route(folder)
      if (found?.state !== 'on') throw new Error('luma_not_running')
      return dial(found.path)
    },
    tools: {
      ...shipped,
      get saved() {
        return label ? names(folder, label) : null
      },
      get off() {
        return route(folder)?.state === 'off'
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const argv = process.argv.slice(2)
  process.exitCode = await run({
    argv,
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    readFile: path => readFileSync(path, 'utf8'),
    readDescriptor: fd => readFileSync(fd, 'utf8'),
    unlink: unlinkSync,
    clock: realClock,
    ...realPorts(argv)
  })
}
