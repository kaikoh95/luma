// @ts-check
// Today's requests are answered from the copy of the device, so that today's editor works offline. A label says
// Saved only when the coordinator has answered and nothing younger waits.
import {noteRows, noteSearch, noteTags} from './note-lines.js'
import {noteName} from './references.js'
import {otherName, sendable} from './universe-now.js'
import {onlyMoved} from './workspace-replica.js'

// The sentences of today's organizer for the same refusals.
const say = {
  missing: 'This note is no longer available.',
  version: 'The note changed. Refresh and review the latest task.',
  changed: 'This item changed on another device. Refresh and check it before continuing.',
  saved: 'This item changed on another device. Check the saved copy before continuing.',
  noTask: 'Choose a checklist item outside a code block.',
  checked: 'This task is already in that state. Refresh your notes.',
  pinned: 'This pin is already in that state. Refresh your notes.'
}
const reasons = {
  invalid_input: 'This change is too large or is not in a form that a note can hold, so it was not accepted.',
  not_found: 'The note that this change was made on is no longer there, so it was not accepted.',
  key_reused: 'Another change was already sent in place of this one, so it was not accepted.'
}

const fail = (status, message) => Object.assign(Error(message), {status})
const defined = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))

// The whole row, as the on of a delete and of a resolve holds it.
function wholeOf(row) {
  const {createdAt, updatedAt, was, ...body} = row.body ?? {}
  return {status: row.status, title: row.title ?? null, ...body}
}

const isMedia = (copy, id) => copy.rows.some(record => record.table === 'media' && record.id === id)
const noteOf = (copy, id) => copy.rows.find(record => record.table === 'notes' && record.id === id)
// The note and its files: what is waiting or held for any of them concerns the note.
function itemsOf(copy, id) {
  const files = copy.rows.filter(record => record.table === 'media' && record.row.body?.note === id)
  return new Set([id, ...files.map(record => record.id), ...(noteOf(copy, id)?.row.body?.files ?? [])])
}

// A file as a client of today sees it. The transcript is named by the revision of its row.
function fileOf({row, revision}) {
  const {body} = row
  const file = body.was
    ? {...body.was}
    : defined({
        id: row.id,
        kind: body.kind,
        mime: body.type,
        size: body.size,
        fingerprint: body.raw,
        sound: body.sound ?? undefined,
        duration: body.sound == null ? undefined : body.duration
      })
  file.name = body.name
  if (body.anchor == null) delete file.anchor
  else file.anchor = body.anchor
  if (body.transcript == null) delete file.transcript
  else file.transcript = 't:' + revision
  return file
}

// The ID of the note that a refused change is saved as. The same refusal gives the same ID, so that a second try
// after a crash makes no second note.
async function noteIdOf(operation) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('luma.note.saved.' + operation))
  const hex = Array.from(new Uint8Array(digest).subarray(0, 16), byte => byte.toString(16).padStart(2, '0'))
  hex[6] = '4' + hex[6][1]
  hex[8] = '8' + hex[8][1]
  return hex.join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

/**
 * @param {{shell: any, scope: string, device: string, replica: any, client: any, clock: {now(): number},
 *   locks?: any, channel?: ((name: string) => any) | null}} given
 */
