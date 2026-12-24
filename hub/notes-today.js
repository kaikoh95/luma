// @ts-check
// Contract 5.11, 4: every place of the hub that reads or writes a note, over the rows of Contract 4G. The hub asks
// this ADAPTER as hub.adapters.notes. It adds what only the hub knows to the answers of hub/notes-service.js.
import {randomBytes, randomUUID} from 'node:crypto'
import {rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {baseId} from './coordinator.js'
import {notesRefused, Problem} from './core.js'
import {newId as identityId} from './engine-identity.js'
import {todayNote} from './import-notes.js'
import {markLocalNote, visibleNotes} from './local-work.js'
import {canAttach, noteFileLimits} from './note-files.js'
import {item} from './note-item.js'
import {noteWriter} from './note-writing.js'
import {transcriptsOf} from './note-transcripts.js'
import {createNotesFiles} from './notes-files.js'
import {createNotesService, notesOf} from './notes-service.js'
import {handlesNotes, mustAttach, page, previewsOf, removeShared, shareNote} from './organizer.js'
import {createWorkspace} from './workspace.js'

const shareOps = ['publicNoteStatus', 'sharePublicNote', 'revokePublicNote']
const previewOps = ['previewStart', 'previewHistory', 'previewRead', 'previewDelete']
const fileActions = [
  'read',
  'write',
  'remove',
  'uploadStatus',
  'cancel',
  'transcript',
  'saveTranscript',
  'transcribe',
  'speechStatus',
  'cancelSpeech'
]
// What a person makes, edits, ticks or publishes while signed out is held back.
const marked = ['create', 'edit', 'toggle', 'publish', 'attachment']

const clock = {now: Date.now}
const newId = prefix => identityId(prefix, randomBytes)

// The errors of the rows as the hub answers them: it takes the status of a Problem alone.
function problem(error) {
  if (error instanceof Problem) return error
  if (error?.message === 'coordinator_offline') return notesRefused()
  if (!Number.isInteger(error?.status)) return error
  const code = error.code ?? (error.status === 503 ? 'coordinator_offline' : undefined)
  return Object.assign(new Problem(error.status, error.message), code ? {code} : {})
}
const answered = async run => {
  try {
    return await run()
  } catch (error) {
    throw problem(error)
  }
}

const frozen = value => {
  if (value && typeof value === 'object') Object.values(value).forEach(frozen)
  return Object.freeze(value)
}

// The one engine of speech of today's hub: a helper that reads a file.
const speechEngine = (dir, transcribe) => ({
  id: 'luma.native',
  version: '1',
  local: true,
  available: () => true,
  async run({file, language, signal}) {
    const parts = []
    for (let index = 0; index < file.pieces; index++) parts.push(await file.read(index))
    const path = join(dir, 'speech-' + randomUUID())
    await writeFile(path, Buffer.concat(parts), {mode: 0o600, flag: 'wx'})
    try {
      const heard = await transcribe({path, language}, [], signal)
      if (typeof heard?.text !== 'string') throw Error('speech_failed')
      const text = heard.text.trim()
      return {segments: text ? [{from: 0, to: 0, text}] : [], none: !text}
    } finally {
      await rm(path, {force: true})
    }
  }
})

const offline = () => {
  const refused = () => Promise.reject(notesRefused())
  return Object.freeze({
    offline: true,
    handle: refused,
    handles: handlesNotes,
    notebook: () => Object.freeze([]),
    save: refused,
    remove: refused,
    forget: refused,
    aside: refused,
    written: () => null,
    localWork: async () => {}
  })
}

/** @param {{host: any}} given */
export function notesToday({host}) {
  if (!host) return offline()
  const {account: ownerAccount, workspace, dir, record} = host.inside
  const view = host.view

  // At the first use with a hub the queue of speech gets its engine.
  let used = false
  function use(hub) {
    if (used || !hub) return
    used = true
    const transcribe = hub.noteFiles?.transcribe
    transcriptsOf(host).engines(transcribe ? [speechEngine(dir, transcribe)] : [])
  }

  /** @type {any} */
  let fileActionsOf = null
  const files = () =>
    (fileActionsOf ??= createNotesFiles({
      journal: host.parts.journal,
      workspace: host.workspace,
      uploads: host.uploads,
      view,
      clock,
      newId,
      transcripts: transcriptsOf(host)
    }))

  const members = new Map()
  function memberService(id) {
    let service = members.get(id)
    if (!service) {
      const own = createWorkspace({
        journal: host.parts.journal,
        clock,
        newId,
        workspace,
        account: id,
        keys: record.keys,
        member: true
      })
      service = createNotesService({workspace: own, view, clock, newId})
      members.set(id, service)
    }
    return service
  }

  // ---------------------------------------------------------------- the notebook, as today's code reads it
  // The rows of one notebook that stand, the newest first. member is null for the owner's.
  const rowsOf = member =>
    view
      .rows('notes')
      .filter(
        row =>
          row.status !== 'deleted' &&
          row.account === (member ?? ownerAccount) &&
          (row.author?.kind === 'member') === !!member
      )
      .reverse()
      .sort((a, b) => String(b.body.createdAt).localeCompare(String(a.body.createdAt)))

  // One projection for each row, kept until the row or a file of it changes.
  const projections = new Map()
  function projected(row) {
    const medias = (row.body.files ?? []).map(id => view.row('media', id)).filter(Boolean)
    const key = [row.revision, row.withheld, ...medias.map(media => media.id + ':' + media.revision)].join(' ')
    let kept = projections.get(row.id)
    if (kept?.key !== key) {
      const held = row.body.draft && row.body.published?.held ? view.text(row.body.published.held) : null
      const note = todayNote(row, medias, held ? [held] : [])
      kept = {key, note: frozen(row.withheld ? {...note, withheld: true} : note)}
      projections.set(row.id, kept)
    }
    return kept.note
  }

  function notebook(hub, accountId = null) {
    use(hub)
    const member = accountId === 'owner' ? null : accountId
    return Object.freeze(rowsOf(member).map(projected))
  }

  // ---------------------------------------------------------------- writes of the hub itself
  // Who writes on this machine while signed out: the change is held back and its note goes into the list.
  const signedOut = (hub, self) => self === baseId && !!hub.data.cloud?.signedOut

  async function holding(hub, self, withheld, write) {
    if (!withheld) return write()
    const before = new Map(rowsOf(null).map(row => [row.id, row.revision]))
    const answer = await write()
    const changed = rowsOf(null).filter(row => before.get(row.id) !== row.revision)
    for (const row of changed) markLocalNote(hub, self, row.id)
    if (changed.length) hub.save()
    return answer
  }

  async function write(input) {
    const answer = await host.workspace.submitLocal({
      account: ownerAccount,
      operation: newId('op_'),
      kind: 'note',
      exact: true,
      ...input
    })
    if (answer.code === 'coordinator_offline') throw notesRefused()
    if (!answer.ok || answer.outcome === 'held') throw new Problem(409, 'The note could not be saved. Try again.')
  }

  async function save(hub, {id, text, source = baseId}) {
    use(hub)
    return answered(async () => {
      const withheld = signedOut(hub, source)
      const change = (op, row) =>
        write({
          device: source,
          id,
          base: row?.revision ?? null,
          change: {op, fields: {text}},
          on: op === 'edit' ? {text: row.body.text, draft: row.body.draft ?? null} : null,
          withheld
        })
      let row = view.row('notes', id)
      if (!row) await change('create', row)
      else {
        // A note that the person removed meanwhile comes back, and then takes the new text, as today.
        if (row.status === 'deleted') {
          await change('restore', row)
          row = view.row('notes', id)
        }
        if (row.body.text !== text) await change('edit', row)
      }
      if (withheld) {
        markLocalNote(hub, source, id)
        hub.save()
      }
      return projected(view.row('notes', id))
    })
  }

  async function remove(hub, id) {
    use(hub)
    const row = rowsOf(null).find(row => row.id === id)
    if (!row) return
    const {version} = item('notes', projected(row))
    await answered(() => notesOf(host).remove(ownerAccount, baseId, {kind: 'notes', id, version}))
  }

  // The hub comes here when the owner removes a member, and at no removal of a device. Their chats go first.
  async function forget(hub, accountId) {
    use(hub)
    const chat = hub.adapters?.chat
    if (chat === null) throw notesRefused()
    await answered(() => chat?.forgetMember(hub, accountId))
    await answered(() => host.workspace.forget(accountId))
    members.delete(accountId)
  }

  async function aside(hub, id, change) {
    use(hub)
    return answered(() => host.workspace.aside({account: ownerAccount, id, change}))
  }

  // The notes that a later row of edits names, whoever wrote it: the door and a run know no sign-in.
  function written(n) {
    const rows = view.rows('edits').filter(row => row.account === ownerAccount && row.workspace === workspace)
    const top = rows.reduce((most, row) => Math.max(most, row.n), 0)
    const ids = new Set()
    for (const row of n === null ? [] : rows) {
      if (row.n <= n || !['applied', 'merged'].includes(row.outcome)) continue
      if (row.kind === 'note') ids.add(row.item)
      else if (row.kind === 'media') ids.add(view.row('media', row.item)?.body.note)
    }
    ids.delete(undefined)
    return {n: top, ids: [...ids]}
  }

  // The field withheld of a row follows the list of what the owner holds back. seen is the list as last applied.
  /** @type {Set<string> | null} */
  let seen = null
  let applying = Promise.resolve()
  async function apply(hub) {
    const list = new Set(hub.data.cloud?.localWork?.noteIds ?? [])
    const rows = rowsOf(null)
    let held, free
    const before = seen
    if (!before) {
      // The first one of a start compares all. A row that the list lacks is listed: a crash hides and never shows.
      const missing = hub.data.cloud ? rows.filter(row => row.withheld && !list.has(row.id)) : []
      if (missing.length) {
        const {cloud} = hub.data
        const work = cloud.localWork ?? {chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: []}
        for (const row of missing) list.add(row.id)
        cloud.localWork = {...work, noteIds: [...list], reviewed: false}
        hub.save()
      }
      held = rows.filter(row => !row.withheld && list.has(row.id)).map(row => row.id)
      free = []
    } else {
      held = [...list].filter(id => !before.has(id))
      // A deleted note leaves the list by itself. Its earlier text stays held.
      const standing = new Set(rows.map(row => row.id))
      free = [...before].filter(id => !list.has(id) && standing.has(id))
    }
    if (held.length || free.length) await host.workspace.withhold({account: ownerAccount, held, free})
    seen = list
  }
  function localWork(hub) {
    use(hub)
    const turn = applying.then(() => answered(() => apply(hub)))
    applying = turn.catch(() => {})
    return turn
  }

  // ---------------------------------------------------------------- today's requests
  const marks = hub => {
    const change = edit =>
      aside(hub, 'shared_notes', before => {
        const list = edit(JSON.parse(before || '[]'))
        return list.length ? JSON.stringify(list) : null
      })
    return {
      has: async id => JSON.parse((await aside(hub, 'shared_notes', before => before)) || '[]').includes(id),
      add: id => change(list => [...list, id]),
      drop: id => change(list => list.filter(value => value !== id))
    }
  }

  async function handle(hub, self, data, metrics) {
    await localWork(hub)
    const account = hub.identity(self),
      owner = account.id === 'owner'
    const {op} = data
    const attach = owner && !!hub.noteFiles && canAttach(hub, self)
    const project = note => item('notes', note, attach)
    // A client that may not attach sees no files.
    const bare = note => {
      if (attach || !note) return note
      const {attachments, ...rest} = note
      return rest
    }
    const writing = () => (owner ? noteWriter(hub, self) : {enabled: false})
    const publicShareV1 = owner && hub.publicNotes?.signedIn === true

    if (previewOps.includes(op)) return previewsOf(hub, self, data, metrics, project)
    if (shareOps.includes(op)) {
      // Row 15: Share shows the last published version, and nothing of a draft that was never published.
      const shows = note => (note.draft ? (note.published?.text ?? '') : note.text)
      return shareNote(hub, self, data, {
        readable: () => visibleNotes(hub, self),
        project,
        marks: marks(hub),
        shows
      })
    }

    const withheld = owner && signedOut(hub, self)
    const run = write => answered(() => holding(hub, self, withheld && marked.includes(op), write))

    if (op === 'attachment') {
      mustAttach(attach, data)
      if (!fileActions.includes(data.action)) throw new Problem(400, 'Choose an attachment action.')
      return run(() => files()[data.action](ownerAccount, self, data, {withheld}))
    }

    const id = owner ? ownerAccount : account.id
    const service = owner ? notesOf(host) : memberService(account.id)
    const call = () => run(() => service[op](id, self, data, {withheld}))
    const answer = op === 'remove' && owner ? await removeListed(hub, self, data, project, call) : await call()

    if (op === 'draft') {
      if (data.checkLine !== undefined) return answer
      const limits = {...noteFileLimits, recordings: true, ...(hub.noteFiles?.transcribe ? {speech: true} : {})}
      return {
        ...answer,
        ...(answer.note ? {note: bare(answer.note)} : {}),
        previewHistoryV1: owner,
        publicShareV1,
        writing: writing(),
        ...(attach ? {attachmentsV1: limits} : {})
      }
    }
    if (op === 'published') return {note: bare(answer.note)}
    if (!answer.libraryV1) return {...answer, saved: bare(answer.saved)}
    const rows = owner ? hub.data.timers : []
    const timers = page(rows, data.timerPage ?? 0, 'timers')
    return {
      ...answer,
      notes: answer.notes.map(bare),
      writing: writing(),
      publicShareV1,
      timers: timers.items,
      timerPage: timers.index,
      totalTimers: rows.length
    }
  }

  // A shared note is unshared before it goes. A request that will be refused unshares nothing.
  function removeListed(hub, self, data, project, call) {
    const note = visibleNotes(hub, self).find(row => row.id === data.id)
    if (!note || project(note).version !== data.version) return call()
    return removeShared(hub, self, data.id, marks(hub), call)
  }

  const api = {
    offline: false,
    handle,
    handles: handlesNotes,
    notebook,
    save,
    remove,
    forget,
    aside,
    written,
    localWork
  }
  return api
}
