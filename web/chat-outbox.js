// Contract 5.14, part 1: what the person sent is on the device before it leaves, and is sent once however often it is
// tried. Text, references and files are sealed with a key that cannot be exported and stands beside them.

const DATABASE = 'luma-chat-outbox'
// A browser that answers so has no database for this page.
const SHUT = ['InvalidStateError', 'SecurityError']
const encoder = new TextEncoder(),
  decoder = new TextDecoder()

// The adapter over IndexedDB: one object store by scope, and in it 'key', 'item:<key>' and 'draft:<chat>'.
export function indexedStore(factory = globalThis.indexedDB) {
  let opened
  const open = version =>
    new Promise((resolve, reject) => {
      const request = factory.open(DATABASE, version?.number)
      // A new database is made empty. A scope gets its store with a version of its own.
      request.onupgradeneeded = () => {
        if (version) request.result.createObjectStore(version.scope)
      }
      request.onsuccess = () => {
        request.result.onversionchange = () => {
          request.result.close()
          opened = undefined
        }
        resolve(request.result)
      }
      request.onerror = () => reject(request.error)
    })
  async function database(scope) {
    // Another tab may add its scope at the same time, and then the version that was asked for is taken.
    for (let tries = 0; ; tries++) {
      try {
        const db = await (opened ??= open())
        if (db.objectStoreNames.contains(scope)) return db
        db.close()
        opened = open({number: db.version + 1, scope})
        await opened
      } catch (error) {
        opened = undefined
        if (error?.name !== 'VersionError' || tries > 3) throw error
      }
    }
  }
  async function run(scope, mode, work) {
    const db = await database(scope)
    return new Promise((resolve, reject) => {
      const tx = db.transaction(scope, mode, {durability: 'strict'})
      const result = work(tx)
      tx.oncomplete = () => resolve(result())
      tx.onabort = () => reject(tx.error ?? Error('not_stored'))
    })
  }
  // The database as it stands, or null where there is none. None is made for the asking.
  const existing = () =>
    new Promise((resolve, reject) => {
      let none = !factory
      const failed = error => (none || SHUT.includes(error?.name) ? resolve(null) : reject(error))
      if (none) return resolve(null)
      try {
        const request = factory.open(DATABASE)
        // Only a database that is not there asks to be made, and giving that up leaves none.
        request.onupgradeneeded = () => {
          none = true
          request.transaction.abort()
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = event => {
          event.preventDefault?.()
          failed(request.error)
        }
      } catch (error) {
        failed(error)
      }
    })
  // One transaction over the stores there are that which names. null where there are none.
  async function stores(which, mode, work) {
    const db = await existing()
    if (!db) return null
    try {
      const names = [...db.objectStoreNames].filter(which)
      if (!names.length) return null
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(names, mode, {durability: 'strict'})
        const results = names.map(name => work(tx.objectStore(name)))
        tx.oncomplete = () => resolve(results)
        tx.onabort = () => reject(tx.error ?? Error('not_stored'))
      })
    } finally {
      db.close()
    }
  }
  const only = scope => name => scope === null || name === scope
  return {
    read: scope =>
      run(scope, 'readonly', tx => {
        const table = tx.objectStore(scope),
          names = table.getAllKeys(),
          values = table.getAll()
        return () => names.result.map((name, i) => [name, values.result[i]])
      }),
    // change is given what is held and answers what is to be held, in one transaction. undefined takes it out.
    update: (scope, name, change) =>
      run(scope, 'readwrite', tx => {
        const table = tx.objectStore(scope),
          request = table.get(name)
        let next
        request.onsuccess = () => {
          next = change(request.result)
          if (next === undefined) table.delete(name)
          else if (next !== request.result) table.put(next, name)
        }
        return () => next
      }),
    // A scope, or with null all of them: how many records stand, and clearing them, the key with them.
    count: async scope =>
      (await stores(only(scope), 'readonly', table => table.count()))?.reduce(
        (sum, request) => sum + request.result,
        0
      ) ?? 0,
    clear: async scope => {
      await stores(only(scope), 'readwrite', table => table.clear())
    },
    keepOnly: async scopes => {
      await stores(
        name => !scopes.includes(name),
        'readwrite',
        table => table.clear()
      )
    }
  }
}

