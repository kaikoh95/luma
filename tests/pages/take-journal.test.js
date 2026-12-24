import {beforeEach, test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createTakeFlow, createTakeJournal, takeActions} from '../../web/take-journal.js'
import {clock} from '../support/clock.js'
import {fakeIndexedDB} from '../support/indexed-db.js'

const day = 24 * 60 * 60 * 1000,
  chunk = 384 * 1024
let idb
beforeEach(() => {
  idb = fakeIndexedDB()
  globalThis.indexedDB = idb
})

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const bytesOf = (size, value) => new Uint8Array(size).fill(value)

// The door entries as Contract 4G says they answer, as far as a take asks. cut() loses one call, before or after
// its work, and everything after it until online().
function coordinator() {
  const uploads = new Map(),
    files = new Map(),
    notes = new Map(),
    calls = [],
    state = {offline: false, cut: null, fullNote: false, unreadable: false, raw: null}
  let made = 0
  const answer = value => ({ok: true, ...value})
  const no = code => ({ok: false, code})
  const entry = (name, work) => async request => {
    calls.push([name, structuredClone(request)])
    const cut = state.cut
    const hit = cut?.name === name && (cut.index === undefined || cut.index === request.index)
    if (hit && cut.when === 'before') Object.assign(state, {offline: true, cut: null})
    if (state.offline) throw new TypeError('lost')
    const result = await work(request)
    if (hit) {
      state.offline = true
      state.cut = null
      throw new TypeError('lost')
    }
    return result
  }
  const got = row => row.got.slice()
  const link = {
    note: entry('note', () => {
      const id = 'note_' + ++made
      notes.set(id, {text: '', files: []})
      return id
    }),
    drop: entry('drop', ({note}) => {
      const there = notes.get(note)
      if (there && !there.text && !there.files.length) notes.delete(note)
      return answer({})
    }),
    begin: entry('begin', request => {
      const row = uploads.get(request.upload)
      const note = notes.get(row?.note ?? request.note)
      if (!note) return no('not_found')
      if (!row) {
        if (state.fullNote) return no('invalid_input')
        const reserved = request.size === null
        const fresh = {...request, got: Array(request.pieces ?? 0).fill(null), pieces_: null, data: [], reason: null}
        fresh.state = note.deleted ? (reserved ? 'reserved' : 'paused') : reserved ? 'reserved' : 'open'
        if (note.deleted) fresh.reason = 'note_deleted'
        uploads.set(request.upload, fresh)
        return answer({state: fresh.state, got: got(fresh)})
      }
      if (row.state !== 'reserved' || request.size === null) return no('key_reused')
      if (request.note !== row.note || request.block !== row.block) return no('key_reused')
      Object.assign(row, request, {got: Array(request.pieces).fill(null), state: note.deleted ? 'paused' : 'open'})
      row.reason = note.deleted ? 'note_deleted' : null
      return answer({state: row.state, got: got(row)})
    }),
    status: entry('status', ({upload}) => {
      const row = uploads.get(upload)
      return row ? answer({state: row.state, reason: row.reason, got: got(row)}) : no('not_found')
    }),
    piece: entry('piece', ({upload, index, data}) => {
      const row = uploads.get(upload)
      if (row.state !== 'open') return no('invalid_input')
      const bytes = Buffer.from(data, 'base64')
      row.data[index] = bytes
      row.got[index] = sha(bytes)
      return answer({got: got(row)})
    }),
    finish: entry('finish', ({upload}) => {
      const row = uploads.get(upload)
      if (row.state === 'done') return answer({revision: 1, n: 1})
      if (row.state !== 'open') return no('invalid_input')
      if (state.unreadable && row.reason !== 'unreadable_media') {
        Object.assign(row, {state: 'paused', reason: 'unreadable_media'})
        return no('invalid_input')
      }
      const whole = Buffer.concat(row.data)
      assert.equal(sha(whole), row.raw)
      assert.equal(whole.length, row.size)
      files.set(row.file, {raw: row.raw, pieces: row.pieces, block: row.block, note: row.note, whole})
      notes.get(row.note).files.push(row.file)
      row.state = 'done'
      return answer({revision: 1, n: 1})
    }),
    choose: entry('choose', ({upload, choice, note}) => {
      const row = uploads.get(upload)
      if (!row) return no('not_found')
      if (choice === 'discard') {
        row.state = 'discarded'
        return answer({state: row.state})
      }
      const id = choice === 'attach' ? note : row.note
      if (!notes.has(id) || notes.get(id).deleted) return no('invalid_input')
      const same = id === row.note && row.reason === 'unreadable_media' && choice === 'attach'
      Object.assign(row, {
        note: id,
        state: row.size === null ? 'reserved' : 'open',
        reason: same ? 'unreadable_media' : null
      })
      return answer({state: row.state})
    }),
    file: entry('file', ({file}) => {
      const there = files.get(file)
      return there ? {index: 0, pieces: there.pieces, raw: state.raw ?? there.raw, data: ''} : no('not_found')
    })
  }
  return {
    link,
    uploads,
    files,
    notes,
    calls,
    state,
    of: name => calls.filter(call => call[0] === name).map(call => call[1]),
    online: () => (state.offline = false)
  }
}

