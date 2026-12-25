// @ts-check
// Relations on the Universe map: two things that belong together stand joined by a thin line without a head. The
// arrows of the map stay the way Luma goes. Lines are asked for what is in view, drawn between things in view, and
// never more of them than can be read. A sure one is solid; a likely one is faint and dashed, and offers Keep and
// Remove.

export const MOST_DRAWN = 60
export const MOST_ASKED = 100
const PAUSE = 150
const OWN = new Set(['intelligence', 'system', 'workflows', 'notes', 'goals', 'schedules'])

/**
 * The lines to draw: between two things in view, each pair once, the ones of the pressed item first and then the sure
 * ones, and no more than can be read.
 * @param {Map<string, {id: string, kind: string, title: string, sure: boolean, kept: boolean}[]>} known lines by item
 * @param {Set<string>} seen the items in view
 * @param {string | null} [focus] the item under the pointer or the focus
 * @param {number} [most]
 */
export function drawable(known, seen, focus = null, most = MOST_DRAWN) {
  const pairs = new Map()
  for (const [from, lines] of known) {
    if (!seen.has(from)) continue
    for (const line of lines) {
      if (!seen.has(line.id) || line.id === from) continue
      const [a, b] = [from, line.id].sort()
      const key = a + '|' + b
      const held = pairs.get(key)
      if (!held || (line.sure && !held.sure))
        pairs.set(key, {key, a, b, sure: line.sure, near: a === focus || b === focus})
    }
  }
  return [...pairs.values()]
    .sort((x, y) => Number(y.near) - Number(x.near) || Number(y.sure) - Number(x.sure))
    .slice(0, most)
}

