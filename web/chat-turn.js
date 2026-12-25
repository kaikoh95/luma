// @ts-check
// Contract 5.14, part 6: one turn, the same in the app, in the portal and in the popup. One grid, the mascot in
// its gutter and one column, and in that column in one order: the question, the status line, the waiting card, the
// answer, the results, the sources, Agent activity and the actions. Every node is made once and written over.
// The waiting card is requestCard for each open handoff of the turn, read with inspect alone. Nothing here starts
// or answers anything by itself.
import {drawActivity, reasonText, turnStyle} from './chat-activity.js'
import {resultCards} from './chat-results.js'
import {createText} from './chat-text.js'
import {iconed} from './chat-composer.js'
import {preview as previewReference} from './reference-card.js'
import {button, cards as cardStack, element, requestCard} from './request-card.js'

const WORDS = {
  sending: 'Sending',
  refused: 'This was not sent.',
  running: 'Working',
  failed: 'This did not work.',
  denied: 'This was not allowed.',
  unavailable: 'This is not available.',
  blocked: 'This is blocked.',
  unknown: 'It is not known how this ended.'
}
const LINKS = {
  behind: 'Catching up',
  reconnecting: 'Reconnecting',
  offline: 'Offline. Luma cannot be reached.',
  ended: 'Access to this chat has ended.'
}
const ENDED = ['done', 'reported', 'failed', 'denied', 'stopped', 'unavailable']
const session = card => card.kind === 'block' && card.name === 'session'
const sentence = (...parts) => parts.filter(Boolean).join(' ')

function write(node, text) {
  if (node.textContent !== text) node.textContent = text
  node.hidden = !text
}

// What a program says it does, as the page says it.
const DOING = {
  'It is running a command.': 'Running a command',
  'It is changing files.': 'Changing files',
  'It is reading.': 'Reading a file',
  'It is searching the web.': 'Searching the web',
  'It is using a tool.': 'Using a tool'
}
// The line while an AI answers: the step of Luma's own AI, or the program and what it says it does.
function working(turn, names) {
  const calls = turn.activity?.calls ?? []
  const last = calls.at(-1)
  if (turn.doing || (last && names?.program?.(last.provider, last.machine))) {
    const who = last && names?.provider(last.provider, last.machine)
    return DOING[turn.doing] ?? `${who ?? 'The program'} is working`
  }
  return `Planning step ${calls.filter(call => call.kind !== 'provider').length || 1}`
}
function statusOf(live, names) {
  const {turn} = live
  const why = reasonText(turn.reason)
  if (turn.paused) return sentence('Paused.', why)
  if (turn.state === 'running' && LINKS[live.link]) return sentence(LINKS[live.link], reasonText(live.code))
  if (turn.state === 'running' && turn.until > Date.now()) {
    const at = new Date(turn.until).toLocaleString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'})
    return `The AI provider asked to wait. Luma goes on by itself at ${at}.`
  }
  if (turn.state === 'running') {
    const step = turn.steps?.findLast(one => one.state === 'running')
    if (step && step.action !== 'luma.ask' && step.title !== 'Ask Luma') return step.title
    return step || turn.doing ? working(turn, names) : WORDS.running
  }
  if (turn.state === 'stopped') {
    // What is left to do: the asked steps that have not ended.
    const left = (turn.results ?? []).filter(card => card.kind === 'left').map(card => card.title)
    const steps = (turn.steps ?? []).filter(step => step.required && !ENDED.includes(step.state)).map(s => s.title)
    const open = left.length ? left : steps
    return open.length ? `Stopped. Left to do: ${open.join(', ')}` : 'Stopped'
  }
  if (turn.state === 'done' || turn.state === 'reported' || turn.state === 'waiting') return ''
  return sentence(WORDS[turn.state] ?? `State: ${turn.state}`, why)
}