// A page: its journal and flow over the database. A second one of the same name is the page after a reload.
let databases = 0
function world() {
  const time = clock({at: 1_000_000}),
    door = coordinator(),
    database = 'takes.' + ++databases
  let ids = 0
  const newId = () => 'id_' + ++ids
  const page = (options = {}) => {
    const journal = createTakeJournal({database, clock: time, newId, locks: null, ...options})
    const flow = createTakeFlow({journal, link: door.link, clock: time})
    const states = [],
      seen = []
    flow.on(take => {
      seen.push(take)
      if (states.at(-1) !== take.state) states.push(take.state)
    })
    return {journal, flow, states, seen}
  }
  // Waits for work that may sleep between its tries.
  const run = async work => {
    let done = false
    const settled = work.finally(() => (done = true))
    settled.catch(() => {})
    while (!done) await time.advance(500)
    return settled
  }
  // Waits for the reservation that start() leaves running.
  const reserved = async take => {
    while (!door.uploads.has(take.upload)) await new Promise(done => setImmediate(done))
  }
  return {time, door, database, page, run, reserved}
}

const fields = {scope: 'account_1/workspace_1', name: 'Take.webm', mime: 'audio/webm', sound: {microphone: true}}

// A take that was started through the flow and has two pieces, the second of the coordinator's two.
async function recorded(w, page, {note = null, sizes = [chunk, 10]} = {}) {
  const take = await page.flow.start({note, anchor: null, mode: 'microphone', ...fields})
  for (const [i, size] of sizes.entries()) await page.journal.push(take, bytesOf(size, i + 1))
  return take
}
const wholeOf = (sizes = [chunk, 10]) => Buffer.concat(sizes.map((size, i) => Buffer.from(bytesOf(size, i + 1))))
const allowed = {
  recording: ['finalising'],
  finalising: ['here'],
  here: ['sending'],
  sending: ['saved', 'here', 'failed'],
  recoverable: ['finalising'],
  failed: ['sending'],
  saved: []
}
const stepsAreAllowed = states => {
  for (let i = 1; i < states.length; i++)
    assert.ok(allowed[states[i - 1]].includes(states[i]), `${states[i - 1]} -> ${states[i]}`)
}
const oneFileOneBlock = (w, take) => {
  assert.equal(w.door.files.size, 1)
  const file = w.door.files.get(take.file)
  assert.equal(file.block, take.block)
  assert.equal(sha(file.whole), sha(wholeOf()))
  assert.equal(w.door.uploads.size, 1)
}

