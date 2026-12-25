// Contract 4G: the copy of a workspace on a device, and its outbox. An edit and its outbox entry are committed
// together before edit() resolves. Every row and entry is sealed before it reaches a store, under a key of the copy
// that cannot be exported.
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

const nonce = box => box.subarray(0, 12).join()
const lists = ['rows', 'outbox']

// What makes one list of a store, [[key, box]] in the order of the keys, hold these boxes. A box is known by its
// nonce, and one that the list holds is not written again. A changed record takes the key of the one that it
// replaces, so that it is one write and the outbox keeps its order.
function changes(held, boxes, next) {
  const known = new Map(held.map(([key, box]) => [nonce(box), key]))
  const marks = boxes.map(nonce)
  const stay = new Set(marks.map(mark => known.get(mark)))
  const gone = held.map(([key]) => key).filter(key => !stay.has(key))
  // The first key that stays behind each place.
  const before = []
  for (let i = marks.length - 1, bound = Infinity; i >= 0; i--) {
    before[i] = bound
    bound = Math.min(bound, known.get(marks[i]) ?? Infinity)
  }
  const puts = []
  let last = 0
  boxes.forEach((box, i) => {
    let key = known.get(marks[i])
    if (key === undefined) {
      const at = gone.findIndex(free => free > last && free < before[i])
      key = at < 0 ? next++ : gone.splice(at, 1)[0]
      puts.push([key, box])
    }
    last = key
  })
  return {puts, gone, next}
}

// The writes of one commit over what is kept. null where from is given and another commit came in between.
function plan(kept, state, from) {
  const number = kept.meta?.number ?? 0
  if (from !== undefined && from !== number) return null
  const rows = changes(kept.rows, state.rows, kept.meta?.next ?? 1)
  const outbox = changes(kept.outbox, state.outbox, rows.next)
  const {cursor, key, line, own} = state
  return {meta: {cursor, key, line, own, number: number + 1, next: outbox.next}, rows, outbox}
}

const loaded = ({meta, rows, outbox}) => {
  const {cursor, key, line, own, number} = {...empty(), number: 0, ...meta}
  return {rows: rows.map(([, box]) => box), outbox: outbox.map(([, box]) => box), cursor, key, line, own, number}
}

// What clear leaves: how many entries wait, and the meta that they still need, null where none does.
function cleared(kept) {
  const left = kept.outbox.length
  if (!left) return {left, meta: null}
  const {line, own, next, number} = kept.meta
  return {left, meta: {cursor: 0, key: null, line, own, number: number + 1, next}}
}

export function memoryStore(initial = {}) {
  const {rows, outbox, ...meta} = structuredClone({...empty(), ...initial})
  const kept = {
    meta: {...meta, number: 0, next: rows.length + outbox.length + 1},
    rows: rows.map((box, i) => [i + 1, box]),
    outbox: outbox.map((box, i) => [rows.length + i + 1, box])
  }
  let life = 0
  const store = {
    // The records that the last commit wrote.
    written: 0,
    async load() {
      return structuredClone(loaded(kept))
    },
    commit(state, from) {
      const born = life,
        copy = structuredClone(state)
      return Promise.resolve().then(() => {
        if (born !== life) throw Error('crashed')
        const writes = plan(kept, copy, from)
        if (!writes) return false
        for (const list of lists) {
          const held = new Map(kept[list])
          for (const key of writes[list].gone) held.delete(key)
          for (const [key, box] of writes[list].puts) held.set(key, box)
          kept[list] = [...held].sort(([one], [other]) => one - other)
        }
        kept.meta = writes.meta
        store.written = 1 + lists.reduce((sum, list) => sum + writes[list].puts.length + writes[list].gone.length, 0)
        return true
      })
    },
    clear() {
      const born = life
      return store.exclusive(async () => {
        if (born !== life) throw Error('crashed')
        const {left, meta} = cleared(kept)
        kept.rows = []
        if (!left) kept.outbox = []
        kept.meta = meta
        return {left}
      })
    },
    // Loses what was not committed.
    crash() {
      life++
    },
    exclusive: queue()
  }
  return store
}

