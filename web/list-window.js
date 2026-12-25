// One bounded list for data that can grow (Contract 5.2). The arithmetic and the held rows are pure.
// createList mounts them.
import {loadingRows} from './loading-shell.js'

// offsets[i] is the top of row i and offsets[keys.length] the height of all of them.
export function offsetsOf(keys, heights, guess) {
  const offsets = [0]
  for (let i = 0; i < keys.length; i++) offsets.push(offsets[i] + (heights.get(keys[i]) ?? guess))
  return offsets
}

// The last row whose top is at or above y.
function indexAt(offsets, y) {
  let low = 0,
    high = offsets.length - 2
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (offsets[middle] <= y) low = middle
    else high = middle - 1
  }
  return Math.max(0, low)
}

export function anchorAt(offsets, top) {
  const index = indexAt(offsets, top)
  return {index, offset: top - offsets[index]}
}

// first and last are the rows in view, start and end the same with the overscan.
export function windowOf(offsets, top, view, overscan) {
  const count = offsets.length - 1
  if (!count) return {first: 0, last: -1, start: 0, end: -1}
  const first = indexAt(offsets, top),
    last = Math.max(first, indexAt(offsets, top + view - 0.01))
  return {first, last, start: Math.max(0, first - overscan), end: Math.min(count - 1, last + overscan)}
}

// The window, and the kept rows wherever they are, in reading order.
export function mountedOf({start, end}, count, kept) {
  const rows = new Set(kept.filter(i => i >= 0 && i < count))
  for (let i = start; i <= end; i++) rows.add(i)
  return [...rows].sort((a, b) => a - b)
}

export const wantsMore = ({last}, count, overscan) => count - 1 - last < overscan

export function createRows(key) {
  const items = new Map()
  let keys = [],
    places = null
  const index = id => {
    places ??= new Map(keys.map((held, i) => [held, i]))
    return places.get(id) ?? -1
  }
  return {
    get keys() {
      return keys
    },
    get size() {
      return keys.length
    },
    index,
    get: id => items.get(id),
    add(more) {
      for (const item of more) {
        const id = String(key(item))
        if (!items.has(id)) keys.push(id)
        items.set(id, item)
      }
      places = null
    },
    remove(id) {
      if (!items.delete(id)) return
      keys = keys.filter(held => held !== id)
      places = null
    }
  }
}