test('over a journal in memory and a scripted link: cut before and after each piece, before and after finish and before its answer. One file, one block, equal sha', async () => {
  for (const cut of [
    {name: 'piece', index: 0, when: 'before'},
    {name: 'piece', index: 0, when: 'after'},
    {name: 'piece', index: 1, when: 'before'},
    {name: 'piece', index: 1, when: 'after'},
    {name: 'finish', when: 'before'},
    {name: 'finish', when: 'after'}
  ]) {
    const w = world(),
      first = w.page()
    const take = await recorded(w, first)
    w.door.state.cut = cut
    const stopped = await w.run(first.flow.stop(take))
    assert.equal(stopped.state, 'here', JSON.stringify(cut))
    assert.equal(stopped.reason, 'offline')
    w.door.online()
    const again = w.page()
    await w.run(again.flow.resume(fields.scope))
    const [now] = await again.journal.list(fields.scope)
    assert.equal(now.state, 'saved', JSON.stringify(cut))
    oneFileOneBlock(w, take)
    stepsAreAllowed([...first.states, ...again.states])
  }
})

test('a piece that the coordinator has is not sent again', async () => {
  const w = world(),
    first = w.page()
  const take = await recorded(w, first)
  w.door.state.cut = {name: 'piece', index: 0, when: 'after'}
  await w.run(first.flow.stop(take))
  w.door.online()
  w.door.calls.length = 0
  await w.run(w.page().flow.resume(fields.scope))
  assert.deepEqual(
    w.door.of('piece').map(call => call.index),
    [1]
  )
})

test('a call that is not answered is tried three times, 500 ms doubled', async () => {
  const w = world(),
    page = w.page()
  const take = await recorded(w, page)
  const times = []
  w.door.link.status = async () => {
    times.push(w.time.now())
    throw new TypeError('lost')
  }
  const from = w.time.now()
  let done = false
  const work = page.flow.stop(take).finally(() => (done = true))
  while (!done) await w.time.advance(100)
  await work
  assert.equal(times.length, 3)
  assert.ok(times[0] >= from)
  assert.equal(times[1] - times[0], 500)
  assert.equal(times[2] - times[1], 1000)
})

test('stop twice, and stop with a reload between: one take', async () => {
  const w = world(),
    first = w.page()
  const take = await recorded(w, first)
  await w.run(Promise.all([first.flow.stop(take), first.flow.stop(take)]))
  const again = w.page()
  await w.run(again.flow.stop(take))
  assert.equal((await again.journal.list(fields.scope)).length, 1)
  assert.equal(w.door.of('finish').length, 1)
  oneFileOneBlock(w, take)
})

test('every step of the states and no other. Each failure has its reason and one named action, and nothing goes to another note by itself', async () => {
  const w = world(),
    page = w.page()
  const take = await recorded(w, page)
  const note = () => w.door.notes.values().next().value
  await w.reserved(take)
  note().deleted = true
  const failed = await w.run(page.flow.stop(take))
  assert.equal(failed.state, 'failed')
  assert.equal(failed.reason, 'note_deleted')
  assert.deepEqual(takeActions.note_deleted, ['restore', 'attach', 'keep', 'delete'])
  assert.equal(w.door.files.size, 0)
  assert.equal(w.door.of('choose').length, 0)
  assert.equal(w.door.notes.size, 1)
  note().deleted = false
  const saved = await w.run(page.flow.choose(failed, 'restore'))
  assert.equal(saved.state, 'saved')
  assert.equal(saved.note, failed.note)
  assert.deepEqual(page.states, ['recording', 'finalising', 'here', 'sending', 'failed', 'sending', 'saved'])
  stepsAreAllowed(page.states)
})

test('a lost right is told as not_found, with sign in again and keep on this device', async () => {
  const w = world(),
    page = w.page()
  const take = await recorded(w, page)
  await w.reserved(take)
  w.door.link.status = async () => ({ok: false, code: 'not_connected'})
  const failed = await w.run(page.flow.stop(take))
  assert.equal(failed.reason, 'not_found')
  assert.deepEqual(takeActions.not_found, ['signin', 'keep'])
  assert.equal((await page.journal.read(failed, 0, failed.bytes)).length, chunk + 10)
})

