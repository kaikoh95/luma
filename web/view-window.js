// @ts-check
// Only what is in view, and a margin around it, stands in the page of a canvas; the rest stands in the model alone.
// The map of a Universe (web/universe-map.js) and the workflow canvas (web/workflow-canvas.js) use it.

/** @typedef {{left: number, top: number, right: number, bottom: number}} Box */

/** @param {Box} box @param {Box | null} view null where nothing is measured yet: all is in view @param {number} [margin] */
export const meets = (box, view, margin = 0) =>
  !view ||
  (box.right >= view.left - margin &&
    box.left <= view.right + margin &&
    box.bottom >= view.top - margin &&
    box.top <= view.bottom + margin)

/**
 * Puts the wanted nodes of an ordered list into their parent and takes the others out. A node that is in its place
 * is not moved, so that it keeps the focus.
 * @param {Element} parent @param {Element[]} nodes all of them, in reading order @param {(i: number) => boolean} wanted
 * @param {Element | null} [end] what stands after the last of them
 */
export function keepMounted(parent, nodes, wanted, end = null) {
  let at = end
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]
    if (!wanted(i)) {
      if (node.parentNode === parent) node.remove()
      continue
    }
    if (node.parentNode !== parent || node.nextSibling !== at) parent.insertBefore(node, at)
    at = node
  }
}

/**
 * Many items of one kind in a grid whose places are plain arithmetic.
 * @param {{document: Document, items: {id: string, node: HTMLElement}[], cell: {width: number, height: number},
 *   label: string, columns?: number, head?: number}} given columns: a fixed number, else as many as fit the width
 */
export function createFlock({document, items, cell, label, columns, head = 0}) {
  const element = document.createElement('div')
  element.className = 'universe-flock'
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', label)
  // Far off, what is not in the page is one path of dots.
  const marks = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  marks.setAttribute('class', 'universe-dots')
  marks.setAttribute('aria-hidden', 'true')
  const dots = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  marks.append(dots)
  element.append(marks)
  if (head) {
    const caption = document.createElement('span')
    caption.className = 'universe-flock-count'
    caption.textContent = label
    element.append(caption)
  }
  const nodes = items.map(item => item.node)
  const places = new Map(items.map((item, i) => [item.id, i]))
  let cols = columns ?? 1,
    drawn = ''
  nodes.forEach((node, i) => {
    node.setAttribute('aria-description', i + 1 + ' of ' + nodes.length)
  })
  if (columns) element.style.width = columns * cell.width + 'px'

  /** The place of an item in the flock, as it stands of its own accord. @param {number} i */
  function box(i) {
    const left = (i % cols) * cell.width,
      top = head + Math.floor(i / cols) * cell.height
    return {left, top, right: left + cell.width, bottom: top + cell.height, width: cell.width, height: cell.height}
  }
  function stand(i) {
    const {left, top} = box(i)
    nodes[i].style.left = left + 'px'
    nodes[i].style.top = top + 'px'
    nodes[i].style.width = cell.width - 8 + 'px'
  }
  /** Before anything is measured: the columns that fit, and with them the height of the whole. */
  function size() {
    if (!columns) cols = Math.max(1, Math.floor((element.clientWidth || 4 * cell.width) / cell.width))
    const height = head + Math.ceil(nodes.length / cols) * cell.height + 'px'
    if (element.style.height !== height) element.style.height = height
  }
  /**
   * @param {{view: Box | null, far: boolean, kept: (id: string) => boolean, shift: (node: HTMLElement) => number[]}}
   * now view: what is in view, in points of the flock. shift: how far a person moved a node from its place.
   */
  function show({view, far, kept, shift}) {
    const inPage = new Set([0, nodes.length - 1])
    const margin = Math.max(cell.width, cell.height)
    let path = ''
    items.forEach(({id, node}, i) => {
      const [x, y] = shift(node)
      const at = box(i)
      // The one before and the one after a kept one, so that Tab goes on in order.
      const stays = kept(id) || (i > 0 && kept(items[i - 1].id)) || (i + 1 < items.length && kept(items[i + 1].id))
      const moved = {left: at.left + x, top: at.top + y, right: at.right + x, bottom: at.bottom + y}
      if (stays || (!far && meets(moved, view, margin))) inPage.add(i)
    })
    keepMounted(element, nodes, i => {
      if (!inPage.has(i)) return false
      stand(i)
      return true
    })
    if (far) {
      for (let i = 0; i < nodes.length; i++) {
        if (inPage.has(i)) continue
        const at = box(i),
          [x, y] = shift(nodes[i])
        path +=
          'M' + (at.left + x + cell.width / 2 - 17) + ' ' + (at.top + y + 24) + 'a17 17 0 1 0 34 0a17 17 0 1 0-34 0'
      }
    }
    if (path !== drawn) dots.setAttribute('d', (drawn = path))
  }
  /** Brings one item into the page, and gives its node. @param {string} id */
  function bring(id) {
    const i = places.get(id)
    if (i === undefined) return null
    if (nodes[i].parentNode !== element) {
      stand(i)
      const after = nodes.slice(i + 1).find(node => node.parentNode === element) ?? null
      element.insertBefore(nodes[i], after)
    }
    return nodes[i]
  }
  return {
    element,
    size,
    show,
    bring,
    has: (/** @type {string} */ id) => places.has(id),
    box: (/** @type {string} */ id) => box(places.get(id) ?? 0),
    /** The item whose place holds a point of the flock. @param {number} x @param {number} y */
    at(x, y) {
      if (x < 0 || y < head || x >= cols * cell.width) return null
      return items[Math.floor((y - head) / cell.height) * cols + Math.floor(x / cell.width)]?.id ?? null
    }
  }
}
