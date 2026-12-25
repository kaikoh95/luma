// @ts-check
// The one walk: what of the owner's own things goes along with a request. Every message, call, goal, schedule, step
// and task uses it. Pure but for systemFile, and it holds no model instructions.
import {lstatSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {linesOf} from './relations.js'
import {nextOf} from './schedule-times.js'
import {markOf, ofConnection} from './step-marks.js'
import {cut, fromOutside, noteTitle, termsOf, transcriptsOf, wordsOf} from './universe-index.js'

// What the named, the standing and the relevant items of one request hold together, in bytes of title and text.
export const UNIVERSE_BYTES = 16000
// How many items go along whole, how much of one long note, and how many titles of what nearly fits.
export const MOST_ITEMS = 8
const MOST_OF_A_NOTE = 4000
const MOST_NEAR = 24
const NEAR_BYTES = 2000
const DAY = 86400000
// How many workflows are offered, and what they hold together.
const MOST_WORKFLOWS = 3
const OFFER_BYTES = 1500
// The newest preferences that Luma learned go along each time, for they match no word of a request.
const MOST_PREFERENCES = 5
const PREFERENCE_BYTES = 1000

/** @param {{kind: string, id: string}} reference the reference that the word @System makes */
export const isSystem = ({kind, id}) => kind === 'universe-entry' && id === 'system'

export const sizeOf = row => Buffer.byteLength(row.title ?? '') + Buffer.byteLength(row.body.text ?? '')
const bytes = value => Buffer.byteLength(JSON.stringify(value))

// The request without its drawings and its own mentions, which count as named and not by their words.
const plain = request =>
  String(request || '')
    .replace(/^```luma-diagram\r?\n[\s\S]*?^```[ \t]*\r?$/gm, '')
    .replace(/@(?:Universe|Note)\[[^\]]*\]/g, '')

// A word is rare in at most three rows, or in under one of twenty.
const rareIn = (found, total) => term => found.get(term) <= Math.max(3, total * 0.05)

// Whether an item goes along whole: its title, a tag or a theme stands in the request, or at least half of the words
// of its title do and one of them is rare, or three rare words of its text do.
function fits({title, tags}, hit, stands, rare) {
  if (stands(title) || tags.some(stands)) return true
  const named = termsOf(title).length
  if (named && hit.title.size * 2 >= named && [...hit.title].some(rare)) return true
  return [...hit.body].filter(rare).length >= 3
}

// By score. Where two are within a tenth of each other, the newer comes first.
function ranked(list) {
  const when = one => new Date(one.at ?? 0).getTime()
  list.sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : 1))
  const out = []
  for (let i = 0; i < list.length; ) {
    let end = i + 1
    while (end < list.length && list[end].score >= list[i].score * 0.9) end++
    out.push(...list.slice(i, end).sort((a, b) => when(b) - when(a)))
    i = end
  }
  return out
}

// The days that a request names, as dates of the person's zone: yesterday, a day of the week, a date, in the person's
// language and in English.
function daysIn(request, now, zone, locale) {
  const date = new Intl.DateTimeFormat('en-CA', {timeZone: zone, dateStyle: 'short'})
  const said = ' ' + wordsOf(request).join(' ') + ' '
  const has = words => said.includes(' ' + wordsOf(words).join(' ') + ' ')
  const days = new Set(String(request).match(/\b\d{4}-\d{2}-\d{2}\b/g))
  for (const language of new Set([locale, 'en-GB', 'en-US'])) {
    const relative = new Intl.RelativeTimeFormat(language, {numeric: 'auto'})
    const weekday = new Intl.DateTimeFormat(language, {weekday: 'long', timeZone: zone})
    const month = new Intl.DateTimeFormat(language, {day: 'numeric', month: 'long', timeZone: zone})
    for (const n of [-1, 0, 1]) if (has(relative.format(n, 'day'))) days.add(date.format(now + n * DAY))
    for (let n = -6; n <= 7; n++) if (has(weekday.format(now + n * DAY))) days.add(date.format(now + n * DAY))
    for (let n = -183; n <= 182; n++) if (has(month.format(now + n * DAY))) days.add(date.format(now + n * DAY))
  }
  return {days, of: at => (at ? date.format(new Date(at)) : null)}
}

// The passages of a long text that hold the words, in their order, in at most so many bytes.
function passages(text, terms, most) {
  const stems = terms.map(term => ([...term].length >= 6 ? [...term].slice(0, -2).join('') : term))
  const parts = text.split(/\n[ \t]*\n/).flatMap(part => part.match(/[\s\S]{1,1000}/g) ?? [])
  const weighed = parts.map((part, at) => {
    const lower = cut(part)
    return {at, part, hits: stems.filter(stem => lower.includes(stem)).length}
  })
  let room = most
  const taken = new Set()
  // The first passage names what the text is about.
  for (const {at, part} of [weighed[0], ...weighed.filter(one => one.hits).sort((a, b) => b.hits - a.hits)]) {
    if (taken.has(at) || Buffer.byteLength(part) + 4 > room) continue
    room -= Buffer.byteLength(part) + 4
    taken.add(at)
  }
  return parts.filter((_, at) => taken.has(at)).join('\n…\n')
}