test('two takes in one note. A take of another account is not listed', async () => {
  const w = world(),
    page = w.page()
  w.door.notes.set('note_x', {text: 'words', files: []})
  const one = await recorded(w, page, {note: 'note_x'})
  await w.run(page.flow.stop(one))
  const two = await recorded(w, page, {note: 'note_x'})
  await w.run(page.flow.stop(two))
  assert.equal(w.door.files.size, 2)
  assert.notEqual(one.block, two.block)
  assert.equal(w.door.notes.size, 1)
  const other = await page.journal.start({...fields, scope: 'account_2/workspace_1', mode: 'microphone'})
  await page.journal.push(other, bytesOf(3, 9))
  assert.deepEqual(
    (await page.journal.list(fields.scope)).map(take => take.id),
    [one.id, two.id]
  )
  assert.equal(await page.journal.read({...other, scope: fields.scope}, 0, 3), null)
  w.door.calls.length = 0
  await w.run(w.page().flow.resume(fields.scope))
  assert.ok(w.door.calls.every(([, request]) => request?.upload !== other.upload))
})

test('full: the pieces before stand and make the whole prefix. The limit is one constant, 55 MiB', async () => {
  const w = world()
  const journal = createTakeJournal({database: w.database, clock: w.time, newId: () => 'one', locks: null})
  assert.deepEqual(await journal.room(), {used: 0, left: 57_671_680})
  const small = w.page({limit: 10})
  const take = await recorded(w, small, {sizes: [6, 4]})
  assert.deepEqual(await small.journal.room(), {used: 10, left: 0})
  const full = await small.journal.push(take, bytesOf(1, 7))
  assert.equal(full.state, 'here')
  assert.equal(full.reason, 'full')
  assert.equal(full.bytes, 10)
  assert.equal((await small.journal.push(take, bytesOf(1, 7))).bytes, 10)
  const saved = await w.run(small.flow.stop(take))
  assert.equal(saved.state, 'saved')
  assert.equal(sha(w.door.files.get(take.file).whole), sha(wholeOf([6, 4])))
  assert.deepEqual(small.states, ['recording', 'finalising', 'here', 'sending', 'saved'])
})

test('a piece that the browser refuses for room ends the take and keeps the pieces before it', async () => {
  const w = world(),
    page = w.page()
  const take = await recorded(w, page, {sizes: [6]})
  await w.reserved(take)
  idb.fail(w.database)
  const full = await page.journal.push(take, bytesOf(4, 2))
  assert.equal(full.reason, 'full')
  assert.equal(full.state, 'here')
  assert.deepEqual([...(await page.journal.read(take, 0, full.bytes))], [1, 1, 1, 1, 1, 1])
})

test('a database that refuses the first write says that the take is not kept on this device', async () => {
  const w = world(),
    page = w.page()
  await page.journal.list(fields.scope)
  await page.journal.start({...fields, mode: 'microphone'})
  idb.fail(w.database)
  await assert.rejects(page.journal.start({...fields, mode: 'microphone'}), {code: 'not_kept'})
})

test('an unfinished take goes after seven days, a stopped one never', async () => {
  const w = world(),
    page = w.page()
  const open = await page.journal.start({...fields, mode: 'microphone'})
  await page.journal.push(open, bytesOf(2, 1))
  const stopped = await page.journal.start({...fields, mode: 'microphone'})
  await page.journal.push(stopped, bytesOf(2, 1))
  await page.journal.stop(stopped)
  await w.time.advance(7 * day - 1)
  assert.equal((await w.page().journal.list(fields.scope)).length, 2)
  await w.time.advance(2)
  assert.deepEqual(
    (await w.page().journal.list(fields.scope)).map(take => take.id),
    [stopped.id]
  )
  await w.time.advance(1000 * day)
  assert.equal((await w.page().journal.list(fields.scope)).length, 1)
})

test('a take without an end is listed as recoverable after a reload, and resume saves it', async () => {
  const w = world()
  const take = await recorded(w, w.page())
  const again = w.page()
  assert.equal((await again.journal.list(fields.scope))[0].state, 'recoverable')
  await w.run(again.flow.resume(fields.scope))
  assert.deepEqual(again.states, ['recoverable', 'finalising', 'here', 'sending', 'saved'])
  oneFileOneBlock(w, take)
})

