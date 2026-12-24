// @ts-check
// Contract 5.13, part 6: chats behind the product port. A chat is the turns of its row, which only an import writes,
// then the runs of the engine. An agent and Luma's own turns get what was asked and what was answered, and nothing
// that stands under a turn. It writes nothing. Who may read is told by allowed (Contract Q), over the row made here.
import {hidden, readMark, turnIdOf} from './chat-marks.js'
import {fromConnection, limits} from './engine-contract.js'
import {sha} from './engine-identity.js'
import {restriction} from './engine-isolation.js'

const PAGE = 25
const no = (code, more = {}) => ({ok: false, code, ...more})
const low = unit => unit >= '\udc00' && unit <= '\udfff'
// The connection that a REF or a requester stands for, or null.
const connectionOf = who =>
  who === 'none' ? null : who.origin !== 'none' ? who.origin.connection : who.kind === 'connection' ? who.id : null

/** @param {{clock: {now: () => number}, history: any}} ports */
export function chatsKind({clock, history}) {
  // The owner's own app: it is shown every chat of the account that is there, so the head it gets tells the title,
  // the time and whether the chat is held back on this machine.
  const app = (account, author) => ({
    kind: 'coordinator',
    id: 'none',
    account: {id: account, standing: 'owner'},
    origin: 'none',
    author
  })

  // The ITEM ROW of a chat and the time of its newest turn, or null: not there, deleted or gone.
  function found(view, id) {
    const held = view.chat(id)
    if (!held) return null
    const row = view.row('chats', id)
    if (hidden(readMark(view, id), row)) return null
    const first = held.runs.length ? view.run(held.runs[0]) : null
    const asked = first && view.text(view.operation(first.operation)?.input)
    if (!row && !asked) return null
    const author = row?.author ?? asked.author,
      account = row?.account ?? first.account
    let head
    try {
      head = history.head(view, app(account, author), id)
    } catch (error) {
      if (/** @type {any} */ (error).code === 'not_found') return null
      throw error
    }
    const opener = first?.requester
    const turns = [
      ...(row?.body.turns ?? []).map(old => old.turn),
      ...history.forContext(view, id).map(run => turnIdOf(view.run(run)))
    ]
    return {
      at: head.at,
      row: {
        revision: 1,
        workspace: first?.workspace,
        draftedBy: null,
        restrictedTo: 'none',
        draftOf: 'none',
        universe: 'none',
        status: 'known',
        operation: null,
        digest: null,
        ...row,
        kind: 'chat',
        id,
        title: head.title,
        account,
        author,
        withheld: head.local,
        ownerOfChat:
          row && row.ownerOfChat !== 'none'
            ? row.ownerOfChat
            : !opener || (opener.kind === 'coordinator' && opener.origin === 'none')
              ? 'none'
              : opener,
        body: {rows: [], turns, files: row?.body.files ?? []}
      }
    }
  }

  const item = (view, {id}) => found(view, id)?.row ?? null
  function at(view, {id, revision}) {
    const row = item(view, {id})
    return !row || revision === undefined || revision === null || revision === row.revision ? row : null
  }

  // The entry under ask gives a connection its own chats alone. The gate says the same of a chat that is named.
  const visible = (row, {action, requester, allowed}) =>
    allowed(row) &&
    (!action.endsWith('.own') ||
      !fromConnection(requester) ||
      connectionOf(row.ownerOfChat) === connectionOf(requester))

  const sourceOf = row => ({kind: 'chat', id: row.id, revision: row.revision, sha: sha(row.body)})

  function list(view, request) {
    const {input} = request
    const form = /^p1\.(\d{1,9})$/.exec(input.cursor ?? 'p1.0')
    if (!form) return no('invalid_input', {at: 'cursor'})
    const start = Number(form[1])
    const ids = new Set([...view.chats().map(entry => entry.id), ...view.rows('chats').map(row => row.id)])
    const all = [...ids]
      .flatMap(id => found(view, id) ?? [])
      .filter(one => visible(one.row, request))
      .sort((a, b) => b.at - a.at || (a.row.id < b.row.id ? -1 : 1))
    const data = []
    let size = 2
    for (const {row} of all.slice(start, start + (input.limit ?? PAGE))) {
      const next = {
        kind: 'chat',
        author: row.draftedBy ?? row.author,
        at: clock.now(),
        value: {title: row.title},
        source: sourceOf(row),
        restrictedTo: row.restrictedTo,
        partial: false,
        omitted: 0,
        sources: []
      }
      size += JSON.stringify(next).length + 1
      if (data.length && size > limits.page) break
      data.push(next)
    }
    const omitted = Math.max(0, all.length - start - data.length)
    return {
      ok: true,
      data,
      omitted,
      cursor: omitted ? 'p1.' + (start + data.length) : null,
      evidence: {kind: 'digest', ref: 'list', sha: sha(data.map(one => one.source))}
    }
  }

  // Each ask and each answer, the older first: those of the row, then those of the runs that are turns. A text that
  // was dropped is none. What a run read narrows where its words may go, as it does for the run itself.
  function saidIn(view, row) {
    const entries = []
    const say = (author, at, text, restrictedTo) => {
      if (typeof text === 'string') entries.push({author, at, text, restrictedTo})
    }
    for (const old of view.row('chats', row.id)?.body.turns ?? []) {
      say(row.draftedBy ?? row.author, old.at, old.ask?.text, row.restrictedTo)
      const provider = {kind: 'provider', id: old.execution?.provider ?? 'none', label: 'none'}
      say(provider, old.at, old.answer?.text, row.restrictedTo)
    }
    for (const id of history.forContext(view, row.id)) {
      const run = view.run(id),
        only = restriction([row, run])
      const asked = view.operation(run.operation)
      const stored = asked && view.text(asked.input)
      const input = typeof stored?.text === 'string' ? JSON.parse(stored.text) : null
      say(stored?.author, run.at, asked?.action === 'luma.ask' ? input?.text : input?.goal, only)
      const receipt = view
        .receipts(id)
        .findLast(one => one.evidence && (one.evidence.kind === 'report' || one.action === 'luma.ask'))
      const reply = receipt && view.text(receipt.evidence.ref)
      say(reply?.author, receipt?.at, reply?.text, only)
    }
    return entries
  }

  function read(view, request) {
    const {input, allowed} = request
    const row = item(view, {id: input.chat})
    if (!row || !visible(row, request)) return no('not_found')
    const form = /^p1\.(\d{1,9})(?:\.(\d{1,9}))?$/.exec(input.cursor ?? 'p1.0')
    if (!form) return no('invalid_input', {at: 'cursor'})
    const start = Number(form[1])
    const judged = new Map()
    const open = only => {
      const key = JSON.stringify(only)
      if (!judged.has(key)) judged.set(key, allowed({...row, restrictedTo: only}))
      return judged.get(key)
    }
    const all = saidIn(view, row).filter(entry => open(entry.restrictedTo))
    const source = sourceOf(row)
    // An ITEM of the text from one place to another. omitted counts every character of the text that it does not give.
    const part = (entry, from, to) => {
      const text = entry.text.slice(from, to)
      const omitted = entry.text.length - text.length
      return {
        kind: 'chat',
        author: entry.author,
        at: entry.at,
        value: {text},
        source,
        restrictedTo: entry.restrictedTo,
        partial: omitted > 0,
        omitted,
        sources: []
      }
    }
    const data = []
    const most = input.limit ?? PAGE
    let size = 2,
      next = start,
      cut = null
    for (; next < all.length && data.length < most; next++) {
      const entry = all[next]
      // The range of the cursor holds for the entry that it names, and never begins inside a character.
      let from = next === start ? Math.min(Number(form[2] ?? 0), entry.text.length) : 0
      if (low(entry.text[from])) from--
      const whole = part(entry, from, entry.text.length)
      const length = JSON.stringify(whole).length + 1
      if (size + length <= limits.page) {
        size += length
        data.push(whole)
        continue
      }
      if (data.length) break
      // A text that no page holds: the longest start of it that one does. The cursor says where the next one goes on.
      const upTo = units => {
        const to = from + units
        return low(entry.text[to]) ? to - 1 : to
      }
      let least = 0,
        longest = Math.min(entry.text.length - from, limits.page)
      while (least < longest) {
        const middle = Math.ceil((least + longest) / 2)
        if (JSON.stringify([part(entry, from, upTo(middle))]).length <= limits.page) least = middle
        else longest = middle - 1
      }
      cut = upTo(least)
      data.push(part(entry, from, cut))
      break
    }
    return {
      ok: true,
      data,
      omitted: Math.max(0, all.length - start - data.length),
      cursor: cut !== null ? 'p1.' + next + '.' + cut : next < all.length ? 'p1.' + next : null,
      evidence: {kind: 'revision', ref: row.id, sha: source.sha}
    }
  }

  const reads = {'chats.list.own': list, 'chats.list.owner': list, 'chats.read.own': read, 'chats.read.owner': read}

  return Object.freeze({
    name: 'chats',
    kinds: ['chat'],
    actions: Object.keys(reads),
    item,
    precheck: () => ({ok: true}),
    read: (view, request) =>
      Object.hasOwn(reads, request.action) ? reads[request.action](view, request) : no('unsupported'),
    change: () => no('unsupported'),
    readBack: () => null,
    find: () => null,
    at
  })
}
