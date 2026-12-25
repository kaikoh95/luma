// @ts-check
// The page of Universes (Contract 5.21, THE PAGE). It opens on the map of the Universe that the window works in
// (SHELL.universe). The entry knowledge.list, which opens no graph, says which there are and what each holds, and
// today's page draws one (mountUniverse of web/universe-page.js).
import {loadingShell, sheets} from './loading-shell.js'

const PAGE = 50
const count = (n, one, many) => n + ' ' + (n === 1 ? one : many)
const nothing = () => {}
const is = value => typeof value === 'function'

// The whole address stays one string (Contract 5.2).
export const styles = ['/universe-list.css']

// Today's page of one graph, with the new map and the new dialogs as its tools (Contract 5.21).
async function graphPage(document) {
  const [page, map, dialog] = await Promise.all([
    import('./universe-page.js'),
    import('./universe-map.js'),
    import('./universe-dialog.js')
  ])
  await sheets(document, [...page.styles, ...map.styles])
  return {
    mountUniverse: page.mountUniverse,
    tools: {map: map.createUniverseMap, dialogs: dialog.createUniverseDialogs}
  }
}

/**
 * @param {HTMLElement} host
 * @param {any} SHELL of Contract 5.2
 * @param {{go: {universe: string|null, entry: string|null}|null, graphs: {open(origin: string): Promise<any>}}} seed
 * @param {any} [parts] for a test: clock, document and page() -> Promise<{mountUniverse, tools}>
 */
