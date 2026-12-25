// @ts-check
// Fingers on the live picture: one tap clicks, two taps double-click, a hold right-clicks, a hold and a move drags,
// two fingers scroll, a pinch zooms up to six times and then one finger moves the picture. A drag is sent as it is
// made: the button down, each place, the button up, also where the gesture breaks off. And the phone's own keyboard,
// with the keys it lacks.

const holding = 500
const slop = 9
const pinching = 24
// A second touch this soon after a tap and this near to it drags where it slides.
const tapAgain = 300
const tapNear = 30
export const most = 6

/**
 * Keeps a zoomed picture over all the room there is for it, centred while it is smaller than that. The room is counted
 * from the picture's own corner and is its own place where none is given.
 */
export function clamp({scale, x, y}, width, height, room = {left: 0, top: 0, width, height}) {
  const s = Math.min(most, Math.max(1, scale))
  const axis = (at, size, from, span) =>
    size * s <= span ? (size * (1 - s)) / 2 : Math.min(from, Math.max(from + span - size * s, at))
  return {scale: s, x: axis(x, width, room.left, room.width), y: axis(y, height, room.top, room.height)}
}

// The zoom of two fingers: the spot under them stays under them.
function pinched({start, zoom}, now, box, room) {
  const scale = Math.min(most, Math.max(1, (zoom.scale * now.d) / Math.max(1, start.d)))
  const px = (start.x - box.left - zoom.x) / zoom.scale
  const py = (start.y - box.top - zoom.y) / zoom.scale
  return clamp({scale, x: now.x - box.left - px * scale, y: now.y - box.top - py * scale}, box.width, box.height, room)
}

/**
 * @param {{point: (e: any, clamp?: boolean) => any, press: (at: any) => void, send: (command: any) => void, box: () => any,
 *   zoom: (next?: any) => any, room?: () => any}} to
 */
export function fingers(to) {
  const down = new Map()
  /** @type {any} */
  let one = null
  /** @type {any} */
  let two = null
  let timer
  function reset() {
    clearTimeout(timer)
    if (one?.pulled) to.send({op: 'dragEnd', ...one.pulled})
    one = two = null
  }
  function pair() {
    const [a, b] = [...down.values()]
    return {d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}
  }
  return {
    down(e) {
      down.set(e.pointerId, {x: e.clientX, y: e.clientY})
      if (down.size === 1) {
        const at = to.point(e)
        one = {x: e.clientX, y: e.clientY, at, held: false, moved: false}
        timer = setTimeout(() => {
          if (one && !one.moved) one.held = true
        }, holding)
        return
      }
      reset()
      if (down.size === 2) {
        const start = pair()
        two = {start, last: start, kind: '', at: to.point({clientX: start.x, clientY: start.y}), zoom: to.zoom()}
      }
    },
    move(e) {
      const was = down.get(e.pointerId)
      if (!was) return
      down.set(e.pointerId, {x: e.clientX, y: e.clientY})
      if (two) {
        const now = pair()
        const box = to.box()
        if (!two.kind) {
          if (Math.abs(now.d - two.start.d) > pinching) two.kind = 'pinch'
          else if (Math.abs(now.y - two.start.y) > slop) two.kind = 'scroll'
          else return
        }
        if (two.kind === 'pinch') {
          to.zoom(pinched(two, now, box, to.room?.()))
        } else {
          const dy = Math.round(two.last.y - now.y)
          if (dy && two.at) to.send({op: 'scroll', ...two.at, dy: Math.max(-1200, Math.min(1200, dy * 2))})
        }
        two.last = now
        return
      }
      if (!one) return
      if (Math.hypot(e.clientX - one.x, e.clientY - one.y) >= slop) one.moved = true
      if (one.held && one.moved && one.at) {
        const at = to.point(e, true)
        if (!at) return
        if (!one.pulled) to.send({op: 'dragStart', ...one.at})
        one.pulled = at
        to.send({op: 'dragMove', ...at})
        return
      }
      const zoom = to.zoom()
      // Zoomed in, one finger moves the picture. At normal size it does nothing, so it never clicks by accident.
      if (one.moved && !one.held && zoom.scale > 1) {
        const box = to.box()
        to.zoom(
          clamp(
            {scale: zoom.scale, x: zoom.x + e.clientX - was.x, y: zoom.y + e.clientY - was.y},
            box.width,
            box.height,
            to.room?.()
          )
        )
      }
    },
    up(e) {
      if (!down.delete(e.pointerId)) return
      const made = one
      if (made?.pulled) made.pulled = to.point(e, true) ?? made.pulled
      reset()
      if (!made?.at) return
      if (!made.held) {
        if (!made.moved) to.press(made.at)
        return
      }
      if (!made.moved) to.send({op: 'rightClick', ...made.at})
    },
    cancel(e) {
      down.delete(e.pointerId)
      reset()
    }
  }
}

/**
 * The picture as a trackpad: one finger moves the pointer from wherever it is, a tap clicks there, two quick taps
 * double-click, a tap of two fingers right-clicks, two fingers scroll or pinch. A hold and a slide drags, and so does
 * a second tap that is held and slid: the button goes down as the drag begins and up as the finger lifts.
 *
 * @param {{at: () => {x: number, y: number}, move: (at: {x: number, y: number}) => void, press: (at: any) => void,
 *   send: (command: any) => void, held: (on: boolean) => void, box: () => any, zoom: (next?: any) => any,
 *   room?: () => any}} to
 */
