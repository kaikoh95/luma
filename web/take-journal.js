// @ts-check
// Contract 5.12: a take, kept on the device piece by piece and sealed under a key of this browser that cannot be
// exported, and the flow that brings it into its note. A record changes in the same transaction as its piece.
import {raw} from './workspace-crypto.js'

const encoder = new TextEncoder(),
  decoder = new TextDecoder()
const chunkSize = 384 * 1024
const week = 7 * 24 * 60 * 60 * 1000
const OLD = 'luma.recordings.v1'

// What the person can do about each reason. offline has nothing to do.
export const takeActions = Object.freeze({
  note_deleted: Object.freeze(['restore', 'attach', 'keep', 'delete']),
  not_found: Object.freeze(['signin', 'keep']),
  full: Object.freeze(['keep']),
  unreadable_media: Object.freeze(['file', 'delete']),
  offline: Object.freeze([])
})

// A take is read back whole and hashed in one go, here and by the coordinator, and neither can hash 2 GiB or more
// at once. It is takeBytes of hub/workspace-uploads.js.
export const maxTakeBytes = 2 ** 31 - 1

// What the flow needs of a journal beyond the names of the contract.
const inner = new WeakMap()

const refused = code => Object.assign(new Error(code), {code})

// One at a time for each key, in the order of the calls.
function queues() {
  const last = new Map()
  return (key, work) => {
    const next = (last.get(key) ?? Promise.resolve()).then(work, work)
    const quiet = next.catch(() => {})
    last.set(key, quiet)
    quiet.then(() => {
      if (last.get(key) === quiet) last.delete(key)
    })
    return next
  }
}

const done = tx =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(undefined)
    tx.onabort = tx.onerror = () => reject(tx.error ?? refused('not_stored'))
  })

// Opens a database that is there, and makes none: null where there is none.
const openExisting = name =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(name)
    request.onupgradeneeded = () => request.transaction?.abort()
    request.onsuccess = () => resolve(request.result)
    request.onerror = event => {
      event.preventDefault()
      if (request.error?.name === 'AbortError') resolve(null)
      else reject(request.error)
    }
  })

