// @ts-check
// The list of notes (Contract 5.11, 6), over the bounded list and the search field of Contract 5.2 and the HEADs of
// the store. Every search and every filter asks the store: the loaded rows are never filtered. A HEAD has no text,
// so a card shows the name, and the text is read when the preview opens.
import icons from './icons.js'
import {createList} from './list-window.js'
import {searchField} from './search-field.js'
import {viewNoteButton, noteCards, noteEmpty, noteIcon} from './note-library.js'

const FILTERS = [
  ['all', 'All'],
  ['drafts', 'Drafts'],
  ['pinned', 'Pinned'],
  ['tasks', 'Open tasks'],
  ['files', 'Files'],
  ['recordings', 'Recordings'],
  ['deleted', 'Deleted']
]
// The empty filters that the notebook had no words for.
const EMPTY = {
  files: ['No files', 'No note has a file.'],
  recordings: ['No recordings', 'No note has a recording.'],
  deleted: ['No deleted notes', 'A deleted note can be restored from here.']
}
const ROW_HEIGHT = 130

const count = (n, one, many) => n + ' ' + (n === 1 ? one : many)

/**
 * @param {HTMLElement} host
 * @param {{store: any, open: (id: string) => void,
 *   preview?: {copy?: (note: any, event: Event) => unknown, status?: (text: string, warn?: boolean) => void},
 *   create?: () => void, plan?: (to: string, text: string, note: any) => void,
 *   clock?: any, document?: Document}} options
 */