export function indexedStore(name) {
  let opened
  const database = () =>
    (opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 2)
      request.onupgradeneeded = () => {
        for (const table of ['meta', ...lists]) {
          if (!request.result.objectStoreNames.contains(table)) request.result.createObjectStore(table)
        }
      }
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
  // Reads all of the store in one transaction and hands it to then, which may write in that same transaction.
  async function run(mode, then) {
    const db = await database()
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['meta', ...lists], mode, {durability: 'strict'})
      const meta = tx.objectStore('meta').get('meta')
      const found = lists.map(list => [tx.objectStore(list).getAllKeys(), tx.objectStore(list).getAll()])
      let result
      found.at(-1)[1].onsuccess = () => {
        const [rows, outbox] = found.map(([keys, boxes]) => keys.result.map((key, i) => [key, boxes.result[i]]))
        result = then({meta: meta.result, rows, outbox}, tx)
      }
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error ?? Error('not_stored'))
    })
  }
  const inTurn = queue()
  // Two tabs of one browser must not write over each other's outbox.
  const exclusive = fn => (navigator.locks ? navigator.locks.request('luma.replica.' + name, fn) : inTurn(fn))
  return {
    load: () => run('readonly', loaded),
    commit: (state, from) =>
      run('readwrite', (kept, tx) => {
        const writes = plan(kept, state, from)
        if (!writes) return false
        for (const list of lists) {
          const table = tx.objectStore(list)
          for (const key of writes[list].gone) table.delete(key)
          for (const [key, box] of writes[list].puts) table.put(box, key)
        }
        tx.objectStore('meta').put(writes.meta, 'meta')
        return true
      }),
    clear: () =>
      exclusive(() =>
        run('readwrite', (kept, tx) => {
          const {left, meta} = cleared(kept)
          tx.objectStore('rows').clear()
          if (meta) tx.objectStore('meta').put(meta, 'meta')
          else {
            tx.objectStore('outbox').clear()
            tx.objectStore('meta').delete('meta')
          }
          return {left}
        })
      ),
    exclusive
  }
}

// The other end of the pages of a feed (Contract 4G, PAGES). add(page) gives the rows of the whole answer at its last
// page, and null before that and where the pages do not join. It answers as join of hub/workspace-pages.js does.
const compare = (one, other) => (one < other ? -1 : one > other ? 1 : 0)
const order = (one, other) => compare(one.table, other.table) || compare(one.id, other.id)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isCount = value => Number.isInteger(value) && value >= 0
function validRow(row) {
  if (!isObject(row) || typeof row.table !== 'string' || typeof row.id !== 'string' || !isCount(row.revision))
    return false
  if (row.slice === undefined) return row.box === null || typeof row.box === 'string'
  const {slice, box} = row
  return (
    isObject(slice) &&
    isCount(slice.at) &&
    isCount(slice.of) &&
    typeof box === 'string' &&
    box.length > 0 &&
    slice.at + box.length <= slice.of
  )
}
const validMore = more => more === null || (isObject(more) && Array.isArray(more.after) && isCount(more.at))

export function join() {
  const rows = []
  // The row that the last page cut: its revision, the length of its box, and the parts held so far.
  let cut = null,
    start = null,
    dead = false

  function add(page) {
    if (!isObject(page) || !Array.isArray(page.rows) || !validMore(page.more)) return false
    const {line, next, keyVersion, more} = page
    start ??= {line, next, keyVersion, moreNext: more?.next}
    if (line !== start.line || next !== start.next || keyVersion !== start.keyVersion) return false
    if (more && (more.next !== start.moreNext || !page.rows.length)) return false
    if (cut && !page.rows.length) return false

    for (const [index, row] of page.rows.entries()) {
      if (!validRow(row)) return false
      const {slice, box, ...fields} = row
      const at = slice?.at ?? 0
      if (index === 0 && cut) {
        if (order(row, rows.at(-1))) return false
        if (at) {
          if (row.revision !== cut.revision || slice.of !== cut.of || at !== cut.length) return false
        } else cut = null
        rows.pop()
      } else if (at || (rows.length && order(rows.at(-1), row) >= 0)) return false

      rows.push({...fields, box})
      if (slice) {
        cut ??= {revision: row.revision, of: slice.of, length: 0, parts: []}
        cut.parts.push(box)
        cut.length += box.length
        if (cut.length < cut.of) {
          if (index !== page.rows.length - 1) return false
          continue
        }
        rows.at(-1).box = cut.parts.join('')
      }
      cut = null
    }

    const last = rows.at(-1)
    if (!more) return !cut
    return (
      more.after[0] === last.table &&
      more.after[1] === last.id &&
      more.at === (cut?.length ?? 0) &&
      (!cut || more.revision === cut.revision)
    )
  }

  return {
    add(page) {
      if (dead) return null
      const good = add(page)
      dead = !good || !page.more
      return good && !page.more ? rows : null
    }
  }
}

