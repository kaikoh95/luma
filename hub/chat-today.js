// @ts-check
// Today's store gets no row from here.
import {createHash, randomUUID} from 'node:crypto'
import {checkedAttachments} from './agent-tools.js'
import {todayTurn, turnOfRun} from './chat-join.js'
import {createLocal} from './chat-local.js'
import * as marks from './chat-marks.js'
import {inputReferences} from './chat-queue.js'
import {baseId} from './coordinator.js'
import {linkedWork, Problem} from './core.js'
import {codes, fromConnection, personTitle} from './engine-contract.js'
import {canonical, sha} from './engine-identity.js'
import {of as personOf} from './people.js'

const valid = value => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const archiveId = id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)
const iso = at => new Date(at).toISOString()
const hash = text => createHash('sha256').update(text)
// Today's proof of a turn that was retired, over the sender and the turn ID (hub/sessions.js).
const retiredId = (self, turn) => hash('luma.turn.v1:' + self + ':' + turn.toLowerCase()).digest('base64url')
// An ID of the engine in the form that today's clients take for one.
const uuidOf = id => {
  const hex = sha(id).slice(7)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const refusal = () => Object.assign(new Problem(503, 'coordinator_offline'), {code: 'coordinator_offline'})
const notThere = () => new Problem(404, 'Chat turn unavailable.')
const sent = () => new Problem(409, 'This turn was already sent.')
/** @param {string} code */
const sentence = code =>
  Object.hasOwn(codes, code) ? codes[code].sentence.replaceAll('{operation}', 'this request') : 'Task needs attention'
/** @param {string} code */
const refusedBy = code =>
  code === 'coordinator_offline' ? refusal() : code === 'key_reused' ? sent() : new Problem(409, sentence(code))

// The ops of a screen, a browser and a preview go on in today's store.
const SCREEN = new Set([
  'phoneScreen',
  'phoneFrame',
  'phonePreview',
  'requestPhoneScreen',
  'browserSurface',
  'browserPreview',
  'openSite'
])
// The states of a turn of today (OLD) in the words of today's sessions.
const WORDS = {done: 'complete', failed: 'failed', stopped: 'stopped', unknown: 'failed', running: 'running'}
const STEPS = {done: 'done', reported: 'done', running: 'running', waiting: 'running'}
const DELEGATES = {
  running: 'Working',
  waiting: 'Waiting for input',
  failed: 'Needs attention',
  complete: 'Finished',
  stopped: 'Stopped'
}
const ENDED = {done: 'complete', reported: 'complete', stopped: 'stopped'}
const TERMINAL = {complete: 'Agent finished', stopped: 'Agent stopped', failed: 'Agent needs attention'}
// A turn of the portal whose sender an import could not name.
const PORTAL = Symbol('portal')

const system = {kind: 'luma', id: 'none', label: 'none'}
const textChange = (id, text) => {
  const bytes = Buffer.from(text)
  return {table: 'texts', id, value: {id, author: system, text, bytes: bytes.length, sha: sha(bytes)}}
}

function offline() {
  const refused = () => Promise.reject(refusal())
  return Object.freeze({
    /** @param {any} _hub @param {string} _self @param {string} op */
    handles: (_hub, _self, op) => !SCREEN.has(op),
    ask: refused,
    handle: refused,
    list: () => [],
    watch: refused,
    clear: refused,
    forget: refused,
    forgetMember: refused,
    stopMember: refused,
    localChats: () => null,
    gone: () => false
  })
}

/** @param {{host: any}} given */
export function chatToday({host}) {
  if (!host) return offline()
  const {account, workspace} = host.inside
  /** @type {any} */
  const view = host.view
  const {journal} = host.parts
  // As hub/cutover.js makes it for a hub that has no Constellation of its own.
  const constellation = hash(canonical(['luma.constellation.v1', workspace]))
    .digest('hex')
    .slice(0, 32)

  // hub.identity refuses every sender but the owner and members.
  /** @param {any} hub @param {string} self */
  function accountOf(hub, self) {
    const {id} = hub.identity(self)
    return id === 'owner' ? account : id
  }

  // The other one of the linked pair, the app's dashboard and the one bound web workspace, or null.
  /** @param {any} hub @param {string} self */
  function pairOf(hub, self) {
    try {
      if (!linkedWork(hub, self)) return null
      if (self !== baseId) return baseId
      const bound = hub.data.devices.find(
        device =>
          device.accountId === 'owner' && device.platform === 'web' && device.cloudPin && linkedWork(hub, device.id)
      )
      return bound?.id ?? null
    } catch {
      return null
    }
  }

  /** @param {any} hub @param {string} self @param {string} [of] the account, for a device that is gone */
  function caller(hub, self, of = accountOf(hub, self)) {
    const member = of !== account
    // A member has no linked pair: a page of a member is a device of its own here.
    const pair = member ? null : pairOf(hub, self)
    const via = self === baseId ? 'app' : pair ? 'portal' : 'device'
    const platform = via === 'device' ? hub.clipOwner(self)?.platform : null
    const channel = {
      via,
      account: {id: of, standing: member ? 'member' : 'owner'},
      constellation,
      workspace,
      machine: via === 'app' ? host.machine : via === 'portal' ? 'none' : self,
      deviceClass:
        via === 'app'
          ? 'hub'
          : via === 'portal'
            ? 'web'
            : ['ios', 'android'].includes(platform)
              ? 'phone'
              : platform === 'web'
                ? 'browser'
                : 'desktop',
      shares: 0,
      label: null,
      handle: via === 'portal' ? self : null,
      capability: null,
      peer: null,
      insideRun: null,
      proof: null
    }
    const stamped = host.stamp(channel)
    if (!stamped.ok) throw refusedBy(stamped.code)
    return {hub, self, account: of, via, pair, channel, requester: stamped.requester, local: createLocal(hub)}
  }
  /** @typedef {ReturnType<typeof caller>} Who */

  // ---------------------------------------------------------------- the chats and their turns
  /** @param {any} run */
  const turnRow = run => {
    const text = view.text('chatturn_' + run.operation.slice(3))?.text
    return text ? JSON.parse(text) : null
  }
  // Who asked for a run, as today names a sender. null for a schedule and a connection: no client of today is one.
  /** @param {any} run */
  const senderOf = run => {
    const {kind, id} = run.requester
    if (fromConnection(run.requester)) return null
    return turnRow(run)?.self ?? (kind === 'coordinator' ? baseId : kind === 'web' || kind === 'device' ? id : null)
  }
  /** @param {any} run */
  const inputOf = run => {
    const stored = view.text(view.operation(run.operation)?.input)?.text
    return stored ? JSON.parse(stored) : null
  }
  // A run keeps the mark of a pause when it is stopped, or when the answer under way ends it. Both are over.
  /** @param {any} run */
  const isPaused = run =>
    !!run.paused && !run.stop && ['running', 'waiting', 'blocked', 'unavailable'].includes(run.state)
  /** @param {any} run */
  const isCurrent = run => ['running', 'waiting'].includes(run.state) || isPaused(run)
  // Paused and at rest: the sender may take it over with a new turn.
  /** @param {any} run */
  const resumable = run => isPaused(run) && !['running', 'waiting'].includes(run.state)
  /** @param {string | null | undefined} machine */
  const deviceOf = machine => (!machine || machine === host.machine ? baseId : machine)

  /** @param {string} chat */
  const known = chat =>
    Boolean(view.row('chats', chat) || view.chat(chat)?.runs.length || view.text('chatmark_' + chat))
  const chatIds = () => [...new Set([...view.chats().map(chat => chat.id), ...view.rows('chats').map(row => row.id)])]

  // The chat as a client of today may meet it, with every turn and who asked for it. null where it is not there,
  // deleted, gone or of another account than of.
  /** @param {unknown} id @param {string} of */
  function chatOf(id, of) {
    if (typeof id !== 'string') return null
    const held = view.chat(id)
    if (!held) return null
    const row = view.row('chats', id),
      mark = marks.readMark(view, id)
    if (marks.hidden(mark, row)) return null
    const all = held.runs.map(run => view.run(run))
    if ((row?.account ?? all[0]?.account) !== of || (of === account && row?.author.kind === 'member')) return null
    const runs = all.filter(run => run.account === of)
    const olds = (row?.body.turns ?? []).map(old => ({
      chat: id,
      id: old.turn,
      old,
      run: null,
      self: old.self ?? (old.source === 'portal' ? PORTAL : baseId),
      main: old.parent === null
    }))
    const made = runs.map(run => ({
      chat: id,
      id: todayTurn(view, run),
      old: null,
      run,
      self: senderOf(run),
      main: run.kind === 'turn'
    }))
    return {id, mark, turns: [...olds, ...made]}
  }
  /** @typedef {NonNullable<ReturnType<typeof chatOf>>['turns'][number]} Turn */

  /** @param {Who} who @param {Turn} turn */
  const isOwn = (who, turn) => turn.self === who.self || (turn.self === PORTAL && who.via === 'portal')
  // REACH: what this sender asked for, and for the linked pair what the other one asked for.
  /** @param {Who} who @param {Turn} turn */
  const reaches = (who, turn) => isOwn(who, turn) || (who.pair !== null && [who.pair, PORTAL].includes(turn.self))
  // A chat that is held back on this machine is not there for a requester that reads from elsewhere.
  /** @param {Who} who @param {string} chat */
  const heldBack = (who, chat) => who.local.has(chat) && who.local.away(who.requester)
  /** @param {Who} who @param {unknown} id */
  const seen = (who, id) => {
    const chat = chatOf(id, who.account)
    return chat && !heldBack(who, chat.id) ? chat : null
  }
  // The newest turn of the conversation, which a new one follows.
  /** @param {{turns: Turn[]}} chat */
  const newest = chat => chat.turns.findLast(turn => turn.main) ?? null

  /** @param {Who} who @param {unknown} chatId @param {string} [turnId] */
  function turnFor(who, chatId, turnId) {
    const chat = seen(who, chatId)
    if (!chat) return null
    const mine = chat.turns.filter(turn => reaches(who, turn))
    return (turnId === undefined ? mine.findLast(turn => turn.main) : mine.find(turn => turn.id === turnId)) ?? null
  }
  // A chat that this sender may archive or delete: every turn of it is within its reach.
  /** @param {Who} who @param {unknown} id */
  function whole(who, id) {
    const chat = seen(who, id)
    return chat?.turns.length && chat.turns.every(turn => reaches(who, turn)) ? chat : null
  }

  // The turn whose step made a job of a phone, and who asked for it. null where nobody may watch the phone for it:
  // a turn of a member, a schedule or a connection, one that is stopped, and a chat that is gone or held back.
  /** @param {any} hub @param {string} operation */
  function phoneTurn(hub, operation) {
    const run = view.run(view.operation(operation)?.run)
    let root = run
    while (root?.parent) root = view.run(root.parent)
    if (!run || root?.kind !== 'turn' || !['turn', 'child'].includes(run.kind)) return null
    if (run.account !== account || run.automation || run.paused || turnOfRun(view, run).state === 'stopped') return null
    const self = senderOf(root)
    if (!self) return null
    try {
      const who = caller(hub, self)
      if (!seen(who, root.chat) || !seen(who, run.chat)) return null
    } catch {
      return null
    }
    return {self, chatId: run.chat, turnId: todayTurn(view, run), rootChatId: root.chat}
  }

  /** @param {Who} who @param {(view: any) => any} change */
  async function write(who, change) {
    const done = await journal.transact(
      at => {
        const open = host.stamp(who.channel)
        if (!open.ok) return {value: open}
        const found = change(at)
        return found.ok ? {changes: found.changes, value: {ok: true, value: found.value}} : {value: found}
      },
      {flush: true, lane: 'owner'}
    )
    if (!done.ok && done.code === 'coordinator_offline') throw refusal()
    return done
  }

  // ---------------------------------------------------------------- a turn in today's form
  /** @param {any} run */
  const newestEntry = run => journal.after(run.id, 0).at(-1) ?? null

  // A device answers only for a turn that it asked for itself.
  /** @param {Who} who @param {any} run @param {any} card */
  const answerable = (who, run, card) =>
    ['press', 'answer'].includes(card.control) && (who.via !== 'device' || senderOf(run) === who.self)
  /** @param {any} card */
  function cardOf(card, full = false) {
    const kind = card.control === 'answer' ? 'question' : 'approval'
    if (!full) return {id: uuidOf(card.id), kind}
    const shown = JSON.parse(view.text(card.card)?.text ?? '{}')
    return {id: uuidOf(card.id), kind, message: (kind === 'question' ? shown.text : null) ?? shown.title ?? personTitle}
  }

  /** @param {any} run */
  function delegatesOf(run) {
    return run.children
      .map(id => view.run(id))
      .filter(child => child?.kind === 'child')
      .map(child => {
        const state = isPaused(child) ? 'stopped' : (WORDS[turnOfRun(view, child).state] ?? 'waiting')
        return {
          chatId: child.chat,
          turnId: todayTurn(view, child),
          target: deviceOf(inputOf(child)?.machine),
          state,
          detail: DELEGATES[state],
          ...(state === 'waiting' ? {needsInput: true} : {})
        }
      })
  }

  // The session of a turn, with the OLD form that it was made from. compact is the short form of a long list, and
  // exact is the answer to a question about this very turn, which shows its card whole.
  /** @param {Who} who @param {Turn} turn @returns {{session: any, old: any}} */
  function shown(who, turn, {compact = false, exact = false} = {}) {
    const {hub} = who,
      said = hub.sessions.sentences,
      {run} = turn
    const old = turn.old ?? turnOfRun(view, run)
    const card = run ? view.waiting({run: run.id}).find(open => answerable(who, run, open)) : null
    const paused = !!run && isPaused(run)
    const resume = !!run && resumable(run)
    // Today a turn that waits for its own person is at work, and says that it waits.
    const state = paused ? 'stopped' : old.state === 'waiting' ? (card ? 'running' : 'waiting') : WORDS[old.state]
    const detail = paused
      ? said.paused
      : old.state === 'waiting' || card
        ? 'Waiting for your input'
        : state === 'running'
          ? 'Working on your request'
          : state === 'stopped'
            ? said.stopped
            : state === 'complete'
              ? 'Finished'
              : old.detail || 'Task needs attention'
    const last = run ? newestEntry(run) : null
    let agent
    if (run) {
      const steps = view.steps(run.id).map(step => ({
        title: step.action === 'person.step' ? personTitle : step.title,
        detail: '',
        state: STEPS[step.state] ?? 'failed',
        ...(step.machine ? {target: deviceOf(step.machine)} : {})
      }))
      const {provider, ...settings} = old.execution ?? {}
      agent = {
        ...(provider ? {provider} : {}),
        modelLed: true,
        host: baseId,
        autoSteps: false,
        rounds: old.usage?.calls ?? 0,
        ...(old.usage ? {usage: old.usage} : {}),
        ...(Object.keys(settings).length ? {execution: settings} : {}),
        ...(card ? {handoff: cardOf(card, exact)} : {}),
        live: true,
        serial: last?.seq ?? 0,
        stepCount: steps.length,
        startedAt: iso(run.at),
        ...(paused ? {paused: true} : {}),
        ...(run.state === 'running' && !paused ? {canPause: true} : {}),
        resume,
        // Android and iOS continue only with the original task in hand, and take 2000 characters of it.
        ...(resume && exact ? {goal: inputOf(run).text.slice(0, 2000).toWellFormed()} : {}),
        files: [],
        steps: compact ? steps.slice(-1) : steps
      }
    }
    const session = {
      chatId: turn.chat,
      turnId: turn.id,
      state,
      target: run ? deviceOf(inputOf(run)?.machine) : deviceOf(old.machine),
      ...(run && run.parent === null ? {luma: true, delegates: delegatesOf(run)} : {}),
      ...(old.parent ? {parentChatId: old.parent.chat, parentTurnId: old.parent.turn} : {}),
      ...(agent ? {hadAgent: true, agent} : old.usage ? {usage: old.usage} : {}),
      updatedAt: iso(last?.at ?? old.at),
      detail: String(detail).slice(0, 140)
    }
    return {session, old}
  }

  // summary and status take a row of today's store: an imported turn that kept its row is answered by them.
  /** @param {Who} who @param {Turn} turn @param {boolean} compact */
  const sessionOf = (who, turn, compact) =>
    turn.old?.was ? who.hub.sessions.summary(turn.old.was, compact) : shown(who, turn, {compact}).session

  /** @param {Who} who @param {Turn} turn @param {boolean} exact */
  function statusOf(who, turn, exact) {
    if (turn.old?.was) return who.hub.sessions.status(turn.old.was)
    const {session, old} = shown(who, turn, {exact})
    if (session.state === 'running') return {session}
    const reply = session.state === 'stopped' ? session.detail : old.answer?.text.slice(0, 10000) || session.detail
    return {session, result: {reply, job: null}}
  }

  // ---------------------------------------------------------------- the controls
  /** @param {Who} who @param {any} run @param {AbortSignal} [signal] */
  async function stop(who, run, signal) {
    if (!isCurrent(run)) return
    const call = {channel: who.channel, requester: who.requester, input: {operation: run.operation}, signal}
    // One that only waits is withdrawn, as luma_stop does. A provider that is at work is stopped.
    const waits = run.state === 'waiting' && run.launches.every(key => view.launch(key)?.settled)
    let result = await host.contract[waits ? 'withdraw' : 'stop'](call)
    if (result.problem && waits) result = await host.contract.stop(call)
    if (result.problem === 'coordinator_offline') throw refusal()
    // The engine stops the work after its answer. Today's client reads the end from this answer, so it is waited for.
    const held = AbortSignal.timeout(5000)
    const until = signal ? AbortSignal.any([signal, held]) : held
    while (!until.aborted && view.run(run.id).state === 'running') await journal.changed(run.id, until).catch(() => {})
  }

  /** @param {Who} who @param {Turn} turn @param {any} data */
  async function respond(who, turn, data) {
    const {handoffId, decision, answer} = data,
      {run} = turn
    const card = run && view.waiting({run: run.id}).find(open => uuidOf(open.id) === handoffId)
    if (!card) throw new Problem(409, sentence('card_changed'))
    // Any other card is answered on the computer.
    if (!answerable(who, run, card)) throw new Problem(409, sentence('needs_person'))
    const own = card.control === 'answer' ? 'answer' : 'approve'
    const worded = decision === 'answer' ? typeof answer === 'string' && !!answer.trim() : answer === undefined
    if (!(decision === 'decline' || decision === own) || !worded)
      throw new Problem(400, who.hub.sessions.sentences.control)
    const files = JSON.parse(view.text(card.card)?.text ?? '{}').files ?? []
    const result = await host.contract.answer({
      channel: who.channel,
      requester: who.requester,
      input: {
        handoff: card.id,
        digest: card.digest,
        decision,
        choice: null,
        text: decision === 'answer' ? answer.trim() : null,
        shown: files.map(file => file.sha)
      },
      // The answer is recorded, and today's client does not wait for what follows it.
      signal: AbortSignal.abort()
    })
    if (result.problem) throw refusedBy(result.problem)
    return {ok: true}
  }

  /** @param {Who} who @param {any} data */
  async function archive(who, data) {
    const {chatId, archived} = data
    if (!(archiveId(chatId) && typeof archived === 'boolean' && Object.keys(data).length === 3))
      throw new Problem(400, 'Choose a chat session.')
    const chat = whole(who, chatId)
    if (chat && chat.mark.archived !== archived)
      await write(who, at => (whole(who, chatId) ? marks.archive(at, {chat: chatId, archived}) : {ok: false}))
    const archivedChatIds = chatIds().filter(id => whole(who, id)?.mark.archived)
    return {ok: true, archivedChatIds}
  }

  /** @param {Who} who @param {string} chatId */
  async function forgetChat(who, chatId) {
    if (!whole(who, chatId)) return {ok: true}
    const done = await write(who, at =>
      whole(who, chatId) ? marks.remove(at, {chat: chatId, now: Date.now()}) : {ok: false}
    )
    if (done.code === 'busy') throw new Problem(409, who.hub.sessions.sentences.forget)
    return {ok: true}
  }

  // The turns of the other one of the linked pair, newest first, a page at a time.
  /** @param {Who} who @param {any} data */
  function history(who, {revision, offset, ...rest}) {
    if (who.pair === null) throw new Problem(403, 'Linked history is unavailable.')
    if (!(Object.keys(rest).length === 1 && Number.isSafeInteger(offset) && offset >= 0))
      throw new Problem(400, 'Choose a history page.')
    const rows = []
    for (const id of chatIds()) {
      const chat = seen(who, id)
      for (const turn of chat?.turns ?? []) {
        if (!turn.main || isOwn(who, turn) || !reaches(who, turn)) continue
        const {session, old} = shown(who, turn)
        const {chatId, turnId, state, target, updatedAt} = session
        const reply =
          state === 'running'
            ? ''
            : state === 'waiting'
              ? 'Waiting for input.'
              : statusOf(who, turn, false).result.reply
        rows.push({chatId, turnId, text: old.ask?.text ?? '', reply, state, updatedAt, target, luma: true})
      }
    }
    rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    const end = offset + 24
    return {revision, rows: rows.slice(offset, end), ...(end < rows.length ? {next: end} : {})}
  }

  // ---------------------------------------------------------------- the ADAPTER
  /** @param {any} _hub @param {string} _self @param {string} op */
  function handles(_hub, _self, op) {
    return !SCREEN.has(op)
  }

  /** @param {any} hub @param {string} self @param {any} input @param {AbortSignal} [signal] */
  async function ask(hub, self, input, signal) {
    const {chatId, background, steer, previousTurnId, resumeTurnId, text, luma = false} = input
    const turnId = input.turnId ?? randomUUID(),
      target = input.target ?? (luma ? baseId : self)
    const said = hub.sessions.sentences
    const mode = value => value === undefined || typeof value === 'boolean'
    if (!mode(background) || !mode(steer)) throw new Problem(400, 'Choose a valid turn mode.')
    if (input.attachments !== undefined && !(luma === true && !resumeTurnId))
      throw new Problem(400, 'Add files in a new Luma turn.')
    const attachments = input.attachments === undefined ? [] : checkedAttachments(input.attachments)
    if (!(valid(chatId) && valid(turnId) && typeof text === 'string' && text.trim() && text.isWellFormed()))
      throw new Problem(400, said.request)
    hub.maintain()
    const who = caller(hub, self)
    if (who.account !== account) {
      const held = personOf(hub, who.account)
      if (!held.legacy && !held.machines.size)
        throw new Problem(409, 'No machine is shared with you, so there is no AI to answer.')
    }
    const answered = turn => {
      const {session, result} = statusOf(who, turn, true)
      return result ? {...result, session} : {session, background: true}
    }

    // The same turn again is the same run. The journal keeps no key, so the operation names it.
    const action = host.parts.registry.actions.find(row => row.id === 'luma.ask')
    const identified = host.parts.operations.identify({
      action,
      input: {},
      target: null,
      key: turnId,
      fresh: null,
      origin: ['client', who.account, workspace, turnId]
    })
    if (!identified.ok) throw new Problem(400, said.request)
    const {operation} = identified
    // A deleted chat never comes back, by a turn that was sent before either.
    const deleted = chat => !!marks.readMark(view, chat).deleted
    const before = view.operation(operation)
    if (deleted(chatId) || (before?.chat && deleted(before.chat))) throw new Problem(409, said.retired)
    if (before) {
      const run = view.run(before.run)
      const turn = run && seen(who, run.chat)?.turns.find(found => found.run?.id === run.id)
      if (!turn || run.chat !== chatId || !isOwn(who, turn) || inputOf(run)?.text !== text) throw sent()
      return answered(turn)
    }

    // The app showed who would read the request, so one shown under other settings is not sent.
    if (input.agentRevision !== undefined && input.agentRevision !== hub.agentState(self)?.runRevision)
      throw new Problem(409, 'The machine or provider changed. Review your selection and try again.')
    // A turn that was retired is not taken again, however old its pair is.
    const pairs = JSON.parse(view.text('chatretired')?.text ?? '{"pairs":[]}').pairs
    const proofs = [self, who.pair].filter(Boolean).map(sender => retiredId(sender, turnId))
    if (pairs.some(([id]) => proofs.includes(id))) throw new Problem(409, said.retired)
    const chat = seen(who, chatId)
    if (!chat && (known(chatId) || heldBack(who, chatId))) throw notThere()
    const prior = chat && newest(chat)
    if (prior && !reaches(who, prior)) throw notThere()
    const current = !!prior?.run && isCurrent(prior.run)
    const paused = !!prior?.run && resumable(prior.run)
    // Continue of an app is a new turn that takes the place of the paused one.
    if (resumeTurnId !== undefined && !(paused && resumeTurnId === prior.id)) throw new Problem(409, said.resume)
    if (steer === true) {
      if (!(prior && previousTurnId === prior.id && current)) throw new Problem(409, said.steer)
    } else if (current && !paused) throw new Problem(409, said.busy)
    // The apps show a paused task as stopped, so a plain new message ends it too.
    if (current) await stop(who, prior.run, signal)

    if (self === baseId && who.local.signedOut()) who.local.add(chatId)

    // Attachments are files of the chat, and the row that keeps the turn ID is written before the start.
    const items = attachments.map(({name, text: content}) => ({
      id:
        'file_' +
        hash(canonical([chatId, turnId, name]))
          .digest('base64url')
          .slice(0, 32),
      name,
      text: content
    }))
    const written = await write(who, at => {
      const filed = items.length
        ? marks.files(at, {chat: chatId, items, now: Date.now(), requester: who.requester})
        : {ok: true, changes: [], value: {references: []}}
      if (!filed.ok) return filed
      const id = 'chatturn_' + operation.slice(3)
      const kept = at.text(id) ? [] : [textChange(id, canonical({v: 1, turn: turnId, self}))]
      return {ok: true, changes: [...filed.changes, ...kept], value: filed.value}
    })
    if (!written.ok) throw written.code === 'not_found' ? new Problem(409, said.retired) : refusedBy(written.code)

    const words = {
      text,
      references: inputReferences(view, written.value.references),
      chat: chatId,
      // A member's turn names only a machine that is ticked for them, never their own phone.
      ...(target === baseId || (who.account !== account && !personOf(hub, who.account).machines.has(target))
        ? {}
        : {machine: target}),
      answer_only: false,
      local_only: false
    }
    const result = await host.contract.start({
      channel: who.channel,
      requester: who.requester,
      input: {
        action: 'luma.ask',
        input: words,
        key: turnId,
        separateFrom: null,
        wait: background ? 0 : 25,
        base: null,
        deadline: null,
        minted: false,
        review: false,
        tell: 'chat'
      },
      signal
    })
    const turn = result.ids.run && turnFor(who, chatId, turnId)
    if (!turn) throw refusedBy(result.problem ?? 'busy')
    return answered(turn)
  }

  /** @param {any} hub @param {string} self @param {any} data @param {AbortSignal} [signal] */
  async function handle(hub, self, data, signal) {
    const {op, chatId, turnId} = data
    if (op === 'watch') return watch(hub, self, data, signal)
    hub.maintain()
    const who = caller(hub, self),
      said = hub.sessions.sentences
    if (op === 'history') return history(who, data)
    if (op === 'archive') return archive(who, data)
    if (!((valid(chatId) || (op === 'forget' && archiveId(chatId))) && (turnId === undefined || valid(turnId))))
      throw new Problem(400, 'Choose a chat session.')
    if (op === 'forget') return forgetChat(who, chatId)
    const turn = turnFor(who, chatId, turnId)
    if (!turn) throw notThere()
    const exact = turnId === turn.id
    if (data.linked !== undefined) {
      // The linked pair looks at and steers the other one's turn.
      if (!(data.linked === true && exact && ['status', 'stop', 'respond'].includes(op)))
        throw new Problem(400, said.control)
      if (op === 'status') {
        const {session} = shown(who, turn, {exact})
        return {session: {...session, linked: true, linkedControl: true}}
      }
      if (op === 'stop') {
        if (turn.run) await stop(who, turn.run, signal)
        return {ok: true}
      }
    }
    // An engine turn has no action of a device to take over: it is answered on the computer.
    if (op === 'takeover') throw new Problem(409, sentence('needs_person'))
    if (op === 'respond') {
      if (!(exact && valid(data.handoffId))) throw new Problem(400, said.control)
      const {linked, ...response} = data
      return respond(who, turn, response)
    }
    if (!(op === 'status' || ((op === 'stop' || op === 'pause') && exact))) throw new Problem(400, said.control)
    if (op === 'pause' && !turn.run?.paused) {
      const call = {channel: who.channel, requester: who.requester, input: {operation: turn.run?.operation}, signal}
      const result = turn.run?.state === 'running' ? await host.contract.pause(call) : {problem: 'busy'}
      if (result.problem) throw result.problem === 'coordinator_offline' ? refusal() : new Problem(409, said.pause)
    }
    if (op === 'stop' && turn.run) await stop(who, turn.run, signal)
    return statusOf(who, turnFor(who, chatId, turn.id) ?? turn, exact)
  }

  /** @param {any} hub @param {string} self */
  function list(hub, self) {
    const who = caller(hub, self)
    const turns = chatIds()
      .map(id => seen(who, id)?.turns.findLast(turn => turn.main && isOwn(who, turn)))
      .filter(turn => !!turn)
      .map(turn => ({turn, at: turn.run?.at ?? turn.old.at}))
      .sort((a, b) => b.at - a.at)
    return turns.map(({turn}, index) => sessionOf(who, turn, index >= 12 && !(turn.run && isCurrent(turn.run))))
  }

  // The feed of today, made of the entries of the run. It holds labels of the coordinator alone: no text of a
  // person, a model or a machine, and so not the answer.
  /** @param {any} run */
  function feed(run) {
    const events = [],
      titles = new Map()
    const emit = (seq, kind, text, state, machine) =>
      events.push({seq, kind, text, state, ...(machine ? {target: deviceOf(machine)} : {})})
    for (const entry of journal.after(run.id, 0)) {
      const {seq, type} = entry
      if (type === 'step.opened') {
        const title = entry.action === 'person.step' ? personTitle : entry.title
        titles.set(entry.index, {title, machine: entry.machine})
        emit(seq, 'tool', title + ' started', 'running', entry.machine)
      } else if (type === 'handoff.raised') emit(seq, 'progress', 'Waiting for your input', 'waiting')
      else if (type === 'handoff.answered' || type === 'handoff.closed')
        emit(seq, 'progress', 'Review closed', 'running')
      else if (type === 'state' && entry.of !== 'run') {
        const step = titles.get(entry.of)
        if (!step || ['running', 'waiting'].includes(entry.to)) continue
        const done = STEPS[entry.to] === 'done'
        emit(seq, 'tool', step.title + (done ? ' completed' : ' stopped'), done ? 'complete' : 'failed', step.machine)
      } else if (type === 'state' && !['running', 'waiting'].includes(entry.to)) {
        const paused = entry.to === 'blocked' && !entry.reason
        const state = paused ? 'stopped' : (ENDED[entry.to] ?? 'failed')
        emit(seq, 'terminal', paused ? 'Agent paused' : TERMINAL[state], state)
      }
    }
    return events
  }

  /** @param {any} hub @param {string} self @param {any} data @param {AbortSignal} [signal] */
  async function watch(hub, self, data, signal) {
    const {chatId, turnId, after} = data
    if (!(valid(chatId) && valid(turnId) && Number.isSafeInteger(after) && after >= 0))
      throw new Problem(400, hub.sessions.sentences.watch)
    hub.maintain()
    const who = caller(hub, self)
    const read = () => {
      const turn = turnFor(who, chatId, turnId)
      if (!turn?.run) throw new Problem(404, 'Agent turn unavailable.')
      return {turn, session: shown(who, turn).session}
    }
    let found = read()
    if (found.session.state === 'running' && found.session.agent.serial === after) {
      // Held as today, until the run moves or nine seconds have passed.
      const held = AbortSignal.timeout(9000)
      await journal.changed(found.turn.run.id, signal ? AbortSignal.any([signal, held]) : held).catch(() => {})
      if (signal?.aborted) throw new Problem(409, 'Progress stream closed.')
      found = read()
    }
    const {session, turn} = found
    const events = feed(turn.run)
      .filter(event => event.seq > after)
      .slice(-32)
    return {session, events, cursor: session.agent.serial, ended: session.state !== 'running'}
  }

  // 'Clear local history': each chat whose turns were all asked for by this sender. One with something running,
  // waiting or open stays, by the rule of the removal itself, and so does one with turns of another surface.
  /** @param {any} hub @param {string} self */
  async function clear(hub, self) {
    const who = caller(hub, self)
    const all = id => {
      const chat = chatOf(id, who.account)
      return !!chat?.turns.length && chat.turns.every(turn => isOwn(who, turn))
    }
    for (const id of chatIds().filter(all))
      await write(who, at => (all(id) ? marks.remove(at, {chat: id, now: Date.now()}) : {ok: false}))
  }

  // The removal of a device: what it still runs is stopped, and each chat whose turns were all its own is kept and
  // seen by nobody. Its old ID reaches nothing. The hub has let the device go by now, so each chat says whose it is.
  /** @param {any} hub @param {string} self */
  async function forget(hub, self) {
    const app = caller(hub, baseId)
    for (const id of chatIds()) {
      const of = view.row('chats', id)?.account ?? view.run(view.chat(id)?.runs[0])?.account
      const chat = of ? chatOf(id, of) : null,
        own = chat?.turns.filter(turn => turn.self === self) ?? []
      if (!chat || !own.length) continue
      const asker = of === account ? app : caller(hub, self, of)
      for (const {run} of own) if (run && isCurrent(run)) await stop(asker, run)
      if (own.length !== chat.turns.length) continue
      await write(app, at => {
        const mark = marks.readMark(at, id)
        if (mark.deleted || mark.gone) return {ok: true, changes: []}
        const gone = {device: self, at: Date.now()}
        return {ok: true, changes: [textChange('chatmark_' + id, canonical({...mark, gone}))]}
      })
    }
  }

  // Running work is stopped first, hidden chats are emptied too, and the owner is told of a chat that cannot be emptied.
  /** @param {any} hub @param {string} member */
  async function forgetMember(hub, member) {
    if (typeof member !== 'string' || !member || member === account || member === 'owner')
      throw new Problem(400, 'Unknown account action.')
    const theirs = caller(hub, baseId, member)
    for (const id of chatIds()) {
      if ((view.row('chats', id)?.account ?? view.run(view.chat(id)?.runs[0])?.account) !== member) continue
      for (const run of (view.chat(id)?.runs ?? []).map(run => view.run(run))) await stop(theirs, run)
      const done = await write(theirs, at => {
        const mark = marks.readMark(at, id)
        if (mark.deleted || at.row('chats', id)?.status === 'deleted') return {ok: true, changes: []}
        return marks.remove(at, {chat: id, now: Date.now(), gone: true})
      })
      if (!done.ok) throw refusedBy(done.code)
    }
  }

  // What a member has under way is stopped, and their chats are kept.
  /** @param {any} hub @param {string} member */
  async function stopMember(hub, member) {
    const theirs = caller(hub, baseId, member)
    for (const id of chatIds()) {
      if ((view.row('chats', id)?.account ?? view.run(view.chat(id)?.runs[0])?.account) !== member) continue
      for (const run of (view.chat(id)?.runs ?? []).map(run => view.run(run))) await stop(theirs, run)
    }
  }

  // The chats with a turn that the app's dashboard asked for and no goal, schedule, workflow or parent behind it.
  function localChats() {
    try {
      const chats = []
      for (const id of chatIds()) {
        const turns = (chatOf(id, account)?.turns ?? []).filter(({self, main, run, old}) => {
          if (self !== baseId || !main) return false
          if (run) return run.about === null && view.operation(run.operation)?.action === 'luma.ask'
          const was = old.was ?? {}
          return !was.parentChatId && !was.scheduleId && !was.agentGoalId && !was.goalId
        })
        if (turns.length)
          chats.push({chatId: id, turns: turns.map(({id: turn, run, old}) => [turn, (run ?? old).state])})
      }
      return chats
    } catch {
      return null
    }
  }

  /** @param {string} chat */
  function gone(chat) {
    try {
      const mark = marks.readMark(view, chat)
      return Boolean(mark.deleted || mark.gone)
    } catch {
      return false
    }
  }

  return Object.freeze({
    handles,
    ask,
    handle,
    list,
    watch,
    clear,
    forget,
    forgetMember,
    stopMember,
    localChats,
    gone,
    phoneTurn
  })
}
