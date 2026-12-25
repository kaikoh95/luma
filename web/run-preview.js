// @ts-check
// The preview of a live session inside the chat (Contract 5.20, ON THE PAGE). The same file in both shells.
// A block asks for nothing while it is out of the document or the page is hidden, and keeps no picture then.
import {pageClock} from './engine-client.js'

export const sessionWords = Object.freeze({
  state: Object.freeze({working: 'Luma is working', held: 'Luma needs you', yours: 'You have control', ended: 'Ended'}),
  reason: Object.freeze({
    control_changed: 'The control it needs is not there. Look at the page, then continue.',
    page_changed: 'The page changed. Check it, then continue.',
    check_failed: 'A check did not pass. Put it right, then continue.',
    person_step: 'This step needs you. Do it, then continue.',
    private_step: 'This step is private. Do it yourself, then continue.',
    other_session: 'Another connection to this computer is open.',
    lost: 'The connection to it was lost. Continue to try again.',
    expired: 'The time ran out.'
  })
})

const LABELS = {
  watch: 'Watch',
  steer: 'Steer',
  take_over: 'Take over',
  hand_back: 'Hand back',
  private: 'Private step',
  continue: 'Continue',
  stop: 'Stop'
}
// The keys that go to the target by name. Tab and Escape stay with this page.
const NAMED = new Set([
  'Enter',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])
const HELD_SECONDS = 25,
  TICK_MS = 500,
  MOST_TEXT = 2000

const lostLink = error =>
  error?.status === undefined || error.status === 0 || error.status === 429 || error.status >= 500

// One held browser.sessions for each shell, however many ask for it.
const feeds = new WeakMap()

async function read(shell, clock, feed) {
  const {signal} = feed.control
  let after = null,
    wait = 1000
  while (!signal.aborted) {
    let pause = shell.surface === 'portal' ? 600 : 200
    try {
      const client = shell.engine
      if (!client || !shell.online()) throw Object.assign(Error('offline'), {status: 0})
      const reply = await client.call('browser.sessions', {run: null, after, wait: HELD_SECONDS}, {signal, once: true})
      if (signal.aborted) return
      Object.assign(feed, {views: reply.sessions, lost: false, heard: true})
      after = reply.after
      wait = 1000
    } catch (error) {
      if (signal.aborted || error.code === 'closed') return
      feed.lost = lostLink(error)
      after = null
      pause = wait
      wait = Math.min(wait * 2, 10000)
    }
    for (const listener of [...feed.listeners]) listener()
    await clock.sleep(pause, signal)
  }
}

function holdFeed(shell, clock) {
  let feed = feeds.get(shell)
  const first = !feed
  if (!feed) {
    feed = {views: [], lost: false, heard: false, holders: 0, listeners: new Set(), control: new AbortController()}
    feeds.set(shell, feed)
  }
  feed.holders++
  let open = true
  const close = () => {
    if (!open) return
    open = false
    if (--feed.holders) return
    feed.control.abort()
    if (feeds.get(shell) === feed) feeds.delete(shell)
  }
  if (first) read(shell, clock, feed)
  return {feed, close}
}

export function sessionFeed(shell, {clock = pageClock} = {}) {
  const {feed, close} = holdFeed(shell, clock)
  return {items: run => feed.views.filter(view => view.run === run), close}
}

const styled = new WeakSet()
function linkStyle(document) {
  if (styled.has(document)) return
  styled.add(document)
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '/run-preview.css'
  document.head.append(link)
}

