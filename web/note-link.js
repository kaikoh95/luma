// @ts-check
// Contract 5.11, 6: how a page reaches the notes of the coordinator. noteLink is the link of createReplica over the
// door, openNotes makes the copy and enrols the device, and clearNotes and unsentNotes are for a sign-out.
import * as vault from './workspace-crypto.js'
import {createReplica, indexedStore} from './workspace-replica.js'
import {clearKept} from './universe-now.js'

const BODY_BYTES = 550000,
  PART_CHARS = 380000,
  PART_TRIES = 3

const encoder = new TextEncoder()
const bytesOf = value => encoder.encode(JSON.stringify(value)).length
const refusal = code => ({ok: false, code})

// ---------------------------------------------------------------- SPAN (Contract 5.11, 2)
// hub/workspace-texts.js makes the same with node:crypto, and a page can load no file of hub/.
const textSha = text => vault.raw(encoder.encode(JSON.stringify(text)))

export async function spanOf(before, after) {
  const most = Math.min(before.length, after.length)
  let start = 0,
    tail = 0
  while (start < most && before[start] === after[start]) start++
  while (tail < most - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  return {
    of: await textSha(before),
    start,
    end: before.length - tail,
    text: after.slice(start, after.length - tail),
    sha: await textSha(after)
  }
}

// An edit with its texts as SPANs: on.text is named by its own hash, which the store knows where it has that text,
// and fields.text is the change of it. The same edit where on has no text.
async function shortened(edit) {
  const {change, on} = edit
  if (typeof on?.text !== 'string') return edit
  const next = change.fields?.text
  return {
    ...edit,
    change:
      typeof next === 'string' ? {...change, fields: {...change.fields, text: await spanOf(on.text, next)}} : change,
    on: {...on, text: await spanOf(on.text, on.text)}
  }
}

// The JSON of an edit in parts: each of at most 380,000 characters, in a body of at most 550,000 bytes, and no
// surrogate pair cut in two.
function cut(text, frame) {
  const parts = []
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + PART_CHARS)
    for (;;) {
      const code = text.charCodeAt(end - 1)
      if (end < text.length && code >= 0xd800 && code <= 0xdbff) end--
      const size = bytesOf(text.slice(at, end))
      if (size + frame <= BODY_BYTES) break
      end = at + Math.floor(((end - at) * (BODY_BYTES - frame)) / size)
    }
    parts.push(text.slice(at, end))
    at = end
  }
  return parts
}

// ---------------------------------------------------------------- the link of createReplica
export function noteLink({client, device}) {
  // A refusal of the door is an answer. No answer, and an answer to slow down, are thrown: the copy tries again.
  async function door(entry, input, long) {
    try {
      return await client.call(entry, input, {once: true, long})
    } catch (error) {
      if (error.code && error.code !== 'unreachable' && error.status !== 429) return refusal(error.code)
      throw error
    }
  }

  async function part(input) {
    for (let tries = 1; ; tries++) {
      try {
        return await door('notes.part', input, 'file')
      } catch (error) {
        if (tries === PART_TRIES) throw error
      }
    }
  }

  async function send(edit) {
    const input = {device, edit, parts: null}
    if (bytesOf({entry: 'notes.submit', input}) <= BODY_BYTES) return door('notes.submit', input, 'file')
    const {operation} = edit
    const frame = bytesOf({entry: 'notes.part', input: {device, operation, index: 999, count: 999, text: ''}})
    const texts = cut(JSON.stringify(edit), frame)
    // The door answers need where it lost a part: then all of them go once more.
    for (let round = 1; ; round++) {
      for (const [index, text] of texts.entries()) {
        const answer = await part({device, operation, index, count: texts.length, text})
        if (answer.ok === false) return answer
      }
      const answer = await door('notes.submit', {device, edit: {operation}, parts: texts.length}, 'file')
      if (!answer.need || round === 2) return answer
    }
  }

  return {
    async submit({operation, kind, id, base, change, on, line}) {
      const edit = {operation, kind, id, base, change, on, line}
      let answer = await send(await shortened(edit))
      // The store lacks a text that a SPAN named.
      if (answer.need === 'text') answer = await send(edit)
      if (answer.need) throw new Error('need_text')
      return answer
    },
    feed: ({cursor, line, more}) => door('notes.feed', {device, cursor, line, more}),
    acknowledge: cursor => door('notes.acknowledge', {device, cursor})
  }
}

