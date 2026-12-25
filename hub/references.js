// The one resolver of a reference (Contract 5.3). Pure over the view it is given. Whether a requester may read an item is
// isolation's to say, and everything it may not read, or that is not there, gets one and the same answer.
import {canonical} from './engine-identity.js'
import {item as todayItem} from './note-item.js'
import {homeOf} from './universe-home.js'
import {askedUniverse, takes} from './universe-lists.js'
import {isReference, referenceKinds, cutTitle, noteName} from '../web/references.js'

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
// These have no row: the part that owns one adds it through more.
const rowless = ['machine', 'tool', 'beam']
const rowKinds = referenceKinds.filter(kind => !rowless.includes(kind))
const pageSize = 25

const missing = () => ({state: 'not_found', item: null, candidates: []})
const refused = () => Object.assign(Error('invalid_input'), {code: 'invalid_input', status: 400})

// SEARCH of Contract M: a word has three letters or more and counts also inside a longer word.
const wordsOf = text => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu))].filter(word => [...word].length >= 3)

// At most 160 characters around the first match, from that one line alone, cut at word ends where the match allows.
function excerpt(text, words) {
  const pattern = new RegExp(words.join('|'), 'iu'),
    size = 160
  for (const line of text.split(/\r\n|[\n\r\u2028\u2029]/)) {
    const match = pattern.exec(line)
    if (!match) continue
    let from = Math.max(
      0,
      Math.min(match.index - Math.max(0, Math.floor((size - match[0].length) / 2)), line.length - size)
    )
    let to = Math.min(line.length, from + size)
    if (from > 0 && /\S/.test(line[from - 1])) {
      const space = line.slice(from, match.index).search(/\s/)
      if (space >= 0) from += space
    }
    if (to < line.length && /\S/.test(line[to])) {
      const after = match.index + match[0].length,
        last = /\s\S*$/.exec(line.slice(after, to))
      if (last) to = after + last.index
    }
    return line
      .slice(from, to)
      .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '')
      .trim()
  }
  return null
}

const textOf = ({row, diagram}) => {
  if (diagram) return (diagram.nodes ?? []).map(node => node.label).join('\n')
  const {body} = row
  if (row.kind === 'media') return body.transcript ?? ''
  if (row.kind === 'chat') return (body.rows ?? []).map(entry => entry.text).join('\n')
  return body.text ?? body.content ?? ''
}

const timeOf = body => {
  const at = body.updatedAt ?? body.createdAt
  return (typeof at === 'number' ? at : Date.parse(at)) || 0
}

