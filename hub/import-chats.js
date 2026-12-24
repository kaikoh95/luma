// Contract 5.4, IMPORT of the chat turns of today and the files of a chat. The way back comes with part 5e.
import {join} from 'node:path'
import {addItem, derived, isId, isObject, names, renamed, sha, textSha, titled, unread} from './workspace-import.js'

export const name = 'chats'
export const keys = ['chatRuns']
export const folders = ['agent-workspaces']
export const write = null
export const change = null

export async function read({dir, data, machine, take, account, workspace}) {
  const rows = [],
    taken = new Set(),
    left = unread()
  const to = {workspace, account}
  const withheld = id => !!data.cloud?.localWork?.chatIds?.includes(id)

  const chats = new Map()
  for (const [i, row] of (data.chatRuns ?? []).entries()) {
    const place = 'luma.json/chatRuns/' + i
    if (!isObject(row) || !isId(row.chatId) || !isId(row.turnId)) {
      left.nameRow('chats', row?.turnId, place, 'invalid_input', row)
      continue
    }
    if (taken.has(row.turnId)) {
      left.nameRow('chats', row.turnId, place, 'key_reused', row)
      continue
    }
    taken.add(row.turnId)
    const of = row.account === undefined || row.account === 'owner' ? account : row.account,
      hidden = withheld(row.chatId)
    addItem(rows, to, 'chats', 'chat', row.turnId, titled(row.text), of, renamed(row, machine), {withheld: hidden})
    const sender = String(row.self)
    chats.set(sha(sender).slice(0, 32) + '-' + sha(JSON.stringify([sender, row.chatId])), {
      chat: row.chatId,
      of,
      hidden
    })
  }

  for (const record of await names(join(dir, 'agent-workspaces'))) {
    if (!/^[0-9a-f]{32}-[0-9a-f]{64}\.json$/.test(record)) continue
    const bytes = await take(join('agent-workspaces', record))
    if (!bytes) continue
    const place = 'agent-workspaces/' + record,
      chat = chats.get(record.slice(0, -5))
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
    for (const file of list)
      addItem(
        rows,
        to,
        'files',
        'file',
        derived(record, file.name),
        file.name,
        chat.of,
        {chat: chat.chat, name: file.name, text: file.text, sha: textSha(file.text)},
        {withheld: chat.hidden}
      )
  }
  return {rows, files: left.files, unresolved: left.unresolved}
}
