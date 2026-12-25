// @ts-check
// One loading state for one route (01, Loading; Contract 5.2). The room for the content is taken at once by the
// skeleton of theme.css, which delays its own paint, and the content takes its place in one step. The opening has
// its own loader, Waking Luma, and nothing else does.

// The shape that each route is drawn with, under the names of the app and of the portal.
export const PAGE_KINDS = Object.freeze({
  home: 'welcome',
  chat: 'welcome',
  chats: 'list',
  clipboard: 'list',
  clips: 'list',
  notes: 'list',
  organizer: 'list',
  goals: 'list',
  schedules: 'list',
  workflows: 'list',
  activity: 'list',
  usage: 'figures',
  universes: 'map',
  overview: 'page',
  pool: 'page',
  machines: 'page',
  browsers: 'page',
  desktops: 'page',
  beams: 'page',
  storage: 'page',
  advanced: 'page',
  settings: 'page',
  account: 'page',
  install: 'page',
  tailscale: 'page',
  pair: 'page',
  join: 'page',
  'connected-agents': 'compact'
})

/** @param {string} name @param {any} [seed] */
export function kindOf(name, seed) {
  if (name === 'chat' && seed?.chat) return 'chat'
  if ((name === 'notes' || name === 'organizer') && seed?.id) return 'note'
  return PAGE_KINDS[name] ?? 'page'
}

const CLASSES = {
  list: 'page-load list-load',
  chat: 'page-load chat-load',
  welcome: 'page-load welcome-load',
  note: 'note-opening',
  figures: 'page-load figures-load',
  map: 'page-load map-load',
  page: 'page-load cards-load'
}
/** The classes of a kind; anything else is a class of theme.css already. @param {string} kind */
export const skeletonClass = kind => 'luma-skeleton ' + (CLASSES[kind] ?? kind)

/** Rows alone, for a part of a page that stands. @param {any} document @param {string} label */
export function loadingRows(document, label, kind = 'page-load') {
  const element = document.createElement('div')
  element.className = skeletonClass(kind)
  element.setAttribute('role', 'status')
  element.setAttribute('aria-label', label)
  return element
}

// The loading state that stands on a host. A second call for the host takes it over and draws no second one.
const standing = new WeakMap()
// The lines that fail and empty drew: they are no content, and the next loading state takes them away.
const lines = new WeakSet()

/**
 * kind is the skeleton's form: a kind of kindOf, or compact. Without one, or with page-load, a skeleton that
 * stands keeps its form.
 * @param {any} host
 * @param {{label: string, kind?: string, document?: any}} options
 */
export function loadingShell(host, {label, kind = '', document = globalThis.document}) {
  for (const node of [...host.childNodes]) if (lines.has(node)) node.remove()
  let skeleton = standing.get(host)
  // What it stood for was taken out of the host: whoever still holds it may change nothing any more.
  if (skeleton && !(skeleton.element ? [...host.childNodes].includes(skeleton.element) : host.childNodes.length)) {
    skeleton.owner = null
    skeleton = undefined
  }
  if (!skeleton) {
    let element = null
    // Content that stands is kept: a refresh draws nothing over it.
    if (!host.childNodes.length) {
      const made = document.createElement('div')
      made.setAttribute('role', 'status')
      host.append(made)
      element = made
    }
    skeleton = {element, owner: null}
    standing.set(host, skeleton)
  }
  // A later caller names what it loads, so the skeleton takes its form.
  if (skeleton.element) {
    if ((kind && kind !== 'page-load') || !skeleton.element.className)
      skeleton.element.className = skeletonClass(kind || 'page-load')
    skeleton.element.setAttribute('aria-label', label)
  }
  const mine = (skeleton.owner = {})
  let over = false
  // True once, and only for the latest caller: the four ways end one loading state.
  const end = () => {
    if (over || skeleton.owner !== mine) return false
    over = true
    if (standing.get(host) === skeleton) standing.delete(host)
    return true
  }
  const line = (text, role) => {
    const node = document.createElement('p')
    node.setAttribute('role', role)
    node.textContent = text
    lines.add(node)
    return node
  }
  return {
    ready(node) {
      if (end()) host.replaceChildren(node)
    },
    empty(text) {
      if (end()) host.replaceChildren(line(text, 'note'))
    },
    fail(text, retry) {
      if (!end() || !skeleton.element) return
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = 'Try again'
      button.addEventListener('click', () => retry())
      lines.add(button)
      host.replaceChildren(line(text, 'alert'), button)
    },
    cancel() {
      if (end()) skeleton.element?.remove()
    }
  }
}

// The style sheets that a module brings, one link for each in a document, by its address. Nothing is shown before
// the sheet that draws it: the answer comes when all have loaded or failed, and after 4 s at the latest, so that a
// lost sheet holds no page. A link that the page has already, from its HTML, is taken as there.
const SHEET_WAIT_MS = 4000
const asked = new WeakMap()

/** @param {any} document @param {readonly string[]} [hrefs] @returns {Promise<unknown>} */
export function sheets(document, hrefs = []) {
  let held = asked.get(document)
  if (!held) asked.set(document, (held = new Map()))
  return Promise.all(
    hrefs.map(href => {
      if (!held.has(href)) held.set(href, linked(document, href))
      return held.get(href)
    })
  )
}

function linked(document, href) {
  const there = [...(document.head?.querySelectorAll?.('link') ?? [])]
  if (!document.head || there.some(link => link.getAttribute('href') === href)) return Promise.resolve()
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.setAttribute('href', href)
  return new Promise(done => {
    const timer = setTimeout(done, SHEET_WAIT_MS)
    const settle = () => {
      clearTimeout(timer)
      done(undefined)
    }
    link.addEventListener?.('load', settle)
    link.addEventListener?.('error', settle)
    document.head.append(link)
  })
}

/**
 * For a part that draws at once, where no loader stands: it is not seen until its sheets are there.
 * @param {any} node @param {Promise<unknown>} ready
 */
export function veil(node, ready) {
  if (!node.style) return
  node.style.visibility = 'hidden'
  void ready.then(() => (node.style.visibility = ''))
}