test('a take that another tab records is neither recoverable nor sent', async () => {
  const w = world()
  const locks = navigator.locks
  const first = w.page({locks})
  const take = await recorded(w, first)
  const second = w.page({locks})
  assert.equal((await second.journal.list(fields.scope))[0].state, 'recording')
  await w.run(second.flow.resume(fields.scope))
  assert.equal(w.door.of('finish').length, 0)
  await w.run(first.flow.stop(take))
  assert.equal(w.door.of('finish').length, 1)
})

test('the device key cannot be exported, and another page of the browser reads the take', async () => {
  const w = world(),
    made = []
  const keys = {
    subtle: {
      generateKey: async (...args) => {
        const key = await crypto.subtle.generateKey(...args)
        made.push(key)
        return key
      },
      encrypt: (...args) => crypto.subtle.encrypt(...args),
      decrypt: (...args) => crypto.subtle.decrypt(...args)
    },
    getRandomValues: array => crypto.getRandomValues(array)
  }
  const take = await recorded(w, w.page({keys}), {sizes: [4, 3]})
  assert.equal(made[0].extractable, false)
  await assert.rejects(crypto.subtle.exportKey('raw', made[0]))
  const again = w.page()
  assert.deepEqual([...(await again.journal.read(take, 2, 6))], [1, 1, 2, 2])
})

// A take of today's recorder, in the database that it makes.
async function todaysTake(secret, id) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', Buffer.from(secret, 'base64url'), 'AES-GCM', false, ['encrypt'])
  const owner = Buffer.from(
    await crypto.subtle.digest('SHA-256', encoder.encode('luma.recording.owner.v1|' + secret))
  ).toString('base64')
  const seal = async (index, bytes) => {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const additionalData = encoder.encode(`luma.recording.v1|${owner}|${id}|${index}`)
    return {iv, box: await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData}, key, bytes)}
  }
  const manifest = await seal(
    -1,
    encoder.encode(JSON.stringify({id, bytes: 5, count: 2, video: false, type: 'audio/webm', name: 'Old.webm'}))
  )
  const chunks = [await seal(0, bytesOf(3, 7)), await seal(1, bytesOf(2, 8))]
  await new Promise(done => {
    const open = indexedDB.open('luma.recordings.v1', 1)
    open.onupgradeneeded = () => {
      open.result.createObjectStore('takes')
      open.result.createObjectStore('chunks')
    }
    open.onsuccess = () => {
      const tx = open.result.transaction(['takes', 'chunks'], 'readwrite')
      tx.objectStore('takes').put(manifest, [owner, id])
      chunks.forEach((chunk, i) => tx.objectStore('chunks').put(chunk, [owner, id, i]))
      tx.oncomplete = done
    }
  })
  return async () => {
    const all = await new Promise(done => {
      const open = indexedDB.open('luma.recordings.v1')
      open.onsuccess = () => {
        const tx = open.result.transaction(['takes', 'chunks'])
        const takes = tx.objectStore('takes').getAll(),
          parts = tx.objectStore('chunks').getAll()
        tx.oncomplete = () => done([takes.result, parts.result])
      }
    })
    return all
  }
}

test('takes of luma.recordings.v1 are read with their old key, are locked without it and are unchanged after', async () => {
  const w = world(),
    page = w.page()
  const secret = Buffer.alloc(32, 5).toString('base64url'),
    id = '1700000000000-0123456789ab'
  const dump = await todaysTake(secret, id)
  const before = await dump()
  const [take] = await page.journal.old(secret)
  assert.equal(take.name, 'Old.webm')
  assert.equal(take.bytes, 5)
  assert.equal(take.startedAt, 1_700_000_000_000)
  assert.deepEqual([...(await page.journal.read(take, 0, 5))], [7, 7, 7, 8, 8])
  assert.deepEqual(await page.journal.old(undefined), [{id, locked: true}])
  assert.deepEqual(await dump(), before)
})

test('no database of today is made where there is none', async () => {
  const w = world()
  assert.deepEqual(await w.page().journal.old(Buffer.alloc(32, 5).toString('base64url')), [])
  assert.ok(!idb.names().includes('luma.recordings.v1'))
})

