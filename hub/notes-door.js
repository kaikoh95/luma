// @ts-check
// Contract 5.11, 3: the entries of notes at the door of Contract 5.1. They ask host.workspace, host.uploads and the
// view alone. The door makes the channel and has stamped it: what is left here is whose device it is, what that
// surface may see, and the two forms in which an edit crosses (SPAN and parts).
import {randomBytes} from 'node:crypto'
import {newId as identityId} from './engine-identity.js'
import {sendsAs} from './engine-routes.js'
import {homeOf} from './universe-home.js'
import {askedUniverse, takes, toldWith} from './universe-lists.js'
import {createUploads} from './workspace-uploads.js'
import {fromSpan, textAt} from './workspace-texts.js'
import {createWorkspace} from './workspace.js'
import {indexBlocks, open as openIndex, ranges} from '../web/note-blocks.js'
import {noteRows, noteSearch, noteTags} from '../web/note-lines.js'
import {noteName} from '../web/references.js'

// Contract 5.1: a body with a piece of a file, and every other one, which has to fit a sealed box of the relay.
const fileBody = 550_000,
  usualBody = 32_768
// The bytes of rows in one page of the feed (Contract 4G, PAGES).
const feedBytes = 500_000
const partKept = 5 * 60_000,
  // An edit of the longest note (web/note-lines.js) with its frame, in parts of about 270,000 characters.
  partBytes = 16 * 1024 * 1024,
  maxParts = 128
const headLimit = 60,
  rangeChars = 64_000,
  earlierTexts = 50,
  queryChars = 120

const refused = (code, status) => Object.assign(Error(code), {code, status})
const invalid = () => refused('invalid_input', 400)
const tooLarge = () => refused('too_large', 413)
const missing = () => refused('not_found', 404)
const disconnected = () => refused('not_connected', 403)
const needText = () => ({need: 'text'})

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isId = value => typeof value === 'string' && value.length > 0 && value.length <= 128
const isCount = value => Number.isSafeInteger(value) && value >= 0

// ---------------------------------------------------------------- who asks, and what that surface sees
// The portal's device is its pairing. In the app the page names its own, and the reads may leave it out.
function deviceOf(channel, input) {
  const named = input.device
  if (channel.via === 'portal') {
    if (named !== undefined && named !== channel.handle) throw invalid()
    return channel.handle
  }
  if (named === undefined) return null
  if (!isId(named) || !named.startsWith('app-')) throw invalid()
  return named
}
const ours = (channel, row) => row?.account === channel.account.id && row.workspace === channel.workspace
// Account first. The owner's notebook holds no row that a member wrote, and a member's holds those of the member alone.
const authored = (channel, row) =>
  channel.account.standing === 'member'
    ? row.author?.kind === 'member' && row.author.id === channel.account.id
    : row.author?.kind !== 'member'
const readable = (channel, row) =>
  !!row && ours(channel, row) && authored(channel, row) && !(channel.via === 'portal' && row.withheld !== false)
const active = (view, channel, device) => {
  const replica = device === null ? null : view.row('replicas', device)
  return replica?.state === 'active' && ours(channel, replica)
}

// A read of rows: a removed device reads nothing, and a pairing reads only once it is enrolled.
function mayRead(view, channel, device) {
  const replica = device === null ? null : view.row('replicas', device)
  if (replica?.state === 'removed' || (channel.via === 'portal' && !active(view, channel, device))) throw disconnected()
}
function noteOf(view, channel, id) {
  const row = isId(id) ? view.row('notes', id) : null
  if (!readable(channel, row)) throw missing()
  return row
}
const filesOf = (view, channel, body) =>
  (body.files ?? [])
    .map(id => view.row('media', id))
    .filter(media => readable(channel, media) && media.status !== 'deleted')
// What Contract 4G takes as its channel.
const channelOf = (channel, device) => ({device, account: channel.account.id, workspace: channel.workspace})
// An upload of a chat's file keeps no copy of notes, so it asks for no device.
const chatUpload = ({view, input}) => Boolean(input.chat ?? view.row('uploads', input.upload)?.chat)

// ---------------------------------------------------------------- heads
// A note without a title of its own is named as today's card names it.
const lineOf = (view, channel, body) => noteName(body.text, filesOf(view, channel, body)[0]?.body.name)

function sharedIds(view) {
  try {
    const list = JSON.parse(view.text('shared_notes')?.text ?? '[]')
    return new Set(Array.isArray(list) ? list : [])
  } catch {
    return new Set()
  }
}

