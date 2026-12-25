// The few parts of a document that the card and the band use. view() brings every watched end into view.
export const flush = async () => {
  for (let turn = 0; turn < 10; turn++) await new Promise(done => setImmediate(done))
}

// What stands at the top of a selector: it is cut at `cut` outside brackets alone.
function cutOutside(text, cut) {
  const parts = ['']
  let depth = 0
  for (const sign of text) {
    if (sign === '(' || sign === '[') depth++
    if (sign === ')' || sign === ']') depth--
    if (!depth && cut.includes(sign)) parts.push(...(sign === '>' ? ['>', ''] : ['']))
    else parts[parts.length - 1] += sign
  }
  return parts
}
const camel = name => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())
const states = {hidden: 'hidden', disabled: 'disabled', checked: 'checked', inert: 'inert', open: 'open'}
const fields = {...states, readonly: 'readOnly', value: 'value', type: 'type', name: 'name', id: 'id'}
const entities = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0'}
const decoded = text =>
  text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, name) =>
    name[0] === '#'
      ? String.fromCodePoint(name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)))
      : (entities[name] ?? all)
  )
const closed = new Set(['input', 'br', 'hr', 'img', 'source'])

// With markup true a node parses what is set as its innerHTML, children are elements alone, a text field keeps a
// selection, and a selector may have attributes, states, :is, :not and the two combinators of descent.
export function fakeDocument({markup = false} = {}) {
  const watchers = new Set()

  const attributeOf = (node, name) => {
    if (name in fields) return node[fields[name]] || node.attributes[name]
    if (name === 'class') return node.className
    if (name.startsWith('data-')) return node.attributes[name] ?? node.dataset[camel(name.slice(5))]
    return node.attributes[name]
  }
  function isOne(node, compound) {
    if (node.nodeType !== 1) return false
    const part =
      /([\w-]+|\*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]|:([\w-]+)(?:\(((?:[^()]|\([^()]*\))*)\))?/g
    for (const [, tag, id, name, attribute, value, state, inner] of compound.matchAll(part)) {
      if (tag && tag !== '*' && tag !== node.tag) return false
      if (id && node.id !== id) return false
      if (name && !node.className.split(' ').includes(name)) return false
      if (attribute) {
        const held = attributeOf(node, attribute)
        if (value === undefined ? held === undefined || held === false : String(held) !== value) return false
      }
      if (state === 'is' && !isAny(node, inner)) return false
      if (state === 'not' && isAny(node, inner)) return false
      if (state === 'focus' && document.activeElement !== node) return false
      if (state === 'checked' && !node.checked) return false
      if (state && !['is', 'not', 'focus', 'checked'].includes(state)) return false
    }
    return true
  }
  function isAny(node, selector) {
    return cutOutside(selector, ',').some(one => {
      const steps = cutOutside(one.trim().replace(/\s*>\s*/g, '>'), ' >').filter(Boolean)
      if (!steps.length) return false
      const fits = (at, last) => {
        if (!isOne(at, steps[last])) return false
        if (!last) return true
        if (steps[last - 1] === '>') return !!at.parentNode && fits(at.parentNode, last - 2)
        for (let up = at.parentNode; up; up = up.parentNode) if (fits(up, last - 1)) return true
        return false
      }
      return fits(node, steps.length - 1)
    })
  }
  function parsed(parent, text) {
    const open = [parent]
    const piece =
      /<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[^\s=>/]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g
    for (const [, end, tag, given, slash, words] of text.matchAll(piece)) {
      if (end) {
        const at = open.findLastIndex(node => node.tag === end.toLowerCase())
        if (at > 0) open.length = at
      } else if (tag) {
        const node = new Node(tag.toLowerCase())
        for (const [, name, double, single, bare] of given.matchAll(
          /([^\s=>/]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
        )) {
          const value = decoded(double ?? single ?? bare ?? '')
          node.attributes[name] = value
          if (name === 'class') node.className = value
          else if (name in states) node[states[name]] = true
          else if (name.startsWith('data-')) node.dataset[camel(name.slice(5))] = value
          else if (name === 'tabindex') node.tabIndex = Number(value)
          else if (name === 'maxlength') node.maxLength = Number(value)
          else if (!name.includes('-')) node[name === 'readonly' ? 'readOnly' : name] = name === 'readonly' || value
        }
        open.at(-1).append(node)
        if (!slash && !closed.has(node.tag)) open.push(node)
      } else if (words.trim()) open.at(-1).append(new Node('#text', decoded(words)))
    }
  }

  class Node {
    constructor(tag, text = '') {
      Object.assign(this, {tag, own: text, childNodes: [], parentNode: null, listeners: {}, attributes: {}})
      Object.assign(this, {className: '', disabled: false, hidden: false, style: {}, value: ''})
      Object.assign(this, {dataset: {}, checked: false})
      if (markup) this.getBoundingClientRect = () => ({top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0})
      if (markup && (tag === 'textarea' || tag === 'input')) {
        Object.assign(this, {selectionStart: 0, selectionEnd: 0, selectionDirection: 'none'})
      }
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
    get innerHTML() {
      return this.markup ?? ''
    }
    set innerHTML(text) {
      this.markup = String(text)
      if (!markup) return
      this.replaceChildren()
      parsed(this, this.markup)
    }
    // What a script sends: to the node's handler and listeners, and upwards where it bubbles.
    dispatchEvent(event) {
      // An event that was made by a script has no target until it is sent.
      if (event.target == null) Object.defineProperty(event, 'target', {value: this, configurable: true})
      this['on' + event.type]?.(event)
      for (let node = this; node; node = event.bubbles ? node.parentNode : null) {
        for (const run of node.listeners[event.type] ?? []) run(event)
      }
      return true
    }
    setSelectionRange(start, end, direction = 'none') {
      Object.assign(this, {selectionStart: start, selectionEnd: end, selectionDirection: direction})
    }
    setRangeText(text, start = this.selectionStart, end = this.selectionEnd, mode = 'preserve') {
      this.value = this.value.slice(0, start) + text + this.value.slice(end)
      if (mode === 'end') this.setSelectionRange(start + text.length, start + text.length)
    }
    // An event of the person, to the node's own listeners alone.
    dispatch(type, event = {}) {
      for (const run of this.listeners[type] ?? []) run({preventDefault() {}, stopPropagation() {}, ...event})
    }
    // The form that a field stands in, or the one it was given.
    get form() {
      return this.given ?? (this.parentNode?.closest ? this.parentNode.closest('form') : null)
    }
    set form(value) {
      this.given = value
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
        // A style sheet in the head loads at once, unless a test sets document.holdSheets and ends it itself.
        if (this === document.head && node.rel === 'stylesheet')
          queueMicrotask(() => document.holdSheets || node.dispatch('load'))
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
    before(node, ...more) {
      if (markup) for (const next of more) this.before(next)
      if (typeof node === 'string') node = new Node('#text', node)
      node.remove()
      node.parentNode = this.parentNode
      this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 0, node)
    }
    after(node, ...more) {
      if (markup) for (const next of more.reverse()) this.after(next)
      if (typeof node === 'string') node = new Node('#text', node)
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
    // A box is what document.box(node) says it is, for a list that measures its rows.
    getBoundingClientRect() {
      return {top: 0, left: 0, width: 0, height: 0, ...document.box?.(this)}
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
    get lastElementChild() {
      return this.childNodes.findLast(node => node.nodeType === 1) ?? null
    }
    get childElementCount() {
      return this.childNodes.filter(node => node.nodeType === 1).length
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
      if (markup) return isAny(this, selector)
      return selector.split(',').some(one => {
        if (one.startsWith('#')) return this.id === one.slice(1)
        if (one.startsWith('.')) return this.className.split(' ').includes(one.slice(1))
        if (one.startsWith('[data-')) return this.dataset[one.slice(6, -1)] !== undefined
        return this.tag === one
      })
    }
    get parentElement() {
      return this.parentNode?.nodeType === 1 ? this.parentNode : null
    }
    closest(selector) {
      return this.matches(selector) ? this : (this.parentNode?.closest(selector) ?? null)
    }
    querySelectorAll(selector) {
      return this.all().filter(node => node.matches(selector))
    }
    get children() {
      return markup ? this.childNodes.filter(node => node.nodeType === 1) : this.childNodes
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
    addEventListener(type, run, {signal} = {}) {
      this.listeners[type] ??= []
      this.listeners[type].push(run)
      signal?.addEventListener('abort', () => {
        this.listeners[type] = this.listeners[type].filter(one => one !== run)
      })
    }
    removeEventListener() {}
    click() {
      if (this.disabled) return
      const event = {preventDefault() {}, stopPropagation() {}, currentTarget: this}
      this.onclick?.(event)
      for (const run of this.listeners.click ?? []) run(event)
    }
    // With markup a class or a data attribute that is set shows in className and dataset, as in a browser.
    setAttribute(name, value) {
      this.attributes[name] = value
      if (!markup) return
      if (name === 'class') this.className = String(value)
      else if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = String(value)
    }
    hasAttribute(name) {
      return name in this.attributes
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

  // A watch of sizes that never fires: a test sets the sizes and sends the scroll itself.
  class Sizes {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const document = {
    hidden: false,
    activeElement: null,
    createElement: tag => new Node(tag),
    createElementNS: (space, tag) => new Node(tag),
    createTextNode: text => new Node('#text', text),
    // A fragment stands in the tree as one element that holds what it was given.
    createDocumentFragment: () => new Node('fragment'),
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
    defaultView: {
      IntersectionObserver: Observer,
      ResizeObserver: Sizes,
      requestAnimationFrame: run => (queueMicrotask(run), 0)
    },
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
