// @ts-check
// Contract 5.14, part 9: the pages 'chats' and 'chat'. Chats, a chat and the popup are one thing in three frames:
// one store for a shell, one view of a chat (chatView) that the page and the popup both draw, and one place for
// each chat that a reload, a move between popup and page and a park hand back as it came. The parts are those of
// the other files: this one puts them together and draws no turn of its own.
import {reasonText, styles as turnStyles} from './chat-activity.js'
import {createCall, createDictate} from './chat-call.js'
import {composer, iconed, ownNames, styles as composerStyles, waved} from './chat-composer.js'
import {chatList} from './chat-list.js'
import {createOutbox} from './chat-outbox.js'
import {choose, draw, saveToNote, viewer} from './chat-present.js'
import {createChatStore} from './chat-store.js'
import {createTranscript} from './chat-transcript.js'
import {followUniverse, usedWords} from './universe-now.js'
import {moveItem, openTransfer} from './universe-move.js'
import {drawTurn} from './chat-turn.js'
import {chatFiles} from './chat-files.js'
import {pageClock} from './engine-client.js'
import {styles as listStyles} from './list-window.js'
import {loadingShell, sheets} from './loading-shell.js'
import {styles as cardStyles} from './request-card.js'
import {phonePreview} from './phone-preview.js'
import {chip, openSource} from './source-preview.js'
import {createReader, PACES, pageReaders} from './turn-stream.js'
import {voiceSession} from './voice-session.js'

// A read of the history that has no answer after this counts as lost, as one of inspect does.
const NO_ANSWER_MS = 35000
// How many pages of older turns are read to reach a turn that a route or a kept place names.
const MOST_PAGES = 20
const PLACES = 'luma-chat-places',
  MOST_PLACES = 30
const DRAWN = ['turn', 'child', 'earlier']

// What a link that is not live means for the person, and what to do.
const LINKS = {
  reconnecting: ['Reconnecting.', 'Luma is trying again by itself. What you send is kept and goes once.'],
  offline: [
    'Offline. Luma cannot be reached.',
    'Check the connection of this device and of the machine that runs Luma.'
  ],
  ended: ['Access to this chat has ended.', 'Sign in again, or ask the owner for access.']
}
const PHASES = {
  requesting: 'Asking for the microphone',
  listening: 'Listening',
  recognised: 'Recognised',
  sending: 'Sending',
  waiting: 'Waiting for Luma',
  speaking: 'Luma is speaking',
  paused: 'Microphone paused',
  held: 'On hold',
  interrupted: 'Interrupted'
}

const source = {chip, openSource}
const present = {viewer, choose, draw, saveToNote}

// What the list, a chat and its composer need at first. Each whole address stays one string (Contract 5.2).
export const styles = ['/chat-page.css', ...turnStyles, ...listStyles, ...cardStyles, ...composerStyles]

// What the views of one store share: the place of each chat, the views that stand, the one call, and what the
// last read of a chat failed with. A store that no session made gets an empty one.
const kept = new WeakMap()
/** @returns {any} */
function recordOf(store) {
  if (!kept.has(store))
    kept.set(store, {
      places: new Map(),
      views: new Map(),
      errors: new Map(),
      fresh: new Set(),
      call: null,
      live: 0,
      save() {}
    })
  return kept.get(store)
}

