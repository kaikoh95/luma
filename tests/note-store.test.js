import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as vault from '../web/workspace-crypto.js'
import {createReplica, memoryStore} from '../web/workspace-replica.js'
import {createNoteStore} from '../web/note-store.js'
import {choiceCard} from '../web/note-choice.js'
import {fakeDocument, flush} from './pages/dom.js'
import {clock} from './support/clock.js'

const account = 'account_1',
  workspace = 'workspace_1'
const lost = () => new Error('lost')

// The coordinator as far as the replica asks it: receipts, and a feed of sealed rows.
async function coordinator() {
  const pair = await vault.deviceKeys(),
    key = await vault.newKey()
  const fed = [],
    submitted = []
  let n = 0
  const api = {
    pair,
    submitted,
    // Entry -> answer. A test replaces it.
    answer: () => ({}),
    async push(table, id, revision, row) {
      const place = [account, workspace, table, id, revision, 1]
      const sealed = await vault.seal(key, place, new TextEncoder().encode(JSON.stringify(row)))
      fed.push({table, id, revision, n: ++n, line: 'first', box: Buffer.from(sealed).toString('base64url')})
    },
    link: {
      async submit(entry) {
        submitted.push(entry)
        const more = await api.answer(entry)
        return {ok: true, outcome: 'applied', revision: 1, n: ++n, held: null, line: 'first', ...more}
      },
      async feed({cursor}) {
        const rows = fed.filter(row => row.n > cursor)
        return {
          ok: true,
          rows,
          next: rows.at(-1)?.n ?? cursor,
          snapshot: false,
          keyVersion: 1,
          envelope: await vault.wrap({key, keyVersion: 1, workspace, recipient: pair.publicKey}),
          line: 'first',
          ancestry: [],
          more: null
        }
      },
      acknowledge: async () => ({ok: true})
    }
  }
  return api
}

let operations = 0
function replicaOf(server, store) {
  const {publicKey, privateKey} = server.pair
  return createReplica({
    store,
    link: server.link,
    device: {id: 'app-1', publicKey, privateKey},
    account,
    workspace,
    newId: () => 'op_' + ++operations
  })
}

const noteRow = (id, text, more = {}, body = {}) => ({
  kind: 'note',
  id,
  revision: 2,
  account,
  workspace,
  status: 'known',
  title: null,
  author: {kind: 'owner'},
  ...more,
  body: {text, files: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...body}
})

async function world({server, store = memoryStore(), locks = null, channel, today, door = {}, universe} = {}) {
  server ??= await coordinator()
  const replica = replicaOf(server, store)
  await replica.open()
  const state = {online: true, scope: 'scope_a', today: [], edits: []}
  const real = replica.edit
  replica.edit = async asked => {
    state.edits.push(asked)
    await state.gate
    return real(asked)
  }
  const shell = {
    scope: () => state.scope,
    online: () => state.online,
    ...(universe && {universe}),
    async today(op, data) {
      state.today.push({op, data})
      if (!state.online) throw lost()
      return (await today?.(data)) ?? {autosave: true, publishV1: true, publicShareV1: false, writing: {enabled: false}}
    }
  }
  const client = {
    async call(entry, input, options) {
      if (!state.online || !door[entry]) throw lost()
      return door[entry](input, options)
    }
  }
  const notes = createNoteStore({
    shell,
    scope: 'scope_a',
    device: 'app-1',
    replica,
    client,
    clock: clock({at: 0}),
    locks,
    channel
  })
  const request = data => notes.request({kind: 'notes', ...data})
  const have = async (id, text, more, body) => {
    await server.push('notes', id, 2, noteRow(id, text, more, body))
    await replica.sync()
  }
  return {server, store, replica, notes, request, state, have}
}

const open = async (w, id) => (await w.request({op: 'draft', id})).note
const save = (w, note, text) =>
  w.request({op: 'edit', id: note.id, version: note.version, text, checkpoint: true, draft: true})
const uuid = n => `0000000${n}-0000-4000-8000-000000000000`

