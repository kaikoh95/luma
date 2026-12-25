// Contract 5.23, what a lesson is: which chat teaches, the switch, where the lesson goes, the entry and its undo.
// Pure: no model, no journal and no clock of its own. The entry itself is made by recordLesson of today's
// hub/universe.js, whose rules stay. This file has no type check, because that file holds model instructions.
import {randomUUID} from 'node:crypto'
import {recordLesson} from './universe.js'
import {termsOf} from './universe-index.js'

const proved = ['read_back', 'confirmed_by_device']
// A receipt of these proves no outcome that may teach: the answer itself, the clipboard, a draft, a capture, a page.
const actionsOut = /^(luma\.ask$|clipboard\.|desktop\.|screens\.|media\.|browser\.|beam\.|web\.)|\.draft(\.|$)/
const targetsOut = ['draft', 'media', 'tab', 'address']
const tableOf = kind => (kind === 'universe-entry' ? 'universes' : kind === 'media' ? 'media' : kind + 's')
// A run in one of these has ended for good.
export const ENDED = ['done', 'reported', 'denied', 'unavailable', 'stopped', 'failed']
export const LESSON_KINDS = ['correction', 'way', 'preference']
// How much of the person's own words is read: so many of their last messages, so much of each.
const MESSAGES = 6,
  MOST_OF_A_MESSAGE = 1000

const teaches = (view, receipt) =>
  proved.includes(receipt.proof) &&
  !actionsOut.test(receipt.action) &&
  !targetsOut.includes(receipt.target.kind) &&
  view.row(tableOf(receipt.target.kind), receipt.target.id)?.withheld !== true

// A turn of the owner's own: never a connection, a member, a guest or a run that nobody typed.
export function ownTurn(view, run) {
  const {requester} = run
  if (requester.kind === 'connection' || requester.origin !== 'none') return false
  if (requester.kind === 'coordinator') return true
  return requester.kind === 'web' && view.operation(run.operation)?.admission?.standing === 'owner'
}

// The words of one turn, or null where they may not teach: local only, with an attached file, after text from outside,
// about something withheld, or kept to a computer.
export function wordsOfTurn(view, run, credential) {
  if (!ENDED.includes(run.state) || run.learn === false || (run.restrictedTo ?? 'none') !== 'none') return null
  const {text, references = [], local_only} = JSON.parse(view.text(view.operation(run.operation).input).text)
  if (local_only === true || typeof text !== 'string' || !text.trim() || credential(text)) return null
  if (
    references.some(({kind, id}) => ['file', 'media'].includes(kind) || view.row(tableOf(kind), id)?.withheld === true)
  )
    return null
  return text.slice(0, MOST_OF_A_MESSAGE)
}

export const turnsOf = (view, chat) =>
  (view.chat(chat)?.runs ?? [])
    .map(id => view.run(id))
    .filter(run => run && run.kind === 'turn' && !run.parent && view.operation(run.operation)?.action === 'luma.ask')

// taught(view, chat) -> {ok:true, run, messages:[{id, text}], evidence:[{receipt, action, target, revision, machine}]}
// or {ok:false, why}. A chat teaches only with a sign of something new: the person wrote again after an answer, they
// stopped or steered, or an action failed and then succeeded with proof.
export function taught(view, chat, credential = () => false) {
  const no = why => ({ok: false, why})
  const all = turnsOf(view, chat)
  const turns = all.filter(run => ownTurn(view, run))
  if (!turns.length) return no(all.at(-1)?.requester.kind === 'connection' ? 'connection' : 'requester')

  const failed = new Set()
  let recovered = false
  const evidence = []
  const messages = []
  for (const run of turns) {
    const text = wordsOfTurn(view, run, credential)
    for (const step of view.steps(run.id)) {
      if (step.state === 'failed') failed.add(step.action)
      const receipt = step.receipt
      if (!receipt || !teaches(view, receipt)) continue
      recovered ||= failed.has(step.action)
      if (text === null) continue
      const {id, action, target, revision} = receipt
      evidence.push({
        receipt: id,
        action,
        target: {kind: target.kind, id: target.id},
        revision: revision ?? target.revision ?? null,
        ...(step.machine && {machine: step.machine})
      })
    }
    if (text === null) continue
    messages.push({id: run.id, text})
  }
  if (!messages.length) return no('learn')
  const again = turns.slice(0, -1).some(run => run.state === 'done')
  const steered = turns.some(run => run.stop || run.steers?.length)
  if (!again && !steered && !recovered) return no('sign')

  const said = messages.slice(-MESSAGES)
  for (const {id} of said)
    evidence.push({receipt: id, action: 'message', target: {kind: 'chat', id: chat}, revision: null})
  return {ok: true, run: said.at(-1).id, messages: said, evidence}
}

// The switch: on in every Universe, except where the person switched it off.
export const mayLearn = universe => universe?.learning !== false

export const eventOf = ({digest, workspace, run}) =>
  'les_' +
  digest(['lesson', workspace, run])
    .replace(/^sha256:/, '')
    .slice(0, 32)

