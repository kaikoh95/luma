// Contract 5.2: one card for every request, in both shells. The exports above the DOM part are pure.
// Everything that comes from a request is written with textContent, so no quote is ever markup.
import {aiChoice} from './ai-choice.js'
import {proofFlow} from './connector-proof.js'

// How a program's own question starts (hub/program-codex.js), and what the card says for it.
const ASKS = {
  'Run a command': 'wants to run a command',
  'Change files': 'wants to change a file',
  'Use a tool': 'wants to use a tool'
}
const PROGRAMS = {codex: 'Codex CLI', claude: 'Claude Code', 'gemini-cli': 'Gemini CLI'}
// What a program on this computer or another of the owner's asks during its own run, or null. The card of such a
// question names the run's action as a start card does, so the class of its handoff tells the two apart.
export const programQuestion = (card, held = null) => {
  if (!card || card.label != null || card.provider == null || card.text == null) return null
  if (card.action != null && held !== 'provider-prompt') return null
  const at = card.text.indexOf('\n')
  const kind = card.text.slice(0, at)
  return at > 0 && Object.hasOwn(ASKS, kind) ? {kind, words: card.text.slice(at + 1)} : null
}
// A command that a program sends as its whole input: the command, and beside it every field that can change what it
// does. Its own description of it is not one.
const commandOf = words => {
  try {
    const {command, description, ...rest} = JSON.parse(words)
    if (typeof command !== 'string') return null
    return {command, beside: Object.entries(rest).map(([name, value]) => `${name}: ${JSON.stringify(value)}`)}
  } catch {
    return null
  }
}

// The fields of CARD (Contract H). Any other one is shown by name and keeps Approve off.
const KNOWN = new Set([
  'v',
  'title',
  'label',
  'agent',
  'action',
  'target',
  'reads',
  'machine',
  'provider',
  'model',
  'effort',
  'mode',
  'bytes',
  'patch',
  'text',
  'fields',
  'files',
  'addresses',
  'choices',
  'references',
  'chatRevision',
  'control',
  'expires',
  'limited',
  'forChat',
  'site',
  'ai',
  'always'
])
const WORDS = {
  press: [
    ['approve', 'Approve'],
    ['decline', 'Decline']
  ],
  'save-discard': [
    ['save', 'Save'],
    ['discard', 'Discard']
  ],
  answer: [['answer', 'Send']],
  open: [['open', 'Open']]
}
// What Always allow covers, for each standing yes, in the words of this card.
const ALWAYS = {
  reasoning_start: 'asking this AI, with this model, on this computer',
  task_and_workflow_start: 'starting this again: tasks with this program on this computer, or this workflow as it is',
  device_action: 'this action on this computer, for a year',
  own_note_save: 'saving notes that it drafted itself',
  web_address: 'reading addresses on this site'
}
// The decision that Approve for this chat sends with the choice 'chat'.
const FOR_CHAT = {press: 'approve', 'save-discard': 'save'}
// These give something up, so they wait for nothing.
const REFUSALS = new Set(['decline', 'discard'])
// Answers after which nothing is recorded, so the buttons come back.
const AGAIN = {needs_person: 'Approve in the Luma app or in the portal', busy: 'Luma is busy. Try again.'}
// On the surface that pressed, the card says what it sent, whatever state the run is in. 'Saved' alone needs more.
const SENT = {
  approve: 'Approved',
  decline: 'Declined',
  save: 'Saved',
  discard: 'Discarded',
  choose: 'Chosen',
  answer: 'Sent'
}
// The decision another surface gave. A save is not named: the card cannot know whether it went through.
const DECIDED = {approve: 'Approved', decline: 'Declined', choose: 'Chosen', answer: 'Sent', discard: 'Discarded'}
const STANDS = {
  answered: 'Answered',
  withdrawn: 'Withdrawn',
  expired: 'Expired',
  replaced: 'Replaced by a newer request'
}
// Why a confirmation of a connection's card sent nothing (Contract 5.6).
const NOT_SENT = {
  cancelled: 'Cancelled.',
  interrupted: 'The Mac slept or was locked. Press again.',
  busy: 'Another request is open in Luma.',
  unavailable: 'This request is no longer open.'
}

