// @ts-check
// The one index of authored drawings and its two doors (Contract 5.16, 4): the drawings of notes, the drawn
// workflows and the rows of more. Everything is made from the source rows, kept in memory and never stored.
import {workflowSource} from './diagram-source.js'
import {homeOf} from './universe-home.js'
import {askedUniverse, takes} from './universe-lists.js'
import {open as openBlocks} from '../web/note-blocks.js'
import {noteName} from '../web/references.js'

const most = 50
const kinds = ['note', 'workflow', 'universe']

const fail = (code, status) => {
  throw Object.assign(new Error(code), {code, status})
}
const invalid = () => fail('invalid_input', 400)

const listedNote = row => row.status !== 'deleted' && row.author?.kind !== 'member'
const drawnWorkflow = row => row.status !== 'deleted' && row.body.mode === 'drawn'
/** @type {Record<string, [string, (row: any) => boolean]>} */
const tables = {note: ['notes', listedNote], workflow: ['automations', drawnWorkflow]}

const timeOf = value => (typeof value === 'number' ? value : Date.parse(value)) || 0
const lowered = value => String(value).normalize('NFKC').toLowerCase()
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
// A place in the order: the group (notes, then workflows), what it is sorted by, the owner and the drawing in it.
const compare = (a, b) => order(a[0], b[0]) || order(a[1], b[1]) || order(a[2], b[2]) || order(a[3], b[3])
const identity = row => [row.kind, row.owner, row.diagram]

// The drawing of a note as its block stands, without the line end behind it.
function sourceOf(row, diagram) {
  const block = openBlocks(row.body.text, row.body.blocks)?.blocks.find(found => found.id === diagram)
  return block?.kind === 'diagram'
    ? row.body.text.slice(block.start, block.start + block.length).replace(/(\r\n?|\n)$/, '')
    : null
}

// A note without a title of its own has the name that its card shows.
function noteTitle(view, row) {
  if (row.title) return row.title
  const file = (row.body.files ?? [])
    .map(id => view.row('media', id))
    .find(found => found && found.status !== 'deleted')
  return noteName(row.body.text, file?.body.name)
}

// The rows that one note or workflow makes, each with its place in the order.
function rowsOf(view, kind, row) {
  const made = (diagram, title, place, type, from) => ({
    kind,
    workspace: row.workspace,
    owner: row.id,
    diagram,
    revision: row.revision,
    title,
    place,
    type,
    from
  })
  if (kind === 'workflow') {
    const title = row.title ?? ''
    return [{at: [1, title, row.id, 0], row: made('main', title, title, 'workflow', null)}]
  }
  const drawings = row.body.diagrams
  if (!drawings.length) return []
  const owner = noteTitle(view, row),
    newest = -timeOf(row.body.updatedAt ?? row.body.createdAt)
  return drawings.map((held, i) => ({
    at: [0, newest, row.id, i],
    row: made(
      held.id,
      held.title || owner,
      drawings.length > 1 ? owner + ', Diagram ' + (i + 1) : owner,
      'drawing',
      held.from
    )
  }))
}

// The cursor is the place of the last row that was given, so a row that comes in moves none twice.
const toCursor = place => 'd1.' + Buffer.from(JSON.stringify(place)).toString('base64url')
function fromCursor(cursor) {
  let place = null
  try {
    if (cursor.startsWith('d1.')) place = JSON.parse(Buffer.from(cursor.slice(3), 'base64url').toString())
  } catch {}
  return Array.isArray(place) ? place : invalid()
}

