// A browser, its pages and the server of the gate, all in memory: no port, no process and no network.
// createTabs of hub/engine-browser.js runs over it.
import {EventEmitter} from 'node:events'
import {createTabs} from '../../hub/engine-browser.js'
import {createSurfaces} from '../../hub/engine-surfaces.js'

export const workspace = 'ws_1'
export const owner = {
  kind: 'coordinator',
  id: 'surface_app',
  account: 'account_1',
  machine: 'machine_1',
  grant: 'none',
  origin: 'none'
}
export const shop = 'https://shop.example.com/cart'
export const portal = 'https://luma.example.com'

export class Socket extends EventEmitter {
  destroyed = false
  writable = true
  written = []
  write(bytes) {
    this.written.push(String(bytes))
    return true
  }
  end(bytes) {
    if (bytes) this.written.push(String(bytes))
    this.writable = false
  }
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.writable = false
    this.emit('close')
  }
  resume() {}
  pipe(to) {
    return to
  }
}

function fakePage() {
  const page = new EventEmitter()
  const state = {
    url: 'about:blank',
    title: 'Cart',
    text: 'Your cart',
    controls: new Set(),
    // What arrived at the page, in order.
    log: [],
    picture: () => 'x'.repeat(1000),
    frames: [],
    closed: false,
    onInput: null,
    // Controls that are there and take no input, and controls that the page holds twice.
    disabled: new Set(),
    twice: new Set(),
    // While true no input is answered: the browser has it and says nothing.
    silent: false,
    // Each input message that was handed to the browser, answered or not.
    sent: []
  }
  const names = []
  const point = name => {
    if (!names.includes(name)) names.push(name)
    return {x: names.indexOf(name) * 20 + 10, y: 10}
  }
  const main = {
    url: () => state.url,
    parentFrame: () => null,
    evaluate: async (_, most) => ({text: state.text.slice(0, most), length: state.text.length})
  }
  const arrived = entry => {
    state.log.push(entry)
    state.onInput?.(entry)
  }
  const cdp = {
    async send(method, args) {
      if (method.startsWith('Input.')) state.sent.push(args.type ?? method)
      if (method.startsWith('Input.') && state.silent) return new Promise(() => {})
      if (method === 'Input.insertText') arrived(`type ${args.text}`)
      if (method === 'Input.dispatchMouseEvent' && args.type === 'mouseReleased')
        arrived(`click ${names[(args.x - 10) / 20] ?? `${args.x},${args.y}`}`)
      if (method === 'Input.dispatchMouseEvent' && args.type === 'mouseWheel') arrived(`scroll ${args.deltaY}`)
      if (method === 'Page.getLayoutMetrics')
        return {cssVisualViewport: {pageX: 0, pageY: 0, clientWidth: 1280, clientHeight: 800}}
      if (method === 'Page.captureScreenshot') return {data: state.picture(args)}
      return {}
    }
  }
  Object.assign(page, {
    state,
    cdp,
    point,
    url: () => state.url,
    title: async () => state.title,
    mainFrame: () => main,
    frames: () => [main, ...state.frames],
    viewportSize: () => ({width: 1280, height: 800}),
    keyboard: {press: async key => arrived(`key ${key}`)},
    async goto(address) {
      state.url = address
    },
    getByRole(role, {name}) {
      return {
        count: async () => (state.twice.has(name) ? 2 : state.controls.has(name) ? 1 : 0),
        isVisible: async () => true,
        isEnabled: async () => !state.disabled.has(name),
        evaluate: async () => point(name)
      }
    },
    // The page moves on by itself, or by a click.
    navigate(address) {
      state.url = address
      page.emit('framenavigated', main)
    }
  })
  return page
}

// goto(page, address) stands for the load: it may move state.url, as a redirect does, or throw.
// failStarts is the number of starts that fail first. surfaces(real) may wrap the shipped surfaces.
export function fakeTabs({resolve = null, connect, goto, failStarts = 0, surfaces: wrap} = {}) {
  const newServer = () => {
    const server = new EventEmitter()
    return Object.assign(server, {
      closed: false,
      listen: (_port, _host, done) => done(),
      address: () => ({port: 1}),
      close() {
        server.closed = true
      }
    })
  }
  const servers = [newServer()]
  let served = 0,
    starts = 0
  const pages = []
  const browsers = []
  const newBrowser = () => {
    const events = new EventEmitter()
    const guard = new EventEmitter()
    // What the guard told the browser, in order.
    const replies = []
    let connected = true
    const browser = {
      replies,
      closed: false,
      isConnected: () => connected,
      once: (name, fn) => events.once(name, fn),
      close: async () => {
        browser.closed = true
        browser.disconnect()
      },
      disconnect() {
        if (!connected) return
        connected = false
        events.emit('disconnected')
      },
      // The browser holds one request back and asks the guard about it.
      pause(requestId, url) {
        guard.emit('Fetch.requestPaused', {requestId, request: {url}})
      },
      newBrowserCDPSession: async () => ({
        on: (name, fn) => guard.on(name, fn),
        send: async (method, args) => {
          replies.push([method, args])
          return {}
        }
      }),
      async newContext() {
        const page = fakePage()
        if (goto) page.goto = async address => goto(page, address)
        const context = new EventEmitter()
        // A window that the page opens: the context hears of it.
        page.openWindow = () => {
          const other = {closed: false}
          other.close = async () => {
            other.closed = true
          }
          context.emit('page', other)
          return other
        }
        return {
          on: (name, fn) => context.on(name, fn),
          newPage: async () => {
            pages.push(page)
            context.emit('page', page)
            return page
          },
          newCDPSession: async () => page.cdp,
          close: async () => {
            page.state.closed = true
          }
        }
      }
    }
    browsers.push(browser)
    return browser
  }
  const real = createSurfaces({portal})
  const surfaces = wrap ? wrap(real) : real
  let ids = 0
  // The made-up browser and server by themselves, for a caller that makes its own createTabs.
  const start = async () => {
    starts++
    if (starts <= failStarts) throw new Error('no browser')
    return newBrowser()
  }
  const serve = handler => {
    const server = served++ ? servers[servers.push(newServer()) - 1] : servers[0]
    server.on('request', handler)
    return server
  }
  const tabs = createTabs({
    start,
    surfaces,
    newId: prefix => prefix + ++ids,
    device: 'machine_1',
    resolve,
    connect,
    serve
  })
  return {
    tabs,
    start,
    serve,
    surfaces,
    pages,
    browsers,
    servers,
    server: servers[0],
    starts: () => starts,
    async open(address = shop) {
      const opened = await tabs.open({address, workspace, actor: owner})
      return {...opened, page: pages.at(-1)}
    }
  }
}