test('each op of today: the answer has the fields that web/note-editor.js reads, from the copy, offline too', async () => {
  const w = await world()
  await w.have('a', '- [ ] milk', {}, {files: ['m1']})
  await w.server.push('media', 'm1', 1, {
    id: 'm1',
    revision: 1,
    status: 'known',
    body: {
      note: 'a',
      name: 'memo.m4a',
      kind: 'audio',
      type: 'audio/mp4',
      size: 3,
      raw: 'f'.repeat(64),
      sound: true,
      duration: 2,
      anchor: 0,
      transcript: 'hello'
    }
  })
  await w.replica.sync()
  await w.request({op: 'draft'})
  w.state.online = false

  const capabilities = await w.request({op: 'draft'})
  assert.equal(capabilities.autosave, true)
  assert.equal(capabilities.publishV1, true)
  assert.deepEqual(capabilities.writing, {enabled: false})

  const note = await open(w, 'a')
  assert.equal(note.text, '- [ ] milk')
  assert.match(note.version, /^r:/)
  const [file] = note.attachments
  assert.deepEqual(
    [file.id, file.name, file.kind, file.mime, file.size, file.fingerprint, file.sound, file.duration, file.anchor],
    ['m1', 'memo.m4a', 'audio', 'audio/mp4', 3, 'f'.repeat(64), true, 2, 0]
  )
  const heard = await w.request({
    op: 'attachment',
    action: 'transcript',
    id: 'a',
    fileId: 'm1',
    revision: file.transcript
  })
  assert.equal(heard.text, 'hello')

  const proof = await w.request({op: 'draft', id: 'a', version: note.version, checkLine: 0})
  assert.deepEqual(proof, {note: {id: 'a', version: note.version}, openLine: 0})

  const created = (await w.request({op: 'create', draftId: uuid(1), text: 'new', checkpoint: true, draft: true})).saved
  assert.deepEqual([created.id, created.text, created.draft, typeof created.version], [uuid(1), 'new', true, 'string'])
  assert.equal(created.createdAt, '1970-01-01T00:00:00.000Z')

  const edited = (await save(w, note, '- [ ] milk\n- [ ] eggs')).saved
  assert.deepEqual([edited.id, edited.text, edited.draft], ['a', '- [ ] milk\n- [ ] eggs', true])
  assert.notEqual(edited.version, note.version)

  const ticked = (await w.request({op: 'toggle', id: 'a', version: edited.version, line: 0, checked: true})).saved
  assert.equal(ticked.text, '- [x] milk\n- [ ] eggs')
  const pinned = (await w.request({op: 'pin', id: 'a', version: ticked.version, pinned: true})).saved
  assert.equal(pinned.pinned, true)
  const shown = (await w.request({op: 'publish', id: 'a', version: pinned.version})).saved
  assert.equal(shown.draft, undefined)
  assert.equal(shown.text, pinned.text)
  assert.equal((await w.request({op: 'published', id: 'a'})).note.text, shown.text)

  const kept = (
    await w.request({
      op: 'attachment',
      action: 'saveTranscript',
      id: 'a',
      version: shown.version,
      fileId: 'm1',
      text: 'hi'
    })
  ).saved
  assert.equal(kept.text, shown.text)
  const now = await w.request({
    op: 'attachment',
    action: 'transcript',
    id: 'a',
    fileId: 'm1',
    revision: kept.attachments[0].transcript
  })
  assert.equal(now.text, 'hi')

  await w.request({op: 'remove', id: 'a', version: kept.version})
  await assert.rejects(open(w, 'a'), {status: 404})
})

test('the label after edit, before and after the receipt, offline, and with newer typing under way. A late receipt never says Saved over a younger edit', async () => {
  const w = await world()
  await w.have('a', 'one')
  const note = await open(w, 'a')
  assert.equal(w.notes.state('a'), 'Saved')

  const first = save(w, note, 'two')
  assert.equal(w.notes.state('a'), 'Saving')
  const saved = (await first).saved
  assert.equal(w.notes.state('a'), 'Saved on this device')
  w.state.online = false
  assert.equal(w.notes.state('a'), 'Offline. Saved on this device')
  w.state.online = true

  let release
  w.server.answer = () => new Promise(done => (release = done))
  const sending = w.replica.sync()
  while (!release) await flush()
  const younger = save(w, saved, 'three')
  assert.equal(w.notes.state('a'), 'Saving')
  const seen = []
  w.notes.on(() => seen.push(w.notes.state('a')))
  w.server.answer = () => new Promise(() => {})
  release({})
  await younger
  await flush()
  assert.notEqual(w.notes.state('a'), 'Saved')
  assert.ok(!seen.includes('Saved'))
  w.notes.dispose()
  void sending
})

