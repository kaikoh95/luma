// @ts-check
// The list of chats (Contract 5.14, 9), over the bounded list and the search field of Contract 5.2 and the entry
// chats.list of Contract 5.13. Every search and every filter asks the door: the loaded rows are never filtered.
import {iconed} from './chat-composer.js'
import icons from './icons.js'
import {createList} from './list-window.js'
import {searchField} from './search-field.js'
import {libraryBlank, libraryHeader} from './sidebar.js'

// The tabs, the words and the parts are the chat list of before (web/sidebar.js chatLibrary).
const FILTERS = [
  ['open', 'All'],
  ['running', 'Running'],
  ['waiting', 'Needs you'],
  ['paused', 'Paused'],
  ['archived', 'Archived']
]
const STATES = {running: 'Running', waiting: 'Needs you', paused: 'Paused'}
const ENDS = {
  done: 'Complete',
  reported: 'Complete',
  complete: 'Complete',
  stopped: 'Stopped',
  failed: 'Failed',
  unknown: 'Failed',
  unavailable: 'Failed',
  blocked: 'Failed'
}
const EMPTY = {
  open: 'No chats match this search.',
  waiting: 'No chats need your review.',
  running: 'No chat is running.',
  paused: 'No chat is paused.',
  archived: 'No archived chats yet.'
}
const PAGE = 25,
  ROW_HEIGHT = 74
const when = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})

const count = (n, one, many) => n + ' ' + (n === 1 ? one : many)

/**
 * @param {HTMLElement} host
 * @param {{client: any, open: (id: string) => void, archive: (id: string, archived: boolean) => Promise<any>,
 *   remove: (id: string) => Promise<any>, create?: () => void, clock?: any, document?: Document}} options
 */