export function noteList(host, {store, open, preview = {}, create, plan, clock, document = globalThis.document}) {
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
  const root = make('div', 'note-list note-library')
  Object.assign(root.style, {display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0'})
  const filters = make('div', 'nl-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', 'Filter notes')
  const summary = make('span', 'nl-summary')
  const status = make('p', 'note-list-status')
  status.setAttribute('role', 'status')
  const box = make('div', 'note-list-rows')
  // A notebook with nothing in it: what it is for, and the way to begin.
  const blank = make('div', 'library-blank')
  blank.hidden = true
  const empty = make('div', 'nl-empty')
  empty.hidden = true
  Object.assign(box.style, {flex: '1 1 0', minHeight: '0'})

  let filter = 'all',
    disposed = false,
    again = false,
    stale = false
  /** @type {string|null} */
  let tag = null
  /** @type {Promise<void>|null} */
  let running = null
  /** @type {HTMLButtonElement[]} */
  const tabs = []
  const tagged = button('nl-tag', '', () => show(filter, null))
  tagged.setAttribute('aria-pressed', 'true')
  const nothing = () => {}

  async function page({cursor, query, signal}) {
    const asked = filter
    let found
    try {
      found = await store.heads({
        query: query ?? '',
        filter: {...(asked !== 'all' && {[asked]: true}), ...(tag && {tag})},
        cursor: cursor ?? null,
        signal
      })
    } catch (error) {
      if (!signal.aborted && !disposed)
        status.replaceChildren(
          'Notes did not load. ',
          button('', 'Try again', () => show(filter, tag))
        )
      throw error
    }
    if (cursor == null && !signal.aborted && !disposed) {
      status.replaceChildren()
      summary.textContent = count(found.total, 'note', 'notes')
      settle(found, asked, query ?? '')
    }
    return found
  }

  // The counts beside the filters, from the copy of this device.
  function counted() {
    const totals = store.counts?.()
    if (!totals) return null
    for (const tab of tabs) {
      const key = /** @type {string} */ (tab.dataset.filter)
      const count = /** @type {HTMLElement} */ (tab.querySelector('.nl-count'))
      count.textContent = totals[key].toLocaleString()
    }
    return totals
  }

  function settle(found, asked, query) {
    const totals = counted()
    const none = !found.items.length
    const first = none && asked === 'all' && !query && !tag && !totals?.deleted
    blank.hidden = !first
    field.element.hidden = tools.hidden = first
    empty.hidden = first || !none
    if (empty.hidden) return
    const words = EMPTY[asked]
    if (words && !query && !tag) empty.replaceChildren(make('strong', '', words[0]), make('span', '', words[1]))
    else
      noteEmpty(empty, asked, query || tag || '', () => {
        field.clear()
        show('all', null)
      })
  }

  function mark() {
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.filter === filter))
    if (tag) {
      tagged.textContent = tag
      tagged.setAttribute('aria-label', 'Stop filtering by ' + tag)
      filters.append(tagged)
    } else tagged.remove()
  }
  function show(next, word) {
    filter = next
    tag = word
    mark()
    list.search(field.value()).catch(nothing)
  }

  // One refresh at a time: a burst of changes asks once more after the one that runs. A refresh draws the rows
  // anew, so it waits while a preview stands in one of them.
  function refresh() {
    if (box.querySelector('dialog') || box.querySelector('.nl-planner')) {
      stale = true
      return Promise.resolve()
    }
    stale = false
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

  // A note that the store no longer has for this reader leaves the list and its pages.
  function failed(id, error) {
    if (disposed) return
    if (error?.status === 404 || error?.code === 'not_found') list.remove(id)
    else status.replaceChildren('That did not work. Try again.')
  }

  // The text of each note that was read, so that a card stands whole when the list is drawn again.
  const notes = new Map()
  const expanded = new Set()
  /** @type {Promise<boolean>|null} */
  let sharing = null
  const canShare = () =>
    (sharing ??= Promise.resolve(store.request({kind: 'notes', op: 'draft'})).then(
      found => found?.publicShareV1 === true,
      () => false
    ))
  let shares = false

  async function change(id, data) {
    try {
      await store.request({kind: 'notes', id, ...data})
      if (data.op === 'pin') preview.status?.(data.pinned ? 'Note pinned.' : 'Note unpinned.')
      if (data.op === 'toggle') preview.status?.(data.checked ? 'Task completed.' : 'Task reopened.')
      if (!disposed) await refresh()
    } catch (error) {
      failed(id, error)
    }
  }
  function ask(note) {
    const dialog = /** @type {HTMLDialogElement} */ (make('dialog', 'nl-share-dialog'))
    dialog.setAttribute('aria-label', 'Delete this note?')
    const words = make('p', '', 'You can restore it later from Deleted.')
    const actions = make('div', 'nl-share-actions')
    const close = () => {
      dialog.close()
      dialog.remove()
    }
    const yes = button('nl-share-primary', 'Delete', async () => {
      close()
      try {
        await store.request({kind: 'notes', op: 'remove', id: note.id, version: note.version})
        if (disposed) return
        notes.delete(note.id)
        list.remove(note.id)
        preview.status?.('Note deleted. Restore is in the list under Deleted.')
        await refresh()
      } catch (error) {
        failed(note.id, error)
      }
    })
    actions.append(button('', 'Cancel', close), yes)
    dialog.append(words, actions)
    root.append(dialog)
    const modal = /** @type {any} */ (globalThis).window?.LumaModal
    modal?.header(dialog, 'Delete this note?', {dismiss: button('nl-dismiss', '×', close)})
    dialog.onclose = () => dialog.remove()
    dialog.showModal()
  }
  const cards = noteCards({
    root,
    load: data => store.request(data),
    edit: note => open(note.id),
    copy: preview.copy ?? (note => navigator.clipboard.writeText(note.text)),
    status: preview.status,
    blocked: () => disposed,
    active: () => !disposed,
    remove: ask,
    mutate: (note, data) => change(note.id, {version: note.version, ...data}),
    findTag: word => show(filter, word),
    canSchedule: () => true,
    async plan({note, line, text, kind}, signal) {
      const found = await store.request({
        kind: 'notes',
        op: 'draft',
        id: note.id,
        version: note.version,
        checkLine: line
      })
      if (signal.aborted || found?.openLine !== line) return false
      plan?.(kind === 'schedule' ? 'schedules' : 'goals', text, note)
      return true
    }
  })

  // A card with the text of its note. A note that was never changed has the time it was made as its update, to
  // within the moment that it took to store it, and says no "Edited".
  function whole(head, note) {
    const shown = {...note}
    if (Math.abs(Date.parse(shown.updatedAt) - Date.parse(shown.createdAt)) < 1000) delete shown.updatedAt
    const item = cards.card(shown, expanded.has(head.id), true, shares)
    if (head.draftedBy?.label)
      item.querySelector('.nl-meta')?.append(make('span', 'note-list-drafted', 'Drafted by ' + head.draftedBy.label))
    item.querySelector('.nl-more')?.addEventListener('click', () => {
      if (!expanded.delete(head.id)) expanded.add(head.id)
    })
    return item
  }

  // The card stands with the name at once, and whole as soon as the copy gives the text.
  function row(head) {
    if (head.deleted) return bare(head)
    const held = notes.get(head.id)
    const first = held ? whole(head, held) : bare(head)
    read(head, first, held)
    return first
  }
  async function read(head, item, held) {
    try {
      const note = await store.open(head.id)
      if (disposed || typeof note?.text !== 'string') return
      const can = await canShare()
      const same = held?.version === note.version && can === shares
      shares = can
      notes.set(head.id, note)
      // A card that shows a preview or a task form keeps them.
      if (same || !item.isConnected || item.querySelector('dialog, .nl-planner')) return
      const focused = item.contains(document.activeElement) && document.activeElement?.getAttribute('aria-label')
      const next = whole(head, note)
      item.replaceWith(next)
      if (focused)
        /** @type {HTMLElement|undefined} */ (
          [...next.querySelectorAll('button')].find(found => found.getAttribute('aria-label') === focused)
        )?.focus({preventScroll: true})
    } catch (error) {
      failed(head.id, error)
    }
  }

  function bare(head) {
    const name = head.title ?? head.line ?? (head.deleted ? 'Deleted note' : 'Untitled')
    const item = make('article', 'nl-card note')
    item.dataset.note = head.id
    item.classList.toggle('nl-pinned', head.pinned)
    const top = make('div', 'nl-head')
    const meta = make('div', 'nl-meta')
    if (head.deleted) meta.append(make('span', 'nl-state', 'Deleted'))
    else {
      const state = make('span', 'nl-state', head.draft ? 'Draft' : 'Published')
      state.classList.toggle('nl-draft', head.draft)
      meta.append(state)
    }
    const at = new Date(head.updatedAt ?? head.createdAt)
    if (Number.isFinite(+at)) {
      const when = /** @type {HTMLTimeElement} */ (make('time', 'nl-date'))
      when.dateTime = at.toISOString()
      when.textContent = (head.updatedAt ? 'Edited ' : '') + at.toLocaleDateString(undefined, {dateStyle: 'medium'})
      meta.append(when)
    }
    if (head.draftedBy?.label) meta.append(make('span', 'note-list-drafted', 'Drafted by ' + head.draftedBy.label))
    top.append(meta)
    const named = (node, word) => (node.setAttribute('aria-label', word + ' · ' + name), node)

    if (head.deleted) {
      const back = named(
        button('note-list-restore', 'Restore', async () => {
          back.disabled = true
          try {
            await store.request({kind: 'notes', op: 'restore', id: head.id})
            if (disposed) return
            // It stands among the notes again, under its ID, and leaves Deleted.
            list.remove(head.id)
            status.replaceChildren('Note restored.')
          } catch (error) {
            failed(head.id, error)
            back.disabled = false
          }
        }),
        'Restore'
      )
      top.append(back)
    } else {
      const word = head.pinned ? 'Unpin' : 'Pin'
      const pin = named(
        button('note-list-pin', word, async () => {
          pin.disabled = true
          try {
            const note = await store.open(head.id)
            await store.request({kind: 'notes', op: 'pin', id: head.id, version: note.version, pinned: !head.pinned})
            if (!disposed) await refresh()
          } catch (error) {
            failed(head.id, error)
            pin.disabled = false
          }
        }),
        word
      )
      pin.setAttribute('aria-pressed', String(head.pinned))
      // Today's preview: the text is read when it opens, and only its body changes while it loads.
      const view = viewNoteButton(
        item,
        {
          id: head.id,
          text: '',
          excerpt: true,
          draft: head.draft,
          hasPublished: head.draft && head.published,
          createdAt: head.createdAt,
          updatedAt: head.updatedAt
        },
        {
          edit: () => open(head.id),
          copy: preview.copy ?? (note => navigator.clipboard.writeText(note.text)),
          status: preview.status,
          blocked: () => disposed,
          load: data => store.request(data)
        }
      )
      const edit = named(
        button('note-list-edit', 'Edit', () => open(head.id)),
        'Edit'
      )
      top.append(pin, view, edit)
    }
    item.append(top, make('div', 'nl-body', name))

    const foot = make('div', 'nl-foot')
    for (const word of (head.tags ?? []).slice(0, 3)) {
      const find = button('nl-tag', word, () => show(filter, word))
      find.title = 'Find ' + word
      foot.append(find)
    }
    if (head.files) foot.append(make('span', 'nl-file', count(head.files, 'file', 'files')))
    if (head.recordings) foot.append(make('span', 'nl-file', count(head.recordings, 'recording', 'recordings')))
    if (head.tasks && head.tasks.open + head.tasks.done)
      foot.append(make('span', 'nl-tasks', head.tasks.open ? head.tasks.open + ' open' : 'All done'))
    if (foot.childNodes.length) item.append(foot)
    return item
  }

  const field = searchField({
    label: 'Search notes',
    search: query => list.search(query),
    show: nothing,
    ...(clock && {clock}),
    document
  })
  for (const [key, label] of FILTERS) {
    if (key === 'tasks' && !store.counts) continue
    const tab = button('nl-filter', label, () => show(key, tag))
    tab.dataset.filter = key
    if (store.counts) tab.append(' ', make('span', 'nl-count'))
    tab.setAttribute('aria-pressed', String(key === filter))
    tabs.push(tab)
    filters.append(tab)
  }
  const tools = make('div', 'nl-tools')
  tools.append(filters, summary)
  const input = field.element.firstChild
  if (input) /** @type {HTMLInputElement} */ (input).placeholder = 'Search notes or #tags'
  const symbol = make('span', 'nl-search-icon')
  symbol.append(noteIcon('search'))
  field.element.prepend(symbol)
  blank.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor">' + icons.StickyNote + '</svg>'
  blank.append(make('h2', '', 'No notes yet'), make('p', '', 'Capture an idea, make a checklist or record a meeting.'))
  if (create) {
    const begin = button('library-create', '', create)
    begin.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor">' + icons.Plus + '</svg>'
    begin.append('Write a note')
    blank.append(begin)
  }
  root.append(field.element, tools, status, blank, empty, box)
  host.append(root)

  const list = createList(box, {
    label: 'Notes',
    page,
    key: head => head.id,
    row,
    height: ROW_HEIGHT,
    empty: '',
    document
  })
  // What a sync or a write changed shows in the rows, and a note that was taken away is in no page any more.
  const off = store.on(() => {
    if (!disposed) refresh().catch(nothing)
  })
  // The close of a dialog does not bubble: it is caught on the way down.
  box.addEventListener(
    'close',
    () => {
      if (stale && !disposed) queueMicrotask(() => refresh().catch(nothing))
    },
    true
  )

  return {
    refresh,
    remove: id => list.remove(id),
    place: () => ({...list.place(), filter, tag}),
    // The field of this list says what is searched: a place of another search goes to the top.
    restore(to) {
      if (FILTERS.some(([key]) => key === to.filter)) filter = to.filter
      tag = to.tag ?? null
      mark()
      return list.restore({...to, query: field.value()})
    },
    dispose() {
      disposed = true
      cards.close()
      off()
      for (const dialog of box.querySelectorAll('dialog')) /** @type {HTMLDialogElement} */ (dialog).close()
      field.dispose()
      list.dispose()
      root.remove()
    }
  }
}
