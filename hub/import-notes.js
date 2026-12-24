// Contract 5.4, IMPORT of the notes, the members' notes and their recordings and files (Contract 4F), and the note in
// the form that the phone and Windows apps read (todayNote, publishedCopy).
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {item} from './note-item.js'
import {addItem, addRow, bundleFile, derived, isId, isObject, sha, textSha, unread} from './workspace-import.js'
import {diagrams, indexBlocks, stored} from '../web/note-blocks.js'

export const name = 'notes'
export const keys = ['notes', 'memberNotes', 'notePreviews', 'retiredNotePreviews', 'sharedNoteIds']
export const folders = ['attachments/notes']

const optional = (value, type) => value === undefined || typeof value === type
const validFile = file =>
  isObject(file) &&
  isId(file.id) &&
  typeof file.name === 'string' &&
  typeof file.kind === 'string' &&
  typeof file.mime === 'string' &&
  Number.isSafeInteger(file.size) &&
  /^[0-9a-f]{64}$/.test(file.fingerprint) &&
  (file.transcript === undefined || (isObject(file.transcript) && isId(file.transcript.id)))
const validRevision = note =>
  isObject(note) &&
  typeof note.text === 'string' &&
  (note.attachments === undefined || (Array.isArray(note.attachments) && note.attachments.every(validFile)))
const validNote = note =>
  validRevision(note) &&
  typeof note.id === 'string' &&
  !!note.id &&
  typeof note.createdAt === 'string' &&
  optional(note.updatedAt, 'string') &&
  optional(note.pinned, 'boolean') &&
  optional(note.draft, 'boolean') &&
  (note.published === undefined || validRevision(note.published))
const noteFields = ['id', 'text', 'createdAt', 'updatedAt', 'pinned', 'draft', 'published', 'attachments']
// The texts that hold what today's luma.json has beside the notes (Contract 5.11, 4).
const previewsOf = 'previews_',
  retired = 'previews_retired',
  shared = 'shared_notes'

// The blocks and drawings that stand beside a text. An ID comes from the note and the place, so that a second
// import gives the same one.
function indexed(text, id) {
  let place = 0
  const index = indexBlocks(text, {newId: () => derived('block', id, place++), revision: 1})
  return {blocks: stored(index), diagrams: diagrams(text, index)}
}

export async function read({dir, data, take, account, workspace}) {
  const rows = [],
    files = [],
    left = unread(),
    to = {workspace, account}
  const taken = {notes: new Set(), media: new Set()}
  const withheld = id => !!data.cloud?.localWork?.noteIds?.includes(id)
  const author = of => ({kind: of === account ? 'owner' : 'member', id: of, label: 'none'})
  const keep = (id, of, text) =>
    addRow(rows, 'texts', {id, author: author(of), text, bytes: Buffer.byteLength(text), sha: textSha(text)})
  // A key of today that is a list. Anything else under it is named and not read.
  const listed = key => {
    const value = data[key]
    if (Array.isArray(value)) return value
    if (value !== undefined) left.nameRow('texts', null, 'luma.json/' + key, 'invalid_input', value)
  }

  // Every file and transcript of one revision of a note. What cannot be read is told apart, and the rest is kept.
  async function load(revision) {
    const loaded = [],
      broken = []
    for (const file of revision?.attachments ?? []) {
      const path = join('attachments', 'notes', file.id)
      let bytes = await take(path),
        transcript = null
      if (!bytes) broken.push({id: file.id, code: 'not_found'})
      else if (bytes.length !== file.size || sha(bytes) !== file.fingerprint) {
        broken.push({id: file.id, code: 'invalid_input', bytes})
        bytes = null
      }
      if (file.transcript) {
        const heard = await take(join('attachments', 'notes', file.transcript.id))
        if (!heard) broken.push({id: file.transcript.id, code: 'not_found'})
        // A mark at the start stays: these are the bytes of the file.
        else
          try {
            transcript = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(heard)
          } catch {
            broken.push({id: file.transcript.id, code: 'invalid_input', bytes: heard})
          }
      }
      loaded.push({file, path: join(dir, path), bytes, transcript})
    }
    return {loaded, broken}
  }

  async function note(row, of, place) {
    if (!validNote(row)) return left.nameRow('notes', row?.id, place, 'invalid_input', row)
    const current = await load(row),
      earlier = await load(row.published)
    const own = current.loaded.map(entry => entry.file.id)
    const added = [...current.loaded, ...earlier.loaded.filter(entry => !own.includes(entry.file.id))]
    // Today's rows have no table of IDs, so a second one under an ID is named and not written over the first.
    const fresh = (table, id) => !taken[table].has(id) && !!taken[table].add(id)
    if (!fresh('notes', row.id) || added.some(entry => !fresh('media', entry.file.id)))
      return left.nameRow('notes', row.id, place, 'key_reused', row)
    if (Object.keys(row).some(field => !noteFields.includes(field)))
      left.nameRow('notes', row.id, place, 'unsupported', row)
    const hidden = of === account && withheld(row.id)
    // Each file that cannot be read stands alone, with its note as the place. Both revisions may name it.
    const told = new Set()
    for (const {id, code, bytes} of [...current.broken, ...earlier.broken]) {
      if (told.has(id)) continue
      told.add(id)
      left.name('media', id, place, code, bytes)
    }

    let published = null
    if (row.published) {
      // The earlier copy stands whole, each transcript with its text, because the row of media can change later.
      const copy = {...row.published}
      if (copy.attachments)
        copy.attachments = copy.attachments.map(file => {
          const {transcript} = earlier.loaded.find(entry => entry.file.id === file.id)
          return transcript === null ? file : {...file, transcript: {...file.transcript, text: transcript}}
        })
      const held = 'text_' + randomBytes(24).toString('base64url')
      keep(held, of, JSON.stringify(copy))
      published = {revision: 1, sha: textSha(row.published.text), held}
    }

    for (const {file, path, bytes, transcript} of added) {
      // Without its bytes the row keeps what today's descriptor says and names no piece.
      const entry = bytes ? bundleFile(file.id, bytes, path) : {size: file.size, raw: file.fingerprint, pieces: 0}
      if (bytes) files.push(entry)
      addItem(
        rows,
        to,
        'media',
        'media',
        file.id,
        file.name,
        of,
        {
          type: file.mime,
          transcript,
          sha: entry.raw,
          name: file.name,
          kind: file.kind,
          size: entry.size,
          raw: entry.raw,
          pieces: entry.pieces,
          note: row.id,
          anchor: file.anchor ?? null,
          sound: file.sound ?? null,
          duration: file.duration ?? null,
          was: file,
          speech:
            transcript === null
              ? null
              : {
                  source: 'import',
                  engine: null,
                  language: null,
                  key: null,
                  state: 'ready',
                  segments: [],
                  sha: textSha(transcript),
                  proposal: null
                }
        },
        {withheld: hidden}
      )
    }
    addItem(
      rows,
      to,
      'notes',
      'note',
      row.id,
      null,
      of,
      {
        text: row.text,
        ...indexed(row.text, row.id),
        published,
        files: own,
        pinned: row.pinned === true,
        draft: row.draft === true,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        was: item('notes', row).version
      },
      {withheld: hidden}
    )
  }

  for (const [i, row] of (data.notes ?? []).entries()) await note(row, account, 'luma.json/notes/' + i)
  for (const [member, list] of Object.entries(data.memberNotes ?? {}))
    for (const [i, row] of list.entries()) await note(row, member, 'luma.json/memberNotes/' + member + '/' + i)

  const previews = new Map()
  for (const [i, row] of (listed('notePreviews') ?? []).entries()) {
    if (!isObject(row) || typeof row.id !== 'string')
      left.nameRow('texts', null, 'luma.json/notePreviews/' + i, 'invalid_input', row)
    else previews.set(row.id, [...(previews.get(row.id) ?? []), row])
  }
  for (const [of, found] of previews) keep(previewsOf + of, account, JSON.stringify(found))
  for (const [key, id] of [
    ['retiredNotePreviews', retired],
    ['sharedNoteIds', shared]
  ]) {
    const value = listed(key)
    if (value) keep(id, account, JSON.stringify(value))
  }

  return {rows, files: [...files, ...left.files], unresolved: left.unresolved}
}