// read: the Universe of each entry that the chat read. open: the Universes that are open, learning true where each may
// learn. Two graphs are never two destinations.
export function destinationOf({read, open}) {
  const may = open.filter(one => one.learning)
  const sources = [...new Set(read)]
  if (sources.length === 1) {
    const source = open.find(one => one.id === sources[0])
    return source?.learning ? {universe: source.id} : {none: source ? 'off' : 'closed'}
  }
  if (sources.length > 1) return sources.some(id => may.some(one => one.id === id)) ? {pending: true} : {none: 'off'}
  if (may.length === 1) return {universe: may[0].id}
  return may.length ? {pending: true} : {none: open.length ? 'off' : 'closed'}
}

// The lessons of a graph that are nearest to the words, best first.
export function nearest(graph, words, most = 3) {
  const terms = new Set(termsOf(words))
  return graph.entries
    .filter(entry => entry.learning && entry.use === 'reference' && entry.apply !== 'asked')
    .map(entry => ({entry, hits: termsOf(entry.title + ' ' + entry.text).filter(term => terms.has(term)).length}))
    .filter(one => one.hits)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, most)
    .map(({entry}) => ({id: entry.id, title: entry.title, text: entry.text}))
}

// One of Luma's own that nobody touched: the only kind that may be replaced or undone.
const untouched = entry => !!entry?.learning && !entry.learning.edited && entry.use === 'reference' && !entry.original

// It adds or renews one entry. Two fields more stay in the sealed document for the undo: was, what an update
// replaced, and theme, the theme that this lesson made.
export function fileLesson(graph, {lesson, event, run, chat, machine, evidence, credential}) {
  if (!lesson) return null
  const proof = evidence.find(one => one.receipt === lesson.evidence)
  const tags = (lesson.tags ?? []).slice(0, 5)
  const theme = lesson.theme || null
  if (!proof || [lesson.title, lesson.text, theme, ...tags].some(text => text && credential(text))) return null
  const text = lesson.text.slice(0, 1200).trim()
  const more = {
    event,
    machine,
    revision: proof.revision,
    ...(LESSON_KINDS.includes(lesson.kind) && {kind: lesson.kind})
  }
  const replaced = lesson.replaces ? graph.entries.find(entry => entry.id === lesson.replaces) : null
  if (replaced && untouched(replaced)) {
    if (replaced.text === text) return null
    const {learning, source, title, changedAt} = replaced
    const date = new Date().toISOString()
    Object.assign(replaced, {
      title: lesson.title.trim() || title,
      text,
      source: 'chats/' + chat,
      changedAt: date,
      learning: {
        action: 'Updated',
        date,
        turn: run,
        evidence: lesson.evidence,
        previous: replaced.text,
        ...more,
        was: {learning, source, title, ...(changedAt && {changedAt})}
      }
    })
    return {entry: replaced.id, action: 'Updated', previous: {revision: learning.revision ?? null}}
  }
  // What a person edited is never overwritten: the new lesson stands beside it, and goes along only when mentioned.
  const proposed = !!replaced
  const before = new Map(graph.entries.map(entry => [entry.id, {learning: entry.learning, source: entry.source}]))
  const themes = graph.themes.length
  const value = {title: lesson.title, text, evidence: lesson.evidence}
  const record = title =>
    recordLesson(graph, {...value, title}, {theme, tags}, {requestedTarget: machine, turnId: run, chatId: chat})
  const entry =
    record(lesson.title) ?? (proposed ? record(lesson.title + ' (suggested ' + randomUUID().slice(0, 4) + ')') : null)
  if (!entry) return null
  const was = before.get(entry.id)
  Object.assign(entry.learning, more, was ? {was} : {})
  if (proposed) entry.apply = 'asked'
  if (graph.themes.length > themes) entry.learning.theme = graph.themes.at(-1).id
  return {
    entry: entry.id,
    action: entry.learning.action,
    previous: was ? {revision: was.learning.revision ?? null} : null
  }
}

// value is the value of the event: {event, entry, action}. Only an entry that is still as the event left it is undone.
export function undoLesson(graph, value) {
  const entry = graph.entries.find(one => one.id === value.entry)
  const learning = entry?.learning
  if (!learning || learning.event !== value.event || !untouched(entry)) return {ok: false, code: 'edited'}
  if (learning.action === 'Updated') Object.assign(entry, {text: learning.previous, ...learning.was})
  else {
    graph.entries = graph.entries.filter(one => one !== entry)
    if (graph.edges) graph.edges = graph.edges.filter(edge => edge.from !== entry.id && edge.to !== entry.id)
    if (learning.theme && !graph.entries.some(one => one.themes.includes(learning.theme)))
      graph.themes = graph.themes.filter(theme => theme.id !== learning.theme)
  }
  return {ok: true}
}

// The lessons whose evidence is one of these and that nobody edited go along only when mentioned.
export function withdrawSource(graph, receipts) {
  const gone = graph.entries.filter(
    ({learning, apply}) => learning && !learning.edited && apply !== 'asked' && receipts.includes(learning.evidence)
  )
  for (const entry of gone) entry.apply = 'asked'
  return gone.map(entry => entry.id)
}
