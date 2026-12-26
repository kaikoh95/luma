// @ts-check
import {createClient} from './engine-client.js'

/** @typedef {{id: string, title: string, text: string, tags?: string[], themes?: string[], next?: string[]}} Entry */

const make = (tag, className = '', ...children) => {
  const made = document.createElement(tag)
  if (className) made.className = className
  made.append(...children)
  return made
}
const button = (text, press, className = 'btn') => {
  const made = /** @type {HTMLButtonElement} */ (make('button', className, text))
  made.type = 'button'
  made.onclick = press
  return made
}
// The owner's words stand as text, each in its own direction.
const words = (tag, className, text) => {
  const made = make(tag, className, text)
  made.dir = 'auto'
  return made
}

/**
 * The owner's Universes for an invited person: read only. Returns what takes it down and drops what was loaded.
 * @param {HTMLElement} host
 * @param {{owner: string, send: (entry: string, input: object, options?: {signal?: AbortSignal}) => Promise<any>}} given
 */
export function ownerUniverses(host, {owner, send}) {
  const client = createClient({send, surface: 'portal'})
  let picked = null,
    loading = /** @type {AbortController | null} */ (null),
    /** @type {Entry[]} */
    entries = []

  const heading = words('h1', '', `${owner}’s Universes`)
  heading.id = 'universes-title'
  heading.tabIndex = -1
  const picker = make('div', 'owner-universes-picker')
  const search = /** @type {HTMLInputElement} */ (make('input'))
  search.type = 'search'
  search.placeholder = 'Search'
  search.setAttribute('aria-label', 'Search this Universe')
  const field = make('label', 'field', search)
  const list = make('div', 'owner-universes-list')
  const said = make('p', 'library-info')
  said.setAttribute('role', 'status')
  const again = button('Try again', () => (picked ? show(picked) : start()))
  host.replaceChildren(make('div', 'library-head', heading), picker, field, list, said, again)
  field.hidden = again.hidden = true
  search.oninput = () => draw()

  function failed(error) {
    const none = error?.code === 'not_found' || error?.status === 404
    said.textContent = none ? 'Nothing here yet.' : 'This did not load.'
    again.hidden = none
  }

  function jump(id) {
    if (search.value) {
      search.value = ''
      draw()
    }
    const card = /** @type {HTMLElement | undefined} */ (
      [...list.children].find(one => /** @type {HTMLElement} */ (one).dataset.entry === id)
    )
    card?.scrollIntoView({block: 'start'})
    card?.focus({preventScroll: true})
  }

  function card(entry, titles) {
    const made = make('article', 'owner-universes-card', words('h2', '', entry.title || 'Untitled'))
    made.dataset.entry = entry.id
    made.tabIndex = -1
    if (entry.text) made.append(words('p', 'owner-universes-text', entry.text))
    if (entry.tags?.length) made.append(words('p', 'meta', entry.tags.map(tag => '#' + tag).join(' ')))
    const next = (entry.next ?? []).filter(id => titles.has(id))
    if (next.length) {
      const leads = next.map(id => button(titles.get(id), () => jump(id), 'btn quiet'))
      made.append(make('div', 'owner-universes-leads', make('span', 'meta', 'Leads to:'), ...leads))
    }
    return made
  }

  function draw(done = !loading) {
    const sought = search.value.trim().toLocaleLowerCase()
    const titles = new Map(entries.map(entry => [entry.id, entry.title || 'Untitled']))
    const fits = entry =>
      [entry.title, entry.text, ...(entry.tags ?? []), ...(entry.themes ?? [])]
        .join('\n')
        .toLocaleLowerCase()
        .includes(sought)
    const shown = entries.filter(fits)
    list.replaceChildren(...shown.map(entry => card(entry, titles)))
    said.textContent = !done ? 'Loading…' : shown.length ? '' : sought ? 'Nothing found.' : 'Nothing here yet.'
  }

  // One read at a time: what was asked before is given up.
  async function read(work) {
    loading?.abort()
    const mine = (loading = new AbortController())
    again.hidden = true
    said.textContent = 'Loading…'
    try {
      await work(mine.signal)
    } catch (error) {
      if (!mine.signal.aborted) failed(error)
    } finally {
      if (loading === mine) loading = null
    }
  }

  function show(id) {
    picked = id
    for (const one of picker.querySelectorAll('button')) {
      const on = one.dataset.universe === id
      one.className = on ? 'btn primary' : 'btn'
      one.setAttribute('aria-pressed', String(on))
    }
    entries = []
    search.value = ''
    field.hidden = true
    list.replaceChildren()
    return read(async signal => {
      let cursor = null
      do {
        const got = await client.call('knowledge.map', {universe: id, cursor}, {signal})
        if (signal.aborted) return
        entries.push(...got.entries)
        cursor = got.cursor
        field.hidden = !entries.length
        draw(!cursor)
      } while (cursor)
    })
  }

  function start() {
    return read(async signal => {
      const found = []
      let cursor = null
      do {
        const got = await client.call('knowledge.list', cursor ? {cursor} : {}, {signal})
        if (signal.aborted) return
        found.push(...got.items.filter(one => one.state !== 'away'))
        cursor = got.cursor
      } while (cursor)
      picker.replaceChildren(
        ...found.map(one => {
          const name = one.name || (one.origin === 'local' ? 'Personal' : 'Linked Universe')
          const choice = button(name, () => show(one.id))
          choice.dataset.universe = one.id
          choice.dir = 'auto'
          return choice
        })
      )
      if (!found.length) said.textContent = 'Nothing here yet.'
      // Its own read, after this one has ended.
      else queueMicrotask(() => void (signal.aborted || show((found.find(one => one.default) ?? found[0]).id)))
    })
  }
  void start()

  return () => {
    loading?.abort()
    client.close?.()
    entries = []
    host.replaceChildren()
  }
}
