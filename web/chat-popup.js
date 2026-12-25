// @ts-check
// Contract 5.14, part 9: the popup is the same chat in a smaller frame. It draws the view of web/chat-page.js from
// the same store, so turns, composer, call, place, folds and draft are those of the full chat. Its controls (Chats,
// Clipboard and the full chat) stand in the bar of the panel around it, as they did before v1.
import {iconed} from './chat-composer.js'
import {ENDS, STATES} from './chat-list.js'
import {chatView, styles} from './chat-page.js'
import {sheets} from './loading-shell.js'
import {chatsIn} from './universe-now.js'

const RECENT = 20

/** What a shell waits for before it draws the popup. @param {any} document */
export const styled = document => sheets(document, styles)

/**
 * @param {any} host
 * @param {{store:any, shell:any, chat:string, create?:()=>string, switched?:(chat:string)=>void, parts?:any}} options
 * create makes a new chat of the session, switched tells the shell which chat was chosen here; parts is for a test,
 * as in web/chat-page.js
 * @returns {{focus():void, dispose():void}}
 */
export function chatPopup(host, {store, shell, chat, create, switched = () => {}, parts = {}}) {
  const document = host.ownerDocument
  /** @returns {any} */
  const make = (tag, className = '', text = '') => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text) node.textContent = text
    return node
  }
  const button = (className, part, press) => {
    const node = make('button', className)
    node.type = 'button'
    if (part) node.dataset.part = part
    node.addEventListener('click', press)
    return node
  }
  const root = make('section', 'luma-chat-popup')
  root.dataset.part = 'popup'
  root.setAttribute('aria-label', 'Chat')
  const stage = make('div', 'luma-chat-popup-body')
  const chatStage = make('div', 'luma-popup-chat')
  const greeting = make('div', 'luma-popup-greeting')
  const sheet = make('div', 'luma-popup-sheet')
  sheet.hidden = true

  // The panel around it has a bar with the grip and Close: the controls go there. Without one, the popup has its own.
  const panelBar = [...(host.parentNode?.children ?? [])].find(node => node.classList?.contains('la-bar'))
  const tools = make('div', 'luma-popup-tools')
  const trigger = (part, icon, words) => {
    const made = button('luma-popup-menu', part, () => (open === made ? shut(true) : show(made)))
    iconed(made, icon, words)
    made.removeAttribute('data-icon')
    made.setAttribute('aria-label', words)
    made.setAttribute('aria-haspopup', 'dialog')
    made.setAttribute('aria-expanded', 'false')
    const more = make('span', 'luma-popup-more')
    iconed(more, 'ChevronDown', '')
    made.append(more)
    return made
  }
  const chats = trigger('popup-chats', 'MessageSquareText', 'Chats')
  const clips = trigger('popup-clipboard', 'Clipboard', 'Clipboard history')
  // The full chat takes the place from this view while it stands, and from what it kept when it is gone.
  const full = button('luma-popup-full', 'open-full', () => shell.go('chat', current))
  iconed(full, 'Maximize2', 'Open full chat')
  full.removeAttribute('data-icon')
  full.setAttribute('aria-label', 'Open full chat')
  tools.append(chats, clips, full)

  if (panelBar) {
    const close = [...panelBar.children].find(node => node.classList?.contains('la-collapse'))
    if (close) close.before(tools)
    else panelBar.append(tools)
    // The face of the panel greets an empty chat, as it did before.
    const face = host.parentNode.querySelector?.('.la-orb')
    if (face) greeting.append(face.cloneNode(true))
  } else root.append(tools)
  greeting.append(
    make('h2', '', 'How can I help?'),
    make('p', '', 'Talk or type to take notes, build workflows and coordinate your machines.')
  )
  greeting.hidden = true
  stage.append(chatStage, greeting, sheet)
  root.append(stage)
  host.append(root)

  let current = chat,
    disposed = false,
    /** @type {any} */ open = null,
    /** @type {any} */ clipboard = null,
    turn = 0
  let view = chatView(chatStage, {store, shell, chat, frame: 'popup', parts})

  function greet() {
    const snap = store.chat(current)
    const empty = Boolean(snap.head === null || snap.head === undefined) && !snap.turns.length && !snap.sending.length
    if (greeting.hidden === empty) greeting.hidden = !empty
  }
  const off = store.on(id => {
    if (id === null || id === current) greet()
  })
  greet()

  function choose(next) {
    shut()
    if (next !== current) {
      view.dispose()
      current = next
      view = chatView(chatStage, {store, shell, chat: next, frame: 'popup', parts})
      switched(next)
      greet()
    }
    view.focus()
  }

  function shut(back = false) {
    if (!open) return
    const from = open
    open = null
    turn++
    from.setAttribute('aria-expanded', 'false')
    clipboard?.dispose()
    clipboard = null
    sheet.hidden = true
    sheet.replaceChildren()
    chatStage.inert = greeting.inert = false
    if (back) from.focus()
  }
  function show(from) {
    shut()
    open = from
    from.setAttribute('aria-expanded', 'true')
    sheet.hidden = false
    sheet.setAttribute('role', 'dialog')
    sheet.setAttribute('aria-label', from.title)
    chatStage.inert = greeting.inert = true
    if (from === chats) listChats(turn)
    else showClipboard(turn)
  }

  async function listChats(mine) {
    const fresh = button('luma-popup-new', 'popup-new', () => choose(create ? create() : store.newChat()))
    iconed(fresh, 'Plus', 'New chat')
    fresh.removeAttribute('data-icon')
    const rows = make('div', 'luma-popup-rows')
    const status = make('p', 'luma-popup-status', 'Loading chats…')
    status.setAttribute('role', 'status')
    sheet.append(fresh, make('strong', '', 'Recent'), status, rows)
    fresh.focus()
    let found
    try {
      const input = {limit: RECENT, filter: 'open'}
      found = await chatsIn(asked => shell.engine.call('chats.list', asked), input, shell.universe?.id() ?? null)
    } catch {
      if (mine === turn && !disposed) status.textContent = 'Chats did not load.'
      return
    }
    if (mine !== turn || disposed) return
    status.textContent = found.items.length ? '' : 'No chats yet.'
    for (const head of found.items) {
      const row = button('luma-popup-row', 'popup-row', () => choose(head.id))
      row.dataset.chat = head.id
      if (head.id === current) row.setAttribute('aria-current', 'true')
      const detail = [STATES[head.state] ?? ENDS[head.last], head.label, head.by].filter(Boolean).join(' · ')
      row.append(make('bdi', '', head.title), make('small', '', detail))
      rows.append(row)
    }
  }

  async function showClipboard(mine) {
    const all = button('luma-popup-all', 'popup-clips-all', () => shell.go('clipboard'))
    all.textContent = 'Open full Clipboard'
    const box = make('div', 'luma-popup-clips')
    sheet.append(all, box)
    all.focus()
    const load = parts.clipPage ?? (() => import('./clip-page.js'))
    const page = await load()
    if (mine !== turn || disposed) return
    const files = shell.doors?.clipFiles?.()
    clipboard = page.mount(box, shell, files && {files})
  }

  const keys = event => {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault()
    event.stopPropagation()
    shut(true)
  }
  sheet.addEventListener('keydown', keys)
  tools.addEventListener('keydown', keys)

  return {
    focus: () => view.focus(),
    dispose() {
      disposed = true
      shut()
      off?.()
      view.dispose()
      tools.remove()
      root.remove()
    }
  }
}