export function trackpad(to) {
  const down = new Map()
  /** @type {any} */
  let one = null
  /** @type {any} */
  let two = null
  /** @type {any} */
  let tapped = null
  let timer
  const within = n => Math.min(1, Math.max(0, n))
  function reset() {
    clearTimeout(timer)
    if (one?.pulling) to.send({op: 'dragEnd', ...to.at()})
    if (one?.held) to.held(false)
    one = two = null
  }
  function pair() {
    const [a, b] = [...down.values()]
    return {d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}
  }
  // A quick finger goes further than a slow one, up to two and a half times.
  function glide(dx, dy, ms) {
    const gain = 1 + Math.min(1.5, Math.max(0, Math.hypot(dx, dy) / Math.max(8, ms) - 0.4))
    const {width, height} = to.box()
    const scale = to.zoom().scale
    const at = to.at()
    to.move({x: within(at.x + (dx * gain) / (width * scale)), y: within(at.y + (dy * gain) / (height * scale))})
  }
  return {
    down(e) {
      down.set(e.pointerId, {x: e.clientX, y: e.clientY})
      if (down.size === 1) {
        const again =
          !!tapped &&
          e.timeStamp - tapped.when < tapAgain &&
          Math.hypot(e.clientX - tapped.x, e.clientY - tapped.y) < tapNear
        tapped = null
        one = {x: e.clientX, y: e.clientY, last: e.timeStamp, moved: false, held: false, again, pulling: false}
        timer = setTimeout(() => {
          if (!one || one.moved) return
          one.held = true
          to.held(true)
        }, holding - 150)
        return
      }
      reset()
      if (down.size === 2) two = {start: pair(), last: pair(), kind: '', since: e.timeStamp, zoom: to.zoom()}
    },
    move(e) {
      const was = down.get(e.pointerId)
      if (!was) return
      down.set(e.pointerId, {x: e.clientX, y: e.clientY})
      if (two) {
        if (down.size < 2) return
        const now = pair()
        if (!two.kind) {
          if (Math.abs(now.d - two.start.d) > pinching) two.kind = 'pinch'
          else if (Math.abs(now.y - two.start.y) > slop) two.kind = 'scroll'
          else return
        }
        if (two.kind === 'pinch') to.zoom(pinched(two, now, to.box(), to.room?.()))
        else {
          const dy = Math.round(two.last.y - now.y)
          if (dy) to.send({op: 'scroll', ...to.at(), dy: Math.max(-1200, Math.min(1200, dy * 2))})
        }
        two.last = now
        return
      }
      if (!one) return
      if (!one.moved && Math.hypot(e.clientX - one.x, e.clientY - one.y) < slop) return
      one.moved = true
      if ((one.held || one.again) && !one.pulling) {
        clearTimeout(timer)
        if (!one.held) to.held(true)
        one.held = one.pulling = true
        to.send({op: 'dragStart', ...to.at()})
      }
      glide(e.clientX - was.x, e.clientY - was.y, e.timeStamp - one.last)
      one.last = e.timeStamp
      if (one.pulling) to.send({op: 'dragMove', ...to.at()})
    },
    up(e) {
      if (!down.delete(e.pointerId)) return
      if (two) {
        if (down.size) return
        if (!two.kind && e.timeStamp - two.since < holding) to.send({op: 'rightClick', ...to.at()})
        two = null
        return
      }
      const made = one
      reset()
      if (!made) return
      if (made.held || made.moved) return
      tapped = {when: e.timeStamp, x: e.clientX, y: e.clientY}
      to.press(to.at())
    },
    cancel(e) {
      down.delete(e.pointerId)
      reset()
    }
  }
}

const named = [
  ['escape', 'esc'],
  ['tab', 'tab'],
  ['ctrl', '⌃'],
  ['alt', '⌥'],
  ['cmd', '⌘'],
  ['left', '←'],
  ['up', '↑'],
  ['down', '↓'],
  ['right', '→']
]

/** The phone's own keyboard, with one row above it. What is typed is sent on and kept nowhere. */
export function phoneKeys(deck, send, document) {
  const held = new Set()
  const field = document.createElement('textarea')
  field.className = 'desk-field'
  field.setAttribute('aria-label', 'Type on the Mac')
  field.setAttribute('autocapitalize', 'off')
  field.setAttribute('autocorrect', 'off')
  field.setAttribute('spellcheck', 'false')
  const row = document.createElement('div')
  row.className = 'desk-row'
  const lift = () => {
    held.clear()
    for (const button of row.children) button.removeAttribute('aria-pressed')
  }
  const key = name => {
    send({op: 'key', key: name, ...(held.size ? {mods: [...held]} : {})})
    lift()
  }
  const text = words => {
    if (held.size && [...words].length === 1) return key(words.toLowerCase())
    if (words) send({op: 'type', text: words.slice(0, 500)})
  }
  for (const [name, label] of named) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.setAttribute('aria-label', name)
    // The field keeps the keyboard open while a button is pressed.
    button.onpointerdown = e => e.preventDefault()
    button.onclick = () => {
      if (!['ctrl', 'alt', 'cmd'].includes(name)) return key(name)
      if (held.delete(name)) button.removeAttribute('aria-pressed')
      else {
        held.add(name)
        button.setAttribute('aria-pressed', 'true')
      }
    }
    row.append(button)
  }
  field.addEventListener('beforeinput', e => {
    if (e.inputType === 'insertCompositionText') return
    e.preventDefault()
    if (e.inputType === 'deleteContentBackward') key('backspace')
    else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') key('return')
    else if (e.data) text(e.data)
  })
  field.addEventListener('compositionend', e => {
    text(e.data || '')
    field.value = ''
  })
  return {
    get open() {
      return !deck.hidden
    },
    show(open) {
      lift()
      deck.hidden = !open
      deck.replaceChildren(...(open ? [row, field] : []))
      if (open) field.focus({preventScroll: true})
    }
  }
}