const day = at => (at ? {date: new Date(at).toISOString().slice(0, 10)} : {})

const nextRun = (view, row) => {
  const marks = view.text('timing_' + row.id)
  return nextOf(row, marks ? JSON.parse(marks.text) : null)
}

// The title of the workflow that a schedule names, where this reader may have it.
function titleOf(view, automation, allowed) {
  const row = view.row('automations', automation)
  return row && allowed(row) ? (row.title ?? '') : ''
}

// What is told of one row: what goes along by itself, and what a list of goals or schedules gives.
export function toldOf(view, row, {terms, allowed} = /** @type {any} */ ({terms: [], allowed: () => false})) {
  const {body, title} = row
  if (row.kind === 'universe-entry') return {title, text: body.text, ...day(body.at)}
  if (row.kind === 'note') {
    // A recording that is kept to a computer stays out of what goes along by itself.
    const heard = transcriptsOf(view, row).filter(one => one.restrictedTo === 'none' && allowed(one))
    const whole = [body.text, ...heard.map(one => one.body.transcript)].join('\n\n')
    const long = Buffer.byteLength(whole) > MOST_OF_A_NOTE
    return {
      title: noteTitle(view, row),
      text: long ? passages(whole, terms, MOST_OF_A_NOTE) : whole,
      ...(long && {part: true, id: row.id}),
      ...day(body.updatedAt)
    }
  }
  if (row.kind === 'goal')
    return {
      title,
      brief: body.brief,
      evidence: body.evidence,
      state: body.status,
      attempt: body.attempt,
      ...day(body.createdAt)
    }
  const template = body.template ?? {}
  const next = nextRun(view, row)
  return {
    title,
    repeats: body.timing,
    ...(next ? {next} : {stands: body.reason ?? body.status}),
    asks: template.input?.text ?? titleOf(view, template.input?.automation, allowed)
  }
}

const tables = {
  universes: 'universe-entry',
  notes: 'note',
  goals: 'goal',
  schedules: 'schedule',
  automations: 'automation'
}

// A workflow that Luma may start by itself: none that is switched off, none with words or a step of a connection, and
// for a run that nobody watches none that asks a person.
const mayStart = (row, unattended) =>
  row.status !== 'deleted' &&
  row.byItself !== false &&
  !fromOutside(row) &&
  !row.body.nodes.some(node => ofConnection(markOf(row, node.id).writer)) &&
  !(unattended && row.body.nodes.some(node => node.kind === 'human'))

// The workflows that fit: those that the request names first. One that cannot start now is told to the person alone.
function workflowsOf(view, offers, fitting, named, out) {
  const offered = []
  let room = OFFER_BYTES
  const rows = [...named, ...ranked(fitting).map(one => one.row)]
  for (const row of new Set(rows)) {
    if (offered.length >= MOST_WORKFLOWS) break
    if (!mayStart(row, offers.unattended)) continue
    const blocked = offers.blocked(row)
    if (blocked) {
      out(row, blocked)
      continue
    }
    const value = {
      id: row.id,
      revision: row.revision,
      title: row.title,
      steps: row.body.nodes.filter(node => node.kind === 'step' || node.kind === 'human').map(node => node.title),
      human: row.body.nodes.some(node => node.kind === 'human')
    }
    if (bytes(value) > room) continue
    room -= bytes(value)
    offered.push({row, value})
  }
  return offered
}

/**
 * The one other Universe that clearly holds what a request is about: at least two things of it fit the words, none of
 * this one does, and none of a third one. Only the index is read, and no model.
 * @param {{index: any, view: any, request: string, here: string, home: (row: any) => string,
 *   may: (row: any) => boolean}} of home says the Universe of a row, may whether the asker reads it
 * @returns {string | null}
 */
export function clearlyElsewhere({index, view, request, here, home, may}) {
  index.fresh(view)
  const text = plain(request)
  const {hits, found, total} = index.search(termsOf(text))
  const stands = index.phrases(text)
  const rare = rareIn(found, total)
  const counts = new Map()
  for (const [key, hit] of hits) {
    const form = index.form(key)
    if (!form || !fits(form, hit, stands, rare)) continue
    const row = view.row(form.table, form.id)
    if (row.kind !== tables[form.table] || row.withheld || fromOutside(row) || !may(row)) continue
    // What is used everywhere goes along here too.
    if (row.kind === 'universe-entry' && row.body.everywhere === true) continue
    const at = home(row)
    counts.set(at, (counts.get(at) ?? 0) + 1)
  }
  if (counts.size !== 1) return null
  const [[one, count]] = counts
  return one !== here && one !== 'none' && count >= 2 ? one : null
}

