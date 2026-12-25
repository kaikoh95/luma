// @ts-check
// The hands of the person on a shared screen: every press is answered. A ring stands at the spot at once and fades
// when the computer confirms it; what is not sent turns to a cross and says why. Inputs wait in order, never for a
// picture. Nothing typed or pressed is stored.

import {fingers} from './desktop-touch.js'

const changed = 'The view changed. Click again.'
const waiting = 8
const typed = 16
const age = 4000
// A second press within this long and this near is the second click of a double click.
const again = 450
const near = 0.014
const presses = new Set(['click', 'secondClick', 'rightClick', 'middleClick', 'doubleClick', 'drag'])
export const notes = {
  prompt: 'macOS blocks remote clicks on this pop-up. Answer it at the Mac.',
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
  room = /** @type {() => any} */ (() => undefined)
}) {
  const queue = []
  let running = false
  /** @type {any} */
  let gesture = null
  /** @type {any} */
  let last = null
  let hoverTimer
  let changeTimer
  let nextMove = 0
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
  function step(command, {pointer = false, quiet = false} = {}) {
    const at = pointer && command.x !== undefined ? {x: command.x, y: command.y} : undefined
    if (locked()) return busyWith(mark(at))
    if (!fresh()) return refuse('Reconnecting…', at)
    const tail = queue.at(-1)
    const key = view()
    if (tail && tail.key === key) {
      const before = tail.command
      if (before.op === 'type' && command.op === 'type' && before.text.length + command.text.length <= 500) {
        before.text += command.text
        return
      }
      if (
        before.op === 'scroll' &&
        command.op === 'scroll' &&
        Math.sign(before.dy) === Math.sign(command.dy) &&
        Math.abs(before.x - command.x) < 0.02 &&
        Math.abs(before.y - command.y) < 0.02
      ) {
        before.dy = Math.max(-1200, Math.min(1200, before.dy + command.dy))
        return
      }
    }
    if (queue.length >= (presses.has(command.op) ? waiting : typed)) return refuse('Too fast. Click again.', at)
    const ring = quiet || !presses.has(command.op) ? undefined : mark(at)
    queue.push({command, pointer, key, geometry: geometry(), when: performance.now(), ring})
    void pump()
  }
  function why(item) {
    if (item.key !== view() || (item.pointer && item.geometry !== geometry()) || locked()) return changed
    if (!fresh()) return 'Reconnecting…'
    if (performance.now() - item.when >= age) return 'That took too long. Click again.'
  }
  function drop(text) {
    for (const item of queue.splice(0)) item.ring?.no()
    say(text)
  }
  async function pump() {
    if (running) return
    running = true
    while (queue.length) {
      const item = queue.shift()
      const problem = why(item)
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
        if (item.command.op === 'move') continue
        say(notes[note] ?? '')
        if (presses.has(item.command.op) && !note)
          changeTimer = setTimeout(() => {
            if (!running && fresh() && shown() === before) say('Clicked. Nothing changed on the screen.')
          }, 1000)
      } catch (error) {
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
  const touch = fingers({point, press, send: command => step(command, {pointer: true}), zoom, box, room})
  let fingered = false
  // The view as it was when the first finger came down.
  let touched
  image.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return touch.move(e)
    if (!hover() || !e.isTrusted || e.pointerType !== 'mouse' || e.buttons || gesture) return
    const at = point(e)
    if (!at) return
    clearTimeout(hoverTimer)
    const key = view()
    hoverTimer = setTimeout(
      () => {
        if (key !== view() || running || queue.length || locked() || !fresh()) return
        nextMove = performance.now() + 330
        step({op: 'move', ...at}, {pointer: true, quiet: true})
      },
      Math.max(95, nextMove - performance.now())
    )
  })
  image.addEventListener('pointerleave', () => clearTimeout(hoverTimer))
  image.addEventListener('pointerdown', e => {
    clearTimeout(hoverTimer)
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
    if (e?.pointerType === 'touch') return touch.cancel(e)
    gesture = null
    clearTimeout(hoverTimer)
  })
  image.addEventListener('pointerup', e => {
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
    if (made.key !== view() || made.geometry !== geometry()) return say(changed)
    if (!made.at) return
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
    if (!e.isTrusted || e.ctrlKey || fingered) return
    clearTimeout(hoverTimer)
    gesture = last = null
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
      const at = point(e)
      if (!at) return
      e.preventDefault()
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? image.clientHeight : 1
      const dy = Math.round(e.deltaY * scale)
      if (dy) step({op: 'scroll', ...at, dy: Math.max(-1200, Math.min(1200, dy))}, {pointer: true})
    },
    {passive: false}
  )
  return {
    step,
    get busy() {
      return running
    }
  }
}
