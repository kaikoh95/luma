// @ts-check
// Contract 5.13, part 9: the chats of today, their marks and files, and the boxes that only a browser can read.
// Nothing goes back into today's form before v1.
import {join as path} from 'node:path'
import {execution} from '../web/usage-report.js'
import {join} from './chat-join.js'
import {baseId} from './coordinator.js'
import {canonical} from './engine-identity.js'
import {runUsage} from './metrics.js'
import {addItem, addRow, derived, isId, isObject, names, renamed, sha, textSha, unread} from './workspace-import.js'

export const name = 'chats'
export const keys = ['chatRuns', 'chatArchives', 'retiredTurns']
export const folders = ['agent-workspaces', 'web-workspaces']
export const write = null
export const change = null

// Today cuts a reply at this length.
const REPLY_LIMIT = 10000
// Every other state of today reads as unknown: an import never shows work as running.
const STATES = {complete: 'done', failed: 'failed', stopped: 'stopped'}

const text = (value, limit = Infinity) =>
  typeof value === 'string' && value ? {text: value, cut: value.length >= limit} : null

const recordOf = (self, chat) => sha(self).slice(0, 32) + '-' + sha(JSON.stringify([self, chat]))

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

  // The turns that come over, newest first as today keeps them, and the account of each chat.
  const taken = new Set(),
    accounts = new Map(),
    kept = []
  for (const [i, row] of (data.chatRuns ?? []).entries()) {
    const place = 'luma.json/chatRuns/' + i
    const refuse = code => left.nameRow('chats', row?.turnId, place, code, row)
    if (!isObject(row) || !isId(row.chatId) || !isId(row.turnId)) {
      refuse('invalid_input')
      continue
    }
    const of = row.account === undefined || row.account === 'owner' ? account : row.account
    // One chat is of one account, and one turn stands once.
    if (taken.has(row.turnId) || (accounts.get(row.chatId) ?? of) !== of) {
      refuse('key_reused')
      continue
    }
    taken.add(row.turnId)
    // What the person cleared from the history does not come back. It is named, so that it is not lost.
    if (row.historyCleared) {
      refuse('deleted')
      continue
    }
    accounts.set(row.chatId, of)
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
    if (!/^[0-9a-f]{32}-[0-9a-f]{64}\.json$/.test(record)) continue
    const bytes = await take(path('agent-workspaces', record))
    if (!bytes) continue
    const place = 'agent-workspaces/' + record,
      chat = records.get(record.slice(0, -5))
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

  const devices = new Map((data.devices ?? []).map(device => [device.id, device]))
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
  const archived = new Set(
    Object.entries(data.chatArchives ?? {})
      .filter(([self]) => own(self) || portal(self))
      .flatMap(([, list]) => list)
  )
  for (const chat of archived)
    textRow(rows, 'chatmark_' + chat, {v: 1, title: null, archived: true, deleted: null, gone: null})

  // Their pairs as they stood. A pair names no chat, so it belongs to no mark.
  if (data.retiredTurns) textRow(rows, 'chatretired', {v: 1, pairs: data.retiredTurns})

  for (const record of await names(path(dir, 'web-workspaces'))) {
    const bytes = await take(path('web-workspaces', record))
    if (!bytes) continue
    const box = /^[0-9a-f]{64}\.json$/.test(record)
    left.name('chats', null, box ? record : 'web-workspaces/' + record, box ? 'needs_browser' : 'invalid_input', bytes)
    if (box) textRow(rows, 'chatbox_' + sha(record).slice(0, 32), {v: 1, box: record, state: 'waiting', counts: null})
  }

  return {rows, files: left.files, unresolved: left.unresolved}
}