export function mount(host, SHELL, seed, parts = {}) {
  const document = parts.document ?? globalThis.document
  const pageOf = parts.page ?? (() => graphPage(document))
  const client = SHELL.engine
  void sheets(document, styles)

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
  const nameOf = item => item.name || (item.origin === 'local' ? 'Personal' : 'Linked Universe')
  // The short ID tells two Universes of one name apart, and stands nowhere else.
  const twin = (name, among) => among.filter(other => nameOf(other) === name).length > 1
  const titleOf = item => nameOf(item) + (twin(nameOf(item), items) ? ' · ' + item.short : '')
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
  // What stands under the map: the page of one graph puts it in its place.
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
  /** @type {any[]} the Universes that there are */
  let items = []
  // false for a computer of before, which does not say which Universe is the first: nothing names one to it.
  let workspaces = true
  /** @type {Record<string, any>} what each deleted Universe still holds, by its ID */
  let putAway = {}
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
    loading = loadingShell(host, {label: 'Loading Universe', kind: 'map', document})
  }
  // The content takes the place of the skeleton in one step.
  function land() {
    loading?.cancel()
    loading = null
    if (root.parentNode !== host) host.replaceChildren(root)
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
    // What names a Universe that is deleted is no Universe to open.
    items = found.filter(one => one.state !== 'away')
    workspaces = !items.length || items.some(one => typeof one.first === 'boolean')
    putAway = found.find(one => one.state === 'away')?.of ?? {}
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
  }

  // What was chosen, after something was made, removed or restored.
  async function reload() {
    await SHELL.universe?.refresh?.()
    await fetchItems()
    if (disposed || parked) return
    const same = current && items.find(one => one.id === current.item.id && one.origin === current.item.origin)
    if (same) {
      current.item = same
      return
    }
    // What is being written stays, also where its Universe is deleted.
    if (current?.view.dirty()) return
    current?.view.dispose()
    current = null
    await open(first())
  }

  // The one that the window works in, else the default one of this computer. With none at all the linked page says why.
  function first() {
    const chosen = SHELL.universe?.id()
    return (
      (chosen && items.find(one => one.id === chosen)) ||
      items.find(one => one.default) ||
      items.find(one => one.origin === 'local') ||
      items[0] || {id: null, origin: 'linked', name: null, short: '', state: 'none'}
    )
  }

  // ---------------------------------------------------------------- a new Universe of the local graph
  async function newOne(from) {
    const mine = turn
    if (from) from.disabled = true
    let asked = null
    try {
      const [opened, {openNewUniverse}] = await Promise.all([graph('local'), import('./universe-new.js')])
      if (disposed) return
      sheet?.close()
      asked = await openNewUniverse({
        document,
        opened,
        from,
        still: () => !disposed && !parked && mine === turn,
        closed: () => {
          if (sheet === asked) sheet = null
        },
        made: async (id, shown, one) => {
          if (disposed) return
          // It is the one that the window works in from now on, once the hub lists it.
          await SHELL.universe?.enter?.(one ?? {id})
          if (disposed) return
          // Closed while it was written: the list shows it, and nothing is opened over what the person does now.
          if (!shown) return void reload().catch(nothing)
          await fetchItems().catch(nothing)
          const made = items.find(one => one.id === id)
          open(made ?? {id, origin: 'local', name: null, short: id.slice(0, 8), state: 'open', can: {edit: true}})
        }
      })
      if (asked) sheet = asked
    } catch {
      if (!disposed) say('The local Universe is not reachable.')
    } finally {
      if (from) from.disabled = false
    }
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
      const can = item.can ?? {}
      current.view = mounted.mountUniverse(stage, {
        opened,
        universe: item.id,
        workspaces,
        // A graph that cannot be written now is shown and not changed.
        mode: ['open', 'locked'].includes(item.state ?? 'open') ? 'edit' : 'view',
        entry,
        SHELL,
        tools: mounted.tools,
        below,
        onCreate: from => newOne(from),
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
    // The lessons of another Universe do not stay while this one's are read.
    learned.hidden = true
    learned.replaceChildren()
    lessons().catch(nothing)
    if (parked) {
      current.view.park()
      current.parked = true
    }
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
    asked.body.append(make('p', '', 'This link fits more than one Universe.'))
    for (const item of found) {
      const one = act('universe-list-which', titleOf(item), () => {
        asked.close()
        open(item, go.entry ?? null)
      })
      one.append(make('small', '', item.place))
      asked.body.append(one)
    }
    asked.footer.append(act('', 'Cancel', () => asked.close()))
  }

  // ---------------------------------------------------------------- the sheets
  // One at a time, and the focus goes back to where it was asked from.
  function ask(title, from, form = false) {
    sheet?.close()
    const mine = /** @type {any} */ (window).LumaModal.open({
      title,
      from: from ?? undefined,
      form,
      closed: () => {
        if (sheet === mine) sheet = null
      }
    })
    mine.dialog.classList.add('universe-list-sheet')
    return (sheet = mine)
  }
  const act = (kind, text, run) => button(('luma-modal-action ' + kind).trim(), text, run)

  // A question that ends linked access or a whole Universe. what may not be offered any more: the word of that
  // stands, and the action goes. A failure stays in the question.
  function question({title, intro, action, from, more = '', lacking, failed, origin, lacks: what, run}) {
    sheet?.close()
    return /** @type {any} */ (window).LumaModal.confirm({
      title,
      intro,
      action,
      from: from ?? undefined,
      danger: true,
      fill: asked => {
        sheet = asked
        asked.dialog.classList.add('universe-list-sheet')
        if (more) asked.body.append(make('p', '', more))
      },
      run: async asked => {
        let missing = false
        try {
          const opened = await graph(origin)
          missing = lacks[origin].has(what)
          if (!missing) await run(opened)
        } catch {
          throw Error(failed)
        }
        if (!missing) return
        asked.body.replaceChildren()
        asked.footer.querySelector('.danger')?.remove()
        throw Error(lacking)
      }
    })
  }

  // What a Universe holds, in the words of the question and of the deleted list. null: it holds nothing.
  const KINDS = [
    ['notes', 'note', 'notes'],
    ['chats', 'chat', 'chats'],
    ['goals', 'goal', 'goals'],
    ['schedules', 'schedule', 'schedules'],
    ['workflows', 'workflow', 'workflows'],
    ['entries', 'entry', 'entries']
  ]
  function holding(holds, entries) {
    const all = {...holds, entries}
    const said = KINDS.filter(([key]) => all[key]).map(([key, one, many]) => count(all[key], one, many))
    if (!said.length) return null
    return said.length === 1 ? said[0] : said.slice(0, -1).join(', ') + ' and ' + said.at(-1)
  }
  function intro(item) {
    const said = holding(item.holds, item.entries)
    if (!said) return nameOf(item) + ' holds nothing. You can restore it under Deleted Universes.'
    const stops = item.holds?.schedules
    return (
      titleOf(item) +
      ' holds ' +
      said +
      '. They are put away with it.' +
      (stops ? (stops === 1 ? ' Its schedule stops.' : ' Its schedules stop.') : '') +
      ' You can restore everything under Deleted Universes.'
    )
  }

  // While something runs or waits for an answer in it, it is not deleted.
  function busy(item, from) {
    const asked = ask('“' + titleOf(item) + '” is busy', from)
    asked.body.append(make('p', '', 'Something is running there. Delete it when that has ended.'))
    asked.footer.append(act('', 'Close', () => asked.close()))
    if (item.now.chat && SHELL.go)
      asked.footer.append(
        act('primary', 'Open', () => {
          asked.close()
          SHELL.go('chat', item.now.chat)
        })
      )
  }

  async function askDelete(shown, from) {
    // Counted now, not when the map was drawn.
    await fetchItems().catch(nothing)
    if (disposed) return
    const item = items.find(one => one.id === shown.id && one.origin === shown.origin) ?? shown
    if (item.now?.running || item.now?.waiting) return busy(item, from)
    const title = titleOf(item)
    let opened
    const done = await question({
      title: 'Delete “' + title + '”?',
      intro: intro(item),
      more:
        item.origin === 'linked'
          ? 'This is the original: it goes for every device that syncs it. To end syncing here and keep it, use Disconnect.'
          : '',
      action: 'Delete',
      from,
      origin: item.origin,
      lacks: 'remove',
      lacking: 'A Universe cannot be deleted from here.',
      failed: 'The Universe was not deleted. Try again.',
      run: found => (opened = found).client.removeUniverse(item.id)
    })
    if (!done || disposed) return
    /** @type {any} */
    let gone = null
    try {
      const all = (await opened.client.removed()).filter(one => one.id === item.id)
      gone = all.sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null
    } catch {}
    say(
      'Deleted “' + title + '”. ',
      gone && button('universe-list-restore', 'Restore', () => restore(opened.client, {...gone, name: nameOf(item)}))
    )
    reload().catch(nothing)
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
    asked.body.append(lines)
    asked.footer.append(act('', 'Close', () => asked.close()))
    const rows = []
    for (const origin of ['local', 'linked'].filter(one => openOrigins.has(one))) {
      try {
        const opened = await graph(origin)
        if (lacks[origin].has('remove')) continue
        for (const gone of await opened.client.removed()) rows.push({gone, graphClient: opened.client})
      } catch {}
    }
    await fetchItems().catch(nothing)
    if (disposed || sheet !== asked) return
    if (!rows.length) return lines.replaceChildren(make('p', '', 'Nothing was deleted.'))
    const named = one => one.name || 'Universe'
    const taken = [...items.map(nameOf), ...rows.map(row => named(row.gone))]
    lines.replaceChildren(
      ...rows.map(({gone, graphClient}) => {
        const title =
          named(gone) +
          (taken.filter(name => name === named(gone)).length > 1 ? ' · ' + String(gone.id).slice(0, 8) : '')
        const line = make('p', '', title + ' · ' + day(gone.at))
        const held = holding(putAway[gone.id], gone.entries)
        if (held) line.append(make('small', '', held))
        const again = act('universe-list-restore', 'Restore', () => {
          asked.close()
          restore(graphClient, gone)
        })
        again.setAttribute('aria-label', 'Restore · ' + title)
        line.append(again)
        return line
      })
    )
  }

  // Disconnect ends the linked access of this device and deletes nothing: other words and another action.
  async function askDisconnect(item, from) {
    const done = await question({
      title: 'Disconnect “' + titleOf(item) + '”?',
      intro:
        'This ends syncing of the linked Universes on this device. Nothing is deleted: they stay in the account and on its other devices, and the local Universe is not touched. To use them here again, connect again.',
      action: 'Disconnect',
      from,
      origin: item.origin,
      lacks: 'disconnect',
      lacking: 'This surface cannot disconnect a linked Universe.',
      failed: 'It was not disconnected. Try again.',
      run: opened => opened.runtime.remove()
    })
    if (!done || disposed) return
    say('Disconnected. The linked Universes stay in the account.')
    reload().catch(nothing)
  }

  // ---------------------------------------------------------------- lessons (Contract 5.23)
  async function lessons() {
    const universe = current?.item.id ?? null
    let got
    try {
      got = await client.call('knowledge.lessons', {...(workspaces && {universe}), cursor: null})
    } catch {
      return
    }
    // Those of the Universe on the page alone.
    if (disposed || universe !== (current?.item.id ?? null)) return
    const shown = (got?.items ?? []).filter(one => one.state === 'filed')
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
    // A lesson whose source was deleted is found by no search any more.
    const facts = [day(one.at), one.code === 'source_gone' ? 'The source is gone' : ''].filter(Boolean)
    card.append(
      make('strong', '', one.action === 'Updated' ? 'Updated by Luma' : 'Added by Luma'),
      make('span', 'universe-list-lesson-title', one.title || ''),
      make('p', 'universe-list-reason', facts.join(' · ')),
      undo
    )
    // The chat that it was learned in.
    if (one.chat && SHELL.go) card.append(button('universe-list-undo', 'Open chat', () => SHELL.go('chat', one.chat)))
    return card
  }

  // ---------------------------------------------------------------- start
  async function start() {
    begin()
    try {
      if (SHELL.universe && SHELL.universe.id() === null) await SHELL.universe.refresh?.()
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
  }
  if (seed?.go) follow(seed.go)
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
      loading?.cancel()
      current?.view.dispose()
      host.replaceChildren()
    }
  }
}
