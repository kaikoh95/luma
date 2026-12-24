// @ts-check
// Contract R, THE LAST FOUR ROWS OF TODAY: a link to a page of Luma, and the skills that the owner switched on.
// Both are reads of the coordinator. Nothing is opened and no stored text goes anywhere but into the answer.
import {limits} from './engine-contract.js'
import {sha} from './engine-identity.js'

// The pages of luma.navigate, as hub/action-rows-today.js names them, with the words of the link.
const TITLES = Object.freeze({
  home: 'Home',
  pool: 'Machines',
  goals: 'Goals',
  activity: 'History',
  clipboard: 'Clipboard',
  schedules: 'Schedules',
  usage: 'Usage',
  overview: 'Overview',
  workflows: 'Workflows',
  chats: 'Chats',
  browsers: 'Browsers',
  desktops: 'Desktops',
  beams: 'Beams',
  notes: 'Notes',
  universes: 'Universes',
  storage: 'Storage',
  advanced: 'Advanced',
  settings: 'Settings',
  account: 'Account',
  install: 'Install'
})

const luma = {kind: 'luma', id: 'none', label: 'none'}
const outside = {kind: 'external', id: 'none', label: 'none'}
const owned = {kind: 'owner', id: 'none', label: 'none'}

const item = (kind, author, at, value) => ({
  kind,
  author,
  at,
  value,
  source: null,
  restrictedTo: 'none',
  partial: false,
  omitted: 0,
  sources: []
})
const refuse = (code, at) => ({ok: false, code, ...(at && {at})})
const normalize = value => value.normalize('NFKC').toLowerCase().trim()
const keyOf = ({kind, name, via}) => JSON.stringify([kind, normalize(name), normalize(via)])

/**
 * The rows of hub/feature-routes.js that are switched on: those the owner wrote, then those the last scan found.
 * @param {any} view
 * @param {any[]} found
 */
function enabled(view, found) {
  const row = view.text('text_choices')
  const shown = (row ? JSON.parse(row.text).settings?.['providers.shown'] : null) ?? {}
  const custom = shown.custom ?? [],
    on = new Set(shown.enabled ?? [])
  const saved = new Set(custom.map(keyOf))
  return [
    ...custom.filter(one => one.enabled),
    ...found.filter(one => on.has(one.id) && !saved.has(keyOf(one))).map(one => ({...one, origin: 'installed'}))
  ]
}

/**
 * @param {{clock: {now: () => number}, installed: () => any[] | null}} ports
 * installed() is what the last scan found, [{id, kind, name, via}], synchronous. It starts no scan.
 */
export function todayKind({clock, installed}) {
  function navigate({input}) {
    const title = TITLES[input.page]
    if (!title) return refuse('invalid_input', 'page')
    const value = {page: input.page, title}
    return {
      ok: true,
      data: [item('open', luma, clock.now(), value)],
      omitted: 0,
      cursor: null,
      evidence: {kind: 'digest', ref: 'page', sha: sha(value)}
    }
  }

  function skills(view, {input, requester}) {
    // Stored instructions go into the owner's own turns alone.
    if (!['coordinator', 'web'].includes(requester.kind)) return refuse('unsupported')
    const rows = enabled(view, installed() ?? [])
    const at = clock.now()
    // A skill that the owner wrote in Luma is used as it stands. One of a program lives there.
    const own = row => row.origin === 'custom'
    const shown = (row, more = {}) =>
      item('skill', own(row) ? owned : outside, at, {id: row.id, kind: row.kind, name: row.name, via: row.via, ...more})
    let data,
      start = 0
    if (input.skill !== undefined) {
      const row = rows.find(one => one.id === input.skill)
      if (!row) return refuse('not_found')
      const direct = own(row) && row.kind === 'skill' && row.via === 'Luma'
      data = [shown(row, {guidance: direct ? row.detail : null})]
    } else {
      if (input.cursor !== undefined) {
        const form = /^p1\.(\d{1,9})$/.exec(input.cursor)
        if (!form) return refuse('invalid_input', 'cursor')
        start = Number(form[1])
      }
      data = []
      let size = 2
      for (const next of rows.slice(start).map(row => shown(row))) {
        size += JSON.stringify(next).length + 1
        if (size > limits.page) break
        data.push(next)
      }
    }
    const omitted = input.skill === undefined ? rows.length - start - data.length : 0
    return {
      ok: true,
      data,
      omitted,
      cursor: omitted > 0 ? 'p1.' + (start + data.length) : null,
      evidence: {kind: 'digest', ref: 'skills', sha: sha(data.map(one => one.value))}
    }
  }

  const reads = {
    'luma.navigate': (_view, request) => navigate(request),
    'skills.use': skills
  }
  const unsupported = () => refuse('unsupported')

  return Object.freeze({
    name: 'today',
    kinds: [],
    actions: Object.keys(reads),
    item: () => null,
    at: () => null,
    precheck: () => ({ok: true}),
    read: (view, request) => reads[request.action]?.(view, request) ?? unsupported(),
    change: unsupported,
    readBack: () => null,
    find: () => null
  })
}
