// @ts-check
// The one owner of the scroll of a chat (Contract 5.14, 5). Nothing else sets scrollTop, calls scrollIntoView or
// moves the focus in the transcript. The rows stand in the flow of the page. At the tail it follows. Else the row at
// the top of the view keeps its place, whatever changes above it. A move is always at once, so nothing here animates.

export const TAIL_PX = 48

/** The row of content that holds node, or null. @param {any} content @param {any} node */
export function rowOf(content, node) {
  while (node && node.parentNode !== content) node = node.parentNode
  return node ?? null
}

/**
 * moved is called after the view has moved or what it holds has changed: own is true when the person moved it.
 * @param {any} scroller @param {any} content @param {{moved:(to:{own:boolean}) => void}} options
 */
export function createScroll(scroller, content, {moved}) {
  const view = scroller.ownerDocument.defaultView
  // Set here, so that the bound and the place hold before a style has loaded and under any style.
  Object.assign(scroller.style, {height: '100%', maxHeight: '100vh', overflowY: 'auto'})
  Object.assign(scroller.style, {overflowAnchor: 'none', scrollBehavior: 'auto'})

  // The row at the top of the view and how far it is scrolled past. last is where the scroller was seen or left: any
  // other position is the person's own.
  let anchor = {key: /** @type {string|null} */ (null), offset: 0},
    tail = true,
    last = 0,
    hidden = false,
    touched = false,
    own = false,
    disposed = false

  const most = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const rows = () => [...content.childNodes]
  const rowFor = key => rows().find(row => row.dataset.key === key) ?? null
  // Where the top of a node stands, from the top of the view.
  const topOf = node => node.getBoundingClientRect().top - scroller.getBoundingClientRect().top

  function mark() {
    const row = rows().find(one => topOf(one) + one.getBoundingClientRect().height > 0.5)
    anchor = {key: row?.dataset.key ?? null, offset: row ? -topOf(row) : 0}
  }
  // Outside the limits the view bounces: a write would cut that off, so none is made there.
  function write(top) {
    const to = Math.max(0, Math.min(most(), top)),
      at = scroller.scrollTop
    if (at >= -0.5 && at <= most() + 0.5 && Math.abs(at - to) > 0.5) scroller.scrollTop = to
    last = scroller.scrollTop
  }
  // Takes in what the person has done since the last look. It never writes.
  function read() {
    if (!scroller.clientHeight) hidden = true
    // A transcript that was taken out of the page comes back scrolled to its top. That is not the person.
    if (hidden) return
    const top = scroller.scrollTop
    if (Math.abs(top - last) <= 0.5) return
    const left = most() - top
    // WebKit moves the view up by itself when the page around it changes. Only the person's own hand ends the following.
    if (top < last && left > 0.5 && touched) tail = false
    else if (top > last && left <= TAIL_PX) tail = true
    last = top
    own = true
    mark()
  }
  function done() {
    const mine = own
    own = false
    moved({own: mine})
  }

  function sync() {
    if (disposed) return
    read()
    if (!scroller.clientHeight) return
    hidden = false
    const row = anchor.key == null ? null : rowFor(anchor.key)
    if (tail && !touched) write(most())
    else if (row) {
      const drift = topOf(row) + anchor.offset
      if (Math.abs(drift) > 1) write(scroller.scrollTop + drift)
    }
    last = scroller.scrollTop
    if (!row || (tail && !touched)) mark()
    done()
  }

  // The person asks to go up: it stops following, unless there is nothing above to go to.
  const up = () => {
    if (most() > 0.5) tail = false
  }

  const sizes = new view.ResizeObserver(() => sync())
  sizes.observe(scroller)
  sizes.observe(content)
  scroller.addEventListener(
    'scroll',
    () => {
      read()
      if (!hidden) done()
      else sync()
    },
    {passive: true}
  )
  scroller.addEventListener(
    'wheel',
    event => {
      if (!(event.deltaY < 0)) return
      // Code or a table inside takes the wheel first, as long as it can go up itself.
      for (let node = event.target; node && node !== scroller; node = node.parentNode)
        if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) return
      up()
    },
    {passive: true}
  )
  scroller.addEventListener('keydown', event => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || ([' ', 'Tab'].includes(event.key) && event.shiftKey)) up()
  })
  // The scroll bar, or text that is marked across the edge: a press is held until it is let go anywhere.
  scroller.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch') return
    read()
    touched = true
    for (const end of ['pointerup', 'pointercancel']) view.addEventListener(end, lifted, {once: true})
  })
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

  return {
    read,
    sync,
    // The person opens something: the place stays where it is, also at the end.
    hold() {
      read()
      mark()
      tail = false
    },
    // To the tail, and it follows from there.
    follow() {
      read()
      tail = true
      touched = false
      sync()
    },
    // Moves only as far as it takes to show the row, or part, an element of it, which then takes the focus.
    /** @param {string} key @param {{focus?:boolean, part?:any}} [options] */
    reveal(key, {focus = false, part = null} = {}) {
      read()
      const row = rowFor(key)
      if (!row || !scroller.clientHeight) return
      const target = part ?? row,
        from = topOf(target),
        to = from + target.getBoundingClientRect().height,
        size = scroller.clientHeight
      const by = from < 0 ? from : to > size ? Math.min(from, to - size) : 0
      if (by) {
        write(scroller.scrollTop + by)
        tail = most() - scroller.scrollTop <= TAIL_PX
        mark()
      }
      done()
      if (focus) target.focus({preventScroll: true})
    },
    // Whether any of the row is in view.
    sees(key) {
      const row = rowFor(key)
      return Boolean(row) && topOf(row) < scroller.clientHeight && topOf(row) + row.getBoundingClientRect().height > 0
    },
    // How far the view is from the end.
    away: () => most() - scroller.scrollTop,
    // The focus goes to the transcript itself, for a button of it that hides while it has the focus.
    focus: () => scroller.focus({preventScroll: true}),
    place() {
      read()
      return {key: anchor.key, offset: anchor.offset, tail}
    },
    /** @param {{key:string|null, offset:number, tail:boolean}} to */
    restore(to) {
      read()
      const there = to.key != null && Boolean(rowFor(to.key))
      if (there) anchor = {key: to.key, offset: to.offset}
      tail = to.tail || !there
      // Where the scroller stands now is not the person.
      last = scroller.scrollTop
      sync()
    },
    dispose() {
      disposed = true
      sizes.disconnect()
    }
  }
}