const defined = object =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null))

// Today's descriptor of a row of media. What the import kept stays as it was, but for what has changed since.
function descriptor({id, body}) {
  const file = body.was
    ? {...body.was}
    : defined({
        id,
        kind: body.kind,
        mime: body.type,
        size: body.size,
        fingerprint: body.raw,
        sound: body.sound,
        duration: body.sound == null ? undefined : body.duration
      })
  file.name = body.name
  if ((body.anchor ?? null) !== (file.anchor ?? null)) {
    if (body.anchor == null) delete file.anchor
    else file.anchor = body.anchor
  }
  // Today a transcript is a file of its own that never changes, so a text that was made or changed since gets an ID.
  if (body.transcript != null && (!file.transcript || (body.speech && body.speech.source !== 'import')))
    file.transcript = {
      id: derived('transcript', id, textSha(body.transcript)),
      size: Buffer.byteLength(body.transcript)
    }
  return file
}

const byId = rows => new Map(Array.from(rows ?? [], row => [row.id, row]))

// One row of notes in today's form, from the rows of media and texts by their IDs.
function noteOf(row, media, texts) {
  const {body} = row
  const attachments = []
  for (const id of body.files ?? []) {
    const found = media.get(id)
    if (found && found.status !== 'deleted') attachments.push(descriptor(found))
  }
  let published
  if (body.draft && body.published?.held) {
    const held = texts.get(body.published.held)
    if (held?.text != null) {
      published = JSON.parse(held.text)
      for (const file of published.attachments ?? []) delete file.transcript?.text
    }
  }
  return {
    id: row.id,
    text: body.text,
    ...defined({createdAt: body.createdAt, updatedAt: body.updatedAt, published}),
    ...(body.draft ? {draft: true} : {}),
    ...(body.pinned ? {pinned: true} : {}),
    ...(attachments.length ? {attachments} : {})
  }
}

// The note that a client of today sees. null for a deleted one. medias and
// texts are any rows of those tables that hold what the row names.
export const todayNote = (row, medias, texts) =>
  row.status === 'deleted' ? null : noteOf(row, byId(medias), byId(texts))

// What published.held names: the note of this row as it goes out, each transcript with its text.
export function publishedCopy(row, medias, texts) {
  const media = byId(medias)
  const {published, draft, ...copy} = todayNote(row, media.values(), texts)
  for (const file of copy.attachments ?? []) {
    const heard = media.get(file.id).body.transcript
    if (file.transcript && heard != null) file.transcript = {...file.transcript, text: heard}
  }
  return JSON.stringify(copy)
}
