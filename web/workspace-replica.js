// Contract 4G: the copy of a workspace on a device, and its outbox. An edit and its outbox entry are committed
// together before edit() resolves. Every row and entry is sealed before it reaches a store, under a key that only
// the device's private key gives for this account and workspace.
import * as vault from './workspace-crypto.js'

const encoder = new TextEncoder(),
  decoder = new TextDecoder()
const fromText = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
const empty = () => ({rows: [], outbox: [], cursor: 0, key: null, line: null})
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const isItem = row => row.table === 'notes' || row.table === 'media'
const refusedForGood = ['invalid_input', 'not_found', 'key_reused']

// One at a time, in the order of the calls.
function queue() {
  let last = Promise.resolve()
  return fn => {
    const next = last.then(fn, fn)
    last = next.catch(() => {})
    return next
  }
}

export function memoryStore(initial = {}) {
  let kept = {...empty(), ...structuredClone(initial)},
    life = 0
  return {
    async load() {
      return structuredClone(kept)
    },
    commit(state) {
      const born = life,
        copy = structuredClone(state)
      return Promise.resolve().then(() => {
        if (born !== life) throw Error('crashed')
        kept = copy
      })
    },
    // Loses what was not committed.
    crash() {
      life++
    },
    exclusive: queue()
  }
}

export function indexedStore(name) {
  let opened
  const database = () =>
    (opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore('state')
      request.onsuccess = () => {
        request.result.onversionchange = () => {
          request.result.close()
          opened = undefined
        }
        resolve(request.result)
      }
      request.onerror = () => {
        opened = undefined
        reject(request.error)
      }
    }))
  async function run(mode, operation) {
    const db = await database()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('state', mode, {durability: 'strict'})
      const request = operation(tx.objectStore('state'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? Error('not_stored'))
    })
  }
  const inTurn = queue()
  return {
    async load() {
      return (await run('readonly', state => state.get('state'))) ?? empty()
    },
    async commit(state) {
      await run('readwrite', store => store.put(state, 'state'))
    },
    // Two tabs of one browser must not write over each other's outbox.
    exclusive: fn => (navigator.locks ? navigator.locks.request('luma.replica.' + name, fn) : inTurn(fn))
  }
}

// What an edit can change in a row, and what a change names with the values that it gives them.
function fieldsOf(row) {
  const found = {title: row.title, text: row.body?.text, pinned: row.body?.pinned, draft: row.body?.draft}
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined))
}
const namedBy = ({op, fields}) =>
  op === 'delete' ? {status: 'deleted'} : op === 'restore' ? {status: 'known', ...fields} : {...fields}
// The values that are not null.
const given = found => Object.fromEntries(Object.entries(found).filter(([, value]) => value != null))
const same = (one, other) => vault.canonical(one ?? null) === vault.canonical(other ?? null)

// The whole row, as the on of a delete and of a resolve holds it.
function wholeOf(row) {
  const {createdAt, updatedAt, was, ...body} = row.body ?? {}
  return {status: row.status, title: row.title ?? null, ...body}
}
// What a change was made on: the values that stood on the device before it.
function madeOn(row, {op, fields = {}}) {
  if (op === 'create') return null
  if (op === 'restore') return {status: 'deleted'}
  if (!row) return null
  if (op !== 'edit') return wholeOf(row)
  return Object.fromEntries(
    Object.keys(fields).map(name => [name, (name === 'title' ? row.title : row.body?.[name]) ?? null])
  )
}

function changed(row, {op, fields = {}}) {
  // The body stays with the copy until the feed brings the row, so that an undone deletion can name it.
  if (op === 'delete') return {...row, status: 'deleted'}
  const {title = row.title, ...body} = fields
  return {
    ...row,
    ...(title !== undefined && {title}),
    status: op === 'restore' ? 'known' : row.status,
    body: {...row.body, ...body}
  }
}

