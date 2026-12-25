// Ask Luma about the words that are highlighted in a note: a small button at them, a box, and the answer in
// the same place. It holds no engine of its own. The editor asks and writes; this only shows.
import {iconed} from './chat-composer.js'

const CHIPS = [
  ['Improve', 'Improve the writing. Keep the meaning, the language and the length about the same.'],
  ['Shorten', 'Make it shorter. Keep the meaning, the language and every fact.'],
  ['Fix spelling', 'Fix spelling and grammar only. Change nothing else.'],
  ['Explain', 'Explain this in plain words.']
]
const SETTLE_MS = 250
const GAP = 8

// Where the selected words stand on the screen. A text area says nothing about that, so a copy of it is measured.
function textAreaRect(field, start, end) {
  const style = window.getComputedStyle?.(field),
    box = field.getBoundingClientRect()
  if (!style) return box
  const copy = document.createElement('div'),
    mark = document.createElement('span')
  for (const name of ['font', 'letterSpacing', 'lineHeight', 'padding', 'borderWidth', 'boxSizing', 'tabSize'])
    copy.style[name] = style[name]
  Object.assign(copy.style, {
    position: 'fixed',
    visibility: 'hidden',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word'
  })
  Object.assign(copy.style, {left: box.left + 'px', top: box.top - field.scrollTop + 'px', width: box.width + 'px'})
  mark.textContent = field.value.slice(start, end)
  copy.append(field.value.slice(0, start), mark)
  document.body.append(copy)
  const found = mark.getBoundingClientRect()
  copy.remove()
  return found
}

