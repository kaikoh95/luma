// Contract C: the one contract that every door calls. describe and inspect are reads and are answered here. The
// other eight go to the engine. It knows nothing of the protocol that a door speaks.
import {actorKey, codes, doors, entries, fromConnection, limits, refusal, result, resultOf} from './engine-contract.js'
import {keyed, operationId} from './engine-identity.js'
import {isThere} from './universe-home.js'

const LUMA = {kind: 'luma', id: 'none', label: 'none'},
  PROVIDER = {kind: 'provider', id: 'none', label: 'none'}
const MOST = limits.waitMs.most / 1000,
  USUAL = limits.waitMs.usual / 1000
const OWNER_SURFACES = ['app', 'portal'],
  CLIENTS = ['coordinator', 'web', 'device']
const OWNER_OPENERS = ['coordinator', 'web']

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isWait = value => Number.isInteger(value) && value >= 0
const item = (kind, author, at, value, source = null) => ({
  kind,
  author,
  at,
  value,
  source,
  restrictedTo: 'none',
  partial: false,
  omitted: 0,
  sources: []
})
const answer = parts =>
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
    data: [],
    ...parts
  })

// A thrown error is a fault of Luma. Only its code is logged, and the caller gets a result all the same.
const guard = (parts, fn) => async call => {
  try {
    return await fn(call)
  } catch {
    log(parts)
    const {who, sentence, retry} = codes.busy
    return answer({state: 'failed', problem: 'busy', next: {who, say: sentence, retry, ids: []}, error: true})
  }
}
function log(parts) {
  // A log that fails too must not turn the answer into a thrown error.
  try {
    parts.activity.log('busy', [])
  } catch {}
}

// The size of data as asText writes it, which is what limits.page counts.
const measured = value => JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, '\\u0000').length
const textIn = value => (typeof value === 'string' ? value : typeof value?.text === 'string' ? value.text : null)

// One event that alone is longer than a page: its text is cut until it fits.
function cutEvent(made) {
  const inner = made.value.value,
    text = textIn(inner)
  if (text === null) return made
  const cut = keep => {
    // A cut never leaves half of a surrogate pair.
    const kept = text.slice(0, keep).replace(/[\ud800-\udbff]$/, '')
    const value = typeof inner === 'string' ? kept : {...inner, text: kept}
    return {...made, value: {...made.value, value}, partial: true, omitted: text.length - kept.length}
  }
  let low = 0,
    high = text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (measured([cut(middle)]) <= limits.page) low = middle
    else high = middle - 1
  }
  return cut(low)
}

// EVENTS. One ordered stream for each run, made from its journal entries. No other entry shows.
const TYPES = new Set([
  'accepted',
  'queued',
  'progress',
  'delta',
  'handoff',
  'result',
  'usage',
  'state',
  'author-text',
  'excerpt-dropped',
  'learn'
])
const OWNERS_ONLY = new Set(['excerpt-dropped', 'learn'])
const OF_EXECUTOR = {prompt: 'handoff', report: 'result', stopped: 'state'}
const OF_PROVIDER = new Set(['delta', 'progress', 'result'])

function resultEvent(view, receipt, report) {
  const {evidence, action} = receipt
  const ref = report ?? (evidence && (evidence.kind === 'report' || action === 'luma.ask') ? evidence.ref : null)
  return {type: 'result', value: {receipt: receipt.id, text: ref ? (view.text(ref)?.text ?? null) : null}}
}
function eventOf(view, entry) {
  switch (entry.type) {
    case 'run.opened':
      return {type: 'accepted', value: {operation: entry.operation}}
    case 'state':
      return {type: 'state', value: {of: entry.of, from: entry.from, to: entry.to, reason: entry.reason}}
    // So that a page learns of a step that runs.
    case 'step.opened':
      return {type: 'state', value: {of: entry.index, from: null, to: 'running', reason: null}}
    case 'handoff.raised':
      return {type: 'handoff', value: {handoff: entry.handoff, class: entry.class}}
    case 'call.settled':
      return {type: 'usage', value: entry.usage}
    case 'effect.settled':
    case 'read':
      return resultEvent(view, entry.receipt, null)
    case 'launch.settled':
      return resultEvent(view, entry.receipt, entry.report)
    case 'event': {
      const type = OF_EXECUTOR[entry.name] ?? entry.name
      return TYPES.has(type) ? {type, value: entry.value} : null
    }
    default:
      return null
  }
}

