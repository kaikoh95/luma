// @ts-check
// What stands behind a citation or a file card (Contract 5.15, part 4): chats.source and chats.artefact. The id is
// made anew from the turn by history.origin, which asks sees first. A row is then judged again, and read at the
// revision that the run read. No model call and no card.
const TEXT_MOST = 64_000,
  BYTES_MOST = 262_144

const MIMES = {md: 'text/markdown', csv: 'text/csv', json: 'application/json'}
const mimeOf = name => MIMES[String(name).split('.').pop()?.toLowerCase() ?? ''] ?? 'text/plain'
const baseName = name => String(name).split(/[/\\]/).pop() ?? ''

const answer = (state, more = {}) => ({
  state,
  title: null,
  mime: '',
  name: null,
  length: 0,
  from: 0,
  to: 0,
  text: null,
  bytes: null,
  newest: null,
  ...more
})

// Never between the two halves of one character.
const whole = (text, end) => (end < text.length && /[\ud800-\udbff]/.test(text[end - 1] ?? '') ? end - 1 : end)

function ranged(state, text, {from, to}, more) {
  const start = Math.min(from ?? 0, text.length)
  const end = whole(text, Math.max(start, Math.min(to ?? text.length, start + TEXT_MOST, text.length)))
  return answer(state, {...more, length: text.length, from: start, to: end, text: text.slice(start, end)})
}

const textOf = (kind, body) => {
  if (kind === 'media') return body.transcript ?? ''
  if (kind === 'chat') return (body.rows ?? []).map(entry => entry.text).join('\n')
  return body.text ?? body.content ?? ''
}

const hostOf = address => {
  try {
    return new URL(address).hostname
  } catch {
    return null
  }
}

/** @param {{history: any, products: any, isolation: any, artefact?: any}} parts */
export function createSources({history, products, isolation, artefact = null}) {
  // A row that is gone is revoked to the account that had it, and not_found to every other.
  function judged(view, requester, row, readers) {
    if (!row) return 'revoked'
    if (row.account !== requester.account.id) return 'not_found'
    if (row.status === 'deleted') return 'revoked'
    return isolation.mayRead(view, requester, row, readers) === true ? null : 'not_found'
  }

  function web(view, receiptId, input) {
    const receipt = view.receipt(receiptId)
    const step = receipt && view.steps(receipt.run).find(found => found.index === receipt.step)
    const data = step?.data ? view.text(step.data)?.text : null
    const kept = data ? JSON.parse(data).find(item => item.source?.id === receipt.target.id) : null
    if (!kept) return answer('revoked')
    return ranged('ok', kept.value.text, input, {title: hostOf(receipt.target.id), mime: 'text/plain'})
  }

  function cited(view, requester, {reference}, input, readers) {
    const {kind, id, revision} = reference
    const row = products.item(view, {kind, id})
    const refused = judged(view, requester, row, readers)
    if (refused) return answer(refused)
    if (kind === 'chat' && !history.sees(view, requester, id)) return answer('not_found')
    const newest = revision !== null && revision !== row.revision ? row.revision : null
    const body = newest === null ? row.body : products.at(view, {kind, id, revision})?.body
    const name = row.body.name ?? null
    const mime = kind === 'media' ? row.body.type : kind === 'note' ? 'text/markdown' : mimeOf(name ?? '')
    const head = {title: row.title, name, mime, newest}
    return body ? ranged('ok', textOf(kind, body), input, head) : answer('changed', head)
  }

  // A file that a step wrote: its row on the coordinator, and never the port.
  function written(view, requester, {file, name}, input, readers) {
    const row = view.row('files', file.id)
    const refused = judged(view, requester, row, readers)
    if (refused) return answer(refused)
    const head = {name: baseName(name), title: row.title, mime: mimeOf(name)}
    if (row.revision !== file.revision) return answer('changed', {...head, newest: row.revision})
    return ranged('ok', row.body.text, input, head)
  }

  async function far({machine, run, launch, name, sha}, input) {
    const head = {name: baseName(name), title: baseName(name), mime: mimeOf(name)}
    if (!artefact) return answer('offline', head)
    const from = input.from ?? 0
    const to = Math.max(from, Math.min(input.to ?? from + BYTES_MOST, from + BYTES_MOST))
    let got
    try {
      got = await artefact({machine, run, launch, name, sha, from, to})
    } catch {
      return answer('offline', head)
    }
    if (!got.ok) {
      const state = ['changed', 'revoked', 'not_found'].includes(got.code) ? got.code : 'offline'
      return answer(state, head)
    }
    const bytes = Buffer.from(got.bytes).subarray(0, to - from)
    return answer('ok', {
      ...head,
      mime: got.mime,
      length: got.length,
      from,
      to: from + bytes.length,
      bytes: bytes.toString('base64url')
    })
  }

  const originOf = (view, requester, {chat, turn, id}, kind) => {
    const found = history.origin(view, requester, {chat, turn, id})
    return found?.kind === kind ? found : null
  }

  return Object.freeze({
    source(view, requester, input, readers) {
      const found = originOf(view, requester, input, 'citation')
      if (!found) return answer('not_found')
      return found.reference ? cited(view, requester, found, input, readers) : web(view, found.receipt, input)
    },
    async artefact(view, requester, input, readers) {
      const found = originOf(view, requester, input, 'artefact')
      if (!found) return answer('not_found')
      if (found.file) return written(view, requester, found, input, readers)
      // The file of an OLD turn has no receipt and no machine to ask.
      return found.launch ? far(found, input) : answer('not_found')
    }
  })
}
