// @ts-check
// The turns of one chat (Contract 5.14, 5). A row is kept by the send key, then the turn ID, and is updated in
// place: nothing is rebuilt. Only the rows near the view are mounted. web/chat-scroll.js alone moves the scroll
// and the focus. What a turn looks like is the caller's row.
import {createScroll, rowOf} from './chat-scroll.js'
import {pageClock} from './engine-client.js'

// Every set between two frames is drawn once.
const FRAME_MS = 16
const HIDDEN = {position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)'}

const keyOf = live => String(live.turn.key ?? live.turn.id)

/**
 * PLACE = {turn:<turn ID or send key>|null, offset, tail, folds:[[turn, name, open]]}, plain data.
 * A receipt that folds is a details element with data-fold=<a name that is unique in its turn>.
 * @param {any} host
 * @param {{row:(live:any) => {element:any, update:(live:any) => void, dispose:() => void}, older:() => Promise<unknown>, clock?:{sleep:(ms:number) => Promise<unknown>}}} options
 */
export function createTranscript(host, {row, older, clock = pageClock}) {
  const document = host.ownerDocument
  const make = (tag, name) => {
    const node = document.createElement(tag)
    node.className = name
    return node
  }
  const scroller = make('div', 'chat-transcript'),
    content = make('div', 'chat-rows'),
    jump = make('button', 'chat-jump'),
    status = make('div', 'chat-announce')
  scroller.dataset.part = 'transcript'
  scroller.tabIndex = 0
  scroller.setAttribute('role', 'log')
  scroller.setAttribute('aria-label', 'Chat')
  jump.type = 'button'
  jump.hidden = true
  status.setAttribute('role', 'status')
  Object.assign(status.style, HIDDEN)
  scroller.append(content)
  host.append(scroller, jump, status)

  /** @type {Map<string, {key:string, live:any, shown:any, node:any, drawn:any}>} */
  const rows = new Map()
  // Which receipts are open, by row and name. A row that was restored is named by its turn ID.
  /** @type {Map<string, Map<string, boolean>>} */
  const folds = new Map()
  const announced = new Set()
  /** @type {any[]} */
  let lives = []
  /** @type {string[]} */
  let order = []
  let newestTurn
  // The cursor of the older turns, and the one that older was last called for.
  /** @type {unknown} */
  let before = null,
    asked
  let loading = false,
    started = false,
    waiting = false,
    disposed = false
  // The newest card that the person has not seen yet.
  /** @type {{id:string, key:string}|null} */
  let request = null

  const foldsOf = entry => folds.get(entry.key) ?? folds.get(String(entry.live.turn.id))
  function unfold(entry) {
    const held = foldsOf(entry)
    if (!held) return
    for (const part of entry.node.querySelectorAll('details')) {
      const open = held.get(part.dataset.fold)
      if (open !== undefined && part.open !== open) part.open = open
    }
  }
  function mount(entry) {
    entry.drawn = row(entry.live)
    entry.node = make('div', 'chat-row')
    Object.assign(entry.node.style, {position: 'absolute', left: '0', right: '0', display: 'flow-root'})
    entry.node.setAttribute('role', 'article')
    entry.node.tabIndex = -1
    entry.node.dataset.key = entry.key
    entry.node.append(entry.drawn.element)
  }
  function unmount(entry) {
    entry.drawn.dispose()
    entry.node.remove()
    entry.node = entry.drawn = entry.shown = null
  }

  function draw(keys) {
    const wanted = new Set(keys),
      nodes = new Map()
    for (const entry of rows.values()) if (entry.node && !wanted.has(entry.key)) unmount(entry)
    // Only what is not in its place moves: a node that moves loses the focus and the selection.
    let at = content.firstChild
    keys.forEach(key => {
      const entry = /** @type {NonNullable<ReturnType<typeof rows.get>>} */ (rows.get(key))
      if (!entry.node) mount(entry)
      else if (entry.shown !== entry.live) entry.drawn.update(entry.live)
      if (entry.shown !== entry.live) unfold(entry)
      entry.shown = entry.live
      entry.node.setAttribute('aria-posinset', order.indexOf(key) + 1)
      entry.node.setAttribute('aria-setsize', before == null ? order.length : -1)
      if (entry.node === at) at = at.nextSibling
      else content.insertBefore(entry.node, at)
      nodes.set(key, entry.node)
    })
    return nodes
  }

  function moved({tail, own, range}) {
    if (request) {
      const i = order.indexOf(request.key)
      if (i >= range.first && i <= range.last) request = null
    }
    const label = request ? 'Jump to the request' : tail ? '' : 'Jump to latest'
    if (label && jump.textContent !== label) jump.textContent = label
    jump.hidden = !label
    // Older turns are asked for once for each cursor, and again when the person moves.
    if (own) asked = undefined
    if (before == null || before === asked || loading || range.start > 0) return
    asked = before
    loading = true
    Promise.resolve()
      .then(older)
      .catch(() => {})
      .finally(() => (loading = false))
  }

  const scroll = createScroll(scroller, content, {
    keys: () => order,
    // The running one.
    kept: () => [lives.findLast(live => !live.final)].map(live => (live ? keyOf(live) : null)),
    draw,
    moved
  })

  function apply() {
    waiting = false
    if (disposed) return
    order = lives.map(keyOf)
    const there = new Set(order)
    for (const entry of [...rows.values()]) {
      if (there.has(entry.key)) continue
      if (entry.node) unmount(entry)
      rows.delete(entry.key)
    }
    const open = new Map()
    lives.forEach((live, i) => {
      const key = order[i],
        entry = rows.get(key)
      if (entry) entry.live = live
      else rows.set(key, {key, live, shown: null, node: null, drawn: null})
      for (const id of live.turn.cards ?? []) open.set(id, key)
    })
    // A card is announced once and never takes the focus. One of the newest turn is scrolled to.
    const latest = lives.at(-1)
    const latestKey = latest && keyOf(latest)
    let newest = Boolean(latest && !latest.final && latestKey !== newestTurn)
    newestTurn = latestKey
    for (const [id, key] of open) {
      if (announced.has(id)) continue
      announced.add(id)
      request = {id, key}
      status.textContent = 'A request is waiting for you'
      newest ||= key === order.at(-1)
    }
    if (request && !open.has(request.id)) request = null
    // The line goes with the last question.
    if (!open.size && status.textContent === 'A request is waiting for you') status.textContent = ''
    if (newest) scroll.follow()
    else scroll.sync()
  }
  const flush = () => {
    if (waiting) apply()
  }

  // toggle does not bubble, so it is heard on its way down.
  content.addEventListener(
    'toggle',
    event => {
      const part = event.target,
        name = part.dataset?.fold,
        key = rowOf(content, part)?.dataset.key
      if (name === undefined || key === undefined) return
      const entry = rows.get(key)
      const held = (entry && foldsOf(entry)) ?? new Map()
      folds.set(key, held.set(name, part.open))
    },
    true
  )
  content.addEventListener('chat-hold', () => scroll.hold())
  // A row asks for one of its elements to be shown, at a press of the person. Only the owner of the scroll moves.
  content.addEventListener('chat-reveal', event => {
    const key = rowOf(content, event.target)?.dataset.key
    if (key !== undefined) scroll.reveal(key, {focus: event.detail?.focus === true, part: event.target})
  })
  jump.addEventListener('click', () => {
    const focused = document.activeElement === jump
    if (request) scroll.reveal(request.key)
    else scroll.follow()
    if (focused && jump.hidden) scroll.focus()
  })

  const keyFor = id => rows.get(String(id))?.key ?? lives.map(keyOf).find((key, i) => String(lives[i].turn.id) === id)

  return {
    /** @param {any[]} turns @param {unknown} [cursor] */
    set(turns, cursor = null) {
      lives = turns
      before = cursor
      if (!started) {
        started = true
        return apply()
      }
      if (waiting) return
      waiting = true
      clock.sleep(FRAME_MS).then(flush)
    },
    /** @param {string} id @param {{focus?:boolean}} [options] */
    reveal(id, options) {
      flush()
      const key = keyFor(String(id))
      if (key !== undefined) scroll.reveal(key, options)
    },
    place() {
      flush()
      const at = scroll.place(),
        turn = key => String(rows.get(key)?.live.turn.id ?? key)
      const open = [...folds].flatMap(([key, held]) => [...held].map(([name, is]) => [turn(key), name, is]))
      return {turn: at.key == null ? null : turn(at.key), offset: at.offset, tail: at.tail, folds: open}
    },
    /** @param {{turn:string|null, offset:number, tail:boolean, folds:[string, string, boolean][]}} to */
    restore(to) {
      flush()
      for (const [turn, name, open] of to.folds ?? []) {
        const key = keyFor(turn) ?? turn
        folds.set(key, (folds.get(key) ?? new Map()).set(name, open))
      }
      for (const entry of rows.values()) if (entry.node) unfold(entry)
      scroll.restore({key: to.turn == null ? null : (keyFor(to.turn) ?? null), offset: to.offset, tail: to.tail})
    },
    dispose() {
      disposed = true
      scroll.dispose()
      for (const entry of rows.values()) if (entry.node) unmount(entry)
      rows.clear()
      scroller.remove()
      jump.remove()
      status.remove()
    }
  }
}
