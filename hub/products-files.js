// @ts-check
// Contract 5.19, FILES OF A CHAT: the rows of the table files behind the product port. A file's text stands in
// body.text, and no path of the disk is ever read. It writes nothing itself: change answers the rows.
import {
  brokenFormat,
  encodeCsv,
  filterFile,
  maskedTable,
  numeric,
  safeArtifactName,
  tableSummary
} from './agent-tools.js'
import {Problem} from './core.js'
import {limits} from './engine-contract.js'
import {sha} from './engine-identity.js'
import {bodyAt} from './engine-products.js'

// The limits of a chat, over what is stored.
const MOST = {files: 16, file: 64 * 1024, chat: 256 * 1024}

const no = (code, more = {}) => ({ok: false, code, ...more})
class Refused extends Error {
  /** @param {string} code @param {string} [at] @param {string} [say] */
  constructor(code, at, say) {
    super(code)
    this.code = code
    this.at = at
    this.say = say
  }
}
/** @returns {never} */
const refuse = (code, at, say) => {
  throw new Refused(code, at, say)
}
const answered = fn => {
  try {
    return fn()
  } catch (error) {
    if (error instanceof Refused)
      return no(error.code, {...(error.at && {at: error.at}), ...(error.say && {say: error.say})})
    throw error
  }
}

const textOf = row => (typeof row.body.text === 'string' ? row.body.text : null)
const textSha = text => sha(Buffer.from(text))
const size = text => Buffer.byteLength(text)
const facts = row => {
  const text = textOf(row)
  return text === null
    ? {name: row.body.name, bytes: row.body.bytes ?? null, sha: row.body.sha ?? null}
    : {name: row.body.name, bytes: size(text), sha: textSha(text)}
}
const low = unit => unit >= '\udc00' && unit <= '\udfff'

// The ITEMs from start on that one page holds.
function page(all, start) {
  const data = []
  let length = 2
  for (const next of all.slice(start)) {
    length += JSON.stringify(next).length + 1
    if (data.length && length > limits.page) break
    data.push(next)
  }
  return {data, omitted: all.length - start - data.length}
}

function paged(input, all, ref) {
  let start = 0
  if (input.cursor !== undefined) {
    const form = /^p1\.(\d{1,9})$/.exec(input.cursor) ?? refuse('invalid_input', 'cursor')
    start = Number(form[1])
  }
  const {data, omitted} = page(all, start)
  return {
    ok: true,
    data,
    omitted,
    cursor: omitted ? 'p1.' + (start + data.length) : null,
    evidence: {kind: 'digest', ref, sha: sha(data.map(one => one.source))}
  }
}

