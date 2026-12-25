// The reader of a chat (Contract 5.13, part 2). Pure over the view. A chat is the turns of its row, which only an
// import writes, then the runs of view.chat(id). Activity, results and sources are those of hub/chat-cards.js.
import {createHash} from 'node:crypto'
import {fromConnection, personTitle, goneWhole, answerReceipt} from './engine-contract.js'
import {hidden, modelName, readMark, turnIdOf} from './chat-marks.js'
import {parse} from '../web/references.js'
import {providers} from './usage-view.js'

const PART_LENGTH = 8000,
  TEXT_LENGTH = 64000,
  PAGE_TURNS = 20,
  PAGE_LENGTH = 200000,
  LIST = 25,
  LIST_MOST = 50
const FILTERS = ['open', 'archived', 'waiting', 'running', 'paused']
const ATTENTION = ['blocked', 'unavailable', 'unknown', 'failed']
const BY = {coordinator: 'app', web: 'portal', device: 'device', schedule: 'schedule'}

// Today's proof of a turn that was retired, over the sender and the turn ID (hub/sessions.js). A pair of the row
// chatretired holds it. What was retired is refused for good: its expiry is not asked (Contract 6.5, IMPORT).
export const retiredProof = (self, turn) =>
  createHash('sha256')
    .update('luma.turn.v1:' + self + ':' + turn.toLowerCase())
    .digest('base64url')

const refusal = (code, status) => Object.assign(new Error(code), {code, status})
const notFound = () => refusal('not_found', 404)
const invalid = () => refusal('invalid_input', 400)

const connectionOf = ref =>
  ref && ref !== 'none' && fromConnection(ref) ? (ref.origin !== 'none' ? ref.origin.connection : ref.id) : null

// Never between the two halves of one character.
const whole = (text, end) => (end < text.length && /[\ud800-\udbff]/.test(text[end - 1] ?? '') ? end - 1 : end)
const cut = (text, most) => (text.length <= most ? text : text.slice(0, whole(text, most)))
const oneLine = text => cut(text.replace(/\s+/g, ' ').trim(), 72)

// The folding of web/usage-search.js, which does not export it.
const fold = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const decode = cursor => {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString())
    if (Array.isArray(value) && value.length === 2) return value
  } catch {}
  throw invalid()
}

const inputOf = (view, run) => {
  const asked = view.operation(run.operation)
  const stored = asked && view.text(asked.input)
  return {action: asked?.action, stored, input: stored?.text != null ? JSON.parse(stored.text) : null}
}

// The texts that a run of a chat shows. A typed command has no ask, though its input may have a field named text.
function saidIn(view, run) {
  const {action, stored, input} = inputOf(view, run)
  const askable = action === 'luma.ask' || run.kind === 'child'
  const words = action === 'luma.ask' ? input?.text : run.kind === 'child' ? input?.goal : undefined
  const ask =
    askable && stored && (words !== undefined || stored.text === null)
      ? {id: stored.id, author: stored.author, text: words ?? null, references: input?.references ?? []}
      : null
  const receipt = answerReceipt(view, run)
  let reply = receipt && view.text(receipt.evidence.ref)
  // What a program said when it failed, where it took the message whole.
  if (!reply && goneWhole(view, run)) {
    const report = run.launches.length && view.launch(run.launches.at(-1))?.settled?.report
    reply = report && view.text(report)
  }
  return {ask, answer: reply ? {id: reply.id, author: reply.author, text: reply.text} : null}
}

const markers = text =>
  text
    ? parse(text)
        .filter(found => found.form === 'v1')
        .map(found => found.reference)
    : []

function part({id, author, text, references = []}, workspace) {
  const named = references.map(({kind, id, revision}) => ({
    v: 1,
    kind,
    workspace,
    id,
    universe: null,
    revision: revision ?? null,
    sub: null,
    label: null
  }))
  const marked = markers(text).filter(found => !named.some(r => r.kind === found.kind && r.id === found.id))
  return {
    id,
    author,
    text: text === null ? null : cut(text, PART_LENGTH),
    length: text?.length ?? 0,
    references: [...named, ...marked]
  }
}