export function chatList(host, {client, open, archive, remove, create, clock, document = globalThis.document}) {
  /** @returns {HTMLElement} */
  const make = (tag, name = '', text = '') => {
    const node = document.createElement(tag)
    if (name) node.className = name
    if (text) node.textContent = text
    return node
  }
  const button = (name, text, run) => {
    const node = /** @type {HTMLButtonElement} */ (make('button', name, text))
    node.type = 'button'
    node.addEventListener('click', run)
    return node
  }

  // The list fills what the page leaves it: set here, so that it holds before a style has loaded.
  const root = make('div', 'chat-list chat-library')
  Object.assign(root.style, {display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0'})
  const bar = make('div', 'cl-bar')
  const result = make('span', 'cl-result')
  result.setAttribute('role', 'status')
  const filters = make('div', 'chat-list-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', 'Which chats')
  const status = make('p', 'chat-list-status')
  status.setAttribute('role', 'status')
  const box = make('div', 'chat-list-rows')
  Object.assign(box.style, {flex: '1 1 0', minHeight: '0'})
  const foot = make('div', 'chat-list-foot')

  let filter = 'open',
    disposed = false,
    again = false
  /** @type {HTMLDialogElement|null} */
  let question = null
  /** @type {Promise<void>|null} */
  let running = null
  /** @type {HTMLButtonElement[]} */
  const tabs = []
  /** @type {Record<string, HTMLElement>} */
  const numbers = {}
  /** @type {any} the counts of the tabs, as the first page told them */
  let held = null
  // The row whose menu is open.
  /** @type {any} */
  let menu = null
  const nothing = () => {}
  const glyph = name => {
    const node = make('span')
    node.setAttribute('aria-hidden', 'true')
    node.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
    return node
  }

  async function page({cursor, query, signal}) {
    const asked = filter
    let found
    try {
      found = await client.call(
        'chats.list',
        {limit: PAGE, filter: asked, ...(cursor != null && {cursor}), ...(query && {query})},
        {signal}
      )
    } catch (error) {
      if (!signal.aborted && !disposed)
        status.replaceChildren(
          'Chats did not load. ',
          button('', 'Try again', () => show(filter))
        )
      throw error
    }
    if (cursor == null && !signal.aborted && !disposed) {
      // A person who has never chatted gets the empty tile in place of the search and the tabs.
      const total = found.counts?.total
      const first = asked === 'open' && !query && total && !total.open && !total.archived
      field.element.hidden = bar.hidden = box.hidden = Boolean(first)
      blank.hidden = !first
      const said = found.items.length || first ? '' : query ? 'No chat matches this search.' : EMPTY[asked]
      status.replaceChildren(said)
      held = found.counts ? structuredClone(found.counts) : held
      drawCounts()
      drawFoot(found)
    }
    return found
  }

  function drawCounts() {
    if (!held) return
    for (const [key] of FILTERS) numbers[key].textContent = String(held[key])
    result.textContent = held[filter] + ' of ' + (filter === 'archived' ? held.total.archived : held.total.open)
  }

  // A chat that was archived, restored or deleted here moves between the counts without asking again.
  function recount(head, to) {
    if (!held) return
    const from = head.archived ? 'archived' : 'open'
    held[from]--
    held.total[from]--
    if (to) {
      held[to]++
      held.total[to]++
    } else if (head.state in STATES) held[head.state]--
    drawCounts()
  }

  // boxes and gone come with the first page, and for the owner alone.
  function drawFoot({boxes = [], gone = []}) {
    const waiting = boxes.filter(one => one.state === 'waiting').length,
      kept = gone.reduce((sum, one) => sum + one.chats, 0)
    const lines = []
    if (waiting)
      lines.push(
        count(waiting, 'chat history of an older browser waits', 'chat histories of an older browser wait') +
          '. Open Luma in that browser to bring ' +
          (waiting === 1 ? 'it' : 'them') +
          ' in.'
      )
    if (kept) lines.push(count(kept, 'chat of a removed device is kept', 'chats of a removed device are kept') + '.')
    foot.replaceChildren(...lines.map(text => make('p', '', text)))
  }

  function show(next) {
    filter = next
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.filter === filter))
    list.search(field.value()).catch(nothing)
  }

  // One refresh at a time: a burst of changes asks once more after the one that runs.
  function refresh() {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        do {
          again = false
          await list.refresh()
        } while (again && !disposed)
      } finally {
        running = null
      }
    })()
    return running
  }

  // A chat that the door no longer knows for this reader leaves the list and its pages.
  function failed(id, error) {
    if (disposed) return
    if (error?.code === 'not_found') list.remove(id)
    else status.replaceChildren('That did not work. Try again.')
  }

  function shut(focus = false) {
    if (!menu) return
    menu.details.open = false
    if (focus) menu.summary.focus()
    menu = null
  }

  // Rename and Delete, behind the one button that the row of before had no place for.
  function more(head, main) {
    const details = /** @type {HTMLDetailsElement} */ (make('details', 'chat-list-more'))
    const summary = make('summary')
    summary.setAttribute('aria-label', 'More · ' + head.title)
    summary.title = 'More'
    summary.append(glyph('Ellipsis'))
    const items = make('div', 'chat-list-menu')
    const choice = (name, icon, word, run) => {
      const node = button(name, word, () => {
        shut()
        run()
      })
      node.setAttribute('aria-label', word + ' · ' + head.title)
      return iconed(node, icon, word)
    }
    items.append(
      choice('chat-list-rename', 'Pencil', 'Rename', () => rename(head, main)),
      choice('chat-list-delete', 'Trash2', 'Delete', () => ask(head, summary))
    )
    details.append(summary, items)
    details.addEventListener('toggle', () => {
      if (details.open) {
        if (menu && menu.details !== details) shut()
        menu = {details, summary}
      } else if (menu?.details === details) menu = null
    })
    details.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !details.open) return
      event.preventDefault()
      event.stopPropagation()
      shut(true)
    })
    return details
  }

  function row(head) {
    const item = make('div', 'chat-list-row')
    item.dataset.chat = head.id
    item.dataset.state = head.state
    const main = button('chat-list-open', '', () => open(head.id))
    const info = make('span', 'chat-list-info')
    info.append(make('span', 'chat-list-title', head.title))
    const detail = make('span', 'chat-list-detail')
    if (head.label) detail.append(make('span', 'chat-list-label', head.label), ' · ')
    detail.append(make('span', 'chat-list-kind', head.by || 'Chat'))
    const at = new Date(head.at)
    if (Number.isFinite(+at)) {
      const time = /** @type {HTMLTimeElement} */ (make('time', 'chat-list-at'))
      time.dateTime = at.toISOString()
      time.textContent = when.format(at)
      detail.append(' · ', time)
    }
    info.append(detail)
    if (head.line) info.append(make('span', 'chat-list-line', head.line))
    main.append(info)
    const state = STATES[head.state] ?? ENDS[head.last]
    if (state) main.append(make('span', 'chat-list-state', state))
    const go = glyph('ChevronRight')
    go.className = 'chat-list-go'
    main.append(go)

    const word = head.archived ? 'Restore chat' : 'Archive chat'
    const keep = button('chat-list-archive', word, async () => {
      keep.disabled = true
      try {
        await archive(head.id, !head.archived)
        recount(head, head.archived ? 'open' : 'archived')
        // Running, Needs you and Paused show a chat whether it is archived or not.
        if (filter === 'open' || filter === 'archived') list.remove(head.id)
        else refresh().catch(nothing)
      } catch (error) {
        failed(head.id, error)
        keep.disabled = false
      }
    })
    keep.setAttribute('aria-label', word + ' · ' + head.title)
    iconed(keep, head.archived ? 'ArchiveRestore' : 'Archive', word)
    item.append(main, more(head, main), keep)
    return item
  }

  // The title becomes a field in its place. Enter writes it, Escape and leaving the field keep the old one.
  function rename(head, main) {
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'chat-list-title-field'
    input.maxLength = 120
    input.value = head.title
    input.setAttribute('aria-label', 'Title of the chat')
    let done = false
    const end = () => {
      if (done) return
      done = true
      const held = document.activeElement === input
      input.replaceWith(main)
      if (held) main.focus()
    }
    input.addEventListener('blur', end)
    input.addEventListener('keydown', async event => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        end()
      }
      if (event.key !== 'Enter' || done) return
      event.preventDefault()
      const title = input.value.replace(/\s+/g, ' ').trim()
      end()
      if (!title || title === head.title) return
      try {
        await client.call('chats.rename', {chat: head.id, title})
        if (!disposed) await refresh()
      } catch (error) {
        failed(head.id, error)
      }
    })
    main.replaceWith(input)
    input.focus()
    input.select?.()
  }

  // One question for one press, with the title and with what goes.
  function ask(head, from) {
    if (question) return
    const dialog = /** @type {HTMLDialogElement} */ (make('dialog', 'chat-list-question'))
    question = dialog
    dialog.setAttribute('aria-label', 'Delete chat')
    const text = make(
      'p',
      '',
      'Its messages, its files and a follow-up that waits are deleted and do not come back. Receipts and usage stay.'
    )
    const no = button('', 'Cancel', () => dialog.close())
    const yes = button('chat-list-confirm', 'Delete', async () => {
      yes.disabled = true
      try {
        await remove(head.id)
      } catch (error) {
        if (disposed) return
        if (error?.code === 'busy') {
          text.textContent = 'Work is running in this chat. It can be deleted when that work has ended or is stopped.'
          no.textContent = 'Close'
          yes.replaceWith(
            button('', 'Open', () => {
              dialog.close()
              open(head.id)
            })
          )
          return
        }
        if (error?.code !== 'not_found') {
          text.textContent = 'The chat was not deleted. Try again.'
          yes.disabled = false
          return
        }
      }
      if (disposed) return
      // The focus goes back into the row first, so that the list hands it to the row that follows.
      dialog.close()
      recount(head)
      list.remove(head.id)
    })
    dialog.addEventListener('close', () => {
      dialog.remove()
      question = null
      if (from.isConnected) from.focus()
    })
    dialog.append(make('h2', '', 'Delete “' + head.title + '”?'), text, yes, no)
    root.append(dialog)
    dialog.showModal()
    no.focus()
  }

  const field = searchField({
    label: 'Search chats',
    search: query => list.search(query),
    show: nothing,
    ...(clock && {clock}),
    document
  })
  for (const [key, label] of FILTERS) {
    const tab = button('', label, () => show(key))
    tab.dataset.filter = key
    tab.setAttribute('aria-pressed', String(key === filter))
    const number = make('span', 'cl-count', '0')
    number.setAttribute('aria-hidden', 'true')
    numbers[key] = number
    tab.append(number)
    tabs.push(tab)
    filters.append(tab)
  }
  bar.append(filters, result)
  const head = libraryHeader('chats', create && (() => create()), document)
  const blank = libraryBlank('chats', create && (() => create()), document)
  blank.hidden = true
  root.append(head, field.element, bar, status, box, blank, foot)
  host.append(root)
  // A press outside an open menu shuts it.
  const outside = event => {
    if (menu && !menu.details.contains(event.target)) shut()
  }
  document.addEventListener?.('pointerdown', outside)

  const list = createList(box, {
    label: 'Chats',
    page,
    key: head => head.id,
    row,
    height: ROW_HEIGHT,
    empty: '',
    document
  })
  // Enter on a row opens its chat. A button and a field in a row keep their own keys.
  box.addEventListener('keydown', event => {
    const at = /** @type {HTMLElement} */ (event.target)
    if (event.key !== 'Enter' || !at.classList.contains('luma-row')) return
    event.preventDefault()
    open(/** @type {string} */ (at.dataset.key))
  })

  return {
    refresh,
    remove: id => list.remove(id),
    place: () => ({...list.place(), filter}),
    // The field of this list says what is searched: a place of another search goes to the top.
    restore(to) {
      if (FILTERS.some(([key]) => key === to.filter)) filter = to.filter
      for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.filter === filter))
      return list.restore({...to, query: field.value()})
    },
    dispose() {
      disposed = true
      question?.close()
      document.removeEventListener?.('pointerdown', outside)
      field.dispose()
      list.dispose()
      root.remove()
    }
  }
}