// The body that a head speaks of: a deleted note keeps none, so it is the one from before.
function bodyOf(view, row) {
  if (row.status !== 'deleted') return row.body
  return textAt(view, {id: row.id, revision: row.revision - 1})?.body ?? row.body
}

function headOf(
  view,
  channel,
  row,
  {body = bodyOf(view, row), revision = row.revision, shared = sharedIds(view), requester = null} = {}
) {
  const files = filesOf(view, channel, body)
  const tasks = {open: 0, done: 0}
  for (const {task} of noteRows(body.text)) if (task) tasks[task.checked ? 'done' : 'open']++
  return {
    id: row.id,
    revision,
    title: row.title,
    line: lineOf(view, channel, body),
    tags: noteTags(body.text),
    pinned: body.pinned === true,
    draft: body.draft === true,
    published: body.draft !== true || !!body.published,
    shared: shared.has(row.id),
    files: files.length,
    recordings: files.filter(media => (media.body.sound ?? null) !== null).length,
    tasks,
    createdAt: body.createdAt ?? null,
    updatedAt: body.updatedAt ?? null,
    author: row.author,
    draftedBy: row.draftedBy,
    deleted: row.status === 'deleted',
    ...toldWith(view, requester, row)
  }
}

const filterNames = ['pinned', 'drafts', 'tag', 'files', 'recordings', 'deleted']

