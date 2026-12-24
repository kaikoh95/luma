// @ts-check
// Contract 5.13, part 9, HAND-OVER BY THE PAGE: the chats that only this browser can read go to the coordinator,
// at most 20 turns of one chat at a time, and fewer where they are large. It goes one way. Today's store is read and never written.

const BATCH = 20
// The door takes 550,000 bytes of a call: the turns of one batch stay well below it.
const BYTES = 400_000
// Where today cuts a reply: the app shows what the coordinator kept, the portal seals what it got.
const LIMITS = {app: 10000, portal: 12000}
const STATES = {complete: 'done', failed: 'failed', stopped: 'stopped'}
const ID = /^[A-Za-z0-9_-]{1,128}$/

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isId = value => typeof value === 'string' && ID.test(value)
const words = value => (typeof value === 'string' && value ? value : null)
const said = (text, cut = false) => (text === null ? null : {text, cut})
const bytesOf = value => new TextEncoder().encode(JSON.stringify(value)).length

// The turns of one chat in batches. A turn that is too large by itself goes alone, without what it was made from.
function cut(turns) {
  const parts = []
  let part = [],
    size = 0
  const close = () => {
    if (part.length) parts.push(part)
    part = []
    size = 0
  }
  for (const turn of turns) {
    const bytes = bytesOf(turn) + 1
    if (bytes > BYTES) {
      close()
      parts.push([{...turn, was: null}])
      continue
    }
    if (part.length === BATCH || size + bytes > BYTES) close()
    part.push(turn)
    size += bytes
  }
  close()
  return parts
}

async function hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

// The coordinator lays the turns of two batches of one chat by their time, so each turn of a chat is later than the
// one before it. The app's list keeps no time: there a turn has its place in the list, and no time of a clock.
function rising() {
  let last = 0
  return time => (last = Math.max(Number.isFinite(time) ? time : 0, last + 1))
}

// The reply of a portal box carries the ID of its question with the digit 8 at place 15.
const replyId = id => id.slice(0, 14) + '8' + id.slice(15)

// The app's list: one chat with its items, each a question with its reply. An item of before turn IDs gets one made
// from what it says, the same at every run.
async function fromList(list) {
  const chats = []
  for (const chat of list) {
    if (!isObject(chat) || !isId(chat.id) || !Array.isArray(chat.items)) continue
    const turns = [],
      seen = new Map(),
      time = rising()
    for (const item of chat.items) {
      if (!isObject(item)) continue
      const ask = words(item.text),
        reply = words(item.reply)
      if (ask === null && reply === null) continue
      let turn = item.turnId
      if (!isId(turn)) {
        const key = JSON.stringify([chat.id, ask, reply])
        seen.set(key, (seen.get(key) ?? 0) + 1)
        turn = 'old-' + (await hex(key + seen.get(key))).slice(0, 32)
      }
      // An item of before phases with a reply was finished.
      const state = item.phase === undefined && reply !== null ? 'done' : (STATES[item.phase] ?? 'unknown')
      turns.push({
        turn,
        at: time(Date.parse(item.updatedAt)),
        ask: said(ask),
        answer: said(reply, reply !== null && reply.length >= LIMITS.app),
        state,
        detail: state !== 'unknown' && typeof item.detail === 'string' ? item.detail : '',
        machine: typeof item.target === 'string' && item.target !== 'mac' ? item.target : null,
        was: item
      })
    }
    chats.push({chat: chat.id, title: words(chat.title), turns})
  }
  return chats
}

// The rows of a box: a question and its reply are two rows, which the coordinator lays into one turn.
function fromBox(rows) {
  const chats = new Map(),
    ids = new Set(rows.map(row => row?.id))
  for (const row of rows) {
    if (!isObject(row) || !isId(row.chat) || !isId(row.id) || words(row.text) === null) continue
    if (!chats.has(row.chat)) chats.set(row.chat, {chat: row.chat, title: null, turns: [], time: rising()})
    const asked = row.role === 'user'
    chats.get(row.chat).turns.push({
      turn: row.id,
      at: chats.get(row.chat).time(row.time),
      ask: asked ? said(row.text) : null,
      answer: asked ? null : said(row.text, [...row.text].length >= LIMITS.portal),
      // A question is done where its reply stands in the box.
      state: !asked || ids.has(replyId(row.id)) ? 'done' : 'unknown',
      was: row
    })
  }
  return [...chats.values()]
}

/**
 * @param {object} given
 * @param {{call: (entry: string, input: object, options?: object) => Promise<any>}} given.client the engine's client
 * @param {'app'|'portal'} given.surface
 * @param {() => Promise<{box?: string|null, list?: any[]|null, rows?: any[]|null, mark?: any}>} given.read today's
 *   store of this browser: for the app list, the parsed list of its chats, for the portal box, the file name of
 *   the box of this link, and rows, the rows of the opened box or null where this browser cannot open it. mark is
 *   what write was given last, or null
 * @param {(mark: object) => Promise<void>|void} given.write keeps the mark of the hand-over, in a place of its own
 * @param {{now: () => number}} given.clock
 */
export function handover({client, surface, read, write, clock}) {
  async function run() {
    const {box = null, list = null, rows = null, mark = null} = await read()
    /** @type {{added: number, joined: number, longer: number, refused: {turn: string, code: string}[], busy: string[], waiting: boolean, done: boolean}} */
    const report = {added: 0, joined: 0, longer: 0, refused: [], busy: [], waiting: false, done: false}
    const held = surface === 'portal' ? rows : list
    // A box that this browser cannot open waits for one that can.
    if (!Array.isArray(held)) return {...report, waiting: true}

    const sha = await hex(JSON.stringify([surface, box, held]))
    const known = mark?.v === 1 && mark.sha === sha
    if (known && mark.done) return {...report, done: true}

    const batches = (surface === 'portal' ? fromBox(held) : await fromList(held)).flatMap(({chat, title, turns}) =>
      cut(turns).map(part => ({source: surface, chat, title, archived: null, turns: part}))
    )
    // A box with no row has nothing to bring. One batch with no turns ends it at the coordinator, and makes no chat.
    if (!batches.length && box !== null)
      batches.push({source: surface, chat: 'none', title: null, archived: null, turns: []})
    const sent = new Set(known ? mark.sent : [])
    const keep = () => write({v: 1, sha, sent: [...sent], done: sent.size === batches.length, at: clock.now()})
    for (const [at, batch] of batches.entries()) {
      // The batches of one chat go in their order: behind one that is held back, the rest of that chat waits.
      if (sent.has(at) || report.busy.includes(batch.chat)) continue
      const input = {source: surface, box, batch, last: sent.size === batches.length - 1}
      let got
      try {
        got = await client.call('chats.handover', input, {long: true})
      } catch (error) {
        // A batch that the door finds too large is not marked, and holds back no other one.
        if (error?.status === 413) continue
        // A chat with an open card. The page runs again later.
        if (error?.code !== 'busy') throw error
        report.busy.push(batch.chat)
        continue
      }
      report.added += got.added
      report.joined += got.joined
      report.longer += got.longer
      report.refused.push(...got.refused)
      sent.add(at)
      await keep()
    }
    if (!batches.length) await keep()
    return {...report, done: sent.size === batches.length}
  }
  return {run}
}