/**
 * What goes along with a request. First what its words name, then what is upstream of the named, the standing and the
 * found entries. A standing instruction is never among the items: it goes along as an instruction.
 * @param {{index: any, view: any, request: string, machine: string | null, references?: any[] | null,
 *   allowed: (row: any, more?: string[]) => boolean, inside?: (row: any) => boolean, standingBytes?: number, now?: number, zone?: string,
 *   locale?: string, offers?: {unattended: boolean, blocked: (row: any) => string | null,
 *   computers: (row: any) => string[]} | null}} of allowed judges a row for the readers, and for more computers that
 *   will read it. inside: whether the run of this request reaches the row, by its Universe. standingBytes: what of the standing instructions goes along. offers: where workflows may be offered.
 * @returns {{items: {row: any, value: any, how: 'match' | 'arrow' | 'line' | 'lesson'}[], standing: any[],
 *   near: {kind: string, id: string, title: string, universe?: string}[], left: any[], cut: boolean,
 *   workflows: {row: any, value: any}[]}}
 *   cut: one did not fit
 */
export function walk({
  index,
  view,
  request,
  machine,
  references = [],
  allowed,
  inside = () => true,
  offers = null,
  standingBytes = 0,
  now = 0,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  locale = Intl.DateTimeFormat().resolvedOptions().locale
}) {
  index.fresh(view)
  const text = plain(request)
  const terms = termsOf(text)
  const {hits, found, total} = index.search(terms)
  const stands = index.phrases(text)
  const rare = rareIn(found, total)
  const rowOf = (table, id) => view.row(table, id)
  const entryOf = id => rowOf('universes', id)
  const inScope = row => !row.body.scope?.length || row.body.scope.some(word => wordsOf(word).length && stands(word))
  // The computers of the steps of an offered workflow read what goes along too.
  let more = /** @type {string[]} */ ([])
  // What may go along by itself: nothing withheld, and nothing that a connection or an outside source wrote.
  const may = row => !!row && !row.withheld && !fromOutside(row) && inside(row) && allowed(row, more)
  const told = row => inside(row) && allowed(row, more)
  const readable = row => row?.kind === 'universe-entry' && may(row)

  const named = (references ?? [])
    .filter(({kind}) => kind === 'universe-entry')
    .flatMap(({id}) => [entryOf(id)].filter(readable))
  const seen = new Set((references ?? []).map(({id}) => id))
  const standing = index
    .forms()
    .filter(form => form.standing)
    .map(form => entryOf(form.id))
    .filter(row => !seen.has(row.id) && readable(row) && inScope(row))

  const matched = [],
    nearly = [],
    // What fits and stays out, with why: it is told to the person, never to a model.
    left = view.heads('universes').some(head => head.status === 'locked' && inside(rowOf('universes', head.id)))
      ? [{kind: 'universe', id: 'locked', revision: 1, out: 'locked'}]
      : []
  const out = (row, why) => left.push({kind: row.kind, id: row.id, revision: row.revision, out: why})
  let workflows = /** @type {{row: any, value: any}[]} */ ([])
  if (offers) {
    const fitting = []
    for (const [key, hit] of hits) {
      const form = index.form(key)
      if (form?.table !== 'automations' || !fits(form, hit, stands, rare)) continue
      const row = rowOf('automations', form.id)
      if (may(row)) fitting.push({row, at: form.at, score: hit.score})
    }
    const mentioned = (references ?? [])
      .filter(({kind}) => kind === 'automation')
      .flatMap(({id}) => [rowOf('automations', id)].filter(may))
    workflows = workflowsOf(view, offers, fitting, mentioned, out)
    more = [...new Set(workflows.flatMap(one => offers.computers(one.row)))]
  }
  for (const [key, hit] of hits) {
    const form = index.form(key)
    if (!form || form.table === 'automations' || seen.has(form.id)) continue
    const row = rowOf(form.table, form.id)
    if (row.kind !== tables[form.table]) continue
    const go = fits(form, hit, stands, rare)
    if (!may(row)) {
      if (go && Array.isArray(row.restrictedTo) && !row.withheld && !fromOutside(row) && inside(row)) out(row, 'kept')
      continue
    }
    if (row.kind === 'universe-entry') {
      if (row.body.apply !== 'found' || (row.body.foundOn && !row.body.foundOn.includes(machine))) continue
      if (!inScope(row)) continue
    }
    const one = {row, at: form.at, score: hit.score * (row.body.arrow ? 1.25 : 1)}
    ;(go ? matched : nearly).push(one)
  }
  /** @type {{row: any, how: 'match' | 'arrow' | 'line'}[]} */
  const items = ranked(matched).map(one => ({row: one.row, how: 'match'}))
  const queue = [...named, ...standing, ...items.map(one => one.row)]
  for (const row of queue) seen.add(row.id)
  // The list grows while it is walked, and an entry stands in it once, so a drawn circle ends.
  for (const row of queue) {
    for (const id of row.body.next ?? []) {
      if (seen.has(id)) continue
      const source = entryOf(id)
      if (!readable(source) || source.body.apply === 'always' || !inScope(source)) continue
      seen.add(id)
      queue.push(source)
      items.push({row: source, how: 'arrow'})
    }
  }

  // One step along the lines of what was found, behind everything that was found itself.
  for (const {row: from} of items.filter(one => one.how === 'match'))
    for (const {row} of linesOf({view, index, id: from.id, may})) {
      if (seen.has(row.id)) continue
      if (row.kind === 'universe-entry' && (!inScope(row) || (row.body.foundOn && !row.body.foundOn.includes(machine))))
        continue
      seen.add(row.id)
      items.push({row, how: 'line'})
    }

  let used = named.reduce((sum, row) => sum + sizeOf(row), standingBytes)
  const whole = []
  let dropped = false
  for (const {row, how} of items) {
    if (whole.length >= MOST_ITEMS) {
      dropped = true
      out(row, 'long')
      continue
    }
    const value = toldOf(view, row, {terms, allowed: told})
    const size = row.kind === 'universe-entry' ? sizeOf(row) : bytes(value)
    if (used + size > UNIVERSE_BYTES) {
      dropped = true
      out(row, 'long')
      continue
    }
    used += size
    whole.push({row, value, how})
  }

  let preferred = PREFERENCE_BYTES
  const preferences = index
    .forms()
    .filter(form => form.preference)
    .map(form => entryOf(form.id))
    .filter(row => !seen.has(row.id) && readable(row) && row.body.apply === 'found' && inScope(row))
    .filter(row => !row.body.foundOn || row.body.foundOn.includes(machine))
    .sort((a, b) => String(b.body.at ?? '').localeCompare(String(a.body.at ?? '')))
  for (const row of preferences.slice(0, MOST_PREFERENCES)) {
    if (sizeOf(row) > preferred || used + sizeOf(row) > UNIVERSE_BYTES) continue
    preferred -= sizeOf(row)
    used += sizeOf(row)
    seen.add(row.id)
    whole.push({row, value: toldOf(view, row, {terms, allowed: told}), how: 'lesson'})
  }

  // Titles of what nearly fits: other hits, the entries of the same themes, and what is of a day that the request names.
  const near = [],
    listed = new Set(whole.map(one => one.row.id))
  let room = NEAR_BYTES
  const add = row => {
    if (near.length >= MOST_NEAR || listed.has(row.id) || seen.has(row.id)) return
    const title = row.kind === 'note' ? noteTitle(view, row) : row.title
    const one = {kind: row.kind, id: row.id, title, ...(row.kind === 'universe-entry' && {universe: row.universe})}
    if (bytes(one) > room) return
    room -= bytes(one)
    listed.add(row.id)
    near.push(one)
  }
  for (const {row} of ranked(nearly)) add(row)
  const themes = new Set(whole.flatMap(one => one.row.body.themes ?? []))
  const eligible = form => {
    if (form.table === 'automations') return null
    const row = rowOf(form.table, form.id)
    const open = may(row) && (row.kind !== 'universe-entry' || (row.body.apply === 'found' && inScope(row)))
    return open ? row : null
  }
  for (const form of index.forms())
    if (form.themes?.some(theme => themes.has(theme))) {
      const row = eligible(form)
      if (row) add(row)
    }
  const said = daysIn(text, now, zone, locale)
  if (said.days.size)
    for (const form of index.forms()) {
      const row = eligible(form)
      if (!row) continue
      const at = form.table === 'schedules' ? nextRun(view, row) : form.at
      if (said.days.has(said.of(at) ?? '')) add(row)
    }
  return {items: whole, standing, near, left, workflows, cut: dropped}
}

/**
 * What the owner of this computer added to the guide of @System: a private file of theirs beside the data, or null.
 * @param {string} folder
 * @param {(text: string) => boolean} holdsSecret
 */
export function systemFile(folder, holdsSecret) {
  try {
    const path = join(folder, 'universe-system-guidance.txt')
    const found = lstatSync(path)
    const own = !process.getuid || (found.uid === process.getuid() && (found.mode & 0o077) === 0)
    if (!found.isFile() || found.size > 5000 || !own) return null
    const text = readFileSync(path, 'utf8').trim()
    return text && !holdsSecret(text) ? text : null
  } catch {
    return null
  }
}