export const unknownFields = card => Object.keys(card).filter(name => !KNOWN.has(name))
// ended: the end of the text was in view. seen: the names of the files whose end was in view.
export const approveOn = (card, {ended, seen}) =>
  unknownFields(card).length === 0 && ended && card.files.every(file => seen.has(file.name))
export const shownList = (card, seen) => [
  ...new Set(card.files.filter(file => seen.has(file.name)).map(file => file.sha))
]
export const controlButtons = (card, held = null) => {
  if (card.control === 'choose')
    return [
      ...card.choices.map(choice => ({decision: 'choose', word: choice.label, choice: choice.id})),
      // A choice can always be refused.
      {decision: 'decline', word: 'No'}
    ]
  // The draft of a workflow is saved from its page, which Open leads to (Contract 5.2).
  const draftedFlow = card.control === 'save-discard' && card.target?.kind === 'automation'
  // A card that asks for a yes to an AI has an Allow in each row, so only the refusal stands below it.
  const offered = card.ai ? [['decline', 'No']] : (WORDS[card.control] ?? [])
  const words = draftedFlow ? [...WORDS.open, ['discard', 'Discard']] : offered
  const asked = programQuestion(card, held)
  const said = asked ? {approve: 'Allow once', decline: 'No'} : {}
  const made = words.map(([decision, word]) => ({decision, word: said[decision] ?? word}))
  // Contract 6.8: the same Save or Approve, and with it the further ones of this kind in the chat.
  if (card.forChat && FOR_CHAT[card.control])
    made.splice(1, 0, {
      decision: FOR_CHAT[card.control],
      word: card.site ? 'Approve ' + card.site + ' for this chat' : 'Approve for this chat',
      choice: 'chat'
    })
  // Beside Approve on the card of a connected program.
  if (card.always && FOR_CHAT[card.control] && !draftedFlow)
    made.splice(1, 0, {decision: FOR_CHAT[card.control], word: 'Always allow', choice: 'always'})
  return made
}
export async function press(value, decision, {client, open, choice = null, text = null, shown = []}) {
  if (decision === 'open') return open?.(value)
  return client.answer(value, decision, {choice, text, shown})
}

export const sizeText = bytes => `${bytes.toLocaleString('en-US')} bytes`
const KINDS = {
  owner: 'You',
  member: 'Member',
  connection: 'Connected agent',
  provider: 'Provider',
  external: 'Outside Luma',
  luma: 'Luma'
}
export const authorName = author =>
  author.label && author.label !== 'none' ? author.label : (KINDS[author.kind] ?? author.kind)

export function element(document, tag, className, text) {
  const made = document.createElement(tag)
  if (className) made.className = className
  if (text !== undefined) made.textContent = text
  return made
}
export function button(document, word, run) {
  const made = element(document, 'button', 'luma-card-button', word)
  made.type = 'button'
  made.addEventListener('click', run)
  return made
}
const styled = new WeakSet()
export function linkStyle(document) {
  if (styled.has(document)) return
  styled.add(document)
  const link = element(document, 'link')
  link.rel = 'stylesheet'
  link.href = '/request-card.css'
  document.head.append(link)
}