/** @param {{database?: string, keys?: any, clock: {now(): number}, newId: () => string, limit?: number, keep?: number, locks?: any}} options */
export function createTakeJournal({
  database = 'luma.takes',
  keys = globalThis.crypto,
  clock,
  newId,
  limit = maxTakeBytes,
  keep = week,
  locks = globalThis.navigator?.locks
}) {
  const alone = queues(),
    // The takes that this page records, each with the end of its lock.
    live = new Map(),
    olds = new Map()
  let opened

  const open = () =>
    (opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(database, 1)
      request.onupgradeneeded = () => {
        for (const table of ['meta', 'takes', 'pieces']) request.result.createObjectStore(table)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => {
        opened = undefined
        reject(request.error)
      }
    }))

  async function run(tables, mode, work) {
    const tx = (await open()).transaction(tables, mode, {durability: 'strict'})
    const ended = done(tx)
    const result = work(table => tx.objectStore(table))
    await ended
    return result?.result
  }

  let device
  // The first page that asks makes the key. Every later one reads that one.
  const deviceKey = () =>
    (device ??= (async () => {
      const made = await keys.subtle.generateKey({name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt'])
      let found
      await run(['meta'], 'readwrite', store => {
        const get = store('meta').get('key')
        get.onsuccess = () => {
          found = get.result ?? made
          if (!get.result) store('meta').put(made, 'key')
        }
      })
      return found
    })().catch(error => {
      device = undefined
      throw error
    }))

  const bound = (take, index) => encoder.encode(`luma.take.v1|${take}|${index}`)
  async function seal(take, index, bytes) {
    const iv = keys.getRandomValues(new Uint8Array(12))
    const params = {name: 'AES-GCM', iv, additionalData: bound(take, index)}
    return {iv, data: await keys.subtle.encrypt(params, await deviceKey(), bytes)}
  }
  async function unseal(take, index, {iv, data}) {
    const params = {name: 'AES-GCM', iv, additionalData: bound(take, index)}
    return new Uint8Array(await keys.subtle.decrypt(params, await deviceKey(), data))
  }

  const sealTake = async take => ({
    scope: take.scope,
    box: await seal(take.id, 'record', encoder.encode(JSON.stringify(take)))
  })
  const openTake = async (id, record) => JSON.parse(decoder.decode(await unseal(id, 'record', record.box)))

  // The take as it is kept, null where there is none or it is of another scope.
  async function get({id, scope}) {
    const record = await run(['takes'], 'readonly', store => store('takes').get(id))
    if (!record || record.scope !== scope) return null
    return openTake(id, record)
  }

  async function put(take) {
    const record = await sealTake(take)
    await run(['takes'], 'readwrite', store => void store('takes').put(record, take.id))
  }

  // Reads, changes and writes one take, one at a time.
  const change = (of, work) =>
    alone(of.id, async () => {
      const take = await get(of)
      if (!take) return null
      const next = work(take)
      if (next) await put(next)
      return next ?? take
    })

  // Another tab holds the lock of a take that it records.
  async function recording(id) {
    if (live.has(id)) return true
    if (!locks) return false
    return locks.request(`${database}:${id}`, {ifAvailable: true}, lock => !lock)
  }
  function hold(id) {
    if (!locks) return Promise.resolve(void live.set(id, () => {}))
    return new Promise((granted, reject) => {
      locks
        .request(`${database}:${id}`, () => {
          granted(undefined)
          return new Promise(release => live.set(id, release))
        })
        .catch(reject)
    })
  }
  function release(id) {
    live.get(id)?.(undefined)
    live.delete(id)
  }

  async function drop(id) {
    await run(['takes', 'pieces'], 'readwrite', store => {
      store('takes').delete(id)
      const all = store('pieces').getAllKeys()
      all.onsuccess = () => {
        for (const key of all.result) if (String(key).startsWith(id + '/')) store('pieces').delete(key)
      }
    })
    release(id)
  }

  const ended = (take, reason) => ({
    ...take,
    state: 'here',
    reason: reason ?? take.reason,
    stoppedAt: clock.now(),
    duration: take.duration ?? Math.max(0, (take.lastAt - take.startedAt) / 1000)
  })

  async function start(fields) {
    const take = {
      note: null,
      anchor: null,
      name: 'Recording',
      mode: 'microphone',
      mime: fields.mode === 'screen' ? 'video/webm' : 'audio/webm',
      sound: {microphone: false, shared: false},
      draftText: '',
      ...fields,
      id: newId(),
      upload: newId(),
      file: newId(),
      block: newId(),
      startedAt: clock.now(),
      lastAt: clock.now(),
      stoppedAt: null,
      pieces: 0,
      bytes: 0,
      duration: null,
      state: 'recording',
      reason: null
    }
    try {
      await hold(take.id)
      await put(take)
    } catch {
      release(take.id)
      throw refused('not_kept')
    }
    return take
  }

  async function push(of, value) {
    const bytes = new Uint8Array(value instanceof Blob ? await value.arrayBuffer() : value)
    return alone(of.id, async () => {
      const take = await get(of)
      if (!take || take.stoppedAt !== null) return take
      if (bytes.length === 0) return take
      if (take.bytes + bytes.length > limit) return full(take)
      const index = take.pieces,
        at = clock.now()
      const next = {...take, pieces: index + 1, bytes: take.bytes + bytes.length, lastAt: at}
      const piece = {
        take: take.id,
        index,
        length: bytes.length,
        at,
        sha: await raw(bytes),
        box: await seal(take.id, index, bytes)
      }
      const record = await sealTake(next)
      try {
        await run(['takes', 'pieces'], 'readwrite', store => {
          store('pieces').put(piece, `${take.id}/${index}`)
          store('takes').put(record, take.id)
        })
      } catch {
        return full(take)
      }
      return next
    })
  }

  // The pieces before stand. Where even the record is refused, the take is found again as unfinished.
  async function full(take) {
    const next = ended(take, 'full')
    await put(next).catch(() => {})
    release(take.id)
    return next
  }

  async function stop(of) {
    const take = await change(of, now => (now.stoppedAt === null ? ended(now, null) : null))
    release(of.id)
    return take
  }

  // Every take of the database, sealed as it is kept.
  async function all() {
    let ids
    const records = await run(['takes'], 'readonly', store => {
      const keys = store('takes').getAllKeys()
      keys.onsuccess = () => (ids = keys.result)
      return store('takes').getAll()
    })
    return {ids, records}
  }

  async function list(scope) {
    const {ids, records} = await all()
    const found = []
    for (const [i, record] of records.entries()) {
      if (record.scope !== scope) continue
      const id = ids[i]
      let take
      try {
        take = await openTake(id, record)
      } catch {
        continue
      }
      if (take.stoppedAt === null) {
        if (await recording(id)) take.state = 'recording'
        else if (clock.now() - take.startedAt > keep) {
          await drop(id)
          continue
        } else take.state = 'recoverable'
      }
      found.push(take)
    }
    return found.sort((a, b) => a.startedAt - b.startedAt)
  }

  // The bytes from one place to another, of a take or of one that old() gave.
  async function read(of, from, to) {
    const earlier = olds.get(of.id)
    const take = earlier ? null : await get(of)
    if (!earlier && !take) return null
    const count = earlier ? earlier.count : take.pieces
    const parts = []
    let at = 0
    for (let index = 0; index < count && at < to; index++) {
      let bytes
      if (earlier) bytes = await earlier.piece(index)
      else {
        const piece = await run(['pieces'], 'readonly', store => store('pieces').get(`${of.id}/${index}`))
        bytes = await unseal(of.id, index, piece.box)
      }
      if (at + bytes.length > from) parts.push(bytes.subarray(Math.max(0, from - at), to - at))
      at += bytes.length
    }
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) {
      out.set(part, offset)
      offset += part.length
    }
    return out
  }

  // used: every copy that is kept here. left: what the take that records may still take.
  async function room() {
    const current = [...live.keys()].at(-1)
    const {ids, records} = await all()
    let used = 0,
      taken = 0
    for (const [i, record] of records.entries()) {
      const {bytes} = await openTake(ids[i], record).catch(() => ({bytes: 0}))
      used += bytes
      if (ids[i] === current) taken = bytes
    }
    return {used, left: Math.max(0, limit - taken)}
  }

  const retire = of =>
    alone(of.id, async () => {
      const take = await get(of)
      if (!take) return
      if (take.state !== 'saved') throw refused('not_saved')
      await drop(take.id)
    })

  const remove = of =>
    alone(of.id, async () => {
      if (await get(of)) await drop(of.id)
    })

  // Today's recovery copies. They are read and never written.
  async function old(recordingKey) {
    const db = await openExisting(OLD)
    if (!db) return []
    const all = async (table, method) => {
      const tx = db.transaction([table], 'readonly')
      const finished = done(tx)
      const request = tx.objectStore(table)[method]()
      await finished
      return request.result
    }
    const one = async (table, key) => {
      const tx = db.transaction([table], 'readonly')
      const finished = done(tx)
      const request = tx.objectStore(table).get(key)
      await finished
      return request.result
    }
    const names = await all('takes', 'getAllKeys')
    if (!/^[\w-]{43}$/.test(recordingKey ?? '')) return names.map(([, id]) => ({id, locked: true}))
    const secret = Uint8Array.from(atob(recordingKey.replaceAll('-', '+').replaceAll('_', '/') + '='), c =>
      c.charCodeAt(0)
    )
    const key = await keys.subtle.importKey('raw', secret, 'AES-GCM', false, ['decrypt'])
    const digest = await keys.subtle.digest('SHA-256', encoder.encode('luma.recording.owner.v1|' + recordingKey))
    const owner = btoa(String.fromCharCode(...new Uint8Array(digest)))
    const plain = async (id, index, {iv, box}) => {
      const additionalData = encoder.encode(`luma.recording.v1|${owner}|${id}|${index}`)
      return new Uint8Array(await keys.subtle.decrypt({name: 'AES-GCM', iv, additionalData}, key, box))
    }
    const chunks = await all('chunks', 'getAllKeys')
    const found = []
    for (const name of names) {
      const [of, id] = name
      if (of !== owner) continue
      let meta
      try {
        meta = JSON.parse(decoder.decode(await plain(id, -1, await one('takes', name))))
      } catch {
        continue
      }
      olds.set(id, {
        count: meta.count,
        piece: async index => {
          const place = chunks.find(([a, b, c]) => a === owner && b === id && c === index)
          return plain(id, index, await one('chunks', place))
        }
      })
      found.push({
        id,
        name: meta.name,
        mode: meta.video ? 'screen' : 'microphone',
        mime: meta.type,
        startedAt: Number(id.slice(0, 13)),
        stoppedAt: null,
        pieces: meta.count,
        bytes: meta.bytes,
        state: 'recoverable',
        reason: null
      })
    }
    return found
  }

  const journal = Object.freeze({start, push, stop, list, read, room, retire, remove, old, limit})
  inner.set(journal, {get, change, recording})
  return journal
}

