// @ts-check
// The calm viewer: the picture takes the page, one small bar floats over it and goes away, and the rest sits behind ⋯.
// The still picture and the live canvas are one surface, so that the hands and the keys notice no change between them.
import {phoneKeys} from './desktop-touch.js'

const resting = 2500
const near = 72

/** Wraps the still picture. Returns the surface, or the picture itself where there is nothing to wrap it in. */
export function desktopSurface(image, document) {
  const parent = image.parentElement
  if (!parent?.insertBefore) return {surface: image, canvas: undefined}
  const surface = document.createElement('div')
  surface.className = 'desk-screen'
  surface.tabIndex = 0
  surface.setAttribute('role', 'application')
  surface.setAttribute('aria-label', image.getAttribute('aria-label') || image.alt || 'Shared screen')
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  parent.insertBefore(surface, image)
  image.tabIndex = -1
  surface.append(image, canvas)
  return {surface, canvas}
}

/**
 * The clipboard moves only on a press or a key of the person, as text, and is kept nowhere.
 * `send(text)` sets the Mac's clipboard and pastes; `send()` answers with what is copied there.
 */
export function deskClipboard({clipboard, Item, send, say}) {
  return {
    async copy(first) {
      const asked = first ? first().then(() => send()) : send()
      const text = asked.then(reply => {
        if (!reply?.text) throw new Error('Nothing is copied on the Mac.')
        return reply.text
      })
      let written
      try {
        // Safari writes only inside the press: it is handed the text that is still to come.
        if (Item && clipboard?.write) {
          const blob = text.then(words => new globalThis.Blob([words], {type: 'text/plain'}))
          written = clipboard.write([new Item({'text/plain': blob})])
        } else written = text.then(words => clipboard.writeText(words))
        written.catch(() => {})
        await text
      } catch (error) {
        return say(error.message)
      }
      try {
        await written
        say('Copied from Mac.')
      } catch {
        say('Allow copying in this browser, then press Copy again.')
      }
    },
    async paste(given) {
      let text = given
      if (text === undefined) {
        try {
          text = await clipboard.readText()
        } catch {
          return say('Allow pasting in this browser, then press Paste again.')
        }
      }
      if (!text) return say('There is nothing to paste.')
      try {
        await send(text)
        say('Pasted to Mac.')
      } catch (error) {
        say(error.message)
      }
    }
  }
}

/** A share that was lost comes back by itself: after 1, 2, 4 and then every 8 s, for two minutes. */
export function reconnector({attempt, gaveUp, now = Date.now, later = setTimeout, cancel = clearTimeout}) {
  let timer
  let since = 0
  let tries = 0
  let running = false
  function stop() {
    running = false
    cancel(timer)
  }
  function next() {
    timer = later(
      () => {
        if (now() - since >= 120000) {
          stop()
          return gaveUp()
        }
        // Where the page cannot ask now, hidden for one, the try does not count.
        if (attempt() !== false) tries++
        next()
      },
      1000 * Math.min(8, 2 ** tries)
    )
  }
  return {
    start() {
      stop()
      since = now()
      tries = 0
      running = true
      next()
    },
    stop,
    get running() {
      return running
    }
  }
}

const make = (document, tag, className, text) => {
  const el = document.createElement(tag)
  el.className = className
  if (tag === 'button') el.type = 'button'
  if (text !== undefined) el.textContent = text
  return el
}