/** @param {{clock: {now: () => number}}} ports */
export function filesKind({clock}) {
  // The files of one chat that are of this account. A chat that holds files of another account alone is foreign.
  function held(view, chat, account) {
    const all = view.rows('files').filter(row => row.body.chat === chat && row.status !== 'deleted')
    const mine = all.filter(row => row.account === account)
    if (all.length && !mine.length) refuse('not_found')
    return mine.sort((a, b) => (a.body.name < b.body.name ? -1 : a.body.name > b.body.name ? 1 : 0))
  }
  const readable = (view, {input, requester, allowed}) => held(view, input.chat, requester.account.id).filter(allowed)
  const one = (view, request) =>
    readable(view, request).find(row => row.id === request.input.file) ?? refuse('not_found')

  const given = (row, kind, value, over = {}) => ({
    kind,
    author: row.draftedBy ?? row.author,
    at: clock.now(),
    value,
    source: {kind: 'file', id: row.id, revision: row.revision, sha: sha(row.body)},
    restrictedTo: row.restrictedTo,
    partial: false,
    omitted: 0,
    sources: [],
    ...over
  })
  const single = (row, item) => ({
    ok: true,
    data: [item],
    omitted: 0,
    cursor: null,
    evidence: {kind: 'revision', ref: row.id, sha: sha(row.body)}
  })

  // A range moved to whole characters, of which the ITEM gives the longest start that the page holds.
  function ranged(row, {from = 0, to}) {
    const text = textOf(row)
    if (text === null) {
      const {name, bytes, sha: digest} = facts(row)
      const value = {name, kind: row.body.kind ?? null, bytes, sha: digest}
      return single(row, given(row, 'file', value, {partial: true}))
    }
    let start = Math.min(from, text.length),
      end = Math.max(start, Math.min(to ?? text.length, text.length))
    if (low(text[start])) start--
    if (low(text[end])) end++
    const whole = text.slice(start, end)
    const cut = length => {
      const part = whole.slice(0, low(whole[length]) ? length - 1 : length)
      const omitted = text.length - part.length
      return given(row, 'file', {name: row.body.name, text: part}, {partial: omitted > 0, omitted})
    }
    // A character takes at least one of the page in JSON, so no longer start can fit.
    let least = 0,
      most = Math.min(whole.length, limits.page)
    while (least < most) {
      const middle = Math.ceil((least + most) / 2)
      if (JSON.stringify([cut(middle)]).length <= limits.page) least = middle
      else most = middle - 1
    }
    return single(row, cut(least))
  }

  function search(view, request) {
    const phrase = new RegExp(request.input.text.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&'), 'iu')
    const hits = readable(view, request).flatMap(row =>
      (textOf(row) ?? '').split(/\r\n?|\n/).flatMap((value, index) => {
        const at = value.search(phrase)
        if (at === -1) return []
        const start = Math.max(0, at - 20)
        const snippet = value.slice(start, start + 160).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '')
        return [given(row, 'file', {name: row.body.name, line: index + 1, snippet})]
      })
    )
    return paged(request.input, hits, 'search')
  }

  function verify(view, request) {
    const row = one(view, request)
    const {name, bytes, sha: digest} = facts(row)
    const matches = digest === 'sha256:' + request.input.sha256
    return single(row, given(row, 'file', {name, bytes, sha: digest, matches}))
  }

  // Two values compare as numbers where both are numeric, else as strings. null equals null alone.
  const compare = (a, b) =>
    numeric(a) && numeric(b) ? Number(a) - Number(b) : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
  const fits = {
    eq: (a, b) => compare(a, b) === 0,
    ne: (a, b) => compare(a, b) !== 0,
    lt: (a, b) => compare(a, b) < 0,
    lte: (a, b) => compare(a, b) <= 0,
    gt: (a, b) => compare(a, b) > 0,
    gte: (a, b) => compare(a, b) >= 0,
    contains: (a, b) => String(a).includes(String(b))
  }
  const passes = (cell, {op, value}) =>
    cell === null || value === null ? op === 'eq' && cell === value : fits[op](cell, value)

  // What the check of hub/agent-tools.js says can quote the file, so it goes nowhere.
  const checked = (at, fn) => {
    try {
      return fn()
    } catch (error) {
      if (error instanceof Problem) refuse('invalid_input', at)
      throw error
    }
  }

  // The one table of data.query and data.save: filters, sort and limit, then the columns or the aggregate. left counts
  // the rows that fitted the filters and that limit cut.
  function table(row, input) {
    const {columns, filters = [], sort, limit, aggregate, column, group_by: groupBy} = input
    const text = textOf(row) ?? refuse('invalid_input', 'file')
    const {cols, rows} = checked('file', () => maskedTable({name: row.body.name, text}))
    const known = (names, at) => {
      if (!names.every(name => cols.includes(name))) refuse('invalid_input', at)
    }
    known(columns ?? [], 'columns')
    known(
      filters.map(filter => filter.column),
      'filters'
    )
    known(sort ? [sort.column] : [], 'sort')
    known(column === undefined ? [] : [column], 'column')
    known(groupBy === undefined ? [] : [groupBy], 'group_by')
    const found = rows.filter(cells => filters.every(filter => passes(cells[filter.column], filter)))
    if (sort) {
      const numbers = rows.every(cells => numeric(cells[sort.column]))
      const by = cells => (numbers ? Number(cells[sort.column]) : String(cells[sort.column]))
      const way = sort.descending ? -1 : 1
      found.sort((a, b) => way * (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0))
    }
    const taken = found.slice(0, limit ?? found.length)
    if (aggregate) {
      if (groupBy === aggregate) refuse('invalid_input', 'group_by')
      // A sum or a mean of no row is none.
      if (aggregate !== 'count' && !taken.length) refuse('invalid_input', 'column')
      const summary = checked('column', () => tableSummary({cols, rows: taken}, {aggregate, column, groupBy}))
      return {...summary, left: 0}
    }
    const names = columns?.length ? columns : cols
    return {
      cols: names,
      rows: taken.map(cells => Object.fromEntries(names.map(name => [name, cells[name]]))),
      left: found.length - taken.length
    }
  }

  // Whole rows from the cursor on, as many as one page holds.
  function query(view, request) {
    const row = one(view, request)
    let start = 0
    if (request.input.cursor !== undefined) {
      const form = /^p1\.(\d{1,9})$/.exec(request.input.cursor) ?? refuse('invalid_input', 'cursor')
      start = Number(form[1])
    }
    const {rows, left} = table(row, request.input)
    const data = []
    let length = 2
    for (const cells of rows.slice(start)) {
      const next = given(row, 'row', cells)
      length += JSON.stringify(next).length + 1
      if (length > limits.page) break
      data.push(next)
    }
    const end = start + data.length
    return {
      ok: true,
      data,
      omitted: rows.length + left - end,
      cursor: data.length && end < rows.length ? 'p1.' + end : null,
      evidence: {kind: 'revision', ref: row.id, sha: sha(row.body)}
    }
  }

  const reads = {
    'files.list': (view, request) =>
      paged(
        request.input,
        readable(view, request).map(row => given(row, 'file', facts(row))),
        'list'
      ),
    'files.read': (view, request) => ranged(one(view, request), request.input),
    'files.search': search,
    'files.verify': verify,
    'data.query': query
  }

  // A new file of a chat under a name that no file of it has.
  function fresh(mine, asked) {
    const name = safeArtifactName(asked)
    const folded = name?.toLowerCase()
    if (!name || mine.some(row => row.body.name.toLowerCase() === folded)) refuse('invalid_input', 'name')
    return name
  }
  // What files.write, data.save and files.edit would store. Each refuses what it cannot.
  function written(view, {input, account}) {
    const mine = held(view, input.chat, account)
    return {mine, name: fresh(mine, input.name), asked: input.content}
  }
  // The whole table as a new file, from a file of the same chat.
  function saved(view, {input, account}) {
    const mine = held(view, input.chat, account)
    const source = mine.find(row => row.id === input.file) ?? refuse('not_found')
    const name = fresh(mine, input.name)
    if (!/\.(csv|json)$/i.test(name)) refuse('invalid_input', 'name')
    const {cols, rows} = table(source, input)
    const asked = /\.csv$/i.test(name)
      ? encodeCsv(
          cols,
          rows.map(cells => cols.map(col => cells[col]))
        )
      : JSON.stringify(rows)
    return {mine, name, asked, source, count: rows.length}
  }
  function edited(view, {input, account, id, revision}) {
    const mine = held(view, input.chat, account)
    const row = mine.find(found => found.id === id) ?? refuse('not_found')
    if (row.revision !== revision) refuse('stale_revision')
    const text = textOf(row) ?? refuse('invalid_input', 'file')
    const at = text.indexOf(input.find)
    if (!input.find || at === -1 || at !== text.lastIndexOf(input.find)) refuse('invalid_input', 'find')
    const asked = text.slice(0, at) + input.replace + text.slice(at + input.find.length)
    return {mine, row, name: row.body.name, asked}
  }

  // The text as it would be stored: what looks like a credential is taken out, and a .json or .csv file has to be
  // whole. A refusal leaves the version before in place. A file that a person imports does not come this way.
  function formed({name, asked}) {
    const text = filterFile(name, asked)
    const broken = brokenFormat(name, text)
    if (broken) refuse('invalid_input', 'content', broken)
    return text
  }
  // Then the limits count.
  function kept(mine, {name, asked, row = null}) {
    const text = formed({name, asked})
    const others = mine.filter(found => found !== row)
    const total = others.reduce((sum, found) => sum + size(textOf(found) ?? ''), size(text))
    if ((!row && mine.length >= MOST.files) || size(text) > MOST.file || total > MOST.chat) refuse('limit_reached')
    return {text, filtered: text !== asked}
  }

  function stored(command, row, filtered, more = {}) {
    const digest = sha(row.body)
    const value = {name: row.body.name, bytes: size(row.body.text), sha: row.body.sha, filtered, ...more}
    return {
      ok: true,
      changes: [{table: 'files', id: row.id, value: {...row, operation: command.operation, digest: command.digest}}],
      revision: row.revision,
      evidence: {kind: 'revision', ref: row.id, sha: digest},
      data: [given(row, 'file', value)]
    }
  }

  // Both write. What a restricted run writes keeps its restriction.
  function restriction(view, command, row) {
    const run = view.run(command.run)?.restrictedTo ?? 'none'
    const own = row?.restrictedTo ?? 'none'
    if (run === 'none') return own
    return own === 'none' ? [...run] : own.filter(machine => run.includes(machine))
  }

  // The new row of files.write and of data.save. What was made from a file is held back as that file is.
  function created(view, command, author, made, {input, source = /** @type {any} */ (null), more = {}}) {
    const {text, filtered} = kept(made.mine, made)
    const hex = sha(command.operation).slice(7)
    const id = [hex.slice(0, 8), hex.slice(8, 12), '4' + hex.slice(13, 16), '8' + hex.slice(17, 20), hex.slice(20, 32)]
    const beside = made.mine[0]
    return stored(
      command,
      {
        kind: 'file',
        id: id.join('-'),
        revision: 1,
        title: made.name,
        account: command.actor.account,
        workspace: command.workspace,
        author,
        draftedBy: null,
        withheld: source ? source.withheld : made.mine.some(row => row.withheld),
        restrictedTo: restriction(view, command, source),
        draftOf: 'none',
        ownerOfChat: beside?.ownerOfChat ?? (command.actor.kind === 'connection' ? command.actor : 'none'),
        universe: 'none',
        status: 'known',
        body: {chat: input.chat, name: made.name, text, sha: textSha(text)}
      },
      filtered,
      more
    )
  }

  const changes = {
    'files.write': (view, {command, input, author}) =>
      created(view, command, author, written(view, {input, account: command.actor.account}), {input}),
    'data.save'(view, {command, input, author}) {
      const made = saved(view, {input, account: command.actor.account})
      return created(view, command, author, made, {input, source: made.source, more: {rows: made.count}})
    },
    'files.edit'(view, {command, input}) {
      const {target} = command
      const made = edited(view, {input, account: command.actor.account, id: target.id, revision: target.revision})
      const {text, filtered} = kept(made.mine, made)
      const {row} = made
      return stored(
        command,
        {
          ...row,
          revision: row.revision + 1,
          restrictedTo: restriction(view, command, row),
          body: {...row.body, text, sha: textSha(text)}
        },
        filtered
      )
    }
  }

  const inputOf = (view, command) => command.input ?? JSON.parse(view.text(command.textId).text)
  const carrying = (view, operation) => view.rows('files').find(row => row.operation === operation)
  const item = (view, {kind, id}) => (kind === 'file' ? (view.row('files', id) ?? null) : null)

  return Object.freeze({
    name: 'files',
    kinds: ['file'],
    actions: [...Object.keys(reads), ...Object.keys(changes)],
    item,
    at(view, ref) {
      const row = item(view, ref)
      if (!row || ref.revision === undefined || ref.revision === null || ref.revision === row.revision) return row
      const found = bodyAt(view, ref)
      return found ? {...row, ...found} : null
    },
    precheck(view, {row, input, target, requester}) {
      const account = requester.account.id
      const checks = {
        'files.write': () => written(view, {input, account}),
        'data.save': () => saved(view, {input, account}),
        'files.edit': () => edited(view, {input, account, id: target.id, revision: input.revision})
      }
      // The reason reaches the model from here alone: a refusal of change carries its code only.
      const found = answered(() => {
        const made = checks[row.id]?.()
        if (made) formed(made)
      })
      return found?.ok === false ? {place: null, candidates: [], at: null, ...found} : {ok: true}
    },
    read: (view, request) =>
      Object.hasOwn(reads, request.action) ? answered(() => reads[request.action](view, request)) : no('unsupported'),
    change(view, {command, author}) {
      if (!Object.hasOwn(changes, command.action)) return no('unsupported')
      const input = inputOf(view, command)
      return answered(() => changes[command.action](view, {command, input, author}))
    },
    readBack(view, {operation}) {
      const row = carrying(view, operation)
      return row ? {revision: row.revision, sha: sha(row.body)} : null
    },
    find(view, operation) {
      const row = carrying(view, operation)
      return row
        ? {
            target: {kind: 'file', id: row.id, revision: row.revision},
            revision: row.revision,
            sha: sha(row.body),
            digest: row.digest
          }
        : null
    }
  })
}
