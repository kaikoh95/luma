// @ts-check
// The file actions of today (op attachment) over the rows of notes and media and the uploads of Contract 4G. A file
// that a client of today sends has no checksum up front, so its chunks are held in a file until the last one, and only
// then does the note, or the file, change. A file that a note loses keeps its row and its pieces.
import {createHash, randomUUID} from 'node:crypto'
import {appendFileSync, readdirSync, rmSync} from 'node:fs'
import {appendFile, open, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {baseId} from './coordinator.js'
import {sha} from './engine-identity.js'
import {todayNote} from './import-notes.js'
import {isThere} from './universe-home.js'
import {item} from './note-item.js'
import {chunkSize, fileType} from './workspace-uploads.js'
import {fitsNoteDocument} from '../web/note-lines.js'
import {canonical} from '../web/workspace-crypto.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const languagePattern = /^[a-zA-Z-]{2,35}$/
const keptFor = 15 * 60 * 1000
const staged = 'note-upload-'

export const noteFileLimits = Object.freeze({chunkSize, anchors: true})

// The one engine of speech: a helper that reads a file.
export const speechEngine = (dir, transcribe) => ({
  id: 'luma.native',
  version: '1',
  local: true,
  available: () => true,
  async run({file, language, signal}) {
    const path = join(dir, 'speech-' + randomUUID())
    try {
      for (let index = 0; index < file.pieces; index++)
        await appendFile(path, await file.read(index), {mode: 0o600, flag: index ? 'a' : 'wx'})
      const heard = await transcribe({path, language}, [], signal)
      if (typeof heard?.text !== 'string') throw Error('speech_failed')
      const text = heard.text.trim()
      return {segments: text ? [{from: 0, to: 0, text}] : [], none: !text}
    } finally {
      await rm(path, {force: true})
    }
  }
})

const fail = (status, message) => Object.assign(Error(message), {status})
/** @type {(value: unknown, status: number, message: string) => asserts value} */
function must(value, status, message) {
  if (!value) throw fail(status, message)
}

const stale = () => fail(409, 'This note changed. Load it again, then repeat.')
const unavailable = () => fail(404, 'This file is not available.')
const noNote = () => fail(404, 'That note no longer exists.')

// The answer of the coordinator or of the uploads, where it is no success.
function refusedBy({code}) {
  if (code === 'coordinator_offline') return fail(503, 'Luma cannot be reached. Try again later.')
  if (code === 'not_found') return unavailable()
  if (code === 'key_reused') return fail(409, 'Choose the file again.')
  return fail(409, 'The file could not be saved. Try again.')
}

// A name of one file, never a path, as today makes it.
function safeName(raw) {
  const name = raw.normalize('NFC')
  must(
    name.trim() && !/[\\/\p{C}]/u.test(name) && name !== '.' && name !== '..' && Buffer.byteLength(name) <= 240,
    400,
    'That file name cannot be used.'
  )
  return (
    name
      .trim()
      .replace(/[:*?"<>|]/g, '_')
      .replace(/^[. ]+|[. ]+$/g, '') || 'attachment'
  )
}

/**
 * @param {{journal: any, workspace: any, uploads: any, view: any, clock: any, newId: (prefix?: string) => string,
 *   transcripts: any, folder: string}} given
 */
export function createNotesFiles({journal, workspace, uploads, view, clock, newId, transcripts, folder}) {
  // What an earlier run left of a file on its way: its client begins again.
  for (const name of readdirSync(folder)) if (name.startsWith(staged)) rmSync(join(folder, name), {force: true})
  // The files that are on their way, by file ID, and the one job of speech that a client of today watches.
  const pending = new Map()
  /** @type {{id: string, self: string, fileId: string, before: any} | null} */
  let job = null

  // ---------------------------------------------------------------- the note as a client of today sees it
  const today = row => todayNote(row, view.rows('media'), view.rows('texts'))
  const project = note => item('notes', note)
  const projected = id => project(today(view.row('notes', id)))

  // The owner's own note. What is held back as local work is seen on this machine alone.
  function noteRow(account, self, id) {
    const row = typeof id === 'string' && id ? view.row('notes', id) : null
    const readable =
      row?.account === account &&
      row.status !== 'deleted' &&
      row.author?.kind !== 'member' &&
      !(self !== baseId && row.withheld !== false)
    return readable ? row : null
  }

  function discard(fileId) {
    const upload = pending.get(fileId)
    if (upload) rmSync(upload.path, {force: true})
    pending.delete(fileId)
  }

  function prune() {
    for (const [id, upload] of pending) {
      const gone = upload.noteId && view.row('notes', upload.noteId)?.status !== 'known'
      if (gone || clock.now() - upload.at > keptFor) discard(id)
    }
  }

  // What every action asks first: whose request this is, and which note and file it speaks of.
  function ask(account, self, data) {
    must(
      !Object.hasOwn(data, 'accountId') && (data.kind === undefined || data.kind === 'notes'),
      403,
      'Files of notes are for the owner.'
    )
    const {fileId, draftId, action} = data
    prune()
    if (draftId !== undefined) {
      must(
        uuid.test(draftId) &&
          data.id === undefined &&
          data.version === undefined &&
          ['write', 'cancel', 'uploadStatus'].includes(action),
        400,
        'Choose a file for a new note.'
      )
      const row = view.row('notes', draftId)
      if (row) {
        const joined = noteRow(account, self, draftId)?.body.files?.includes(fileId)
        must(action === 'uploadStatus' && joined, 409, 'This note is already saved. Open it to add files.')
      }
      must(typeof fileId === 'string' && uuid.test(fileId), 400, 'Choose a valid attachment.')
      const note = row ? today(row) : null
      return {row, note, file: note?.attachments?.find(x => x.id === fileId), fileId}
    }
    let row = noteRow(account, self, data.id)
    let note = row && today(row)
    if (data.published === true) {
      must(['read', 'transcript'].includes(action), 400, 'Only reading works on the published note.')
      if (note?.draft) note = note.published ?? null
    }
    if (!row || !note) throw noNote()
    must(typeof fileId === 'string' && uuid.test(fileId), 400, 'Choose a valid attachment.')
    return {row, note, file: note.attachments?.find(x => x.id === fileId), fileId}
  }

  function heard(asked) {
    const {file} = asked
    if (!file || !['audio', 'video'].includes(file.kind)) throw unavailable()
    return file
  }

  // ---------------------------------------------------------------- writes
  // One change of a note by this client. It answers the row as it stands after it.
  async function edit(account, self, row, op, fields, withheld) {
    const answer = await workspace.submitLocal({
      account,
      device: self,
      operation: newId('op_'),
      kind: 'note',
      id: row.id ?? row,
      base: row.revision ?? null,
      change: {op, fields},
      on: op === 'create' ? null : {draft: row.body.draft ?? null},
      withheld
    })
    if (!answer.ok) throw refusedBy(answer)
    if (answer.outcome === 'held') throw stale()
    return view.row('notes', row.id ?? row)
  }

  async function hold(account, noteId, withheld) {
    if (withheld) await workspace.withhold({account, held: [noteId]})
  }

  // No edit of Contract 4G names the files of a note, so this is a save like one of the engine: recorded keeps the
  // text before it and tells the replicas.
  async function detach(row, fileId) {
    const operation = newId('op_')
    const digest = sha(Buffer.from(canonical(['detach', row.id, row.revision, fileId])))
    const done = await journal.transact(
      now => {
        const standing = now.row('notes', row.id)
        if (standing?.revision !== row.revision) return {changes: [], value: false}
        const next = {
          ...standing,
          revision: standing.revision + 1,
          operation,
          digest,
          body: {
            ...standing.body,
            files: standing.body.files.filter(id => id !== fileId),
            updatedAt: new Date(clock.now()).toISOString()
          }
        }
        const products = {change: () => ({ok: true, changes: [{table: 'notes', id: row.id, value: next}]})}
        const {changes} = workspace.recorded(products).change(now, {command: {operation, digest}})
        return {changes, value: true, flush: true}
      },
      {lane: 'owner', flush: true}
    )
    if (!done) throw stale()
  }

  const there = universe => universe === 'none' || (typeof universe === 'string' && isThere(view, universe))

  function start(account, self, row, data) {
    const {fileId, draftId, draft, version, mime = '', size, anchor, recording} = data
    const taken = view.row('media', fileId) || view.rows('uploads').some(upload => upload.file === fileId)
    must(!taken, 409, 'Choose the file again.')
    must(
      anchor === undefined || (Number.isSafeInteger(anchor) && anchor >= 0 && anchor <= (row?.body.text.length ?? 0)),
      400,
      'That place is not in the note.'
    )
    must(
      typeof data.name === 'string' &&
        data.name.length <= 240 &&
        data.name.isWellFormed() &&
        typeof mime === 'string' &&
        mime.length <= 256,
      400,
      'That file name cannot be used.'
    )
    const name = safeName(data.name)
    must(Number.isSafeInteger(size) && size > 0, 413, 'Choose a non-empty file.')
    const upload = {
      self,
      noteId: row?.id,
      draftId,
      universe: draftId === undefined ? undefined : data.universe,
      draft,
      version,
      name,
      mime,
      size,
      anchor,
      recording,
      path: join(folder, staged + randomUUID()),
      offset: 0,
      at: clock.now()
    }
    pending.set(fileId, upload)
    return upload
  }

  // The whole file is here: the note first, where one has to change, then the file through the uploads.
  async function addToNote(account, fileId, upload, withheld) {
    const handle = await open(upload.path, 'r')
    try {
      return await joined(account, fileId, upload, withheld, async index => {
        const bytes = Buffer.alloc(Math.min(chunkSize, upload.size - index * chunkSize))
        const {bytesRead} = await handle.read(bytes, 0, bytes.length, index * chunkSize)
        must(bytesRead === bytes.length, 409, 'Choose the file again.')
        return bytes
      })
    } finally {
      await handle.close()
    }
  }

  async function joined(account, fileId, upload, withheld, pieceAt) {
    const pieces = Math.ceil(upload.size / chunkSize)
    const hash = createHash('sha256')
    let head = Buffer.alloc(0)
    for (let index = 0; index < pieces; index++) {
      const bytes = await pieceAt(index)
      if (!index) head = bytes.subarray(0, 24)
      hash.update(bytes)
    }
    const [kind] = fileType(upload.mime, head)
    /** @type {boolean | null} */
    let sound = null
    /** @type {number | null} */
    let duration = null
    let words = ''
    if (upload.recording) {
      ;({sound, duration} = upload.recording)
      words = upload.recording.text ?? ''
      must(
        ['audio', 'video'].includes(kind) &&
          typeof sound === 'boolean' &&
          typeof duration === 'number' &&
          Number.isSafeInteger(duration) &&
          duration >= 0 &&
          duration <= 86_400,
        400,
        'Those recording details cannot be used.'
      )
      checkWords(words)
    }
    let row = upload.noteId ? view.row('notes', upload.noteId) : null
    if (!row) {
      // One that was deleted while the file was on its way is left out: the file is never lost over it.
      const universe = upload.universe !== undefined && there(upload.universe) ? {universe: upload.universe} : {}
      const fields = {text: '', ...(upload.draft && {draft: true}), ...universe}
      row = await edit(account, upload.self, upload.draftId, 'create', fields, withheld)
    } else if (upload.draft === true && !row.body.draft) {
      // Before the file changes, so that the published copy has the files of before.
      row = await edit(account, upload.self, row, 'edit', {draft: true}, withheld)
    }
    await hold(account, row.id, withheld)
    const channel = {device: upload.self, account, workspace: row.workspace, local: true}
    const sent = {upload: fileId}
    const answered = answer => {
      if (!answer.ok) throw refusedBy(answer)
      return answer
    }
    answered(
      await uploads.begin(channel, {
        ...sent,
        file: fileId,
        note: row.id,
        name: upload.name,
        mime: upload.mime,
        size: upload.size,
        raw: hash.digest('hex'),
        pieces,
        anchor: upload.anchor ?? null,
        sound,
        duration
      })
    )
    for (let index = 0; index < pieces; index++)
      answered(await uploads.piece(channel, {...sent, index, bytes: await pieceAt(index)}))
    const finished = await uploads.finish(channel, sent)
    if (!finished.ok) {
      // Today takes a sound or video file whatever its head says, so it is kept as a plain file.
      const status = await uploads.status(channel, sent)
      if (status.reason !== 'unreadable_media') throw refusedBy(finished)
      answered(await uploads.choose(channel, {...sent, choice: 'attach', note: row.id}))
      answered(await uploads.finish(channel, sent))
    }
    // The words that the page heard are the transcript, as today. What an engine hears later stands beside them.
    // Where an engine was quicker, they are held beside its words and the file is saved all the same.
    if (words.trim() && view.row('media', fileId).body.speech)
      await say(account, upload.self, view.row('media', fileId), words)
    return row.id
  }

  function checkWords(text) {
    must(
      typeof text === 'string' && text.isWellFormed() && !text.includes('\0') && fitsNoteDocument(text),
      413,
      'This transcript is over 8 MB. Shorten it.'
    )
  }

  async function say(account, self, media, text) {
    const answer = await workspace.submitLocal({
      account,
      device: self,
      operation: newId('op_'),
      kind: 'media',
      id: media.id,
      base: media.revision,
      change: {op: 'edit', fields: {transcript: text}},
      on: {transcript: media.body.transcript ?? null}
    })
    if (!answer.ok) throw refusedBy(answer)
    return answer.outcome
  }

  async function write(account, self, data, {withheld = false} = {}) {
    const {row, note, fileId} = ask(account, self, data)
    const {version, offset, bytes, draft} = data
    must(draft === undefined || typeof draft === 'boolean', 400, 'Choose a valid note revision.')
    let upload = pending.get(fileId)
    if (upload && (upload.self !== self || upload.noteId !== row?.id || upload.draftId !== data.draftId))
      throw unavailable()
    if (note && version !== project(note).version) throw stale()
    const length = typeof bytes === 'string' ? bytes.length : 0
    must(length > 0 && length <= (chunkSize * 4) / 3, 400, 'That part of the file is not valid.')
    const chunk = Buffer.from(bytes, 'base64url')
    must(chunk.toString('base64url') === bytes, 400, 'That part of the file is not valid.')
    must(offset === (upload?.offset ?? 0), 409, 'The file is out of step. Ask how far it got.')
    if (upload) {
      must(data.anchor === undefined || data.anchor === upload.anchor, 409, 'The place of the file changed.')
      if (!(draft === undefined || draft === upload.draft)) throw stale()
    }
    // Refused before anything of the file is held, so that the same piece can be sent again without it.
    if (!upload && data.draftId !== undefined && data.universe !== undefined && !there(data.universe))
      throw Object.assign(fail(400, 'That Universe is not there.'), {code: 'invalid_input'})
    upload ??= start(account, self, row, data)
    try {
      if (upload.version !== version) throw stale()
      must(offset + chunk.length <= upload.size, 400, 'The file is longer than it was said to be.')
      appendFileSync(upload.path, chunk, {mode: 0o600, flag: upload.offset ? 'a' : 'wx'})
      upload.offset += chunk.length
      upload.at = clock.now()
      if (upload.offset < upload.size) return {fileId, offset: upload.offset}
      pending.delete(fileId)
      const id = await addToNote(account, fileId, upload, withheld)
      rmSync(upload.path, {force: true})
      return {fileId, offset: upload.offset, saved: projected(id)}
    } catch (error) {
      pending.delete(fileId)
      rmSync(upload.path, {force: true})
      must(error.code !== 'ENOSPC', 507, 'The disk of this computer is full. Free some space and try again.')
      throw error
    }
  }

  async function uploadStatus(account, self, data) {
    const {row, note, file, fileId} = ask(account, self, data)
    if (file && row && note) return {fileId, offset: file.size, saved: project(note)}
    const upload = pending.get(fileId)
    if (upload && (upload.self !== self || upload.noteId !== row?.id || upload.draftId !== data.draftId))
      throw unavailable()
    if (upload && upload.version !== data.version) discard(fileId)
    return {fileId, offset: pending.get(fileId)?.offset ?? 0}
  }

  async function cancel(account, self, data) {
    const {row, fileId} = ask(account, self, data)
    const upload = pending.get(fileId)
    if (upload && (upload.self !== self || upload.noteId !== row?.id || upload.draftId !== data.draftId))
      throw unavailable()
    discard(fileId)
    return {ok: true}
  }

  async function remove(account, self, data, {withheld = false} = {}) {
    const asked = ask(account, self, data)
    const {note, file, fileId} = asked
    let row = asked.row
    must(data.draft === undefined || typeof data.draft === 'boolean', 400, 'Choose a valid note revision.')
    if (!row || !note) throw noNote()
    if (data.version !== project(note).version) throw stale()
    if (!file) throw unavailable()
    if (data.draft === true && !row.body.draft) row = await edit(account, self, row, 'edit', {draft: true}, withheld)
    await detach(row, fileId)
    await hold(account, row.id, withheld)
    return {saved: projected(row.id)}
  }

  async function read(account, self, data) {
    const {file} = ask(account, self, data)
    if (!file) throw unavailable()
    const found = await uploads.pieces(file.id)
    if (!found) throw unavailable()
    const {offset} = data
    must(Number.isSafeInteger(offset) && offset >= 0 && offset < found.size, 400, 'That place is not in the file.')
    const first = Math.floor(offset / chunkSize)
    const parts = []
    for (let index = first; index < Math.min(first + 2, found.pieces); index++) parts.push(await found.read(index))
    const from = offset - first * chunkSize
    const bytes = Buffer.concat(parts).subarray(from, from + chunkSize)
    return {id: file.id, offset, bytes: bytes.toString('base64url')}
  }

  async function transcript(account, self, data) {
    const file = heard(ask(account, self, data))
    if (!file.transcript || file.transcript.id !== data.revision) throw stale()
    // The published copy holds its words. The row of media speaks for the note as it stands.
    const text = data.published === true ? publishedWords(data.id, file.id) : undefined
    return {text: text ?? view.row('media', file.id).body.transcript}
  }

  // today() leaves the words out of each transcript, so they are read from the held copy itself.
  function publishedWords(noteId, fileId) {
    const {draft, published} = view.row('notes', noteId).body
    const held = draft && published?.held ? view.text(published.held) : null
    return held ? JSON.parse(held.text).attachments?.find(x => x.id === fileId)?.transcript?.text : undefined
  }

  async function saveTranscript(account, self, data, {withheld = false} = {}) {
    const asked = ask(account, self, data)
    const file = heard(asked)
    const {note} = asked
    let row = asked.row
    if (!row || !note) throw noNote()
    // A job that this client asked for wrote the words itself. The version that it had then still counts.
    const asking = job && job.self === self && job.fileId === file.id ? job : null
    const before = asking
      ? project({
          ...note,
          attachments: note.attachments?.map(x => (x.id === file.id ? {...x, transcript: asking.before} : x))
        }).version
      : null
    if (!(data.draft === true && (data.version === project(note).version || data.version === before))) throw stale()
    checkWords(data.text)
    const text = data.text.trim() ? data.text : ''
    if (!row.body.draft) row = await edit(account, self, row, 'edit', {draft: true}, withheld)
    if ((await say(account, self, view.row('media', file.id), text)) === 'held') throw stale()
    await hold(account, row.id, withheld)
    return {saved: projected(row.id)}
  }

  const finished = async fileId => !['queued', 'running'].includes((await transcripts.state(fileId)).state)

  async function transcribe(account, self, data) {
    const file = heard(ask(account, self, data))
    must(transcripts.available() && file.sound !== false, 409, 'This recording cannot be transcribed here.')
    must(!job || (await finished(job.fileId)), 409, 'Another transcription is still running.')
    must(typeof data.language === 'string' && languagePattern.test(data.language), 400, 'Choose a language.')
    const next = {id: newId('speech_'), self, fileId: file.id, before: file.transcript}
    const answer = await transcripts.request(file.id, {language: data.language})
    if (!answer.ok) throw refusedBy(answer)
    job = next
    return {jobId: next.id}
  }

  function watched(account, self, data) {
    const file = heard(ask(account, self, data))
    must(
      job && job.self === self && job.fileId === file.id && job.id === data.jobId,
      404,
      'This transcription expired.'
    )
    return file
  }

  async function speechStatus(account, self, data) {
    const file = watched(account, self, data)
    const now = await transcripts.state(file.id)
    if (now.state === 'queued' || now.state === 'running') return {done: false}
    const text = now.state === 'ready' ? (now.proposal?.text ?? now.transcript) : null
    if (typeof text === 'string') return {done: true, text}
    return {done: true, error: 'No words came from this recording. It is kept, and you can try again.'}
  }

  async function cancelSpeech(account, self, data) {
    const file = watched(account, self, data)
    await transcripts.cancel(file.id)
    job = null
    return {done: false}
  }

  return Object.freeze({
    read,
    write,
    remove,
    uploadStatus,
    cancel,
    transcript,
    saveTranscript,
    transcribe,
    speechStatus,
    cancelSpeech
  })
}
