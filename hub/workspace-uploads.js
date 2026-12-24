// Contract 4G, createUploads: a file of a note that arrives in sealed pieces and is joined to the note once. A file
// of a chat comes the same way, names its chat in place of a note and becomes a row of media of that chat.
// Each piece is flushed before its name stands in the journal, so a cut upload goes on where it stopped.
import {createHash} from 'node:crypto'
import {access, mkdir, open, readdir, readFile, rename, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {canonical, open as openBox, raw, seal} from '../web/workspace-crypto.js'
import {moveNoteAnchor} from '../web/note-lines.js'
import {sha} from './engine-identity.js'
import {readMark} from './chat-marks.js'

// Contract 4G: a piece has 384 KiB, the last one less. The free disk is the bound of a file.
export const chunkSize = 384 * 1024
// The kind and type of an attachment as fileType of hub/files.js says them. That file loads hub/core.js, which the
// engine's host must not.
export const mediaTypes = new Set([
  'audio/mpeg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
  'audio/webm',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/ogg',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/zip',
  'image/heic',
  'image/heif'
])
export function fileType(mime, sample) {
  const hex = sample.toString('hex')
  if (hex.startsWith('89504e470d0a1a0a')) return ['image', 'image/png']
  if (hex.startsWith('ffd8ff')) return ['image', 'image/jpeg']
  if (/^47494638(37|39)61/.test(hex)) return ['image', 'image/gif']
  if (/^52494646.{8}57454250/.test(hex)) return ['image', 'image/webp']
  const type = mime.split(';')[0].trim().toLowerCase()
  if (!mediaTypes.has(type)) return ['file', 'application/octet-stream']
  return [/^(video|audio)\//.test(type) ? type.split('/')[0] : 'file', type]
}
// Whether a sound or video file begins as its mime says, and is not cut inside that head. Other files have no head
// to hold to. bytes is the start of the file, its first piece, and length the whole of it.
function readableHead(mime, bytes, length) {
  const type = mime.split(';')[0].trim().toLowerCase()
  if (!mediaTypes.has(type) || !/^(video|audio)\//.test(type)) return true
  const has = (text, at = 0) => bytes.toString('latin1', at, at + text.length) === text
  if (type.endsWith('/webm')) {
    if (!has('\x1a\x45\xdf\xa3')) return false
    // The length of the EBML header is a number whose first byte says by its leading zeros how long it is.
    const first = bytes[4] ?? 0,
      width = Math.clz32(first) - 23
    if (width > 8 || bytes.length < 4 + width) return false
    const length = bytes.subarray(5, 4 + width).reduce((sum, byte) => sum * 256 + byte, first & (0xff >> width))
    const end = 4 + width + length
    return bytes.length > end && bytes.subarray(4 + width, end).includes('webm')
  }
  if (type.endsWith('/ogg')) {
    if (bytes.length < 27 || !has('OggS\0')) return false
    const lacing = bytes.subarray(27, 27 + bytes[26])
    return lacing.length === bytes[26] && bytes.length >= 27 + lacing.reduce((sum, byte) => sum + byte, bytes[26])
  }
  if (type.endsWith('wav')) return bytes.length >= 44 && has('RIFF') && has('WAVE', 8)
  if (type === 'audio/flac') return has('ID3') || (bytes.length >= 42 && has('fLaC'))
  if (type === 'audio/mpeg')
    return bytes.length >= 10 && (has('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))
  // MP4 and QuickTime: the first box stands whole. An old QuickTime file need not begin with ftyp.
  const boxes = type === 'video/quicktime' ? ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'] : ['ftyp']
  if (bytes.length < 16 || !boxes.some(box => has(box, 4))) return false
  const short = bytes.readUInt32BE(0)
  if (short === 0) return has('mdat', 4)
  const size = short === 1 ? Number(bytes.readBigUInt64BE(8)) : short
  return size >= 8 && length >= size
}

// A name of one file, never a path.
const plainName = name =>
  typeof name === 'string' &&
  !!name.trim() &&
  name.isWellFormed() &&
  !/[\\/\p{C}]/u.test(name) &&
  name !== '.' &&
  name !== '..' &&
  Buffer.byteLength(name) <= 240

const plainId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
const refused = code => ({ok: false, code})
const author = Object.freeze({kind: 'owner', id: 'none', label: 'none'})
// The text that the note had when the upload began, which the anchor counts in.
const beforeId = upload => 'upload_' + upload
const receiptId = upload => 'upload.' + upload
const lost = ['writer_held', 'closed', 'not_stored']
// The empty file that marks the folder of a file of clips (Contract 4G, put).
const mark = 'clip'
// put and drop refuse by rejecting: the message and the code of the error are the code.
const coded = code => Object.assign(new Error(code), {code})
const there = path =>
  access(path).then(
    () => true,
    () => false
  )

function given({
  upload,
  file,
  note,
  chat,
  name,
  mime,
  size,
  raw: digest,
  pieces,
  anchor = null,
  sound = null,
  duration = null,
  block = null
} = {}) {
  if (chat !== undefined) {
    // A file of a chat stands in no note, has no place in a text and is never reserved before it is there.
    if (note !== undefined || typeof chat !== 'string' || !chat || chat.length > 128 || size === null) return null
    note = 'none'
    anchor = sound = duration = block = null
  }
  if (!plainId(upload) || !plainId(file) || typeof note !== 'string' || !note) return null
  if (!plainName(name) || typeof mime !== 'string' || mime.length > 256) return null
  // All three null reserve the place of a file that is still being made.
  if (!(size === null && digest === null && pieces === null)) {
    if (!Number.isSafeInteger(size) || size < 1 || pieces !== Math.ceil(size / chunkSize)) return null
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return null
  }
  if (anchor !== null && !(Number.isSafeInteger(anchor) && anchor >= 0)) return null
  if (sound !== null && typeof sound !== 'boolean') return null
  if (duration !== null && !(Number.isFinite(duration) && duration >= 0)) return null
  if (block !== null && !plainId(block)) return null
  const made = {upload, file, note, name, mime, size, raw: digest, pieces, anchor, sound, duration, block}
  return chat === undefined ? made : {...made, chat}
}

// Whether a begin says again what its row holds.
function sameBegin(stored, want) {
  const equal = name => (stored[name] ?? null) === want[name]
  // A recording: its anchor moves with the text, and a repeat need not bring sound and duration again.
  const recorded = (stored.sound ?? null) !== null || (stored.block ?? null) !== null
  return (
    ['file', 'note', 'name', 'mime', 'size', 'raw', 'pieces', 'block'].every(equal) &&
    (stored.chat ?? null) === (want.chat ?? null) &&
    (recorded || stored.state === 'reserved' || equal('anchor')) &&
    ['sound', 'duration'].every(name => equal(name) || (recorded && want[name] === null))
  )
}

// A system that cannot flush a folder is passed over.
async function flushFolder(path) {
  let handle
  try {
    handle = await open(path, 'r')
    await handle.sync()
  } catch (error) {
    if (!['EISDIR', 'EPERM', 'EINVAL', 'ENOTSUP', 'EACCES'].includes(error.code)) throw error
  } finally {
    await handle?.close()
  }
}

// member: the notebook of a member, as createWorkspace takes it. A file that is finished there is the member's.
export function createUploads({journal, clock, workspace, account, folder, keys, member = false}) {
  const view = journal.view
  const chunks = join(folder, 'chunks')
  const place = (file, index, version) => [account, workspace, 'chunk', file, index, version]

  // One call at a time for one upload: two sends of a piece, or a send and a discard, never cross on disk.
  const busy = new Map()
  async function alone(upload, work) {
    const mine = (busy.get(upload) ?? Promise.resolve()).then(work, work)
    busy.set(upload, mine)
    try {
      return await mine
    } catch (error) {
      if (lost.includes(error.message)) return refused('coordinator_offline')
      throw error
    } finally {
      if (busy.get(upload) === mine) busy.delete(upload)
    }
  }

  // Every write is judged inside its transaction, on the rows as they stand then.
  const write = judge =>
    journal.transact(
      () => {
        const {changes = [], value} = judge()
        return {changes, value, flush: true}
      },
      {flush: true}
    )

  const ours = row => row?.account === account && row.workspace === workspace
  function gate(channel, chat) {
    // A client of today on this coordinator has no row of replicas. hub/notes-files.js alone makes such a channel.
    // A chat keeps no copy on a device, so its files ask for no replica.
    if (channel.local === true || chat) return ours(channel) ? {via: 'direct'} : refused('not_found')
    const replica = view.row('replicas', channel.device)
    if (replica?.state !== 'active') return refused('not_connected')
    if (!ours(channel) || !ours(replica)) return refused('not_found')
    return {via: replica.via}
  }
  const readable = (note, via) => ours(note) && !(note.withheld && via === 'relay')

  // A chat of this account that is still there, or one that nothing knows yet.
  function mayChat(chat) {
    if (readMark(view, chat).deleted) return false
    const owner = view.row('chats', chat)?.account ?? view.run(view.chat(chat)?.runs[0])?.account
    return !owner || owner === account
  }

  // The upload and its note or chat, as this device may see them.
  function find(channel, upload) {
    const row = view.row('uploads', upload)
    const door = gate(channel, row?.chat)
    if (door.code) return door
    if (!ours(row)) return refused('not_found')
    if (row.chat) return mayChat(row.chat) ? {row, note: null, via: door.via} : refused('not_found')
    const note = view.row('notes', row.note)
    if (!readable(note, door.via)) return refused('not_found')
    return {row, note, via: door.via}
  }

  const change = (row, x) => ({table: 'uploads', id: row.id, value: {...row, ...x}})
  const dropText = row => ({table: 'texts', id: beforeId(row.id), value: null})

  async function writePiece(file, index, bytes) {
    const dir = join(chunks, file),
      path = join(dir, String(index))
    await mkdir(dir, {recursive: true, mode: 0o700})
    const {version, key} = await keys.current()
    const head = Buffer.alloc(4)
    head.writeUInt32BE(version)
    const handle = await open(path + '.part', 'w', 0o600)
    try {
      await handle.writeFile(Buffer.concat([head, await seal(key, place(file, index, version), bytes)]))
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(path + '.part', path)
    for (const each of [dir, chunks, folder]) await flushFolder(each)
  }

  async function readPiece(file, index) {
    const stored = await readFile(join(chunks, file, String(index)))
    // Shorter than the four bytes of its key version, it is no box.
    if (stored.length < 4) throw new Error('box_refused')
    const version = stored.readUInt32BE(0)
    return Buffer.from(await openBox(await keys.at(version), place(file, index, version), stored.subarray(4)))
  }

  // The bytes of a stored piece that still has the raw it was acknowledged with, else null.
  async function intact(file, index, digest) {
    let bytes
    try {
      bytes = await readPiece(file, index)
    } catch (error) {
      if (error.code === 'ENOENT' || error.message === 'box_refused') return null
      throw error
    }
    return (await raw(bytes)) === digest ? bytes : null
  }
  // got as it is answered: a piece that is damaged or gone is not named, so that it is sent again.
  const named = row =>
    row.state === 'discarded'
      ? row.got
      : Promise.all(
          row.got.map(async (digest, index) =>
            digest !== null && (await intact(row.file, index, digest)) ? digest : null
          )
        )

  // Every piece read back and compared, one at a time. The first piece, or null where the file is not the one that
  // was announced.
  async function whole(row) {
    const hash = createHash('sha256')
    let head = null,
      length = 0
    for (let index = 0; index < row.pieces; index++) {
      const bytes = row.got[index] !== null && (await intact(row.file, index, row.got[index]))
      if (!bytes) return null
      hash.update(bytes)
      length += bytes.length
      head ??= bytes
    }
    return length === row.size && hash.digest('hex') === row.raw ? head : null
  }

  // The files that the universes of this workspace list in their bodies.
  const sealedFiles = () =>
    view
      .rows('universes')
      .filter(ours)
      .flatMap(row => row.body.files ?? [])
  // The clips of this workspace that have a file, of every account: the file has the ID of its clip.
  const clipFiles = () =>
    view.rows('clips').filter(row => row.form === 'clip' && row.workspace === workspace && row.file !== null)
  // Whether a row of any table names that file. A file ID names one folder for good.
  const taken = file => {
    const folded = file.toLowerCase()
    return [
      ...view.rows('media').map(row => row.id),
      ...view.rows('uploads').map(row => row.file),
      ...sealedFiles().map(each => each.id),
      ...clipFiles().map(row => row.id)
    ].some(id => id.toLowerCase() === folded)
  }
  async function writeMark(file) {
    const dir = join(chunks, file)
    await mkdir(dir, {recursive: true, mode: 0o700})
    const handle = await open(join(dir, mark), 'w', 0o600)
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    for (const each of [dir, chunks, folder]) await flushFolder(each)
  }

  // The text that an anchor counts in from here on.
  const keepText = (upload, {text}) => {
    const bytes = Buffer.from(text)
    return {
      table: 'texts',
      id: beforeId(upload),
      value: {id: beforeId(upload), author, text, bytes: bytes.length, sha: sha(bytes)}
    }
  }

  // A reserved upload gets its file.
  function fill(stored, note, want) {
    if (!['file', 'note', 'block'].every(name => (stored[name] ?? null) === want[name]))
      return {value: refused('key_reused')}
    const deleted = note.status === 'deleted' || stored.reason === 'note_deleted'
    const {name, mime, size, raw: digest, pieces} = want
    const row = {
      ...stored,
      name,
      mime,
      size,
      raw: digest,
      pieces,
      sound: want.sound ?? stored.sound,
      duration: want.duration ?? stored.duration,
      got: Array(pieces).fill(null),
      state: deleted ? 'paused' : 'open',
      reason: deleted ? 'note_deleted' : null
    }
    return {
      value: {ok: true, state: row.state, got: row.got},
      changes: [
        {table: 'uploads', id: row.id, value: row},
        ...(row.anchor === null || deleted ? [] : [keepText(row.id, note.body)])
      ]
    }
  }

  const listeners = new Set()
  // The file is joined, whatever a listener does.
  const tell = finished => {
    for (const listener of listeners) {
      try {
        Promise.resolve(listener({...finished})).catch(() => {})
      } catch {}
    }
  }
  // The pieces of a finished file never change, so their names are worked out once.
  const names = new Map()

  const answer = edit => ({ok: true, revision: edit.revision, n: edit.n})

  // n goes on from the newest edit of this workspace, and after a restore from where the old line ended.
  const nextN = () =>
    view
      .rows('edits')
      .filter(ours)
      .reduce((top, row) => Math.max(top, row.n), view.setting('restored')?.ancestry?.at(-1)?.until ?? 0) + 1

  // The one append that makes a whole file a file of its chat. No note changes and no replica hears of it.
  function hold(row, head) {
    const heard = readableHead(row.mime, head, row.size)
    const [kind, type] = heard ? fileType(row.mime, head.subarray(0, 24)) : ['file', 'application/octet-stream']
    const media = {
      kind: 'media',
      id: row.file,
      revision: 1,
      title: row.name,
      account,
      workspace,
      author: member ? {kind: 'member', id: account, label: 'none'} : author,
      draftedBy: null,
      withheld: false,
      restrictedTo: 'none',
      draftOf: 'none',
      ownerOfChat: 'none',
      universe: 'none',
      status: 'known',
      operation: null,
      digest: null,
      body: {
        type,
        transcript: null,
        sha: row.raw,
        name: row.name,
        kind,
        size: row.size,
        raw: row.raw,
        pieces: row.pieces,
        chat: row.chat,
        note: 'none',
        anchor: null,
        sound: null,
        duration: null,
        was: null
      }
    }
    return {
      value: {ok: true, file: row.file, workspace},
      changes: [{table: 'media', id: row.file, value: media}, change(row, {state: 'done', reason: null})]
    }
  }

  // The one append that joins a whole file to its note.
  function attach(channel, upload, head, joins) {
    const found = find(channel, upload)
    if (found.code) return {value: found}
    const {row, note} = found
    if (row.state === 'done')
      return {value: row.chat ? {ok: true, file: row.file, workspace} : answer(view.row('edits', receiptId(upload)))}
    if (row.state !== 'open') return {value: refused('invalid_input')}
    if (row.chat) return head ? hold(row, head) : {value: refused('invalid_input')}
    if (note.status === 'deleted')
      return {changes: [change(row, {state: 'paused', reason: 'note_deleted'})], value: refused('invalid_input')}
    if (!head) return {value: refused('invalid_input')}
    // A device may have chosen this ID for an edit of its own.
    if (view.row('edits', receiptId(upload))) return {value: refused('key_reused')}
    // The owner chose to keep a file whose head is not that of its mime as a plain one.
    const plain = row.reason === 'unreadable_media'
    if (!plain && !readableHead(row.mime, head, row.size))
      return {changes: [change(row, {state: 'paused', reason: 'unreadable_media'})], value: refused('invalid_input')}
    const [kind, type] = plain ? ['file', 'application/octet-stream'] : fileType(row.mime, head.subarray(0, 24))
    // Only sound and video have something to hear: a file of any other kind is no recording, whatever its row says.
    const heard = kind === 'audio' || kind === 'video'
    const sound = heard ? (row.sound ?? null) : null,
      duration = heard ? (row.duration ?? null) : null,
      block = row.block ?? null
    const before = view.text(beforeId(upload))?.text
    const anchor =
      row.anchor === null || typeof before !== 'string'
        ? null
        : (moveNoteAnchor(row.anchor, before, note.body.text) ?? null)
    const media = {
      kind: 'media',
      id: row.file,
      revision: 1,
      title: row.name,
      account,
      workspace,
      author: member ? {kind: 'member', id: account, label: 'none'} : author,
      draftedBy: null,
      withheld: note.withheld,
      restrictedTo: note.restrictedTo,
      draftOf: 'none',
      ownerOfChat: 'none',
      universe: 'none',
      status: 'known',
      operation: null,
      digest: null,
      body: {
        type,
        transcript: null,
        sha: row.raw,
        name: row.name,
        kind,
        size: row.size,
        raw: row.raw,
        pieces: row.pieces,
        note: row.note,
        anchor,
        sound,
        duration,
        was: null,
        ...(block === null ? {} : {block}),
        // Queued in this same append, so that no end of the process loses the job (Contract 5.12).
        ...(sound === null
          ? {}
          : {
              speech: {
                source: 'engine',
                engine: null,
                language: null,
                key: null,
                state: sound ? 'queued' : 'none',
                segments: [],
                sha: null,
                proposal: null
              }
            })
      }
    }
    const at = clock.now()
    const edit = {
      id: receiptId(upload),
      n: nextN(),
      workspace,
      account,
      device: channel.device,
      kind: 'media',
      item: row.file,
      base: null,
      digest: sha(Buffer.from(canonical(['upload', upload, row.file, row.note, row.raw]))),
      outcome: 'applied',
      revision: 1,
      held: null,
      at
    }
    const joined = {
      ...note,
      revision: note.revision + 1,
      body: {...note.body, files: [...(note.body.files ?? []), row.file], updatedAt: new Date(at).toISOString()}
    }
    joins({file: row.file, note: row.note, account})
    return {
      value: answer(edit),
      changes: [
        {table: 'media', id: row.file, value: media},
        {table: 'notes', id: note.id, value: joined},
        {table: 'edits', id: edit.id, value: edit},
        change(row, {state: 'done', reason: null}),
        dropText(row)
      ]
    }
  }

  return Object.freeze({
    async begin(channel, request) {
      const want = given(request)
      if (!want) return refused('invalid_input')
      return alone(want.upload, async () => {
        const answered = await write(() => {
          const door = gate(channel, want.chat)
          if (door.code) return {value: door}
          const stored = view.row('uploads', want.upload)
          if (want.chat) {
            if (!mayChat(want.chat)) return {value: refused('not_found')}
            if (stored) {
              const same = ours(stored) && sameBegin(stored, want)
              return {value: same ? {ok: true, state: stored.state, got: stored.got} : refused('key_reused')}
            }
            if (taken(want.file)) return {value: refused('key_reused')}
            const {upload, ...fields} = want
            const got = Array(want.pieces).fill(null)
            const row = {id: upload, workspace, account, device: channel.device, ...fields, got, state: 'open'}
            return {
              changes: [{table: 'uploads', id: upload, value: {...row, reason: null}}],
              value: {ok: true, state: 'open', got}
            }
          }
          if (stored) {
            if (stored.chat) return {value: refused('key_reused')}
            if (!ours(stored) || !readable(view.row('notes', stored.note), door.via))
              return {value: refused('not_found')}
            if (stored.state === 'reserved' && want.size !== null)
              return fill(stored, view.row('notes', stored.note), want)
            return {
              value: sameBegin(stored, want) ? {ok: true, state: stored.state, got: stored.got} : refused('key_reused')
            }
          }
          const note = view.row('notes', want.note)
          if (!readable(note, door.via)) return {value: refused('not_found')}
          // A file ID names one upload and one media row for good: its folder is its own.
          if (taken(want.file)) return {value: refused('key_reused')}
          const {upload, ...fields} = want
          const deleted = note.status === 'deleted',
            reserved = want.size === null
          const row = {
            id: upload,
            workspace,
            account,
            device: channel.device,
            ...fields,
            got: Array(want.pieces ?? 0).fill(null),
            state: reserved ? 'reserved' : deleted ? 'paused' : 'open',
            reason: deleted ? 'note_deleted' : null
          }
          const changes = [{table: 'uploads', id: upload, value: row}]
          // The anchor of a reserved upload moves with each new text (submit does it), so it needs no earlier one.
          if (want.anchor !== null && !deleted && !reserved) changes.push(keepText(upload, note.body))
          return {changes, value: {ok: true, state: row.state, got: row.got}}
        })
        return answered.ok ? {...answered, got: await named({...view.row('uploads', want.upload)})} : answered
      })
    },

    async piece(channel, {upload, index, bytes} = {}) {
      if (!plainId(upload) || !ArrayBuffer.isView(bytes)) return refused('invalid_input')
      const copy = Buffer.from(bytes)
      return alone(upload, async () => {
        const {row, code} = find(channel, upload)
        if (code) return refused(code)
        // got is answered as the row has it. status and begin read the pieces back, and finish reads every one.
        if (!Number.isInteger(index) || index < 0 || index >= row.pieces) return refused('invalid_input')
        // Only the last piece is shorter. What the whole adds up to is judged at finish.
        if (index < row.pieces - 1 ? copy.length !== chunkSize : !copy.length || copy.length > chunkSize)
          return refused('invalid_input')
        const digest = await raw(copy)
        if (row.state === 'discarded') return refused('invalid_input')
        if (row.got[index] !== null) {
          if (row.got[index] !== digest) return refused('key_reused')
          if (!(await intact(row.file, index, digest))) await writePiece(row.file, index, copy)
          return {ok: true, got: row.got}
        }
        if (row.state !== 'open') return refused('invalid_input')
        await writePiece(row.file, index, copy)
        const answered = await write(() => {
          const now = find(channel, upload)
          if (now.code) return {value: now}
          if (now.row.state !== 'open') return {value: refused('invalid_input')}
          const got = now.row.got.with(index, digest)
          return {changes: [change(now.row, {got})], value: {ok: true, got}}
        })
        return answered
      })
    },

    async status(channel, {upload} = {}) {
      const {row, code} = find(channel, upload)
      return code ? refused(code) : {ok: true, state: row.state, reason: row.reason, got: await named(row)}
    },

    async finish(channel, {upload} = {}) {
      return alone(upload, async () => {
        const {row, note, code} = find(channel, upload)
        if (code) return refused(code)
        if (row.state === 'done')
          return row.chat ? {ok: true, file: row.file, workspace} : answer(view.row('edits', receiptId(upload)))
        let head = null
        // A deleted note needs no reading: the upload pauses.
        if (row.state === 'open' && note?.status !== 'deleted') {
          head = await whole(row)
          if (!head) return refused('invalid_input')
        }
        let joined = null
        const answered = await write(() =>
          attach(channel, upload, head, finished => {
            joined = finished
          })
        )
        if (answered.ok && joined) tell(joined)
        return answered
      })
    },

    // 'restore' goes on once the note is back. It does not bring the note back itself: that is an edit.
    async choose(channel, {upload, choice, note: target} = {}) {
      if (!['restore', 'attach', 'discard'].includes(choice)) return refused('invalid_input')
      return alone(upload, async () => {
        const chosen = await write(() => {
          const found = find(channel, upload)
          if (found.code) return {value: found}
          const {row} = found
          if (row.state === 'done') return {value: refused('invalid_input')}
          if (choice === 'discard')
            return {
              changes: [change(row, {state: 'discarded', reason: null}), dropText(row)],
              value: {ok: true, state: 'discarded', file: row.file}
            }
          if (row.state === 'discarded' || row.chat) return {value: refused('invalid_input')}
          const id = choice === 'attach' ? target : row.note
          const note = typeof id === 'string' ? view.row('notes', id) : null
          if (!readable(note, found.via)) return {value: refused('not_found')}
          if (note.status === 'deleted') return {value: refused('invalid_input')}
          const moved = id !== row.note
          const state = row.state === 'reserved' ? 'reserved' : 'open'
          // 'attach' with the same note takes an unreadable file as a plain one.
          const reason = choice === 'attach' && !moved && row.reason === 'unreadable_media' ? 'unreadable_media' : null
          const changes = [change(row, {note: id, state, reason, ...(moved ? {anchor: null} : {})})]
          // The anchor counted in the text of the first note, so it does not go to another.
          if (moved) changes.push(dropText(row))
          // A reservation that got its file while the note was deleted has no text for its anchor yet.
          else if (state === 'open' && row.anchor !== null && !view.text(beforeId(upload)))
            changes.push(keepText(upload, note.body))
          return {changes, value: {ok: true, state}}
        })
        if (chosen.state !== 'discarded') return chosen
        // The row says discarded first, so a removal that was cut off is done again by the same choice.
        await rm(join(chunks, chosen.file), {recursive: true, force: true})
        return {ok: true, state: 'discarded'}
      })
    },

    // The pieces of the files of deleted chats go. Said again after a cut, it finishes what was left.
    async forget() {
      const gone = [
        ...view
          .rows('media')
          .filter(row => ours(row) && row.body.chat && row.status === 'deleted')
          .map(row => row.id),
        ...view
          .rows('uploads')
          .filter(row => ours(row) && row.chat && row.state === 'discarded')
          .map(row => row.file)
      ]
      for (const file of gone) await rm(join(chunks, file), {recursive: true, force: true})
    },

    onFinish(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    // The pieces of a file of a row of clips, sealed and flushed before the row is written. No row of uploads.
    async put({file, name, size, read} = {}) {
      if (!plainId(file) || !plainName(name) || !Number.isSafeInteger(size) || size < 1 || typeof read !== 'function')
        throw coded('invalid_input')
      return alone(file, async () => {
        const dir = join(chunks, file)
        if (taken(file) || (await there(dir))) throw coded('key_reused')
        try {
          await writeMark(file)
          const hash = createHash('sha256')
          let rest = Buffer.alloc(0),
            total = 0,
            index = 0
          for await (const bytes of read()) {
            total += bytes.length
            if (total > size) throw coded('invalid_input')
            hash.update(bytes)
            rest = Buffer.concat([rest, bytes])
            for (; rest.length >= chunkSize; rest = rest.subarray(chunkSize))
              await writePiece(file, index++, rest.subarray(0, chunkSize))
          }
          if (total !== size) throw coded('invalid_input')
          if (rest.length) await writePiece(file, index++, rest)
          return {id: file, name, size, raw: hash.digest('hex'), pieces: index}
        } catch (error) {
          await rm(dir, {recursive: true, force: true})
          throw error
        }
      })
    },

    // The pieces of a file of clips go, the mark last, so that a cut leaves a folder that strays still names.
    async drop(file) {
      if (!plainId(file)) throw coded('invalid_input')
      return alone(file, async () => {
        if (taken(file)) throw coded('file_in_use')
        const dir = join(chunks, file)
        let inside
        try {
          inside = await readdir(dir)
        } catch (error) {
          if (error.code === 'ENOENT') return
          throw error
        }
        for (const name of inside) if (name !== mark) await rm(join(dir, name), {force: true})
        await rm(join(dir, mark), {force: true})
        await rm(dir, {recursive: true, force: true})
        await flushFolder(chunks)
      })
    },

    // The folders of clips that no row of clips names. A folder without the mark is never named.
    async strays() {
      let folders
      try {
        folders = await readdir(chunks)
      } catch (error) {
        if (error.code === 'ENOENT') return []
        throw error
      }
      const named = new Set(clipFiles().map(row => row.id))
      const left = []
      for (const file of folders) {
        const marked = await there(join(chunks, file, mark))
        // One that an import brought has its pieces and no mark yet.
        if (named.has(file)) {
          if (!marked) await writeMark(file)
        } else if (marked) left.push(file)
      }
      return left
    },

    // For a backup or a move, in the form of writeBundle: a file of an upload that may still go on, of a media row,
    // one that a universe lists, or the file of a clip.
    async pieces(file) {
      const sending = view
        .rows('uploads')
        .find(row => row.file === file && ours(row) && ['open', 'paused'].includes(row.state))
      const read = index => readPiece(file, index)
      if (sending)
        return {file, size: sending.size, raw: sending.raw, pieces: sending.pieces, got: await named(sending), read}
      const media = view.row('media', file)
      const stored = ours(media)
        ? media.body
        : (sealedFiles().find(each => each.id === file) ?? clipFiles().find(row => row.id === file)?.file)
      if (!stored) return null
      const {size, raw: digest, pieces} = stored
      const key = file + ':' + digest
      if (!names.has(key)) {
        const got = []
        for (let index = 0; index < pieces; index++) got.push(await raw(await read(index)))
        names.set(key, got)
      }
      return {file, size, raw: digest, pieces, got: [...names.get(key)], read}
    }
  })
}

// The bytes of a finished file, read whole. null where the file is not there or is not the one of its row.
/** @param {any} uploads @param {string} id @param {AbortSignal} [signal] */
export async function wholeFile(uploads, id, signal) {
  const found = await uploads?.pieces(id)
  if (!found) return null
  const pieces = []
  for (let index = 0; index < found.pieces; index++) {
    if (signal?.aborted) return null
    pieces.push(await found.read(index))
  }
  const bytes = Buffer.concat(pieces)
  return bytes.length === found.size && createHash('sha256').update(bytes).digest('hex') === found.raw ? bytes : null
}