/** Builds the floating bar and the ⋯ menu around the viewer's own controls. */
export function desktopViewer({host, surface, send, hands, clipboard, mac, lockable = mac, say}) {
  const document = host.ownerDocument
  const view = document.defaultView
  const bar = host.querySelector('.live-bar')
  const stage = host.querySelector('.live-stage')
  const picture = host.querySelector('.live-picture')
  const tools = host.querySelector('.live-tools')
  const feedback = host.querySelector('#live-feedback')
  const terminal = host.querySelector('#live-terminal')
  const deck = host.querySelector('#live-keyboard')
  const toggle = host.querySelector('#live-key')
  const coarse = !!view.matchMedia?.('(pointer: coarse)').matches
  const stop = bar.querySelector('[data-do="assist-stop"]')
  const state = make(document, 'span', 'desk-state', 'Live')
  state.setAttribute('role', 'status')
  const button = (label, run) => {
    const el = make(document, 'button', 'btn', label)
    el.onclick = run
    return el
  }
  let timer
  const menu = make(document, 'div', 'desk-more')
  menu.hidden = true
  const more = button('⋯', () => open(menu.hidden))
  more.setAttribute('aria-label', 'More')
  more.setAttribute('aria-expanded', 'false')
  function open(wanted) {
    menu.hidden = !wanted
    more.setAttribute('aria-expanded', String(wanted))
    show()
  }
  function show() {
    bar.classList.remove('gone')
    handle.hidden = true
    view.clearTimeout(timer)
    if (coarse) return
    timer = view.setTimeout(() => {
      if (menu.hidden && !bar.contains(document.activeElement)) bar.classList.add('gone')
    }, resting)
  }
  let passing
  const handle = button('⌃', () => show())
  handle.className = 'desk-handle'
  handle.setAttribute('aria-label', 'Show the controls')
  handle.hidden = true

  const full = button('Full view', () => {
    if (document.fullscreenElement) return void document.exitFullscreen()
    if (!host.requestFullscreen) return void host.classList.toggle('desk-full')
    void host.requestFullscreen({navigationUI: 'hide'}).then(() => {
      // Where the browser can give Esc to the page, the Mac gets it and a held Esc leaves.
      void view.navigator.keyboard?.lock?.(['Escape'])
      say('Hold Esc to leave full view.')
      view.setTimeout(() => say(''), 3000)
    })
  })
  const size = button('Actual size', () => {
    const actual = !host.classList.contains('desk-actual')
    host.classList.toggle('desk-actual', actual)
    size.textContent = actual ? 'Fit' : 'Actual size'
    zoom({scale: 1, x: 0, y: 0})
  })
  let zoomed = {scale: 1, x: 0, y: 0}
  function zoom(next) {
    if (!next) return zoomed
    zoomed = next
    surface.style.transform = next.scale > 1 ? `translate(${next.x}px, ${next.y}px) scale(${next.scale})` : ''
  }
  const copy = button('Copy', () => void clipboard.copy())
  const paste = button('Paste', () => void clipboard.paste())
  const lock = button('Lock Mac', () => {
    open(false)
    send({op: 'key', key: 'q', mods: ['ctrl', 'cmd']})
  })
  bar.insertBefore(state, stop)
  if (mac) bar.insertBefore(copy, stop)
  if (mac) bar.insertBefore(paste, stop)
  bar.insertBefore(full, stop)
  bar.insertBefore(more, stop)
  menu.append(size, ...(lockable ? [lock] : []))
  if (tools) menu.append(tools)
  if (terminal) menu.append(terminal)
  stage.append(menu, handle)

  if (coarse && deck && toggle) {
    const keys = phoneKeys(deck, send, document)
    toggle.onclick = () => {
      open(false)
      keys.show(!keys.open)
      toggle.setAttribute('aria-expanded', String(keys.open))
    }
    if (!view.localStorage?.getItem('luma-touch-hint')) {
      say('Tap to click. Two fingers scroll. Pinch to zoom.')
      view.localStorage?.setItem('luma-touch-hint', '1')
    }
  }

  stage.addEventListener('pointermove', e => {
    const box = stage.getBoundingClientRect()
    if (e.pointerType === 'mouse' && (!bar.classList.contains('gone') || e.clientY - box.top < near)) show()
    // At actual size the picture follows the pointer at its edges.
    if (e.pointerType !== 'mouse' || !host.classList.contains('desk-actual')) return
    const room = picture.getBoundingClientRect()
    const push = (at, from, to) => (at < from + 48 ? -24 : at > to - 48 ? 24 : 0)
    picture.scrollBy(push(e.clientX, room.left, room.right), push(e.clientY, room.top, room.bottom))
  })
  surface.addEventListener('pointerdown', e => {
    if (!menu.hidden) open(false)
    // On a phone the bar goes with the first touch of the picture, and the handle brings it back.
    if (coarse && e.pointerType === 'touch') {
      bar.classList.add('gone')
      handle.hidden = false
    }
  })
  bar.addEventListener('focusin', show)
  host.addEventListener('keydown', e => {
    if (e.key === 'Tab') show()
    if (e.key === 'Escape' && !menu.hidden) {
      e.stopPropagation()
      open(false)
      more.focus()
    }
  })

  // ⌘V here pastes what is copied here; ⌘C and ⌘X on the Mac also copy here.
  picture.addEventListener(
    'keydown',
    e => {
      if (!mac || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      // The browser is left to paste, so that it hands over the text without asking.
      if (key === 'v') e.stopPropagation()
      else if (key === 'c' || key === 'x') {
        const after = new Promise(done => view.setTimeout(done, 100))
        void clipboard.copy(async () => {
          await after
          while (hands()?.busy) await new Promise(done => view.setTimeout(done, 100))
          await new Promise(done => view.setTimeout(done, 300))
        })
      }
    },
    true
  )
  const pasted = e => {
    if (!surface.isConnected) return document.removeEventListener('paste', pasted)
    if (!mac || document.activeElement !== surface) return
    e.preventDefault()
    void clipboard.paste(e.clipboardData?.getData('text/plain') || '')
  }
  document.addEventListener('paste', pasted)
  show()

  // Where the picture stands without its zoom.
  function box() {
    const r = surface.getBoundingClientRect()
    return {left: r.left - zoomed.x, top: r.top - zoomed.y, width: surface.offsetWidth, height: surface.offsetHeight}
  }
  return {
    zoom,
    box,
    /** Green while the picture is live, amber while it arrives more slowly. */
    state(live) {
      const words = live ? 'Live' : 'Slower connection.'
      if (state.textContent !== words) state.textContent = words
      state.classList.toggle('slow', !live)
    },
    /** A problem brings the bar back. What only informs goes again after a few seconds. */
    problem() {
      show()
      view.clearTimeout(passing)
      feedback.classList.remove('gone')
      passing = view.setTimeout(() => {
        if (!feedback.textContent.endsWith('…') && !feedback.querySelector('button')) feedback.classList.add('gone')
      }, 5000)
    }
  }
}
