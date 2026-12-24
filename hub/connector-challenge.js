// @ts-check
// Contract 5.6, part 1: the coordinator's side of the grant challenge of Contract 5.5. The verifier of a challenge stands
// in the closure of its own open() alone, so that no answer, error or log can carry it. This file logs nothing.
import {createHash} from 'node:crypto'
import {canonical} from './engine-identity.js'

const lifetime = 300000,
  pollMs = 2200,
  shownBytes = 8000,
  keptCharacters = 200
const compared = ['kind', 'grant', 'connection', 'revision', 'shown']
const hex = value => createHash('sha256').update(value).digest('hex')
const failure = code => Object.assign(new Error('The challenge did not finish.'), {code})

// THE CUT. The text for the portal fits in 8,000 bytes: the longest lines are cut first, and then lines at the end are
// folded into one. What is left out is named by size or number and by the digest of the whole. face.lines are in NFC.
function shownText(face) {
  const text = lines => canonical({...face, lines})
  const fits = lines => Buffer.byteLength(text(lines)) <= shownBytes
  const lines = [...face.lines],
    size = index => Buffer.byteLength(face.lines[index].text)
  for (const index of [...lines.keys()].sort((a, b) => size(b) - size(a))) {
    if (fits(lines)) return text(lines)
    const whole = face.lines[index]
    const short =
      Array.from(whole.text).slice(0, keptCharacters).join('') +
      ' … (cut: ' +
      size(index) +
      ' bytes, SHA-256 ' +
      hex(whole.text) +
      ')'
    if (Buffer.byteLength(short) < size(index)) lines[index] = {label: whole.label, text: short}
  }
  for (let keep = lines.length; ; keep--) {
    const rest = face.lines.slice(keep)
    const folded = rest.length
      ? [...lines.slice(0, keep), {label: 'And more', text: rest.length + ' lines, SHA-256 ' + hex(canonical(rest))}]
      : lines
    if (keep === 0 || fits(folded)) return text(folded)
  }
}

export function createChallenges({send, site, clock, random}) {
  const running = new Set()
  let closed = false

  // Asks every 2,200 ms, one at a time, until the portal answers, the time runs out or the challenge is cancelled.
  async function collect(verifier, mine, expires, over) {
    const stopped = new Promise((_, reject) =>
      over.signal.addEventListener('abort', () => reject(failure(over.signal.reason)), {once: true})
    )
    stopped.catch(() => {})
    void clock.sleep(expires - clock.now(), over.signal).then(() => {
      if (!over.signal.aborted) over.abort('expired')
    })
    for (;;) {
      await Promise.race([clock.sleep(pollMs, over.signal), stopped])
      if (over.signal.aborted) throw failure(over.signal.reason)
      if (clock.now() >= expires) throw failure('expired')
      let answer
      try {
        answer = await Promise.race([send({op: 'finishGrant', verifier}, {signal: over.signal}), stopped])
      } catch (error) {
        if (over.signal.aborted) throw failure(over.signal.reason)
        const {status} = error
        if (status === 0 || status === 429 || status >= 500) continue
        throw failure(status === 409 ? 'card_changed' : 'not_connected')
      }
      if (over.signal.aborted) throw failure(over.signal.reason)
      if (answer?.pending === true) continue
      if (answer?.ok !== true || compared.some(name => answer[name] !== mine[name])) throw failure('card_changed')
      return {signedInAt: answer.signedInAt, approvedAt: answer.approvedAt}
    }
  }

  return {
    async open({kind, grant, connection, revision, label, lines}) {
      if (closed) throw failure('cancelled')
      const verifier = random(32).toString('base64url'),
        challenge = hex(verifier),
        code = challenge.slice(0, 8).toUpperCase()
      const text = shownText({
        v: 1,
        kind,
        code,
        label,
        lines: lines.map(line => ({label: line.label, text: line.text.normalize('NFC')}))
      })
      // The portal takes the 64 characters alone, without the name of the hash that Contract I puts before them.
      const mine = {kind, grant: grant.replace(/^sha256:/, ''), connection, revision, shown: hex(text)}
      const expires = clock.now() + lifetime,
        over = new AbortController()
      running.add(over)
      try {
        const answer = await send({op: 'startGrant', challenge, ...mine}, {signal: over.signal})
        if (answer?.ok !== true) throw failure('coordinator_offline')
      } catch ({status}) {
        running.delete(over)
        throw failure(
          over.signal.aborted
            ? 'cancelled'
            : status === 429
              ? 'limit_reached'
              : status === 401 || status === 403
                ? 'not_connected'
                : 'coordinator_offline'
        )
      }
      const done = collect(verifier, mine, expires, over).finally(() => {
        running.delete(over)
        over.abort('ended')
      })
      done.catch(() => {})
      return {
        code,
        url: site + '/approve#' + challenge + '.' + Buffer.from(text).toString('base64url'),
        expires,
        done,
        cancel: () => over.abort('cancelled')
      }
    },
    close() {
      closed = true
      for (const over of running) over.abort('cancelled')
    }
  }
}