// Keys in order, as Contract H writes a field that is not a string.
const canonical = value =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.keys(value)
          .sort()
          .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(',')}}`
      : JSON.stringify(value)
// A field that is canonical JSON is shown as lines. Any other string stays as written, so that parsing hides nothing.
const structured = text => {
  if (!/^[[{]/.test(text)) return null
  try {
    const value = JSON.parse(text)
    return canonical(value) === text ? value : null
  } catch {
    return null
  }
}

// One card for one handoff in a document.
const firsts = new WeakMap()
let serial = 0

export function requestCard(host, value, options) {
  const document = host.ownerDocument
  linkStyle(document)
  if (!firsts.has(document)) firsts.set(document, new Map())
  const held = firsts.get(document)
  const first = held.get(value.handoff)
  if (first?.node.isConnected) return jump(host, first.node)
  const node = element(document, 'section', 'luma-card')
  node.id = `luma-card-${++serial}`
  node.tabIndex = -1
  const content = element(document, 'div')
  const status = element(document, 'p', 'luma-card-status')
  status.setAttribute('role', 'status')
  // What another surface wrote, and the code and link of a confirmation that is out.
  const said = element(document, 'div', 'luma-card-quote')
  said.hidden = true
  const proof = element(document, 'div', 'luma-card-proof')
  node.append(content, status, said, proof)
  host.append(node)
  held.set(value.handoff, {node})
  return drawn({document, node, content, status, said, proof, options, held}, value)
}

function jump(host, target) {
  const link = element(host.ownerDocument, 'a', 'luma-card-jump', 'Go to this request')
  link.href = `#${target.id}`
  link.addEventListener('click', event => {
    event.preventDefault()
    target.scrollIntoView({block: 'start'})
    target.focus({preventScroll: true})
  })
  host.append(link)
  return {update() {}, dispose: () => link.remove()}
}

