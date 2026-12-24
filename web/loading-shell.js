// One loading state for one route (01, Loading; Contract 5.2). The room for the content is taken at once, the
// skeleton shows after 120 ms, and the content takes its place in one step.

const SHOW_AFTER_MS = 120
const pageClock = {now: () => Date.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms))}
// The loading state that stands on a host. A second call for the host takes it over and draws no second one.
const standing = new WeakMap()
// The lines that fail and empty drew: they are no content, and the next loading state takes them away.
const lines = new WeakSet()

export function loadingShell(host, {label, rows = 3, clock = pageClock, document = globalThis.document}) {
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
      element = document.createElement('div')
      element.className = 'loading-shell'
      element.setAttribute('role', 'status')
      element.setAttribute('aria-label', label)
      element.style.visibility = 'hidden'
      for (let i = 0; i < rows; i++) {
        const row = document.createElement('div')
        row.className = 'loading-row'
        Object.assign(row.style, {
          minHeight: '2.5rem',
          margin: '0.5rem 0',
          borderRadius: '0.5rem',
          background: 'currentColor',
          opacity: '0.08'
        })
        element.append(row)
      }
      host.append(element)
      clock.sleep(SHOW_AFTER_MS).then(() => {
        element.style.visibility = ''
      })
    }
    skeleton = {element, owner: null}
    standing.set(host, skeleton)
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