export function createContract({engine, parts, ports}) {
  const {journal} = parts
  const now = () => ports.clock.now()

  const refOf = r => ({
    kind: r.kind,
    id: r.id,
    account: r.account.id,
    machine: r.machine,
    grant: r.grant,
    origin: r.origin
  })
  // The head of an entry: that of its operation where it names one, else the one who called (Contract J).
  function head(view, requester, operation = null) {
    const op = operation ? view.operation(operation) : null
    return {
      epoch: ports.authority.epoch(),
      workspace: op?.workspace ?? requester.workspace,
      account: op?.account ?? requester.account.id,
      requester: op?.requester ?? refOf(requester),
      run: op?.run ?? null,
      step: op?.step ?? null,
      operation: op ? operation : null
    }
  }
  // THE JOURNAL LANE of Contract L: 'owner' for the coordinator's app, the owner's portal and the runs that they
  // opened, else 'usual'. A bridge's requester is of kind run, so who opened its run is read from the view.
  const openedByOwner = requester => {
    const opener = journal.view.run(requester.id)?.requester
    return requester.account.standing === 'owner' && OWNER_OPENERS.includes(opener?.kind) && opener.origin === 'none'
  }
  const laneOf = requester =>
    (requester.kind === 'run' ? openedByOwner(requester) : parts.access.may(requester, 'configure')) ? 'owner' : 'usual'
  const append = (requester, operation, make) =>
    journal.transact(view => ({entries: make(view).map(entry => ({...head(view, requester, operation), ...entry}))}), {
      lane: laneOf(requester)
    })

  const fieldRefusal = (code, at) => refusal(code, {data: at ? [item('field', LUMA, now(), at)] : []})

  // Contract W, THE ENTRIES THAT START NOTHING. Of a refusal the activity row is appended and nothing else.
  async function judge({channel, requester}, entry, operation, point = channel.via === 'bridge' ? 'arrive' : 'admit') {
    const checked = await journal.transact(
      view => {
        const value = parts.gate.check(view, {
          point,
          channel: point === 'held' ? null : channel,
          requester,
          entry,
          action: null,
          input: null,
          key: null,
          fresh: null,
          separateFrom: null,
          chat: null,
          base: null,
          deadline: null,
          minted: false,
          review: false,
          run: channel.via === 'bridge' ? requester.id : null,
          origin: null,
          operation,
          handoff: null,
          admission: null,
          ask: null
        })
        const rows = value.ok ? [] : value.entries.filter(made => made.type === 'activity')
        return {entries: rows.map(made => ({...head(view, requester), ...made})), value}
      },
      {lane: laneOf(requester)}
    )
    if (checked.ok) return {checked}
    return {
      refused: checked.at
        ? fieldRefusal(checked.code, checked.at)
        : refusal(checked.code, {data: checked.candidates ?? []})
    }
  }

  // A refusal that this file finds itself, after the gate let the caller through.
  async function refuse({channel, requester}, code, at = null) {
    const connection = requester.origin === 'none' ? 'none' : requester.origin.connection
    await append(requester, null, view => parts.activity.refused(view, {code, connection, door: channel.via}).entries)
    return fieldRefusal(code, at)
  }
  // The caller is judged first, as for describe.
  async function invalid(call, at) {
    const {refused} = await judge(call, 'describe', null)
    return refused ?? refuse(call, 'invalid_input', at)
  }

  const cardItem = (view, requester, handoff, includeText = true) => {
    const {id, operation, run, state, control, digest, expires, card, at} = handoff
    const text = view.text(card)?.text
    // What was chosen or typed is the owner's: every other requester reads null, as all do while the card is open.
    const owner = parts.access.may(requester, 'configure')
    const choice = owner ? (handoff.choice ?? null) : null
    const typed = owner && handoff.text ? (view.text(handoff.text)?.text ?? null) : null
    return item(
      'card',
      LUMA,
      at,
      includeText
        ? {
            handoff: id,
            operation,
            run,
            class: handoff.class,
            state,
            decision: handoff.decision,
            choice,
            text: typed,
            control,
            digest,
            expires,
            card: text ? JSON.parse(text) : null
          }
        : null
    )
  }

  async function describe(call) {
    const {channel, requester} = call
    const {checked, refused} = await judge(call, 'describe', null)
    if (refused) return refused
    const {view} = journal
    const data = [item('tools', LUMA, now(), parts.registry.toolsFor(checked.rights, channel.via))]
    // An owner surface is one that may configure.
    if (parts.access.may(requester, 'configure')) {
      data.push(item('summary', LUMA, now(), parts.registry.summaryFor(checked.rights, requester)))
      for (const handoff of parts.handoffs.waiting(view, requester)) data.push(cardItem(view, requester, handoff))
    }
    return answer({data})
  }

  // status since a time
  const standing = (view, op) =>
    ['step', 'bridge', 'commit'].includes(op.origin)
      ? view.steps(op.run).find(step => step.index === op.step)?.state
      : view.run(op.run).state
  async function status(call) {
    const {
      requester,
      input: {since, includeText = true}
    } = call
    const {refused} = await judge(call, 'inspect', null)
    if (refused) return refused
    if (since !== null && !Number.isFinite(since)) return refuse(call, 'invalid_input', 'since')
    const {view} = journal
    // Over a bridge only the run whose bridge it is, which are the operations that inspect answers for there.
    const ofRun = requester.kind === 'run'
    const actor = ofRun || parts.access.may(requester, 'configure') ? null : actorKey(requester)
    const lengths = []
    const mine = op => op.account === requester.account.id && (!ofRun || op.run === requester.id)
    const data = view
      .recent(actor, since)
      .filter(mine)
      .map(op => {
        const text = includeText ? view.text(op.input)?.text : null
        lengths.push(text?.length ?? 0)
        return item(
          'operation',
          LUMA,
          op.at,
          {action: op.action, state: standing(view, op), input: text ? JSON.parse(text) : null},
          {kind: 'operation', id: op.operation, revision: null, sha: null}
        )
      })
    // Over a page, the longest inputs go to null first, and then the oldest operations are left out.
    let size = measured(data)
    for (const n of [...data.keys()].sort((a, b) => lengths[b] - lengths[a])) {
      if (size <= limits.page || !lengths[n]) break
      const made = {...data[n], value: {...data[n].value, input: null}, partial: true, omitted: lengths[n]}
      size += measured(made) - measured(data[n])
      data[n] = made
    }
    let first = 0
    for (; size > limits.page; first++) size -= measured(data[first]) + 1
    return answer({
      ids: {operation: null, run: null, chat: null, receipt: null, cursor: null, omitted: first},
      data: data.slice(first)
    })
  }

  function operationByKey(view, {channel, requester}, key) {
    const {kind, id, account, workspace} = requester
    if (kind === 'connection') return operationId(ports.secret, ['connection', id, key])
    if (kind === 'schedule') return operationId(ports.secret, ['schedule', id, key])
    if (kind === 'run') {
      // The launch that the capability was made for: two open launches of a run may use the same key.
      const {launch} = parts.bridge.find(channel.capability, channel.peer)
      return launch ? operationId(ports.secret, ['bridge', id, launch, key]) : null
    }
    return CLIENTS.includes(kind) ? operationId(ports.secret, ['client', account.id, workspace, key]) : null
  }
  function operationOf(view, call, input) {
    const {operation, key, run, handoff} = input
    if (typeof operation === 'string') return operation
    if (typeof key === 'string') return operationByKey(view, call, key)
    if (typeof run === 'string') return view.run(run)?.operation ?? null
    if (typeof handoff === 'string') return view.handoff(handoff)?.operation ?? null
    return null
  }

  // cursor = 'c1.' + {run, seq} + '.' + a MAC that binds it to the actor and the workspace
  const cursorOf = (run, seq, requester) =>
    'c1.' +
    Buffer.from(JSON.stringify({run, seq})).toString('base64url') +
    '.' +
    keyed(ports.secret, 'cursor', {run, seq, actor: actorKey(requester), workspace: requester.workspace}).slice(0, 16)
  // The seq of a cursor, or null for one that this actor was not given for this run.
  function seqOf(cursor, run, requester) {
    if (cursor === 'start') return 0
    try {
      const {seq} = JSON.parse(Buffer.from(cursor.split('.')[1], 'base64url'))
      return Number.isInteger(seq) && cursor === cursorOf(run, seq, requester) ? seq : null
    } catch {
      return null
    }
  }

  const eventsAfter = (view, run, seq, requester) =>
    journal.after(run, seq).flatMap(entry => {
      const made = eventOf(view, entry)
      // A connection is not told of a step that opens, so its held read does not end by one.
      if (!made || (fromConnection(requester) && (entry.type === 'step.opened' || OWNERS_ONLY.has(made.type))))
        return []
      return [{seq: entry.seq, at: entry.at, step: entry.step, ...made}]
    })
  // The events are a page of their own. At least one is shown, and the cursor stops at the last one shown.
  function eventPage(view, run, after, requester, includeText) {
    const data = []
    let size = 1,
      last = after
    for (const {seq, at, type, step, value} of eventsAfter(view, run, after, requester)) {
      const made = item('event', OF_PROVIDER.has(type) ? PROVIDER : LUMA, at, {
        seq,
        type,
        step,
        value: includeText ? value : null
      })
      const length = measured(made) + 1
      if (data.length && size + length > limits.page) break
      data.push(length + 1 > limits.page ? cutEvent(made) : made)
      size += length
      last = seq
    }
    return {data, last}
  }

  // FINAL of Contract S: nothing goes on by itself. A blocked state with no problem is a paused run.
  const isFinal = ({state, problem}) => !['running', 'waiting'].includes(state) && !(state === 'blocked' && !problem)

  // Returns at the first new event, at the limit, or when the signal ends.
  async function hold(run, deadline, going, signal) {
    while (going() && now() < deadline && !signal?.aborted) {
      const stop = new AbortController()
      const end = () => stop.abort()
      signal?.addEventListener('abort', end, {once: true})
      try {
        await Promise.race([
          journal.changed(run, stop.signal).catch(error => {
            if (!stop.signal.aborted) throw error
          }),
          ports.clock.sleep(deadline - now(), stop.signal)
        ])
      } finally {
        signal?.removeEventListener('abort', end)
        stop.abort()
      }
    }
  }

  async function inspect(call) {
    const {requester, input, signal} = call
    const {given, cursor = null, includeText = true, since} = input
    const wait = input.wait ?? USUAL
    let fault = null
    // Only the hub's own mapping of a tool passes what the tool was given.
    if (given !== undefined) {
      const row = parts.registry.action(since !== undefined ? 'luma.status' : 'luma.check')
      const shaped = parts.registry.validate(row, given)
      if (!shaped.ok) fault = shaped.at
    }
    fault ??= isWait(wait) && wait <= MOST ? null : 'wait'
    if (fault) return invalid(call, fault)
    if (since !== undefined) return status(call)
    // A handoff stands alone: beside another name its card would be that of something else than what was judged.
    if (input.handoff != null && [input.operation, input.key, input.run].some(named => named != null))
      return invalid(call, 'handoff')

    const {view} = journal
    const named = operationOf(view, call, input)
    const operation = named && view.operation(named) ? named : null
    const {refused} = await judge(call, 'inspect', operation)
    if (refused) return refused
    if (!operation) return refuse(call, 'not_found')
    const {run} = view.operation(operation)
    const after = cursor === null ? null : seqOf(cursor, run, requester)
    if (cursor !== null && after === null) return refuse(call, 'not_found')

    const mark = after ?? view.run(run).seq
    const going = () =>
      !isFinal(resultOf(view, operation, {includeText: false})) && !eventsAfter(view, run, mark, requester).length
    if (wait > 0 && going() && !signal?.aborted) {
      await hold(run, now() + wait * 1000, going, signal)
      const held = await judge(call, 'inspect', operation, 'held')
      if (held.refused) return held.refused
    }

    const made = resultOf(view, operation, {includeText})
    const events =
      after === null ? {data: [], last: view.run(run).seq} : eventPage(view, run, after, requester, includeText)
    const card =
      typeof input.handoff === 'string' ? [cardItem(view, requester, view.handoff(input.handoff), includeText)] : []
    const {v, ...fields} = made
    const read = result({
      ...fields,
      ids: {...made.ids, cursor: cursorOf(run, events.last, requester)},
      data: [...card, ...made.data, ...events.data]
    })

    // The final result is marked once, when the actor that asked for the operation gets it.
    if (isFinal(made) && !signal?.aborted && actorKey(view.operation(operation).requester) === actorKey(requester)) {
      // A mark that is not stored reads as not delivered. The result still goes out.
      try {
        await append(requester, operation, at => parts.operations.delivered(at, operation).entries)
      } catch {
        log(parts)
      }
    }
    return read
  }

  async function start(call) {
    const {channel, requester, signal} = call
    const {
      action,
      input,
      key = null,
      separateFrom = null,
      wait = null,
      base = null,
      deadline = null,
      minted = false,
      review = false,
      tell = 'client',
      about = null,
      universe = null
    } = call.input
    const asked = wait ?? USUAL
    if (!isWait(asked)) return invalid(call, 'wait')
    if (review && !(OWNER_SURFACES.includes(channel.via) && parts.access.may(requester, 'configure')))
      return invalid(call, 'review')
    // A connection names no goal or schedule, and a schedule names only itself.
    const itself = () =>
      isObject(about) && Object.keys(about).length === 2 && about.kind === 'schedule' && about.id === requester.id
    if (about !== null && (fromConnection(requester) || (channel.via === 'schedule' && !itself())))
      return invalid(call, 'about')
    // Only the owner's own app and web workspace say which Universe a new thing belongs to.
    const owns =
      CLIENTS.includes(requester.kind) && requester.kind !== 'device' && requester.account.standing === 'owner'
    // A repeat is answered by what exists, also where the Universe was deleted since: the key is looked up first.
    const sent = () => {
      const operation = key === null ? null : operationByKey(journal.view, call, key)
      return !!operation && !!journal.view.operation(operation)
    }
    if (universe !== null && !(owns && (isThere(journal.view, universe) || sent()))) return invalid(call, 'universe')

    // The coordinator's own record is the only continuity: a client's excerpt of the chat never reaches the gate.
    const dropped = isObject(input) && Object.hasOwn(input, 'context')
    let kept = input
    if (dropped) {
      const {context, ...rest} = input
      kept = rest
    }

    // A command with no ID gets one here, a client's or a connected program's. No repeat of it is recognised.
    const mint =
      key === null &&
      (fromConnection(requester) || CLIENTS.includes(requester.kind)) &&
      parts.registry.action(action)?.retry === 'keyed'

    const made = await engine.start({
      channel,
      requester,
      signal,
      input: {
        action,
        input: kept,
        key: mint ? ports.newId('') : key,
        separateFrom,
        wait: Math.min(asked, MOST),
        base,
        deadline,
        minted: mint || minted,
        review,
        tell,
        about,
        universe
      }
    })

    if (dropped && made.ids.run && !made.repeated) {
      // The run stands already, so a fault here must not hide its result.
      try {
        await append(requester, made.ids.operation, () => [
          {type: 'event', name: 'excerpt-dropped', value: null, step: null}
        ])
      } catch {
        log(parts)
      }
    }
    return made
  }

  // A connected program's words to a run need no key either.
  const steer = call =>
    engine.steer(
      call.input.key == null && fromConnection(call.requester)
        ? {...call, input: {...call.input, key: ports.newId('')}}
        : call
    )

  const own = {describe, inspect, start, steer}
  return Object.freeze(
    Object.fromEntries(entries.map(name => [name, guard(parts, own[name] ?? (call => engine[name](call)))]))
  )
}

