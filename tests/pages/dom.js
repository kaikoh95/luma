// The few parts of a document that the card and the band use. view() brings every watched end into view.
export const flush = async () => {
  for (let turn = 0; turn < 10; turn++) await new Promise(done => setImmediate(done))
}

// One simple selector: a tag, then classes, an ID and attributes with or without a value.
const SIMPLE = /^([a-z][\w-]*)?((?:\.[\w-]+|#[\w-]+|\[[\w-]+(?:=(?:"[^"]*"|[^\]]*))?\])*)$/
const camel = name => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())

// markup: innerHTML is read into nodes, and a class or a data attribute that is set shows in className and dataset.
export function fakeDocument({markup = false} = {}) {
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
    // What an attribute of a selector reads: the property where the node keeps it as one.
    held(name) {
      if (name === 'class') return this.className || undefined
      if (name === 'hidden' || name === 'disabled') return this[name] ? '' : undefined
      if (name.startsWith('data-')) return this.dataset[camel(name.slice(5))] ?? this.attributes[name]
      return this.attributes[name]
    }
    // Class, tag and [data-name] selectors, a tag with classes and attributes such as button[data-x="y"], and a
    // comma list of them.
    matches(selector) {
      return selector.split(',').some(one => {
        if (one.startsWith('#')) return this.id === one.slice(1)
        if (/^\.[^.[#]+$/.test(one)) return this.className.split(' ').includes(one.slice(1))
        if (/^\[data-[^=\]]+\]$/.test(one) && this.dataset[one.slice(6, -1)] !== undefined) return true
        const parts = SIMPLE.exec(one.trim())
        if (!parts) return this.tag === one
        if (parts[1] && this.tag !== parts[1]) return false
        return (parts[2].match(/\.[\w-]+|#[\w-]+|\[[^\]]*\]/g) ?? []).every(part => {
          if (part[0] === '.') return this.className.split(' ').includes(part.slice(1))
          if (part[0] === '#') return this.id === part.slice(1)
          const [name, value] = part.slice(1, -1).split(/=(.*)/s)
          const has = this.held(name)
          return has !== undefined && (value === undefined || String(has) === value.replace(/^"|"$/g, ''))
        })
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
      if (!markup) return
      if (name === 'class') this.className = String(value)
      else if (name === 'id') this.id = String(value)
      else if (name === 'hidden' || name === 'disabled') this[name] = true
      else if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = String(value)
    }
    hasAttribute(name) {
      return name in this.attributes
    }
    get innerHTML() {
      return this.html ?? ''
    }
    // Tags with their attributes, quoted or bare, and the text between them. Without markup it is kept as written.
    set innerHTML(text) {
      this.html = text
      if (!markup) return
      this.replaceChildren()
      const open = [this]
      for (const [token, closing, name, rest] of String(text).matchAll(MARKUP)) {
        if (!name) open.at(-1).append(decoded(token))
        else if (closing) {
          const at = open.findLastIndex(node => node.tag === name.toLowerCase())
          if (at > 0) open.length = at
        } else {
          const node = new Node(name.toLowerCase())
          for (const [, key, two, one, bare] of rest.matchAll(/([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g))
            node.setAttribute(key, decoded(two ?? one ?? bare ?? ''))
          open.at(-1).append(node)
          if (!VOID.includes(node.tag) && !rest.endsWith('/')) open.push(node)
        }
      }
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
const MARKUP = /<(\/?)([\w-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</g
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