export function createReferences({products, isolation, readers, more = {}}) {
  const readable = (view, requester, row) => !!row && isolation.mayRead(view, requester, row, readers) === true
  // A found thing is a row, and for a diagram also the diagram that the row holds.
  const things = (view, kind) => {
    if (kind === 'diagram')
      return view.rows('notes').flatMap(row => row.body.diagrams.map((diagram, index) => ({kind, row, diagram, index})))
    return view
      .rows(tables[kind])
      .filter(row => row.kind === kind)
      .map(row => ({kind, row}))
  }
  const idOf = thing => thing.diagram?.id ?? thing.row.id
  // A note without a title of its own is named as today's marker names it.
  const rowTitle = (view, row) =>
    row.title ??
    (row.kind !== 'note'
      ? null
      : noteName(
          row.body.text,
          (row.body.files ?? []).map(id => view.row('media', id)).find(file => file && file.status !== 'deleted')?.body
            .name
        ))
  const titleOf = (view, {row, diagram}) => (diagram ? diagram.title : rowTitle(view, row))

  function byId(view, kind, id) {
    // An entry of one ID can stand in more than one Universe, so both are looked up in the rows.
    if (kind === 'universe' || kind === 'universe-entry') return things(view, kind).filter(thing => thing.row.id === id)
    const row = products.item(view, {kind, id})
    if (!row) return []
    if (kind !== 'diagram') return [{kind, row}]
    return [{kind, row, diagram: row.body.diagrams.find(diagram => diagram.id === id)}]
  }

  // body is that of the revision that was found. Title and authors are those of the present row.
  function hit(view, thing, {body = thing.row.body, revision = thing.row.revision, sub = null, line = null} = {}) {
    const {kind, row, diagram} = thing
    const title = titleOf(view, thing)
    // Only an entry is named with its Universe: a note or the rest keeps its link when it moves.
    const universe = (kind === 'universe' || kind === 'universe-entry') && row.universe !== 'none' ? row.universe : null
    return {
      reference: {
        v: 1,
        kind,
        workspace: row.workspace,
        id: idOf(thing),
        universe,
        revision,
        sub,
        label: title == null ? null : Array.from(title).slice(0, 200).join('')
      },
      title,
      line,
      bytes: Buffer.byteLength(canonical(body)),
      newest: row.revision,
      author: row.author,
      draftedBy: row.draftedBy,
      at: body.updatedAt ?? body.createdAt ?? null,
      archived: body.archived === true,
      published: kind === 'note' && (!!body.published || (body.was !== undefined && !body.draft)),
      universe: universe && (view.row('universes', universe)?.title ?? null),
      note: diagram ? row.id : null
    }
  }

  const bodyAt = (view, row, revision) =>
    revision === row.revision ? row.body : (products.at(view, {kind: row.kind, id: row.id, revision})?.body ?? null)

  // A note's row as today's code holds it, for the version that item() of today gives it.
  function todayVersion(view, row, body) {
    const files = (body.files ?? []).map(id => {
      const media = view.row('media', id)?.body
      if (!media?.was) return null
      const {anchor, ...file} = media.was
      return media.anchor == null ? file : {...file, anchor: media.anchor}
    })
    if (files.includes(null)) return null
    const {text, createdAt, updatedAt, published, draft, pinned} = body
    return todayItem('notes', {id: row.id, text, createdAt, updatedAt, published, draft, pinned, attachments: files})
      .version
  }

  // The revision of a note whose row of today has this hash, or null.
  function revisionOf(view, row, hash) {
    // What an import kept is the version of the row as it was imported, at revision 1.
    if (row.body.was === hash) return 1
    for (let revision = row.revision; revision > 0; revision--) {
      const body = bodyAt(view, row, revision)
      if (body && todayVersion(view, row, body) === hash) return revision
    }
    return null
  }

  function found(view, thing, reference) {
    const {row, diagram} = thing
    let {revision} = reference
    if (typeof revision === 'string') revision = thing.kind === 'note' ? revisionOf(view, row, revision.slice(8)) : 0
    if ((revision === null && typeof reference.revision === 'string') || revision === 0 || revision > row.revision)
      return missing()
    revision ??= row.revision
    const body = bodyAt(view, row, revision)
    // An older body that no longer holds the diagram has nothing to show of it.
    if (!body || (diagram && !body.diagrams.some(one => one.id === diagram.id))) return missing()
    return {
      state: revision === row.revision ? 'ok' : 'older',
      item: hit(view, thing, {body, revision, sub: reference.sub}),
      candidates: [],
      body
    }
  }

  const ambiguous = (view, list) => ({state: 'ambiguous', item: null, candidates: list.map(thing => hit(view, thing))})

  function resolve(view, requester, reference) {
    if (!isReference(reference)) return missing()
    const {kind, id, workspace, universe, label} = reference
    if (rowless.includes(kind)) return more[kind] ? more[kind].resolve(view, requester, reference) : missing()
    const mine = thing =>
      readable(view, requester, thing.row) && thing.row.workspace === (workspace ?? requester.workspace)
    if (id !== null) {
      const list = byId(view, kind, id).filter(
        thing => mine(thing) && (universe === null || thing.row.universe === universe)
      )
      if (list.length > 1) return ambiguous(view, list)
      return list.length ? found(view, list[0], reference) : missing()
    }
    const list = things(view, kind).filter(mine)
    // A version names one text of one note. A title never resolves by itself.
    if (typeof reference.revision === 'string') {
      for (const thing of list) {
        const one = found(view, thing, reference)
        if (one.state !== 'not_found') return one
      }
      return missing()
    }
    // A name that today's marker made is cut already, and can end in the space of that cut.
    const cut = (title, made) => (made ? title : cutTitle(title))
    // The cut can leave white space at the end of a name, which today's picker keeps.
    const same = name => name !== null && name.trimEnd() === label?.trimEnd()
    const named = list.filter(
      thing =>
        same(cut(titleOf(view, thing), !thing.diagram && thing.row.title === null)) ||
        // Today's picker names a diagram by its note and its place in it.
        (thing.diagram &&
          same(cut(rowTitle(view, thing.row), thing.row.title === null) + ' · Diagram ' + (thing.index + 1)))
    )
    return named.length ? ambiguous(view, named) : missing()
  }

  function search(view, requester, input) {
    const {query, kinds = referenceKinds, universes, cursor = null, limit = pageSize} = input
    const universe = askedUniverse(requester, input.universe)
    const here = ({row}) => takes(view, universe, homeOf(view, row))
    // Where one Universe is asked for, what is in it comes first and every item is told with its Universe's name.
    const ofUniverse = thing => {
      if (universe === null) return {}
      const home = homeOf(view, thing.row)
      return {here: here(thing), universe: home === 'none' ? null : (view.row('universes', home)?.title ?? null)}
    }
    const from = cursor === null ? 0 : Number(/^r1\.(\d{1,9})$/.exec(cursor)?.[1] ?? NaN)
    if (Number.isNaN(from)) throw refused()
    const words = wordsOf(query)
    // A Universe row is its own Universe.
    const within = ({kind, row}) =>
      !universes ||
      (kind !== 'universe' && kind !== 'universe-entry') ||
      universes.includes(kind === 'universe' ? row.id : row.universe)
    const byIdentity = (a, b) => (idOf(a.thing) < idOf(b.thing) ? -1 : idOf(a.thing) > idOf(b.thing) ? 1 : 0)
    // Each row is judged as products.item gives it, as resolve does: the kind file says what is withheld.
    const asItem = thing => {
      if (thing.kind === 'universe' || thing.kind === 'universe-entry') return [thing]
      const row = products.item(view, {kind: thing.kind, id: idOf(thing)})
      return row ? [{...thing, row}] : []
    }
    const readableThings = rowKinds
      .filter(kind => kinds.includes(kind))
      .flatMap(kind => things(view, kind))
      .flatMap(asItem)
      .filter(thing => within(thing) && readable(view, requester, thing.row))
    // A query without a word narrows by title alone and lists the newest first, so that a picker shows something at once.
    const fits = words.length
      ? readableThings
          .map(thing => {
            const text = textOf(thing),
              held = ((titleOf(view, thing) ?? '') + '\n' + text).toLowerCase()
            return {thing, text, score: words.filter(word => held.includes(word)).length}
          })
          .filter(one => one.score)
          .sort((a, b) => b.score - a.score || byIdentity(a, b))
      : readableThings
          .filter(thing => (titleOf(view, thing) ?? '').toLowerCase().includes(query.toLowerCase()))
          .map(thing => ({thing, time: timeOf(thing.row.body)}))
          .sort((a, b) => b.time - a.time || byIdentity(a, b))
    if (universe !== null && fits) fits.sort((a, b) => Number(here(b.thing)) - Number(here(a.thing)))
    const added = rowless
      .filter(kind => kinds.includes(kind) && more[kind])
      .flatMap(kind => {
        const all = []
        let next = null
        do {
          const page = more[kind].search(view, requester, {
            query,
            kinds: [kind],
            universes,
            cursor: next,
            limit: pageSize
          })
          all.push(...page.items)
          next = page.cursor
        } while (next && all.length <= from + pageSize)
        return all
      })
    const size = Math.min(limit, pageSize),
      end = from + size
    const items = fits.slice(from, end).map(({thing, text}) => ({
      ...hit(view, thing, {line: words.length ? excerpt(text, words) : null}),
      ...ofUniverse(thing)
    }))
    items.push(...added.slice(Math.max(0, from - fits.length), Math.max(0, end - fits.length)))
    return {items, cursor: end < fits.length + added.length ? 'r1.' + (from + items.length) : null}
  }

  return {resolve, search}
}

