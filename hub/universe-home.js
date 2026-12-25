// @ts-check
// Where each thing belongs. Every chat, note, goal, schedule, workflow, entry and lesson has one home Universe, and
// this file alone says which. A pure part: it reads the view it is given and writes nothing. A row that names 'none'
// belongs to the first Universe of this computer. With no first Universe known, 'none' stays 'none'.

// A view may be a part of the journal's: what it cannot tell reads as not there.
/** @typedef {any} View */
/** @typedef {any} Row */

// What was found last for a view: the ID, or the state of the table that holds no first one. A list asks once for
// every row, and reading the table copies all of it.
const found = new WeakMap()
const isFirst = row =>
  row?.kind === 'universe' && row.body?.origin === 'local' && row.body.first === true && row.status !== 'deleted'

/** @param {View} view */
function firstRow(view) {
  const last = found.get(view)
  const held = last?.id ? view.row('universes', last.id) : null
  if (isFirst(held)) return held
  const state = view
    .heads?.('universes')
    .map(one => one.id + ' ' + one.revision + ' ' + one.status)
    .join()
  if (state !== undefined && last?.none === state) return null
  const row = (view.rows?.('universes') ?? []).find(isFirst) ?? null
  found.set(view, row ? {id: row.id} : {none: state})
  return row
}

/** @param {View} view @returns {string | null} */
export const firstUniverse = view => firstRow(view)?.id ?? null

// The Universe that a stored name stands for. A row or run of another account, a member's, has no Universe.
/** @param {View} view @param {string | null | undefined} universe @param {string} [account] @returns {string} */
function resolvedIn(view, universe, account) {
  if (universe && universe !== 'none') return universe
  const first = firstRow(view)
  return first && (account === undefined || first.account === account) ? first.id : 'none'
}

/** @param {View} view @param {Row} row @returns {string} */
export function homeOf(view, row) {
  if (row.kind === 'universe') return row.id
  if (row.kind === 'universe-entry') return row.universe
  if (row.kind === 'chat') return homeOfChat(view, row.id)
  // A file follows its chat or its note.
  if (row.kind === 'file' || row.kind === 'media') {
    if (row.body?.chat) return homeOfChat(view, row.body.chat)
    const note = row.body?.note ? view.row('notes', row.body.note) : null
    if (note) return homeOf(view, note)
  }
  return resolvedIn(view, row.universe, row.account)
}

/** @param {View} view @param {string} chat @returns {string} */
export function homeOfChat(view, chat) {
  const text = view.text?.('chatmark_' + chat)?.text
  const moved = text ? JSON.parse(text).universe : undefined
  const id = view.chat?.(chat)?.runs[0]
  const first = id ? view.run?.(id) : null
  return resolvedIn(view, moved ?? first?.universe, first?.account ?? view.row('chats', chat)?.account)
}

/** @param {View} view @param {string} runId @returns {string} */
export function homeOfRun(view, runId) {
  const run = view.run(runId)
  return resolvedIn(view, run?.universe, run?.account)
}

/** @param {View} view @param {string} id */
export function isThere(view, id) {
  const row = id === 'none' ? null : view.row('universes', id)
  return row?.kind === 'universe' && (row.status === 'known' || row.status === 'locked')
}

// The computers that a Universe is kept to: 'none' where it has them all, or is not there.
/** @param {View} view @param {string} id @returns {'none' | string[]} */
export const computersIn = (view, id) =>
  isThere(view, id) ? (view.row('universes', id).restrictedTo ?? 'none') : 'none'

// The computers that hold a row. The first Universe's list holds its entries alone, as before there were others, so that
// nothing from before is hidden by it. The list of any other holds all that is in it. The coordinator keeps the store,
// so it is never left out of what is no entry: as a target for work it stays left out (hub/engine-gate.js).
/** @param {View} view @param {Row} row @param {string | null} [coordinator] @returns {'none' | string[]} */
export function computersOf(view, row, coordinator = null) {
  const home = homeOf(view, row)
  const entry = row.kind === 'universe' || row.kind === 'universe-entry'
  if (entry) return computersIn(view, home)
  const only = home === firstUniverse(view) ? 'none' : computersIn(view, home)
  return only === 'none' || !coordinator || only.includes(coordinator) ? only : [...only, coordinator]
}

// Whether what has this home is of this Universe. With no first Universe known, what names none is of whichever is asked.
/** @param {View} view @param {string} universe @param {string} home */
export const belongs = (view, universe, home) => home === universe || (home === 'none' && !firstUniverse(view))

// ---------------------------------------------------------------- what a row or a run is written with
// The first Universe is written as 'none', so the store has one form for it.
/** @param {View} view @param {string | null | undefined} universe */
export const written = (view, universe) =>
  !universe || universe === 'none' || universe === firstUniverse(view) ? 'none' : universe

// What a row that this run makes takes.
/** @param {View} view @param {string | null | undefined} runId */
export const writtenIn = (view, runId) => written(view, runId ? view.run(runId)?.universe : null)

// The Universe of a run that opens, in this order: the workflow's row, the row of about, the chat, the run above,
// what the page sent.
/**
 * @param {View} view
 * @param {{automation?: string | null, about?: {kind: string, id: string} | null, chat?: string | null,
 *   parent?: string | null, page?: string | null}} from
 */
export function openingHome(view, {automation = null, about = null, chat = null, parent = null, page = null}) {
  const rows = [
    automation ? view.row('automations', automation) : null,
    about ? view.row(about.kind + 's', about.id) : null
  ]
  const row = rows.find(Boolean)
  if (row) return written(view, row.universe)
  const mark = chat ? view.text('chatmark_' + chat)?.text : null
  const known =
    chat &&
    (view.chat(chat)?.runs.length || view.row('chats', chat) || (mark && JSON.parse(mark).universe !== undefined))
  if (known) return written(view, homeOfChat(view, chat))
  if (parent) return written(view, view.run(parent)?.universe)
  return written(view, page)
}

// ---------------------------------------------------------------- the boundary of a run
// Whether the person named this in what they asked. Only the run that nothing else opened was asked by the person: the
// input of a run below it is written by a model.
function named(view, run, item) {
  let root = run
  while (root.parent) root = view.run(root.parent)
  if (root.requester?.origin !== 'none' || root.draftedBy?.kind === 'connection') return false
  const operation = view.operation(root.operation)
  const text = operation ? view.text(operation.input)?.text : null
  const references = text ? (JSON.parse(text).references ?? []) : []
  return references.some(
    ({kind, id}) =>
      (kind === item.kind && id === item.id) ||
      (item.kind === 'universe-entry' && kind === 'universe' && id === item.universe) ||
      (kind === 'note' && item.kind === 'media' && id === item.body?.note) ||
      (kind === 'chat' && (item.kind === 'file' || item.kind === 'media') && id === item.body?.chat) ||
      (kind === 'diagram' && item.kind === 'note' && !!item.body?.diagrams?.some(one => one.id === id))
  )
}

// Whether a model or program that works in this run finds, opens and changes this item.
/** @param {View} view @param {string} runId @param {Row} item */
export function within(view, runId, item) {
  const run = view.run(runId)
  if (!run || !item) return false
  const home = homeOfRun(view, runId)
  if (homeOf(view, item) === home && (home === 'none' || isThere(view, home))) return true
  if (item.kind === 'universe-entry' && item.body?.everywhere === true) return true
  return named(view, run, item)
}
