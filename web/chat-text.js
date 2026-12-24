// The text of one answer while it arrives (Contract 5.14, 4). renderRich's own blocks make the markup. A block
// that later text cannot change is drawn once and keeps its node. What may still change is read again, at most
// once in a frame. After set(text, true) the children are those of renderRich of the whole text.
// view(element, source) is told once of each closed luma-view fence whose element stands in host. It may draw
// inside that element, and the element itself stays where it is.
import {MAX_BLOCK_LINES, richBlocks, richCandidate} from './chat-rich.js'

export function createText(host, {view} = {}) {
  let text = '',
    scheduled = 0,
    disposed = false
  // done: the closed blocks, and the start of the text that made them. tail: the blocks that may still change.
  let done, tail, mounted
  const told = new WeakSet()
  function reset() {
    done = {text: '', lines: 0, depth: 1, elements: 0, rich: false, nodes: []}
    tail = []
    mounted = false
  }
  reset()
  host.replaceChildren()

  // One text node that grows in place, so a selection in it stays.
  function plain() {
    mounted = false
    host.classList.remove('chat-rich')
    const only = host.childNodes.length === 1 && host.firstChild.nodeType === Node.TEXT_NODE ? host.firstChild : null
    if (only && text.startsWith(only.data)) only.appendData(text.slice(only.data.length))
    else host.textContent = text
  }

  // A closing line that is still arriving can reopen its fence, so a block of the tail is told at the end alone.
  function tell(blocks) {
    for (const block of blocks) {
      const element = block.nodes[0]
      if (!view || block.view === undefined || told.has(element)) continue
      told.add(element)
      view(element, block.view)
    }
  }

  function draw(final) {
    scheduled = 0
    if (!text.startsWith(done.text)) reset()
    if (!richCandidate(text)) return plain()
    const rest = text.slice(done.text.length)
    const read = richBlocks(rest, done)
    if (!read || done.lines + read.lines.length > MAX_BLOCK_LINES) return plain()
    const {source, lines, blocks} = read
    let depth = done.depth
    const next = blocks.map((block, i) => {
      const old = tail[i],
        before = depth,
        raw = source.slice(block.start * 2, block.end * 2 - 1).join('')
      depth = block.depth
      // A block whose own text is as it was keeps its node.
      const same = old && old.kind === block.kind && old.before === before && old.raw === raw
      return {...block, before, raw, nodes: same ? old.nodes : block.nodes}
    })

    // A line is complete when its end has arrived whole: a last CR may still become CR LF. A heading and a closed
    // fence end with their own lines. A paragraph, list or table ends for good at a blank line, or when the next
    // block's first two lines are complete, because a table head is known only from its second line.
    const complete = lines.length - 1 - (rest.endsWith('\r') ? 1 : 0)
    const closed = ({kind, end}, i) => {
      if (kind === 'open') return false
      if (kind === 'heading' || kind === 'fence') return end <= complete
      return (end < complete && !lines[end].trim()) || next[i + 1]?.start + 1 < complete
    }
    let count = 0
    while (count < next.length && closed(next[count], count)) count++

    const rich = done.rich || next.some(block => block.rich)
    const settled = next.slice(0, count),
      fresh = settled.flatMap(block => block.nodes)
    tail = next.slice(count)
    if (count) {
      const last = settled[count - 1]
      done.text += source.slice(0, last.end * 2).join('')
      done.lines += last.end
      done.depth = last.depth
      done.elements = last.elements
      done.rich ||= settled.some(block => block.rich)
      done.nodes.push(...fresh)
    }
    if (!rich) return plain()

    host.classList.add('chat-rich')
    const open = tail.flatMap(block => block.nodes)
    if (!mounted) {
      host.replaceChildren(...done.nodes, ...open)
      mounted = true
    } else place(fresh, open)
    tell(final === true ? [...settled, ...tail] : settled)
  }

  function place(fresh, open) {
    // The nodes of the blocks that closed before stand at the front and are not touched. Those that left go
    // first, so that a node that stays is never moved.
    const start = done.nodes.length - fresh.length,
      wanted = [...fresh, ...open],
      keep = new Set(wanted)
    for (let node = host.childNodes[start]; node; ) {
      const after = node.nextSibling
      if (!keep.has(node)) node.remove()
      node = after
    }
    wanted.forEach((node, i) => {
      const at = host.childNodes[start + i]
      if (at !== node) host.insertBefore(node, at || null)
    })
  }

  return {
    set(value, final = false) {
      if (disposed) return
      text = value ?? ''
      if (!final) {
        scheduled ||= requestAnimationFrame(draw)
        return
      }
      // The final text is drawn at once: the caller may compare or measure right after.
      cancelAnimationFrame(scheduled)
      draw(true)
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(scheduled)
    }
  }
}