export function drawSession(host, item, shell, {clock = pageClock} = {}) {
  const document = host.ownerDocument
  linkStyle(document)
  const {run, operation, action} = item.value
  const element = (tag, className = '', text) => {
    const made = document.createElement(tag)
    made.className = className
    if (text !== undefined) made.textContent = text
    return made
  }
  const button = (word, press) => {
    const made = element('button', 'btn', word)
    made.type = 'button'
    made.addEventListener('click', press)
    return made
  }

  let /** @type {any} */ view = null,
    lost = false,
    disposed = false,
    open = false,
    steering = false,
    pending = false,
    /** @type {any} */ holding = null,
    /** @type {any} */ asking = null,
    /** @type {any} */ image = null,
    /** @type {any} */ frame = null,
    /** @type {any} */ noPicture = null,
    // The run of the step: whether it is a turn, and the operation that Stop and Steer name.
    /** @type {any} */ about = null,
    turn = false,
    /** @type {any} */ runOperation = null,
    // Rises when the link is lost, so that a reply from before changes nothing.
    epoch = 0,
    seq = 0,
    sending = false
  let queue = []

  const node = element('section', 'luma-session')
  const head = element('div', 'luma-session-head')
  const name = element('strong', 'luma-session-name', 'Live session')
  const status = element('span', 'luma-session-state', 'Waiting for the session')
  status.setAttribute('role', 'status')
  const step = element('span', 'luma-session-step')
  head.append(name, status, step)
  const controls = element('div', 'luma-session-controls')
  const note = element('p', 'luma-session-note')
  const asks = element('p', 'luma-session-note', 'This version cannot ask you')
  const setup = button('Open setup', () => shell.go('beams'))
  const failed = element('p', 'luma-session-note')
  failed.setAttribute('role', 'alert')
  const room = element('div', 'luma-session-view')
  room.tabIndex = 0
  room.setAttribute('role', 'group')
  room.setAttribute('aria-label', 'Live picture. Escape closes it.')

  // A field with its Send button.
  function form(className, label, send) {
    const made = element('form', className)
    const field = element('input')
    field.type = 'text'
    field.maxLength = MOST_TEXT
    field.setAttribute('aria-label', label)
    field.setAttribute('placeholder', label)
    const submit = element('button', 'btn', 'Send')
    submit.type = 'submit'
    const box = element('label', 'field')
    box.append(field)
    made.append(box, submit)
    made.addEventListener('submit', event => {
      event.preventDefault()
      const text = field.value
      if (!text || lost) return
      field.value = ''
      send(text)
    })
    return {form: made, field, submit}
  }
  const typing = form('luma-session-type', 'Type on the page', text => input({op: 'type', text}))
  const steer = form('luma-session-steer', 'Tell Luma what to do', text => {
    steering = false
    toRun('steer', {text, key: crypto.randomUUID()})
    render()
  })

  const made = {}
  const controlButton = word => {
    made[word] ??= button(LABELS[word], () => press(word))
    return made[word]
  }

  node.append(head, controls, note, asks, setup, room, typing.form, steer.form, failed)
  host.append(node)

  const canInput = () =>
    !disposed && !lost && !!frame && view?.state === 'yours' && !view.private && !view.blocked && view.frames

  // One request at a time and in the order of the person. What was aimed at a picture that is gone is dropped.
  async function send() {
    if (sending) return
    sending = true
    while (queue.length) {
      const next = queue.shift()
      if (!canInput() || next.revision !== frame.revision) continue
      seq = Math.max(seq + 1, clock.now())
      try {
        await shell.engine.call(
          'browser.input',
          {session: view.id, revision: next.revision, seq, input: next.input},
          {once: true}
        )
      } catch {
        // Never sent again: the next picture shows what happened.
      }
    }
    sending = false
  }
  function input(value) {
    if (!canInput()) return
    const last = queue.at(-1)
    if (
      value.op === 'type' &&
      last?.input.op === 'type' &&
      last.revision === frame.revision &&
      last.input.text.length + value.text.length <= MOST_TEXT
    )
      last.input.text += value.text
    else queue.push({revision: frame.revision, input: value})
    send()
  }

  // The point of the picture under a pointer, 0 to 1, or null beside it: the picture is shown whole in its box.
  function point({clientX, clientY}) {
    if (!canInput()) return null
    const box = image.getBoundingClientRect()
    const scale = Math.min(box.width / frame.width, box.height / frame.height)
    const width = frame.width * scale,
      height = frame.height * scale
    const x = (clientX - box.left - (box.width - width) / 2) / width,
      y = (clientY - box.top - (box.height - height) / 2) / height
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? {x, y} : null
  }
  function show(next) {
    if (!image) {
      image = element('img')
      image.addEventListener('click', event => {
        const at = point(event)
        room.focus()
        if (at) input({op: 'click', ...at})
      })
      image.addEventListener('wheel', event => {
        const at = point(event)
        if (!at) return
        event.preventDefault()
        input({op: 'scroll', ...at, dy: event.deltaY})
      })
      room.append(image)
    }
    frame = next
    image.alt = `Live picture of ${view.target.title}`
    image.src = `data:${next.type};base64,${next.data}`
  }
  function removePicture() {
    image?.remove()
    image = frame = null
  }
  room.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      open = false
      sync()
      made.watch?.focus()
      return
    }
    if (!canInput() || event.ctrlKey || event.metaKey || event.altKey) return
    const printable = [...event.key].length === 1
    if (!printable && !NAMED.has(event.key)) return
    event.preventDefault()
    input(printable ? {op: 'type', text: event.key} : {op: 'key', key: event.key})
  })
  room.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text').slice(0, MOST_TEXT)
    if (!text || !canInput()) return
    event.preventDefault()
    input({op: 'type', text})
  })

  // One held picture at a time, the next after the last was drawn.
  async function pictures(session, signal) {
    let after = 0
    while (!signal.aborted) {
      const started = clock.now()
      let pause = 100
      try {
        const reply = await shell.engine.call(
          'browser.frame',
          {session, after, wait: HELD_SECONDS},
          {signal, once: true}
        )
        if (signal.aborted) return
        if (reply.none) {
          removePicture()
          noPicture = reply.none
          pause = 1000
        } else if (reply.seq > after || !image) {
          after = reply.seq
          noPicture = null
          show(reply)
        }
      } catch {
        if (signal.aborted) return
        pause = 1000
      }
      // Over the relay at most one request a second.
      if (shell.surface === 'portal') pause = Math.max(pause, 1000 - (clock.now() - started))
      render()
      await clock.sleep(pause, signal)
    }
  }
  function stopAsking() {
    asking?.control.abort()
    asking = null
  }

  const watchable = () => open && !!view?.frames && view.state !== 'ended' && !view.private

  function learnRun() {
    if (about || !view || view.state === 'ended' || !shell.engine) return
    about = shell.engine.call('inspect', {run, wait: 0}).then(
      result => {
        turn = result.steps?.[0]?.action === 'luma.ask'
        runOperation = result.ids?.operation ?? null
        if (!disposed) render()
      },
      () => {
        about = null
      }
    )
  }
  // An older revision than the one that is shown is a reply that came late.
  function take(next) {
    if (!view || next.id !== view.id || next.revision >= view.revision) view = next
  }
  function heard() {
    const {feed} = holding
    if (feed.heard && !feed.lost) {
      const mine = feed.views.filter(one => one.operation === operation).at(-1)
      if (mine) take(mine)
      else if (view && view.state !== 'ended')
        view = {...view, state: 'ended', reason: null, controls: [], frames: false}
      learnRun()
    }
    sync()
  }

  // Brings what is asked for and what is shown in line with the page as it is now.
  function sync() {
    if (disposed) return
    const live = node.isConnected && !document.hidden
    if (live && !holding) {
      holding = holdFeed(shell, clock)
      holding.feed.listeners.add(heard)
      if (holding.feed.heard) return heard()
    } else if (!live && holding) release()
    const now = !shell.online() || !!holding?.feed.lost
    if (now !== lost) {
      lost = now
      epoch++
      queue = []
    }
    const wanted = live && watchable()
    if (!wanted) removePicture()
    if (asking && (!wanted || lost || asking.session !== view.id)) stopAsking()
    if (wanted && !lost && !asking) {
      asking = {session: view.id, control: new AbortController()}
      pictures(view.id, asking.control.signal)
    }
    render()
  }
  function release() {
    holding.feed.listeners.delete(heard)
    holding.close()
    holding = null
  }

  async function toRun(entry, more = {}) {
    const at = epoch
    try {
      await about
      if (!runOperation) throw Error('unknown_run')
      await shell.engine.call(entry, {operation: runOperation, ...more})
    } catch {
      if (at === epoch && !disposed) failed.textContent = 'That did not work. Try again.'
    }
  }
  async function press(word) {
    if (lost || disposed) return
    failed.textContent = ''
    if (word === 'watch') {
      open = !open
      noPicture = null
      sync()
      // Safari gives a pressed button no focus of its own, and the keys go on from here.
      return made.watch.focus()
    }
    if (word === 'steer') {
      steering = !steering
      render()
      if (steering) steer.field.focus()
      return
    }
    if (word === 'stop') return toRun('stop')
    pending = true
    render()
    const at = epoch
    try {
      const reply = await shell.engine.call('browser.control', {session: view.id, revision: view.revision, op: word})
      if (at === epoch && !disposed && reply.view) take(reply.view)
    } catch (error) {
      if (at === epoch && !disposed)
        failed.textContent =
          error.code === 'stale_revision'
            ? 'It changed in the meantime. Press again.'
            : error.code === 'unsupported'
              ? 'That is not possible as it stands now.'
              : 'That did not work. Try again.'
    } finally {
      pending = false
      sync()
    }
  }

  function words() {
    const list = [...(view?.controls ?? [])]
    if (turn && view && view.state !== 'ended') {
      const watch = list.indexOf('watch'),
        stop = list.indexOf('stop')
      list.splice(watch >= 0 ? watch + 1 : stop >= 0 ? stop : list.length, 0, 'steer')
    }
    return list
  }
  function sentence() {
    const {state, reason, kind, target} = view
    if (state !== 'ended' && action === 'beam.manage') return `Finish the setup of Beam in ${target.title}`
    if (kind === 'screen' && state === 'held') {
      if (reason === 'person_step') return `Connect to ${target.title} in Remotes`
      if (reason === 'other_session') return `A connection to ${target.title} is open`
    }
    const why = state === 'held' || state === 'ended' ? sessionWords.reason[reason] : undefined
    return why ? `${sessionWords.state[state]}. ${why}` : sessionWords.state[state]
  }
  // What stands where the picture would be.
  function without() {
    const {state, kind, blocked, frames} = view
    if (state === 'ended' || kind === 'program') return ''
    if (blocked) {
      if (blocked !== 'target_not_granted') return `Missing: ${blocked.replaceAll('_', ' ')}`
      return kind === 'app' ? 'Screen control is not granted' : 'Screen access is not granted'
    }
    if (view.private || noPicture === 'private') return 'Private: no picture during this step'
    if (!frames) return kind === 'app' ? 'There is no live picture of an app' : 'There is no live picture of this'
    return open && noPicture === 'away' ? 'No picture right now' : ''
  }

  function render() {
    if (disposed) return
    const set = (target, text) => {
      if (target.textContent !== text) target.textContent = text
      target.hidden = !text
    }
    if (view) {
      const {target, at} = view
      set(name, [target.title, target.profile, target.place].filter(Boolean).join(' · '))
      set(step, at.count ? `Step ${Math.min(at.index + 1, at.count)} of ${at.count}` : '')
    }
    set(status, lost ? 'Not connected' : view ? sentence() : 'Waiting for the session')
    set(note, view ? without() : '')

    const list = words()
    const buttons = list.map(controlButton)
    for (const [index, word] of list.entries()) {
      const one = buttons[index]
      const label =
        word === 'watch' && open
          ? 'Stop viewing'
          : word === 'continue' && view.kind === 'screen' && view.reason === 'other_session'
            ? 'Use this connection'
            : LABELS[word]
      if (one.textContent !== label) one.textContent = label
      one.disabled = lost || (pending && word !== 'stop' && word !== 'watch')
    }
    const shown = [...controls.childNodes]
    if (shown.length !== buttons.length || buttons.some((one, index) => shown[index] !== one)) {
      // A browser drops the focus of a node that moves, so it is put back.
      const focused = shown.find(one => one === document.activeElement)
      controls.replaceChildren(...buttons)
      if (focused) (buttons.find(one => one === focused) ?? buttons[0])?.focus()
    }

    asks.hidden = !view || view.asks || view.state === 'ended'
    setup.hidden = !view || action !== 'beam.manage' || view.state === 'ended'
    setup.disabled = lost
    failed.hidden = !failed.textContent
    room.hidden = !watchable()
    typing.form.hidden = !open || view?.state !== 'yours' || !!view.private || !view.frames
    steer.form.hidden = !steering || !turn || view?.state === 'ended'
    for (const {field, submit} of [typing, steer]) field.disabled = submit.disabled = lost
  }

  const ticker = new AbortController()
  const changed = () => sync()
  document.addEventListener('visibilitychange', changed)
  // A block is not told when the page parks it, so it looks.
  async function tick() {
    while (!ticker.signal.aborted) {
      await clock.sleep(TICK_MS, ticker.signal)
      if (!ticker.signal.aborted) sync()
    }
  }
  render()
  sync()
  tick()

  return () => {
    if (disposed) return
    stopAsking()
    removePicture()
    if (holding) release()
    disposed = true
    queue = []
    ticker.abort()
    document.removeEventListener('visibilitychange', changed)
    node.remove()
  }
}
