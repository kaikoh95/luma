// @ts-check
// Contract 5.15, part 2, as the page draws it: what a turn brought stands in that turn, one card each. A card is
// made once for its key and written over after that, so focus and an open detail stay. Every text of a value is
// written with textContent.
import ICONS from './icons.js'
import {plain} from './references.js'
import {button, element, sizeText} from './request-card.js'

const STATES = {
  running: 'Running',
  waiting: 'Waiting',
  done: 'Done',
  denied: 'Denied',
  unavailable: 'Unavailable',
  stopped: 'Stopped',
  unknown: 'Not known',
  blocked: 'Blocked',
  reported: 'Reported',
  failed: 'Failed'
}
// The reasons are codes of Contract N. The page says them in its own words, and one it does not know by its name.
const REASONS = {
  needs_person: 'Only you can do this.',
  declined: 'You declined this.',
  denied: 'This was not allowed.',
  expired: 'The time for this ran out.',
  stale_revision: 'The item changed since it was read.',
  card_changed: 'What was shown has changed.',
  machine_offline: 'The machine cannot be reached.',
  coordinator_offline: 'The machine that runs Luma cannot be reached.',
  busy: 'Luma could not take this.',
  model_signed_out: 'The AI is signed out. Sign in to it on your computer.',
  files_refused: 'The AI did not accept these files.',
  answer_unreadable: 'Luma could not read the answer of the AI.',
  limit_reached: 'A limit was reached.',
  budget_reached: 'The budget does not cover this.',
  unsupported: 'This cannot be done here.',
  not_found: 'It is not available.',
  unknown_outcome: 'It is not known whether this took effect.',
  signed_out: 'Luma is signed out.',
  ambiguous: 'More than one item fits.',
  update_needed: 'Luma on the other machine is too old for this.',
  unpriced_route: 'This provider has no known price.'
}
const reasonText = code => (code ? (REASONS[code] ?? `Reason: ${code.replaceAll('_', ' ')}.`) : '')

const FILES = {
  ready: ['Ready', ''],
  offline: ['Offline', 'The machine that has this file is offline.'],
  changed: ['Changed', 'The file changed since it was saved.'],
  revoked: ['Revoked', 'Access to this file was revoked.'],
  unverified: ['This file cannot be checked', 'No receipt was kept for this file.']
}
const CHANGES = {saved: 'Saved', draft: 'Draft', published: 'Published'}
const OPENS = {
  note: 'Open note',
  draft: 'Open draft',
  automation: 'Open workflow',
  schedule: 'Open schedule',
  goal: 'Open goal'
}
const GONE = 'This item is not available'