function heads({view, channel, requester, input, device}) {
  mayRead(view, channel, device)
  const universe = askedUniverse(requester, input.universe)
  const {query = '', filter = {}, cursor = null, limit = headLimit} = input
  if (typeof query !== 'string' || query.length > queryChars || !query.isWellFormed()) throw invalid()
  if (!isObject(filter) || Object.keys(filter).some(name => !filterNames.includes(name))) throw invalid()
  if (!(filter.tag === undefined || filter.tag === null || typeof filter.tag === 'string')) throw invalid()
  if (!Number.isSafeInteger(limit) || limit < 1) throw invalid()
  const from = cursor === null ? 0 : Number(/^h1\.(\d{1,9})$/.exec(cursor)?.[1] ?? NaN)
  if (Number.isNaN(from)) throw invalid()

  const matches = noteSearch(query)
  const tagged = filter.tag ? noteSearch('#' + filter.tag.replace(/^#/, '')) : null
  const found = []
  for (const row of view.rows('notes')) {
    if (!readable(channel, row) || (row.status === 'deleted') !== (filter.deleted === true)) continue
    if (universe !== null && !takes(view, universe, homeOf(view, row))) continue
    const body = bodyOf(view, row)
    if (filter.pinned && body.pinned !== true) continue
    if (filter.drafts && body.draft !== true) continue
    if (tagged && !tagged(body.text)) continue
    if (filter.files && !filesOf(view, channel, body).length) continue
    if (filter.recordings && !filesOf(view, channel, body).some(media => (media.body.sound ?? null) !== null)) continue
    if (query && !matches((row.title ?? '') + '\n' + body.text)) continue
    found.push({row, body, pinned: body.pinned === true, at: String(body.updatedAt ?? '')})
  }
  found.sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.at.localeCompare(a.at) || (a.row.id < b.row.id ? -1 : 1)
  )

  const end = from + Math.min(limit, headLimit)
  const shared = sharedIds(view)
  return {
    items: found.slice(from, end).map(({row, body}) => headOf(view, channel, row, {body, shared, requester})),
    next: end < found.length ? 'h1.' + end : null,
    total: found.length
  }
}

// ---------------------------------------------------------------- open and manifest
// The index of a body. Only the coordinator gives IDs that are kept, so one that has none to keep gets 'at-' IDs.
function indexOf(body) {
  const stored = openIndex(body.text, body.blocks ?? null)
  if (stored) return stored
  const made = indexBlocks(body.text, {newId: () => '', revision: 1})
  return {...made, blocks: made.blocks.map(block => ({...block, id: 'at-' + block.start}))}
}

// The range that is given: whole blocks, and at most 64,000 characters. A block that is longer than that is cut at the
// borders of its inner ranges, so that a next read from the last to always gets further.
function rangeOf(index, text, from, to) {
  const edges = [0]
  for (const {start, length} of index.blocks) {
    if (length <= rangeChars) edges.push(start + length)
    else for (const inner of ranges(text.slice(start, start + length))) edges.push(start + inner.start + inner.length)
  }
  const lastUpTo = at => edges.findLast(edge => edge <= at) ?? 0
  const start = lastUpTo(from ?? 0)
  const most = lastUpTo(start + rangeChars)
  const end = to === null ? most : Math.min(edges.find(edge => edge >= to) ?? text.length, most)
  return {from: start, to: end}
}

// The body of a note at one revision, or the present one for null.
function revisionOf(view, row, revision) {
  if (revision === null || revision === row.revision) return {body: row.body, revision: row.revision}
  if (!Number.isSafeInteger(revision) || revision < 1) throw invalid()
  const found = revision < row.revision ? textAt(view, {id: row.id, revision}) : null
  if (!found) throw missing()
  return found
}

const fileOf = ({id, revision, body}) => ({
  id,
  revision,
  name: body.name,
  kind: body.kind,
  type: body.type,
  size: body.size,
  anchor: body.anchor ?? null,
  sound: body.sound ?? null,
  duration: body.duration ?? null,
  block: body.block ?? null,
  speech: body.speech?.state ?? null
})

// A held row without its texts, each of which can be as large as a note. The choice is made from the copy.
const texts = ['text', 'title', 'transcript', 'blocks']
const without = fields =>
  isObject(fields) ? Object.fromEntries(Object.entries(fields).filter(([name]) => !texts.includes(name))) : fields
const untexted = held => ({
  ...held,
  change: held.change.fields ? {...held.change, fields: without(held.change.fields)} : held.change,
  on: without(held.on)
})

function open({view, channel, requester, input, device}) {
  mayRead(view, channel, device)
  const row = noteOf(view, channel, input.note)
  const {body, revision} = revisionOf(view, row, input.revision ?? null)
  const {from = null, to = null} = input
  const {length} = body.text
  const inside = at => at === null || (isCount(at) && at <= length)
  if (!inside(from) || !inside(to) || (from !== null && to !== null && from > to)) throw invalid()

  const index = indexOf(body)
  const range = rangeOf(index, body.text, from, to)
  const files = filesOf(view, channel, body)
  const items = new Set([row.id, ...files.map(media => media.id)])
  // The whole index is too large for the relay: the range has its blocks, and the copy has the rest.
  const {text, blocks: _, ...rest} = body
  return {
    head: headOf(view, channel, row, {body, revision, requester}),
    body: rest,
    blocks: index.blocks.filter(block => block.start < range.to && block.start + block.length > range.from),
    from: range.from,
    to: range.to,
    length,
    text: text.slice(range.from, range.to),
    held: view
      .rows('held')
      .filter(held => ours(channel, held) && !held.closed && items.has(held.item))
      .map(untexted),
    files: files.map(fileOf)
  }
}

const itemKinds = {audio: 'recording', video: 'video', image: 'image'}

// What a reference to the whole note hands to a run (Contract 5.11, 7).
function manifest({view, channel, input, device}) {
  mayRead(view, channel, device)
  const row = noteOf(view, channel, input.note)
  const {body} = revisionOf(view, row, input.revision ?? null)
  const name = row.title ?? lineOf(view, channel, body)
  const items = [{kind: 'text', id: row.id, name, bytes: Buffer.byteLength(body.text), sends: 'text'}]
  for (const media of filesOf(view, channel, body)) {
    const {kind, name, size, transcript, type} = media.body
    const item = itemKinds[kind] ?? 'file'
    // A file goes only when a person picks it, and only a type that THE PICKED FILES of Contract E can send.
    items.push({kind: item, id: media.id, name, bytes: size, sends: sendsAs(type) === null ? 'nothing' : 'when picked'})
    if (transcript)
      items.push({kind: 'transcript', id: media.id, name, bytes: Buffer.byteLength(transcript), sends: 'text'})
  }
  return {items, bytes: items.reduce((sum, item) => sum + (item.sends === 'text' ? item.bytes : 0), 0)}
}

// A piece of a finished file of a note that this surface may read.
async function file({view, store, channel, input, device}) {
  mayRead(view, channel, device)
  const media = isId(input.file) ? view.row('media', input.file) : null
  if (!readable(channel, media) || media.status === 'deleted') throw missing()
  noteOf(view, channel, media.body.note)
  const found = await store.uploads.pieces(input.file)
  if (!found) throw missing()
  const {index} = input
  if (!isCount(index) || index >= found.pieces) throw invalid()
  const bytes = await found.read(index)
  return {index, pieces: found.pieces, raw: found.raw, data: Buffer.from(bytes).toString('base64')}
}

// ---------------------------------------------------------------- parts
// The parts of edits that are on their way, by host. Memory alone: a lost one is answered with need.
function partStore(now) {
  const hosts = new WeakMap()
  const of = host => {
    let held = hosts.get(host)
    if (!held) hosts.set(host, (held = new Map()))
    for (const [key, entry] of held) if (now() - entry.at > partKept) held.delete(key)
    return held
  }
  const keyOf = (device, operation) => JSON.stringify([device, operation])
  return {
    add(host, device, {operation, index, count, text}) {
      if (!isId(operation) || !isCount(index) || !isCount(count) || index >= count || count > maxParts) throw invalid()
      if (typeof text !== 'string') throw invalid()
      const held = of(host)
      const key = keyOf(device, operation)
      const before = held.get(key)
      const entry = before?.count === count ? before : {device, count, parts: new Map(), at: now()}
      const size = Buffer.byteLength(text)
      let used = size
      for (const other of held.values())
        if (other.device === device)
          for (const [at, part] of other.parts) if (other !== entry || at !== index) used += Buffer.byteLength(part)
      if (used > partBytes) throw tooLarge()
      entry.parts.set(index, text)
      entry.at = now()
      held.set(key, entry)
      return {got: entry.parts.size}
    },
    // The joined JSON, or null where a part is not here.
    join(host, device, operation, count) {
      const entry = of(host).get(keyOf(device, operation))
      if (!entry || entry.count !== count || entry.parts.size !== count) return null
      return Array.from({length: count}, (_, index) => entry.parts.get(index)).join('')
    },
    drop(host, device, operation) {
      of(host).delete(keyOf(device, operation))
    }
  }
}

// ---------------------------------------------------------------- submit
const isSpan = value => isObject(value)

// The text that a SPAN of a text with itself, or of a change, was cut from: the present one or an earlier one.
function textOfSpan(view, id, span) {
  const row = view.row('notes', id)
  if (!row) return null
  for (let revision = row.revision; revision >= Math.max(1, row.revision - earlierTexts); revision--) {
    const text = textAt(view, {id, revision})?.body.text
    const made = typeof text === 'string' ? fromSpan(text, span) : null
    if (made !== null) return made
  }
  return null
}

// The edit with its texts whole, before submit sees it, so that the digest is over one form. null: a text is missing.
function wholeEdit(view, edit) {
  const {change, on} = edit
  const next = change?.fields?.text
  let was = on?.text
  if (isSpan(was)) {
    was = textOfSpan(view, edit.id, was)
    if (was === null) return null
  }
  const made = isSpan(on?.text) ? {...edit, on: {...on, text: was}} : edit
  if (!isSpan(next)) return made
  if (typeof was !== 'string') throw invalid()
  const text = fromSpan(was, next)
  return text === null ? null : {...made, change: {...change, fields: {...change.fields, text}}}
}

function submitOf(parts) {
  return async ({view, host, store, channel, input, device}) => {
    if (!active(view, channel, device)) return {ok: false, code: 'not_connected'}
    let {edit} = input
    const count = input.parts ?? null
    if (!isObject(edit)) throw invalid()
    if (count !== null) {
      if (!isCount(count) || count < 1) throw invalid()
      const joined = parts.join(host, device, edit.operation, count)
      if (joined === null) return needText()
      const operation = edit.operation
      try {
        edit = JSON.parse(joined)
      } catch {
        throw invalid()
      }
      if (!isObject(edit) || edit.operation !== operation) throw invalid()
    }
    // A row that this surface may not read gives no sign of its texts.
    const row = isId(edit.id) ? view.row('notes', edit.id) : null
    if (row && !readable(channel, row)) return {ok: false, code: 'not_found'}
    const whole = wholeEdit(view, edit)
    if (!whole) return needText()
    const answer = await store.workspace.submit(channelOf(channel, device), whole)
    if (count !== null) parts.drop(host, device, edit.operation)
    return answer
  }
}

// ---------------------------------------------------------------- the entries
const laneOf = id => (isId(id) ? 'note:' + id : 'notes')

// A member's writes and files go over a workspace and uploads of the member's own (Contract 4G).
const notebooks = new WeakMap()
export function notebookOf(host, id) {
  let held = notebooks.get(host)
  if (!held) notebooks.set(host, (held = new Map()))
  let own = held.get(id)
  if (!own) {
    const {dir, workspace, record} = host.inside
    const clock = {now: Date.now}
    const shared = {journal: host.parts.journal, clock, workspace, account: id, keys: record.keys, member: true}
    own = {
      workspace: createWorkspace({...shared, newId: prefix => identityId(prefix, randomBytes)}),
      uploads: createUploads({...shared, folder: dir})
    }
    held.set(id, own)
  }
  return own
}

// The owner, and a member for the own notebook (Contract 6.5). An entry that needs a device is refused without one.
/**
 * @param {string} name
 * @param {{read?: boolean, long?: false | 'file', lane?: (input: any) => string, needsDevice?: boolean,
 *   chats?: boolean, run: (given: any) => unknown}} made
 */
function entry(name, {read = false, long = false, lane = () => 'notes', needsDevice = !read, chats = false, run}) {
  return Object.freeze({
    read,
    long,
    through: read ? null : 'notes',
    lane: read ? () => null : lane,
    run: async given => {
      const {channel, input} = given
      const standing = channel?.account?.standing
      if (standing !== 'owner' && standing !== 'member') throw refused('not_owner', 403)
      if (!isObject(input)) throw invalid()
      const size = long === 'file' ? {entry: name, input} : input
      if (Buffer.byteLength(JSON.stringify(size)) > (long === 'file' ? fileBody : usualBody)) throw tooLarge()
      let device = deviceOf(channel, input)
      if (device === null && chats && chatUpload(given)) device = 'chat'
      if (needsDevice && device === null) throw invalid()
      // What runs gets the host with the workspace and the uploads of this account. parts keys on the host itself.
      const own = standing === 'member' ? notebookOf(given.host, channel.account.id) : given.host
      return run({...given, store: {workspace: own.workspace, uploads: own.uploads}, device})
    }
  })
}

const uploading = (name, lane = (/** @type {any} */ _input) => 'notes') =>
  entry(name, {
    lane,
    chats: true,
    run: ({store, channel, input, device}) => {
      const {device: _, ...request} = input
      return store.uploads[name.slice('notes.'.length)](channelOf(channel, device), request)
    }
  })

// now is the clock of the parts alone.
export function createNotesDoors({now = Date.now} = {}) {
  const parts = partStore(now)
  const table = {
    'notes.enrol': entry('notes.enrol', {
      run: async ({store, channel, input, device}) => {
        const via = channel.via === 'portal' ? 'relay' : 'direct'
        const answer = await store.workspace.enrol({device, publicKey: input.publicKey, via})
        return answer.ok ? {...answer, account: channel.account.id, workspace: channel.workspace} : answer
      }
    }),
    'notes.feed': entry('notes.feed', {
      read: true,
      needsDevice: true,
      run: ({store, channel, input: {cursor = 0, line = null, more = null}, device}) =>
        store.workspace.feed(channelOf(channel, device), {cursor, line, more, bytes: feedBytes})
    }),
    'notes.acknowledge': entry('notes.acknowledge', {
      run: ({store, channel, input, device}) => store.workspace.acknowledge(channelOf(channel, device), input.cursor)
    }),
    'notes.submit': entry('notes.submit', {long: 'file', lane: input => laneOf(input.edit?.id), run: submitOf(parts)}),
    'notes.part': entry('notes.part', {
      long: 'file',
      run: ({view, host, channel, input, device}) => {
        if (!active(view, channel, device)) throw disconnected()
        return parts.add(host, device, input)
      }
    }),
    'notes.begin': uploading('notes.begin', input => laneOf(input.note)),
    'notes.piece': entry('notes.piece', {
      long: 'file',
      chats: true,
      run: ({store, channel, input: {upload, index, data}, device}) => {
        const bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : null
        // The decoder passes over what it does not know, so the text has to be the one form of its bytes.
        if (bytes?.toString('base64') !== data) throw invalid()
        return store.uploads.piece(channelOf(channel, device), {upload, index, bytes})
      }
    }),
    'notes.status': entry('notes.status', {
      read: true,
      needsDevice: true,
      run: ({store, channel, input, device}) => store.uploads.status(channelOf(channel, device), {upload: input.upload})
    }),
    'notes.finish': uploading('notes.finish'),
    'notes.choose': uploading('notes.choose', input => laneOf(input.note)),
    'notes.file': entry('notes.file', {read: true, run: file}),
    'notes.heads': entry('notes.heads', {read: true, run: heads}),
    'notes.open': entry('notes.open', {read: true, run: open}),
    'notes.manifest': entry('notes.manifest', {read: true, run: manifest})
  }
  return Object.freeze(table)
}

export const notesDoors = createNotesDoors()