const oldSaid = (row, old) => ({
  ask: old.ask && {id: `old:${old.turn}:ask`, author: row.draftedBy ?? row.author, text: old.ask.text},
  answer: old.answer && {
    id: `old:${old.turn}:answer`,
    author: {kind: 'provider', id: old.execution?.provider ?? 'none', label: 'none'},
    text: old.answer.text
  }
})

export function createHistory({local, machine, words = {}, cards}) {
  // hub/chat-cards.js is loaded at its first use, so that a caller with a stand-in needs no file.
  let loaded = cards
  const values = () =>
    (loaded ??= process.getBuiltinModule('node:module').createRequire(import.meta.url)('./chat-cards.js'))
  // Which chat named a text, from the pages that were read. A hint only: it is checked before it is trusted.
  const namedBy = new Map()

  const withheld = (chat, row) => (local ? local.has(chat) : row?.withheld === true)
  const away = requester => (local ? local.away(requester) : ['web', 'device'].includes(requester.kind))

  // The chat as this requester sees it, or null: one answer for what is not there and what is not theirs.
  function seen(view, requester, chat) {
    const held = view.chat(chat)
    if (!held) return null
    const row = view.row('chats', chat),
      mark = readMark(view, chat)
    if (hidden(mark, row)) return null
    const first = held.runs.length ? view.run(held.runs[0]) : null
    if ((row?.account ?? first?.account) !== requester.account.id) return null
    if (row?.author.kind === 'member' && ![requester.account.id, requester.author.id].includes(row.author.id))
      return null
    const opener = connectionOf(row && row.ownerOfChat !== 'none' ? row.ownerOfChat : first?.requester)
    // A connection reads its own chat and no other, and never one that is held back.
    if (fromConnection(requester) && opener !== connectionOf(requester)) return null
    if (withheld(chat, row) && (fromConnection(requester) || away(requester))) return null
    return {id: chat, row, mark, runs: held.runs, olds: row?.body.turns ?? [], opener}
  }
  const need = (view, requester, chat) => {
    const found = seen(view, requester, chat)
    if (!found) throw notFound()
    return found
  }

  // A command that a turn of this chat opened is no turn: it stands in the steps of that one.
  const folded = (run, runs) => run.kind !== 'child' && run.parent !== null && runs.has(run.parent)
  const newestRun = (view, found) => {
    const runs = new Set(found.runs)
    for (let i = found.runs.length - 1; i >= 0; i--) {
      const run = view.run(found.runs[i])
      if (!folded(run, runs)) return run
    }
    return null
  }
  const otherMachine = steps => steps.findLast(step => step.machine && step.machine !== machine)?.machine ?? null

  function titleOf(view, found) {
    const given = found.mark.title ?? found.row?.title
    if (given) return given
    let ask = found.olds[0]?.ask?.text
    for (let i = 0; !ask && i < found.runs.length; i++) ask = saidIn(view, view.run(found.runs[i])).ask?.text
    return ask ? oneLine(ask) : 'Chat'
  }

  // tell is what the door adds for this reader: the Universe of the chat, for the owner alone.
  function headOf(view, found, index, {tell} = {}) {
    const newest = newestRun(view, found),
      old = found.olds.at(-1)
    const last = newest?.state ?? old?.state
    const state = isPaused(newest)
      ? 'paused'
      : index && index.state !== 'idle'
        ? index.state
        : ATTENTION.includes(last)
          ? 'attention'
          : 'idle'
    return {
      id: found.id,
      title: titleOf(view, found),
      at: index?.at ?? old?.at ?? 0,
      state,
      last: last ?? null,
      by: answeredBy(view, found),
      archived: found.mark.archived,
      local: Boolean(withheld(found.id, found.row)),
      label: found.opener ? (view.connection(found.opener)?.label ?? null) : null,
      machine: newest ? otherMachine(view.steps(newest.id)) : (old?.machine ?? null),
      turns: found.olds.length + found.runs.length,
      ...tell?.(found.id)
    }
  }
  // Which AI gave the newest answer of the chat, as "Ollama · model", or null where none has answered.
  function answeredBy(view, found) {
    const runs = new Set(found.runs)
    for (let i = found.runs.length - 1; i >= 0; i--) {
      const run = view.run(found.runs[i])
      if (folded(run, runs) || !saidIn(view, run).answer) continue
      const asked = run.calls.length ? view.call(run.calls.at(-1)).route : null
      const launched = !asked && run.launches.length ? view.launch(run.launches.at(-1)) : null
      const settled = asked ? view.call(run.calls.at(-1)).settled : launched?.settled
      const name = nameOf(asked ?? launched?.launch, settled?.usage?.model)
      if (name) return name
    }
    const old = found.olds.findLast(turn => turn.answer && nameOf(turn.execution))
    return old ? nameOf(old.execution) : null
  }
  const nameOf = (used, said) => {
    if (!used?.provider || ['none', 'unknown', 'commands'].includes(used.provider)) return null
    const model = modelName(said, used.model)
    return [providers[used.provider] ?? used.provider, model].filter(Boolean).join(' · ')
  }
  // The task that was put off: it waits for the person's Continue.
  const isPaused = run =>
    Boolean(run?.paused && !run.stop && ['running', 'waiting', 'blocked', 'unavailable'].includes(run.state))
  const indexOf = (view, chat) => view.chats().find(entry => entry.id === chat)

  // ------------------------------------------------------------------ the page
  function oldTurn(view, found, old) {
    const said = oldSaid(found.row, old)
    return {
      id: old.turn,
      chat: found.id,
      run: null,
      operation: null,
      kind: 'earlier',
      at: old.at,
      by: old.source === 'portal' ? 'portal' : 'app',
      about: null,
      ask: said.ask && part(said.ask),
      steers: [],
      answer: said.answer && part(said.answer),
      state: old.state,
      reason: null,
      paused: false,
      machine: old.machine,
      parent: old.parent,
      steps: [],
      cards: [],
      learn: true,
      activity: values().activityOf(view, old),
      results: values().resultsOf(view, old, {words}),
      sources: values().sourcesOf(view, old)
    }
  }

  const checked = activity => ({
    ...activity,
    calls: activity.calls.map(call => (call.state === 'reported' ? {...call, state: 'done'} : call))
  })

  function runTurn(view, found, run, commands) {
    // A Save that was pressed later opened a run of its own, which may lie far from its turn.
    const opened = new Map(commands.map(command => [command.id, command]))
    for (const key of run.handoffs) {
      const draft = view.handoff(key).pinned.find(pin => pin.kind === 'draft')?.id
      for (const save of draft ? view.saves(draft) : []) {
        if (save.run === run.id || opened.has(save.run) || !found.runs.includes(save.run)) continue
        const command = view.run(save.run)
        if (command.parent === run.id) opened.set(command.id, command)
      }
    }
    const family = [run, ...opened.values()]
    const said = saidIn(view, run)
    const all = family.flatMap(member => view.steps(member.id))
    // A message that went whole to a program shows no row for that run, and nothing calls it unchecked.
    const sent = goneWhole(view, run)
    const steps = sent
      ? all.filter(step => step.action !== 'tasks.run' || view.operation(step.operation)?.origin === 'bridge')
      : all
    const about = run.about && {...run.about, title: view.row(run.about.kind + 's', run.about.id)?.title ?? null}
    const parent = run.parent === null ? null : view.run(run.parent)
    return {
      id: turnIdOf(run),
      chat: found.id,
      run: run.id,
      operation: run.operation,
      kind: ['turn', 'child'].includes(run.kind) ? run.kind : 'command',
      at: run.at,
      by: fromConnection(run.requester) ? 'agent' : (BY[run.requester.kind] ?? 'app'),
      about,
      ask: said.ask && part(said.ask, run.workspace),
      steers: run.steers.map(steer => {
        const {id, author, text} = view.text(steer.text)
        return {text: part({id, author, text}, run.workspace), applied: steer.applied, at: steer.at}
      }),
      answer: said.answer && part(said.answer, run.workspace),
      state: run.state,
      reason: run.reason,
      paused: run.paused,
      ...(run.until && {until: run.until}),
      machine: otherMachine(all),
      parent: parent && {chat: parent.chat, turn: turnIdOf(parent)},
      steps: steps.map(step => ({
        index: step.index,
        action: step.action,
        title: step.action === 'person.step' ? personTitle : step.title,
        state: step.state,
        reason: step.reason,
        say: words[step.action]?.[step.reason]?.say ?? null,
        required: step.required,
        machine: step.machine,
        at: step.at
      })),
      cards: family.flatMap(member => view.waiting({run: member.id}).map(handoff => handoff.id)),
      learn: run.learn,
      activity: sent ? checked(values().activityOf(view, run.id)) : values().activityOf(view, run.id),
      results: values().resultsOf(view, run.id, {words}),
      sources: values().sourcesOf(view, run.id)
    }
  }

  // The turns of a chat in their order, each known by its place before anything of it is read.
  const unitsOf = found => [
    ...found.olds.map(old => ({old, key: ['o', old.turn]})),
    ...found.runs.map(id => ({id, key: ['r', id]}))
  ]

  // Up to limit turns from the place start on, backward or forward. Reads nothing that the page does not hold, but
  // for the one turn that tells a forward page where it ends.
  function collect(view, found, units, {start, step, limit, room, always}) {
    const runs = new Set(found.runs),
      turns = [],
      places = [],
      held = new Map()
    let size = 0,
      more = false,
      waiting = null
    const take = ({turn, place}) => {
      const length = JSON.stringify(turn).length
      if (size + length > room && !(always && !turns.length)) return false
      size += length
      if (step < 0) {
        turns.unshift(turn)
        places.unshift(place)
      } else {
        turns.push(turn)
        places.push(place)
      }
      return true
    }
    const finish = () => {
      if (!waiting) return true
      const {run, commands, place} = waiting
      waiting = null
      return take({place, turn: run ? runTurn(view, found, run, commands) : oldTurn(view, found, units[place].old)})
    }
    for (let place = start; place >= 0 && place < units.length; place += step) {
      const unit = units[place],
        run = unit.id ? view.run(unit.id) : null
      if (run && folded(run, runs)) {
        // A command comes after its turn: backward it is met first, forward it is met last.
        if (step < 0) {
          if (!held.has(run.parent)) held.set(run.parent, [])
          held.get(run.parent).unshift(run)
        } else if (waiting?.run?.id === run.parent) waiting.commands.push(run)
        continue
      }
      if (step > 0 && (!finish() || turns.length >= limit)) {
        more = true
        break
      }
      waiting = {run, place, commands: run ? (held.get(run.id) ?? []) : []}
      if (step < 0) {
        if (!finish()) break
        if (turns.length >= limit) break
      }
    }
    if (step > 0 && !more && !finish()) more = true
    return {turns, places, size, more}
  }

  function placeOf(view, units, around) {
    for (let place = units.length - 1; place >= 0; place--) {
      const unit = units[place]
      if ((unit.old ? unit.old.turn : turnIdOf(view.run(unit.id))) === around) return place
    }
    throw notFound()
  }

  function page(view, requester, {chat, before, after, around, limit = PAGE_TURNS}, options) {
    const found = need(view, requester, chat)
    const most = Number.isInteger(limit) && limit > 0 ? Math.min(limit, PAGE_TURNS) : PAGE_TURNS
    const units = unitsOf(found)
    const at = cursor => {
      const [kind, key] = decode(cursor)
      const place = units.findIndex(unit => unit.key[0] === kind && unit.key[1] === key)
      if (place < 0) throw invalid()
      return place
    }
    const back = (end, limit, room, always = true) =>
      collect(view, found, units, {start: end - 1, step: -1, limit, room, always})
    const forward = (start, limit, room, always = true) =>
      collect(view, found, units, {start, step: 1, limit, room, always})
    // Where the commands of the turn at this place end.
    const behind = place => {
      const runs = new Set(found.runs)
      let end = place + 1
      while (units[end]?.id && folded(view.run(units[end].id), runs)) end++
      return end
    }

    let turns, places, newer
    if (after != null) {
      const next = forward(at(after) + 1, most, PAGE_LENGTH)
      ;({turns, places} = next)
      newer = next.more
    } else if (around != null) {
      const end = behind(placeOf(view, units, around))
      // Half of the page lies before the turn and the rest after it. What one side lacks, the other takes.
      let older = back(end, Math.ceil(most / 2), PAGE_LENGTH / 2)
      const next = forward(end, most - older.turns.length, PAGE_LENGTH - older.size, false)
      if (older.turns.length + next.turns.length < most)
        older = back(end, most - next.turns.length, PAGE_LENGTH - next.size)
      turns = [...older.turns, ...next.turns]
      places = [...older.places, ...next.places]
      newer = next.more
    } else {
      const end = before != null ? at(before) : units.length
      ;({turns, places} = back(end, most, PAGE_LENGTH))
      newer = before != null
    }
    for (const turn of turns) {
      for (const said of [turn.ask, ...turn.steers.map(steer => steer.text), turn.answer])
        if (said) namedBy.set(said.id, chat)
    }

    const index = indexOf(view, chat)
    const busy = Boolean(index && index.state !== 'idle'),
      own = !found.opener
    const open = () => view.waiting({}).some(handoff => found.runs.includes(handoff.run))
    const queued = view.text('chatqueue_' + chat)?.text
    return {
      head: headOf(view, found, index, options),
      turns,
      before: places.length && places[0] > 0 ? encode(units[places[0]].key) : null,
      after: newer && places.length ? encode(units[places.at(-1)].key) : null,
      queue: queued ? JSON.parse(queued) : null,
      may: {send: own, steer: own && busy, archive: true, remove: !busy && !open()}
    }
  }

  // ------------------------------------------------------------------ the list
  // The asks and answers of a chat, the older first.
  function saidOf(view, found) {
    const runs = new Set(found.runs)
    const all = found.olds.map(old => oldSaid(found.row, old))
    for (const id of found.runs) {
      const run = view.run(id)
      if (!folded(run, runs)) all.push(saidIn(view, run))
    }
    return all.flatMap(({ask, answer}) => [ask?.text, answer?.text]).filter(Boolean)
  }

  // within leaves out the chats of other Universes, from the items and from every count.
  function list(view, requester, {cursor, limit = LIST, query, filter = 'open'} = {}, options = {}) {
    if (!FILTERS.includes(filter)) throw invalid()
    const most = Number.isInteger(limit) && limit > 0 ? Math.min(limit, LIST_MOST) : LIST
    const terms = typeof query === 'string' ? fold(query).split(/\s+/).filter(Boolean) : []
    const indexed = new Map(view.chats().map(entry => [entry.id, entry]))
    const times = new Map(view.rows('chats').map(row => [row.id, row.body.turns?.at(-1)?.at ?? 0]))
    for (const {id, at} of indexed.values()) times.set(id, at)
    let order = [...times].map(([id, at]) => ({id, at})).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))
    // The counts of the tabs come with the first page, over the chats that this reader may see.
    const counts = cursor == null ? countsOf(view, requester, order, indexed, terms, options.within) : null
    if (cursor != null) {
      const [at, id] = decode(cursor)
      order = order.filter(entry => entry.at < at || (entry.at === at && entry.id > id))
    }

    const items = []
    let next = null
    for (let i = 0; i < order.length; i++) {
      const {id} = order[i],
        index = indexed.get(id)
      // What can be told without the chat is told first, so that no more chats are read than the page needs.
      if (readMark(view, id).archived !== (filter === 'archived') && ['open', 'archived'].includes(filter)) continue
      if (['waiting', 'running'].includes(filter) && index?.state !== filter) continue
      const found = seen(view, requester, id)
      if (!found || options.within?.(id) === false) continue
      if (
        ['waiting', 'running', 'paused'].includes(filter) &&
        isPaused(newestRun(view, found)) !== (filter === 'paused')
      )
        continue
      let line
      if (terms.length) {
        const said = hits(view, found, terms)
        if (!said) continue
        line = cut(
          said
            .flatMap(text => text.split('\n'))
            .find(text => fold(text).includes(terms[0]))
            .trim(),
          200
        )
      }
      items.push({...headOf(view, found, index, options), ...(line !== undefined && {line})})
      if (items.length === most) {
        if (i < order.length - 1) next = encode([order[i].at, id])
        break
      }
    }
    return {items, next, ...(counts && {counts})}
  }

  // What the chat says, or null where a word of the search is nowhere in it.
  function hits(view, found, terms) {
    const said = [titleOf(view, found), ...saidOf(view, found)]
    const all = fold(said.join('\n'))
    return terms.every(term => all.includes(term)) ? said : null
  }

  // open, running, waiting, paused and archived count what a search finds. total counts every chat, open and archived.
  function countsOf(view, requester, order, indexed, terms, within) {
    const counts = {open: 0, running: 0, waiting: 0, paused: 0, archived: 0, total: {open: 0, archived: 0}}
    for (const {id} of order) {
      const found = seen(view, requester, id)
      if (!found || within?.(id) === false) continue
      const group = found.mark.archived ? 'archived' : 'open'
      counts.total[group]++
      if (terms.length && !hits(view, found, terms)) continue
      counts[group]++
      // Running, Waiting and Paused show a chat whether it is archived or not.
      const state = isPaused(newestRun(view, found)) ? 'paused' : indexed.get(id)?.state
      if (state && state !== 'idle') counts[state]++
    }
    return counts
  }

  // ------------------------------------------------------------------ one text
  // The text that a turn of this chat names by the ID: {text}, or null where none does.
  function textIn(view, found, id) {
    for (const old of found.olds) {
      for (const said of Object.values(oldSaid(found.row, old))) if (said?.id === id) return {text: said.text}
    }
    const runs = new Set(found.runs)
    for (const key of found.runs) {
      const run = view.run(key)
      if (folded(run, runs)) continue
      const {ask, answer} = saidIn(view, run)
      if (ask?.id === id) return {text: ask.text}
      if (answer?.id === id) return {text: answer.text}
      if (run.steers.some(steer => steer.text === id)) return {text: view.text(id).text}
    }
    return null
  }

  function text(view, requester, {id, from = 0, to}) {
    if (typeof id !== 'string' || !Number.isInteger(from) || from < 0 || (to != null && !Number.isInteger(to)))
      throw invalid()
    const look = chat => {
      const found = seen(view, requester, chat)
      return found && textIn(view, found, id)
    }
    const hint = namedBy.get(id)
    let held = hint === undefined ? null : look(hint)
    if (!held) {
      const chats = new Set([...view.chats().map(entry => entry.id), ...view.rows('chats').map(row => row.id)])
      for (const chat of chats) {
        held = look(chat)
        if (held) {
          namedBy.set(id, chat)
          break
        }
      }
    }
    if (!held) throw notFound()
    const all = held.text ?? ''
    const start = Math.min(from, all.length)
    const end = whole(all, Math.max(start, Math.min(to ?? all.length, start + TEXT_LENGTH, all.length)))
    return {id, from: start, to: end, length: all.length, text: held.text === null ? null : all.slice(start, end)}
  }

  return Object.freeze({
    list,
    page,
    text,
    head(view, requester, chat, options) {
      return headOf(view, need(view, requester, chat), indexOf(view, chat), options)
    },
    sees: (view, requester, chat) => seen(view, requester, chat) !== null,
    // The runs that are turns of the conversation. The caller judges who may read them.
    forContext(view, chat) {
      const held = view.chat(chat)
      if (!held || hidden(readMark(view, chat), view.row('chats', chat))) return []
      return held.runs.filter(id => ['turn', 'child'].includes(view.run(id).kind))
    },
    origin(view, requester, {chat, turn, id}) {
      const found = seen(view, requester, chat)
      if (!found) return null
      const old = found.olds.find(old => old.turn === turn)
      const run = old ? null : found.runs.find(key => turnIdOf(view.run(key)) === turn)
      return old || run ? values().origin(view, {chat, turn: old ?? run, id}) : null
    }
  })
}