// One block: the length of the JSON, the JSON, then the bytes of the files.
function pack({files, ...content}) {
  const parts = files?.map(file => new Uint8Array(file.bytes)) ?? []
  const head = encoder.encode(
    JSON.stringify({...content, files: files?.map(({bytes, ...file}, i) => ({...file, size: parts[i].length}))})
  )
  const block = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 4 + head.length))
  new DataView(block.buffer).setUint32(0, head.length)
  let at = 4
  for (const part of [head, ...parts]) {
    block.set(part, at)
    at += part.length
  }
  return block
}
function unpack(block) {
  let at = 4 + new DataView(block).getUint32(0)
  const {files, ...content} = JSON.parse(decoder.decode(new Uint8Array(block, 4, at - 4)))
  if (files)
    content.files = files.map(({size, ...file}) => ({...file, bytes: new Uint8Array(block.slice(at, (at += size)))}))
  return content
}

// Contract 5.13, 5: the ID that chats.files takes for a file.
const fileId = crypto =>
  'file_' +
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')

// Clears one scope, or with null all, also where no outbox was made.
export async function clearOutbox({scope = null, store = indexedStore()} = {}) {
  try {
    await store.clear(scope)
  } catch (error) {
    // A sign-out is told of records that stay, or may stay: what cannot be read may still be there.
    if (await store.count(scope).catch(() => 1)) throw error
  }
}