// ---------------------------------------------------------------- what this browser keeps beside the copies
// records: one for each scope of a shell. copies: every copy that was opened and still holds something, under the
// name of its database. marks: a clear that has begun and not ended.
const TABLES = ['records', 'copies', 'marks']

// The database, or null where there is none and none is to be made.
function control(name, make) {
  return new Promise((resolve, reject) => {
    const request = make ? indexedDB.open(name, 1) : indexedDB.open(name)
    request.onupgradeneeded = () => {
      if (!make) return request.transaction?.abort()
      for (const table of TABLES) request.result.createObjectStore(table)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = event => {
      event?.preventDefault?.()
      if (make) reject(request.error)
      else if (request.error?.name === 'AbortError') resolve(null)
      else reject(request.error)
    }
  })
}

// One transaction over one table. then(table) makes the requests, and its answer is read when all are stored.
function run(db, name, mode, then) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([name], mode, {durability: 'strict'})
    const result = then(tx.objectStore(name))
    tx.oncomplete = () => resolve(result?.())
    tx.onabort = () => reject(tx.error ?? new Error('not_stored'))
  })
}
const get = (db, name, key) =>
  run(db, name, 'readonly', table => {
    const found = table.get(key)
    return () => found.result
  })
const all = (db, name) =>
  run(db, name, 'readonly', table => {
    const keys = table.getAllKeys(),
      values = table.getAll()
    return () => keys.result.map((key, i) => [key, values.result[i]])
  })
const put = (db, name, key, value) => run(db, name, 'readwrite', table => void table.put(value, key))
const remove = (db, name, key) => run(db, name, 'readwrite', table => void table.delete(key))

const copyName = (database, {account, workspace}) => `${database}/${JSON.stringify([account, workspace])}`
// A store keeps its connection open, so there is one for each copy.
const stores = new Map()
function copyStore(name) {
  let store = stores.get(name)
  if (!store) stores.set(name, (store = indexedStore(name)))
  return store
}

// Clears the copies that of() picks and drops the record of each scope of which nothing is left. -> the edits left.
async function clearCopies(db, database, of) {
  let left = 0
  const records = await all(db, 'records')
  for (const [name, copy] of await all(db, 'copies')) {
    if (!of(name, copy)) continue
    const kept = (await copyStore(name).clear()).left
    left += kept
    if (!kept) await remove(db, 'copies', name)
  }
  const copies = await all(db, 'copies')
  for (const [scope, record] of records) {
    const name = copyName(database, record)
    const there = copies.some(([other, copy]) => other === name || copy.scope === scope)
    if (!there && of(name, {...record, scope})) await remove(db, 'records', scope)
  }
  return left
}

export async function clearNotes({database = 'luma.notes', scope = null} = {}) {
  let left = 0
  // The kept names of the Universes go with the copies.
  clearKept()
  try {
    const db = await control(database, false)
    if (!db) return {left}
    try {
      const mark = JSON.stringify(scope)
      await put(db, 'marks', mark, {scope})
      const record = scope === null ? null : await get(db, 'records', scope)
      const own = record && copyName(database, record)
      left = await clearCopies(db, database, (name, copy) => scope === null || copy.scope === scope || name === own)
      await remove(db, 'marks', mark)
    } finally {
      db.close()
    }
  } catch {
    // It never stops a sign-out. The mark stays, and the next openNotes does it.
    console.error('notes_clear_failed')
  }
  return {left}
}

export async function unsentNotes({database = 'luma.notes'} = {}) {
  const db = await control(database, false)
  if (!db) return 0
  try {
    let count = 0
    // load() gives the sealed entries: none is opened.
    for (const [name] of await all(db, 'copies')) count += (await copyStore(name).load()).outbox.length
    return count
  } finally {
    db.close()
  }
}

