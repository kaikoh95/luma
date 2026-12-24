// Contract 5.4, IMPORT and the way back of the notes, the members' notes and their recordings and files (Contract 4F).
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {item} from './note-item.js'
import {
  addItem,
  addRow,
  bundleFile,
  chunkSize,
  derived,
  isId,
  isObject,
  sha,
  textSha,
  unread
} from './workspace-import.js'
import {diagrams, indexBlocks, open, reindex, stored} from '../web/note-blocks.js'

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
// import gives the same one. before is the body that the text is a change of.
function indexed(text, seed, before) {
  let place = 0
  const make = {newId: () => derived('block', ...seed, place++), revision: seed[1] ?? 1}
  const index = before
    ? reindex(open(before.text, before.blocks) ?? indexBlocks(before.text, make), before.text, text, make)
    : indexBlocks(text, make)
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
        ...indexed(row.text, [row.id]),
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

// One row of notes in today's form, from the rows of media and texts by their IDs. needs hears of each file that
// the note names, with its transcript, and cannot of what is not there.
function noteOf(row, media, texts, needs = () => {}, cannot = () => {}) {
  const {body} = row
  const attachments = []
  for (const id of body.files ?? []) {
    const found = media.get(id)
    if (!found) cannot('media', id, 'not_found')
    else if (found.status !== 'deleted') {
      const file = descriptor(found)
      attachments.push(file)
      needs(file, found.body.transcript)
    }
  }
  let published
  if (body.draft && body.published?.held) {
    const held = texts.get(body.published.held)
    if (held?.text == null) cannot('texts', body.published.held, 'not_found')
    else {
      published = JSON.parse(held.text)
      for (const file of published.attachments ?? []) {
        if (!media.has(file.id)) cannot('media', file.id, 'not_found')
        needs(file, file.transcript?.text ?? media.get(file.id)?.body.transcript)
        delete file.transcript?.text
      }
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

// The note that a client of today sees, which is what a way back would write. null for a deleted one. medias and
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

// The notes of a store in today's form, and for write() every row of media and transcript that they name.
function back(all) {
  const tables = {notes: new Map(), media: new Map(), texts: new Map(), held: new Map()}
  for (const {table, id, text} of all) tables[table]?.set(id, JSON.parse(text))
  const rows = [],
    unresolved = [],
    media = new Map(),
    transcripts = new Map()
  const name = (table, id, place, code = 'unsupported') => unresolved.push({table, id, place, code})

  for (const row of tables.notes.values()) {
    if (row.status === 'deleted') continue
    const body = row.body,
      place = 'notes/' + row.id
    // A file of today's form that this note names. heard is the transcript that goes with it.
    const needs = (file, heard) => {
      if (tables.media.has(file.id)) media.set(file.id, {row: tables.media.get(file.id), note: row.id})
      if (file.transcript) transcripts.set(file.transcript.id, {text: heard, note: row.id})
    }
    const note = noteOf(row, tables.media, tables.texts, needs, (table, id, code) => name(table, id, place, code))
    // Today's note has no title, so one that a note was given is named and left out. A drawing is made again from
    // the text, so only what the text does not say is named.
    if (row.title) name('notes', row.id, place + '/title')
    if (body.diagrams?.some(drawn => drawn.title || drawn.nodes || drawn.edges || drawn.lines || drawn.layout))
      name('notes', row.id, place + '/diagrams')
    // Today a member's notes stand under the member's account.
    rows.push({...note, ...(row.author?.kind === 'member' ? {account: row.account} : {})})
  }
  for (const row of tables.held.values()) if (!row.closed) name('held', row.id, 'notes/' + row.item)
  return {rows, unresolved, media, transcripts, texts: tables.texts}
}

// What today's luma.json has beside the notes. A key with no row of texts goes.
function beside(texts, unresolved) {
  const read = id => {
    const row = texts.get(id)
    if (row && row.text == null) unresolved.push({table: 'texts', id, place: 'texts/' + id, code: 'not_found'})
    return row?.text == null ? undefined : JSON.parse(row.text)
  }
  const found = [...texts.keys()].filter(id => id.startsWith(previewsOf) && id !== retired)
  // Today's one list has the newest first. The sort keeps the order of the previews of one note.
  const previews = found.length
    ? found.flatMap(id => read(id) ?? []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    : undefined
  return {notePreviews: previews, retiredNotePreviews: read(retired), sharedNoteIds: read(shared)}
}

export function today({rows}) {
  const {media, transcripts, texts, ...answer} = back(rows)
  return answer
}

// One file of the folder that the way back writes. read(index) gives one piece.
const transcriptFile = (path, bytes) => ({
  path,
  size: bytes.length,
  pieces: Math.ceil(bytes.length / chunkSize),
  read: async index => bytes.subarray(index * chunkSize, (index + 1) * chunkSize)
})

export function write({rows, files = []}) {
  const {rows: notes, unresolved, media, transcripts, texts} = back(rows)
  const given = new Map(files.map(file => [file.file, file]))
  const out = []
  for (const [id, {row, note}] of media) {
    const file = given.get(id)
    // A null in got is a piece that has not arrived: the file is not whole and counts as missing.
    if (file && row.body.pieces && !file.got.includes(null))
      out.push({path: 'attachments/notes/' + id, size: file.size, pieces: file.pieces, read: file.read})
    else unresolved.push({table: 'media', id, place: 'notes/' + note, code: 'not_found'})
  }
  for (const [id, {text, note}] of transcripts) {
    if (text == null) unresolved.push({table: 'media', id, place: 'notes/' + note, code: 'not_found'})
    else out.push(transcriptFile('attachments/notes/' + id, Buffer.from(text)))
  }

  const own = [],
    members = {}
  for (const {account, ...note} of notes)
    if (account === undefined) own.push(note)
    else (members[account] ??= []).push(note)
  // With no member's note left the key goes, so none that was deleted stays.
  const data = {
    notes: own,
    memberNotes: Object.keys(members).length ? members : undefined,
    ...beside(texts, unresolved)
  }
  return {data, files: out, unresolved}
}

// One edit, one new note and one deletion, in the form that the engine writes (Contract 4G).
export function change({rows}) {
  const notes = rows
    .filter(row => row.table === 'notes')
    .map(row => JSON.parse(row.text))
    .filter(row => row.status !== 'deleted')
  if (!notes.length) return {changes: [], edited: null, added: null, removed: null}
  // A note of the owner with no file and no draft, where there is one: no other item hangs on it.
  const plain = notes.filter(row => row.author?.kind !== 'member' && !row.body.files?.length && !row.body.draft)
  const first = plain[0] ?? notes[0]
  const last = [...plain].reverse().find(row => row !== first) ?? notes.find(row => row !== first)
  const at = '2026-12-01T00:00:00.000Z'
  const added = derived('change', ...notes.map(row => row.id))
  const edited = first.body.text + '\nEdited after the import.',
    made = 'Made after the import.'
  const values = [
    {
      ...first,
      revision: first.revision + 1,
      body: {...first.body, text: edited, ...indexed(edited, [first.id, first.revision + 1], first.body), updatedAt: at}
    },
    {
      ...first,
      id: added,
      revision: 1,
      title: null,
      body: {
        text: made,
        ...indexed(made, [added]),
        published: null,
        files: [],
        pinned: false,
        draft: false,
        createdAt: at,
        updatedAt: at
      }
    },
    ...(last
      ? [
          {
            ...last,
            revision: last.revision + 1,
            status: 'deleted',
            body: {text: '', diagrams: [], published: null, files: []}
          }
        ]
      : [])
  ]
  return {
    changes: values.map(value => ({table: 'notes', id: value.id, value})),
    edited: first.id,
    added,
    removed: last?.id ?? null
  }
}
