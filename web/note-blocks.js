// The block index that stands beside the text of a note. The text is the one
// truth. The page and the coordinator both run this file, so it stays pure.
import {noteRows} from './note-lines.js'

const SMALL = 200
const STORED_BLOCKS = 8192
const diagramHeader = '\x60\x60\x60luma-diagram'

// The rows of a text, without the empty one that follows its last line end.
function rowsOf(text) {
  const rows = Array.from(noteRows(text))
  if (rows.length && rows.at(-1).offset >= text.length) rows.pop()
  return rows
}

// A rectangular pipe table with a Markdown divider, as web/note-rich.js draws it.
function cells(row) {
  if (!row || row.fenced || !/^[ \t]*\|.*\|[ \t]*$/.test(row.raw) || row.raw.includes('\\|')) return
  return row.raw.trim().slice(1, -1).split('|')
}
function tableEnd(rows, at) {
  const width = cells(rows[at])?.length
  if (!width) return -1
  const divider = cells(rows[at + 1])
  if (divider?.length !== width || divider.some(cell => !/^:?-{3,}:?$/.test(cell.trim()))) return -1
  let next = at + 2
  while (cells(rows[next])?.length === width) next++
  return next - 1
}

// The units of a text: a whole fence, a whole table or one line.
function* unitsOf(text) {
  const rows = rowsOf(text)
  for (let i = 0; i < rows.length; ) {
    const row = rows[i]
    let last = i,
      kind = 'line'
    if (row.opensFence) {
      do last++
      while (last < rows.length && !rows[last].closesFence)
      kind = row.raw === diagramHeader && rows[last]?.raw === '\x60\x60\x60' ? 'diagram' : 'code'
      last = Math.min(last, rows.length - 1)
    } else {
      const end = tableEnd(rows, i)
      if (end >= 0) {
        last = end
        kind = 'table'
      }
    }
    yield {
      start: row.offset,
      end: rows[last + 1]?.offset ?? text.length,
      kind,
      lines: last - i + 1,
      blank: kind === 'line' && /^[ \t]*$/.test(row.raw),
      heading: kind === 'line' && /^ {0,3}#{1,6}([ \t]|$)/.test(row.raw)
    }
    i = last + 1
  }
}

// The blocks of a text that starts at a block boundary. `previous` is the block
// before it, where there is one: a small code block or table may join it.
function segment(text, previous = null) {
  const blocks = []
  let pending = null
  const block = ({start, end, kind, lines}) => blocks.push({start, length: end - start, kind, lines})
  function close() {
    if (!pending) return
    const {start, end, lines, plain, held} = pending
    pending = null
    if (plain) return block({start, end, kind: 'text', lines})
    const last = blocks.at(-1) ?? previous
    if (last?.kind !== 'text') return held.forEach(block)
    last.length += end - start
    last.lines += lines
  }
  for (const unit of unitsOf(text)) {
    const length = unit.end - unit.start
    if (unit.kind === 'diagram' || (unit.kind !== 'line' && length >= SMALL)) {
      close()
      block(unit)
      continue
    }
    const full = pending?.plain && pending.end - pending.start >= SMALL
    if (full && unit.heading) close()
    pending ??= {start: unit.start, end: unit.start, lines: 0, plain: false, held: []}
    pending.end = unit.end
    pending.lines += unit.lines
    if (unit.kind === 'line') pending.plain = true
    else pending.held.push(unit)
    if (full && unit.blank) close()
  }
  close()
  return blocks
}

const atIds = blocks => blocks.map(block => ({...block, id: 'at-' + block.start}))

export function indexBlocks(text, {newId, revision}) {
  const found = segment(text)
  const blocks =
    found.length > STORED_BLOCKS
      ? atIds(found).map(block => ({...block, revision}))
      : found.map(block => ({id: newId(), revision, ...block}))
  return {length: text.length, blocks}
}

export const stored = index =>
  index.blocks.length > STORED_BLOCKS ? null : index.blocks.map(({id, revision, length}) => [id, revision, length])