// The stamp of a door. A call over an agent's door that no connection stands behind is refused before the gate can
// see it, so it is counted here (Contract L).
export function createStamp({parts}) {
  function count(channel) {
    const {via, account, workspace = null, machine = 'none'} = channel
    // A row is appended only while the bucket says ok, so a caller with no connection cannot grow the journal.
    if (!parts.limits.admit('no-connection', via).ok) return
    // Not awaited: the door's answer does not wait for the append.
    parts.journal
      .transact(
        view => {
          // There is no requester. The head names a connection that is none, on what the channel knows. A stamp has no
          // authority port, so the epoch is that of the newest entry, and 0 where the journal has none yet.
          const head = {
            epoch: view.epoch() ?? 0,
            workspace,
            account: account?.id ?? null,
            requester: {
              kind: 'connection',
              id: 'none',
              account: account?.id ?? null,
              machine,
              grant: 'none',
              origin: 'none'
            },
            run: null,
            step: null,
            operation: null
          }
          const {entries} = parts.activity.refused(view, {code: 'not_connected', connection: 'none', door: via})
          return {entries: entries.map(entry => ({...head, ...entry}))}
        },
        {lane: 'background'}
      )
      .catch(() => log(parts))
  }
  return channel => {
    const {view} = parts.journal
    const stamped = parts.access.stamp(view, channel)
    if (!stamped.ok && stamped.code === 'not_connected' && doors.includes(channel.via)) {
      // A fault of the count leaves the answer as it is.
      try {
        count(channel)
      } catch {
        log(parts)
      }
    }
    return stamped
  }
}

