// The container of the journal (Contract 4A): one SQLite file that one handle holds, with every text sealed. It is the
// store port of Contract J. Nothing that the started hub loads today imports it.
// A killed process loses nothing that was answered. A power cut may lose what was appended without flush, and no
// test here cuts the power.
import {createCipheriv, createDecipheriv, randomBytes, randomUUID} from 'node:crypto'
import {closeSync, existsSync, fsyncSync, openSync, statSync, unlinkSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tableNames} from './engine-journal.js'

const format = 1
const schema = {
  log: 'log(seq INTEGER PRIMARY KEY, sealed BLOB) STRICT',
  item: 'item(tab TEXT, id TEXT, sealed BLOB, PRIMARY KEY(tab, id)) STRICT',
  meta: 'meta(name TEXT PRIMARY KEY, sealed BLOB) STRICT'
}
const fail = code => new Error(code)
const one = (db, sql) => Object.values(db.prepare(sql).get())[0]
const has = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))

// What SQLite says, in the codes of the port. Every other error stays as it is.
function told(error) {
  const code = error.errcode & 0xff
  if (code === 5 || code === 6) return fail('writer_held')
  if (code === 11 || code === 26) return fail('store_damaged')
  return error
}

function removed(path) {
  try {
    unlinkSync(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

function flushed(path, flags) {
  const fd = openSync(path, flags, 0o600)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function openStore({file, key, id, machine, program, random = randomBytes}) {
  const mark = file + '-open'
  let db = null

  const bound = (kind, table, name) => Buffer.from(JSON.stringify(['luma.store.v1', id, kind, table, String(name)]))
  function seal(text, kind, table, name) {
    const nonce = random(12),
      cipher = createCipheriv('aes-256-gcm', key, nonce, {authTagLength: 16})
    cipher.setAAD(bound(kind, table, name))
    return Buffer.concat([nonce, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()])
  }
  function unseal(sealed, kind, table, name) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12), {authTagLength: 16})
      decipher.setAAD(bound(kind, table, name))
      decipher.setAuthTag(sealed.subarray(-16))
      return Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()]).toString('utf8')
    } catch {
      throw fail(kind === 'meta' ? 'store_key' : 'store_damaged')
    }
  }

  const held = () => {
    if (!db) throw fail('store_closed')
    return db
  }
  const metaOf = from =>
    Object.fromEntries(
      from
        .prepare('SELECT name, sealed FROM meta')
        .all()
        .map(({name, sealed}) => [name, unseal(sealed, 'meta', '', name)])
    )
  // Both from one read: the caller holds the file, or opens a transaction around it.
  const rowsOf = from => ({
    log: from
      .prepare('SELECT seq, sealed FROM log ORDER BY seq')
      .all()
      .map(({seq, sealed}) => ({seq, text: unseal(sealed, 'log', '', seq)})),
    items: from
      .prepare('SELECT tab, id, sealed FROM item ORDER BY tab, id')
      .all()
      .map(({tab, id: name, sealed}) => ({table: tab, id: name, text: unseal(sealed, 'item', tab, name)}))
  })

  function newer(from) {
    const version = one(from, 'PRAGMA user_version')
    if (version > format) throw fail('store_newer')
    return version
  }

  // A handle that may write folds a left -wal into the file when it closes, even when it has written nothing. So
  // whatever is refused is found first through a handle that only reads, and the file keeps its bytes.
  function judge() {
    if (!existsSync(file) || !statSync(file).size) return
    let reader
    try {
      reader = new DatabaseSync(file, {readOnly: true})
      newer(reader)
      if (has(reader, 'meta')) metaOf(reader)
      if (has(reader, 'log') && has(reader, 'item')) rowsOf(reader)
    } catch (error) {
      // A new file that its process left half made can only be put right by a writer. It holds nothing to keep.
      const code = error.errcode & 0xff
      if (code !== 8 && code !== 14) throw told(error)
    } finally {
      reader?.close()
    }
  }

  // One transaction. A failure leaves nothing of it and rejects as it is.
  function write(full, fn) {
    const own = held()
    own.exec('PRAGMA synchronous=' + (full ? 'FULL' : 'NORMAL'))
    own.exec('BEGIN IMMEDIATE')
    try {
      fn(own)
      own.exec('COMMIT')
    } catch (error) {
      if (own.isTransaction) own.exec('ROLLBACK')
      throw error
    }
  }
  const insert = (own, seq, text) =>
    own.prepare('INSERT INTO log(seq, sealed) VALUES (?, ?)').run(seq, seal(text, 'log', '', seq))
  const put = (own, table, name, text) =>
    own
      .prepare('INSERT OR REPLACE INTO item(tab, id, sealed) VALUES (?, ?, ?)')
      .run(table, name, seal(text, 'item', table, name))

  function open() {
    if (db) throw fail('writer_held')
    // The process that held the file was ended and its -wal was taken away: what is left lacks the last commits.
    if (existsSync(mark) && !existsSync(file + '-wal')) throw fail('store_missing')
    judge()
    if (!existsSync(file)) closeSync(openSync(file, 'a', 0o600))
    let own
    try {
      own = new DatabaseSync(file)
      const version = newer(own)
      for (const pragma of [
        'locking_mode=EXCLUSIVE',
        'journal_mode=WAL',
        'fullfsync=1',
        'checkpoint_fullfsync=1',
        'secure_delete=ON',
        'busy_timeout=0'
      ])
        own.exec('PRAGMA ' + pragma)
      own.exec('BEGIN IMMEDIATE')
      // Only what is missing is written, so that a store that is refused below has not been changed.
      for (const [name, table] of Object.entries(schema)) if (!has(own, name)) own.exec('CREATE TABLE ' + table)
      if (version !== format) own.exec('PRAGMA user_version=' + format)
      const meta = metaOf(own)
      for (const [name, value] of Object.entries({id, machine, program})) {
        if (meta[name] === undefined)
          own.prepare('INSERT INTO meta(name, sealed) VALUES (?, ?)').run(name, seal(value, 'meta', '', name))
      }
      own.exec('COMMIT')
      const {log, items} = rowsOf(own)
      const tables = Object.fromEntries(tableNames.map(name => [name, new Map()]))
      for (const row of items) (tables[row.table] ??= new Map()).set(row.id, JSON.parse(row.text))
      const entries = log.flatMap(row => JSON.parse(row.text))
      flushed(mark, 'w')
      db = own
      return {entries, tables}
    } catch (error) {
      own?.close()
      // That close may have folded a left -wal into the file. Then nothing is missing, and the mark goes with it.
      if (own && !existsSync(file + '-wal')) removed(mark)
      throw told(error)
    }
  }

  async function append({entries = [], changes = [], flush = false}) {
    held()
    write(flush, own => {
      for (const {table, id: name, value} of changes) {
        if (value === null) own.prepare('DELETE FROM item WHERE tab=? AND id=?').run(table, name)
        else put(own, table, name, JSON.stringify(value))
      }
      if (entries.length) insert(own, entries[0].seq, JSON.stringify(entries))
    })
    return {seq: entries.at(-1)?.seq ?? null}
  }

  // The mark goes first: from here on a missing -wal is what a clean close leaves.
  function close() {
    if (!db) return
    const own = db
    db = null
    try {
      removed(mark)
    } finally {
      own.close()
    }
  }

  function copy(to = file + '.copy-' + randomUUID()) {
    if (existsSync(to + '-wal') || existsSync(to + '-open')) throw fail('store_exists')
    try {
      // VACUUM INTO takes an empty file, and this one has the mode that a store has.
      closeSync(openSync(to, 'wx', 0o600))
    } catch (error) {
      throw error.code === 'EEXIST' ? fail('store_exists') : error
    }
    const closed = !db
    try {
      if (closed) open()
      db.prepare('VACUUM INTO ?').run(to)
      flushed(to, 'r+')
    } catch (error) {
      removed(to)
      throw error
    } finally {
      if (closed) close()
    }
    return openStore({file: to, key, id, machine, program, random})
  }

  function snapshot() {
    const own = held()
    own.exec('BEGIN')
    try {
      return rowsOf(own)
    } finally {
      own.exec('COMMIT')
    }
  }

  function fill({log, items}) {
    write(true, own => {
      if (own.prepare('SELECT 1 FROM log UNION ALL SELECT 1 FROM item LIMIT 1').get()) throw fail('store_exists')
      for (const {seq, text} of log) insert(own, seq, text)
      for (const {table, id: name, text} of items) put(own, table, name, text)
    })
  }

  function about() {
    const meta = metaOf(held())
    return {id: meta.id, machine: meta.machine, program: meta.program}
  }

  return Object.freeze({open, append, close, copy, snapshot, fill, about})
}