function storageOf(parts) {
  if ('storage' in parts) return parts.storage
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

// One store, outbox and reader for a shell and a scope of the outbox, shared by every mount and popup of it.
const sessions = new WeakMap()

/**
 * @param {any} shell @param {{scope:string, scopes?:string[]|null}} outbox from the shell (Contract 5.14, 1)
 * @param {any} [parts] for a test: clock, storage, uuid, hidden, outbox {store, crypto} and readers {locks, uuid}
 * @returns {any} {store, newChat(), retain(), release()}
 */
export function chatSession(shell, outbox, parts = {}) {
  const account = shell.scope()
  const held = sessions.get(shell)
  if (held && held.scope === outbox.scope && held.account === account) return held
  held?.end()

  const clock = parts.clock ?? pageClock
  const storage = storageOf(parts)
  const errors = new Map()
  const engine = () => {
    if (!shell.engine) throw Object.assign(new Error('closed'), {code: 'closed'})
    return shell.engine
  }
  const client = {call: (entry, input, options) => engine().call(entry, input, options)}

  // One try, and no answer in 35 s is a loss: the store and the reader decide what follows.
  const read = entry => async (input, signal) => {
    const control = new AbortController()
    const stop = () => control.abort()
    signal?.addEventListener('abort', stop, {once: true})
    let late = false
    clock.sleep(NO_ANSWER_MS, control.signal).then(() => {
      if (control.signal.aborted) return
      late = true
      control.abort()
    })
    const first = entry === 'chats.page' && !input.before && !input.around
    try {
      const value = await client.call(entry, input, {signal: control.signal, once: true})
      if (first) errors.delete(input.chat)
      return value
    } catch (error) {
      const told = late ? Object.assign(new Error('unreachable'), {code: 'unreachable', status: 0}) : error
      if (first && !signal?.aborted) errors.set(input.chat, told)
      throw told
    } finally {
      signal?.removeEventListener('abort', stop)
      control.abort()
    }
  }
  const history = {page: read('chats.page'), list: read('chats.list'), text: read('chats.text')}

  const box = createOutbox({scope: outbox.scope, scopes: outbox.scopes ?? null, ...parts.outbox})
  const readers = pageReaders(outbox.scope, parts.readers)
  const reader = createReader({
    client,
    history,
    clock,
    paces: PACES[shell.surface] ?? PACES.portal,
    readers,
    ...(parts.hidden && {hidden: parts.hidden})
  })
  const store = createChatStore({shell, outbox: box, reader, history, clock, ...(parts.uuid && {uuid: parts.uuid})})

  const record = recordOf(store)
  record.errors = errors
  // The places of this account in this tab, over a reload. Those of another account are dropped unread.
  try {
    const stood = JSON.parse(storage?.getItem(PLACES) ?? 'null')
    if (stood?.scope === account) for (const [chat, place] of stood.places) record.places.set(chat, place)
    else storage?.removeItem(PLACES)
  } catch {}
  record.save = () => {
    try {
      const places = [...record.places].slice(-MOST_PLACES)
      storage?.setItem(PLACES, JSON.stringify({scope: account, places}))
    } catch {}
  }

  let uses = 0,
    over = false
  const session = {
    scope: outbox.scope,
    account,
    store,
    newChat() {
      const id = store.newChat()
      record.fresh.add(id)
      return id
    },
    /** The view of this chat begins with a call. */
    ring(id) {
      record.ring = id
    },
    retain() {
      uses++
      return session
    },
    release() {
      if (--uses <= 0) session.end()
    },
    end() {
      if (over) return
      over = true
      if (sessions.get(shell) === session) sessions.delete(shell)
      record.call?.call.hangUp()
      record.call = null
      store.dispose()
      readers.release()
    }
  }
  sessions.set(shell, session)
  return session
}

/**
 * One chat in a frame: its head, the state of the link, the transcript, the bar of a call and the composer. The
 * page draws it with frame 'full' and the popup with 'popup', from the same store.
 * @param {any} host
 * @param {{store:any, shell:any, chat:string, frame?:'full'|'popup', turn?:string|null, parts?:any}} options
 */
export function chatView(host, {store, shell, chat, frame = 'full', turn = null, parts = {}}) {
  const document = host.ownerDocument
  void sheets(document, styles)
  const clock = parts.clock ?? pageClock
  const record = recordOf(store)
  const voice = parts.voice ?? (handlers => voiceSession(handlers))
  /** @returns {any} */
  const make = (tag, name, part, text) => {
    const node = document.createElement(tag)
    if (name) node.className = name
    if (part) node.dataset.part = part
    if (text != null) node.textContent = text
    return node
  }
  const button = (part, text, press) => {
    const node = make('button', 'luma-chat-button', part, text)
    node.type = 'button'
    node.addEventListener('click', press)
    return node
  }
  const write = (node, text) => {
    if (node.textContent !== text) node.textContent = text
    node.hidden = !text
  }

  // A chat with nothing in it yet shows the greeting of the shell, where the shell has one.
  const welcome = frame === 'full' ? (shell.doors?.welcome?.() ?? null) : null
  const welcomeHome = welcome?.parentNode ?? null
  const welcomeNext = welcome?.nextSibling ?? null
  function greet(on) {
    if (!welcome || !welcomeHome) return
    if (on) {
      if (welcome.parentNode !== body) body.append(welcome)
    } else if (welcome.parentNode === body)
      welcomeHome.insertBefore(welcome, welcomeNext?.parentNode === welcomeHome ? welcomeNext : null)
  }

  let disposed = false,
    heading = '',
    paused = false,
    built = false,
    wanted = turn,
    /** @type {any} */ transcript = null,
    /** @type {any} */ written = null,
    /** @type {any} */ dictate = null,
    offStore = () => {},
    offCall = () => {},
    offDictate = () => {},
    /** @type {any} */ phone = null,
    shownLink = '',
    /** @type {any} */ self = null

  // What the Universe's label is told: what the running turn of this chat used, and that its end was seen.
  let toldUsed = /** @type {string|null} */ (null),
    seenTurn = /** @type {string|null} */ (null)
  // The label names the Universe of the chat that is open in full, and the chosen one again when it is left.
  let toldShown = /** @type {string|null} */ (null),
    offUniverse = () => {}
  function sayShown(id) {
    if (frame !== 'full' || id === toldShown) return
    toldShown = id
    shell.universe?.show(id)
  }
  const nameUniverse = () => sayShown(disposed || paused ? null : (store.universe?.(chat) ?? null))
  function sayUsed(text) {
    if (text === toldUsed) return
    toldUsed = text
    shell.universe?.used(text)
  }
  function tellUniverse(snap) {
    if (!shell.universe || paused || disposed) return
    const running = snap.turns.findLast(live => live.turn.state === 'running' && !live.turn.paused)
    sayUsed(running ? usedWords(running.turn.sources ?? []) : null)
    const last = snap.turns.findLast(live => ['turn', 'child', 'workflow'].includes(live.turn.kind ?? 'turn'))
    if (document.hidden || shell.state?.()?.engine?.role === 'member' || shell.universe.old?.()) return
    if (!last || !['done', 'failed'].includes(last.turn.state) || last.turn.id === seenTurn) return
    seenTurn = last.turn.id
    Promise.resolve(shell.engine?.call('knowledge.seen', {chat})).then(
      () => shell.universe.refresh(),
      () => (seenTurn = null)
    )
  }
  const looked = () => {
    if (built && !document.hidden) tellUniverse(store.chat(chat))
  }
  document.addEventListener?.('visibilitychange', looked)

  // A view of the same chat that stands, in the other frame, knows the place better than what was kept.
  const others = () => [...(record.views.get(chat) ?? [])].filter(one => one !== self)
  let place = others()[0]?.place() ?? record.places.get(chat) ?? null

  const root = make('section', 'luma-chat', 'chat')
  root.dataset.frame = frame
  root.dataset.chat = chat
  const head = make('header', 'luma-chat-head')
  const title = make('h2', 'luma-chat-title', 'title')
  const agent = make('p', 'luma-chat-agent', 'agent')
  head.append(title, agent)
  const link = make('div', 'luma-chat-link', 'link')
  const linkText = make('p')
  linkText.setAttribute('role', 'status')
  const again = button('try-again', 'Try again', () => retry())
  link.append(linkText, again)
  link.hidden = true
  const body = make('div', 'luma-chat-body')
  const bar = make('section', 'luma-chat-call', 'call')
  bar.setAttribute('aria-label', 'Voice call')
  bar.hidden = true
  const phase = make('strong', '', 'call-phase')
  const heard = make('small', '', 'call-heard')
  const told = make('p', '', 'call-message')
  told.setAttribute('role', 'status')
  const resume = button('call-resume', 'Resume', () => callHere()?.start())
  const mic = button('call-mic', 'Pause mic', () => callHere()?.pause(callHere().state().phase !== 'paused'))
  const end = button('call-end', 'End call', () => endCall())
  bar.append(phase, heard, told, resume, mic, end)
  const foot = make('footer', 'luma-chat-foot')
  const writing = make('div', 'luma-chat-composer')
  const tools = make('div', 'luma-chat-voice')
  const speak = button('dictate', 'Dictate', () => (dictate.state().active ? dictate.stop() : dictate.start()))
  iconed(speak, 'Mic', 'Dictate')
  speak.removeAttribute('data-icon')
  speak.className = ''
  speak.setAttribute('aria-pressed', 'false')
  const ring = button('call-start', 'Call Luma', () => startCall())
  waved(ring, 'Call Luma')
  ring.className = 'la-voice'
  const dictated = make('p', '', 'dictate-status')
  dictated.setAttribute('role', 'status')
  dictated.hidden = true
  tools.append(dictated)
  const own = button('continue', 'Continue in my own chat', () => continueHere())
  own.hidden = true
  const dock = make('div', 'luma-chat-phone')
  foot.append(dock, writing, tools, own)
  root.append(head, link, body, bar, foot)
  // A file that is dropped anywhere on the chat is attached.
  const carries = event => written && [...(event.dataTransfer?.types ?? [])].includes('Files')
  root.addEventListener('dragover', event => {
    if (carries(event)) event.preventDefault()
  })
  root.addEventListener('drop', event => {
    if (!carries(event)) return
    event.preventDefault()
    written.addFiles([...event.dataTransfer.files])
  })

  // ------------------------------------------------------------ the call and dictation
  const callHere = () => (record.call?.chat === chat ? record.call.call : null)
  function startCall() {
    // A call belongs to the chat it began in: one of another chat ends first.
    if (record.call && record.call.chat !== chat) record.call.call.hangUp()
    if (record.call?.chat !== chat) record.call = {chat, call: createCall({voice, store, chat})}
    bindCall()
    record.call.call.start()
    drawCall()
  }
  function endCall() {
    const call = callHere()
    if (call?.state().active) call.hangUp()
    else record.call = null
    drawCall()
  }
  function bindCall() {
    offCall()
    const call = callHere()
    offCall = call ? call.on(() => drawCall()) : () => {}
  }
  function drawCall() {
    const now = callHere()?.state()
    // Ended by the person: nothing is left to say.
    const shown = Boolean(now && (now.active || (now.message && now.code !== 'hung_up')))
    bar.hidden = !shown
    ring.hidden = Boolean(now?.active)
    if (!shown) return
    bar.dataset.phase = now.phase ?? ''
    write(phase, now.active ? (PHASES[now.phase] ?? 'On call') : '')
    write(heard, now.heard ?? '')
    write(told, now.message ?? '')
    resume.hidden = now.phase !== 'interrupted'
    mic.hidden = !now.active || now.phase === 'interrupted'
    write(mic, now.phase === 'paused' ? 'Resume mic' : 'Pause mic')
    write(end, now.active ? 'End call' : 'Dismiss')
  }
  function drawDictate(now) {
    speak.setAttribute('aria-pressed', String(now.active))
    const words = now.active ? 'Stop dictating' : 'Dictate'
    if (speak.title !== words) iconed(speak, 'Mic', words)
    write(dictated, now.active ? '' : (now.message ?? ''))
  }

  // ------------------------------------------------------------ the chat
  // A chat of a connection takes no owner turn: a new chat of the owner's own carries a reference to it.
  async function continueHere() {
    own.disabled = true
    try {
      const {head: held} = store.chat(chat)
      const id = store.newChat()
      record.fresh.add(id)
      const reference = {
        v: 1,
        kind: 'chat',
        workspace: null,
        id: chat,
        universe: null,
        revision: null,
        sub: null,
        label: (held?.title ?? 'Chat').slice(0, 200)
      }
      const draft = {text: '', references: [reference], files: [], machine: null, answer_only: false, local_only: false}
      await store.draft(id, draft)
      shell.go('chat', id)
    } catch {
      shell.toast('That did not work. Try again.', true)
    }
    own.disabled = false
  }

  function setComposer(on) {
    if (on === Boolean(written)) return
    if (on) {
      written = composer(writing, {
        store,
        chat,
        shell,
        frame,
        parts: parts.composer,
        onSent: () => transcript?.follow()
      })
      written.voice.append(ring)
      written.adopt(speak)
      dictate = createDictate({voice, insert: text => written.insert(text)})
      offDictate = dictate.on(drawDictate)
    } else {
      offDictate()
      dictate.stop()
      written.dispose()
      written = dictate = null
    }
  }

  function drawLink(snap) {
    const words = LINKS[snap.link]
    root.dataset.link = snap.link
    if (!words) {
      shownLink = ''
      link.hidden = true
      return
    }
    // The turn that runs says the state in its own status line. Then this line says only what to do.
    const said = snap.turns.findLast(live => live.link === snap.link && live.turn.state === 'running')
    const code = snap.turns.findLast(live => live.link === snap.link)?.code ?? null
    const text = said ? words[1] : [words[0], reasonText(code), words[1]].filter(Boolean).join(' ')
    if (text !== shownLink) linkText.textContent = shownLink = text
    again.hidden = snap.link !== 'offline'
    link.hidden = false
  }

  function paint() {
    if (disposed || !built) return
    const snap = store.chat(chat)
    const label = snap.head?.label ?? null
    // A chat without a title of its own is named by what was asked first.
    const stored = snap.head?.title
    const first = snap.turns.find(live => live.turn.ask?.text)?.turn.ask.text
    const name = label ?? (stored && stored !== 'New chat' ? stored : (first?.slice(0, 60) ?? 'New chat'))
    write(title, name)
    // The page says the title in the top bar, where it has one. The popup has none.
    if (frame === 'full' && shell.title) {
      shell.title((heading = name))
      title.hidden = true
    }
    greet(!paused && label == null && !snap.turns.length && !snap.sending.length)
    write(agent, label == null ? '' : 'This agent can read this chat')
    setComposer(label == null)
    writing.hidden = tools.hidden = label != null
    own.hidden = label == null
    drawLink(snap)
    nameUniverse()
    tellUniverse(snap)
    feel(
      snap.turns.some(live => live.turn.state === 'waiting')
        ? 'waiting'
        : snap.turns.some(live => live.turn.state === 'running' && !live.turn.paused)
          ? 'working'
          : 'idle'
    )
    transcript.set(
      snap.turns.filter(live => DRAWN.includes(live.turn.kind ?? 'turn')),
      snap.before
    )
  }

  async function retry() {
    again.disabled = true
    await store.open(chat).catch(() => {})
    again.disabled = false
  }

  // Older pages until the turn is there, for a route to a turn and for a place that was kept.
  async function reach(id) {
    const there = () => store.chat(chat).turns.some(live => live.turn.id === id || live.turn.key === id)
    for (let pages = 0; id && !there() && store.chat(chat).before && pages < MOST_PAGES; pages++)
      await store.older(chat)
  }

  const offered = () => (written ? name => written?.mention(name) : null)

  // Save as note: the answer goes into an empty message box as a note to send, as before.
  const saveNote = text => {
    if (written.draft().text) return shell.toast('Send or clear the message first.', true)
    written.insert('Note ' + text.slice(0, 1800))
  }
  // The names that Agent activity and the line under an answer say. Read once; the codes stand until then.
  let machines = /** @type {any[]} */ ([])
  const names = {
    machine: id => machines.find(one => one.id === (id ?? record.own))?.name ?? null,
    provider: (id, machine) =>
      machines.find(one => one.id === (machine ?? record.own))?.providers?.find(one => one.provider === id)?.label ??
      id,
    program: (id, machine) =>
      machines.find(one => one.id === (machine ?? record.own))?.providers?.find(one => one.provider === id)?.type ===
      'cli'
  }
  let mood = 'idle'
  const feel = next => {
    if (frame !== 'full' || next === mood) return
    mood = next
    shell.mood?.(mood)
  }
  Promise.resolve(shell.engine?.call('providers.list', {})).then(
    listed => {
      if (disposed || !listed) return
      machines = ownNames(shell, listed)
      record.own = listed.own
      paint()
      // Finished turns are not drawn again by a paint, and their AI names are known only now.
      transcript?.refresh()
    },
    () => {}
  )

  // The files of this chat, as its sent messages show them.
  const held = chatFiles({document, call: (entry, input) => shell.engine.call(entry, input), chat})
  const row = live => {
    const element = make('div', 'luma-chat-turn')
    const drawn = drawTurn(element, live, {
      store,
      shell,
      frame,
      source,
      present,
      mention: offered,
      names,
      files: held.rows,
      saveNote: () => (written ? saveNote : null)
    })
    return {element, update: drawn.update, dispose: drawn.dispose}
  }

  function build() {
    built = true
    // A task that this chat sent to a phone, followed through today's ops of the shell.
    if (shell.today)
      phone = phonePreview(
        dock,
        () => (shell.online?.() === false ? {} : {state: shell.state(), chatId: chat, scope: shell.scope()}),
        (data, signal) => shell.today('sessions', data, signal)
      )
    transcript = createTranscript(body, {row, older: () => store.older(chat), clock})
    offStore = store.on(id => {
      if (id === null || id === chat) paint()
    })
    offUniverse = shell.universe?.on(nameUniverse) ?? offUniverse
    bindCall()
    paint()
    drawCall()
    // The voice button of Home began this chat: the call starts here.
    if (record.ring === chat && written) {
      record.ring = null
      startCall()
    }
    if (place) transcript.restore(place)
    if (wanted) transcript.reveal(wanted)
    wanted = null
  }

  // One loading state for the route, then the chat in one step.
  /** @type {any} */
  let loading = null
  async function start() {
    const kind = record.fresh.has(chat) ? 'page-load welcome-load' : 'page-load'
    loading = loadingShell(host, {label: 'Loading chat', kind, document})
    await store.open(chat).catch(() => {})
    if (disposed) return
    const failed = record.errors.get(chat)
    const snap = store.chat(chat)
    if (failed && !snap.head) {
      const known = record.fresh.has(chat) || snap.turns.length || snap.sending.length || (await draftOf())
      if (disposed) return
      if (failed.code !== 'not_found' && !known)
        return loading.fail(
          failed.status === 401 || failed.status === 403 ? LINKS.ended.join(' ') : 'This chat did not load.',
          () => start()
        )
      if (!known) return loading.empty('This chat is not available.')
    }
    await reach(wanted ?? place?.turn).catch(() => {})
    if (disposed) return
    loading.ready(root)
    build()
  }
  const draftOf = () =>
    Promise.resolve(store.draft(chat)).then(
      draft => Boolean(draft),
      () => false
    )
  function save() {
    if (!built || disposed) return
    place = transcript.place()
    record.places.delete(chat)
    record.places.set(chat, place)
    record.save()
  }
  const view = document.defaultView
  view?.addEventListener?.('pagehide', save)

  self = {
    chat,
    // The shell writes its own title when the page is gone to again.
    retitle() {
      if (built && !paused && !disposed && heading) shell.title?.(heading)
    },
    // A turn that the page does not hold yet is read first.
    reveal(id) {
      if (!built) wanted = id
      else
        reach(id)
          .catch(() => {})
          .then(() => {
            if (!disposed) transcript.reveal(id)
          })
    },
    // The place that another frame of this chat left when it went.
    moved(to) {
      place = to
      if (built && !paused && !disposed) transcript.restore(to)
    },
    place() {
      if (built && !paused) place = transcript.place()
      return place
    },
    focus: () => written?.focus(),
    // The nodes still stand in the page: the place is read now, and the reads of the store rest when no view is left.
    park() {
      if (paused || disposed) return
      save()
      paused = true
      sayUsed(null)
      sayShown(null)
      greet(false)
      if (--record.live <= 0) store.park()
    },
    // The nodes are back: the chat is read anew and stands where it stood.
    async resume() {
      if (!paused || disposed) return
      paused = false
      record.live++
      if (!built) return
      await store.open(chat).catch(() => {})
      if (disposed || paused) return
      // Another frame may have moved on meanwhile: its place and the draft as the device holds it now.
      place = record.places.get(chat) ?? place
      if (written) setComposer(false)
      paint()
      if (place) transcript.restore(place)
    },
    dispose() {
      if (disposed) return
      save()
      feel('idle')
      disposed = true
      sayUsed(null)
      sayShown(null)
      offUniverse()
      document.removeEventListener?.('visibilitychange', looked)
      greet(false)
      if (!paused) record.live--
      view?.removeEventListener?.('pagehide', save)
      record.views.get(chat)?.delete(self)
      if (built) for (const other of others()) other.moved(place)
      offStore()
      offCall()
      phone?.dispose()
      loading?.cancel()
      if (written) setComposer(false)
      transcript?.dispose()
      held.dispose()
      root.remove()
    }
  }
  if (!record.views.has(chat)) record.views.set(chat, new Set())
  record.views.get(chat).add(self)
  record.live++
  start()
  return self
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * The pages 'chats' and 'chat'. seed = {chat|null, turn|null, draft|null, outbox:{scope, scopes}}: without a chat
 * it is the list, and a draft without a chat opens a new chat with it. No outbox is made while outbox is missing.
 * @param {any} host @param {any} shell @param {any} seed @param {any} [parts] for a test
 */
export function mount(host, shell, seed, parts = {}) {
  const document = host.ownerDocument
  void sheets(document, styles)
  const clock = parts.clock ?? pageClock
  let last = seed ?? {},
    /** @type {any} */ session = null,
    /** @type {any} */ shown = null,
    /** @type {any} */ handled = null,
    /** @type {any} */ listPlace = null,
    parked = false,
    disposed = false

  function leave() {
    if (!shown) return
    if (shown.list) listPlace = shown.list.place()
    shown.off?.()
    ;(shown.list ?? shown.view).dispose()
    shown.stage?.remove()
    shown = null
  }

  function showList() {
    const stage = document.createElement('div')
    stage.className = 'luma-chats'
    host.replaceChildren(stage)
    const {store} = session
    const list = chatList(stage, {
      client: {call: (entry, input, options) => shell.engine.call(entry, input, options)},
      open: id => shell.go('chat', id),
      archive: (id, archived) => store.archive(id, archived),
      remove: id => store.remove(id),
      create: () => shell.go('chat', session.newChat()),
      ...(parts.clock && {clock}),
      universe: () => shell.universe?.id() ?? null,
      shell,
      move: (head, from) =>
        openTransfer({
          shell,
          verb: 'Move',
          name: head.title,
          home: head.universe,
          from,
          document,
          run: to => moveItem(shell, 'chat', head.id, null, to),
          done: () => list.renew()
        }),
      document
    })
    shown = {key: 'list', list, stage, off: followUniverse(shell, () => list.renew())}
    if (listPlace) list.restore(listPlace).catch(() => {})
  }

  function show() {
    if (disposed) return
    const {outbox} = last
    if (!outbox?.scope) {
      if (!shown) loadingShell(host, {label: 'Loading chats', document})
      return
    }
    const next = chatSession(shell, outbox, parts)
    if (next !== session) {
      leave()
      session?.release()
      session = next.retain()
    }
    let {chat = null, turn = null, draft = null} = last
    // A draft that the shell hands over goes into the composer of its chat, once, and into a new chat without one.
    if (draft && !same(draft, handled?.draft)) {
      chat ??= session.newChat()
      handled = {draft, chat}
      Promise.resolve(session.store.draft(chat, draft)).catch(() => {})
    } else if (draft) chat ??= handled.chat
    const key = chat ? 'chat:' + chat : 'list'
    if (shown?.key === key) {
      if (turn && turn !== shown.turn) shown.view.reveal(turn)
      if (shown.view) shown.turn = turn
      shown.view?.retitle()
      return
    }
    leave()
    if (!chat) return showList()
    const view = chatView(host, {store: session.store, shell, chat, frame: 'full', turn, parts})
    shown = {key, view, turn}
  }

  show()
  return {
    update(state, next) {
      if (next) last = next
      show()
      if (!parked) return
      parked = false
      shown?.view?.resume()
      if (shown?.list && listPlace) shown.list.restore(listPlace).catch(() => {})
    },
    park() {
      parked = true
      shown?.view?.park()
      if (shown?.list) listPlace = shown.list.place()
    },
    dispose() {
      if (disposed) return
      disposed = true
      leave()
      session?.release()
      session = null
    }
  }
}

export const load = () => ({mount, styles})