test('each edit goes to edit of a real createReplica over a scripted link, with on as the editor began with it', async () => {
  const w = await world()
  await w.have('a', 'began')
  const note = await open(w, 'a')
  // Another change arrives by the feed. The editor has not seen it.
  await w.server.push('notes', 'a', 3, noteRow('a', 'theirs', {revision: 3}))
  await w.replica.sync()
  await save(w, note, 'mine')
  const [asked] = w.state.edits
  assert.deepEqual(asked.change, {op: 'edit', fields: {text: 'mine', draft: true}})
  assert.deepEqual(asked.on, {text: 'began', draft: null})
  await w.replica.sync()
  assert.deepEqual(w.server.submitted.at(-1).on, {text: 'began', draft: null})
})

test('typing 300 keys during a slow save: edits join while they wait, and the text at the end is that of the page', async () => {
  const w = await world()
  await w.have('a', '')
  const note = await open(w, 'a')
  let go
  w.state.gate = new Promise(done => (go = done))
  const first = save(w, note, 'k')
  await flush()
  const rest = []
  for (let i = 2; i <= 301; i++) rest.push(save(w, note, 'k'.repeat(i)))
  go()
  const answers = await Promise.all([first, ...rest])
  assert.equal(w.replica.outbox().length, 2)
  assert.equal(answers.at(-1).saved.text, 'k'.repeat(301))
  assert.equal(w.replica.outbox()[1].change.fields.text, 'k'.repeat(301))
  assert.equal(w.replica.outbox()[1].on.text, 'k')
})

test('a lost answer and more typing: no conflict and no second note', async () => {
  const w = await world()
  const made = (await w.request({op: 'create', draftId: uuid(2), text: 'a', checkpoint: true, draft: true})).saved
  // The coordinator has the create, and its reply is lost.
  w.server.answer = () => {
    throw lost()
  }
  await w.replica.sync()
  const next = (await save(w, made, 'ab')).saved
  w.server.answer = () => ({})
  await w.replica.sync()
  const creates = w.server.submitted.filter(entry => entry.change.op === 'create')
  assert.equal(new Set(creates.map(entry => entry.operation)).size, 1)
  assert.equal(w.server.submitted.at(-1).on.text, 'a')
  assert.equal(w.notes.choice(uuid(2)), null)
  assert.equal(w.notes.state(uuid(2)), 'Saved')
  assert.equal(next.text, 'ab')
})

const heldRow = (id, item, change, on) => ({
  id,
  workspace,
  account,
  item,
  base: 1,
  change,
  on,
  device: 'other',
  at: 1,
  closed: null
})
const press = (host, label) => {
  const walk = node =>
    node.tag === 'button' && node.textContent === label ? node : node.childNodes.map(walk).find(Boolean)
  const button = walk(host)
  assert.ok(button, label)
  button.onclick()
  return button
}
const labels = node => (node.tag === 'button' ? [node.textContent] : node.childNodes.flatMap(labels))

