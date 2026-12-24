// @ts-check
// The page of Universes (Contract 5.21, THE PAGE). It opens on the map of the Universe that was used last. The
// entry knowledge.list, which opens no graph, names what the strip above the map offers, and today's page draws the
// chosen one (mountUniverse of web/universe-page.js).
import {loadingShell} from './loading-shell.js'

const PAGE = 50
const STATES = {locked: 'Locked', paused: 'Sync paused', expired: 'Access ended', offline: 'Not reachable'}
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

  const root = make('div', 'universe-list')
  const note = make('p', 'universe-list-note')
  note.setAttribute('role', 'status')
  const holder = make('div', 'universe-list-holder')
  root.append(note, holder)
  // The strip of Universes and what stands under the map: the page of one graph puts both in their places.
  const picker = make('div', 'universe-origins')
  picker.setAttribute('role', 'group')
  picker.setAttribute('aria-label', 'Active Universe')
  picker.hidden = true
  const below = make('div', 'universe-list-below')
  const learned = make('section', 'universe-list-lessons')
  learned.setAttribute('aria-label', 'Learned by Luma')
  learned.hidden = true
  const foot = make('div', 'universe-list-foot')
  foot.append(button('universe-list-deleted', 'Deleted Universes', from => deleted(from)))
  below.append(learned, foot)

  let graphs = seed?.graphs,
    went = goKey(seed?.go),
    disposed = false,
    parked = false,
    turn = 0
  /** @type {any[]} the Universes that the strip offers */
  let items = []
  /** @type {any} */
  let loading = null
  /** @type {any} the open graph: {item, entry, view, parked} */
  let current = null
  /** @type {any} the dialog that is open: {close()} */
  let sheet = null
  // What the OPENED of an origin turned out not to have: it is not offered.
  const lacks = {local: new Set(), linked: new Set()}
  const openOrigins = new Set()
  /** @type {any} the graph that waits for its computer: {item, entry} */
  let waiting = null,
    asking = false

  const say = (text, ...more) => note.replaceChildren(text, ...more.filter(Boolean))

  // ---------------------------------------------------------------- loading
  function begin() {
    root.remove()
    loading = loadingShell(host, {label: 'Loading Universe', document})
  }
  // The content takes the place of the skeleton in one step.
  function land() {
    loading?.cancel()
    loading = null
    if (root.parentNode !== host) host.replaceChildren(root)
  }

  function save() {
    if (disposed || !current) return
    try {
      storage?.setItem(storageKey, JSON.stringify({open: {...current.item, entry: current.entry}}))
    } catch {}
  }
  function kept() {
    try {
      return JSON.parse(storage?.getItem(storageKey) ?? 'null')?.open ?? null
    } catch {
      return null
    }
  }

  // ---------------------------------------------------------------- what there is to choose
  async function fetchItems() {
    const found = []
    let cursor = null
    do {
      const got = await client.call('knowledge.list', {query: null, cursor, limit: PAGE})
      found.push(...got.items)
      cursor = got.cursor
    } while (cursor && found.length < 500 && !disposed)
    for (const item of found) if (item.state === 'open') openOrigins.add(item.origin)
    items = found
    // The own Universe of this computer is there from the start, listed or not: opening its graph makes it, as
    // today, and writes into nothing that a person has.
    if (!items.some(one => one.origin === 'local')) {
      try {
        const opened = await graph('local')
        if (opened.client && opened.client.unlocked?.() !== false) {
          openOrigins.add('local')
          items = [
            {id: null, origin: 'local', name: null, short: '', state: 'open', can: {view: true, edit: true}},
            ...items
          ]
        }
      } catch {}
    }
    drawStrip()
  }

  // What was chosen, after something was made, removed or restored.
  async function reload() {
    await fetchItems()
    if (disposed || parked) return
    const same = current && items.find(one => one.id === current.item.id && one.origin === current.item.origin)
    if (same) {
      current.item = same
      drawStrip()
      return
    }
    current?.view.dispose()
    current = null
    await open(first())
  }

  // The one that was used last, else the first of this computer. With none at all the linked page says why.
  function first(used = kept()) {
    return (
      (used && items.find(one => one.id === used.id && one.origin === used.origin)) ||
      items.find(one => one.origin === 'local') ||
      items[0] || {id: null, origin: 'linked', name: null, short: '', state: 'none'}
    )
  }

  const isCurrent = item => !!current && current.item.id === item.id && current.item.origin === item.origin
  function drawStrip() {
    picker.hidden = items.length < 2
    picker.replaceChildren(
      ...items.map(item => {
        const one = button('universe-list-choice', '', () => {
          if (!isCurrent(item)) open(item)
        })
        one.setAttribute('aria-pressed', String(isCurrent(item)))
        const sun = make('span', 'universe-sun')
        sun.setAttribute('aria-hidden', 'true')
        const facts = [
          item.short,
          STATES[item.state],
          item.problems ? count(item.problems, 'problem', 'problems') : null
        ]
        one.append(sun, make('strong', '', nameOf(item)), make('small', '', facts.filter(Boolean).join(' · ')))
        return one
      })
    )
  }

  // ---------------------------------------------------------------- a new Universe of the local graph
  async function newOne(from) {
    const mine = turn
    if (from) from.disabled = true
    let opened, client
    try {
      ;[opened, client] = await Promise.all([graph('local'), import('./universe-client.js')])
      if (!opened.client?.unlocked()) throw Error('locked')
    } catch {
      if (!disposed) say('The local Universe is not reachable.')
      return
    } finally {
      if (from) from.disabled = false
    }
    if (disposed || parked || mine !== turn) return
    newForm(opened, client, from)
  }

  // The fields and the write of a new Universe.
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
    submit.className = 'universe-list-primary'
    form.append(
      field('Universe name', name),
      machines,
      make('p', '', 'Selected machines share this knowledge. Your existing Universes stay separate.'),
      issue,
      actionsOf(
        button('', 'Cancel', () => asked.close()),
        submit
      )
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
      if (sheet !== asked) return void reload().catch(nothing)
      asked.close()
      await fetchItems().catch(nothing)
      const made = items.find(one => one.id === id)
      open(made ?? {id, origin: 'local', name: title, short: id.slice(0, 8), state: 'open', can: {edit: true}})
    })
    asked.box.append(form)
    name.focus()
  }

  // ---------------------------------------------------------------- one graph
  // The only place that asks graphs.open. What the OPENED does not have loses its button.
  async function graph(origin) {
    const opened = await graphs.open(origin)
    if (!is(opened?.client?.removeUniverse) || !is(opened.client.restoreUniverse)) lacks[origin].add('remove')
    if (!is(opened?.runtime?.remove)) lacks[origin].add('disconnect')
    // Unlocked here, so that the page draws its canvas at once and no second loading state.
    if (is(opened?.client?.unlocked) && !opened.client.unlocked() && opened.runtime?.unlock) {
      try {
        await opened.client.unlockWithDataKey(opened.runtime.unlock)
      } catch {}
    }
    return opened
  }

  async function open(item, entry = null) {
    if (current?.view.dirty()) return void SHELL.toast('Save or discard the open entry first.', true)
    const mine = ++turn
    sheet?.close()
    const stage = make('div', 'universe-list-stage')
    let mounted, opened
    try {
      ;[mounted, opened] = await Promise.all([pageOf(), graph(item.origin)])
      if (mine !== turn || disposed) return
      if (!opened.client) return await away(item, entry, mine)
      if (waiting) say('')
      waiting = null
      const before = current
      before?.view.dispose()
      current = {item, entry, view: null, parked: false}
      drawStrip()
      const can = item.can ?? {}
      current.view = mounted.mountUniverse(stage, {
        opened,
        universe: item.id,
        // A graph that cannot be written now is shown and not changed.
        mode: ['open', 'locked'].includes(item.state ?? 'open') ? 'edit' : 'view',
        entry,
        SHELL,
        tools: mounted.tools,
        picker,
        below,
        onCreate: from => newOne(from),
        onDraw: named,
        onDelete: item.id && can.remove && !lacks[item.origin].has('remove') ? from => askDelete(item, from) : null,
        onDisconnect: can.disconnect && !lacks[item.origin].has('disconnect') ? from => askDisconnect(item, from) : null
      })
    } catch {
      if (mine !== turn || disposed) return
      current = null
      say('The Universe did not open. Try again.')
      land()
      return
    }
    holder.replaceChildren(stage)
    land()
    if (parked) {
      current.view.park()
      current.parked = true
    }
    save()
  }

  // The computer gave no graph: it is asleep or offline, or its key does not open. A linked one is still offered.
  async function away(item, entry, mine) {
    const other = item.origin === 'local' ? await graph('linked').catch(() => null) : null
    const linked =
      other?.client &&
      (other.client.unlocked?.() ||
        (await other.client.status?.().then(
          found => found.exists,
          () => false
        )))
    if (mine !== turn || disposed) return
    current?.view.dispose()
    current = null
    waiting = {item, entry}
    holder.replaceChildren()
    drawStrip()
    say(
      'Luma cannot open the Universe on your computer right now. Check that the computer is awake and online. ',
      button('', 'Try again', () => open(item, entry)),
      linked
        ? button('', 'Open linked workspace Universe', () =>
            open({id: null, origin: 'linked', name: null, short: '', state: 'open'})
          )
        : null
    )
    land()
  }

  // The map comes by itself when the computer answers again.
  async function comeBack() {
    if (asking || !waiting) return
    asking = true
    const {item, entry} = waiting
    const opened = await graph(item.origin).catch(() => null)
    if (opened?.client && waiting && !disposed) {
      await fetchItems().catch(nothing)
      await open(items.find(one => one.id === item.id && one.origin === item.origin) ?? first(), entry)
    }
    asking = false
  }

  // A new name of the drawn graph stands in the strip at once.
  function named(graphDrawn) {
    if (!current || !graphDrawn.name || graphDrawn.name === current.item.name) return
    current.item.name = graphDrawn.name
    drawStrip()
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
    if (!current) begin()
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
    await fetchItems().catch(nothing)
    if (disposed) return
    if (found.length === 1) return open(found[0], go.entry ?? null)
    if (!current) await open(first())
    if (!found.length) return say('This Universe is not available here.')
    const asked = ask('Which Universe?', null)
    asked.box.append(make('p', '', 'This link fits more than one Universe.'))
    for (const item of found) {
      const one = button('universe-list-which', titleOf(item), () => {
        asked.close()
        open(item, go.entry ?? null)
      })
      one.append(make('small', '', item.place))
      asked.box.append(one)
    }
    asked.box.append(button('', 'Cancel', () => asked.close()))
  }

  // ---------------------------------------------------------------- the confirmation
  // The shell's own dialog. One at a time, and the focus goes back to where it was asked from.
  /** @param {...HTMLElement} buttons */
  const actionsOf = (...buttons) => {
    const row = make('div', 'universe-list-end')
    row.append(...buttons)
    return row
  }
  function ask(title, from) {
    sheet?.close()
    const inner = make('div', 'universe-list-sheet')
    inner.append(make('h2', '', title))
    let shut = SHELL.modal(inner)
    const head = inner.closest?.('dialog')?.querySelector?.('.luma-modal-head h2')
    if (head) {
      head.textContent = title
      inner.classList.add('universe-list-titled')
    }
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
      reload().catch(nothing)
    })
    asked.box.append(
      text,
      more,
      actionsOf(
        yes,
        button('', 'Cancel', () => asked.close())
      )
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
    reload().catch(nothing)
  }

  // What was deleted stands inside the graphs, so they are opened here, on this press alone.
  async function deleted(from) {
    const asked = ask('Deleted Universes', from)
    const lines = make('div', 'universe-list-gone')
    lines.append(make('p', '', 'Looking'))
    asked.box.append(lines, actionsOf(button('', 'Close', () => asked.close())))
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
      reload().catch(nothing)
    })
    asked.box.append(
      text,
      actionsOf(
        yes,
        button('', 'Cancel', () => asked.close())
      )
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
      reload().catch(nothing)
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
        button('universe-list-pick', 'Choose a Universe', from => choose(one.event, from))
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

  // A lesson that waits: the person names the Universe that keeps it.
  function choose(event, from) {
    const asked = ask('Which Universe?', from)
    for (const item of items.filter(one => one.id && one.can?.edit))
      asked.box.append(
        button('universe-list-which', titleOf(item), async () => {
          asked.close()
          try {
            await SHELL.today('universe', {op: 'lesson-choose', event, universe: item.id})
            if (!disposed) say('The lesson goes to “' + nameOf(item) + '”.')
          } catch {
            if (!disposed) say('The lesson was not kept. Try again.')
          }
          if (!disposed) lessons().catch(nothing)
        })
      )
    asked.box.append(actionsOf(button('', 'Cancel', () => asked.close())))
  }

  // ---------------------------------------------------------------- start
  async function start() {
    begin()
    try {
      await fetchItems()
    } catch {
      // A computer that does not answer lists nothing: its graph says so, and offers the linked one.
      const own = await graph('local').catch(() => null)
      if (disposed) return
      if (own && !own.client) return open({id: null, origin: 'local', name: null, short: '', state: 'open'})
      loading?.fail('Universes did not load.', () => start())
      return
    }
    if (disposed) return
    await open(first())
    lessons().catch(nothing)
  }
  const view = /** @type {any} */ (document.defaultView)
  view?.addEventListener?.('pagehide', save)
  if (seed?.go) follow(seed.go).then(() => lessons().catch(nothing))
  else start()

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
        follow(next.go)
        return
      }
      if (!go) went = null
      comeBack().catch(nothing)
      if (!was) return
      if (current?.parked) {
        current.parked = false
        current.view.update()
      }
      fetchItems().catch(nothing)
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
      host.replaceChildren()
    }
  }
}
