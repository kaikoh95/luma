// @ts-check
// Joining the copies of a chat, and a run in the form of today (Contract 5.13, part 9). Pure.
import {isDeepStrictEqual} from 'node:util'
import {activityOf} from './chat-cards.js'
import {baseId} from './coordinator.js'
import {codes} from './engine-contract.js'
import {sha} from './engine-identity.js'
import {providerNames} from './provider-catalogue.js'

// ---------------------------------------------------------------- join
// The higher source first.
const SOURCES = ['coordinator', 'app', 'portal']
const rank = source => SOURCES.indexOf(source)
const SIDES = ['ask', 'answer']
const plain = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// The reply of a portal box carries the ID of its question with the digit 8 at place 15.
const replyId = id => id.slice(0, 14) + '8' + id.slice(15)

// Every copy of one side of a turn: the text that stands, and those beside it.
const copies = (turn, side) => [
  ...(turn[side] ? [turn[side]] : []),
  ...turn.other.filter(other => other.side === side).map(({source, text, cut}) => ({source, text, cut}))
]

// The longer text stands. Equal texts are one, and a cut text that begins a longer one goes.
function settle(found) {
  const one = new Map()
  for (const {text, cut, source} of found) {
    const held = one.get(text)
    one.set(text, {
      text,
      cut: cut && (held?.cut ?? true),
      source: held && rank(held.source) < rank(source) ? held.source : source
    })
  }
  const all = [...one.values()].sort(
    (a, b) => b.text.length - a.text.length || rank(a.source) - rank(b.source) || plain(b.text, a.text)
  )
  const [stands = null, ...rest] = all
  return {
    stands,
    rest: rest.filter(
      copy => !(copy.cut && all.some(long => long.text.length > copy.text.length && long.text.startsWith(copy.text)))
    )
  }
}

// base gives every field of the turn but its texts, which are those of all the copies.
function withTexts(base, found) {
  const turn = {...base},
    other = []
  for (const side of SIDES) {
    const {stands, rest} = settle(found[side])
    turn[side] = stands
    other.push(...rest.map(({source, text, cut}) => ({source, side, text, cut})))
  }
  turn.other = other.sort((a, b) => plain(a.side, b.side) || plain(a.source, b.source) || plain(a.text, b.text))
  return turn
}

// Every other field is that of the highest source that has the turn. Within one source, what stands stays.
const merged = (held, come) =>
  withTexts(rank(come.source) < rank(held.source) ? come : held, {
    ask: [...copies(held, 'ask'), ...copies(come, 'ask')],
    answer: [...copies(held, 'answer'), ...copies(come, 'answer')]
  })

// A turn of a batch as it would stand alone, each text named after the source of the batch.
function fromBatch(turn, source) {
  const named = text => text && {...text, source}
  return {
    ...turn,
    source,
    ask: named(turn.ask),
    answer: named(turn.answer),
    other: (turn.other ?? []).map(other => ({cut: false, ...other}))
  }
}

// Two sequences of turns as one. The order inside each stays. A turn of one alone goes before the next turn they
// share, whatever its clock says, and only between turns of one side alone does at decide.
function lay(held, come, comeLeads) {
  const inHeld = new Map(held.map(turn => [turn.turn, turn])),
    inCome = new Map(come.map(turn => [turn.turn, turn]))
  const out = [],
    done = new Set()
  const emit = ({turn: id}) => {
    done.add(id)
    const a = inHeld.get(id),
      b = inCome.get(id)
    out.push(a && b ? merged(a, b) : (a ?? b))
  }
  let i = 0,
    j = 0
  while (i < held.length || j < come.length) {
    const x = held[i],
      y = come[j]
    if (x && done.has(x.turn)) i++
    else if (y && done.has(y.turn)) j++
    else if (!x) emit(y)
    else if (!y || x.turn === y.turn) emit(x)
    else {
      const xShared = inCome.has(x.turn),
        yShared = inHeld.has(y.turn)
      if (xShared && !yShared) emit(y)
      else if (yShared && !xShared) emit(x)
      else if (xShared) emit(comeLeads ? y : x)
      else emit(x.at < y.at || (x.at === y.at && x.turn < y.turn) ? x : y)
    }
  }
  return out
}