test('held: keep both, use mine, keep theirs. A held delete. A refused entry: save as a new note keeps the newest text and drops only after the create is in the outbox, also with a crash between the two. Copy. Drop after a second press', async () => {
  globalThis.document = fakeDocument()
  const w = await world()
  await w.have('a', 'theirs')
  const held = async (id, change, on = {text: 'base'}) => {
    await w.server.push('held', id, 1, heldRow(id, 'a', change, on))
    await w.replica.sync()
  }
  for (const [id, choice] of [
    ['h1', 'new'],
    ['h2', 'restore'],
    ['h3', 'discard']
  ]) {
    await held(id, {op: 'edit', fields: {text: 'mine ' + id}})
    assert.equal(w.notes.state('a'), 'Needs your choice')
    const asked = w.notes.choice('a')
    assert.deepEqual(
      [asked.id, asked.mine, asked.theirs, asked.base, asked.kind],
      [id, 'mine ' + id, 'theirs', 'base', 'edit']
    )
    const host = document.createElement('div')
    choiceCard(host, asked, {})
    assert.deepEqual(labels(host), ['Keep both', 'Use mine', 'Keep theirs', 'Compare'])
    assert.match(host.textContent, /Nothing was lost/)
    press(host, 'Compare')
    assert.ok(host.textContent.includes('mine ' + id) && host.textContent.includes('theirs'))
    await w.notes.resolve('a', choice)
    const sent = w.replica.outbox().at(-1)
    assert.deepEqual(sent.change, {op: 'resolve', held: id, choice})
    assert.equal(sent.on.text, 'theirs')
    assert.equal(w.notes.choice('a'), null)
    await w.server.push('held', id, 1, {...heldRow(id, 'a', {op: 'edit', fields: {}}, null), closed: choice})
    await w.replica.sync()
  }

  for (const [id, fields, offers] of [
    ['h4', undefined, ['Delete anyway', 'Keep the note']],
    ['h5', {title: 'Was', text: 'gone text'}, ['Keep both', 'Delete anyway', 'Keep the note', 'Compare']]
  ]) {
    await held(id, {op: 'delete', ...(fields && {fields})}, null)
    const host = document.createElement('div')
    choiceCard(host, w.notes.choice('a'), {})
    assert.deepEqual(labels(host), offers)
    if (fields) assert.ok(host.textContent.includes('Was') && host.textContent.includes('gone text'))
    await w.notes.resolve('a', 'discard')
    await w.server.push('held', id, 1, {...heldRow(id, 'a', {op: 'delete'}, null), closed: 'discard'})
    await w.replica.sync()
  }

  // Refused for good, with newer text behind it.
  const note = await open(w, 'a')
  w.server.answer = () => ({ok: false, code: 'invalid_input'})
  const one = (await save(w, note, 'refused')).saved
  await w.replica.sync()
  await save(w, one, 'newest')
  assert.equal(w.notes.state('a'), 'Not accepted')
  const refused = w.notes.choice('a')
  assert.deepEqual([refused.kind, refused.mine], ['refused', 'newest'])
  assert.ok(refused.reason)

  const copied = []
  const host = document.createElement('div')
  let drops = 0
  choiceCard(host, refused, {keep: () => copied.push(refused.mine), discard: () => drops++})
  assert.deepEqual(labels(host), ['Save as a new note', 'Copy the text', 'Drop this change'])
  press(host, 'Copy the text')
  assert.deepEqual(copied, ['newest'])
  const armed = press(host, 'Drop this change')
  assert.equal(drops, 0)
  armed.onclick()
  assert.equal(drops, 1)

  // The app ends between the create and the drop.
  const drop = w.replica.drop
  w.replica.drop = () => Promise.reject(Error('crashed'))
  await assert.rejects(w.notes.resolve('a', 'new'), /crashed/)
  const creates = () => w.replica.outbox().filter(entry => entry.change.op === 'create')
  assert.equal(creates().length, 1)
  assert.equal(creates()[0].change.fields.text, 'newest')
  assert.equal(w.notes.choice('a').mine, 'newest')
  w.replica.drop = drop
  await w.notes.resolve('a', 'new')
  assert.equal(creates().length, 1)
  assert.deepEqual(
    w.replica.outbox().filter(entry => entry.id === 'a'),
    []
  )

  w.server.answer = () => ({ok: false, code: 'not_found'})
  await w.have('b', 'b')
  await save(w, await open(w, 'b'), 'b2')
  await w.replica.sync()
  await w.notes.drop('b')
  assert.deepEqual(
    w.replica.outbox().filter(entry => entry.id === 'b'),
    []
  )
})

// Web Locks and BroadcastChannel as far as the store uses them, for tabs of one browser.
function browser() {
  const held = new Map(),
    channels = new Set()
  const locks = {
    async request(name, options, run = options) {
      while (held.has(name)) {
        if (options.ifAvailable) return run(null)
        await held.get(name)
      }
      let free
      held.set(name, new Promise(done => (free = done)))
      try {
        return await run({name})
      } finally {
        held.delete(name)
        free()
      }
    }
  }
  const channel = () => {
    const mine = {
      onmessage: null,
      postMessage(data) {
        for (const other of channels) if (other !== mine) queueMicrotask(() => other.onmessage?.({data}))
      },
      close: () => channels.delete(mine)
    }
    channels.add(mine)
    return mine
  }
  return {locks, channel}
}