export function open(text, form) {
  if (!Array.isArray(form)) return null
  const blocks = []
  let start = 0
  for (const entry of form) {
    const [id, revision, length] = entry ?? []
    if (typeof id !== 'string' || !Number.isSafeInteger(revision) || !Number.isSafeInteger(length) || length < 1)
      return null
    const found = Array.from(unitsOf(text.slice(start, start + length)))
    blocks.push({
      id,
      revision,
      start,
      length,
      kind: found.length === 1 && found[0].kind !== 'line' ? found[0].kind : 'text',
      lines: found.reduce((sum, unit) => sum + unit.lines, 0)
    })
    start += length
  }
  return start === text.length ? {length: start, blocks} : null
}

// The first item for which `past` holds, in a list where it holds from there on.
function firstIndex(items, past) {
  let low = 0,
    high = items.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (past(items[middle])) high = middle
    else low = middle + 1
  }
  return low
}

// The source of a drawing: its block without the line end behind the closing fence.
const drawingAt = (text, {start, length}) => text.slice(start, start + length).replace(/(\r\n?|\n)$/, '')

// Where the new text differs, cut into blocks again from two blocks before the
// change until a boundary of the old index comes up behind it.
function resegment(blocks, before, after) {
  const shorter = Math.min(before.length, after.length)
  let head = 0,
    tail = 0
  while (head < shorter && before[head] === after[head]) head++
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  const changedEnd = after.length - tail,
    delta = after.length - before.length
  let first = Math.max(0, firstIndex(blocks, block => block.start > head) - 3),
    reach = changedEnd + 1024
  for (;;) {
    const from = blocks[first]?.start ?? 0
    const lineEnd = /\r\n?|\n/g
    lineEnd.lastIndex = reach
    const found = reach < after.length ? lineEnd.exec(after) : null
    const to = found ? found.index + found[0].length : after.length
    const previous = first ? {kind: blocks[first - 1].kind, length: 0, lines: 0} : null
    const fresh = segment(after.slice(from, to), previous).map(block => ({...block, start: block.start + from}))
    // Something joins the block before: that one has to be cut again too.
    if (previous?.length) {
      first--
      continue
    }
    const whole = to === after.length
    // A block's end is certain once the blocks behind it are.
    for (let m = 0; m < fresh.length - (whole ? 0 : 2); m++) {
      const end = fresh[m].start + fresh[m].length
      if (end <= changedEnd) continue
      const next = firstIndex(blocks, block => block.start >= end - delta)
      if (
        next > first &&
        blocks[next]?.start === end - delta &&
        (blocks[next - 1].kind === 'text') === (fresh[m].kind === 'text')
      )
        return {first, next, fresh: fresh.slice(0, m + 1), delta}
    }
    if (whole) return {first, next: blocks.length, fresh, delta}
    reach = to + (to - from)
  }
}

// The pairs [old, new] of equal pieces in the same order, as many as there are.
function equalPairs(old, fresh) {
  const pairs = [],
    ends = []
  let low = 0,
    a = old.length,
    b = fresh.length
  while (low < a && low < b && old[low] === fresh[low]) {
    pairs.push([low, low])
    low++
  }
  while (a > low && b > low && old[a - 1] === fresh[b - 1]) ends.unshift([--a, --b])
  const height = a - low,
    width = b - low
  if (height * width > 1_000_000) {
    // Too much for a table: take each new piece at its next place in the old.
    const places = new Map()
    for (let i = low; i < a; i++) places.has(old[i]) ? places.get(old[i]).push(i) : places.set(old[i], [i])
    let used = low - 1
    for (let j = low; j < b; j++) {
      const list = places.get(fresh[j])
      const i = list?.[firstIndex(list, place => place > used)]
      if (i !== undefined) {
        pairs.push([i, j])
        used = i
      }
    }
  } else if (height && width) {
    const best = new Uint32Array((height + 1) * (width + 1)),
      at = (i, j) => i * (width + 1) + j
    for (let i = height - 1; i >= 0; i--)
      for (let j = width - 1; j >= 0; j--)
        best[at(i, j)] =
          old[low + i] === fresh[low + j]
            ? best[at(i + 1, j + 1)] + 1
            : Math.max(best[at(i + 1, j)], best[at(i, j + 1)])
    for (let i = 0, j = 0; i < height && j < width; ) {
      if (old[low + i] === fresh[low + j]) pairs.push([low + i++, low + j++])
      else if (best[at(i + 1, j)] >= best[at(i, j + 1)]) i++
      else j++
    }
  }
  return pairs.concat(ends)
}

