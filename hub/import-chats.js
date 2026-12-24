// @ts-check
// Contract 5.13, part 9: the chats of today, their marks and files, and the boxes that only a browser can read.
// Each chat comes to its own account, the owner's and a member's alike (Contract 6.5, IMPORT).
import {join as path} from 'node:path'
import {execution} from '../web/usage-report.js'
import {retiredProof} from './chat-history.js'
import {join} from './chat-join.js'
import {baseId} from './coordinator.js'
import {canonical} from './engine-identity.js'
import {runUsage} from './sessions.js'
import {addItem, addRow, derived, isId, isObject, names, renamed, sha, textSha, unread} from './workspace-import.js'

export const name = 'chats'
export const keys = ['chatRuns', 'chatArchives', 'retiredTurns']
export const folders = ['agent-workspaces', 'web-workspaces']

// Today cuts a reply at this length.
const REPLY_LIMIT = 10000
// Every other state of today reads as unknown: an import never shows work as running.
const STATES = {complete: 'done', failed: 'failed', stopped: 'stopped'}

const text = (value, limit = Infinity) =>
  typeof value === 'string' && value ? {text: value, cut: value.length >= limit} : null

const recordOf = (self, chat) => sha(self).slice(0, 32) + '-' + sha(JSON.stringify([self, chat]))

// A chat ID as today's archive takes one.
const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/

const textRow = (rows, id, value) => {
  const stored = canonical(value)
  addRow(rows, 'texts', {
    id,
    author: {kind: 'luma', id: 'none', label: 'none'},
    text: stored,
    bytes: Buffer.byteLength(stored),
    sha: textSha(stored)
  })
}

// A turn in the form of Contract 5.13, but for its source, which join sets.
function turnOf(row, machine, delegates) {
  const state = Object.hasOwn(STATES, row.state) ? STATES[row.state] : 'unknown'
  const target = row.target === baseId ? machine : row.target
  return {
    turn: row.turnId,
    at: Date.parse(row.updatedAt) || 0,
    self: typeof row.self === 'string' ? row.self : null,
    ask: text(row.text),
    answer: text(row.reply, REPLY_LIMIT),
    other: [],
    state,
    detail: state !== 'unknown' && typeof row.detail === 'string' ? row.detail : '',
    machine: typeof target === 'string' ? target : null,
    parent: isId(row.parentChatId) && isId(row.parentTurnId) ? {chat: row.parentChatId, turn: row.parentTurnId} : null,
    delegates,
    usage: runUsage(row.agent?.usage ?? row.usage) ?? null,
    execution: execution(row.agent?.execution) ?? null,
    was: renamed(row, machine)
  }
}