// What an edit can change in a row, and what a change names with the values that it gives them.
function fieldsOf(row) {
  // 'none' is the first Universe, and no field of its own: a change does not have to name it.
  const universe = row.universe === 'none' ? undefined : row.universe
  const found = {title: row.title, text: row.body?.text, pinned: row.body?.pinned, draft: row.body?.draft, universe}
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined))
}
const namedBy = ({op, fields}) =>
  op === 'delete' ? {status: 'deleted'} : op === 'restore' ? {status: 'known', ...fields} : {...fields}
// The values that are not null.
const given = found => Object.fromEntries(Object.entries(found).filter(([, value]) => value != null))
const same = (one, other) => vault.canonical(one ?? null) === vault.canonical(other ?? null)

/** A change that only moves a note to another Universe. Of two such moves the last wins, and nobody is asked. */
export const onlyMoved = change => change?.op === 'edit' && Object.keys(change.fields ?? {}).join() === 'universe'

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
  if (!['edit', 'publish', 'unpublish'].includes(op)) return wholeOf(row)
  return Object.fromEntries(
    Object.keys(fields).map(name => [
      name,
      (name === 'title' ? row.title : name === 'universe' ? (row.universe ?? 'none') : row.body?.[name]) ?? null
    ])
  )
}

function changed(row, {op, fields = {}}) {
  // The body stays with the copy until the feed brings the row, so that an undone deletion can name it.
  if (op === 'delete') return {...row, status: 'deleted'}
  // The title and the Universe lie on the row, all else in its body.
  const {title = row.title, universe = row.universe, ...body} = fields
  return {
    ...row,
    ...(title !== undefined && {title}),
    ...(universe !== undefined && {universe}),
    status: op === 'restore' ? 'known' : row.status,
    body: {...row.body, ...body, ...(op === 'publish' && {published: null})}
  }
}