/** @param {{SHELL: any, say?: (text: string) => void}} ports */
export function createRelations({SHELL, say = () => {}}) {
  const svg = (/** @type {string} */ tag, /** @type {Record<string, any>} */ attributes = {}) => {
    const made = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, String(value))
    return made
  }
  const html = (/** @type {string} */ tag, name = '', text = '') => {
    const made = document.createElement(tag)
    if (name) made.className = name
    if (text) made.textContent = text
    return made
  }
  const layer = svg('svg', {class: 'universe-relations', focusable: 'false'})
  const key = html('p', 'universe-relations-key')
  for (const [name, words] of [
    ['arrow', 'Luma goes this way'],
    ['sure', 'Linked'],
    ['likely', 'Likely linked']
  ]) {
    const item = html('span', 'universe-relations-' + name)
    item.append(html('i'), words)
    key.append(item)
  }
  /** @type {Map<string, any[]>} */
  const known = new Map()
  /** @type {Map<string, string>} */
  const titles = new Map()
  const asked = new Set()
  /** @type {any} */
  let parts = null
  /** @type {HTMLElement | null} */
  let board = null
  /** @type {HTMLElement | null} */
  let card = null
  /** @type {string | null} */
  let focus = null
  let frame = 0,
    timer = 0,
    round = 0,
    drawn = '',
    disposed = false

  /** @param {Element} element */
  function idOf(element) {
    const star = element.closest?.('[data-act^="star:"]')
    if (star) return /** @type {HTMLElement} */ (star).dataset.act?.split(':')[2] ?? null
    const node = element.closest?.('[data-point]')
    const id = node && /** @type {HTMLElement} */ (node).dataset.point
    return id && parts?.positions.has(id) ? id : null
  }

  // Where each thing in view stands, by its ID.
  function inView() {
    const view = parts.viewport.getBoundingClientRect()
    const places = new Map()
    const take = (/** @type {string} */ id, /** @type {Element} */ element) => {
      if (element.classList.contains('universe-culled')) return
      const box = (element.firstElementChild ?? element).getBoundingClientRect()
      const x = box.left + box.width / 2,
        y = box.top + box.height / 2
      if (!box.width || x < view.left || x > view.left + view.width || y < view.top || y > view.top + view.height)
        return
      places.set(id, {x, y, r: Math.min(box.width, box.height) / 2})
    }
    for (const [id, element] of parts.positions)
      if (!OWN.has(id) && !id.startsWith('theme:') && element.isConnected) take(id, element)
    for (const star of parts.canvas.querySelectorAll('[data-act^="star:"]')) take(star.dataset.act.split(':')[2], star)
    return places
  }

  async function ask() {
    timer = 0
    if (disposed || !parts) return
    const ids = [...inView().keys()].filter(id => !known.has(id) && !asked.has(id)).slice(0, MOST_ASKED)
    if (!ids.length) return
    for (const id of ids) asked.add(id)
    const mine = round
    try {
      const found = await SHELL.engine.call('knowledge.lines', {ids})
      if (disposed || mine !== round) return
      for (const item of found.items) {
        known.set(item.id, item.lines)
        for (const line of item.lines) titles.set(line.id, line.title)
      }
    } catch {
      // Without lines the map stands as it is; they are asked for again after the next change.
      return
    }
    schedule()
  }

  function paint() {
    frame = 0
    if (disposed || !parts?.canvas.isConnected) return
    const places = inView()
    if (!timer && [...places.keys()].some(id => !known.has(id) && !asked.has(id))) timer = window.setTimeout(ask, PAUSE)
    const origin = parts.canvas.getBoundingClientRect()
    const rows = drawable(known, new Set(places.keys()), focus)
    const paths = rows.map(row => {
      const a = places.get(row.a),
        b = places.get(row.b)
      const dx = b.x - a.x,
        dy = b.y - a.y,
        length = Math.hypot(dx, dy) || 1
      // The line ends at the edge of each thing and covers neither.
      const from = [a.x - origin.left + (dx / length) * (a.r + 2), a.y - origin.top + (dy / length) * (a.r + 2)]
      const to = [b.x - origin.left - (dx / length) * (b.r + 2), b.y - origin.top - (dy / length) * (b.r + 2)]
      return {...row, d: 'M' + from.map(Math.round).join(' ') + 'L' + to.map(Math.round).join(' ')}
    })
    const state = JSON.stringify([paths.map(row => [row.d, row.sure, row.near]), Math.round(origin.width), !!focus])
    if (state === drawn && layer.parentNode === parts.canvas) return
    drawn = state
    layer.setAttribute('viewBox', '0 0 ' + origin.width + ' ' + origin.height)
    layer.classList.toggle(
      'focusing',
      paths.some(row => row.near)
    )
    const held = document.activeElement?.getAttribute?.('data-relation')
    layer.replaceChildren(
      ...paths.flatMap(row => {
        const line = svg('path', {d: row.d, class: (row.sure ? 'sure' : 'likely') + (row.near ? ' near' : '')})
        if (row.sure) return [line]
        const hit = svg('path', {
          d: row.d,
          class: 'hit',
          'data-relation': row.key,
          role: 'button',
          tabindex: 0,
          'aria-label': 'Likely link of ' + nameOf(row.a) + ' and ' + nameOf(row.b)
        })
        return [line, hit]
      })
    )
    if (layer.parentNode !== parts.canvas) parts.canvas.append(layer)
    if (held) /** @type {SVGElement | null} */ (layer.querySelector('[data-relation="' + held + '"]'))?.focus()
    if (paths.length && key.parentNode !== board) board?.append(key)
    else if (!paths.length) key.remove()
  }
  const schedule = () => {
    if (!frame && !disposed) frame = requestAnimationFrame(paint)
  }

  /** @param {string} id */
  const nameOf = id =>
    parts?.positions.get(id)?.querySelector('.universe-label')?.textContent || titles.get(id) || 'an item'

  function shut() {
    card?.remove()
    card = null
  }

  // Keep or Remove for a likely line.
  /** @param {string} pair */
  function offer(pair) {
    shut()
    const [a, b] = pair.split('|')
    const made = html('div', 'universe-relations-card')
    made.setAttribute('role', 'group')
    made.setAttribute('aria-label', 'Likely link')
    made.append(html('p', '', nameOf(a) + ' and ' + nameOf(b) + ' look linked.'))
    const press = (/** @type {string} */ words, /** @type {() => void} */ run, name = 'btn') => {
      const button = html('button', name, words)
      button.setAttribute('type', 'button')
      button.addEventListener('click', run)
      made.append(button)
      return button
    }
    const decide = async (/** @type {string} */ op) => {
      try {
        await SHELL.today('universe', {op, a, b})
      } catch {
        say('That was not saved. Try again.')
        return
      }
      shut()
      forget()
    }
    const first = press('Keep', () => void decide('line-keep'), 'btn primary')
    press('Remove', () => void decide('line-remove'))
    press('Close', shut, 'btn quiet')
    made.addEventListener('keydown', event => {
      if (event.key === 'Escape') shut()
    })
    card = made
    board?.parentNode?.append(made)
    first.focus()
  }

  // What was said about lines is asked for again.
  function forget() {
    round++
    known.clear()
    asked.clear()
    drawn = ''
    schedule()
  }

  layer.addEventListener('pointerdown', event => {
    const pair = /** @type {Element} */ (event.target).getAttribute('data-relation')
    if (!pair) return
    // A press that moves is a drag of the map, not a choice of the line.
    const {clientX, clientY} = event
    window.addEventListener(
      'pointerup',
      up => {
        if (Math.hypot(up.clientX - clientX, up.clientY - clientY) < 8) offer(pair)
      },
      {once: true}
    )
  })
  layer.addEventListener('keydown', event => {
    const pair = /** @type {Element} */ (event.target).getAttribute('data-relation')
    const pressed = /** @type {KeyboardEvent} */ (event).key
    if (!pair || (pressed !== 'Enter' && pressed !== ' ')) return
    event.preventDefault()
    offer(pair)
  })
  const stand = (/** @type {Event} */ event) => {
    const id = idOf(/** @type {Element} */ (event.target))
    if (id === focus) return
    focus = id
    schedule()
  }

  return {
    /** The parts of a map that was just drawn. @param {any} next @param {HTMLElement} shown */
    attach(next, shown) {
      shut()
      parts = next
      board = shown
      focus = null
      drawn = ''
      parts.canvas.addEventListener('pointerover', stand)
      parts.canvas.addEventListener('focusin', stand)
      forget()
    },
    /** After each drawing of the map. */
    draw: schedule,
    dispose() {
      disposed = true
      shut()
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      layer.remove()
      key.remove()
    }
  }
}
