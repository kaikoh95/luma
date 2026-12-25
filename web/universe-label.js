// @ts-check
// The name of the Universe under the Luma circle, and the quick switcher that it opens. It draws what
// web/universe-now.js holds; while nothing is known the label keeps its place and says nothing.
import icons from './icons.js'
import {searchField} from './search-field.js'
import {colourOf} from './universe-colours.js'
import {useGraphs} from './universe-move.js'

/** @param {any} item */
export const universeLabelName = item =>
  item.name || (item.state && item.state !== 'open' ? 'Locked Universe' : item.first ? 'Personal' : 'Universe')

/** What runs, waits or has finished there. @param {any} item */
export function universeStatus(item) {
  const {waiting = 0, running = 0, unseen = 0} = item.now ?? {}
  return [waiting && 'Waits for you', running && running + ' running', unseen && 'Finished'].filter(Boolean).join(' · ')
}

/**
 * @param {any} button the .la-universe button under the circle
 * @param {{now: any, shell: any, graphs?: any, document?: any, modal?: any,
 *   openNew?: (ports: any) => Promise<any>, wait?: (ms: number) => Promise<any>}} ports
 */
export function universeLabel(button, {now, shell, graphs, document = globalThis.document, modal, openNew, wait}) {
  const api = now.api
  useGraphs(graphs)
  let sheet = /** @type {any} */ (null),
    disposed = false

  /** @returns {any} */
  const make = (tag, className = '', text = '') => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text) node.textContent = text
    return node
  }
  const dotOf = item => {
    const dot = make('span', 'la-universe-dot')
    dot.setAttribute('data-colour', colourOf(item.colour))
    dot.setAttribute('aria-hidden', 'true')
    return dot
  }

  const root = () => document.documentElement
  function paint(colour) {
    const page = root()
    if (!page) return
    if (colour && colour !== 'sea') page.setAttribute('data-universe', colour)
    else page.removeAttribute('data-universe')
  }

  function empty() {
    button.setAttribute('data-empty', '')
    button.removeAttribute('aria-label')
    button.removeAttribute('title')
    button.replaceChildren()
    paint(null)
  }

  let drawn = ''
  function draw() {
    const {member, items, chosen, shown, used} = now.state()
    button.hidden = member
    // An open item whose Universe is deleted or not connected says so.
    const item =
      items.find(one => one.id === (shown ?? chosen)) ??
      (shown && items.length ? {id: shown, name: 'Universe not available', state: 'open'} : null)
    if (member || !item) {
      drawn = ''
      return empty()
    }
    const name = universeLabelName(item),
      locked = item.state === 'locked'
    paint(colourOf(item.colour))
    const next = JSON.stringify([name, used, locked, item.colour])
    if (next === drawn) return
    drawn = next
    const parts = [dotOf(item), make('span', 'la-universe-name', name)]
    if (used) parts.push(make('span', 'la-universe-used', '· ' + used))
    if (locked) {
      const lock = make('span', 'la-universe-lock')
      lock.setAttribute('aria-hidden', 'true')
      lock.innerHTML = '<svg viewBox="0 0 24 24">' + icons.LockKeyhole + '</svg>'
      parts.push(lock)
    }
    button.removeAttribute('data-empty')
    button.setAttribute('aria-label', 'Universe: ' + [name, locked && 'locked', used].filter(Boolean).join(', '))
    button.setAttribute('title', name)
    button.replaceChildren(...parts)
  }

  async function newOne() {
    try {
      const open = openNew ?? (await import('./universe-new.js')).openNewUniverse
      await open({
        graphs,
        from: button,
        document,
        still: () => !disposed,
        made: async (id, _shown, one) => void (await api.enter(one ?? {id}, wait))
      })
    } catch {
      shell.toast?.('A Universe could not be made here.', true)
    }
  }

  // A row with something new goes to its chat. Either way it is the Universe that is worked in from then on.
  function take(item) {
    const chat = item.now?.chat
    sheet?.close()
    api.choose(item.id)
    if (chat) shell.go('chat', chat)
  }

  function open() {
    if (sheet) return
    const sheets = modal ?? /** @type {any} */ (document.defaultView ?? globalThis).LumaModal
    const list = make('div', 'la-universe-list')
    list.setAttribute('role', 'group')
    list.setAttribute('aria-label', 'Universes')
    const none = make('p', 'la-universe-none', 'No Universe by that name.')
    none.setAttribute('role', 'status')
    none.hidden = true
    let words = /** @type {string[]} */ ([]),
      rows = /** @type {any[]} */ ([])

    function fill() {
      const {items, chosen} = now.state()
      const held = rows.find(row => row === document.activeElement)?.dataset.id
      const found = items.filter(item =>
        words.every(word => universeLabelName(item).toLocaleLowerCase().includes(word))
      )
      rows = found.map(item => {
        const row = make('button', 'la-universe-row')
        row.type = 'button'
        row.dataset.id = item.id
        if (item.id === chosen) row.setAttribute('aria-current', 'true')
        const name = make('span', 'la-universe-title')
        name.append(make('strong', '', universeLabelName(item)))
        if (item.default) name.append(make('small', 'la-universe-default', 'Default'))
        const status = make('small', 'la-universe-status', universeStatus(item))
        if (item.now?.waiting) status.setAttribute('data-waiting', '')
        row.append(dotOf(item), name, status)
        row.addEventListener('click', () => take(item))
        return row
      })
      list.replaceChildren(...rows)
      none.hidden = !words.length || rows.length > 0
      rows.find(row => row.dataset.id === held)?.focus()
    }

    const field = searchField({
      label: 'Search Universes',
      delay: 0,
      clock: {now: () => 0, sleep: () => Promise.resolve()},
      document,
      search: async query => query,
      show: query => {
        words = String(query).toLocaleLowerCase().split(/\s+/).filter(Boolean)
        fill()
      }
    })
    const input = /** @type {HTMLInputElement} */ (field.element.querySelector('input'))

    let off = () => {}
    sheet = sheets.open({
      title: 'Universes',
      size: 'small',
      from: button,
      closed: () => {
        off()
        sheet = null
        button.setAttribute('aria-expanded', 'false')
      }
    })
    button.setAttribute('aria-expanded', 'true')
    sheet.dialog.classList.add('la-universe-sheet')
    sheet.body.append(field.element, list, none)
    const create = make('button', 'luma-modal-action', 'New Universe')
    create.type = 'button'
    create.addEventListener('click', () => {
      sheet?.close()
      void newOne()
    })
    if (graphs) sheet.footer.append(create)

    sheet.dialog.addEventListener('keydown', event => {
      const at = rows.indexOf(document.activeElement)
      const typing = document.activeElement === input
      if (typing && event.key === 'Enter' && !event.isComposing) {
        event.preventDefault()
        rows[0]?.click()
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      if (!typing && at < 0) return
      event.preventDefault()
      const next = event.key === 'ArrowDown' ? at + 1 : at - 1
      if (next < 0) input.focus()
      else rows[Math.min(next, rows.length - 1)]?.focus()
    })

    off = api.on(fill)
    fill()
    // On a touch screen the keyboard would cover the sheet before the list was seen.
    if (!(document.defaultView ?? globalThis).matchMedia?.('(pointer: coarse)').matches) input.focus()
    void api.refresh()
  }

  button.setAttribute('aria-haspopup', 'dialog')
  button.setAttribute('aria-expanded', 'false')
  button.onclick = () => {
    if (now.state().items.length) open()
  }
  const off = api.on(draw)
  draw()
  void now.start()

  return {
    dispose() {
      disposed = true
      off()
      sheet?.close()
      button.onclick = null
      button.hidden = false
      empty()
    }
  }
}
