// @ts-check
// One loading state for one route (01, Loading; Contract 5.2). The room for the content is taken at once by the
// skeleton of theme.css, which delays its own paint, and the content takes its place in one step. The opening has
// its own loader, Waking Luma, and nothing else does.

// The loading state that stands on a host. A second call for the host takes it over and draws no second one.
const standing = new WeakMap()
// The lines that fail and empty drew: they are no content, and the next loading state takes them away.
const lines = new WeakSet()

/**
 * kind is the skeleton's form: page-load, page-load welcome-load for a new chat, note-opening or compact.
 * @param {any} host
 * @param {{label: string, kind?: string, document?: any}} options
 */
export function loadingShell(host, {label, kind = 'page-load', document = globalThis.document}) {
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
    skeleton.element.className = 'luma-skeleton ' + kind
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
