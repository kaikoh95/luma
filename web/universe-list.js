// @ts-check
// Universes as a list (Contract 5.21, THE PAGE; plan 11, Universe list). The rows come from the entry
// knowledge.list, which opens no graph. A graph is asked for at View, at Edit and at an action of one Universe,
// and then today's page draws it (mountUniverse of web/universe-page.js).
import {createList} from './list-window.js'
import {loadingShell} from './loading-shell.js'
import {searchField} from './search-field.js'

const PAGE = 50,
  ROW_HEIGHT = 64
const STATES = {locked: 'Locked', paused: 'Sync paused', expired: 'Access ended', offline: 'Not reachable'}
// What an empty list says and offers, by the state of the linked graph.
const EMPTY = {
  none: ['No Universe is connected here.', 'Connect'],
  locked: ['The linked Universe is locked.', 'Unlock']
}
const RECOVER = ['The linked Universe cannot be read here.', 'Recover']

const count = (n, one, many) => n + ' ' + (n === 1 ? one : many)
const nothing = () => {}
const is = value => typeof value === 'function'

const styled = new WeakSet()
// One <link> for a document, with the whole address as one string (Contract 5.2).
function pageStyle(document) {
  if (styled.has(document)) return
  styled.add(document)
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/universe-list.css'
  document.head.append(link)
}

// Today's page of one graph, with the new map and the new dialogs as its tools (Contract 5.21).
async function graphPage() {
  const [page, map, dialog] = await Promise.all([
    import('./universe-page.js'),
    import('./universe-map.js'),
    import('./universe-dialog.js')
  ])
  return {
    mountUniverse: page.mountUniverse,
    tools: {map: map.createUniverseMap, dialogs: dialog.createUniverseDialogs}
  }
}