test('two tabs: one edits, the other reads, takes over, and loses nothing. The same without Web Locks', async () => {
  for (const withLocks of [true, false]) {
    const {locks, channel} = browser()
    const server = await coordinator(),
      store = memoryStore()
    const tab = () => world({server, store, locks: withLocks ? locks : null, channel})
    const one = await tab()
    await one.have('a', 'start')
    const two = await tab()
    await two.replica.open()

    const note = await open(one, 'a')
    let typed = 'start and typed'
    const release = await one.notes.claim('a', {flush: () => save(one, note, typed)})
    assert.equal(typeof release, 'function')
    const second = await two.notes.claim('a')
    if (withLocks) {
      assert.equal(second, null)
      assert.equal((await open(two, 'a')).text, 'start')
      const lost = []
      one.notes.on(event => event.lost && lost.push(event.id))
      assert.equal(typeof (await two.notes.claim('a', {take: true})), 'function')
      assert.deepEqual(lost, ['a'])
      await two.replica.open()
      const theirs = await open(two, 'a')
      assert.equal(theirs.text, typed)
      await save(two, theirs, typed + ' more')
    } else {
      const theirs = await open(two, 'a')
      await save(one, note, typed)
      // Made on what this editor began with, so the coordinator merges and nothing is written over.
      await save(two, theirs, 'start in two')
      assert.equal(two.replica.outbox().length, 2)
      assert.equal(two.replica.outbox()[1].on.text, 'start')
    }
    one.notes.dispose()
    two.notes.dispose()
  }
})

test('words saved just before the page closes are kept on the device', async () => {
  const w = await world()
  await w.have('a', 'start')
  const note = await open(w, 'a')
  const saved = save(w, note, 'start and the last words')
  w.notes.dispose()
  await saved.catch(() => {})
  assert.equal(w.replica.outbox().at(-1)?.change.fields.text, 'start and the last words')
  await assert.rejects(open(w, 'a'), {code: 'closed'})
})

test('a change of account disposes everything and nothing of the first is left in memory', async () => {
  const w = await world()
  await w.have('a', 'secret of the first')
  const note = await open(w, 'a')
  const events = []
  w.notes.on(event => events.push(event))
  w.state.scope = 'scope_b'
  await assert.rejects(save(w, note, 'x'), {code: 'closed'})
  await assert.rejects(open(w, 'a'), {code: 'closed'})
  assert.equal(w.notes.state('a'), null)
  assert.equal(w.notes.choice('a'), null)
  await w.replica.sync()
  assert.deepEqual(events, [])
  assert.equal(w.replica.outbox().length, 0)
})

test('a held transcript of a file of the note, made on another device, is a choice of that note: Use mine and Keep theirs send a resolve of kind media for the file, and Keep both is not offered', async () => {
  globalThis.document = fakeDocument()
  const w = await world()
  await w.have('a', 'text', {}, {files: ['m1']})
  await w.server.push('media', 'm1', 1, {
    id: 'm1',
    status: 'known',
    body: {note: 'a', name: 'memo.m4a', transcript: 'theirs'}
  })
  for (const [id, choice, label] of [
    ['h1', 'restore', 'Use mine'],
    ['h2', 'discard', 'Keep theirs']
  ]) {
    await w.server.push(
      'held',
      id,
      1,
      heldRow(id, 'm1', {op: 'edit', fields: {transcript: 'mine'}}, {transcript: 'old'})
    )
    await w.replica.sync()
    assert.equal(w.notes.state('a'), 'Needs your choice')
    const asked = w.notes.choice('a')
    assert.deepEqual(
      [asked.kind, asked.mine, asked.theirs, asked.file.name],
      ['transcript', 'mine', 'theirs', 'memo.m4a']
    )
    const host = document.createElement('div')
    choiceCard(host, asked, {
      keep: () => w.notes.resolve('a', 'restore'),
      discard: () => w.notes.resolve('a', 'discard')
    })
    assert.ok(host.textContent.includes('memo.m4a'))
    assert.deepEqual(labels(host), ['Use mine', 'Keep theirs', 'Compare'])
    press(host, label)
    while (w.replica.outbox().length === 0) await flush()
    const [sent] = w.replica.outbox()
    assert.deepEqual([sent.kind, sent.id, sent.change], ['media', 'm1', {op: 'resolve', held: id, choice}])
    await w.server.push('held', id, 1, {...heldRow(id, 'm1', {op: 'edit', fields: {}}, null), closed: choice})
    await w.replica.sync()
  }
})