// A reply goes into the turn of its question. Until that is there it stands as a turn of its own.
function fold(turns) {
  const byId = new Map(turns.map(turn => [turn.turn, turn])),
    gone = new Set()
  for (const question of turns) {
    const reply = byId.get(replyId(question.turn))
    if (!reply || reply === question || reply.ask) continue
    gone.add(reply.turn)
    byId.set(
      question.turn,
      withTexts(question, {
        ask: copies(question, 'ask'),
        answer: [...copies(question, 'answer'), ...copies(reply, 'answer')]
      })
    )
  }
  return turns.filter(turn => !gone.has(turn.turn)).map(turn => byId.get(turn.turn))
}

// What a reader of step 2 sees.
const said = (turns, author) =>
  turns.flatMap(turn => [
    ...(turn.ask ? [{author, text: turn.ask.text, at: turn.at}] : []),
    ...(turn.answer
      ? [
          {
            author: {kind: 'provider', id: turn.execution?.provider ?? 'none', label: 'none'},
            text: turn.answer.text,
            at: turn.at
          }
        ]
      : [])
  ])

// A caller that forgets of must not open a chat.
const OWNER = {
  account: 'owner',
  workspace: null,
  author: {kind: 'owner', id: 'owner', label: 'none'},
  withheld: true,
  refOf: _turn => 'none'
}

export function join(row, mark, batch, of = OWNER) {
  const report = {added: 0, joined: 0, longer: 0, refused: []}
  if (mark.deleted) {
    report.refused = batch.turns.map(turn => ({turn: turn.turn, code: 'deleted'}))
    return {row, mark, changed: false, report}
  }
  const come = new Map()
  for (const turn of batch.turns.map(turn => fromBatch(turn, batch.source))) {
    const twice = come.get(turn.turn)
    come.set(turn.turn, twice ? merged(twice, turn) : turn)
  }
  const held = row?.body.turns ?? []
  const turns = fold(lay(held, [...come.values()], batch.source === 'coordinator'))

  const before = new Map(held.map(turn => [turn.turn, turn]))
  const after = new Set(turns.map(turn => turn.turn))
  report.added = turns.filter(turn => !before.has(turn.turn)).length
  report.joined = [...come.keys()].filter(id => before.has(id) || !after.has(id)).length
  report.longer = turns.filter(turn => {
    const was = before.get(turn.turn)
    return was && SIDES.some(side => was[side] && turn[side].text.length > was[side].text.length)
  }).length

  const marked = batch.archived === true && !mark.archived ? {...mark, archived: true} : mark
  if (!row && !turns.length) return {row, mark: marked, changed: marked !== mark, report}
  const title = row?.title ?? batch.title,
    ownerOfChat = row && row.ownerOfChat !== 'none' ? row.ownerOfChat : turns.length ? of.refOf(turns[0]) : 'none'
  const same = row && isDeepStrictEqual([held, row.title, row.ownerOfChat], [turns, title, ownerOfChat])
  if (same) return {row, mark: marked, changed: marked !== mark, report}

  const body = {rows: said(turns, row ? (row.draftedBy ?? row.author) : of.author), turns, files: row?.body.files ?? []}
  const next = row
    ? {...row, revision: row.revision + 1, title, ownerOfChat, body}
    : {
        kind: 'chat',
        id: batch.chat,
        revision: 1,
        title,
        account: of.account,
        workspace: of.workspace,
        author: of.author,
        draftedBy: null,
        withheld: of.withheld,
        restrictedTo: 'none',
        draftOf: 'none',
        ownerOfChat,
        universe: 'none',
        status: 'known',
        operation: null,
        digest: null,
        body
      }
  return {row: next, mark: marked, changed: true, report}
}

