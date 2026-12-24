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
    onInput: null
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
        count: async () => (state.controls.has(name) ? 1 : 0),
        isVisible: async () => true,
        isEnabled: async () => true,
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

export function fakeTabs({resolve = null, connect} = {}) {
  const server = new EventEmitter()
  Object.assign(server, {listen: (_port, _host, done) => done(), address: () => ({port: 1}), close() {}})
  const pages = []
  const browser = {
    isConnected: () => true,
    once() {},
    close: async () => {},
    newBrowserCDPSession: async () => ({on() {}, send: async () => ({})}),
    async newContext() {
      const page = fakePage()
      return {
        on() {},
        newPage: async () => {
          pages.push(page)
          return page
        },
        newCDPSession: async () => page.cdp,
        close: async () => {
          page.state.closed = true
        }
      }
    }
  }
  const surfaces = createSurfaces({portal})
  let ids = 0
  const tabs = createTabs({
    start: async () => browser,
    surfaces,
    newId: prefix => prefix + ++ids,
    device: 'machine_1',
    resolve,
    connect,
    serve: () => server
  })
  return {
    tabs,
    surfaces,
    pages,
    server,
    async open(address = shop) {
      const opened = await tabs.open({address, workspace, actor: owner})
      return {...opened, page: pages.at(-1)}
    }
  }
}