test('a note that the copy lacks is read from the door in all its ranges and taken into the copy, and a piece of a file comes in the form of today', async () => {
  const head = {id: 'a', revision: 4, title: null, author: {kind: 'owner'}, draftedBy: null, deleted: false}
  const ranges = [
    {from: 0, to: 3, length: 6, text: 'one'},
    {from: 3, to: 6, length: 6, text: 'two'}
  ]
  const w = await world({
    door: {
      'notes.open': input => ({head, body: {files: []}, files: [], ...ranges[input.from ? 1 : 0]}),
      'notes.file': input => ({index: input.index, raw: 3, data: Buffer.from([251, 255, 254]).toString('base64')})
    }
  })
  assert.equal((await open(w, 'a')).text, 'onetwo')
  assert.equal(w.replica.rows()[0].row.body.text, 'onetwo')
  const piece = await w.request({op: 'attachment', action: 'read', id: 'a', fileId: 'm1', offset: 0})
  assert.deepEqual(piece, {id: 'm1', offset: 0, bytes: Buffer.from([251, 255, 254]).toString('base64url')})
})

test('an op that the copy cannot answer sends what waits first and then asks with the version of today, only where today holds the same text', async () => {
  let theirs = 'mine'
  const w = await world({
    today: data => (data.op === 'draft' && data.id ? {note: {id: 'a', text: theirs, version: 'today-1'}} : undefined)
  })
  await w.have('a', 'start')
  const saved = (await save(w, await open(w, 'a'), 'mine')).saved
  await w.request({op: 'previewStart', id: 'a', version: saved.version})
  assert.equal(w.server.submitted.length, 1)
  assert.equal(w.state.today.at(-1).data.version, 'today-1')
  theirs = 'another'
  const again = await open(w, 'a')
  await assert.rejects(w.request({op: 'previewStart', id: 'a', version: again.version}), {status: 409})
})