const only = (input, names) =>
  !!input &&
  typeof input === 'object' &&
  !Array.isArray(input) &&
  Object.keys(input).every(name => names.includes(name))
const textList = value => value === undefined || (Array.isArray(value) && value.every(one => typeof one === 'string'))

// The two entries of the door (Contract 5.1). Nothing of the host is taken before a call brings it.
export function doorEntries({more = {}} = {}) {
  const over = ({host, products}) =>
    createReferences({
      products,
      isolation: host.parts.isolation,
      readers: [host.machine],
      // Each of more gets the host as one more argument.
      more: Object.fromEntries(
        Object.entries(more).map(([kind, own]) => [
          kind,
          {resolve: (...args) => own.resolve(...args, host), search: (...args) => own.search(...args, host)}
        ])
      )
    })
  const entry = run =>
    Object.freeze({read: true, long: false, through: null, lane: () => null, run: async given => run(given)})
  return {
    'references.resolve': entry(given => {
      const {input, view, requester} = given
      if (
        !only(input, ['reference', 'body']) ||
        !isReference(input.reference) ||
        !(input.body === undefined || typeof input.body === 'boolean')
      )
        throw refused()
      // A chip or a card wants a title, not a whole note.
      const {body, ...answer} = over(given).resolve(view, requester, input.reference)
      return input.body && body !== undefined ? {...answer, body} : answer
    }),
    'references.search': entry(given => {
      const {input, view, requester} = given
      if (
        !only(input, ['query', 'kinds', 'universes', 'universe', 'cursor', 'limit']) ||
        typeof input.query !== 'string' ||
        !textList(input.kinds) ||
        !textList(input.universes) ||
        !(input.cursor === undefined || input.cursor === null || typeof input.cursor === 'string') ||
        !(input.limit === undefined || (Number.isSafeInteger(input.limit) && input.limit > 0))
      )
        throw refused()
      return over(given).search(view, requester, input)
    })
  }
}
