// @ts-check
// Agent task alerts: a notification when a turn of a chat of this tab ends or needs the person while the tab is
// hidden. The choice is kept in this browser. A notification holds no title, no machine name and no detail.

const ENDED = ['done', 'reported']
const FAILED = ['failed', 'blocked', 'denied', 'unavailable', 'unknown']

const wording = state =>
  state === 'waiting'
    ? 'A task needs your review or input.'
    : ENDED.includes(state)
      ? 'A task finished.'
      : FAILED.includes(state)
        ? 'A task needs attention.'
        : ''

/**
 * @param {object} given
 * @param {any} given.card the setting, hidden where alerts cannot be had
 * @param {any} given.toggle its switch
 * @param {any} given.info its line of status
 * @param {(chat: string) => void} given.open opens a chat, which checks access again
 * @param {any} [given.page] the document
 * @param {any} [given.Notice] the Notification of the browser
 * @param {() => void} [given.focus]
 * @param {any} [given.store] where the choice is kept
 */
export function agentAlerts({
  card,
  toggle,
  info,
  open,
  page = globalThis.document,
  Notice = globalThis.Notification,
  focus = () => globalThis.focus(),
  store = globalThis.localStorage
}) {
  // The state of every turn that this page has heard of, by its ID.
  const states = new Map()
  let on = false,
    round = 0
  /** @type {any} */
  let notice = null

  const allowed = () => Notice?.permission === 'granted'

  function paint(message = '') {
    const blocked = !Notice
      ? 'This browser cannot show notifications.'
      : Notice.permission === 'denied'
        ? 'Notifications are blocked. Allow them in the browser settings.'
        : ''
    toggle.disabled = !!blocked
    toggle.setAttribute('aria-checked', String(on))
    toggle.textContent = on ? 'On' : 'Off'
    info.textContent = blocked || message
  }

  const KEPT = 'luma.task-alerts'
  const remember = choice => {
    try {
      if (choice) store.setItem(KEPT, 'on')
      else store.removeItem(KEPT)
    } catch {
      // A browser that keeps nothing keeps the choice for this page only.
    }
  }
  const kept = () => {
    try {
      return store.getItem(KEPT) === 'on'
    } catch {
      return false
    }
  }

  function reset() {
    round++
    on = false
    states.clear()
    notice?.close()
    notice = null
    paint()
  }

  function notify(chat, turn, state) {
    const body = wording(state)
    if (!body || !on || !page.hidden || !allowed()) return
    try {
      // One tag for each turn: a second tab that heard of it replaces the notification and adds none.
      const made = new Notice('Luma', {body, tag: 'luma-turn-' + turn})
      notice = made
      made.onclick = () => {
        if (notice !== made || !on) return
        made.close()
        focus()
        open(chat)
      }
    } catch {
      reset()
      paint('This browser could not show a notification.')
    }
  }

  toggle.onclick = async event => {
    if (on) {
      remember(false)
      return reset()
    }
    if (!event.isTrusted || !Notice) return
    const asked = ++round
    // Asked from the press itself, never on a load.
    const answer = Notice.permission === 'default' ? await Notice.requestPermission() : Notice.permission
    if (asked !== round) return
    on = answer === 'granted'
    if (on) remember(true)
    paint(on ? 'On.' : '')
  }

  return {
    /** For the reader of turns: with alerts on it goes on reading while the tab is hidden. */
    hidden: () => page.hidden === true && !on,
    /** @param {any} store the chats of web/chat-store.js */
    watch(store) {
      return store.on(chat => {
        if (chat === null) return states.clear()
        for (const {turn} of store.chat(chat).turns) {
          if (!turn.id) continue
          const before = states.get(turn.id)
          states.set(turn.id, turn.state)
          if (before !== turn.state && (before === 'running' || before === 'waiting')) notify(chat, turn.id, turn.state)
        }
      })
    },
    /** @param {boolean} eligible */
    sync(eligible) {
      card.hidden = !eligible
      if (!eligible && on) reset()
      else if (on && !allowed()) reset()
      else if (eligible && !on && kept() && allowed()) {
        on = true
        paint('On.')
      }
    },
    reset
  }
}