test('offline, heads gives the notes of the copy that the filter and the query take, in one page, and with the coordinator in reach it asks notes.heads alone', async () => {
  const asked = [],
    tries = []
  let refuse = false
  const w = await world({
    door: {
      'notes.heads': (input, options) => {
        asked.push(input)
        tries.push(options.once)
        if (refuse) throw Object.assign(new Error('not_connected'), {code: 'not_connected', status: 403})
        return {items: [], next: 'h1.60', total: 61}
      }
    }
  })
  const at = day => `2026-12-0${day}T00:00:00.000Z`
  await w.have('a', 'Old and pinned', {}, {pinned: true, updatedAt: at(1)})
  await w.have('b', 'Shopping #home\n- [ ] milk\n- [x] bread', {}, {files: ['m1', 'm2'], updatedAt: at(3)})
  await w.have('c', 'A draft about milk', {title: 'Plans', draftedBy: {kind: 'owner'}}, {draft: true, updatedAt: at(2)})
  await w.have('e', 'Same day', {}, {updatedAt: at(2)})
  const media = (id, body) =>
    w.server.push('media', id, 1, {id, revision: 1, status: 'known', body: {note: 'b', ...body}})
  await media('m1', {name: 'memo.m4a', kind: 'audio', type: 'audio/mp4', size: 3, sound: true, duration: 2})
  await media('m2', {name: 'list.pdf', kind: 'file', type: 'application/pdf', size: 9})
  const gone = {kind: 'note', id: 'd', revision: 3, account, workspace, status: 'deleted', title: 'Gone', body: {}}
  await w.server.push('notes', 'd', 3, {...gone, author: {kind: 'owner'}})
  await w.replica.sync()

  // In reach: the answer of the coordinator and nothing of the copy.
  assert.deepEqual(await w.notes.heads({query: 'milk'}), {items: [], next: 'h1.60', total: 61})
  assert.deepEqual(asked, [{device: 'app-1', query: 'milk', filter: {}, cursor: null, limit: 60}])
  // One try, so that the copy shows at once where no answer comes.
  assert.deepEqual(tries, [true])
  // A refusal of the coordinator is handed on.
  refuse = true
  await assert.rejects(w.notes.heads(), {code: 'not_connected'})
  refuse = false

  w.state.online = false
  const all = await w.notes.heads()
  assert.deepEqual([all.items.map(head => head.id), all.next, all.total], [['a', 'b', 'c', 'e'], null, 4])
  assert.deepEqual(all.items[1], {
    id: 'b',
    revision: 2,
    title: null,
    line: 'Shopping #home',
    tags: ['#home'],
    pinned: false,
    draft: false,
    published: true,
    shared: null,
    files: 2,
    recordings: 1,
    tasks: {open: 1, done: 1},
    createdAt: at(1),
    updatedAt: at(3),
    author: {kind: 'owner'},
    draftedBy: null,
    deleted: false
  })
  const {title, draft, published, draftedBy} = all.items[2]
  assert.deepEqual([title, draft, published, draftedBy], ['Plans', true, false, {kind: 'owner'}])

  const ids = async asking => (await w.notes.heads(asking)).items.map(head => head.id)
  assert.deepEqual(await ids({query: 'milk'}), ['b', 'c'])
  assert.deepEqual(await ids({query: 'plans'}), ['c'])
  assert.deepEqual(await ids({filter: {pinned: true}}), ['a'])
  assert.deepEqual(await ids({filter: {drafts: true}}), ['c'])
  assert.deepEqual(await ids({filter: {tag: '#home'}}), ['b'])
  assert.deepEqual(await ids({filter: {files: true}}), ['b'])
  assert.deepEqual(await ids({filter: {recordings: true}, query: 'bread'}), ['b'])
  assert.deepEqual(await ids({filter: {recordings: true}, query: 'draft'}), [])
  // A deleted note of which the copy holds no text.
  const deleted = await w.notes.heads({filter: {deleted: true}})
  assert.equal(deleted.total, 1)
  const {id, line, tags, tasks, deleted: isDeleted} = deleted.items[0]
  assert.deepEqual([id, line, tags, tasks, isDeleted], ['d', null, null, null, true])
})

test('restore of a deleted note sends the change restore on the whole deleted row and answers the note, also for a tombstone that the copy did not hold', async () => {
  // Deleted on this device: the copy holds the row and its text.
  const w = await world()
  await w.have('a', 'start')
  const note = await open(w, 'a')
  await w.request({op: 'remove', id: 'a', version: note.version})
  await assert.rejects(open(w, 'a'), {status: 404})
  const {saved} = await w.request({op: 'restore', id: 'a'})
  assert.deepEqual(w.state.edits.at(-1), {
    kind: 'note',
    id: 'a',
    change: {op: 'restore'},
    on: {status: 'deleted', title: null, text: 'start', files: []}
  })
  assert.deepEqual(
    w.server.submitted.map(entry => entry.change.op),
    ['delete', 'restore']
  )
  assert.equal(saved.id, 'a')
  assert.equal(saved.text, 'start')
  assert.equal((await open(w, 'a')).text, 'start')

  // A tombstone that the copy never held: the door gives it, and after the receipt the note as it stands.
  let deleted = true
  const v = await world({
    door: {
      'notes.open': () => ({
        head: {id: 'b', revision: deleted ? 4 : 5, title: null, author: {kind: 'owner'}, draftedBy: null, deleted},
        body: {files: []},
        files: [],
        from: 0,
        to: 4,
        length: 4,
        text: 'back'
      })
    }
  })
  v.server.answer = () => {
    deleted = false
    return {revision: 5}
  }
  const back = await v.request({op: 'restore', id: 'b'})
  assert.deepEqual(v.state.edits.at(-1), {
    kind: 'note',
    id: 'b',
    change: {op: 'restore'},
    on: {status: 'deleted', title: null, files: [], text: 'back'}
  })
  assert.equal(v.server.submitted.length, 1)
  assert.equal(back.saved.id, 'b')
  assert.equal(back.saved.text, 'back')
})