function drawn({document, node, content, status, said, proof, options, held}, first) {
  const make = (tag, className, text) => element(document, tag, className, text)
  let value = first,
    seen = new Set(),
    ended = false,
    out = false,
    over = false,
    disposed = false,
    turn = 0
  let buttons = [],
    aiFoot = null,
    watchers = [],
    answerText = null,
    drawn = null
  // guarded: the sentences of the gates were in view, where the card needs them. job: cancels the confirmation that is out.
  let guarded = true,
    job = null,
    flow = null

  // Calls back once, when the end of a quote has been in view.
  const watch = (sentinel, done) => {
    const watcher = new document.defaultView.IntersectionObserver(
      entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        watcher.disconnect()
        done()
        enable()
      },
      {threshold: 1}
    )
    watchers.push(watcher)
    watcher.observe(sentinel)
  }
  const enable = () => {
    // The owner's own cards work at once. A connected program's waits until all of it was in view.
    const full = value.card?.label == null || (guarded && approveOn(value.card, {ended, seen}))
    for (const {made, decision} of buttons) {
      made.disabled = out || (!REFUSALS.has(decision) && !full) || (decision === 'answer' && !answerText?.value.trim())
    }
  }
  const say = text => {
    if (status.textContent !== text) status.textContent = text
  }

  function draw() {
    const card = value.card
    drawn = value.digest
    for (const watcher of watchers) watcher.disconnect()
    watchers = []
    buttons = []
    answerText = null
    seen = new Set()
    ended = false
    guarded = true
    said.hidden = true
    const mine = ++turn
    content.replaceChildren()
    if (!card) {
      content.append(make('p', '', 'This request cannot be shown.'))
      return
    }
    const files = new Map(card.files.map(file => [file.name, file]))

    // A QUOTE, inline or, where it is named in files, opened from the card.
    const quote = (text, name, what = 'text') => {
      const file = files.get(`${name}.txt`)
      const box = make('div')
      const block = make('div', 'luma-card-quote')
      const sentinel = make('span', 'luma-card-end')
      if (!file) {
        block.append(document.createTextNode(text), sentinel)
        box.append(block)
        return box
      }
      const line = make('p', 'luma-card-file', `${file.name}, ${sizeText(file.bytes)} `)
      const open = button(document, `Open ${what}`, () => {
        open.disabled = true
        block.classList.add('luma-card-long')
        block.tabIndex = 0
        const parsed = what === 'value' ? structured(text) : null
        block.append(parsed === null ? document.createTextNode(text) : lines(parsed, name, false), sentinel)
        box.append(block)
        watch(sentinel, () => seen.add(file.name))
      })
      line.append(open)
      box.append(line)
      return box
    }
    // An object as lines of name and value.
    // Inside an opened long text the box itself is the quote, so its strings carry no end mark of their own.
    const lines = (object, path, quoted = true) => {
      if (typeof object === 'string' && quoted) return quote(object, path)
      if (object === null || typeof object !== 'object') return make('span', 'luma-card-value', String(object))
      const entries = Object.entries(object)
      if (!entries.length) return make('span', 'luma-card-value', 'None')
      const list = make('dl', 'luma-card-lines')
      for (const [name, item] of entries) {
        const inner = make('dd')
        inner.append(lines(item, `${path}.${name}`, quoted))
        list.append(make('dt', '', name), inner)
      }
      return list
    }
    const part = (name, ...children) => {
      const section = make('div', 'luma-card-part')
      if (name) section.append(make('h3', '', name))
      section.append(...children)
      content.append(section)
      return section
    }
    // Resolves an item and writes what it is into box. Gives its size, or null where there is nothing to count.
    const resolved = async (box, {kind, id, revision}) => {
      const answer = await Promise.resolve()
        .then(() => {
          const reference = {v: 1, kind, workspace: null, id, universe: null, revision, sub: null, label: null}
          return options.references
            ? options.references.resolve(reference)
            : options.client.call('references.resolve', {reference})
        })
        .catch(() => null)
      if (mine !== turn) return null
      const hit = answer?.item
      if (!hit || answer.state === 'not_found') {
        box.textContent = 'This item is not available'
        return null
      }
      box.replaceChildren(
        make('strong', '', hit.title),
        ...[
          `${kind}, ${sizeText(hit.bytes)}`,
          `Author: ${authorName(hit.author)}`,
          hit.draftedBy && `Drafted by: ${authorName(hit.draftedBy)}`,
          answer.state === 'older' && 'An older version. Title and author are those of today'
        ]
          .filter(Boolean)
          .map(text => make('span', '', text))
      )
      return hit.bytes
    }
    // A machine and a provider are named from the surface's own list where it has one.
    const named = (kind, id) => (id === null ? null : (options.label?.(kind, id) ?? id))
    const row = (name, text) => {
      if (text !== null && text !== undefined && text !== '') part(name, make('p', 'luma-card-value', String(text)))
    }

    if (owns(card)) {
      choices(card)
      if (!over) controls(card, quote)
      enable()
      return
    }
    // The owner's own card is short. A connected program's shows everything, since its Approve waits for that.
    const short = card.label == null
    const details = short ? make('details', 'luma-card-details') : null
    if (details) details.append(make('summary', '', 'Details'))
    const aside = (name, text) => {
      if (text === null || text === undefined || text === '') return
      const section = make('div', 'luma-card-part')
      if (name) section.append(make('h3', '', name))
      section.append(make('p', 'luma-card-value', String(text)))
      if (details) details.append(section)
      else content.append(section)
    }
    const asked = programQuestion(card, value.class)
    if (asked) {
      const who = options.label?.('provider', card.provider) ?? PROGRAMS[card.provider] ?? card.provider
      const several = asked.kind === 'Change files' && asked.words.includes('\n')
      content.append(make('h2', '', `${who} ${several ? 'wants to change files' : ASKS[asked.kind]}`))
    } else content.append(make('h2', '', card.label ?? 'Luma'), make('p', 'luma-card-title', card.title))
    aside('Agent', card.agent)
    aside('Action', card.action)
    if (card.target) {
      const {kind, id, name} = card.target
      const own = kind === 'machine' || kind === 'provider' ? options.label?.(kind, id) : null
      const text = own ?? [name?.value, `${kind} ${id}`].filter(Boolean).join('\n')
      // A workflow that a connection drafted says so before the owner presses.
      if (kind === 'automation' && id !== 'new') {
        const item = make('div', 'luma-card-references', `${kind}: reading…`)
        part('Target', make('p', 'luma-card-value', text), item)
        resolved(item, {kind, id, revision: card.target.revision ?? null})
      } else if (short && !own && name?.value) {
        row('Target', name.value)
        aside('Target number', `${kind} ${id}`)
      } else aside('Target', text)
    }
    aside('Machine', named('machine', card.machine))
    aside('Provider', named('provider', card.provider))
    aside('Model', card.model === 'undisclosed' ? null : card.model)
    aside('Effort', card.effort)
    aside('Mode', card.mode)
    if (card.addresses.length)
      part('Addresses', ...card.addresses.map((address, index) => quote(address, `addresses.${index}`, 'address')))
    const command = asked?.kind === 'Run a command' && !files.has('text.txt') ? commandOf(asked.words) : null
    if (command) {
      part(null, quote(command.command, 'text'))
      for (const line of command.beside) part(null, make('p', 'luma-card-value', line))
      aside('As it was asked', asked.words)
    } else if (asked && !files.has('text.txt')) part(null, quote(asked.words, 'text'))
    else if (card.text !== null) part('Text', quote(card.text, 'text'))
    for (const field of card.fields) {
      const parsed = files.has(`fields.${field.name}.txt`) ? null : structured(field.value)
      part(
        field.name,
        parsed === null ? quote(field.value, `fields.${field.name}`, 'value') : lines(parsed, `fields.${field.name}`)
      )
    }
    if (card.patch) {
      const change = part('Change')
      if (card.patch.title !== null)
        change.append(make('h4', '', 'Title'), quote(card.patch.title, 'patch.title', 'title'))
      card.patch.changes.forEach((item, index) => change.append(lines(item, `patch.changes.${index}`)))
    }
    if (card.files.length) row('Long text', card.files.map(file => `${file.name}, ${sizeText(file.bytes)}`).join('\n'))
    for (const name of unknownFields(card)) part(name, lines(card[name], name))

    let referenceSize = null
    if (card.references.length) {
      const list = make('ul', 'luma-card-references')
      part('References', list)
      referenceSize = make('p', '', 'Size of the references: reading…')
      const found = card.references.map(async ({kind, id, revision}) => {
        const item = make('li', '', `${kind}: reading…`)
        list.append(item)
        return resolved(item, {kind, id, revision})
      })
      Promise.all(found).then(sizes => {
        const known = sizes.filter(size => size !== null)
        referenceSize.textContent =
          `Size of the references: ${sizeText(known.reduce((sum, size) => sum + size, 0))}` +
          (known.length < sizes.length ? `, without ${sizes.length - known.length} that cannot be read` : '')
      })
    }
    // Said in Luma's own words, so that the owner knows it before the Save.
    if (card.limited) {
      const names = card.limited.map(id => named('machine', id))
      const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
      // A step of a workflow says where its result goes. A draft says what holds for the saved note.
      const sentence =
        card.action === 'tasks.run'
          ? `${names.length ? `This workflow read something that only ${list} may read` : 'This workflow read things that no one machine may read together'}. Its result goes to ${named('machine', card.machine)}.`
          : `Made from ${names.length ? `something that only ${list} may read` : 'things that no one machine may read together'}. The saved note has no such limit.`
      part(null, make('p', '', sentence))
    }
    aside('Who reads the result', card.reads)
    aside('Size', `Size of the request: ${sizeText(card.bytes)}`)
    if (referenceSize) (details ?? content).append(referenceSize)
    if (card.provider != null) aside(null, 'It runs until it is done. You can stop it at any time.')
    // A question of a program waits until it is answered: its time, the end of the year 9999, says nothing.
    if (card.expires < 253402214400000) aside(null, `Expires ${new Date(card.expires).toLocaleString()}`)
    // A card with a connection behind it says what holds on this computer, and Approve waits until that was in view.
    if (card.label != null && !over) guard(part(null), mine)

    if (card.ai) choices(card)
    if (!over) controls(card, quote)
    if (details) content.append(details)
    // The end of every inline quote, or of the card's content where it has none: the whole text is shown first.
    const ends = [...content.querySelectorAll('.luma-card-end')]
    if (!ends.length) ends.push(content.appendChild(make('span', 'luma-card-end')))
    let left = ends.length
    for (const sentinel of ends)
      watch(sentinel, () => {
        if (--left === 0) ended = true
      })
    enable()
  }

  const owns = card => !!card?.ai && card.label == null

  function choices(card) {
    const view = document.defaultView
    const drawnRows = aiChoice(document, card.ai, {
      allow: row => answer('approve', row.id),
      other: () => view.dispatchEvent(new view.CustomEvent('lumaAgentSetup'))
    })
    if (!over) for (const made of drawnRows.buttons) buttons.push({made, decision: 'approve'})
    else for (const made of drawnRows.buttons) made.remove()
    content.append(drawnRows.node)
    aiFoot = drawnRows.foot
  }

  function guard(box, mine) {
    guarded = false
    const load = () =>
      options.client
        .call('agents.guard', {})
        .then(({sentences}) => {
          if (mine !== turn) return
          const sentinel = make('span', 'luma-card-end')
          box.replaceChildren(...sentences.map(text => make('p', '', text)), sentinel)
          watch(sentinel, () => {
            guarded = true
          })
        })
        .catch(() => {
          if (mine !== turn) return
          box.replaceChildren(
            make('p', '', 'Luma could not say what holds on this computer.'),
            button(document, 'Try again', load)
          )
        })
    load()
  }

  function controls(card, quote) {
    const bar = card.ai ? aiFoot : make('div', 'luma-card-controls')
    const add = ({decision, word, choice}) => {
      const made = button(document, word, () => answer(decision, choice))
      // The yes is the dark button, as on today's cards.
      const first = decision === 'choose' && choice === card.choices[0]?.id
      if (first || (['approve', 'save', 'answer', 'open'].includes(decision) && !choice)) made.classList.add('primary')
      // The short question of an AI program has the green main button, as the card that asks for its connection.
      if (((decision === 'approve' && !choice) || first) && programQuestion(card, value.class))
        made.classList.add('program')
      buttons.push({made, decision})
      bar.append(made)
    }
    if (card.control === 'answer') {
      answerText = make('textarea')
      answerText.setAttribute('aria-label', 'Your answer')
      answerText.addEventListener('input', enable)
      bar.append(answerText)
    }
    let number = 0
    for (const item of controlButtons(card, value.class)) {
      number++
      // A choice too long for a button is read above it.
      if (item.choice !== undefined && card.files.some(file => file.name === `choices.${item.choice}.txt`)) {
        bar.append(quote(item.word, `choices.${item.choice}`, `choice ${number}`))
        add({...item, word: `Choose ${number}`})
      } else add(item)
    }
    if (card.always)
      content.append(
        make(
          'p',
          '',
          `Always allow also covers, from now on, ${ALWAYS[card.always.name]}. Take it back on the Connected agents page.`
        )
      )
    if (!card.ai) content.append(bar)
  }

  const finish = text => {
    over = true
    for (const {made} of buttons) made.remove()
    buttons = []
    content.querySelector('.luma-card-controls')?.remove()
    say(text)
  }
  // The words that another surface gave as its answer.
  const recorded = card => {
    said.textContent = card?.state === 'answered' && card.decision === 'answer' ? (card.text ?? '') : ''
    said.hidden = !said.textContent
  }

  const inspect = async () =>
    (await options.client.call('inspect', {handoff: value.handoff, wait: 0})).data?.find(item => item.kind === 'card')
      ?.value

  async function redraw(next) {
    if (disposed) return
    if (!next) return finish('Closed')
    if (held.get(value.handoff)?.node === node) held.delete(value.handoff)
    held.set(next.handoff, {node})
    value = next
    if (value.state !== 'open') return stands()
    over = false
    draw()
    say('What was shown has changed. Look at the new card.')
  }

  // The code and the link of a confirmation. It is drawn anew only where one of them changes.
  function progress(state, stop, at) {
    if (stop.signal.aborted || disposed || state.state !== 'open') return
    say(state.waits.includes('os') ? 'Confirm with macOS on this computer.' : 'Waiting for your confirmation…')
    const signature = JSON.stringify([state.waits, state.approve])
    if (signature === at.drawn) return
    at.drawn = signature
    const parts = []
    if (state.waits.includes('challenge') && state.approve) {
      const {code, url} = state.approve
      const link = make('a', '', 'Approve in your browser')
      if (options.client.surface === 'app') {
        // The page never names the address to the app: the app asks its own hub for it.
        link.href = '#'
        link.addEventListener('click', async event => {
          event.preventDefault()
          const reply = await document.defaultView.webkit?.messageHandlers?.lumaPress
            ?.postMessage({approve: state.id})
            .catch(() => null)
          if (reply?.outcome !== 'sent' && !stop.signal.aborted)
            say('The link could not be opened. Cancel and try again.')
        })
      } else {
        link.href = url
        link.target = '_blank'
        link.rel = 'noopener'
      }
      parts.push(make('p', '', `Code ${code}. Check that the page shows the same code.`), link)
    }
    parts.push(button(document, 'Cancel', () => stop.abort()))
    proof.replaceChildren(...parts)
  }

  // What the card says once a confirmation ended without the answer being recorded as it was pressed.
  async function refused(code) {
    const words = AGAIN[code] ?? `Luma reports ${code}.`
    let next
    try {
      next = await inspect()
    } catch {
      if (!disposed) say(words)
      return
    }
    if (disposed) return
    if (next?.state === 'open' && next.digest === value.digest) say(words)
    else await redraw(next)
  }

  // A card with a connection behind it is answered by a confirmation with its proofs (Contract 5.6).
  async function confirm(decision, choice, text) {
    const stop = (job = new AbortController())
    const at = {drawn: null}
    flow ??= proofFlow({client: options.client, surface: options.client.surface})
    let state
    try {
      state = await flow.press(
        value,
        decision,
        {choice, text, shown: shownList(value.card, seen)},
        {on: next => progress(next, stop, at), signal: stop.signal}
      )
    } catch (error) {
      if (disposed) return
      if (error.code === 'unreachable') return say('No answer from Luma. Try again.')
      return refused(error.code)
    }
    if (disposed) return
    if (proof.contains(document.activeElement)) node.focus({preventScroll: true})
    if (state.state === 'done') {
      const {answered, result} = state.value
      // A problem stands beside the answer, and a Save is through only where its commit is done.
      finish(
        result.problem
          ? reported(result.problem)
          : answered === 'save' && result.state !== 'done'
            ? 'Answered'
            : SENT[answered]
      )
    } else if (state.state === 'refused') await refused(state.code)
    else if (state.state === 'expired') say('The time ran out. Press again.')
    else say(NOT_SENT[state.outcome] ?? AGAIN[state.code] ?? NOT_SENT.cancelled)
  }

  async function answer(decision, choice = null) {
    if (out || over) return
    out = true
    enable()
    say('')
    const text = decision === 'answer' ? answerText.value : null
    try {
      if (value.card.label != null && decision !== 'open') return await confirm(decision, choice, text)
      const result = await press(value, decision, {
        client: options.client,
        open: options.open,
        choice,
        text,
        // Only a connected program's card gets this far with a label, and that one is confirmed above.
        shown: value.card.label == null ? value.card.files.map(file => file.sha) : shownList(value.card, seen)
      })
      if (disposed || decision === 'open') return
      if (result.problem === 'card_changed') await redraw(await inspect())
      else if (AGAIN[result.problem]) say(AGAIN[result.problem])
      else if (result.problem === 'expired') finish('Expired')
      else if (result.repeated) {
        // The answer that stood may be another surface's, also after a press of this one whose reply was lost.
        const stood = await inspect().catch(() => undefined)
        if (disposed) return
        const word = stood ? standing(stood) : 'Answered'
        finish(decision === 'save' && result.problem && word === 'Answered' ? reported(result.problem) : word)
        recorded(stood)
      } else if (!result.problem) {
        // A Save is through only where its commit is done.
        const sent = decision === 'save' && result.state !== 'done' ? 'Answered' : SENT[decision]
        finish(choice === 'chat' ? `${sent}. Approved for the rest of this chat, until you press Stop.` : sent)
      } else {
        // A refusal records nothing and leaves the card open. The card itself says which of the two it was.
        let next
        try {
          next = await inspect()
        } catch {
          if (!disposed) say(`Luma reports ${result.problem}.`)
          return
        }
        if (disposed) return
        if (next?.state === 'open') {
          if (next.digest !== value.digest) await redraw(next)
          else say(`Luma reports ${result.problem}.`)
        } else if (next && next.state !== 'answered') finish(standing(next))
        else finish(decision === 'save' ? reported(result.problem) : SENT[decision])
      }
    } catch (error) {
      if (!disposed)
        say(error.code === 'unreachable' ? 'No answer from Luma. Try again.' : 'Luma could not answer. Try again.')
    } finally {
      out = false
      job = null
      proof.replaceChildren()
      if (!disposed) {
        // A value that came in while the press was out is drawn now, where the press ended without an outcome.
        if (!over && value.state !== 'open') stands()
        else {
          if (!over && value.digest !== drawn) draw()
          enable()
        }
      }
    }
  }
  const reported = problem => `Answered. Luma reports ${problem}.`

  // A state that is no longer open came from elsewhere: an expiry, or the other surface.
  function stands() {
    over = true
    draw()
    say(standing(value))
    recorded(value)
  }
  // A choice is named by the label it has on the card, never by what this page sent.
  const standing = card => {
    const word = (card.state === 'answered' && DECIDED[card.decision]) || (STANDS[card.state] ?? 'Closed')
    const chosen =
      card.state === 'answered' &&
      card.decision === 'choose' &&
      card.card?.choices.find(item => item.id === card.choice)
    return chosen ? `${word}: ${chosen.label}` : word
  }

  if (value.state === 'open') draw()
  else stands()

  return {
    update(next) {
      const same = next.digest === value.digest && next.state === value.state
      if (same || disposed) return
      // An outcome that is shown stays: the state only repeats it.
      if (over && next.digest === value.digest) {
        value = next
        return
      }
      value = next
      // While a press is out its reply says what happened, so that it is announced once. A confirmation can wait for
      // minutes, so one for a card that no longer waits is ended. One that already commits still reports its end.
      if (out) return void (value.state !== 'open' && job?.abort())
      if (value.state !== 'open') return stands()
      over = false
      draw()
      say('')
    },
    answer,
    state: () => ({open: !over, control: value.card?.control}),
    dispose() {
      disposed = true
      turn++
      job?.abort()
      for (const watcher of watchers) watcher.disconnect()
      if (held.get(value.handoff)?.node === node) held.delete(value.handoff)
      node.remove()
    }
  }
}