/**
 * @param {any} host @param {any} live
 * @param {{store:any, shell:any, frame?:'full'|'popup', source?:{chip:Function, openSource:Function}|null, present?:{viewer:Function, choose:Function, draw:Function, saveToNote:Function}|null, mention?:(()=>((name:string)=>unknown)|null)|null, names?:{machine:Function, provider:Function}|null, saveNote?:(()=>((text:string)=>unknown)|null)|null, files?:((references:any[])=>any)|null}} options
 * mention gives what Ask Luma of a file does now, or null where this chat has no message box.
 * present is {viewer, choose, draw, saveToNote} of web/chat-present.js. Without it the answer is text alone.
 */
export function drawTurn(
  host,
  live,
  {
    store,
    shell,
    frame = 'full',
    source = null,
    present = null,
    mention = null,
    names = null,
    saveNote = null,
    files = null
  }
) {
  const document = host.ownerDocument
  turnStyle(document)
  const make = (tag, name, part) => {
    const made = element(document, tag, `luma-turn-${name}`)
    if (part) made.dataset.part = part
    return made
  }
  const root = element(document, 'div', 'luma-turn')
  root.dataset.frame = frame
  const mascot = make('div', 'mascot')
  mascot.setAttribute('aria-hidden', 'true')
  // Today's avatar with its face, which the theme draws.
  const avatar = element(document, 'div', 'luma-chat-avatar')
  const orb = element(document, 'img')
  orb.alt = ''
  orb.src = '/orb.png'
  const face = element(document, 'div', 'luma-chat-face')
  face.append(element(document, 'span'), element(document, 'em'), element(document, 'span'))
  avatar.append(orb, face)
  mascot.append(avatar)
  const column = make('div', 'column')
  const question = make('div', 'question', 'question')
  const asked = make('p', 'ask')
  const steers = make('ul', 'steers')
  steers.setAttribute('aria-label', 'Added while it ran')
  const sent = make('div', 'sent')
  let listed = ''
  question.append(asked, sent, steers)
  const status = make('p', 'status', 'status')
  status.setAttribute('role', 'status')
  const waiting = make('div', 'waiting', 'waiting')
  waiting.tabIndex = -1
  const orphan = make('p', 'orphan')
  const again = button(document, 'Check again', () => recheck())
  const requests = make('div', 'requests')
  waiting.append(orphan, again, requests)
  const before = make('div', 'before', 'session')
  const answer = make('div', 'answer', 'answer')
  const rest = make('p', 'rest')
  const views = make('div', 'views', 'views')
  const results = make('div', 'results', 'results')
  const sources = make('div', 'sources', 'sources')
  const sourceList = element(document, 'ol')
  sourceList.setAttribute('aria-label', 'Sources')
  sources.append(sourceList)
  const walk = make('p', 'walk', 'walk')
  const activityHost = make('div', 'activity')
  const actions = make('div', 'actions', 'actions')
  const note = make('p', 'note')
  // What answered, then the small buttons.
  const label = make('span', 'label')
  label.dir = 'auto'
  const body = [
    activityHost,
    status,
    before,
    answer,
    rest,
    ...(present ? [views] : []),
    walk,
    results,
    sources,
    waiting,
    actions
  ]
  column.append(question, ...body)
  root.append(mascot, column)
  host.append(root)

  let current = live,
    disposed = false,
    shownSources = ''
  const client = () => shell.engine
  const context = () => ({
    client: client(),
    shell,
    chat: current.turn.chat,
    turn: current.turn.id,
    mention: mention?.()
  })
  // A source that a result names opens as its chip does.
  const cited = source ? one => source.openSource(one, {...context(), returnTo: document.activeElement}) : undefined
  // Each closed fence of luma-view is checked against the turn as it stands then, and drawn in its own panel.
  const fences = []
  const view = (panel, proposal) => {
    const {results: cards, sources: list} = current.turn
    const made = /** @type {any} */ (present).viewer({
      answer: current.text,
      results: cards,
      sources: list,
      shell,
      preview: cited
    })
    fences.push(made)
    made.view(panel, proposal)
  }
  const text = createText(answer, present ? {view} : {})

  // Open file goes to the source preview, the three other cards to the preview of a reference (Contract 5.15, 2).
  function preview(card) {
    const returnTo = document.activeElement
    if (card.kind === 'artefact') return source?.openSource(card, {...context(), returnTo})
    const reference =
      card.kind === 'item'
        ? card.reference
        : card.kind === 'left'
          ? card.draft
          : {...card.value.reference, revision: card.value.revision}
    return reference && previewReference(reference, {client: client(), go: undefined, returnTo})
  }
  const firstCards = resultCards(before, [], {store, shell, preview})
  const laterCards = resultCards(results, [], {store, shell, preview})
  // Without the source preview a file card offers no Open: those cards then stand in a list that has no preview.
  const fileCards = source ? null : resultCards(results, [], {store, shell})
  const file = card => !source && card.kind === 'artefact'
  const activity = drawActivity(activityHost, live.turn, {frame, names})

  // ------------------------------------------------------------ the waiting card
  // The value of each open handoff, read once. own: a card of the owner's own work, by handoff. stacks: the cards
  // of one connection under its label, with one Decline all.
  const values = new Map(),
    sought = new Set(),
    own = new Map(),
    stacks = new Map()
  let failed = false

  async function read(handoff) {
    sought.add(handoff)
    try {
      const found = await client().call('inspect', {handoff, wait: 0})
      const value = found?.data?.find(item => item.kind === 'card')?.value
      if (value) values.set(handoff, value)
    } catch {
      failed = true
    }
    if (!disposed) drawWaiting()
  }

  function drawWaiting() {
    const {turn} = current
    const ids = turn.cards ?? []
    for (const handoff of ids) if (!sought.has(handoff)) read(handoff)
    for (const handoff of [...sought]) if (!ids.includes(handoff)) sought.delete(handoff), values.delete(handoff)
    const open = ids.map(id => values.get(id)).filter(value => value?.state === 'open')
    const options = {client: client()}

    const mine = open.filter(value => value.card?.label == null)
    for (const [handoff, card] of own)
      if (!mine.some(value => value.handoff === handoff)) card.dispose(), own.delete(handoff)
    for (const value of mine) {
      if (own.has(value.handoff)) own.get(value.handoff).update(value)
      else own.set(value.handoff, requestCard(requests, value, options))
    }
    const labels = new Map()
    for (const value of open.filter(one => one.card?.label != null))
      labels.set(value.card.label, [...(labels.get(value.card.label) ?? []), value])
    for (const [label, stack] of stacks) if (!labels.has(label)) stack.dispose(), stacks.delete(label)
    for (const [label, list] of labels) {
      if (stacks.has(label)) stacks.get(label).update(list)
      else stacks.set(label, cardStack(requests, list, options))
    }

    // No open card while the run says waiting: what is blocked or out of date, with a safe recheck. Never a
    // waiting state with nothing to act on.
    const reading = ids.some(id => !values.has(id)) && !failed
    const lone = turn.state === 'waiting' && !open.length && !reading
    write(
      orphan,
      lone ? (turn.reason ? sentence('This is blocked.', reasonText(turn.reason)) : 'This may be out of date.') : ''
    )
    again.hidden = !lone
    waiting.dataset.cards = String(open.length)
    waiting.hidden = !open.length && !lone
    write(
      status,
      turn.state === 'waiting'
        ? open.length
          ? 'Waiting for you'
          : reading
            ? 'Reading the request'
            : ''
        : statusOf(current, names)
    )
  }

  // Check again reads, and calls no model.
  async function recheck() {
    again.disabled = true
    failed = false
    sought.clear()
    values.clear()
    try {
      if (current.turn.operation) await store.recheck(current.turn.operation)
    } catch {
      shell.toast('Luma could not check this. Try again.', true)
    }
    again.disabled = false
    if (!disposed) drawWaiting()
  }

  // ------------------------------------------------------------ the actions
  const say = sentenceText => write(note, sentenceText)
  const act = (word, icon, run) => {
    const made = button(document, word, async () => {
      made.disabled = true
      try {
        await run()
      } catch {
        shell.toast('That did not work. Try again.', true)
      }
      made.disabled = false
    })
    iconed(made, icon, word)
    made.hidden = true
    actions.append(made)
    return made
  }
  const words = () => (current.final && !current.gap ? current.text : '')
  const named = () => current.turn.operation ?? current.turn.key ?? current.turn.id
  actions.append(note, label)
  const copy = act('Copy answer', 'Copy', () => document.defaultView.navigator.clipboard.writeText(words()))
  const keep = act('Save answer as note', 'StickyNote', async () => saveNote?.()?.(words()))
  // Stopping is in the message box, where it always was.
  const go = act('Continue', 'Play', () => store.resume(current.turn.operation))
  const done = act('I’ve done this · Continue', 'Check', () => store.stepDone(current.turn.operation))
  const resend = act('Send again', 'RefreshCw', () => store.sendAgain(named()))
  const elsewhere = act('Send in a new chat', 'SquarePen', () => store.sendAgain(named()))
  const check = act('Check again', 'CircleHelp', () => store.recheck(current.turn.operation))

  function drawActions() {
    const {turn} = current
    const offers = current.offers ?? []
    go.hidden = !offers.includes('continue')
    done.hidden = !offers.includes('step_done')
    resend.hidden = !offers.includes('send_again')
    elsewhere.hidden = !offers.includes('send_new_chat')
    check.hidden = !offers.includes('check_again')
    copy.hidden = !words()
    keep.hidden = !words() || !saveNote?.()
    const last = turn.activity?.calls?.findLast(call => call.provider)
    write(
      label,
      words() && last
        ? [names?.provider(last.provider, last.machine) ?? last.provider, last.model].filter(Boolean).join(' · ')
        : ''
    )
    say(
      !resend.hidden || !elsewhere.hidden
        ? 'This did not run.'
        : !check.hidden
          ? 'This may have taken effect. Check before you send it again.'
          : ''
    )
    actions.hidden = [label, copy, keep, go, done, resend, elsewhere, check].every(one => one.hidden)
  }

  // ------------------------------------------------------------ the parts
  function drawSources(list) {
    const key = JSON.stringify(list.map(one => one.id))
    if (key !== shownSources) {
      shownSources = key
      sourceList.replaceChildren(
        ...list.map((citation, index) => {
          const row = element(document, 'li')
          // One stable number for one source in a turn: its place in the sources of the turn plus one.
          const number = index + 1
          if (source)
            row.append(
              source.chip(citation, {
                number,
                preview: (cited, chip) => source.openSource(cited, {...context(), returnTo: chip})
              })
            )
          else row.textContent = `${number}. ${citation.title ?? 'Source'}`
          return row
        })
      )
    }
    sources.hidden = !list.length
  }

  // The line of what the answer went through: two names, and the rest behind a button, with what stayed out and why.
  let shownWalk = ''
  const why = {
    long: 'too long',
    kept: 'kept to one computer',
    locked: 'Universe is locked',
    offline: 'its computer is offline',
    no_ai: 'a step has no AI',
    no_tools: 'this program cannot start it'
  }
  function drawWalk(list) {
    const key = JSON.stringify(list.map(one => one.id + (one.how ?? one.out)))
    if (key === shownWalk) return
    shownWalk = key
    const named = citation => {
      const chip = source?.chip(citation, {
        preview: (cited, from) => source.openSource(cited, {...context(), returnTo: from})
      })
      return chip ?? element(document, 'span', '', citation.title ?? '')
    }
    const went = list.filter(one => one.how)
    const stayed = list.filter(one => one.out)
    const first = went.slice(0, 2)
    const rest = element(document, 'span', 'luma-turn-walk-rest')
    rest.hidden = true
    for (const citation of went.slice(2)) rest.append(' · ', named(citation))
    for (const citation of stayed) rest.append(' · ', [citation.title, why[citation.out]].filter(Boolean).join(': '))
    // The line already has a dot before the button, which stands for the first one of the rest.
    rest.firstChild?.remove()
    const count = went.length - first.length + stayed.length
    const more = button(document, count + ' more', () => {
      rest.hidden = false
      more.hidden = true
    })
    more.className = 'luma-turn-walk-more'
    walk.replaceChildren(
      ...(first.length ? ['Went through '] : ['Left out']),
      ...first.flatMap((citation, at) => (at ? [' · ', named(citation)] : [named(citation)])),
      ...(count ? [' · ', more, rest] : [])
    )
    walk.hidden = !list.length
  }

  // The tables of a whole answer in the form that fits each, by the fixed rule, each with Save to a note.
  /** @type {string|null} */
  let shownViews = null
  const drawnViews = []
  function drawViews(next) {
    if (!present) return
    const whole = next.final && !next.gap
    const list = next.turn.sources ?? []
    const key = whole ? JSON.stringify([next.text, list.map(one => one.id)]) : ''
    if (key !== shownViews) {
      shownViews = key
      for (const one of drawnViews.splice(0)) one.dispose()
      views.replaceChildren()
      const found = whole ? present.choose(next.text, {results: next.turn.results, sources: list}) : []
      for (const value of found.filter(one => one.component !== 'text')) {
        const box = make('div', 'view')
        drawnViews.push(present.draw(box, value, {shell, preview: cited, sources: list}))
        const said = make('p', 'saved')
        said.setAttribute('role', 'status')
        const save = button(document, 'Save to a note', async () => {
          save.disabled = true
          try {
            await present.saveToNote({client: client(), note: null, presentation: value, turn: context()})
            write(said, 'Saved as a new note')
          } catch {
            write(said, 'This was not saved. Try again.')
            save.disabled = false
          }
        })
        said.hidden = true
        box.append(save, said)
        views.append(box)
      }
    }
    views.hidden = !drawnViews.length
  }

  function update(next) {
    const reconnected = current.link !== 'live' && next.link === 'live'
    current = next
    const {turn} = next
    root.dataset.turn = turn.id
    root.dataset.state = turn.state
    root.setAttribute('aria-busy', String(turn.state === 'running' || turn.state === 'sending'))

    write(asked, turn.ask ? (turn.ask.text ?? 'Deleted') : '')
    const references = turn.ask?.references ?? []
    const key = references.map(one => one.id).join(' ')
    if (files && listed !== key) {
      listed = key
      sent.replaceChildren(...(references.length ? [files(references)] : []))
    }
    const added = (turn.steers ?? []).map(steer => steer.text?.text ?? 'Deleted')
    if (steers.textContent !== added.join(' '))
      steers.replaceChildren(...added.map(t => element(document, 'li', '', t)))
    steers.hidden = !added.length
    question.hidden = !turn.ask

    // A card of a client that was away is read again: it says what stands now.
    if (reconnected) sought.clear(), values.clear(), (failed = false)
    drawWaiting()

    const dropped = turn.answer && turn.answer.text === null
    if (dropped) text.set('', true), (answer.textContent = 'Deleted')
    else text.set(next.text, next.final && !next.gap)
    answer.hidden = !next.text && !dropped
    // final with a gap: the answer has ended and its text is still being read. It never shows as whole.
    write(rest, next.gap ? 'The rest of this answer is still being read.' : '')
    drawViews(next)

    const cards = turn.results ?? []
    firstCards.update(cards.filter(session))
    laterCards.update(cards.filter(card => !session(card) && !file(card)))
    fileCards?.update(cards.filter(file))
    before.hidden = !cards.some(session)
    results.hidden = !cards.some(card => !session(card))
    const all = turn.sources ?? []
    drawSources(all.filter(one => !one.how && !one.out))
    drawWalk(all.filter(one => one.how || one.out))
    activity.update(turn)
    drawActions()
  }
  update(live)

  return {
    update,
    dispose() {
      disposed = true
      text.dispose()
      for (const one of [...fences, ...drawnViews]) one.dispose()
      for (const card of own.values()) card.dispose()
      for (const stack of stacks.values()) stack.dispose()
      firstCards.dispose()
      laterCards.dispose()
      fileCards?.dispose()
      activity.dispose()
      root.remove()
    }
  }
}
