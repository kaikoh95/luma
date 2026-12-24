// Contract 3E, the hub side of a press. The app shows a card, macOS asks for the owner, and the app writes one line
// into the stdin pipe of the hub that it started. No key, token or header is a proof. pressJob makes the same press
// a job of Contract 5.6, for the surfaces that collect their proofs first. Nothing here logs anything, so that no
// line ends up in a log.
import {canonical} from './engine-identity.js'

const PARTS = ['handoff', 'digest', 'decision']
// The one proof that counts on each surface.
const PROOFS = {app: 'os-prompt', portal: 'passport-session'}
const complete = asked => PARTS.every(part => typeof asked?.[part] === 'string' && asked[part] !== '')

export function createPresence() {
  const held = new Set()
  return {
    check(channel, asked) {
      const proof = Object.hasOwn(PROOFS, channel.via) ? PROOFS[channel.via] : null
      const entry =
        proof !== null &&
        channel.proof === proof &&
        complete(asked) &&
        [...held].find(one => one.proof === proof && PARTS.every(part => one[part] === asked[part]))
      if (!entry) return {ok: false, proofClass: 'none'}
      held.delete(entry)
      return {ok: true, proofClass: proof}
    },
    hold({handoff, digest, decision, proof = 'os-prompt'}) {
      const entry = {handoff, digest, decision, proof}
      held.add(entry)
      return () => {
        held.delete(entry)
      }
    }
  }
}

const LIMIT = 65536
const FIELDS = ['type', 'handoff', 'digest', 'decision', 'shown']
const HANDOFF = /^(hand|press)_[A-Za-z0-9_-]{8,64}$/
const isJob = id => String(id).startsWith('press_')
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
  ['reads', 'Who reads the result', one],
  ['bytes', 'Size', one],
  ['references', 'Reference', list => list.map(canonical)],
  ['choices', 'Choice', list => list.map(({id, label}) => `${label} (${id})`)],
  ['limited', 'Source limited to', list => (list?.length === 0 ? ['no single machine'] : (list ?? []))],
  ['files', 'Long text', list => list.map(({name, bytes}) => `${name} (${bytes} bytes)`)],
  ['control', 'Answer', () => ['Approve or decline']]
]
// title and label have fields of their own. The other three are left out.
const KNOWN = new Set(['title', 'label', 'v', 'expires', 'chatRevision', 'always', ...LINES.map(([field]) => field)])

// null for a card with a field that this file does not know, so that nothing under the digest is hidden from the
// owner without a word.
function pressCard(handoff, digest, card) {
  if (!card || Object.keys(card).some(field => !KNOWN.has(field))) return null
  const lines = LINES.flatMap(([field, label, texts]) =>
    texts(card[field]).map(text => (label === null ? text : {label, text}))
  )
  // A card that starts an AI says how long it runs.
  if (card.provider != null)
    lines.push({label: 'Limits', text: 'It runs until it is done. You can stop it at any time.'})
  return {handoff, digest, title: card.title, label: card.label, lines, files: card.files.map(file => file.sha)}
}

// The value of the ITEM of kind 'card' for this handoff, or null.
async function inspected(contract, {channel, requester, handoff, signal}) {
  const result = await contract.inspect({channel, requester, input: {handoff, wait: 0}, signal})
  const value = result.data?.find(item => item.kind === 'card')?.value
  return value?.handoff === handoff ? value : null
}

// The decisions of each control (Contract H) and the word on the button for each.
const DECISIONS = {
  press: ['approve', 'decline'],
  'save-discard': ['save', 'discard'],
  choose: ['choose', 'decline'],
  answer: ['answer', 'decline'],
  open: ['approve', 'decline']
}
const WORDS = {
  approve: 'Approve',
  decline: 'Decline',
  save: 'Save',
  discard: 'Discard',
  choose: 'Choose',
  answer: 'Send'
}

// The first line of a job: the decision, with what it chooses or the typed text, whole.
function yourAnswer(card, {decision, choice, text}) {
  const said =
    decision === 'choose'
      ? (card.choices.find(one => one.id === choice)?.label ?? choice)
      : decision === 'answer'
        ? text
        : null
  return {label: 'Your answer', text: said ? `${decision}\n${said}` : decision}
}

const refuse = (code, status) => {
  throw Object.assign(Error(code), {code, status})
}

export function pressJob({contract, stamp, presence, sentences}) {
  return async ({channel, input, signal}) => {
    const {handoff, digest, decision, choice, text, shown} = input
    const who = stamp(channel)
    if (!who.ok) refuse(who.code, 403)
    const value = await inspected(contract, {channel, requester: who.requester, handoff, signal})
    const face = value && pressCard(handoff, value.digest, value.card)
    if (!face) refuse('not_found', 404)
    if (value.state !== 'open' || value.digest !== digest) refuse('card_changed', 409)
    if (!DECISIONS[value.control]?.includes(decision)) refuse('invalid_input', 400)

    // The job may commit minutes after this call has ended, so it takes no signal and asks stamp again.
    async function commit({proofClass}) {
      const now = stamp(channel)
      if (!now.ok) return {ok: false, code: now.code}
      const release = presence.hold({handoff, digest, decision, proof: proofClass})
      try {
        const result = await contract.answer({
          channel: {...channel, proof: proofClass},
          requester: now.requester,
          input: {handoff, digest, decision, choice, text, shown},
          signal: new AbortController().signal
        })
        // The job reports the press. A decline, and work that failed behind a recorded answer, have a problem too.
        const after = await inspected(contract, {
          channel,
          requester: now.requester,
          handoff,
          signal: new AbortController().signal
        }).catch(() => null)
        // The word is the answer that stands: the other surface may have chosen or typed another one.
        const stands =
          after?.state === 'answered' &&
          after.decision === decision &&
          (decision !== 'choose' || after.choice === choice) &&
          (decision !== 'answer' || after.text === text)
        if (stands) return {ok: true, value: {answered: decision, result}}
        return {ok: false, code: result.problem ?? (after ? 'card_changed' : 'unknown_outcome')}
      } finally {
        release()
      }
    }

    // 'Approve or decline' is true of a press alone.
    const lines = value.control === 'press' ? face.lines : face.lines.filter(line => line.label !== 'Answer')
    return {
      kind: 'press',
      connection: handoff,
      revision: 1,
      digest,
      title: face.title,
      label: face.label,
      yes: WORDS[decision],
      lines: [yourAnswer(value.card, input), ...lines, ...sentences().map(line => ({label: 'Note', text: line}))],
      need: [channel.via === 'app' ? 'os' : 'challenge'],
      // What Always allow on this card gives (hub/connector-setup.js).
      always: value.card.always ?? null,
      commit
    }
  }
}

export function createPressDoor({contract, stamp, channel, presence, input, jobs = null}) {
  const open = new Set()

  async function card(handoff) {
    if (isJob(handoff)) return jobs ? jobs.card(handoff) : null
    const who = stamp(channel)
    if (!who.ok) return null
    const value = await inspected(contract, {
      channel,
      requester: who.requester,
      handoff,
      signal: new AbortController().signal
    })
    if (value?.state !== 'open' || value.control !== 'press') return null
    return pressCard(handoff, value.digest, value.card)
  }

  // The hold stands only while this answer runs.
  async function press({handoff, digest, decision, shown}) {
    // A line for a job is its OS proof and nothing else: the job answers the card, if it is one.
    if (isJob(handoff)) {
      if (decision === 'approve' && !shown.length) jobs?.yes({handoff, digest})
      return
    }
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