export function createNoteStore({
  shell,
  scope,
  device,
  replica,
  client,
  clock,
  locks = globalThis.navigator?.locks ?? null,
  channel = globalThis.BroadcastChannel ? name => new BroadcastChannel(name) : null
}) {
  const ending = new AbortController()
  const listeners = new Set()
  // For each note: what its editor holds, the last of its writes, a text save that has not begun, and how many
  // writes are not done.
  const held = new Map(),
    chains = new Map(),
    joining = new Map(),
    busy = new Map(),
    unsaved = new Set()
  // The rows that a choice was shown on, the files of a note that was opened before its media rows came, and the
  // locks of this tab.
  const shown = new Map(),
    files = new Map(),
    claims = new Map()
  let disposed = false,
    leaving = false,
    capabilities = /** @type {any} */ (null),
    wire = /** @type {any} */ (null)

  const copy = () => ({rows: replica.rows(), outbox: replica.outbox()})
  const emit = event => {
    for (const listener of listeners) listener(event)
  }
  // The page syncs by itself, and what a sync brings changes the labels.
  const sync = replica.sync
  const synced = async () => {
    try {
      return await sync()
    } finally {
      emit({})
    }
  }
  replica.sync = synced
  // No answer leaves everything where it was, and the next sync of the page takes it up.
  const trySync = () => replica.sync().catch(() => {})

  function dispose() {
    if (leaving) return
    leaving = true
    // What was taken to be written is written first: nobody will type it again.
    if (busy.size) void Promise.all(chains.values()).then(end)
    else end()
  }
  function end() {
    disposed = true
    ending.abort()
    if (replica.sync === synced) replica.sync = sync
    for (const claim of claims.values()) claim.release()
    wire?.close()
    for (const map of [held, chains, joining, busy, unsaved, shown, files, claims, listeners]) map.clear()
    capabilities = null
  }
  // Nothing of one account is seen by the next.
  function alive() {
    if (!leaving && shell.scope() !== scope) dispose()
    return !leaving
  }
  function open_() {
    if (!alive()) throw Object.assign(Error('closed'), {code: 'closed'})
  }

  // One write at a time for a note, in the order of the calls.
  function inTurn(id, work) {
    busy.set(id, (busy.get(id) ?? 0) + 1)
    const done = async () => {
      try {
        if (disposed) throw Object.assign(Error('closed'), {code: 'closed'})
        return await work()
      } finally {
        if (!disposed) {
          busy.set(id, busy.get(id) - 1)
          if (!busy.get(id)) busy.delete(id)
          queueMicrotask(() => emit({id}))
        }
      }
    }
    const result = (chains.get(id) ?? Promise.resolve()).then(done)
    chains.set(
      id,
      result.catch(() => {})
    )
    return result
  }

  // ---------------------------------------------------------------- the note in today's form
  const versionOf = (record, outbox) => `r:${record.revision}:${outbox.filter(entry => entry.id === record.id).length}`

  function todayOf(record, now) {
    const {row} = record
    const {body} = row
    const rows = new Map(now.rows.filter(other => other.table === 'media').map(other => [other.id, other]))
    const attachments = (body.files ?? []).flatMap(id => {
      const media = rows.get(id)
      if (!media) return files.get(row.id)?.filter(file => file.id === id) ?? []
      return media.row.status === 'deleted' ? [] : [fileOf(media)]
    })
    const made = () => new Date(clock.now()).toISOString()
    return {
      id: row.id,
      text: body.text,
      createdAt: body.createdAt ?? made(),
      updatedAt: body.updatedAt ?? body.createdAt ?? made(),
      ...(body.draft ? {draft: true, hasPublished: !!body.published} : {}),
      ...(body.pinned ? {pinned: true} : {}),
      ...(attachments.length ? {attachments} : {}),
      version: versionOf(record, now.outbox)
    }
  }
  // What the editor holds from now on: the next change of this device is made on it.
  function hand(note, record) {
    held.set(note.id, {
      version: note.version,
      text: note.text,
      draft: note.draft ?? null,
      pinned: note.pinned ?? null,
      whole: wholeOf(record.row)
    })
    return note
  }
  function give(id) {
    const now = copy()
    const record = noteOf(now, id)
    if (!record || record.row.status === 'deleted') throw fail(404, say.missing)
    return hand(todayOf(record, now), record)
  }
  // The record and what the editor holds of it, for a change.
  function current(id) {
    const now = copy()
    const record = noteOf(now, id)
    if (!record || record.row.status === 'deleted') throw fail(404, say.missing)
    if (!held.has(id)) hand(todayOf(record, now), record)
    return {record, base: held.get(id)}
  }
  function seen(id, version) {
    const found = current(id)
    if (version !== found.base.version) throw fail(409, say.changed)
    return found
  }

  async function edit(id, change, on, kind = 'note') {
    await replica.edit({kind, id, change, ...(on !== undefined && {on})})
  }

  async function open(id, {signal} = /** @type {{signal?: AbortSignal}} */ ({})) {
    open_()
    const record = noteOf(copy(), id)
    if (record && !record.bare) return give(id)
    await read(id, signal)
    return give(id)
  }
  // The row as the door has it goes into the copy, a deleted one too.
  async function read(id, signal) {
    let text = '',
      from = null,
      answer
    do {
      answer = await client.call(
        'notes.open',
        {device, note: id, revision: null, from, to: null},
        {signal: signal ?? ending.signal}
      )
      open_()
      text += answer.text
      from = answer.to
    } while (answer.to < answer.length)
    const {head, body} = answer
    files.set(
      id,
      answer.files.map(({type, revision, block, speech, ...file}) => defined({...file, mime: type}))
    )
    await replica.take({
      kind: 'note',
      id,
      revision: head.revision,
      status: head.deleted ? 'deleted' : 'known',
      title: head.title,
      author: head.author,
      draftedBy: head.draftedBy,
      ...(head.universe && {universe: head.universe}),
      body: {...body, text}
    })
    open_()
  }

  // ---------------------------------------------------------------- Universes
  // The Universe of a row of the copy. 'none', and a row that names none, is the first one; null where no list
  // says which that is.
  const homeIn = (row, all) =>
    row?.universe && row.universe !== 'none' ? row.universe : (all.find(one => one.first)?.id ?? null)
  const universeOf = id => {
    const record = noteOf(copy(), id)
    return record ? homeIn(record.row, shell.universe?.all() ?? []) : null
  }

  // ---------------------------------------------------------------- the list without the coordinator: what the copy does not hold is null
  function headsOfCopy(query, filter, elsewhere = false) {
    const now = copy()
    const media = new Map(now.rows.filter(record => record.table === 'media').map(record => [record.id, record.row]))
    const matches = noteSearch(query)
    const tagged = filter.tag ? noteSearch('#' + filter.tag.replace(/^#/, '')) : null
    const found = []
    const chosen = shell.universe?.id() ?? null,
      all = chosen ? shell.universe.all() : []
    for (const {table, revision, row} of now.rows) {
      if (table !== 'notes' || (row.status === 'deleted') !== (filter.deleted === true)) continue
      // With no first Universe known nothing of before is left out.
      const home = chosen && homeIn(row, all)
      if (elsewhere ? !home || home === chosen || !choiceOf(now, row.id) : home && home !== chosen) continue
      const body = row.body ?? {}
      const text = typeof body.text === 'string' ? body.text : null
      const attached = (body.files ?? []).map(id => media.get(id)).filter(file => file && file.status !== 'deleted')
      const recordings = attached.filter(file => (file.body.sound ?? null) !== null).length
      if (filter.pinned && body.pinned !== true) continue
      if (filter.tasks && ![...noteRows(text ?? '')].some(({task}) => task && !task.checked)) continue
      if (filter.drafts && body.draft !== true) continue
      if (tagged && !tagged(text ?? '')) continue
      if (filter.files && !attached.length) continue
      if (filter.recordings && !recordings) continue
      if (query && !matches((row.title ?? '') + '\n' + (text ?? ''))) continue
      const tasks = {open: 0, done: 0}
      for (const {task} of noteRows(text ?? '')) if (task) tasks[task.checked ? 'done' : 'open']++
      found.push({
        id: row.id,
        revision,
        title: row.title ?? null,
        line: text === null ? null : noteName(text, attached[0]?.body.name),
        tags: text === null ? null : noteTags(text),
        pinned: body.pinned === true,
        draft: body.draft === true,
        published: body.draft !== true || !!body.published,
        shared: null,
        files: attached.length,
        recordings,
        tasks: text === null ? null : tasks,
        createdAt: body.createdAt ?? null,
        updatedAt: body.updatedAt ?? null,
        author: row.author ?? null,
        draftedBy: row.draftedBy ?? null,
        deleted: row.status === 'deleted',
        ...(elsewhere && {elsewhere: otherName(shell, home, chosen) ?? 'Deleted Universe'})
      })
    }
    const at = head => String(head.updatedAt ?? '')
    found.sort((a, b) => Number(b.pinned) - Number(a.pinned) || at(b).localeCompare(at(a)) || (a.id < b.id ? -1 : 1))
    return {items: found, next: null, total: found.length}
  }

  // A note that needs the person's choice is never hidden by the chosen Universe: it stands before the list.
  function withChoices(page, query, filter, cursor) {
    if (cursor != null || Object.keys(filter).length || !shell.universe?.id()) return page
    const {items} = headsOfCopy(query, filter, true)
    return items.length ? {...page, items: [...items, ...page.items], total: page.total + items.length} : page
  }

  // ---------------------------------------------------------------- writing
  async function writeText(data) {
    const id = data.id
    // Without Web Locks another tab may have written since: the row is read again.
    if (!locks) await replica.open()
    const record = noteOf(copy(), id)
    try {
      if (!record) {
        if (data.op !== 'create') throw fail(404, say.missing)
        const {universe} = data
        const fields = {text: data.text, ...(data.draft ? {draft: true} : {}), ...(universe && {universe})}
        await edit(id, {op: 'create', fields})
      } else {
        const {base} = current(id)
        const drafts = data.draft === true && !record.row.body.draft
        if (record.row.body.text !== data.text || drafts) {
          await edit(
            id,
            {op: 'edit', fields: {text: data.text, ...(drafts ? {draft: true} : {})}},
            {text: base.text, ...(drafts ? {draft: base.draft} : {})}
          )
        }
      }
    } catch (error) {
      unsaved.add(id)
      throw error
    }
    unsaved.delete(id)
    open_()
    return {saved: give(id)}
  }
  // A save that has not begun takes the newer text, so that a slow store is not asked for each key.
  function save(data) {
    const waiting = joining.get(data.id)
    if (waiting) {
      Object.assign(waiting.data, {text: data.text, draft: waiting.data.draft || data.draft})
      return waiting.result
    }
    // Read now: the list of Universes may be gone by the time of the write.
    const next = {data: {...data, universe: data.op === 'create' ? sendable(shell, data.universe) : null}, result: null}
    joining.set(data.id, next)
    next.result = inTurn(data.id, () => {
      joining.delete(data.id)
      return writeText(next.data)
    })
    return next.result
  }
  // Every other write of a note goes behind the text that waits, and joins nothing that comes after it.
  function after(id, work) {
    joining.delete(id)
    return inTurn(id, async () => {
      if (!locks) await replica.open()
      return work()
    })
  }

  async function caps() {
    if (!capabilities && shell.online()) {
      try {
        const {note, ...found} = await shell.today('organizer', {kind: 'notes', op: 'draft'})
        open_()
        capabilities = found
      } catch {
        open_()
      }
    }
    return capabilities ?? {autosave: true, publishV1: true, writing: {enabled: false}}
  }

  // Today's coordinator knows today's version alone. It is given only where its note says what the editor holds.
  async function todayVersion(id, version) {
    const {base} = seen(id, version)
    const {note} = await shell.today('organizer', {kind: 'notes', op: 'draft', id})
    open_()
    if (note?.text !== base.text) throw fail(409, say.changed)
    return note.version
  }
  async function today({universe: named, ...data}) {
    if (data.id !== undefined) await flushNote(data.id)
    const sent = data.version === undefined ? data : {...data, version: await todayVersion(data.id, data.version)}
    // A preview for a note that is not saved yet learns from the Universe that the note will be in, and a file that
    // makes a note puts it there.
    const universe = sendable(shell, named)
    const makes = data.op === 'attachment' && data.action === 'write' && data.id === undefined
    const asked = universe && (data.op === 'insights' || makes) ? {...sent, universe} : sent
    let answer
    try {
      answer = await shell.today('organizer', asked)
    } catch (/** @type {any} */ error) {
      // The Universe is not there any more: the file is kept all the same, in the first one.
      if (!(makes && universe && error?.code === 'invalid_input')) throw error
      answer = await shell.today('organizer', sent)
    }
    open_()
    if (!answer?.saved) return answer
    await trySync()
    open_()
    const now = copy()
    const record = noteOf(now, answer.saved.id)
    if (!record) return answer
    const saved = {...answer.saved, version: versionOf(record, now.outbox)}
    return {...answer, saved: hand(saved, record)}
  }

  async function attachment(data) {
    const {action, id, fileId} = data
    // Only a note that the call makes takes a Universe.
    if (id !== undefined) delete data.universe
    if (data.published === true || id === undefined) return today(data)
    if (action === 'read') {
      const media = copy().rows.find(record => record.table === 'media' && record.id === fileId)
      const answer = await client.call(
        'notes.file',
        // A piece of the door has the size of a chunk of today.
        {device, file: fileId, index: data.offset / (384 * 1024)},
        {signal: ending.signal}
      )
      open_()
      if (media && answer.raw !== media.row.body.size) throw fail(409, say.changed)
      const bytes = answer.data.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
      return {id: fileId, offset: data.offset, bytes}
    }
    if (action === 'transcript') {
      const media = copy().rows.find(record => record.table === 'media' && record.id === fileId)
      if (media?.row.body.transcript == null || data.revision !== 't:' + media.revision) throw fail(409, say.changed)
      return {text: media.row.body.transcript}
    }
    if (action === 'saveTranscript') {
      return after(id, async () => {
        seen(id, data.version)
        const media = copy().rows.find(record => record.table === 'media' && record.id === fileId)
        if (!media) throw fail(404, say.missing)
        await edit(
          fileId,
          {op: 'edit', fields: {transcript: data.text}},
          {transcript: media.row.body.transcript ?? null},
          'media'
        )
        open_()
        return {saved: give(id)}
      })
    }
    return today(data)
  }

  const operations = {
    // The note goes to another Universe: an edit like any other, with its ID and its links.
    async move({id, universe}) {
      await open(id)
      return after(id, async () => {
        const to = sendable(shell, universe)
        if (!to) throw fail(400, 'That Universe is not there.')
        const {record} = current(id)
        await edit(id, {op: 'edit', fields: {universe: to}}, {universe: record.row.universe ?? 'none'})
        await trySync()
        open_()
        return {ok: true}
      })
    },
    async draft(data) {
      const {id, version, checkLine} = data
      if (checkLine !== undefined) {
        const {base} = current(id)
        if (version !== base.version) throw fail(409, say.version)
        const task = [...noteRows(base.text)].find(record => record.line === checkLine)?.task
        if (!task || task.checked) throw fail(task ? 409 : 400, task ? say.checked : say.noTask)
        return {note: {id, version}, openLine: checkLine}
      }
      const note = id === undefined ? null : await open(id)
      const found = await caps()
      open_()
      return {...found, ...(note ? {note} : {})}
    },
    create(data) {
      const id = data.draftId ?? crypto.randomUUID()
      const text = data.checkpoint ? data.text : data.text.trim()
      return save({op: 'create', id, text, draft: data.draft, universe: data.universe})
    },
    edit(data) {
      const text = data.checkpoint ? data.text : data.text.trim()
      return save({op: 'edit', id: data.id, text, draft: data.draft})
    },
    // A shared note is taken back from the public by the coordinator, so only an account that cannot share removes a
    // note on this device.
    async remove(data) {
      if ((await caps()).publicShareV1 !== false) {
        const answer = await today(data)
        // The list reads the copy of this device, so the removal is brought in at once.
        await trySync()
        return answer
      }
      return after(data.id, async () => {
        const {base} = seen(data.id, data.version)
        await edit(data.id, {op: 'delete'}, base.whole)
        return {}
      })
    },
    // A deleted note comes back under its ID. A tombstone that the copy does not hold is read first.
    restore: data =>
      after(data.id, async () => {
        if (!noteOf(copy(), data.id)) await read(data.id)
        const record = noteOf(copy(), data.id)
        if (!record) throw fail(404, say.missing)
        if (record.row.status === 'deleted') {
          await edit(data.id, {op: 'restore'}, wholeOf(record.row))
          await trySync()
        }
        return {saved: await open(data.id)}
      }),
    pin: data =>
      after(data.id, async () => {
        const {base} = seen(data.id, data.version)
        if ((base.pinned === true) === data.pinned) throw fail(409, say.pinned)
        await edit(data.id, {op: 'edit', fields: {pinned: data.pinned}}, {pinned: base.pinned})
        open_()
        return {saved: give(data.id)}
      }),
    toggle: data =>
      after(data.id, async () => {
        const {record, base} = seen(data.id, data.version)
        const task = [...noteRows(base.text)].find(found => found.line === data.line)?.task
        if (!task) throw fail(400, say.noTask)
        if (task.checked === data.checked) throw fail(409, say.checked)
        const text = base.text.slice(0, task.index) + (data.checked ? 'x' : ' ') + base.text.slice(task.index + 1)
        const drafts = data.draft === true && !record.row.body.draft
        await edit(
          data.id,
          {op: 'edit', fields: {text, ...(drafts ? {draft: true} : {})}},
          {text: base.text, ...(drafts ? {draft: base.draft} : {})}
        )
        open_()
        return {saved: give(data.id)}
      }),
    publish: data =>
      after(data.id, async () => {
        const {record, base} = seen(data.id, data.version)
        if (record.row.body.draft) {
          await edit(data.id, {op: 'publish', fields: {text: base.text, draft: false}}, {text: base.text, draft: true})
          open_()
        }
        return {saved: give(data.id)}
      }),
    // The published copy of a draft is a text that no device has.
    async published(data) {
      const {record} = current(data.id)
      if (!record.row.body.draft) return {note: todayOf(record, copy())}
      return record.row.body.published ? today(data) : {note: null}
    },
    attachment
  }

  async function request(data) {
    open_()
    const run = data.kind === undefined || data.kind === 'notes' ? operations[data.op] : undefined
    return run ? run({...data}) : today(data)
  }

  // ---------------------------------------------------------------- what waits, what is held, and what is refused
  async function settled(id) {
    let last
    while (last !== chains.get(id)) {
      last = chains.get(id)
      await last
    }
  }
  async function flushNote(id) {
    await settled(id)
    open_()
    const now = copy()
    const items = itemsOf(now, id)
    if (shell.online() && now.outbox.some(entry => items.has(entry.id))) await trySync()
    open_()
  }

  // The open held rows of the note first and then those of its files. A refused entry comes before them, because
  // nothing behind it goes out.
  /** @returns {any} */
  function choiceOf(now, id) {
    const items = itemsOf(now, id)
    const note = noteOf(now, id)
    const media = item => now.rows.find(record => record.table === 'media' && record.id === item)
    const fileNamed = item => (isMedia(now, item) ? {id: item, name: media(item).row.body.name} : null)
    const refused = now.outbox.find(entry => entry.refused && items.has(entry.id))
    if (refused) {
      const newest = now.outbox
        .filter(entry => entry.id === refused.id)
        .map(entry => entry.change.fields?.text ?? entry.change.fields?.transcript)
        .findLast(text => text !== undefined)
      return {
        kind: 'refused',
        id: refused.operation,
        item: refused.id,
        code: refused.refused,
        reason: reasons[refused.refused],
        mine: newest ?? null,
        theirs: null,
        base: null,
        file: fileNamed(refused.id)
      }
    }
    const answering = new Set(now.outbox.map(entry => entry.change.held))
    // A move that met another move is settled by the next sync (web/workspace-replica.js) and asks nothing.
    const open = now.rows.filter(
      record =>
        record.table === 'held' &&
        !record.row.closed &&
        items.has(record.row.item) &&
        !answering.has(record.id) &&
        !onlyMoved(record.row.change)
    )
    const found = open.find(record => record.row.item === id) ?? open[0]
    if (!found) return null
    const {item, change, on} = found.row
    const fields = change.fields ?? {}
    const file = item === id ? null : fileNamed(item)
    const of = {id: found.id, item, file, early: found.early === true}
    if (file) {
      const name = 'name' in fields ? 'name' : 'transcript'
      const theirs = media(item).row.body[name] ?? null
      return {...of, kind: name, mine: fields[name] ?? null, theirs, base: on?.[name] ?? null}
    }
    const theirs = note?.row.body.text ?? null
    if (change.op === 'delete') {
      const mine = [fields.title, fields.text].filter(value => value != null).join('\n')
      return {...of, kind: 'delete', mine: mine || null, theirs, base: on?.text ?? null}
    }
    const titled = fields.text === undefined && fields.title !== undefined
    return {
      ...of,
      kind: 'edit',
      mine: (titled ? fields.title : fields.text) ?? null,
      theirs: titled ? (note?.row.title ?? null) : theirs,
      base: (titled ? on?.title : on?.text) ?? null
    }
  }
  function choice(id) {
    if (!alive()) return null
    const now = copy()
    const found = choiceOf(now, id)
    if (found && found.kind !== 'refused') {
      const record = now.rows.find(row => row.id === found.item && row.table !== 'held')
      if (record) shown.set(found.id, wholeOf(record.row))
    }
    return found
  }

  async function drop(id) {
    open_()
    await settled(id)
    const now = copy()
    const items = itemsOf(now, id)
    const refused = now.outbox.find(entry => entry.refused && items.has(entry.id))
    if (!refused) return {ok: false, code: 'not_found'}
    const answer = await replica.drop(refused.operation, {following: true})
    // The next feed brings the row as the coordinator has it, and the editor takes that.
    held.delete(id)
    await trySync()
    emit({id})
    return answer
  }

  // The newest text that waits becomes a note of its own. The refused change goes only when that is in the outbox.
  async function saveAsNew(found) {
    const noteId = await noteIdOf(found.id)
    open_()
    const record = noteOf(copy(), noteId)
    const universe = sendable(shell, noteOf(copy(), found.item)?.row.universe)
    if (!record)
      await edit(noteId, {op: 'create', fields: {text: found.mine, ...(universe && universe !== 'none' && {universe})}})
    else if (record.row.body.text !== found.mine) await edit(noteId, {op: 'edit', fields: {text: found.mine}})
    await replica.drop(found.id, {following: true})
    return noteId
  }

  async function resolve(id, decision) {
    open_()
    await settled(id)
    let found = choice(id)
    if (!found) throw fail(404, say.missing)
    if (found.kind === 'refused') {
      if (decision === 'discard') return drop(id)
      if (decision !== 'new' || found.mine === null) throw fail(400, say.saved)
      const noteId = await saveAsNew(found)
      held.delete(id)
      await trySync()
      emit({id})
      return {ok: true, id: noteId}
    }
    const target = found.file ? found.file.id : id
    // A held row made from a receipt may hold less than the coordinator's, and what waits can end the question.
    if (found.early || copy().outbox.some(entry => entry.id === target && entry.change.op !== 'resolve')) {
      await trySync()
      open_()
      found = choice(id)
      if (!found) return {ok: true}
    }
    await edit(
      target,
      {op: 'resolve', held: found.id, choice: decision},
      shown.get(found.id),
      found.file ? 'media' : 'note'
    )
    shown.delete(found.id)
    held.delete(id)
    emit({id})
    return {ok: true}
  }

  function state(id) {
    if (!alive()) return null
    const now = copy()
    const items = itemsOf(now, id)
    if (now.outbox.some(entry => entry.refused && items.has(entry.id))) return 'Not accepted'
    if (busy.has(id) || unsaved.has(id)) return 'Saving'
    if (choiceOf(now, id)) return 'Needs your choice'
    if (now.outbox.some(entry => items.has(entry.id))) {
      return shell.online() ? 'Saved on this device' : 'Offline. Saved on this device'
    }
    return noteOf(now, id) ? 'Saved' : null
  }

  // ---------------------------------------------------------------- one editor for one note
  const lockName = id => `luma-note:${scope}:${id}`
  // Resolves with release() once the lock is this tab's, or null where it is another's.
  function grab(id, options, flush) {
    return new Promise((resolve, reject) => {
      locks
        .request(lockName(id), options, lock => {
          if (!lock) return resolve(null)
          return new Promise(done => {
            const release = () => {
              claims.delete(id)
              done(undefined)
            }
            claims.set(id, {release, flush})
            resolve(release)
          })
        })
        .catch(reject)
    })
  }
  // Another tab asks for the note: what is typed here is saved first, and a save that fails keeps the note here.
  async function asked(id) {
    const claim = claims.get(id)
    if (!claim) return
    await claim.flush?.()
    await settled(id)
    claim.release()
    emit({id, lost: true})
  }
  function connect() {
    if (wire || !channel) return
    wire = channel('luma-note:' + scope)
    wire.onmessage = ({data}) => {
      if (data?.take) asked(data.take).catch(() => console.error('note_release_failed'))
    }
  }
  /** take asks the tab that holds the note to save and let go. flush saves what the editor of this tab has typed. */
  async function claim(id, {take = false, flush} = /** @type {{take?: boolean, flush?: () => unknown}} */ ({})) {
    open_()
    // Without Web Locks every tab edits, and each save is made on what its editor began with.
    if (!locks) return () => {}
    connect()
    if (claims.has(id)) return claims.get(id).release
    const release = await grab(id, {ifAvailable: true}, flush)
    if (release || !take) return release
    const waiting = grab(id, {}, flush)
    wire?.postMessage({take: id})
    const taken = await waiting
    await replica.open()
    held.delete(id)
    return taken
  }

  return {
    request,
    async heads({query = '', filter = {}, cursor = null, signal} = /** @type {any} */ ({})) {
      open_()
      const asked = signal ?? ending.signal
      const universe = shell.universe?.id() ?? null
      const input = {device, query, filter, cursor, limit: 60, ...(universe && {universe})}
      // The coordinator has no filter of open tasks: the copy of this device answers it.
      if (filter.tasks) return headsOfCopy(query, filter)
      try {
        const found = await client.call('notes.heads', input, {signal: asked, once: true})
        open_()
        return withChoices(found, query, filter, cursor)
      } catch (error) {
        // One try. No answer, an answer to slow down and a fault on the way count as not reached, and the list
        // comes from the copy at once. Every other refusal of the coordinator is handed on.
        const {code, status} = error
        const reached = code && code !== 'unreachable' && status !== 0 && status !== 429 && !(status >= 500)
        if (asked.aborted || reached) throw error
        open_()
        return withChoices(headsOfCopy(query, filter), query, filter, cursor)
      }
    },
    open,
    universeOf,
    // How many notes each filter holds, as far as the copy of this device knows them. Open tasks counts the tasks.
    counts() {
      open_()
      const found = which => headsOfCopy('', which)
      const all = found({}).items
      return {
        all: all.length,
        drafts: all.filter(head => head.draft).length,
        pinned: all.filter(head => head.pinned).length,
        tasks: all.reduce((sum, head) => sum + (head.tasks?.open ?? 0), 0),
        files: all.filter(head => head.files).length,
        recordings: all.filter(head => head.recordings).length,
        deleted: found({deleted: true}).items.length
      }
    },
    on(listener) {
      if (alive()) listeners.add(listener)
      return () => listeners.delete(listener)
    },
    state,
    choice,
    resolve,
    async retry(id) {
      open_()
      await settled(id)
      await trySync()
    },
    drop,
    async flush(id) {
      open_()
      await flushNote(id)
    },
    claim,
    dispose
  }
}
