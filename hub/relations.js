// @ts-check
// Lines: two things of the person's that belong together, with no direction. A sure one stands where one links or
// mentions the other, a likely one where one holds the other's name. The person keeps or removes a likely one, and a
// removed one never returns. Found on this computer with the walk's index, without a model.
import {noteTitle, textOfRow, wordsOf} from './universe-index.js'

const MOST_KEPT = 2000
// What a theme needs of the lines of one item before it is suggested for it.
const OF_A_THEME = 2
const linked = {universes: 'universe-entry', notes: 'note', goals: 'goal', schedules: 'schedule'}

export const pairOf = (a, b) => (a < b ? a + '|' + b : b + '|' + a)

// Never into what is withheld, kept to being mentioned or written from outside.
const open = row =>
  !!row &&
  !row.withheld &&
  !['deleted', 'locked'].includes(row.status) &&
  (row.kind !== 'universe-entry' || row.body.apply === 'found')

/**
 * The lines of one item. The index is one that is fresh for this view.
 * @param {{view: any, index: any, id: string, may?: (row: any) => boolean}} at
 * @returns {{row: any, sure: boolean, kept: boolean}[]}
 */
export function linesOf({view, index, id, may = () => true}) {
  const forms = index.forms().filter(form => Object.hasOwn(linked, form.table))
  const self = forms.find(form => form.id === id)
  if (!self) return []
  const rowOf = form => view.row(form.table, form.id)
  const own = rowOf(self)
  if (!open(own) || !may(own)) return []
  const removed = new Set(view.setting?.('lines.removed') ?? [])
  const kept = new Set(view.setting?.('lines.kept') ?? [])
  const found = new Map()
  const add = (form, sure) => {
    if (form.id === id || removed.has(pairOf(id, form.id))) return
    const held = found.get(form.id)
    if (!held) found.set(form.id, {form, sure})
    else held.sure ||= sure
  }
  const named = title => (form, ref) => ref === form.id || (!!title && ref === title.toLowerCase())
  const points = (from, to) => from.refs.some(ref => named(to.title)(to, ref))
  const text = ' ' + wordsOf(textOfRow(self.table, own, view)).join(' ') + ' '
  for (const form of forms) {
    if (points(self, form) || points(form, self)) add(form, true)
    else {
      if (form.name && text.includes(form.name)) add(form, false)
    }
  }
  if (self.name)
    for (const key of index.mentioning(self.title)) {
      const form = index.form(key)
      if (form && Object.hasOwn(linked, form.table)) add(form, false)
    }
  return [...found.values()].flatMap(({form, sure}) => {
    const row = rowOf(form)
    const mine = kept.has(pairOf(id, form.id))
    return open(row) && row.kind === linked[form.table] && may(row) ? [{row, sure: sure || mine, kept: mine}] : []
  })
}

// The theme that several of the item's lines share and that it is not in: it is suggested, and never done by itself.
export function themeFor(row, lines) {
  const count = new Map()
  for (const line of lines)
    for (const theme of line.row.body.themes ?? []) count.set(theme, (count.get(theme) ?? 0) + 1)
  const mine = row.body.themes ?? []
  const best = [...count].filter(([theme, n]) => n >= OF_A_THEME && !mine.includes(theme)).sort((a, b) => b[1] - a[1])
  return best[0]?.[0] ?? null
}

// The person keeps or removes one line.
export function decide(host, {op, a, b}) {
  const good = [a, b].every(id => typeof id === 'string' && id.length > 0 && id.length <= 64) && a !== b
  if (!good) return Promise.resolve({ok: false, code: 'invalid_input'})
  const pair = pairOf(a, b)
  const {account, workspace} = host.inside
  const head = {
    epoch: host.epoch(),
    workspace,
    account,
    run: null,
    step: null,
    operation: null,
    requester: {
      kind: 'coordinator',
      id: host.machine,
      account,
      machine: host.machine,
      grant: 'none',
      origin: 'none'
    }
  }
  return host.parts.journal.transact(
    now => {
      const list = name => (now.setting(name) ?? []).filter(one => one !== pair)
      const [kept, removed] = [list('lines.kept'), list('lines.removed')]
      ;(op === 'line-keep' ? kept : removed).push(pair)
      return {
        entries: [
          {...head, type: 'setting', name: 'lines.kept', value: kept.slice(-MOST_KEPT)},
          {...head, type: 'setting', name: 'lines.removed', value: removed.slice(-MOST_KEPT)}
        ],
        changes: [],
        value: {ok: true}
      }
    },
    {flush: true, lane: 'owner'}
  )
}

const refused = (code, status) => Object.assign(Error(code), {code, status})

// knowledge.lines {ids}: the lines of each of these items, as the owner's two surfaces show them.
export const lineDoors = index => {
  function run({view, host, channel, requester, input}) {
    if (!['coordinator', 'web'].includes(requester?.kind) || requester.account?.standing !== 'owner')
      throw refused('not_found', 404)
    const {ids, ...more} = input ?? {}
    if (!Array.isArray(ids) || ids.length > 100 || Object.keys(more).length || ids.some(id => typeof id !== 'string'))
      throw refused('invalid_input', 400)
    index.fresh(view)
    const may = row =>
      !(channel.via === 'portal' && row.withheld !== false) &&
      host.parts.isolation.mayRead(view, requester, row, [host.machine]) === true
    const title = row => (row.kind === 'note' ? noteTitle(view, row) : row.title)
    return {
      items: ids.map(id => {
        const lines = linesOf({view, index, id, may})
        const form = index.forms().find(one => one.id === id)
        const row = form && view.row(form.table, id)
        return {
          id,
          lines: lines.map(line => ({
            id: line.row.id,
            kind: line.row.kind,
            title: title(line.row),
            ...(line.row.kind === 'universe-entry' && {universe: line.row.universe}),
            sure: line.sure,
            kept: line.kept
          })),
          suggest: row && lines.length ? themeFor(row, lines) : null
        }
      })
    }
  }
  return Object.freeze({
    'knowledge.lines': Object.freeze({
      read: true,
      long: false,
      through: null,
      lane: () => null,
      run: async call => run(call)
    })
  })
}
