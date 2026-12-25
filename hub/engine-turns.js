// Contract E, the reasoning turn: first() makes the one call of a plain request, run() drives the turn.
import {asks, asText, codes, fromConnection, pageData, ran, taken} from './engine-contract.js'
import {roomOf} from './engine-context.js'
import {canonical} from './engine-identity.js'
import {levels, ofSchedule, ownMode, runMode} from './engine-levels.js'
import {mayGoWhole, runsWhole} from './engine-routes.js'

// What the person is told where the AI refused for a reason of its own.
const WHY = {signed_out: 'model_signed_out', invalid_answer: 'answer_unreadable'}

const PURPOSE = 'reasoning-only'
// A provider that asks to wait is obeyed for as long as it says, and the person can stop the run. Below the first
// figure the asking would fill the journal, above the second a timer of the machine overflows.
const SHORTEST_WAIT = 1000,
  LONGEST_TIMER = 2 ** 31 - 1
const UNTIMED_WAITS = [15_000, 30_000, 60_000]
// JOINED TEXT: how long a piece is held at most, and how much.
const JOIN_MS = 150,
  JOIN_LENGTH = 4096
const LUMA = {kind: 'luma', id: 'none', label: 'none'}
const CUT = Symbol('cut')
const FIGURES = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning', 'source']

const bytesOf = value => Buffer.byteLength(typeof value === 'string' ? value : canonical(value))
const isText = value => typeof value === 'string' && value.length > 0
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const foreign = items => items.some(item => ['connection', 'external'].includes(item.author.kind))
// Which machines may read what two things hold together.
const narrowed = (held, {restrictedTo}) =>
  restrictedTo === 'none'
    ? held
    : held === 'none'
      ? restrictedTo
      : held.filter(machine => restrictedTo.includes(machine))
// Whether a connection or an outside source wrote something the first call holds. History does not count: its
// entries are texts of earlier runs, or a chat that no reference of the request names.
const fromOutside = ({manifest, parts}) => {
  const named = parts.filter(part => part.name === 'references').map(part => JSON.parse(part.text))
  const rows = named.flatMap(item => (item.kind === 'chat' ? (item.value.rows ?? []) : []))
  const entries = manifest.filter(
    entry => entry.kind !== 'text' && (entry.kind !== 'chat' || named.some(item => item.source.id === entry.id))
  )
  return foreign([...entries, ...rows])
}
const learnNot = run => ({type: 'event', run, name: 'learn', value: false})
// What the walk of this call went through, kept on the run.
const walked = (run, path) => (path.length ? [{type: 'event', run, name: 'walk', value: path}] : [])
// The journal takes all six. What the model did not say is 'unknown'. A cost and the model's name stand only where the
// provider told them.
const usageOf = usage => ({
  ...Object.fromEntries(FIGURES.map(name => [name, usage?.[name] ?? 'unknown'])),
  ...(usage?.cost !== undefined && {cost: usage.cost}),
  ...(usage?.model && {model: usage.model})
})

// The tables of the rows a run can read, by the kind of their source. A draft is a model's text and is none of them.
const TABLES = {
  note: 'notes',
  media: 'media',
  universe: 'universes',
  'universe-entry': 'universes',
  automation: 'automations',
  chat: 'chats',
  file: 'files',
  schedule: 'schedules',
  goal: 'goals'
}
const MODEL_OR_CONNECTION = ['connection', 'provider']
// Each whole address in a text, with and without the punctuation of the sentence that it ends.
export const addressesIn = text =>
  (text.normalize('NFC').match(/https:\/\/[^\s<>"`]+/g) ?? []).flatMap(found => [
    found,
    found.replace(/[.,;:!?)\]}'。、，）】]+$/, '')
  ])
// Every address in what was read, but under an author who is a model or a connection. A part of it that names an
// author of its own, as a row of a chat does, goes by that one.
const harvest = (value, author, into) => {
  if (typeof value === 'string') {
    if (!MODEL_OR_CONNECTION.includes(author?.kind)) for (const address of addressesIn(value)) into.add(address)
  } else if (value && typeof value === 'object') {
    const by = value.author?.kind ? value.author : author
    for (const part of Object.values(value)) harvest(part, by, into)
  }
}

