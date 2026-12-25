// The one rule for a drag on every canvas: the first pointer decides between moving an item and moving the view, a
// drag ends in exactly one commit or one cancel, and nothing is written in between. The canvases keep their own wheel
// and keyboard. It imports nothing.

export function createGestures({
  element,
  hit,
  view,
  begin,
  move,
  commit,
  cancel,
  pan,
  zoom,
  tap,
  // How long a pointer has to rest on an item before a move takes the item; sooner, the move is the view's.
  wait = () => 0,
  clock = performance,
  slop = 4,
  // With pinch, a second finger before the first has moved ends the hold on its item: the two move and zoom the view.
  pinch = false
}) {
  const page = element.ownerDocument,
    frame = page.defaultView
  const touchAction = element.style.touchAction
  // item: the one pointer that owns an item. fingers: the one or two pointers that move the view. Never both.
  let item = null,
    disposed = false
  const fingers = new Map()

  // A point of the page as one of the canvas. view() places the canvas origin inside the element's border.
  function to(clientX, clientY) {
    const rect = element.getBoundingClientRect(),
      {scale, x, y} = view()
    return {
      x: (clientX - rect.left - element.clientLeft - x) / scale,
      y: (clientY - rect.top - element.clientTop - y) / scale
    }
  }
  const place = e => ({x: e.clientX, y: e.clientY})
  const far = (start, e) => Math.hypot(e.clientX - start.x, e.clientY - start.y) >= slop
  function capture(id) {
    // A pointer that is already gone cannot be captured. Its release or cancel is on the way.
    try {
      element.setPointerCapture(id)
    } catch {}
  }
  function release(id) {
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id)
  }

  // Every end of an item gesture passes here, once: the state is cleared before the owner is called.
  function take() {
    const gesture = item
    if (!gesture) return null
    item = null
    if (gesture.waiting) frame.cancelAnimationFrame(gesture.waiting)
    release(gesture.id)
    return gesture
  }
  function drop() {
    const gesture = take()
    if (gesture?.session != null) cancel(gesture.session)
  }
  function paint() {
    const gesture = item
    if (!gesture) return
    gesture.waiting = 0
    if (!element.isConnected) return drop()
    const {point, at} = gesture
    move(gesture.session, point)
    const times = frame.lumaGestureTimes
    if (times) frame.requestAnimationFrame(() => times.push({at, painted: clock.now()}))
  }
  function lift(e) {
    const gesture = take()
    const moved = gesture.moved || far(gesture.start, e)
    if (gesture.session != null) {
      const point = to(e.clientX, e.clientY)
      if (moved && (point.x !== gesture.begun.x || point.y !== gesture.begun.y)) commit(gesture.session, point)
      else cancel(gesture.session)
    }
    if (!moved) tap(gesture.target, e)
  }

  const middle = () => {
    const [a, b] = fingers.values()
    return {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y)}
  }
  function moveView(e) {
    const finger = fingers.get(e.pointerId)
    if (fingers.size === 1) {
      if (!finger.moved && !far(finger, e)) return
      // The first step carries the whole way from the press, so the canvas stays under the finger.
      const dx = e.clientX - finger.x,
        dy = e.clientY - finger.y
      Object.assign(finger, place(e), {moved: true})
      if (dx || dy) pan({dx, dy})
      return
    }
    const before = middle()
    Object.assign(finger, place(e))
    const after = middle()
    const dx = after.x - before.x,
      dy = after.y - before.y
    if (dx || dy) pan({dx, dy})
    // After the pan, so that the point under the middle is read from the view as it now stands.
    if (before.span && after.span && before.span !== after.span) {
      zoom({scale: (view().scale * after.span) / before.span, at: to(after.x, after.y)})
    }
  }

  function down(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // While an item is held, another pointer is caught and forgotten: it is never tracked.
    if (item) {
      e.preventDefault()
      if (!pinch || item.moved || item.pointer !== 'touch' || e.pointerType !== 'touch') return
      const first = {id: item.id, x: item.start.x, y: item.start.y}
      if (item.session != null) cancel(item.session)
      item = null
      fingers.set(first.id, {x: first.x, y: first.y, moved: true})
      capture(e.pointerId)
      fingers.set(e.pointerId, place(e))
      for (const finger of fingers.values()) finger.moved = true
      return
    }
    if (fingers.size) {
      if (fingers.size === 2 || fingers.has(e.pointerId)) return
      capture(e.pointerId)
      fingers.set(e.pointerId, place(e))
      // What is left after one of the two lifts goes on as a pan, and is no tap.
      for (const finger of fingers.values()) finger.moved = true
      return
    }
    const target = hit(e.clientX, e.clientY, e.pointerType)
    if (!target) {
      capture(e.pointerId)
      fingers.set(e.pointerId, {...place(e), moved: false})
      return
    }
    const begun = to(e.clientX, e.clientY)
    const session = begin(target, begun)
    if (disposed) {
      if (session != null) cancel(session)
      return
    }
    capture(e.pointerId)
    item = {
      id: e.pointerId,
      pointer: e.pointerType,
      target,
      session,
      begun,
      start: place(e),
      moved: false,
      wait: wait(session, e.pointerType),
      down: e.timeStamp,
      point: begun,
      at: e.timeStamp,
      waiting: 0
    }
  }
  function slide(e) {
    if (item?.id === e.pointerId) {
      if (!element.isConnected) return drop()
      // A mouse whose primary button came up while another stayed down sends a move and no release.
      if (e.pointerType === 'mouse' && !(e.buttons & 1)) return lift(e)
      if (!item.moved && !far(item.start, e)) return
      if (!item.moved && e.timeStamp - item.down < item.wait) {
        const {id, start, session} = item
        item = null
        if (session != null) cancel(session)
        fingers.set(id, {x: start.x, y: start.y, moved: false})
        return moveView(e)
      }
      item.moved = true
      if (item.session == null) return
      item.point = to(e.clientX, e.clientY)
      item.at = e.timeStamp
      item.waiting ||= frame.requestAnimationFrame(paint)
    } else if (fingers.has(e.pointerId)) {
      if (e.pointerType === 'mouse' && !(e.buttons & 1)) return up(e)
      moveView(e)
    }
  }
  function up(e) {
    if (item?.id === e.pointerId) {
      if (!element.isConnected) return drop()
      return lift(e)
    }
    const finger = fingers.get(e.pointerId)
    if (!finger) return
    fingers.delete(e.pointerId)
    release(e.pointerId)
    if (!finger.moved && !far(finger, e)) tap(null, e)
  }
  function cancelled(e) {
    if (item?.id === e.pointerId) drop()
    else fingers.delete(e.pointerId)
  }
  function lost(e) {
    // A child that loses the capture a touch gave it is not a loss. An element taken out of the page reports to the
    // document.
    if (e.target === element || !element.isConnected) cancelled(e)
  }
  // The page went away: no release will come.
  function interrupt() {
    drop()
    for (const id of fingers.keys()) release(id)
    fingers.clear()
  }
  const hidden = () => {
    if (page.visibilityState === 'hidden') interrupt()
  }
  function key(e) {
    if (e.key !== 'Escape' || !item) return
    // The Escape ends the drag and does not also close the dialog around the canvas.
    e.preventDefault()
    e.stopImmediatePropagation()
    drop()
  }

  // Release and cancel are heard on the window, so that they arrive after the element was taken out.
  const listeners = [
    [element, 'pointerdown', down],
    [frame, 'pointermove', slide, true],
    [frame, 'pointerup', up, true],
    [frame, 'pointercancel', cancelled, true],
    [page, 'lostpointercapture', lost, true],
    [page, 'visibilitychange', hidden],
    [frame, 'blur', interrupt],
    [frame, 'keydown', key, true]
  ]
  element.style.touchAction = 'none'
  for (const [from, type, listener, early] of listeners) from.addEventListener(type, listener, early)

  return {
    to,
    drop,
    active: () => (item ? 'item' : fingers.size ? 'view' : 'none'),
    dispose() {
      if (disposed) return
      disposed = true
      for (const [from, type, listener, early] of listeners) from.removeEventListener(type, listener, early)
      element.style.touchAction = touchAction
      interrupt()
    }
  }
}