// OVER THE RATE of Contract L. The door calls this in its beat, and with all before it closes: one row for what
// each connection was refused since its last row.
export function createOver({parts, ports}) {
  return async ({all = false} = {}) => {
    const left = parts.limits.over({all})
    if (!left.length) return
    await parts.journal.transact(
      view => ({
        entries: left.flatMap(({key, door, count}) => {
          const connection = key.slice('connection:'.length),
            record = view.connection(connection)
          const grant = record.grantRevision
          // The head names the connection by its REF.
          const head = {
            epoch: ports.authority.epoch(),
            // A connection record names no workspace, and no row of the activity log is read by one.
            workspace: 'none',
            account: record.account,
            requester: {
              kind: 'connection',
              id: connection,
              account: record.account,
              machine: record.device !== 'none' ? record.device : ports.machineId,
              grant,
              origin: {connection, grant}
            },
            run: null,
            step: null,
            operation: null
          }
          const {entries} = parts.activity.refused(view, {code: 'limit_reached', connection, door, count})
          return entries.map(entry => ({...head, ...entry}))
        })
      }),
      {lane: 'background'}
    )
  }
}

// THE 36 TOOLS. The one place that turns a tool's name and arguments into an entry point and its input.
const toolName = row => (row.family === 'none' ? row.id.replaceAll('.', '_') : row.family)

