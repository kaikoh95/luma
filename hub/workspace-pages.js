// Contract 4G, PAGES: one answer of the feed cut into pages whose rows stay within a number of bytes, and the join of
// those pages at the other end. Both are pure. A box is base64url, so one of its characters is one byte of the JSON.
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const order = (a, b) => compare(a.table, b.table) || compare(a.id, b.id)
const cuttable = box => typeof box === 'string' && box.length > 1

const bytesOf = value => Buffer.byteLength(JSON.stringify(value))
// The bytes of a row around the characters of its box.
const frameOf = (row, at) => bytesOf({...row, slice: {at, of: row.box.length}, box: ''})
const wholeOf = row => (typeof row.box === 'string' ? bytesOf({...row, box: ''}) + row.box.length : bytesOf(row))

// The row that the page begins with, and where in its box. more is trusted for its place only.
function placeOf(rows, more) {
  const after = more?.after
  if (!Array.isArray(after) || typeof after[0] !== 'string' || typeof after[1] !== 'string') return {from: 0, offset: 0}
  const place = {table: after[0], id: after[1]}
  const found = rows.findIndex(row => order(row, place) >= 0)
  const from = found < 0 ? rows.length : found
  const row = rows[from]
  if (!row || order(row, place) || !(more.at > 0)) return {from: row && !order(row, place) ? from + 1 : from, offset: 0}
  const goesOn = row.revision === more.revision && Number.isInteger(more.at) && more.at < (row.box?.length ?? 0)
  return {from, offset: goesOn ? more.at : 0}
}

export function pageOf(input, {bytes, more = null}) {
  const rows = [...input].sort(order)
  const next = more?.next ?? null
  const {from, offset} = placeOf(rows, more)
  const sizes = []
  const sizeOf = index => (sizes[index] ??= wholeOf(rows[index]))
  // What a page needs behind a row so that it need not end between two rows: every following row that cannot be cut,
  // each with its comma, and one character of the next that can.
  const behind = (index, limit) => {
    let need = 0
    for (let j = index + 1; j < rows.length && need <= limit; j++) {
      if (cuttable(rows[j].box)) return need + 1 + frameOf(rows[j], 0) + 1
      need += 1 + sizeOf(j)
    }
    return need
  }

  const page = []
  let used = 2
  for (let i = from; i < rows.length; i++) {
    const row = rows[i],
      at = i === from ? offset : 0
    const comma = page.length ? 1 : 0
    const room = bytes - used - comma
    const rest = at ? row.box.slice(at) : row.box
    const whole = at ? {...row, slice: {at, of: row.box.length}, box: rest} : row
    const size = at ? frameOf(row, at) + rest.length : sizeOf(i)
    const fits = size <= room
    if (!fits || size + behind(i, room - size) > room) {
      // A cut leaves at least one character of the box for the next page.
      const length = cuttable(rest) ? Math.min(room - frameOf(row, at), rest.length - 1) : 0
      if (length > 0) {
        page.push({...row, slice: {at, of: row.box.length}, box: rest.slice(0, length)})
        return {rows: page, more: {next, after: [row.table, row.id], at: at + length, revision: row.revision}}
      }
      if (!fits) break
    }
    page.push(whole)
    used += comma + size
  }

  const last = page.at(-1)
  const left = last ? order(last, rows.at(-1)) < 0 : from < rows.length
  if (!left) return {rows: page, more: null}
  if (!last) throw new Error('page_too_small')
  return {rows: page, more: {next, after: [last.table, last.id], at: 0, revision: last.revision}}
}

// ---------------------------------------------------------------- the other end
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isCount = value => Number.isInteger(value) && value >= 0

function validRow(row) {
  if (!isObject(row) || typeof row.table !== 'string' || typeof row.id !== 'string' || !isCount(row.revision))
    return false
  if (row.slice === undefined) return row.box === null || typeof row.box === 'string'
  const {slice, box} = row
  return (
    isObject(slice) &&
    isCount(slice.at) &&
    isCount(slice.of) &&
    typeof box === 'string' &&
    box.length > 0 &&
    slice.at + box.length <= slice.of
  )
}
const validMore = more => more === null || (isObject(more) && Array.isArray(more.after) && isCount(more.at))

export function join() {
  const rows = []
  // The row that the last page cut: its revision, the length of its box, and the parts held so far.
  let cut = null
  let start = null
  let dead = false

  function take(page) {
    if (!isObject(page) || !Array.isArray(page.rows) || !validMore(page.more)) return false
    const {line, next, keyVersion, more} = page
    start ??= {line, next, keyVersion, moreNext: more?.next}
    if (line !== start.line || next !== start.next || keyVersion !== start.keyVersion) return false
    if (more && (more.next !== start.moreNext || !page.rows.length)) return false
    if (cut && !page.rows.length) return false

    for (const [index, row] of page.rows.entries()) {
      if (!validRow(row)) return false
      const {slice, box, ...fields} = row
      const at = slice?.at ?? 0
      if (index === 0 && cut) {
        if (order(row, rows.at(-1))) return false
        if (at) {
          if (row.revision !== cut.revision || slice.of !== cut.of || at !== cut.length) return false
        } else cut = null
        rows.pop()
      } else if (at || (rows.length && order(rows.at(-1), row) >= 0)) return false

      rows.push({...fields, box})
      if (slice) {
        cut ??= {revision: row.revision, of: slice.of, length: 0, parts: []}
        cut.parts.push(box)
        cut.length += box.length
        if (cut.length < cut.of) {
          if (index !== page.rows.length - 1) return false
          continue
        }
        rows.at(-1).box = cut.parts.join('')
      }
      cut = null
    }

    const last = rows.at(-1)
    if (!more) return !cut
    return (
      more.after[0] === last.table &&
      more.after[1] === last.id &&
      more.at === (cut?.length ?? 0) &&
      (!cut || more.revision === cut.revision)
    )
  }

  return {
    add(page) {
      if (dead) return null
      const good = take(page)
      dead = !good || !page.more
      return good && !page.more ? rows : null
    }
  }
}
