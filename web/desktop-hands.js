// @ts-check
// The hands of the person on a shared screen: every press is answered. A ring stands at the spot at once and fades
// when the computer confirms it; what is not sent turns to a cross and says why. Inputs wait in order, never for a
// picture. Nothing typed or pressed is stored.

import {clamp, fingers, trackpad} from './desktop-touch.js'

const changed = 'The view changed. Click again.'
const waiting = 8
const typed = 16
const age = 4000
// A second press within this long and this near is the second click of a double click.
const again = 450
const near = 0.014
const presses = new Set([
  'click',
  'secondClick',
  'rightClick',
  'middleClick',
  'doubleClick',
  'drag',
  'dragStart',
  'dragEnd'
])
// A drag that is made as it happens. The computer lets the button go where it hears nothing for a second and a half.
const phases = new Set(['dragStart', 'dragMove', 'dragEnd'])
const repeat = 500
/**
 * How long between two moves through the relay, which takes 150 messages a minute from a browser: the more that went
 * in the last minute, the slower, so that a press or a key always has room.
 */
export const relayGap = sent => (sent < 60 ? 330 : sent < 90 ? 700 : 1000)
export const notes = {
  prompt:
    'A window of macOS itself, such as a password or permission prompt. If it does not react, answer it at the Mac.',
  hidden: 'Something here cannot be shown.'
}

