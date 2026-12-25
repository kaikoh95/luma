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
          // A write that is refused at once never takes the text: its failure is said below, not thrown twice.
          blob.catch(() => {})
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

/** What the computer's list of displays and windows offers in the Screen menu. */
export const targetsOf = ({screens = [], windows = []}) => ({displays: screens, windows})

/**
 * While the page draws the pointer itself, the Mac's is left out of the pictures: `choose` is told when that changes,
 * and each choice of the Screen menu says it again.
 */
export function macPointer(choose, drawn) {
  let left = false
  return {
    sync() {
      const want = !!drawn()
      if (!choose || want === left) return
      left = want
      choose({keep: true, pointer: !want}).catch(() => {
        left = !want
      })
    },
    view: next => (left ? {...next, pointer: false} : next)
  }
}

const make = (document, tag, className, text) => {
  const el = document.createElement(tag)
  el.className = className
  if (tag === 'button') el.type = 'button'
  if (text !== undefined) el.textContent = text
  return el
}

const words = {live: 'Live', slower: 'Slower', reconnecting: 'Reconnecting', stopped: 'Stopped'}
const corners = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/></svg>'

/**
 * Builds the floating bar and its two menus around the viewer's own controls. `screens()` lists what can be looked at
 * and `choose(view)` looks at it.
 */