// ---------------------------------------------------------------- the copy of a page
export async function openNotes({shell, client, clock, database = 'luma.notes'}) {
  const scope = shell.scope(),
    portal = shell.surface === 'portal'
  const ending = new AbortController()
  let disposed = false,
    signedOut = false
  // Nothing is asked for a page that was closed, for another scope, or after the second not_connected.
  const over = () => disposed || signedOut || shell.scope() !== scope
  const scoped = {
    call(entry, input, options) {
      if (over()) return Promise.reject(Object.assign(new Error('closed'), {code: 'closed'}))
      return client.call(entry, input, {...options, signal: ending.signal})
    }
  }

  const db = await control(database, true)
  try {
    for (const [, mark] of await all(db, 'marks')) await clearNotes({database, scope: mark.scope})
    let record = await get(db, 'records', scope)
    const self = portal ? shell.state()?.self : null
    const wanted = (portal ? self : null) ?? record?.device ?? (portal ? null : 'app-' + crypto.randomUUID())
    if (!wanted) throw new Error('not_connected')

    async function enrol(device) {
      const pair = record ?? (await vault.deviceKeys())
      const {publicKey, privateKey} = pair
      let answer
      try {
        answer = await scoped.call('notes.enrol', {device, publicKey}, {once: true})
      } catch (error) {
        if (error.code !== 'not_connected') throw error
        answer = refusal(error.code)
      }
      if (answer.ok) {
        record = {device, account: answer.account, workspace: answer.workspace, publicKey, privateKey}
        const stored = await control(database, true)
        try {
          await put(stored, 'records', scope, record)
        } finally {
          stored.close()
        }
      }
      return answer
    }
    const signInAgain = () => shell.toast('Sign in again', true)

    if (!record) {
      const answer = await enrol(wanted)
      if (!answer.ok) {
        if (answer.code === 'not_connected') signInAgain()
        throw Object.assign(new Error(answer.code), {code: answer.code})
      }
    } else if (record.device !== wanted) {
      // A new pairing of this browser. Without an answer the copy opens as it was.
      await enrol(wanted).catch(() => {})
    }
    // The device of now, also where the record still has an older one: the door takes no other.
    const device = wanted,
      {account, workspace, publicKey, privateKey} = record

    // Another account in this browser: nothing of the one before stays here but what it has not sent.
    // One that fails is tried again at the next openNotes, which asks the same.
    await clearCopies(db, database, (name, copy) => copy.account !== account).catch(() =>
      console.error('notes_clear_failed')
    )
    const name = copyName(database, record)
    await put(db, 'copies', name, {scope, account, workspace})

    // Once at a time and never in a loop: after not_connected one enrolment and one more try.
    let enrolled = 0,
      /** @type {Promise<boolean> | null} */
      enrolling = null,
      replica
    async function signOut() {
      if (signedOut) return
      signedOut = true
      await clearNotes({database, scope})
      await replica.open()
      signInAgain()
    }
    function enrolAgain() {
      enrolling ??= enrol(device)
        .then(async answer => {
          if (answer.ok) enrolled++
          else if (answer.code === 'not_connected') await signOut()
          return answer.ok === true
        })
        // No answer: nothing is known, and the next not_connected asks again.
        .catch(() => false)
        .finally(() => (enrolling = null))
      return enrolling
    }
    const guarded =
      call =>
      async (...args) => {
        if (over()) return refusal('not_connected')
        const before = enrolled
        try {
          let answer = await call(...args)
          if (answer.code !== 'not_connected') return answer
          if (before === enrolled && !(await enrolAgain())) return answer
          answer = await call(...args)
          if (answer.code === 'not_connected') await signOut()
          return answer
        } catch (error) {
          if (over()) return refusal('not_connected')
          throw error
        }
      }

    const link = noteLink({client: scoped, device})
    replica = createReplica({
      store: copyStore(name),
      link: {
        submit: guarded(link.submit),
        feed: guarded(link.feed),
        acknowledge: guarded(link.acknowledge)
      },
      device: {id: device, publicKey, privateKey},
      account,
      workspace,
      newId: () => crypto.randomUUID()
    })
    await replica.open()
    return {
      replica,
      device,
      account,
      workspace,
      // So that the page does not show a cleared copy as a list without notes.
      signedOut: () => signedOut,
      dispose() {
        disposed = true
        ending.abort(Object.assign(new Error('closed'), {code: 'closed'}))
      }
    }
  } finally {
    db.close()
  }
}