export function desktopHands({
  image,
  view,
  fresh,
  locked,
  busyWith,
  mac,
  hover,
  deliver,
  shown,
  say,
  idle,
  size = () => `${image.naturalWidth}×${image.naturalHeight}`,
  layer = image.parentElement,
  zoom = /** @type {(next?: any) => any} */ (() => ({scale: 1, x: 0, y: 0})),
  box = () => image.getBoundingClientRect(),
  // Where the fingers may slide as on a trackpad, whether they do, and how often the computer may be told.
  area = image,
  asPad = () => false,
  room = /** @type {() => any} */ (() => undefined),
  moveGap = () => 330,
  // Whether the computer takes a drag as it happens. One that does not gets the whole drag at its end.
  drags = () => false
}) {
  const queue = []
  let running = false
  /** @type {any} */
  let gesture = null
  /** @type {any} */
  let last = null
  let changeTimer
  /** @type {any} */
  let pull = null
  const geometry = size

  function point(e, clamp = false) {
    const r = image.getBoundingClientRect()
    if (!r.width || !r.height) return
    let x = (e.clientX - r.left) / r.width
    let y = (e.clientY - r.top) / r.height
    if (clamp) {
      x = Math.min(1, Math.max(0, x))
      y = Math.min(1, Math.max(0, y))
    }
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return {x, y}
  }
  function mark(at) {
    if (!at || !layer?.append) return
    const ring = image.ownerDocument?.createElement('div') ?? document.createElement('div')
    ring.className = 'desk-mark'
    ring.setAttribute('aria-hidden', 'true')
    ring.style.left = `${at.x * 100}%`
    ring.style.top = `${at.y * 100}%`
    layer.append(ring)
    const end = (name, after) => {
      ring.className = `desk-mark ${name}`
      setTimeout(() => ring.remove(), after)
    }
    return {sent: () => end('sent', 450), no: () => end('no', 1200)}
  }
  // A press that is not sent says so where it was made.
  function refuse(text, at, ring) {
    ;(ring ?? mark(at))?.no()
    say(text)
  }
  function step(command, {pointer = false, quiet = false, soft = false} = {}) {
    const at = pointer && command.x !== undefined ? {x: command.x, y: command.y} : undefined
    if (locked()) return void busyWith(mark(at))
    if (!fresh()) return void refuse('Reconnecting…', at)
    const key = view()
    // A move that still waits gives way: the newest place counts, and a press carries its own.
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].soft) queue.splice(i, 1)
    const tail = queue.at(-1)
    if (tail && tail.key === key) {
      const before = tail.command
      if (before.op === 'type' && command.op === 'type' && before.text.length + command.text.length <= 500) {
        before.text += command.text
        return true
      }
      if (
        before.op === 'scroll' &&
        command.op === 'scroll' &&
        Math.sign(before.dy) === Math.sign(command.dy) &&
        Math.abs(before.x - command.x) < 0.02 &&
        Math.abs(before.y - command.y) < 0.02
      ) {
        before.dy = Math.max(-1200, Math.min(1200, before.dy + command.dy))
        return true
      }
    }
    // The end of a drag is never one too many: the button is down.
    if (command.op !== 'dragEnd' && queue.length >= (presses.has(command.op) ? waiting : typed))
      return void refuse('Too fast. Click again.', at)
    const ring = quiet || !presses.has(command.op) ? undefined : mark(at)
    queue.push({command, pointer, key, geometry: geometry(), when: performance.now(), ring, soft})
    void pump()
    return true
  }
  function stopPull() {
    clearTimeout(pull?.timer)
    pull = null
  }
  // Between two places of a drag: as moves are paced, and never so long that the computer lets go.
  const beat = () => Math.min(moveGap(), 1000)
  // The newest place of a live drag. A finger or a mouse that rests says it again.
  function carry() {
    if (!pull?.live) return
    clearTimeout(pull.timer)
    if (view() !== pull.key || locked() || image.isConnected === false) return stopPull()
    if (fresh()) {
      pull.sent = performance.now()
      step({op: 'dragMove', ...pull.at}, {pointer: true, quiet: true, soft: true})
    }
    if (pull) pull.timer = setTimeout(carry, Math.max(repeat, beat()))
  }
  function drag({op, x, y}) {
    const at = {x, y}
    if (op === 'dragStart') {
      if (pull) drag({op: 'dragEnd', ...pull.at})
      clearTimeout(trail)
      last = null
      const made = {
        from: at,
        at,
        key: view(),
        live: drags() && hover(),
        sent: performance.now(),
        timer: /** @type {any} */ (undefined)
      }
      pull = made
      if (!made.live) return
      if (!step({op, ...at}, {pointer: true})) return stopPull()
      made.timer = setTimeout(carry, Math.max(repeat, beat()))
      return
    }
    if (!pull) return
    if (op === 'dragMove') {
      pull.at = at
      if (!pull.live) return
      const wait = pull.sent + beat() - performance.now()
      if (wait <= 0) return carry()
      clearTimeout(pull.timer)
      pull.timer = setTimeout(carry, wait)
      return
    }
    const made = pull
    stopPull()
    if (made.key !== view()) return
    step(made.live ? {op: 'dragEnd', ...at} : {op: 'drag', ...made.from, endX: x, endY: y}, {pointer: true})
  }
  function why(item) {
    if (item.key !== view() || (item.pointer && item.geometry !== geometry()) || locked()) return changed
    if (!fresh()) return 'Reconnecting…'
    if (performance.now() - item.when >= age) return 'That took too long. Click again.'
  }
  function drop(text) {
    for (const item of queue.splice(0)) item.ring?.no()
    // No more of a drag whose messages do not arrive: the computer lets the button go by itself.
    stopPull()
    say(text)
  }
  async function pump() {
    if (running) return
    running = true
    while (queue.length) {
      const item = queue.shift()
      const problem = why(item)
      // A move of the trackpad that cannot go is left out without a word: the next press says where it is.
      if (problem && item.soft) continue
      if (problem) {
        item.ring?.no()
        drop(problem)
        continue
      }
      clearTimeout(changeTimer)
      const before = shown()
      try {
        const {note} = await deliver(item.command, () => !why(item))
        item.ring?.sent()
        if (item.command.op === 'move' || item.command.op === 'dragMove') continue
        say(notes[note] ?? '')
        if (presses.has(item.command.op) && item.command.op !== 'dragStart' && !note)
          changeTimer = setTimeout(() => {
            if (!running && fresh() && shown() === before) say('Clicked. Nothing changed on the screen.')
          }, 1000)
      } catch (error) {
        if (item.soft) continue
        item.ring?.no()
        drop(why(item) ?? (error.status === 429 ? 'Slow connection. Click again.' : error.message))
      }
    }
    running = false
    idle()
  }

  function press(at) {
    const now = performance.now()
    const second = last && now - last.when < again && Math.abs(last.x - at.x) < near && Math.abs(last.y - at.y) < near
    last = second ? null : {...at, when: now}
    // The first press has gone already: a Mac is told that this one is the second of the two.
    step({op: second && mac() ? 'secondClick' : 'click', ...at}, {pointer: true})
  }
  function gesturing(command) {
    clearTimeout(trail)
    if (phases.has(command.op)) drag(command)
    else step(command, {pointer: true})
  }
  const touch = fingers({point, press, send: gesturing, zoom, box, room})
  // The pointer of the trackpad: the page draws it and it moves at once, and the computer follows.
  let spot = {x: 0.5, y: 0.5}
  let arrow
  let dragging = false
  let movedAt = -Infinity
  let trail
  let aim = spot
  // Mouse mode: the browser holds the mouse on the picture, and the page's own pointer goes where it is moved.
  const captured = () => !!image.ownerDocument?.pointerLockElement && image.ownerDocument.pointerLockElement === image
  function redraw() {
    if (!asPad() && !captured()) {
      arrow?.remove()
      arrow = undefined
      return
    }
    if (!arrow) {
      if (!layer?.append) return
      arrow = image.ownerDocument?.createElement('div') ?? document.createElement('div')
      arrow.setAttribute('aria-hidden', 'true')
      layer.append(arrow)
    }
    arrow.className = dragging ? 'desk-pointer held' : 'desk-pointer'
    arrow.style.left = `${spot.x * 100}%`
    arrow.style.top = `${spot.y * 100}%`
  }
  // A zoomed view goes with the pointer where it comes near an edge.
  function follow() {
    const now = zoom()
    const space = room()
    if (now.scale <= 1 || !space) return
    const place = box()
    const edge = 48
    const push = (at, from, span) =>
      at < from + edge ? from + edge - at : at > from + span - edge ? from + span - edge - at : 0
    const x = now.x + push(now.x + spot.x * place.width * now.scale, space.left, space.width)
    const y = now.y + push(now.y + spot.y * place.height * now.scale, space.top, space.height)
    zoom(clamp({scale: now.scale, x, y}, place.width, place.height, space))
  }
  // The computer's pointer comes after: the newest place wins, and a press, key or scroll that waits goes first.
  function tell() {
    clearTimeout(trail)
    if (dragging || pull || !hover() || locked() || !fresh()) return
    let wait = movedAt + moveGap() - performance.now()
    if (wait <= 0 && queue.some(item => !item.soft)) wait = 100
    if (wait > 0) return void (trail = setTimeout(tell, wait))
    movedAt = performance.now()
    step({op: 'move', ...aim}, {pointer: true, quiet: true, soft: true})
  }
  const pad = trackpad({
    at: () => spot,
    move(at) {
      spot = aim = at
      redraw()
      follow()
      tell()
    },
    press(at) {
      clearTimeout(trail)
      press(at)
    },
    send: gesturing,
    held(on) {
      dragging = on
      redraw()
    },
    box,
    zoom,
    room
  })
  const onControl = e =>
    !!e.target?.closest?.('button,input,textarea,.desk-menu,.live-bar,.desk-row,#live-feedback,#live-work')
  // A finger on the trackpad, from anywhere on the page around the picture too.
  const padded = e => e.pointerType === 'touch' && asPad()
  let began
  function lift(e, how) {
    if (!padded(e)) return
    if (how === 'up' && began !== view()) how = 'cancel'
    pad[how](e)
  }
  area.addEventListener('pointerdown', e => {
    if (!padded(e) || onControl(e)) return
    fingered = true
    if (e.isPrimary) began = view()
    area.setPointerCapture?.(e.pointerId)
    pad.down(e)
  })
  area.addEventListener('pointermove', e => padded(e) && pad.move(e))
  area.addEventListener('pointerup', e => lift(e, 'up'))
  area.addEventListener('pointercancel', e => lift(e, 'cancel'))
  area.addEventListener('lostpointercapture', e => lift(e, 'cancel'))
  // The phone neither scrolls the page, closes its keyboard nor opens a menu under a sliding finger.
  area.addEventListener('touchstart', e => asPad() && !onControl(e) && e.preventDefault(), {passive: false})
  if (area !== image) area.addEventListener('contextmenu', e => asPad() && e.preventDefault())
  redraw()
  let fingered = false
  // The view as it was when the first finger came down.
  let touched
  // A held left button that has gone far enough drags.
  function slide(e) {
    const made = gesture
    if (made.button !== 0 || !made.at || made.key !== view() || made.geometry !== geometry()) return
    if (!made.pulling && Math.hypot(e.clientX - made.left, e.clientY - made.top) < 7) return
    const at = point(e, true)
    if (!at) return
    if (!made.pulling) {
      made.pulling = true
      drag({op: 'dragStart', ...made.at})
    }
    drag({op: 'dragMove', ...at})
  }
  // The mouse is gone from a drag without a word of its button: the drag ends where it is.
  function abandon() {
    if (gesture?.pulling && pull) drag({op: 'dragEnd', ...pull.at})
    gesture = null
    clearTimeout(trail)
  }
  image.addEventListener('pointermove', e => {
    if (captured()) return
    if (e.pointerType === 'touch') return asPad() ? undefined : touch.move(e)
    if (e.pointerType === 'mouse' && gesture?.id === e.pointerId) return slide(e)
    if (!e.isTrusted || e.pointerType !== 'mouse' || e.buttons || gesture) return
    const at = point(e)
    if (!at) return
    aim = spot = at
    tell()
  })
  image.addEventListener('pointerleave', () => clearTimeout(trail))
  image.addEventListener('pointerdown', e => {
    if (padded(e) || captured()) return
    clearTimeout(trail)
    fingered = e.pointerType === 'touch'
    if (fingered) {
      image.setPointerCapture?.(e.pointerId)
      if (e.isPrimary) touched = {key: view(), geometry: geometry()}
      return touch.down(e)
    }
    if (!e.isPrimary || e.button > 1) return
    const at = point(e)
    if (locked()) return busyWith(mark(at))
    if (!fresh()) return refuse('Reconnecting…', at)
    gesture = {
      id: e.pointerId,
      key: view(),
      geometry: geometry(),
      at,
      left: e.clientX,
      top: e.clientY,
      button: e.button
    }
    if (e.pointerType === 'mouse') {
      e.preventDefault?.()
      image.focus({preventScroll: true})
      image.setPointerCapture(e.pointerId)
    }
  })
  image.addEventListener('pointercancel', e => {
    if (e?.pointerType === 'touch') return asPad() ? undefined : touch.cancel(e)
    abandon()
  })
  image.addEventListener('lostpointercapture', e => e?.pointerType === 'mouse' && !captured() && abandon())
  image.addEventListener('pointerup', e => {
    if (padded(e) || captured()) return
    if (e.pointerType === 'touch') {
      if (touched && (touched.key !== view() || touched.geometry !== geometry())) {
        touch.cancel(e)
        return say(changed)
      }
      return touch.up(e)
    }
    const made = gesture
    if (!made || made.id !== e.pointerId) return
    gesture = null
    if (made.key !== view() || made.geometry !== geometry()) {
      if (made.pulling) stopPull()
      return say(changed)
    }
    if (!made.at) return
    if (made.pulling) {
      image.focus({preventScroll: true})
      const end = point(e, true)
      if (end) drag({op: 'dragEnd', ...end})
      return
    }
    const dx = e.clientX - made.left
    const dy = Math.round(made.top - e.clientY)
    const dragged = e.pointerType === 'mouse' && made.button === 0 && Math.hypot(dx, dy) >= 7
    // A drag ends at the edge of the picture. A click that is let go outside it is dropped.
    const end = point(e, dragged)
    if (!end) return refuse('Released outside the screen. Click again.', made.at)
    image.focus({preventScroll: true})
    if (made.button === 1) {
      if (!mac()) return say('The middle button works on a Mac only.')
      step({op: 'middleClick', ...end}, {pointer: true})
    } else if (dragged) {
      last = null
      step({op: 'drag', ...made.at, endX: end.x, endY: end.y}, {pointer: true})
    } else if (e.pointerType === 'mouse' && e.ctrlKey) step({op: 'rightClick', ...end}, {pointer: true})
    else press(end)
  })
  image.addEventListener('contextmenu', e => {
    e.preventDefault()
    // A long press of a finger is the fingers' own.
    if (!e.isTrusted || e.ctrlKey || fingered || captured()) return
    abandon()
    last = null
    const at = point(e)
    if (!at) return
    image.focus({preventScroll: true})
    step({op: 'rightClick', ...at}, {pointer: true})
  })
  // Activation from the keyboard, apart from the pointer above.
  image.addEventListener('click', e => {
    if (e.detail === 0 && image.isConnected) step({op: 'click', x: 0.5, y: 0.5})
  })
  image.addEventListener(
    'wheel',
    e => {
      if (e.ctrlKey || e.metaKey || !e.deltaY) return
      const at = captured() ? spot : point(e)
      if (!at) return
      e.preventDefault()
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? image.clientHeight : 1
      const dy = Math.round(e.deltaY * scale)
      if (dy) step({op: 'scroll', ...at, dy: Math.max(-1200, Math.min(1200, dy))}, {pointer: true})
    },
    {passive: false}
  )
  // Mouse mode. The left button presses or drags, the others and the wheel go to the computer as they come.
  /** @type {any} */
  let clicking = null
  image.addEventListener('mousedown', e => {
    if (!captured()) return
    e.preventDefault()
    if (locked()) return busyWith(mark(spot))
    clearTimeout(trail)
    if (e.button === 0 && !e.ctrlKey) clicking = {from: spot, way: 0, pulling: false}
    else if (e.button === 2 || e.button === 0) step({op: 'rightClick', ...spot}, {pointer: true})
    else if (e.button === 1 && mac()) step({op: 'middleClick', ...spot}, {pointer: true})
  })
  image.addEventListener('mousemove', e => {
    if (!captured()) return
    const {width, height} = box()
    const scale = zoom().scale
    if (!width || !height) return
    const within = n => Math.min(1, Math.max(0, n))
    spot = aim = {
      x: within(spot.x + e.movementX / (width * scale)),
      y: within(spot.y + e.movementY / (height * scale))
    }
    redraw()
    follow()
    if (!clicking) return tell()
    clicking.way += Math.hypot(e.movementX, e.movementY)
    if (!clicking.pulling && clicking.way < 7) return
    if (!clicking.pulling) {
      clicking.pulling = true
      drag({op: 'dragStart', ...clicking.from})
    }
    drag({op: 'dragMove', ...spot})
  })
  function release() {
    const made = clicking
    clicking = null
    if (!made) return
    if (made.pulling) drag({op: 'dragEnd', ...spot})
    else press(spot)
  }
  image.addEventListener('mouseup', e => captured() && e.button === 0 && release())
  return {
    step,
    redraw,
    /** The browser took or gave back the mouse. A button of a drag does not stay down. */
    capture() {
      if (!captured()) {
        if (clicking?.pulling) release()
        clicking = null
      }
      redraw()
    },
    get busy() {
      return running
    }
  }
}
