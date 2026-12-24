// Contract 5.2: one card for every request, in both shells. The exports above the DOM part are pure.
// Everything that comes from a request is written with textContent, so no quote is ever markup.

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
  'ceiling',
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
  'limited'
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
// These give something up, so they wait for nothing.
const REFUSALS = new Set(['decline', 'discard'])
// Answers after which nothing is recorded, so the buttons come back.
const AGAIN = {needs_person: 'Open Luma on the coordinator to approve', busy: 'Luma is busy. Try again.'}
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

export const unknownFields = card => Object.keys(card).filter(name => !KNOWN.has(name))
// ended: the end of the text was in view. seen: the names of the files whose end was in view.
export const approveOn = (card, {ended, seen}) =>
  unknownFields(card).length === 0 && ended && card.files.every(file => seen.has(file.name))
export const shownList = (card, seen) => [
  ...new Set(card.files.filter(file => seen.has(file.name)).map(file => file.sha))
]
export const controlButtons = card =>
  card.control === 'choose'
    ? card.choices.map(choice => ({decision: 'choose', word: choice.label, choice: choice.id}))
    : (WORDS[card.control] ?? []).map(([decision, word]) => ({decision, word}))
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
  node.append(content, status)
  host.append(node)
  held.set(value.handoff, {node})
  return drawn({document, node, content, status, options, held}, value)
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

function drawn({document, node, content, status, options, held}, first) {
  const make = (tag, className, text) => element(document, tag, className, text)
  let value = first,
    seen = new Set(),
    ended = false,
    out = false,
    over = false,
    disposed = false,
    turn = 0
  let buttons = [],
    watchers = [],
    answerText = null,
    drawn = null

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
    const full = approveOn(value.card, {ended, seen})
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
    // A machine and a provider are named from the surface's own list where it has one.
    const named = (kind, id) => (id === null ? null : (options.label?.(kind, id) ?? id))
    const row = (name, text) => {
      if (text !== null && text !== undefined && text !== '') part(name, make('p', 'luma-card-value', String(text)))
    }

    content.append(make('h2', '', card.label ?? 'Luma'), make('p', 'luma-card-title', card.title))
    row('Agent', card.agent)
    row('Action', card.action)
    if (card.target) {
      const {kind, id, name} = card.target
      const own = kind === 'machine' || kind === 'provider' ? options.label?.(kind, id) : null
      row('Target', own ?? [name?.value, `${kind} ${id}`].filter(Boolean).join('\n'))
    }
    row('Machine', named('machine', card.machine))
    row('Provider', named('provider', card.provider))
    row('Model', card.model)
    row('Effort', card.effort)
    row('Mode', card.mode)
    if (card.addresses.length)
      part('Addresses', ...card.addresses.map((address, index) => quote(address, `addresses.${index}`, 'address')))
    if (card.text !== null) part('Text', quote(card.text, 'text'))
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
          item.textContent = 'This item is not available'
          return null
        }
        item.replaceChildren(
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
      part(null, make('p', '', `Made from something that only ${list} may read. The saved note has no such limit.`))
    }
    row('Who reads the result', card.reads)
    const size = part('Size', make('p', '', `Size of the request: ${sizeText(card.bytes)}`))
    if (referenceSize) size.append(referenceSize)
    const {calls, wallMs, outputBytes, hold} = card.ceiling
    if (calls || wallMs || outputBytes || hold !== 'none') {
      row(
        'Limits',
        `${calls} calls, ${(wallMs / 1000).toLocaleString('en-US')} seconds, ${sizeText(outputBytes)} of output per call, ${hold} limit`
      )
    }
    row(null, `Expires ${new Date(card.expires).toLocaleString()}`)

    if (!over) controls(card, quote)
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

  function controls(card, quote) {
    const bar = make('div', 'luma-card-controls')
    const add = ({decision, word, choice}) => {
      const made = button(document, word, () => answer(decision, choice))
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
    for (const item of controlButtons(card)) {
      number++
      // A choice too long for a button is read above it.
      if (item.choice !== undefined && card.files.some(file => file.name === `choices.${item.choice}.txt`)) {
        bar.append(quote(item.word, `choices.${item.choice}`, `choice ${number}`))
        add({...item, word: `Choose ${number}`})
      } else add(item)
    }
    content.append(bar)
  }

  const finish = text => {
    over = true
    for (const {made} of buttons) made.remove()
    buttons = []
    content.querySelector('.luma-card-controls')?.remove()
    say(text)
  }

  const inspect = async () =>
    (await options.client.call('inspect', {handoff: value.handoff})).data?.find(item => item.kind === 'card')?.value

  async function redraw(next) {
    if (disposed) return
    if (!next) return finish('Closed')
    if (held.get(value.handoff)?.node === node) held.delete(value.handoff)
    held.set(next.handoff, {node})
    value = next
    over = value.state !== 'open'
    draw()
    say('What was shown has changed. Look at the new card.')
  }

  async function answer(decision, choice = null) {
    if (out || over) return
    out = true
    enable()
    say('')
    try {
      const result = await press(value, decision, {
        client: options.client,
        open: options.open,
        choice,
        text: decision === 'answer' ? answerText.value : null,
        shown: shownList(value.card, seen)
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
      } else if (!result.problem) {
        // A Save is through only where its commit is done.
        finish(decision === 'save' && result.state !== 'done' ? 'Answered' : SENT[decision])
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
  }
  const standing = card => (card.state === 'answered' && DECIDED[card.decision]) || (STANDS[card.state] ?? 'Closed')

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
      // While a press is out its reply says what happened, so that it is announced once.
      if (out) return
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
    await Promise.all(
      [...mounted.values()]
        .filter(card => card.state && card.state().open && card.state().control !== 'save-discard')
        .map(card => card.answer('decline'))
    )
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
