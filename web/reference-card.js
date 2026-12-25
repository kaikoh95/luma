// Contract 5.3, in the page: the picker, the chip and the preview of a reference. Nothing is kept between two
// openings, and what one opening holds goes when the element it was opened from leaves the document.
import {authorName, button, element, linkStyle, sizeText} from './request-card.js'
import {searchField} from './search-field.js'
import {createList} from './list-window.js'

const facts = hit =>
  [
    hit.reference.kind,
    hit.archived && 'Archived',
    hit.published && 'Published',
    hit.here === false
      ? 'In other Universes' + (hit.universe ? ': ' + hit.universe : '')
      : !hit.here && hit.universe && `Universe: ${hit.universe}`
  ]
    .filter(Boolean)
    .join(' · ')

// Where the person was: focus, caret and the scroll of every box around it.
function place(document, returnTo) {
  const view = document.defaultView
  const focused = returnTo ?? document.activeElement
  const caret = typeof focused?.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null
  const selection = view.getSelection()
  const range = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null
  const scrolled = []
  for (let node = focused; node; node = node.parentElement)
    if (node.scrollTop || node.scrollLeft) scrolled.push([node, node.scrollTop, node.scrollLeft])
  const [x, y] = [view.scrollX, view.scrollY]
  return () => {
    if (focused?.isConnected) {
      focused.focus({preventScroll: true})
      if (caret) focused.setSelectionRange(...caret)
      else if (range && focused.contains(range.startContainer)) {
        selection.removeAllRanges()
        selection.addRange(range)
      }
    }
    for (const [node, top, left] of scrolled) {
      node.scrollTop = top
      node.scrollLeft = left
    }
    view.scrollTo(x, y)
  }
}

function dialog(document, label, from, onClose) {
  linkStyle(document)
  const restore = place(document, from)
  let closed = false
  // A close because the element left the page restores nothing: the window may show another page by then.
  const watcher =
    from &&
    new document.defaultView.MutationObserver(() => {
      if (!from.isConnected) close(true)
    })
  const close = gone => {
    if (closed) return
    closed = true
    watcher?.disconnect()
    onClose?.()
    sheet.close()
    if (gone !== true) restore()
  }
  const sheet = /** @type {any} */ (window).LumaModal.open({title: label, from, leave: () => (close(), false)})
  const {dialog: node, body} = sheet
  node.classList.add('luma-reference')
  watcher?.observe(document, {childList: true, subtree: true})
  return {node, body, close, closed: () => closed}
}

// An entry may stand in several Universes under one ID, so its row is told apart by the Universe too.
const rowKey = ({reference: {kind, workspace, universe, id}}) =>
  JSON.stringify([kind, workspace, kind === 'universe-entry' ? universe : null, id])

function results(host, {page, onPick}) {
  const document = host.ownerDocument
  // The list fills its host and mounts nothing in one without a height, so the box here is bounded.
  const box = element(document, 'div', 'luma-reference-list')
  host.append(box)
  const list = createList(box, {
    label: 'References',
    height: 56,
    empty: 'Nothing found',
    key: rowKey,
    page,
    row: hit => {
      const row = button(document, undefined, () => onPick(hit.reference))
      row.classList.add('luma-reference-row')
      row.append(element(document, 'strong', '', hit.title), element(document, 'span', '', facts(hit)))
      return row
    }
  })
  return {
    search: query => list.search(query),
    dispose: () => {
      list.dispose()
      box.remove()
    }
  }
}

// Where an input event has just typed an @ at the start of a word, else -1. An @ inside a word, as in a mail address,
// is text.
export function mentioned(event, field) {
  if (event.data !== '@' || event.isComposing) return -1
  const end = field.selectionStart ?? field.value.length
  return /(?:^|\s)@$/.test(field.value.slice(0, end)) ? end - 1 : -1
}

export function picker({client, anchor, kinds, onPick, universe = /** @type {() => any} */ (() => null)}) {
  const document = anchor.ownerDocument
  let open = null
  const close = () => open?.close()
  return {
    close,
    open(query = '') {
      close()
      let list,
        field,
        asked = null
      const search = text => (text === asked ? undefined : list.search((asked = text)))
      open = dialog(document, 'Choose a reference', anchor, () => {
        field?.dispose()
        list?.dispose()
        open = null
      })
      const shown = open
      // The list is made after the field, so that the field stands above it.
      field = searchField({label: 'Search references', search, show: () => {}})
      shown.body.append(field.element)
      list = results(shown.body, {
        page: async ({cursor, query: text, signal}) => {
          try {
            const chosen = universe()
            const input = {query: text, kinds, cursor, limit: 25, ...(chosen && {universe: chosen})}
            const answer = await client.call('references.search', input, {signal})
            return {items: answer.items, next: answer.cursor}
          } catch (error) {
            if (error.code === 'closed') shown.close()
            throw error
          }
        },
        onPick: reference => {
          shown.close()
          onPick(reference)
        }
      })
      const input = field.element.querySelector('input')
      input.focus()
      // Set as typing would, so that the field offers its clear button. The first items are asked for at once.
      input.value = query
      search(query).catch(() => {})
      input.dispatchEvent(new document.defaultView.Event('input', {bubbles: true}))
    }
  }
}

export function preview(reference, {client, go, returnTo}) {
  const document = returnTo?.ownerDocument ?? globalThis.document
  let list = null
  const shown = dialog(document, 'Preview', returnTo ?? document.activeElement, () => list?.dispose())
  const say = text => shown.body.replaceChildren(element(document, 'p', '', text))

  const show = async wanted => {
    say('Loading…')
    let found
    try {
      found = await client.call('references.resolve', {reference: wanted, body: true})
    } catch (error) {
      if (error.code === 'closed') shown.close()
      else if (!shown.closed()) say('Luma could not read this item. Try again.')
      return
    }
    if (shown.closed()) return
    if (found.state === 'ambiguous') {
      say('More than one item fits this name. Which one do you mean?')
      list = results(shown.body, {
        page: async () => ({items: found.candidates, next: null}),
        onPick: picked => {
          list.dispose()
          list = null
          show(picked)
        }
      })
      list.search('').catch(() => {})
      return
    }
    const hit = found.item
    if (found.state === 'not_found' || !hit) return say('This item is not available')
    shown.body.replaceChildren(
      ...[
        found.state === 'older' &&
          element(document, 'p', 'luma-reference-note', 'An older version. Title and author are those of today'),
        element(document, 'h2', '', hit.title),
        element(document, 'p', '', `${facts(hit)} · ${sizeText(hit.bytes)}`),
        element(document, 'p', '', `Author: ${authorName(hit.author)}`),
        hit.draftedBy && element(document, 'p', '', `Drafted by: ${authorName(hit.draftedBy)}`),
        element(document, 'div', 'luma-card-quote', found.body?.text ?? found.body?.transcript ?? hit.line),
        go &&
          button(document, 'Open', () => {
            shown.close()
            go(hit.reference, hit)
          })
      ].filter(Boolean)
    )
  }
  show(reference)
  return shown.close
}

export function chip(reference, {client, go}) {
  const {document} = globalThis
  linkStyle(document)
  const made = button(document, reference.label ?? reference.kind, () =>
    preview(reference, {client, go, returnTo: made})
  )
  made.classList.add('luma-reference-chip')
  return made
}