export function selectionAsk({root, draft, surfaceOf, available, model, ask, replace, insert, settings, announce}) {
  const pop = document.createElement('div')
  pop.className = 'ne-ask'
  pop.hidden = true
  if (pop.showPopover) pop.popover = 'manual'
  root.append(pop)

  let state = 'closed',
    range,
    answer = '',
    wanted = '',
    turn = 0,
    stop,
    pressed = false,
    timer

  const make = (tag, className, text) => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }
  const button = (text, className, run) => {
    const node = make('button', className, text)
    node.type = 'button'
    node.onclick = run
    return node
  }
  const selected = () => {
    const {selectionStart: start, selectionEnd: end} = draft
    const text = draft.value.slice(start, end)
    return start < end && text.trim() ? {start, end, text} : null
  }

  // The rich surface is made after the editor is, so it is asked for.
  function rect() {
    const surface = surfaceOf()
    const found = window.getSelection?.()
    if (surface && found?.rangeCount && !found.isCollapsed && surface.contains(found.anchorNode))
      return found.getRangeAt(0).getBoundingClientRect()
    return textAreaRect(draft, range.start, range.end)
  }
  let anchor
  function place() {
    if (state === 'closed' || !pop.getBoundingClientRect) return
    const view = window.visualViewport,
      top = view?.offsetTop ?? 0,
      height = view?.height ?? window.innerHeight,
      width = view?.width ?? window.innerWidth
    pop.style.maxHeight = ''
    const size = pop.getBoundingClientRect()
    const under = top + height - anchor.bottom - 2 * GAP,
      over = anchor.top - top - 2 * GAP
    // On touch the system's own copy menu stands above the words, so this goes below them. Where it fits on
    // neither side it takes the larger one and scrolls, so that it never lies over the words.
    const below = window.matchMedia?.('(pointer:coarse)').matches
      ? size.height <= under || (size.height > over && under >= over)
      : size.height > over && (size.height <= under || under >= over)
    const room = Math.max(120, below ? under : over),
      tall = Math.min(size.height, room)
    if (size.height > room) pop.style.maxHeight = room + 'px'
    const y = Math.max(top + GAP, below ? anchor.bottom + GAP : anchor.top - GAP - tall)
    const x = Math.max(GAP, Math.min(anchor.left, width - size.width - GAP))
    pop.style.left = x + 'px'
    pop.style.top = y + 'px'
  }

  function show(next, ...parts) {
    state = next
    pop.dataset.state = next
    pop.replaceChildren(...parts)
    pop.hidden = false
    if (pop.showPopover && !pop.matches(':popover-open')) pop.showPopover()
    place()
  }
  function close(back = false) {
    clearTimeout(timer)
    turn++
    stop?.abort()
    stop = undefined
    if (state === 'closed') return
    state = 'closed'
    if (pop.hidePopover && pop.matches(':popover-open')) pop.hidePopover()
    pop.hidden = true
    pop.replaceChildren()
    if (back) restore()
  }
  function restore() {
    draft.setSelectionRange(range.start, range.end)
    ;(surfaceOf() ?? draft).focus({preventScroll: true})
  }

  function offer() {
    anchor = rect()
    const open = button('✦ Ask Luma', 'ne-ask-open', box)
    open.title = 'Ask Luma about the selection (⌘J)'
    // A press must not take the selection away before the box has read it.
    open.onpointerdown = event => event.preventDefault()
    pop.setAttribute('aria-label', 'Ask Luma')
    show('button', open)
  }

  function who() {
    const line = make('p', 'ne-ask-who')
    const name = model()
    line.append(
      make('span', '', name ? 'Answered by ' + name : 'No provider is chosen.'),
      button('Settings', 'ne-ask-link', () => {
        close()
        settings()
      })
    )
    return line
  }

  function box() {
    if (state === 'button') anchor = rect()
    const form = make('form', 'ne-ask-form')
    const field = make('input', 'ne-ask-input')
    field.type = 'text'
    field.maxLength = 2000
    field.placeholder = 'What should Luma do with this?'
    field.setAttribute('aria-label', 'What should Luma do with this?')
    field.value = wanted
    const send = make('button', 'btn primary ne-ask-send', 'Ask')
    send.type = 'submit'
    send.disabled = !model()
    form.append(field, send)
    form.onsubmit = event => {
      event.preventDefault()
      if (field.value.trim() && model()) void run(field.value.trim())
    }
    const chips = make('div', 'ne-ask-chips')
    for (const [label, words] of CHIPS) {
      const chip = button(label, 'ne-ask-chip', () => void run(words))
      chip.disabled = !model()
      chips.append(chip)
    }
    pop.setAttribute('aria-label', 'Ask Luma about the selection')
    show('box', form, chips, who())
    field.focus({preventScroll: true})
  }

  async function run(words) {
    wanted = words
    const mine = ++turn
    stop = new AbortController()
    const waiting = make('p', 'ne-ask-busy', 'Luma is working…')
    waiting.setAttribute('role', 'status')
    const halt = button('Stop', 'btn quiet', () => {
      turn++
      stop.abort()
      announce('Stopped waiting. A finished answer is kept under AI previews.')
      box()
    })
    show('busy', waiting, halt, who())
    halt.focus({preventScroll: true})
    try {
      const text = await ask(range, words, stop.signal)
      if (mine !== turn) return
      if (typeof text !== 'string' || !text.trim()) throw Error('No answer came back. Try again.')
      answer = text
      result()
    } catch (error) {
      if (mine !== turn) return
      failed(error?.message || 'No answer came back. Try again.')
    }
  }

  const icon = (name, words, run) => iconed(button('', 'ne-ask-icon', run), name, words)
  const again = () => icon('RefreshCw', 'Try again', () => void run(wanted))
  // Stands at the top right of the popup.
  const discard = () => {
    const node = icon('X', 'Discard', () => close(true))
    node.classList.add('ne-ask-discard')
    return node
  }
  function failed(message) {
    const said = make('p', 'ne-ask-error', message)
    said.setAttribute('role', 'alert')
    const row = make('div', 'ne-ask-actions')
    row.append(again())
    show('failed', discard(), said, row, who())
  }
  function result(refused = '') {
    const text = make('div', 'ne-ask-answer', answer)
    text.tabIndex = 0
    text.setAttribute('aria-label', 'Answer')
    const said = make('p', 'ne-ask-error', refused)
    said.setAttribute('role', 'alert')
    said.hidden = !refused
    const row = make('div', 'ne-ask-actions')
    const put = button('Replace', 'btn primary', () => {
      if (draft.value.slice(range.start, range.end) !== range.text)
        return result('The selected text changed, so it was not replaced. You can insert the answer below or copy it.')
      if (replace(range, answer)) close()
    })
    put.disabled = !!refused
    row.append(
      put,
      button('Insert below', 'btn quiet ne-ask-second', () => {
        if (insert(range, answer)) close()
      }),
      icon('Copy', 'Copy', async () => {
        try {
          await window.navigator.clipboard.writeText(answer)
          announce('Copied to the clipboard.')
        } catch {
          announce('Copy was not allowed. Select the answer and copy it.', true)
        }
      }),
      again()
    )
    show('result', discard(), text, said, row, who())
    text.focus({preventScroll: true})
  }

  // The button comes once a selection has settled, never while a finger or the mouse is still drawing it.
  function follow() {
    clearTimeout(timer)
    if (state !== 'closed' && state !== 'button') return
    timer = setTimeout(() => {
      if (pressed || (state !== 'closed' && state !== 'button')) return
      const next = available() && selected()
      const surface = surfaceOf()
      const within = document.activeElement === draft || (surface && document.activeElement === surface)
      if (!next || !within) return state === 'button' ? close() : undefined
      range = next
      offer()
    }, SETTLE_MS)
  }
  const down = event => {
    if (pop.contains(event.target)) return
    pressed = true
    if (state === 'box' || state === 'button') close()
  }
  const up = () => {
    pressed = false
    follow()
  }
  const keys = event => {
    if (event.key === 'Escape' && state !== 'closed') {
      event.preventDefault()
      event.stopPropagation()
      close(pop.contains(event.target))
    } else if ((event.metaKey || event.ctrlKey) && event.key?.toLowerCase() === 'j') {
      const next = available() && selected()
      if (!next) return
      event.preventDefault()
      range = next
      anchor = rect()
      wanted = ''
      box()
    }
  }
  document.addEventListener('selectionchange', follow)
  draft.addEventListener('select', follow)
  document.addEventListener('pointerdown', down)
  document.addEventListener('pointerup', up)
  root.addEventListener('keydown', keys)
  window.addEventListener('resize', place)

  return {
    element: pop,
    dispose() {
      close()
      document.removeEventListener('selectionchange', follow)
      draft.removeEventListener('select', follow)
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('pointerup', up)
      root.removeEventListener('keydown', keys)
      window.removeEventListener('resize', place)
      pop.remove()
    }
  }
}