export function createReplica({store, link, device, account, workspace, newId}) {
  let view = empty()
  const inTurn = queue()
  const exclusive = fn => (store.exclusive ? store.exclusive(fn) : inTurn(fn))

  // The key of the local copy: ECDH of the device's own pair, bound to the account and the workspace.
  let local
  const localKey = () =>
    (local ??= (async () => {
      const curve = {name: 'ECDH', namedCurve: 'P-256'}
      const own = ArrayBuffer.isView(device.privateKey)
        ? await crypto.subtle.importKey('pkcs8', device.privateKey, curve, false, ['deriveBits'])
        : device.privateKey
      const point = await crypto.subtle.importKey('raw', fromText(device.publicKey), curve, false, [])
      const shared = await crypto.subtle.deriveBits({name: 'ECDH', public: point}, own, 256)
      const input = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits'])
      const info = encoder.encode(vault.canonical(['luma.replica.v1', account, workspace, device.id]))
      return new Uint8Array(
        await crypto.subtle.deriveBits({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info}, input, 256)
      )
    })())

  // A record never changes once made, so its box is kept and it is sealed and opened once. The plain form is let
  // go with the last row of the copy or entry of the outbox that is that record.
  const boxes = new WeakMap(),
    opened = new Map()
  const nonce = box => box.subarray(0, 12).join()
  const place = list => [account, workspace, list, device.id, 0, 0]
  const remember = (record, box) => {
    boxes.set(record, box)
    opened.set(nonce(box), record)
    return record
  }
  async function sealed(list, record) {
    if (!boxes.has(record)) {
      remember(record, await vault.seal(await localKey(), place(list), encoder.encode(JSON.stringify(record))))
    }
    return boxes.get(record)
  }
  async function unsealed(list, box) {
    return (
      opened.get(nonce(box)) ??
      remember(JSON.parse(decoder.decode(await vault.open(await localKey(), place(list), box))), box)
    )
  }

  // Reads the store, lets fn change what it read, and commits that where fn asks for it.
  const transact = fn =>
    exclusive(async () => {
      const kept = await store.load()
      const state = {
        ...kept,
        rows: await Promise.all(kept.rows.map(box => unsealed('rows', box))),
        outbox: await Promise.all(kept.outbox.map(box => unsealed('outbox', box)))
      }
      const result = await fn(state)
      if (result !== false) {
        await store.commit({
          ...state,
          rows: await Promise.all(state.rows.map(record => sealed('rows', record))),
          outbox: await Promise.all(state.outbox.map(record => sealed('outbox', record)))
        })
      }
      view = state
      const held = new Set([...state.rows, ...state.outbox])
      for (const [mark, record] of opened) if (!held.has(record)) opened.delete(mark)
      return result
    })

  const open = async () => {
    await transact(() => false)
  }

  async function edit({kind, id, change, on}) {
    const operation = newId()
    await transact(state => {
      const table = kind === 'media' ? 'media' : 'notes'
      const at = state.rows.findIndex(row => row.table === table && row.id === id)
      const old = state.rows[at]
      // The copy of a held row made from a receipt may hold less than the coordinator's, and a restored note
      // without its text waits for the feed: neither takes a change yet.
      if (change.op === 'resolve') {
        if (state.rows.some(held => held.table === 'held' && held.id === change.held && held.early))
          throw Error('not_found')
        // An entry that waits can end the question or change it. The page syncs first.
        if (state.outbox.some(entry => entry.id === id && entry.change.op !== 'resolve')) throw Error('busy')
      } else if (old?.bare) throw Error('not_found')
      const deleted = old?.row.status === 'deleted'
      // The text of a deleted row is held where this device deleted it, not where a tombstone came by the feed.
      const holds = deleted && !!old.kept
      // R1: an undone deletion names what the copy still holds, unless this coordinator has held the row.
      if (change.op === 'restore' && deleted && !(state.line !== null && old.seen?.line === state.line)) {
        const {title, text, pinned, draft} = fieldsOf(old.row)
        const found = {title, ...(holds && {text, pinned, draft})}
        change = {...change, fields: given(found)}
      }
      const before = on === undefined ? madeOn(old?.row, change) : on
      if (change.op !== 'resolve') {
        let row = old?.row
        if (change.op === 'create') row = {kind, id, revision: 0, account, workspace, status: 'known', body: {}}
        else if (!row) throw Error('not_found')
        const record = {table, id, revision: old?.revision ?? 0, row: changed(row, change), seen: old?.seen ?? null}
        if (change.op === 'delete') record.kept = !deleted || holds
        if (change.op === 'restore' && deleted && !holds && change.fields?.text === undefined) {
          delete record.row.body.text
          record.bare = true
        }
        state.rows = old ? state.rows.with(at, record) : [...state.rows, record]
      }
      const base = change.op === 'create' ? null : (old?.revision ?? null)
      state.outbox = [
        ...state.outbox,
        structuredClone({operation, kind, id, base, change, on: before, line: state.line})
      ]
    })
    return {operation}
  }

  // early: made from a receipt. The coordinator's row, which the feed brings, takes its place.
  const heldRow = (id, item, {base, change, on}) => ({
    table: 'held',
    id,
    revision: 0,
    early: true,
    row: {id, workspace, account, item, base, change, on, device: device.id, at: null, closed: null}
  })

  // Three tries of one call. null where no answer came.
  async function reach(call) {
    for (let tries = 1; ; tries++) {
      try {
        return await call()
      } catch {
        /* The request or the reply was lost. The same call again finds the receipt. */
      }
      if (tries === 3) return null
      await wait(100 * tries)
    }
  }

  // A receipt removes its entry and leaves the row. The cursor steps back so that the feed brings the present row.
  const answered = (operation, answer) =>
    transact(state => {
      const entry = state.outbox.find(other => other.operation === operation)
      if (!entry) return false
      state.outbox = state.outbox.filter(other => other !== entry)
      state.rows = state.rows.map(row => (isItem(row) && row.id === entry.id && row.seen ? {...row, seen: null} : row))
      if (answer.line === state.line && state.cursor >= answer.n) state.cursor = answer.n - 1
      // So that a restore before the first feed of a new device is seen as another line.
      state.line ??= answer.line
      if (
        answer.held &&
        entry.change.op !== 'resolve' &&
        !state.rows.some(row => row.table === 'held' && row.id === answer.held)
      ) {
        state.rows = [...state.rows, heldRow(answer.held, entry.id, entry)]
      }
    })

  // A refusal for good stays with its entry until the owner drops it.
  const refuse = (operation, code) =>
    transact(state => {
      state.outbox = state.outbox.map(entry => (entry.operation === operation ? {...entry, refused: code} : entry))
    })

  // Sends the outbox in its order. false where this device is not connected or the coordinator is not reached: the
  // sync ends there.
  async function send(tally) {
    const blocked = new Set()
    for (;;) {
      await open()
      const entry = view.outbox.find(other => !blocked.has(other.id))
      if (!entry) return true
      const {operation, id} = entry
      if (entry.refused) {
        blocked.add(id)
        continue
      }
      const answer = await reach(() => link.submit(structuredClone(entry)))
      if (!answer || answer.code === 'not_connected' || answer.code === 'coordinator_offline') return false
      // What follows an entry that is refused waits, for the same item alone.
      if (!answer.ok) {
        blocked.add(id)
        if (refusedForGood.includes(answer.code)) await refuse(operation, answer.code)
        continue
      }
      tally.sent++
      if (answer.outcome === 'held') tally.held++
      await answered(operation, answer)
    }
  }

  // The owner's way out of a refused entry. The next feed is a snapshot and brings the row.
  async function drop(operation) {
    const done = await transact(state => {
      const entry = state.outbox.find(other => other.operation === operation && other.refused)
      if (!entry) return false
      state.outbox = state.outbox.filter(other => other !== entry)
      state.cursor = 0
    })
    return done === false ? {ok: false, code: 'not_found'} : {ok: true}
  }

  async function records(answer) {
    const key = await vault.unwrap({
      envelope: answer.envelope,
      workspace,
      publicKey: device.publicKey,
      privateKey: device.privateKey
    })
    return Promise.all(
      answer.rows.map(async ({table, id, revision, n, line, box}) => {
        // The coordinator has no row of this item at all.
        if (box === null) return {table, id, gone: true}
        const bytes = await vault.open(
          key,
          [account, workspace, table, id, revision, answer.keyVersion],
          typeof box === 'string' ? fromText(box) : box
        )
        const row = JSON.parse(decoder.decode(bytes))
        return table === 'held' ? {table, id, revision, row} : {table, id, revision, row, seen: {line, n}}
      })
    )
  }

  // Another line: what may stand on this device alone goes into the outbox again, with the old line.
  function goAgain(state, snapshot, ancestry) {
    // This coordinator has held what such a row shows: the device is only behind.
    const known = ({seen}) => seen && ancestry.some(past => past.line === seen.line && past.until >= seen.n)
    const openHeld = snapshot.filter(({table, row}) => table === 'held' && !row.closed)
    const add = (kind, id, base, change, on) => {
      state.outbox = [...state.outbox, {operation: newId(), kind, id, base, change, on, line: state.line}]
    }
    for (const old of state.rows.filter(row => row.table === 'held')) {
      const resolving = state.outbox.find(entry => entry.change.op === 'resolve' && entry.change.held === old.id)
      if (snapshot.some(row => row.table === 'held' && row.id === old.id) || (old.row.closed && !resolving)) continue
      const {item, base, change, on} = old.row
      // Where the snapshot still has open the row that this one followed, it was made on that row's text.
      const followed = openHeld.find(
        ({id, row}) =>
          row.item === item &&
          state.rows.some(other => other.table === 'held' && other.id === id && other.row.closed === 'followed')
      )
      state.outbox = state.outbox.filter(entry => entry !== resolving)
      // A change that was made on this one already carries it.
      const named = Object.entries(namedBy(change))
      const carries = made => made && named.every(([name, value]) => name in made && same(made[name], value))
      if (
        state.outbox.some(entry => entry.id === item && entry.change.op !== 'resolve' && carries(entry.on)) ||
        [...state.rows, ...snapshot].some(
          ({table, id, row}) => table === 'held' && id !== old.id && row.item === item && !row.closed && carries(row.on)
        )
      )
        continue
      const kind = state.rows.some(row => row.table === 'media' && row.id === item) ? 'media' : 'note'
      // A held delete goes without on, so that it takes no later text into it. Its fields keep the title and the text
      // of that on, which the coordinator that is asked now has not seen.
      if (change.op === 'delete') {
        add(
          kind,
          item,
          base,
          {...change, fields: {...given({title: on?.title, text: on?.text}), ...change.fields}},
          null
        )
      } else add(kind, item, base, change, followed ? namedBy(followed.row.change) : on)
    }
    for (const old of state.rows.filter(row => isItem(row) && !known(row))) {
      const now = snapshot.find(row => row.table === old.table && row.id === old.id)?.row
      // A change that waits, or that the coordinator holds open, with this same value.
      const kept = test =>
        state.outbox.some(entry => entry.id === old.id && test(entry.change)) ||
        openHeld.some(({row}) => row.item === old.id && test(row.change))
      const kind = old.table === 'media' ? 'media' : 'note'
      const theirs = now ? fieldsOf(now) : null
      const fields = Object.fromEntries(
        Object.entries(fieldsOf(old.row)).filter(
          ([name, value]) =>
            !(theirs && same(theirs[name], value)) &&
            !kept(change => {
              const named = namedBy(change)
              return name in named && same(named[name], value)
            })
        )
      )
      if (old.row.status === 'deleted') {
        if (now?.status !== 'deleted' && !kept(change => change.op === 'delete')) {
          // Only where the copy still holds the body does it have something to name.
          const {title, text} = old.kept ? fields : {}
          add(kind, old.id, old.revision, {op: 'delete', fields: given({title, text})}, null)
        }
        continue
      }
      const undone = now?.status === 'deleted' && !kept(change => change.op === 'restore')
      if (undone || Object.keys(fields).length)
        add(kind, old.id, old.revision, {op: undone ? 'restore' : 'edit', fields}, null)
    }
  }

  // The row of an item with a waiting entry stays as this device has it. The cursor goes on all the same.
  function take(state, answer, incoming) {
    const moved = answer.snapshot && state.line !== null && answer.line !== state.line
    const found = incoming.filter(row => !row.gone)
    if (moved) goAgain(state, found, answer.ancestry ?? [])
    const pending = new Set(state.outbox.map(entry => entry.id))
    const rows = new Map(state.rows.map(row => [row.table + '/' + row.id, row]))
    const waits = row => isItem(row) && pending.has(row.id) && rows.has(row.table + '/' + row.id)
    const taken = found.filter(row => !waits(row))
    const next = new Map(answer.snapshot ? state.rows.filter(waits).map(row => [row.table + '/' + row.id, row]) : rows)
    for (const row of taken) next.set(row.table + '/' + row.id, row)
    for (const {table, id, gone} of incoming) if (gone && !pending.has(id)) next.delete(table + '/' + id)
    state.rows = [...next.values()]
    state.cursor = answer.next
    state.line = answer.line
    state.key = answer.envelope
    return {received: taken.length, moved}
  }

  // Takes the feed. true where it was of another line.
  async function pull(tally) {
    let moved = false
    for (;;) {
      await open()
      const {cursor, line} = view
      const answer = await reach(() => link.feed({cursor, line}))
      if (!answer?.ok) return moved
      const incoming = await records(answer)
      await transact(state => {
        // A receipt or another sync moved the cursor meanwhile.
        if (state.cursor !== cursor || state.line !== line) return false
        const took = take(state, answer, incoming)
        tally.received += took.received
        moved ||= took.moved
      })
      try {
        await link.acknowledge(view.cursor)
      } catch {
        /* The next sync says it again. */
      }
      if (answer.next === cursor) return moved
    }
  }

  async function sync() {
    const tally = {sent: 0, received: 0, held: 0}
    if (!(await send(tally))) return tally
    if ((await pull(tally)) && (await send(tally))) await pull(tally)
    return tally
  }

  const state = id => {
    if (view.outbox.some(entry => entry.id === id && entry.refused)) return 'refused'
    const answering = new Set(view.outbox.map(entry => entry.change.held))
    if (
      view.rows.some(row => row.table === 'held' && row.row.item === id && !row.row.closed && !answering.has(row.id))
    ) {
      return 'needs a choice'
    }
    if (view.outbox.some(entry => entry.id === id)) return 'saved here'
    if (view.rows.some(row => row.id === id)) return 'on your coordinator'
  }

  return {
    open,
    edit,
    sync,
    drop,
    state,
    rows: () => structuredClone(view.rows),
    outbox: () => structuredClone(view.outbox)
  }
}
