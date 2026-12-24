// Contract 3E, the hub side of a press on the Mac. The app shows a card, macOS asks for the owner, and the app
// writes one line into the stdin pipe of the hub that it started. No key, token or header is a proof. Nothing here
// logs anything, so that no line ends up in a log.
import {canonical} from './engine-identity.js'

const PARTS = ['handoff', 'digest', 'decision']
const complete = asked => PARTS.every(part => typeof asked?.[part] === 'string' && asked[part] !== '')

export function createPresence() {
  const held = new Set()
  return {
    // The portal is a no until step 5.
    check(channel, asked) {
      const entry =
        channel.via === 'app' &&
        channel.proof === 'os-prompt' &&
        complete(asked) &&
        [...held].find(one => PARTS.every(part => one[part] === asked[part]))
      if (!entry) return {ok: false, proofClass: 'none'}
      held.delete(entry)
      return {ok: true, proofClass: 'os-prompt'}
    },
    hold({handoff, digest, decision}) {
      const entry = {handoff, digest, decision}
      held.add(entry)
      return () => {
        held.delete(entry)
      }
    }
  }
}

const LIMIT = 65536
const FIELDS = ['type', 'handoff', 'digest', 'decision', 'shown']
const HANDOFF = /^hand_[A-Za-z0-9_-]{8,64}$/
const utf8 = new TextDecoder('utf-8', {fatal: true})

// The LINE that these bytes hold, or null.
function parsed(bytes) {
  let line
  try {
    line = JSON.parse(utf8.decode(bytes))
  } catch {
    return null
  }
  const exact =
    line !== null &&
    typeof line === 'object' &&
    Object.keys(line).length === FIELDS.length &&
    FIELDS.every(field => Object.hasOwn(line, field))
  return exact &&
    line.type === 'press' &&
    typeof line.handoff === 'string' &&
    HANDOFF.test(line.handoff) &&
    typeof line.digest === 'string' &&
    ['approve', 'decline'].includes(line.decision) &&
    Array.isArray(line.shown) &&
    line.shown.every(file => typeof file === 'string')
    ? line
    : null
}

// Hands each line of at most LIMIT bytes to take. A longer one is dropped up to its line feed.
function reader(take) {
  let parts = [],
    size = 0,
    long = false
  return chunk => {
    let rest = Buffer.from(chunk)
    for (;;) {
      const end = rest.indexOf(10)
      const part = end < 0 ? rest : rest.subarray(0, end)
      size += part.length
      long ||= size > LIMIT
      if (long) parts = []
      else parts.push(part)
      if (end < 0) return
      if (!long) take(Buffer.concat(parts))
      parts = []
      size = 0
      long = false
      rest = rest.subarray(end + 1)
    }
  }
}

// The CARD as the lines of the sheet, in this order. Each answers the texts of its lines.
const one = value => (value === null ? [] : [String(value)])
const json = value => (value === null ? [] : [canonical(value)])
const LINES = [
  ['agent', 'Agent', one],
  ['action', 'Action', one],
  ['target', 'Target', ({kind, id, name}) => [`${kind} ${id}` + (name ? `\n${name.value}` : '')]],
  ['addresses', 'Address', list => list],
  ['text', 'Goal', one],
  ['fields', null, list => list.map(({name, value}) => ({label: `Field: ${name}`, text: value}))],
  ['patch', 'Change', json],
  ['machine', 'Machine', one],
  ['provider', 'Provider', one],
  ['model', 'Model', one],
  ['effort', 'Effort', one],
  ['mode', 'Mode', one],
  [
    'ceiling',
    'Limits',
    value => (value.hold === 'none' && !value.calls && !value.wallMs && !value.outputBytes ? [] : [canonical(value)])
  ],
  ['reads', 'Who reads the result', one],
  ['bytes', 'Size', one],
  ['references', 'Reference', list => list.map(canonical)],
  ['choices', 'Choice', list => list.map(({id, label}) => `${label} (${id})`)],
  ['files', 'Long text', list => list.map(({name, bytes}) => `${name} (${bytes} bytes)`)],
  ['control', 'Answer', () => ['Approve or decline']]
]
// title and label have fields of their own. The other three are left out.
const KNOWN = new Set(['title', 'label', 'v', 'expires', 'chatRevision', ...LINES.map(([field]) => field)])

// null for a card with a field that this file does not know, so that nothing under the digest is hidden from the
// owner without a word.
function pressCard(handoff, digest, card) {
  if (!card || Object.keys(card).some(field => !KNOWN.has(field))) return null
  const lines = LINES.flatMap(([field, label, texts]) =>
    texts(card[field]).map(text => (label === null ? text : {label, text}))
  )
  return {handoff, digest, title: card.title, label: card.label, lines, files: card.files.map(file => file.sha)}
}

export function createPressDoor({contract, stamp, channel, presence, input}) {
  const open = new Set()

  async function card(handoff) {
    const who = stamp(channel)
    if (!who.ok) return null
    const result = await contract.inspect({
      channel,
      requester: who.requester,
      input: {handoff, wait: 0},
      signal: new AbortController().signal
    })
    const value = result.data?.find(item => item.kind === 'card')?.value
    if (value?.handoff !== handoff || value.state !== 'open' || value.control !== 'press') return null
    return pressCard(handoff, value.digest, value.card)
  }

  // The hold stands only while this answer runs.
  async function press({handoff, digest, decision, shown}) {
    const who = stamp(channel)
    if (!who.ok) return
    const release = presence.hold({handoff, digest, decision})
    try {
      await contract.answer({
        channel: {...channel, proof: 'os-prompt'},
        requester: who.requester,
        input: {handoff, digest, decision, choice: null, text: null, shown},
        signal: new AbortController().signal
      })
    } finally {
      release()
    }
  }

  // Lines do not wait for each other, because an answer can take long. A fault of one ends nothing.
  const read = reader(bytes => {
    const line = parsed(bytes)
    if (!line) return
    const done = press(line)
      .catch(() => {})
      .finally(() => open.delete(done))
    open.add(done)
  })
  input.on('data', read)
  // A broken pipe ends the presses and nothing else of the hub.
  input.on('error', () => {})

  return {
    card,
    async idle() {
      while (open.size) await Promise.all(open)
    },
    close() {
      input.off('data', read)
      input.pause()
    }
  }
}
