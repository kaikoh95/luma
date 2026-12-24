// What a lesson is (Contract 5.23): which run teaches, the switch, where the lesson goes, the entry and its undo.
// Pure: no model, no journal and no clock of its own. The entry itself is made by recordLesson of today's
// hub/universe.js, whose rules stay. This file has no type check, because that file holds model instructions.
import {recordLesson} from './universe.js'

const proved = ['read_back', 'confirmed_by_device']
// A receipt of these proves no outcome that may teach: the answer itself, the clipboard, a draft, a capture, a page.
const actionsOut = /^(luma\.ask$|clipboard\.|desktop\.|screens\.|media\.|browser\.|beam\.|web\.)|\.draft(\.|$)/
const targetsOut = ['draft', 'media', 'tab', 'address']
const tableOf = kind => (kind === 'universe-entry' ? 'universes' : kind === 'media' ? 'media' : kind + 's')

const teaches = (view, receipt) =>
  proved.includes(receipt.proof) &&
  !actionsOut.test(receipt.action) &&
  !targetsOut.includes(receipt.target.kind) &&
  view.row(tableOf(receipt.target.kind), receipt.target.id)?.withheld !== true

// taught(view, run) -> {ok:true, evidence:[{receipt, action, target, revision}]} | {ok:false, why}. run is the ID.
export function taught(view, run) {
  const no = why => ({ok: false, why})
  const row = view.run(run)
  if (row?.state !== 'done') return no('state')
  const {requester} = row
  if (requester.kind === 'connection' || requester.origin !== 'none') return no('connection')
  const operation = view.operation(row.operation)
  const own =
    requester.kind === 'coordinator' || (requester.kind === 'web' && operation?.admission?.standing === 'owner')
  if (!own) return no('requester')
  if (row.parent) return no('child')
  if (JSON.parse(view.text(operation.input).text).local_only === true) return no('local_only')
  if (row.learn === false) return no('learn')
  const evidence = view
    .steps(run)
    .map(step => step.receipt)
    .filter(receipt => receipt && teaches(view, receipt))
    .map(({id, action, target, revision}) => ({
      receipt: id,
      action,
      target: {kind: target.kind, id: target.id},
      revision: revision ?? target.revision ?? null
    }))
  return evidence.length ? {ok: true, evidence} : no('proof')
}

// The switch. An opt-out always wins, and after the release learning goes on only where it ran, on the same route.
export const mayLearn = ({universe, ran, sameRoute, release}) =>
  universe.learning !== false && (!release || (ran === true && sameRoute === true))

export const eventOf = ({digest, workspace, run}) =>
  'les_' +
  digest(['lesson', workspace, run])
    .replace(/^sha256:/, '')
    .slice(0, 32)

// read: the Universe of each entry that the run read. open: the Universes that are open, learning true where each may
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

// It changes the graph through recordLesson and adds event, machine and revision to learning. Two fields more stay in
// the sealed document for the undo: was, the learning and the source that an update replaced, and theme, the theme
// that this lesson made.
export function fileLesson(graph, {lesson, event, run, chat, machine, evidence, credential}) {
  if (!lesson) return null
  const proof = evidence.find(one => one.receipt === lesson.evidence)
  const tags = (lesson.tags ?? []).slice(0, 5)
  const theme = lesson.theme || null
  if (!proof || [lesson.title, lesson.text, theme, ...tags].some(text => text && credential(text))) return null
  const before = new Map(graph.entries.map(entry => [entry.id, {learning: entry.learning, source: entry.source}]))
  const themes = graph.themes.length
  const entry = recordLesson(
    graph,
    {title: lesson.title, text: lesson.text.slice(0, 1200), evidence: lesson.evidence},
    {theme, tags},
    {requestedTarget: machine, turnId: run, chatId: chat}
  )
  if (!entry) return null
  const was = before.get(entry.id)
  Object.assign(entry.learning, {event, machine, revision: proof.revision}, was ? {was} : {})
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
  if (!learning || learning.event !== value.event || learning.edited || entry.use !== 'reference' || entry.original)
    return {ok: false, code: 'edited'}
  if (learning.action === 'Updated') Object.assign(entry, {text: learning.previous, ...learning.was})
  else {
    graph.entries = graph.entries.filter(one => one !== entry)
    if (graph.edges) graph.edges = graph.edges.filter(edge => edge.from !== entry.id && edge.to !== entry.id)
    if (learning.theme && !graph.entries.some(one => one.themes.includes(learning.theme)))
      graph.themes = graph.themes.filter(theme => theme.id !== learning.theme)
  }
  return {ok: true}
}

// The lessons whose evidence is one of these receipts and that nobody edited are only mentioned from now on.
export function withdrawSource(graph, receipts) {
  const gone = graph.entries.filter(
    ({learning, apply}) => learning && !learning.edited && apply !== 'mention' && receipts.includes(learning.evidence)
  )
  for (const entry of gone) entry.apply = 'mention'
  return gone.map(entry => entry.id)
}