function storageOf(parts) {
  if ('storage' in parts) return parts.storage
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

/**
 * @param {HTMLElement} host
 * @param {any} SHELL of Contract 5.2
 * @param {{go: {universe: string|null, entry: string|null}|null, graphs: {open(origin: string): Promise<any>}}} seed
 * @param {any} [parts] for a test: clock, document, storage and page() -> Promise<{mountUniverse, tools}>
 */
export function mount(host, SHELL, seed, parts = {}) {
  const document = parts.document ?? globalThis.document
  const clock = parts.clock
  const pageOf = parts.page ?? graphPage
  const storage = storageOf(parts)
  const storageKey = 'luma.universes.' + SHELL.scope()
  const client = SHELL.engine
  pageStyle(document)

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
    node.addEventListener('click', () => run(node))
    return node
  }
  const nameOf = item => item.name || 'Linked Universe'
  const titleOf = item => nameOf(item) + ' · ' + item.short
  const day = at => {
    const date = new Date(at)
    return Number.isFinite(+date) ? date.toLocaleDateString(undefined, {dateStyle: 'medium'}) : ''
  }
  const goKey = go => (go ? JSON.stringify([go.universe ?? null, go.entry ?? null]) : null)

  // The list fills what the page leaves it: set here, so that it holds before the style has loaded.
  const root = make('div', 'universe-list')
  Object.assign(root.style, {display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0'})
  const top = make('div', 'universe-list-head')
  top.append(make('h1', '', 'Universes'))
  const note = make('p', 'universe-list-note')
  note.setAttribute('role', 'status')
  const learned = make('section', 'universe-list-lessons')
  learned.setAttribute('aria-label', 'Learned by Luma')
  learned.hidden = true
  const none = make('div', 'universe-list-none')
  none.hidden = true
  const box = make('div', 'universe-list-rows')
  Object.assign(box.style, {flex: '1 1 0', minHeight: '0'})
  const foot = make('div', 'universe-list-foot')
  root.append(top, note, learned, none, box, foot)

  let graphs = seed?.graphs,
    went = goKey(seed?.go),
    disposed = false,
    parked = false,
    turn = 0,
    again = false,
    // What the host shows or is about to show.
    at = 'list'
  /** @type {any} */
  let list = null
  /** @type {any} */
  let field = null
  /** @type {any} */
  let place = null
  /** @type {any} */
  let loading = null
  /** @type {any} the open graph: {item, mode, entry, view, parked} */
  let current = null
  /** @type {any} the dialog that is open: {close()} */
  let sheet = null
  /** @type {Promise<void>|null} */
  let running = null
  /** @type {string|null} the event of the lesson a Universe is being chosen for */
  let choosing = null
  /** @type {string|null} the Universe that was opened last */
  let marked = null
  let linked = {state: 'none', until: null}
  // What the OPENED of an origin turned out not to have: it has no button.
  const lacks = {local: new Set(), linked: new Set()}
  const openOrigins = new Set()
  const held = new Map()

  const say = (text, ...more) => note.replaceChildren(text, ...more.filter(Boolean))

  // ---------------------------------------------------------------- one loading state
  // A second call takes the first over, so that a link which opens a graph shows one shell and never two.
  function begin(kind) {
    root.remove()
    const canvas = kind === 'graph',
      label = canvas ? 'Loading Universe' : 'Loading Universes'
    loading = loadingShell(host, {label, rows: canvas ? 1 : 4, clock, document})
    for (const node of /** @type {any[]} */ ([...host.childNodes])) {
      if (!node.classList?.contains('loading-shell')) continue
      node.setAttribute('aria-label', label)
      node.classList.toggle('universe-list-canvas', canvas)
    }
  }
  // The content takes the place of the skeleton in one step.
  function land(node) {
    loading?.cancel()
    loading = null
    host.replaceChildren(node)
  }

  function save() {
    if (disposed) return
    if (list && root.parentNode) place = list.place()
    const open = current && {...current.item, mode: current.mode, entry: current.entry}
    try {
      storage?.setItem(storageKey, JSON.stringify({place, open: open || null}))
    } catch {}
  }
  function kept() {
    try {
      const value = JSON.parse(storage?.getItem(storageKey) ?? 'null')
      return value && typeof value === 'object' ? value : null
    } catch {
      return null
    }
  }

  // ---------------------------------------------------------------- a new Universe of the local graph
  // Only an owner's list loads (Contract 5.21), so the button is drawn with the first page. It does not wait for
  // a local row: a graph that was never used has none until it is unlocked.
  const create = button('universe-list-new', 'New Universe', from => newOne(from))
  create.hidden = true

  async function newOne(from) {
    const mine = turn
    create.disabled = true
    let opened, client
    try {
      ;[opened, client] = await Promise.all([graph('local'), import('./universe-client.js')])
      if (!opened.client?.unlocked()) throw Error('locked')
    } catch {
      if (!disposed) say('The local Universe is not reachable.')
      return
    } finally {
      create.disabled = false
    }
    if (disposed || parked || mine !== turn) return
    newForm(opened, client, from)
  }

  // The fields and the write of today's dialog (createSpace of web/universe-forms.js).
  function newForm(opened, {newUniverse, universeName}, from) {
    const asked = ask('Create Universe', from)
    const form = make('form', 'universe-list-form')
    const field = (text, input) => {
      const label = make('label')
      input.setAttribute('aria-label', text)
      label.append(make('span', '', text), input)
      return label
    }
    const name = /** @type {HTMLInputElement} */ (make('input'))
    name.required = true
    name.maxLength = 120
    name.placeholder = 'Project or team name'
    const machines = make('fieldset')
    machines.append(
      make('legend', '', 'Machines'),
      make('small', '', 'Luma uses this Universe for tasks and learning on the selected machines.')
    )
    const choices = opened.devices().map(device => {
      const tick = /** @type {HTMLInputElement} */ (make('input'))
      tick.type = 'checkbox'
      tick.checked = true
      machines.append(field(device.name, tick))
      return {id: device.id, tick}
    })
    const issue = make('p')
    issue.setAttribute('role', 'alert')
    const submit = /** @type {HTMLButtonElement} */ (make('button', '', 'Create Universe'))
    submit.type = 'submit'
    form.append(
      field('Universe name', name),
      machines,
      make('p', '', 'Selected machines share this knowledge. Your existing Universes stay separate.'),
      issue,
      submit,
      button('', 'Cancel', () => asked.close())
    )
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (submit.disabled) return
      const title = universeName(name.value)
      const members = choices.filter(one => one.tick.checked).map(one => one.id)
      issue.textContent = !title
        ? 'Enter a Universe name.'
        : members.length
          ? ''
          : 'Choose at least one paired machine.'
      if (issue.textContent) return
      submit.disabled = true
      const id = crypto.randomUUID()
      try {
        await opened.client.change(root => {
          root.universes ??= []
          root.universes.push({...newUniverse(), id, name: title, members})
        })
      } catch (error) {
        issue.textContent = error.message
        submit.disabled = false
        return
      }
      if (disposed) return
      // Closed while it was written: the list shows it, and nothing is opened over what the person does now.
      if (sheet !== asked) return void refresh().catch(nothing)
      asked.close()
      open({id, origin: 'local', name: title, short: id.slice(0, 8)}, 'edit')
    })
    asked.box.append(form)
    name.focus()
  }

  // ---------------------------------------------------------------- the list
  function showList() {
    at = 'list'
    if (list) {
      land(root)
      mark()
      refresh().catch(nothing)
      if (marked) list.focus(marked)
      return
    }
    begin('list')
    field = searchField({
      label: 'Search Universes',
      search: query => list.search(query),
      show: nothing,
      ...(clock && {clock}),
      document
    })
    top.append(field.element, create)
    foot.append(button('universe-list-deleted', 'Deleted Universes', deleted))
    list = createList(box, {
      label: 'Universes',
      page,
      key: item => item.id,
      row,
      height: ROW_HEIGHT,
      empty: '',
      document
    })
    if (place) list.restore(place).catch(nothing)
  }

  async function page({cursor, query, signal}) {
    let found
    try {
      found = await client.call('knowledge.list', {query: query || null, cursor: cursor ?? null, limit: PAGE}, {signal})
    } catch (error) {
      if (!signal.aborted && !disposed) failed()
      throw error
    }
    if (!signal.aborted && !disposed) {
      if (cursor == null) {
        create.hidden = false
        held.clear()
        linked = found.linked ?? linked
        drawNone(found, query)
      }
      for (const item of found.items) {
        held.set(item.id, item)
        if (item.state === 'open') openOrigins.add(item.origin)
      }
      if (cursor == null && at === 'list' && !root.parentNode) {
        land(root)
        lessons().catch(nothing)
      }
    }
    return {items: found.items, next: found.cursor}
  }

  function failed() {
    const retry = () => list.search(field.value()).catch(nothing)
    if (at !== 'list') return
    if (root.parentNode) {
      none.hidden = false
      none.replaceChildren(make('p', '', 'Universes did not load.'), button('', 'Try again', retry))
    } else
      loading?.fail('Universes did not load.', () => {
        begin('list')
        retry()
      })
  }

  // No Universe: what is the case, and the one way on from it. Today's page of that graph holds the form.
  function drawNone(found, query) {
    none.hidden = found.items.length > 0
    if (found.items.length) return
    if (query) return none.replaceChildren(make('p', '', 'No Universe matches this search.'))
    const [text, word] = EMPTY[linked.state] ?? RECOVER
    const way = button('universe-list-way', word, () =>
      open({id: null, origin: 'linked', name: null, short: ''}, 'view')
    )
    none.replaceChildren(make('p', '', text), way)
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

  // The row of the Universe that was opened last carries the mark, so that the list keeps it mounted.
  function mark() {
    for (const node of /** @type {any[]} */ ([...box.querySelectorAll('.universe-list-row')])) {
      if (node.dataset.universe === marked) node.setAttribute('aria-current', 'true')
      else node.removeAttribute('aria-current')
    }
  }
  function drawButtons() {
    for (const node of /** @type {any[]} */ ([...box.querySelectorAll('button')])) {
      const {action, origin} = node.dataset
      if (action === 'choose') node.hidden = !choosing
      else if (lacks[origin]?.has(action)) node.hidden = true
    }
  }

  function row(item) {
    const node = make('div', 'universe-list-row')
    node.dataset.universe = item.id
    node.dataset.state = item.state
    if (marked === item.id) node.setAttribute('aria-current', 'true')
    const text = make('div', 'universe-list-text')
    const facts = [
      item.place,
      STATES[item.state],
      item.entries == null ? null : count(item.entries, 'entry', 'entries'),
      item.problems ? count(item.problems, 'problem', 'problems') : null
    ]
    text.append(
      make('strong', 'universe-list-name', nameOf(item)),
      make('code', 'universe-list-short', item.short),
      make('small', 'universe-list-place', facts.filter(Boolean).join(' · '))
    )
    const actions = make('div', 'universe-list-actions')
    actions.setAttribute('role', 'group')
    actions.setAttribute('aria-label', 'Actions for ' + titleOf(item))
    const add = (word, action, run) => {
      const one = button('universe-list-' + action, word, run)
      one.setAttribute('aria-label', word + ' · ' + titleOf(item))
      one.dataset.action = action
      one.dataset.origin = item.origin
      one.hidden = action === 'choose' ? !choosing : lacks[item.origin]?.has(action)
      actions.append(one)
    }
    const {can = {}} = item
    if (can.edit) add('Keep the lesson here', 'choose', () => choose(item))
    if (can.view) add('View', 'view', () => open(item, 'view'))
    if (can.edit) add('Edit', 'edit', () => open(item, 'edit'))
    if (item.state === 'locked') add('Unlock', 'unlock', () => open(item, 'view'))
    if (can.remove) add('Delete', 'remove', from => askDelete(item, from))
    if (can.disconnect) add('Disconnect', 'disconnect', from => askDisconnect(item, from))
    node.append(text, actions)
    return node
  }
  // Enter on a row is View, where View can say yes. A button in a row keeps its own keys.
  box.addEventListener('keydown', event => {
    const from = /** @type {HTMLElement} */ (event.target)
    if (event.key !== 'Enter' || !from.classList.contains('luma-row')) return
    const item = held.get(from.dataset.key)
    if (!item?.can?.view) return
    event.preventDefault()
    open(item, 'view')
  })

  // ---------------------------------------------------------------- one graph
  // The only place that asks graphs.open. What the OPENED does not have loses its button.
  async function graph(origin) {
    const opened = await graphs.open(origin)
    if (!is(opened?.client?.removeUniverse) || !is(opened.client.restoreUniverse)) lacks[origin].add('remove')
    if (!is(opened?.runtime?.remove)) lacks[origin].add('disconnect')
    drawButtons()
    // Unlocked here, so that the page draws its canvas at once and no second loading state.
    if (is(opened?.client?.unlocked) && !opened.client.unlocked() && opened.runtime?.unlock) {
      try {
        await opened.client.unlockWithDataKey(opened.runtime.unlock)
      } catch {}
    }
    return opened
  }

  async function open(item, mode, entry = null) {
    const mine = ++turn
    sheet?.close()
    if (list && root.parentNode) place = list.place()
    at = 'graph'
    begin('graph')
    const stage = make('div', 'universe-list-stage')
    let view
    try {
      const [{mountUniverse, tools}, opened] = await Promise.all([pageOf(), graph(item.origin)])
      if (mine !== turn || disposed) return
      view = mountUniverse(stage, {opened, universe: item.id, mode, entry, SHELL, tools, onClose: back})
    } catch {
      if (mine !== turn || disposed) return
      say('The Universe did not open. Try again.')
      showList()
      return
    }
    current = {
      item: {id: item.id, origin: item.origin, name: item.name, short: item.short},
      mode,
      entry,
      view,
      parked: false
    }
    marked = item.id
    land(stage)
    if (parked) {
      view.park()
      current.parked = true
    }
    save()
  }

  // 'Back to Universes' of the mounted page. An editor with unsaved text keeps the page open.
  function back() {
    if (!current || disposed) return
    if (current.view.dirty()) return void SHELL.toast('Save or discard the open entry first.', true)
    current.view.dispose()
    current = null
    turn++
    showList()
    save()
  }

  // ---------------------------------------------------------------- a link
  const rowsFor = async word => {
    const lower = String(word).toLowerCase()
    const got = await client.call('knowledge.list', {query: lower, cursor: null, limit: PAGE})
    const fits = got.items.filter(item => item.id.toLowerCase().startsWith(lower))
    const whole = fits.filter(item => item.id.toLowerCase() === lower)
    return whole.length ? whole : fits
  }
  // A full ID opens its Universe, a short one too where it fits one, and where it fits more the person is asked.
  async function follow(go) {
    const mine = ++turn
    at = 'link'
    begin('list')
    let found = []
    try {
      if (go.universe) found = await rowsFor(go.universe)
      else if (go.entry) {
        const reference = {
          v: 1,
          kind: 'universe-entry',
          workspace: null,
          id: go.entry,
          universe: null,
          revision: null,
          sub: null,
          label: null
        }
        const got = await client.call('references.resolve', {reference})
        const hits = got.item ? [got.item] : (got.candidates ?? [])
        const ids = [...new Set(hits.map(hit => hit.reference?.universe).filter(Boolean))].slice(0, 5)
        for (const id of ids) found.push(...(await rowsFor(id)))
      }
    } catch {}
    if (mine !== turn || disposed) return
    if (found.length === 1) return open(found[0], 'view', go.entry ?? null)
    showList()
    if (!found.length) return say('This Universe is not available here.')
    const asked = ask('Which Universe?', null)
    asked.box.append(make('p', '', 'This link fits more than one Universe.'))
    for (const item of found) {
      const one = button('universe-list-which', titleOf(item), () => {
        asked.close()
        open(item, 'view', go.entry ?? null)
      })
      one.append(make('small', '', item.place))
      asked.box.append(one)
    }
    asked.box.append(button('', 'Cancel', () => asked.close()))
  }

  // ---------------------------------------------------------------- the confirmation
  // The shell's own dialog. One at a time, and the focus goes back to where it was asked from.
  function ask(title, from) {
    sheet?.close()
    const inner = make('div', 'universe-list-sheet')
    inner.append(make('h2', '', title))
    let shut = SHELL.modal(inner)
    const mine = {
      box: inner,
      close() {
        if (!shut) return
        const end = shut
        shut = null
        if (sheet === mine) sheet = null
        end()
        if (from?.isConnected) from.focus()
      }
    }
    sheet = mine
    return mine
  }

  function askDelete(item, from) {
    const asked = ask('Delete “' + titleOf(item) + '”?', from)
    const text = make('p', '', 'Its entries and their originals go with it. Deleted Universes brings it back.')
    const more = make(
      'p',
      '',
      item.origin === 'linked'
        ? 'This is the original: it goes for every device that syncs it. To end syncing here and keep it, use Disconnect.'
        : ''
    )
    const yes = button('universe-list-confirm', 'Delete', async () => {
      yes.disabled = true
      let opened
      try {
        opened = await graph(item.origin)
        if (lacks[item.origin].has('remove')) {
          text.textContent = 'A Universe cannot be deleted from here.'
          more.remove()
          yes.remove()
          return
        }
        await opened.client.removeUniverse(item.id)
      } catch {
        if (disposed) return
        text.textContent = 'The Universe was not deleted. Try again.'
        yes.disabled = false
        return
      }
      if (disposed) return
      /** @type {any} */
      let gone = null
      try {
        const all = (await opened.client.removed()).filter(one => one.id === item.id)
        gone = all.sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null
      } catch {}
      asked.close()
      say(
        'Deleted “' + titleOf(item) + '”. ',
        gone && button('universe-list-restore', 'Restore', () => restore(opened.client, {...gone, name: nameOf(item)}))
      )
      refresh().catch(nothing)
    })
    asked.box.append(
      text,
      more,
      yes,
      button('', 'Cancel', () => asked.close())
    )
  }

  async function restore(graphClient, gone) {
    const name = gone.name || 'Universe'
    try {
      const {id, further} = await graphClient.restoreUniverse(gone.id, gone.at)
      if (disposed) return
      say(
        further
          ? 'Restored “' +
              name +
              '” as a further Universe, ' +
              String(id).slice(0, 8) +
              ': the first Universe has entries of its own, and nothing was replaced.'
          : 'Restored “' + name + '”.'
      )
    } catch {
      if (!disposed) say('“' + name + '” was not restored. Try again.')
    }
    refresh().catch(nothing)
  }

  // What was deleted stands inside the graphs, so they are opened here, on this press alone.
  async function deleted(from) {
    const asked = ask('Deleted Universes', from)
    const lines = make('div', 'universe-list-gone')
    lines.append(make('p', '', 'Looking'))
    asked.box.append(
      lines,
      button('', 'Close', () => asked.close())
    )
    const rows = []
    for (const origin of ['local', 'linked'].filter(one => openOrigins.has(one))) {
      try {
        const opened = await graph(origin)
        if (lacks[origin].has('remove')) continue
        for (const gone of await opened.client.removed()) rows.push({gone, graphClient: opened.client})
      } catch {}
    }
    if (disposed || sheet !== asked) return
    if (!rows.length) return lines.replaceChildren(make('p', '', 'Nothing was deleted.'))
    lines.replaceChildren(
      ...rows.map(({gone, graphClient}) => {
        const line = make(
          'p',
          '',
          (gone.name || 'Universe') + ' · ' + String(gone.id).slice(0, 8) + ' · ' + day(gone.at)
        )
        const again = button('universe-list-restore', 'Restore', () => {
          asked.close()
          restore(graphClient, gone)
        })
        again.setAttribute('aria-label', 'Restore · ' + (gone.name || 'Universe'))
        line.append(again)
        return line
      })
    )
  }

  // Disconnect ends the linked access of this device and deletes nothing: other words and another action.
  function askDisconnect(item, from) {
    const asked = ask('Disconnect “' + titleOf(item) + '”?', from)
    const text = make(
      'p',
      '',
      'This ends syncing of the linked Universes on this device. Nothing is deleted: they stay in the account and on its other devices, and the local Universe is not touched. To use them here again, connect again.'
    )
    const yes = button('universe-list-confirm', 'Disconnect', async () => {
      yes.disabled = true
      try {
        const opened = await graph(item.origin)
        if (lacks[item.origin].has('disconnect')) {
          text.textContent = 'This surface cannot disconnect a linked Universe.'
          yes.remove()
          return
        }
        await opened.runtime.remove()
      } catch {
        if (disposed) return
        text.textContent = 'It was not disconnected. Try again.'
        yes.disabled = false
        return
      }
      if (disposed) return
      asked.close()
      say('Disconnected. The linked Universes stay in the account.')
      refresh().catch(nothing)
    })
    asked.box.append(
      text,
      yes,
      button('', 'Cancel', () => asked.close())
    )
  }

  // ---------------------------------------------------------------- lessons (Contract 5.23)
  async function lessons() {
    let got
    try {
      got = await client.call('knowledge.lessons', {universe: null, cursor: null})
    } catch {
      return
    }
    if (disposed) return
    const shown = (got?.items ?? []).filter(one => one.state === 'pending' || one.state === 'filed')
    learned.hidden = !shown.length
    learned.replaceChildren(...(shown.length ? [make('h2', '', 'Learned by Luma'), ...shown.map(lesson)] : []))
  }

  function lesson(one) {
    const card = make('div', 'universe-list-lesson')
    card.dataset.event = one.event
    const undo = button('universe-list-undo', 'Undo', async () => {
      undo.disabled = true
      try {
        const got = await SHELL.today('universe', {op: 'lesson-undo', event: one.event})
        if (disposed) return
        if (got?.ok === false)
          say(
            got.code === 'edited'
              ? 'A person has edited this entry since, so it stays as it is.'
              : 'This lesson cannot be undone.'
          )
        else say('Undone. This lesson is not filed again.')
      } catch {
        if (!disposed) say('The lesson was not undone. Try again.')
      }
      if (disposed) return
      undo.disabled = false
      lessons().catch(nothing)
      refresh().catch(nothing)
    })
    if (one.state === 'pending') {
      const until = day(one.until)
      card.append(
        make('strong', '', 'A lesson waits for a Universe'),
        make(
          'p',
          'universe-list-reason',
          'More than one Universe could keep it, so Luma asks.' + (until ? ' It waits until ' + until + '.' : '')
        ),
        button('universe-list-pick', 'Choose a Universe', () => {
          choosing = one.event
          drawButtons()
          say(
            'Choose the Universe that keeps this lesson. ',
            button('', 'Cancel', () => {
              choosing = null
              drawButtons()
              say('')
            })
          )
        })
      )
      return card
    }
    // A lesson whose source was deleted is found by no search any more (apply 'mention').
    const facts = [day(one.at), one.apply === 'mention' ? 'The source is gone' : ''].filter(Boolean)
    card.append(
      make('strong', '', one.action === 'Updated' ? 'Updated by Luma' : 'Added by Luma'),
      make('span', 'universe-list-lesson-title', one.title || ''),
      make('p', 'universe-list-reason', facts.join(' · ')),
      undo
    )
    return card
  }

  async function choose(item) {
    const event = choosing
    if (!event) return
    choosing = null
    drawButtons()
    try {
      await SHELL.today('universe', {op: 'lesson-choose', event, universe: item.id})
      if (!disposed) say('The lesson goes to “' + nameOf(item) + '”.')
    } catch {
      if (!disposed) say('The lesson was not kept. Try again.')
    }
    if (!disposed) lessons().catch(nothing)
  }

  // ---------------------------------------------------------------- start
  const view = /** @type {any} */ (document.defaultView)
  view?.addEventListener?.('pagehide', save)
  const before = kept()
  if (before?.place && typeof before.place === 'object') place = before.place
  const reopen = before?.open
  if (seed?.go) follow(seed.go)
  else if (
    reopen &&
    typeof reopen.id === 'string' &&
    ['local', 'linked'].includes(reopen.origin) &&
    ['view', 'edit'].includes(reopen.mode)
  )
    open(reopen, reopen.mode, typeof reopen.entry === 'string' ? reopen.entry : null)
  else showList()

  return {
    update(_state, next) {
      if (disposed) return
      if (next?.graphs) graphs = next.graphs
      const was = parked
      parked = false
      const go = goKey(next?.go)
      if (go && go !== went) {
        if (current?.view.dirty()) return void SHELL.toast('Save or discard the open entry first.', true)
        went = go
        current?.view.dispose()
        current = null
        follow(next.go)
        return
      }
      if (!go) went = null
      if (!was) return
      if (current?.parked) {
        current.parked = false
        current.view.update()
      } else if (!current && list && root.parentNode && place) list.restore(place).catch(nothing)
    },
    park() {
      if (disposed || parked) return
      parked = true
      sheet?.close()
      save()
      // park of the page closes an editor, so one with unsaved text stays as it stands.
      if (current && !current.view.dirty()) {
        current.view.park()
        current.parked = true
      }
    },
    dispose() {
      if (disposed) return
      sheet?.close()
      disposed = true
      turn++
      view?.removeEventListener?.('pagehide', save)
      loading?.cancel()
      current?.view.dispose()
      field?.dispose()
      list?.dispose()
      host.replaceChildren()
    }
  }
}
