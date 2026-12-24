// @ts-check
// The page of notes of v1, one for the app and the portal (Contract 5.11, 6; Contract 5.2). It opens the copy of this
// device, shows the list or the note that the route names under one loading state, hands the editor of today the
// store of the copy, and calls sync.
import {pageClock} from './engine-client.js'
import {loadingShell} from './loading-shell.js'
import {indexBlocks} from './note-blocks.js'
import {openNotes} from './note-link.js'
import {noteList} from './note-list.js'
import {createNoteStore} from './note-store.js'

const SYNC_MS = 5000,
  SLOW_MS = 15000
// The cards of the list and the blocks of a note that a skeleton draws at most.
const CARDS = 6,
  BLOCKS = 12,
  CARD_PX = 96

const NOTE = /^(?:new|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i

// The editor and what it needs are loaded when a note opens. The addresses are cast, because those files are
// checked by no type check and this one is.
const load = name => import(/** @type {string} */ (name))
const editorParts = async () => {
  const [editor, takes, player, recorder, references] = await Promise.all([
    load('./note-editor.js'),
    load('./take-journal.js'),
    load('./media-player.js'),
    load('./note-recorder.js'),
    load('./references.js')
  ])
  return {
    notePage: editor.notePage,
    createTakeJournal: takes.createTakeJournal,
    createTakeFlow: takes.createTakeFlow,
    createPlayer: player.createPlayer,
    dropTakeNote: recorder.dropTakeNote,
    referenceSource: references.referenceSource,
    noteName: references.noteName
  }
}

function style(document) {
  if (document.querySelector('link[href="/note-page.css"]')) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/note-page.css'
  document.head.append(link)
}

// Today's routes of a note (web/note-editor.js, noteRoute): the page reads them before the editor is loaded.
function routeOf(portal, view) {
  const base = portal ? '/workspace/notes' : '/notes'
  const legacy = portal ? '#organizer/note/' : '#note/'
  const read = () => {
    const {hash = '', pathname = ''} = view.location ?? {}
    const id = hash.startsWith(legacy)
      ? hash.slice(legacy.length)
      : pathname.startsWith(base + '/')
        ? pathname.slice(base.length + 1)
        : ''
    return NOTE.test(id) ? id : ''
  }
  return {
    read,
    list() {
      if (read()) view.history.replaceState(null, '', base)
    }
  }
}

/**
 * MOUNT of Contract 5.2. parts is for a test: the files that the page loads, its clock, document and window.
 * @param {HTMLElement} host
 * @param {any} shell
 * @param {any} [seed]
 * @param {any} [parts]
 */
export function mount(host, shell, seed, parts = {}) {
  const clock = parts.clock ?? pageClock,
    document = parts.document ?? globalThis.document,
    view = parts.window ?? globalThis,
    open = parts.openNotes ?? openNotes,
    makeStore = parts.createNoteStore ?? createNoteStore,
    makeList = parts.noteList ?? noteList,
    editor = parts.editor ?? editorParts
  style(document)
  const scope = shell.scope(),
    portal = shell.surface === 'portal',
    route = routeOf(portal, view),
    ending = new AbortController()

  /** @returns {HTMLElement} */
  const make = (tag, name = '', text = '') => {
    const node = document.createElement(tag)
    if (name) node.className = name
    if (text) node.textContent = text
    return node
  }
  const root = make('div', 'note-page-root'),
    listBox = make('div', 'note-page-list'),
    noteBox = make('div', 'note-page-note'),
    listHost = make('div', 'note-page-rows'),
    head = make('header', 'note-page-head')
  const create = /** @type {HTMLButtonElement} */ (make('button', 'primary', 'New note'))
  create.type = 'button'
  create.addEventListener('click', () => openNote('new'))
  head.append(make('h1', '', 'Notes'), create)
  // The list fills what the page leaves it: set here, so that it holds before the style has loaded.
  Object.assign(root.style, {display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0'})
  Object.assign(listBox.style, {display: 'flex', flexDirection: 'column', flex: '1 1 0', minHeight: '0'})
  Object.assign(listHost.style, {flex: '1 1 0', minHeight: '0'})
  listBox.append(head, listHost)
  root.append(listBox, noteBox)
  listBox.hidden = noteBox.hidden = true

  let disposed = false,
    shown = true,
    signedOut = false
  // What the page shows or loads ('list', an ID or 'new'), the route that was followed last, and the count that
  // ends an older load.
  let at = /** @type {string|null} */ (null),
    last = /** @type {string|null} */ (null),
    turns = 0
  let reads = /** @type {AbortController|null} */ (null),
    loading = /** @type {any} */ (null)
  let opening = /** @type {Promise<void>|null} */ (null),
    opened = /** @type {any} */ (null),
    store = /** @type {any} */ (null),
    unhear = /** @type {(() => void)|null} */ (null)
  let list = /** @type {any} */ (null),
    place = /** @type {any} */ (null),
    handle = /** @type {any} */ (null),
    takes = /** @type {any} */ (null),
    returning = /** @type {any} */ (null)
  // The editors that went on with a recording while another note opened.
  const background = new Set()

  const over = () => disposed || shell.scope() !== scope
  const closed = () => Object.assign(Error('closed'), {code: 'closed'})

  // ---------------------------------------------------------------- the door
  // An answer to slow down holds every sync back for 15 s.
  let slowUntil = 0
  const client = {
    async call(entry, input, options) {
      const engine = shell.engine
      if (over() || !engine) throw closed()
      try {
        return await engine.call(entry, input, options)
      } catch (error) {
        if (error?.status === 429) slowUntil = clock.now() + SLOW_MS
        throw error
      }
    }
  }
  // A refusal of the door is an answer. No answer, and an answer to slow down, are thrown.
  async function door(entry, input, long) {
    try {
      return await client.call(entry, {device: opened.device, ...input}, {once: true, ...(long && {long})})
    } catch (error) {
      if (error.code && error.code !== 'unreachable' && error.code !== 'closed' && error.status !== 429)
        return {ok: false, code: error.code}
      throw error
    }
  }

  // ---------------------------------------------------------------- sync (Contract 5.11, 6, SYNC)
  let syncing = /** @type {Promise<void>|null} */ (null),
    again = false
  function sync() {
    if (over() || signedOut || !opened || document.hidden || clock.now() < slowUntil) return Promise.resolve()
    if (syncing) {
      again = true
      return syncing
    }
    syncing = (async () => {
      try {
        do {
          again = false
          await opened.replica.sync()
          if (over()) return
          // The copy of this device was cleared: an empty list would say that there are no notes.
          if (opened.signedOut()) return signIn()
        } while (again && !document.hidden && clock.now() >= slowUntil)
      } catch {
        // No answer leaves everything where it was, and the next sync takes it up.
      } finally {
        syncing = null
      }
    })()
    return syncing
  }
  // Every 5 s while the page is shown and visible, and 15 s after an answer to slow down.
  let ticking = false
  async function tick() {
    if (ticking) return
    ticking = true
    while (!disposed && shown && !signedOut) {
      await clock.sleep(Math.max(SYNC_MS, slowUntil - clock.now()), ending.signal)
      if (disposed || !shown) break
      await sync()
    }
    ticking = false
  }
  const woke = () => void sync()
  view.addEventListener?.('focus', woke)
  view.addEventListener?.('online', woke)

  // The copy of this device and its store, once for a page.
  function ready() {
    opening ??= (async () => {
      const found = await open({shell, client, clock})
      if (over()) {
        found.dispose()
        throw closed()
      }
      opened = found
      store = makeStore({shell, scope, device: found.device, replica: found.replica, client, clock})
      // After each edit. What a sync itself tells has no ID.
      unhear = store.on(event => {
        if (event?.id !== undefined) void sync()
      })
      void sync()
      void tick()
    })()
    opening.catch(() => {
      if (!opened) opening = null
    })
    return opening
  }

  // ---------------------------------------------------------------- one loading state (Contract 5.2)
  const bar = (name, height) => {
    const node = make('div', 'loading-row ' + name)
    Object.assign(node.style, {
      minHeight: height,
      margin: '0.5rem 0',
      borderRadius: '0.5rem',
      background: 'currentColor',
      opacity: '0.08'
    })
    return node
  }
  // The skeleton has the form of what comes: the search field, the filters and cards, or the header and the blocks
  // of that note. Its element and its box stay, so nothing around it moves.
  function shape(box, kind, note) {
    const skeleton = [...box.childNodes].find(node => node.className?.split(' ').includes('loading-shell'))
    if (!skeleton) return
    skeleton.className = 'loading-shell note-page-loading note-page-loading-' + kind
    if (kind === 'list') {
      const cards = Array.from({length: CARDS}, () => bar('np-card', CARD_PX + 'px'))
      return skeleton.replaceChildren(bar('np-search', '2.5rem'), bar('np-filters', '2rem'), ...cards)
    }
    const blocks = note
      ? indexBlocks(note.text.slice(0, 64000), {newId: () => '', revision: 0}).blocks.slice(0, BLOCKS)
      : [{lines: 2}, {lines: 5}, {lines: 3}]
    skeleton.replaceChildren(
      bar('np-header', '3rem'),
      ...blocks.map(block => bar('np-block', Math.min(Math.max(block.lines, 1), 12) * 1.5 + 'rem'))
    )
  }
  // The first load stands in the host, where the shell's own loading state is taken over, and a later one in its box.
  function begin(kind) {
    loading?.cancel()
    const box = root.parentNode ? (kind === 'list' ? listBox : noteBox) : host
    if (box !== host) show(box)
    const now = loadingShell(box, {
      label: kind === 'list' ? 'Loading notes' : 'Loading note',
      rows: 3,
      clock,
      document
    })
    shape(box, kind, null)
    loading = now
    return {box, state: now}
  }
  function show(box) {
    listBox.hidden = box !== listBox
    noteBox.hidden = box !== noteBox
  }
  // The content takes the place of the skeleton in one step.
  function land(load, box) {
    load.state.cancel()
    if (loading === load.state) loading = null
    if (!root.parentNode) host.append(root)
    show(box)
  }

  // ---------------------------------------------------------------- sign in again
  function signIn() {
    if (disposed) return
    signedOut = true
    const unsent = opened?.replica.outbox().length ?? 0
    turns++
    reads?.abort()
    loading?.cancel()
    loading = null
    close()
    at = last = null
    const lines = make('div', 'note-page-signin')
    lines.setAttribute('role', 'alert')
    lines.append(make('p', '', 'Sign in again'))
    if (unsent) lines.append(make('p', '', `Edits that were not sent stay on this device: ${unsent}.`))
    root.remove()
    host.replaceChildren(lines)
  }
  // Ends the editors, the list and the copy. The page can open again after it.
  function close() {
    for (const editing of [handle, ...background]) editing?.dispose()
    background.clear()
    handle = returning = null
    list?.dispose()
    list = place = null
    noteBox.replaceChildren()
    unhear?.()
    store?.dispose()
    opened?.dispose()
    opened = store = opening = unhear = takes = null
  }

  // ---------------------------------------------------------------- the list
  async function showList() {
    if (at === 'list') return
    leaveNote()
    at = 'list'
    const turn = ++turns
    reads?.abort()
    reads = new AbortController()
    const {signal} = reads
    if (list) {
      loading?.cancel()
      loading = null
      show(listBox)
      if (place) list.restore(place).catch(() => {})
      else list.refresh().catch(() => {})
      place = null
      return
    }
    const load = begin('list')
    try {
      await ready()
      if (turn !== turns) return
      // The first page is read under the skeleton, so that the list stands with its rows at once.
      let first = await store.heads({query: '', filter: {}, cursor: null, signal})
      if (turn !== turns) return
      land(load, listBox)
      list = makeList(listHost, {
        store: {
          ...store,
          heads(asked) {
            const plain = !asked.query && asked.cursor == null && !Object.keys(asked.filter ?? {}).length
            const answer = plain ? first : null
            first = null
            return answer ? Promise.resolve(answer) : store.heads(asked)
          }
        },
        open: id => openNote(id),
        preview: {status: (text, warn) => shell.toast(text, warn)},
        ...(parts.clock && {clock}),
        document
      })
    } catch (error) {
      if (turn !== turns || over()) return
      at = null
      if (error?.code === 'not_connected') return signIn()
      console.error(error?.code ?? 'notes_not_loaded')
      load.state.fail('Notes did not load.', () => void showList())
    }
  }

  // ---------------------------------------------------------------- a note
  // The editor that is shown gives way: one that records goes on behind its bar, every other one is closed, and
  // what was typed is in the copy before it goes.
  function leaveNote() {
    const old = handle
    handle = null
    if (!old) return
    if (old.park()) background.add(old)
    else old.dispose()
  }

  // What a take needs of the page (Contract 5.12, THE RECORDER), made once.
  function takeParts(made) {
    if (shell.state()?.engine?.classes?.media !== 'v1') return null
    if (takes) return takes
    const journal = made.createTakeJournal({clock, newId: () => crypto.randomUUID()})
    const flow = made.createTakeFlow({
      journal,
      clock,
      link: {
        note: () => handle.note(),
        begin: request => door('notes.begin', request),
        piece: request => door('notes.piece', request, 'file'),
        status: request => door('notes.status', request),
        finish: request => door('notes.finish', request),
        choose: request => door('notes.choose', request),
        file: request => door('notes.file', request),
        drop: made.dropTakeNote({store, journal, scope})
      }
    })
    // The file of the note, for the player.
    async function source(take) {
      const pieces = []
      for (let index = 0, count = 1; index < count; index++) {
        const answer = await door('notes.file', {file: take.file, index})
        if (answer.ok === false) return null
        count = answer.pieces
        pieces.push(Uint8Array.from(atob(answer.data), letter => letter.charCodeAt(0)))
      }
      return new Blob(pieces, {type: take.mime})
    }
    const speak = (file, more) => door('notes.speech', {file, ...more})
    const speech = {
      state: file => door('notes.speech.state', {file}),
      request: (file, {language, again}) => speak(file, {action: 'request', language, again}),
      cancel: file => speak(file, {action: 'cancel'}),
      accept: (file, choice) => speak(file, {action: 'accept', choice}),
      edit: (file, {base, text}) => speak(file, {action: 'edit', base, text})
    }
    takes = {journal, flow, source, speech}
    return takes
  }

  async function openNote(id) {
    if (at === id) return
    const held = [...background].find(editing => editing.id === id)
    if (list && !listBox.hidden) place = list.place()
    leaveNote()
    at = id
    const turn = ++turns
    reads?.abort()
    reads = new AbortController()
    const {signal} = reads
    if (held) {
      loading?.cancel()
      loading = null
      background.delete(held)
      handle = held
      show(noteBox)
      held.resume()
      return
    }
    const load = begin('note')
    // The module and the data are asked for together, under the one skeleton.
    const module = editor()
    module.catch(() => {})
    try {
      await ready()
      if (turn !== turns) return
      // By notes.open where the copy does not hold the note yet (the store): nothing waits for a sync.
      const note = id === 'new' ? null : await store.open(id, {signal})
      if (turn !== turns) return
      if (note) shape(load.box, 'note', note)
      const [made, data] = await Promise.all([
        module,
        store.request({kind: 'notes', op: 'draft', ...(note && {id: note.id})})
      ])
      if (turn !== turns) return
      const take = takeParts(made)
      const classes = shell.state()?.engine?.classes
      // The portal reads its key when it is asked for.
      const key = seed?.recordingKey
      const recordingKey = typeof key === 'function' ? await Promise.resolve(key()).catch(() => undefined) : key
      if (turn !== turns) return
      land(load, noteBox)
      /** @type {any} */
      let mine = null
      mine = made.notePage(noteBox, {
        ...data,
        ...(recordingKey != null && {recordingKey}),
        // The picker of a diagram and Ask AI on a drawing ask the engine.
        ...(classes?.notes === 'v1' && classes.diagrams === 'v1' && {engine: shell.engine}),
        references:
          seed?.references ??
          made.referenceSource(
            () => shell.state(),
            (query, signal) => shell.today('organizer', query, signal)
          ),
        portal,
        store,
        blocks: true,
        player: made.createPlayer,
        workspace: opened.workspace,
        ...(take && {
          speech: take.speech,
          take: {
            journal: take.journal,
            flow: take.flow,
            scope,
            note: () => (mine.id === 'new' ? null : mine.id),
            anchor: () => mine.anchor(),
            source: take.source,
            player: made.createPlayer
          }
        }),
        request: (options, endpoint = 'organizer') => shell.today(endpoint, options),
        refresh: () => void list?.refresh().catch(() => {}),
        // The plan page of goals or of schedules opens its form with this text and the note as its reference.
        plan(page, text) {
          const reference = {
            v: 1,
            kind: 'note',
            workspace: null,
            id: mine.id,
            universe: null,
            revision: null,
            sub: null,
            label: Array.from(made.noteName(mine.text ?? ''))
              .slice(0, 200)
              .join('')
          }
          shell.go(page, {draft: {text, references: [reference]}})
        },
        reopen() {
          returning = mine
          shell.go('notes')
          if (shown) settle()
        },
        closed(next, saved, published, removed) {
          background.delete(mine)
          if (handle !== mine) return
          handle = null
          at = null
          // The list is read again, so that a deleted note is not put back in its place.
          if (removed) {
            place = null
            shell.toast('Note deleted. Restore is in the list under Deleted.')
          } else if (saved)
            shell.toast(
              published ? 'Published in your notebook.' : published === false ? 'Draft saved.' : 'Note saved.'
            )
          void showList()
        }
      })
      handle = mine
    } catch (error) {
      if (turn !== turns || over()) return
      at = null
      if (error?.code === 'not_connected') return signIn()
      // Back to the list, with the reason: the note is pressed again from there.
      route.list()
      shell.toast(error?.status === 404 ? error.message : 'This note did not open.', true)
      void showList()
    }
  }

  // ---------------------------------------------------------------- the route, park and back
  // An editor that was asked back from its bar comes first. Else the page follows the route, once for a change.
  function settle() {
    if (signedOut) return
    if (returning) {
      const back = returning
      returning = null
      last = back.id
      if (handle === back) {
        if (back.parked) back.resume()
        return
      }
      return void openNote(back.id)
    }
    const want = route.read() || 'list'
    if (want === last && at !== null) return
    last = want
    if (handle && handle.id === want) return
    if (want === 'list') void showList()
    else void openNote(want)
  }

  // What a go asked for (seed.id): that note opens as a press on it in the list does, once for each seed that names
  // another note. A note that is not there ends at the list, with the words of openNote.
  let asked = /** @type {string|null} */ (null)
  function follow(next) {
    const id = typeof next?.id === 'string' && NOTE.test(next.id) ? next.id : null
    if (id === asked) return false
    asked = id
    if (!id || signedOut) return false
    void openNote(id)
    return true
  }

  // With an ID in the seed the list is not loaded first: the route that stands counts as followed.
  if (follow(seed)) last = route.read() || 'list'
  else settle()
  return {
    /** @param {any} [_state] @param {any} [next] */
    update(_state, next) {
      if (disposed) return
      if (!shown) {
        shown = true
        if (signedOut) {
          signedOut = false
          host.replaceChildren()
        } else if (handle?.parked) {
          handle.resume()
          last = handle.id
        } else if (list && place && !listBox.hidden) {
          list.restore(place).catch(() => {})
          place = null
        }
        void sync()
        void tick()
      }
      settle()
      follow(next)
    },
    park() {
      if (disposed || !shown) return
      shown = false
      // A load that is still out ends here, and nothing of it shows later.
      if (loading) {
        turns++
        reads?.abort()
        loading.cancel()
        loading = null
        at = last = null
      }
      if (list && !listBox.hidden) place = list.place()
      if (handle && !handle.parked && !handle.park()) void Promise.resolve(handle.flush()).catch(() => {})
    },
    dispose() {
      if (disposed) return
      disposed = true
      turns++
      reads?.abort()
      ending.abort()
      loading?.cancel()
      view.removeEventListener?.('focus', woke)
      view.removeEventListener?.('online', woke)
      close()
      root.remove()
    }
  }
}
