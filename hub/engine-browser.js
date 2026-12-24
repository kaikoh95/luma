// The real tab of step 3: tabs in a browser that Luma starts itself, each bound to a handle and a generation,
// and no page of that browser reaches a surface of Luma. It never attaches to the person's browser and it presses
// nothing.
// @ts-check
import http from 'node:http'
import net from 'node:net'
import {createTab} from './engine-tab.js'

const environment = [
  'HOME',
  'PATH',
  'USER',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'SystemRoot',
  'WINDIR',
  'USERPROFILE',
  'LOCALAPPDATA',
  'TEMP',
  'TMP'
]

/** @param {{args?: string[], executablePath?: string}} [options] */
export async function startChromium({args = [], executablePath} = {}) {
  const {chromium} = await import('playwright-core')
  return chromium.launch({
    headless: true,
    chromiumSandbox: true,
    timeout: 15000,
    args,
    executablePath,
    env: Object.fromEntries(
      environment.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])
    )
  })
}

const no = code => ({ok: false, code})
const ignore = () => {}

// What the gate's look-up and connection have together, and what a tab has for one answer of its page.
const connectMs = 15_000,
  answerMs = 5_000
// The bytes of a browser that are kept while its connection is being made.
const mostEarly = 65_536
// A picture of a tab: at most this wide and this long. First less quality, then less size.
const mostWide = 1280,
  mostData = 144_000
const shots = [
  [70, 1],
  [45, 1],
  [25, 1],
  [40, 0.6],
  [25, 0.5],
  [20, 0.35],
  [10, 0.25]
]

async function answered(promise) {
  let late
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        late = setTimeout(() => reject(new Error('no_answer')), answerMs)
      })
    ])
  } finally {
    clearTimeout(late)
  }
}

// Hands one input of the person to the page. x and y are 0 to 1 of the viewport.
function touched({page, cdp}, {op, x, y, dy, text, key}) {
  if (op === 'type') return [cdp.send('Input.insertText', {text})]
  if (op === 'key') return [page.keyboard.press(key)]
  const {width, height} = page.viewportSize()
  const at = {x: Math.min(x * width, width - 1), y: Math.min(y * height, height - 1)}
  if (op === 'scroll') return [cdp.send('Input.dispatchMouseEvent', {type: 'mouseWheel', ...at, deltaX: 0, deltaY: dy})]
  const button = {...at, button: 'left', clickCount: 1}
  return [
    cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...at}),
    cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', ...button}),
    cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', ...button})
  ]
}

// The second barrier: a proxy that every context uses, one for each browser. The guard never sees a speculative load
// or a WebSocket. The gate sees their connections, and opens none to a host and port that surfaces refuses. It reads
// no TLS. A name is looked up here, once, and the connection goes to the address that came back.
function openGate(surfaces, resolve, connect, serve) {
  const sockets = new Set()
  const keep = socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
  }
  // A request without CONNECT is plain HTTP or a mistake, and gets no answer.
  const server = serve(request => request.socket.destroy())
  server.on('connection', keep)
  // Bytes that are no HTTP: Node would answer 400 by itself.
  server.on('clientError', (error, socket) => socket.destroy())
  server.on('connect', (request, client, head) => {
    const refuse = () => {
      if (client.writable) client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    }
    let host
    try {
      host = /^([^:]+):443$/.exec(String(request.url))?.[1]
      if (!host || !resolve || surfaces.address('https://' + String(request.url)).ok !== true) return refuse()
    } catch {
      return refuse()
    }
    let upstream
    const drop = () => {
      upstream?.destroy()
      client.destroy()
    }
    const late = setTimeout(drop, connectMs)
    // Read on, or the end of a browser that gives up is never seen.
    const early = [head]
    let size = head.length
    const collect = chunk => {
      early.push(chunk)
      size += chunk.length
      if (size > mostEarly) drop()
    }
    client.on('data', collect)
    client.on('end', drop)
    client.once('close', () => {
      clearTimeout(late)
      upstream?.destroy()
    })
    const join = async () => {
      const address = await resolve(host)
      // The browser may have given up meanwhile, or the time may be over: then nothing is opened.
      if (client.destroyed || !client.writable) return
      upstream = connect(443, address)
      keep(upstream)
      upstream.once('error', refuse)
      upstream.once('connect', () => {
        if (client.destroyed || !client.writable) return upstream.destroy()
        clearTimeout(late)
        client.off('data', collect)
        client.off('end', drop)
        upstream.off('error', refuse)
        // After a clean end the pipe ends the client once its bytes are written. A destroy would throw them away. The pipe
        // has let go of the client by then, so it is read on, or its end is never seen and its socket stays.
        upstream.on('close', failed => {
          if (failed) client.destroy()
          else client.resume()
        })
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        upstream.write(Buffer.concat(early))
        upstream.pipe(client).pipe(upstream)
      })
    }
    join().catch(refuse)
  })
  const close = () => {
    server.close()
    sockets.forEach(socket => socket.destroy())
  }
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () =>
      resolve({
        address: 'http://127.0.0.1:' + /** @type {import('node:net').AddressInfo} */ (server.address()).port,
        close
      })
    )
  })
}

