// @ts-check
// What a model or program that works in a run of the owner's finds, opens and changes. Every place where a run can
// reach something asks here. A pure part: it reads the view it is given and writes nothing. A press by the person on a
// page and a connected program's own reading by grant are not asked (the callers, and inReach).
import {fromConnection} from './engine-contract.js'
import {belongs, firstUniverse, homeOf, homeOfRun, isThere, within} from './universe-home.js'

/** @typedef {any} View */
/** @typedef {any} Row */

/** @param {View} view @param {string} runId */
export function universeGone(view, runId) {
  const home = homeOfRun(view, runId)
  return home !== 'none' && !isThere(view, home)
}

// Whether a row is of the run's own Universe. With no first Universe known, a run of the first one still has every
// entry, as before there were others.
/** @param {View} view @param {string} runId @param {Row} row */
export function inUniverse(view, runId, row) {
  if (!row) return false
  const home = homeOfRun(view, runId)
  const entry = row.kind === 'universe' || row.kind === 'universe-entry'
  if (home === 'none' && entry && !firstUniverse(view)) return true
  return belongs(view, home, homeOf(view, row)) && (home === 'none' || isThere(view, home))
}

const matches = ({kind, id}, item) =>
  (kind === item.kind && id === item.id) ||
  (item.kind === 'universe-entry' && kind === 'universe' && id === item.universe) ||
  (kind === 'note' && item.kind === 'media' && id === item.body?.note) ||
  (kind === 'chat' && (item.kind === 'file' || item.kind === 'media') && id === item.body?.chat) ||
  (kind === 'diagram' && item.kind === 'note' && !!item.body?.diagrams?.some(one => one.id === id))

// What the person put with @ into the stored steps of a workflow, for the runs of that workflow and those below them.
// A step whose words a connected program wrote, or nobody can tell, names nothing.
function inSteps(view, run, item) {
  for (let one = run; one; one = one.parent ? view.run(one.parent) : null) {
    if (!one.automation) continue
    const steps = JSON.parse(view.text(one.automation.steps).text)
    const named = step =>
      step.writer !== 'unproven' &&
      !step.writer?.startsWith('connection:') &&
      step.references?.some(reference => matches(reference, item))
    if (steps.some(named)) return true
  }
  return false
}

// The chat that the run works in, and its files: what was said there goes along anyway.
const inOwnChat = (run, item) =>
  !!run.chat &&
  ((item.kind === 'chat' && item.id === run.chat) ||
    ((item.kind === 'file' || item.kind === 'media') && item.body?.chat === run.chat))

/** @param {View} view @param {any} requester @param {string} runId @param {Row} item */
export function inReach(view, requester, runId, item) {
  if (!item) return false
  if (fromConnection(requester)) return true
  const run = view.run(runId)
  if (!run) return false
  if (inUniverse(view, runId, item)) return true
  if (inOwnChat(run, item) || inSteps(view, run, item)) return true
  // A run whose Universe is gone gets nothing by itself, also what is used everywhere.
  const everywhere = item.body?.everywhere === true && universeGone(view, runId)
  return within(view, runId, everywhere ? {...item, body: {...item.body, everywhere: false}} : item)
}

// The view of a turn whose run is not written yet: its first call is made before the append that opens it.
/**
 * @param {View} view
 * @param {{run: string, requester: any, chat?: string | null, universe?: string | null, drafted?: any,
 *   references?: any[] | null}} opening
 * @returns {View}
 */
export function openingView(view, {run, requester, chat = null, universe = 'none', drafted = null, references}) {
  if (view.run(run)) return view
  const asked = 'opening:' + run
  const held = {
    id: run,
    universe,
    account: requester.account.id,
    requester,
    parent: null,
    chat,
    operation: asked,
    draftedBy: drafted
  }
  return {
    ...view,
    run: id => (id === run ? held : view.run(id)),
    operation: id => (id === asked ? {input: asked} : view.operation(id)),
    text: id => (id === asked ? {text: JSON.stringify({references: references ?? []})} : view.text(id))
  }
}