export function createReplica({store, link, device, account, workspace, newId}) {
  let view = empty()
  const inTurn = queue()
  const exclusive = fn => (store.exclusive ? store.exclusive(fn) : inTurn(fn))

  // The key of the local copy: ECDH of the device's own pair, bound to the account and the workspace. The copy keeps
  // the key that it was first sealed with, so that a new device ID or key still reads its outbox.
  let derived
  const derive = () =>
    (derived ??= (async () => {
      const curve = {name: 'ECDH', namedCurve: 'P-256'}
      const own = ArrayBuffer.isView(device.privateKey)
        ? await crypto.subtle.importKey('pkcs8', device.privateKey, curve, false, ['deriveBits'])
        : device.privateKey
      const point = await crypto.subtle.importKey('raw', fromText(device.publicKey), curve, false, [])
      const shared = await crypto.subtle.deriveBits({name: 'ECDH', public: point}, own, 256)
      const input = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits'])
      const info = encoder.encode(vault.canonical(['luma.replica.v1', account, workspace, device.id]))
      const bits = await crypto.subtle.deriveBits(
        {name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info},
        input,
        256
      )
      return crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt'])
    })())

  // A record never changes once made, so its box is kept and it is sealed and opened once. The plain form is let
  // go with the last row of the copy or entry of the outbox that is that record.
  let boxes = new WeakMap(),
    key
  const opened = new Map()
  const bound = (list, iv) => ({
    name: 'AES-GCM',
    iv,
    additionalData: encoder.encode(vault.canonical(['luma.replica.v1', account, workspace, list]))
  })
  const remember = (record, box) => {
    boxes.set(record, box)
    opened.set(nonce(box), record)
    return record
  }
  async function sealed(list, record) {
    if (!boxes.has(record)) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const bytes = await crypto.subtle.encrypt(bound(list, iv), key, encoder.encode(JSON.stringify(record)))
      const box = new Uint8Array(12 + bytes.byteLength)
      box.set(iv)
      box.set(new Uint8Array(bytes), 12)
      remember(record, box)
    }
    return boxes.get(record)
  }
  async function unsealed(list, box) {
    const known = opened.get(nonce(box))
    if (known) return known
    let bytes
    try {
      bytes = await crypto.subtle.decrypt(bound(list, box.subarray(0, 12)), key, box.subarray(12))
    } catch {
      throw Error('box_refused')
    }
    return remember(JSON.parse(decoder.decode(bytes)), box)
  }

  // Reads the store, lets fn change what it read, and commits that where fn asks for it. Where another tab has
  // committed since the load, fn is asked again over what is there now.
  const transact = fn =>
    exclusive(async () => {
      for (;;) {
        const kept = await store.load()
        // No key is kept: none was yet, or clear took it, and what was sealed under it is of no use.
        if (!kept.own) {
          boxes = new WeakMap()
          opened.clear()
        }
        key = kept.own ?? (await derive())
        const state = {
          ...kept,
          own: key,
          rows: await Promise.all(kept.rows.map(box => unsealed('rows', box))),
          outbox: await Promise.all(kept.outbox.map(box => unsealed('outbox', box)))
        }
        const result = await fn(state)
        if (result !== false) {
          const committed = await store.commit(
            {
              ...state,
              rows: await Promise.all(state.rows.map(record => sealed('rows', record))),
              outbox: await Promise.all(state.outbox.map(record => sealed('outbox', record)))
            },
            kept.number
          )
          if (committed === false) {
            // The first commit of another tab may have brought another key: nothing sealed here is of use then.
            if (!kept.own) {
              boxes = new WeakMap()
              opened.clear()
            }
            continue
          }
        }
        view = state
        const held = new Set([...state.rows, ...state.outbox])
        for (const [mark, record] of opened) if (!held.has(record)) opened.delete(mark)
        return result
      }
    })

  const open = async () => {
    await transact(() => false)
  }

  async function edit({kind, id, change: asked, on}) {
    const operation = newId()
    await transact(state => {
      let change = asked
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
        const record = {
          table,
          id,
          revision: old?.revision ?? 0,
          row: changed(row, change),
          seen: old?.seen ?? null,
          ...(old?.least !== undefined && {least: old.least})
        }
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
  // least is the revision that a row of the item has at least from now on. It never falls below the copy's own: the
  // receipt of a resolve with new gives the revision of the other note.
  const answered = (operation, answer) =>
    transact(state => {
      const entry = state.outbox.find(other => other.operation === operation)
      if (!entry) return false
      state.outbox = state.outbox.filter(other => other !== entry)
      state.rows = state.rows.map(row =>
        isItem(row) && row.id === entry.id
          ? {...row, seen: null, least: Math.max(row.least ?? row.revision, answer.revision)}
          : row
      )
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

  // A Universe that was deleted, or that the coordinator does not know, takes no note. A new note goes to the first
  // Universe with its words, and a move leaves the note where it was. A coordinator that refuses 'none' too knows no
  // Universes, so then the field goes.
  const rehome = operation =>
    transact(state => {
      const entry = state.outbox.find(other => other.operation === operation)
      if (!entry) return false
      const {universe: named, ...fields} = entry.change.fields
      const created = entry.change.op === 'create'
      const next = created && named !== 'none' ? 'none' : undefined
      const was = created ? next : entry.on?.universe
      const change = {...entry.change, fields: {...fields, ...(next && {universe: next})}}
      const on = entry.on && Object.fromEntries(Object.entries(entry.on).filter(([name]) => name !== 'universe'))
      const gone = entry.change.op === 'edit' && !Object.keys(fields).length
      state.outbox = state.outbox.flatMap(other =>
        other !== entry ? [other] : gone ? [] : [{...entry, change, on: created ? entry.on : on}]
      )
      state.rows = state.rows.map(record => {
        if (record.table !== 'notes' || record.id !== entry.id) return record
        const {universe, ...row} = record.row
        return {...record, row: {...row, ...(was !== undefined && {universe: was})}}
      })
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
        if (answer.code === 'invalid_input' && entry.change.fields?.universe !== undefined) {
          await rehome(operation)
          continue
        }
        blocked.add(id)
        if (refusedForGood.includes(answer.code)) await refuse(operation, answer.code)
        continue
      }
      tally.sent++
      if (answer.outcome === 'held') tally.held++
      await answered(operation, answer)
    }
  }

  // One row of a note that was opened. The cursor and the line stay. seen is what the feed alone says of a row, so
  // it stays for the same revision and is unknown for a newer one.
  async function take(row) {
    await transact(state => {
      if (state.outbox.some(entry => entry.id === row.id)) return false
      const at = state.rows.findIndex(other => other.table === 'notes' && other.id === row.id)
      const old = state.rows[at]
      if (old && (old.least ?? old.revision) > row.revision) return false
      const record = {
        table: 'notes',
        id: row.id,
        revision: row.revision,
        row: structuredClone(row),
        seen: old?.revision === row.revision ? old.seen : null
      }
      state.rows = old ? state.rows.with(at, record) : [...state.rows, record]
    })
  }

  // The owner's way out of a refused entry. The next feed is a snapshot and brings the row.
  async function drop(operation, {following = false} = {}) {
    const dropped = await transact(state => {
      const at = state.outbox.findIndex(entry => entry.operation === operation && entry.refused)
      if (at < 0) return false
      const {id} = state.outbox[at]
      const out = state.outbox.filter((entry, i) => i === at || (following && i > at && entry.id === id))
      state.outbox = state.outbox.filter(entry => !out.includes(entry))
      state.cursor = 0
      return out
    })
    if (!dropped) return {ok: false, code: 'not_found'}
    return following ? {ok: true, entries: structuredClone(dropped)} : {ok: true}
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
  function lay(state, answer, incoming) {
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

  // One answer of the feed from all of its pages, which are held here alone. null where no answer came, and
  // {broken:true} where the pages do not join.
  async function fetched(request) {
    const first = await reach(() => link.feed({...request, more: null}))
    if (!first?.ok) return null
    if (!first.more) return {answer: first}
    const joiner = join()
    for (let page = first; ; ) {
      const rows = joiner.add(page)
      if (!page.more) return rows ? {answer: {...first, rows}, paged: true} : {broken: true}
      const {more} = page
      page = await reach(() => link.feed({...request, more}))
      if (!page?.ok) return null
    }
  }

  // Takes the feed. true where it was of another line. A feed whose pages or boxes do not fit together is begun
  // again, once in one sync.
  async function pull(tally, begun) {
    let moved = false
    for (;;) {
      await open()
      const {cursor, line} = view
      const got = await fetched({cursor, line})
      if (!got) return moved
      let incoming
      try {
        if (!got.broken) incoming = await records(got.answer)
      } catch (error) {
        // A box whose parts are of two sealings does not open.
        if (!got.paged) throw error
      }
      if (!incoming) {
        if (begun.again) return moved
        begun.again = true
        continue
      }
      const {answer} = got
      const took = await transact(state => {
        // A receipt or another sync moved the cursor meanwhile.
        if (state.cursor !== cursor || state.line !== line) return false
        return lay(state, answer, incoming)
      })
      if (took) {
        tally.received += took.received
        moved ||= took.moved
      }
      try {
        await link.acknowledge(view.cursor)
      } catch {
        /* The next sync says it again. */
      }
      if (answer.next === cursor) return moved
    }
  }

  // Two moves of one note to two Universes: the one held is the later one, and it is taken.
  async function lastMoveWins() {
    const answering = new Set(view.outbox.map(entry => entry.change.held))
    let queued = false
    for (const {table, id, early, row} of view.rows) {
      if (table !== 'held' || early || row.closed || answering.has(id) || !onlyMoved(row.change)) continue
      const note = view.rows.find(record => record.table === 'notes' && record.id === row.item)
      if (!note || view.outbox.some(entry => entry.id === row.item)) continue
      // The coordinator takes it over the row as it stands, so the on names the Universe that stands there.
      const on = {...wholeOf(note.row), universe: note.row.universe ?? 'none'}
      await edit({kind: 'note', id: row.item, change: {op: 'resolve', held: id, choice: 'restore'}, on})
      queued = true
    }
    return queued
  }

  async function sync() {
    const tally = {sent: 0, received: 0, held: 0},
      begun = {again: false}
    if (!(await send(tally))) return tally
    const again = await pull(tally, begun)
    if (((await lastMoveWins()) || again) && (await send(tally))) await pull(tally, begun)
    return tally
  }

  const state = id => {
    if (view.outbox.some(entry => entry.id === id && entry.refused)) return 'refused'
    const answering = new Set(view.outbox.map(entry => entry.change.held))
    if (
      view.rows.some(
        ({table, id: held, row}) =>
          table === 'held' && row.item === id && !row.closed && !answering.has(held) && !onlyMoved(row.change)
      )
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
    take,
    drop,
    state,
    rows: () => structuredClone(view.rows),
    outbox: () => structuredClone(view.outbox)
  }
}
