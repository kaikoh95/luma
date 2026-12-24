// The few parts of a document that the card and the band use. view() brings every watched end into view.
export const flush = async () => {
  for (let turn = 0; turn < 10; turn++) await new Promise(done => setImmediate(done))
}

export function fakeDocument() {
  const watchers = new Set()

  class Node {
    constructor(tag, text = '') {
      Object.assign(this, {tag, own: text, childNodes: [], parentNode: null, listeners: {}, attributes: {}})
      Object.assign(this, {className: '', disabled: false, hidden: false, style: {}, value: ''})
      Object.assign(this, {dataset: {}, checked: false})
      this.style.setProperty = (name, value) => (this.style[name] = value)
      const names = () => this.className.split(' ').filter(Boolean)
      this.classList = {
        add: name => (this.className += ` ${name}`),
        remove: name =>
          (this.className = names()
            .filter(n => n !== name)
            .join(' ')),
        contains: name => names().includes(name),
        toggle: (name, on = !names().includes(name)) => {
          this.classList.remove(name)
          if (on) this.classList.add(name)
        }
      }
    }
    // An event of the person, to the node's own listeners alone.
    dispatch(type, event = {}) {
      for (const run of this.listeners[type] ?? []) run({preventDefault() {}, stopPropagation() {}, ...event})
    }
    get ownerDocument() {
      return document
    }
    get isConnected() {
      return this === document.body || this === document.head || !!this.parentNode?.isConnected
    }
    get textContent() {
      return this.own + this.childNodes.map(node => node.textContent).join(' ')
    }
    set textContent(text) {
      this.replaceChildren()
      this.own = String(text)
    }
    append(...items) {
      for (const item of items) {
        const node = typeof item === 'string' ? new Node('#text', item) : item
        node.remove()
        node.parentNode = this
        this.childNodes.push(node)
      }
    }
    prepend(...items) {
      const rest = [...this.childNodes]
      this.append(...items, ...rest)
    }
    replaceWith(...items) {
      for (const node of items) this.before(node)
      this.remove()
    }
    before(node) {
      node.remove()
      node.parentNode = this.parentNode
      this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 0, node)
    }
    after(node) {
      node.remove()
      node.parentNode = this.parentNode
      this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this) + 1, 0, node)
    }
    get previousSibling() {
      return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) - 1] ?? null
    }
    get nextSibling() {
      return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null
    }
    // A height is what a test gave the node, else that of what it holds. top is what a test gave it, else 0.
    getBoundingClientRect() {
      return {
        top: this.top ?? 0,
        height: this.height ?? this.childNodes.reduce((sum, node) => sum + node.getBoundingClientRect().height, 0)
      }
    }
    // An event of the page itself: to the node's listeners and, where it bubbles, to those of every node above.
    dispatchEvent(event) {
      const told = {type: event.type, detail: event.detail, target: this, preventDefault() {}, stopPropagation() {}}
      for (let node = this; node; node = event.bubbles ? node.parentNode : null)
        for (const run of node.listeners[event.type] ?? []) run(told)
      return true
    }
    get options() {
      return this.childNodes.filter(node => node.tag === 'option')
    }
    // What the note editor asks of its surface.
    add(option) {
      this.append(option)
    }
    insertBefore(node, anchor) {
      if (anchor) anchor.before(node)
      else this.append(node)
      return node
    }
    toggleAttribute(name, on = !(name in this.attributes)) {
      if (on) this.attributes[name] = ''
      else delete this.attributes[name]
      return on
    }
    get nodeType() {
      return this.tag === '#text' ? 3 : 1
    }
    get data() {
      return this.own
    }
    get tagName() {
      return this.tag.toUpperCase()
    }
    get firstElementChild() {
      return this.childNodes.find(node => node.nodeType === 1) ?? null
    }
    // Markup is kept as written and not parsed.
    insertAdjacentHTML() {}
    // A dialog, as far as opening and closing it goes.
    showModal() {
      this.open = true
    }
    close() {
      this.open = false
      this.dispatch('close')
    }
    appendChild(node) {
      this.append(node)
      return node
    }
    replaceChildren(...items) {
      for (const node of [...this.childNodes]) node.remove()
      this.own = ''
      this.append(...items)
    }
    remove() {
      if (!this.parentNode) return
      this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1)
      this.parentNode = null
    }
    contains(node) {
      return node === this || this.childNodes.some(child => child.contains(node))
    }
    all() {
      return this.childNodes.flatMap(node => [node, ...node.all()])
    }
    // Class, tag and [data-name] selectors, and a comma list of them.
    matches(selector) {
      return selector.split(',').some(one => {
        if (one.startsWith('#')) return this.id === one.slice(1)
        if (one.startsWith('.')) return this.className.split(' ').includes(one.slice(1))
        if (one.startsWith('[data-')) return this.dataset[one.slice(6, -1)] !== undefined
        return this.tag === one
      })
    }
    closest(selector) {
      return this.matches(selector) ? this : (this.parentNode?.closest(selector) ?? null)
    }
    querySelectorAll(selector) {
      return this.all().filter(node => node.matches(selector))
    }
    get children() {
      return this.childNodes
    }
    get firstChild() {
      return this.childNodes[0] ?? null
    }
    get lastChild() {
      return this.childNodes.at(-1) ?? null
    }
    cloneNode() {
      return new Node(this.tag)
    }
    getAttribute(name) {
      return this.attributes[name] ?? null
    }
    removeAttribute(name) {
      delete this.attributes[name]
    }
    scrollIntoView() {}
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null
    }
    addEventListener(type, run) {
      this.listeners[type] ??= []
      this.listeners[type].push(run)
    }
    removeEventListener() {}
    click() {
      if (this.disabled) return
      const event = {preventDefault() {}, currentTarget: this}
      this.onclick?.(event)
      for (const run of this.listeners.click ?? []) run(event)
    }
    setAttribute(name, value) {
      this.attributes[name] = value
    }
    focus() {
      document.activeElement = this
    }
  }

  class Observer {
    constructor(run) {
      this.run = run
    }
    observe() {
      watchers.add(this)
    }
    disconnect() {
      watchers.delete(this)
    }
    unobserve() {}
  }

  const document = {
    hidden: false,
    activeElement: null,
    createElement: tag => new Node(tag),
    createElementNS: (space, tag) => new Node(tag),
    createTextNode: text => new Node('#text', text),
    createComment: () => new Node('#comment'),
    getElementById: id => document.body.querySelector(`#${id}`) ?? document.head.querySelector(`#${id}`),
    querySelector: () => null,
    listeners: {},
    addEventListener(type, run) {
      this.listeners[type] ??= []
      this.listeners[type].push(run)
    },
    removeEventListener(type, run) {
      this.listeners[type] = (this.listeners[type] ?? []).filter(one => one !== run)
    },
    dispatch(type) {
      for (const run of this.listeners[type] ?? []) run({})
    },
    defaultView: {IntersectionObserver: Observer},
    view() {
      for (const watcher of [...watchers]) watcher.run([{isIntersecting: true}])
    }
  }
  document.head = new Node('head')
  document.body = new Node('body')
  return document
}

