// @ts-check
// Contract 5.22, CLIPS and THE HOME OF THE STORE: the clips of every account of a host and their files, in the table
// clips and in sealed pieces. One store keeps, finds, ends and deletes them.
import {randomUUID} from 'node:crypto'
import {realClock} from './engine-clock.js'
import {chunkSize, maxAccount, maxFile} from './workspace-uploads.js'

// The limits of today: hub/core.js for a text and a page, hub/files.js for a file and an account.
export const maxText = 1800,
  pageSize = 50
export const retention = [7, 30, 90, 0]
const hour = 3_600_000,
  day = 86_400_000
const kinds = ['text', 'image', 'video', 'audio', 'file']
// The name that a watcher gives an image, as hub/files.js has it. That file loads hub/core.js.
const watched = /^Image (?:\d{10}\.(?:png|jpe?g|gif|webp)|\d{4}-\d{2}-\d{2} \d{6}\.png)$/
const lost = ['writer_held', 'closed', 'not_stored']
const refusals = ['too_large', 'key_reused', 'invalid_input']
const refused = code => ({ok: false, code})

const policyId = account => 'policy_' + account
const madeAt = clip => (typeof clip.createdAt === 'number' ? clip.createdAt : Date.parse(clip.createdAt))
const newestFirst = (a, b) => madeAt(b) - madeAt(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const isClip = row => row.form === 'clip'

/**
 * @param {{journal: any, uploads: any, clock: any, workspace: string, newId: (prefix: string) => string}} options
 */
export function createClipStore({journal, uploads, clock, workspace, newId}) {
  const base = clock.now()
  /** @type {Map<string, number>} */
  const moved = new Map()
  const revisionOf = account => base + (moved.get(account) ?? 0)
  const bump = account => moved.set(account, (moved.get(account) ?? 0) + 1)

  const daysOf = (view, account) => view.row('clips', policyId(account))?.days ?? 90
  // The end goes by createdAt alone, so a row that a backup brings back after it is never shown.
  const ended = (clip, days, now) => days > 0 && madeAt(clip) + days * day <= now
  const ofAccount = (view, account) => view.rows('clips').filter(row => isClip(row) && row.account === account)
  function live(view, account) {
    const days = daysOf(view, account),
      now = clock.now()
    return ofAccount(view, account)
      .filter(clip => !ended(clip, days, now))
      .sort(newestFirst)
  }
  const get = (view, account, id) => {
    const row = typeof id === 'string' ? view.row('clips', id) : null
    return row && isClip(row) && row.account === account && !ended(row, daysOf(view, account), clock.now()) ? row : null
  }

  // One change at a time, so that what a call judged still stands when it writes.
  /** @type {Promise<any>} */
  let last = Promise.resolve()
  function alone(work) {
    const mine = last.then(work).catch(error => {
      if (lost.includes(error.message)) return refused('coordinator_offline')
      if (refusals.includes(error.code)) return refused(error.code)
      throw error
    })
    last = mine.catch(() => {})
    return mine
  }
  const write = judge => journal.transact(view => ({...judge(view), flush: true}), {flush: true})
  const gone = rows => rows.map(row => ({table: 'clips', id: row.id, value: null}))
  // After the rows, so that a cut leaves pieces that no row names, which the next start drops.
  async function dropFiles(rows) {
    for (const row of rows) if (row.file) await uploads.drop(row.id)
  }
  // The rows in one flushed transact, then their files.
  async function take(pick) {
    const rows = await write(view => {
      const found = pick(view)
      return {changes: gone(found), value: found}
    })
    for (const account of new Set(rows.filter(isClip).map(row => row.account))) bump(account)
    await dropFiles(rows)
    return rows
  }

  const clipOf = (account, device, id, fields) => ({
    form: 'clip',
    id,
    revision: 1,
    account,
    workspace,
    device,
    text: null,
    name: null,
    mime: null,
    size: null,
    fingerprint: null,
    file: null,
    ...fields,
    createdAt: new Date(clock.now()).toISOString()
  })

  function addText(account, {device, web, echo, text}) {
    return write(view => {
      const [latest] = live(view, account)
      if (latest?.kind === 'text' && latest.text === text && (latest.device === device || web || echo(latest)))
        return {value: {ok: true, clip: latest, same: true}}
      const clip = clipOf(account, device, newId('clip_'), {kind: 'text', text})
      // One text stands once in the history.
      const older = ofAccount(view, account).filter(row => row.kind === 'text' && row.text === text)
      return {
        changes: [...gone(older), {table: 'clips', id: clip.id, value: clip}],
        value: {ok: true, clip, same: false}
      }
    })
  }

  async function addFile(account, {device, echo, kind, file}) {
    const {name, mime, size, fingerprint, read} = file
    const clips = live(journal.view, account),
      [latest] = clips
    // The rule of ClipStorage.commit in hub/files.js.
    if (
      latest?.file &&
      latest.fingerprint === fingerprint &&
      latest.size === size &&
      (latest.device === device || kind === 'image') &&
      echo(latest) &&
      (latest.name === name || (kind === 'image' && watched.test(latest.name) && watched.test(name)))
    )
      return {ok: true, clip: latest, same: true}
    if (clips.reduce((sum, clip) => sum + (clip.size ?? 0), size) > maxAccount) return refused('quota')
    const id = newId('clip_')
    // Pieces first, then the row.
    const stored = await uploads.put({file: id, name, size, read})
    const clip = clipOf(account, device, id, {kind, name, mime, size, fingerprint, file: stored})
    await write(() => ({changes: [{table: 'clips', id, value: clip}]}))
    return {ok: true, clip, same: false}
  }

  const sweep = () =>
    alone(async () => {
      const now = clock.now()
      const rows = await take(view =>
        view.rows('clips').filter(row => isClip(row) && ended(row, daysOf(view, row.account), now))
      )
      return rows.length
    })

  /** @type {(() => void) | null} */
  let stop = null
  return Object.freeze({
    add(account, {device, web = false, echo, kind, text = null, file = null} = /** @type {any} */ ({})) {
      if (typeof account !== 'string' || typeof device !== 'string' || typeof echo !== 'function')
        return Promise.resolve(refused('invalid_input'))
      if (!kinds.includes(kind) || (kind === 'text') !== (file === null) || (kind === 'text') !== (text !== null))
        return Promise.resolve(refused('invalid_input'))
      if (file === null) {
        if (typeof text !== 'string' || !text) return Promise.resolve(refused('invalid_input'))
        if (text.length > maxText) return Promise.resolve(refused('too_large'))
      } else {
        const {name, mime, size, fingerprint, read} = file
        if ([name, mime, fingerprint].some(each => typeof each !== 'string') || typeof read !== 'function')
          return Promise.resolve(refused('invalid_input'))
        if (!Number.isSafeInteger(size) || size < 1) return Promise.resolve(refused('invalid_input'))
        if (size > maxFile) return Promise.resolve(refused('too_large'))
      }
      return alone(async () => {
        const answer = await (file === null
          ? addText(account, {device, web, echo, text})
          : addFile(account, {device, echo, kind, file}))
        if (answer.ok && !answer.same) bump(account)
        return answer
      })
    },

    page(view, account, {query = null, kind = null, before = null, limit = pageSize} = /** @type {any} */ ({})) {
      const every = live(view, account)
      const clips = kind === null ? every : every.filter(clip => clip.kind === kind)
      const asked = typeof query === 'string' && query ? query.toLowerCase() : null
      const has = value => typeof value === 'string' && value.toLowerCase().includes(asked ?? '')
      const fits = asked === null ? clips : clips.filter(clip => has(clip.text) || has(clip.name))
      let from = 0
      if (before !== null) {
        from = fits.findIndex(clip => clip.id === before) + 1
        if (!from) return refused('cursor_gone')
      }
      const size = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, pageSize) : pageSize
      const shown = fits.slice(from, from + size)
      return {
        clips: shown,
        cursor: from + size < fits.length ? shown.at(-1).id : null,
        total: fits.length,
        revision: revisionOf(account),
        days: daysOf(view, account)
      }
    },

    get,

    async bytes(account, id, offset, length) {
      const clip = get(journal.view, account, id)
      const found = clip?.file ? await uploads.pieces(id) : null
      if (!found) return null
      const {size} = clip.file
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > size || !Number.isSafeInteger(length) || length < 1)
        throw Object.assign(new Error('invalid_input'), {code: 'invalid_input'})
      const end = Math.min(size, offset + length)
      const parts = []
      for (let index = Math.floor(offset / chunkSize); index * chunkSize < end; index++) {
        const piece = Buffer.from(await found.read(index)),
          start = index * chunkSize
        parts.push(piece.subarray(Math.max(offset - start, 0), end - start))
      }
      return {bytes: Buffer.concat(parts), end: end === size}
    },

    remove: (account, id) =>
      alone(async () => {
        const rows = await take(view => [get(view, account, id)].filter(Boolean))
        return rows.length ? {ok: true} : null
      }),

    // Every clip of the account, the ended ones too. The choice of days stays.
    clear: account =>
      alone(async () => {
        await take(view => ofAccount(view, account))
        return {ok: true}
      }),

    all: live,

    keep(account, days) {
      if (typeof account !== 'string' || !retention.includes(days)) return Promise.resolve(refused('invalid_input'))
      return alone(async () => {
        await write(view => {
          const id = policyId(account)
          const revision = (view.row('clips', id)?.revision ?? 0) + 1
          return {changes: [{table: 'clips', id, value: {form: 'policy', id, revision, account, workspace, days}}]}
        })
        bump(account)
        return {ok: true}
      })
    },

    sweep,

    // The end of an account: its clips, their files and its choice of days.
    drop: account =>
      alone(async () => {
        await take(view => view.rows('clips').filter(row => row.account === account))
        moved.delete(account)
      }),

    async start() {
      // Pieces that no row names: an add that was cut before its row, or a removal that was cut before its files.
      for (const file of await uploads.strays()) await uploads.drop(file)
      await sweep()
      stop ??= clock.every(hour, () => sweep().catch(() => {}))
    },

    close() {
      stop?.()
      stop = null
    }
  })
}

const stores = new WeakMap()

/**
 * The one store of a host, an ENGINE.attach of Contract 5.1. clock and newId are for a test.
 * @param {{host: any, made?: any, clock?: any, newId?: (prefix: string) => string}} options
 * @returns {Promise<{close(): void}>}
 */
export async function clipsAttach({host, clock = realClock(), newId = () => randomUUID()}) {
  if (!host) throw new Error('invalid_input')
  const store = createClipStore({
    journal: host.parts.journal,
    uploads: host.uploads,
    clock,
    workspace: host.inside.workspace,
    newId
  })
  await store.start()
  stores.set(host, store)
  return {
    close() {
      stores.delete(host)
      store.close()
    }
  }
}

/** The store of a host, or null before the attach, after its close and with a fault. */
export const clipsOf = host => (host && !host.fault ? (stores.get(host) ?? null) : null)