export function createOutbox({
  scope,
  scopes = null,
  store = indexedStore(),
  crypto = globalThis.crypto,
  clock = {now: Date.now},
  uuid = () => crypto.randomUUID()
}) {
  // What the device would not take lives here, as long as the page.
  const tab = new Map(),
    listeners = new Set()
  let last = Promise.resolve(),
    others
  const inTurn = work => {
    const next = last.then(work)
    last = next.catch(() => {})
    return next
  }
  const emit = event => {
    for (const listener of listeners) listener(event)
  }
  // With a list of scopes, what every other one left is cleared. A failed clearing waits for the next createOutbox.
  const ready = () =>
    (others ??= Promise.resolve()
      .then(() => scopes && store.keepOnly([...scopes, scope]))
      .catch(() => {}))
  const data = (name, iv) => ({name: 'AES-GCM', iv, additionalData: encoder.encode(JSON.stringify([scope, name]))})

  async function seal(name, content) {
    const made = await crypto.subtle.generateKey({name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt'])
    // Two tabs that make the first key at once both take the one that was written first.
    const key = await store.update(scope, 'key', held => held ?? made)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    return {iv, box: await crypto.subtle.encrypt(data(name, iv), key, pack(content))}
  }
  // The records of the device whose name starts so, opened. One that does not open is as if it were not there.
  async function device(prefix) {
    await ready()
    const records = new Map(await store.read(scope).catch(() => []))
    const found = new Map()
    for (const [name, record] of records) {
      if (!name.startsWith(prefix) || !records.has('key')) continue
      const {iv, box, ...clear} = record
      try {
        found.set(name, {clear, content: unpack(await crypto.subtle.decrypt(data(name, iv), records.get('key'), box))})
      } catch {}
    }
    return found
  }
  const toItem = (name, {clear: {n, ...clear}, content: {files, ...content}}) => ({
    n,
    item: {key: name.slice(5), ...clear, ...content, draft: {files}, kept: 'device'}
  })
  async function items() {
    const found = new Map()
    for (const [name, record] of await device('item:')) found.set(name, toItem(name, record))
    for (const [name, held] of tab) if (name.startsWith('item:')) found.set(name, held)
    return found
  }
  const give = ({item}) => structuredClone(item)

  async function put(input) {
    const key = input.key ?? uuid(),
      name = 'item:' + key
    const held = await items()
    if (held.has(name)) return give(held.get(name))
    const n = Math.max(0, ...[...held.values()].map(one => one.n)) + 1
    const item = structuredClone({
      key,
      chat: input.chat,
      text: input.text,
      references: input.references ?? [],
      machine: input.machine ?? null,
      answer_only: !!input.answer_only,
      local_only: !!input.local_only,
      ...(input.universe && {universe: input.universe}),
      at: input.at ?? clock.now(),
      state: 'sending',
      code: null,
      draft: {files: (input.draft?.files ?? []).map(file => ({...file, id: file.id ?? fileId(crypto)}))},
      kept: 'device'
    })
    try {
      const {key: _, text, references, draft, kept, ...clear} = item
      const sealed = await seal(name, {text, references, files: draft.files})
      await store.update(scope, name, () => ({...clear, n, ...sealed}))
    } catch {
      item.kept = 'tab'
      tab.set(name, {n, item})
    }
    emit({type: 'put', key, chat: item.chat})
    return give({item})
  }

  // patch null takes the item out. A withdrawn one stays withdrawn.
  async function settle(type, key, patch, more) {
    const name = 'item:' + key,
      found = (await items()).get(name)
    if (!found) return
    const {item} = found
    if (patch && (item.state === 'withdrawn' || (item.state === patch.state && item.code === patch.code))) return
    if (item.kept === 'tab') {
      if (patch) Object.assign(item, patch)
      else tab.delete(name)
    } else {
      try {
        await store.update(scope, name, record => (patch && record ? {...record, ...patch} : undefined))
      } catch (error) {
        if (!patch) throw error
        // The device still says sending and would send again after a reload. It goes, and the tab keeps the item.
        await store.update(scope, name, () => undefined)
        tab.set(name, {n: found.n, item: {...item, ...patch, kept: 'tab'}})
      }
    }
    emit({type, key, chat: item.chat, ...more})
  }

  async function keep(chat, draft) {
    const name = 'draft:' + chat
    await ready()
    tab.delete(name)
    const remove = () => store.update(scope, name, () => undefined).catch(() => {})
    if (draft) {
      const {text, references, files, ...clear} = draft
      try {
        const sealed = await seal(name, {text, references, files})
        await store.update(scope, name, () => ({...clear, ...sealed}))
      } catch {
        await remove()
        tab.set(name, structuredClone(draft))
      }
    } else await remove()
    emit({type: 'draft', chat})
    // Where the draft now stands.
    return draft ? (tab.has(name) ? 'tab' : 'device') : null
  }
  async function draftOf(chat) {
    const name = 'draft:' + chat
    if (tab.has(name)) return structuredClone(tab.get(name))
    const found = (await device(name)).get(name)
    return found ? {...found.clear, ...found.content} : null
  }

  async function clear() {
    await ready()
    tab.clear()
    await clearOutbox({scope, store})
    emit({type: 'cleared'})
  }

  return {
    put: item => inTurn(() => put(item)),
    all: chat =>
      inTurn(async () =>
        [...(await items()).values()]
          .sort((one, two) => one.n - two.n)
          .map(give)
          .filter(item => chat == null || item.chat === chat)
      ),
    accepted: (key, {operation, turn}) => inTurn(() => settle('accepted', key, null, {operation, turn})),
    refused: (key, code) => inTurn(() => settle('refused', key, {state: 'refused', code})),
    withdrawn: key => inTurn(() => settle('withdrawn', key, {state: 'withdrawn'})),
    drop: key => inTurn(() => settle('dropped', key, null)),
    // Runs work for one item that still has to be sent, in one tab at a time. Without Web Locks the key alone makes a
    // repeat harmless. work is not run in turn: it calls accepted and the others itself.
    claim(key, work) {
      const run = async () => {
        const found = await inTurn(async () => (await items()).get('item:' + key))
        return found?.item.state === 'sending' ? work(give(found)) : null
      }
      const locks = globalThis.navigator?.locks
      if (!locks) return run()
      return locks.request('luma-chat-send:' + scope + ':' + key, {ifAvailable: true}, lock => (lock ? run() : null))
    },
    draft: (chat, ...value) => inTurn(() => (value.length ? keep(chat, value[0]) : draftOf(chat))),
    clear: () => inTurn(clear),
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}