export async function read({dir, data, machine, take, account, workspace}) {
  const rows = [],
    left = unread()
  // A key that has not the form that today gives it is named whole, and reads as if it were not there.
  const formed = (key, fits, empty) => {
    if (data[key] === undefined) return empty
    if (fits(data[key])) return data[key]
    left.nameRow('chats', null, 'luma.json/' + key, 'invalid_input', data[key])
    return empty
  }

  // A turn that today retired is refused for good, whatever the expiry of its pair.
  const retiredIds = new Set(
    (Array.isArray(data.retiredTurns) ? data.retiredTurns : []).filter(Array.isArray).map(pair => pair[0])
  )
  // The account of a sender of today: the owner's for the app's own dashboard and for a device that nobody knows.
  const devices = new Map((Array.isArray(data.devices) ? data.devices : []).map(device => [device?.id, device]))
  const accountOf = self => {
    const of = devices.get(self)?.accountId
    return typeof of !== 'string' || of === 'owner' ? account : of
  }

  // The turns that come over, newest first as today keeps them, and the account of each chat.
  const taken = new Set(),
    accounts = new Map(),
    kept = []
  for (const [i, row] of formed('chatRuns', Array.isArray, []).entries()) {
    const place = 'luma.json/chatRuns/' + i
    const refuse = code => left.nameRow('chats', row?.turnId, place, code, row)
    if (!isObject(row) || !isId(row.chatId) || !isId(row.turnId)) {
      refuse('invalid_input')
      continue
    }
    if (row.account !== undefined && (typeof row.account !== 'string' || !row.account)) {
      refuse('invalid_input')
      continue
    }
    const owner = row.account === undefined || row.account === 'owner' ? account : row.account
    // One chat is of one account, and one turn stands once.
    if (taken.has(row.turnId) || (accounts.get(row.chatId) ?? owner) !== owner) {
      refuse('key_reused')
      continue
    }
    taken.add(row.turnId)
    // What the person cleared from the history does not come back. It is named, so that it is not lost.
    if (row.historyCleared || retiredIds.has(retiredProof(String(row.self), row.turnId))) {
      refuse('deleted')
      continue
    }
    accounts.set(row.chatId, owner)
    kept.push(row)
  }

  // Delegates go by the IDs that a child names, never by a path or a text.
  const parentOf = (row, chat, turn) => JSON.stringify([row.self, row.account, chat, turn])
  const children = new Map(),
    chats = new Map(),
    records = new Map()
  for (const row of kept.reverse()) {
    if (row.parentChatId) {
      const key = parentOf(row, row.parentChatId, row.parentTurnId)
      if (!children.has(key)) children.set(key, [])
      children.get(key).push({chat: row.chatId, turn: row.turnId})
    }
    if (!chats.has(row.chatId)) chats.set(row.chatId, [])
    chats.get(row.chatId).push(row)
    records.set(recordOf(String(row.self), row.chatId), row.chatId)
  }

  const files = new Map()
  for (const record of await names(path(dir, 'agent-workspaces'))) {
    const place = 'agent-workspaces/' + record,
      bytes = await take(path('agent-workspaces', record))
    if (!bytes || !/^[0-9a-f]{32}-[0-9a-f]{64}\.json$/.test(record)) {
      left.name('files', null, place, 'invalid_input', bytes ?? undefined)
      continue
    }
    const chat = records.get(record.slice(0, -5))
    /** @type {any} */
    let list = null
    try {
      list = JSON.parse(bytes.toString('utf8')).files
    } catch {}
    if (
      !Array.isArray(list) ||
      !list.every(file => typeof file?.name === 'string' && typeof file.text === 'string') ||
      new Set(list.map(file => file.name)).size !== list.length
    ) {
      left.name('files', null, place, 'invalid_input', bytes)
      continue
    }
    if (!chat) {
      left.name('files', null, place, 'not_found', bytes)
      continue
    }
    if (!files.has(chat)) files.set(chat, [])
    files.get(chat).push(...list.map(file => ({id: derived(record, file.name), name: file.name, text: file.text})))
  }

  const portal = id => devices.get(id)?.platform === 'web' && !!devices.get(id)?.cloudPin
  const own = id => id === baseId || id === machine
  const held = new Set(data.cloud?.localWork?.chatIds)

  for (const [chat, list] of chats) {
    const of = accounts.get(chat),
      withheld = held.has(chat)
    // A REF of a phone or of the portal keeps the chat from a connection (Contract Q, 4).
    /** @type {any} join's own default types this as 'none' alone. */
    const refOf = ({self}) =>
      own(self)
        ? 'none'
        : {
            kind: portal(self) ? 'web' : 'device',
            id: String(self),
            account: of,
            machine: 'none',
            grant: 'none',
            origin: 'none'
          }
    const turns = list.map(row => turnOf(row, machine, children.get(parentOf(row, chat, row.turnId)) ?? []))
    const {row} = join(
      null,
      {v: 1, title: null, archived: false, deleted: null, gone: null},
      {source: 'coordinator', chat, title: null, archived: null, turns},
      {
        account: of,
        workspace,
        author: {kind: of === account ? 'owner' : 'member', id: of, label: 'none'},
        withheld,
        refOf
      }
    )
    const attached = files.get(chat) ?? []
    row.body.files = attached.map(file => file.id)
    addRow(rows, 'chats', row)
    for (const file of attached)
      addItem(
        rows,
        {workspace, account},
        'files',
        'file',
        file.id,
        file.name,
        of,
        {chat, name: file.name, text: file.text, sha: textSha(file.text)},
        {withheld, ownerOfChat: row.ownerOfChat}
      )
  }

  // Archived where the app's dashboard or the web workspace has it, also with no turn here: a browser can bring some.
  // Another sender's archive counts where every turn of the chat is its own, as an archive by a device moves no other.
  // No sender archives a chat of another account, and only an owner's surface one that has no turn here.
  const archived = new Set()
  for (const [self, list] of Object.entries(formed('chatArchives', isObject, {}))) {
    const place = 'luma.json/chatArchives/' + self
    if (!Array.isArray(list)) {
      left.nameRow('chats', null, place, 'invalid_input', list)
      continue
    }
    for (const [i, chat] of list.entries()) {
      if (typeof chat !== 'string' || !CHAT_ID.test(chat))
        left.nameRow('chats', null, place + '/' + i, 'invalid_input', chat)
      else if ((accounts.get(chat) ?? account) !== accountOf(self)) continue
      else if (own(self) || portal(self) || chats.get(chat)?.every(row => row.self === self)) archived.add(chat)
    }
  }
  for (const chat of archived)
    textRow(rows, 'chatmark_' + chat, {v: 1, title: null, archived: true, deleted: null, gone: null})

  // Their pairs as they stood. A pair names no chat, so it belongs to no mark.
  const retired = formed('retiredTurns', Array.isArray, null)
  if (retired) {
    const pairs = retired.filter((pair, i) => {
      const fits = Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && Number.isFinite(pair[1])
      if (!fits) left.nameRow('chats', null, 'luma.json/retiredTurns/' + i, 'invalid_input', pair)
      return fits
    })
    textRow(rows, 'chatretired', {v: 1, pairs})
  }

  for (const record of await names(path(dir, 'web-workspaces'))) {
    const bytes = await take(path('web-workspaces', record))
    const box = !!bytes && /^[0-9a-f]{64}\.json$/.test(record)
    const place = box ? record : 'web-workspaces/' + record
    left.name('chats', null, place, box ? 'needs_browser' : 'invalid_input', bytes ?? undefined)
    if (box) textRow(rows, 'chatbox_' + sha(record).slice(0, 32), {v: 1, box: record, state: 'waiting', counts: null})
  }

  return {rows, files: left.files, unresolved: left.unresolved}
}