export function style(document) {
  if (document.querySelector('link[href="/list-window.css"]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/list-window.css'
  document.head.append(link)
}

export function createList(host, {label, page, key, row, height, overscan = 8, empty, document = globalThis.document}) {
  style(document)
  const view = document.defaultView
  const element = (name, styles) => {
    const node = document.createElement('div')
    node.className = name
    Object.assign(node.style, styles)
    return node
  }
  // What the bound rests on is set here, so that it holds before the style has loaded.
  const scroller = element('luma-list', {height: '100%', maxHeight: '100vh', overflow: 'auto', overflowAnchor: 'none'})
  const content = element('luma-rows', {position: 'relative'})
  const none = element('luma-empty')
  content.setAttribute('role', 'list')
  content.setAttribute('aria-label', label)
  none.textContent = empty ?? ''
  none.hidden = true
  // Rows of a skeleton until the first page answers or fails.
  let waiting = loadingRows(document, 'Loading ' + label)
  scroller.append(waiting, content, none)
  const arrived = () => {
    waiting?.remove()
    waiting = null
  }
  host.append(scroller)

  const heights = new Map(),
    nodes = new Map()
  let rows = createRows(key),
    next,
    query = '',
    shown = '',
    pending = null,
    started = false,
    disposed = false
  // The row at the top of the view and how far it is scrolled past. scrolled is where the list left the
  // scroller: any other position is the person's own.
  let anchor = {key: null, offset: 0},
    scrolled = 0,
    hidden = false,
    tab = null,
    wanted = null,
    range = null
  // turns counts the searches, refreshes and restores, so that a later one ends the work of an earlier one.
  let loaded = 0,
    turns = 0

  const activeRow = () => {
    const node = document.activeElement?.closest('.luma-row')
    return node?.parentNode === content ? node : null
  }
  // The product marks its selected row and the list only reads the mark. Of several, the first in the list counts.
  function selectedRow() {
    let first = -1
    for (const [id, {node}] of nodes) {
      if (!node.querySelector('[aria-current]:not([aria-current="false"])')) continue
      const i = rows.index(id)
      if (first < 0 || i < first) first = i
    }
    return first
  }
  const offsets = () => offsetsOf(rows.keys, heights, height)
  function anchorTo(all, top) {
    const at = anchorAt(all, top)
    anchor = {key: rows.keys[at.index] ?? null, offset: rows.size ? at.offset : 0}
  }
  function readScroll() {
    if (!scroller.clientHeight) {
      hidden = true
      return
    }
    // A list that was taken out of the page comes back scrolled to its top. That is not the person, so nothing
    // is read from the scroller until render has written the place to it again.
    if (!hidden && Math.abs(scroller.scrollTop - scrolled) > 0.5) {
      scrolled = scroller.scrollTop
      anchorTo(offsets(), scrolled)
    }
  }

  function mount(id) {
    let held = nodes.get(id)
    if (!held) {
      const node = element('luma-row', {position: 'absolute', left: '0', right: '0', display: 'flow-root'})
      node.setAttribute('role', 'listitem')
      node.dataset.key = id
      held = {node, item: undefined}
      nodes.set(id, held)
      // Watched from the next frame on: it is measured below, and a new watch inside a resize call is an error.
      view.requestAnimationFrame(() => {
        if (node.isConnected) sizes.observe(node)
      })
    }
    const item = rows.get(id)
    if (held.item !== item) {
      held.item = item
      held.node.replaceChildren(row(item))
    }
    return held.node
  }
  function unmount(id) {
    const {node} = nodes.get(id)
    sizes.unobserve(node)
    node.remove()
    nodes.delete(id)
  }

  function place(indices) {
    const active = document.activeElement,
      inside = content.contains(active),
      holder = inside ? activeRow() : null
    const keys = new Set(indices.map(i => rows.keys[i]))
    for (const id of [...nodes.keys()]) if (!keys.has(id)) unmount(id)
    // Only what is not in its place moves: a node that moves loses the focus.
    let at = content.firstChild
    for (const i of indices) {
      const node = mount(rows.keys[i])
      if (node === at) at = at.nextSibling
      else content.insertBefore(node, at)
    }
    if (inside && document.activeElement !== active) {
      const back = active.isConnected ? active : holder?.isConnected ? holder : null
      back?.focus({preventScroll: true})
    }
  }

  function render() {
    if (disposed) return
    readScroll()
    none.hidden = !(next !== undefined && !rows.size && !pending)
    if (!scroller.clientHeight) return
    for (let pass = 0; pass < 4; pass++) {
      const all = offsets(),
        index = rows.index(anchor.key)
      content.style.height = all[rows.size] + 'px'
      const top = index < 0 ? 0 : all[index] + anchor.offset
      if (Math.abs(scroller.scrollTop - top) > 0.5) scroller.scrollTop = top
      scrolled = scroller.scrollTop
      hidden = false
      if (index < 0 || (next === null && Math.abs(scrolled - top) > 1)) anchorTo(all, scrolled)
      range = windowOf(all, scrolled, scroller.clientHeight, overscan)
      const kept = [activeRow()?.dataset.key, wanted].map(id => rows.index(id))
      place(mountedOf(range, rows.size, [...kept, selectedRow()]))
      const stop = nodes.has(tab) ? tab : rows.keys[range.first]
      let changed = false
      for (const [id, {node}] of nodes) {
        const i = rows.index(id)
        node.style.top = all[i] + 'px'
        node.tabIndex = id === stop ? 0 : -1
        node.setAttribute('aria-posinset', i + 1)
        node.setAttribute('aria-setsize', next === null ? rows.size : -1)
        const measured = node.getBoundingClientRect().height
        if (Math.abs(measured - (heights.get(id) ?? height)) > 0.1) changed = true
        heights.set(id, measured)
      }
      if (!changed) break
    }
    // A row guessed too tall may have held the anchor though it ends above the view.
    if (next === null || !short()) anchorTo(offsets(), scrolled)
    if (next != null && !pending && wantsMore(range, rows.size, overscan)) append().catch(() => {})
  }
  // Whether the rows held below the place do not fill the view.
  function short() {
    const i = rows.index(anchor.key)
    if (i < 0 || !scroller.clientHeight) return false
    const all = offsets()
    return all[i] + anchor.offset + scroller.clientHeight > all[rows.size] + 0.5
  }
  // The rows turned out lower than guessed: more pages, until the place can be shown.
  async function settle(turn, limit = 20) {
    while (turn === turns && !disposed && next != null && loaded < limit && short()) await append()
  }
  const sizes = new view.ResizeObserver(() => render())
  sizes.observe(scroller)
  scroller.addEventListener('scroll', render, {passive: true})

  // Every request goes through here: one at a time, and only the newest is taken.
  function request(work) {
    pending?.controller.abort()
    const mine = {controller: new AbortController(), dropped: new Set()}
    pending = mine
    started = true
    const {signal} = mine.controller
    mine.promise = (async () => {
      try {
        const commit = await work(signal)
        if (signal.aborted) return
        pending = null
        arrived()
        commit(mine.dropped)
      } catch (error) {
        if (signal.aborted) return
        pending = null
        arrived()
        throw error
      }
    })()
    return mine.promise
  }

  function fills(held, id, offset) {
    let left = scroller.clientHeight + offset
    for (let i = held.index(id); i < held.size && left > 0; i++) left -= heights.get(held.keys[i]) ?? height
    return left <= 0
  }

  // Loads from the start until there is enough, and then swaps the rows at once.
  function load(enough, keep) {
    const asked = query
    return request(async signal => {
      const held = createRows(key)
      let cursor = null,
        pages = 0
      do {
        const got = await page({cursor, query: asked, signal})
        if (signal.aborted) return
        held.add(got.items)
        cursor = got.next
        pages++
      } while (cursor !== null && !enough(held, pages))
      return dropped => {
        for (const id of dropped) held.remove(id)
        readScroll()
        keep(asked === shown, held)
        rows = held
        next = cursor
        loaded = pages
        for (const id of heights.keys()) if (rows.index(id) < 0) heights.delete(id)
        for (const id of [...nodes.keys()]) if (rows.index(id) < 0) unmount(id)
        shown = asked
        render()
      }
    })
  }

  function append() {
    if (pending) return pending.promise
    if (next == null) return Promise.resolve()
    const cursor = next
    return request(async signal => {
      const got = await page({cursor, query: shown, signal})
      return dropped => {
        readScroll()
        rows.add(got.items.filter(item => !dropped.has(String(key(item)))))
        next = got.next
        loaded++
        render()
      }
    })
  }

  function search(value) {
    turns++
    query = String(value)
    return load(
      () => true,
      () => {
        anchor = {key: null, offset: 0}
        tab = null
      }
    )
  }

  // The rows of held that are in place: none that held has after them stood above them. A row that moved up is
  // not, once held has one that it passed. A row that came in new has no old place and counts for nothing.
  function inPlace(held) {
    const stays = new Set()
    let least = Infinity
    for (let i = held.size - 1; i >= 0; i--) {
      const at = rows.index(held.keys[i])
      if (at < 0 || at > least) continue
      stays.add(held.keys[i])
      least = at
    }
    return stays
  }
  // The nearest row that stood below id and is in place.
  function below(held, id) {
    const stays = inPlace(held)
    return rows.keys.slice(rows.index(id) + 1).find(other => stays.has(other))
  }
  // Whether an id that held lacks is gone: it would stand before a row below it that is in place. Pages of new
  // rows may hold nothing yet that shows a row has moved up, so they must also hold more rows of the list as it
  // was than stood above id.
  function gone(held, id) {
    if (below(held, id) === undefined) return false
    return held.keys.filter(other => rows.index(other) >= 0).length > rows.index(id)
  }
  // Where the row of the place is gone: the row below it, else the one that now follows the nearest above.
  function heir(held, id) {
    const next = below(held, id)
    if (next !== undefined) return next
    const stays = inPlace(held)
    const over = rows.keys.slice(0, rows.index(id)).findLast(other => stays.has(other))
    return over === undefined ? null : (held.keys[held.index(over) + 1] ?? over)
  }

  async function refresh() {
    const turn = ++turns,
      asked = query
    // Never held to fewer pages than the list holds, and a few more, for rows that came in above.
    const before = loaded,
      limit = Math.max(20, before + 5)
    // The top row is there again, or it is gone and the rows below its heir fill the view.
    function placed(held) {
      readScroll()
      const {key: top, offset} = anchor
      if (rows.index(top) < 0) return true
      if (held.index(top) >= 0) return fills(held, top, offset)
      return gone(held, top) && fills(held, below(held, top), 0)
    }
    await load(
      (held, pages) => {
        if (asked !== shown || pages >= limit) return true
        if (!placed(held)) return false
        // The focused and the marked row, until each is there again or gone.
        const sought = [activeRow()?.dataset.key, rows.keys[selectedRow()]]
        return sought.every(id => id === undefined || held.index(id) >= 0 || gone(held, id))
      },
      (same, held) => {
        if (!same) anchor = {key: null, offset: 0}
        else if (anchor.key != null && held.index(anchor.key) < 0) anchor = {key: heir(held, anchor.key), offset: 0}
      }
    )
    await settle(turn, limit)
  }

  async function restore(to) {
    const turn = ++turns
    query = to.query
    await load(
      (held, pages) => pages >= 20 || to.key == null || (held.index(to.key) >= 0 && fills(held, to.key, to.offset)),
      (same, held) => {
        anchor = held.index(to.key) >= 0 ? {key: to.key, offset: to.offset} : {key: null, offset: 0}
        wanted = held.index(to.focus) >= 0 ? to.focus : null
        tab = wanted
      }
    )
    await settle(turn)
    if (turn !== turns || disposed) return
    nodes.get(wanted)?.node.focus({preventScroll: true})
    wanted = null
  }

  // Scrolls only as far as it takes to show row i.
  function reveal(i) {
    readScroll()
    const all = offsets(),
      top = all[i],
      bottom = all[i + 1],
      size = scroller.clientHeight
    if (top < scrolled) anchorTo(all, top)
    else if (bottom > scrolled + size) anchorTo(all, Math.min(top, bottom - size))
  }
  function focus(id) {
    if (rows.index(id) < 0) return
    wanted = tab = id
    reveal(rows.index(id))
    render()
    nodes.get(id)?.node.focus({preventScroll: true})
    wanted = null
    // Its height is known now.
    reveal(rows.index(id))
    render()
  }

  function remove(id) {
    id = String(id)
    pending?.dropped.add(id)
    const i = rows.index(id)
    if (i < 0) return
    readScroll()
    const heir = rows.keys[i + 1] ?? rows.keys[i - 1] ?? null
    const held = activeRow()?.dataset.key === id
    if (anchor.key === id) anchor = {key: heir, offset: 0}
    if (tab === id) tab = heir
    rows.remove(id)
    heights.delete(id)
    if (nodes.has(id)) unmount(id)
    render()
    if (held) focus(heir)
  }

  content.addEventListener('focusin', event => {
    const node = event.target.closest('.luma-row')
    if (!node || node.parentNode !== content) return
    tab = node.dataset.key
    for (const [id, held] of nodes) held.node.tabIndex = id === tab ? 0 : -1
  })
  content.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    // A field in a row keeps its own keys.
    if (event.target.closest('input,textarea,select,[contenteditable]')) return
    const node = activeRow()
    if (!node) return
    const i = rows.index(node.dataset.key),
      step = Math.max(1, range.last - range.first)
    const to = {ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: rows.size - 1, PageUp: i - step, PageDown: i + step}[
      event.key
    ]
    if (to === undefined) return
    event.preventDefault()
    focus(rows.keys[Math.max(0, Math.min(rows.size - 1, to))])
  })

  // A caller that searches or restores at once makes that the first request.
  queueMicrotask(() => {
    if (!started && !disposed) search('').catch(() => {})
  })

  return {
    search,
    refresh,
    append,
    remove,
    focus,
    restore,
    place() {
      readScroll()
      return {key: anchor.key, offset: anchor.offset, focus: activeRow()?.dataset.key ?? null, query}
    },
    dispose() {
      disposed = true
      pending?.controller.abort()
      pending = null
      sizes.disconnect()
      scroller.remove()
      nodes.clear()
      heights.clear()
      rows = createRows(key)
    }
  }
}