export function createToolCall({contract, parts}) {
  // The action that a tool and its input name. A name that is no tool gives one that the gate refuses.
  function actionOf(tool, input, requester, channel) {
    const rows = parts.registry.actions.filter(row => toolName(row) === tool)
    if (rows.length < 2) return rows[0]?.id ?? 'unknown.tool'
    if (tool === 'devices_run') return 'devices.run.' + (typeof input.action === 'string' ? input.action : 'unknown')
    if (tool === 'notes_draft') return input.note === undefined ? 'notes.draft.new' : 'notes.draft.change'
    // Two entries share a name: the wider one answers where the grant holds it.
    const rights = parts.access.rights(parts.journal.view, requester)
    const granted = parts.registry.toolsFor(rights, channel.via).find(made => made.name === tool)?.actions ?? []
    return rows.findLast(row => granted.includes(row.id))?.id ?? rows[0].id
  }

  // Luma stop withdraws a request that still waits. A run with an open launch, as at a provider's prompt, is stopped.
  function entryOfStop(operation) {
    const {view} = parts.journal
    const op = typeof operation === 'string' ? view.operation(operation) : null
    if (!op) return 'stop'
    const run = view.run(op.run)
    const open = run.launches.some(id => {
      const launch = view.launch(id)
      return launch && !launch.settled && !launch.withdrawn
    })
    return run.state === 'waiting' && !open ? 'withdraw' : 'stop'
  }

  return guard(parts, async ({channel, requester, tool, input, signal}) => {
    const plain = isObject(input)
    const {key, separate_from: separateFrom, wait, ...rest} = plain ? input : {}
    // The tool's input without wait, separate_from and key, for the entry to judge.
    const given = plain ? rest : input
    const includeText = rest.include_text === true
    const call = (entry, fields) => contract[entry]({channel, requester, input: fields, signal})
    const operation = rest.operation ?? null

    switch (tool) {
      case 'luma_check':
        return call('inspect', {
          operation,
          key: key ?? null,
          cursor: rest.cursor ?? null,
          wait: wait ?? null,
          includeText,
          given: plain && key !== undefined ? {...rest, key} : given
        })
      case 'luma_status':
        return call('inspect', {since: rest.since ?? null, includeText, given})
      case 'luma_stop':
        return call(entryOfStop(operation), {operation, given})
      case 'luma_pause':
        return call('pause', {operation, given})
      case 'luma_continue':
        return call('continue', {operation, given})
      case 'luma_steer': {
        if (rest.question === undefined)
          return call('steer', {operation, text: rest.text ?? null, key: key ?? null, given})
        const {question, choice = null} = rest
        // The tool has no field for the digest, so it is read from the handoff that the question names.
        const digest = typeof question === 'string' ? (parts.journal.view.handoff(question)?.digest ?? null) : null
        return call('answer', {handoff: question, digest, decision: 'choose', choice, text: null, shown: [], given})
      }
      default:
        return call('start', {
          action: actionOf(tool, rest, requester, channel),
          input: given,
          key: key ?? null,
          separateFrom: separateFrom ?? null,
          wait: wait ?? null,
          base: null,
          deadline: null,
          minted: false,
          review: false,
          tell: 'client'
        })
    }
  })
}