// A stand-in for the browser's DOMParser, for the markup that tests pass in: tags, attributes in double quotes,
// comments, the raw text of script and style, and a few entities. A tag, comment or script that the text cuts off
// is dropped, as a browser does.
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0'}
const decoded = text => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => ENTITIES[name])
const VOID = ['br', 'img', 'hr', 'input', 'meta', 'link']
const TOKEN =
  /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>([\s\S]*?)(?:<\/\1>|$)|<(\/?)([\w-]+)((?:"[^"]*"|[^>"])*)>|<[^>]*$|[^<]+|</g

export class FakeParser {
  parseFromString(markup) {
    const element = (localName, attributes = {}) => ({
      nodeType: 1,
      localName,
      childNodes: [],
      getAttribute: name => attributes[name] ?? null,
      get textContent() {
        return this.childNodes.map(node => node.textContent).join('')
      }
    })
    const body = element('body'),
      open = [body]
    for (const [token, raw, inside, closing, name, rest] of markup.matchAll(TOKEN)) {
      if (token.startsWith('<!--')) continue
      if (raw) {
        const node = element(raw.toLowerCase())
        node.childNodes.push({nodeType: 3, textContent: inside})
        open.at(-1).childNodes.push(node)
      } else if (!name) {
        if (token === '<' || !token.startsWith('<'))
          open.at(-1).childNodes.push({nodeType: 3, textContent: decoded(token)})
      } else if (closing) {
        const at = open.findLastIndex(node => node.localName === name.toLowerCase())
        if (at > 0) open.length = at
      } else {
        const attributes = {}
        for (const [, key, value] of rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attributes[key] = decoded(value ?? '')
        const node = element(name.toLowerCase(), attributes)
        open.at(-1).childNodes.push(node)
        if (!VOID.includes(node.localName)) open.push(node)
      }
    }
    return {body}
  }
}
