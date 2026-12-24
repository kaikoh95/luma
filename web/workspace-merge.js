// @ts-check
// A conservative three-way merge of note text, by whole lines. Refusing is safe:
// the caller keeps both versions.
import {noteRows} from './note-lines.js'

// Each line with its own end, and the fenced blocks as [start,end) line ranges.
function parse(text) {
  const rows = [...noteRows(text)]
  const lines = rows.map((row, i) => text.slice(row.offset, rows[i + 1]?.offset ?? text.length))
  // noteRows yields one empty row after a trailing newline. It is not a line.
  if (!lines.at(-1)) lines.pop()
  const blocks = []
  let start
  for (const {line, opensFence, closesFence} of rows) {
    if (opensFence) start = line
    if (closesFence) {
      blocks.push({start, end: line + 1})
      start = undefined
    }
  }
  // An unclosed fence also holds whatever is appended to the text.
  if (start !== undefined) blocks.push({start, end: lines.length, open: true})
  return {lines, blocks}
}

// The one span where a side differs from base, between its equal head and tail,
// widened until it cuts no fenced block of either text.
function change(base, side) {
  const n = base.lines.length,
    m = side.lines.length,
    shorter = Math.min(n, m)
  let head = 0,
    tail = 0
  while (head < shorter && base.lines[head] === side.lines[head]) head++
  while (tail < shorter - head && base.lines[n - 1 - tail] === side.lines[m - 1 - tail]) tail++
  let widened = true
  while (widened) {
    widened = false
    for (const {lines, blocks} of [base, side]) {
      for (const {start, end, open} of blocks) {
        const from = head,
          to = lines.length - tail
        // An insertion touches a block only from inside it.
        const touches = from < to ? from < end && start < to : start < from && (from < end || (open && from === end))
        if (!touches || (start >= from && end <= to)) continue
        head = Math.min(head, start)
        tail = Math.min(tail, lines.length - end)
        widened = true
      }
    }
  }
  // start and end count lines of base.
  return {start: head, end: n - tail, lines: side.lines.slice(head, m - tail)}
}

export function mergeText(base, mine, theirs) {
  if (mine === base) return {ok: true, text: theirs}
  if (theirs === base) return {ok: true, text: mine}
  const original = parse(base)
  const [first, second] = [change(original, parse(mine)), change(original, parse(theirs))].sort(
    (a, b) => a.start - b.start
  )
  // One unchanged line at least must lie between the two spans.
  if (first.end >= second.start) return {ok: false}
  const pieces = [
    original.lines.slice(0, first.start),
    first.lines,
    original.lines.slice(first.end, second.start),
    second.lines,
    original.lines.slice(second.end)
  ]
    .map(lines => lines.join(''))
    .filter(Boolean)
  // A CR joined to an LF would turn two lines into one.
  if (pieces.some((piece, i) => piece.endsWith('\r') && pieces[i + 1]?.startsWith('\n'))) return {ok: false}
  return {ok: true, text: pieces.join('')}
}