test('the copy lists the chosen Universe offline, and a note of a Universe that is gone keeps its words', async () => {
  const all = [{id: 'u1', first: true}, {id: 'u2'}]
  let chosen = 'u2'
  const w = await world({universe: {id: () => chosen, all: () => all}})
  await w.have('old', 'from before', {universe: 'none'})
  w.state.online = false
  await w.request({op: 'create', draftId: uuid(1), text: 'for work', universe: 'u2'})
  const lines = async () => (await w.notes.heads({})).items.map(head => head.id)
  assert.deepEqual(await lines(), [uuid(1)])
  chosen = 'u1'
  assert.deepEqual(await lines(), ['old'])
  // The coordinator no longer knows that Universe: the note goes to the first one, with its words.
  w.server.link.submit = async entry =>
    entry.change.fields?.universe === 'u2'
      ? {ok: false, code: 'invalid_input'}
      : (w.server.submitted.push(entry), {ok: true, outcome: 'applied', revision: 1, n: 9, held: null, line: 'first'})
  w.state.online = true
  await w.replica.sync()
  assert.deepEqual(w.server.submitted.at(-1).change.fields, {text: 'for work', universe: 'none'})
  assert.deepEqual(w.replica.outbox(), [])
})

test('a note that needs a choice stands in the list of another Universe, with its name', async () => {
  const all = [
    {id: 'u1', first: true},
    {id: 'u2', name: 'Work'}
  ]
  const door = {'notes.heads': async () => ({items: [], next: null, total: 0})}
  const w = await world({universe: {id: () => 'u1', all: () => all}, door})
  await w.have('a', 'from work', {universe: 'u2'})
  assert.deepEqual((await w.notes.heads({})).items, [])
  w.server.answer = () => ({outcome: 'held', held: 'h1'})
  const note = await open(w, 'a')
  await save(w, note, 'changed here')
  await w.replica.sync()
  const {items, total} = await w.notes.heads({})
  assert.deepEqual(
    items.map(head => [head.id, head.elsewhere]),
    [['a', 'Work']]
  )
  assert.equal(total, 1)
})

test('a file that makes a note names its Universe, and is sent without it where that one is gone', async () => {
  const sent = []
  const today = async data => {
    sent.push(data.universe)
    if (data.universe) throw Object.assign(Error('gone'), {code: 'invalid_input'})
    return {fileId: data.fileId, offset: 1}
  }
  const w = await world({universe: {id: () => 'u2', all: () => [{id: 'u2'}]}, today})
  const answer = await w.request({op: 'attachment', action: 'write', draftId: uuid(1), fileId: uuid(2), universe: 'u2'})
  assert.deepEqual([sent, answer.offset], [['u2', undefined], 1])
})

test('a move made offline into a Universe that is gone leaves the note where it was', async () => {
  const w = await world()
  await w.have('a', 'kept', {universe: 'u2'})
  await w.replica.edit({kind: 'note', id: 'a', change: {op: 'edit', fields: {universe: 'gone'}}})
  w.server.answer = () => ({ok: false, code: 'invalid_input'})
  await w.replica.sync()
  assert.deepEqual([w.server.submitted.length, w.replica.outbox()], [1, []])
  assert.equal(w.replica.rows().find(record => record.id === 'a').row.universe, 'u2')
})

test('of two moves of one note the last one wins, and the person is asked nothing', async () => {
  const w = await world()
  await w.have('a', 'kept', {universe: 'u2'})
  const change = {op: 'edit', fields: {universe: 'u3'}}
  await w.server.push('held', 'h1', 0, {id: 'h1', item: 'a', base: 2, change, on: {universe: 'none'}, closed: null})
  w.server.answer = () => ({ok: false, code: 'coordinator_offline'})
  await w.replica.sync()
  assert.deepEqual([w.notes.choice('a'), w.notes.state('a')], [null, 'Saved on this device'])
  w.server.answer = () => ({})
  await w.replica.sync()
  const sent = w.server.submitted.at(-1)
  assert.deepEqual([sent.change, sent.on.universe], [{op: 'resolve', held: 'h1', choice: 'restore'}, 'u2'])
})