// ---------------------------------------------------------------- a run in today's form
// A UUID made from any ID. Its place 15 is 5: the 8 there is the reply of a portal box.
const uuidOf = id => {
  const hex = sha(id).slice(7)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const turnRow = (view, run) => {
  const text = view.text('chatturn_' + run.operation.slice(3))?.text
  return text ? JSON.parse(text) : null
}

// The turn ID that today's clients know a run by: that of its chatturn row, else one made from the ID of its turn.
export function todayTurn(view, run) {
  return turnRow(view, run)?.turn ?? uuidOf(run.turn ?? run.id)
}

const senderOf = ({kind, id}) => (kind === 'coordinator' ? baseId : kind === 'web' || kind === 'device' ? id : null)

const STATES = {reported: 'done', blocked: 'failed', denied: 'failed', unavailable: 'failed'}
const detailOf = reason =>
  Object.hasOwn(codes, reason) ? codes[reason].sentence.replaceAll('{operation}', 'this request') : ''

const textOf = text => (typeof text === 'string' ? {text, cut: false, source: 'coordinator'} : null)

// What was asked of a run and what it answered. A typed command has no ask, though its input may have a text.
function saidBy(view, run) {
  const asked = view.operation(run.operation)
  const stored = asked && view.text(asked.input)?.text
  const input = stored ? JSON.parse(stored) : null
  const words = asked?.action === 'luma.ask' ? input?.text : run.kind === 'child' ? input?.goal : undefined
  const receipt = view
    .receipts(run.id)
    .findLast(r => r.evidence && (r.evidence.kind === 'report' || r.action === 'luma.ask'))
  return {ask: textOf(words), answer: textOf(receipt && view.text(receipt.evidence.ref)?.text)}
}

function executionOf(calls) {
  const newest = calls.at(-1)
  if (!newest) return null
  const {provider, model, effort, permission} = newest
  return Object.fromEntries(Object.entries({provider, model, effort, permission}).filter(([, value]) => value !== null))
}

// The counters of hub/metrics.js, summed over the calls, by the rule of hub/import-usage.js.
function usageOf(calls) {
  if (!calls.length) return null
  const sum = {
    requests: 0,
    calls: 0,
    input: 0,
    output: 0,
    cost: 0,
    failed: 0,
    ms: 0,
    measured: 0,
    cached: 0,
    cacheWrite: 0,
    external: 0,
    unpriced: 0,
    missingUsage: 0,
    unavailable: 0,
    reportedCosts: 0,
    reportedUSD: 0
  }
  const number = value => (typeof value === 'number' ? value : 0)
  for (const {provider, state, ms, usage} of calls) {
    const {input, output, cacheRead, cacheWrite} = usage
    const cost = usage.cost?.currency === 'USD' ? usage.cost : null
    const reported = cost?.basis === 'reported'
    sum.calls++
    if (typeof input === 'number' && typeof output === 'number') {
      sum.input += input
      sum.output += output
      sum.measured++
    } else sum.missingUsage++
    sum.cached += number(cacheRead)
    sum.cacheWrite += number(cacheWrite)
    sum.ms += number(ms)
    sum.failed += Number(state === 'failed')
    sum.external += Number(providerNames[provider]?.type !== 'local' || !cost || reported)
    if (!cost) sum.unpriced++
    else {
      sum.cost += cost.amount / 1e6
      if (reported) {
        sum.reportedCosts++
        sum.reportedUSD += cost.amount / 1e6
      }
    }
  }
  return sum
}

export function turnOfRun(view, run) {
  const {ask, answer} = saidBy(view, run)
  const {calls} = activityOf(view, run.id)
  const named = other => ({chat: other.chat, turn: todayTurn(view, other)})
  return {
    turn: todayTurn(view, run),
    at: run.at,
    source: 'coordinator',
    self: turnRow(view, run)?.self ?? senderOf(run.requester),
    ask,
    answer,
    other: [],
    state: STATES[run.state] ?? run.state,
    detail: detailOf(run.reason),
    machine: view.steps(run.id).findLast(step => step.machine)?.machine ?? null,
    parent: run.parent === null ? null : named(view.run(run.parent)),
    delegates: run.children.map(id => named(view.run(id))),
    usage: usageOf(calls),
    execution: executionOf(calls),
    was: null
  }
}
