// @ts-check
// The Storage page (Contract 5.22; plan 05, Storage page). It owns no data: it lists what storage.list answers over
// the bounded list and the search field of Contract 5.2, opens an original through SHELL.go, and sends an act only
// after one question with the words of that act. It asks for no preview of any row.
import {backupPanel} from './backup.js'
import {cameOverPanel} from './came-over.js'
import {pageClock} from './engine-client.js'
import icons from './icons.js'
import {createList} from './list-window.js'
import {loadingShell} from './loading-shell.js'
import {searchField} from './search-field.js'

const FILTERS = [
  [null, 'All'],
  ['recording', 'Recordings'],
  ['attachment', 'Attachments'],
  ['diagram', 'Diagrams'],
  ['workflow', 'Workflows'],
  ['universe', 'Universes'],
  ['draft', 'Drafts'],
  ['clip', 'Clips'],
  ['chat file', 'Chat files']
]
const KINDS = {
  recording: 'Recording',
  attachment: 'Attachment',
  diagram: 'Diagram',
  workflow: 'Workflow',
  universe: 'Universe',
  draft: 'Draft',
  clip: 'Clip',
  'chat file': 'Chat file'
}
const STATES = {saved: 'Saved', draft: 'Draft', recoverable: 'Recoverable', unknown: 'Unknown'}
const VERBS = {delete: 'Delete', recover: 'Recover'}
// The words of the states of a take (Contract 5.12).
const TAKES = {
  recording: 'Recording locally',
  finalising: 'Finalising',
  here: 'Saved here',
  sending: 'Saving to note',
  recoverable: 'Recoverable',
  failed: 'Failed'
}
// The tile of a row, as a row of Clipboard has it.
const ICONS = {
  recording: 'Mic',
  attachment: 'Paperclip',
  diagram: 'LayoutPanelLeft',
  workflow: 'Layers3',
  universe: 'Globe',
  draft: 'Pencil',
  clip: 'Clipboard',
  'chat file': 'File'
}
// A size as the pages of files show it: B, KB, MB or GB.
const sizeText = bytes =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1024 ** 2
      ? Math.ceil(bytes / 1024) + ' KB'
      : bytes < 1024 ** 3
        ? (bytes / 1024 ** 2).toFixed(1) + ' MB'
        : (bytes / 1024 ** 3).toFixed(1) + ' GB'
const PAGE = 50,
  ROW_HEIGHT = 64

/**
 * Where the original of an item stands: the page and the ID that SHELL.go takes, or null where no surface has it.
 * @param {any} reference REFERENCE of Contract 5.3
 * @param {any} item STORAGE ITEM
 * @returns {[string, string] | null}
 */
function routeOf(reference, item) {
  if (!reference?.id) return null
  if (reference.kind === 'note') return ['notes', reference.id]
  if (reference.kind === 'automation') return ['workflows', reference.id]
  if (reference.kind === 'universe') return ['universes', reference.id + '/']
  // A file of a chat is opened in the chat that made it.
  if (reference.kind === 'file') return item?.from?.kind === 'chat' ? ['chat', item.from.id] : null
  if (reference.kind === 'diagram') {
    // The row of a diagram is its note: 'diagram:<note ID>:<diagram ID>'.
    const note = item?.from?.kind === 'note' ? item.from.id : String(item?.id ?? '').split(':')[1]
    return note ? ['notes', note] : null
  }
  return null
}

/**
 * Open original: the owning surface at that item, through SHELL.go alone. It starts no run.
 * @param {any} shell
 * @returns {(reference: any, item: any) => boolean} false where no surface has that kind
 */
export function openerFor(shell) {
  return (reference, item) => {
    const to = routeOf(reference, item)
    if (!to) return false
    shell.go(...to)
    return true
  }
}

/** The device of this page for the entries of notes: that of the portal, and none in the app. */
const deviceOf = shell => (shell.surface === 'portal' ? (shell.state()?.self ?? null) : null)

function style(document) {
  for (const one of document.head.querySelectorAll('link')) if (one.getAttribute('href') === '/storage.css') return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.setAttribute('href', '/storage.css')
  document.head.append(link)
}

/**
 * MOUNT of Contract 5.2. parts is for a test: the clock, the document, the opener and the store of the browser.
 * @param {HTMLElement} host
 * @param {any} shell
 * @param {{takes: (() => Promise<{id: string, title: string, size: number, at: number, state: string}[]>) | null} | null} [seed]
 * @param {any} [parts]
 */