// The first argument of model.call, and nothing else of the CALLSPEC.
const requestOf = ({call, purpose, route, instructions, parts, tools, schema}) => ({
  call,
  purpose,
  route,
  instructions,
  parts,
  tools,
  schema
})
const intended = (spec, restrictedTo, attempt) => {
  const {connection, provider, type, model, effort, host, revision} = spec.route
  return {
    type: 'call.intended',
    run: spec.run,
    call: spec.call,
    purpose: spec.purpose,
    route: {connection, provider, type, model, effort, host, revision},
    parts: spec.bytes,
    transportBytes: bytesOf(requestOf(spec)),
    restrictedTo,
    attempt,
    price: spec.route.price ?? 'unpriced'
  }
}
const withParts = (spec, parts) => {
  const bytes = {...spec.bytes}
  for (const part of parts) bytes[part.name] = (bytes[part.name] ?? 0) + bytesOf(part.text)
  return {...spec, parts: [...spec.parts, ...parts], bytes}
}
const steersFor = (view, run, given) =>
  (view.run(run)?.steers ?? []).filter(steer => steer.applied === 'next' && !given.has(steer.text))
const steerPart = (view, steer) => {
  const {text, author} = view.text(steer.text)
  return {name: 'other', text, trusted: false, author}
}

// A tool use is taken only as a whole and only in a form that was offered. No answer is repaired.
const validUse = (use, loaded) => {
  const input = use?.input
  if (!isObject(input)) return false
  if (use.name === 'look_up')
    return ['tool', 'context'].includes(input.kind) && isText(input.query) !== isText(input.id)
  if (use.name === 'hand_over') return isText(input.machine) && isText(input.provider) && isText(input.goal)
  return loaded.has(use.name)
}
const validReply = (reply, loaded) =>
  typeof reply.text === 'string' &&
  Array.isArray(reply.use) &&
  (reply.use.length ? reply.use.every(use => validUse(use, loaded)) : reply.text.length > 0)

// Contract E: written before the RESULT of a use that was already asked for in this turn.
export const repeatSentence = 'This was already asked for. Luma did not run it again. This is how it stands.'
// A tool server's answer goes to the model whole, up to the room that the model has.
const within = (result, route) => {
  const {data, omitted} = pageData(result.data, roomOf(route))
  const left = omitted + data.reduce((sum, item, i) => sum + item.omitted - result.data[i].omitted, 0)
  const said = asText({...result, data})
  return left ? said + '\n' + cutSentence : said
}
const cutSentence =
  'The answer is longer than this model can take, so its end is left out. For the rest, call the tool again for a narrower part.'

