// @ts-check
// IndexedDB in memory, as far as indexedStore and web/note-link.js use it. Transactions of one database run one
// after the other and commit all or nothing. fail(name) makes the next readwrite transaction of that database abort.

const later = () => new Promise(done => setImmediate(done))
const inOrder = (one, other) => (one < other ? -1 : one > other ? 1 : 0)

export function fakeIndexedDB() {
  const databases = new Map(),
    failing = new Set()

  function transaction(name, database, names, mode) {
    const work = []
    const tx = /** @type {any} */ ({error: null, oncomplete: null, onabort: null})
    const tables = new Map()
    const request = (run, table) => {
      const made = /** @type {any} */ ({result: undefined, onsuccess: null})
      work.push(() => {
        made.result = run(tables.get(table))
        made.onsuccess?.()
      })
      return made
    }
    tx.objectStore = table => {
      if (![names].flat().includes(table)) throw new Error('not_in_scope')
      const keys = rows => [...rows.keys()].sort(inOrder)
      return {
        get: key => request(rows => structuredClone(rows.get(key)), table),
        getAll: () => request(rows => keys(rows).map(key => structuredClone(rows.get(key))), table),
        getAllKeys: () => request(keys, table),
        put: (value, key) => {
          const copy = structuredClone(value)
          return request(rows => void rows.set(key, copy), table)
        },
        delete: key => request(rows => void rows.delete(key), table),
        clear: () => request(rows => rows.clear(), table)
      }
    }
    database.last = database.last.then(async () => {
      await later()
      for (const table of [names].flat()) tables.set(table, new Map(database.tables.get(table)))
      for (let next = work.shift(); next; next = work.shift()) next()
      if (mode === 'readwrite' && failing.delete(name)) {
        tx.error = new Error('not_stored')
        return tx.onabort?.()
      }
      for (const [table, rows] of tables) database.tables.set(table, rows)
      tx.oncomplete?.()
    })
    return tx
  }

  const connection = (name, database) => ({
    get version() {
      return database.version
    },
    objectStoreNames: {contains: table => database.tables.has(table)},
    createObjectStore: table => void database.tables.set(table, new Map()),
    transaction: (names, mode = 'readonly') => transaction(name, database, names, mode),
    close() {},
    onversionchange: null
  })

  return {
    fail: name => void failing.add(name),
    names: () => [...databases.keys()],
    open(name, version) {
      const request = /** @type {any} */ ({
        result: null,
        error: null,
        transaction: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null
      })
      later().then(() => {
        const there = databases.get(name)
        const database = there ?? {version: 0, tables: new Map(), last: Promise.resolve()}
        databases.set(name, database)
        request.result = connection(name, database)
        const wanted = version ?? (database.version || 1)
        if (wanted > database.version) {
          let aborted = false
          request.transaction = {abort: () => void (aborted = true)}
          request.onupgradeneeded?.()
          if (aborted) {
            if (!there) databases.delete(name)
            request.error = new DOMException('aborted', 'AbortError')
            return request.onerror?.({preventDefault() {}})
          }
          database.version = wanted
        }
        request.onsuccess?.()
      })
      return request
    }
  }
}
