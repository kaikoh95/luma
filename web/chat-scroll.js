// @ts-check
// The one owner of the scroll of a chat (Contract 5.14, 5). Nothing else sets scrollTop, calls scrollIntoView or
// moves the focus in the transcript. At the tail it follows. Else the first visible row keeps its place, whatever
// changes above, below or in it. A move is always at once, so nothing here animates.
import {anchorAt, mountedOf, offsetsOf, windowOf} from './list-window.js'

export const TAIL_PX = 48
export const OVERSCAN = 6
// The height of a row before any row was measured. After that an unmeasured row counts with the mean.
export const GUESS_PX = 120
const PASSES = 8

/** The row of content that holds node, or null. @param {any} content @param {any} node */
export function rowOf(content, node) {
  while (node && node.parentNode !== content) node = node.parentNode
  return node ?? null
}

/**
 * keys() gives the rows in order. kept() names rows that stay mounted wherever they are. draw(keys) mounts exactly
 * those rows in content, in that order, and gives their nodes by key. moved tells where the view stands after
 * each pass: own is true when the person moved it.
 * @param {any} scroller @param {any} content
 * @param {{keys:() => string[], kept:() => (string|null)[], draw:(keys:string[]) => Map<string, any>, moved:(to:{tail:boolean, own:boolean, range:{first:number, last:number, start:number, end:number}}) => void}} rows
 */