const SPOKEN = {
  running: 'Luma is still working.',
  waiting: 'Luma is waiting for you.',
  done: 'Done. The result is in the chat.',
  reported: 'A result was reported. It is in the chat.',
  blocked: 'This is blocked. The chat says why.',
  denied: 'This was not allowed.',
  unavailable: 'This is not available.',
  stopped: 'This was stopped.',
  failed: 'This did not work. The chat says why.',
  unknown: 'It is not known how this ended.'
}
// A path as a model may write one: from the root, from home, from here or from a drive, or a file address.
const PATH = /(?:^|[\s"'`(=:])(?:~|\.{1,2})?\/[\w.-]|[A-Za-z]:\\|\\\\\w|file:/

// Read aloud. A turn that delegated, made a file or worked on a machine is said by its state alone.
export function speakable(turn) {
  const elsewhere =
    Boolean(turn.machine) ||
    (turn.results ?? []).some(card => card.kind === 'child' || card.kind === 'artefact' || card.name === 'session')
  const text = turn.state === 'done' && !elsewhere ? plain(turn.answer?.text ?? '') : ''
  return text && !PATH.test(text) ? text : (SPOKEN[turn.state] ?? SPOKEN.unknown)
}

const baseName = name => String(name).split(/[\\/]/).pop()

function write(node, text) {
  if (node.textContent !== text) node.textContent = text
  node.hidden = !text
}

// The parts that the kinds share. A line that has no text takes no room.
function frame(document) {
  const root = element(document, 'section', 'luma-result')
  root.setAttribute('role', 'group')
  const line = name => {
    const made = element(document, 'p', `luma-result-${name}`)
    made.hidden = true
    root.append(made)
    return made
  }
  const link = run => {
    const made = button(document, '', run)
    made.hidden = true
    root.append(made)
    return made
  }
  const offer = (made, word, title) => {
    write(made, word)
    made.setAttribute('aria-label', `${word}: ${title}`)
  }
  const name = (kind, title, state) => root.setAttribute('aria-label', [kind, title, state].filter(Boolean).join(', '))
  return {root, line, link, offer, name}
}

// A thing that was saved or made stands as a card with the icon of its kind.
const MARKS = {
  note: 'StickyNote',
  draft: 'NotebookPen',
  automation: 'Layers3',
  schedule: 'CalendarClock',
  goal: 'ListChecks'
}
function boxed({root}) {
  root.className += ' luma-result-boxed'
  const mark = element(root.ownerDocument, 'span', 'luma-result-icon')
  mark.setAttribute('aria-hidden', 'true')
  root.append(mark)
  let shown
  return (kind = 'file') => {
    const name = MARKS[kind] ?? 'File'
    if (name === shown) return
    shown = name
    mark.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`
  }
}

function childCard(document, {shell}) {
  const {root, line, link, offer, name} = frame(document)
  const title = line('title')
  const state = line('state')
  state.setAttribute('aria-live', 'polite')
  const reason = line('reason')
  const where = line('where')
  const summary = line('summary')
  const cut = line('note')
  const left = element(document, 'details', 'luma-result-left')
  const list = element(document, 'ul')
  left.append(element(document, 'summary', '', 'Left to do'), list)
  const planned = element(document, 'ol', 'luma-result-steps')
  root.append(planned, left)
  let card
  const open = link(() => shell.go('chat', `${card.chat}/${card.turn}`))
  let shown
  let listed
  return {
    root,
    set(next) {
      card = next
      const word = next.left.length && ['done', 'reported'].includes(next.state) ? 'Done in part' : STATES[next.state]
      write(title, next.using ? 'Using ' + next.title : (next.title ?? 'Delegated task'))
      const all = JSON.stringify(next.steps ?? [])
      if (all !== shown) planned.replaceChildren(...(next.steps ?? []).map(one => element(document, 'li', '', one)))
      shown = all
      planned.hidden = !next.steps?.length
      write(state, word ?? next.state)
      write(reason, reasonText(next.reason))
      write(where, next.machine ? `Ran on ${next.machine}` : '')
      const part = next.summary
      write(summary, part?.text ?? '')
      write(cut, part && part.text !== null && part.length > part.text.length ? 'Only the start is shown here.' : '')
      // The transcript keeps a fold open by this mark when it draws the row anew (Contract 5.14, 5).
      left.setAttribute('data-fold', keyOf(next))
      left.hidden = !next.left.length || !!next.using
      const items = JSON.stringify(next.left)
      if (items !== listed) list.replaceChildren(...next.left.map(one => element(document, 'li', '', one)))
      listed = items
      // One that cannot be seen or was not kept has no title, and nothing to go to.
      if (next.chat && next.turn && next.title) offer(open, 'Open chat', next.title)
      else open.hidden = true
      name('Delegated task', next.title, word)
    }
  }
}

function artefactCard(document, {preview}) {
  const made = frame(document)
  const {root, line, link, offer, name} = made
  const mark = boxed(made)
  const title = line('title')
  const facts = line('where')
  const state = line('state')
  state.setAttribute('aria-live', 'polite')
  const reason = line('reason')
  let card
  const open = link(() => preview(card))
  return {
    root,
    set(next) {
      card = next
      mark()
      // A path is never shown, also where an old row kept one as the name.
      const file = baseName(next.name)
      const [word, why] = FILES[next.state] ?? [next.state, reasonText(next.reason)]
      write(title, file)
      write(
        facts,
        [next.mime, next.bytes === null ? '' : sizeText(next.bytes), next.machine && `on ${next.machine}`]
          .filter(Boolean)
          .join(' · ')
      )
      write(state, word)
      write(reason, why)
      if (next.state === 'ready' && preview) offer(open, 'Open file', file)
      else open.hidden = true
      name('File', file, word)
    }
  }
}

function itemCard(document, {preview}) {
  const made = frame(document)
  const {root, line, link, offer, name} = made
  const mark = boxed(made)
  root.className += ' luma-result-item'
  const title = line('title')
  const state = line('state')
  const text = line('summary')
  let card
  const open = link(() => preview(card))
  return {
    root,
    set(next) {
      card = next
      const {kind, revision} = next.reference
      const word = CHANGES[next.change]
      mark(kind)
      write(title, next.title)
      write(state, [word, typeof revision === 'number' && `Revision ${revision}`].filter(Boolean).join(' · '))
      write(text, next.line ?? '')
      if (preview) offer(open, OPENS[kind] ?? 'Open', next.title)
      name('Item', next.title, word)
    }
  }
}

function leftCard(document, {store, preview}) {
  const {root, line, link, offer, name} = frame(document)
  const state = line('state')
  const title = line('title')
  const reason = line('reason')
  const note = line('note')
  const fault = line('fault')
  fault.setAttribute('role', 'alert')
  let card
  const resume = link(async () => {
    resume.disabled = true
    write(fault, '')
    try {
      await store.resume(card.operation)
    } catch {
      write(fault, 'That could not be continued. Try again.')
    }
    resume.disabled = false
  })
  const draft = link(() => preview(card))
  return {
    root,
    set(next) {
      card = next
      write(state, 'Left to do')
      write(title, next.title)
      write(reason, reasonText(next.reason))
      // The request that waits stands above the results of its turn, and only there.
      const waits = next.control === 'answer' || (next.control === 'open' && !next.draft)
      write(note, waits ? 'The request is above.' : '')
      if (next.control === 'continue' && next.operation) offer(resume, 'Continue', next.title)
      else resume.hidden = true
      if (next.draft && preview) offer(draft, 'Open draft', next.title)
      else draft.hidden = true
      name('Left to do', next.title)
    }
  }
}

// The pages of luma.navigate, by the name that SHELL.go takes (Contract 5.2). The app and the portal have each.
const PAGES = [
  'home',
  'pool',
  'goals',
  'activity',
  'clipboard',
  'schedules',
  'usage',
  'overview',
  'workflows',
  'chats',
  'desktops',
  'notes',
  'universes',
  'storage',
  'advanced',
  'settings',
  'account',
  'install'
]

// One link to a page of Luma. Nothing moves until the person presses it.
function openCard(document, {shell}) {
  const {root, line, link, offer, name} = frame(document)
  const title = line('title')
  const note = line('note')
  let card
  // A draft opens the filled form. The person sets the rest there, and nothing is saved before Save.
  const open = link(() =>
    card.draft ? shell.go(card.page, {draft: {text: card.draft, references: []}}) : shell.go(card.page)
  )
  return {
    root,
    set(next) {
      // A receipt of before names a page that Desktops took the place of.
      card = ['browsers', 'beams'].includes(next.page) ? {...next, page: 'desktops'} : next
      const there = PAGES.includes(card.page)
      write(title, next.title)
      write(note, there ? '' : 'This page is not available here.')
      if (there) offer(open, `Open ${next.title}`, next.title)
      else open.hidden = true
      name('Page', next.title)
    }
  }
}

// The text that the person takes to another program. What comes back from there is an ordinary message.
function handoverCard(document) {
  const {root, line, link, offer, name} = frame(document)
  const title = line('title')
  const note = line('note')
  const text = line('handover')
  const fault = line('fault')
  fault.setAttribute('role', 'alert')
  let card
  const copy = link(async () => {
    write(fault, '')
    try {
      await navigator.clipboard.writeText(card.text)
      write(copy, 'Copied')
    } catch {
      write(fault, 'This could not be copied. Select the text instead.')
    }
  })
  return {
    root,
    set(next) {
      const changed = card?.text !== next.text
      card = next
      write(title, `${next.name} in ${next.via}`)
      write(note, `Take this text to ${next.via}, then paste the answer here. Luma has not checked that answer.`)
      write(text, next.text)
      if (changed) offer(copy, 'Copy', next.name)
      name('Skill', next.name)
    }
  }
}

// The nodes in the order of the answer. The arrow to the next one points down, any other one names its target.
function drawing(document, {nodes, edges}) {
  const list = element(document, 'ol', 'luma-result-diagram')
  const labels = new Map(nodes.map(node => [node.id, node.label]))
  nodes.forEach((node, index) => {
    const row = element(document, 'li')
    row.append(element(document, 'strong', '', node.label))
    for (const edge of edges.filter(one => one.from === node.id)) {
      const next = edge.to === nodes[index + 1]?.id
      const target = labels.get(edge.to) ?? 'a step that is not shown'
      const words = next ? `↓ ${edge.label}` : `→ ${edge.label ? `${edge.label}: ` : ''}to ${target}`
      row.append(element(document, 'span', 'luma-result-arrow', words.trim()))
    }
    list.append(row)
  })
  return list
}

function diagramCard(document, {preview}) {
  const {root, line, link, offer, name} = frame(document)
  const title = line('title')
  const revision = line('where')
  const moved = line('reason')
  const body = element(document, 'div')
  root.append(body)
  const cut = line('note')
  let card, shown
  const open = link(() => preview(card))
  return {
    root,
    set(next) {
      card = next
      const value = next.value
      const there = value.items.length > 0
      write(title, there ? next.title : GONE)
      write(revision, there ? `Revision ${value.revision}` : '')
      write(moved, value.moved ? 'This answer is from an earlier version' : '')
      const items = JSON.stringify(value.items)
      if (items !== shown) body.replaceChildren(...value.items.map(one => drawing(document, one)))
      shown = items
      const omitted = value.omitted ? `${value.omitted} more left out.` : ''
      write(cut, value.partial || omitted ? `Only part of the answer is shown. ${omitted}`.trim() : '')
      if (there && preview) offer(open, 'Open diagram', next.title)
      else open.hidden = true
      name('Diagram', there ? next.title : GONE)
    }
  }
}

// The block is asked for once. Where no part added it, the step's own line is all there is.
function sessionCard(document, {shell}) {
  const {root, name} = frame(document)
  let asked = false,
    /** @type {(() => void) | null} */
    end = null
  return {
    root,
    set(next) {
      name('Session', next.title)
      if (asked) return
      asked = true
      end = shell.blocks.draw(root, {kind: 'session', id: next.id, value: next.value}, shell)
      root.hidden = !end
    },
    dispose: () => end?.()
  }
}

const MAKERS = {
  child: childCard,
  artefact: artefactCard,
  item: itemCard,
  left: leftCard,
  open: openCard,
  handover: handoverCard
}
const BLOCKS = {diagram: diagramCard, session: sessionCard}

function keyOf(card) {
  if (card.kind === 'child') return JSON.stringify(['child', card.chat, card.turn])
  if (card.kind === 'artefact') return JSON.stringify(['artefact', card.id])
  if (card.kind === 'left') return JSON.stringify(['left', card.step, card.operation])
  if (card.kind === 'block') return JSON.stringify(['block', card.name, card.id])
  if (card.kind === 'open') return JSON.stringify(['open', card.page])
  if (card.kind === 'handover') return JSON.stringify(['handover', card.id])
  return JSON.stringify([card.kind, card.reference?.kind, card.reference?.id, card.reference?.revision])
}

/** @param {any} host @param {any[]} cards @param {{store:any, shell:any, preview?:(card:any) => unknown}} options */
export function resultCards(host, cards, options) {
  const document = host.ownerDocument
  const list = element(document, 'div', 'luma-results')
  host.append(list)
  const held = new Map()

  function drop(key) {
    const view = held.get(key)
    view.dispose?.()
    view.root.remove()
    held.delete(key)
  }
  function update(next) {
    const wanted = new Map()
    for (const card of next) {
      const make = card.kind === 'block' ? BLOCKS[card.name] : MAKERS[card.kind]
      if (make) wanted.set(keyOf(card), {card, make})
    }
    for (const key of [...held.keys()]) if (!wanted.has(key)) drop(key)
    let index = 0
    for (const [key, {card, make}] of wanted) {
      let view = held.get(key)
      if (!view) held.set(key, (view = make(document, options)))
      // A node that stands in its place is not moved: a move would take its focus.
      const there = list.children[index++]
      if (there !== view.root) {
        if (there) there.before(view.root)
        else list.append(view.root)
      }
      view.set(card)
    }
  }
  update(cards)
  return {
    update,
    dispose() {
      for (const key of [...held.keys()]) drop(key)
      list.remove()
    }
  }
}
