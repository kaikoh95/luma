// @ts-check
// The Universe rows behind the product port (Contract M, Contract 5.21, ELIGIBLE and THE KIND). It reads alone: a graph
// is edited by today's client, and the rows are made from it. Who may read is told by allowed (Contract Q). The text of
// an entry is data: nothing here reads an instruction out of it.
import {limits} from './engine-contract.js'
import {sha} from './engine-identity.js'
import {restriction} from './engine-isolation.js'
import {createIndex, termsOf} from './universe-index.js'

const tables = {
  note: 'notes',
  draft: 'drafts',
  media: 'media',
  universe: 'universes',
  'universe-entry': 'universes',
  automation: 'automations',
  chat: 'chats',
  file: 'files',
  schedule: 'schedules',
  goal: 'goals'
}
const most = 20

const no = code => ({ok: false, code})

export function universesKind({clock, index = createIndex()}) {
  const item = (view, {kind, id}) => {
    const row = kind === 'universe' || kind === 'universe-entry' ? view.row('universes', id) : null
    return row?.kind === kind ? row : null
  }

  // An earlier body is the one that the keeper kept in uprev. Everything else of the row is that of now.
  function at(view, {kind, id, revision}) {
    const row = item(view, {kind, id})
    if (!row || revision === undefined || revision === null || revision === row.revision) return row
    const kept = kind === 'universe-entry' && view.text(`uprev_${id}_${revision}`)
    return kept ? {...row, revision, body: JSON.parse(kept.text)} : null
  }

  // Whether the reader may read the item that stands under this kind and ID. One that has no row cannot be judged.
  const readable = (view, allowed, {kind, id}) => {
    const row = Object.hasOwn(tables, kind) ? view.row(tables[kind], id) : null
    return Boolean(row) && allowed(row)
  }

  // An ITEM of an entry. It is restricted by its own row and by that of its Universe (Contract M).
  const given = (view, row, value, omitted = 0) => ({
    kind: row.kind,
    author: row.draftedBy ?? row.author,
    at: clock.now(),
    value,
    source: {kind: row.kind, id: row.id, revision: row.revision, sha: sha(row.body)},
    restrictedTo: restriction([row, view.row('universes', row.universe) ?? {}]),
    partial: omitted > 0,
    omitted,
    sources: []
  })

  // ---- search (Contract M, SEARCH)
  const wordsOf = wanted =>
    [...new Set(wanted.toLowerCase().match(/[\p{L}\p{N}]+/gu))].filter(word => [...word].length >= 3)

  // At most 160 characters around the first match, from that one line alone, cut at word ends where the match allows.
  function excerpt(text, words, size = 160) {
    const pattern = new RegExp(words.join('|'), 'iu')
    for (const line of text.split(/\r\n|[\n\r\u2028\u2029]/)) {
      const match = pattern.exec(line)
      if (!match) continue
      const after = match.index + match[0].length
      let from = Math.max(
        0,
        Math.min(match.index - Math.max(0, Math.floor((size - match[0].length) / 2)), line.length - size)
      )
      let to = Math.min(line.length, from + size)
      if (from > 0 && /\S/.test(line[from - 1])) {
        const space = line.slice(from, match.index).search(/\s/)
        if (space >= 0) from += space + 1
      }
      if (to < line.length && /\S/.test(line[to])) {
        const last = /\s\S*$/.exec(line.slice(after, to))
        if (last) to = after + last.index
      }
      return line
        .slice(from, to)
        .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '')
        .trim()
    }
    return null
  }

  // An entry with foundOn is found only where each reader is in it. Asking for the same row held to foundOn asks each
  // reader without naming one (Contract 5.21).
  const found = (allowed, row) =>
    allowed(row) && (!row.body.foundOn || allowed({...row, restrictedTo: row.body.foundOn}))

  function search(view, {input, allowed}) {
    const words = wordsOf(input.text)
    let start = 0
    if (input.cursor !== undefined && input.cursor !== null) {
      const form = /^p1\.(\d{1,9})$/.exec(input.cursor)
      if (!form) return {ok: false, code: 'invalid_input', at: 'cursor'}
      start = Number(form[1])
    }
    // The words first: allowed is asked for the hits alone.
    index.fresh(view)
    const hits = [...index.search(termsOf(input.text), {partial: true}).hits]
      .flatMap(([key, {score}]) => {
        const form = index.form(key)
        const row = form?.table === 'universes' ? view.row('universes', form.id) : null
        return row?.body.apply === 'found' &&
          (!input.universe || row.universe === input.universe) &&
          (!input.kind || row.body.kind === input.kind)
          ? [{row, score}]
          : []
      })
      .filter(hit => found(allowed, hit.row))
      .sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : 1))
    const data = []
    let size = 2
    for (let i = start; i < hits.length && data.length < (input.limit ?? most); i++) {
      const {row} = hits[i]
      const next = given(view, row, {
        title: row.title,
        line: excerpt(row.body.text, words),
        sources: row.body.sources.filter(source => readable(view, allowed, source))
      })
      size += JSON.stringify(next).length + 1
      if (data.length && size > limits.page) break
      data.push(next)
    }
    const omitted = Math.max(0, hits.length - start - data.length)
    return {
      ok: true,
      data,
      omitted,
      cursor: omitted ? 'p1.' + (start + data.length) : null,
      evidence: {kind: 'digest', ref: 'search', sha: sha(data.map(hit => hit.source))}
    }
  }

  // ---- read
  // The longest start of the text, in whole characters, that the page holds with the rest of the ITEM.
  function paged(view, row, value) {
    const cut = length => {
      const text = value.text.slice(0, length).replace(/[\ud800-\udbff]$/, '')
      return given(view, row, {...value, text}, value.text.length - text.length)
    }
    let low = 0,
      high = Math.min(value.text.length, limits.page)
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (JSON.stringify([cut(middle)]).length <= limits.page) low = middle
      else high = middle - 1
    }
    return cut(low)
  }

  function entry(view, {input, allowed}) {
    const present = item(view, {kind: 'universe-entry', id: input.entry})
    if (!present || present.universe !== input.universe || !allowed(present)) return no('not_found')
    const row = at(view, {kind: 'universe-entry', id: input.entry, revision: input.revision})
    if (!row) return no('stale_revision')
    const next = row.body.next.filter(id => readable(view, allowed, {kind: 'universe-entry', id}))
    const {id, title} = view.row('universes', present.universe)
    const data = paged(view, row, {
      title: row.title,
      text: row.body.text,
      sources: row.body.sources.filter(source => readable(view, allowed, source)),
      next: next.slice(0, most),
      universe: {id, title}
    })
    return {
      ok: true,
      data: [data],
      // The ends of next that the limit left out, not those that the reader may not read.
      omitted: Math.max(0, next.length - most),
      cursor: null,
      evidence: {kind: 'revision', ref: row.id, sha: data.source.sha}
    }
  }

  const reads = {'universe.search': search, 'universe.read': entry}

  return Object.freeze({
    name: 'universes',
    kinds: ['universe', 'universe-entry'],
    actions: Object.keys(reads),
    item,
    precheck: () => ({ok: true}),
    read: (view, request) =>
      Object.hasOwn(reads, request.action) ? reads[request.action](view, request) : no('unsupported'),
    change: () => no('unsupported'),
    readBack: () => null,
    find: () => null,
    at
  })
}