export function desktopViewer({
  host,
  surface,
  name,
  icon,
  send,
  hands,
  clipboard,
  mac,
  lockable = mac,
  screens,
  choose,
  why = () => '',
  say
}) {
  const document = host.ownerDocument
  const view = document.defaultView
  const bar = host.querySelector('.live-bar')
  const stage = host.querySelector('.live-stage')
  const picture = host.querySelector('.live-picture')
  const terminal = host.querySelector('#live-terminal')
  const feedback = host.querySelector('#live-feedback')
  const deck = host.querySelector('#live-keyboard')
  const toggle = host.querySelector('#live-key')
  const coarse = !!view.matchMedia?.('(pointer: coarse)').matches
  const stop = bar.querySelector('[data-do="assist-stop"]')

  const who = make(document, 'span', 'desk-who')
  const state = make(document, 'span', 'desk-state', words.live)
  state.setAttribute('role', 'status')
  who.append(make(document, 'span', 'desk-name', name), state)
  const tools = make(document, 'span', 'desk-controls')
  // What is said about the picture stands inside it, and takes no press from it.
  const frame = make(document, 'div', 'desk-frame')
  picture.insertBefore(frame, surface)
  frame.append(surface, feedback)

  let timer
  let passing
  let opener
  const menu = make(document, 'div', 'desk-menu')
  menu.hidden = true
  menu.setAttribute('role', 'menu')
  function close() {
    menu.hidden = true
    opener?.setAttribute('aria-expanded', 'false')
    opener = undefined
  }
  // The menu hangs under its button, or over it where the bar is at the bottom, with their right edges in line.
  function place() {
    if (!opener) return
    const at = opener.getBoundingClientRect()
    const edge = bar.getBoundingClientRect()
    const room = host.getBoundingClientRect()
    const low = at.top - room.top > room.height / 2
    menu.style.top = low ? '' : `${edge.bottom - room.top + 6}px`
    menu.style.bottom = low ? `${room.bottom - edge.top + 6}px` : ''
    const right = Math.min(room.right - at.right, room.width - menu.offsetWidth - 8)
    menu.style.right = `${Math.max(8, right)}px`
  }
  function open(from, groups) {
    close()
    opener = from
    from.setAttribute('aria-expanded', 'true')
    menu.replaceChildren(
      ...groups
        .filter(group => group.length)
        .map(group => {
          const box = make(document, 'div', 'desk-group')
          box.append(...group)
          return box
        })
    )
    menu.hidden = false
    place()
    menu.querySelector('button')?.focus({preventScroll: true})
    show()
  }
  const item = (label, run, detail) => {
    const el = make(document, 'button', 'desk-item')
    el.setAttribute('role', 'menuitem')
    el.append(make(document, 'span', '', label))
    if (detail) el.append(make(document, 'small', '', detail))
    el.onclick = () => {
      close()
      run()
    }
    return el
  }
  const button = (label, glyph, run) => {
    const el = make(document, 'button', 'btn')
    if (glyph) el.innerHTML = glyph
    el.append(make(document, 'span', 'desk-label', label))
    el.setAttribute('aria-label', label)
    el.onclick = run
    return el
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
  const handle = button('Show the controls', '', () => show())
  handle.className = 'btn desk-handle'
  handle.hidden = true

  const full = button('Full view', corners, () => {
    close()
    if (document.fullscreenElement) return void document.exitFullscreen()
    if (!host.requestFullscreen) return void host.classList.toggle('desk-full')
    void host.requestFullscreen({navigationUI: 'hide'}).then(() => {
      // Where the browser can give Esc to the page, the Mac gets it and a held Esc leaves.
      void view.navigator.keyboard?.lock?.(['Escape'])
      say('Hold Esc to leave full view.')
    })
  })
  let zoomed = {scale: 1, x: 0, y: 0}
  function zoom(next) {
    if (!next) return zoomed
    zoomed = next
    surface.style.setProperty?.('--zoom', String(next.scale))
    surface.style.transform = next.scale > 1 ? `translate(${next.x}px, ${next.y}px) scale(${next.scale})` : ''
  }
  function actual() {
    host.classList.toggle('desk-actual')
    zoom({scale: 1, x: 0, y: 0})
  }

  // On a phone or tablet without a mouse the picture is a trackpad, unless this browser chose to tap where it touches.
  const touchOnly = coarse && !view.matchMedia?.('(any-pointer: fine)').matches
  // With a touch screen beside a mouse the choice is offered too, and taps go where they touch until it is made.
  const touch = coarse || !!view.matchMedia?.('(any-pointer: coarse)').matches || view.navigator?.maxTouchPoints > 0
  const asPad = () => {
    const mode = view.localStorage?.getItem('luma-touch-mode')
    return touch && (mode === 'pad' || (touchOnly && mode !== 'tap'))
  }
  // Mouse mode, where the browser can hold the mouse on the picture.
  const lockMouse = !touchOnly && typeof surface.requestPointerLock === 'function'
  const holdsMouse = () => document.pointerLockElement === surface
  function room() {
    const space = stage.getBoundingClientRect()
    const place = box()
    return {left: space.left - place.left, top: space.top - place.top, width: space.width, height: space.height}
  }
  let chosen = {}
  const pointer = macPointer(choose, () => asPad() || holdsMouse())
  const pick = next => () => {
    const was = chosen
    chosen = next
    mark()
    choose(pointer.view(next)).catch(error => {
      chosen = was
      mark()
      say(error.message)
    })
  }
  const whole = button('Whole screen', '', () => pick({})())
  whole.classList.add('desk-words')
  const mark = () => (whole.hidden = !chosen.window)
  mark()
  // The Displays button stands only where there is more than one. With one, the windows are under More.
  async function targets(from) {
    if (opener === from) return close()
    let found
    try {
      found = targetsOf(await screens())
    } catch (error) {
      return say(error.message)
    }
    const many = found.displays.length > 1
    screen.hidden = !many
    const current = (el, on) => {
      if (on) el.setAttribute('aria-current', 'true')
      return el
    }
    const shown = found.displays.map(d => {
      const el = item(d.name, pick({display: d.display}))
      const small = make(document, 'img', 'desk-thumb')
      small.alt = ''
      if (/^data:image\/jpeg;base64,/.test(d.image)) small.src = d.image
      el.prepend(small)
      return current(el, !chosen.window && (chosen.display ?? found.displays[0].display) === d.display)
    })
    const windows = found.windows.map(w =>
      current(item(w.app, pick({window: w.window}), w.title), chosen.window === w.window)
    )
    open(screen.hidden ? more : from, [
      many ? shown : [],
      windows.length ? windows : many ? [] : [make(document, 'p', 'desk-why', 'No window to show.')]
    ])
  }
  const screen = button('Displays', icon?.('Monitor'), () => void targets(screen))
  screen.hidden = true
  const more = button('More', icon?.('Ellipsis') || '', () => {
    if (opener === more) return close()
    const key = toggle && item('Keyboard', () => toggle.onclick?.())
    const task = host.querySelector('#live-work:not([hidden]) [data-do="assist-task"]')
    const hand = task && item('Hand to Luma', () => task.click())
    if (hand) hand.disabled = task.disabled
    const mouse =
      lockMouse &&
      item('Mouse', () => {
        surface.focus?.({preventScroll: true})
        say('Press Esc to leave mouse mode.')
        Promise.resolve(surface.requestPointerLock()).catch(() => say('This browser did not give the mouse.'))
      })
    const mode =
      touch &&
      item(asPad() ? 'Tap where you touch' : 'Trackpad', () => {
        view.localStorage?.setItem('luma-touch-mode', asPad() ? 'tap' : 'pad')
        hands()?.redraw()
        pointer.sync()
      })
    const still = why()
    open(more, [
      hand ? [hand] : [],
      [mode, mouse].filter(Boolean),
      choose && screen.hidden ? [item('Show one window…', () => void targets(more))] : [],
      [item(host.classList.contains('desk-actual') ? 'Fit' : 'Actual size', actual)],
      key ? [key] : [],
      terminal && !terminal.hidden
        ? [...terminal.querySelectorAll('button')].map(b => {
            const el = item(b.textContent, () => b.click())
            el.disabled = b.disabled
            return el
          })
        : [],
      lockable ? [item('Lock Mac', () => send({op: 'key', key: 'q', mods: ['ctrl', 'cmd']}))] : [],
      // Why the pictures are still ones, in one line.
      still ? [make(document, 'p', 'desk-why', still)] : []
    ])
  })
  more.classList.add('desk-icon')
  for (const el of [screen, more]) el.setAttribute('aria-haspopup', 'menu')
  if (choose) {
    tools.append(screen, whole)
    void Promise.resolve(screens())
      .then(found => (screen.hidden = targetsOf(found).displays.length < 2))
      .catch(() => {})
  }
  pointer.sync()
  if (mac)
    tools.append(
      button('Copy', icon?.('Copy'), () => void clipboard.copy()),
      button('Paste', icon?.('Clipboard'), () => void clipboard.paste())
    )
  tools.append(full, more)
  if (stop) tools.append(stop)
  bar.append(who, tools)
  stage.append(handle)
  host.append(menu)

  if (coarse && deck && toggle) {
    const keys = phoneKeys(deck, send, document)
    toggle.onclick = () => {
      keys.show(!keys.open)
      toggle.setAttribute('aria-expanded', String(keys.open))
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
  for (const type of ['pointerdown', 'pointerup', 'click', 'contextmenu', 'wheel'])
    feedback.addEventListener(type, e => e.stopPropagation())
  const onControl = e => !!e.target?.closest?.('button,input,textarea,.desk-menu,.desk-row,#live-feedback,#live-work')
  // A touch that closes a menu does only that.
  stage.addEventListener(
    'pointerdown',
    e => {
      if (menu.hidden || onControl(e)) return
      close()
      e.stopImmediatePropagation()
    },
    true
  )
  stage.addEventListener('pointerdown', e => {
    if (onControl(e)) return
    close()
    // On a phone the bar goes with the first touch, and the handle brings it back.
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
      const from = opener
      close()
      from?.focus()
    }
  })

  const captureChanged = () => {
    if (!surface.isConnected) return document.removeEventListener('pointerlockchange', captureChanged)
    hands()?.capture()
    pointer.sync()
  }
  if (lockMouse) document.addEventListener('pointerlockchange', captureChanged)
  // Esc leaves mouse mode and is not sent, also in full view, where the page gets Esc.
  picture.addEventListener(
    'keydown',
    e => {
      if (e.key !== 'Escape' || !holdsMouse()) return
      e.preventDefault()
      e.stopImmediatePropagation()
      document.exitPointerLock()
    },
    true
  )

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
    room,
    stage,
    asPad,
    /** What is said with the first picture. The trackpad explains itself once. */
    hint() {
      const key = asPad() ? 'luma-trackpad-hint' : 'luma-touch-hint'
      const seen = view.localStorage?.getItem(key)
      view.localStorage?.setItem(key, '1')
      if (asPad()) return seen ? '' : 'Slide to move the pointer. Tap to click.'
      return coarse ? 'Tap to control.' : 'Click to control.'
    },
    /** One dot with one word: live, slower, reconnecting or stopped. */
    state(word) {
      if (state.textContent !== words[word]) state.textContent = words[word]
      state.dataset.state = word
    },
    /** The picture's shape, so that it fills the room it has. */
    fit(width, height) {
      if (width && height) frame.style.setProperty('--ratio', String(width / height))
    },
    /** The chosen window closed: the whole screen is looked at. */
    whole() {
      chosen = {}
      mark()
    },
    /** A problem brings the bar back. What only informs goes again after a few seconds. */
    problem(lasts = 5000) {
      show()
      view.clearTimeout(passing)
      feedback.classList.remove('gone')
      passing = view.setTimeout(() => {
        if (!feedback.textContent.endsWith('…') && !feedback.querySelector('button')) feedback.classList.add('gone')
      }, lasts)
    }
  }
}
