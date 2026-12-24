// Contract 4F, IMPORT: today's data folder becomes rows and files, goes through a sealed bundle into the store, and
// the notes go back into today's form for the rollback window. It reads the folder it is given and writes none of it.
import {createHash, randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {lstat, mkdir, open, readFile, readdir, rename, rm, rmdir} from 'node:fs/promises'
import {join} from 'node:path'
import {item} from './note-item.js'
import {readBundle, writeBundle} from './workspace-bundle.js'
import {open as openBox, seal} from '../web/workspace-crypto.js'

// A piece of a file (Contract 4G).
const chunkSize = 384 * 1024
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
// The sha of Contract I for a text: of its UTF-8 bytes.
const textSha = text => 'sha256:' + sha(Buffer.from(text))
const uuidForm = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const isId = value => typeof value === 'string' && uuidForm.test(value)
const optional = (value, type) => value === undefined || typeof value === type
// An ID that is the same at every reading, for what has none of its own today.
const derived = (...parts) => {
  const h = sha(JSON.stringify(parts))
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}
const titled = text =>
  (
    String(text ?? '')
      .split(/\r\n?|\n/)
      .map(line => line.replace(/^[\s#>*-]+/, '').trim())
      .find(Boolean) ?? ''
  )
    .slice(0, 80)
    .toWellFormed()

// A missing file, or one that is no plain file, is null.
async function plainFile(path) {
  try {
    return (await lstat(path)).isFile() ? await readFile(path) : null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}
async function names(dir) {
  try {
    return (await readdir(dir)).sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

const cut = (bytes, index) => bytes.subarray(index * chunkSize, (index + 1) * chunkSize)
// One file of a bundle. With a path the pieces are read again when they are asked for, so no file is held in memory.
function bundleFile(file, bytes, path) {
  const pieces = Math.ceil(bytes.length / chunkSize)
  const got = Array.from({length: pieces}, (_, index) => sha(cut(bytes, index)))
  const read = !path
    ? async index => cut(bytes, index)
    : async index => {
        const handle = await open(path, 'r')
        try {
          const piece = Buffer.alloc(Math.min(chunkSize, bytes.length - index * chunkSize))
          await handle.read(piece, 0, piece.length, index * chunkSize)
          return piece
        } finally {
          await handle.close()
        }
      }
  return {file, size: bytes.length, raw: sha(bytes), pieces, got, read}
}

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

const machineFields = [
  'self',
  'target',
  'requestedTarget',
  'host',
  'owner',
  'machine',
  'machineId',
  'selected',
  'currentTarget'
]
// A row of today, whole, with the machine that today calls mac under its own ID.
function renamed(row, machine) {
  let found = false
  const walk = value =>
    Array.isArray(value)
      ? value.map(walk)
      : !isObject(value)
        ? value
        : Object.fromEntries(
            Object.entries(value).map(([name, inner]) => {
              if (inner !== 'mac' || machine === 'mac' || !machineFields.includes(name)) return [name, walk(inner)]
              found = true
              return [name, machine]
            })
          )
  const body = walk(row)
  return found ? {...body, from: 'mac'} : body
}

export async function readToday({dir, machine = 'mac', account = 'owner', workspace = 'none'}) {
  const data = JSON.parse(await readFile(join(dir, 'luma.json'), 'utf8'))
  const rows = [],
    files = [],
    unresolved = [],
    taken = new Set()
  const local = data.cloud?.localWork ?? {}
  const withheld = (list, id) => !!local[list]?.includes(id)
  const accountOf = id => (id === undefined || id === 'owner' ? account : id)
  const accountOfDevice = id =>
    id === undefined || id === 'mac' ? account : accountOf(data.devices?.find(d => d.id === id)?.accountId)
  const author = of => ({kind: of === account ? 'owner' : 'member', id: of, label: 'none'})

  const add = (table, value) =>
    rows.push({table, id: value.id, revision: value.revision ?? 0, text: JSON.stringify(value)})
  const addItem = (table, kind, id, title, of, body, more = {}) =>
    add(table, {
      kind,
      id,
      revision: 1,
      title,
      account: of,
      workspace,
      author: author(of),
      draftedBy: null,
      withheld: false,
      restrictedTo: 'none',
      draftOf: 'none',
      ownerOfChat: 'none',
      universe: 'none',
      status: 'known',
      operation: null,
      digest: null,
      body,
      ...more
    })
  // What cannot be a row is named, and its bytes are the bundle file 'unresolved_<its number>'.
  const name = (table, id, place, code, bytes) => {
    files.push(bundleFile('unresolved_' + unresolved.length, bytes))
    unresolved.push({table, id: typeof id === 'string' ? id : null, place, code})
  }
  const nameRow = (table, id, place, code, row) =>
    name(table, id, place, code, Buffer.from(JSON.stringify(row) ?? 'null'))
  // Today's rows have no table of IDs, so a second one under an ID is named and not written over the first.
  const fresh = (table, id) => {
    const key = JSON.stringify([table, id])
    if (taken.has(key)) return false
    taken.add(key)
    return true
  }

  const attachments = join(dir, 'attachments', 'notes')
  // Every file and transcript of one revision of a note. What cannot be read is told apart, and the rest is kept.
  async function load(revision) {
    const loaded = [],
      broken = []
    for (const file of revision?.attachments ?? []) {
      const path = join(attachments, file.id)
      let bytes = await plainFile(path),
        transcript = null
      if (!bytes) broken.push({id: file.id, code: 'not_found'})
      else if (bytes.length !== file.size || sha(bytes) !== file.fingerprint) {
        broken.push({id: file.id, code: 'invalid_input', bytes})
        bytes = null
      }
      if (file.transcript) {
        const heard = await plainFile(join(attachments, file.transcript.id))
        if (!heard) broken.push({id: file.transcript.id, code: 'not_found'})
        // A mark at the start stays: these are the bytes of the file.
        else
          try {
            transcript = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(heard)
          } catch {
            broken.push({id: file.transcript.id, code: 'invalid_input', bytes: heard})
          }
      }
      loaded.push({file, path, bytes, transcript})
    }
    return {loaded, broken}
  }

  async function note(row, of, place) {
    if (!validNote(row)) return nameRow('notes', row?.id, place, 'invalid_input', row)
    const current = await load(row),
      earlier = await load(row.published)
    const own = current.loaded.map(entry => entry.file.id)
    const added = [...current.loaded, ...earlier.loaded.filter(entry => !own.includes(entry.file.id))]
    if (!fresh('notes', row.id) || added.some(entry => !fresh('media', entry.file.id)))
      return nameRow('notes', row.id, place, 'key_reused', row)
    if (Object.keys(row).some(field => !noteFields.includes(field))) nameRow('notes', row.id, place, 'unsupported', row)
    const hidden = of === account && withheld('noteIds', row.id)
    // Each file that cannot be read stands alone, with its note as the place. Both revisions may name it.
    const told = new Set()
    for (const {id, code, bytes} of [...current.broken, ...earlier.broken]) {
      if (told.has(id)) continue
      told.add(id)
      if (bytes) name('media', id, place, code, bytes)
      else unresolved.push({table: 'media', id, place, code})
    }

    let published = null
    if (row.published) {
      // The earlier copy stands whole. A transcript that the row of media does not hold goes with it.
      const copy = {...row.published}
      if (copy.attachments)
        copy.attachments = copy.attachments.map(file => {
          const {transcript} = earlier.loaded.find(entry => entry.file.id === file.id)
          const now = current.loaded.find(entry => entry.file.id === file.id)
          return transcript === null || (now && now.transcript === transcript)
            ? file
            : {...file, transcript: {...file.transcript, text: transcript}}
        })
      const text = JSON.stringify(copy),
        held = 'text_' + randomBytes(24).toString('base64url')
      add('texts', {id: held, author: author(of), text, bytes: Buffer.byteLength(text), sha: textSha(text)})
      published = {revision: 1, sha: textSha(row.published.text), held}
    }

    for (const {file, path, bytes, transcript} of added) {
      // Without its bytes the row keeps what today's descriptor says and names no piece.
      const entry = bytes ? bundleFile(file.id, bytes, path) : {size: file.size, raw: file.fingerprint, pieces: 0}
      if (bytes) files.push(entry)
      addItem(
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
          was: file
        },
        {withheld: hidden}
      )
    }
    addItem(
      'notes',
      'note',
      row.id,
      null,
      of,
      {
        text: row.text,
        diagrams: [],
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

  const chats = new Map()
  for (const [i, row] of (data.chatRuns ?? []).entries()) {
    const place = 'luma.json/chatRuns/' + i
    if (!isObject(row) || !isId(row.chatId) || !isId(row.turnId)) {
      nameRow('chats', row?.turnId, place, 'invalid_input', row)
      continue
    }
    if (!fresh('chats', row.turnId)) {
      nameRow('chats', row.turnId, place, 'key_reused', row)
      continue
    }
    const of = accountOf(row.account),
      hidden = withheld('chatIds', row.chatId)
    addItem('chats', 'chat', row.turnId, titled(row.text), of, renamed(row, machine), {withheld: hidden})
    const sender = String(row.self)
    chats.set(sha(sender).slice(0, 32) + '-' + sha(JSON.stringify([sender, row.chatId])), {
      chat: row.chatId,
      of,
      hidden
    })
  }

  for (const [table, kind, list, title] of [
    ['schedules', 'schedule', 'scheduleIds', 'name'],
    ['goals', 'goal', 'goalIds', 'brief']
  ])
    for (const [i, row] of (data[table] ?? []).entries()) {
      const place = `luma.json/${table}/${i}`
      if (!isObject(row) || typeof row.id !== 'string' || !row.id) {
        nameRow(table, row?.id, place, 'invalid_input', row)
        continue
      }
      if (!fresh(table, row.id)) {
        nameRow(table, row.id, place, 'key_reused', row)
        continue
      }
      addItem(table, kind, row.id, titled(row[title]), accountOfDevice(row.owner), renamed(row, machine), {
        withheld: withheld(list, row.id)
      })
    }

  const workspaces = join(dir, 'agent-workspaces')
  for (const record of await names(workspaces)) {
    if (!/^[0-9a-f]{32}-[0-9a-f]{64}\.json$/.test(record)) continue
    const bytes = await plainFile(join(workspaces, record))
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
      name('files', null, place, 'invalid_input', bytes)
      continue
    }
    if (!chat) {
      name('files', null, place, 'not_found', bytes)
      continue
    }
    for (const file of list)
      addItem(
        'files',
        'file',
        derived(record, file.name),
        file.name,
        chat.of,
        {chat: chat.chat, name: file.name, text: file.text, sha: textSha(file.text)},
        {withheld: chat.hidden}
      )
  }

  // The local Universe stays sealed: its ciphertext is carried and its key is not read.
  const universe = join(dir, 'local-universe'),
    carried = []
  for (const file of await names(universe)) {
    if (file !== 'graph.json' && !(file.endsWith('.box') && isId(file.slice(0, -4)))) continue
    const path = join(universe, file),
      bytes = await plainFile(path)
    if (!bytes) continue
    const entry = bundleFile(derived('local-universe', file), bytes, path)
    files.push(entry)
    // A later backup proves the ciphertext whole by these: no other row of a host holds them.
    carried.push({id: entry.file, name: file, size: entry.size, raw: entry.raw, pieces: entry.pieces})
  }
  if (carried.length)
    addItem(
      'universes',
      'universe',
      derived('local-universe'),
      'Local Universe',
      account,
      {entries: [], links: [], guidance: null, files: carried},
      {status: 'locked'}
    )

  return {rows, files, unresolved}
}

const defined = object =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null))

// Today's descriptor of a row of media. What the import kept stays as it was, but for an anchor that has moved since.
function descriptor({id, body}) {
  if (!body.was)
    return defined({
      id,
      name: body.name,
      kind: body.kind,
      mime: body.type,
      size: body.size,
      fingerprint: body.raw,
      sound: body.sound,
      duration: body.sound == null ? undefined : body.duration,
      anchor: body.anchor
    })
  const file = {...body.was}
  if ((body.anchor ?? null) !== (file.anchor ?? null)) {
    if (body.anchor == null) delete file.anchor
    else file.anchor = body.anchor
  }
  return file
}

export function writeToday({rows}) {
  const tables = {notes: new Map(), media: new Map(), texts: new Map(), held: new Map()}
  for (const {table, id, text} of rows) tables[table]?.set(id, JSON.parse(text))
  const out = [],
    unresolved = []
  const cannot = (table, id, place, code = 'unsupported') => unresolved.push({table, id, place, code})

  for (const row of tables.notes.values()) {
    if (row.status === 'deleted') continue
    const body = row.body,
      place = 'notes/' + row.id
    const attachments = []
    for (const id of body.files ?? []) {
      const media = tables.media.get(id)
      if (!media) cannot('media', id, place, 'not_found')
      else if (media.status !== 'deleted') attachments.push(descriptor(media))
    }
    let published
    if (body.draft && body.published?.held) {
      const held = tables.texts.get(body.published.held)
      if (held?.text == null) cannot('texts', body.published.held, place, 'not_found')
      else {
        published = JSON.parse(held.text)
        for (const file of published.attachments ?? []) delete file.transcript?.text
      }
    }
    // Today's note has no title, so one that a note was given is named and left out.
    if (row.title) cannot('notes', row.id, place + '/title')
    if (body.diagrams?.length) cannot('notes', row.id, place + '/diagrams')
    out.push({
      id: row.id,
      text: body.text,
      ...defined({createdAt: body.createdAt, updatedAt: body.updatedAt, published}),
      ...(body.draft ? {draft: true} : {}),
      ...(body.pinned ? {pinned: true} : {}),
      ...(attachments.length ? {attachments} : {}),
      // Today a member's notes stand under the member's account.
      ...(row.author?.kind === 'member' ? {account: row.account} : {})
    })
  }
  for (const row of tables.held.values()) if (!row.closed) cannot('held', row.id, 'notes/' + row.item)
  return {rows: out, unresolved}
}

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

const differs = places => Object.assign(Error('import_differs'), {places})
const storeFiles = ['engine.db', 'engine.db-wal', 'engine.db-shm', 'engine.db-open', 'engine.db-journal']

export async function importWorkspace({from, machine, account, workspace, store, folder, key, transport, scratch}) {
  const bundleDir = join(scratch, 'bundle')
  // Only what was not there before is removed after a miss.
  const stood = new Set(
    [
      folder,
      join(folder, 'chunks'),
      ...storeFiles.map(file => join(folder, file)),
      bundleDir,
      bundleDir + '.part'
    ].filter(path => existsSync(path))
  )
  const made = {files: [], folders: []}
  let opened = false
  const place = (file, index) => [account, workspace, 'chunk', file, index, key.version]
  try {
    const source = await readToday({dir: from, machine, account, workspace})
    await mkdir(scratch, {recursive: true, mode: 0o700})
    await writeBundle({
      dir: bundleDir,
      head: {workspace, account, keyVersion: key.version, purpose: 'import'},
      rows: source.rows,
      files: source.files,
      unresolved: source.unresolved,
      key: key.key,
      recipients: [transport.publicKey],
      inventory: {epoch: null, machine, seq: 0}
    })
    const bundle = await readBundle({dir: bundleDir, publicKey: transport.publicKey, privateKey: transport.privateKey})

    await mkdir(folder, {recursive: true, mode: 0o700})
    await store.open()
    opened = true
    await store.fill({log: [], items: bundle.rows().map(({table, id, text}) => ({table, id, text}))})

    const carried = source.files.filter(entry => !entry.file.startsWith('unresolved_'))
    const version = Buffer.alloc(4)
    version.writeUInt32BE(key.version)
    for (const {file, pieces} of carried) {
      const dir = join(folder, 'chunks', file)
      await mkdir(dir, {recursive: true, mode: 0o700})
      made.folders.push(dir)
      for (let index = 0; index < pieces; index++) {
        const path = join(dir, String(index))
        const box = await seal(key.key, place(file, index), bundle.piece(file, index))
        made.files.push(path + '.part', path)
        const handle = await open(path + '.part', 'w', 0o600)
        try {
          await handle.writeFile(Buffer.concat([version, box]))
          await handle.sync()
        } finally {
          await handle.close()
        }
        await rename(path + '.part', path)
      }
      await flushFolder(dir)
    }
    await flushFolder(join(folder, 'chunks'))

    // What the host will find is what counts, so the store is opened again.
    await store.close()
    opened = false
    await store.open()
    opened = true
    const {items} = await store.snapshot()
    const named = ({table, id}) => JSON.stringify([table, id])
    const wanted = new Map(source.rows.map(row => [named(row), row]))
    const misses = []
    for (const row of items) {
      if (wanted.get(named(row))?.text !== row.text) misses.push([row.table, row.id])
      wanted.delete(named(row))
    }
    for (const row of wanted.values()) misses.push([row.table, row.id])
    for (const {file, pieces, got, size, raw} of carried) {
      const whole = createHash('sha256')
      let length = 0
      for (let index = 0; index < pieces; index++) {
        let bytes
        try {
          const sealed = await readFile(join(folder, 'chunks', file, String(index)))
          bytes = await openBox(key.key, place(file, index), sealed.subarray(4))
        } catch {
          bytes = null
        }
        if (!bytes || sha(bytes) !== got[index]) {
          misses.push([file, index])
          continue
        }
        whole.update(bytes)
        length += bytes.length
      }
      if (length !== size || whole.digest('hex') !== raw) misses.push([file, null])
    }
    if (misses.length) throw differs(misses)

    const written = new Map(writeToday({rows: items}).rows.map(note => [note.id, note]))
    for (const {table, id, text} of items) {
      if (table !== 'notes') continue
      const note = written.get(id)
      if (!note || item('notes', note).version !== JSON.parse(text).body.was) misses.push([table, id])
    }
    if (misses.length) throw differs(misses)

    await store.close()
    opened = false
    return {counts: bundle.inventory.counts, unresolved: source.unresolved}
  } catch (error) {
    // The first error is the one that is thrown, and the clean-up runs where the store cannot be closed.
    if (opened)
      try {
        await store.close()
      } catch {}
    for (const path of made.files) await rm(path, {force: true})
    // A folder that holds something else stays.
    const empty = path =>
      rmdir(path).catch(cause => {
        if (!['ENOENT', 'ENOTEMPTY'].includes(cause.code)) throw cause
      })
    for (const path of made.folders) await empty(path)
    for (const file of storeFiles) if (!stood.has(join(folder, file))) await rm(join(folder, file), {force: true})
    if (!stood.has(join(folder, 'chunks'))) await empty(join(folder, 'chunks'))
    if (!stood.has(folder)) await empty(folder)
    for (const path of [bundleDir, bundleDir + '.part'])
      if (!stood.has(path)) await rm(path, {recursive: true, force: true})
    throw error.message === 'bundle_damaged' ? differs([error.place]) : error
  }
}