// The blocks of `after` with what they keep of the old ones. A block that is new
// has no ID yet.
function carry(index, before, after, revision) {
  if (before === after) return index.blocks
  const {first, next, fresh, delta} = resegment(index.blocks, before, after)
  const old = index.blocks.slice(first, next)
  const piece = (text, block) => text.slice(block.start, block.start + block.length)
  const pairs = equalPairs(
    old.map(block => piece(before, block)),
    fresh.map(block => piece(after, block))
  )
  const made = new Array(fresh.length),
    kept = new Set()
  const keep = (i, j) => {
    made[j] = {...fresh[j], id: old[i].id, revision: old[i].revision}
    kept.add(i)
  }
  for (const [i, j] of pairs) keep(i, j)
  // A drawing that is gone here and new there with the same source has moved. Two of a kind pair in order.
  const gone = new Map()
  old.forEach((block, i) => {
    if (kept.has(i) || block.kind !== 'diagram') return
    const source = drawingAt(before, block)
    gone.has(source) ? gone.get(source).push(i) : gone.set(source, [i])
  })
  fresh.forEach((block, j) => {
    if (made[j] || block.kind !== 'diagram') return
    const i = gone.get(drawingAt(after, block))?.shift()
    if (i !== undefined) keep(i, j)
  })
  const rest = old.filter((_, i) => !kept.has(i))
  let taken = 0
  for (let j = 0; j < fresh.length; j++) made[j] ??= {...fresh[j], id: rest[taken++]?.id, revision}
  return index.blocks.slice(0, first).concat(
    made,
    index.blocks.slice(next).map(block => (delta ? {...block, start: block.start + delta} : block))
  )
}

export function reindex(index, before, after, {newId, revision}) {
  let blocks = carry(index, before, after, revision)
  if (blocks.length > STORED_BLOCKS) blocks = atIds(blocks)
  // An index too long to be stored has no IDs to keep.
  else if (index.blocks.length > STORED_BLOCKS) blocks = blocks.map(block => ({...block, id: newId(), revision}))
  else blocks = blocks.map(block => (block.id === undefined ? {...block, id: newId()} : block))
  return {length: after.length, blocks}
}

export function ranges(text, size = 16_384) {
  const found = []
  for (let start = 0; start < text.length; ) {
    let end = Math.min(text.length, start + size)
    if (end < text.length) {
      let cut = end
      while (cut > start && !/\s/.test(text[cut - 1])) cut--
      if (cut > start) end = cut
      if (insidePair(text, end)) end = end - 1 > start ? end - 1 : end + 1
    }
    found.push({start, length: end - start})
    start = end
  }
  return found
}

// Between the two halves of a surrogate pair or of a CRLF.
function insidePair(text, at) {
  const left = text.charCodeAt(at - 1),
    right = text.charCodeAt(at)
  return (left === 13 && right === 10) || (left >= 0xd800 && left < 0xdc00 && right >= 0xdc00 && right < 0xe000)
}

export function anchorAt(index, position, side) {
  const {blocks} = index
  const at = Math.max(0, Math.min(position, index.length))
  const found =
    side === 'before'
      ? firstIndex(blocks, block => block.start + block.length >= at)
      : firstIndex(blocks, block => block.start + block.length > at)
  const block = blocks[Math.min(found, blocks.length - 1)]
  return block ? {block: block.id, offset: at - block.start, side} : null
}

export function positionOf(index, anchor) {
  const block = index.blocks.find(held => held.id === anchor.block)
  return block ? block.start + Math.min(anchor.offset, block.length) : null
}

// An offset inside a character or a CRLF goes to its start.
export function units(text, offset, from, to) {
  const at = {utf16: 0, codepoint: 0, byte: 0}
  while (at.utf16 < text.length) {
    const point = text.codePointAt(at.utf16)
    const step =
      point === 13 && text.charCodeAt(at.utf16 + 1) === 10
        ? {utf16: 2, codepoint: 2, byte: 2}
        : {
            utf16: point > 0xffff ? 2 : 1,
            codepoint: 1,
            byte: point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4
          }
    if (at[from] + step[from] > offset) break
    for (const unit in at) at[unit] += step[unit]
  }
  return at[to]
}