test('a picker that is refused leaves no note. Delete of a take takes the empty note that the flow made, and leaves one with a word or another file', async () => {
  const w = world(),
    page = w.page()
  // The capture starts first, so a refused picker asks the flow for nothing.
  await w.run(page.flow.resume(fields.scope))
  assert.equal(w.door.notes.size, 0)
  const empty = await recorded(w, page)
  await w.reserved(empty)
  await w.run(page.flow.choose(empty, 'delete'))
  assert.equal(w.door.notes.size, 0)
  assert.equal((await page.journal.list(fields.scope)).length, 0)
  const worded = await recorded(w, page)
  await w.reserved(worded)
  const [note] = w.door.notes.values()
  note.text = 'word'
  await w.run(page.flow.choose(worded, 'delete'))
  assert.equal(w.door.notes.size, 1)
  w.door.notes.set('mine', {text: '', files: []})
  w.door.calls.length = 0
  const own = await recorded(w, page, {note: 'mine'})
  await w.reserved(own)
  await w.run(page.flow.choose(own, 'delete'))
  assert.equal(w.door.of('drop').length, 0)
  assert.equal(w.door.uploads.get(own.upload).state, 'discarded')
})

test('an eleventh file: full, with Keep on this device, and the pieces stay', async () => {
  const w = world(),
    page = w.page()
  w.door.state.fullNote = true
  const take = await recorded(w, page)
  const failed = await w.run(page.flow.stop(take))
  assert.equal(failed.state, 'failed')
  assert.equal(failed.reason, 'full')
  assert.deepEqual(takeActions.full, ['keep'])
  const kept = await w.run(page.flow.choose(failed, 'keep'))
  assert.equal(kept.state, 'failed')
  assert.equal((await page.journal.read(kept, 0, kept.bytes)).length, chunk + 10)
})

test('unreadable_media at paused offers Attach as a file and Delete. After Attach as a file status says open with the same reason, and the take goes on to one finish and shows no failure', async () => {
  const w = world(),
    page = w.page()
  w.door.state.unreadable = true
  const take = await recorded(w, page)
  const failed = await w.run(page.flow.stop(take))
  assert.equal(failed.reason, 'unreadable_media')
  assert.deepEqual(takeActions.unreadable_media, ['file', 'delete'])
  w.door.calls.length = 0
  page.states.length = 0
  const saved = await w.run(page.flow.choose(failed, 'file'))
  assert.equal(saved.state, 'saved')
  assert.equal(saved.reason, null)
  assert.equal(w.door.of('finish').length, 1)
  assert.deepEqual(page.states, ['sending', 'saved'])
})

test('a lost answer to the begin that brings the file, and one to the reservation: status is asked, nothing is reserved a second time, and after Attach to another note a begin names that note', async () => {
  const w = world(),
    page = w.page()
  w.door.state.cut = {name: 'begin', when: 'after'}
  const take = await recorded(w, page)
  await w.reserved(take)
  w.door.online()
  w.door.state.cut = {name: 'begin', when: 'after'}
  await w.run(page.flow.stop(take))
  w.door.online()
  await w.run(w.page().flow.resume(fields.scope))
  assert.deepEqual(
    w.door.of('begin').map(call => call.size),
    [null, chunk + 10]
  )
  oneFileOneBlock(w, take)

  const lost = world(),
    second = lost.page()
  lost.door.notes.set('gone', {text: '', files: []})
  lost.door.notes.set('other', {text: '', files: []})
  const moved = await recorded(lost, second, {note: 'gone'})
  await lost.reserved(moved)
  lost.door.notes.get('gone').deleted = true
  const failed = await lost.run(second.flow.stop(moved))
  assert.equal(failed.reason, 'note_deleted')
  // The reservation is still one: after the choice the file is brought under the other note.
  lost.door.uploads.get(moved.upload).state = 'reserved'
  lost.door.uploads.get(moved.upload).size = null
  lost.door.calls.length = 0
  const saved = await lost.run(second.flow.choose(failed, {choice: 'attach', note: 'other'}))
  assert.equal(saved.state, 'saved')
  assert.equal(saved.note, 'other')
  assert.deepEqual(
    lost.door.of('begin').map(call => call.note),
    ['other']
  )
})