export function createTabs({
  start,
  surfaces,
  newId,
  device,
  resolve = null,
  connect = (port, host) => net.connect(port, host),
  serve = handler => http.createServer(handler)
}) {
  const held = new Map(),
    ends = new Set(),
    closers = new Map()
  let running = /** @type {any} */ (null),
    closing = /** @type {any} */ (null)

  // One Fetch session of the whole browser. A session of one page does not see a new window, and route() does not
  // see the second request of a redirect.
  async function guard(browser) {
    const session = await browser.newBrowserCDPSession()
    session.on('Fetch.requestPaused', ({requestId, request}) => {
      let allowed = false
      try {
        allowed = /^(data|blob):/i.test(request.url) || surfaces.address(request.url).ok === true
      } catch {
        /* refused */
      }
      // The page may have gone before the reply.
      session
        .send(
          allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
          allowed ? {requestId} : {requestId, errorReason: 'BlockedByClient'}
        )
        .catch(ignore)
    })
    await session.send('Fetch.enable', {patterns: [{urlPattern: '*'}]})
  }

  // One browser and its gate for all tabs, and new ones only after that browser has gone.
  function barred() {
    if (running) return running
    const starting = (async () => {
      const gate = await openGate(surfaces, resolve, connect, serve)
      let browser
      try {
        browser = await start()
        await guard(browser)
        if (!browser.isConnected()) throw new Error('The browser has gone')
      } catch (error) {
        await browser?.close().catch(ignore)
        gate.close()
        throw error
      }
      browser.once('disconnected', () => {
        gate.close()
        if (running === starting) running = null
        ends.forEach(end => end())
      })
      return {browser, gate: gate.address}
    })()
    running = starting
    starting.catch(() => {
      if (running === starting) running = null
    })
    return starting
  }

  async function open({address, workspace, actor}) {
    if (closing) return no('busy')
    const asked = surfaces.address(address)
    if (!asked.ok) return no(asked.code)
    let context,
      handle = null,
      lease = /** @type {any} */ (null),
      gone = false
    const end = () => {
      if (gone) return
      gone = true
      ends.delete(end)
      // It leaves the map at once. Who holds the object of held still reads live() false.
      held.delete(handle)
      closers.delete(handle)
      lease?.close()
      // A page that has closed or crashed leaves nothing to keep its context for.
      context.close().catch(ignore)
    }
    const drop = async code => {
      ends.delete(end)
      await context?.close().catch(ignore)
      return no(code)
    }
    try {
      const {browser, gate} = await barred()
      context = await browser.newContext({
        acceptDownloads: false,
        serviceWorkers: 'block',
        viewport: {width: 1280, height: 800},
        permissions: [],
        // Written out: without it Chromium goes past any proxy to 127.0.0.1 and localhost.
        proxy: {server: gate, bypass: '<-loopback>'}
      })
      const page = await context.newPage()
      context.on('page', other => {
        if (other !== page) other.close().catch(ignore)
      })
      page.on('framenavigated', frame => {
        if (frame === page.mainFrame()) lease?.navigate()
      })
      page.on('close', end)
      page.on('crash', end)
      ends.add(end)
      page.on('dialog', dialog => dialog.dismiss().catch(ignore))
      page.on('download', download => download.cancel().catch(ignore))
      const cdp = await context.newCDPSession(page)
      await page.goto(address, {waitUntil: 'domcontentloaded', timeout: 15000})
      if (!surfaces.address(page.url()).ok) return await drop('unsupported')
      if (gone || closing || !browser.isConnected()) return await drop('busy')
      handle = newId('tab_')
      const owner = structuredClone(actor)
      lease = createTab({workspace, actor: owner, device, profile: newId('profile_'), handle})
      held.set(
        handle,
        Object.freeze({handle, page, cdp, lease, workspace, actor: owner, address: () => page.url(), live: () => !gone})
      )
      closers.set(handle, end)
      return {ok: true, tab: handle, revision: lease.target().generation, address: page.url()}
    } catch (error) {
      return await drop(String(error?.message).includes('ERR_BLOCKED_BY_CLIENT') ? 'unsupported' : 'busy')
    }
  }

  async function frame(handle) {
    const tab = held.get(handle)
    const passes = () => !!tab && tab.live() && surfaces.address(tab.address()).ok === true
    if (!passes()) return null
    try {
      const {cssVisualViewport: view} = await answered(tab.cdp.send('Page.getLayoutMetrics'))
      for (const [quality, part] of shots) {
        const scale = Math.min(1, mostWide / view.clientWidth) * part
        const {data} = await answered(
          tab.cdp.send('Page.captureScreenshot', {
            format: 'jpeg',
            quality,
            clip: {x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale}
          })
        )
        if (!passes()) return null
        if (data.length <= mostData)
          return {data, width: Math.round(view.clientWidth * scale), height: Math.round(view.clientHeight * scale)}
      }
    } catch {
      /* no picture */
    }
    return null
  }

  // An input of the person who took the tab over: the questions of an input of a task without may, then one send.
  async function touch(handle, {target, seq, input}) {
    const tab = held.get(handle)
    if (!tab?.live()) return no('not_found')
    if (!surfaces.address(tab.address()).ok) return no('unsupported')
    const taken = tab.lease.input({target, seq, value: input.op})
    if (!taken.ok) return no(taken.code)
    if (!taken.applied) return {ok: true, applied: false}
    try {
      await answered(Promise.all(touched(tab, input)))
    } catch {
      return no(input.op === 'key' ? 'invalid_input' : 'busy')
    }
    return {ok: true, applied: true}
  }

  return Object.freeze({
    open,
    frame,
    touch,
    list: () =>
      [...held.values()].map(tab => {
        const address = surfaces.address(tab.address())
        return {
          tab: tab.handle,
          revision: tab.lease.target().generation,
          origin: address.ok ? address.origin : null,
          live: tab.live()
        }
      }),
    closeTab(handle) {
      const end = closers.get(handle)
      end?.()
      return !!end
    },
    held: handle => held.get(handle) ?? null,
    takeover(handle, by) {
      const tab = held.get(handle)
      if (!tab) return no('not_found')
      const taken = tab.lease.takeover(by)
      return taken.ok ? {ok: true, revision: tab.lease.target().generation} : no(taken.code)
    },
    show(handle) {
      const tab = held.get(handle)
      return tab ? {address: tab.address(), revision: tab.lease.target().generation, live: tab.live()} : null
    },
    close() {
      closing ??= (async () => {
        ends.forEach(end => end())
        const last = await running?.catch(() => null)
        await last?.browser.close().catch(ignore)
      })()
      return closing
    }
  })
}