// The door did not answer in its three tries.
const lost = Symbol('lost')

export function createTakeFlow({journal, link, clock}) {
  const {get, change, recording} = inner.get(journal)
  const listeners = new Set(),
    running = new Map(),
    reserving = new Map(),
    // The state that was told last of each take.
    told = new Map()

  const tell = take => {
    // The journal ends a full take by itself, so the step on the way is told here.
    if (told.get(take.id) === 'recording' && take.state === 'here') tell({...take, state: 'finalising'})
    told.set(take.id, take.state)
    for (const listener of listeners) {
      try {
        listener({...take})
      } catch {}
    }
    return take
  }
  const set = async (take, fields) => {
    const next = await change(take, now => ({...now, ...fields}))
    return next && tell(next)
  }

  async function ask(call) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const answer = await call()
        if (answer?.code !== 'coordinator_offline') return answer
      } catch {}
      if (attempt < 2) await clock.sleep(500 << attempt)
    }
    throw lost
  }

  const soundOf = take => !!(take.sound.microphone || take.sound.shared)
  const request = (take, file) => ({
    upload: take.upload,
    file: take.file,
    note: take.note,
    name: take.name,
    mime: take.mime,
    size: null,
    raw: null,
    pieces: null,
    anchor: take.anchor,
    sound: soundOf(take),
    duration: null,
    block: take.block,
    ...file
  })

  // A note where the take has none.
  async function placed(take) {
    if (take.note) return take
    const note = await link.note()
    return set(take, {note, made: true})
  }

  // The block is reserved while the take goes on. What fails here is met again at Stop.
  async function reserve(take) {
    try {
      const now = await placed(take)
      if (now && now.stoppedAt === null) await link.begin(request(now))
    } catch {}
  }

  const reasonOf = code => (code === 'invalid_input' ? 'full' : 'not_found')
  const fail = (take, reason) => set(take, {state: 'failed', reason})

  // The row of the upload, brought to where its pieces can go. It is asked before every begin.
  async function row(take, file) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const status = await ask(() => link.status({upload: take.upload}))
      if (status.ok && status.state !== 'reserved') return status
      if (!status.ok && status.code !== 'not_found') return status
      try {
        const begun = await link.begin(request(take, file))
        if (begun.ok) return begun.state === 'paused' ? await ask(() => link.status({upload: take.upload})) : {...begun}
        if (begun.code !== 'coordinator_offline' && begun.code !== 'key_reused') return begun
      } catch {}
      if (attempt < 2) await clock.sleep(500 << attempt)
    }
    throw lost
  }

  async function transfer(take) {
    const bytes = await journal.read(take, 0, take.bytes)
    const parts = []
    for (let at = 0; at < bytes.length; at += chunkSize) parts.push(bytes.subarray(at, at + chunkSize))
    const digests = await Promise.all(parts.map(part => raw(part)))
    const whole = await raw(bytes)
    const file = {size: bytes.length, raw: whole, pieces: parts.length, duration: take.duration}

    // Why the upload does not go on, or null.
    const stopped = async answer => {
      if (!answer.ok) return reasonOf(answer.code)
      if (answer.state === 'paused') return answer.reason
      return answer.state === 'discarded' ? 'not_found' : null
    }
    const status = () => ask(() => link.status({upload: take.upload}))

    let now = await row(take, file)
    let reason = await stopped(now)
    if (reason) return fail(take, reason)
    if (now.state !== 'done') {
      for (const [index, part] of parts.entries()) {
        if (now.got[index] === digests[index]) continue
        const data = btoa(Array.from(part, byte => String.fromCharCode(byte)).join(''))
        const answer = await ask(() => link.piece({upload: take.upload, index, data}))
        if (!answer.ok) {
          reason = (await stopped(await status())) ?? reasonOf(answer.code)
          return fail(take, reason)
        }
      }
      const finished = await ask(() => link.finish({upload: take.upload}))
      if (!finished.ok) {
        now = await status()
        if (now.state !== 'done') return fail(take, (await stopped(now)) ?? reasonOf(finished.code))
      }
    }
    // Read back before it is told as saved. Until then nothing may retire the local copy.
    const kept = await ask(() => link.file({file: take.file, index: 0}))
    if (kept.ok === false || kept.pieces !== parts.length || kept.raw !== whole)
      return set(take, {state: 'here', reason: 'offline'})
    return set(take, {state: 'saved', reason: take.reason === 'full' ? 'full' : null})
  }

  async function send(take) {
    await reserving.get(take.id)
    let now = await get(take)
    if (!now || now.bytes === 0) return now
    // A take that was full ended without the flow. Its listeners still think that it records.
    if (told.get(now.id) === 'recording') tell(now)
    try {
      // A page that closed while it sent left this behind.
      if (now.state === 'sending') await set(now, {state: 'here'})
      await set(now, {state: 'sending', reason: now.reason === 'full' ? 'full' : null})
      now = await get(take)
      return now && (await transfer(await placed(now)))
    } catch {
      // Whatever broke, the pieces stay and resume tries again. A take that was removed meanwhile gives null.
      return set(take, {state: 'here', reason: 'offline'})
    }
  }

  // One piece of work at a time for one take. A second caller gets the answer of the first.
  function once(take, work) {
    let mine = running.get(take.id)
    if (!mine) {
      mine = work().finally(() => running.delete(take.id))
      running.set(take.id, mine)
    }
    return mine
  }

  async function finalise(take) {
    let now = await get(take)
    if (!now) return null
    if (now.state === 'saved' || now.state === 'failed') return now
    if (now.state === 'recording') {
      // Without an end and not recorded here: it was found again.
      tell({...now, state: 'finalising'})
      now = await journal.stop(now)
      if (now) tell(now)
    }
    return now && send(now)
  }

  const stop = take => once(take, () => finalise(take))

  return Object.freeze({
    async start({note = null, anchor = null, mode, ...fields}) {
      const take = tell(await journal.start({...fields, note, anchor, mode}))
      reserving.set(take.id, reserve(take))
      return take
    },

    stop,

    async resume(scope) {
      for (const take of await journal.list(scope)) {
        if (take.state === 'saved') tell(take)
        else if (take.state === 'recoverable') {
          if (await recording(take.id)) continue
          tell(take)
          await stop(take)
        } else if (take.state === 'here' || take.state === 'sending') await stop(take)
      }
    },

    async choose(take, choice) {
      const {choice: what, note} = typeof choice === 'string' ? {choice, note: undefined} : choice
      await reserving.get(take.id)
      await running.get(take.id)
      let now = await get(take)
      if (!now) return null
      if (what === 'delete') {
        // A saved take gives up its copy alone. The file stays in its note.
        if (now.state !== 'saved') {
          try {
            await ask(() => link.choose({upload: now.upload, choice: 'discard'}))
          } catch {}
          // The store of the page removes a note offline too, so this does not hang on the coordinator.
          try {
            if (now.made) await link.drop({note: now.note})
          } catch {}
        }
        await journal.remove(now)
        return null
      }
      if (now.state !== 'failed') return now
      if (what === 'keep') return now
      return once(now, async () => {
        const change = what === 'file' ? {choice: 'attach', note: now.note} : {choice: what, note}
        if (what === 'restore' || what === 'attach' || what === 'file') {
          let answer
          try {
            answer = await ask(() => link.choose({upload: now.upload, ...change}))
          } catch {
            return now
          }
          // Where nothing was reserved yet, the next begin names the note.
          if (!answer.ok && !(what === 'attach' && answer.code === 'not_found')) return now
          if (what === 'attach') now = (await set(now, {note, made: false, anchor: null})) ?? now
        }
        return send(now)
      })
    },

    on(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  })
}