/** @param {{more?: ((view: any, asked: any) => any[])[]}} [options] */
export function createDiagramIndex({more = []} = {}) {
  // By view and then by item: the rows of the revision that was last read.
  const kept = new WeakMap()

  function cached(view, kind, row) {
    if (!kept.has(view)) kept.set(view, new Map())
    const items = kept.get(view),
      key = kind + ':' + row.id
    let held = items.get(key)
    if (held?.revision !== row.revision) {
      held = {revision: row.revision, rows: rowsOf(view, kind, row)}
      items.set(key, held)
    }
    return held.rows
  }

  const readable = (view, {account, isolation, requester}, row) =>
    row.account === account && isolation.mayRead(view, requester, row, ['none']) === true

  function page(view, asked) {
    const {query = '', cursor, limit = most, universe = null} = asked
    const here = row => universe === null || takes(view, universe, homeOf(view, row))
    if (!Number.isInteger(limit) || limit < 1 || limit > most) invalid()
    const words = lowered(query).split(/\s+/).filter(Boolean)
    const found = row => {
      const texts = [lowered(row.title), lowered(row.place)]
      return words.every(word => texts.some(text => text.includes(word)))
    }
    const own = Object.entries(tables)
      .flatMap(([kind, [table, listed]]) =>
        view
          .rows(table)
          .filter(row => listed(row) && readable(view, asked, row) && here(row))
          .flatMap(row => cached(view, kind, row))
      )
      .filter(({row}) => found(row))
      .sort((a, b) => compare(a.at, b.at))
    const rest = more
      .flatMap(list => list(view, asked))
      .filter(row => found(row) && (universe === null || row.owner === universe))
      .map((row, i) => ({at: [2, i, ...identity(row)], row}))
    const all = [...own, ...rest]

    let after = all
    if (cursor !== undefined) {
      const place = fromCursor(cursor)
      if (place[0] === 2) {
        // The rows of more keep the order in which they come, so the last one is looked for by what it is.
        const last = rest.findIndex(({row}) => identity(row).every((part, i) => part === place[2 + i]))
        after = rest.slice(last < 0 ? place[1] : last + 1)
      } else after = all.filter(({at}) => at[0] === 2 || compare(at, place) > 0)
    }
    const given = after.slice(0, limit)
    return {
      items: given.map(({row}) => row),
      cursor: after.length > given.length ? toCursor(given.at(-1).at) : null,
      total: all.length
    }
  }

  function open(view, asked) {
    const {kind, owner, diagram} = asked
    // A Universe graph is opened by its own page.
    if (!Object.hasOwn(tables, kind)) return null
    const [table, listed] = tables[kind]
    const row = view.row(table, owner)
    if (!row || !listed(row) || !readable(view, asked, row)) return null
    const held = cached(view, kind, row).find(made => made.row.diagram === diagram)
    if (!held) return null
    const source = kind === 'note' ? sourceOf(row, diagram) : workflowSource(row.body.drawn)
    return source === null ? null : {source, revision: row.revision, title: held.row.title}
  }

  return Object.freeze({page, open})
}

// ---- the doors
const isText = (value, size) => typeof value === 'string' && value.length > 0 && value.length <= size
const only = (input, fields) =>
  !!input && typeof input === 'object' && Object.keys(input).every(key => fields.includes(key)) ? input : invalid()

/** @param {{more?: ((view: any, asked: any) => any[])[]}} [options] */
export function diagramDoors({more = []} = {}) {
  const index = createDiagramIndex({more})
  // The answer is read on this machine, so this machine is its one reader.
  const asked = (host, channel, requester) => ({
    account: channel.account.id,
    requester,
    isolation: {mayRead: (view, who, row) => host.parts.isolation.mayRead(view, who, row, [host.machine])}
  })
  const entry = run => Object.freeze({read: true, lane: () => null, long: false, through: null, run})
  return Object.freeze({
    'diagrams.list': entry(({view, host, channel, requester, input}) => {
      const {query, cursor, limit, universe: chosen} = only(input, ['query', 'cursor', 'limit', 'universe'])
      const universe = askedUniverse(requester, chosen)
      if (query !== undefined && query !== '' && !isText(query, 200)) invalid()
      if (cursor !== undefined && !isText(cursor, 2000)) invalid()
      return index.page(view, {...asked(host, channel, requester), query, cursor, limit, universe})
    }),
    'diagrams.open': entry(({view, host, channel, requester, input}) => {
      const {kind, owner, diagram} = only(input, ['kind', 'owner', 'diagram'])
      if (!kinds.includes(kind) || !isText(owner, 128) || !isText(diagram, 128)) invalid()
      return index.open(view, {...asked(host, channel, requester), kind, owner, diagram}) ?? fail('not_found', 404)
    })
  })
}
