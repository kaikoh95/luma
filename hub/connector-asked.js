// @ts-check
// A question of Luma that a connected program shows in its own window, and what the answer there is worth
// (mender-77). The hub judges both: the launcher shows the words and hands back what was chosen. An answer goes to
// the engine as the owner's, with the name of the program on it.
import {limits, refusal} from './engine-contract.js'

const MOST = limits.waitMs.most / 1000
const PROGRAMS = {claude: 'Claude Code', codex: 'Codex CLI', gemini: 'Gemini CLI', 'gemini-cli': 'Gemini CLI'}
// How a program's own question starts (hub/program-codex.js), and what is said for it.
const ASKS = {
  'Run a command': 'wants to run a command',
  'Change files': 'wants to change a file',
  'Use a tool': 'wants to use a tool'
}
const nameOf = word => (Object.hasOwn(PROGRAMS, word) ? PROGRAMS[word] : word)

// A command that a program sends as its whole input, with every field beside it but its own description.
const commandOf = words => {
  try {
    const {command, description, ...rest} = JSON.parse(words)
    if (typeof command !== 'string') return words
    return [command, ...Object.entries(rest).map(([name, value]) => `${name}: ${JSON.stringify(value)}`)].join('\n')
  } catch {
    return words
  }
}

function wordsOf(card) {
  const text = card.text ?? ''
  const at = text.indexOf('\n')
  const kind = text.slice(0, at)
  if (card.provider && at > 0 && Object.hasOwn(ASKS, kind))
    return `${nameOf(card.provider)} ${ASKS[kind]}\n${commandOf(text.slice(at + 1))}`
  const fields = card.fields.map(({name, value}) => `${name}: ${value}`)
  return [card.title, card.text, ...card.addresses, ...fields].filter(Boolean).join('\n')
}

const NO = {label: 'No', decision: 'decline', choice: null}
// Two buttons with one word could not be told apart, and the No is always there once.
function options(made) {
  const seen = new Set()
  const unique = made.map(option => {
    let label = option.label
    for (let n = 2; seen.has(label); n++) label = `${option.label} (${n})`
    seen.add(label)
    return {...option, label}
  })
  return seen.has(NO.label) ? unique : [...unique, NO]
}

// The question of one open card: {message, options}, options null where words are typed. null: the card in Luma
// alone can show it. A Save stays there, since a No would discard the draft.
function formOf({card, control, class: kind}) {
  if (card.ai) {
    const {found} = card.ai
    if (!found.length) return null
    const twice = label => found.filter(row => row.label === label).length > 1
    const rows = found.map(row => ({
      label: twice(row.label) ? `${row.label} on ${row.machineName}` : row.label,
      decision: 'approve',
      choice: row.id
    }))
    return {message: 'Which AI may Luma use?', options: options(rows)}
  }
  // An ambiguity is the program's own to answer, with luma_steer. A change and its references need the card.
  if (kind === 'ambiguity' || kind === 'private-step' || card.patch || card.references.length) return null
  const message = wordsOf(card)
  if (control === 'answer') return {message, options: null}
  if (control === 'press')
    return {message, options: options([{label: 'Allow once', decision: 'approve', choice: null}])}
  if (control !== 'choose') return null
  const rows = card.choices.map(({id, label}) => ({label, decision: 'choose', choice: id}))
  return {message, options: options(rows)}
}

// owner is the channel of the owner's own app. It is made by the hub and never read from a message.
export function createAsked({contract, view, stamp, owner, clock}) {
  const read = async ({channel, requester}, input, signal = new AbortController().signal) =>
    contract.inspect({channel, requester, input, signal})
  const cardOf = answer => answer.data.find(item => item.kind === 'card')?.value ?? null

  // With 'all' every question of the connection's own calls and runs, else only those of a run's AI program.
  const counts = (requester, held) => {
    const record = view.connection(requester.id)
    return record && (held.class === 'provider-prompt' || record.access === 'all') ? record : null
  }

  async function question(by, result) {
    const handoff = result.waiting?.handoff
    if (result.state !== 'waiting' || !handoff) return null
    if (by.requester.kind !== 'connection' || by.channel.via !== 'local') return null
    const held = cardOf(await read(by, {handoff, wait: 0}))
    if (held?.state !== 'open' || !held.card) return null
    const record = counts(by.requester, held)
    const form = record && formOf(held)
    if (!form) return null
    const shown = held.card.files.map(file => file.sha)
    return {handoff, digest: held.digest, ...form, shown, program: nameOf(record.label)}
  }

  const offered = ({options}, decision, choice) => {
    if (decision === 'decline') return choice === null
    if (!options) return decision === 'answer' && !!choice
    return options.some(option => option.decision === decision && option.choice === choice)
  }

  // Until the card is closed, by whoever.
  async function closed(by, handoff, signal) {
    let found = await read(by, {handoff, wait: 0})
    while (cardOf(found)?.state === 'open' && !signal.aborted)
      found = await read(by, {handoff, cursor: found.ids.cursor, wait: MOST}, signal)
  }

  // The result of the call that the question came from, once it no longer runs.
  async function settled(by, operation, signal) {
    let found = await read(by, {operation, wait: 0})
    while (found.state === 'running' && !signal.aborted)
      found = await read(by, {operation, cursor: found.ids.cursor, wait: MOST}, signal)
    return read(by, {operation, wait: 0})
  }

  // decision null waits for the card to be answered elsewhere. asked is what question() gave for this channel.
  async function answer(by, {asked, operation, decision, choice}, signal) {
    const done = new AbortController()
    const end = () => done.abort()
    signal.addEventListener('abort', end, {once: true})
    // One reply within the longest wait of a call.
    clock.sleep(limits.waitMs.most, done.signal).then(end)
    try {
      const {handoff, digest} = asked
      if (decision === null) await closed(by, handoff, done.signal)
      else {
        const held = cardOf(await read(by, {handoff, wait: 0}))
        // A card that was answered in Luma first stands as it was answered.
        if (held?.state === 'open') {
          if (!counts(by.requester, held) || !offered(asked, decision, choice)) return refusal('needs_person')
          const who = stamp(owner)
          if (!who.ok) return refusal(who.code)
          const typed = decision === 'answer'
          const made = await contract.answer({
            channel: {...owner, answeredIn: asked.program},
            requester: who.requester,
            input: {
              handoff,
              digest,
              decision,
              choice: typed ? null : choice,
              text: typed ? choice : null,
              shown: asked.shown
            },
            signal: done.signal
          })
          if (made.problem && cardOf(await read(by, {handoff, wait: 0}))?.state === 'open') return made
        }
      }
      return await settled(by, operation, done.signal)
    } finally {
      signal.removeEventListener('abort', end)
      end()
    }
  }

  return {question, answer}
}