test('a file that does not read back stays on the device and is not told as saved', async () => {
  const w = world(),
    page = w.page()
  const take = await recorded(w, page)
  w.door.state.raw = 'f'.repeat(64)
  const now = await w.run(page.flow.stop(take))
  assert.equal(now.state, 'here')
  assert.equal((await page.journal.read(now, 0, now.bytes)).length, chunk + 10)
  await assert.rejects(page.journal.retire(now), {code: 'not_saved'})
  assert.equal((await page.journal.list(fields.scope)).length, 1)
})

test('the local copy of a saved take stays until it is retired', async () => {
  const w = world(),
    page = w.page()
  const take = await recorded(w, page)
  const saved = await w.run(page.flow.stop(take))
  assert.equal((await page.journal.read(saved, 0, saved.bytes)).length, chunk + 10)
  await page.journal.retire(saved)
  assert.deepEqual(await page.journal.list(fields.scope), [])
})

test('resume names a saved take again after a reload, and retire is refused for a take in any other state', async () => {
  const w = world(),
    page = w.page()
  const open = await recorded(w, page)
  await assert.rejects(page.journal.retire(open), {code: 'not_saved'})
  await w.run(page.flow.stop(open))
  const again = w.page()
  w.door.calls.length = 0
  await w.run(again.flow.resume(fields.scope))
  assert.deepEqual(
    again.seen.map(take => [take.id, take.state]),
    [[open.id, 'saved']]
  )
  assert.equal(w.door.calls.length, 0)
})

test('remove of a saved take sends nothing to the coordinator', async () => {
  const w = world(),
    page = w.page()
  const take = await recorded(w, page)
  const saved = await w.run(page.flow.stop(take))
  w.door.calls.length = 0
  await w.run(page.flow.choose(saved, 'delete'))
  assert.deepEqual(await page.journal.list(fields.scope), [])
  assert.equal(w.door.calls.length, 0)
  assert.equal(w.door.files.size, 1)
})

test('room counts the copies that stay, and left is what the take that records may still take', async () => {
  const w = world(),
    page = w.page({limit: 100})
  const first = await recorded(w, page, {sizes: [30]})
  await w.run(page.flow.stop(first))
  assert.deepEqual(await page.journal.room(), {used: 30, left: 100})
  await recorded(w, page, {sizes: [10]})
  assert.deepEqual(await page.journal.room(), {used: 40, left: 90})
})

test('a take that is removed while it is sent ends the work without an error', async () => {
  const w = world(),
    page = w.page()
  const take = await recorded(w, page)
  await w.reserved(take)
  const status = w.door.link.status
  w.door.link.status = async request => {
    await page.journal.remove(take)
    return status(request)
  }
  assert.equal(await w.run(page.flow.stop(take)), null)
  assert.deepEqual(await page.journal.list(fields.scope), [])
})

test('Delete calls link.drop once, also where link.choose never reaches the coordinator, and never for a note that was there before or for a saved take', async () => {
  const w = world(),
    page = w.page()
  const dropped = []
  // The store of the page removes a note with or without the coordinator.
  w.door.link.drop = async request => void dropped.push(request.note)
  const made = await recorded(w, page)
  await w.reserved(made)
  w.door.state.offline = true
  await w.run(page.flow.choose(made, 'delete'))
  assert.equal(dropped.length, 1)
  assert.deepEqual(await page.journal.list(fields.scope), [])
  w.door.online()
  w.door.notes.set('mine', {text: '', files: []})
  const there = await recorded(w, page, {note: 'mine'})
  await w.reserved(there)
  w.door.state.offline = true
  await w.run(page.flow.choose(there, 'delete'))
  w.door.online()
  const saved = await w.run(page.flow.stop(await recorded(w, page)))
  assert.equal(saved.state, 'saved')
  await w.run(page.flow.choose(saved, 'delete'))
  assert.equal(dropped.length, 1)
})
