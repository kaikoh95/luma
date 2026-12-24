// The real tab of step 3: tabs in a browser that Luma starts itself, each bound to a handle and a generation,
// and no page of that browser reaches a surface of Luma. It never attaches to the person's browser and it presses
// nothing.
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

// The second barrier: a proxy that every context uses, one for each browser. The guard never sees a speculative load
// or a WebSocket. The gate sees their connections, and opens none to a host and port that surfaces refuses. It reads
// no TLS.
function openGate(surfaces, connect) {
  const sockets = new Set()
  const keep = socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
  }
  // A request without CONNECT is plain HTTP or a mistake, and gets no answer.
  const server = http.createServer(request => request.socket.destroy())
  server.on('connection', keep)
  // Bytes that are no HTTP: Node would answer 400 by itself.
  server.on('clientError', (error, socket) => socket.destroy())
  server.on('connect', (request, client, head) => {
    const refuse = () => client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    let upstream
    try {
      const host = /^([^:]+):443$/.exec(request.url)?.[1]
      if (!host || surfaces.address('https://' + request.url).ok !== true) return refuse()
      upstream = connect(443, host)
    } catch {
      return refuse()
    }
    keep(upstream)
    client.on('close', () => upstream.destroy())
    upstream.once('error', refuse)
    upstream.once('connect', () => {
      upstream.off('error', refuse)
      // After a clean end the pipe ends the client once its bytes are written. A destroy would throw them away. The pipe
      // has let go of the client by then, so it is read on, or its end is never seen and its socket stays.
      upstream.on('close', failed => {
        if (failed) client.destroy()
        else client.resume()
      })
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(client).pipe(upstream)
    })
  })
  const close = () => {
    server.close()
    sockets.forEach(socket => socket.destroy())
  }
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve({address: 'http://127.0.0.1:' + server.address().port, close}))
  })
}

export function createTabs({start, surfaces, newId, device, connect = (port, host) => net.connect(port, host)}) {
  const held = new Map(),
    ends = new Set()
  let running = null,
    closing = null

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
      const gate = await openGate(surfaces, connect)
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
      lease = null,
      gone = false
    const end = () => {
      if (gone) return
      gone = true
      ends.delete(end)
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
      const handle = newId('tab_'),
        owner = structuredClone(actor)
      lease = createTab({workspace, actor: owner, device, profile: newId('profile_'), handle})
      held.set(
        handle,
        Object.freeze({handle, page, cdp, lease, workspace, actor: owner, address: () => page.url(), live: () => !gone})
      )
      return {ok: true, tab: handle, revision: lease.target().generation, address: page.url()}
    } catch (error) {
      return await drop(String(error?.message).includes('ERR_BLOCKED_BY_CLIENT') ? 'unsupported' : 'busy')
    }
  }

  return Object.freeze({
    open,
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