export function createTurns({context, routes, limits, models, catalogue, newId, clock, ownFull = () => null}) {
  function first(view, request) {
    const {run, requester, rights, input, chat, pinned} = request
    const local = input.local_only === true
    const known = catalogue.routes(null)
    // The route that a pressed card showed must still be that one. No other is chosen in its place.
    if (pinned && !routes.changed(known, {id: pinned.route, revision: pinned.revision}).same)
      return {ok: false, code: 'stale_revision', reason: null}
    // The pin holds no effort and no mode. They are those of the card that was pressed, and are stored nowhere else.
    const size = routes.size(view, {input, requester})
    if (size.ok === false) return {ok: false, code: size.code, reason: null}
    const opened = view.run(run)
    const card = pinned && opened && view.answered(opened.operation, ['start'])
    const shown = card ? JSON.parse(view.text(card.card).text) : null
    // The words that a model drafted, as of a schedule, are not the owner's own.
    const whole = mayGoWhole({requester, input, rights}) && !(request.drafted ?? opened?.draftedBy)
    const picked = {
      explicit: pinned
        ? {route: pinned.route, revision: pinned.revision, effort: shown?.effort ?? null, mode: shown?.mode ?? null}
        : null,
      ...levels(view, {
        action: 'luma.ask',
        chat: opened?.chat ?? chat ?? input.chat ?? null,
        automation: opened?.automation?.id ?? null,
        machine: input.machine ?? null,
        purpose: PURPOSE
      })
    }
    const chosen = routes.choose({
      purpose: PURPOSE,
      ...picked,
      rights,
      whole,
      dataClass: local ? 'local-only' : 'usual',
      size,
      budget: asks.words,
      catalogue: local ? known.filter(route => route.type === 'local') : known
    })
    if (!chosen.ok) return {ok: false, code: chosen.code, reason: chosen.reason, ...(chosen.at && {at: chosen.at})}
    if (whole && runsWhole(chosen.route)) {
      // A connection's call takes no mode: it keeps 'default', which its standing grants name.
      const scheduled = requester.kind === 'schedule' || ofSchedule(view, run)
      const chosenMode = fromConnection(requester)
        ? () => null
        : (machine, fallback = true) =>
            ownMode(view, {
              otherwise: fallback
                ? ownFull(view, {requester, runId: run, machine, provider: chosen.route.provider})
                : null,
              machine,
              provider: chosen.route.provider,
              chat: opened?.chat ?? chat ?? input.chat ?? null,
              automation: opened?.automation?.id ?? null,
              action: scheduled ? 'automations.schedule' : 'luma.ask'
            })
      const pin = fromConnection(requester) ? {...picked[chosen.why], mode: null} : picked[chosen.why]
      const message = wholeInput(chosen, pin, input, known, chosenMode, scheduled)
      if (message) return {ok: true, call: null, whole: message, entries: []}
      // The program is not on the computer that the message names, so it takes no message and no picture of it.
      if (size.over || size.images || size.audio || size.pdf)
        return {ok: false, code: size.over?.code ?? 'unsupported', reason: null, ...(size.over && {at: size.over.at})}
    }
    const built = context.build(view, {
      run,
      requester,
      route: chosen.route,
      purpose: PURPOSE,
      text: input.text,
      references: input.references ?? [],
      continues: input.chat ?? null,
      localOnly: local,
      target: input.machine ?? null,
      universe: request.universe ?? opened?.universe,
      drafted: request.drafted ?? opened?.draftedBy,
      answerOnly: input.answer_only === true
    })
    const steers = steersFor(view, run, new Set()).map(steer => steerPart(view, steer))
    const call = withParts(
      {
        call: newId('call_'),
        run,
        purpose: PURPOSE,
        route: chosen.route,
        instructions: built.instructions,
        parts: built.parts,
        tools: built.tools,
        schema: null,
        manifest: built.manifest,
        bytes: built.bytes,
        learn: built.learn
      },
      steers
    )
    const entries = [...(built.learn ? [] : [learnNot(run)]), ...walked(run, built.path)]
    return {ok: true, call: {...call, offer: built.offer}, entries: [...entries, intended(call, built.restrictedTo, 1)]}
  }

  // The input of the run that takes a message whole: on the computer that the message names, with the program, the
  // model, the effort and the permission mode that were chosen. null where that computer has not got that program.
  function wholeInput({route}, pin, input, known, chosenMode, scheduled) {
    const there = input.machine ?? route.host
    const found =
      there === route.host
        ? route
        : known.find(one => one.host === there && one.provider === route.provider && runsWhole(one))
    if (!found) return null
    const {provider, model} = found
    // A pin of another computer gives no mode that does more than looking, and one of a chat none to a schedule.
    const restricts = ['plan', 'read-only'].includes(pin?.mode)
    const held = restricts || !pin?.machine || pin.machine === there ? pin?.mode : null
    // A pin of a mode that only looks stands before the default of full access.
    const mode = scheduled ? (chosenMode(there, !restricts) ?? (restricts ? held : null)) : (held ?? chosenMode(there))
    return {
      machine: there,
      provider,
      goal: input.text,
      ...(input.references?.length && {references: input.references}),
      ...(model !== 'undisclosed' && {model}),
      ...(pin?.effort && {effort: pin.effort}),
      ...(mode && {mode})
    }
  }

  // What a chosen workflow is started with: its one field holds the person's own message, and its references go along.
  function flowInput(view, id, {id: automation, revision}) {
    const asked = view.operation(view.run(id).operation)
    const {text, references} = JSON.parse(view.text(asked.input).text)
    return {
      automation,
      revision,
      input: [{name: 'Request', value: (text ?? '').slice(0, 12288)}],
      ...(references?.length && {references})
    }
  }
  // A TURN THAT GOES WHOLE: no model is called. The run on the computer is the turn, and its report is the answer.
  async function whole(RUN, input) {
    const end = (state, code = null) => ({state, code, reply: null, entries: [], changes: []})
    let release = null
    try {
      release = await limits.turn(RUN.view().run(RUN.id).chat, RUN.signal)
      if (RUN.signal.aborted) return end('stopped')
      if (!taken(RUN.view(), RUN.id)) {
        const sent = await RUN.step({action: 'tasks.run', input, callId: null, place: 0})
        if (sent.state === 'waiting') return end('waiting')
        if (!ran(sent.state)) return end(sent.state, sent.problem)
      }
      const {use} = RUN.view().run(RUN.id)
      if (!use) return end('done')
      const result = await RUN.step({
        action: 'automations.run',
        input: flowInput(RUN.view(), RUN.id, use),
        callId: null,
        place: 1,
        ...(use.review && {review: true})
      })
      if (result.state === 'waiting') return end('waiting')
      return ran(result.state) ? end('done') : end(result.state, result.problem)
    } catch (error) {
      if (error?.name === 'Halted' || error?.constructor?.name === 'Halted') return end(error.state, error.code)
      if (RUN.signal.aborted) return end('stopped')
      throw error
    } finally {
      release?.()
    }
  }

  // What the port was told for a call, asked once and not waited for. A port that cannot say gives nothing.
  const spentBy = call => {
    try {
      return models.spent?.(call) ?? null
    } catch {
      return null
    }
  }

  // One model call, to its reply, its refusal, its loss or the signal.
  async function ask(RUN, spec, signal) {
    let usage = null,
      partial = false,
      iterator
    const cut = new Promise(resolve => signal.addEventListener('abort', () => resolve(CUT), {once: true}))
    // Pieces behind the first are joined. What is held goes out once: by its time, its length or whatever comes next.
    let held = '',
      due = null
    const write = () => {
      due?.abort()
      due = null
      if (!held) return
      const text = held
      held = ''
      RUN.event('delta', text)
    }
    const hold = text => {
      if (!due) {
        const timer = (due = new AbortController())
        clock.sleep(JOIN_MS, timer.signal).then(() => {
          if (!timer.signal.aborted) write()
        })
      }
      held += text
      if (held.length >= JOIN_LENGTH) write()
    }
    try {
      iterator = models.call(requestOf(spec), signal)[Symbol.asyncIterator]()
      for (;;) {
        const next = await Promise.race([iterator.next(), cut])
        if (next === CUT || signal.aborted) return {type: 'cancelled', usage, partial}
        if (next.done) return {type: 'lost', usage, partial}
        const {type, ...event} = next.value
        if (type === 'delta') {
          if (partial) hold(event.text)
          else RUN.event('delta', event.text)
          partial = true
          continue
        }
        write()
        if (type === 'usage') usage = event
        else return {...event, type, usage, partial}
      }
    } catch {
      return {type: signal.aborted ? 'cancelled' : 'lost', usage, partial}
    } finally {
      write()
      // Not awaited: a model that never answers would hold the turn.
      iterator?.return?.().catch(() => {})
    }
  }

  // A row that a step of this run wrote is no source: an outside page can have had the model write it.
  const writtenHere = (view, id, source) => {
    const operation = view.row(TABLES[source.kind], source.id)?.operation
    return !!operation && view.run(id).operations.includes(operation)
  }
  // What an item that was read brings to the addresses that the model did not compose.
  const note = (view, id, into, {kind, author, value, source}) => {
    if (!source || !Object.hasOwn(TABLES, source.kind) || writtenHere(view, id, source)) return
    if (kind !== 'chat') return harvest(value, author, into)
    // A chat's own title and line may repeat what a model answered. What counts is its rows, each with an author, or
    // the text of one entry, under the author of the item, which does not show who drafted the chat.
    if (MODEL_OR_CONNECTION.includes(author?.kind)) return
    if (value?.rows) harvest(value, {kind: 'provider'}, into)
    else if (!view.row('chats', source.id)?.draftedBy) harvest(value?.text, author, into)
  }
  // The words that the owner typed: in this run, and in each earlier request of its chat. Read from the journal, so
  // that no budget of the context leaves one out.
  const ownerWords = (view, id, chatId) => {
    const into = new Set()
    const typed = ref => {
      const stored = ref && view.text(ref)
      return stored?.text != null && stored.author.kind === 'owner' ? stored.text : null
    }
    for (const key of new Set([...(view.chat(chatId)?.runs ?? []), id])) {
      const run = view.run(key)
      if (!run || run.kind !== 'turn' || fromConnection(run.requester)) continue
      const asked = view.operation(run.operation)
      const input = asked?.action === 'luma.ask' ? typed(asked.input) : null
      if (input !== null) harvest(JSON.parse(input).text, null, into)
    }
    for (const steer of view.run(id).steers ?? []) harvest(typed(steer.text), null, into)
    for (const said of view.row('chats', chatId)?.body.rows ?? [])
      harvest(said.text, view.row('chats', chatId).draftedBy ?? said.author, into)
    return into
  }

  async function run(RUN, CALLSPEC) {
    const view = () => RUN.view()
    const opened = view().run(RUN.id)
    // The machine that the input of the run names, or null: with the host of the route it reads what a look-up finds.
    const asked = view().text(view().operation(opened.operation)?.input)
    const target = (asked?.text != null ? JSON.parse(asked.text).machine : null) ?? null

    // The call in hand, whether it stands in the journal, and what of the one before is not written yet.
    let spec = CALLSPEC,
      recorded = true,
      unwritten = null,
      attempt = 1,
      // How many refusals in a row were 'limited' and named no time.
      untimed = 0
    let tainted = false
    const loaded = new Map()
    const offer = CALLSPEC.offer ?? null
    if (offer) loaded.set('automations_run', 'automations.run')
    let reach = opened.restrictedTo
    const owners = !fromConnection(RUN.requester),
      outside = fromOutside(CALLSPEC)
    // The addresses in what this run read, the first call included.
    const found = new Set()
    for (const part of CALLSPEC.parts) {
      if (part.name === 'owner-instructions') harvest(part.text, null, found)
      else if (part.name === 'references') note(view(), RUN.id, found, JSON.parse(part.text))
    }

    const settled = (outcome, {usage, ...fields} = {}) => ({
      type: 'call.settled',
      run: RUN.id,
      call: spec.call,
      outcome,
      kept: false,
      usage: usageOf(usage),
      reply: null,
      partial: false,
      ...fields
    })
    const unmarked = () => (tainted && view().run(RUN.id).learn !== false ? [learnNot(RUN.id)] : [])
    const end = (state, code, {reply = null, changes = []} = {}) => ({
      state,
      code,
      reply,
      entries: [...(unwritten ? [unwritten] : []), ...unmarked()],
      changes
    })

    // Which steers the first call already carries, one part for each.
    const given = new Set()
    const carried = CALLSPEC.parts.filter(part => part.name === 'other' && part.author).map(part => part.text)
    for (const steer of steersFor(view(), RUN.id, given)) {
      const at = carried.indexOf(view().text(steer.text).text)
      if (at < 0) continue
      carried.splice(at, 1)
      given.add(steer.text)
    }

    const stop = new AbortController()
    const abort = () => stop.abort()
    if (RUN.signal.aborted) abort()
    else RUN.signal.addEventListener('abort', abort, {once: true})
    const cut = () => {
      if (recorded && !unwritten) unwritten = settled('cancelled')
      return end('stopped', null)
    }
    // A wait that the signal ends answers null.
    const waited = async wait => {
      try {
        return await wait
      } catch (error) {
        if (stop.signal.aborted) return null
        throw error
      }
    }
    // The next call is made of this one and what came in. It has an ID of its own and is not yet recorded.
    const follow = parts => {
      spec = withParts({...spec, call: newId('call_')}, parts)
      recorded = false
    }

    let release = null
    try {
      release = await waited(limits.turn(opened.chat, stop.signal))
      for (;;) {
        if (stop.signal.aborted) return cut()

        if (!recorded) {
          spec = await RUN.record(
            now => {
              const steers = steersFor(now, RUN.id, given)
              const call = withParts(
                spec,
                steers.map(steer => steerPart(now, steer))
              )
              for (const steer of steers) given.add(steer.text)
              return {entries: [unwritten, ...unmarked(), intended(call, reach, attempt)], changes: [], value: call}
            },
            {flush: true, point: 'handover', claim: false}
          )
          recorded = true
          unwritten = null
          if (stop.signal.aborted) return cut()
        }
        let answer = await ask(RUN, spec, stop.signal)

        let {usage, partial} = answer
        let kept = false
        if (answer.type === 'lost') {
          const reply = models.kept(spec.call)
          if (!reply) {
            unwritten = settled('lost', {usage, partial})
            return end('unknown', 'unknown_outcome')
          }
          answer = reply
          usage ??= reply.usage ?? null
          kept = true
          partial = false
        }
        if (answer.type === 'cancelled') {
          // The port gives no event after a stop, so what it was told may be newer than what was read. It was all spent.
          unwritten = settled('cancelled', {usage: spentBy(spec.call) ?? usage, partial})
          return cut()
        }

        if (answer.type === 'refused') {
          unwritten = settled('refused', {usage, partial})
          const asked = answer.retryAfter
          let wait = Number.isFinite(asked) ? Math.min(Math.max(asked, SHORTEST_WAIT), LONGEST_TIMER) : null
          // A limit that names no time is waited for a few times too: calls run side by side and meet it sooner.
          if (wait === null && answer.code === 'limited') wait = UNTIMED_WAITS[untimed++] ?? null
          if (wait === null || usage) {
            if (answer.code === 'limited') return end('blocked', 'limit_reached')
            // With files in the call, a request that the provider does not take is most often the files.
            const files = !partial && ['too_large', 'invalid_answer'].includes(answer.code)
            const why = files && spec.parts.some(part => part.file) ? 'files_refused' : WHY[answer.code]
            return end('failed', why ?? 'busy')
          }
          RUN.event('progress', {until: clock.now() + wait})
          await clock.sleep(wait, stop.signal)
          attempt++
          follow([])
          continue
        }

        if (!validReply(answer, loaded)) {
          unwritten = settled('invalid', {usage, partial, kept})
          return end('failed', 'busy')
        }
        if (!answer.use.length) {
          const {id, change} = await RUN.text(answer.text, {kind: 'provider', id: spec.route.provider, label: 'none'})
          unwritten = settled('answered', {usage, kept, reply: id})
          return end('done', null, {reply: id, changes: [change]})
        }
        unwritten = settled('answered', {usage, kept})
        attempt = 1
        untimed = 0

        const parts = [],
          tools = [...spec.tools]
        let schemaBytes = 0
        const data = (text, fields) => parts.push({name: 'knowledge', text, trusted: false, ...fields})
        // A use was written against what its own call offered, not against what a look-up beside it brings.
        const offered = new Map(loaded)
        // Text from outside is not the owner's wish: what is asked after it came in waits for a look.
        const review = owners && (outside || tainted) ? {review: true} : {}
        // As with the flag, a use is judged by what stood before its reply: the model had not seen more.
        const before = new Set(found)
        // True where the address of a page read stands nowhere that the model cannot have written it.
        const composed = (action, address) => {
          if (action !== 'web.read' || !review.review || typeof address !== 'string') return false
          const whole = address.normalize('NFC')
          return !before.has(whole) && !ownerWords(view(), RUN.id, opened.chat).has(whole)
        }
        for (const [place, use] of answer.use.entries()) {
          if (stop.signal.aborted) return cut()
          if (use.name === 'look_up') {
            const {kind, query = null, id = null} = use.input
            const answered = context.lookUp(view(), {
              run: RUN.id,
              requester: RUN.requester,
              route: spec.route,
              kind,
              query,
              id,
              target
            })
            if (!answered.ok) data(codes[answered.code].sentence, {kind, author: LUMA})
            else if (answered.schema) {
              const {name, description, inputSchema, actions} = answered.schema
              // The actions of a family share a name. The newest look-up says what that name stands for.
              const tool = {name, description, schema: inputSchema}
              const at = tools.findIndex(held => held.name === name)
              schemaBytes += bytesOf(tool) - (at < 0 ? 0 : bytesOf(tools[at]))
              tools[at < 0 ? tools.length : at] = tool
              loaded.set(name, actions[0])
            } else if (kind === 'tool') data(canonical(answered.summaries), {kind, author: LUMA})
            else {
              tainted ||= foreign(answered.summaries)
              for (const item of answered.summaries) {
                note(view(), RUN.id, found, item)
                reach = narrowed(reach, item)
                data(canonical(item.value), {kind: item.kind, author: item.author, source: item.source})
              }
            }
            continue
          }
          const handOver = use.name === 'hand_over'
          // An offered workflow is started with what the person said, and its result is the answer.
          const chosen = use.name === 'automations_run' && offer?.find(one => one.id === use.input.automation)
          // A step has no key, and validate refuses an input that holds one.
          const {key, separate_from, wait, ...input} = use.input
          const action = handOver ? 'tasks.run' : offered.get(use.name)
          const given = chosen
            ? flowInput(view(), RUN.id, chosen)
            : handOver
              ? {machine: input.machine, provider: input.provider, goal: input.goal}
              : input
          // What went along by itself and is kept from that computer stays here. That is said, and stops nothing.
          const held = action === 'tasks.run' && keptFrom(view(), RUN, CALLSPEC.manifest, given.machine)
          if (held) {
            if (!handOver) {
              data(held, {kind: 'result', author: LUMA})
              continue
            }
            const {id, change} = await RUN.text(held, LUMA)
            return end('done', null, {reply: id, changes: [change]})
          }
          // A task that names no mode takes the person's choice, here so that the gate and its card name it too. Never
          // for a connection or for another account.
          const mode =
            action === 'tasks.run' && given.mode === undefined && owners && RUN.requester.account.standing === 'owner'
              ? runMode(view(), RUN.id, {
                  ...given,
                  otherwise: ownFull(view(), {
                    requester: RUN.requester,
                    runId: RUN.id,
                    machine: given.machine,
                    provider: given.provider
                  })
                })
              : null
          const result = await RUN.step({
            action,
            input: mode ? {...given, mode} : given,
            callId: spec.call,
            place,
            ...review,
            ...(composed(action, input.address) && {review: 'address'})
          })
          tainted ||= foreign(result.data)
          for (const item of result.data) {
            if (action === 'web.read' && item.kind === 'page') {
              // Without the address that was asked for: a page can repeat it.
              const brought = new Set()
              harvest(item.value, item.author, brought)
              brought.delete(String(input.address).normalize('NFC'))
              for (const address of brought) found.add(address)
            } else note(view(), RUN.id, found, item)
          }
          // Nobody knows whether it happened, so no call may build on it. A reconcile takes the turn from here. A use can
          // answer done and leave another step unknown, as a draft does whose commit is lost. The run itself reads
          // running while the turn's own step does.
          if (
            result.state === 'unknown' ||
            view()
              .steps(RUN.id)
              .some(step => step.state === 'unknown')
          )
            return end('unknown', result.problem ?? 'unknown_outcome')
          if (result.state === 'waiting') return end('waiting', null)
          // A machine run is the turn's answer: nothing is called about it.
          if (handOver || chosen)
            return ['done', 'reported'].includes(result.state) ? end('done', null) : end(result.state, result.problem)
          reach = result.data.reduce(narrowed, reach)
          const shown = action === 'connectors.call' ? within(result, spec.route) : asText(result)
          data(canonical({tool: use.name, input}) + '\n' + (result.repeated ? repeatSentence + '\n' : '') + shown, {
            kind: 'result',
            author: LUMA
          })
        }
        const next = {...spec, tools, bytes: {...spec.bytes}}
        if (schemaBytes) next.bytes['tool-schemas'] = (next.bytes['tool-schemas'] ?? 0) + schemaBytes
        spec = next
        follow(parts)
      }
    } catch (error) {
      // A stop, a pause or a failed check stands: RUN wrote nothing and says what the turn ends as.
      if (error?.name === 'Halted' || error?.constructor?.name === 'Halted') return end(error.state, error.code)
      throw error
    } finally {
      RUN.signal.removeEventListener('abort', abort)
      release?.()
    }
  }

  // The sentence for a hand-over that an entry of the Universe, sent along by itself, does not allow, or null. One
  // that the person named keeps its refusal.
  function keptFrom(view, {id: runId, requester}, manifest, machine) {
    const {operation, restrictedTo: run} = view.run(runId)
    const asked = view.operation(operation)
    const named = JSON.parse(view.text(asked.input).text).references ?? []
    // A restriction that came with the chat's history has no entry in this call, and is looked for in what was asked.
    const earlier =
      Array.isArray(run) && !run.includes(machine) ? context.keptEarlier(view, {requester, run: runId, machine}) : []
    for (const {kind, id, restrictedTo} of [...(manifest ?? []), ...earlier]) {
      if (!['universe', 'universe-entry'].includes(kind) || named.some(one => one.id === id)) continue
      const row = view.row('universes', id)
      const whole = kind === 'universe' ? null : view.row('universes', row?.universe)?.restrictedTo
      const only = [restrictedTo, whole].find(list => Array.isArray(list) && !list.includes(machine))
      if (!only) continue
      const name = at => catalogue.machine(at)?.name ?? 'another computer'
      const entry = kind === 'universe' ? 'A standing instruction' : '“' + row.title + '”'
      return `${entry} is kept to ${only.map(name).join(' and ') || 'no computer'}, so this was not handed to ${name(machine)}.`
    }
    return null
  }

  return Object.freeze({first, run, whole})
}