export function mount(host, shell, seed, parts = {}) {
  const clock = parts.clock ?? pageClock,
    document = parts.document ?? globalThis.document,
    open = (parts.openerFor ?? openerFor)(shell),
    client = shell.engine,
    ending = new AbortController()
  style(document)
  // Backups are the owner's, in the app alone (Contract 6.6).
  const backups = shell.surface === 'app' ? backupPanel(shell, {document}) : null
  // What came across at the first start of v1 (Contract 6.1). Hidden on a new computer.
  const before = cameOverPanel(shell, {document, store: parts.store})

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
  const dated = (at, name) => {
    const when = new Date(at)
    if (at == null || !Number.isFinite(+when)) return null
    const node = /** @type {HTMLTimeElement} */ (make('time', name))
    node.dateTime = when.toISOString()
    node.textContent = when.toLocaleDateString(undefined, {dateStyle: 'medium'})
    return node
  }

  /** A node that holds one icon of icons.js. It says nothing to a screen reader. */
  const icon = (name, label) => {
    const node = make('span', name)
    node.setAttribute('aria-hidden', 'true')
    node.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
      (icons[label] ?? '') +
      '</svg>'
    return node
  }

  // The list fills what the page leaves it: set here, so that it holds before the style has loaded.
  const root = make('div', 'storage-page')
  Object.assign(root.style, {display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0'})
  const usage = make('p', 'storage-usage')
  const local = make('section', 'storage-takes')
  const filters = make('div', 'storage-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', 'Which kind')
  const status = make('p', 'storage-status')
  status.setAttribute('role', 'status')
  const box = make('div', 'storage-rows')
  Object.assign(box.style, {flex: '1 1 0', minHeight: '0'})

  /** @type {string | null} */
  let kind = null
  let disposed = false,
    again = false
  /** @type {any} */
  let first = null
  /** @type {any} */
  let list = null
  /** @type {any} */
  let field = null
  /** @type {any} */
  let kept = null
  /** @type {HTMLDialogElement | null} */
  let question = null
  /** @type {Promise<void> | null} */
  let running = null
  /** @type {HTMLButtonElement[]} */
  const tabs = []
  const nothing = () => {}

  const ask = (cursor, query, signal) =>
    client.call(
      'storage.list',
      {kinds: kind === null ? null : [kind], state: null, query: query || null, cursor: cursor ?? null, limit: PAGE},
      {signal}
    )

  // The usage is that of all that fits the kind and the search, and not of the page alone.
  function drawUsage({total, usage: sum}, query) {
    const parts = [total + (total === 1 ? ' item' : ' items'), sizeText(sum.logical)]
    if (sum.unknown) parts.push(sum.unknown + ' of unknown size')
    if (sum.physical != null) parts.push(sizeText(sum.physical) + ' on this machine')
    const clips = sum.quota?.clips
    if (clips) parts.push('Clips: ' + sizeText(clips.used))
    usage.textContent = parts.join(' · ')
    // With nothing kept at all the page is the empty page, with no search and no filter over nothing.
    const bare = !total && !query && !kind
    field.element.hidden = filters.hidden = box.hidden = bare
    status.className = bare ? 'storage-status library-blank' : 'storage-status'
    if (bare)
      status.replaceChildren(
        icon('storage-blank', 'Archive'),
        make('h2', '', 'Luma keeps nothing here yet.'),
        make('p', '', 'Recordings, attachments, drafts and clips show here.')
      )
    else status.textContent = total ? '' : 'Nothing matches.'
  }

  async function page({cursor, query, signal}) {
    let found
    if (first && cursor == null) {
      found = first
      first = null
    } else
      try {
        found = await ask(cursor, query, signal)
      } catch (error) {
        if (!signal.aborted && !disposed)
          status.replaceChildren(
            'Storage did not load. ',
            button('', 'Try again', () => show(kind))
          )
        throw error
      }
    if (cursor == null && !signal.aborted && !disposed) drawUsage(found, query)
    return {items: found.items, next: found.cursor}
  }

  function show(next) {
    kind = next
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.kind === String(kind)))
    list.search(field.value()).catch(nothing)
  }

  // One refresh at a time: a burst of changes asks once more after the one that runs.
  function refresh() {
    if (!list) return Promise.resolve()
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

  // An act of the owning product: an entry of the door, or an operation of today. Storage does nothing itself.
  const mayAct = act => !act.call.door?.startsWith('notes.') || deviceOf(shell) !== null
  function send({call}) {
    if (call.today) return shell.today(call.today, call.data)
    const device = call.door.startsWith('notes.') ? deviceOf(shell) : null
    return client.call(call.door, device === null ? call.input : {...call.input, device})
  }

  // One question for one press, with the words of the act, and Cancel beside it.
  function confirm(item, act, from) {
    if (question) return
    const dialog = /** @type {HTMLDialogElement} */ (make('dialog', 'storage-question'))
    question = dialog
    const word = VERBS[act.verb]
    dialog.setAttribute('aria-label', word + ' · ' + item.title)
    const text = make('p', '', act.says)
    const no = button('', 'Cancel', () => dialog.close())
    const yes = button('storage-confirm', word, async () => {
      yes.disabled = true
      try {
        await send(act)
      } catch (error) {
        if (disposed) return
        if (error?.code !== 'not_found') {
          text.textContent = act.says + ' That did not work. Try again.'
          yes.disabled = false
          return
        }
      }
      if (disposed) return
      // The focus goes back into the row first, so that the list hands it to the row that follows.
      dialog.close()
      if (act.verb === 'delete') list.remove(item.id)
      refresh().catch(nothing)
    })
    dialog.addEventListener('close', () => {
      dialog.remove()
      question = null
      if (from.isConnected) from.focus()
    })
    dialog.append(text, yes, no)
    root.append(dialog)
    dialog.showModal()
    no.focus()
  }

  function row(item) {
    const node = make('div', 'storage-row')
    node.dataset.kind = item.kind
    node.dataset.state = item.state
    node.append(icon('storage-type', ICONS[item.kind] ?? 'File'))
    const main = make('div', 'storage-main')
    main.append(make('strong', 'storage-title', item.title || 'Untitled'))
    // A size that is not known is said, and never shown as 0.
    const size =
      typeof item.size === 'number' ? sizeText(item.size) : 'Size unknown' + (item.note === 'locked' ? ', locked' : '')
    const facts = [
      KINDS[item.kind] ?? item.kind,
      STATES[item.state] ?? item.state,
      size,
      item.place?.name && item.place.name + (item.place.online ? '' : ', offline'),
      item.from?.title && 'From ' + item.from.title
    ].filter(Boolean)
    const line = make('span', 'storage-facts', facts.join(' · '))
    const when = dated(item.at, 'storage-at')
    if (when) line.append(' · ', when)
    main.append(line)
    node.append(main)

    const named = (made, word) => (made.setAttribute('aria-label', word + ' · ' + item.title), made)
    const acts = make('div', 'storage-acts')
    if (item.open && routeOf(item.open, item))
      acts.append(
        named(
          button('storage-open', 'Open original', () => open(item.open, item)),
          'Open original'
        )
      )
    for (const act of item.acts ?? []) {
      if (!VERBS[act.verb] || !mayAct(act)) continue
      const made = named(
        button('storage-' + act.verb, VERBS[act.verb], () => confirm(item, act, made)),
        VERBS[act.verb]
      )
      acts.append(made)
    }
    if (acts.childNodes.length) node.append(acts)
    return node
  }

  // The takes of this device that are not in their note yet. The recorder of Notes holds their recovery.
  function drawTakes(takes) {
    const waiting = takes.filter(take => take.state !== 'saved')
    if (!waiting.length) return false
    local.setAttribute('aria-label', 'Recoverable, on this device')
    const items = make('ul')
    for (const take of waiting) {
      const entry = make('li')
      entry.append(
        make('strong', '', take.title || 'Untitled'),
        make('span', 'storage-facts', [TAKES[take.state] ?? take.state, sizeText(take.size)].join(' · '))
      )
      const when = dated(take.at, 'storage-at')
      if (when) entry.append(when)
      items.append(entry)
    }
    local.append(
      make('h2', '', 'Recoverable, on this device'),
      items,
      button('storage-recorder', 'Open the recorder', () => shell.go('notes'))
    )
    return true
  }

  function draw(takes) {
    field = searchField({
      label: 'Search storage',
      search: query => list.search(query),
      show: nothing,
      clock,
      document
    })
    field.element.prepend(icon('storage-glass', 'Search'))
    for (const [key, label] of FILTERS) {
      const tab = button('', label, () => show(key))
      tab.dataset.kind = String(key)
      tab.setAttribute('aria-pressed', String(key === kind))
      tabs.push(tab)
      filters.append(tab)
    }
    const head = make('div', 'library-head')
    head.append(make('h1', '', 'Storage'))
    root.append(head, usage)
    if (backups) root.append(backups.element)
    root.append(before.element)
    if (drawTakes(takes)) root.append(local)
    root.append(field.element, filters, status, box)
  }

  // One loading state for the route: the first page and the takes of this device come under it.
  async function start() {
    const loading = loadingShell(host, {label: 'Storage', document})
    let found, takes
    try {
      ;[found, takes] = await Promise.all([
        ask(null, null, ending.signal),
        // A journal that cannot be read holds back nothing of the list.
        seed?.takes ? seed.takes().catch(() => []) : []
      ])
    } catch {
      if (disposed) return loading.cancel()
      return loading.fail('Storage did not load.', () => void start())
    }
    if (disposed) return loading.cancel()
    first = found
    draw(takes)
    loading.ready(root)
    list = createList(box, {
      label: 'Storage',
      page,
      key: item => item.id,
      row,
      height: ROW_HEIGHT,
      empty: '',
      document
    })
  }
  void start()

  return {
    refresh,
    update() {
      if (!kept || !list) return
      const to = kept
      kept = null
      list.restore({...to, query: field.value()}).catch(nothing)
    },
    park() {
      question?.close()
      if (list) kept = list.place()
    },
    dispose() {
      disposed = true
      ending.abort()
      question?.close()
      field?.dispose()
      list?.dispose()
      backups?.dispose()
      before.dispose()
      root.remove()
    }
  }
}
