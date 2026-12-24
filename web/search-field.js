// One search field with one timing rule and one clear control (Contract 5.2).
import icons from './icons.js'
import {style} from './list-window.js'

export function searchField({
  label,
  delay = 250,
  search,
  show,
  clock = {now: Date.now, sleep: ms => new Promise(done => setTimeout(done, ms))},
  document = globalThis.document
}) {
  style(document)
  const element = document.createElement('div')
  element.className = 'luma-search'
  const input = document.createElement('input')
  input.type = 'text'
  input.setAttribute('role', 'searchbox')
  input.setAttribute('aria-label', label)
  input.placeholder = label
  input.autocomplete = 'off'
  const clearButton = document.createElement('button')
  clearButton.type = 'button'
  clearButton.setAttribute('aria-label', 'Clear search')
  clearButton.textContent = '×'
  const mark = document.createElement('span')
  mark.className = 'luma-search-icon'
  mark.setAttribute('aria-hidden', 'true')
  mark.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons.Search}</svg>`
  element.append(mark, input)

  let wait = 0,
    current = null,
    composing = false
  function offer() {
    if (!input.value) clearButton.remove()
    else if (!clearButton.isConnected) element.append(clearButton)
  }
  async function run() {
    wait++
    current?.abort()
    const mine = (current = new AbortController()),
      query = input.value
    let value
    // A product reports its own errors inside search. A query that fails shows nothing.
    try {
      value = await search(query, mine.signal)
    } catch {
      return
    }
    if (!mine.signal.aborted) show(value, query)
  }
  async function later() {
    const mine = ++wait
    await clock.sleep(delay)
    if (mine === wait) run()
  }
  function clear() {
    composing = false
    input.value = ''
    // The focus moves before the button that may hold it goes.
    input.focus()
    offer()
    run()
  }

  input.addEventListener('input', event => {
    offer()
    if (!composing && !event.isComposing) later()
  })
  input.addEventListener('compositionstart', () => {
    composing = true
    wait++
  })
  input.addEventListener('compositionend', () => {
    composing = false
    offer()
    later()
  })
  input.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !input.value || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    clear()
  })
  clearButton.addEventListener('click', clear)

  return {
    element,
    value: () => input.value,
    clear,
    dispose() {
      wait++
      current?.abort()
      element.remove()
    }
  }
}