// The highest rank of an ID that stands in front of a row, where A is 1 and A0 is 27.
function markOf(source) {
  let mark = 0
  for (const [, letter, number] of source.matchAll(/^([A-Z])([0-9]{0,2}) /gm))
    mark = Math.max(mark, 26 * (number ? Number(number) + 1 : 0) + letter.charCodeAt(0) - 64)
  return mark
}

// The source of a drawing holds no title. Its mark never goes down, and where it came from is found once, when its
// block is new. find gets the source: this file has no hash.
export function diagrams(text, index, before = [], find = null) {
  const known = new Map(before.map(diagram => [diagram.id, diagram]))
  return index.blocks
    .filter(block => block.kind === 'diagram')
    .map(block => {
      const source = drawingAt(text, block),
        held = known.get(block.id)
      return {
        id: block.id,
        title: '',
        mark: Math.max(held?.mark ?? 0, markOf(source)),
        from: (held ? held.from : find?.(source)) ?? null
      }
    })
}

const refused = (at, code = 'invalid_input') => ({ok: false, code, at})

function replaceText(text, {from, to, text: added}) {
  const start = typeof from === 'string' && from ? text.indexOf(from) : -1
  if (start < 0 || text.indexOf(from, start + 1) >= 0) return refused('from')
  const end = typeof to === 'string' && to ? text.indexOf(to, start) : -1
  if (end < 0) return refused('to')
  if (typeof added !== 'string') return refused('text')
  return {ok: true, text: text.slice(0, start) + added + text.slice(end + to.length)}
}

function append(text, {text: added}) {
  if (typeof added !== 'string') return refused('text')
  if (!text) return {ok: true, text: added}
  let fenced = false
  for (const row of noteRows(text)) {
    if (row.opensFence) fenced = true
    if (row.closesFence) fenced = false
  }
  if (fenced) return refused('text')
  const count = {'\n': 0, '\r\n': 0, '\r': 0}
  for (const [end] of text.matchAll(/\r\n?|\n/g)) count[end]++
  const end = Object.keys(count).reduce((most, next) => (count[next] > count[most] ? next : most))
  const parted = value => {
    const lines = value.split(/\r\n?|\n/)
    return lines.length > 1 && lines.at(-1) === '' && !lines.at(-2).trim()
  }
  let made = text
  while (!parted(made)) made += end
  return {ok: true, text: made + added}
}

// A split or a label goes to the one drawing that the op names, by the part of the ID before the point or else by
// the one drawing of the note that has the ID.
function changeDrawing(text, blocks, op, marks, diagram) {
  const at = op.op === 'split-edge' ? 'edge' : 'node'
  const name = String(op[at])
  const point = name.lastIndexOf('.')
  const row = new RegExp('^' + name.replace(/[^A-Za-z0-9]/g, '') + ' ', 'm')
  const found = blocks.filter(
    block =>
      block.kind === 'diagram' && (point < 0 ? row.test(drawingAt(text, block)) : block.id === name.slice(0, point))
  )
  if (found.length !== 1) return refused(at)
  const [{id, revision, start, length}] = found
  const source = text.slice(start, start + length)
  const made = diagram({source, id, revision, mark: marks.get(id) ?? 0}, op)
  if (!made.ok) return made
  marks.set(id, made.mark)
  return {ok: true, text: text.slice(0, start) + made.source + text.slice(start + length)}
}

export function patchText(text, index, ops, {diagram, diagrams = []}) {
  const marks = new Map(diagrams.map(held => [held.id, held.mark]))
  let result = text
  for (const op of ops) {
    let made
    if (op?.op === 'replace-text') made = replaceText(result, op)
    else if (op?.op === 'append') made = append(result, op)
    else if (op?.op !== 'split-edge' && op?.op !== 'set-label') return refused('op')
    else if (!diagram) return refused('op', 'unsupported')
    else made = changeDrawing(result, carry(index, text, result, null), op, marks, diagram)
    if (!made.ok) return refused(made.at ?? 'op', made.code ?? 'invalid_input')
    result = made.text
  }
  const same = new Map(carry(index, text, result, null).map(block => [block.id, block.revision]))
  const touched = index.blocks.filter(block => same.get(block.id) !== block.revision).map(block => block.id)
  return {ok: true, text: result, touched}
}