// The cards of one connection, stacked under its label.
export function cards(host, values, options) {
  const document = host.ownerDocument
  linkStyle(document)
  const stack = element(document, 'section', 'luma-card-stack')
  const heading = element(document, 'h2')
  const list = element(document, 'div')
  // Drafts and their cards are left: Decline all closes the other cards of the connection (Contract H).
  const all = button(document, 'Decline all', async () => {
    all.disabled = true
    // One after the other: each card of a connection asks for its own proof, and the app shows one prompt at a time.
    for (const card of [...mounted.values()]) {
      if (card.state && card.state().open && card.state().control !== 'save-discard') await card.answer('decline')
    }
    all.disabled = false
  })
  stack.append(heading, all, list)
  host.append(stack)
  const mounted = new Map()
  const update = next => {
    heading.textContent = next[0]?.card?.label ?? 'Luma'
    const wanted = new Set(next.map(value => value.handoff))
    for (const [handoff, card] of mounted)
      if (!wanted.has(handoff)) {
        card.dispose()
        mounted.delete(handoff)
      }
    for (const value of next) {
      if (mounted.has(value.handoff)) mounted.get(value.handoff).update(value)
      else mounted.set(value.handoff, requestCard(list, value, options))
    }
  }
  update(values)
  return {
    update,
    dispose() {
      for (const card of mounted.values()) card.dispose()
      stack.remove()
    }
  }
}