export function createScroll(scroller, content, {keys, kept, draw, moved}) {
  const document = scroller.ownerDocument,
    view = document.defaultView
  // Set here, so that the bound and the place hold before a style has loaded and under any style.
  Object.assign(scroller.style, {height: '100%', maxHeight: '100vh', overflowY: 'auto'})
  Object.assign(scroller.style, {overflowAnchor: 'none', scrollBehavior: 'auto'})
  content.style.position = 'relative'

  /** @type {Map<string, number>} */
  const heights = new Map()
  /** @type {Map<string, any>} */
  let nodes = new Map()
  // The first visible row and how far it is scrolled past. scrolled is where this file left the scroller: any
  // other position is the person's own.
  let anchor = {key: /** @type {string|null} */ (null), offset: 0},
    tail = true,
    scrolled = 0,
    hidden = false,
    touched = false,
    own = false,
    disposed = false
  /** @type {string|null} */
  let wanted = null

  function guess() {
    if (!heights.size) return GUESS_PX
    let sum = 0
    for (const height of heights.values()) sum += height
    return sum / heights.size
  }
  const offsets = list => offsetsOf(list, heights, guess())
  const most = all => Math.max(0, all[all.length - 1] - scroller.clientHeight)
  // The place is where the scroller stands at top.
  function mark(list, all, top) {
    const at = anchorAt(all, top)
    anchor = {key: list[at.index] ?? null, offset: list.length ? at.offset : 0}
  }
  function take(list, all, top) {
    mark(list, all, top)
    tail = most(all) - top <= TAIL_PX
  }
  function read() {
    if (!scroller.clientHeight) {
      hidden = true
      return
    }
    // A transcript that was taken out of the page comes back scrolled to its top. That is not the person, so
    // nothing is read until sync has written the place again.
    if (hidden || Math.abs(scroller.scrollTop - scrolled) <= 0.5) return
    const list = keys(),
      all = offsets(list),
      top = Math.max(0, Math.min(most(all), scroller.scrollTop))
    if (Math.abs(top - scrolled) <= 0.5) return
    scrolled = top
    own = true
    take(list, all, scrolled)
  }

  const held = node => rowOf(content, node)?.dataset.key ?? null
  function selected() {
    const selection = document.getSelection?.()
    return selection?.rangeCount && !selection.isCollapsed ? held(selection.anchorNode) : null
  }

  function place(list) {
    const active = document.activeElement,
      inside = content.contains(active)
    const next = draw(list)
    for (const [key, node] of nodes) if (next.get(key) !== node) sizes.unobserve(node)
    for (const [key, node] of next) {
      if (nodes.get(key) === node) continue
      // Watched from the next frame on: it is measured below, and a new watch inside a resize call is an error.
      view.requestAnimationFrame(() => {
        if (node.isConnected) sizes.observe(node)
      })
    }
    nodes = next
    // A node that had to move loses the focus.
    if (inside && document.activeElement !== active && active.isConnected) active.focus({preventScroll: true})
  }

  function sync() {
    if (disposed) return
    read()
    if (!scroller.clientHeight) return
    const list = keys(),
      index = new Map(list.map((key, i) => [key, i]))
    let range = windowOf([0], 0, 0, 0),
      all = [0]
    for (let pass = 0; pass < PASSES; pass++) {
      const size = guess(),
        at = index.get(anchor.key ?? '')
      all = offsetsOf(list, heights, size)
      content.style.height = all[list.length] + 'px'
      // A finger on the transcript holds it: nothing follows until it is lifted.
      const top = tail && !touched ? most(all) : at === undefined ? scrolled : all[at] + anchor.offset
      if (
        Math.abs(scroller.scrollTop - top) > 0.5 &&
        (!touched || (scroller.scrollTop >= 0 && scroller.scrollTop <= most(all)))
      )
        scroller.scrollTop = top
      scrolled = Math.max(0, Math.min(most(all), scroller.scrollTop))
      hidden = false
      // The row of the place is gone, or the rows no longer reach that far.
      if (at === undefined || Math.abs(scrolled - top) > 1) take(list, all, scrolled)
      range = windowOf(all, scrolled, scroller.clientHeight, OVERSCAN)
      const more = [...kept(), held(document.activeElement), selected(), wanted].map(key => index.get(key ?? '') ?? -1)
      place(mountedOf(range, list.length, more).map(i => list[i]))
      let changed = false
      for (const [key, node] of nodes) {
        node.style.top = all[index.get(key) ?? 0] + 'px'
        const measured = node.getBoundingClientRect().height
        if (Math.abs(measured - (heights.get(key) ?? size)) > 0.1) changed = true
        heights.set(key, measured)
      }
      if (!changed) break
    }
    for (const key of heights.keys()) if (!index.has(key)) heights.delete(key)
    // While it follows, the place is the row that stands at the top now.
    if (tail && !touched) mark(list, all, scrolled)
    const mine = own
    own = false
    moved({tail, own: mine, range})
  }

  // The person opens something: the place stays where it is, also at the end.
  function hold() {
    read()
    const list = keys()
    mark(list, offsets(list), scrolled)
    tail = false
  }

  // A move that the person asked for, by a key or a button.
  function go(top) {
    read()
    const list = keys(),
      all = offsets(list)
    take(list, all, Math.max(0, Math.min(most(all), top)))
    own = true
    sync()
  }
  // Moves the place only as far as it takes to show the row, or the one part of it where the row is mounted.
  // False where the row is not there.
  function show(key, part) {
    const list = keys(),
      i = list.indexOf(key)
    if (i < 0) return false
    const all = offsets(list),
      size = scroller.clientHeight,
      node = part && nodes.get(key)
    let from = all[i],
      to = all[i + 1]
    if (node) {
      const box = part.getBoundingClientRect()
      from += box.top - node.getBoundingClientRect().top
      to = from + box.height
    }
    if (from < scrolled) take(list, all, from)
    else if (to > scrolled + size) take(list, all, Math.min(from, to - size))
    return true
  }

  const sizes = new view.ResizeObserver(() => sync())
  sizes.observe(scroller)
  scroller.addEventListener('scroll', sync, {passive: true})
  scroller.addEventListener(
    'touchstart',
    () => {
      read()
      touched = true
    },
    {passive: true}
  )
  const lifted = () => {
    touched = false
    sync()
  }
  scroller.addEventListener('touchend', lifted, {passive: true})
  scroller.addEventListener('touchcancel', lifted, {passive: true})
  scroller.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    // A field in a row keeps its own keys.
    if (event.target.closest('input,textarea,select,[contenteditable]')) return
    const step = Math.max(40, scroller.clientHeight * 0.9)
    const to = {PageUp: scrolled - step, PageDown: scrolled + step, Home: 0, End: Infinity}[event.key]
    if (to === undefined) return
    event.preventDefault()
    go(to)
  })

  return {
    hold,
    sync,
    // To the tail, and it follows from there.
    follow: () => go(Infinity),
    // part is an element of that row: then it is shown and focused, and not the whole row.
    /** @param {string} key @param {{focus?:boolean, part?:any}} [options] */
    reveal(key, {focus = false, part = null} = {}) {
      read()
      wanted = key
      if (show(key, part)) {
        sync()
        // Its height is known now.
        show(key, part)
        sync()
        if (focus) (part ?? nodes.get(key))?.focus({preventScroll: true})
      }
      wanted = null
    },
    // The focus goes to the transcript itself, for a button of it that hides while it has the focus.
    focus: () => scroller.focus({preventScroll: true}),
    place() {
      read()
      return {key: anchor.key, offset: anchor.offset, tail}
    },
    /** @param {{key:string|null, offset:number, tail:boolean}} to */
    restore(to) {
      const there = to.key != null && keys().includes(to.key)
      anchor = there ? {key: to.key, offset: to.offset} : anchor
      tail = to.tail || !there
      // Read anew at the next move of the person.
      scrolled = scroller.scrollTop
      wanted = anchor.key
      sync()
      wanted = null
    },
    dispose() {
      disposed = true
      sizes.disconnect()
    }
  }
}
